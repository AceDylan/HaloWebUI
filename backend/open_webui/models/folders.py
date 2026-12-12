import hashlib
import json
import logging
import time
import uuid
from typing import Optional

from open_webui.internal.db import Base, get_db
from open_webui.models.chats import Chat, ChatMessage, ChatModel, folder_list_visibility
from open_webui.models.bookmarks import MessageBookmark, MessageBookmarkModel
from open_webui.utils import chat_file_cleanup

from open_webui.env import SRC_LOG_LEVELS
from pydantic import BaseModel, ConfigDict
from sqlalchemy import BigInteger, Column, Text, JSON, Boolean, Index, and_, select, text
from open_webui.utils.access_control import get_permissions


log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])


####################
# Folder DB Schema
####################


class Folder(Base):
    __tablename__ = "folder"
    id = Column(Text, primary_key=True)
    parent_id = Column(Text, nullable=True)
    user_id = Column(Text)
    name = Column(Text)
    items = Column(JSON, nullable=True)
    meta = Column(JSON, nullable=True)
    is_expanded = Column(Boolean, default=False)
    system_prompt = Column(Text, nullable=True)
    created_at = Column(BigInteger)
    updated_at = Column(BigInteger)

    __table_args__ = (
        Index("ix_folder_user_id", "user_id"),
        Index("ix_folder_parent_id", "parent_id"),
    )


class FolderModel(BaseModel):
    id: str
    parent_id: Optional[str] = None
    user_id: str
    name: str
    items: Optional[dict] = None
    meta: Optional[dict] = None
    is_expanded: bool = False
    system_prompt: Optional[str] = None
    created_at: int
    updated_at: int

    model_config = ConfigDict(from_attributes=True)


####################
# Forms
####################


class FolderForm(BaseModel):
    name: str
    model_config = ConfigDict(extra="allow")


class FolderScopeChanged(Exception):
    """The server no longer sees the scope the user confirmed."""


class FolderDeletePreview(BaseModel):
    name: str
    subfolders: int
    chats: int
    nested_chats: int
    visible: int
    hidden: int
    archived: int
    pinned: int
    revision: str


def _scope_transaction(db, *, write=False):
    # pysqlite's default SELECT does not begin a transaction. Keep the scope stable
    # across preview/selection and mutation; reserve a writer only for actual deletes.
    dialect = db.get_bind().dialect.name
    if dialect == "sqlite":
        db.execute(text("BEGIN IMMEDIATE" if write else "BEGIN"))
    elif dialect == "postgresql":
        db.connection(execution_options={"isolation_level": "REPEATABLE READ"})


def _owned_subtree(folder_id, user_id):
    # UNION (not ALL) terminates even with legacy cyclic parent links. Stop at
    # ownership boundaries; never follow another person's folder through the tree.
    tree = select(Folder.id).where(Folder.id == folder_id, Folder.user_id == user_id).cte(recursive=True)
    tree = tree.union(select(Folder.id).join(tree, Folder.parent_id == tree.c.id).where(Folder.user_id == user_id))
    return select(tree.c.id)


def _preview(db, folder_id, user_id, subtree):
    # Empty folders count; read IDs/light metadata only, never entire histories.
    rows = db.query(
        Folder.id, Folder.parent_id, Folder.name, Chat.id, Chat.updated_at,
        Chat.archived, Chat.pinned, folder_list_visibility(),
    ).outerjoin(Chat, and_(Chat.folder_id == Folder.id, Chat.user_id == user_id)).filter(
        Folder.id.in_(subtree), Folder.user_id == user_id,
    ).order_by(Folder.id, Chat.id)
    name = None
    previous_folder = None
    folder_count = total = nested = visible = archived = pinned = 0
    digest = hashlib.sha256()
    for fid, parent, fname, cid, updated, is_archived, is_pinned, is_visible in rows.yield_per(500):
        if fid != previous_folder:
            previous_folder = fid
            folder_count += 1
            digest.update(json.dumps(["folder", fid, parent, fname]).encode())
        if fid == folder_id:
            name = fname
        if cid is not None:
            total += 1
            nested += int(fid != folder_id)
            visible += int(bool(is_visible))
            archived += int(bool(is_archived))
            pinned += int(bool(is_pinned))
            digest.update(json.dumps(["chat", cid, updated, is_archived, is_pinned, is_visible]).encode())
    if name is None:
        return None
    return FolderDeletePreview(
        name=name, subfolders=folder_count - 1, chats=total, nested_chats=nested,
        visible=visible, hidden=total - visible, archived=archived, pinned=pinned,
        revision=digest.hexdigest(),
    )


def _match_preview(preview, expected):
    if expected is not None and preview.revision != expected:
        raise FolderScopeChanged()


