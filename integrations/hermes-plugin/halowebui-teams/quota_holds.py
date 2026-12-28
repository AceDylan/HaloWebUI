"""额度决策：tasks (and releases) that stopped because an account ran out of quota, until the user says how
to go on.

A hold is one record on the team (``quota_holds[task id | "release"]``), so every entrance — the
workbench, the chat card, Telegram, QQ, the list — shows and decides the same thing, and it survives a
gateway restart. The task itself is ``blocked`` on the board: no claim, no slot of the host, nothing
retries it, and what depends on it waits.

* ``hold`` — called instead of a fallback when quota is the reason and the policy says to pause (before a
  start, during a run, for a native Hermes member, in the release pipeline).
* ``decide`` — one decision for one or several holds: wait for the reset, retry now, another runner,
  keep it paused, end the task. Each names the hold it was made for (``id``); a hold that was decided and
  gone answers with what was picked, so a second press somewhere else starts nothing twice.
* ``tick`` — holds waiting for the reset: once it is due the account is asked again, and only when there is
  quota does the task go on, on the same runner and in the same conversation. Nothing else ever starts a
  held task: no decision means it stays where it is.
"""

from __future__ import annotations

import os
import secrets
from pathlib import Path
from typing import Any, Optional

from . import handoff, quota, runners
from .common import (
    EXECUTOR_ASSIGNEE,
    TEAM_EVENT_TASK,
    append_event,
    board_conn,
    dispatch_gate,
    kb,
    kbc,
    logger,
    now,
    read_team,
    redact,
    task_executor,
    task_key,
    team_boards,
    update_team,
)

ASK, WAITING, PAUSED = "ask", "waiting", "paused"
SUB_STATUS = {ASK: "quota_ask", WAITING: "quota_wait", PAUSED: "quota_paused"}
SUB_STATUSES = tuple(SUB_STATUS.values())
RELEASE = "release"                     # the key of the release pipeline's hold
BLOCK_PREFIX = "额度受限"                # a block reason that is a hold, not a failure
ACTIONS = ("wait", "retry", "switch", "keep", "terminate")
ACTION_LABELS = {"wait": "等额度恢复后自动继续", "retry": "用原 Runner 立即重试", "switch": "换 Runner 接手",
                 "keep": "保持暂停", "terminate": "终止任务"}
VIA = ("web", "telegram", "qq", "auto")
VIA_LABELS = {"web": "网页", "telegram": "Telegram", "qq": "QQ", "auto": "自动"}
SAME_LIMIT = 15 * 60                    # a resumed task limited again this soon: the reset was not there yet
MAX_ROUNDS = 6                          # ... that many times in a row, then the user is asked again
UNREACHABLE_RETRY = 10 * 60             # the account cannot be asked now (network): look again later
KEPT_DECISIONS = 40
ASK_GAP = 60                            # an account is asked at most this often
_asked: dict[str, int] = {}


# --- the record ------------------------------------------------------------------------------------------

def holds_of(team: Optional[dict]) -> dict[str, dict]:
    value = (team or {}).get("quota_holds")
    return value if isinstance(value, dict) else {}


def held(team: Optional[dict], key: str) -> Optional[dict]:
    value = holds_of(team).get(key)
    return value if isinstance(value, dict) else None


def group_of(hold: dict) -> str:
    """Holds one decision can cover: the same account and, for a model's own quota, the same model."""
    return f"{hold.get('runner')}:{hold.get('model') or 'model'}" if hold.get("window") == "model" else str(hold.get("runner") or "")


def window_label(hold: dict) -> str:
    if hold.get("window") == "model" and hold.get("model"):
        return f"{hold['model']} 专属额度"
    return quota.WINDOW_LABELS.get(str(hold.get("window") or ""), "额度")


def reason_line(hold: dict) -> str:
    """「codex 5 小时额度已用完，预计 23:30 恢复」."""
    reset = hold.get("reset_at")
    return (f"{hold.get('runner')} {window_label(hold)}已用完，"
            + (f"预计 {quota.beijing(reset)} 恢复" if reset else "恢复时间未知"))


def state_line(hold: dict) -> str:
    """What the hold is doing now, for a card, the timeline and the lead."""
    if hold.get("state") == WAITING:
        due = hold.get("reset_at") or 0
        if due > now():
            return f"等额度恢复，{quota.beijing(due)} 后自动继续"
        return f"等额度恢复后自动继续，{quota.beijing(hold.get('next_check'))} 再检查一次额度"
    return "保持暂停，等你决定" if hold.get("state") == PAUSED else "已暂停，等你决定"


def public(team: dict, hold: dict) -> dict:
    """One hold as every entrance shows it."""
    keep = ("id", "task_id", "key", "member", "title", "state", "phase", "runner", "window", "model", "reset_at", "created_at",
            "next_check", "check_minutes", "rounds", "progress", "saved", "decided_by", "decided_via", "decided_at", "note", "step")
    out = {k: hold[k] for k in keep if hold.get(k) not in (None, "", [], {})}
    spec = runners.BY_NAME.get(str(hold.get("runner") or ""))
    out.update(group=group_of(hold), window_label=window_label(hold), reason=reason_line(hold), status=state_line(hold),
               runner_label=spec.label if spec else hold.get("runner"), session=bool(hold.get("session")),
               backup=_backup(team, str(hold.get("task_id") or ""), str(hold.get("step") or "")), text=hold.get("text") or "")
    return out


