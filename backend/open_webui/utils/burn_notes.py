"""阅后即焚: encrypted text that can be opened once, within ten minutes.

The browser encrypts (AES-GCM) and keeps the key in the link's ``#`` part, which it never sends;
this module only ever holds ciphertext. It is held in this process's memory and nowhere else: not
in the database, so not in its snapshots or backups either. A restart therefore drops what is
waiting, and the app must run as one process (as it does: UVICORN_WORKERS is 1).
"""

import secrets
import time
from dataclasses import dataclass
from typing import Optional

TTL_SECONDS = 600
MAX_CIPHERTEXT_CHARS = 280_000  # base64: about 200 KB of text
MAX_PER_USER = 50
MAX_TOTAL_CHARS = 20_000_000


class BurnError(ValueError):
    """A short reason for the user."""


@dataclass(frozen=True)
class Note:
    owner: str
    iv: str
    ciphertext: str
    expires_at: float


_notes: dict[str, Note] = {}


def sweep(now: Optional[float] = None) -> None:
    now = time.time() if now is None else now
    for note_id, note in list(_notes.items()):
        if note.expires_at <= now:
            _notes.pop(note_id, None)


def create(owner: str, iv: str, ciphertext: str) -> tuple[str, float]:
    """(id, expiry in epoch seconds)."""
    sweep()
    if sum(1 for note in _notes.values() if note.owner == owner) >= MAX_PER_USER:
        raise BurnError(f"还有 {MAX_PER_USER} 条没被查看，等它们过期再发")
    if sum(len(note.ciphertext) for note in _notes.values()) + len(ciphertext) > MAX_TOTAL_CHARS:
        raise BurnError("暂存的内容太多了，过几分钟再试")
    note_id = secrets.token_urlsafe(16)
    expires_at = time.time() + TTL_SECONDS
    _notes[note_id] = Note(owner, iv, ciphertext, expires_at)
    return note_id, expires_at


def peek(note_id: str) -> Optional[float]:
    """When it expires, or None once it is gone. Does not open it."""
    sweep()
    note = _notes.get(note_id)
    return note.expires_at if note else None


def take(note_id: str) -> Optional[Note]:
    """The note, removed in the same step: a second caller gets nothing."""
    sweep()
    return _notes.pop(note_id, None)


def discard(note_id: str, owner: str) -> bool:
    note = _notes.get(note_id)
    if note is None or note.owner != owner:
        return False
    return _notes.pop(note_id, None) is not None
