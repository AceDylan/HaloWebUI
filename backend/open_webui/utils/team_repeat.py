"""协作台「再来一次」与定时: a team as a template for new runs.

再来一次 makes a new team with the goal, the plan (members, their runners and models, tasks)
and the settings (lead model, project, preferred assistants, input files) of one that ran
before — no new planning. It waits for approval, or starts at once (「直接开始」). Assistants
the first run created or upgraded are not made again: the plan keeps what approval did then
(``assistants_applied``). A project team gets its own ``halo/…`` branch at approval as usual.

定时 runs 再来一次 (直接开始) every day / week / month at a time in the owner's time zone
(models/agent_team_schedules.py). A sweep in this process looks for due schedules once a
minute; a run that was missed while the server was down starts once when it is back. An
occurrence is skipped while the previous scheduled run is still at work or waiting for
approval, so runs never pile up.
"""

import asyncio
import copy
import logging
import re
import time
from datetime import datetime, timedelta
from typing import Callable, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from open_webui.env import SRC_LOG_LEVELS
from open_webui.models.agent_team_schedules import AgentTeamScheduleModel, AgentTeamSchedules, rule_revision
from open_webui.models.agent_teams import AgentTeamModel, AgentTeams, bucket_of
from open_webui.utils.agent_teams import (
    ENABLE_AGENT_TEAMS,
    RETIRED_WORKFLOWS,
    AssistantAccess,
    StartUnconfirmed,
    TeamsError,
    auto_startable,
    hermes_target,
    reconcile,
    start_planning,
    start_team,
)

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

FREQS = ("daily", "weekly", "monthly")
DEFAULT_TZ = "Asia/Shanghai"
SWEEP_SECONDS = 60
PREVIOUS_CHECK_SECONDS = 4  # only on a due occurrence, never let an offline owner stall the sweep
TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
# The settings of the source team a new run keeps (see utils/agent_teams.py _start).
_KEPT_META = ("lead_model", "project", "assistants", "inputs", "auto_deploy", "delivery_policy", "workflow", "work_preset", "runner_prefs", "vault_mode")


# --- 再来一次 -------------------------------------------------------------------------------------


def repeatable(team: AgentTeamModel) -> bool:
    if team.status == "starting":  # the original board may already be executing
        return False
    plan = team.plan if isinstance(team.plan, dict) else {}
    return bool(plan.get("members")) and bool(plan.get("tasks"))


async def repeat_team(request, user, source: AgentTeamModel, *, auto_start: bool,
                      schedule_id: Optional[str] = None, operation_id: Optional[str] = None,
                      on_created: Optional[Callable[[str], None]] = None) -> AgentTeamModel:
    """A new team from ``source``: its own chat, the same plan, ready for approval (or started).
    A team of a retired template (``agent_teams.RETIRED_WORKFLOWS``) is planned afresh as the ``/work``
    profile that took its place; ``auto_start`` then starts it once that plan is ready."""
    from open_webui.utils import team_chats

    manual_id = AgentTeams.repeat_id(user.id, source.id, operation_id) if operation_id else None

    def receipt(existing):
        if bool((existing.meta or {}).get("auto_start")) != auto_start:
            raise TeamsError(409, "这次操作的启动方式已变化，请先查看已创建的协作")
        return existing

    # Recovery is a read: it also works while Hermes is unavailable or the source has changed.
    if manual_id:
        existing = AgentTeams.get(manual_id, user.id)
        if existing:
            return receipt(existing)
    if source.status == "starting":
        raise TeamsError(409, "原协作启动结果待核实，暂不另开任务；请查看原协作")
    if not repeatable(source):
        raise TeamsError(409, "这个协作还没有计划，不能再来一次")
    target = await hermes_target(request, user)
    settings = source.meta or {}
    meta = {key: copy.deepcopy(settings[key]) for key in _KEPT_META if key in settings}
    meta["repeat_of"] = source.id
    if schedule_id:
        meta["schedule_id"] = schedule_id
    if auto_start:
        meta["auto_start"] = True
    replan = meta.get("workflow") in RETIRED_WORKFLOWS
    if replan:
        meta.update(workflow="work", work_preset=RETIRED_WORKFLOWS[meta["workflow"]])
    if manual_id:
        team, claimed = AgentTeams.claim_repeat(manual_id, source, meta)
        if not claimed:
            return receipt(team)
    else:
        team = AgentTeams.insert(user.id, source.goal, None, source.title, meta=meta)
    if on_created:
        on_created(team.id)
    if replan:
        team = await team_chats.attach(request, user, team)
        start_planning(team, target, access=AssistantAccess(request, user))
        return team
    team = AgentTeams.update(team.id, user.id, expect_status=("planning",), status="plan_ready",
                             plan=copy.deepcopy(source.plan), title=source.title) or team
    team = await team_chats.attach(request, user, team)
    if auto_start and auto_startable(team.plan or {}):
        try:
            team = await start_team(team, target, AssistantAccess(request, user))
        except StartUnconfirmed:
            # This manual caller can open the actual team and reconcile it without dispatching again.
            if manual_id:
                return AgentTeams.get(team.id, user.id) or team
            raise  # the schedule sweep uses this exception for its occurrence receipt
        except TeamsError as exc:  # start_failed is recorded on the team, with the reason
            log.info("teams: the repeat %s of %s did not start (%s)", team.id, source.id, exc.detail)
            team = AgentTeams.get(team.id, user.id) or team
    return team