def public_holds(team: dict) -> list[dict]:
    order = {tid: (e or {}).get("seq") or 0 for tid, e in (team.get("tasks") or {}).items()}
    rows = [(order.get(key, 9999), hold) for key, hold in holds_of(team).items()
            if key == RELEASE or team.get("state") not in ("stopped", "completed")]
    return [public(team, hold) for _seq, hold in sorted(rows, key=lambda r: r[0])]


def owned(owner: str) -> list[dict]:
    """Every hold of the user's teams, with where it is: what one account stopped in all of them."""
    rows = []
    for slug in team_boards():
        team = read_team(slug) or {}
        if not holds_of(team) or str(team.get("owner") or "") != owner:
            continue
        project = (team.get("project") or {}).get("name") or ""
        rows += [{**row, "team_id": team.get("team_id"), "team_title": team.get("title") or "", "project": project}
                 for row in public_holds(team)]
    return sorted(rows, key=lambda r: (r["group"], r.get("created_at") or 0))


def _backup(team: dict, task_id: str, role: str = "") -> list[str]:
    """The step's configured backups in order: what the picker suggests first."""
    if task_id == RELEASE:
        audit = (team.get("strategy") or {}).get("audit") if isinstance(team.get("strategy"), dict) else None
        actor = (audit or {}).get(role) if isinstance((audit or {}).get(role), dict) else {}
        return [n for n in actor.get("fallback") or [] if n in runners.BY_NAME and not runners.BY_NAME[n].native]
    entry = (team.get("tasks") or {}).get(task_id) or {}
    member = next((m for m in team.get("members") or [] if m.get("name") == entry.get("member")), {})
    current = task_executor(team, task_id)
    chain = entry.get("chain") or [*(member.get("fallback_chain") or []), *(member.get("backup") or [])]
    if not chain:
        chain = runners.chain_from(str(entry.get("chosen") or current), auto=True)
    return [n for n in dict.fromkeys(chain) if n != current and n in runners.BY_NAME]


def sub_status(team: dict, task_id: str) -> Optional[str]:
    """The board state of a held task (None: not held)."""
    hold = held(team, task_id)
    return SUB_STATUS.get(str(hold.get("state"))) if hold and team.get("state") != "stopped" else None


def remember(rec: dict, hold: dict, action: str, by: str, via: str, **extra: Any) -> None:
    rec["quota_decided"] = [*(rec.get("quota_decided") or []), {
        "id": hold["id"], "task_id": hold.get("task_id"), "key": hold.get("key"), "runner": hold.get("runner"),
        "action": action, "by": redact(by, 40), "via": via if via in VIA else "web", "at": now(), **extra}][-KEPT_DECISIONS:]


def decided(team: dict, hold_id: str) -> Optional[dict]:
    return next((d for d in reversed(team.get("quota_decided") or []) if d.get("id") == hold_id), None)


def decided_text(entry: Optional[dict]) -> str:
    """Why a press for an old hold does nothing: what was already picked, and where."""
    if not entry:
        return "这次额度暂停已经结束，请看最新状态"
    what = ACTION_LABELS.get(entry.get("action"), "处理过了")
    if entry.get("action") == "switch" and entry.get("to"):
        what = f"换成 {entry['to']} 接手"
    return f"这次额度暂停已经处理过了：在{VIA_LABELS.get(entry.get('via'), '别处')}选了「{what}」"


# --- pausing --------------------------------------------------------------------------------------------------

def _limit(conn: Any, runner: str, reason: str, run_row: Optional[int], info: Optional[dict]) -> dict:
    if info:
        return quota.limit_of_check(info)
    from .reclaude import RUNNERS, _read_meta, _run_meta

    run_id = str(_run_meta(conn, run_row).get("runner_run_id") or "")
    rn = RUNNERS.get(runner)
    if rn and run_id:
        return quota.limit_of_run(rn.runs_root / run_id, _read_meta(rn, run_id), reason)
    return {"window": quota.window_of(reason), "reset_at": quota.parse_reset(reason), "model": "", "text": redact(reason, 240)}


def limit_if_held(slug: str, conn: Any, task_id: str, runner: str, reason: str, *, fail_kind: str = "quota",
                  run_row: Optional[int] = None, info: Optional[dict] = None, window: str = "") -> Optional[dict]:
    """The limit when this stop is one the user decides about; None = the old automatic handling."""
    if fail_kind != "quota":
        return None
    limit = _limit(conn, runner, reason, run_row, info)
    if window:
        limit["window"] = window
    if not quota.pauses(limit["window"]):
        return None
    if quota.policy()["switch_runner"] and _can_switch(slug, task_id, runner):
        return None
    return limit


def _can_switch(slug: str, task_id: str, runner: str) -> bool:
    """「额度受限时自动更换 Runner」 is on and the task's chain has one that can work."""
    entry = ((read_team(slug) or {}).get("tasks") or {}).get(task_id) or {}
    if entry.get("on_fail") == "pause" or not runners.is_auto(entry.get("chosen_by")):
        return False
    chain = entry.get("chain") if isinstance(entry.get("chain"), list) and entry.get("chain") else None
    return runners.select_after(entry.get("chosen") or runner, runner, auto=True, chain=chain)["executor"] is not None


