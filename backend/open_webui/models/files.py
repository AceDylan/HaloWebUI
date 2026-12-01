import json
import logging
import os
import time
from typing import Optional

from open_webui.internal.db import Base, JSONField, get_db
from open_webui.env import SRC_LOG_LEVELS
from pydantic import BaseModel, ConfigDict
from sqlalchemy import BigInteger, Column, String, Text, JSON

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])

####################
# Files DB Schema
####################


class File(Base):
    __tablename__ = "file"
    id = Column(String, primary_key=True)
    user_id = Column(String)
    hash = Column(Text, nullable=True)

    filename = Column(Text)
    path = Column(Text, nullable=True)

    data = Column(JSON, nullable=True)
    meta = Column(JSON, nullable=True)

    access_control = Column(JSON, nullable=True)

    created_at = Column(BigInteger)
    updated_at = Column(BigInteger)


class FileModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str
    hash: Optional[str] = None

    filename: str
    path: Optional[str] = None

    data: Optional[dict] = None
    meta: Optional[dict] = None

    access_control: Optional[dict] = None

    created_at: Optional[int]  # timestamp in epoch
    updated_at: Optional[int]  # timestamp in epoch


####################
# Forms
####################


class FileMeta(BaseModel):
    name: Optional[str] = None
    content_type: Optional[str] = None
    size: Optional[int] = None

    model_config = ConfigDict(extra="allow")


class FileDiagnostic(BaseModel):
    code: str
    title: str
    message: str
    hint: str
    blocking: bool = True


class FileModelResponse(BaseModel):
    id: str
    user_id: str
    hash: Optional[str] = None

    filename: str
    data: Optional[dict] = None
    meta: FileMeta

    created_at: int  # timestamp in epoch
    updated_at: int  # timestamp in epoch
    error: Optional[str] = None
    diagnostic: Optional[FileDiagnostic] = None

    model_config = ConfigDict(extra="allow")


class FileMetadataResponse(BaseModel):
    id: str
    meta: dict
    created_at: int  # timestamp in epoch
    updated_at: int  # timestamp in epoch


class FileForm(BaseModel):
    id: str
    hash: Optional[str] = None
    filename: str
    path: str
    data: dict = {}
    meta: dict = {}
    access_control: Optional[dict] = None