# --- 定时 ------------------------------------------------------------------------------------------


def zone(name: Optional[str]) -> ZoneInfo:
    try:
        return ZoneInfo(name or DEFAULT_TZ)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo(DEFAULT_TZ)


def validate_schedule(freq: str, at: str, weekday: Optional[int], day: Optional[int], tz: str) -> dict:
    """The stored fields of a schedule, or TeamsError(400) saying what is wrong."""
    if freq not in FREQS:
        raise TeamsError(400, "频率只能是每天、每周或每月")
    if not TIME_RE.match(at or ""):
        raise TeamsError(400, "时间要写成 HH:MM")
    if freq == "weekly" and (weekday is None or not 0 <= weekday <= 6):
        raise TeamsError(400, "每周要选星期几")
    if freq == "monthly" and (day is None or not 1 <= day <= 28):
        raise TeamsError(400, "每月只能选 1–28 号")
    return {"freq": freq, "time": at, "weekday": weekday if freq == "weekly" else None,
            "day": day if freq == "monthly" else None, "tz": zone(tz).key}


def next_run_at(schedule, after: float) -> int:
    """The first occurrence strictly after ``after`` (a timestamp)."""
    tz = zone(schedule.tz)
    hour, minute = (int(part) for part in schedule.time.split(":"))
    start = datetime.fromtimestamp(after, tz).date()
    for offset in range(0, 62):
        date = start + timedelta(days=offset)
        if schedule.freq == "weekly" and date.weekday() != schedule.weekday:
            continue
        if schedule.freq == "monthly" and date.day != schedule.day:
            continue
        at = datetime(date.year, date.month, date.day, hour, minute, tzinfo=tz).timestamp()
        if at > after:
            return int(at)
    raise ValueError(f"no occurrence for schedule {schedule}")  # pragma: no cover - 62 days cover a month


def describe(schedule) -> str:
    """每天 09:00 / 每周一 09:00 / 每月 1 号 09:00"""
    if schedule.freq == "weekly":
        return f"每周{'一二三四五六日'[schedule.weekday or 0]} {schedule.time}"
    if schedule.freq == "monthly":
        return f"每月 {schedule.day} 号 {schedule.time}"
    return f"每天 {schedule.time}"


def public_schedule(schedule: Optional[AgentTeamScheduleModel]) -> Optional[dict]:
    if schedule is None:
        return None
    out = schedule.model_dump(exclude={"user_id", "id", "created_at", "updated_at"})
    out["schedule_id"] = schedule.id
    out["rule_revision"] = rule_revision(schedule)
    out["label"] = describe(schedule)
    return out


def busy(team: Optional[AgentTeamModel]) -> bool:
    """Still at work or waiting for approval."""
    return team is not None and bucket_of(team.status, team.phase) in ("active", "review")


def recover_legacy_start(team: AgentTeamModel, schedule_id: Optional[str]) -> Optional[AgentTeamModel]:
    """Older clients could cancel an apparent start failure without contacting Hermes.
    An unknown receipt is still tied to that original board; a definitive failure isn't."""
    legacy_states = ("start_failed", "cancelled")
    if (not schedule_id or team.status not in legacy_states
            or AgentTeamSchedules.run_outcome(schedule_id, team.id) != "unknown"):
        return team
    return (AgentTeams.update(team.id, team.user_id, expect_status=legacy_states,
                              status="starting", error="上次启动结果待核实")
            or AgentTeams.get(team.id, team.user_id))


