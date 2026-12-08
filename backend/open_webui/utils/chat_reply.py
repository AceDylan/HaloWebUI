"""A chat here, answered from Telegram: a reply to its push goes on in it.

The away push (presence.py) and a runner report's push put the chat's link in the message;
the Hermes plugin (halowebui-teams ``chat_reply.py``) sees a Telegram reply to such a message
and hands the text over (routers/remote.py ``/chat/{id}/reply``):

- the chat's run waits on a command approval: 「允许」/「拒绝」 (and the wider grants it offers)
  answer it, as the dialog on the page would;
- a run still answering takes it as an addition (the page's 「补充」, steer_active_run);
- otherwise the text becomes the next user turn of the chat (hermes_notify.start_follow_up_turn),
  answered like one typed on the page: the page shows it live, the plugin reads the answer back
  (``reply_state``) and sends it to Telegram as a reply, so the away push stays quiet for it.

Whatever is asked where, the conversation is the chat's: the next push, the page, Telegram.
"""

import re
from typing import Any, Optional

from open_webui.models.chats import Chats

# what a person types to answer an approval push, by the choice it means
_APPROVAL_WORDS = {
    "once": {"允许", "批准", "同意", "可以", "确认", "执行", "好", "好的", "行", "ok", "yes", "y", "allow", "approve"},
    "session": {"本对话允许", "本对话都允许", "这个对话都允许", "会话内允许", "本会话允许"},
    "always": {"总是允许", "始终允许", "一直允许", "永远允许", "always"},
    "deny": {"拒绝", "不", "不行", "不要", "别", "否", "不允许", "no", "n", "deny"},
}
_TRAILING_PUNCTUATION = " \t\n。.!！~～"
CHOICE_LABELS = {
    "once": "允许（这一次）",
    "session": "允许（本对话内不再问）",
    "always": "允许（以后都不再问）",
    "deny": "拒绝",
}


def approval_word(text: str) -> Optional[str]:
    """The approval choice *text* means (「允许」→ once …), None for anything else."""
    word = str(text or "").strip().strip(_TRAILING_PUNCTUATION).lower()
    for choice, words in _APPROVAL_WORDS.items():
        if word in words:
            return choice
    return None


def approval_hint(approval: dict) -> str:
    """How to answer *approval* from Telegram, with the grants it offers."""
    choices = approval.get("choices") or ("once", "deny")
    extra = []
    if "session" in choices:
        extra.append("「本对话允许」")
    if "always" in choices:
        extra.append("「总是允许」")
    more = f"（也可以回{'、'.join(extra)}）" if extra else ""
    return f"回复「允许」或「拒绝」{more}"


def _error_text(error: Any) -> str:
    if isinstance(error, dict):
        error = error.get("content") or error.get("message") or ""
    return str(error or "").strip()[:500]


def reply_state(chat_id: str, message_id: str, user_id: str) -> dict:
    """Where the answer *message_id* of the chat stands, as Telegram is told it:
    ``status`` running / done / failed / gone, with ``text`` and ``media`` once done."""
    from open_webui.utils.hermes_agent import _webhook_summary
    from open_webui.utils.hermes_media import push_media

    chat = Chats.get_chat_by_id_and_user_id(chat_id, user_id)
    out: dict = {"chat_id": chat_id, "message_id": message_id, "url": f"/c/{chat_id}"}
    if chat is None:
        return {**out, "status": "gone"}
    out["title"] = chat.title or ""
    message = (((chat.chat or {}).get("history") or {}).get("messages") or {}).get(message_id)
    if not isinstance(message, dict):
        return {**out, "status": "gone"}
    if not message.get("done"):
        return {**out, "status": "running"}
    error = _error_text(message.get("error"))
    content = str(message.get("content") or "")
    if error and not content.strip():
        return {**out, "status": "failed", "error": error}
    text = _webhook_summary(content)  # as the away push reads (cut past its limit)
    media = [
        {"id": item["id"], "name": item.get("name") or "", "content_type": item.get("content_type") or ""}
        for item in push_media(content, user_id)
    ]
    return {**out, "status": "done", "text": text, "media": media,
            **({"error": error} if error else {})}
