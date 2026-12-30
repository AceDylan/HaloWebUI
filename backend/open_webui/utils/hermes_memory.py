"""What HaloWebUI and Hermes know about the owner, shared both ways (plugin ``memory.py``).

Who keeps what (one place per kind of knowledge):

* 全局系统提示词 (设置 → 界面): how to answer. Written by the user, sent first.
* Hermes 画像 (``~/.hermes/memories/USER.md``): who the owner is and how they work, rewritten
  weekly from their Telegram / QQ / HaloWebUI words. Hermes injects it itself; here it goes with
  every direct-model chat message, 精答 and 讨论 while 记忆 is on (``profile_entries``), never to
  Hermes again.
* HaloWebUI 记忆 (``memory`` table): notes saved here; pinned ones go with every message, the
  rest when they match. After a change they are copied into Hindsight (``memories_changed``) so
  Hermes recalls them on Telegram and QQ as well.
* Hindsight: facts from past conversations everywhere. Too slow (3–7 s) for every message, so a
  direct model reaches it through the ``search_memories`` tool (``recall``).
* Obsidian: verified project knowledge, searched on demand (精答 / 讨论台 / 协作台 / Hermes).

Only the owner shares Hermes' memory: the admin account, the same one Hermes' memory-sync and
weekly profile read. Anything Hermes cannot answer leaves chats as they were (no error).
"""

import asyncio
import logging
import time
from typing import Any, Optional

log = logging.getLogger(__name__)

PROFILE_TTL_SECONDS = 300
PROFILE_RETRY_SECONDS = 60
PROFILE_TIMEOUT_SECONDS = 4
RECALL_TIMEOUT_SECONDS = 15
TARGET_TTL_SECONDS = 600
PUSH_DELAY_SECONDS = 20

_profiles: dict[str, tuple[float, dict]] = {}
_targets: dict[str, tuple[float, Any]] = {}
_pushes: dict[str, "asyncio.Task"] = {}


def is_owner(user: Any) -> bool:
    return getattr(user, "role", None) == "admin"


async def _target(request, user):
    from open_webui.utils.agent_teams import hermes_target

    cached = _targets.get(user.id)
    if cached and time.monotonic() - cached[0] < TARGET_TTL_SECONDS:
        return cached[1]
    target = await hermes_target(request, user)
    _targets[user.id] = (time.monotonic(), target)
    return target


async def _call(request, user, method: str, path: str, *, body: Any = None, timeout: int):
    from open_webui.utils.agent_teams import hermes_call

    return await hermes_call(await _target(request, user), method, path, json_body=body, timeout=timeout)


async def profile(request, user) -> dict:
    """``{"entries": [...], "updated_at": …, "available": bool}`` — the owner's Hermes 画像.

    Cached for a few minutes (it changes weekly); a failure is remembered for a minute so a
    Hermes outage does not slow every message down."""
    if not is_owner(user):
        return {"entries": [], "updated_at": None, "available": False}
    cached = _profiles.get(user.id)
    now = time.monotonic()
    if cached and now < cached[0]:
        return cached[1]
    try:
        body = await _call(request, user, "GET", "/memory/profile", timeout=PROFILE_TIMEOUT_SECONDS)
        entries = [str(e).strip() for e in (body or {}).get("entries") or [] if str(e).strip()]
        value = {"entries": entries, "updated_at": (body or {}).get("updated_at"), "available": True}
        _profiles[user.id] = (now + PROFILE_TTL_SECONDS, value)
    except Exception as exc:  # noqa: BLE001 — chats go on without the profile
        log.info("Hermes 画像 not available for %s: %s", user.id, exc)
        value = {"entries": [], "updated_at": None, "available": False}
        _profiles[user.id] = (now + PROFILE_RETRY_SECONDS, value)
    return value


async def profile_entries(request, user) -> list[str]:
    return (await profile(request, user))["entries"]


async def recall(request, user, query: str, limit: int = 8) -> Optional[list[dict]]:
    """Hindsight memories for *query* (owner only); None when Hermes cannot answer."""
    if not is_owner(user) or not str(query or "").strip():
        return None
    try:
        body = await _call(
            request, user, "POST", "/memory/recall",
            body={"query": str(query)[:800], "limit": limit}, timeout=RECALL_TIMEOUT_SECONDS,
        )
    except Exception as exc:  # noqa: BLE001
        log.info("Hermes memory recall failed for %s: %s", user.id, exc)
        return None
    return [
        {"text": str(row.get("text")), "mentioned_at": row.get("mentioned_at")}
        for row in (body or {}).get("results") or []
        if isinstance(row, dict) and row.get("text")
    ]


async def _push(request, user) -> None:
    from open_webui.models.memories import Memories

    await asyncio.sleep(PUSH_DELAY_SECONDS)
    _pushes.pop(user.id, None)  # a change from here on schedules the next copy
    memories = Memories.get_memories_by_user_id(user.id) or []
    body = {"memories": [{"content": m.content, "pinned": bool(m.pinned)} for m in memories]}
    try:
        await _call(request, user, "PUT", "/memory/halowebui", body=body, timeout=30)
    except Exception as exc:  # noqa: BLE001 — the next change sends the whole list again
        log.warning("HaloWebUI 记忆 not copied to Hermes for %s: %s", user.id, exc)


def memories_changed(request, user) -> None:
    """Copy the owner's notes to Hindsight a little later; changes in between go out together."""
    if not is_owner(user) or user.id in _pushes:
        return
    try:
        task = asyncio.get_running_loop().create_task(_push(request, user))
    except RuntimeError:  # no loop (sync caller in tests)
        return
    _pushes[user.id] = task
    task.add_done_callback(lambda _t, uid=user.id: _pushes.get(uid) is _t and _pushes.pop(uid, None))