def block_text(runner: str, limit: dict) -> str:
    return f"{BLOCK_PREFIX}，等你决定：{reason_line({**limit, 'runner': runner})}"


def reset_recurrence(conn: Any, task_id: str) -> None:
    """Pausing for quota again is not the board's 「反复受阻」 (which would send the task to triage)."""
    with kbc().write_txn(conn, allow_nested=True):
        conn.execute("UPDATE tasks SET block_kind = NULL, block_recurrences = 0 WHERE id = ?", (task_id,))


def _session_run(conn: Any, runner: str, row: Optional[int], where: str) -> str:
    """The run of the last attempt whose conversation can go on ("" = a new one has to start)."""
    from .reclaude import RUNNERS, _read_meta, _run_meta, _runs

    rn, meta = RUNNERS.get(runner), _run_meta(conn, row)
    if rn is None or meta.get("runner") not in (None, "", runner):
        return ""
    ids = [str(meta.get("runner_run_id") or "")]
    for run in reversed(_runs(meta)):
        ids += [str(run.get("run_id") or ""), str(run.get("parent") or "")]
    for run_id in dict.fromkeys(i for i in ids if i):
        run = _read_meta(rn, run_id)
        if run.get("failure_kind") == "session_rebound":
            return ""  # the account behind the conversation changed: it cannot go on
        if not run or run.get("status") == "quota_blocked":
            continue  # refused before it started: the conversation is the run's before it, if any
        if run.get("cwd") and where and os.path.realpath(str(run["cwd"])) != os.path.realpath(where):
            return ""
        if run.get("session_id") or run.get("thread_id"):
            return run_id
    return ""


def hold(slug: str, conn: Any, task_id: str, runner: str, limit: dict, *, phase: str,
         run_row: Optional[int] = None) -> dict:
    """Pause *task_id* (already blocked, or ready: then blocked here) until the user decides."""
    team = read_team(slug) or {}
    entry = (team.get("tasks") or {}).get(task_id) or {}
    task = kb().get_task(conn, task_id)
    if task is not None and task.status in ("ready", "running"):
        reset_recurrence(conn, task_id)
        # A native member's worker is put back by its board with a cool-down of its own: closing the
        # attempt ends that too. For a runner nothing ran: no made-up attempt.
        kb().block_task(conn, task_id, **({"reason": block_text(runner, limit)} if runner == "hermes" else {}))
    latest = kb().latest_run(conn, task_id)
    row = run_row if run_row is not None else (latest.id if latest else None)
    record = new_record(task_id, runner, limit, phase=phase)
    record.update(key=entry.get("key") or "", member=entry.get("member") or "", title=_title(task, entry), row=row,
                  step=entry.get("step") or "")
    try:
        record["session"] = _session_run(conn, runner, row, handoff.place(team, task_id))
        if row is not None:
            record["progress"] = {k: v for k, v in handoff.progress_of(handoff.attempt_dirs(conn, row)).items() if v}
            record["saved"] = handoff.save_work(slug, conn, team, task_id)[:10]
    except Exception:  # noqa: BLE001 — the pause stands without the details
        logger.warning("halowebui-teams: could not read the progress of %s", task_id, exc_info=True)
    keep_waiting(record, entry.get("quota_resumed") if isinstance(entry.get("quota_resumed"), dict) else {})

    def mutate(rec: dict) -> None:
        rec.setdefault("quota_holds", {})[task_id] = record
        mine = rec.setdefault("tasks", {}).setdefault(task_id, {})
        mine.pop("quota_resume", None)
        mine["quota_row"] = row

    update_team(slug, mutate)
    append_event(conn, task_id, "halo_runner", {
        "phase": "quota_hold", "runner": runner, "hold": record["id"], "status": record["state"], "resume_at": record["reset_at"],
        "fail_kind": "quota", "reason": reason_line(record), "text": f"{reason_line(record)}；{state_line(record)}"}, run_id=run_row)
    logger.info("halowebui-teams: %s of %s paused for %s quota (%s)", task_id, slug, runner, record["state"])
    return record


def new_record(key: str, runner: str, limit: dict, *, phase: str) -> dict:
    return {"id": secrets.token_hex(4), "task_id": key, "state": ASK, "phase": phase, "runner": runner,
            "window": limit.get("window") or "account", "model": limit.get("model") or "", "reset_at": limit.get("reset_at"),
            "text": limit.get("text") or "", "created_at": now(), "rounds": 0, "check_minutes": quota.policy()["recheck_minutes"]}


def keep_waiting(record: dict, again: dict) -> None:
    """A new hold that needs no new decision: the wait the user picked goes on (the account was not back
    yet after all), or the policy goes on after every reset without asking."""
    stamp = record["created_at"]
    if again.get("auto") and stamp - int(again.get("at") or 0) < SAME_LIMIT and int(again.get("rounds") or 0) < MAX_ROUNDS:
        # The wait the user picked, still going on: the account was not back yet after all.
        rounds = int(again.get("rounds") or 0) + 1
        record.update(state=WAITING, rounds=rounds, check_minutes=again.get("check_minutes") or record["check_minutes"],
                      decided_by=again.get("by") or "", decided_via=again.get("via") or "web", decided_at=again.get("decided_at") or stamp,
                      note="恢复后试了一次，额度还没回来，继续等")
        record["next_check"] = _due(record, stamp, rounds)
    elif quota.policy()["resume"] == "auto":
        record.update(state=WAITING, decided_by="", decided_via="auto", decided_at=stamp)
        record["next_check"] = _due(record, stamp)


