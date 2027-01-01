"""战绩 — how an executor did at a kind of work, shown beside it where a plan is approved and where the
/work steps are set up. It only tells: nothing here picks, ranks or changes an executor, since the
hard work often goes to the same one.

Counted from the boards, like the time estimates (progress.py): one entry for each task an executor
worked on, compared only within the same kind (the /work step, or the member's task kind). A question
to the user, a pause for quota, a runner that could not start and a step settled without a runner are
not its doing and do not count against it.

* ``first_pass``: of the /work development and fix steps with a review after them (``judged``), how
  many the first such review let through. In a split team a review whose must-fix items are all for the
  other side let this one through too.
* ``clean``: finished without a failed attempt.
* ``median``: seconds of the attempt that finished.

Only the owner's own teams. With fewer than ``MIN`` the page says so and shows no figures.
"""

from __future__ import annotations

import json
import statistics
import threading
import time
from typing import Any, Optional

from .common import ASSIGNEE_EXECUTOR, board_conn, kb, logger, now, read_team, redact, team_boards

TTL = 600
RECENT = 20  # the last ones: how it did a year ago says little about what it runs now
MIN = 8
LONGEST = 6 * 3600
# A step completed by the review loop itself (review_loop._settle_text, _side_text): nobody worked on it.
SETTLED = "没有启动执行器"
# the review's item tags of the step's own side and the other (review_loop.SIDE_TAGS)
SIDES = {"dev": "fix", "frontend": "fix_frontend", "fix": "fix", "fix_frontend": "fix_frontend"}
_cache: dict[str, Any] = {"at": 0.0, "rows": None}
_lock = threading.Lock()


def _meta(raw: Any) -> dict:
    try:
        value = json.loads(raw) if raw else {}
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _let_through(step: str, text: str, split: bool) -> Optional[bool]:
    """Whether this review let the step's work through; None when it wrote no verdict."""
    from .deploy import review_verdict
    from .review_loop import SIDE_TAGS

    verdict = review_verdict(text)
    if not verdict:
        return None
    if verdict == "pass":
        return True
    own, other, _side = SIDE_TAGS[SIDES[step]]
    return split and other in text and own not in text


def _board_rows(slug: str, team: dict) -> list[dict]:
    from .review_loop import _result
    from .teams import run_failed

    if team.get("effort") == "quick":
        return []  # a quick answer is no measure of the same kind of work
    kinds = {m.get("name"): m.get("kind") for m in team.get("members") or [] if isinstance(m, dict)}
    entries = sorted(((tid, e) for tid, e in (team.get("tasks") or {}).items() if isinstance(e, dict)),
                     key=lambda item: item[1].get("seq") or 0)
    out: list[dict] = []
    with board_conn(slug) as conn:
        tasks = {task.id: task for task in kb().list_tasks(conn, include_archived=True)}
        attempts: dict[str, list] = {}
        for task_id, outcome, started, ended, raw in conn.execute(
                "SELECT task_id, outcome, started_at, ended_at, metadata FROM task_runs ORDER BY id").fetchall():
            attempts.setdefault(task_id, []).append((outcome, started, ended, _meta(raw)))
        reviews = [(e.get("seq") or 0, _result(conn, tasks[tid])) for tid, e in entries
                   if e.get("step") == "review" and tid in tasks and tasks[tid].status == "done"]
    split = {"dev", "frontend"} <= {e.get("step") for _, e in entries}
    for task_id, entry in entries:
        task, runs = tasks.get(task_id), attempts.get(task_id) or []
        step, kind = entry.get("step"), kinds.get(entry.get("member"))
        if task is None or not runs or not (step or kind) or SETTLED in (task.result or ""):
            continue
        executor = ASSIGNEE_EXECUTOR.get(task.assignee or "", "") or entry.get("executor") or "hermes"
        done = task.status == "done"
        failed: dict[str, int] = {}
        for outcome, _started, _ended, meta in runs:
            if run_failed(outcome, meta):
                # an attempt before a hand-over was another runner's
                who = str(meta.get("runner") or ("" if entry.get("trail") else executor))
                failed[who] = failed.get(who, 0) + 1
        row = {"owner": str(team.get("owner") or ""), "group": f"step:{step}" if step else f"kind:{kind}",
               "team_id": str(team.get("team_id") or ""), "team": redact(team.get("title"), 80),
               "key": str(entry.get("key") or ""), "title": redact(_bare_title(task.title, entry), 80)}
        if done:
            last = next((r for r in reversed(runs) if r[0] == "completed"), None)
            spent = float(last[2]) - float(last[1]) if last and last[1] and last[2] else 0.0
            text = next((text for seq, text in reviews if seq > (entry.get("seq") or 0)), None) if step in SIDES else None
            out.append({**row, "executor": executor, "done": True, "failed": failed.pop(executor, 0),
                        "at": int(task.completed_at or (last[2] if last else 0) or 0),
                        "seconds": round(spent) if 0 < spent <= LONGEST else None,
                        "passed": None if text is None else _let_through(step, text, split)})
        elif task.status in ("running", "ready", "todo"):
            continue  # not over yet
        for who, count in failed.items():
            if who:  # it did not finish: handed on, or left there
                out.append({**row, "executor": who, "done": False, "failed": count, "at": int(runs[-1][2] or 0),
                            "seconds": None, "passed": None})
    return out


def _bare_title(title: Any, entry: dict) -> str:
    title, key = str(title or ""), str(entry.get("key") or "")
    return title[len(key):].strip() if key and title.startswith(f"{key} ") else title


def _rows() -> list[dict]:
    with _lock:  # one scan at a time; whoever waited reads what it found
        if _cache["rows"] is not None and time.time() - _cache["at"] < TTL:
            return _cache["rows"]
        rows: list[dict] = []
        for slug in team_boards():
            try:
                rows += _board_rows(slug, read_team(slug) or {})
            except Exception:  # noqa: BLE001 — one broken board must not hide the rest
                logger.warning("halowebui-teams: no record read from %s", slug, exc_info=True)
        _cache.update(at=time.time(), rows=rows)
        return rows


def records(owner: Optional[str]) -> dict:
    from .progress import KIND_LABELS
    from .work_strategy import ROLE_LABELS

    groups: dict[tuple, list[dict]] = {}
    for row in _rows():
        if owner and row["owner"] == str(owner):
            groups.setdefault((row["executor"], row["group"]), []).append(row)
    out = []
    for (executor, group), rows in sorted(groups.items()):
        rows = sorted(rows, key=lambda r: r["at"], reverse=True)[:RECENT]
        where, name = group.split(":", 1)
        judged = [r for r in rows if r["passed"] is not None]
        spent = [r["seconds"] for r in rows if r["seconds"]]
        out.append({
            "executor": executor, "group": group,
            "label": (ROLE_LABELS if where == "step" else KIND_LABELS).get(name, name),
            "runs": len(rows), "judged": len(judged), "first_pass": sum(r["passed"] for r in judged),
            "clean": sum(r["done"] and not r["failed"] for r in rows),
            "median": round(statistics.median(spent)) if spent else None,
            "items": [{k: r[k] for k in ("team_id", "team", "key", "title", "at", "seconds", "done", "failed", "passed")}
                      for r in rows],
        })
    return {"records": out, "min": MIN, "recent": RECENT, "at": now()}
