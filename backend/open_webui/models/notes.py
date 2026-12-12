import logging
import time
import uuid
from typing import Optional

from open_webui.internal.db import Base, get_db
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import BigInteger, Boolean, Column, String, Text
from sqlalchemy import JSON, Index, func, or_

log = logging.getLogger(__name__)


####################
# Notes DB Schema
####################


class Note(Base):
    __tablename__ = "note"

    id = Column(String, primary_key=True)
    user_id = Column(String)
    title = Column(Text)
    content = Column(Text)
    data = Column(JSON, nullable=True)
    meta = Column(JSON, nullable=True)
    access_control = Column(JSON, nullable=True)
    updated_at = Column(BigInteger)
    created_at = Column(BigInteger)

    __table_args__ = (
        Index("ix_note_user_id", "user_id"),
        Index("ix_note_updated_at", "updated_at"),
    )


class NoteModel(BaseModel):
    id: str
    user_id: str
    title: str
    content: str
    data: Optional[dict] = None
    meta: Optional[dict] = None
    access_control: Optional[dict] = None
    updated_at: int  # epoch seconds
    created_at: int  # epoch seconds

    model_config = ConfigDict(from_attributes=True)


class NoteForm(BaseModel):
    title: str
    content: str = ""
    data: Optional[dict] = None
    meta: Optional[dict] = None
    # An omitted ACL on creation is personal. Explicit null still means readable
    # by all members. Updates use exclude_unset, so editing never changes sharing.
    access_control: Optional[dict] = Field(default_factory=dict)


class NoteUpdateForm(NoteForm):
    # A metadata-only edit (e.g. reordering) must not rewrite the note body.
    title: str = ""
    expected_version: Optional[int] = Field(default=None, ge=0)


class NoteVersionConflict(Exception):
    pass


class NotesTable:
    def insert_new_note(
        self, user_id: str, form_data: NoteForm
    ) -> Optional[NoteModel]:
        with get_db() as db:
            now = int(time.time())
            note = NoteModel(
                id=str(uuid.uuid4()),
                user_id=user_id,
                title=form_data.title,
                content=form_data.content,
                data=form_data.data,
                meta=form_data.meta,
                access_control=form_data.access_control,
                created_at=now,
                updated_at=now,
            )
            result = Note(**note.model_dump())
            db.add(result)
            db.commit()
            db.refresh(result)
            return NoteModel.model_validate(result) if result else None

    def get_note_by_id(self, id: str) -> Optional[NoteModel]:
        with get_db() as db:
            try:
                note = db.get(Note, id)
                return NoteModel.model_validate(note) if note else None
            except Exception:
                log.exception("NotesTable.get_note_by_id failed (id=%s)", id)
                return None

    def get_note_read_scope(self, id: str):
        """Socket room authorization needs the ACL, not any of the note content."""
        with get_db() as db:
            return db.query(Note.user_id, Note.access_control).filter_by(id=id).first()

    def get_notes(self) -> list[NoteModel]:
        with get_db() as db:
            notes = (
                db.query(Note).order_by(Note.updated_at.desc()).all()
            )
            return [NoteModel.model_validate(n) for n in notes]

    def get_notes_preview(self, preview_length: int = 200) -> list[NoteModel]:
        """List notes with content truncated at DB level (avoids loading full content)."""
        with get_db() as db:
            rows = (
                db.query(
                    Note.id, Note.user_id, Note.title,
                    func.substr(Note.content, 1, preview_length).label("content"),
                    Note.meta, Note.access_control,
                    Note.updated_at, Note.created_at,
                )
                .order_by(Note.updated_at.desc())
                .all()
            )
            return [
                NoteModel(
                    id=r.id, user_id=r.user_id, title=r.title,
                    content=r.content or "",
                    data=None, meta=r.meta,
                    access_control=r.access_control,
                    updated_at=r.updated_at, created_at=r.created_at,
                )
                for r in rows
            ]

    def search_previews(self, query, offset, limit, sort, visible):
        """Match the original body in SQL; return short previews only after ACL filtering."""
        sort_by = {
            "name": (func.lower(Note.title),),
            "created": (Note.created_at.desc(),),
            "updated": (func.coalesce(Note.meta["order"].as_integer(), 0).desc(), Note.updated_at.desc()),
        }[sort]
        term = query.strip().lower()
        if not term:
            return [], False
        with get_db() as db:
            rows = db.query(
                Note.id, Note.user_id, Note.title, func.coalesce(func.substr(Note.content, 1, 200), "").label("content"),
                Note.meta, Note.access_control, Note.updated_at, Note.created_at,
            ).filter(or_(
                func.lower(Note.content).contains(term, autoescape=True),
                func.lower(Note.title).contains(term, autoescape=True),
            )).order_by(*sort_by, Note.id).yield_per(128)
            items = []
            for row in rows:
                if not visible(row):
                    continue
                if offset:
                    offset -= 1
                    continue
                if len(items) == limit:
                    return items, True
                items.append(NoteModel.model_validate(row))
            return items, False

    def get_notes_by_user_id(self, user_id: str) -> list[NoteModel]:
        with get_db() as db:
            notes = (
                db.query(Note)
                .filter_by(user_id=user_id)
                .order_by(Note.updated_at.desc())
                .all()
            )
            return [NoteModel.model_validate(note) for note in notes]

    def update_note_by_id(
        self, id: str, form_data: NoteUpdateForm, *, expected_version: int, meta: dict
    ) -> NoteModel:
        fields = form_data.model_dump(include={"title", "content", "data", "access_control"},
                                      exclude_unset=True)
        fields.update(meta=meta, updated_at=int(time.time()))
        # Legacy notes with no version start at zero. Checking the revision in the
        # UPDATE itself also covers writes that race after the router's ACL read.
        revision = func.coalesce(Note.meta["version"].as_integer(), 0)
        with get_db() as db:
            changed = db.query(Note).filter(
                Note.id == id, revision == expected_version
            ).update(fields, synchronize_session=False)
            if changed != 1:
                raise NoteVersionConflict()
            saved = NoteModel.model_validate(db.get(Note, id))
            db.commit()
            return saved

    def delete_note_by_id(self, id: str) -> bool:
        with get_db() as db:
            try:
                note = db.get(Note, id)
                if not note:
                    return False
                db.delete(note)
                db.commit()
                return True
            except Exception:
                log.exception("NotesTable.delete_note_by_id failed (id=%s)", id)
                return False

    def delete_note_by_id_and_user_id(self, id: str, user_id: str) -> bool:
        with get_db() as db:
            try:
                db.query(Note).filter_by(id=id, user_id=user_id).delete()
                db.commit()
                return True
            except Exception:
                log.exception("NotesTable.delete_note_by_id_and_user_id failed (id=%s, user_id=%s)", id, user_id)
                return False

    def delete_notes_by_user_id(self, user_id: str) -> bool:
        with get_db() as db:
            try:
                db.query(Note).filter_by(user_id=user_id).delete()
                db.commit()
                return True
            except Exception:
                log.exception("NotesTable.delete_notes_by_user_id failed (user_id=%s)", user_id)
                return False


Notes = NotesTable()
