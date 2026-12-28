"""跨项目协作: one goal over several repositories (utils/team_groups.py moves a group on; its parts are ordinary
teams, with everything the /teams API offers for them)."""

import asyncio
import logging
import time
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from open_webui.models.agent_team_groups import OVER, WORKING, AgentProjectSets, AgentTeamGroups
from open_webui.models.agent_teams import AgentTeams
from open_webui.utils.agent_teams import (
    FEEDBACK_MAX_CHARS,
    GOAL_MAX_CHARS,
    INPUT_FILES_MAX,
    TeamsError,
    hermes_call,
    hermes_target,
    input_files,
)
from open_webui.utils.auth import get_verified_user
from open_webui.utils.team_groups import (
    ACCEPTANCE,
    MAX_PARALLEL,
    _save,
    brief_group,
    can_continue,
    continued,
    files_of,
    items_of,
    keep,
    kick,
    load,
    lock_of,
    mark_seen,
    new_title,
    plan_job,
    projects_of,
    public_group,
    release_order,
    why_not_continue,
    with_files,
)
from open_webui.utils.vault_notes import TeamVaultMode
from open_webui.routers.answers import cursor_of, parse_cursor
from open_webui.routers.teams import _enabled, _hermes_caller, _raise, clean_runner_prefs, continue_team
from pydantic import BaseModel, Field

log = logging.getLogger(__name__)
router = APIRouter(dependencies=[Depends(_enabled)])

MAX_PROJECTS = 8
MAX_SETS = 20
PAGE_SIZE = 10


class CreateGroupForm(BaseModel):
    goal: str = Field(min_length=1, max_length=GOAL_MAX_CHARS)
    projects: list[str] = Field(min_length=2, max_length=MAX_PROJECTS)
    max_parallel: int = Field(default=3, ge=1, le=MAX_PARALLEL)
    # after the joint acceptance passed: release by itself instead of waiting for a press
    auto_release: bool = False
    workflow: Literal["auto", "work"] = "work"
    work_preset: Literal["", "deep", "fast"] = ""
    lead_model: Optional[str] = Field(default=None, max_length=120)
    runner_prefs: dict[str, str] = Field(default_factory=dict)
    vault_mode: TeamVaultMode = "legacy"
    # Files uploaded with the goal (their ids): the plan says which repository gets which.
    files: list[str] = Field(default_factory=list, max_length=INPUT_FILES_MAX)


