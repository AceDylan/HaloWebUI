"""Moving a task to the next runner when the one it is on cannot work (see ``runners.py``).

Three moments, all recorded the same way (team record ``tasks[id].trail`` + a ``halo_runner``
event with phase ``fallback``, so the board, the feed and a replay all show "默认 cchclaude →
实际 codex，原因 …"):

* plan     — at approval the chosen runner is already down (``teams.create_team``);
* launch   — the bridge is about to start the task and the runner's check fails;
* runtime  — the runner's run failed for quota / login / network / a missing command, or it
             parked for a quota reset longer than ``runners.quota_wait_max()``.

A fallback only moves forward along the chain that starts at the task's chosen runner, and never
replaces an ordinary failure of the task itself (that stays failed; the user retries). When no
runner after the current one is available the task is blocked with every reason listed.

Quota is not one of these reasons unless the user says so (``quota.policy``): a runner out of quota
pauses its task and asks (``quota_holds``); the backups are then what the user is offered first.
"""

from __future__ import annotations

from contextlib import nullcontext
from typing import Any, Optional

from . import quota, runners
from .common import (
    EXECUTOR_ASSIGNEE,
    append_event,
    board_conn,
    kb,
    kbc,
    logger,
    now,
    read_team,
    redact,
    task_executor,
    update_team,
)

ALL_DOWN = "所有执行来源都不可用"
CHOSEN_DOWN = "指定的执行来源不可用"


def unavailable_prefix(chosen: str, chain: Optional[list[str]]) -> str:
    family = runners.family_of(chosen)
    if chain and set(chain) != set(runners.DEFAULT_FAMILIES[family]):
        return f"{ALL_DOWN}（执行链 {' → '.join(chain)} 均不可用，请手动选择执行来源）"
    return f"{ALL_DOWN}（{runners.FAMILY_LABELS[family]} 家族均不可用，请手动选择执行来源）"


def paused_text(current: str, backup: Optional[list], reason: str) -> str:
    """A /work step set to pause when its runner cannot work (``on_fail: pause``): what to do next."""
    spare = f"，备用可选 {'、'.join(backup)}" if backup else ""
    return (f"{CHOSEN_DOWN}（{current}；这一步设为不可用时暂停问你{spare}，请选择执行来源后重试）"
            + (f"：{reason}" if reason else ""))


def _backup_of(team: dict, task_id: str) -> list:
    name = ((team.get("tasks") or {}).get(task_id) or {}).get("member")
    member = next((m for m in team.get("members") or [] if m.get("name") == name), {})
    return list(member.get("backup") or [])


def _record(slug: str, task_id: str, step: dict, executor: Optional[str]) -> None:
    def mutate(rec: dict) -> None:
        entry = (rec.setdefault("tasks", {})).setdefault(task_id, {})
        entry.setdefault("chosen", step["from"])
        entry["trail"] = list(entry.get("trail") or []) + [step]
        if executor:
            entry["executor"] = executor

    update_team(slug, mutate)


# Not running and not finished. ``triage`` is where Kanban puts a task that kept getting blocked;
# ``todo`` waits for its parents (the user moves the rest of a round to another runner).
SWITCHABLE = ("todo", "ready", "blocked", "triage")


def _attempt(conn: Any, task_id: str) -> Optional[int]:
    latest = kb().latest_run(conn, task_id)
    return latest.id if latest else None


