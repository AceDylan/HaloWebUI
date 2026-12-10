import json
import logging
import re
import time
from typing import Optional
import uuid

from open_webui.internal.db import Base, get_db
from open_webui.env import SRC_LOG_LEVELS

from open_webui.models.files import File, FileMetadataResponse
from open_webui.models.users import Users, UserResponse


from pydantic import BaseModel, ConfigDict
from sqlalchemy import BigInteger, Column, String, Text, JSON, func

from open_webui.utils.access_control import has_access

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])

####################
# Knowledge DB Schema
####################


class Knowledge(Base):
    __tablename__ = "knowledge"

    id = Column(Text, unique=True, primary_key=True)
    user_id = Column(Text)

    name = Column(Text)
    description = Column(Text)

    data = Column(JSON, nullable=True)
    meta = Column(JSON, nullable=True)

    access_control = Column(JSON, nullable=True)  # Controls data access levels.
    # Defines access control rules for this entry.
    # - `None`: Public access, available to all users with the "user" role.
    # - `{}`: Private access, restricted exclusively to the owner.
    # - Custom permissions: Specific access control for reading and writing;
    #   Can specify group or user-level restrictions:
    #   {
    #      "read": {
    #          "group_ids": ["group_id1", "group_id2"],
    #          "user_ids":  ["user_id1", "user_id2"]
    #      },
    #      "write": {
    #          "group_ids": ["group_id1", "group_id2"],
    #          "user_ids":  ["user_id1", "user_id2"]
    #      }
    #   }

    created_at = Column(BigInteger)
    updated_at = Column(BigInteger)


class KnowledgeModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    user_id: str

    name: str
    description: str

    data: Optional[dict] = None
    meta: Optional[dict] = None

    access_control: Optional[dict] = None

    created_at: int  # timestamp in epoch
    updated_at: int  # timestamp in epoch


####################
# Forms
####################


class KnowledgeUserModel(KnowledgeModel):
    user: Optional[UserResponse] = None


class KnowledgeResponse(KnowledgeModel):
    files: Optional[list[FileMetadataResponse | dict]] = None
    warnings: Optional[dict] = None


class KnowledgeUserResponse(KnowledgeUserModel):
    files: Optional[list[FileMetadataResponse | dict]] = None
    warnings: Optional[dict] = None


class KnowledgeForm(BaseModel):
    name: str
    description: str
    data: Optional[dict] = None
    access_control: Optional[dict] = None


class KnowledgeMetadataForm(BaseModel):
    # Older clients also post the full knowledge object. Ignore server-owned
    # fields (especially membership and the published index) and patch only
    # the fields explicitly present, including null for a public ACL.
    name: str = ""
    description: str = ""
    access_control: Optional[dict] = None


def published_index(id: str, meta) -> str:
    name = (meta or {}).get("active_index")
    return name if isinstance(name, str) and re.fullmatch(r"ks_[0-9a-f]{32}", name) else id


class KnowledgeSyncConflict(Exception):
    """The collection or files changed while the directory was being indexed."""


