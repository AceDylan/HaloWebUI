"""协作台 (agent teams) API: /api/v1/teams.

Every route is per user: a team is only visible to and controllable by the user who created
it (administrators included — the global entry shows only your own teams). See
utils/agent_teams.py for the split between HaloWebUI and Hermes.
"""

import asyncio
import hmac
import logging
import time
import uuid
from types import SimpleNamespace
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from open_webui.models.agent_teams import AgentTeams
from open_webui.models.chats import Chats
from open_webui.models.users import Users
from open_webui.utils.vault_notes import TeamVaultMode, reference_goal, team_vault_mode, vault_dir, with_goal_notes
from open_webui.utils.agent_teams import (
    ENABLE_AGENT_TEAMS,
    AssistantAccess,
    FEEDBACK_MAX_CHARS,
    GOAL_MAX_CHARS,
    TeamsError,
    default_title,
    deletable,
    hermes_call,
    hermes_file,
    INPUT_FILES_MAX,
    RETIRED_WORKFLOWS,
    hermes_target,
    image_templates,
    input_files,
    mark_reverted,
    planning_progress,
    preferred_refs,
    public_team,
    reconcile,
    stage_brief,
    stage_of,
    start_planning,
    start_team,
)
from open_webui.utils.agent_team_outputs import (
    concluded,
    conclusion_with_card,
    follow_up,
    illustration_to_gallery,
    read_conclusion,
    refresh_reply,
    save_to_knowledge,
    save_to_vault,
    snapshot_illustration,
    start_card,
)
from open_webui.utils import team_chats
from open_webui.models.agent_team_schedules import AgentTeamSchedules
from open_webui.utils import team_repeat
from open_webui.utils.auth import get_verified_user
from open_webui.utils.team_groups import why_not_continue
from open_webui.utils.hermes_image_gallery import HermesImageForm, store_image
from open_webui.utils.video_library import CHAT_META_KEY as VIDEO_CHAT_META_KEY

log = logging.getLogger(__name__)
router = APIRouter()


def _enabled():
    if not ENABLE_AGENT_TEAMS:
        raise HTTPException(status_code=404, detail="Not Found")


def _raise(exc: TeamsError):
    raise HTTPException(status_code=exc.status_code, detail=exc.detail)


def _own(team_id: str, user):
    team = AgentTeams.get(team_id, user.id)
    if team is None:
        raise HTTPException(status_code=404, detail="协作任务不存在")
    return team


# Hermes members, or one of the runners the Hermes teams plugin can drive (see its runners.py).
RunnerName = Literal["hermes", "reclaude", "cchclaude", "anyclaude", "officlaude", "codex", "agy", "offiagy"]


class CreateTeamForm(BaseModel):
    vault_mode: TeamVaultMode = "legacy"
    goal: str = Field(min_length=1, max_length=GOAL_MAX_CHARS)
    chat_id: Optional[str] = Field(default=None, max_length=128)
    # One of the models Hermes has configured for the lead (plan + conclusion); empty = Hermes' default.
    lead_model: Optional[str] = Field(default=None, max_length=120)
    # Where the team works: a git repository on the Hermes host (its path), "none" = a fresh
    # directory, empty = the project the goal names, if any (Hermes decides).
    project: Optional[str] = Field(default=None, max_length=500)
    # 「计划好直接开始」: approve the plan as soon as it is ready (when every member can run now).
    auto_start: bool = False
    # 「自动推送部署」: once a project team finishes and passes acceptance, merge → push → deploy → clean up.
    auto_deploy: bool = False
    delivery_policy: Literal["", "auto", "manual", "analysis"] = ""
    # Workflow template: "auto" (free-form; git repo changes auto-promote to work/fast) |
    # "work" (``/work``: configurable modular pipeline) | the retired "dev_pipeline" (= /work 深度 now).
    workflow: Literal["auto", "dev_pipeline", "work"] = "auto"
    # Optional one-shot /work preset: "" (use settings) | "deep" (multi-model full) | "fast" (3-step).
    work_preset: Literal["", "deep", "fast"] = ""
    # Optional per-family explicit runner choices: {"claude": "cchclaude", "agy": "agy"}.
    runner_prefs: dict[str, str] = Field(default_factory=dict)
    # Files uploaded for the team (their ids, /api/v1/files): copied into its workspace's inputs/.
    files: list[str] = Field(default_factory=list, max_length=INPUT_FILES_MAX)
    # 「用于协作」 from the assistant library: assistants (model:<id> / builtin:<id>) at least one
    # member must use; the lead staffs them, the plan check assigns them if it did not.
    assistants: list[str] = Field(default_factory=list, max_length=3)


class PlanNoticeForm(BaseModel):
    plan_revision: Optional[str] = Field(default=None, max_length=64)


class ReplanForm(PlanNoticeForm):
    feedback: str = Field(default="", max_length=FEEDBACK_MAX_CHARS)
    # None = keep the plan's project; "none" = a fresh directory; a path = that repository.
    project: Optional[str] = Field(default=None, max_length=500)


class MemberExecutor(BaseModel):
    name: str = Field(max_length=40)
    # Hermes members, or one of the runners the Hermes teams plugin can drive (see its runners.py).
    # None: the runner stays as it is (only the model changes).
    executor: Optional[RunnerName] = None
    # "user": the user picked this runner (the automatic choice never overrides it; it still falls
    # back when the runner is down). "auto": back to the runner the member's task kind defaults to.
    source: Literal["user", "auto"] = "user"
    # The model the member runs on when it runs on Hermes (one Hermes has configured; Hermes checks).
    model: Optional[str] = Field(default=None, max_length=80)
    # "user": the user picked it. "auto": back to what the lead recommended.
    model_source: Literal["user", "auto"] = "user"


class PlanEditForm(BaseModel):
    members: list[MemberExecutor] = Field(max_length=12)


