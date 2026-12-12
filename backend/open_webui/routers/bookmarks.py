"""收藏 (models/bookmarks.py): keep a reply, list kept replies, open one again."""

import logging
import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel

from open_webui.env import SRC_LOG_LEVELS
from open_webui.models.bookmarks import (
    MessageBookmarkListItem,
    MessageBookmarkModel,
    MessageBookmarks,
)
from open_webui.models.chats import Chats
from open_webui.utils.auth import get_verified_user

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])

router = APIRouter()

EXCERPT_CHARS = 280

_DETAILS_RE = re.compile(r"<details\b[^>]*>.*?</details>", re.S | re.I)
_INTERNAL_RE = re.compile(
    r"""<details\b(?=[^>]*\btype\s*=\s*["']?(?:reasoning|tool_calls|code_interpreter)\b)[^>]*>.*?(?:</details\s*>|\Z)""",
    re.S | re.I,
)
_THINKING_RE = re.compile(r"<(think|thinking|reasoning)\b[^>]*>.*?(?:</\1\s*>|\Z)", re.S | re.I)
_IMAGE_RE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_TAG_RE = re.compile(r"<[^>\n]{1,500}>")
_WS_RE = re.compile(r"\s+")


def message_body(content) -> str:
    if isinstance(content, list):
        content = "\n".join(
            str(part.get("text") or "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "text"
        )
    if not isinstance(content, str):
        return ""
    return _THINKING_RE.sub("", _INTERNAL_RE.sub("", content))


def message_text(content) -> str:
    text = _DETAILS_RE.sub(" ", message_body(content))
    text = _IMAGE_RE.sub("[图片]", text)
    return _WS_RE.sub(" ", _TAG_RE.sub(" ", text)).strip()


def message_excerpt(content) -> str:
    text = message_text(content)
    return text if len(text) <= EXCERPT_CHARS else text[:EXCERPT_CHARS].rstrip() + "…"


@router.get("/", response_model=list[MessageBookmarkListItem])
async def get_bookmarks(user=Depends(get_verified_user)):
    return MessageBookmarks.get_list(user.id)


@router.get("/search", response_model=list[MessageBookmarkListItem])
def search_bookmarks(q: str = Query(min_length=1, max_length=512), limit: Optional[int] = Query(None, ge=1, le=100),
                     user=Depends(get_verified_user)):
    needle = q.strip()
    if not needle:
        return []
    pattern = re.compile(re.escape(needle), re.I)
    found = []
    for item, message in MessageBookmarks.iter_kept_messages(user.id):
        body = message_text(message.get("content")) if isinstance(message, dict) else item.excerpt or ""
        match = pattern.search(body)
        if match:
            # near the front: the command palette shows one clipped line
            start = max(0, match.start() - 16)
            end = max(start + EXCERPT_CHARS, match.end())
            item.excerpt = ("…" if start else "") + body[start:end] + ("…" if end < len(body) else "")
        elif not pattern.search(item.chat_title):
            continue
        found.append(item)
        if limit and len(found) == limit:
            break
    return found


@router.get("/chat/{chat_id}", response_model=list[str])
async def get_chat_bookmarks(chat_id: str, user=Depends(get_verified_user)):
    """The message ids kept in one chat, for the marks on its replies."""
    return MessageBookmarks.get_message_ids_by_chat(user.id, chat_id)


class BookmarkContent(BaseModel):
    chat_id: str
    message_id: str
    content: str


@router.get("/{bookmark_id}/content", response_model=BookmarkContent)
def get_bookmark_content(bookmark_id: str, user=Depends(get_verified_user)):
    """Only the requested saved reply. Never substitute a stale, truncated excerpt."""
    for item, message in MessageBookmarks.iter_kept_messages(user.id, bookmark_id):
        if not isinstance(message, dict) or message.get("role") not in ("assistant", "user"):
            break
        return BookmarkContent(
            chat_id=item.chat_id,
            message_id=item.message_id,
            content=message_body(message.get("content")),
        )
    raise HTTPException(status.HTTP_404_NOT_FOUND, detail="收藏或原消息已不存在")


class BookmarkForm(BaseModel):
    chat_id: str
    message_id: str


@router.post("/", response_model=Optional[MessageBookmarkModel])
async def add_bookmark(form_data: BookmarkForm, user=Depends(get_verified_user)):
    chat = Chats.get_chat_by_id_and_user_id(form_data.chat_id, user.id)
    history = (chat.chat or {}).get("history") if chat else None
    messages = history.get("messages") if isinstance(history, dict) else None
    message = messages.get(form_data.message_id) if isinstance(messages, dict) else None
    if not isinstance(message, dict):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found")

    return MessageBookmarks.get_or_create(
        user.id,
        chat.id,
        form_data.message_id,
        message.get("role"),
        message_excerpt(message.get("content")),
    )


@router.delete("/chat/{chat_id}/{message_id}", response_model=bool)
async def delete_bookmark_by_message(
    chat_id: str, message_id: str, user=Depends(get_verified_user)
):
    return MessageBookmarks.delete_by_message(user.id, chat_id, message_id)


@router.delete("/{id}", response_model=bool)
async def delete_bookmark(id: str, user=Depends(get_verified_user)):
    return MessageBookmarks.delete_by_id(user.id, id)
