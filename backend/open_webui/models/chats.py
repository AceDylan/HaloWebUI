import functools
import logging
import json
import threading
import time
import uuid
import weakref
from contextlib import contextmanager
from copy import deepcopy
from typing import Any, Callable, Optional

from open_webui.internal.db import Base, get_db
from open_webui.models import chat_search_index
from open_webui.utils import chat_file_cleanup
from open_webui.models.tags import TagModel, Tag, Tags
from open_webui.env import SRC_LOG_LEVELS
from open_webui.utils.chat_snapshot import merge_chat_snapshot
from open_webui.utils.chat_branch_delete import remove_chat_branch
from open_webui.utils.image_generation_options import (
    sanitize_chat_payload_image_generation_options,
)

from pydantic import BaseModel, ConfigDict
from sqlalchemy import BigInteger, Boolean, Column, Integer, String, Text, JSON, Index
from sqlalchemy import or_, func, select, and_, text, cast
from sqlalchemy.orm import Session as DBSession
from sqlalchemy.orm.attributes import flag_modified
from sqlalchemy.sql import exists


def _like_escape(value: str) -> str:
    """``value`` as a literal inside a LIKE pattern (escape character: backslash)."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")

####################
# Chat DB Schema
####################

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])

TITLE_GENERATION_META_KEY = "title_generation"
FOLDER_ASSIGNMENT_META_KEY = "folder_assignment"
# ``chat.meta.auto_archive``: ``{"archived_at": ts, "days": n, "reason": "inactive",
# "restored_at": ts}`` — written by the inactivity sweep so its archives can be
# told apart from manual ones (and undone without touching those).
AUTO_ARCHIVE_META_KEY = "auto_archive"
# ``chat.meta.dispatched_from``: the chat a 精答 run / a discussion was sent from (派发方式「精答」
# /「讨论」, utils/mode_dispatch.py). That chat stands for it in the sidebar's history, as a 协作台
# team's chat does; the run's own chat is listed on the 精答 / 讨论台 pages only.
DISPATCHED_FROM_META_KEY = "dispatched_from"
DEFAULT_CHAT_TITLE = "New Chat"
# chat ids per ``IN (...)`` when a list is limited to given chats: SQLite before 3.32 takes at most
# 999 bound variables a statement
CHAT_ID_CHUNK = 500


def _not_dispatched_predicate():
    return or_(
        Chat.meta.is_(None),
        ~cast(Chat.meta, Text).like(f'%"{DISPATCHED_FROM_META_KEY}"%'),
    )


def _not_dispatched(query):
    """Leave out chats of runs sent from another chat."""
    return query.filter(_not_dispatched_predicate())


def folder_list_visibility():
    """The sidebar's definition of a visible conversation; backups include the rest too."""
    return and_(
        or_(Chat.pinned.is_(False), Chat.pinned.is_(None)),
        Chat.archived.is_(False),
        _not_dispatched_predicate(),
    )


def get_title_generation_metadata(meta: Optional[dict]) -> dict:
    if not isinstance(meta, dict):
        return {}

    title_generation = meta.get(TITLE_GENERATION_META_KEY)
    return title_generation if isinstance(title_generation, dict) else {}


def get_folder_assignment_metadata(meta: Optional[dict]) -> dict:
    """``chat.meta.folder_assignment``: ``{"source": "auto"|"manual", "evaluations": n,
    "successful_evaluations": n, "last_user_message_count": n, "last_message_id": str, "last_status": str,
    "folder_id": str|None}``.

    ``manual`` is written by the sidebar move/remove endpoint and freezes the chat
    for the automatic folder assignment; ``auto`` records what the background
    task did so later milestones can correct it a bounded number of times."""
    if not isinstance(meta, dict):
        return {}

    folder_assignment = meta.get(FOLDER_ASSIGNMENT_META_KEY)
    return folder_assignment if isinstance(folder_assignment, dict) else {}


def can_auto_generate_chat_title(
    title: Optional[str],
    meta: Optional[dict],
    user_message_count: Optional[int],
    message_id: Optional[str] = None,
) -> bool:
    """Return whether an automatic title may replace the persisted title."""
    if (
        isinstance(user_message_count, bool)
        or not isinstance(user_message_count, int)
        or user_message_count < 1
    ):
        return False

    title_generation = get_title_generation_metadata(meta)
    auto_generated = title_generation.get("auto_generated")

    # An explicit manual-title marker wins even if the user chose "New Chat".
    if auto_generated is False:
        return False
    if auto_generated is not True and str(title or "").strip() not in {DEFAULT_CHAT_TITLE, "", "新对话", "新聊天"}:
        return False

    last_message_id = title_generation.get("last_message_id")
    if message_id and isinstance(last_message_id, str):
        if message_id == last_message_id and title_generation.get("last_status") != "fallback":
            return False
    else:
        last_user_message_count = title_generation.get("last_user_message_count")
        if (
            isinstance(last_user_message_count, int)
            and not isinstance(last_user_message_count, bool)
            and user_message_count <= last_user_message_count
        ):
            return False

    return True


def is_message_on_current_branch(history: Optional[dict], message_id: str) -> bool:
    """True when ``message_id`` is ``history.currentId`` or one of its ancestors.

    Walks ``parentId`` links from the current message. A chat without a
    current message has no branch to compare against and counts as a match.
    """
    if not isinstance(history, dict) or not message_id:
        return True
    current_id = history.get("currentId")
    if not current_id:
        return True
    messages = history.get("messages") or {}
    if not isinstance(messages, dict):
        return current_id == message_id
    node = current_id
    seen = set()
    while node and node not in seen:
        if node == message_id:
            return True
        seen.add(node)
        message = messages.get(node)
        if not isinstance(message, dict):
            return False
        node = message.get("parentId")
    return False


class Chat(Base):
    __tablename__ = "chat"

    id = Column(String, primary_key=True)
    user_id = Column(String)
    title = Column(Text)
    chat = Column(JSON)

    created_at = Column(BigInteger)
    updated_at = Column(BigInteger)

    share_id = Column(Text, unique=True, nullable=True)
    archived = Column(Boolean, default=False)
    pinned = Column(Boolean, default=False, nullable=True)

    meta = Column(JSON, server_default="{}")
    folder_id = Column(Text, nullable=True)
    assistant_id = Column(Text, nullable=True)

    __table_args__ = (
        Index("ix_chat_user_id", "user_id"),
        Index("ix_chat_folder_id", "folder_id"),
        Index("ix_chat_assistant_id", "assistant_id"),
        Index("ix_chat_updated_at", "updated_at"),
        Index("ix_chat_created_at", "created_at"),
    )


####################
# ChatMessage DB Schema
####################


class ChatMessage(Base):
    __tablename__ = "chat_message"

    id = Column(String, primary_key=True)
    chat_id = Column(String, nullable=False)
    user_id = Column(String, nullable=False)
    role = Column(String, nullable=False)
    content = Column(Text, nullable=True)

    parent_id = Column(String, nullable=True)

    model = Column(String, nullable=True)

    prompt_tokens = Column(Integer, nullable=True)
    completion_tokens = Column(Integer, nullable=True)

    meta = Column(JSON, nullable=True)

    created_at = Column(BigInteger, nullable=False)
    updated_at = Column(BigInteger, nullable=False)

    __table_args__ = (
        Index("ix_chat_message_chat_id", "chat_id"),
        Index("ix_chat_message_user_id", "user_id"),
        Index("ix_chat_message_model", "model"),
        Index("ix_chat_message_created_at", "created_at"),
    )


class ChatMessageModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    chat_id: str
    user_id: str
    role: str
    content: Optional[str] = None
    parent_id: Optional[str] = None
    model: Optional[str] = None
    prompt_tokens: Optional[int] = None
    completion_tokens: Optional[int] = None
    meta: Optional[dict] = None
    created_at: int
    updated_at: int


class ChatModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str
    title: str
    chat: dict

    created_at: int  # timestamp in epoch
    updated_at: int  # timestamp in epoch

    share_id: Optional[str] = None
    archived: bool = False
    pinned: Optional[bool] = False

    meta: dict = {}
    folder_id: Optional[str] = None
    assistant_id: Optional[str] = None


####################
# Forms
####################


class ChatForm(BaseModel):
    chat: dict
    base_chat: Optional[dict] = None
    folder_id: Optional[str] = None
    assistant_id: Optional[str] = None
    title_auto_generated: Optional[bool] = None


class ChatImportForm(ChatForm):
    meta: Optional[dict] = {}
    pinned: Optional[bool] = False
    folder_id: Optional[str] = None
    assistant_id: Optional[str] = None


class ChatTitleMessagesForm(BaseModel):
    title: str
    messages: list[dict]


class ChatTitleForm(BaseModel):
    title: str


class ChatComposerStateForm(BaseModel):
    composer_state: dict


class ChatResponse(BaseModel):
    id: str
    user_id: str
    title: str
    chat: dict
    updated_at: int  # timestamp in epoch
    created_at: int  # timestamp in epoch
    share_id: Optional[str] = None  # id of the chat to be shared
    archived: bool
    pinned: Optional[bool] = False
    meta: dict = {}
    folder_id: Optional[str] = None
    assistant_id: Optional[str] = None
    # the sidebar's mark, where a list of whole chats feeds it (pinned): see ChatTitleIdResponse
    kind: Optional[str] = None
    origin: Optional[str] = None


class ChatListItemResponse(BaseModel):
    """A chat as the sidebar lists it (pinned, folders): no history, no meta.

    The pinned list used to answer ChatResponse, the whole chat JSON of every pinned
    chat; the sidebar reads id, title, folder_id, assistant_id, updated_at (its time
    group) and kind. The other light columns stay so nothing that read them breaks."""

    id: str
    user_id: str
    title: str
    updated_at: int
    created_at: int
    share_id: Optional[str] = None
    archived: bool = False
    pinned: Optional[bool] = False
    folder_id: Optional[str] = None
    assistant_id: Optional[str] = None
    kind: Optional[str] = None
    origin: Optional[str] = None


class ChatTitleIdResponse(BaseModel):
    id: str
    title: str
    updated_at: int
    created_at: int
    folder_id: Optional[str] = None
    assistant_id: Optional[str] = None
    # 'discuss' | 'answer' | 'team' | 'image' | 'answer_dispatch' | 'discuss_dispatch' for the
    # sidebar's marks (utils/chat_kinds.py); None = a plain chat
    kind: Optional[str] = None
    # 'telegram' | 'qqbot' | 'cli': imported from that Hermes session (chat_kinds.chat_origins)
    origin: Optional[str] = None


class ChatSearchResultResponse(ChatTitleIdResponse):
    # Sidebar search also finds archived chats (auto-archive moves most of the
    # history there); the flag lets the list mark them.
    archived: bool = False
    # The message the words were found in and a few words around them
    # (utils/chat_search.py); None for a title-only or tag-only match.
    message_id: Optional[str] = None
    snippet: Optional[str] = None


####################
# ChatReaction DB Schema
####################


class ChatReaction(Base):
    """Kept for Alembic migration compatibility - do not remove."""

    __tablename__ = "chat_reaction"

    id = Column(Text, primary_key=True)
    user_id = Column(Text, nullable=False)
    chat_id = Column(Text, nullable=False)
    message_id = Column(Text, nullable=False)
    name = Column(Text, nullable=False)
    created_at = Column(BigInteger, nullable=False)

    __table_args__ = (Index("ix_chat_reaction_chat_message", "chat_id", "message_id"),)