def resumed_mark(hold: dict, *, auto: bool, by: str, via: str, stamp: int) -> dict:
    """What a new limit soon after going on looks at (``keep_waiting``)."""
    return {"at": stamp, "auto": auto, "rounds": int(hold.get("rounds") or 0) if auto else 0, "check_minutes": hold.get("check_minutes"),
            "by": hold.get("decided_by") or by, "via": hold.get("decided_via") or via, "decided_at": hold.get("decided_at") or stamp}


def _title(task: Any, entry: dict) -> str:
    title, key = str(getattr(task, "title", "") or ""), str(entry.get("key") or "")
    return title[len(key) + 1:] if key and title.startswith(key + " ") else title


def _due(record: dict, stamp: int, rounds: int = 0) -> int:
    """When a waiting hold is looked at next: at the reset, else every ``check_minutes``."""
    every = max(1, int(record.get("check_minutes") or 30)) * 60
    reset = int(record.get("reset_at") or 0)
    if reset + quota.RESET_MARGIN > stamp:
        return reset + quota.RESET_MARGIN
    return stamp + (every if not rounds else max(every, 600 * rounds))


# --- deciding --------------------------------------------------------------------------------------------------

def decide(team_id: str, action: str, holds: Optional[list] = None, *, owner: Optional[str] = None, runner: str = "",
           scope: str = "task", model: str = "", check_minutes: Optional[int] = None, actor: str = "",
           via: str = "web") -> dict:
    """Carry out one decision for *holds* (``[{task_id, hold_id}]``; None = every hold of the team that
    waits for a decision). ``{"results": [{task_id, key, ok, changed, message}], "holds": […]}``; one
    hold that cannot take it does not keep the others from going on."""
    from .teams import TeamError, _require_team, nudge_dispatch

    slug, team = _require_team(team_id, owner)
    if action not in ACTIONS:
        raise TeamError(400, "不认识的选择")
    if scope not in ("task", "round"):
        raise TeamError(400, "换人范围只能是本次任务或本轮后续")
    if check_minutes is not None and check_minutes not in quota.RECHECK_CHOICES:
        raise TeamError(400, "定期检查的间隔不对")
    runner, model = str(runner or "").strip().lower(), str(model or "").strip()
    if action == "switch":
        _check_target(runner, model)
    if holds is None:
        holds = [{"task_id": key, "hold_id": h["id"]} for key, h in holds_of(team).items() if h.get("state") != WAITING]
    if not isinstance(holds, list) or not holds:
        raise TeamError(409, "没有等你决定的额度暂停")
    results = []
    with dispatch_gate(slug):
        for item in holds[:50]:
            key = str((item or {}).get("task_id") or "")
            results.append(_decide_one(slug, key, str((item or {}).get("hold_id") or ""), action, runner=runner, scope=scope,
                                       model=model, check_minutes=check_minutes, actor=actor, via=via))
    if any(r["changed"] for r in results) and action in ("retry", "switch"):
        nudge_dispatch(slug)
    if len(results) == 1 and not results[0]["ok"]:
        raise TeamError(409, results[0]["message"])
    return {"results": results, "holds": public_holds(read_team(slug) or {})}


def _check_target(runner: str, model: str) -> None:
    from .teams import TeamError

    if runner not in EXECUTOR_ASSIGNEE:
        raise TeamError(400, "请选择要接手的 Runner")
    if model and (problem := runners.settings_error(runner, model, "")):
        raise TeamError(400, problem)
    info = runners.check([runner]).get(runner) or {}
    if info and not info.get("available") and not (model and quota.is_quota_check(info)):
        raise TeamError(409, f"{runner} 现在不能接手：{redact(info.get('reason') or '不可用', 160)}")


def result(key: str, hold: Optional[dict], ok: bool, changed: bool, message: str) -> dict:
    return {"task_id": key, "key": (hold or {}).get("key") or "", "ok": ok, "changed": changed, "message": message}