class FolderTable:
    def insert_new_folder(
        self,
        user_id: str,
        name: str,
        parent_id: Optional[str] = None,
        meta: Optional[dict] = None,
    ) -> Optional[FolderModel]:
        with get_db() as db:
            id = str(uuid.uuid4())
            folder = FolderModel(
                **{
                    "id": id,
                    "user_id": user_id,
                    "name": name,
                    "parent_id": parent_id,
                    "meta": meta if isinstance(meta, dict) else None,
                    "created_at": int(time.time()),
                    "updated_at": int(time.time()),
                }
            )
            try:
                result = Folder(**folder.model_dump())
                db.add(result)
                db.commit()
                db.refresh(result)
                if result:
                    return FolderModel.model_validate(result)
                else:
                    return None
            except Exception as e:
                log.exception(f"Error inserting a new folder: {e}")
                return None

    def get_folder_by_id_and_user_id(
        self, id: str, user_id: str
    ) -> Optional[FolderModel]:
        try:
            with get_db() as db:
                folder = db.query(Folder).filter_by(id=id, user_id=user_id).first()

                if not folder:
                    return None

                return FolderModel.model_validate(folder)
        except Exception:
            log.exception("FolderTable.get_folder_by_id_and_user_id failed (id=%s, user_id=%s)", id, user_id)
            return None

    def get_children_folders_by_id_and_user_id(
        self, id: str, user_id: str
    ) -> Optional[FolderModel]:
        try:
            with get_db() as db:
                folders = []

                def get_children(folder):
                    children = self.get_folders_by_parent_id_and_user_id(
                        folder.id, user_id
                    )
                    for child in children:
                        get_children(child)
                        folders.append(child)

                folder = db.query(Folder).filter_by(id=id, user_id=user_id).first()
                if not folder:
                    return None

                get_children(folder)
                return folders
        except Exception:
            log.exception("FolderTable.get_children_folders_by_id_and_user_id failed (id=%s, user_id=%s)", id, user_id)
            return None

    def get_folders_by_user_id(self, user_id: str) -> list[FolderModel]:
        with get_db() as db:
            return [
                FolderModel.model_validate(folder)
                for folder in db.query(Folder).filter_by(user_id=user_id).all()
            ]

    def get_folder_by_parent_id_and_user_id_and_name(
        self, parent_id: Optional[str], user_id: str, name: str
    ) -> Optional[FolderModel]:
        try:
            with get_db() as db:
                # Check if folder exists
                folder = (
                    db.query(Folder)
                    .filter_by(parent_id=parent_id, user_id=user_id)
                    .filter(Folder.name.ilike(name))
                    .first()
                )

                if not folder:
                    return None

                return FolderModel.model_validate(folder)
        except Exception as e:
            log.error(f"get_folder_by_parent_id_and_user_id_and_name: {e}")
            return None

    def get_folders_by_parent_id_and_user_id(
        self, parent_id: Optional[str], user_id: str
    ) -> list[FolderModel]:
        with get_db() as db:
            return [
                FolderModel.model_validate(folder)
                for folder in db.query(Folder)
                .filter_by(parent_id=parent_id, user_id=user_id)
                .all()
            ]

    def update_folder_parent_id_by_id_and_user_id(
        self,
        id: str,
        user_id: str,
        parent_id: str,
    ) -> Optional[FolderModel]:
        try:
            with get_db() as db:
                folder = db.query(Folder).filter_by(id=id, user_id=user_id).first()

                if not folder:
                    return None

                folder.parent_id = parent_id
                folder.updated_at = int(time.time())

                db.commit()

                return FolderModel.model_validate(folder)
        except Exception as e:
            log.error(f"update_folder: {e}")
            return

    def update_folder_name_by_id_and_user_id(
        self, id: str, user_id: str, name: str
    ) -> Optional[FolderModel]:
        try:
            with get_db() as db:
                folder = db.query(Folder).filter_by(id=id, user_id=user_id).first()

                if not folder:
                    return None

                existing_folder = (
                    db.query(Folder)
                    .filter_by(name=name, parent_id=folder.parent_id, user_id=user_id)
                    .first()
                )

                if existing_folder:
                    return None

                folder.name = name
                folder.updated_at = int(time.time())

                db.commit()

                return FolderModel.model_validate(folder)
        except Exception as e:
            log.error(f"update_folder: {e}")
            return

    def update_folder_is_expanded_by_id_and_user_id(
        self, id: str, user_id: str, is_expanded: bool
    ) -> Optional[FolderModel]:
        try:
            with get_db() as db:
                folder = db.query(Folder).filter_by(id=id, user_id=user_id).first()

                if not folder:
                    return None

                folder.is_expanded = is_expanded
                folder.updated_at = int(time.time())

                db.commit()

                return FolderModel.model_validate(folder)
        except Exception as e:
            log.error(f"update_folder: {e}")
            return

    def update_folder_icon_by_id_and_user_id(
        self, id: str, user_id: str, icon: Optional[str]
    ) -> Optional[FolderModel]:
        try:
            with get_db() as db:
                folder = db.query(Folder).filter_by(id=id, user_id=user_id).first()

                if not folder:
                    return None

                meta = folder.meta or {}
                if icon:
                    meta["icon"] = icon
                else:
                    meta.pop("icon", None)
                folder.meta = meta
                folder.updated_at = int(time.time())

                db.commit()

                return FolderModel.model_validate(folder)
        except Exception as e:
            log.error(f"update_folder_icon: {e}")
            return

    def update_folder_system_prompt_by_id_and_user_id(
        self, id: str, user_id: str, system_prompt: Optional[str]
    ) -> Optional[FolderModel]:
        try:
            with get_db() as db:
                folder = db.query(Folder).filter_by(id=id, user_id=user_id).first()

                if not folder:
                    return None

                folder.system_prompt = system_prompt
                folder.updated_at = int(time.time())

                db.commit()

                return FolderModel.model_validate(folder)
        except Exception as e:
            log.error(f"update_folder_system_prompt: {e}")
            return

    def update_folder_project_by_id_and_user_id(
        self, id: str, user_id: str, project: Optional[dict]
    ) -> Optional[FolderModel]:
        """Store the folder's project settings in ``meta.project`` (utils/folder_instructions.py)."""
        try:
            with get_db() as db:
                folder = db.query(Folder).filter_by(id=id, user_id=user_id).first()

                if not folder:
                    return None

                # A new dict: SQLAlchemy does not see in-place changes to a JSON column.
                meta = dict(folder.meta or {})
                if project:
                    meta["project"] = project
                else:
                    meta.pop("project", None)
                folder.meta = meta
                folder.updated_at = int(time.time())

                db.commit()

                return FolderModel.model_validate(folder)
        except Exception as e:
            log.error(f"update_folder_project: {e}")
            return

    def get_delete_preview(self, id: str, user_id: str) -> Optional[FolderDeletePreview]:
        with get_db() as db:
            _scope_transaction(db)
            return _preview(db, id, user_id, _owned_subtree(id, user_id))

    def export_subtree_chats(self, id: str, user_id: str, expected_revision=None):
        from open_webui.utils.chat_backup import encode_native_backup

        with get_db() as db:
            _scope_transaction(db)
            tree = _owned_subtree(id, user_id)
            preview = _preview(db, id, user_id, tree)
            if preview is None:
                return None
            _match_preview(preview, expected_revision)
            chats = db.query(Chat).filter(Chat.user_id == user_id, Chat.folder_id.in_(tree))
            owned_chat_ids = select(Chat.id).where(Chat.user_id == user_id, Chat.folder_id.in_(tree))
            marks = db.query(MessageBookmark).filter(
                MessageBookmark.user_id == user_id, MessageBookmark.chat_id.in_(owned_chat_ids)
            ).order_by(MessageBookmark.created_at, MessageBookmark.id)
            backup = encode_native_backup(
                user_id,
                [ChatModel.model_validate(c) for c in chats.order_by(Chat.updated_at.desc(), Chat.id)],
                [MessageBookmarkModel.model_validate(b) for b in marks],
            )
            # A project is a subset; the importer must never offer account-wide replace for it.
            return {**backup, "scope": "folder"}

    def delete_folder_by_id_and_user_id(
        self, id: str, user_id: str, delete_chats=True, expected_revision=None
    ) -> bool:
        with get_db() as db:
            _scope_transaction(db, write=True)
            tree = _owned_subtree(id, user_id)
            preview = _preview(db, id, user_id, tree)
            if preview is None:
                return False
            _match_preview(preview, expected_revision)
            files = {}
            if delete_chats:
                owned = (Chat.user_id == user_id, Chat.folder_id.in_(tree))
                files = chat_file_cleanup.candidates_from_chats(
                    db.query(Chat.id, Chat.user_id, Chat.chat, Chat.meta).filter(*owned).all()
                )
                chat_ids = select(Chat.id).where(*owned)
                db.query(ChatMessage).filter(ChatMessage.chat_id.in_(chat_ids)).delete(synchronize_session=False)
                db.query(MessageBookmark).filter(
                    MessageBookmark.user_id == user_id, MessageBookmark.chat_id.in_(chat_ids)
                ).delete(synchronize_session=False)
                db.query(Chat).filter(*owned).delete(synchronize_session=False)
            db.query(Folder).filter(Folder.user_id == user_id, Folder.id.in_(tree)).delete(synchronize_session=False)
            db.commit()
        chat_file_cleanup.schedule(files)
        return True

    def delete_folders_by_user_id(self, user_id: str) -> bool:
        try:
            with get_db() as db:
                db.query(Folder).filter_by(user_id=user_id).delete()
                db.commit()
                return True
        except Exception as e:
            log.error(f"delete_folders_by_user_id: {e}")
            return False


Folders = FolderTable()