class KnowledgeTable:
    def readable_file_ids(self, id: str, user) -> list[str]:
        from open_webui.utils.access_control import can_read_resource
        row = self.get_knowledge_by_id(id)
        return (row.data or {}).get("file_ids", []) if row and user and can_read_resource(user, row) else []

    def active_index(self, id: str) -> str:
        with get_db() as db:
            row = db.query(Knowledge.meta).filter_by(id=id).first()
            return published_index(id, row.meta if row else None)

    def publish_directory(self, snapshot: KnowledgeModel, file_ids: list[str], generation: str,
                          user_id: str) -> KnowledgeModel:
        """Publish the validated index and membership together. Never edit the live index."""
        with get_db() as db:
            # Read exact database text for a portable JSON compare-and-swap (including
            # SQL NULL vs JSON null). Second-resolution timestamps alone can collide.
            row = db.query(Knowledge, Knowledge.data.cast(Text), Knowledge.meta.cast(Text),
                           Knowledge.access_control.cast(Text)).filter(Knowledge.id == snapshot.id).first()
            if row is None:
                raise KnowledgeSyncConflict()
            current, raw_data, raw_meta, raw_acl = row
            if (current.data != snapshot.data or current.meta != snapshot.meta
                    or current.access_control != snapshot.access_control or current.user_id != snapshot.user_id):
                raise KnowledgeSyncConflict()
            count = db.query(Knowledge).filter(
                Knowledge.id == snapshot.id, Knowledge.user_id == snapshot.user_id,
                Knowledge.data.cast(Text).is_not_distinct_from(raw_data),
                Knowledge.meta.cast(Text).is_not_distinct_from(raw_meta),
                Knowledge.access_control.cast(Text).is_not_distinct_from(raw_acl),
            ).update({
                Knowledge.data: {**(current.data or {}), "file_ids": file_ids},
                Knowledge.meta: {**(current.meta or {}), "active_index": generation},
                Knowledge.updated_at: int(time.time()),
            }, synchronize_session=False)
            if count != 1:
                raise KnowledgeSyncConflict()
            # Claim only the caller's own staged uploads (not files shared from
            # another collection). Failure here rolls back the pointer as well.
            for fid in file_ids:
                row = db.query(File, File.meta.cast(Text)).filter_by(id=fid, user_id=user_id).first()
                if not row or (row[0].meta or {}).get("collection_name") not in (None, f"file-{fid}"):
                    raise KnowledgeSyncConflict()
                changed = db.query(File).filter(
                    File.id == fid, File.user_id == user_id,
                    File.meta.cast(Text).is_not_distinct_from(row[1]),
                ).update({File.meta: {**(row[0].meta or {}), "collection_name": snapshot.id}},
                         synchronize_session=False)
                if changed != 1:
                    raise KnowledgeSyncConflict()
            # A superseded file belongs to its uploader; a stale collection_name
            # would keep granting this knowledge base's readers access to removed files.
            old_ids = (snapshot.data or {}).get("file_ids", [])
            if old_ids:
                for old, raw in db.query(File, File.meta.cast(Text)).filter(File.id.in_(old_ids)):
                    if (old.meta or {}).get("collection_name") == snapshot.id:
                        updated = db.query(File).filter(File.id == old.id,
                            File.meta.cast(Text).is_not_distinct_from(raw)).update({
                                File.meta: {**old.meta, "collection_name": None},
                            }, synchronize_session=False)
                        if updated != 1:
                            raise KnowledgeSyncConflict()
            db.refresh(current)
            result = KnowledgeModel.model_validate(current)
            db.commit()
            return result

    def insert_new_knowledge(
        self, user_id: str, form_data: KnowledgeForm
    ) -> Optional[KnowledgeModel]:
        with get_db() as db:
            knowledge = KnowledgeModel(
                **{
                    **form_data.model_dump(),
                    "id": str(uuid.uuid4()),
                    "user_id": user_id,
                    "created_at": int(time.time()),
                    "updated_at": int(time.time()),
                }
            )

            try:
                result = Knowledge(**knowledge.model_dump())
                db.add(result)
                db.commit()
                db.refresh(result)
                if result:
                    return KnowledgeModel.model_validate(result)
                else:
                    return None
            except Exception:
                log.exception("KnowledgeTable.insert_new_knowledge failed (user_id=%s)", user_id)
                return None

    def get_knowledge_bases(
        self, skip: int = 0, limit: int = 0
    ) -> list[KnowledgeUserModel]:
        with get_db() as db:
            knowledge_bases = []
            query = db.query(Knowledge).order_by(Knowledge.updated_at.desc())
            if skip > 0:
                query = query.offset(skip)
            if limit > 0:
                query = query.limit(limit)
            for knowledge in query.all():
                user = Users.get_user_by_id(knowledge.user_id)
                knowledge_bases.append(
                    KnowledgeUserModel.model_validate(
                        {
                            **KnowledgeModel.model_validate(knowledge).model_dump(),
                            "user": user.model_dump() if user else None,
                        }
                    )
                )
            return knowledge_bases

    def count_knowledge_bases(self) -> int:
        with get_db() as db:
            return db.query(func.count(Knowledge.id)).scalar() or 0

    def get_knowledge_bases_by_user_id(
        self, user_id: str, permission: str = "write"
    ) -> list[KnowledgeUserModel]:
        knowledge_bases = self.get_knowledge_bases()
        return [
            knowledge_base
            for knowledge_base in knowledge_bases
            if knowledge_base.user_id == user_id
            or has_access(user_id, permission, knowledge_base.access_control)
        ]

    def get_knowledge_by_id(self, id: str) -> Optional[KnowledgeModel]:
        try:
            with get_db() as db:
                knowledge = db.query(Knowledge).filter_by(id=id).first()
                return KnowledgeModel.model_validate(knowledge) if knowledge else None
        except Exception:
            log.exception("KnowledgeTable.get_knowledge_by_id failed (id=%s)", id)
            return None

    def update_knowledge_by_id(
        self, id: str, form_data: KnowledgeMetadataForm
    ) -> Optional[KnowledgeModel]:
        try:
            changes = form_data.model_dump(
                include={"name", "description", "access_control"}, exclude_unset=True
            )
            with get_db() as db:
                if changes:
                    db.query(Knowledge).filter_by(id=id).update(
                        {**changes, "updated_at": int(time.time())}
                    )
                    db.commit()
                knowledge = db.get(Knowledge, id)
                return KnowledgeModel.model_validate(knowledge) if knowledge else None
        except Exception as e:
            log.exception(e)
            return None

    def update_knowledge_data_by_id(
        self, id: str, data: dict
    ) -> Optional[KnowledgeModel]:
        try:
            with get_db() as db:
                knowledge = self.get_knowledge_by_id(id=id)
                db.query(Knowledge).filter_by(id=id).update(
                    {
                        "data": data,
                        "updated_at": int(time.time()),
                    }
                )
                db.commit()
                return self.get_knowledge_by_id(id=id)
        except Exception as e:
            log.exception(e)
            return None

    def delete_knowledge_by_id(self, id: str) -> bool:
        try:
            with get_db() as db:
                db.query(Knowledge).filter_by(id=id).delete()
                db.commit()
                return True
        except Exception:
            log.exception("KnowledgeTable.delete_knowledge_by_id failed (id=%s)", id)
            return False

    def delete_knowledge_by_user_id(self, user_id: str) -> bool:
        try:
            with get_db() as db:
                db.query(Knowledge).filter_by(user_id=user_id).delete()
                db.commit()
                return True
        except Exception:
            log.exception("KnowledgeTable.delete_knowledge_by_user_id failed (user_id=%s)", user_id)
            return False

    def delete_all_knowledge(self) -> bool:
        with get_db() as db:
            try:
                db.query(Knowledge).delete()
                db.commit()

                return True
            except Exception:
                log.exception("KnowledgeTable.delete_all_knowledge failed")
                return False


Knowledges = KnowledgeTable()