async def _previous_skip_reason(app, user, previous: Optional[AgentTeamModel], *,
                                missing_run_id: Optional[str] = None) -> Optional[str]:
    if previous and previous.status == "planning":
        # A linked pre-dispatch row can outlive the planning worker. Use the same guarded
        # local timeout as the detail page, not a new board lookup or an automatic retry.
        previous, _, _ = await reconcile(previous, None)
    if not missing_run_id and not busy(previous):
        return None
    still_busy = "上一次还没结束（或在等批准），这次跳过"
    if previous and previous.status not in ("running", "starting"):
        return still_busy  # planning or waiting for approval: don't dispatch another
    # The board lives on Hermes. Without someone visiting the team page, the local phase may
    # still be "running" long after completion. Check only this owner's last run, after claim.
    unverified = "未能确认上一次协作是否已结束，为避免重复运行，这次跳过"
    try:
        async with asyncio.timeout(PREVIOUS_CHECK_SECONDS):
            target = await hermes_target(_background_request(app), user)
            if missing_run_id:
                # Older versions allowed deleting a local start_failed row with an unknown
                # receipt. The owner-scoped original board is then our only evidence.
                from open_webui.utils.agent_teams import hermes_call

                snap = await hermes_call(target, "GET", f"/{missing_run_id}")
                live = snap.get("team") if isinstance(snap, dict) else None
                if not isinstance(live, dict) or live.get("team_id") != missing_run_id:
                    return unverified
                if live.get("phase") == "completed" or (live.get("phase") == "stopped" and live.get("stop_confirmed") is True):
                    return None
                return still_busy if live.get("phase") else unverified
            fresh, snap, error = await reconcile(previous, target)
    except (TeamsError, TimeoutError):
        return unverified
    except Exception:
        log.exception("teams: could not refresh previous scheduled team %s", missing_run_id or previous.id)
        return unverified
    live = snap.get("team") if isinstance(snap, dict) else None
    if error or not isinstance(live, dict) or not live.get("phase"):
        return unverified
    if live["phase"] in ("completed", "stopped") and fresh.phase == live["phase"] and not busy(fresh):
        return None
    return still_busy


def _background_request(app):
    from open_webui.utils.hermes_agent import _background_request as make

    return make(app)


async def run_schedule(app, schedule: AgentTeamScheduleModel, now: int) -> Optional[AgentTeamModel]:
    """Start one due occurrence (once: the claim moves it forward before anything runs)."""
    from open_webui.models.users import Users

    due = schedule.next_run_at
    following = next_run_at(schedule, now)
    if due is None or not AgentTeamSchedules.claim(schedule.id, due, following):
        return None

    def finish(outcome: str, detail: Optional[str] = None, **summary):
        AgentTeamSchedules.finish(schedule.id, due, following, outcome, detail, **summary)

    def link(team_id: str):
        if not AgentTeamSchedules.link_run(schedule.id, due, following, team_id):
            AgentTeams.update(team_id, schedule.user_id, expect_status=("planning",), status="cancelled")
            raise TeamsError(409, "定时已取消或变更，未派发")

    try:
        user = Users.get_user_by_id(schedule.user_id)
        source = AgentTeams.get(schedule.team_id, schedule.user_id)
        if user is None or source is None:
            finish("failed", "原来的协作已删除，定时已停用", enabled=False)
            return None
        # A previous worker may have linked its run after due() read this schedule.
        current = AgentTeamSchedules.get_for_team(schedule.team_id, schedule.user_id)
        if not current or current.id != schedule.id or current.next_run_at != following:
            finish("skipped", "定时已变更，这次跳过")
            return None
        previous = AgentTeams.get(current.last_team_id, schedule.user_id) if current.last_team_id else None
        if previous:
            previous = recover_legacy_start(previous, current.id)
        missing_run_id = None
        if (previous is None and current.last_team_id
                and AgentTeamSchedules.run_outcome(current.id, current.last_team_id) in (None, "unknown")):
            missing_run_id = current.last_team_id
        skip_reason = await _previous_skip_reason(app, user, previous, missing_run_id=missing_run_id)
        if skip_reason:
            finish("skipped", skip_reason)
            return None
        team = await repeat_team(_background_request(app), user, source, auto_start=True,
                                 schedule_id=schedule.id, on_created=link)
    except StartUnconfirmed:
        finish("unknown", "未收到明确的启动结果；不会自动重试本次", last_run_at=now)
        return None
    except TeamsError as exc:
        finish("failed", exc.detail, last_run_at=now)
        return None
    except Exception:
        log.exception("teams: scheduled occurrence %s/%s did not confirm its result", schedule.id, due)
        finish("unknown", "本次启动结果待核实；不会自动重试本次", last_run_at=now)
        return None
    outcome, detail = "unknown", None
    if team.status == "running":
        outcome = "started"
    elif team.status in ("start_failed", "plan_failed"):
        outcome, detail = "failed", team.error or "启动失败"
    elif team.status == "plan_ready":
        outcome, detail = "waiting", "有成员现在没有可用的执行器，这次的计划在等你批准"
    elif team.status == "planning":
        outcome, detail = "planning", "已创建协作，正在制定计划"
    finish(outcome, detail, last_run_at=now, last_team_id=team.id)
    return team


async def run_due_schedules(app, now: Optional[int] = None) -> int:
    now = int(now or time.time())
    started = 0
    for schedule in AgentTeamSchedules.due(now):
        try:
            if await run_schedule(app, schedule, now):
                started += 1
        except Exception:  # one broken schedule must not stop the others
            log.exception("teams: scheduled run of %s failed", schedule.team_id)
    return started


async def periodic_team_schedules(app) -> None:
    if not ENABLE_AGENT_TEAMS:
        return
    await asyncio.sleep(30)  # let the app finish starting (models, Hermes connection)
    while True:
        try:
            await run_due_schedules(app)
        except Exception:
            log.exception("teams: schedule sweep failed")
        await asyncio.sleep(SWEEP_SECONDS)
