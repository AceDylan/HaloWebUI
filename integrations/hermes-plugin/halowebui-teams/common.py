"""Shared helpers: team boards on the Hermes Kanban, the team record in board.json, redaction.

One HaloWebUI collaboration task ("team") is one Kanban board ``halo-<id>``. The Kanban
tables stay the only record of tasks, dependencies, attempts, comments and events; the
board's ``board.json`` carries the team record under ``halowebui_team`` (members, which
member owns which task, executor per member, owner, chat, workspace, paused/stopped).
Kanban keeps unknown board.json keys when it rewrites the file (``write_board_metadata``
merges over what is there), and only this plugin writes this key.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterator, Optional

logger = logging.getLogger("halowebui_teams")

BOARD_PREFIX = "halo-"
META_KEY = "halowebui_team"
# Separators after TG/QQ command words. The web uses \s; shared cases are in tests/fixtures/work_command_cases.json.
COMMAND_SEPARATORS = " \t\r\n　：:，,"
# task_events.task_id for team-level events (approve, pause, stop): the column is NOT NULL
# without a foreign key, and no task id starts with "_" (Kanban ids are t_<hex>).
TEAM_EVENT_TASK = "_team"
# The external runners in ~/.hermes/scripts that a member can be run by (same run-directory
# protocol: meta.json / progress.log / result.*, QUESTION: + answer in the same session).
RUNNER_EXECUTORS = ("officlaude", "cchclaude", "anyclaude", "reclaude", "codex", "offiagy", "agy")
EXECUTORS = ("hermes", *RUNNER_EXECUTORS)
# Heavy members the whole host runs at once at most; capacity.sample() lowers it with memory and load.
# config.yaml kanban.max_in_progress caps it too: change both.
HOST_PARALLEL = 3
GOAL_MAX = 8000  # HaloWebUI's GOAL_MAX_CHARS: in a 跨项目协作 the agreements stand at the end of the goal
# Kanban assignee per executor. "default" is the Hermes profile the gateway's dispatcher
# spawns; a runner name is not a profile, so the dispatcher leaves it to an external claimer
# (skipped_nonspawnable) and the bridge in this plugin runs it.
EXECUTOR_ASSIGNEE = {"hermes": "default", **{name: name for name in RUNNER_EXECUTORS}}
# Reason prefix of a task the bridge blocked because its runner run failed.
RUNNER_FAIL_PREFIXES = tuple(f"{name} 运行失败" for name in RUNNER_EXECUTORS)


def is_runner(executor: Any) -> bool:
    return executor in RUNNER_EXECUTORS
ASSIGNEE_EXECUTOR = {v: k for k, v in EXECUTOR_ASSIGNEE.items()}
LEAD_NAME = "team-lead"
_TEAM_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{7,63}$")
_meta_lock = threading.RLock()
# Serialize this gateway's external dispatch tick against stop/control for the same board.
_board_gates = [threading.RLock() for _ in range(64)]


def dispatch_gate(slug: str):
    return _board_gates[hash(slug) % len(_board_gates)]


def kb():
    from hermes_cli import kanban_db

    return kanban_db


def kbc():
    from hermes_cli import kanban_db_connect

    return kanban_db_connect


def now() -> int:
    return int(time.time())


def valid_team_id(team_id: Any) -> bool:
    return isinstance(team_id, str) and bool(_TEAM_ID_RE.match(team_id))


def board_slug(team_id: str) -> str:
    """``halo-`` + the first 16 alphanumerics of the HaloWebUI team id (a uuid)."""
    compact = re.sub(r"[^a-z0-9]", "", str(team_id).lower())[:16]
    if len(compact) < 8:
        raise ValueError("team id too short")
    return BOARD_PREFIX + compact


def is_team_board(slug: Optional[str]) -> bool:
    return bool(slug) and str(slug).startswith(BOARD_PREFIX)


def team_boards() -> list[str]:
    """Slugs of every team board on disk (archived = paused/stopped included)."""
    try:
        root = kb().boards_root()
    except Exception:
        return []
    if not root.is_dir():
        return []
    return sorted(
        child.name
        for child in root.iterdir()
        if child.is_dir() and child.name.startswith(BOARD_PREFIX) and (child / "board.json").exists()
    )


def read_board_raw(slug: str) -> dict:
    path = kb().board_metadata_path(slug)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return raw if isinstance(raw, dict) else {}


def read_team(slug: str) -> Optional[dict]:
    """The team record of *slug* plus ``board`` and ``archived``; None when *slug* has none."""
    raw = read_board_raw(slug)
    team = raw.get(META_KEY)
    if not isinstance(team, dict):
        return None
    out = dict(team)
    out["board"] = slug
    out["archived"] = bool(raw.get("archived"))
    return out


def update_team(slug: str, mutate: Callable[[dict], None]) -> dict:
    """Read-modify-write the team record atomically (tmp file + rename) under one lock."""
    with _meta_lock:
        path = kb().board_metadata_path(slug)
        raw = read_board_raw(slug)
        team = raw.get(META_KEY)
        if not isinstance(team, dict):
            team = {}
        mutate(team)
        raw[META_KEY] = team
        raw.setdefault("created_at", now())
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps(raw, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(tmp, path)
        return dict(team)


def set_board_archived(slug: str, archived: bool) -> None:
    """Archived boards are skipped by the gateway's dispatcher: that is 'pause dispatch'."""
    with _meta_lock:
        kb().write_board_metadata(slug, archived=archived)


