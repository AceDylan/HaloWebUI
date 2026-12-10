"""Portable chat backup v1. Never treat a file-supplied ID as database authority."""
from collections import defaultdict
from copy import deepcopy
import hashlib
import hmac
import json
import time
import uuid

from pydantic import BaseModel, Field

FORMAT = "halowebui.chat-backup"


class ActiveChats(ValueError):
    pass


class KeptReply(BaseModel):
    message_id: str = Field(min_length=1)
    created_at: int = Field(ge=0, le=253402300799)
    excerpt: str | None = None


class RestoreDetails(BaseModel):
    source_id: str
    proof: str = ""
    created_at: int = Field(ge=0, le=253402300799)
    updated_at: int = Field(ge=0, le=253402300799)
    archived: bool = False
    bookmarks: list[KeptReply] = Field(default_factory=list)


def _proof(owner, source_id):
    from open_webui.env import WEBUI_SECRET_KEY
    data = json.dumps([FORMAT, 1, owner, source_id], separators=(",", ":")).encode()
    return hmac.new(WEBUI_SECRET_KEY.encode(), data, hashlib.sha256).hexdigest()


def encode_native_backup(user_id, chats, bookmark_rows):
    """Shared by settings and project-folder exports. No share codes or user credentials."""
    marks = defaultdict(list)
    for mark in bookmark_rows:
        if mark.user_id == user_id:
            marks[mark.chat_id].append(mark)
    entries = []
    for row in chats:
        if row.user_id != user_id:
            continue
        payload = {**(row.chat or {}), "title": row.title}
        history = payload.get("history")
        messages = history.get("messages") or {} if isinstance(history, dict) else {}
        entries.append({
            "chat": payload, "meta": row.meta or {}, "pinned": bool(row.pinned),
            "folder_id": row.folder_id, "assistant_id": row.assistant_id,
            "restore": {
                "source_id": row.id, "proof": _proof(user_id, row.id),
                "created_at": row.created_at, "updated_at": row.updated_at, "archived": bool(row.archived),
                "bookmarks": [
                    {"message_id": m.message_id, "created_at": m.created_at, "excerpt": m.excerpt}
                    for m in marks[row.id] if m.message_id in messages
                ],
            },
        })
    return {"format": FORMAT, "version": 1, "chats": entries}


def _are_messages(rows):
    """Real conversations can hold a leftover reply stub that never got a role (a run that ended
    after its message was replaced). One of those must not cost the whole conversation."""
    return all(isinstance(m, dict) for m in rows) and any(isinstance(m.get("role"), str) for m in rows)


def valid_chat(chat):
    if not isinstance(chat, dict):
        return False
    history = chat.get("history")
    if isinstance(history, dict) and isinstance(history.get("messages"), dict):
        # An intentionally empty native conversation carries an explicit history container.
        rows = list(history["messages"].values())
        return not rows or _are_messages(rows)
    messages = chat.get("messages")
    return isinstance(messages, list) and _are_messages(messages)


def _scoped_history(chat, keep_ids, used, occupied, source_id):
    """Copied conversations cannot share global message projection IDs with their source."""
    history = chat.get("history")
    if not isinstance(history, dict) or not isinstance(history.get("messages"), dict):
        return {}
    messages = history["messages"]
    ids = {
        old: old if keep_ids and old not in used and occupied.get(old, source_id) == source_id
        else str(uuid.uuid4()) for old in messages
    }
    used.update(ids.values())
    if any(old != new for old, new in ids.items()):
        history["currentId"] = ids.get(history.get("currentId"))
        history["messages"] = {ids[old]: {**m, "id": ids[old], "parentId": ids.get(m.get("parentId")),
                                         "childrenIds": [ids[c] for c in (m.get("childrenIds") or []) if c in ids]}
                               for old, m in messages.items()}
        threads = chat.get("selectionThreads")
        if isinstance(threads, dict) and isinstance(threads.get("items"), list):
            threads["items"] = [{**t, "sourceMessageId": ids[t["sourceMessageId"]]} for t in threads["items"]
                                if isinstance(t, dict) and t.get("sourceMessageId") in ids]
    return ids


