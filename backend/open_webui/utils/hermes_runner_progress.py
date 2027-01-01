"""
Progress of background runners (reclaude / codex / agy) launched from a chat.

A runner started with ``--detach`` works for many minutes after the hermes
turn that launched it has ended. Its reporter (``runner-progress.py`` on the
hermes host) posts ``mode=progress`` notifications - at the start, every few
minutes, at the end - and the chat shows "reclaude · 已运行 12 分钟 · 第 198
步 · 最近…" without asking hermes (a "查看进度" turn cost about two minutes).

In memory only: a restart forgets them until the next report arrives.
"""

import re
import time
from typing import Optional

from open_webui.models.chats import Chats

# A reporter posts at least every few minutes; after this long without one the
# runner (or its reporter) is gone and the entry would only mislead.
PROGRESS_STALE_SECONDS = 20 * 60
TERMINAL_RUNNER_STATUSES = {"finished", "success", "failed", "error", "cancelled", "stopped"}
ACTIVITY_MAX_CHARS = 300
# The last steps one by one, as the page's fight plays them (orbit/battle.ts).
BEATS_MAX = 16
BEAT_KINDS = {"scout", "forge", "test", "ship", "web", "other"}

_PROGRESS: dict[str, dict] = {}


def _prune(now: float) -> None:
    for run_id, entry in list(_PROGRESS.items()):
        if now - float(entry.get("updated_at") or 0) > PROGRESS_STALE_SECONDS:
            _PROGRESS.pop(run_id, None)


def clean_beats(beats) -> Optional[list]:
    """The steps of a report that read as steps, oldest first; None when it carries none (an
    older reporter): a malformed one must not cost the whole report."""
    if not isinstance(beats, list):
        return None
    found = {}
    for beat in beats[-4 * BEATS_MAX:]:
        if not isinstance(beat, dict):
            continue
        step = beat.get("n")
        if isinstance(step, bool) or not isinstance(step, int) or step < 1:
            continue
        kind = beat.get("k")
        entry = {"n": step, "k": kind if isinstance(kind, str) and kind in BEAT_KINDS else "other"}
        what = " ".join(str(beat.get("w") or "").split())[:40]
        if what:
            entry["w"] = what
        if beat.get("f"):
            entry["f"] = True
        found[step] = entry
    return [found[step] for step in sorted(found)][-BEATS_MAX:] or None


def _chat_source(chat) -> str:
    imported = (getattr(chat, "meta", None) or {}).get("hermes_session") or {}
    source = str(imported.get("source") or "").strip().lower() if isinstance(imported, dict) else ""
    return source if source in ("telegram", "qqbot") else "web"


def record_runner_progress(
    *,
    chat_id: str,
    run_id: str,
    agent: str = "",
    status: str = "running",
    started_at: Optional[float] = None,
    step: Optional[int] = None,
    last_activity: str = "",
    model: Optional[str] = None,
    reasoning_effort: Optional[str] = None,
    model_source: Optional[str] = None,
    beats: Optional[list] = None,
    now: Optional[float] = None,
) -> Optional[dict]:
    """Store one progress report; returns the entry (None once the run ended
    or when the chat is unknown)."""
    now = time.time() if now is None else now
    _prune(now)
    run_id = str(run_id or "").strip()
    if not run_id:
        return None
    status = str(status or "running").strip().lower()
    if status in TERMINAL_RUNNER_STATUSES:
        _PROGRESS.pop(run_id, None)
        return None
    chat = Chats.get_chat_by_id(chat_id)
    if chat is None:
        return None
    previous = _PROGRESS.get(run_id, {})
    if previous.get("chat_id") != chat_id or previous.get("user_id") != chat.user_id:
        previous = {}
    # A legacy heartbeat (including inbox seeding) has no model fields. Keep the last
    # snapshot for this run only. A new snapshot replaces both fields as a unit.
    if model is None and reasoning_effort is None:
        model = previous.get("model")
        reasoning_effort = previous.get("reasoning_effort")
        model_source = previous.get("model_source")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_./+()\[\] -]{0,127}", model or ""):
        model = None
    if reasoning_effort not in {"none", "minimal", "low", "medium", "high", "xhigh", "max", "auto"}:
        reasoning_effort = None
    entry = {
        "model": model,
        "reasoning_effort": reasoning_effort,
        "model_source": model_source,
        "run_id": run_id,
        "chat_id": chat_id,
        "user_id": chat.user_id,
        # A Telegram / QQ conversation imported here (its runs report to it since 2026-12-06).
        "source": _chat_source(chat),
        "agent": str(agent or previous.get("agent") or "runner")[:32],
        "status": status[:32],
        "started_at": float(started_at) if started_at else previous.get("started_at"),
        "step": int(step) if step is not None else previous.get("step"),
        "last_activity": " ".join(str(last_activity or "").split())[:ACTIVITY_MAX_CHARS]
        or previous.get("last_activity", ""),
        "beats": clean_beats(beats) or previous.get("beats") or [],
        "updated_at": now,
    }
    _PROGRESS[run_id] = entry
    return entry


def get_runner_progress(run_id: Optional[str]) -> Optional[dict]:
    """The live entry for `run_id`, if its runner is still reporting."""
    _prune(time.time())
    return _PROGRESS.get(str(run_id or ""))


# a run going on by itself after another one: "<id>-a1" (a quota pause resumed, an answer round)
_AUTO_ROUND_RE = re.compile(r"(?:-a\d+)+")


def chat_runner_progress(
    chat_id: str,
    run_id: str = "",
    *,
    user_id: Optional[str] = None,
    since: Optional[float] = None,
    exclude=(),
) -> Optional[dict]:
    """The newest live entry of the chat: of the run *run_id* or one going on after it
    (``<id>-aN``, a run resumed after its quota pause); without *run_id*, any run of the chat
    that reported at or after *since* (a run Hermes launched through its model, whose id the
    reply never learnt). Run ids in *exclude* (runs another reply launched) are skipped."""
    _prune(time.time())
    run_id = str(run_id or "").strip()
    found = []
    for entry in _PROGRESS.values():
        rid = str(entry.get("run_id") or "")
        if entry.get("chat_id") != chat_id or rid in exclude:
            continue
        if user_id is not None and entry.get("user_id") != user_id:
            continue
        if run_id:
            if rid != run_id and not (rid.startswith(run_id) and _AUTO_ROUND_RE.fullmatch(rid[len(run_id):])):
                continue
        elif since is not None and float(entry.get("updated_at") or 0) < since:
            continue
        found.append(entry)
    return max(found, key=lambda e: float(e.get("updated_at") or 0)) if found else None


def clear_runner_progress(run_id: Optional[str]) -> None:
    """The run's report arrived: it is no longer running."""
    if run_id:
        _PROGRESS.pop(str(run_id), None)


def list_runner_progress(user_id: str, now: Optional[float] = None) -> list:
    now = time.time() if now is None else now
    _prune(now)
    runs = [
        {
            **{key: value for key, value in entry.items() if key != "user_id"},
            "title": Chats.get_chat_title_by_id(entry["chat_id"]),
        }
        for entry in _PROGRESS.values()
        if entry.get("user_id") == user_id
    ]
    runs.sort(key=lambda entry: entry.get("started_at") or entry.get("updated_at") or 0)
    return runs
