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
# Only the latest voyages keep what the log page shows of them (project, title, time, tool calls).
DETAILED = 120
DETAILS = ("project", "title", "duration_s", "tool_calls")
# Which chain a run belongs to is asked for as long as a run started after it can be listed.
ROOT_SECONDS = 180 * 86400
_lock = threading.Lock()


def _path() -> Path:
    return Path(DATA_DIR) / FILE


def _load() -> dict:
    """{"voyages": {root run: {agent, at, details}}, "roots": {continuation: [root run, started]}}"""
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


def _add(book: dict, runs: list[dict], full: bool) -> bool:
    """Add the voyages among *runs*; whether anything changed. *full*: the runs are all Hermes
    has. In a shorter list a run whose predecessor is unknown waits for a full one, or the same
    chain would be counted again under another name."""
    voyages, roots = book["voyages"], book["roots"]
    rows = sorted(
        (r for r in runs if r.get("run_id") and _number(r.get("started_at"))),
        key=lambda r: r["started_at"],
    )
    parents = {str(r["run_id"]): str(r.get("parent_run") or "") for r in rows}

    def root_of(run_id: str) -> Optional[str]:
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

    changed = False
    about: dict[str, dict] = {}
    for row in rows:
        run_id = str(row["run_id"])
        root = root_of(run_id)
        if root is None:
            continue
        if parents[run_id] and run_id not in roots:
            roots[run_id] = [root, int(row["started_at"])]
            changed = True
        told = about.setdefault(root, {})
        for key, size in (("project", 32), ("title", 72)):
            text = str(row.get(key) or "").strip()[:size]
            if text:
                told.setdefault(key, text)
        if row.get("status") != "success" or not row.get("agent") or root in voyages:
            continue
        voyage = {"agent": str(row["agent"]), "at": row["started_at"]}
        for key in ("duration_s", "tool_calls"):
            if _number(row.get(key)) is not None:
                voyage[key] = row[key]
        voyages[root] = {**voyage, **told}
        changed = True
    return changed


def _trim(book: dict, now: float) -> None:
    latest = sorted(book["voyages"].values(), key=lambda v: v["at"], reverse=True)
    for voyage in latest[DETAILED:]:
        for key in DETAILS:
            voyage.pop(key, None)
    book["roots"] = {k: v for k, v in book["roots"].items() if v[1] > now - ROOT_SECONDS}


def record(runs: list[dict], full: bool) -> None:
    with _lock:
        book = _load()
        if _add(book, runs, full):
            _trim(book, time.time())
            _save(book)


async def remember(runs: list[dict], full: bool) -> None:
    """``record`` for a page that asked for something else: it never fails that page."""
    try:
        await asyncio.to_thread(record, runs, full)
    except Exception as e:
        log.warning("voyage log not updated: %r", e)


def listing() -> list[dict]:
    """Every voyage, newest first."""
    with _lock:
        voyages = _load()["voyages"]
    return sorted(({"id": k, **v} for k, v in voyages.items()), key=lambda v: v["at"], reverse=True)
