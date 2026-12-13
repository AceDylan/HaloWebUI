import logging
import time
import uuid
from typing import Optional

from open_webui.internal.db import Base, get_db
from pydantic import BaseModel, ConfigDict
from sqlalchemy import BigInteger, Boolean, Column, String, Text, Index

log = logging.getLogger(__name__)

# 置顶记忆 (pinned): sent with every message while memory is on, whatever the question.
# Kept few so they stay cheap and the model keeps them in mind.
MAX_PINNED_MEMORIES = 10

####################
# Memory DB Schema
####################


class Memory(Base):
    __tablename__ = "memory"

    id = Column(String, primary_key=True)
    user_id = Column(String)
    content = Column(Text)
    pinned = Column(Boolean, nullable=False, default=False, server_default="0")
    updated_at = Column(BigInteger)
    created_at = Column(BigInteger)

    __table_args__ = (
        Index("ix_memory_user_id", "user_id"),
    )


class MemoryModel(BaseModel):
    id: str
    user_id: str
    content: str
    pinned: bool = False
    updated_at: int  # timestamp in epoch
    created_at: int  # timestamp in epoch

    model_config = ConfigDict(from_attributes=True)


####################
# Forms
####################


class PinnedMemoryLimit(Exception):
    """The user already has MAX_PINNED_MEMORIES pinned memories."""


class MemoriesTable:
    def insert_new_memory(
        self,
        user_id: str,
        content: str,
        pinned: bool = False,
    ) -> Optional[MemoryModel]:
        if pinned and self.count_pinned_memories(user_id) >= MAX_PINNED_MEMORIES:
            raise PinnedMemoryLimit()
        with get_db() as db:
            id = str(uuid.uuid4())

            memory = MemoryModel(
                **{
                    "id": id,
                    "user_id": user_id,
                    "content": content,
                    "pinned": bool(pinned),
                    "created_at": int(time.time()),
                    "updated_at": int(time.time()),
                }
            )
            result = Memory(**memory.model_dump())
            db.add(result)
            db.commit()
            db.refresh(result)
            if result:
                return MemoryModel.model_validate(result)
            else:
                return None

    def update_memory_by_id_and_user_id(
        self,
        id: str,
        user_id: str,
        content: str,
    ) -> Optional[MemoryModel]:
        with get_db() as db:
            try:
                db.query(Memory).filter_by(id=id, user_id=user_id).update(
                    {"content": content, "updated_at": int(time.time())}
                )
                db.commit()
                return self.get_memory_by_id(id)
            except Exception:
                log.exception("MemoriesTable.update_memory_by_id_and_user_id failed (id=%s, user_id=%s)", id, user_id)
                return None

    def set_memory_pinned(
        self, id: str, user_id: str, pinned: bool
    ) -> Optional[MemoryModel]:
        """Pin or unpin one of the user's memories; None when it is not theirs.
        Raises PinnedMemoryLimit when pinning one more would pass the limit."""
        memory = self.get_memory_by_id(id)
        if memory is None or memory.user_id != user_id:
            return None
        if bool(pinned) == memory.pinned:
            return memory
        if pinned and self.count_pinned_memories(user_id) >= MAX_PINNED_MEMORIES:
            raise PinnedMemoryLimit()
        with get_db() as db:
            try:
                db.query(Memory).filter_by(id=id, user_id=user_id).update(
                    {"pinned": bool(pinned)}
                )
                db.commit()
            except Exception:
                log.exception("MemoriesTable.set_memory_pinned failed (id=%s, user_id=%s)", id, user_id)
                return None
        return self.get_memory_by_id(id)

    def count_pinned_memories(self, user_id: str) -> int:
        with get_db() as db:
            return db.query(Memory).filter_by(user_id=user_id, pinned=True).count()

    def get_pinned_memories_by_user_id(self, user_id: str) -> list[MemoryModel]:
        """The user's pinned memories, oldest first (the order they were pinned in
        matters less than staying the same from one message to the next)."""
        with get_db() as db:
            try:
                memories = (
                    db.query(Memory)
                    .filter_by(user_id=user_id, pinned=True)
                    .order_by(Memory.created_at.asc())
                    .limit(MAX_PINNED_MEMORIES)
                    .all()
                )
                return [MemoryModel.model_validate(memory) for memory in memories]
            except Exception:
                log.exception("MemoriesTable.get_pinned_memories_by_user_id failed (user_id=%s)", user_id)
                return []

    def get_memories(self) -> list[MemoryModel]:
        with get_db() as db:
            try:
                memories = db.query(Memory).all()
                return [MemoryModel.model_validate(memory) for memory in memories]
            except Exception:
                log.exception("MemoriesTable.get_memories failed")
                return None

    def get_memories_by_user_id(self, user_id: str) -> list[MemoryModel]:
        with get_db() as db:
            try:
                memories = db.query(Memory).filter_by(user_id=user_id).all()
                return [MemoryModel.model_validate(memory) for memory in memories]
            except Exception:
                log.exception("MemoriesTable.get_memories_by_user_id failed (user_id=%s)", user_id)
                return None

    def user_has_memories(self, user_id: str) -> bool:
        """Whether the user saved any memory; a failed lookup counts as yes so
        callers fall back to the full search."""
        with get_db() as db:
            try:
                return (
                    db.query(Memory.id).filter_by(user_id=user_id).first() is not None
                )
            except Exception:
                log.exception("MemoriesTable.user_has_memories failed (user_id=%s)", user_id)
                return True

    def get_memory_by_id(self, id: str) -> Optional[MemoryModel]:
        with get_db() as db:
            try:
                memory = db.get(Memory, id)
                if memory is None:
                    return None
                return MemoryModel.model_validate(memory)
            except Exception:
                log.exception("MemoriesTable.get_memory_by_id failed (id=%s)", id)
                return None

    def delete_memory_by_id(self, id: str) -> bool:
        with get_db() as db:
            try:
                db.query(Memory).filter_by(id=id).delete()
                db.commit()

                return True

            except Exception:
                log.exception("MemoriesTable.delete_memory_by_id failed (id=%s)", id)
                return False

    def delete_memories_by_user_id(self, user_id: str) -> bool:
        with get_db() as db:
            try:
                db.query(Memory).filter_by(user_id=user_id).delete()
                db.commit()

                return True
            except Exception:
                log.exception("MemoriesTable.delete_memories_by_user_id failed (user_id=%s)", user_id)
                return False

    def delete_memory_by_id_and_user_id(self, id: str, user_id: str) -> bool:
        with get_db() as db:
            try:
                db.query(Memory).filter_by(id=id, user_id=user_id).delete()
                db.commit()

                return True
            except Exception:
                log.exception("MemoriesTable.delete_memory_by_id_and_user_id failed (id=%s, user_id=%s)", id, user_id)
                return False


Memories = MemoriesTable()