def _confirm_switch(slug: str, conn: Any, task_id: str, pending: dict) -> Optional[str]:
    """Reconcile intent with the *actual* Kanban assignee. Never start a worker here."""
    step = pending["step"]
    current, target = step["from"], step["to"]
    src, dest = EXECUTOR_ASSIGNEE[current], EXECUTOR_ASSIGNEE[target]
    entry = ((read_team(slug) or {}).get("tasks") or {}).get(task_id) or {}
    if entry.get("pending_fallback") != pending:
        return None  # A newer user decision or a completed receipt supersedes this snapshot.
    task = kb().get_task(conn, task_id)
    if task is None:
        return None
    if task.assignee != dest:
        if (task.assignee != src or task.claim_lock or task.status not in SWITCHABLE
                or _attempt(conn, task_id) != pending["attempt"]):
            return None
        kb().assign_task(conn, task_id, dest)
        task = kb().get_task(conn, task_id)
        if task is None or task.assignee != dest:
            return None  # false/no-op or missing acknowledgement is not success
    # Already claimed/completed on the target? The assignment really happened; don't
    # reassign it, clear its claim, or unblock a newer failed attempt on replay.
    if (current != target and not task.claim_lock and task.status in SWITCHABLE
            and _attempt(conn, task_id) == pending["attempt"]):
        from .teams import NATIVE_MAX_RUNTIME

        with kbc().write_txn(conn, allow_nested=True):
            conn.execute("UPDATE tasks SET max_runtime_seconds = ?, block_kind = NULL, block_recurrences = 0 "
                         "WHERE id = ? AND assignee = ? AND claim_lock IS NULL AND status IN ('todo', 'ready', 'blocked', 'triage')",
                         (NATIVE_MAX_RUNTIME if target == "hermes" else None, task_id, dest))
        if pending["unblock"] and task.status == "blocked":
            kb().unblock_task(conn, task_id)
            task = kb().get_task(conn, task_id)
            if task is None or task.assignee != dest or task.status == "blocked":
                return None

    changed = False

    def confirm(rec: dict) -> None:
        nonlocal changed
        entry = (rec.get("tasks") or {}).get(task_id) or {}
        if entry.get("pending_fallback") != pending:
            return
        entry.pop("pending_fallback")
        entry.setdefault("chosen", current)
        entry["executor"] = target
        if pending["manual"]:
            by = pending.get("by") or "user"
            entry.update(chosen=target, chosen_by=by)
            if by == "user":
                entry.pop("chain", None)
        if current != target:
            entry["trail"] = list(entry.get("trail") or []) + [step]
        changed = True

    update_team(slug, confirm)
    if changed and current != target:
        append_event(conn, task_id, "halo_runner", pending["event"], run_id=pending["run_row"])
    return target if changed else None


def _switch(slug: str, conn: Any, task_id: str, step: dict, event: dict, *,
            unblock: bool = False, manual: bool = False, by: str = "user",
            run_row: Optional[int] = None) -> Optional[str]:
    intent = dict(step=step, event=event, unblock=unblock, manual=manual, by=by, run_row=run_row,
                  attempt=_attempt(conn, task_id))

    def prepare(rec: dict) -> None:
        entry = rec.setdefault("tasks", {}).setdefault(task_id, {})
        # A blocked task may be explicitly redirected after a failed handoff; routine
        # polling, however, must never replace the original destination with yet another.
        if manual:
            entry["pending_fallback"] = intent
        else:
            entry.setdefault("pending_fallback", intent)

    recorded = update_team(slug, prepare)
    pending = recorded["tasks"][task_id]["pending_fallback"]
    return _confirm_switch(slug, conn, task_id, pending)


def switch_by_lead(slug: str, conn: Any, task_id: str, current: str, executor: str, cause: Any) -> bool:
    """The user took the lead's suggestion to run the task on another runner."""
    return _switch(slug, conn, task_id,
                   {"from": current, "to": executor, "reason": "负责人建议：" + redact(cause, 200), "at": now(), "phase": "lead"},
                   {"phase": "fallback", "runner": current, "to": executor, "reason": "负责人建议",
                    "text": f"负责人建议换执行器：{current} → {executor}"}, manual=True, by="lead") is not None


def switch_by_user(slug: str, conn: Any, task_id: str, current: str, executor: str, reason: str) -> Optional[str]:
    """The user gave the task to another runner (a quota decision, or the rest of the round): it goes back to
    the queue there. None: not confirmed, nothing started."""
    return _switch(slug, conn, task_id, {"from": current, "to": executor, "reason": redact(reason, 300), "at": now(), "phase": "user"},
                   {"phase": "fallback", "runner": current, "to": executor, "reason": redact(reason, 300),
                    "text": f"你手动换执行来源：{current} → {executor}"}, unblock=True, manual=True)


def reconcile_pending(slug: str, team: dict) -> set[str]:
    """Finish interrupted handoffs before dispatch. Unconfirmed tasks are not launchable."""
    held = set()
    intents = [(tid, entry["pending_fallback"]) for tid, entry in (team.get("tasks") or {}).items()
               if entry.get("pending_fallback")]
    if not intents or team.get("archived") or team.get("state") != "running":
        return held
    with board_conn(slug) as conn:
        for tid, pending in intents:
            try:
                # The native scheduler can claim a ready Hermes task outside our bridge gate.
                gate = (kbc()._dispatch_tick_lock(kb().kanban_db_path(board=slug))
                        if pending["step"]["from"] == "hermes" else nullcontext(True))
                with gate as available:
                    if available and _confirm_switch(slug, conn, tid, pending):
                        continue
            except Exception:
                logger.warning("halowebui-teams: pending runner change for %s", tid, exc_info=True)
            held.add(tid)
    return held