def _decide_one(slug: str, key: str, hold_id: str, action: str, *, runner: str, scope: str, model: str,
                check_minutes: Optional[int], actor: str, via: str) -> dict:
    team = read_team(slug) or {}
    current = held(team, key)
    if current is None or current["id"] != hold_id:
        return result(key, current, False, False, decided_text(decided(team, hold_id)))
    if team.get("state") == "stopped":
        return result(key, current, False, False, "协作任务已停止")
    if key == RELEASE:
        from . import release_quota

        with board_conn(slug) as conn:
            if action == "wait":
                return _wait(slug, conn, key, current, check_minutes, actor, via)
            if action == "keep":
                return _keep(slug, conn, key, current, actor, via)
            return release_quota.decide(slug, conn, current, action, runner=runner, scope=scope, model=model, actor=actor, via=via)
    if action == "switch" and runner == current["runner"] and not model:
        return result(key, current, False, False, f"{runner} 就是现在的 Runner，要用它请选「立即重试」")
    with board_conn(slug) as conn:
        task = kb().get_task(conn, key)
        if task is None or task.status not in ("blocked", "triage"):
            drop(slug, key, hold_id)
            return result(key, current, False, False, "任务状态已变化，请刷新")
        if task.status == "triage":
            with kbc().write_txn(conn, allow_nested=True):
                conn.execute("UPDATE tasks SET status = 'blocked' WHERE id = ? AND status = 'triage'", (key,))
        if action == "wait":
            return _wait(slug, conn, key, current, check_minutes, actor, via)
        if action == "keep":
            return _keep(slug, conn, key, current, actor, via)
        if action == "terminate":
            return _terminate(slug, conn, team, key, current, actor, via)
        if action == "switch" and runner != current["runner"]:
            return _switch(slug, conn, team, key, current, runner, scope, model, actor, via)
        return _resume(slug, conn, key, current, by=actor, via=via, model=model)


def event(conn: Any, key: str, hold: dict, action: str, state: str, text: str, by: str, via: str, **extra: Any) -> None:
    if key == RELEASE:
        append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": "release_quota_decided", "hold": hold["id"], "decision": action,
                                                          "state": state, "by": redact(by, 40), "via": via, "text": text})
        return
    append_event(conn, key, "halo_runner", {"phase": "quota_decided", "runner": hold["runner"], "hold": hold["id"], "decision": action,
                                             "status": state, "resume_at": hold.get("reset_at"), "by": redact(by, 40), "via": via,
                                             "text": text, **extra})


def update(slug: str, key: str, hold_id: str, fn: Any) -> bool:
    """Change the team's record while *hold_id* is still the hold of *key*."""
    done = False

    def mutate(rec: dict) -> None:
        nonlocal done
        current = (rec.get("quota_holds") or {}).get(key)
        if isinstance(current, dict) and current.get("id") == hold_id:
            fn(rec, current)
            done = True

    update_team(slug, mutate)
    return done


def drop(slug: str, key: str, hold_id: str) -> None:
    update(slug, key, hold_id, lambda rec, _h: rec["quota_holds"].pop(key, None))


def went_on(slug: str, key: str, hold_id: str) -> None:
    """The work of a hold was started again by its own button (恢复发布), not by a choice on the hold."""
    def apply(rec: dict, hold: dict) -> None:
        rec["quota_holds"].pop(key, None)
        remember(rec, hold, "retry", "", "web")

    update(slug, key, hold_id, apply)


def _wait(slug: str, conn: Any, key: str, hold: dict, minutes: Optional[int], actor: str, via: str) -> dict:
    stamp = now()
    if hold["state"] == WAITING and minutes in (None, hold.get("check_minutes")):
        return result(key, hold, True, False, state_line(hold))
    after = {**hold, "state": WAITING, "check_minutes": minutes or hold.get("check_minutes") or quota.policy()["recheck_minutes"],
             "decided_by": redact(actor, 40), "decided_via": via, "decided_at": stamp, "note": ""}
    after["next_check"] = _due(after, stamp)

    def apply(rec: dict, _current: dict) -> None:
        rec["quota_holds"][key] = after
        remember(rec, hold, "wait", actor, via)

    if not update(slug, key, hold["id"], apply):
        return result(key, hold, False, False, "状态刚变化，请刷新")
    where = "从停下的那一轮接着做" if key == RELEASE else ("同一会话" if hold.get("session") else "重新开始这个任务")
    text = f"{state_line(after)}（原 Runner {hold['runner']}，{where}）"
    event(conn, key, after, "wait", WAITING, f"你选了等额度恢复：{text}", actor, via)
    return result(key, after, True, True, text)


def _keep(slug: str, conn: Any, key: str, hold: dict, actor: str, via: str) -> dict:
    if hold["state"] == PAUSED:
        return result(key, hold, True, False, state_line(hold))
    after = {**hold, "state": PAUSED, "next_check": None, "decided_by": redact(actor, 40), "decided_via": via, "decided_at": now(), "note": ""}

    def apply(rec: dict, _current: dict) -> None:
        rec["quota_holds"][key] = after
        remember(rec, hold, "keep", actor, via)

    if not update(slug, key, hold["id"], apply):
        return result(key, hold, False, False, "状态刚变化，请刷新")
    event(conn, key, after, "keep", PAUSED, "你选了保持暂停：额度恢复后也不会自己继续", actor, via)
    return result(key, after, True, True, "保持暂停，额度恢复后也不会自己继续")


def _terminate(slug: str, conn: Any, team: dict, key: str, hold: dict, actor: str, via: str) -> dict:
    path = _hand_over(slug, conn, team, key, hold, "") if hold.get("row") is not None else ""

    def apply(rec: dict, _current: dict) -> None:
        rec["quota_holds"].pop(key, None)
        entry = rec.setdefault("tasks", {}).setdefault(key, {})
        entry["terminated"] = {"at": now(), "by": redact(actor, 40), "via": via, "runner": hold["runner"], "handoff": path}
        remember(rec, hold, "terminate", actor, via)

    if not update(slug, key, hold["id"], apply):
        return result(key, hold, False, False, "状态刚变化，请刷新")
    event(conn, key, hold, "terminate", "stopped", "你终止了这个任务：已有改动和提交都保留，后面依赖它的任务不会开始", actor, via)
    return result(key, hold, True, True, "已终止，已有改动和提交都保留；需要时可以重试")


