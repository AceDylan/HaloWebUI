"""小网页收藏夹: web pages made in a chat (a calculator, a countdown, a packing list), kept to be
opened again on their own. Each is a row of the user's own (``mode_draft``, ``page:<id>``) with the
page's source and what it stored for itself (``state``: its localStorage, which the preview's
sandbox has none of; src/lib/utils/saved-page.ts stands in for it)."""

import json
import time
import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from open_webui.internal.db import get_db
from open_webui.models.chats import Chat
from open_webui.models.mode_drafts import ModeDraft
from open_webui.utils.auth import get_verified_user

router = APIRouter()

PREFIX = "page:"
PAGES_MAX = 200
HTML_MAX_BYTES = 2_000_000
STATE_MAX_BYTES = 100_000


def _title(value: str) -> str:
    title = " ".join(value.split())
    if not title:
        raise ValueError("名称不能为空")
    return title


class PageForm(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    html: str = Field(min_length=1, max_length=HTML_MAX_BYTES)
    chat_id: str = Field(default="", max_length=128)
    message_id: str = Field(default="", max_length=128)

    _clean = field_validator("title")(_title)


class TitleForm(BaseModel):
    title: str = Field(min_length=1, max_length=80)

    _clean = field_validator("title")(_title)


class StateForm(BaseModel):
    state: dict[str, str]


def _rows(db, user_id: str):
    return db.query(ModeDraft).filter(ModeDraft.user_id == user_id, ModeDraft.mode.like(PREFIX + "%"))


def _own(db, user_id: str, page_id: str) -> ModeDraft:
    row = db.get(ModeDraft, (user_id, PREFIX + page_id))
    if row is None:
        raise HTTPException(404, "这个小网页已经不在收藏里了")
    return row


def _summary(mode: str, data) -> dict:
    title, chat_id, message_id, at, size = data
    return {"id": mode[len(PREFIX):], "title": title or "小网页", "chat_id": chat_id or "",
            "message_id": message_id or "", "at": at or 0, "size": size or 0}


def _describe(row: ModeDraft) -> dict:
    return _summary(row.mode, [row.data.get(key) for key in ("title", "chat_id", "message_id", "at", "size")])


@router.get("")
def list_pages(user=Depends(get_verified_user)) -> list[dict]:
    data = ModeDraft.data
    with get_db() as db:
        # never the pages themselves: two hundred of them would be read to show their names
        rows = _rows(db, user.id).with_entities(
            ModeDraft.mode, data["title"].as_string(), data["chat_id"].as_string(),
            data["message_id"].as_string(), data["at"].as_integer(), data["size"].as_integer(),
        ).order_by(data["at"].as_integer().desc(), ModeDraft.mode).all()
    return [_summary(mode, values) for mode, *values in rows]


@router.post("")
def save_page(form: PageForm, user=Depends(get_verified_user)) -> dict:
    size = len(form.html.encode())
    if size > HTML_MAX_BYTES:
        raise HTTPException(413, "这个网页太大了，超过 2 MB 不能收藏")
    with get_db() as db:
        chat_id = form.chat_id
        if chat_id and not db.query(Chat.id).filter(Chat.id == chat_id, Chat.user_id == user.id).first():
            chat_id = ""  # a temporary chat, or somebody else's
        same = _rows(db, user.id).filter(ModeDraft.data["html"].as_string() == form.html).first()
        if same is not None:
            return {**_describe(same), "existing": True}
        if _rows(db, user.id).count() >= PAGES_MAX:
            raise HTTPException(409, f"最多收藏 {PAGES_MAX} 个，请先删掉一些")
        row = ModeDraft(
            user_id=user.id, mode=PREFIX + uuid.uuid4().hex, revision=uuid.uuid4().hex,
            data={"title": form.title, "html": form.html, "size": size, "chat_id": chat_id,
                  "message_id": form.message_id if chat_id else "", "at": int(time.time()), "state": {}})
        db.add(row)
        db.commit()
        return {**_describe(row), "existing": False}


@router.get("/{page_id}")
def read_page(page_id: str, user=Depends(get_verified_user)) -> dict:
    with get_db() as db:
        row = _own(db, user.id, page_id)
        chat_id = row.data.get("chat_id")
        there = bool(chat_id and db.query(Chat.id).filter(Chat.id == chat_id, Chat.user_id == user.id).first())
        return {**_describe(row), "chat_id": chat_id if there else "",
                "html": row.data.get("html") or "", "state": row.data.get("state") or {}}


def _update(user_id: str, page_id: str, **changes) -> dict:
    with get_db() as db:
        row = _own(db, user_id, page_id)
        row.data = {**row.data, **changes}
        row.revision = uuid.uuid4().hex
        db.commit()
        return _describe(row)


@router.patch("/{page_id}")
def rename_page(page_id: str, form: TitleForm, user=Depends(get_verified_user)) -> dict:
    return _update(user.id, page_id, title=form.title)


@router.put("/{page_id}/state")
def save_state(page_id: str, form: StateForm, user=Depends(get_verified_user)) -> bool:
    """What the page stored for itself, whole: the last one written stays."""
    if len(json.dumps(form.state, ensure_ascii=False).encode()) > STATE_MAX_BYTES:
        raise HTTPException(413, "这个小网页存的内容太多，没有保存")
    _update(user.id, page_id, state=form.state)
    return True


@router.delete("/{page_id}")
def delete_page(page_id: str, user=Depends(get_verified_user)) -> bool:
    with get_db() as db:
        db.delete(_own(db, user.id, page_id))
        db.commit()
    return True