# [REACTION_FEATURE] Commented out - reaction feature disabled for now
# class ChatReactionModel(BaseModel):
#     model_config = ConfigDict(from_attributes=True)
#
#     id: str
#     user_id: str
#     chat_id: str
#     message_id: str
#     name: str
#     created_at: int
#
#
# class ChatReactionSummary(BaseModel):
#     name: str
#     user_ids: list[str]
#     count: int


def normalize_chat_payload(chat: Optional[dict]) -> dict:
    """Drop the legacy top-level messages copy when history is the source of truth."""
    if not isinstance(chat, dict):
        return {} if chat is None else chat

    normalized = dict(chat)
    history = normalized.get("history")

    if isinstance(history, dict) and "messages" in history:
        normalized.pop("messages", None)

    return normalized


RUNNING_DISCUSSION_STATUSES = {"running", "summarizing"}
COMPLETED_MESSAGE_FIELDS = {
    "content",
    "done",
    "completedAt",
    "usage",
    "sources",
    "error",
    "files",
    "discussion",
    "stopped",
    "stoppedByUser",
}


def _discussion_status(message: dict) -> str:
    discussion = message.get("discussion")
    if not isinstance(discussion, dict):
        return ""
    return str(discussion.get("status") or "").strip().lower()


def _has_running_status_history(message: dict) -> bool:
    statuses = message.get("statusHistory")
    if isinstance(statuses, list):
        return any(
            isinstance(status, dict)
            and status.get("done") is False
            and not status.get("hidden")
            for status in statuses
        )

    status_value = message.get("status")
    return (
        isinstance(status_value, dict)
        and status_value.get("done") is False
        and not status_value.get("hidden")
    )


def _is_completed_assistant_message(message: dict) -> bool:
    return (
        isinstance(message, dict)
        and message.get("role") == "assistant"
        and (message.get("done") is True or message.get("completedAt") is not None)
    )


def _is_stale_unresolved_assistant_message(message: dict) -> bool:
    if not isinstance(message, dict):
        return False
    if message.get("role") not in {None, "assistant"}:
        return False
    if message.get("done") is True or message.get("completedAt") is not None:
        return False

    return (
        message.get("done") is False
        or _discussion_status(message) in RUNNING_DISCUSSION_STATUSES
        or _has_running_status_history(message)
    )


def _preserve_completed_assistant_messages(
    existing_chat: dict, incoming_chat: dict
) -> dict:
    """Keep a stale full-chat save from downgrading a completed assistant reply."""
    if not isinstance(existing_chat, dict) or not isinstance(incoming_chat, dict):
        return incoming_chat

    existing_messages = (
        existing_chat.get("history", {}).get("messages", {})
        if isinstance(existing_chat.get("history"), dict)
        else {}
    )
    incoming_history = incoming_chat.get("history")
    incoming_messages = (
        incoming_history.get("messages", {})
        if isinstance(incoming_history, dict)
        else {}
    )
    if not isinstance(existing_messages, dict) or not isinstance(
        incoming_messages, dict
    ):
        return incoming_chat

    for message_id, incoming_message in list(incoming_messages.items()):
        existing_message = existing_messages.get(message_id)
        if not _is_completed_assistant_message(existing_message):
            continue
        if not _is_stale_unresolved_assistant_message(incoming_message):
            continue

        restored_message = dict(incoming_message)
        for key in COMPLETED_MESSAGE_FIELDS:
            if key in existing_message:
                restored_message[key] = deepcopy(existing_message[key])
        incoming_messages[message_id] = restored_message

    return incoming_chat


class _ChatLock:
    __slots__ = ("lock", "__weakref__")

    def __init__(self):
        self.lock = threading.RLock()


_chat_locks: "weakref.WeakValueDictionary[str, _ChatLock]" = weakref.WeakValueDictionary()
_chat_locks_guard = threading.Lock()


@contextmanager
def chat_write_lock(chat_id: Optional[str]):
    """Holds one chat's read-merge-write for this process.

    update_chat_by_id reads the row, merges the change into it and writes it back.
    Writes used to run one at a time on the event loop; with some of them on worker
    threads (socket events, Hermes replies), two could read the same row and the
    later write would drop the earlier one's change. Re-entrant: upsert_message
    holds it around its own read and the update it calls."""
    if not chat_id:
        yield
        return
    with _chat_locks_guard:
        holder = _chat_locks.get(chat_id)
        if holder is None:
            holder = _ChatLock()
            _chat_locks[chat_id] = holder
    with holder.lock:
        yield


def _one_writer_per_chat(method):
    """Run a ChatTable method that rewrites a chat's JSON under chat_write_lock(id)."""

    @functools.wraps(method)
    def wrapper(self, id, *args, **kwargs):
        with chat_write_lock(id):
            return method(self, id, *args, **kwargs)

    return wrapper


def without_memories(payload: dict) -> dict:
    """A chat as a shared link shows it: what a discussion or a 精答 knew about the owner (their 画像
    and saved memories, ``memories`` of the record) stays with the owner."""
    history = payload.get("history") if isinstance(payload, dict) else None
    messages = (history or {}).get("messages") if isinstance(history, dict) else None
    if not isinstance(messages, dict):
        return payload

    def cleaned(message):
        if not isinstance(message, dict):
            return message
        kept = {
            key: {k: v for k, v in message[key].items() if k != "memories"}
            for key in ("discussion_room", "answer_desk")
            if isinstance(message.get(key), dict) and message[key].get("memories")
        }
        return {**message, **kept} if kept else message

    clean = {key: cleaned(message) for key, message in messages.items()}
    if all(clean[key] is messages[key] for key in messages):
        return payload
    return {**payload, "history": {**history, "messages": clean}}