def _hand_over(slug: str, conn: Any, team: dict, key: str, hold: dict, target: str) -> str:
    try:
        return handoff.write(slug, conn, team, key, taken_from=hold["runner"], given_to=target, why=reason_line(hold), row=hold.get("row"))
    except Exception:  # noqa: BLE001 — the change of runner goes on without it; the board still has every attempt
        logger.warning("halowebui-teams: no handover for %s on %s", key, slug, exc_info=True)
        return ""


def _switch(slug: str, conn: Any, team: dict, key: str, hold: dict, target: str, scope: str, model: str, actor: str, via: str) -> dict:
    from . import fallback

    path = _hand_over(slug, conn, team, key, hold, target) if hold.get("row") is not None and quota.policy()["handoff"] else ""
    reason = f"{reason_line(hold)}，你选了 {target} 接手"
    if fallback.switch_by_user(slug, conn, key, hold["runner"], target, reason) is None:
        return result(key, hold, False, False, "未确认执行来源已切换，任务仍然暂停；请刷新后再选一次")

    def apply(rec: dict, _current: dict) -> None:
        rec["quota_holds"].pop(key, None)
        entry = rec.setdefault("tasks", {}).setdefault(key, {})
        entry.pop("quota_resume", None)
        entry.pop("quota_resumed", None)
        if path:
            entry["handoff"] = {"path": path, "from": hold["runner"], "to": target, "at": now()}
        if model:
            entry["runner_model"] = {**(entry.get("runner_model") or {}), target: model}
        remember(rec, hold, "switch", actor, via, to=target, scope=scope)

    update(slug, key, hold["id"], apply)
    event(conn, key, hold, "switch", "queued", f"你选了 {target} 接手" + (f"，交接摘要在 {path}" if path else ""), actor, via, to=target)
    message = f"改由 {target} 接手" + ("，已写好交接摘要" if path else "")
    if scope == "round":
        moved = _switch_round(slug, conn, hold["runner"], target, key, actor, via)
        message += f"；本轮后续用 {hold['runner']} 的 {len(moved)} 个任务也改了" if moved else f"；本轮后续也不再用 {hold['runner']}"
    return result(key, hold, True, True, message)


def _switch_round(slug: str, conn: Any, source: str, target: str, but: str, actor: str, via: str) -> list[str]:
    """「本轮后续使用该 Runner 的任务一起替换」: the team's other unfinished tasks on *source*, the ones added
    later in this round, and the review before release."""
    from . import fallback

    team, moved = read_team(slug) or {}, []
    for tid, entry in sorted((team.get("tasks") or {}).items(), key=lambda kv: (kv[1] or {}).get("seq") or 0):
        task = kb().get_task(conn, tid) if tid != but else None
        if task is None or task_executor(team, tid, task.assignee) != source or task.claim_lock:
            continue
        if other := held(team, tid):
            if _switch(slug, conn, read_team(slug) or team, tid, other, target, "task", "", actor, via)["ok"]:
                moved.append(tid)
        elif task.status in ("todo", "ready"):
            try:
                if fallback.switch_by_user(slug, conn, tid, source, target, f"你选了本轮后续都由 {target} 执行"):
                    moved.append(tid)
            except Exception:  # noqa: BLE001 — the others still move; this one asks when it starts
                logger.warning("halowebui-teams: could not move %s to %s", tid, target, exc_info=True)

    update_team(slug, lambda rec: add_swap(rec, source, target))
    return moved


def add_swap(rec: dict, source: str, target: str) -> None:
    swaps = {k: v for k, v in (rec.get("runner_swaps") or {}).items()
             if v.get("round") == int(rec.get("round") or 0) and k != target}
    rec["runner_swaps"] = {**swaps, source: {"to": target, "round": int(rec.get("round") or 0), "at": now()}}


def swapped(team: dict, runner: str) -> str:
    """The runner that took over from *runner* for the rest of this round."""
    seen = set()
    while runner not in seen:
        seen.add(runner)
        swap = (team.get("runner_swaps") or {}).get(runner) or {}
        if not swap.get("to") or swap.get("round") != int(team.get("round") or 0):
            break
        runner = swap["to"]
    return runner


# --- going on ---------------------------------------------------------------------------------------------------

