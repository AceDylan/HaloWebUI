"""Read-only usage statistics for custom assistants (助手库专家图鉴与熟练度卡).

Derived purely from existing ``chat`` and ``model`` records owned by the caller, with a short
in-memory cache — zero schema changes and zero extra tracking tables.
"""

from __future__ import annotations

import threading
import time
from typing import Any

from open_webui.internal.db import get_db

CACHE_SECONDS = 60
CHATS_AT_ONCE = 20

_lock = threading.Lock()
_cache: dict[str, tuple[float, dict[str, dict[str, Any]]]] = {}


def clear_cache() -> None:
    with _lock:
        _cache.clear()


def _messages(chat: Any) -> list[dict]:
    history = chat.get("history") if isinstance(chat, dict) else None
    messages = history.get("messages") if isinstance(history, dict) else None
    return [m for m in messages.values() if isinstance(m, dict)] if isinstance(messages, dict) else []


def _extract_chat_assistant_hits(
    chat: Any, custom_ids: set[str]
) -> tuple[set[str], set[str], set[str]]:
    """Return (chat_ids, answer_ids, discuss_ids) referenced by one chat record."""
    chat_hits: set[str] = set()
    answer_hits: set[str] = set()
    discuss_hits: set[str] = set()
    if not isinstance(chat, dict) or not custom_ids:
        return chat_hits, answer_hits, discuss_hits

    for mid in chat.get("models") or []:
        if isinstance(mid, str) and mid in custom_ids:
            chat_hits.add(mid)

    # Top-level AnswerDesk / DiscussionRoom metadata
    ad = chat.get("answerDesk") or chat.get("answer_desk")
    if isinstance(ad, dict):
        aid = ad.get("assistantId") or ((ad.get("assistant") or {}).get("id") if isinstance(ad.get("assistant"), dict) else None)
        if isinstance(aid, str) and aid in custom_ids:
            answer_hits.add(aid)

    dr = chat.get("discussionRoom") or chat.get("discussion_room")
    if isinstance(dr, dict):
        for seat in dr.get("seats") or []:
            if not isinstance(seat, dict):
                continue
            for key in ("assistantId", "model"):
                val = seat.get(key)
                if isinstance(val, str) and val in custom_ids:
                    discuss_hits.add(val)
            asst = seat.get("assistant")
            if isinstance(asst, dict) and isinstance(asst.get("id"), str) and asst["id"] in custom_ids:
                discuss_hits.add(asst["id"])

    # Message-level AnswerDesk / DiscussionRoom payloads
    for msg in _messages(chat):
        adm = msg.get("answer_desk")
        if isinstance(adm, dict):
            asst = adm.get("assistant")
            aid = (asst.get("id") if isinstance(asst, dict) else None) or adm.get("assistantId")
            if isinstance(aid, str) and aid in custom_ids:
                answer_hits.add(aid)
        drm = msg.get("discussion_room")
        if isinstance(drm, dict):
            for seat in drm.get("seats") or []:
                if not isinstance(seat, dict):
                    continue
                for key in ("assistantId", "model"):
                    val = seat.get(key)
                    if isinstance(val, str) and val in custom_ids:
                        discuss_hits.add(val)
                asst = seat.get("assistant")
                if isinstance(asst, dict) and isinstance(asst.get("id"), str) and asst["id"] in custom_ids:
                    discuss_hits.add(asst["id"])

    # Avoid double-counting an AnswerDesk chat whose chat.models also holds the same assistant id.
    chat_hits -= answer_hits
    return chat_hits, answer_hits, discuss_hits


def _compute(user_id: str) -> dict[str, dict[str, Any]]:
    from open_webui.models.chats import Chat
    from open_webui.models.models import Model

    with get_db() as db:
        model_rows = (
            db.query(Model.id)
            .filter(Model.base_model_id.isnot(None))
            .all()
        )
        custom_ids = {row[0] for row in model_rows if row and row[0]}
        if not custom_ids:
            return {}
        out: dict[str, dict[str, Any]] = {}
        # A long-time user's chats add up to tens of MB of JSON: a few at a time.
        chat_rows = (
            db.query(Chat.chat, Chat.updated_at, Chat.created_at)
            .filter(Chat.user_id == user_id)
            .yield_per(CHATS_AT_ONCE)
        )
        for chat_data, updated_at, created_at in chat_rows:
            _count(out, chat_data, int(updated_at or created_at or 0), custom_ids)
    return out


def _count(out: dict[str, dict[str, Any]], chat_data: Any, at: int, custom_ids: set[str]) -> None:
    """Add what one chat used to ``out``."""

    def bump(mid: str, field: str) -> None:
        rec = out.get(mid)
        if rec is None:
            rec = {
                "chat_uses": 0,
                "answer_uses": 0,
                "discuss_uses": 0,
                "total_uses": 0,
                "last_used_at": None,
            }
            out[mid] = rec
        rec[field] += 1
        rec["total_uses"] += 1
        if at > 0 and (rec["last_used_at"] is None or at > rec["last_used_at"]):
            rec["last_used_at"] = at

    chat_hits, answer_hits, discuss_hits = _extract_chat_assistant_hits(chat_data, custom_ids)
    for mid in chat_hits:
        bump(mid, "chat_uses")
    for mid in answer_hits:
        bump(mid, "answer_uses")
    for mid in discuss_hits:
        bump(mid, "discuss_uses")


def assistant_stats(user_id: str) -> dict[str, dict[str, Any]]:
    """Per-assistant usage counts for ``user_id``, cached briefly."""
    now = time.time()
    with _lock:
        cached = _cache.get(user_id)
        if cached and now - cached[0] < CACHE_SECONDS:
            return cached[1]
    found = _compute(user_id)
    with _lock:
        if len(_cache) > 100:
            _cache.clear()
        _cache[user_id] = (now, found)
    return found