class ChatTable:
    def _next_user_chat_timestamp(self, db, user_id: str) -> int:
        now = int(time.time())
        latest_updated_at = (
            db.query(func.max(Chat.updated_at)).filter_by(user_id=user_id).scalar() or 0
        )
        return latest_updated_at + 1 if latest_updated_at >= now else now

    def _build_chat_row(
        self,
        *,
        user_id: str,
        chat_payload: dict,
        meta: Optional[dict] = None,
        pinned: Optional[bool] = False,
        folder_id: Optional[str] = None,
        assistant_id: Optional[str] = None,
        now: Optional[int] = None,
    ) -> Chat:
        normalized_chat = normalize_chat_payload(chat_payload)
        normalized_chat, _changed = sanitize_chat_payload_image_generation_options(
            normalized_chat
        )
        now = now if now is not None else int(time.time())
        title = normalized_chat["title"] if "title" in normalized_chat else "New Chat"

        return Chat(
            **{
                "id": str(uuid.uuid4()),
                "user_id": user_id,
                "title": title,
                "chat": normalized_chat,
                "meta": meta or {},
                "pinned": pinned,
                "folder_id": folder_id,
                "assistant_id": assistant_id,
                "created_at": now,
                "updated_at": now,
            }
        )

    def insert_new_chat(
        self,
        user_id: str,
        form_data: ChatForm,
        *,
        meta: Optional[dict] = None,
        created_at: Optional[int] = None,
        updated_at: Optional[int] = None,
        on_insert: Optional[Callable[[DBSession, str], None]] = None,
    ) -> Optional[ChatModel]:
        """``meta``: extra keys for chat.meta. ``created_at`` / ``updated_at``: a chat written for
        something that happened earlier (a 协作台 team from before teams had chats) takes its
        place in the history instead of the top."""
        with get_db() as db:
            now = (
                int(created_at)
                if created_at
                else self._next_user_chat_timestamp(db, user_id)
            )
            meta = dict(meta or {})
            if form_data.title_auto_generated is not None:
                meta[TITLE_GENERATION_META_KEY] = {
                    "auto_generated": form_data.title_auto_generated,
                    "last_user_message_count": 0,
                }
            result = self._build_chat_row(
                user_id=user_id,
                chat_payload=form_data.chat,
                meta=meta,
                folder_id=form_data.folder_id,
                assistant_id=form_data.assistant_id,
                now=now,
            )
            if updated_at and int(updated_at) > now:
                result.updated_at = int(updated_at)
            db.add(result)
            if on_insert is not None:
                # A submission receipt must commit or roll back with the chat it names.
                on_insert(db, result.id)
            db.commit()
            db.refresh(result)
            return ChatModel.model_validate(result) if result else None

    def import_chat(
        self, user_id: str, form_data: ChatImportForm
    ) -> Optional[ChatModel]:
        with get_db() as db:
            now = self._next_user_chat_timestamp(db, user_id)
            result = self._build_chat_row(
                user_id=user_id,
                chat_payload=form_data.chat,
                meta=form_data.meta,
                pinned=form_data.pinned,
                folder_id=form_data.folder_id,
                assistant_id=form_data.assistant_id,
                now=now,
            )
            db.add(result)
            db.commit()
            db.refresh(result)
            return ChatModel.model_validate(result) if result else None

    def replace_chats_by_user_id(
        self, user_id: str, import_forms: list[ChatImportForm]
    ) -> list[ChatModel]:
        with get_db() as db:
            base_now = int(time.time())
            rows = [
                self._build_chat_row(
                    user_id=user_id,
                    chat_payload=form_data.chat,
                    meta=form_data.meta,
                    pinned=form_data.pinned,
                    folder_id=form_data.folder_id,
                    assistant_id=form_data.assistant_id,
                    now=base_now + idx,
                )
                for idx, form_data in enumerate(import_forms)
            ]

            existing_chat_ids = [
                chat_id
                for (chat_id,) in db.query(Chat.id).filter_by(user_id=user_id).all()
            ]
            shared_chat_ids = [f"shared-{chat_id}" for chat_id in existing_chat_ids]

            if shared_chat_ids:
                db.query(Chat).filter(Chat.user_id.in_(shared_chat_ids)).delete(
                    synchronize_session=False
                )

            db.query(ChatMessage).filter_by(user_id=user_id).delete(
                synchronize_session=False
            )
            db.query(Tag).filter_by(user_id=user_id).delete(synchronize_session=False)
            db.query(Chat).filter_by(user_id=user_id).delete(synchronize_session=False)

            if rows:
                db.add_all(rows)

            db.commit()

            for row in rows:
                db.refresh(row)

            return [ChatModel.model_validate(row) for row in rows]

    @_one_writer_per_chat
    def update_chat_by_id(
        self,
        id: str,
        chat: dict,
        *,
        update_title: bool = True,
        base_chat: Optional[dict] = None,
        touch: bool = True,
    ) -> Optional[ChatModel]:
        # touch=False keeps updated_at (the sidebar order and the auto-archive
        # clock) for writes that are not activity in the chat.
        try:
            with get_db() as db:
                normalized_chat = normalize_chat_payload(chat)
                normalized_chat, _changed = (
                    sanitize_chat_payload_image_generation_options(normalized_chat)
                )
                query = getattr(db, "query", None)
                if callable(query):
                    chat_item = (
                        query(Chat).filter(Chat.id == id).with_for_update().first()
                    )
                else:
                    chat_item = db.get(Chat, id)
                if chat_item is None:
                    return None

                current_chat = chat_item.chat or {}
                if base_chat is not None:
                    normalized_chat = merge_chat_snapshot(
                        current_chat, normalized_chat, base_chat
                    )
                current_title = getattr(chat_item, "title", None) or current_chat.get(
                    "title", DEFAULT_CHAT_TITLE
                )
                if update_title:
                    next_title = normalized_chat.get("title", DEFAULT_CHAT_TITLE)
                    if next_title != current_title:
                        current_meta = getattr(chat_item, "meta", None)
                        meta = dict(current_meta) if isinstance(current_meta, dict) else {}
                        title_generation = dict(get_title_generation_metadata(meta))
                        title_generation["auto_generated"] = False
                        meta[TITLE_GENERATION_META_KEY] = title_generation
                        chat_item.meta = meta
                        flag_modified(chat_item, "meta")
                else:
                    next_title = current_title

                normalized_chat["title"] = next_title
                normalized_chat = _preserve_completed_assistant_messages(
                    chat_item.chat or {}, normalized_chat
                )
                chat_item.chat = normalized_chat
                flag_modified(chat_item, "chat")
                chat_item.title = next_title
                if touch:
                    chat_item.updated_at = self._next_user_chat_timestamp(
                        db, chat_item.user_id
                    )
                db.commit()
                db.refresh(chat_item)

                return ChatModel.model_validate(chat_item)
        except Exception:
            log.exception("ChatTable.update_chat_by_id failed (id=%s)", id)
            return None

    @_one_writer_per_chat
    def delete_confirmed_branch(self, id: str, user_id: str, root: str, expected: list[str],
                                scope: str = "branch", generating: bool = False):
        # Apply the user's reviewed ids to today's row under a lock, never a stale client snapshot.
        with get_db() as db:
            if db.get_bind().dialect.name == "sqlite":
                # FOR UPDATE is a no-op on SQLite. Reserve the write before taking the preview
                # snapshot, including when a second process writes this database.
                db.execute(text("BEGIN IMMEDIATE"))
            item = db.query(Chat).filter(Chat.id == id, Chat.user_id == user_id).with_for_update().first()
            if item is None:
                return None
            item.chat, _ = remove_chat_branch(item.chat or {}, root, expected, scope, generating)
            flag_modified(item, "chat")
            # The message index also accounts for historical model usage. Remove the message
            # text and auxiliary content, not the recorded model, timestamps or token counts.
            for start in range(0, len(expected), 300):
                db.query(ChatMessage).filter(
                    ChatMessage.chat_id == id, ChatMessage.id.in_(expected[start:start + 300])
                ).update({ChatMessage.content: "", ChatMessage.meta: None, ChatMessage.parent_id: None},
                         synchronize_session=False)
            item.updated_at = self._next_user_chat_timestamp(db, user_id)
            db.commit()
            db.refresh(item)
            return ChatModel.model_validate(item)

    def update_chat_composer_state_by_id(
        self, id: str, composer_state: dict
    ) -> Optional[ChatModel]:
        chat = self.get_chat_by_id(id)
        if chat is None:
            return None

        chat_dict = chat.chat or {}
        sanitized_composer_state, _changed = (
            sanitize_chat_payload_image_generation_options(
                {
                    "composer_state": (
                        composer_state if isinstance(composer_state, dict) else {}
                    )
                }
            )
        )
        next_composer_state = sanitized_composer_state.get("composer_state", {})
        if chat_dict.get("composer_state") == next_composer_state:
            return chat

        next_chat = {
            **chat_dict,
            "composer_state": next_composer_state,
        }

        # Toggling web search or tools is not activity in the chat: it must not
        # move the chat to the top of the sidebar or restart its archive clock.
        return self.update_chat_by_id(
            id, next_chat, update_title=False, base_chat=chat_dict, touch=False
        )

    @_one_writer_per_chat
    def update_chat_title_by_id(
        self,
        id: str,
        title: str,
        *,
        auto_generated: Optional[bool] = None,
        last_user_message_count: Optional[int] = None,
        source_message_id: Optional[str] = None,
        generation_status: str = "generated",
    ) -> Optional[ChatModel]:
        try:
            with get_db() as db:
                query = getattr(db, "query", None)
                if callable(query):
                    chat_item = (
                        query(Chat).filter(Chat.id == id).with_for_update().first()
                    )
                else:
                    chat_item = db.get(Chat, id)
                if not chat_item:
                    return None

                chat = normalize_chat_payload(chat_item.chat or {})
                if auto_generated is True and not can_auto_generate_chat_title(
                    chat_item.title or chat.get("title", DEFAULT_CHAT_TITLE),
                    chat_item.meta,
                    last_user_message_count,
                    source_message_id,
                ):
                    return None

                if auto_generated is True and source_message_id:
                    # The title describes the branch the person is on. A
                    # follow-up turn appended below the source message keeps
                    # it on that branch (a queued message, a quick reply); a
                    # regenerate or an edit switches to a sibling and the
                    # stale title must not land.
                    history = chat.get("history") or {}
                    if not is_message_on_current_branch(history, source_message_id):
                        return None
                    previous = get_title_generation_metadata(chat_item.meta)
                    previous_count = previous.get("last_user_message_count")
                    if (isinstance(previous_count, int) and not isinstance(previous_count, bool)
                            and last_user_message_count < previous_count
                            and previous.get("last_message_id")
                            and is_message_on_current_branch(history, previous["last_message_id"])):
                        return None

                chat["title"] = title

                chat_item.chat = chat
                flag_modified(chat_item, "chat")
                chat_item.title = title

                if auto_generated is not None:
                    meta = dict(chat_item.meta) if isinstance(chat_item.meta, dict) else {}
                    title_generation = dict(get_title_generation_metadata(meta))
                    title_generation["auto_generated"] = auto_generated
                    if auto_generated is True:
                        title_generation["last_status"] = generation_status
                        title_generation["last_user_message_count"] = (
                            last_user_message_count
                        )
                        if source_message_id:
                            title_generation["last_message_id"] = source_message_id
                    meta[TITLE_GENERATION_META_KEY] = title_generation
                    chat_item.meta = meta
                    flag_modified(chat_item, "meta")

                db.commit()
                db.refresh(chat_item)

                return ChatModel.model_validate(chat_item)
        except Exception:
            log.exception("ChatTable.update_chat_title_by_id failed (id=%s)", id)
            return None

    def update_chat_tags_by_id(
        self, id: str, tags: list[str], user
    ) -> Optional[ChatModel]:
        chat = self.get_chat_by_id(id)
        if chat is None:
            return None

        self.delete_all_tags_by_id_and_user_id(id, user.id)

        for tag in chat.meta.get("tags", []):
            if self.count_chats_by_tag_name_and_user_id(tag, user.id) == 0:
                Tags.delete_tag_by_name_and_user_id(tag, user.id)

        for tag_name in tags:
            if tag_name.lower() == "none":
                continue

            self.add_chat_tag_by_id_and_user_id_and_tag_name(id, user.id, tag_name)
        return self.get_chat_by_id(id)

    def get_chat_title_by_id(self, id: str) -> Optional[str]:
        chat = self.get_chat_by_id(id)
        if chat is None:
            return None

        return chat.title or chat.chat.get("title", DEFAULT_CHAT_TITLE)

    def get_chat_title_generation_metadata_by_id(self, id: str) -> dict:
        chat = self.get_chat_by_id(id)
        if chat is None:
            return {}

        return get_title_generation_metadata(chat.meta)

    def get_messages_by_chat_id(self, id: str) -> Optional[dict]:
        chat = self.get_chat_by_id(id)
        if chat is None:
            return None

        return chat.chat.get("history", {}).get("messages", {}) or {}

    def get_message_by_id_and_message_id(
        self, id: str, message_id: str
    ) -> Optional[dict]:
        chat = self.get_chat_by_id(id)
        if chat is None:
            return None

        return chat.chat.get("history", {}).get("messages", {}).get(message_id, {})

    @_one_writer_per_chat
    def upsert_message_to_chat_by_id_and_message_id(
        self,
        id: str,
        message_id: str,
        message: dict,
        guard_stopped: bool = False,
        set_current: bool = True,
        require_existing: bool = False,
    ) -> Optional[ChatModel]:
        chat = self.get_chat_by_id(id)
        if chat is None:
            return None

        user_id = chat.user_id
        chat_dict = chat.chat
        base_chat = deepcopy(chat_dict)
        history = chat_dict.get("history", {})
        messages = history.setdefault("messages", {})
        existing_message = messages.get(message_id)
        if require_existing and existing_message is None:
            return None  # a recovery that finished late must not resurrect a deleted reply
        incoming_stopped = (
            message.get("stopped") is True or message.get("stoppedByUser") is True
        )
        existing_stopped = isinstance(existing_message, dict) and (
            existing_message.get("stopped") is True
            or existing_message.get("stoppedByUser") is True
        )

        if guard_stopped and existing_stopped and not incoming_stopped:
            return chat

        if guard_stopped and existing_stopped and incoming_stopped:
            stopped_update = {
                key: value
                for key, value in message.items()
                if key in {"done", "stopped", "stoppedByUser", "usage"}
            }
            if (
                existing_message.get("completedAt") is None
                and message.get("completedAt") is not None
            ):
                stopped_update["completedAt"] = message["completedAt"]
            messages[message_id] = {
                **existing_message,
                **stopped_update,
                "done": True,
                "stopped": True,
                "stoppedByUser": True,
            }
        elif existing_message is not None:
            messages[message_id] = {
                **existing_message,
                **message,
            }
        else:
            messages[message_id] = message

        # set_current=False: a late update to a finished reply must not pull the
        # chat back to it when the user has already moved on to a newer turn.
        if set_current:
            history["currentId"] = message_id

        chat_dict["history"] = history
        result = self.update_chat_by_id(id, chat_dict, update_title=False, base_chat=base_chat)

        # Dual-write: sync to chat_message table (non-blocking, errors logged)
        try:
            final_message = (
                result.chat.get("history", {}).get("messages", {}).get(message_id)
                if result
                else None
            )
            if final_message is None:
                return result
            ChatMessages.upsert_message(
                chat_id=id,
                user_id=user_id,
                message_id=message_id,
                message=final_message,
            )
        except Exception as e:
            log.error(f"Dual-write to chat_message failed: {e}")

        return result

    @_one_writer_per_chat
    def add_message_status_to_chat_by_id_and_message_id(
        self, id: str, message_id: str, status: dict
    ) -> Optional[ChatModel]:
        chat = self.get_chat_by_id(id)
        if chat is None:
            return None

        chat = chat.chat
        base_chat = deepcopy(chat)
        history = chat.get("history", {})

        if message_id in history.get("messages", {}):
            status_history = history["messages"][message_id].get("statusHistory", [])
            status_history.append(status)
            history["messages"][message_id]["statusHistory"] = status_history

        chat["history"] = history
        return self.update_chat_by_id(id, chat, update_title=False, base_chat=base_chat)

    def insert_shared_chat_by_chat_id(self, chat_id: str) -> Optional[ChatModel]:
        with get_db() as db:
            # Get the existing chat to share
            chat = db.get(Chat, chat_id)
            # Check if the chat is already shared
            if chat.share_id:
                return self.get_chat_by_id_and_user_id(chat.share_id, "shared")
            # Create a new chat with the same data, but with a new ID
            normalized_chat = without_memories(normalize_chat_payload(chat.chat))
            shared_chat = ChatModel(
                **{
                    "id": str(uuid.uuid4()),
                    "user_id": f"shared-{chat_id}",
                    "title": chat.title,
                    "chat": normalized_chat,
                    "assistant_id": chat.assistant_id,
                    "created_at": chat.created_at,
                    "updated_at": self._next_user_chat_timestamp(
                        db, f"shared-{chat_id}"
                    ),
                }
            )
            shared_result = Chat(**shared_chat.model_dump())
            db.add(shared_result)
            db.commit()
            db.refresh(shared_result)

            # Update the original chat with the share_id
            result = (
                db.query(Chat)
                .filter_by(id=chat_id)
                .update({"share_id": shared_chat.id})
            )
            db.commit()
            return shared_chat if (shared_result and result) else None

    def update_shared_chat_by_chat_id(self, chat_id: str) -> Optional[ChatModel]:
        try:
            with get_db() as db:
                chat = db.get(Chat, chat_id)
                if chat is None:
                    return None
                shared_chat = (
                    db.query(Chat).filter_by(user_id=f"shared-{chat_id}").first()
                )

                if shared_chat is None:
                    return self.insert_shared_chat_by_chat_id(chat_id)

                shared_chat.title = chat.title
                shared_chat.chat = without_memories(normalize_chat_payload(chat.chat))

                shared_chat.updated_at = self._next_user_chat_timestamp(
                    db, shared_chat.user_id
                )
                db.commit()
                db.refresh(shared_chat)

                return ChatModel.model_validate(shared_chat)
        except Exception:
            log.exception("ChatTable.update_shared_chat_by_chat_id failed (chat_id=%s)", chat_id)
            return None

    def delete_shared_chat_by_chat_id(self, chat_id: str) -> bool:
        try:
            with get_db() as db:
                db.query(Chat).filter_by(user_id=f"shared-{chat_id}").delete()
                db.commit()

                return True
        except Exception:
            log.exception("ChatTable.delete_shared_chat_by_chat_id failed (chat_id=%s)", chat_id)
            return False

    def update_chat_share_id_by_id(
        self, id: str, share_id: Optional[str]
    ) -> Optional[ChatModel]:
        try:
            with get_db() as db:
                chat = db.get(Chat, id)
                if chat is None:
                    return None
                chat.share_id = share_id
                db.commit()
                db.refresh(chat)
                return ChatModel.model_validate(chat)
        except Exception:
            log.exception("ChatTable.update_chat_share_id_by_id failed (id=%s, share_id=%s)", id, share_id)
            return None

    def toggle_chat_pinned_by_id(self, id: str) -> Optional[ChatModel]:
        try:
            with get_db() as db:
                chat = db.get(Chat, id)
                if chat is None:
                    return None
                chat.pinned = not chat.pinned
                chat.updated_at = self._next_user_chat_timestamp(db, chat.user_id)
                db.commit()
                db.refresh(chat)
                return ChatModel.model_validate(chat)
        except Exception:
            log.exception("ChatTable.toggle_chat_pinned_by_id failed (id=%s)", id)
            return None

    def toggle_chat_archive_by_id(self, id: str) -> Optional[ChatModel]:
        try:
            with get_db() as db:
                chat = db.get(Chat, id)
                if chat is None:
                    return None
                chat.archived = not chat.archived
                chat.updated_at = self._next_user_chat_timestamp(db, chat.user_id)
                db.commit()
                db.refresh(chat)
                return ChatModel.model_validate(chat)
        except Exception:
            log.exception("ChatTable.toggle_chat_archive_by_id failed (id=%s)", id)
            return None

    def archive_all_chats_by_user_id(self, user_id: str) -> bool:
        try:
            with get_db() as db:
                db.query(Chat).filter_by(user_id=user_id).update({"archived": True})
                db.commit()
                return True
        except Exception:
            log.exception("ChatTable.archive_all_chats_by_user_id failed (user_id=%s)", user_id)
            return False

    def get_inactive_chats_by_user_id(
        self, user_id: str, cutoff: int
    ) -> list[ChatModel]:
        """Unarchived, unpinned chats whose last activity (``updated_at``) is
        older than ``cutoff``; oldest first."""
        with get_db() as db:
            query = (
                db.query(Chat)
                .filter_by(user_id=user_id, archived=False)
                .filter(or_(Chat.pinned == False, Chat.pinned == None))
                .filter(Chat.updated_at < cutoff)
                .order_by(Chat.updated_at.asc())
            )
            return [ChatModel.model_validate(chat) for chat in query.all()]

    def iter_idle_unshared_chats_by_user_id(
        self, user_id: str, cutoff: int, batch_size: int = 25
    ):
        """Yield ``(id, chat, updated_at, meta)`` for the user's unarchived,
        unpinned, unshared chats idle since before ``cutoff``, a batch at a
        time, so a sweep never holds every history in memory at once."""
        with get_db() as db:
            query = (
                db.query(Chat.id, Chat.chat, Chat.updated_at, Chat.meta)
                .filter(Chat.user_id == user_id, Chat.archived == False)
                .filter(or_(Chat.pinned == False, Chat.pinned == None))
                .filter(Chat.share_id == None)
                .filter(Chat.updated_at < cutoff)
                .order_by(Chat.updated_at.asc())
                .yield_per(batch_size)
            )
            for row in query:
                yield row[0], row[1], row[2], row[3]

    def archive_chats_by_ids_and_user_id(
        self, ids: list[str], user_id: str, marker: dict
    ) -> int:
        """Archive the given chats of ``user_id`` and stamp ``meta.auto_archive``
        with ``marker``. ``updated_at`` is left alone so the archived list keeps
        the real last-activity order. Returns how many rows changed."""
        if not ids:
            return 0
        with get_db() as db:
            rows = (
                db.query(Chat)
                .filter(Chat.user_id == user_id, Chat.archived == False)
                .filter(Chat.id.in_(list(ids)))
                .all()
            )
            for chat in rows:
                chat.archived = True
                meta = dict(chat.meta) if isinstance(chat.meta, dict) else {}
                meta[AUTO_ARCHIVE_META_KEY] = dict(marker)
                chat.meta = meta
                flag_modified(chat, "meta")
            db.commit()
            return len(rows)

    def restore_auto_archived_chats_by_user_id(
        self, user_id: str, restored_at: int
    ) -> list[dict]:
        """Unarchive the chats the inactivity sweep archived (those carrying
        ``meta.auto_archive.archived_at``), leaving manually archived chats
        alone. ``restored_at`` is recorded in the marker so the next sweep
        treats the restore as activity. Returns ``[{"id", "tags"}]``."""
        with get_db() as db:
            rows = (
                db.query(Chat)
                .filter_by(user_id=user_id, archived=True)
                .with_entities(Chat.id, Chat.meta)
                .all()
            )
            targets = {}
            for chat_id, meta in rows:
                marker = meta.get(AUTO_ARCHIVE_META_KEY) if isinstance(meta, dict) else None
                if isinstance(marker, dict) and marker.get("archived_at"):
                    targets[chat_id] = meta
            if not targets:
                return []
            restored = []
            for chat in (
                db.query(Chat).filter(Chat.id.in_(list(targets.keys()))).all()
            ):
                meta = dict(chat.meta) if isinstance(chat.meta, dict) else {}
                marker = dict(meta.get(AUTO_ARCHIVE_META_KEY) or {})
                marker["restored_at"] = restored_at
                meta[AUTO_ARCHIVE_META_KEY] = marker
                chat.archived = False
                chat.meta = meta
                flag_modified(chat, "meta")
                restored.append({"id": chat.id, "tags": list(meta.get("tags") or [])})
            db.commit()
            return restored

    @staticmethod
    def _archived_chat_filters(user_id: str, query: Optional[str] = None) -> list:
        """Rows behind the archived list: one user's archived chats, optionally
        narrowed by a title substring (what the modal's search box asks for)."""
        filters = [Chat.user_id == user_id, Chat.archived == True]

        title = (query or "").strip()
        if title:
            filters.append(Chat.title.ilike(f"%{title}%"))

        return filters

    def get_archived_chat_list_by_user_id(
        self,
        user_id: str,
        skip: int = 0,
        limit: int = 50,
        query: Optional[str] = None,
    ) -> list[ChatTitleIdResponse]:
        """One page of the archived list, newest activity first. Only the
        columns the list renders are read, so opening the modal never pulls
        every archived conversation's messages out of the database. ``id``
        breaks ties on ``updated_at`` so paging cannot repeat or skip a row."""
        skip = max(int(skip or 0), 0)
        limit = max(int(limit or 0), 0)

        with get_db() as db:
            db_query = (
                db.query(Chat)
                .filter(*self._archived_chat_filters(user_id, query))
                .order_by(Chat.updated_at.desc(), Chat.id.desc())
                .with_entities(
                    Chat.id,
                    Chat.title,
                    Chat.updated_at,
                    Chat.created_at,
                    Chat.folder_id,
                    Chat.assistant_id,
                )
            )

            if skip:
                db_query = db_query.offset(skip)
            if limit:
                db_query = db_query.limit(limit)

            return [
                ChatTitleIdResponse.model_validate(
                    {
                        "id": chat[0],
                        "title": chat[1],
                        "updated_at": chat[2],
                        "created_at": chat[3],
                        "folder_id": chat[4],
                        "assistant_id": chat[5],
                    }
                )
                for chat in db_query.all()
            ]

    def count_archived_chats_by_user_id(
        self, user_id: str, query: Optional[str] = None
    ) -> int:
        """How many rows the archived list has, so the modal can draw its pager
        without fetching them."""
        with get_db() as db:
            return (
                db.query(func.count(Chat.id))
                .filter(*self._archived_chat_filters(user_id, query))
                .scalar()
                or 0
            )

    def get_chat_list_by_user_id(
        self,
        user_id: str,
        include_archived: bool = False,
        skip: int = 0,
        limit: int = 50,
    ) -> list[ChatModel]:
        with get_db() as db:
            query = db.query(Chat).filter_by(user_id=user_id)
            if not include_archived:
                query = query.filter_by(archived=False)

            query = query.order_by(Chat.updated_at.desc())

            if skip:
                query = query.offset(skip)
            if limit:
                query = query.limit(limit)

            all_chats = query.all()
            return [ChatModel.model_validate(chat) for chat in all_chats]

    def get_chat_title_id_list_by_user_id(
        self,
        user_id: str,
        include_archived: bool = False,
        include_folders: bool = False,
        skip: Optional[int] = None,
        limit: Optional[int] = None,
        chat_ids: Optional[list[str]] = None,
        include_pinned: bool = False,
    ) -> list[ChatTitleIdResponse]:
        """The sidebar's history, newest first. ``chat_ids`` keeps only those chats (the type
        filter, utils/chat_kinds.chat_ids_of_kind; an empty list lists nothing): they are read
        CHAT_ID_CHUNK at a time, since SQLite caps the variables of one statement, and ordered and
        sliced here. ``include_pinned`` also lists pinned chats (the plain list leaves them to its
        own section)."""
        ids = None if chat_ids is None else [i for i in dict.fromkeys(chat_ids) if i]
        if ids is not None and not ids:
            return []

        with get_db() as db:

            def base():
                query = _not_dispatched(db.query(Chat).filter_by(user_id=user_id))
                if not include_folders:
                    query = query.filter_by(folder_id=None)
                if not include_pinned:
                    query = query.filter(or_(Chat.pinned == False, Chat.pinned == None))
                if not include_archived:
                    query = query.filter_by(archived=False)
                return query

            columns = (
                Chat.id,
                Chat.title,
                Chat.updated_at,
                Chat.created_at,
                Chat.folder_id,
                Chat.assistant_id,
            )

            if ids is not None:
                all_chats = []
                for start in range(0, len(ids), CHAT_ID_CHUNK):
                    chunk = ids[start : start + CHAT_ID_CHUNK]
                    all_chats += base().filter(Chat.id.in_(chunk)).with_entities(*columns).all()
                # newest first, ties by id: the same order on every page
                all_chats.sort(key=lambda chat: (chat[2] or 0, chat[0]), reverse=True)
                start = skip or 0
                all_chats = all_chats[start : start + limit] if limit else all_chats[start:]
            else:
                query = base().order_by(Chat.updated_at.desc()).with_entities(*columns)

                if skip:
                    query = query.offset(skip)
                if limit:
                    query = query.limit(limit)

                all_chats = query.all()

            # result has to be destrctured from sqlalchemy `row` and mapped to a dict since the `ChatModel`is not the returned dataclass.
            return [
                ChatTitleIdResponse.model_validate(
                    {
                        "id": chat[0],
                        "title": chat[1],
                        "updated_at": chat[2],
                        "created_at": chat[3],
                        "folder_id": chat[4],
                        "assistant_id": chat[5],
                    }
                )
                for chat in all_chats
            ]

    def get_shared_chat_list_by_user_id(
        self, user_id: str
    ) -> list[ChatTitleIdResponse]:
        with get_db() as db:
            all_chats = (
                db.query(Chat)
                .filter_by(user_id=user_id)
                .filter(Chat.share_id != None)
                .order_by(Chat.updated_at.desc())
                .with_entities(
                    Chat.id, Chat.title, Chat.updated_at, Chat.created_at, Chat.share_id
                )
                .all()
            )
            return [
                {
                    "id": chat[0],
                    "title": chat[1],
                    "updated_at": chat[2],
                    "created_at": chat[3],
                    "share_id": chat[4],
                }
                for chat in all_chats
            ]

    def get_chat_list_by_chat_ids(
        self, chat_ids: list[str], skip: int = 0, limit: int = 50
    ) -> list[ChatModel]:
        with get_db() as db:
            all_chats = (
                db.query(Chat)
                .filter(Chat.id.in_(chat_ids))
                .filter_by(archived=False)
                .order_by(Chat.updated_at.desc())
                .all()
            )
            return [ChatModel.model_validate(chat) for chat in all_chats]

    def get_chat_owner_id(self, id: str) -> Optional[str]:
        """The user a chat belongs to (an id-only read), None when there is no such chat."""
        try:
            with get_db() as db:
                row = db.query(Chat.user_id).filter(Chat.id == id).first()
                return row[0] if row else None
        except Exception:
            log.exception("ChatTable.get_chat_owner_id failed (id=%s)", id)
            return None

    def get_existing_chat_ids_by_user_id(
        self, ids: list[str], user_id: str
    ) -> set[str]:
        """Which of `ids` this user already owns — the id column only.

        Callers that just need "does a chat exist for this id?" (the hermes
        session list asking whether a session was imported) would otherwise
        run get_chat_by_id_and_user_id per id, and each of those reads the
        whole chat JSON out of the row to build a ChatModel.
        """
        ids = [chat_id for chat_id in (ids or []) if chat_id]
        if not ids:
            return set()
        try:
            with get_db() as db:
                rows = (
                    db.query(Chat.id)
                    .filter(Chat.id.in_(ids), Chat.user_id == user_id)
                    .all()
                )
                return {row[0] for row in rows}
        except Exception:
            log.exception("ChatTable.get_existing_chat_ids_by_user_id failed (user_id=%s)", user_id)
            return set()

    def get_chat_by_id(self, id: str) -> Optional[ChatModel]:
        try:
            with get_db() as db:
                chat = db.get(Chat, id)
                if chat is None:
                    return None
                return ChatModel.model_validate(chat)
        except Exception:
            log.exception("ChatTable.get_chat_by_id failed (id=%s)", id)
            return None

    def get_chat_by_share_id(self, id: str) -> Optional[ChatModel]:
        try:
            with get_db() as db:
                # it is possible that the shared link was deleted. hence,
                # we check if the chat is still shared by checking if a chat with the share_id exists
                chat = db.query(Chat).filter_by(share_id=id).first()

                if chat:
                    # The snapshot taken when the link was made (or last
                    # updated), not the live chat: messages sent after sharing
                    # stay private, as the share dialog promises.
                    snapshot = (
                        db.query(Chat)
                        .filter_by(id=id, user_id=f"shared-{chat.id}")
                        .first()
                    )
                    return ChatModel.model_validate(snapshot) if snapshot else None
                else:
                    return None
        except Exception:
            log.exception("ChatTable.get_chat_by_share_id failed (id=%s)", id)
            return None

    def get_chat_by_id_and_user_id(self, id: str, user_id: str) -> Optional[ChatModel]:
        try:
            with get_db() as db:
                chat = db.query(Chat).filter_by(id=id, user_id=user_id).first()
                if chat is None:
                    return None
                return ChatModel.model_validate(chat)
        except Exception:
            log.exception("ChatTable.get_chat_by_id_and_user_id failed (id=%s, user_id=%s)", id, user_id)
            return None

    def get_chat_meta_by_id_and_user_id(self, id: str, user_id: str) -> Optional[dict]:
        try:
            with get_db() as db:
                row = db.query(Chat.meta).filter_by(id=id, user_id=user_id).first()
                return row[0] if row else None
        except Exception:
            log.exception("ChatTable.get_chat_meta_by_id_and_user_id failed (id=%s, user_id=%s)", id, user_id)
            return None

    def set_chat_meta_value_by_id(self, id: str, key: str, value: Any) -> bool:
        """Set one key of chat.meta (the 讨论台 summary, for instance) without touching
        updated_at or the other keys."""
        try:
            with get_db() as db:
                chat = db.get(Chat, id)
                if chat is None:
                    return False
                meta = dict(chat.meta) if isinstance(chat.meta, dict) else {}
                meta[key] = value
                chat.meta = meta
                flag_modified(chat, "meta")
                db.commit()
                return True
        except Exception:
            log.exception("set_chat_meta_value_by_id: %s", id)
            return False

    def _meta_key_query(
        self, db, user_id: str, key: str, *, include_archived: bool, query: Optional[str], ids: Optional[list[str]],
        having: Optional[str] = None,
    ):
        """The user's chats whose meta mentions ``key`` (a cheap textual pre-filter; callers check
        it exactly), optionally only ``ids``, and matching ``query`` in the title or the meta (the
        summary a mode keeps there: question, preview, assistant). ``having``: whose meta holds an
        object under this name too (a kind of run: ``meta[key][having]``)."""
        meta_text = cast(Chat.meta, Text)
        q = db.query(
            Chat.id,
            Chat.title,
            Chat.updated_at,
            Chat.created_at,
            Chat.folder_id,
            Chat.archived,
            Chat.meta,
        ).filter(Chat.user_id == user_id)
        if not include_archived:
            q = q.filter(or_(Chat.archived == False, Chat.archived.is_(None)))  # noqa: E712
        q = q.filter(meta_text.like(f'%"{key}"%'))
        if having:
            # a quote inside a string is escaped there, so words the user typed do not match
            q = q.filter(meta_text.like(f'%"{having}": {{%'))
        if ids is not None:
            q = q.filter(Chat.id.in_(ids or [""]))
        needle = (query or "").strip()[:200]
        if needle:
            # the JSON column keeps non-ASCII as \uXXXX escapes: match both spellings
            forms = {needle, json.dumps(needle)[1:-1]}
            q = q.filter(
                or_(
                    Chat.title.ilike(f"%{_like_escape(needle)}%", escape="\\"),
                    *(meta_text.ilike(f"%{_like_escape(form)}%", escape="\\") for form in forms),
                )
            )
        return q

    def get_recent_chats_by_meta_key(
        self, key: str, having: str, *, since: int, limit: int = 50
    ) -> list[tuple[str, str, dict]]:
        """(id, user id, meta) of the chats of every account touched since ``since`` whose
        ``meta[key][having]`` is an object, newest first: for the work a restart picks up again."""
        try:
            with get_db() as db:
                meta_text = cast(Chat.meta, Text)
                rows = (
                    db.query(Chat.id, Chat.user_id, Chat.meta)
                    .filter(
                        Chat.updated_at >= since,
                        meta_text.like(f'%"{key}"%'),
                        meta_text.like(f'%"{having}": {{%'),
                    )
                    .order_by(Chat.updated_at.desc())
                    .limit(limit)
                    .all()
                )
            return [
                (row[0], row[1], row[2])
                for row in rows
                if isinstance(row[2], dict) and isinstance(row[2].get(key), dict) and isinstance(row[2][key].get(having), dict)
            ]
        except Exception:
            log.exception("get_recent_chats_by_meta_key: %s", key)
            return []

    def get_unmarked_runs_with_origin(
        self, user_id: str, keys: list[str], *, limit: int = 200
    ) -> list[tuple[str, dict]]:
        """(id, chat JSON) of the user's chats a mode keeps (``meta`` has one of ``keys``: 精答,
        讨论台) whose run names a chat it was sent from (``"origin"``) but that carry no
        DISPATCHED_FROM_META_KEY yet: runs sent from a chat before the mark existed."""
        try:
            with get_db() as db:
                meta_text = cast(Chat.meta, Text)
                rows = (
                    db.query(Chat.id, Chat.chat)
                    .filter(
                        Chat.user_id == user_id,
                        or_(*(meta_text.like(f'%"{key}"%') for key in keys)),
                        ~meta_text.like(f'%"{DISPATCHED_FROM_META_KEY}"%'),
                        cast(Chat.chat, Text).like('%"origin"%'),
                    )
                    .limit(limit)
                    .all()
                )
                return [(row[0], row[1] if isinstance(row[1], dict) else {}) for row in rows]
        except Exception:
            log.exception("get_unmarked_runs_with_origin: %s", user_id)
            return []

    def page_chats_with_meta_key(
        self,
        user_id: str,
        key: str,
        *,
        limit: int = 30,
        before: Optional[tuple[int, str]] = None,
        query: Optional[str] = None,
        include_archived: bool = False,
        ids: Optional[list[str]] = None,
        exclude_ids: Optional[set] = None,
        having: Optional[str] = None,
    ) -> tuple[list[dict], bool]:
        """One page of the chats a mode keeps (精答, 讨论台: ``meta[key]``), newest first —
        by ``updated_at``, then id — after ``before`` (the last row of the page before). Returns
        (rows, whether more follow). Only rows are read, never the chat JSON, and only as many as
        the page needs, however long the history is."""
        limit = max(1, min(int(limit), 200))
        batch = max(limit + 1, 50)
        out: list[dict] = []
        cursor = before
        try:
            while True:
                with get_db() as db:
                    q = self._meta_key_query(
                        db, user_id, key, include_archived=include_archived, query=query, ids=ids, having=having
                    )
                    if cursor is not None:
                        at, last_id = cursor
                        q = q.filter(
                            or_(Chat.updated_at < at, and_(Chat.updated_at == at, Chat.id < last_id))
                        )
                    rows = q.order_by(Chat.updated_at.desc(), Chat.id.desc()).limit(batch).all()
                for row in rows:
                    meta = row[6] if isinstance(row[6], dict) else {}
                    if not isinstance(meta.get(key), dict) or (exclude_ids and row[0] in exclude_ids):
                        continue
                    if having and not isinstance(meta[key].get(having), dict):
                        continue
                    out.append(
                        {
                            "id": row[0],
                            "title": row[1],
                            "updated_at": row[2],
                            "created_at": row[3],
                            "folder_id": row[4],
                            "archived": bool(row[5]),
                            "meta": meta,
                        }
                    )
                    if len(out) > limit:
                        return out[:limit], True
                if len(rows) < batch:
                    return out, False
                cursor = (rows[-1][2], rows[-1][0])
        except Exception:
            log.exception("page_chats_with_meta_key: %s", user_id)
            return out[:limit], False

    def count_chats_with_meta_key(
        self, user_id: str, key: str, *, query: Optional[str] = None, include_archived: bool = False,
        having: Optional[str] = None,
    ) -> int:
        """How many chats a mode keeps for the user (the textual pre-filter: close enough for a
        count shown next to the list)."""
        try:
            with get_db() as db:
                return (
                    self._meta_key_query(
                        db, user_id, key, include_archived=include_archived, query=query, ids=None, having=having
                    )
                    .order_by(None)
                    .count()
                )
        except Exception:
            log.exception("count_chats_with_meta_key: %s", user_id)
            return 0

    def get_chats_with_meta_key_by_user_id(
        self, user_id: str, key: str, include_archived: bool = False, limit: int = 300
    ) -> list[dict]:
        """id / title / dates / folder / meta of the user's chats whose meta has `key`
        (the 讨论台 list), newest first. The chat JSON itself is not loaded."""
        try:
            with get_db() as db:
                query = db.query(
                    Chat.id,
                    Chat.title,
                    Chat.updated_at,
                    Chat.created_at,
                    Chat.folder_id,
                    Chat.archived,
                    Chat.meta,
                ).filter(Chat.user_id == user_id)
                if not include_archived:
                    query = query.filter(or_(Chat.archived == False, Chat.archived.is_(None)))  # noqa: E712
                # a cheap textual pre-filter; the exact check is below
                query = query.filter(cast(Chat.meta, Text).like(f'%"{key}"%'))
                rows = query.order_by(Chat.updated_at.desc()).limit(limit).all()
                out = []
                for row in rows:
                    meta = row[6] if isinstance(row[6], dict) else {}
                    if not isinstance(meta.get(key), dict):
                        continue
                    out.append(
                        {
                            "id": row[0],
                            "title": row[1],
                            "updated_at": row[2],
                            "created_at": row[3],
                            "folder_id": row[4],
                            "archived": bool(row[5]),
                            "meta": meta,
                        }
                    )
                return out
        except Exception:
            log.exception("get_chats_with_meta_key_by_user_id: %s", user_id)
            return []

    def get_chats(self, skip: int = 0, limit: int = 50) -> list[ChatModel]:
        with get_db() as db:
            all_chats = (
                db.query(Chat)
                # .limit(limit).offset(skip)
                .order_by(Chat.updated_at.desc())
            )
            return [ChatModel.model_validate(chat) for chat in all_chats]

    def get_chats_by_user_id(self, user_id: str) -> list[ChatModel]:
        with get_db() as db:
            all_chats = (
                db.query(Chat)
                .filter_by(user_id=user_id)
                .order_by(Chat.updated_at.desc())
            )
            return [ChatModel.model_validate(chat) for chat in all_chats]

    _LIST_ITEM_COLUMNS = (
        "id",
        "user_id",
        "title",
        "updated_at",
        "created_at",
        "share_id",
        "archived",
        "pinned",
        "folder_id",
        "assistant_id",
    )

    def _list_item(self, row) -> ChatListItemResponse:
        values = dict(zip(self._LIST_ITEM_COLUMNS, row))
        values["archived"] = bool(values.get("archived"))
        values["title"] = values.get("title") or ""
        return ChatListItemResponse(**values)

    def get_pinned_chat_list_by_user_id(self, user_id: str) -> list[ChatListItemResponse]:
        """The pinned chats as list rows, newest first (one query, no chat JSON)."""
        with get_db() as db:
            rows = (
                db.query(*(getattr(Chat, column) for column in self._LIST_ITEM_COLUMNS))
                .filter_by(user_id=user_id, pinned=True, archived=False)
                .order_by(Chat.updated_at.desc())
                .all()
            )
            return [self._list_item(row) for row in rows]

    def get_folder_chat_lists_by_user_id(
        self, folder_ids: list[str], user_id: str
    ) -> dict[str, list[ChatListItemResponse]]:
        """``{folder_id: [list rows]}`` for the given folders, newest first: the same chats
        get_chats_by_folder_id_and_user_id finds per folder (not pinned, not archived, not a
        dispatched run's chat), read in one query per CHAT_ID_CHUNK folders without the
        chat JSON."""
        folder_ids = [folder_id for folder_id in dict.fromkeys(folder_ids or []) if folder_id]
        lists: dict[str, list[ChatListItemResponse]] = {folder_id: [] for folder_id in folder_ids}
        if not folder_ids:
            return lists
        with get_db() as db:
            for start in range(0, len(folder_ids), CHAT_ID_CHUNK):
                chunk = folder_ids[start : start + CHAT_ID_CHUNK]
                query = db.query(*(getattr(Chat, column) for column in self._LIST_ITEM_COLUMNS)).filter(
                    Chat.folder_id.in_(chunk), Chat.user_id == user_id, folder_list_visibility()
                )
                for row in query.order_by(Chat.updated_at.desc()).all():
                    item = self._list_item(row)
                    lists.setdefault(item.folder_id, []).append(item)
        return lists

    def get_pinned_chats_by_user_id(self, user_id: str) -> list[ChatModel]:
        with get_db() as db:
            all_chats = (
                db.query(Chat)
                .filter_by(user_id=user_id, pinned=True, archived=False)
                .order_by(Chat.updated_at.desc())
            )
            return [ChatModel.model_validate(chat) for chat in all_chats]

    def get_archived_chats_by_user_id(self, user_id: str) -> list[ChatModel]:
        with get_db() as db:
            all_chats = (
                db.query(Chat)
                .filter_by(user_id=user_id, archived=True)
                .order_by(Chat.updated_at.desc())
            )
            return [ChatModel.model_validate(chat) for chat in all_chats]

    def get_chats_by_user_id_and_search_text(
        self,
        user_id: str,
        search_text: str,
        include_archived: bool = False,
        skip: int = 0,
        limit: int = 60,
    ) -> list[ChatModel]:
        """
        Filters chats based on a search query using Python, allowing pagination using skip and limit.
        """
        search_text = search_text.lower().strip()

        if not search_text:
            return self.get_chat_list_by_user_id(user_id, include_archived, skip, limit)

        search_text_words = search_text.split(" ")

        # search_text might contain 'tag:tag_name' format so we need to extract the tag_name, split the search_text and remove the tags
        tag_ids = [
            word.replace("tag:", "").replace(" ", "_").lower()
            for word in search_text_words
            if word.startswith("tag:")
        ]

        search_text_words = [
            word for word in search_text_words if not word.startswith("tag:")
        ]

        search_text = " ".join(search_text_words)

        with get_db() as db:
            # a run sent from a chat is found in that chat (its result is posted there)
            query = _not_dispatched(db.query(Chat).filter(Chat.user_id == user_id))

            if not include_archived:
                query = query.filter(Chat.archived == False)

            query = query.order_by(Chat.updated_at.desc())

            # Check if the database dialect is either 'sqlite' or 'postgresql'
            dialect_name = db.bind.dialect.name
            if dialect_name == "sqlite":
                # SQLite case: using JSON1 extension for JSON searching
                old_match = (
                    Chat.title.ilike(
                        f"%{search_text}%"
                    )  # Case-insensitive search in title
                    | text(
                        """
                        EXISTS (
                            SELECT 1
                            FROM json_each(Chat.chat, '$.history.messages') AS message
                            WHERE LOWER(COALESCE(message.value->>'content', '')) LIKE '%' || :search_text || '%'
                        )
                        OR EXISTS (
                            SELECT 1
                            FROM json_each(Chat.chat, '$.messages') AS message
                            WHERE LOWER(COALESCE(message.value->>'content', '')) LIKE '%' || :search_text || '%'
                        )
                        """
                    )
                ).params(search_text=search_text)
                # Chats in the full-text index are matched there; the rest, and any
                # search the index cannot answer, the old way (same results).
                if chat_search_index.usable_for(
                    search_text
                ) and chat_search_index.index_ready(db):
                    chat_search_index.refresh_for_user(db, user_id)
                    query = query.filter(
                        chat_search_index.match_clause(search_text, old_match)
                    )
                else:
                    query = query.filter(old_match)

                # Check if there are any tags to filter, it should have all the tags
                if "none" in tag_ids:
                    query = query.filter(
                        text(
                            """
                            NOT EXISTS (
                                SELECT 1
                                FROM json_each(Chat.meta, '$.tags') AS tag
                            )
                            """
                        )
                    )
                elif tag_ids:
                    query = query.filter(
                        and_(
                            *[
                                text(
                                    f"""
                                    EXISTS (
                                        SELECT 1
                                        FROM json_each(Chat.meta, '$.tags') AS tag
                                        WHERE tag.value = :tag_id_{tag_idx}
                                    )
                                    """
                                ).params(**{f"tag_id_{tag_idx}": tag_id})
                                for tag_idx, tag_id in enumerate(tag_ids)
                            ]
                        )
                    )

            elif dialect_name == "postgresql":
                # PostgreSQL relies on proper JSON query for search
                query = query.filter(
                    (
                        Chat.title.ilike(
                            f"%{search_text}%"
                        )  # Case-insensitive search in title
                        | text(
                            """
                            EXISTS (
                                SELECT 1
                                FROM json_each(COALESCE(Chat.chat->'history'->'messages', '{}'::json)) AS message(key, value)
                                WHERE LOWER(COALESCE(message.value->>'content', '')) LIKE '%' || :search_text || '%'
                            )
                            OR EXISTS (
                                SELECT 1
                                FROM json_array_elements(COALESCE(Chat.chat->'messages', '[]'::json)) AS message
                                WHERE LOWER(COALESCE(message->>'content', '')) LIKE '%' || :search_text || '%'
                            )
                            """
                        )
                    ).params(search_text=search_text)
                )

                # Check if there are any tags to filter, it should have all the tags
                if "none" in tag_ids:
                    query = query.filter(
                        text(
                            """
                            NOT EXISTS (
                                SELECT 1
                                FROM json_array_elements_text(Chat.meta->'tags') AS tag
                            )
                            """
                        )
                    )
                elif tag_ids:
                    query = query.filter(
                        and_(
                            *[
                                text(
                                    f"""
                                    EXISTS (
                                        SELECT 1
                                        FROM json_array_elements_text(Chat.meta->'tags') AS tag
                                        WHERE tag = :tag_id_{tag_idx}
                                    )
                                    """
                                ).params(**{f"tag_id_{tag_idx}": tag_id})
                                for tag_idx, tag_id in enumerate(tag_ids)
                            ]
                        )
                    )
            else:
                raise NotImplementedError(
                    f"Unsupported dialect: {db.bind.dialect.name}"
                )

            # Perform pagination at the SQL level
            all_chats = query.offset(skip).limit(limit).all()

            log.info(f"The number of chats: {len(all_chats)}")

            # Validate and return chats
            return [ChatModel.model_validate(chat) for chat in all_chats]

    def get_chats_by_folder_id_and_user_id(
        self,
        folder_id: str,
        user_id: str,
        skip: Optional[int] = None,
        limit: Optional[int] = None,
    ) -> list[ChatModel]:
        with get_db() as db:
            query = db.query(Chat).filter_by(folder_id=folder_id, user_id=user_id).filter(folder_list_visibility())

            query = query.order_by(Chat.updated_at.desc())

            if skip is not None:
                query = query.offset(skip)
            if limit is not None:
                query = query.limit(limit)

            all_chats = query.all()
            return [ChatModel.model_validate(chat) for chat in all_chats]

    def get_chats_by_folder_ids_and_user_id(
        self, folder_ids: list[str], user_id: str
    ) -> list[ChatModel]:
        with get_db() as db:
            query = db.query(Chat).filter(
                Chat.folder_id.in_(folder_ids), Chat.user_id == user_id
            )
            query = query.filter(or_(Chat.pinned == False, Chat.pinned == None))
            query = query.filter_by(archived=False)

            query = query.order_by(Chat.updated_at.desc())

            all_chats = query.all()
            return [ChatModel.model_validate(chat) for chat in all_chats]

    def get_chats_by_assistant_id_and_user_id(
        self,
        assistant_id: str,
        user_id: str,
        skip: Optional[int] = None,
        limit: Optional[int] = None,
    ) -> list[ChatModel]:
        with get_db() as db:
            query = db.query(Chat).filter_by(
                assistant_id=assistant_id,
                user_id=user_id,
            )
            query = query.filter(or_(Chat.pinned == False, Chat.pinned == None))
            query = query.filter_by(archived=False)
            query = query.order_by(Chat.updated_at.desc())

            if skip is not None:
                query = query.offset(skip)
            if limit is not None:
                query = query.limit(limit)

            all_chats = query.all()
            return [ChatModel.model_validate(chat) for chat in all_chats]

    def update_chat_folder_id_by_id_and_user_id(
        self, id: str, user_id: str, folder_id: Optional[str]
    ) -> Optional[ChatModel]:
        """Manual move / remove from the sidebar menu.

        Marks the chat as manually placed (``meta.folder_assignment.source ==
        "manual"``) so the automatic folder assignment never overrides it."""
        try:
            with get_db() as db:
                chat = db.get(Chat, id)
                if chat is None or chat.user_id != user_id:
                    return None
                chat.folder_id = folder_id
                chat.updated_at = self._next_user_chat_timestamp(db, chat.user_id)
                chat.pinned = False

                meta = dict(chat.meta) if isinstance(chat.meta, dict) else {}
                assignment = dict(get_folder_assignment_metadata(meta))
                assignment["source"] = "manual"
                assignment["folder_id"] = folder_id
                assignment["updated_at"] = int(time.time())
                meta[FOLDER_ASSIGNMENT_META_KEY] = assignment
                chat.meta = meta
                flag_modified(chat, "meta")

                db.commit()
                db.refresh(chat)
                return ChatModel.model_validate(chat)
        except Exception:
            log.exception("ChatTable.update_chat_folder_id_by_id_and_user_id failed (id=%s, user_id=%s, folder_id=%s)", id, user_id, folder_id)
            return None

    def update_chat_folder_assignment_by_id_and_user_id(
        self,
        id: str,
        user_id: str,
        folder_id: Optional[str],
        *,
        apply_folder: bool,
        evaluations: int,
        last_user_message_count: Optional[int] = None,
        last_message_id: Optional[str] = None,
        last_status: Optional[str] = None,
        retry_failed: bool = False,
        expected_evaluations: Optional[int] = None,
        on_import: bool = False,
    ) -> Optional[ChatModel]:
        """Persist one automatic folder evaluation.

        Runs under a row lock and re-reads the marker, so a manual move that
        landed while the task model was thinking always wins. ``apply_folder``
        False records the attempt without touching ``folder_id``. Only valid
        classifications spend the successful-evaluation budget; failures remain retryable.
        Completion recovery may retry the same failed message, but must still
        match the attempt counter it read before calling the model.
        ``on_import``: the evaluation a Hermes session import asked for
        (folder_assignment.can_auto_assign_folder).
        Returns None when nothing was written."""
        try:
            with get_db() as db:
                query = getattr(db, "query", None)
                if callable(query):
                    chat = query(Chat).filter(Chat.id == id).with_for_update().first()
                else:
                    chat = db.get(Chat, id)
                if chat is None or chat.user_id != user_id:
                    return None

                meta = dict(chat.meta) if isinstance(chat.meta, dict) else {}
                assignment = dict(get_folder_assignment_metadata(meta))
                if assignment.get("source") == "manual":
                    return None
                if not assignment and chat.folder_id:
                    # Placed before markers existed: treat as manual, never touch.
                    return None

                from open_webui.utils.folder_assignment import (
                    SUCCESSFUL_STATUSES, can_auto_assign_folder, get_evaluation_count,
                    get_successful_evaluation_count,
                )
                if expected_evaluations is not None and get_evaluation_count(meta) != expected_evaluations:
                    return None
                if last_user_message_count is not None and not can_auto_assign_folder(
                    chat.folder_id, meta, last_user_message_count, last_message_id,
                    retry_failed=retry_failed, on_import=on_import,
                ):
                    return None
                if last_message_id and not is_message_on_current_branch(
                    (chat.chat or {}).get("history"), last_message_id
                ):
                    return None

                successes = get_successful_evaluation_count(meta)
                previous_evaluations = assignment.get("evaluations", 0)
                if not isinstance(previous_evaluations, int) or isinstance(previous_evaluations, bool):
                    previous_evaluations = 0
                assignment["source"] = "auto"
                # Increment under the lock, rather than writing a stale caller's counter.
                assignment["evaluations"] = max(0, previous_evaluations) + 1
                assignment["successful_evaluations"] = successes + int(last_status in SUCCESSFUL_STATUSES)
                if last_user_message_count is not None:
                    assignment["last_user_message_count"] = last_user_message_count
                if last_message_id:
                    assignment["last_message_id"] = last_message_id
                if last_status:
                    assignment["last_status"] = last_status
                assignment["updated_at"] = int(time.time())
                if apply_folder:
                    chat.folder_id = folder_id
                    assignment["folder_id"] = folder_id
                meta[FOLDER_ASSIGNMENT_META_KEY] = assignment
                chat.meta = meta
                flag_modified(chat, "meta")

                db.commit()
                db.refresh(chat)
                return ChatModel.model_validate(chat)
        except Exception:
            log.exception("update_chat_folder_assignment_by_id_and_user_id: %s", id)
            return None

    def count_chats_by_folder_id_and_user_id(self, folder_id: str, user_id: str) -> int:
        try:
            with get_db() as db:
                return (
                    db.query(Chat)
                    .filter_by(folder_id=folder_id, user_id=user_id)
                    .count()
                )
        except Exception:
            log.exception("ChatTable.count_chats_by_folder_id_and_user_id failed (folder_id=%s, user_id=%s)", folder_id, user_id)
            return 0

    def get_chat_tags_by_id_and_user_id(self, id: str, user_id: str) -> list[TagModel]:
        with get_db() as db:
            chat = db.get(Chat, id)
            tags = chat.meta.get("tags", [])
            tag_ids = [t.replace(" ", "_").lower() for t in tags]
            return Tags.get_tags_by_ids_and_user_id(tag_ids, user_id)

    def get_chat_list_by_user_id_and_tag_name(
        self, user_id: str, tag_name: str, skip: int = 0, limit: int = 50
    ) -> list[ChatModel]:
        with get_db() as db:
            query = db.query(Chat).filter_by(user_id=user_id)
            tag_id = tag_name.replace(" ", "_").lower()

            log.info(f"DB dialect name: {db.bind.dialect.name}")
            if db.bind.dialect.name == "sqlite":
                # SQLite JSON1 querying for tags within the meta JSON field
                query = query.filter(
                    text(
                        f"EXISTS (SELECT 1 FROM json_each(Chat.meta, '$.tags') WHERE json_each.value = :tag_id)"
                    )
                ).params(tag_id=tag_id)
            elif db.bind.dialect.name == "postgresql":
                # PostgreSQL JSON query for tags within the meta JSON field (for `json` type)
                query = query.filter(
                    text(
                        "EXISTS (SELECT 1 FROM json_array_elements_text(Chat.meta->'tags') elem WHERE elem = :tag_id)"
                    )
                ).params(tag_id=tag_id)
            else:
                raise NotImplementedError(
                    f"Unsupported dialect: {db.bind.dialect.name}"
                )

            all_chats = query.all()
            log.debug(f"all_chats: {all_chats}")
            return [ChatModel.model_validate(chat) for chat in all_chats]

    def add_chat_tag_by_id_and_user_id_and_tag_name(
        self, id: str, user_id: str, tag_name: str
    ) -> Optional[ChatModel]:
        tag = Tags.get_tag_by_name_and_user_id(tag_name, user_id)
        if tag is None:
            tag = Tags.insert_new_tag(tag_name, user_id)
        try:
            with get_db() as db:
                chat = db.get(Chat, id)
                if chat is None:
                    return None

                tag_id = tag.id
                if tag_id not in chat.meta.get("tags", []):
                    chat.meta = {
                        **chat.meta,
                        "tags": list(set(chat.meta.get("tags", []) + [tag_id])),
                    }

                db.commit()
                db.refresh(chat)
                return ChatModel.model_validate(chat)
        except Exception:
            log.exception("ChatTable.add_chat_tag_by_id_and_user_id_and_tag_name failed (id=%s, user_id=%s, tag_name=%s)", id, user_id, tag_name)
            return None

    def count_chats_by_tag_name_and_user_id(self, tag_name: str, user_id: str) -> int:
        with get_db() as db:  # Assuming `get_db()` returns a session object
            query = db.query(Chat).filter_by(user_id=user_id, archived=False)

            # Normalize the tag_name for consistency
            tag_id = tag_name.replace(" ", "_").lower()

            if db.bind.dialect.name == "sqlite":
                # SQLite JSON1 support for querying the tags inside the `meta` JSON field
                query = query.filter(
                    text(
                        f"EXISTS (SELECT 1 FROM json_each(Chat.meta, '$.tags') WHERE json_each.value = :tag_id)"
                    )
                ).params(tag_id=tag_id)

            elif db.bind.dialect.name == "postgresql":
                # PostgreSQL JSONB support for querying the tags inside the `meta` JSON field
                query = query.filter(
                    text(
                        "EXISTS (SELECT 1 FROM json_array_elements_text(Chat.meta->'tags') elem WHERE elem = :tag_id)"
                    )
                ).params(tag_id=tag_id)

            else:
                raise NotImplementedError(
                    f"Unsupported dialect: {db.bind.dialect.name}"
                )

            # Get the count of matching records
            count = query.count()

            # Debugging output for inspection
            log.info(f"Count of chats for tag '{tag_name}': {count}")

            return count

    def delete_tag_by_id_and_user_id_and_tag_name(
        self, id: str, user_id: str, tag_name: str
    ) -> bool:
        try:
            with get_db() as db:
                chat = db.get(Chat, id)
                if chat is None:
                    return False
                tags = chat.meta.get("tags", [])
                tag_id = tag_name.replace(" ", "_").lower()

                tags = [tag for tag in tags if tag != tag_id]
                chat.meta = {
                    **chat.meta,
                    "tags": list(set(tags)),
                }
                db.commit()
                return True
        except Exception:
            log.exception("ChatTable.delete_tag_by_id_and_user_id_and_tag_name failed (id=%s, user_id=%s, tag_name=%s)", id, user_id, tag_name)
            return False

    def delete_all_tags_by_id_and_user_id(self, id: str, user_id: str) -> bool:
        try:
            with get_db() as db:
                chat = db.get(Chat, id)
                if chat is None:
                    return False
                chat.meta = {
                    **chat.meta,
                    "tags": [],
                }
                db.commit()

                return True
        except Exception:
            log.exception("ChatTable.delete_all_tags_by_id_and_user_id failed (id=%s, user_id=%s)", id, user_id)
            return False

    def _files_left_by(self, **filters) -> dict[str, set[str]]:
        """Files the chats matching ``filters`` mention, to clean up once they are gone
        (utils/chat_file_cleanup.py decides which nothing else still uses)."""
        try:
            with get_db() as db:
                rows = (
                    db.query(Chat.id, Chat.user_id, Chat.chat, Chat.meta)
                    .filter_by(**filters)
                    .all()
                )
            return chat_file_cleanup.candidates_from_chats(rows)
        except Exception:
            log.exception("ChatTable._files_left_by failed; files stay")
            return {}

    def delete_chat_by_id(self, id: str) -> bool:
        try:
            files = self._files_left_by(id=id)
            # Clean up chat_message table first
            ChatMessages.delete_messages_by_chat_id(id)

            with get_db() as db:
                db.query(Chat).filter_by(id=id).delete()
                db.commit()

                result = True and self.delete_shared_chat_by_chat_id(id)
            chat_file_cleanup.schedule(files)
            return result
        except Exception:
            log.exception("ChatTable.delete_chat_by_id failed (id=%s)", id)
            return False

    def delete_chat_by_id_and_user_id(self, id: str, user_id: str) -> bool:
        try:
            files = self._files_left_by(id=id, user_id=user_id)
            # Clean up chat_message table first
            ChatMessages.delete_messages_by_chat_id(id)

            with get_db() as db:
                db.query(Chat).filter_by(id=id, user_id=user_id).delete()
                db.commit()

                result = True and self.delete_shared_chat_by_chat_id(id)
            chat_file_cleanup.schedule(files)
            return result
        except Exception:
            log.exception("ChatTable.delete_chat_by_id_and_user_id failed (id=%s, user_id=%s)", id, user_id)
            return False

    def delete_chats_by_user_id(self, user_id: str) -> bool:
        try:
            files = self._files_left_by(user_id=user_id)
            # Clean up chat_message table first
            ChatMessages.delete_messages_by_user_id(user_id)

            with get_db() as db:
                self.delete_shared_chats_by_user_id(user_id)

                db.query(Chat).filter_by(user_id=user_id).delete()
                db.commit()

            chat_file_cleanup.schedule(files)
            return True
        except Exception:
            log.exception("ChatTable.delete_chats_by_user_id failed (user_id=%s)", user_id)
            return False

    def delete_chats_by_user_id_and_folder_id(
        self, user_id: str, folder_id: str
    ) -> bool:
        try:
            files = self._files_left_by(user_id=user_id, folder_id=folder_id)
            with get_db() as db:
                # Clean up chat_message table first
                chat_ids = [
                    c.id
                    for c in db.query(Chat.id)
                    .filter_by(user_id=user_id, folder_id=folder_id)
                    .all()
                ]
                if chat_ids:
                    db.query(ChatMessage).filter(
                        ChatMessage.chat_id.in_(chat_ids)
                    ).delete(synchronize_session=False)

                db.query(Chat).filter_by(user_id=user_id, folder_id=folder_id).delete()
                db.commit()

            chat_file_cleanup.schedule(files)
            return True
        except Exception:
            log.exception("ChatTable.delete_chats_by_user_id_and_folder_id failed (user_id=%s, folder_id=%s)", user_id, folder_id)
            return False

    def move_chats_by_user_id_and_folder_id(
        self, user_id: str, folder_id: str, new_folder_id: Optional[str]
    ) -> bool:
        try:
            with get_db() as db:
                db.query(Chat).filter_by(user_id=user_id, folder_id=folder_id).update(
                    {"folder_id": new_folder_id}
                )
                db.commit()
                return True
        except Exception:
            log.exception("ChatTable.move_chats_by_user_id_and_folder_id failed (user_id=%s, folder_id=%s, new_folder_id=%s)", user_id, folder_id, new_folder_id)
            return False

    def delete_shared_chats_by_user_id(self, user_id: str) -> bool:
        try:
            with get_db() as db:
                chats_by_user = db.query(Chat).filter_by(user_id=user_id).all()
                shared_chat_ids = [f"shared-{chat.id}" for chat in chats_by_user]

                db.query(Chat).filter(Chat.user_id.in_(shared_chat_ids)).delete()
                db.commit()

                return True
        except Exception:
            log.exception("ChatTable.delete_shared_chats_by_user_id failed (user_id=%s)", user_id)
            return False