def _resume(slug: str, conn: Any, key: str, hold: dict, *, by: str = "", via: str = "web", auto: bool = False, model: str = "") -> dict:
    """Back to the queue for the same runner, in the same conversation when it has one."""
    stamp, runner = now(), hold["runner"]

    def apply(rec: dict, _current: dict) -> None:
        rec["quota_holds"].pop(key, None)
        entry = rec.setdefault("tasks", {}).setdefault(key, {})
        entry["quota_resume"] = {"hold": hold["id"], "runner": runner, "run_id": hold.get("session") or "", "row": hold.get("row"),
                                 "auto": auto, "at": stamp}
        entry["quota_resumed"] = resumed_mark(hold, auto=auto, by=by, via=via, stamp=stamp)
        if model:
            entry["runner_model"] = {**(entry.get("runner_model") or {}), runner: model}
        if not auto:
            remember(rec, hold, "retry", by, via)

    if not update(slug, key, hold["id"], apply):
        return result(key, hold, False, False, "状态刚变化，请刷新")
    if not hold.get("session") and hold.get("phase") == "runtime" and runner != "hermes":
        # It had started, but its conversation cannot go on: the new one gets a handover.
        if path := _hand_over(slug, conn, read_team(slug) or {}, key, hold, runner):
            update_team(slug, lambda rec: rec["tasks"][key].update(
                handoff={"path": path, "from": runner, "to": runner, "at": stamp}))
    if not _unblock(conn, key):
        logger.warning("halowebui-teams: %s did not leave the board's blocked column yet", key)  # tick tries again
    elif runner == "hermes":
        resumed(slug, key)  # its board starts it: a new worker with the task's whole history
    where = "接着原来的会话做" if hold.get("session") else "重新开始这个任务"
    text = f"额度已恢复，{runner} {where}" if auto else f"你选了用 {runner} 立即重试" + (f"（模型 {model}）" if model else "") + f"：{where}"
    event(conn, key, hold, "resume" if auto else "retry", "queued", text, by, "auto" if auto else via)
    return result(key, hold, True, True, text)


def after_stop(conn: Any, team: dict, task_id: str, runner: str, stamp: int) -> dict:
    """The continuation of a task the user's stop interrupted, for when they let the team go on
    (teams._continue_stopped): its conversation when there is one that can."""
    latest = kb().latest_run(conn, task_id)
    row = latest.id if latest else None
    session = _session_run(conn, runner, row, handoff.place(team, task_id)) if runner != "hermes" and row is not None else ""
    return {"hold": "", "why": "stopped", "runner": runner, "run_id": session, "row": row, "auto": False, "at": stamp}


def go_on(slug: str, conn: Any, team: dict, task_id: str, mark: dict) -> None:
    """Let a task with ``after_stop``'s mark start again. One that had begun and has no conversation to go
    on in is told so first: with a handover (a runner), with a note (a Hermes member)."""
    runner = mark["runner"]
    if mark["row"] is not None and not mark["run_id"]:
        if runner == "hermes":
            kb().add_comment(conn, task_id, handoff.AUTHOR, STOP_NOTE)
        else:
            try:
                path = handoff.write(slug, conn, team, task_id, taken_from=runner, given_to=runner, why="用户停下了整个协作，现在让它接着做", row=mark["row"])
                update_team(slug, lambda rec: rec["tasks"][task_id].update(
                    handoff={"path": path, "from": runner, "to": runner, "at": mark["at"]}))
            except Exception:  # noqa: BLE001 — it starts without one; the board still has every attempt
                logger.warning("halowebui-teams: no handover for %s on %s", task_id, slug, exc_info=True)
    reset_recurrence(conn, task_id)  # stopped and let go on again is not the board's 「反复受阻」
    if _unblock(conn, task_id) and runner == "hermes":
        resumed(slug, task_id)  # its board starts it: a new worker with the task's whole history


def _unblock(conn: Any, key: str) -> bool:
    task = kb().get_task(conn, key)
    return bool(task and (task.status != "blocked" or kb().unblock_task(conn, key)))


def resume_of(conn: Any, team: dict, task_id: str, runner: str) -> Optional[dict]:
    """The pending continuation of a task that is about to start: only for the attempt it was made for."""
    entry = (team.get("tasks") or {}).get(task_id) or {}
    resume = entry.get("quota_resume")
    if not isinstance(resume, dict) or resume.get("runner") != runner:
        return None
    latest = kb().latest_run(conn, task_id)
    return resume if (latest.id if latest else None) == resume.get("row") else None


def resumed(slug: str, task_id: str) -> None:
    """The continuation started: it is not used again."""
    update_team(slug, lambda rec: ((rec.get("tasks") or {}).get(task_id) or {}).pop("quota_resume", None))


RESUME_TEXT = (
    "上一轮因为执行器额度用完被中断，现在可以继续了。请在这个会话里接着把原任务做完：\n"
    "- 先用一两步核对工作区现状（git status、已写的文件）和哪些已经做完，不要重做已完成的部分。\n"
    "- 已经执行过的不可逆操作（推送、部署、迁移数据、发消息）不要再做一遍，拿不准就先核对结果。\n"
    "- 完成后照原来的要求在最终回答里写交接摘要。"
)
STOP_NOTE = ("这个任务做到一半时，用户停下了整个协作，现在让它接着做。开工前先核对工作目录里已有的文件和改动，"
             "已经做好的部分不要重做；已经执行过的不可逆操作（推送、部署、迁移数据、发消息）不要再做一遍。")
STOP_RESUME_TEXT = (
    "上一轮做到一半时，用户停下了整个协作，现在让你接着做。" + RESUME_TEXT.split("。", 1)[1]
    + "\n- 如果停下时你在等用户回答，而这个答案现在仍然需要，就按 QUESTION: 协议把问题重新问一遍。"
)


# --- waiting for the reset ----------------------------------------------------------------------------------------

