"""The review loop of a /work team runs until a review passes; nobody sets a number of rounds.

The plan lays out the first round only: review → fixer(s) → re-review (or, when the reviewer fixes it
all itself, one 「审阅并修复问题」). Once a review on the board is done:

* **it passed** (a verdict line, or a line that opens with one) and only fix / re-review tasks that have not started follow it → they are completed at
  once without a runner: fixers with 「无需修复」 (the deck shows a skipped step), re-reviews with the
  passing verdict on their first line, so the review gate before shipping
  (``deploy.final_review_block``) still reads one;
* **it asked for fixes, for one side only** (split fixing: every must-fix item tagged 【后端】, or every
  one 【前端】) and the round's fixers have not started → the other side's fixer is completed at once
  with 「无需修复」 instead of starting a runner to say so;
* **it asked for fixes** (or wrote no verdict) and it is the last task of the board → the next round
  goes on the board: the same fixer(s) and a re-review (or another 「审阅并修复问题」), and the team's
  ``strategy.final_review`` moves to the new review. After ``MAX_REVIEW_ROUNDS`` re-reviews the loop
  stops: the team completes, the gate reads 「需要修复」 and nothing ships until the user decides.

``tick_board`` runs in the runner tick between following running tasks (where a review completes) and
launching ready ones, so skipped tasks never start and the next round starts in the same tick.
``round_due`` keeps the team from being marked completed in the moment between a failing review and
its next round. A task the lead added after the review, or a round already started, leaves it alone.
"""

from __future__ import annotations

import re
from typing import Optional

from .common import TEAM_EVENT_TASK, append_event, board_conn, kb, logger, update_team

FIX_STEPS = ("fix", "fix_frontend")
LOOP_STEPS = (*FIX_STEPS, "merge", "review")
PENDING = ("todo", "ready")
_KEY_NUM = re.compile(r"^T(\d+)$")


def _result(conn, task) -> str:
    if task.result:
        return task.result
    runs = kb().list_runs(conn, task.id)
    return (runs[-1].summary if runs else "") or ""


def _verdict(text: str) -> str:
    """The release gate's reading of a review (deploy.review_verdict), so both agree on a round."""
    from .deploy import review_verdict

    return review_verdict(text)


def _settle_text(step: str, review_key: str) -> str:
    if step in FIX_STEPS:
        return f"无需修复：{review_key} 审阅结论为通过，这一步没有启动执行器，自动跳过。"
    return (f"结论：通过\n{review_key} 审阅结论已是通过，之后没有修复改动，这一轮复审没有启动执行器，"
            "沿用该结论自动跳过。")


# Split fixing: the review tags each must-fix item 【后端】 or 【前端】 (work_strategy._review_rounds).
SIDE_TAGS = {"fix": ("【后端】", "【前端】", "后端"), "fix_frontend": ("【前端】", "【后端】", "前端")}


def _idle_side_fixers(text: str, rest: list, state: dict) -> list:
    """The fixers of the round after a review asking for fixes that have nothing of their own to fix:
    the review tagged items for the other side only. Not started yet, they are settled without a
    runner instead of starting one to write 「无需修复」. Any doubt (no tags, both sides) keeps them."""
    out = []
    for tid, entry in rest:
        step = entry.get("step")
        if step not in FIX_STEPS:
            break  # this round's fixers come first, then its re-review
        own, other, _side = SIDE_TAGS[step]
        if (other in text and own not in text and state.get(tid, ("", None))[0] in PENDING
                and not state[tid][1]):
            out.append((tid, entry))
    steps = {e.get("step") for _, e in rest[:2]}
    return out if steps == set(FIX_STEPS) else []


def _side_text(step: str, review_key: str) -> str:
    side = SIDE_TAGS[step][2]
    return f"无需修复：{review_key} 的必修问题里没有{side}条目，这一步没有启动执行器，自动跳过。"


def _decide(conn, team: dict) -> Optional[tuple]:
    """("settle", review key, [(task id, entry)]) | ("settle_side", review key, [(task id, entry)])
    | ("extend", review id, review entry, entries) | None."""
    if team.get("workflow") != "work" or team.get("archived") or team.get("state") != "running":
        return None
    entries = sorted(((tid, e) for tid, e in (team.get("tasks") or {}).items() if isinstance(e, dict)),
                     key=lambda item: item[1].get("seq") or 0)
    if not any(e.get("step") == "review" for _, e in entries):
        return None  # read-only goals and other plans have no review loop
    state = {row[0]: (row[1], row[2]) for row in conn.execute("SELECT id, status, claim_lock FROM tasks")}
    done = [i for i, (tid, e) in enumerate(entries)
            if e.get("step") == "review" and state.get(tid, ("", None))[0] == "done"]
    if not done:
        return None
    review_id, review_entry = entries[done[-1]]
    rest = entries[done[-1] + 1:]
    review = kb().get_task(conn, review_id)
    if review is None:
        return None
    if _verdict(_result(conn, review)) == "pass":
        if any(e.get("gap_refill") for _, e in rest):
            return None  # what the acceptance found missing (acceptance.py): new work, not a fix round
        if rest and all(e.get("step") in LOOP_STEPS and state.get(tid, ("", None))[0] in PENDING
                        and not state[tid][1] for tid, e in rest):
            return ("settle", str(review_entry.get("key") or ""), rest)
        return None
    if rest:
        idle = _idle_side_fixers(_result(conn, review), rest, state)
        if idle:
            return ("settle_side", str(review_entry.get("key") or ""), idle)
        return None  # the next round is on the board already, or the lead added work after the review
    reviews = sum(1 for _, e in entries if e.get("step") == "review")
    from .work_strategy import MAX_REVIEW_ROUNDS

    # rounds done after the first review: its re-reviews (fixers) or its repeats (the reviewer fixes)
    if reviews - 1 >= MAX_REVIEW_ROUNDS:
        return None
    return ("extend", review_id, review_entry, entries)