Chats = ChatTable()


####################
# ChatMessage Table Operations
####################


def project_message(chat_id, user_id, message_id, message, now):
    """Build a normalized message without committing; usable inside an import transaction."""
    role = message.get("role") or ""
    content = message.get("content", "")

    # Handle content that might be a list (multimodal format)
    if isinstance(content, list):
        text_parts = []
        for part in content:
            if isinstance(part, dict) and part.get("type") == "text":
                text_parts.append(part.get("text", ""))
            elif isinstance(part, str):
                text_parts.append(part)
        content = "\n".join(text_parts)
    elif not isinstance(content, str):
        content = str(content) if content is not None else ""

    parent_id = message.get("parentId")
    model = message.get("model")

    # Extract usage tokens
    usage = message.get("usage", {}) or {}
    if not isinstance(usage, dict):
        usage = {}
    prompt_tokens = usage.get("prompt_tokens")
    completion_tokens = usage.get("completion_tokens")

    # Collect non-core fields into meta
    meta_keys = {
        "files",
        "sources",
        "code_executions",
        "statusHistory",
        "childrenIds",
        "models",
        "modelName",
        "modelIdx",
        "model_ref",
        "done",
        "stopped",
        "stoppedByUser",
        "error",
        "info",
        "completedAt",
        "userContext",
        "merged",
        "lastSentence",
        "originalContent",
    }
    meta = {
        k: v for k, v in message.items() if k in meta_keys and v is not None
    }

    created_at = message.get("timestamp")
    if not isinstance(created_at, (int, float)):
        created_at = now

    return ChatMessage(
        id=message_id,
        chat_id=chat_id,
        user_id=user_id,
        role=role,
        content=content,
        parent_id=parent_id,
        model=model,
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        meta=meta if meta else None,
        created_at=created_at,
        updated_at=now,
    )


