"""The star fleet's voyage log (src/lib/components/orbit): the first success of a chain of
background runs (a task and its continuations) is one voyage.

Hermes deletes a run 30 days after its last change, so what it lists is not the history. Every
answer of ``hermes_jobs.runner_stats`` is added to one file in DATA_DIR instead, whichever page
asked for it, and every device reads that file.
"""

import asyncio
import json
import logging
import math
import os
import threading
import time
from pathlib import Path
from typing import Any, Optional

from open_webui.env import DATA_DIR

log = logging.getLogger(__name__)

FILE = "runner_voyages.json"
# Only the latest voyages keep what the log page shows of them (project, title), and which run
# succeeded when that was not the first one: the report under which its crate stands.
DETAILED = 120
DETAILS = ("project", "title", "run")
# How long it took and how much was done stay for good: records, stamps and the weekly awards read them.
NUMBERS = ("duration_s", "tool_calls")
# Which chain a run belongs to is asked for as long as a run started after it can be listed.
ROOT_SECONDS = 180 * 86400
# After the first full seed, incremental syncs only ask Hermes for recent runs so opening the
# fleet does not force Hermes to re-price 90 days of runs on every view.
MIN_SYNC_DAYS = 3
SYNC_OVERLAP_DAYS = 2
SYNC_STAMP_SECONDS = 3600
# 「平时 8 到 20 分钟」: from an agent's latest finished tasks, once there are enough to say so.
USUAL_DAYS = 90
USUAL_RUNS = 40
USUAL_LEAST = 5
# ... from a log no older than this while tasks are running (``stale``).
USUAL_STALE_SECONDS = 86400
_lock = threading.Lock()
# the log as it was last read for ``usual``: (the file's mtime, when, what it said)
_usual: Optional[tuple[int, float, dict]] = None


def _path() -> Path:
    return Path(DATA_DIR) / FILE


def _load() -> dict:
    """{"voyages": {root run: {agent, at, numbers, details}}, "roots": {continuation: [root run, started]},
    "synced_at": when, "numbers": whether all runs Hermes has were read since numbers are kept}"""
    path = _path()
    try:
        book = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(book["voyages"], dict) and isinstance(book["roots"], dict):
            return book
    except FileNotFoundError:
        return {"voyages": {}, "roots": {}}
    except (ValueError, KeyError, TypeError):
        pass
    aside = f"{path}.bad-{int(time.time())}"
    os.replace(path, aside)
    log.error("voyage log unreadable, kept as %s; starting again from what Hermes lists", aside)
    return {"voyages": {}, "roots": {}}


def _save(book: dict) -> None:
    path = _path()
    temporary = f"{path}.tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(book, handle, ensure_ascii=False, separators=(",", ":"))
    os.replace(temporary, path)


