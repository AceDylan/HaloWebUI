"""Short-lived, per-user idempotency for the two interactive workbenches.

The key binds an exact request (even if a catalogue changed after it started). A fresh
key can reuse a successful/live run only after comparing what would actually be run.
As before this is a process-local double-tap/reconnect window, not a durable job queue.
"""
from dataclasses import dataclass, field
import hashlib
import json
import time
from typing import Callable, Collection

from fastapi import HTTPException

from open_webui.models.chats import Chats


def digest(value) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(encoded.encode()).hexdigest()


def submission(form, question: str, context: dict | None) -> tuple[str | None, str]:
    key = (form.client_key or "").strip()
    # Ignore superficial representations the routes already normalize. Retain order:
    # swapping attachments or seats changes which evidence/voice comes first.
    fields = form.model_dump(exclude={"client_key", "question", "context", "files"})
    files = list(dict.fromkeys(x.strip() for x in form.files if x.strip()))
    return digest(key) if key else None, digest([question, context, files, fields])


@dataclass
class Receipt:
    chat_id: str
    effective: str
    keys: dict[str, str] = field(default_factory=dict)  # hashed key -> submitted digest
    at: float = field(default_factory=time.monotonic)


class RecentCreates:
    def __init__(self, chat_key: str, meta_key: str, live: Collection[str]):
        self.chat_key, self.meta_key, self.live = chat_key, meta_key, live
        self.by_user: dict[str, list[Receipt]] = {}

    def clear(self) -> None:
        self.by_user.clear()

    def _status(self, chat_id: str, user_id: str) -> str | None:
        chat = Chats.get_chat_by_id_and_user_id(chat_id, user_id)
        if chat is None or not isinstance((chat.chat or {}).get(self.chat_key), dict):
            return None
        return ((chat.meta or {}).get(self.meta_key) or {}).get("status") or ""

    def find(self, user_id: str, key: str | None, submitted: str, effective: str | None = None) -> str | None:
        now = time.monotonic()
        entries = self.by_user[user_id] = [
            r for r in self.by_user.get(user_id, []) if now - r.at < 120 or r.chat_id in self.live
        ]
        # Check an existing key before matching another recent run by configuration.
        if key:
            for receipt in reversed(entries):
                if key not in receipt.keys or self._status(receipt.chat_id, user_id) is None:
                    continue
                if receipt.keys[key] != submitted:
                    raise HTTPException(status_code=409, detail="这次请求的设置已更改，请用新的请求标识重新提交")
                return receipt.chat_id
        if effective is not None:
            for receipt in reversed(entries):
                if receipt.effective != effective:
                    continue
                status = self._status(receipt.chat_id, user_id)
                if status is not None and (receipt.chat_id in self.live or status not in {"error", "stopped", "interrupted"}):
                    if key:
                        receipt.keys[key] = submitted
                    return receipt.chat_id
        return None

    def on_create(self, user_id: str, key: str | None, submitted: str, effective: str) -> Callable[[str], None]:
        def remember(chat_id: str) -> None:
            self.by_user.setdefault(user_id, []).append(Receipt(chat_id, effective, {key: submitted} if key else {}))
        return remember