class ChatMessageTable:
    def upsert_message(
        self,
        chat_id: str,
        user_id: str,
        message_id: str,
        message: dict,
    ) -> Optional[ChatMessageModel]:
        """
        Insert or update a message in the chat_message table.
        Called as part of dual-write from ChatTable.upsert_message_to_chat_by_id_and_message_id.
        """
        try:
            now = int(time.time())
            new_msg = project_message(chat_id, user_id, message_id, message, now)
            with get_db() as db:
                existing = db.query(ChatMessage).filter_by(id=message_id).first()
                if existing:
                    if existing.chat_id != chat_id or existing.user_id != user_id:
                        return None
                    existing.content = new_msg.content
                    existing.parent_id = new_msg.parent_id
                    existing.model = new_msg.model
                    existing.prompt_tokens = new_msg.prompt_tokens
                    existing.completion_tokens = new_msg.completion_tokens
                    existing.meta = new_msg.meta or existing.meta
                    existing.updated_at = now
                    db.commit()
                    db.refresh(existing)
                    return ChatMessageModel.model_validate(existing)
                else:
                    db.add(new_msg)
                    db.commit()
                    db.refresh(new_msg)
                    return ChatMessageModel.model_validate(new_msg)
        except Exception as e:
            log.error(f"ChatMessageTable.upsert_message error: {e}")
            return None

    def get_messages_by_chat_id(self, chat_id: str) -> list[ChatMessageModel]:
        with get_db() as db:
            messages = (
                db.query(ChatMessage)
                .filter_by(chat_id=chat_id)
                .order_by(ChatMessage.created_at.asc())
                .all()
            )
            return [ChatMessageModel.model_validate(m) for m in messages]

    def get_messages_by_user_id(
        self, user_id: str, skip: int = 0, limit: int = 100
    ) -> list[ChatMessageModel]:
        with get_db() as db:
            messages = (
                db.query(ChatMessage)
                .filter_by(user_id=user_id)
                .order_by(ChatMessage.created_at.desc())
                .offset(skip)
                .limit(limit)
                .all()
            )
            return [ChatMessageModel.model_validate(m) for m in messages]

    def get_usage_by_model(self, model: str, user_id: Optional[str] = None) -> dict:
        """Get aggregate token usage for analytics."""
        with get_db() as db:
            query = db.query(
                func.count(ChatMessage.id).label("message_count"),
                func.sum(ChatMessage.prompt_tokens).label("total_prompt_tokens"),
                func.sum(ChatMessage.completion_tokens).label(
                    "total_completion_tokens"
                ),
            ).filter(
                ChatMessage.model == model,
                ChatMessage.role == "assistant",
            )
            if user_id:
                query = query.filter(ChatMessage.user_id == user_id)
            result = query.first()
            return {
                "message_count": result.message_count or 0,
                "total_prompt_tokens": result.total_prompt_tokens or 0,
                "total_completion_tokens": result.total_completion_tokens or 0,
            }

    def get_usage_summary(self) -> list[dict]:
        """Get token usage grouped by model for analytics dashboard."""
        with get_db() as db:
            results = (
                db.query(
                    ChatMessage.model,
                    func.count(ChatMessage.id).label("message_count"),
                    func.sum(ChatMessage.prompt_tokens).label("total_prompt_tokens"),
                    func.sum(ChatMessage.completion_tokens).label(
                        "total_completion_tokens"
                    ),
                )
                .filter(
                    ChatMessage.role == "assistant",
                    ChatMessage.model.isnot(None),
                )
                .group_by(ChatMessage.model)
                .all()
            )
            return [
                {
                    "model": r.model,
                    "message_count": r.message_count or 0,
                    "total_prompt_tokens": r.total_prompt_tokens or 0,
                    "total_completion_tokens": r.total_completion_tokens or 0,
                }
                for r in results
            ]

    def delete_messages_by_chat_id(self, chat_id: str) -> bool:
        try:
            with get_db() as db:
                db.query(ChatMessage).filter_by(chat_id=chat_id).delete()
                db.commit()
                return True
        except Exception:
            log.exception("ChatMessageTable.delete_messages_by_chat_id failed (chat_id=%s)", chat_id)
            return False

    def delete_messages_by_user_id(self, user_id: str) -> bool:
        try:
            with get_db() as db:
                db.query(ChatMessage).filter_by(user_id=user_id).delete()
                db.commit()
                return True
        except Exception:
            log.exception("ChatMessageTable.delete_messages_by_user_id failed (user_id=%s)", user_id)
            return False