def recovered(hold: dict) -> tuple[str, Optional[int], str]:
    """("ok" | "no" | "later", the new reset time, why): whether the account can work again, asked now."""
    runner, asked = str(hold.get("runner") or ""), now()
    fresh = asked - _asked.get(runner, 0) >= ASK_GAP  # several holds on one account become due together
    info = runners.check([runner], force=fresh).get(runner) or {}
    if fresh:
        _asked[runner] = asked
    else:
        asked = _asked[runner]
    known = quota.usage(runner)
    if known and known.get("checked_at", 0) >= asked - 5 and hold.get("window") != "model":
        if known["state"] == "exhausted":
            return "no", quota.spent_reset(known), known["text"]
        if known["state"] in ("ok", "low"):
            return "ok", None, known["text"]
    if info.get("available") is False:
        if info.get("state") == "quota":
            limit = quota.limit_of_check(info)
            return "no", limit["reset_at"], limit["text"]
        if info.get("fail_kind") != "quota":  # (its own last failure for quota is what we wait on)
            return "later", None, redact(info.get("reason") or "暂时检查不了", 160)
    reset = int(hold.get("reset_at") or 0)
    return ("no", reset, "") if reset > asked else ("ok", None, "")


def tick(slug: str, team: dict) -> None:
    """Bridge loop: holds whose reset is due, and what a crash left half done."""
    from . import release_quota

    if holds_of(team).get(RELEASE):
        release_quota.reconcile(slug, team)
    if team.get("state") == "running" and not team.get("archived"):
        _reconcile(slug)
    for key, hold in list(holds_of(read_team(slug)).items()):
        if hold.get("state") != WAITING or now() < int(hold.get("next_check") or 0) or not _live(team, key):
            continue
        verdict, reset, why = recovered(hold)
        with dispatch_gate(slug):
            fresh = read_team(slug) or {}
            current = held(fresh, key)
            if not _live(fresh, key) or current is None or current.get("id") != hold["id"] or current.get("state") != WAITING:
                continue
            with board_conn(slug) as conn:
                if verdict == "ok" and key == RELEASE:
                    done = release_quota.decide(slug, conn, current, "retry", auto=True)
                    if not done["ok"]:
                        _postpone(slug, conn, key, current, "later", None, done["message"])
                elif verdict == "ok":
                    _resume(slug, conn, key, current, auto=True)
                else:
                    _postpone(slug, conn, key, current, verdict, reset, why)


def _live(team: dict, key: str) -> bool:
    """Whether a hold can still go on: a release is of a completed team, a task of one at work."""
    return team.get("state") != "stopped" if key == RELEASE else team.get("state") == "running" and not team.get("archived")


def _postpone(slug: str, conn: Any, key: str, hold: dict, verdict: str, reset: Optional[int], why: str) -> None:
    stamp = now()
    after = {**hold, "note": "额度还没恢复" if verdict == "no" else f"现在检查不了额度：{why}", "checked_at": stamp}
    if verdict == "later":
        after["next_check"] = stamp + UNREACHABLE_RETRY
    else:
        after["reset_at"] = reset if reset and reset > stamp else (hold.get("reset_at") if int(hold.get("reset_at") or 0) > stamp else None)
        after["next_check"] = _due(after, stamp)
    update(slug, key, hold["id"], lambda rec, _h: rec["quota_holds"].__setitem__(key, after))
    if abs(int(after.get("reset_at") or 0) - int(hold.get("reset_at") or 0)) > 300 and conn is not None:
        event(conn, key, after, "wait", WAITING, f"额度还没恢复，{state_line(after)}", "", "auto")


def _reconcile(slug: str) -> None:
    """Holds of tasks that are no longer blocked go; a decided task still blocked is let go; a task paused
    for quota whose record was not written gets it (each a crash between the board and the record)."""
    from .reclaude import _run_meta

    with dispatch_gate(slug):
        team = read_team(slug) or {}
        tasks = team.get("tasks") or {}
        if not tasks or team.get("state") != "running":
            return
        with board_conn(slug) as conn:
            blocked = {row[0]: row[1] for row in conn.execute("SELECT id, assignee FROM tasks WHERE status IN ('blocked', 'triage')")}
            for key, record in list(holds_of(team).items()):
                if key != RELEASE and key not in blocked:
                    drop(slug, key, record["id"])
            for tid in blocked:
                entry = tasks.get(tid)
                if not isinstance(entry, dict) or held(team, tid) or entry.get("terminated"):
                    continue
                if isinstance(entry.get("quota_resume"), dict):
                    if resume_of(conn, team, tid, entry["quota_resume"]["runner"]):
                        _unblock(conn, tid)
                    else:
                        resumed(slug, tid)
                    continue
                latest = kb().latest_run(conn, tid)
                meta = _run_meta(conn, latest.id) if latest else {}
                if meta.get("runner_phase") == "quota_hold" and entry.get("quota_row") != latest.id:
                    runner = str(meta.get("runner") or task_executor(team, tid, blocked[tid]))
                    limit = _limit(conn, runner, "", latest.id, None)
                    hold(slug, conn, tid, runner, limit, phase="runtime", run_row=latest.id)


def workspace_dir(team: dict, task_id: str) -> Path:
    return Path(handoff.place(team, task_id) or "/root")