class GroupProject(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    path: str = Field(min_length=1, max_length=500)
    goal: str = Field(default="", max_length=3000)
    depends_on: list[str] = Field(default_factory=list, max_length=MAX_PROJECTS)
    skip: bool = False
    reason: str = Field(default="", max_length=300)
    # which of the group's files its team gets; None (a page from before): as the plan had it
    files: Optional[list[str]] = Field(default=None, max_length=INPUT_FILES_MAX)


class GroupPlanForm(BaseModel):
    revision: int
    contract: str = Field(default="", max_length=4000)
    acceptance: list[str] = Field(default_factory=list, max_length=10)
    projects: list[GroupProject] = Field(min_length=2, max_length=MAX_PROJECTS)
    max_parallel: Optional[int] = Field(default=None, ge=1, le=MAX_PARALLEL)
    auto_release: Optional[bool] = None


class ReplanGroupForm(BaseModel):
    feedback: str = Field(default="", max_length=FEEDBACK_MAX_CHARS)


class GroupControlForm(BaseModel):
    action: Literal["pause", "resume", "stop", "continue"]


class PartForm(BaseModel):
    # retry: do this repository again from the start · skip: go on without it · rework: ask its team for more
    action: Literal["retry", "skip", "rework"]
    text: str = Field(default="", max_length=2000)


class AcceptanceForm(BaseModel):
    # again: check once more · override: good enough, go on · rework: send what it found back to the repositories
    action: Literal["again", "override", "rework"]
    # again: who checks this time ("" = the usual one); kept for the checks after it
    runner: Optional[str] = Field(default=None, max_length=40)


class ReleaseForm(BaseModel):
    # start / retry: release what is not released yet, in order · finish: leave the rest as it is
    action: Literal["start", "retry", "finish"]


class RollbackForm(BaseModel):
    projects: list[str] = Field(default_factory=list, max_length=MAX_PROJECTS)


class ProjectSetForm(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    projects: list[str] = Field(min_length=2, max_length=MAX_PROJECTS)


def _own(group_id: str, user):
    group = AgentTeamGroups.get(group_id, user.id)
    if group is None:
        raise HTTPException(status_code=404, detail="跨项目协作不存在")
    return group


async def _target(request: Request, user):
    try:
        return await hermes_target(request, user)
    except TeamsError as exc:
        _raise(exc)


async def _change(request: Request, user, group_id: str, fn, target=None):
    """Run *fn(group)* on the group as it is now, one at a time, then move it on."""
    target = target or await _target(request, user)
    async with lock_of(group_id):
        group = _own(group_id, user)
        try:
            group = await fn(group, target)
        except TeamsError as exc:
            _raise(exc)
    kick(request, user, target, group_id)
    return public_group(group)


def _expect(group, *statuses: str):
    if group.status not in statuses:
        raise TeamsError(409, "跨项目协作的状态已变化，请刷新后再操作")


# --- 项目组 (saved sets of repositories) ----------------------------------------------------------------------

def _public_set(row) -> dict:
    return {"id": row.id, "name": row.name, "projects": row.projects}


@router.get("/sets")
async def list_sets(user=Depends(get_verified_user)):
    return {"sets": [_public_set(row) for row in AgentProjectSets.list_for_user(user.id)]}


@router.put("/sets")
async def save_set(form: ProjectSetForm, user=Depends(get_verified_user)):
    name = form.name.strip()
    projects = list(dict.fromkeys(p.strip() for p in form.projects if p.strip()))
    if not name or len(projects) < 2:
        raise HTTPException(status_code=400, detail="项目组要有名字，并且至少选两个仓库")
    known = AgentProjectSets.list_for_user(user.id)
    if len(known) >= MAX_SETS and all(row.name != name for row in known):
        raise HTTPException(status_code=409, detail=f"最多存 {MAX_SETS} 个项目组")
    return _public_set(AgentProjectSets.save(user.id, name, projects))


@router.delete("/sets/{set_id}")
async def delete_set(set_id: str, user=Depends(get_verified_user)):
    if not AgentProjectSets.delete(set_id, user.id):
        raise HTTPException(status_code=404, detail="项目组不存在")
    return {"ok": True}


# --- groups --------------------------------------------------------------------------------------------------

@router.get("/")
async def list_groups(limit: int = PAGE_SIZE, before: Optional[str] = None, q: Optional[str] = None,
                      user=Depends(get_verified_user)):
    """``{groups, next, total}``: every group that is not over, then a page of the ended ones, newest first;
    with ``before`` (the ``next`` of the page before, null at the end) only the ended ones after it.
    ``q`` looks in the title and the goal. ``total`` comes with the first page."""
    at = parse_cursor(before)
    ended, more = AgentTeamGroups.ended_page_for_user(user.id, limit=max(1, min(limit, 100)), before=at, query=q)
    unfinished = AgentTeamGroups.open_for_user(user.id, query=q) if at is None else []
    return {
        "groups": [brief_group(group) for group in (*unfinished, *ended)],
        "next": cursor_of({"id": ended[-1].id, "updated_at": ended[-1].updated_at}) if more else None,
        "total": len(unfinished) + AgentTeamGroups.count_ended_for_user(user.id, query=q) if at is None else None,
    }


@router.post("/")
async def create_group(request: Request, form: CreateGroupForm, user=Depends(get_verified_user)):
    goal, projects = form.goal.strip(), list(dict.fromkeys(p.strip() for p in form.projects if p.strip()))
    if not goal:
        raise HTTPException(status_code=400, detail="请写下要协作完成的目标")
    if len(projects) < 2:
        raise HTTPException(status_code=400, detail="跨项目协作至少选两个仓库")
    target = await _target(request, user)
    settings = {"projects": projects, "max_parallel": form.max_parallel, "auto_release": form.auto_release,
                "workflow": form.workflow, "work_preset": form.work_preset if form.workflow == "work" else "",
                "lead_model": (form.lead_model or "").strip(), "runner_prefs": clean_runner_prefs(form.runner_prefs)}
    inputs = input_files(form.files, user)
    if form.files and len(inputs) < len(set(form.files)):
        raise HTTPException(status_code=404, detail="有附件找不到（没上传成功，或不是你的文件）")
    if inputs:
        settings["inputs"] = inputs
    if form.vault_mode != "legacy":
        settings["vault_mode"] = form.vault_mode if user.role == "admin" else "off"
    group = AgentTeamGroups.insert(user.id, goal, new_title(goal), settings)
    keep(plan_job(group, target))
    return public_group(group)


@router.get("/{group_id}")
async def get_group(request: Request, group_id: str, user=Depends(get_verified_user)):
    group = _own(group_id, user)
    mark_seen(group_id)
    if group.status in ("planning", "plan_ready", "plan_failed", "cancelled"):
        return public_group(group)
    return public_group(group, await load(group, await _target(request, user)))


@router.put("/{group_id}/plan")
async def edit_plan(request: Request, group_id: str, form: GroupPlanForm, user=Depends(get_verified_user)):
    async def run(group, target):
        _expect(group, "plan_ready")
        if group.revision != form.revision:
            raise TeamsError(409, "计划刚在别处改过，请刷新后再保存")
        plan = {**(group.plan or {}), "contract": form.contract, "acceptance": form.acceptance,
                "projects": [{**p.model_dump(exclude={"files"}), "name": p.key} for p in form.projects]}
        checked = await hermes_call(target, "POST", "/groups/check", json_body={"plan": plan})
        if not isinstance(checked, dict) or not checked.get("ok"):
            raise TeamsError(400, str((checked or {}).get("error") or "计划没通过检查"))
        settings = dict(group.settings or {})
        if form.max_parallel is not None:
            settings["max_parallel"] = form.max_parallel
        if form.auto_release is not None:
            settings["auto_release"] = form.auto_release
        kept = {k: v for k, v in (group.plan or {}).items() if k in ("title", "summary", "lead_model")}
        had = {p["key"]: p.get("files") or [] for p in projects_of(group)}
        chosen = {p.key: had.get(p.key, []) if p.files is None else p.files for p in form.projects}
        return _save(group, plan=with_files({**checked["plan"], **kept}, list(files_of(group)), chosen), settings=settings)

    return await _change(request, user, group_id, run)


@router.post("/{group_id}/replan")
async def replan(request: Request, group_id: str, form: ReplanGroupForm, user=Depends(get_verified_user)):
    target = await _target(request, user)

    async def run(group, target):
        _expect(group, "plan_ready", "plan_failed")
        previous = group.plan
        group = _save(group, status="planning", error=None)
        keep(plan_job(group, target, form.feedback.strip(), previous))
        return group

    async with lock_of(group_id):
        try:
            return public_group(await run(_own(group_id, user), target))
        except TeamsError as exc:
            _raise(exc)


@router.post("/{group_id}/approve")
async def approve(request: Request, group_id: str, user=Depends(get_verified_user)):
    async def run(group, _target):
        _expect(group, "plan_ready")
        blocked = [f"{p['key']}（{p['deploy_profile']['blocked']}）" for p in projects_of(group)
                   if not p.get("skip") and (p.get("deploy_profile") or {}).get("blocked")]
        if blocked and (group.settings or {}).get("auto_release"):
            raise TeamsError(409, "这些仓库现在发布不了，不能选自动发布：" + "；".join(blocked))
        return _save(group, status="running", approved_at=int(time.time()), error=None)

    return await _change(request, user, group_id, run)


@router.post("/{group_id}/cancel")
async def cancel(group_id: str, user=Depends(get_verified_user)):
    async with lock_of(group_id):
        group = _own(group_id, user)
        try:
            _expect(group, "planning", "plan_ready", "plan_failed")
            return public_group(_save(group, status="cancelled", finished_at=int(time.time())))
        except TeamsError as exc:
            _raise(exc)


@router.delete("/{group_id}")
async def delete_group(group_id: str, user=Depends(get_verified_user)):
    """Forget the group. What its teams made stays, each team can still be opened and removed by itself."""
    group = _own(group_id, user)
    if group.status not in (*OVER, "plan_ready", "plan_failed"):
        raise HTTPException(status_code=409, detail="还在进行中，先停止再删除")
    if not AgentTeamGroups.delete(group):
        raise HTTPException(status_code=409, detail="状态刚变过，请刷新")
    return {"ok": True}


@router.post("/{group_id}/control")
async def control(request: Request, group_id: str, form: GroupControlForm, user=Depends(get_verified_user)):
    """暂停 / 继续 / 停止整个协作: no new repository, acceptance or release starts, and the teams at work get the same.
    接着做 (``continue``): a stopped one goes on from where it stood, what is done stays done."""
    async def run(group, target):
        if form.action == "stop":
            _expect(group, *WORKING, "rejected", "release_failed")
            group = _save(group, status="stopped", state={"paused": False, "stopped_from": group.status}, finished_at=int(time.time()))
        elif form.action == "continue":
            _expect(group, "stopped")
            if not can_continue(group):
                raise TeamsError(409, "计划还没批准就停下了，没有可以接着做的，重新发起就行")
            group = continued(group)
        else:
            _expect(group, *WORKING, "rejected", "release_failed")
            group = _save(group, state={"paused": form.action == "pause"})
        parts = {**{k: i.get("team_id") for k, i in items_of(group).items()},
                 ACCEPTANCE: ((group.state or {}).get("acceptance") or {}).get("team_id")}
        teams = [t for t in (AgentTeams.get(i, user.id) for i in parts.values() if i) if t is not None]
        await asyncio.gather(*(_control_team(team, form.action, target, user) for team in teams))
        return group

    return await _change(request, user, group_id, run)


async def _control_team(team, action: str, target, user) -> None:
    """One part, best effort: one that cannot take it (finished, not reachable) keeps none of the others."""
    try:
        if action == "continue":
            if team.status == "running" and team.phase == "stopped" and not why_not_continue(team):
                await continue_team(team, target, user.name or "")
        elif team.status == "running" and team.phase not in ("completed", "stopped"):
            result = await hermes_call(target, "POST", f"/{team.id}/control", json_body={"action": action, "actor": user.name or ""})
            if action == "stop":
                sure = isinstance(result, dict) and result.get("state") == "stopped" and result.get("stop_confirmed") is True
                AgentTeams.update(team.id, user.id, phase="stopped" if sure else "attention",
                                  meta_patch={"stop_verification_pending": not sure}, **({"finished_at": int(time.time())} if sure else {}))
            else:
                AgentTeams.update(team.id, user.id, phase="paused" if action == "pause" else "running")
        elif action == "stop" and team.status in ("planning", "plan_ready", "plan_failed", "start_failed"):
            AgentTeams.update(team.id, user.id, expect_status=(team.status,), status="cancelled")
    except TeamsError as exc:
        log.info("team groups: %s of %s did not go through (%s)", action, team.id, exc.detail)


@router.post("/{group_id}/projects/{key}")
async def part_action(request: Request, group_id: str, key: str, form: PartForm, user=Depends(get_verified_user)):
    async def run(group, target):
        _expect(group, "running", "accepting", "accepted", "rejected", "release_failed")
        if key not in {p["key"] for p in projects_of(group)}:
            raise TeamsError(404, "没有这个仓库")
        item = items_of(group).get(key) or {}
        if form.action == "rework":
            if not form.text.strip():
                raise TeamsError(400, "写一下要改什么")
            if not item.get("team_id"):
                raise TeamsError(409, "这个仓库还没开始，直接改计划就行")
            change = {"rework": {"status": "asked", "text": form.text.strip()}, "release": None, "rollback": None}
        else:
            view = (await load(group, target)).get(key) or {}
            if view.get("state") not in ("failed", "stopped", "attention", "waiting", "quota") or view.get("releasing"):
                raise TeamsError(409, "这个仓库现在不用重做也不能跳过")
            team = view.get("team")
            if team is not None:
                await _control_team(team, "stop", target, user)  # never two teams on one repository's part
            change = ({"skipped": True} if form.action == "skip" else
                      {"team_id": None, "attempt": int(item.get("attempt") or 1) + (1 if item.get("team_id") else 0),
                       "seen": None, "rework": None, "release": None, "rollback": None})
        return _save(group, item=(key, change), status="running", finished_at=None)

    return await _change(request, user, group_id, run)


@router.post("/{group_id}/acceptance")
async def decide_acceptance(request: Request, group_id: str, form: AcceptanceForm, user=Depends(get_verified_user)):
    async def run(group, _target):
        check = (group.state or {}).get("acceptance") or {}
        if form.action == "again":
            _expect(group, "accepting", "accepted", "rejected")
            team = AgentTeams.get(check.get("team_id") or "", user.id)
            if team is not None:
                await _control_team(team, "stop", _target, user)
            runner = check.get("runner") if form.runner is None else form.runner
            return _save(group, status="accepting", state={"acceptance": {"attempt": check.get("attempt") or 0, **({"runner": runner} if runner else {})}})
        _expect(group, "rejected")
        if form.action == "override":
            return _save(group, status="accepted", state={"acceptance": {**check, "overridden": True}})
        issues = check.get("issues") or {}
        if not issues:
            raise TeamsError(409, "验收没有写清是哪个仓库的问题，请在对应的仓库里写明要改什么")
        items = {k: dict(v) for k, v in items_of(group).items()}
        for key, texts in issues.items():
            items[key] = {**(items.get(key) or {}), "release": None, "rollback": None, "rework": {
                "status": "asked", "text": "跨仓库联合验收发现要改：\n" + "\n".join(f"- {t}" for t in texts)}}
        return _save(group, status="running", state={"items": items})

    return await _change(request, user, group_id, run)


@router.post("/{group_id}/release")
async def release(request: Request, group_id: str, form: ReleaseForm, user=Depends(get_verified_user)):
    async def run(group, target):
        if form.action == "start":
            _expect(group, "accepted")
            return _save(group, status="releasing")
        _expect(group, "release_failed")
        if form.action == "finish":
            return _save(group, status="done", finished_at=int(time.time()))
        views = await load(group, target)
        items = {k: ({**v, "release": None, "rollback": None} if (views.get(k) or {}).get("state") in ("release_failed", "rollback_failed", "rolled_back") else v)
                 for k, v in items_of(group).items()}
        return _save(group, status="releasing", state={"items": items})

    return await _change(request, user, group_id, run)


@router.post("/{group_id}/rollback")
async def rollback(request: Request, group_id: str, form: RollbackForm, user=Depends(get_verified_user)):
    """Take releases back out: the chosen repositories (all released ones by default), the last released first."""
    async def run(group, target):
        _expect(group, "done", "release_failed", "stopped", "rolled_back")
        views = await load(group, target)
        out = [k for k in reversed(release_order(projects_of(group)))
               if ((views.get(k) or {}).get("snap") or {}).get("team", {}).get("can_rollback") and (not form.projects or k in form.projects)]
        if not out:
            raise TeamsError(409, "没有可以回滚的发布")
        items = {k: ({**v, "rollback": None} if k in out else v) for k, v in items_of(group).items()}
        return _save(group, status="rolling_back", state={"rollback": out, "items": items, "paused": False}, finished_at=None)

    return await _change(request, user, group_id, run)


# --- decided in Telegram (the Hermes plugin's group_cards.py) ------------------------------------------------

class DecideForm(BaseModel):
    """One press on the message that told the owner: the same steps as on the page."""

    action: Literal["approve", "cancel", "replan", "release", "retry_release", "finish", "again", "rework", "override"]
    feedback: str = Field(default="", max_length=FEEDBACK_MAX_CHARS)
    # what the message was about: a plan changed since, or a later acceptance, is not decided by it
    revision: Optional[int] = None
    attempt: Optional[int] = None


@router.post("/hermes/{group_id}/decide")
async def hermes_decide(request: Request, group_id: str, form: DecideForm, caller=Depends(_hermes_caller)):
    user, _target_ = caller
    group = _own(group_id, user)
    if form.action in ("approve", "cancel", "replan"):
        if form.revision is not None and form.revision != group.revision:
            raise HTTPException(status_code=409, detail="计划已经变过，请打开页面看最新的")
    elif form.attempt is not None and form.attempt != int(((group.state or {}).get("acceptance") or {}).get("attempt") or 0):
        raise HTTPException(status_code=409, detail="这是上一轮验收的消息，请看最新的")
    if form.action == "approve":
        return await approve(request, group_id, user)
    if form.action == "cancel":
        return await cancel(group_id, user)
    if form.action == "replan":
        return await replan(request, group_id, ReplanGroupForm(feedback=form.feedback), user)
    if form.action in ("release", "retry_release", "finish"):
        action = {"release": "start", "retry_release": "retry", "finish": "finish"}[form.action]
        return await release(request, group_id, ReleaseForm(action=action), user)
    return await decide_acceptance(request, group_id, AcceptanceForm(action=form.action), user)
