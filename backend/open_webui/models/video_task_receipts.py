"""Small durable receipts; the task itself is still the user's ordinary chat."""
from sqlalchemy import Boolean, Column, String

from open_webui.internal.db import Base, get_db


class VideoTaskReceipt(Base):
    __tablename__ = "video_task_receipt"

    # Owner-scoped digest, not the caller's key or any of the submitted text.
    id = Column(String(64), primary_key=True)
    request_hash = Column(String(64), nullable=False)
    chat_id = Column(String, nullable=False)
    ready = Column(Boolean, nullable=False)


def read_receipt(key: str):
    with get_db() as db:
        row = db.get(VideoTaskReceipt, key)
        return (row.request_hash, row.chat_id, row.ready) if row else None


def mark_ready(key: str):
    with get_db() as db:
        db.query(VideoTaskReceipt).filter_by(id=key).update({"ready": True})
        db.commit()
