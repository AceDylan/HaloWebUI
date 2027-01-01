"""What one did in HaloWebUI since a moment (the day's start on the device that asks): 星港's 今日三件事
(src/lib/components/orbit) has two real things a day beside one game, and these are their counters.
``totals`` is the same over all time, for the medals of its 成就墙 (orbit/feats.ts).

Nothing is recorded for it: each number is read from what the features keep anyway, so a page that
was closed, another device or a picture drawn from a chat all count, and nothing can be counted twice.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any

from open_webui.internal.db import get_db

log = logging.getLogger(__name__)

WINDOW_SECONDS = 26 * 3600  # a day, and the hour a clock may be off
OLD_CHAT_SECONDS = 7 * 86400
MAX_CHATS = 200
CACHE_SECONDS = 15

TOTALS_CACHE_SECONDS = 60
MAX_MODELS = 200  # answers are told by model: the most used ones
DAY = 86400

_lock = threading.Lock()
_cache: dict[str, tuple[float, int, dict[str, int]]] = {}
_totals: dict[tuple[str, int], tuple[float, dict[str, Any]]] = {}


def _messages(chat: Any) -> list[dict]:
    history = chat.get("history") if isinstance(chat, dict) else None
    messages = history.get("messages") if isinstance(history, dict) else None
    return [m for m in messages.values() if isinstance(m, dict)] if isinstance(messages, dict) else []


def _at(message: dict) -> float:
    at = message.get("timestamp")
    if isinstance(at, bool) or not isinstance(at, (int, float)):
        return 0
    return at / 1000 if at > 1e11 else at


def count_chat(chat: Any, created_at: int, since: int) -> dict[str, int]:
    """What was done in one chat since then: questions with a file, answers of 精答 / 讨论 / the live
    voice, and whether an old chat was taken up again."""
    out = dict.fromkeys(("paper", "redraw", "ask", "discuss", "voice", "old"), 0)
    for message in _messages(chat):
        if _at(message) < since:
            continue
        if message.get("role") == "user":
            # a report a background task sent in is no question of the user's
            if message.get("hermes_notice"):
                continue
            out["paper"] += bool(message.get("files"))
            out["redraw"] += bool(message.get("imageReferences"))
            out["old"] = max(out["old"], int(created_at < since - OLD_CHAT_SECONDS))
        elif message.get("done") is not False:
            out["ask"] += bool(message.get("answer_desk"))
            out["discuss"] += bool(message.get("discussion_room"))
            out["voice"] += message.get("liveVoice") is True
    return out


def _count(user_id: str, since: int, voyages: bool) -> dict[str, int]:
    from open_webui.models.chats import Chat
    from open_webui.models.image_studio import ImageStudioItem

    out = dict.fromkeys(("redraw", "draw", "ask", "discuss", "task", "paper", "voice", "old"), 0)
    with get_db() as db:
        made = (
            db.query(ImageStudioItem.kind, ImageStudioItem.data)
            .filter(
                ImageStudioItem.user_id == user_id,
                ImageStudioItem.kind.in_(("gallery", "history")),
                ImageStudioItem.created_at >= since,
            )
            .all()
        )
        chats = (
            db.query(Chat.chat, Chat.created_at)
            .filter(Chat.user_id == user_id, Chat.updated_at >= since)
            .order_by(Chat.updated_at.desc())
            .limit(MAX_CHATS)
            .all()
        )
    for kind, data in made:
        if kind == "gallery":
            out["draw"] += 1
        elif ((data or {}).get("parameters") or {}).get("references"):
            out["redraw"] += 1
    for chat, created_at in chats:
        for key, value in count_chat(chat, created_at, since).items():
            out[key] += value
    if voyages:
        from open_webui.utils import runner_voyages

        # a voyage is dated by its start: one that began before midnight and ended today counts
        out["task"] = sum(1 for v in runner_voyages.listing() if v["at"] + (v.get("duration_s") or 0) >= since)
    return out


def counts(user_id: str, since: int, *, voyages: bool) -> dict[str, int]:
    """``voyages``: whether this user may see the background tasks (an admin)."""
    now = time.time()
    since = int(min(max(since, now - WINDOW_SECONDS), now))
    with _lock:
        kept = _cache.get(user_id)
        if kept and kept[1] == since and now - kept[0] < CACHE_SECONDS:
            return kept[2]
    found = _count(user_id, since, voyages)
    with _lock:
        if len(_cache) > 200:
            _cache.clear()
        _cache[user_id] = (now, since, found)
    return found


def longest_streak(days: set[int]) -> int:
    """The most days in a row among day numbers."""
    best = 0
    for day in days:
        if day - 1 in days:
            continue
        end = day
        while end + 1 in days:
            end += 1
        best = max(best, end - day + 1)
    return best


def _count_totals(user_id: str, offset_s: int) -> dict[str, Any]:
    from sqlalchemy import func

    from open_webui.models.agent_teams import AgentTeam
    from open_webui.models.chats import Chat, ChatMessage
    from open_webui.models.files import File
    from open_webui.models.image_studio import ImageStudioItem

    with get_db() as db:
        # created_at and meta only: the chats themselves are large
        chats = db.query(Chat.created_at, Chat.meta).filter(Chat.user_id == user_id).all()
        pictures = (
            db.query(func.count(ImageStudioItem.id))
            .filter(ImageStudioItem.user_id == user_id, ImageStudioItem.kind == "gallery")
            .scalar()
        )
        files = db.query(func.count(File.id)).filter(File.user_id == user_id).scalar()
        teams = (
            db.query(func.count(AgentTeam.id))
            .filter(AgentTeam.user_id == user_id, AgentTeam.finished_at.isnot(None))
            .scalar()
        )
        answers = (
            db.query(ChatMessage.model, func.count())
            .filter(ChatMessage.user_id == user_id, ChatMessage.role == "assistant", ChatMessage.model.isnot(None))
            .group_by(ChatMessage.model)
            .order_by(func.count().desc())
            .limit(MAX_MODELS)
            .all()
        )
    kinds = dict.fromkeys(("answer_desk", "discussion_room", "video_task", "auto_route"), 0)
    for _, meta in chats:
        for key in kinds:
            kinds[key] += bool(isinstance(meta, dict) and meta.get(key))
    began = [int(at) for at, _ in chats if at]
    days = {(at + offset_s) // DAY for at in began}
    return {
        "chats": len(chats),
        "days": len(days),
        "streak": longest_streak(days),
        "age": int((time.time() - min(began)) // DAY) if began else 0,
        "pictures": pictures or 0,
        "files": files or 0,
        "teams": teams or 0,
        "asks": kinds["answer_desk"],
        "discussions": kinds["discussion_room"],
        "films": kinds["video_task"],
        "autos": kinds["auto_route"],
        "models": {model: count for model, count in answers if model},
    }


def totals(user_id: str, offset_minutes: int) -> dict[str, Any]:
    """``offset_minutes``: how far the clock of the one who asks is ahead of UTC (their days)."""
    offset_s = max(-14 * 60, min(offset_minutes, 14 * 60)) * 60
    now = time.time()
    with _lock:
        kept = _totals.get((user_id, offset_s))
        if kept and now - kept[0] < TOTALS_CACHE_SECONDS:
            return kept[1]
    found = _count_totals(user_id, offset_s)
    with _lock:
        if len(_totals) > 200:
            _totals.clear()
        _totals[(user_id, offset_s)] = (now, found)
    return found