def apply_import(user_id, items, *, replace):
    """Validate and prepare first; then commit chats, bookmarks and tags in one transaction."""
    from open_webui.internal.db import get_db
    from open_webui.models.bookmarks import MessageBookmark
    from open_webui.models.chats import Chat, ChatMessage, Chats, project_message
    from open_webui.models.folders import Folder
    from open_webui.models.tags import Tag

    if not items or any(not valid_chat(item.chat) for item in items):
        raise ValueError("文件中没有可还原的对话，或包含无效条目。")
    now = int(time.time())
    with get_db() as db:
        owned = {c.id for c in db.query(Chat.id).filter_by(user_id=user_id)} if replace else set()
        if replace:
            from open_webui.tasks import list_task_ids_by_chat_id
            if any(list_task_ids_by_chat_id(cid) for cid in owned):
                raise ActiveChats("还有回复或任务正在运行；请等任务结束再还原。")
        requested_folders = {item.folder_id for item in items if item.folder_id}
        folders = {f.id for f in db.query(Folder.id).filter_by(user_id=user_id)
                   if f.id in requested_folders} if requested_folders else set()
        rows, marks, tags, reused = [], [], {}, set()
        projections = []
        # Older copies may share raw message IDs. Preserve identity where it really belongs;
        # re-key just the other copy (including its bookmark), not a foreign index row.
        used_messages, occupied = set(), {}
        if replace:
            candidate_ids = list({mid for item in items
                                  for mid in ((item.chat.get("history") or {}).get("messages") or {})})
            for start in range(0, len(candidate_ids), 400):
                occupied.update(db.query(ChatMessage.id, ChatMessage.chat_id)
                                .filter(ChatMessage.id.in_(candidate_ids[start:start + 400])).all())

        for offset, item in enumerate(items):
            r = item.restore
            proven = bool(r and hmac.compare_digest(_proof(user_id, r.source_id), r.proof))
            # Reuse only IDs still owned by this user, and only on explicit replace.
            # On another account/instance, or after deletion, allocate new scoped identities.
            same = replace and proven and r.source_id in owned
            if same and r.source_id in reused:
                raise ValueError("备份中存在重复的对话 ID。")
            if same:
                reused.add(r.source_id)
            payload = deepcopy(item.chat)
            ids = _scoped_history(payload, same, used_messages, occupied, r.source_id if same else None)
            row = Chats._build_chat_row(
                user_id=user_id, chat_payload=payload, meta=item.meta, pinned=item.pinned,
                folder_id=item.folder_id if item.folder_id in folders else None,
                assistant_id=item.assistant_id if proven else None,
                now=r.updated_at if r else now + offset,
            )
            if same:
                row.id = r.source_id
            if r:
                row.created_at, row.updated_at, row.archived = r.created_at, r.updated_at, r.archived
                seen = set()
                for book in r.bookmarks:
                    new_id = ids.get(book.message_id)
                    if not new_id or new_id in seen:
                        raise ValueError("备份中的收藏缺少对应消息或包含重复记录。")
                    seen.add(new_id)
                    msg = row.chat["history"]["messages"][new_id]
                    marks.append(MessageBookmark(id=str(uuid.uuid4()), user_id=user_id, chat_id=row.id,
                                                 message_id=new_id, role=msg.get("role") or "", created_at=book.created_at,
                                                 excerpt=(book.excerpt or "")[:281]))
            for tag in (item.meta or {}).get("tags", []):
                if not isinstance(tag, str):
                    raise ValueError("对话标签格式不正确。")
                key = tag.replace(" ", "_").lower()
                if key and key != "none":
                    tags[key] = " ".join(word.capitalize() for word in key.split("_"))
            for message_id, m in ((row.chat.get("history") or {}).get("messages") or {}).items():
                projections.append((row.id, message_id, m))
            rows.append(row)
        # Query results and all dependent writes belong to this transaction, including cleanup.
        if replace:
            db.query(MessageBookmark).filter_by(user_id=user_id).delete(synchronize_session=False)
            db.query(ChatMessage).filter_by(user_id=user_id).delete(synchronize_session=False)
            # A tag still in use keeps its row: its name is not recoverable from the id ("API" → "Api").
            db.query(Tag).filter(Tag.user_id == user_id, Tag.id.notin_(list(tags))).delete(synchronize_session=False)
            sorted_owned = sorted(owned)
            for start in range(0, len(owned), 400):
                shared_owners = [f"shared-{cid}" for cid in sorted_owned[start:start + 400]]
                db.query(Chat).filter(Chat.user_id.in_(shared_owners)).delete(synchronize_session=False)
            db.query(Chat).filter_by(user_id=user_id).delete(synchronize_session=False)
        existing_tags = {t.id for t in db.query(Tag.id).filter_by(user_id=user_id)} if tags else set()
        db.add_all(rows + marks + [Tag(id=k, name=v, user_id=user_id) for k, v in tags.items() if k not in existing_tags])
        # A collision rolls the whole restore back; never overwrite another chat's message.
        db.add_all([project_message(chat_id, user_id, mid, msg, now)
                    for chat_id, mid, msg in projections])
        db.commit()
        return len(rows)
