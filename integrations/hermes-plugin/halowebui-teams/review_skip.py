"""A /work review that passed settles the review rounds planned after it.

A /work plan lays its review loop out in advance: review → fixer(s) → re-review, as many rounds as the
strategy says. Once a review (the first one or a re-review) writes 「结论：通过」 and none of the fix /
re-review tasks after it has started, they have nothing left to do: each would start a runner only to
write 「无需修复」 or confirm the pass. They are completed here at once instead, without a runner:

* a fix task with 「无需修复」 (the deck shows it as a skipped step);
* a re-review with the passing verdict on its first line, so the review gate before shipping
  (``deploy.final_review_block``) still reads one, and a note that it carried the earlier pass.

Called by the runner tick between following running tasks (where a review completes) and launching
ready ones, so the skipped tasks never start. Anything else after the passing review (a task the
lead added, a round already running) leaves the loop alone.
"""

from __future__ import annotations

from .common import append_event, board_conn, kb, logger

FIX_STEPS = ("fix", "fix_frontend")
LOOP_STEPS = (*FIX_STEPS, "review")
PENDING = ("todo", "ready")


def _result(conn, task) -> str:
    if task.result:
        return task.result
    runs = kb().list_runs(conn, task.id)
    return (runs[-1].summary if runs else "") or ""


def _text(step: str, review_key: str) -> str:
    if step in FIX_STEPS:
        return f"无需修复：{review_key} 审阅结论为通过，这一步没有启动执行器，自动跳过。"
    return (f"结论：通过\n{review_key} 审阅结论已是通过，之后没有修复改动，这一轮复审没有启动执行器，"
            "沿用该结论自动跳过。")


def tick_board(slug: str, team: dict) -> list[str]:
    """Settle the rounds after a passing review; returns the keys of the tasks it completed."""
    if team.get("workflow") != "work" or team.get("archived") or team.get("state") != "running":
        return []
    entries = sorted(((tid, e) for tid, e in (team.get("tasks") or {}).items() if isinstance(e, dict)),
                     key=lambda item: item[1].get("seq") or 0)
    if not any(e.get("step") in FIX_STEPS for _, e in entries):
        return []  # no fix rounds (the reviewer fixes, or a read-only goal)
    settled: list[str] = []
    with board_conn(slug) as conn:
        state = {row[0]: (row[1], row[2]) for row in conn.execute("SELECT id, status, claim_lock FROM tasks")}
        done = [i for i, (tid, e) in enumerate(entries)
                if e.get("step") == "review" and state.get(tid, ("", None))[0] == "done"]
        if not done:
            return []
        rest = entries[done[-1] + 1:]
        if not rest or any(e.get("step") not in LOOP_STEPS or state.get(tid, ("", None))[0] not in PENDING
                           or state[tid][1] for tid, e in rest):
            return []
        review_id, review_entry = entries[done[-1]]
        review = kb().get_task(conn, review_id)
        from .deploy import review_verdict

        if review is None or review_verdict(_result(conn, review)) != "pass":
            return []
        review_key = str(review_entry.get("key") or "")
        for tid, entry in rest:  # in plan order: each completion promotes the next round
            text = _text(entry.get("step"), review_key)
            if not kb().complete_task(conn, tid, result=text, summary=text):
                break
            append_event(conn, tid, "halo_team", {"action": "review_passed_skip", "review": review_key})
            settled.append(str(entry.get("key") or tid))
    if settled:
        logger.info("halowebui-teams: %s passed, skipped %s on %s", review_key, ", ".join(settled), slug)
    return settled