ChatMessages = ChatMessageTable()


####################
# ChatReaction Operations
####################


# [REACTION_FEATURE] Commented out - reaction feature disabled for now
# class ChatReactionTable:
#     def add_reaction(
#         self, chat_id: str, message_id: str, user_id: str, name: str
#     ) -> Optional[ChatReactionModel]:
#         with get_db() as db:
#             existing = (
#                 db.query(ChatReaction)
#                 .filter_by(chat_id=chat_id, message_id=message_id, user_id=user_id, name=name)
#                 .first()
#             )
#             if existing:
#                 return ChatReactionModel.model_validate(existing)
#
#             reaction = ChatReaction(
#                 id=str(uuid.uuid4()),
#                 user_id=user_id,
#                 chat_id=chat_id,
#                 message_id=message_id,
#                 name=name,
#                 created_at=int(time.time_ns()),
#             )
#             db.add(reaction)
#             db.commit()
#             db.refresh(reaction)
#             return ChatReactionModel.model_validate(reaction)
#
#     def remove_reaction(
#         self, chat_id: str, message_id: str, user_id: str, name: str
#     ) -> bool:
#         with get_db() as db:
#             result = (
#                 db.query(ChatReaction)
#                 .filter_by(chat_id=chat_id, message_id=message_id, user_id=user_id, name=name)
#                 .delete()
#             )
#             db.commit()
#             return result > 0
#
#     def get_reactions_by_chat_and_message(
#         self, chat_id: str, message_id: str
#     ) -> list[ChatReactionSummary]:
#         with get_db() as db:
#             reactions = (
#                 db.query(ChatReaction)
#                 .filter_by(chat_id=chat_id, message_id=message_id)
#                 .all()
#             )
#
#             grouped: dict[str, list[str]] = {}
#             for r in reactions:
#                 if r.name not in grouped:
#                     grouped[r.name] = []
#                 grouped[r.name].append(r.user_id)
#
#             return [
#                 ChatReactionSummary(name=name, user_ids=uids, count=len(uids))
#                 for name, uids in grouped.items()
#             ]
#
#     def delete_reactions_by_chat_id(self, chat_id: str) -> bool:
#         try:
#             with get_db() as db:
#                 db.query(ChatReaction).filter_by(chat_id=chat_id).delete()
#                 db.commit()
#                 return True
#         except Exception:
#             return False
#
#
# ChatReactions = ChatReactionTable()