def round_due(slug: str, team: dict) -> bool:
    """A review asked for fixes and its next round is not on the board yet: the team is not done."""
    with board_conn(slug) as conn:
        decision = _decide(conn, team)
    return bool(decision) and decision[0] == "extend"


def _next_key(entries: list) -> int:
    return max([int(m[1]) for _, e in entries if (m := _KEY_NUM.match(str(e.get("key") or "")))] or [0]) + 1


def _extend(conn, slug: str, team: dict, review_entry: dict, entries: list) -> list[str]:
    from . import teams, work_strategy as ws

    strategy = team.get("strategy") if isinstance(team.get("strategy"), dict) else {}
    review_cfg = strategy.get("review") if isinstance(strategy.get("review"), dict) else {}
    tail = str(review_cfg.get("ship_tail") or ws.FIX_TAIL)
    members = {m["name"]: m for m in team.get("members") or []}
    keys = dict(team.get("keys") or {})
    seq = max([int(e.get("seq") or 0) for _, e in entries] or [0])
    number = _next_key(entries)
    review_key = str(review_entry.get("key") or "")
    reviewer = members.get(review_entry.get("member") or "")
    if reviewer is None:
        return []

    def tag(member: dict) -> str:
        executor = member.get("executor") or member.get("runner") or ""
        return ws.RUNNER_TAGS.get(executor, executor)

    fixers = [e for _, e in entries if e.get("step") in FIX_STEPS]
    reviews = [e for _, e in entries if e.get("step") == "review"]
    planned: list[dict] = []
    if fixers:  # the same fixer(s) as the round before, then a re-review
        n = len(reviews)  # re-review n follows fix round n
        last_round = [e for e in fixers if e.get("key") in (review_entry.get("depends_on") or [])] or fixers[-1:]
        split = {e.get("step") for e in last_round} == set(FIX_STEPS)
        fix_keys = []
        for title, step, text in ws.fix_round_tasks(n, split):
            source = next((e for e in last_round if e.get("step") == step), last_round[0])
            member = members.get(source.get("member") or "")
            if member is None:
                return []
            key = f"T{number}"
            number += 1
            planned.append({"key": key, "title": f"{tag(member)} {title}", "description": text, "member": member["name"],
                            "depends_on": fix_keys[-1:] or [review_key], "step": step})  # in turn; lanes.py may start both
            fix_keys.append(key)
        planned.append({"key": f"T{number}", "title": f"{tag(reviewer)} {ws.rereview_title(n)}",
                        "description": ws.rereview_text(n, split, tail), "member": reviewer["name"],
                        "depends_on": fix_keys, "step": "review"})
    else:  # the reviewer fixes it all itself: once more
        n = len(reviews) + 1
        title, text = ws.review_fix_again(n, review_key, tail)
        planned.append({"key": f"T{number}", "title": f"{tag(reviewer)} {title}", "description": text,
                        "member": reviewer["name"], "depends_on": [review_key], "step": "review"})
    added: dict[str, dict] = {}
    for task in planned:
        seq += 1
        task_id, entry = teams.add_board_task(conn, slug, team, task, members[task["member"]], seq=seq, keys=keys)
        added[task_id] = entry
    final = planned[-1]["key"]

    def mutate(rec: dict) -> None:
        rec["tasks"] = {**(rec.get("tasks") or {}), **added}
        rec["keys"] = keys
        if isinstance(rec.get("strategy"), dict):
            rec["strategy"] = {**rec["strategy"], "final_review": final}

    update_team(slug, mutate)
    append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": "review_round_added", "review": review_key,
                                                      "round": n, "added": [t["key"] for t in planned]})
    return [t["key"] for t in planned]


def tick_board(slug: str, team: dict) -> list[str]:
    """Settle the rounds after a passing review, or add the next round after a failing one; returns
    the keys of the tasks it completed or added."""
    out: list[str] = []
    with board_conn(slug) as conn:
        decision = _decide(conn, team)
        if not decision:
            return []
        if decision[0] == "extend":
            out = _extend(conn, slug, team, decision[2], decision[3])
            if out:
                logger.info("halowebui-teams: %s asked for fixes, added %s on %s", decision[2].get("key"),
                            ", ".join(out), slug)
            return out
        kind, review_key, rest = decision
        for tid, entry in rest:  # in plan order: each completion promotes the next round
            text = (_side_text(entry.get("step"), review_key) if kind == "settle_side"
                    else _settle_text(entry.get("step"), review_key))
            if not kb().complete_task(conn, tid, result=text, summary=text):
                break
            append_event(conn, tid, "halo_team", {"action": "review_passed_skip" if kind == "settle" else "review_side_skip",
                                                  "review": review_key})
            out.append(str(entry.get("key") or tid))
    if out:
        logger.info("halowebui-teams: %s %s, skipped %s on %s", review_key,
                    "passed" if kind == "settle" else "left one side nothing to fix", ", ".join(out), slug)
    return out