class MessageForm(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


class ControlForm(BaseModel):
    action: Literal["pause", "resume", "stop", "continue"]


class QuotaHoldRef(BaseModel):
    # A task of the team, or "release": its push-and-deploy run. hold_id: the pause the choice was made for.
    task_id: str = Field(min_length=1, max_length=64)
    hold_id: str = Field(min_length=1, max_length=32)


class QuotaDecisionForm(BaseModel):
    """What to do with work paused because an account ran out of quota (额度受限)."""

    action: Literal["wait", "retry", "switch", "keep", "terminate"]
    # None = every pause of the team that waits for a decision.
    holds: Optional[list[QuotaHoldRef]] = Field(default=None, min_length=1, max_length=50)
    runner: Optional[RunnerName] = None
    # "task": only these tasks; "round": the runner's other tasks of this round as well.
    scope: Literal["task", "round"] = "task"
    model: Optional[str] = Field(default=None, max_length=80)
    check_minutes: Optional[Literal[10, 30, 60, 180]] = None


class AdjustForm(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


class RunnerCheckForm(BaseModel):
    names: list[str] = Field(default_factory=list, max_length=12)


class RepeatForm(BaseModel):
    # 「直接开始」: start as soon as it is made (when every member can run now); else wait for approval.
    auto_start: bool = False
    # Optional for older clients; new clients keep this ID until the confirmation is seen.
    operation_id: Optional[str] = Field(default=None, pattern=r"^[a-zA-Z0-9_-]{8,64}$")


class ScheduleForm(BaseModel):
    # Explicit null means "I saw no schedule". Older clients missing this precondition must reload.
    schedule_id: Optional[str] = Field(min_length=1, max_length=64)
    rule_revision: Optional[str] = Field(default=None, min_length=64, max_length=64)
    freq: Literal["daily", "weekly", "monthly"]
    time: str = Field(min_length=5, max_length=5)
    # weekly: 0 = Monday … 6 = Sunday; monthly: 1-28
    weekday: Optional[int] = Field(default=None, ge=0, le=6)
    day: Optional[int] = Field(default=None, ge=1, le=28)
    # the browser's IANA time zone; the occurrences are wall-clock times there
    tz: str = Field(default=team_repeat.DEFAULT_TZ, max_length=64)
    enabled: bool = True


class ScheduleEnabledForm(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schedule_id: str = Field(min_length=1, max_length=64)
    enabled: StrictBool


@router.get("/meta", dependencies=[Depends(_enabled)])
async def meta(request: Request, user=Depends(get_verified_user)):
    """The lead's model (Hermes' default), runners with availability, task kinds, assistant templates."""
    try:
        target = await hermes_target(request, user)
        data = await hermes_call(target, "GET", "/meta", timeout=40)
    except TeamsError as exc:
        _raise(exc)
    if isinstance(data, dict):
        # The user's own image templates (names only): the styles 「为结果配图」 can draw in.
        data["image_templates"] = [{k: t[k] for k in ("id", "name", "tags", "aspect")}
                                   for t in image_templates(user.id)]
    return data


@router.post("/runners/check", dependencies=[Depends(_enabled)])
async def check_runners(request: Request, form: RunnerCheckForm, user=Depends(get_verified_user)):
    try:
        target = await hermes_target(request, user)
        return await hermes_call(target, "POST", "/runners/check", json_body={"names": form.names}, timeout=40)
    except TeamsError as exc:
        _raise(exc)


@router.get("/quota/runners", dependencies=[Depends(_enabled)])
async def quota_runners(request: Request, refresh: bool = False, user=Depends(get_verified_user)):
    """Every runner with what is left on its account: who can take over from one out of quota."""
    try:
        target = await hermes_target(request, user)
        return await hermes_call(target, "GET", "/quota/runners", params={"refresh": "1"} if refresh else None, timeout=60)
    except TeamsError as exc:
        _raise(exc)


@router.get("/quota/holds", dependencies=[Depends(_enabled)])
async def quota_holds(request: Request, user=Depends(get_verified_user)):
    """The user's work paused for quota, over all their teams (one account often stops several)."""
    try:
        target = await hermes_target(request, user)
        body = await hermes_call(target, "GET", "/quota/holds")
    except TeamsError as exc:
        if exc.status_code in (404, 503):  # a plugin from before this
            return {"holds": []}
        _raise(exc)
    rows = [row for row in (body or {}).get("holds") or [] if isinstance(row, dict)]
    mine = {tid for tid in {str(row.get("team_id") or "") for row in rows} if AgentTeams.get(tid, user.id)}
    return {"holds": [row for row in rows if row.get("team_id") in mine]}


@router.get("/records", dependencies=[Depends(_enabled)])
async def track_records(request: Request, user=Depends(get_verified_user)):
    """战绩: how each executor did at each kind of work, over the user's own teams. ``records`` is null
    with a plugin from before it: the page then shows nothing."""
    try:
        target = await hermes_target(request, user)
        body = await hermes_call(target, "GET", "/records", timeout=60)
    except TeamsError as exc:
        if exc.status_code in (404, 503):
            return {"records": None}
        _raise(exc)
    body = body if isinstance(body, dict) else {}
    mine = AgentTeams.ids_for_user(user.id)
    records = [
        {**row, "items": [{**item, "open": item.get("team_id") in mine} for item in row.get("items") or [] if isinstance(item, dict)]}
        for row in body.get("records") or [] if isinstance(row, dict)
    ]
    return {"records": records, "min": int(body.get("min") or 8), "recent": int(body.get("recent") or 20)}


@router.get("/schedules", dependencies=[Depends(_enabled)])
async def list_schedules(user=Depends(get_verified_user)):
    """The user's 协作台定时 (for the 定时任务 page): each with its team and its last run."""
    out = []
    histories = AgentTeamSchedules.histories(user.id)
    for schedule in AgentTeamSchedules.list_for_user(user.id):
        team = AgentTeams.get(schedule.team_id, user.id)
        if team is None:
            continue
        last = AgentTeams.get(schedule.last_team_id, user.id) if schedule.last_team_id else None
        out.append({
            **team_repeat.public_schedule(schedule),
            "occurrences": histories.get(schedule.id, []),
            "team": {"id": team.id, "title": team.title, "goal": team.goal[:300]},
            "last_team": {"id": last.id, "title": last.title, "status": last.status, "phase": last.phase,
                          "chat_id": last.chat_id} if last else None,
        })
    return {"schedules": out}


LIST_REFRESH_LIMIT = 6
LIST_REFRESH_SECONDS = 4
RECENT_FINISH_SECONDS = 600
RELEASE_WAIT_SECONDS = 14 * 86400


PAGE_SIZE = 30
# the sidebar badge follows teams at work, waiting, or changed within this long
CURRENT_SECONDS = 2 * 3600


@router.get("/", dependencies=[Depends(_enabled)])
async def list_teams(request: Request, chat_id: Optional[str] = None, limit: int = PAGE_SIZE,
                     before: Optional[str] = None, q: Optional[str] = None, bucket: Optional[str] = None,
                     scope: Optional[str] = None, user=Depends(get_verified_user)):
    """The user's teams: ``{teams, next, total, counts}``.

    - a page of the history, newest first (``before`` = the ``next`` of the page before, null at
      the end), in one filter of the list (``bucket``: active / review (等你处理) / done / ended) and matching
      ``q``; the first page brings how many there are under each filter (``counts``);
    - ``chat_id``: the teams of one chat (a handful);
    - ``scope=current``: what the sidebar badge follows (at work, waiting, changed in the last two
      hours) — never the whole history, however long it gets.
    """
    from open_webui.routers.answers import cursor_of, parse_cursor

    if not chat_id:  # every team is in the chat history: earlier ones get their chat now
        await team_chats.backfill_missing(request, user)
    if chat_id or scope == "current":
        teams, snaps = await _fresh_list(request, user, chat_id, current=scope == "current")
        return {"teams": _with_stages(teams, snaps), "next": None, "total": len(teams), "counts": None}
    page, more = AgentTeams.page_for_user(user.id, limit=max(1, min(int(limit), 100)), before=parse_cursor(before),
                                          query=q, bucket=bucket)
    teams, snaps = await _fresh_list(request, user, teams=page)
    counts = AgentTeams.counts_for_user(user.id, query=q) if not before else None
    return {
        "teams": _with_stages(teams, snaps),
        "next": cursor_of({"id": page[-1].id, "updated_at": page[-1].updated_at}) if more and page else None,
        "total": (counts or {}).get(bucket if bucket in counts else "all") if counts else None,
        "counts": counts,
    }


def _with_stages(teams: list, snaps: dict) -> list[dict]:
    out = []
    for team in teams:
        data = public_team(team, with_plan=False)
        stage = stage_brief(stage_of(team, snaps.get(team.id)))
        if stage:
            data["stage"] = stage
        out.append(data)
    return out


def _recently_finished(team, now: int) -> bool:
    """A team that finished in the last minutes: its conclusion / acceptance may still be underway. One
    whose release waits for the user is read on: it may be decided from Telegram."""
    if team.status != "running" or team.phase != "completed":
        return False
    meta, age = team.meta or {}, now - int(team.finished_at or 0)
    if (meta.get("progress") or {}).get("release"):
        return age < RELEASE_WAIT_SECONDS
    return not meta.get("settled") and age < RECENT_FINISH_SECONDS


async def _fresh_list(request: Request, user, chat_id: Optional[str] = None, target=None, *,
                      current: bool = False, teams: Optional[list] = None):
    """(teams, {team id: live snapshot}) — the user's teams (``teams``: those of one page;
    ``current``: what the sidebar follows), those at work read from Hermes once."""
    if teams is None:
        teams = (AgentTeams.list_current_for_user(user.id, int(time.time()) - CURRENT_SECONDS) if current
                 else AgentTeams.list_for_user(user.id, chat_id=chat_id))
    snaps: dict = {}
    # Teams still at work are read from Hermes once here, so the list shows where they are now
    # (phase, tasks done, stage, estimate) without opening each one; so are teams that just finished
    # (the lead may still be writing the result). Best effort and bounded: a slow or missing Hermes
    # leaves the last recorded state.
    now = int(time.time())
    live = [t for t in teams if (t.status in ("running", "starting") and t.phase not in ("completed", "stopped"))
            or _recently_finished(t, now)]
    if live:
        if target is None:
            try:
                target = await hermes_target(request, user)
            except TeamsError:
                target = None
        if target is not None:
            async def refresh(team):
                try:
                    fresh, snap, _err = await asyncio.wait_for(reconcile(team, target), LIST_REFRESH_SECONDS)
                    if snap is not None:
                        snaps[team.id] = snap
                    return fresh
                except Exception:  # noqa: BLE001 — the list must load even when Hermes does not answer
                    return team
            fresh = await asyncio.gather(*(refresh(t) for t in live[:LIST_REFRESH_LIMIT]))
            by_id = {t.id: t for t in fresh}
            teams = [by_id.get(t.id, t) for t in teams]
    return teams, snaps


@router.post("/", dependencies=[Depends(_enabled)])
async def create_team(request: Request, form: CreateTeamForm, user=Depends(get_verified_user)):
    goal = form.goal.strip()
    if not goal:
        raise HTTPException(status_code=400, detail="请写下要协作完成的目标")
    chat_id = (form.chat_id or "").strip() or None
    if chat_id and Chats.get_chat_by_id_and_user_id(chat_id, user.id) is None:
        raise HTTPException(status_code=404, detail="对话不存在")
    try:
        target = await hermes_target(request, user)
    except TeamsError as exc:
        _raise(exc)
    inputs = input_files(form.files, user)
    if form.files and len(inputs) < len(set(form.files)):
        raise HTTPException(status_code=404, detail="有附件找不到（没上传成功，或不是你的文件）")
    # the related notes of the user's knowledge base: where Hermes can read them
    title = default_title(goal)
    if form.vault_mode == "legacy":
        goal = with_goal_notes(goal, user, goal, GOAL_MAX_CHARS)
    elif form.vault_mode == "reference":
        goal = reference_goal(goal, user, GOAL_MAX_CHARS)
    return public_team(await _start(request, user, goal, target, chat_id=chat_id, lead_model=form.lead_model,
                                    title=title, vault_mode=form.vault_mode, project=form.project, auto_start=form.auto_start,
                                    auto_deploy=form.auto_deploy, delivery_policy=form.delivery_policy, workflow=form.workflow,
                                    work_preset=form.work_preset,
                                    runner_prefs=form.runner_prefs, inputs=inputs,
                                    assistants=preferred_refs(form.assistants), access=AssistantAccess(request, user)))


def clean_runner_prefs(prefs) -> dict[str, str]:
    """The runner picked by hand per engine family, for the families a plan knows."""
    return {str(k).strip().lower(): str(v).strip().lower() for k, v in (prefs if isinstance(prefs, dict) else {}).items()
            if str(k).strip().lower() in ("claude", "agy", "codex") and str(v or "").strip()}


async def _start(request: Request, user, goal: str, target, *, chat_id: Optional[str] = None,
                 lead_model: Optional[str] = None, origin: Optional[dict] = None, project: Optional[str] = None,
                 auto_start: bool = False, auto_deploy: bool = False, delivery_policy: str = "", workflow: str = "auto",
                 work_preset: str = "", vault_mode: TeamVaultMode = "legacy",
                 runner_prefs: Optional[dict] = None, inputs: Optional[list] = None,
                 assistants: Optional[list] = None, access=None, on_created=None, title: Optional[str] = None):
    meta: dict = {}
    if vault_mode != "legacy":
        meta["vault_mode"] = vault_mode if user.role == "admin" else "off"
    if inputs:
        meta["inputs"] = inputs
    if assistants:
        meta["assistants"] = assistants
    if auto_start:
        meta["auto_start"] = True
    if auto_deploy:
        meta["auto_deploy"] = True
    from open_webui.utils.agent_teams import set_delivery_policy
    set_delivery_policy(meta, goal, delivery_policy)
    if meta.get("delivery_policy") == "analysis":
        workflow = "auto"
    if workflow in RETIRED_WORKFLOWS:  # an older page or plugin asks by the old name
        workflow, work_preset = "work", work_preset or RETIRED_WORKFLOWS[workflow]
    if workflow == "work":
        meta["workflow"] = workflow
    if workflow == "work" and work_preset in ("deep", "fast"):
        meta["work_preset"] = work_preset
    cleaned = clean_runner_prefs(runner_prefs)
    if cleaned:
        meta["runner_prefs"] = cleaned
    if (lead_model or "").strip():
        meta["lead_model"] = lead_model.strip()
    if (project or "").strip():
        meta["project"] = project.strip()
    if origin:
        meta["origin"] = origin
    team = AgentTeams.insert(user.id, goal, chat_id, title or default_title(goal), meta=meta or None)
    if on_created:
        on_created(team.id)
    # in the chat history from the start: its own chat, or the card in the chat it came from
    team = await team_chats.attach(request, user, team)
    start_planning(team, target, access=access)
    return team


@router.get("/{team_id}", dependencies=[Depends(_enabled)])
async def get_team(request: Request, team_id: str, user=Depends(get_verified_user)):
    team = _own(team_id, user)
    target = None
    if team.status in ("running", "starting"):
        try:
            target = await hermes_target(request, user)
        except TeamsError as exc:
            return {"team": public_team(team), "live": None, "live_error": exc.detail}
    planning = None
    if team.status == "planning":
        try:
            planning = await planning_progress(team, await hermes_target(request, user))
        except TeamsError:
            planning = None
    team, snap, live_error = await reconcile(team, target)
    data = public_team(team)
    if team.chat_id and Chats.get_chat_by_id_and_user_id(team.chat_id, user.id) is None:
        data["chat_id"] = None  # the chat was deleted: no way back to it
    return {"team": data, "live": snap, "live_error": live_error, "stage": stage_of(team, snap, planning)}


@router.post("/{team_id}/replan", dependencies=[Depends(_enabled)])
async def replan(request: Request, team_id: str, form: ReplanForm, user=Depends(get_verified_user)):
    team = _own(team_id, user)
    try:
        target = await hermes_target(request, user)
    except TeamsError as exc:
        _raise(exc)
    return public_team(_replan(team, user, target, form.feedback, form.project, access=AssistantAccess(request, user)))


def _replan(team, user, target, feedback: str, project: Optional[str] = None, access=None):
    """A new plan from the lead. Like the first one it only records assistant decisions; nothing
    is written to the library until the plan is approved."""
    previous = team.plan
    fields: dict = {}
    if project is not None:  # the user picked another place to work: the next plan uses it
        fields["meta_patch"] = {"project": project.strip() or "none"}
    if (team.meta or {}).get("tg_plan_revision"):
        import uuid

        fields.setdefault("meta_patch", {}).update(tg_plan_pending=False, tg_plan_revision=uuid.uuid4().hex)
    updated = AgentTeams.update(team.id, user.id, expect_status=("plan_ready", "plan_failed", "start_failed"),
                                expect_plan_revision=(team.meta or {}).get("tg_plan_revision"),
                                status="planning", error=None, **fields)
    if updated is None:
        raise HTTPException(status_code=409, detail="现在不能重新规划（计划已批准或正在规划）")
    start_planning(updated, target, feedback.strip(), previous, access=access)
    return updated


@router.post("/{team_id}/plan/critique", dependencies=[Depends(_enabled)])
async def critique_plan(request: Request, team_id: str, user=Depends(get_verified_user)):
    """「挑一遍」: other models look at the plan that waits for approval (utils/plan_critique.py)."""
    from open_webui.utils import plan_critique

    try:
        return public_team(await plan_critique.start(request, user, _own(team_id, user)))
    except TeamsError as exc:
        _raise(exc)


@router.put("/{team_id}/plan", dependencies=[Depends(_enabled)])
async def edit_plan(request: Request, team_id: str, form: PlanEditForm, user=Depends(get_verified_user)):
    team = _own(team_id, user)
    if team.status not in ("plan_ready", "start_failed") or not team.plan:
        raise HTTPException(status_code=409, detail="只有待批准的计划可以修改")
    plan = dict(team.plan)
    chosen = {m.name: m for m in form.members}
    members = []
    for member in plan.get("members") or []:
        member = dict(member)
        pick = chosen.get(member.get("name"))
        if pick is not None and pick.executor is not None:
            member["executor"] = pick.executor
            member["executor_source"] = pick.source
            if pick.source == "auto":
                default_chain = member.get("default_chain")
                if isinstance(default_chain, list) and default_chain:
                    member["fallback_chain"] = list(default_chain)
                    member["executor"] = default_chain[0]
                else:
                    member["executor"] = member.get("recommended") or pick.executor
            else:
                if (
                    not member.get("default_chain")
                    and isinstance(member.get("fallback_chain"), list)
                    and member["fallback_chain"]
                ):
                    member["default_chain"] = list(member["fallback_chain"])
                member.pop("fallback_chain", None)
        if pick is not None and (pick.model is not None or pick.model_source == "auto"):
            if pick.model_source == "auto":
                recommended = member.get("model_recommended") or ""
                member["model"] = recommended
                member["model_source"] = "lead" if recommended else "default"
            else:
                member["model"] = pick.model.strip()
                member["model_source"] = "user"
        members.append(member)
    plan["members"] = members
    # Hermes works out which runner will actually run each member now (availability, fallback).
    resolved = None
    try:
        target = await hermes_target(request, user)
        sent = {k: v for k, v in plan.items() if k != "assistants_applied"}
        resolved = await hermes_call(target, "POST", "/plan/resolve", json_body={"plan": sent}, timeout=40)
    except TeamsError as exc:
        log.info("teams: plan resolve unavailable (%s); keeping the edit as is", exc.detail)
    if isinstance(resolved, dict) and isinstance(resolved.get("plan"), dict):
        fresh = resolved["plan"]
        # what only HaloWebUI keeps (the assistants a failed start already applied) and what an older
        # Hermes may not echo back (the recorded assistant decisions)
        for key in ("assistants_applied", "assistant_proposals", "assistant_library"):
            if key in plan and key not in fresh:
                fresh[key] = plan[key]
        mine = {m.get("name"): m for m in plan["members"]}
        for member in fresh.get("members") or []:
            if isinstance(member, dict) and "assistant" not in member and member.get("name") in mine:
                member["assistant"] = mine[member["name"]].get("assistant")
        plan = fresh
    else:  # Hermes is checked again at approval; until then show the choice as the runner
        for member in plan["members"]:
            member["runner"] = member.get("executor")
            member["runner_note"] = ""
    plan["executors"] = sorted({m.get("runner") or m.get("executor") or "hermes" for m in plan["members"]})
    from open_webui.utils.agent_teams import telegram_plan_marker

    updated = AgentTeams.update(team.id, user.id, expect_status=("plan_ready", "start_failed"), plan=plan,
                                meta_patch=telegram_plan_marker(team, plan),
                                expect_plan_revision=(team.meta or {}).get("tg_plan_revision"))
    if updated is None:
        raise HTTPException(status_code=409, detail="计划状态已变化，请刷新")
    return public_team(updated)


class RepairInputsForm(BaseModel):
    key: str = Field(min_length=1, max_length=64)
    # Every missing slot needs an explicit choice: file ID from the owner, or null to omit.
    replacements: dict[int, Optional[str]]


@router.post("/{team_id}/inputs/repair", dependencies=[Depends(_enabled)])
async def repair_team_inputs(team_id: str, form: RepairInputsForm, user=Depends(get_verified_user)):
    team = _own(team_id, user)
    meta = team.meta or {}
    receipt = meta.get("input_receipt") or {}
    if team.status != "start_failed" or receipt.get("state") != "blocked" or meta.get("input_receipt_key") != form.key:
        raise HTTPException(status_code=409, detail="这份清单已经变了，请刷新后再试")
    slots = {row["slot"] for row in receipt["missing"]}
    if set(form.replacements) != slots:
        raise HTTPException(status_code=400, detail="每一份没收到的文件都要补传，或选择不用它")
    inputs = []
    for idx, old in enumerate(meta["inputs"]):
        if idx not in slots:
            inputs.append(old)
        elif (fid := form.replacements[idx]) is not None:
            new = input_files([fid], user)
            if len(new) != 1:
                raise HTTPException(status_code=404, detail="补传的文件用不了，请重新选择")
            inputs.extend(new)
    # No remote call: return to approval, even for a scheduled/manual auto-start team.
    updated = AgentTeams.update(team.id, user.id, expect_status=("start_failed",), expect_input_receipt_key=form.key,
                                meta_patch={"inputs": inputs, "input_receipt": None, "input_receipt_key": None,
                                            **({"tg_plan_revision": uuid.uuid4().hex} if meta.get("tg_plan_revision") else {})},
                                status="plan_ready", error=None)
    if not updated:
        raise HTTPException(status_code=409, detail="这份清单已经变了，请刷新后再试")
    return public_team(updated)


@router.post("/{team_id}/approve", dependencies=[Depends(_enabled)])
async def approve(request: Request, team_id: str, user=Depends(get_verified_user)):
    team = _own(team_id, user)
    if not team.plan:
        raise HTTPException(status_code=409, detail="还没有可批准的计划")
    try:
        target = await hermes_target(request, user)
    except TeamsError as exc:
        _raise(exc)
    return public_team(await _approve(team, user, target, AssistantAccess(request, user)))


async def _approve(team, user, target, access=None):
    try:
        return await start_team(team, target, access)
    except TeamsError as exc:
        _raise(exc)


class RevertedForm(BaseModel):
    id: str = Field(min_length=1, max_length=200)


@router.post("/{team_id}/assistants/reverted", dependencies=[Depends(_enabled)])
async def assistant_reverted(team_id: str, form: RevertedForm, user=Depends(get_verified_user)):
    """After 「撤销升级」 (POST /api/v1/assistant-library/undo with run_ref team:<id>): record it on
    the team, once the library shows the undo of this team's upgrade as the assistant's last change."""
    from open_webui.models.models import Models
    from open_webui.utils import assistant_library as lib

    team = _own(team_id, user)
    row = Models.get_model_by_id(form.id)
    revisions = lib.lib_meta(row.meta)["revisions"] if row is not None else []
    last = revisions[-1] if revisions else {}
    if last.get("source") != "undo" or last.get("runRef") != f"team:{team.id}":
        raise HTTPException(status_code=409, detail="这次升级还没有撤销")
    updated = mark_reverted(team, form.id)
    if updated is None:
        raise HTTPException(status_code=404, detail="这个协作任务没有升级过这个助手")
    return public_team(updated)


@router.post("/{team_id}/cancel", dependencies=[Depends(_enabled)])
async def cancel(team_id: str, user=Depends(get_verified_user)):
    return public_team(_cancel(_own(team_id, user), user))


def _cancel(team, user):
    if team.status == "start_failed":
        recovered = team_repeat.recover_legacy_start(team, (team.meta or {}).get("schedule_id"))
        if recovered is None or recovered.status != "start_failed":
            raise HTTPException(status_code=409, detail="原协作启动结果待核实，不能仅在本地取消；请刷新后查看状态")
    updated = AgentTeams.update(team.id, user.id, expect_status=("planning", "plan_ready", "plan_failed", "start_failed"),
                                expect_plan_revision=(team.meta or {}).get("tg_plan_revision"), status="cancelled")
    if updated is None:
        raise HTTPException(status_code=409, detail="已经开始执行的协作任务请用「停止」")
    return updated


@router.delete("/{team_id}", dependencies=[Depends(_enabled)])
async def delete_team(team_id: str, user=Depends(get_verified_user)):
    """Remove a team from your list. Only when nothing runs in it; the files its members wrote
    stay in the workspace on Hermes."""
    team = _own(team_id, user)
    if team.status == "planning":
        raise HTTPException(status_code=409, detail="负责人正在制定计划，等计划出来再删除")
    if not deletable(team):
        raise HTTPException(status_code=409, detail="正在执行的协作任务要先停止才能删除")
    if not AgentTeams.delete(team.id, user.id, observed=team):
        raise HTTPException(status_code=409, detail="任务状态已变化，未删除；请刷新后查看")
    AgentTeamSchedules.delete_for_team(team.id, user.id)
    return {"ok": True, "id": team.id}


@router.post("/{team_id}/repeat", dependencies=[Depends(_enabled)])
async def repeat(request: Request, team_id: str, form: RepeatForm, user=Depends(get_verified_user)):
    """再来一次: a new team with this one's goal, plan and settings (no new planning)."""
    source = _own(team_id, user)
    try:
        team = await team_repeat.repeat_team(request, user, source, auto_start=form.auto_start, operation_id=form.operation_id)
    except TeamsError as exc:
        _raise(exc)
    return public_team(team)


@router.get("/{team_id}/schedule", dependencies=[Depends(_enabled)])
async def get_schedule(team_id: str, user=Depends(get_verified_user)):
    team = _own(team_id, user)
    return {"schedule": team_repeat.public_schedule(AgentTeamSchedules.get_for_team(team.id, user.id)),
            "repeatable": team_repeat.repeatable(team)}


@router.put("/{team_id}/schedule", dependencies=[Depends(_enabled)])
async def set_schedule(team_id: str, form: ScheduleForm, user=Depends(get_verified_user)):
    """定时: run this team again (直接开始) every day / week / month at a time."""
    team = _own(team_id, user)
    if not team_repeat.repeatable(team):
        raise HTTPException(status_code=409, detail="这个协作还没有计划，不能定时")
    try:
        fields = team_repeat.validate_schedule(form.freq, form.time, form.weekday, form.day, form.tz)
    except TeamsError as exc:
        _raise(exc)
    next_at = team_repeat.next_run_at(SimpleNamespace(**fields), time.time()) if form.enabled else None
    schedule = AgentTeamSchedules.save_rule(user.id, team.id, form.schedule_id, expected_revision=form.rule_revision,
                                           **fields, enabled=form.enabled, next_run_at=next_at)
    if schedule is None:
        raise HTTPException(status_code=409, detail="无法确认定时规则与所见一致，未保存。请载入最新定时后核对")
    return {"schedule": team_repeat.public_schedule(schedule)}


@router.patch("/{team_id}/schedule", dependencies=[Depends(_enabled)])
async def set_schedule_enabled(team_id: str, form: ScheduleEnabledForm, user=Depends(get_verified_user)):
    team = _own(team_id, user)
    for _ in range(4):
        current = AgentTeamSchedules.get_for_team(team.id, user.id)
        if current is None or current.id != form.schedule_id:
            raise HTTPException(status_code=409, detail="该定时已取消或被替换，请重新选择")
        if current.enabled == form.enabled:
            return {"schedule": team_repeat.public_schedule(current)}
        if form.enabled and not team_repeat.repeatable(team):
            raise HTTPException(status_code=409, detail="这个协作还没有计划，不能定时")
        next_at = team_repeat.next_run_at(current, time.time()) if form.enabled else None
        updated = AgentTeamSchedules.compare_set_enabled(current, form.enabled, next_at)
        if updated is not None:
            return {"schedule": team_repeat.public_schedule(updated)}
    raise HTTPException(status_code=409, detail="定时刚在别处更新，请刷新后重试")


@router.delete("/{team_id}/schedule", dependencies=[Depends(_enabled)])
async def delete_schedule(team_id: str, schedule_id: str, rule_revision: Optional[str] = None,
                          user=Depends(get_verified_user)):
    team = _own(team_id, user)
    if not AgentTeamSchedules.delete_for_team(team.id, user.id, schedule_id, expected_revision=rule_revision):
        raise HTTPException(status_code=409, detail="无法确认当前规则与所见一致，未取消定时。请重新载入后核对")
    return {"ok": True}


async def _running_target(request: Request, team_id: str, user):
    team = _own(team_id, user)
    if team.status != "running":
        raise HTTPException(status_code=409, detail="这个协作任务还没有开始执行")
    try:
        return team, await hermes_target(request, user)
    except TeamsError as exc:
        _raise(exc)


@router.get("/{team_id}/events", dependencies=[Depends(_enabled)])
async def events(request: Request, team_id: str, after: int = 0, limit: int = 500, visible: int = 0,
                 user=Depends(get_verified_user)):
    team = _own(team_id, user)
    if team.status != "running":
        return {"events": [], "next_after": 0, "has_more": False, "latest_seq": 0, "reconcile": []}
    params = {"after": max(0, int(after)), "limit": max(1, min(int(limit), 2000))}
    if visible:  # the page is in front of the user: Hermes holds back its Telegram notices for this team
        params["visible"] = "1"
    try:
        target = await hermes_target(request, user)
        return await hermes_call(target, "GET", f"/{team.id}/events", params=params)
    except TeamsError as exc:
        _raise(exc)


@router.get("/{team_id}/tasks/{task_id}", dependencies=[Depends(_enabled)])
async def task_detail(request: Request, team_id: str, task_id: str, log: bool = False,
                      user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    try:
        return await hermes_call(target, "GET", f"/{team.id}/tasks/{_task_id(task_id)}",
                                 params={"log": "1" if log else "0"})
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/tasks/{task_id}/messages", dependencies=[Depends(_enabled)])
async def send_message(request: Request, team_id: str, task_id: str, form: MessageForm,
                       user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    try:
        return await hermes_call(target, "POST", f"/{team.id}/tasks/{_task_id(task_id)}/messages",
                                 json_body={"body": form.body, "author_name": user.name or "用户"})
    except TeamsError as exc:
        _raise(exc)


class RetryForm(BaseModel):
    executor: Optional[RunnerName] = None


@router.post("/{team_id}/tasks/{task_id}/retry", dependencies=[Depends(_enabled)])
async def retry_task(request: Request, team_id: str, task_id: str, form: Optional[RetryForm] = None,
                     user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    body = {"actor": user.name or ""}
    if form and form.executor:
        body["executor"] = form.executor
    try:
        return await hermes_call(target, "POST", f"/{team.id}/tasks/{_task_id(task_id)}/retry",
                                 json_body=body)
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/control", dependencies=[Depends(_enabled)])
async def control(request: Request, team_id: str, form: ControlForm, user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    if form.action == "continue":
        return await _continue(team, target, user)
    if form.action == "stop":
        return await _stop(team, target, user)
    try:
        result = await hermes_call(target, "POST", f"/{team.id}/control",
                                   json_body={"action": form.action, "actor": user.name or ""})
    except TeamsError as exc:
        _raise(exc)
    AgentTeams.update(team.id, user.id, phase="paused" if form.action == "pause" else "running")
    return result


async def _stop(team, target, user):
    try:
        result = await hermes_call(target, "POST", f"/{team.id}/control",
                                   json_body={"action": "stop", "actor": user.name or ""})
    except TeamsError as exc:
        _raise(exc)
    verified = isinstance(result, dict) and result.get("state") == "stopped" and result.get("stop_confirmed") is True
    AgentTeams.update(team.id, user.id, phase="stopped" if verified else "attention",
                      finished_at=(team.finished_at or int(time.time())) if verified else None,
                      meta_patch={"stop_verification_pending": not verified})
    return result


async def continue_team(team, target, actor: str) -> dict:
    """「接着做」 a stopped team: Hermes puts what the stop interrupted back to work, what is done stays done."""
    try:
        result = await hermes_call(target, "POST", f"/{team.id}/control", timeout=60,
                                   json_body={"action": "continue", "actor": actor})
    except TeamsError as exc:
        if exc.remote_status == 400:  # (a plugin from before this could be done)
            raise TeamsError(409, "Hermes 上的协作插件还是旧版，更新后才能接着做") from exc
        raise
    AgentTeams.update(team.id, team.user_id, phase="running", finished_at=None,
                      meta_patch={"stop_verification_pending": False, "settled": False})
    try:
        await reconcile(AgentTeams.get(team.id, team.user_id) or team, target)
    except Exception:  # noqa: BLE001 — it is at work; the list catches up on its next read
        log.debug("continue: refresh of %s failed", team.id, exc_info=True)
    return result


async def _continue(team, target, user) -> dict:
    if why := why_not_continue(team):
        raise HTTPException(status_code=409, detail=why)
    try:
        return await continue_team(team, target, user.name or "")
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/quota/decide", dependencies=[Depends(_enabled)])
async def decide_quota(request: Request, team_id: str, form: QuotaDecisionForm, user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    if form.action == "switch" and not form.runner:
        raise HTTPException(status_code=400, detail="请选择要接手的 Runner")
    try:
        # (a check of the runner that takes over can take a while)
        result = await hermes_call(target, "POST", f"/{team.id}/quota/decide", timeout=60,
                                   json_body={**form.model_dump(exclude_none=True), "actor": user.name or ""})
    except TeamsError as exc:
        _raise(exc)
    try:
        await reconcile(team, target)  # the list and 任务中心 say at once what is still waiting
    except Exception:  # noqa: BLE001 — the choice is made; the list catches up on its next read
        log.debug("quota decision: refresh of %s failed", team.id, exc_info=True)
    return result


@router.get("/{team_id}/conclusion", dependencies=[Depends(_enabled)])
async def get_conclusion(request: Request, team_id: str, user=Depends(get_verified_user)):
    team = _own(team_id, user)
    if team.status != "running":
        return {"status": "none", "markdown": "", "tasks": [], "files": [], "entry": {}}
    try:
        target = await hermes_target(request, user)
        return conclusion_with_card(team, await hermes_call(target, "GET", f"/{team.id}/conclusion", timeout=40))
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/conclusion", dependencies=[Depends(_enabled)])
async def make_conclusion(request: Request, team_id: str, user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    try:
        return await hermes_call(target, "POST", f"/{team.id}/conclusion", json_body={})
    except TeamsError as exc:
        _raise(exc)


class IllustrateForm(BaseModel):
    # One of the user's image templates (HaloWebUI 生图模板); empty = Hermes' hand-drawn infographic.
    template_id: Optional[str] = Field(default=None, max_length=120)


@router.post("/{team_id}/conclusion/illustrate", dependencies=[Depends(_enabled)])
async def conclusion_illustrate(request: Request, team_id: str, form: IllustrateForm,
                                user=Depends(get_verified_user)):
    """「为结果配图」: gpt-image draws the result in one of the user's template styles (async)."""
    team, target = await _running_target(request, team_id, user)
    template = None
    if form.template_id:
        template = next((t for t in image_templates(user.id) if t["id"] == form.template_id), None)
        if template is None:
            raise HTTPException(status_code=404, detail="没有这个生图模板")
    try:
        return await hermes_call(target, "POST", f"/{team.id}/conclusion/illustrate",
                                 json_body={"template": template} if template else {})
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/conclusion/card", dependencies=[Depends(_enabled)])
async def conclusion_card(request: Request, team_id: str, user=Depends(get_verified_user)):
    """「生成 HTML 卡片」: the result's card, designed by AGY from the conclusion on screen (async)."""
    team, target = await _running_target(request, team_id, user)
    try:
        return {"card": await start_card(team, target)}
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/conclusion/chat", dependencies=[Depends(_enabled)])
async def conclusion_chat(request: Request, team_id: str, user=Depends(get_verified_user)):
    """「在对话里追问」: the team's chat (or a new one) with the conclusion in it → {chat_id}."""
    team, target = await _running_target(request, team_id, user)
    try:
        return await follow_up(request, user, team, target)
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/conclusion/knowledge", dependencies=[Depends(_enabled)])
async def conclusion_knowledge(request: Request, team_id: str, user=Depends(get_verified_user)):
    """「存入知识库」: the conclusion into the user's own 「协作结论」 knowledge base."""
    team, target = await _running_target(request, team_id, user)
    try:
        return await save_to_knowledge(request, user, team, target)
    except TeamsError as exc:
        _raise(exc)


@router.get("/{team_id}/files", dependencies=[Depends(_enabled)])
async def list_files(request: Request, team_id: str, user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    try:
        return await hermes_call(target, "GET", f"/{team.id}/files")
    except TeamsError as exc:
        _raise(exc)


# --- the lead after approval (对负责人说, failure diagnosis, acceptance gaps; see lead.py in the plugin)


def _reopened(team, result) -> None:
    """New work on a finished team: it runs again (the page and the list follow at once)."""
    if isinstance(result, dict) and result.get("reopened"):
        AgentTeams.update(team.id, team.user_id, phase="running", finished_at=None)


@router.post("/{team_id}/adjust", dependencies=[Depends(_enabled)])
async def adjust(request: Request, team_id: str, form: AdjustForm, user=Depends(get_verified_user)):
    """Say something to the lead; it proposes a plan change in the background (snapshot → team.change)."""
    team, target = await _running_target(request, team_id, user)
    try:
        return await hermes_call(target, "POST", f"/{team.id}/adjust",
                                 json_body={"text": form.text, "actor": user.name or ""})
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/adjust/gaps", dependencies=[Depends(_enabled)])
async def fill_gaps(request: Request, team_id: str, user=Depends(get_verified_user)):
    """「让团队补上」: the acceptance's gaps go back to work, at once (``added``) or once the lead has
    written the tasks (its change entry, ``thinking``)."""
    team, target = await _running_target(request, team_id, user)
    try:
        result = await hermes_call(target, "POST", f"/{team.id}/adjust/gaps", json_body={"actor": user.name or ""},
                                   timeout=60)
    except TeamsError as exc:
        _raise(exc)
    _reopened(team, result)
    return result


@router.post("/{team_id}/change/{change_id}/{action}", dependencies=[Depends(_enabled)])
async def decide_change(request: Request, team_id: str, change_id: str, action: Literal["apply", "discard"],
                        user=Depends(get_verified_user)):
    import re

    if not re.match(r"^[0-9a-f]{8}$", change_id or ""):
        raise HTTPException(status_code=404, detail="提案不存在")
    team, target = await _running_target(request, team_id, user)
    try:
        result = await hermes_call(target, "POST", f"/{team.id}/change/{change_id}/{action}",
                                   json_body={"actor": user.name or ""}, timeout=60)
    except TeamsError as exc:
        _raise(exc)
    _reopened(team, result)
    return result


@router.post("/{team_id}/tasks/{task_id}/diagnosis/{action}", dependencies=[Depends(_enabled)])
async def task_diagnosis(request: Request, team_id: str, task_id: str, action: Literal["apply", "again"],
                         user=Depends(get_verified_user)):
    """Apply the lead's suggestion for a failed task, or have it look again."""
    team, target = await _running_target(request, team_id, user)
    try:
        return await hermes_call(target, "POST", f"/{team.id}/tasks/{_task_id(task_id)}/diagnosis/{action}",
                                 json_body={"actor": user.name or ""}, timeout=60)
    except TeamsError as exc:
        _raise(exc)


class PushForm(BaseModel):
    what: Literal["branch", "base"]


class DeployForm(BaseModel):
    cleanup: Optional[bool] = True
    codex_review: Optional[bool] = None


class AutoDeployForm(BaseModel):
    enabled: bool


@router.get("/{team_id}/changes", dependencies=[Depends(_enabled)])
async def get_changes(request: Request, team_id: str, user=Depends(get_verified_user)):
    """A team that worked on a project: its branch, commits and changed files."""
    team, target = await _running_target(request, team_id, user)
    try:
        return await hermes_call(target, "GET", f"/{team.id}/changes", timeout=40)
    except TeamsError as exc:
        _raise(exc)


@router.get("/{team_id}/changes/diff", dependencies=[Depends(_enabled)])
async def get_change_diff(request: Request, team_id: str, path: str, user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    if not path or len(path) > 1000 or "\x00" in path:
        raise HTTPException(status_code=400, detail="路径不对")
    try:
        return await hermes_call(target, "GET", f"/{team.id}/changes/diff", params={"path": path}, timeout=40)
    except TeamsError as exc:
        _raise(exc)


def _allow_release(team):
    if (team.meta or {}).get("delivery_policy") == "analysis":
        raise HTTPException(409, "仅分析任务不能发布，请另建开发任务")


@router.post("/{team_id}/changes/merge", dependencies=[Depends(_enabled)])
async def merge_changes(request: Request, team_id: str, user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    _allow_release(team)
    try:
        return await hermes_call(target, "POST", f"/{team.id}/changes/merge", json_body={}, timeout=120)
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/changes/push", dependencies=[Depends(_enabled)])
async def push_changes(request: Request, team_id: str, form: PushForm, user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    _allow_release(team)
    try:
        return await hermes_call(target, "POST", f"/{team.id}/changes/push", json_body={"what": form.what}, timeout=200)
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/changes/discard", dependencies=[Depends(_enabled)])
async def discard_changes(request: Request, team_id: str, user=Depends(get_verified_user)):
    team, target = await _running_target(request, team_id, user)
    try:
        discarded = await hermes_call(target, "POST", f"/{team.id}/changes/discard", json_body={}, timeout=120)
    except TeamsError as exc:
        _raise(exc)
    _release_decided(team)
    return discarded


@router.post("/{team_id}/changes/deploy", dependencies=[Depends(_enabled)])
async def deploy_changes(request: Request, team_id: str, form: DeployForm, user=Depends(get_verified_user)):
    """One-click [Codex review] → merge → push → CI → deploy → cleanup → [verify] (async, 202)."""
    team, target = await _running_target(request, team_id, user)
    _allow_release(team)
    payload: dict = {"cleanup": form.cleanup}
    if form.codex_review is not None:
        payload["codex_review"] = form.codex_review
    try:
        started = await hermes_call(target, "POST", f"/{team.id}/changes/deploy",
                                    json_body=payload, timeout=60)
    except TeamsError as exc:
        _raise(exc)
    _release_decided(team)
    return started


def _release_decided(team) -> None:
    """The user just decided what a held release waited for: no longer 「等你处理」, and read again."""
    progress = {k: v for k, v in ((team.meta or {}).get("progress") or {}).items() if k != "release"}
    AgentTeams.update(team.id, team.user_id, meta_patch={"settled": False, **({"progress": progress} if progress else {})})


@router.post("/{team_id}/changes/rollback", dependencies=[Depends(_enabled)])
async def rollback_changes(request: Request, team_id: str, user=Depends(get_verified_user)):
    """Take what the team released back out of the base branch and redeploy (async, 202)."""
    team, target = await _running_target(request, team_id, user)
    _allow_release(team)
    try:
        return await hermes_call(target, "POST", f"/{team.id}/changes/rollback", json_body={}, timeout=60)
    except TeamsError as exc:
        _raise(exc)


@router.post("/{team_id}/changes/auto-deploy", dependencies=[Depends(_enabled)])
async def set_auto_deploy(request: Request, team_id: str, form: AutoDeployForm, user=Depends(get_verified_user)):
    """Toggle auto-deploy before approval or while the team runs."""
    team = _own(team_id, user)
    if form.enabled:
        _allow_release(team)
    if team.status == "running":
        try:
            target = await hermes_target(request, user)
            await hermes_call(target, "POST", f"/{team.id}/changes/auto-deploy",
                              json_body={"enabled": form.enabled}, timeout=30)
        except TeamsError as exc:
            _raise(exc)
    AgentTeams.update(team.id, user.id, meta_patch={"auto_deploy": bool(form.enabled)})
    return {"auto_deploy": bool(form.enabled)}


_PASS_HEADERS = ("Content-Type", "Content-Disposition", "Cache-Control", "Content-Security-Policy")


def _safe_workspace_path(path: str) -> bool:
    """A relative path inside the team's workspace. quote() leaves "/" and "." alone
    and the HTTP client normalises "..", so "../../x" or "/x" would leave the
    /v1/halo-teams/<id>/files/ prefix on the Hermes side: refused here."""
    if not path or len(path) > 1000 or "\x00" in path or "\\" in path:
        return False
    if path.startswith("/"):
        return False
    return all(segment not in ("..", ".") for segment in path.split("/"))


@router.get("/{team_id}/files/{path:path}", dependencies=[Depends(_enabled)])
async def get_file(request: Request, team_id: str, path: str, user=Depends(get_verified_user)):
    """A file from the team's workspace (images in the conclusion load through here with the
    session cookie). Confinement to the workspace is enforced by Hermes; HTML comes back as text."""
    from urllib.parse import quote

    from fastapi.responses import Response

    team, target = await _running_target(request, team_id, user)
    if not _safe_workspace_path(path):
        raise HTTPException(status_code=404, detail="文件不存在")
    try:
        data, headers = await hermes_file(target, f"/{team.id}/files/{quote(path)}")
    except TeamsError as exc:
        _raise(exc)
    out = {k: headers[k] for k in _PASS_HEADERS if headers.get(k)}
    out["X-Content-Type-Options"] = "nosniff"
    media = out.pop("Content-Type", "application/octet-stream")
    return Response(content=data, media_type=media, headers=out)


def _task_id(task_id: str) -> str:
    import re

    if not re.match(r"^t_[0-9a-f]{4,32}$", task_id or ""):
        raise HTTPException(status_code=404, detail="任务不存在")
    return task_id


# --- Hermes calling back --------------------------------------------------------------------------
# Hermes (the halowebui-teams plugin) starts and approves teams for a user from Telegram. It
# proves who it is with the key HaloWebUI itself uses to call that user's Hermes (the API key of
# the user's Hermes connection) and names the user in X-Halo-Owner; the team is then theirs, with
# the same plan / approval flow as in the browser. Only the steps before execution live here:
# once a team runs, Hermes drives it on its own board.

_HERMES_AUTH_TTL = 60
_hermes_auth_cache: dict = {}


class HermesCreateForm(BaseModel):
    vault_mode: TeamVaultMode = "legacy"
    goal: str = Field(min_length=1, max_length=GOAL_MAX_CHARS)
    origin: dict = Field(default_factory=dict)
    auto_start: bool = False
    auto_deploy: bool = False
    delivery_policy: Literal["", "auto", "manual", "analysis"] = ""
    # ``/team …`` / ``/team 多模型 …`` / ``/work …`` from Telegram / QQ: the same templates as the browser's.
    workflow: Literal["auto", "dev_pipeline", "work"] = "auto"
    work_preset: Literal["", "deep", "fast"] = ""
    # ``/work cchclaude …``: the runner the user named for its family (no fallback inside it).
    runner_prefs: dict[str, str] = Field(default_factory=dict)


async def _hermes_caller(request: Request):
    _enabled()
    return await _authenticated_hermes_caller(request)


async def _authenticated_hermes_caller(request: Request):
    key = (request.headers.get("X-Hermes-Key") or "").strip()
    owner = (request.headers.get("X-Halo-Owner") or "").strip()
    denied = HTTPException(status_code=401, detail="unauthorized")
    if not key or not owner or len(owner) > 64 or len(key) > 512:
        raise denied
    user = Users.get_user_by_id(owner)
    if user is None:
        raise denied
    now = time.monotonic()
    cached = _hermes_auth_cache.get(owner)
    if cached and cached[0] > now:
        target = cached[1]
    else:
        try:
            target = await hermes_target(request, user)
        except TeamsError:
            raise denied
        _hermes_auth_cache[owner] = (now + _HERMES_AUTH_TTL, target)
    expected = target.headers.get("Authorization") or ""
    if not expected or not hmac.compare_digest(expected.encode(), f"Bearer {key}".encode()):
        _hermes_auth_cache.pop(owner, None)
        raise denied
    return user, target


_image_import_locks = [asyncio.Lock() for _ in range(32)]


@router.post("/hermes/images")
async def import_hermes_image(request: Request, form: HermesImageForm, caller=Depends(_authenticated_hermes_caller)):
    user, target = caller
    chat_id = ""
    team_id = ""
    # API sessions use HaloWebUI chat ids. Resolve ownership from the saved chat,
    # never trust an arbitrary owner id supplied in an image's metadata.
    chat = None
    if form.platform == "api_server":
        for candidate in (form.chat_id, form.session_id):
            if candidate:
                chat = Chats.get_chat_by_id(candidate)
                if chat is not None:
                    break
    if chat is not None:
        if chat.user_id != user.id:
            owner = Users.get_user_by_id(chat.user_id)
            if owner is None:
                raise HTTPException(403, "Image owner unavailable")
            try:
                owner_target = await hermes_target(request, owner)
            except TeamsError:
                raise HTTPException(403, "Image owner unavailable") from None
            if not hmac.compare_digest(owner_target.headers.get("Authorization", "").encode(),
                                       target.headers.get("Authorization", "").encode()):
                raise HTTPException(403, "Image belongs to another Hermes connection")
            user = owner
        # A video studio chat's keyframes and drafts are working material for the video,
        # not pictures to keep: acknowledge them so Hermes' outbox lets go, store nothing.
        if (chat.meta or {}).get(VIDEO_CHAT_META_KEY):
            return {"stored": True, "skipped": "video_studio"}
        chat_id = chat.id
    if form.team_id:
        team = AgentTeams.get(form.team_id, user.id)
        # A deleted team must not strand a successfully generated image. Only
        # attach navigation when this caller still owns the referenced team.
        team_id = team.id if team else ""
    async with _image_import_locks[int(form.event_id[:2], 16) % len(_image_import_locks)]:
        return await asyncio.to_thread(store_image, form, user.id, chat_id=chat_id, team_id=team_id)


def _clean_origin(origin: dict) -> Optional[dict]:
    if not isinstance(origin, dict):
        return None
    out = {k: str(origin.get(k) or "").strip()[:64] for k in ("platform", "chat_id", "user_id", "thread_id")}
    out = {k: v for k, v in out.items() if v}
    return out if out.get("platform") else None


@router.get("/hermes/teams")
async def hermes_list(request: Request, caller=Depends(_hermes_caller)):
    user, target = caller
    return {"teams": _with_stages(*await _fresh_list(request, user, target=target))}


@router.post("/hermes/teams")
async def hermes_create(request: Request, form: HermesCreateForm, caller=Depends(_hermes_caller)):
    user, target = caller
    goal = form.goal.strip()
    if not goal:
        raise HTTPException(status_code=400, detail="请写下要协作完成的目标")
    title = default_title(goal)
    if form.vault_mode == "reference":
        goal = reference_goal(goal, user, GOAL_MAX_CHARS)
    return public_team(await _start(request, user, goal, target, origin=_clean_origin(form.origin),
                                    vault_mode=form.vault_mode, title=title,
                                    auto_start=form.auto_start, auto_deploy=form.auto_deploy, delivery_policy=form.delivery_policy,
                                    workflow=form.workflow, work_preset=form.work_preset,
                                    runner_prefs=form.runner_prefs,
                                    access=AssistantAccess(request, user)))


@router.get("/hermes/teams/{team_id}")
async def hermes_get(request: Request, team_id: str, caller=Depends(_hermes_caller)):
    user, target = caller
    team, _snap, _err = await reconcile(_own(team_id, user), None)
    return public_team(team)


@router.post("/hermes/teams/{team_id}/sync")
async def hermes_sync(request: Request, team_id: str, caller=Depends(_hermes_caller)):
    """Hermes changed a running team on its own (a change applied from Telegram reopened it):
    read its live state now, so the list shows it at work again."""
    user, target = caller
    team, _snap, _err = await reconcile(_own(team_id, user), target)
    return public_team(team, with_plan=False)


class ConcludedForm(BaseModel):
    # Hermes tells Telegram about this team's finish itself: no away push from here.
    telegram: bool = False


@router.post("/hermes/teams/{team_id}/concluded")
async def hermes_concluded(request: Request, team_id: str, form: ConcludedForm, caller=Depends(_hermes_caller)):
    """The lead has written the team's conclusion: it goes into the chat the team came from (and
    its picture, if drawn, into the image studio gallery)."""
    user, target = caller
    team, snap, _err = await reconcile(_own(team_id, user), target)
    if team.status != "running":
        return {"posted": False, "reason": "not running"}
    await illustration_to_gallery(request, team, target, snapshot_illustration(snap))
    try:
        return await concluded(request, team, target, telegram=form.telegram)
    except TeamsError as exc:
        _raise(exc)


@router.post("/hermes/teams/{team_id}/illustrated")
async def hermes_illustrated(request: Request, team_id: str, caller=Depends(_hermes_caller)):
    """The result's picture is drawn: a copy goes into the owner's image studio gallery, and the
    result's reply in the chat gets it too."""
    user, target = caller
    team, snap, _err = await reconcile(_own(team_id, user), target)
    if team.status != "running":
        return {"added": False, "reason": "not running"}
    result = await illustration_to_gallery(request, team, target, snapshot_illustration(snap))
    try:
        await refresh_reply(team, await read_conclusion(target, team))
    except Exception:  # noqa: BLE001 — the picture is on the result page either way
        log.warning("teams: reply of team %s did not get its picture", team.id, exc_info=True)
    return result


@router.post("/hermes/teams/{team_id}/vault-archived")
async def hermes_vault_archived(team_id: str, caller=Depends(_hermes_caller)):
    """Keep the chat reply in sync when Obsidian finishes after the conclusion was sent."""
    user, target = caller
    team, _snap, _err = await reconcile(_own(team_id, user), target)
    if team.status != "running":
        return {"refreshed": False, "reason": "not running"}
    try:
        return {"refreshed": await refresh_reply(team, await read_conclusion(target, team))}
    except Exception:
        log.warning("teams: vault archive status did not refresh the reply of %s", team.id, exc_info=True)
        return {"refreshed": False}


@router.post("/hermes/teams/{team_id}/knowledge")
async def hermes_knowledge(request: Request, team_id: str, caller=Depends(_hermes_caller)):
    """「存入知识库」 from Telegram: Obsidian (「知识库」) for an admin, as the web page does."""
    user, target = caller
    team = _own(team_id, user)
    if team.status != "running":
        raise HTTPException(status_code=409, detail="这个协作任务还没有开始执行")
    try:
        if user.role == "admin" and team_vault_mode(team.meta) != "legacy":
            raise HTTPException(status_code=403, detail="本次协作已关闭 Obsidian 写回")
        if user.role == "admin" and vault_dir() is not None:
            return await save_to_vault(target, team)
        return await save_to_knowledge(request, user, team, target)
    except TeamsError as exc:
        _raise(exc)


def _notice_team(team_id, user, form):
    team = _own(team_id, user)
    revision = (team.meta or {}).get("tg_plan_revision")
    if (revision or getattr(form, "plan_revision", None)) and revision != getattr(form, "plan_revision", None):
        raise HTTPException(status_code=409, detail="计划已更新，旧卡片未执行，请查看新计划")
    return team


@router.post("/hermes/teams/{team_id}/approve")
async def hermes_approve(request: Request, team_id: str, form: Optional[PlanNoticeForm] = None, caller=Depends(_hermes_caller)):
    user, target = caller
    return public_team(await _approve(_notice_team(team_id, user, form), user, target, AssistantAccess(request, user)))


@router.post("/hermes/teams/{team_id}/cancel")
async def hermes_cancel(request: Request, team_id: str, form: Optional[PlanNoticeForm] = None, caller=Depends(_hermes_caller)):
    user, _target = caller
    return public_team(_cancel(_notice_team(team_id, user, form), user))


@router.post("/hermes/teams/{team_id}/continue")
async def hermes_continue(team_id: str, caller=Depends(_hermes_caller)):
    """「接着做」 on a stopped team's Telegram card."""
    user, target = caller
    team = _own(team_id, user)
    if team.status != "running":
        raise HTTPException(status_code=409, detail="这个协作任务还没有开始执行")
    return await _continue(team, target, user)


@router.post("/hermes/teams/{team_id}/stop")
async def hermes_stop(team_id: str, caller=Depends(_hermes_caller)):
    """「停止」 a team at work from Telegram or QQ."""
    user, target = caller
    team = _own(team_id, user)
    if team.status != "running":
        raise HTTPException(status_code=409, detail="这个协作任务还没有开始执行")
    return await _stop(team, target, user)


@router.post("/hermes/teams/{team_id}/replan")
async def hermes_replan(request: Request, team_id: str, form: ReplanForm, caller=Depends(_hermes_caller)):
    user, target = caller
    return public_team(_replan(_notice_team(team_id, user, form), user, target, form.feedback, form.project,
                               access=AssistantAccess(request, user)))