def reroute(slug: str, conn: Any, task_id: str, current: str, reason: str, *, phase: str,
            fail_kind: str = "", run_row: Optional[int] = None, info: Optional[dict] = None) -> Optional[str]:
    """Give *task_id* (ready or blocked, not claimed) to the next available runner after
    *current*. When *chosen* was named explicitly (see ``runners.is_auto``), never auto-fallback:
    block the task and let the user pick another runner. Out of quota (``fail_kind``; *info*: the check
    that said so): the task pauses for the user instead, see ``quota_holds``."""
    from . import quota, quota_holds

    if limit := quota_holds.limit_if_held(slug, conn, task_id, current, reason, fail_kind=fail_kind, run_row=run_row, info=info):
        if phase == "runtime":
            runners.mark_down(current, "quota", reason, fail_kind="quota", resume_at=quota.stamp(limit.get("reset_at")) or None)
        quota_holds.hold(slug, conn, task_id, current, limit, phase=phase, run_row=run_row)
        return None
    team = read_team(slug) or {}
    entry = (team.get("tasks") or {}).get(task_id) or {}
    chosen = entry.get("chosen") or current
    is_auto = runners.is_auto(entry.get("chosen_by"))
    chain = entry.get("chain")
    chain = chain if isinstance(chain, list) and chain else None
    if fail_kind and phase == "runtime":
        runners.mark_down(current, "recent_failure", reason, fail_kind=fail_kind)
    picked = runners.select_after(chosen, current, auto=is_auto, chain=chain)
    target = picked["executor"]
    stamp = now()
    reason = redact(reason, 300)
    attempt_ref = {"run_row": run_row} if run_row is not None else {}
    if target is None:
        others = "；".join(s["reason"] for s in picked["skipped"])
        if entry.get("on_fail") == "pause":
            text = paused_text(current, _backup_of(team, task_id), reason)
        elif not is_auto:
            text = f"{CHOSEN_DOWN}（{current}，不自动顺延，请手动选择其他执行来源重试）：{reason}"
        else:
            prefix = unavailable_prefix(chosen, picked["chain"] if chain else None)
            text = f"{prefix}：{reason}" + (f"；{others}" if others else "")
        _record(slug, task_id, {"from": current, "to": None, "reason": text, "at": stamp, "phase": phase,
                                "fail_kind": fail_kind, **attempt_ref}, None)
        task = kb().get_task(conn, task_id)
        if task is not None and task.status != "blocked":
            try:
                kb().block_task(conn, task_id)  # no reason: see teams.control (no synthesized attempt)
            except Exception:
                logger.warning("halowebui-teams: could not block %s", task_id, exc_info=True)
        append_event(conn, task_id, "halo_runner", {
            "phase": "unavailable", "runner": current, "reason": text, "fail_kind": fail_kind,
            "text": redact(text, 600)}, run_id=run_row)
        return None
    skipped = [s["name"] for s in picked["skipped"]]
    via = f"（也跳过了 {'、'.join(skipped)}）" if skipped else ""
    label = {"launch": "启动前检查", "runtime": "运行中", "retry": "重试时", "plan": "批准时"}.get(phase, "")
    step = {"from": current, "to": target, "reason": reason, "at": stamp, "phase": phase,
            "fail_kind": fail_kind, **attempt_ref}
    event = {"phase": "fallback", "runner": current, "to": target, "reason": reason, "fail_kind": fail_kind,
             "text": f"{label}发现 {current} 不可用（{reason}），改由 {target} 执行{via}"}
    try:
        return _switch(slug, conn, task_id, step, event, unblock=True, run_row=run_row)
    except Exception:
        logger.warning("halowebui-teams: reassign %s → %s not confirmed", task_id, target, exc_info=True)
        return None


def hold_native_quota(slug: str, team: dict) -> None:
    """A native Hermes member stopped by its provider's quota goes back to the board's queue, which starts
    it again every few minutes: it pauses for the user instead, whatever the workflow."""
    if team.get("archived") or team.get("state") != "running":
        return
    from . import quota_holds

    tasks = [tid for tid, entry in (team.get("tasks") or {}).items()
             if entry.get("executor") == "hermes" and not entry.get("pending_fallback")]
    if not tasks:
        return
    with board_conn(slug) as conn:
        marks = ",".join("?" * len(tasks))
        limited = [row[0] for row in conn.execute(
            f"SELECT t.id FROM tasks t WHERE t.id IN ({marks}) AND t.status = 'ready' AND t.claim_lock IS NULL AND "
            "(SELECT r.outcome FROM task_runs r WHERE r.task_id = t.id ORDER BY r.id DESC LIMIT 1) = 'rate_limited'", tasks)]
    if not limited:
        return
    with kbc()._dispatch_tick_lock(kb().kanban_db_path(board=slug)) as held:
        if not held:
            return
        with board_conn(slug) as conn:
            for tid in limited:
                task, run = kb().get_task(conn, tid), kb().latest_run(conn, tid)
                if task is None or task.status != "ready" or task.claim_lock or not run or run.outcome != "rate_limited":
                    continue
                reason = task.last_failure_error or "模型服务限流或额度用完"
                if limit := quota_holds.limit_if_held(slug, conn, tid, "hermes", reason, run_row=run.id):
                    quota_holds.hold(slug, conn, tid, "hermes", limit, phase="runtime")


