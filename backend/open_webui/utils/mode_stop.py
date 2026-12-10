"""Honest stop receipts for the local answer/discussion workers (not remote inference)."""
import asyncio
import time
from typing import Literal

StopOutcome = Literal["stopped", "ended", "accepted", "unconfirmed"]
WAIT_SECONDS = 10


async def request_stop(registry, chat_id: str, state_key: str) -> StopOutcome:
    live = registry.get(chat_id)
    task = getattr(live, "task", None)
    if task is None:
        return "unconfirmed"
    state = getattr(live, state_key)
    # A task in its terminal bookkeeping / after-done hook must not be cancelled again.
    terminal = state.get("status") in {"done", "error", "stopped"}
    requested = task.cancelling() or (not terminal and not task.done() and task.cancel())
    if not task.done():
        # Unlike wait_for(task), timing out or cancelling the HTTP request never interrupts
        # cleanup a second time. The original handle remains available for polling/retry.
        await asyncio.wait({task}, timeout=WAIT_SECONDS)
    if not task.done():
        return "accepted" if requested else "unconfirmed"
    settle_cancelled(registry, live, state, task)
    return terminal_outcome(state.get("status"))


def settle_cancelled(registry, live, state, task):
    if task.cancelled() and registry.get(live.chat_id) is live:
        # Cancelled before the coroutine ran its first instruction: its finally never ran.
        if state.get("status") not in {"done", "error", "stopped"}:
            state.update(status="stopped", endedAt=int(time.time() * 1000))
        live.save()
        registry.pop(live.chat_id, None)


def terminal_outcome(status) -> StopOutcome:
    return "stopped" if status == "stopped" else "ended" if status in {"done", "error"} else "unconfirmed"


def receipt(outcome: StopOutcome, detail: dict, status, *, had_worker: bool) -> dict:
    stored = terminal_outcome(status)
    if detail["running"]:
        if outcome in {"stopped", "ended"}:
            outcome = "unconfirmed"
    elif not had_worker:
        outcome = stored
    elif outcome in {"stopped", "ended"} and outcome != stored:
        # Missing persistence or a different run: never confirm a contradictory status.
        outcome = "unconfirmed"
    return {**detail, "ok": outcome != "unconfirmed", "stop_state": outcome, "stopped": outcome == "stopped"}