def _number(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return value if math.isfinite(value) else None


def _valid_rows(runs: list[dict]) -> list[dict]:
    return sorted(
        (r for r in runs if r.get("run_id") and _number(r.get("started_at"))),
        key=lambda r: r["started_at"],
    )


def _root_of(
    run_id: str,
    parents: dict[str, str],
    roots: dict[str, list],
    voyages: dict[str, dict],
    full: bool,
) -> Optional[str]:
    seen = set()
    while run_id not in seen:
        seen.add(run_id)
        if run_id in roots:
            return roots[run_id][0]
        parent = parents.get(run_id)
        if parent is None:
            return run_id if full or run_id in voyages else None
        if not parent:
            return run_id
        run_id = parent
    return run_id


def _add(book: dict, runs: list[dict], full: bool) -> tuple[bool, bool]:
    """Add the voyages among *runs*; return ``(changed, unresolved)``.
    *full*: the runs are all Hermes has. In a shorter list a run whose predecessor is unknown
    waits for a full one, or the same chain would be counted again under another name."""
    voyages, roots = book["voyages"], book["roots"]
    rows = _valid_rows(runs)
    parents = {str(r["run_id"]): str(r.get("parent_run") or "") for r in rows}

    changed = False
    unresolved = False
    about: dict[str, dict] = {}
    for row in rows:
        run_id = str(row["run_id"])
        root = _root_of(run_id, parents, roots, voyages, full)
        if root is None:
            unresolved = True
            continue
        if parents[run_id] and run_id not in roots:
            roots[run_id] = [root, int(row["started_at"])]
            changed = True
        told = about.setdefault(root, {})
        for key, size in (("project", 32), ("title", 72)):
            text = str(row.get(key) or "").strip()[:size]
            if text:
                told.setdefault(key, text)
        if row.get("status") != "success" or not row.get("agent"):
            continue
        numbers = {key: row[key] for key in NUMBERS if _number(row.get(key)) is not None}
        if root in voyages:
            # Until 2027 the numbers of older voyages were dropped: what Hermes still has comes back.
            kept = voyages[root]
            if kept["at"] == row["started_at"] and numbers.keys() - kept.keys():
                voyages[root] = {**numbers, **kept}
                changed = True
            continue
        voyage = {"agent": str(row["agent"]), "at": row["started_at"], **numbers}
        if run_id != root:
            voyage["run"] = run_id
        voyages[root] = {**voyage, **told}
        changed = True
    return changed, unresolved


def _trim(book: dict, now: float) -> None:
    latest = sorted(book["voyages"].values(), key=lambda v: v["at"], reverse=True)
    for voyage in latest[DETAILED:]:
        for key in DETAILS:
            voyage.pop(key, None)
    book["roots"] = {k: v for k, v in book["roots"].items() if v[1] > now - ROOT_SECONDS}


def sync_days(max_days: int) -> int:
    """How many days of runs to ask Hermes for: full history before the first seed (or after a
    long gap), otherwise a short overlapping window so opening the fleet stays fast."""
    with _lock:
        book = _load()
    synced_at = _number(book.get("synced_at"))
    if synced_at is None or not (book["voyages"] or book["roots"]) or not book.get("numbers"):
        return max_days
    now = time.time()
    if synced_at > now + SYNC_STAMP_SECONDS:
        return max_days
    elapsed_days = math.ceil(max(0.0, now - synced_at) / 86400)
    return min(max_days, max(MIN_SYNC_DAYS, elapsed_days + SYNC_OVERLAP_DAYS))


def has_unresolved(runs: list[dict]) -> bool:
    """Whether any run in *runs* has a predecessor unknown to both *runs* and the saved log."""
    rows = _valid_rows(runs)
    if not rows:
        return False
    parents = {str(r["run_id"]): str(r.get("parent_run") or "") for r in rows}
    with _lock:
        book = _load()
        voyages, roots = book["voyages"], book["roots"]
        return any(
            _root_of(str(row["run_id"]), parents, roots, voyages, False) is None
            for row in rows
        )


def record(runs: list[dict], full: bool, *, days: Optional[int] = None) -> bool:
    with _lock:
        book = _load()
        now = time.time()
        changed, unresolved = _add(book, runs, full)
        prev = _number(book.get("synced_at"))
        covered = bool(book["voyages"] or book["roots"]) and (
            full
            or (
                not unresolved
                and prev is not None
                and days is not None
                and now - days * 86400 <= prev
            )
        )
        stamp = covered and (
            prev is None or changed or now - prev >= SYNC_STAMP_SECONDS or now < prev
        )
        if stamp:
            book["synced_at"] = int(now)
        if full and not book.get("numbers"):
            book["numbers"] = changed = True
        if changed or stamp:
            _trim(book, now)
            _save(book)
        return unresolved


async def remember(runs: list[dict], full: bool, *, days: Optional[int] = None) -> bool:
    """``record`` for a page that asked for something else: it never fails that page."""
    try:
        return await asyncio.to_thread(record, runs, full, days=days)
    except Exception as e:
        log.warning("voyage log not updated: %r", e)
        return False


def _at_share(rows: list[float], share: float) -> float:
    """The value *share* of the way through the sorted *rows*."""
    place = (len(rows) - 1) * share
    low = math.floor(place)
    high = min(low + 1, len(rows) - 1)
    return rows[low] + (rows[high] - rows[low]) * (place - low)


def usual() -> dict[str, dict]:
    """How long each agent's tasks take: ``{agent: {"low", "high", "long"}}`` in seconds, the middle
    half of the latest ones, and what nine in ten stay under. An agent with too few is left out.
    Read again only when the log has changed: the page asks every few seconds."""
    global _usual
    now = time.time()
    try:
        stamp = _path().stat().st_mtime_ns
    except OSError:
        return {}
    if _usual and _usual[0] == stamp and now - _usual[1] < SYNC_STAMP_SECONDS:
        return _usual[2]
    with _lock:
        rows = sorted(_load()["voyages"].values(), key=lambda v: v["at"], reverse=True)
    took: dict[str, list[float]] = {}
    for row in rows:
        seconds = _number(row.get("duration_s"))
        mine = took.setdefault(str(row.get("agent") or ""), [])
        if seconds and seconds > 0 and row["at"] > now - USUAL_DAYS * 86400 and len(mine) < USUAL_RUNS:
            mine.append(float(seconds))
    found = {
        agent: {name: round(_at_share(sorted(mine), share)) for name, share in (("low", 0.25), ("high", 0.75), ("long", 0.9))}
        for agent, mine in took.items()
        if agent and len(mine) >= USUAL_LEAST
    }
    _usual = (stamp, now, found)
    return found


def stale() -> bool:
    """Whether the log was last brought up to date more than a day ago (or never)."""
    with _lock:
        synced_at = _number(_load().get("synced_at"))
    return synced_at is None or not 0 <= time.time() - synced_at < USUAL_STALE_SECONDS


def listing() -> list[dict]:
    """Every voyage, newest first; the latest with the further runs of their chain (``later``): a
    list of tasks shows a chain under its last run, whose id need not tell the first."""
    with _lock:
        book = _load()
    found = sorted(({"id": k, **v} for k, v in book["voyages"].items()), key=lambda v: v["at"], reverse=True)
    later: dict[str, list[str]] = {}
    for run_id, (root, _) in book["roots"].items():
        later.setdefault(root, []).append(run_id)
    for voyage in found[:DETAILED]:
        if voyage["id"] in later:
            voyage["later"] = sorted(later[voyage["id"]])
    return found