def reroute_native_work(slug: str, team: dict) -> None:
    """Apply a /work chain when the current runner is a native Hermes worker."""
    if team.get("workflow") != "work" or team.get("archived") or team.get("state") != "running":
        return
    from . import quota_holds

    tasks = {tid: entry for tid, entry in (team.get("tasks") or {}).items()
             if entry.get("chain") and entry.get("executor") == "hermes" and not entry.get("pending_fallback")
             and not quota_holds.held(team, tid) and not entry.get("terminated") and not entry.get("quota_resume")}
    if not tasks:
        return
    # The native dispatcher also uses this lock. Don't take a task it is about to claim.
    with kbc()._dispatch_tick_lock(kb().kanban_db_path(board=slug)) as held:
        if not held:
            return
        with board_conn(slug) as conn:
            info = runners.check(["hermes"]).get("hermes") or {}
            for tid, entry in tasks.items():
                task = kb().get_task(conn, tid)
                if (task is None or task.assignee != EXECUTOR_ASSIGNEE["hermes"] or task.claim_lock
                        or task.status not in ("ready", "blocked")):
                    continue
                trail = entry.get("trail") or []
                if task.status == "blocked" and (
                    task.block_kind == "needs_input" or (trail and trail[-1].get("to") is None)
                ):
                    continue  # waiting for the user to answer or to pick another runner
                error = task.last_failure_error
                if error:
                    run = kb().latest_run(conn, tid)
                    kind = "quota" if run and run.outcome == "rate_limited" else runners.classify_failure(error)
                    if kind:
                        reroute(slug, conn, tid, "hermes", error, phase="runtime", fail_kind=kind,
                                run_row=run.id if run else None)
                        continue
                if task.status == "ready" and info and not info.get("available"):
                    reroute(slug, conn, tid, "hermes", info.get("reason") or "Hermes 不可用", phase="launch")


def reselect_for_retry(slug: str, conn: Any, task_id: str, *, executor: Optional[str] = None) -> Optional[str]:
    """Re-select runner on retry. When *executor* is provided by the user, switch to it explicitly
    (``chosen_by='user'``, no auto-fallback). Otherwise, an automatic task starts again from its
    chosen runner if it is back."""
    team = read_team(slug) or {}
    entry = (team.get("tasks") or {}).get(task_id) or {}
    task = kb().get_task(conn, task_id)
    current = task_executor(team, task_id, task.assignee if task else None)
    if executor and executor in EXECUTOR_ASSIGNEE:
        reason = f"用户手动切换为 {executor}"
        target = _switch(slug, conn, task_id, {"from": current, "to": executor, "reason": reason,
                                               "at": now(), "phase": "user"},
                         {"phase": "fallback", "runner": current, "to": executor, "reason": reason,
                          "text": f"用户手动换执行来源：{current} → {executor}"}, manual=True)
        if target is None:
            raise RuntimeError("未确认执行来源已切换")
        return target
    if pending := entry.get("pending_fallback"):
        target = _confirm_switch(slug, conn, task_id, pending)
        if target is None:
            raise RuntimeError("未确认此前的执行来源切换")
        return target
    chosen = entry.get("chosen") or current
    chain = entry.get("chain")
    if any(quota.stays(info) for info in runners.check(list(dict.fromkeys([current, chosen]))).values()):
        return current  # out of quota: the task asks when it is about to start, it does not change hands
    picked = runners.select(chosen, auto=runners.is_auto(entry.get("chosen_by")),
                            chain=chain if isinstance(chain, list) and chain else None)
    target = picked["executor"]
    if target is None or target == current:
        return current
    if target == chosen:
        reason = f"首选的 {chosen} 已恢复"
        text = f"重试：{chosen} 已恢复，改回由 {chosen} 执行"
    else:
        reason = runners.fallback_reason(picked) or f"{chosen} 不可用"
        text = f"重试：{reason}，改由 {target} 执行"
    result = _switch(slug, conn, task_id, {"from": current, "to": target, "reason": redact(reason, 300),
                                            "at": now(), "phase": "retry"},
                     {"phase": "fallback", "runner": current, "to": target,
                      "reason": redact(reason, 300), "text": redact(text, 600)})
    if result is None:
        raise RuntimeError("未确认执行来源已切换")
    return result