@contextmanager
def board_conn(slug: str) -> Iterator[Any]:
    conn = kbc().connect(board=slug)
    try:
        yield conn
    finally:
        try:
            conn.close()
        except Exception:
            pass


def append_event(conn: Any, task_id: str, kind: str, payload: Optional[dict] = None,
                 run_id: Optional[int] = None) -> None:
    """One task_events row in its own transaction (nested-safe)."""
    with kbc().write_txn(conn, allow_nested=True):
        kb()._append_event(conn, task_id, kind, payload, run_id=run_id)


def read_log_tail(path: Path, limit: int) -> tuple[str, bool]:
    """Snapshot a regular log's last bytes without reading its history (or a concurrent append)."""
    with path.open("rb") as handle:
        size = handle.seek(0, os.SEEK_END)
        start = max(0, size - limit)
        handle.seek(start)
        return handle.read(size - start).decode("utf-8", "replace"), start > 0


def redact(text: Any, limit: int = 500, *, one_line: bool = True) -> str:
    """Hermes' secret redaction, then whitespace folding and a length cap."""
    value = "" if text is None else str(text)
    try:
        from agent.redact import redact_sensitive_text

        value = redact_sensitive_text(value)
    except Exception:
        pass
    if one_line:
        value = re.sub(r"\s+", " ", value).strip()
    else:
        value = re.sub(r"[ \t]+\n", "\n", value).strip()
    if limit and len(value) > limit:
        value = value[: max(0, limit - 1)].rstrip() + "…"
    return value


def member_of(team: Optional[dict], task_id: str) -> str:
    if not team:
        return ""
    entry = (team.get("tasks") or {}).get(task_id) or {}
    return str(entry.get("member") or "")


def task_key(team: Optional[dict], task_id: str) -> str:
    if not team:
        return ""
    entry = (team.get("tasks") or {}).get(task_id) or {}
    return str(entry.get("key") or "")


def executor_of(team: Optional[dict], member: str) -> str:
    """The runner a member's tasks start on (its chosen runner; a task may have fallen back)."""
    for entry in (team or {}).get("members") or []:
        if entry.get("name") == member:
            return str(entry.get("runner") or entry.get("executor") or "hermes")
    return "hermes"


def task_executor(team: Optional[dict], task_id: str, assignee: Optional[str] = None) -> str:
    """Who runs *task_id* now: its Kanban assignee when known (the authority after a fallback),
    else the team record's per-task executor, else its member's."""
    if assignee:
        return ASSIGNEE_EXECUTOR.get(assignee, "hermes")
    entry = ((team or {}).get("tasks") or {}).get(task_id) or {}
    if entry.get("executor") in EXECUTORS:
        return str(entry["executor"])
    return executor_of(team, member_of(team, task_id))
