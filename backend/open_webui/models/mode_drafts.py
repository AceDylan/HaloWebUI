"""One explicitly saved, account-private composer snapshot per mode."""
from sqlalchemy import JSON, Column, String
from open_webui.internal.db import Base


class ModeDraft(Base):
    __tablename__ = "mode_draft"
    user_id = Column(String, primary_key=True)
    mode = Column(String, primary_key=True)
    revision = Column(String, nullable=False)
    data = Column(JSON, nullable=False)
