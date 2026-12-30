"""阅后即焚 (utils/burn_notes.py). Making one needs an account; opening one needs only the link."""

import asyncio

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from open_webui.utils import burn_notes
from open_webui.utils.auth import get_verified_user

router = APIRouter()

GONE = "内容已经销毁：被查看过、超过 10 分钟，或服务重启了"


class CreateForm(BaseModel):
    # what the browser encrypted, base64url; nothing here can decrypt it
    iv: str = Field(min_length=16, max_length=16, pattern=r"^[A-Za-z0-9_-]+$")
    ciphertext: str = Field(min_length=1, max_length=burn_notes.MAX_CIPHERTEXT_CHARS, pattern=r"^[A-Za-z0-9_-]+$")


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


@router.post("/")
async def create(form: CreateForm, user=Depends(get_verified_user)):
    try:
        note_id, expires_at = burn_notes.create(user.id, form.iv, form.ciphertext)
    except burn_notes.BurnError as e:
        raise HTTPException(429, str(e))
    # gone from memory at ten minutes, not at the next request after them
    asyncio.get_running_loop().call_later(burn_notes.TTL_SECONDS + 1, burn_notes.sweep)
    return {"id": note_id, "expires_at": int(expires_at * 1000)}


@router.get("/{note_id}")
async def peek(note_id: str, response: Response):
    """Whether it is still there. A chat app's link preview gets no further than this."""
    _no_store(response)
    expires_at = burn_notes.peek(note_id)
    return {"available": expires_at is not None, "expires_at": int(expires_at * 1000) if expires_at else None}


@router.post("/{note_id}/open")
async def open_note(note_id: str, response: Response):
    _no_store(response)
    note = burn_notes.take(note_id)
    if note is None:
        raise HTTPException(410, GONE)
    return {"iv": note.iv, "ciphertext": note.ciphertext}


@router.delete("/{note_id}")
async def discard(note_id: str, user=Depends(get_verified_user)):
    return burn_notes.discard(note_id, user.id)
