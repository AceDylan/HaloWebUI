"""A chat's own 思考强度 for its Hermes turns.

The composer's Hermes panel can set a thinking level for one chat (``hermes_options.effort``).
The run carries it as ``model_options.reasoning_effort``, but hermes' halowebui-reasoning-sync
plugin rewrites every codex_responses / chat_completions request to the Message Gateway default,
so a level sent only with the run never reached those models. The chat records the level here
(``chat.meta.hermes_reasoning_effort``) before its run starts, and the plugin reads it back by
session id (a HaloWebUI chat's hermes session is its chat id) from
``/api/v1/haloclaw/runtime/reasoning-effort?session_id=…``. No level recorded: the default.

Only the panel's explicit choice is recorded, never the level the composer inherits (对话控制 /
the admin default): a chat started under an older default would otherwise keep it after the
default changes.
"""

import logging

from open_webui.env import SRC_LOG_LEVELS
from open_webui.internal.db import get_db
from open_webui.models.chats import Chat

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

EFFORT_KEY = "hermes_reasoning_effort"
CHAT_EFFORTS = frozenset({"none", "low", "medium", "high", "xhigh", "max"})
MAX_SESSION_ID_LENGTH = 200


def remember_chat_effort(chat_id: str, user_id: str, effort: str | None) -> bool:
    """Record (or, without a level, forget) the chat's level. Writes only on a change; False
    when the chat is not the user's or the write failed."""
    value = effort if effort in CHAT_EFFORTS else None
    try:
        with get_db() as db:
            chat = db.query(Chat).filter_by(id=chat_id, user_id=user_id).first()
            if chat is None:
                return False
            meta = dict(chat.meta or {})
            if meta.get(EFFORT_KEY) == value or (value is None and EFFORT_KEY not in meta):
                return True
            if value is None:
                meta.pop(EFFORT_KEY, None)
            else:
                meta[EFFORT_KEY] = value
            # Reassign (not mutate) so SQLAlchemy sees the JSON column change; updated_at is
            # left alone: a setting must not reorder the chat list.
            chat.meta = meta
            db.commit()
            return True
    except Exception as e:
        log.warning(f"hermes chat effort update failed for {chat_id}: {e}")
        return False


def chat_effort(session_id: str | None) -> str | None:
    """The level recorded for the chat whose id is ``session_id``; None for any other session
    (Telegram, QQ, a temporary chat) or when the chat set none."""
    if not session_id or len(session_id) > MAX_SESSION_ID_LENGTH:
        return None
    try:
        with get_db() as db:
            row = db.query(Chat.meta).filter_by(id=session_id).first()
    except Exception as e:
        log.debug(f"hermes chat effort read failed for {session_id}: {e}")
        return None
    meta = row[0] if row else None
    value = meta.get(EFFORT_KEY) if isinstance(meta, dict) else None
    return value if value in CHAT_EFFORTS else None
