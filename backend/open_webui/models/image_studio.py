"""Server-side storage for the workspace image studio.

Prompt templates, the gallery and the generation history used to live only in
the browser's localStorage. Each row here is one of those items, owned by a
single user. ``data`` keeps the exact item shape the frontend already uses, so
existing browser data can be uploaded as-is and the UI keeps working unchanged.
"""

import json
import logging
import math
import time
from typing import Literal, Optional

from open_webui.internal.db import Base, get_db
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import (
    JSON, BigInteger, Column, Index, Integer, String, Text, and_, cast, func, literal, or_
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError

log = logging.getLogger(__name__)

# "video": the video library (utils/video_library.py), which shares this table and its paging.
# "asset_card": reusable character / style / scene reference cards shared across image & video studios.
ImageStudioKind = Literal["template", "gallery", "history", "video", "asset_card"]
IMAGE_STUDIO_KINDS: tuple[str, ...] = ("template", "gallery", "history", "video", "asset_card")

# Newest history rows kept per user; older ones are trimmed on write.
IMAGE_STUDIO_HISTORY_LIMIT = 200
IMAGE_STUDIO_MAX_ITEMS_PER_REQUEST = 500
IMAGE_STUDIO_MAX_ITEM_BYTES = 64 * 1024
IMAGE_STUDIO_ID_MAX_CHARS = 128


####################
# Image studio DB schema
####################


class ImageStudioItem(Base):
    __tablename__ = "image_studio_item"

    # Ids are generated client-side (and may travel between users through
    # template export files), so the primary key is (id, user_id).
    id = Column(String, primary_key=True)
    user_id = Column(String, primary_key=True)
    kind = Column(String, nullable=False)
    data = Column(JSON, nullable=False)
    created_at = Column(BigInteger, nullable=False)  # epoch seconds
    updated_at = Column(BigInteger, nullable=False)  # epoch seconds

    __table_args__ = (
        Index(
            "ix_image_studio_item_user_kind_created",
            "user_id",
            "kind",
            "created_at",
        ),
    )


class ImageStudioArchiveReceipt(Base):
    # Kept until account deletion. No prompts/URLs: just enough to distinguish
    # "already filed, later deleted/trimmed" from "never filed".
    __tablename__ = "image_studio_archive_receipt"
    user_id = Column(String, primary_key=True)
    run_id = Column(String, primary_key=True)
    gallery_count = Column(Integer, nullable=False)


def archive_ids(run_id: str, count: int) -> list[str]:
    return [f"gallery_workbench_{run_id}_{i}" for i in range(count)] + [f"history_workbench_{run_id}"]


class ImageStudioItemModel(BaseModel):
    id: str
    user_id: str
    kind: ImageStudioKind
    data: dict
    created_at: int
    updated_at: int

    model_config = ConfigDict(from_attributes=True)


class ImageStudioItemForm(BaseModel):
    id: str = Field(min_length=1, max_length=IMAGE_STUDIO_ID_MAX_CHARS)
    kind: ImageStudioKind
    data: dict


class ImageStudioMigration(Base):
    """Marks that an account may no longer receive automatic uploads of
    browser-local (legacy localStorage) image studio data.

    Browsers keep their own "already migrated" marker, but a browser that never
    wrote one (another device, cleared site data, an old injected copy) would
    otherwise re-upload whatever it still holds, including items the user has
    since deleted on the server. The row's existence is the gate; ``source``
    records why it was closed.
    """

    __tablename__ = "image_studio_migration"

    user_id = Column(String, primary_key=True)
    # "legacy-upload": a browser's local data was accepted (once per account).
    # "existing-data": the account already held server items, nothing uploaded.
    # "curated": the user deleted or cleared server items.
    source = Column(String, nullable=False)
    uploaded = Column(Integer, nullable=False, default=0)
    migrated_at = Column(BigInteger, nullable=False)  # epoch seconds


class ImageStudioMigrationModel(BaseModel):
    user_id: str
    source: str
    uploaded: int
    migrated_at: int

    model_config = ConfigDict(from_attributes=True)


def _like_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _matches(data: dict, needle: str) -> bool:
    """The gallery's search: the title, prompt, model, file name or a tag contains ``needle``
    (lower case)."""
    tags = data.get("tags") if isinstance(data.get("tags"), list) else []
    fields = [data.get("title"), data.get("prompt"), data.get("model"), data.get("name"), *tags]
    return any(needle in str(value or "").lower() for value in fields)


# Where a gallery picture was made, for the gallery's 来源 filter (Images.svelte galleryOrigin).
GALLERY_ORIGINS = ("workbench", "chat", "hermes", "team")


def gallery_origin(data: dict) -> str:
    """Hermes's pictures say so (utils/hermes_image_gallery.py); a team result's picture has
    ``teamId``, a chat's ``chatId`` (utils/image_studio_record.py); the rest are the studio's."""
    if str(data.get("source") or "").strip().lower() == "hermes":
        return "hermes"
    if str(data.get("teamId") or "").strip():
        return "team"
    if str(data.get("chatId") or "").strip():
        return "chat"
    return "workbench"


def image_studio_item_size(data: dict) -> int:
    return len(json.dumps(data, ensure_ascii=False).encode("utf-8"))


def _created_at_from_data(data: dict, now: int) -> int:
    """Use the item's own createdAt (ms or s) so migrated items keep their order."""
    raw = data.get("createdAt", data.get("created_at"))
    if isinstance(raw, bool):
        return now
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return now
    if not math.isfinite(value) or value <= 0:
        return now
    if value > 1e11:  # milliseconds
        value = value / 1000
    return int(value)


def _dedupe_forms(forms: list[ImageStudioItemForm]) -> list[ImageStudioItemForm]:
    """Last occurrence of an id wins inside one request."""
    deduped: dict[str, ImageStudioItemForm] = {}
    for form in forms:
        deduped[form.id] = form
    return list(deduped.values())


def _upsert_rows(
    db, user_id: str, forms: list[ImageStudioItemForm], now: int
) -> list[ImageStudioItem]:
    """Adds or updates the caller's rows inside ``db`` without committing."""
    rows: list[ImageStudioItem] = []
    for form in forms:
        item = db.get(ImageStudioItem, {"id": form.id, "user_id": user_id})
        if item:
            item.kind = form.kind
            item.data = form.data
            item.updated_at = now
        else:
            item = ImageStudioItem(
                id=form.id,
                user_id=user_id,
                kind=form.kind,
                data=form.data,
                created_at=_created_at_from_data(form.data, now),
                updated_at=now,
            )
            db.add(item)
        rows.append(item)
    return rows


def _trim_rows(db, user_id: str, kind: str, keep: int) -> list[str]:
    query = db.query(ImageStudioItem).filter_by(user_id=user_id, kind=kind)
    stale = query.with_entities(ImageStudioItem.id).order_by(
        ImageStudioItem.created_at.desc(), ImageStudioItem.id.desc()
    ).offset(max(0, int(keep))).all()
    ids = [row.id for row in stale]
    if ids:
        query.filter(ImageStudioItem.id.in_(ids)).delete(synchronize_session=False)
    return ids


def _patch_data_field(db, key: str, value: str | bool | dict):
    """Merge one studio-owned field into the current row inside UPDATE, never a stale copy."""
    if db.get_bind().dialect.name == "postgresql":
        return cast(ImageStudioItem.data, JSONB).op("||")(literal({key: value}, type_=JSONB))
    return func.json_set(
        ImageStudioItem.data, f"$.{key}", func.json(json.dumps(value, ensure_ascii=False))
    )


class ImageStudioItemsTable:
    def get_items_by_user_id(
        self,
        user_id: str,
        kind: Optional[str] = None,
        limit: Optional[int] = None,
    ) -> list[ImageStudioItemModel]:
        with get_db() as db:
            query = db.query(ImageStudioItem).filter_by(user_id=user_id)
            if kind:
                query = query.filter_by(kind=kind)
            query = query.order_by(
                ImageStudioItem.created_at.desc(), ImageStudioItem.id.desc()
            )
            if limit:
                query = query.limit(limit)
            return [ImageStudioItemModel.model_validate(item) for item in query.all()]

    def get_task_videos(self, user_id: str, chat_ids: list[str]) -> list[ImageStudioItemModel]:
        """All filed versions for these tasks, independent of the age of the library entry."""
        if not chat_ids:
            return []
        with get_db() as db:
            rows = (db.query(ImageStudioItem).filter_by(user_id=user_id, kind="video")
                    .filter(ImageStudioItem.data["chatId"].as_string().in_(chat_ids))
                    .order_by(ImageStudioItem.created_at, ImageStudioItem.id).all())
            return [ImageStudioItemModel.model_validate(row) for row in rows]

    def get_item(
        self, user_id: str, id: str, kind: Optional[str] = None
    ) -> Optional[ImageStudioItemModel]:
        with get_db() as db:
            item = db.get(ImageStudioItem, {"id": id, "user_id": user_id})
            if item is None or (kind and item.kind != kind):
                return None
            return ImageStudioItemModel.model_validate(item)

    def page_items(
        self,
        user_id: str,
        kind: str,
        *,
        limit: int = 60,
        before: Optional[tuple[int, str]] = None,
        query: Optional[str] = None,
        favorites: bool = False,
        origin: Optional[str] = None,
        album: Optional[str] = None,
    ) -> tuple[list[ImageStudioItemModel], bool]:
        """One page of the user's gallery / history, newest first (``created_at``, then id),
        after ``before`` (the last item of the page before); ``query`` matches the prompt, the
        model or a tag, ``favorites`` keeps the starred pictures only, ``origin`` the pictures
        made there (see gallery_origin), ``album`` those of one theme (utils/image_albums.py).
        Returns (items, whether more follow). The database narrows by text first; the exact
        match is checked here."""
        from open_webui.utils.image_albums import album_of

        origin = origin if origin in GALLERY_ORIGINS else None
        limit = max(1, min(int(limit), IMAGE_STUDIO_MAX_ITEMS_PER_REQUEST))
        needle = (query or "").strip().lower()[:200]
        batch = max(limit + 1, 100)
        out: list[ImageStudioItemModel] = []
        cursor = before
        while True:
            with get_db() as db:
                q = db.query(ImageStudioItem).filter_by(user_id=user_id, kind=kind)
                data_text = cast(ImageStudioItem.data, Text)
                if needle:
                    # the JSON column keeps non-ASCII as \uXXXX escapes: match both spellings
                    forms = {needle, json.dumps(needle)[1:-1]}
                    q = q.filter(or_(*(data_text.ilike(f"%{_like_escape(f)}%", escape="\\") for f in forms)))
                if favorites:
                    q = q.filter(data_text.like('%"favorite"%'))
                if cursor is not None:
                    at, last_id = cursor
                    q = q.filter(
                        or_(
                            ImageStudioItem.created_at < at,
                            and_(ImageStudioItem.created_at == at, ImageStudioItem.id < last_id),
                        )
                    )
                rows = (
                    q.order_by(ImageStudioItem.created_at.desc(), ImageStudioItem.id.desc())
                    .limit(batch)
                    .all()
                )
                models = [ImageStudioItemModel.model_validate(row) for row in rows]
            for item in models:
                if favorites and item.data.get("favorite") is not True:
                    continue
                if needle and not _matches(item.data, needle):
                    continue
                if origin and gallery_origin(item.data) != origin:
                    continue
                if album and album_of(item.data) != album:
                    continue
                out.append(item)
                if len(out) > limit:
                    return out[:limit], True
            if len(rows) < batch:
                return out, False
            cursor = (models[-1].created_at, models[-1].id)

    def upsert_items(
        self, user_id: str, forms: list[ImageStudioItemForm]
    ) -> list[ImageStudioItemModel]:
        forms = _dedupe_forms(forms)
        if not forms:
            return []

        now = int(time.time())
        with get_db() as db:
            rows = _upsert_rows(db, user_id, forms, now)
            db.commit()
            for item in rows:
                db.refresh(item)
            return [ImageStudioItemModel.model_validate(item) for item in rows]

    def file_generation(self, user_id: str, run_id: str, forms: list[ImageStudioItemForm]):
        """Claim the completed run and insert its original rows in one transaction.
        A second tab (including one on another worker) can only read surviving rows."""
        now = int(time.time())
        with get_db() as db:
            key = {"user_id": user_id, "run_id": run_id}
            receipt = ImageStudioArchiveReceipt(**key, gallery_count=len(forms) - 1)
            db.add(receipt)
            try:
                db.flush()  # unique user/run decides the winner BEFORE any gallery write
                created = True
            except IntegrityError:
                db.rollback()
                receipt = db.get(ImageStudioArchiveReceipt, key)
                if receipt is None:
                    raise
                created = False

            ids = archive_ids(run_id, receipt.gallery_count)
            if created:
                for form in forms:
                    db.add(ImageStudioItem(
                        id=form.id, user_id=user_id, kind=form.kind, data=form.data,
                        created_at=_created_at_from_data(form.data, now), updated_at=now,
                    ))
                db.flush()
                _trim_rows(db, user_id, "history", IMAGE_STUDIO_HISTORY_LIMIT)
            rows = db.query(ImageStudioItem).filter(
                ImageStudioItem.user_id == user_id, ImageStudioItem.id.in_(ids)
            ).all()
            found = {row.id: ImageStudioItemModel.model_validate(row) for row in rows}
            if created:
                db.commit()
            return {"created": created, "items": [found[item_id] for item_id in ids if item_id in found]}

    def set_gallery_favorite(self, user_id: str, item_id: str, favorite: bool) -> bool:
        with get_db() as db:
            query = db.query(ImageStudioItem).filter_by(user_id=user_id, id=item_id, kind="gallery")
            count = query.update(
                {
                    ImageStudioItem.data: _patch_data_field(db, "favorite", favorite),
                    ImageStudioItem.updated_at: int(time.time()),
                },
                synchronize_session=False,
            )
            db.commit()
            return count == 1

    def set_compare_picks(self, user_id: str, picks: dict[str, dict]) -> int:
        """Keep on each picture of a 对比 how it did when picked blind (utils/image_albums.py taste);
        its place in the row, written when it was filed, stays."""
        with get_db() as db:
            count = 0
            rows = (
                db.query(ImageStudioItem.id, ImageStudioItem.data)
                .filter(ImageStudioItem.user_id == user_id, ImageStudioItem.kind == "gallery", ImageStudioItem.id.in_(picks))
                .all()
            )
            filed = {row.id: (row.data or {}).get("compare") for row in rows}
            for item_id, pick in picks.items():
                was = filed.get(item_id)
                if isinstance(was, dict) and was.get("row") == pick["row"]:
                    pick = {**was, **pick}
                count += (
                    db.query(ImageStudioItem)
                    .filter_by(user_id=user_id, id=item_id, kind="gallery")
                    .update({ImageStudioItem.data: _patch_data_field(db, "compare", pick)}, synchronize_session=False)
                )
            db.commit()
            return count

    def set_video_notes(self, user_id: str, item_id: str, notes: dict) -> bool:
        """The notes on a library video (utils/video_notes.py); its other fields stay as they are now."""
        with get_db() as db:
            count = (
                db.query(ImageStudioItem)
                .filter_by(user_id=user_id, id=item_id, kind="video")
                .update({ImageStudioItem.data: _patch_data_field(db, "notes", notes)}, synchronize_session=False)
            )
            db.commit()
            return count == 1

    def compare_pictures(self, user_id: str, row: Optional[str] = None, limit: int = 120) -> list[tuple[str, dict, int]]:
        """The newest gallery pictures that were drawn in a 对比: id, data, when (epoch seconds)."""
        with get_db() as db:
            query = db.query(ImageStudioItem.id, ImageStudioItem.data, ImageStudioItem.created_at).filter_by(
                user_id=user_id, kind="gallery"
            )
            if row:
                query = query.filter(ImageStudioItem.data["compare"]["row"].as_string() == row)
            else:
                query = query.filter(cast(ImageStudioItem.data, Text).like('%"compare"%'))
            found = query.order_by(ImageStudioItem.created_at.desc(), ImageStudioItem.id.desc()).limit(limit).all()
            return [(item.id, item.data or {}, item.created_at) for item in found]

    def gallery_data(self, user_id: str) -> list[tuple[str, dict]]:
        """Every gallery picture's id and data, newest first."""
        with get_db() as db:
            rows = (
                db.query(ImageStudioItem.id, ImageStudioItem.data)
                .filter_by(user_id=user_id, kind="gallery")
                .order_by(ImageStudioItem.created_at.desc(), ImageStudioItem.id.desc())
                .all()
            )
            return [(row.id, row.data or {}) for row in rows]

    def set_gallery_albums(self, user_id: str, albums: dict[str, str]) -> int:
        """Keep these themes on the user's pictures; one deleted meanwhile stays deleted."""
        with get_db() as db:
            count = 0
            for album in set(albums.values()):
                ids = [item_id for item_id, name in albums.items() if name == album]
                count += (
                    db.query(ImageStudioItem)
                    .filter(
                        ImageStudioItem.user_id == user_id,
                        ImageStudioItem.kind == "gallery",
                        ImageStudioItem.id.in_(ids),
                    )
                    .update({ImageStudioItem.data: _patch_data_field(db, "album", album)}, synchronize_session=False)
                )
            db.commit()
            return count

    def title_items(self, user_id: str, ids: list[str], *, title=None, prompt=None):
        """Read bounded owned items, or update just their title without resurrecting deletes."""
        with get_db() as db:
            query = db.query(ImageStudioItem).filter(ImageStudioItem.user_id == user_id,
                ImageStudioItem.id.in_(ids), ImageStudioItem.kind.in_(("gallery", "history")))
            if title is not None:
                query = query.filter(ImageStudioItem.data["prompt"].as_string() == prompt)
                query.update(
                    {ImageStudioItem.data: _patch_data_field(db, "title", title)},
                    synchronize_session=False,
                )
            rows = [ImageStudioItemModel.model_validate(row) for row in query.all()]
            if title is not None:
                db.commit()
            return rows

    def trim_items(self, user_id: str, kind: str, keep: int) -> list[str]:
        with get_db() as db:
            ids = _trim_rows(db, user_id, kind, keep)
            if ids:
                db.commit()
            return ids

    def delete_item_by_id_and_user_id(self, id: str, user_id: str) -> bool:
        with get_db() as db:
            deleted = (
                db.query(ImageStudioItem).filter_by(id=id, user_id=user_id).delete()
            )
            db.commit()
            return deleted > 0

    def delete_items_by_user_id_and_kind(self, user_id: str, kind: str) -> bool:
        try:
            with get_db() as db:
                db.query(ImageStudioItem).filter_by(user_id=user_id, kind=kind).delete()
                db.commit()
                return True
        except Exception:
            log.exception("ImageStudioItemsTable.delete_items_by_user_id_and_kind failed (user_id=%s, kind=%s)", user_id, kind)
            return False

    def delete_items_by_user_id(self, user_id: str) -> bool:
        try:
            with get_db() as db:
                db.query(ImageStudioArchiveReceipt).filter_by(user_id=user_id).delete()
                db.query(ImageStudioItem).filter_by(user_id=user_id).delete()
                db.commit()
                return True
        except Exception:
            log.exception("ImageStudioItemsTable.delete_items_by_user_id failed (user_id=%s)", user_id)
            return False


ImageStudioItems = ImageStudioItemsTable()


class ImageStudioMigrationsTable:
    def get_by_user_id(self, user_id: str) -> Optional[ImageStudioMigrationModel]:
        with get_db() as db:
            row = db.get(ImageStudioMigration, user_id)
            return ImageStudioMigrationModel.model_validate(row) if row else None

    def close(
        self, user_id: str, source: str, uploaded: int = 0
    ) -> ImageStudioMigrationModel:
        """Records that legacy uploads are over for this account.

        Idempotent: an existing row, including one inserted by a concurrent
        request, is kept as it is.
        """
        with get_db() as db:
            row = db.get(ImageStudioMigration, user_id)
            if row is None:
                row = ImageStudioMigration(
                    user_id=user_id,
                    source=source,
                    uploaded=uploaded,
                    migrated_at=int(time.time()),
                )
                db.add(row)
                try:
                    db.commit()
                except IntegrityError:
                    db.rollback()
                    row = db.get(ImageStudioMigration, user_id)
            return ImageStudioMigrationModel.model_validate(row)

    def close_if_account_has_data(
        self, user_id: str
    ) -> Optional[ImageStudioMigrationModel]:
        """Closes accounts that already hold server items (nothing to migrate)."""
        with get_db() as db:
            row = db.get(ImageStudioMigration, user_id)
            if row is not None:
                return ImageStudioMigrationModel.model_validate(row)
            has_items = (
                db.query(ImageStudioItem.id).filter_by(user_id=user_id).first()
                is not None
            )
        if not has_items:
            return None
        return self.close(user_id, "existing-data")

    def import_legacy_items(
        self, user_id: str, forms: list[ImageStudioItemForm]
    ) -> tuple[Optional[ImageStudioMigrationModel], list[ImageStudioItemModel]]:
        """Claims the account's single legacy upload and stores ``forms`` with it.

        Everything happens in one transaction, so either the claim and all
        items are stored or nothing is. Returns the migration row and the
        stored items; the list is empty whenever the upload was not accepted
        (the account was already closed, holds server data, or another request
        won the claim at the same moment).
        """
        forms = _dedupe_forms(forms)
        now = int(time.time())
        with get_db() as db:
            existing = db.get(ImageStudioMigration, user_id)
            if existing is not None:
                return ImageStudioMigrationModel.model_validate(existing), []

            has_items = (
                db.query(ImageStudioItem.id).filter_by(user_id=user_id).first()
                is not None
            )
            record = ImageStudioMigration(
                user_id=user_id,
                source="existing-data" if has_items else "legacy-upload",
                uploaded=0 if has_items else len(forms),
                migrated_at=now,
            )
            db.add(record)
            rows = [] if has_items else _upsert_rows(db, user_id, forms, now)
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                winner = db.get(ImageStudioMigration, user_id)
                if winner is None:
                    # Not a lost claim but a clash on an item row; let the caller retry.
                    raise
                return ImageStudioMigrationModel.model_validate(winner), []
            db.refresh(record)
            for item in rows:
                db.refresh(item)
            return (
                ImageStudioMigrationModel.model_validate(record),
                [ImageStudioItemModel.model_validate(item) for item in rows],
            )

    def delete_by_user_id(self, user_id: str) -> bool:
        try:
            with get_db() as db:
                db.query(ImageStudioMigration).filter_by(user_id=user_id).delete()
                db.commit()
                return True
        except Exception:
            log.exception("ImageStudioMigrationsTable.delete_by_user_id failed (user_id=%s)", user_id)
            return False


ImageStudioMigrations = ImageStudioMigrationsTable()