class FilesTable:
    def insert_new_file(self, user_id: str, form_data: FileForm) -> Optional[FileModel]:
        with get_db() as db:
            file = FileModel(
                **{
                    **form_data.model_dump(),
                    "user_id": user_id,
                    "created_at": int(time.time()),
                    "updated_at": int(time.time()),
                }
            )

            try:
                result = File(**file.model_dump())
                db.add(result)
                db.commit()
                db.refresh(result)
                if result:
                    return FileModel.model_validate(result)
                else:
                    return None
            except Exception as e:
                log.exception(f"Error inserting a new file: {e}")
                return None

    def get_file_by_id(self, id: str) -> Optional[FileModel]:
        with get_db() as db:
            try:
                file = db.get(File, id)
                if file is None:
                    return None
                return FileModel.model_validate(file)
            except Exception:
                log.exception("FilesTable.get_file_by_id failed (id=%s)", id)
                return None

    def get_file_metadata_by_id(self, id: str) -> Optional[FileMetadataResponse]:
        with get_db() as db:
            try:
                file = db.get(File, id)
                if file is None:
                    return None
                return FileMetadataResponse(
                    id=file.id,
                    meta=file.meta,
                    created_at=file.created_at,
                    updated_at=file.updated_at,
                )
            except Exception:
                log.exception("FilesTable.get_file_metadata_by_id failed (id=%s)", id)
                return None

    def get_files(self) -> list[FileModel]:
        with get_db() as db:
            return [FileModel.model_validate(file) for file in db.query(File).all()]

    def get_files_by_ids(self, ids: list[str]) -> list[FileModel]:
        with get_db() as db:
            return [
                FileModel.model_validate(file)
                for file in db.query(File)
                .filter(File.id.in_(ids))
                .order_by(File.updated_at.desc())
                .all()
            ]

    def get_file_metadatas_by_ids(self, ids: list[str]) -> list[FileMetadataResponse]:
        with get_db() as db:
            return [
                FileMetadataResponse(
                    id=file.id,
                    meta=file.meta,
                    created_at=file.created_at,
                    updated_at=file.updated_at,
                )
                for file in db.query(File)
                .filter(File.id.in_(ids))
                .order_by(File.updated_at.desc())
                .all()
            ]

    def get_files_by_user_id(self, user_id: str) -> list[FileModel]:
        with get_db() as db:
            return [
                FileModel.model_validate(file)
                for file in db.query(File)
                .filter_by(user_id=user_id)
                .order_by(File.created_at.desc(), File.id.desc())
                .all()
            ]

    def get_reusable_upload(
        self,
        user_id: str,
        sha256: str,
        size: int,
        process: bool,
        processing_mode: Optional[str],
        name: Optional[str] = None,
    ) -> Optional[FileModel]:
        """A finished upload of the same bytes by this user, stored the same way.

        Only uploads that asked to be reusable carry `meta.sha256`, and it is written
        once the upload (and its processing) has finished, so a half-done or failed
        upload never matches. A file with the same name is preferred.
        """
        with get_db() as db:
            try:
                rows = (
                    db.query(File)
                    .filter(
                        File.user_id == user_id,
                        File.meta["sha256"].as_string() == sha256,
                    )
                    .order_by(File.created_at.desc())
                    .limit(20)
                    .all()
                )
            except Exception as e:
                log.warning(f"Reusable upload lookup failed: {e}")
                return None

            matches = []
            for row in rows:
                meta = row.meta or {}
                if (
                    meta.get("size") != size
                    or bool(meta.get("upload_process")) != process
                    or meta.get("processing_mode") != processing_mode
                ):
                    continue
                if row.path and os.path.isabs(row.path) and not os.path.exists(row.path):
                    continue
                matches.append(row)

            if not matches:
                return None
            named = [row for row in matches if name and row.filename == name]
            return FileModel.model_validate((named or matches)[0])

    def get_file_by_hash_and_user_id(
        self, user_id: str, hash: str
    ) -> Optional[FileModel]:
        with get_db() as db:
            try:
                file = db.query(File).filter_by(user_id=user_id, hash=hash).first()
                return FileModel.model_validate(file) if file else None
            except Exception:
                log.exception("FilesTable.get_file_by_hash_and_user_id failed (user_id=%s)", user_id)
                return None

    def update_file_hash_by_id(self, id: str, hash: str) -> Optional[FileModel]:
        with get_db() as db:
            try:
                file = db.query(File).filter_by(id=id).first()
                if file is None:
                    return None
                file.hash = hash
                db.commit()

                return FileModel.model_validate(file)
            except Exception:
                log.exception("FilesTable.update_file_hash_by_id failed (id=%s)", id)
                return None

    def update_file_data_by_id(self, id: str, data: dict) -> Optional[FileModel]:
        with get_db() as db:
            try:
                file = db.query(File).filter_by(id=id).first()
                if file is None:
                    return None
                file.data = {**(file.data if file.data else {}), **data}
                db.commit()
                return FileModel.model_validate(file)
            except Exception as e:
                log.exception("FilesTable.update_file_data_by_id failed (id=%s)", id)
                return None

    def update_file_metadata_by_id(self, id: str, meta: dict) -> Optional[FileModel]:
        with get_db() as db:
            try:
                file = db.query(File).filter_by(id=id).first()
                if file is None:
                    return None
                merged = {**(file.meta if file.meta else {}), **meta}
                # Sanitize: roundtrip through JSON to catch non-serializable values
                file.meta = json.loads(json.dumps(merged, default=str))
                db.commit()
                return FileModel.model_validate(file)
            except Exception:
                log.exception("FilesTable.update_file_metadata_by_id failed (id=%s)", id)
                return None

    def update_file_access_control_by_id(
        self, id: str, access_control: Optional[dict]
    ) -> Optional[FileModel]:
        with get_db() as db:
            try:
                file = db.query(File).filter_by(id=id).first()
                if file is None:
                    return None
                file.access_control = (
                    json.loads(json.dumps(access_control, default=str))
                    if access_control is not None
                    else None
                )
                db.commit()
                return FileModel.model_validate(file)
            except Exception:
                log.exception("FilesTable.update_file_access_control_by_id failed (id=%s)", id)
                return None

    def delete_file_by_id(self, id: str) -> bool:
        with get_db() as db:
            try:
                db.query(File).filter_by(id=id).delete()
                db.commit()

                return True
            except Exception:
                log.exception("FilesTable.delete_file_by_id failed (id=%s)", id)
                return False

    def delete_all_files(self) -> bool:
        with get_db() as db:
            try:
                db.query(File).delete()
                db.commit()

                return True
            except Exception:
                log.exception("FilesTable.delete_all_files failed")
                return False

    def delete_files_by_user_id(self, user_id: str) -> bool:
        with get_db() as db:
            try:
                db.query(File).filter_by(user_id=user_id).delete()
                db.commit()
                return True
            except Exception:
                log.exception("FilesTable.delete_files_by_user_id failed (user_id=%s)", user_id)
                return False


Files = FilesTable()
