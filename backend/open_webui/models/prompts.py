import time
import uuid
from typing import Optional
import logging

from open_webui.internal.db import Base, get_db
from open_webui.models.users import Users, UserResponse

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import BigInteger, Boolean, Column, String, Text, JSON, inspect, text

from open_webui.utils.access_control import has_access

log = logging.getLogger(__name__)

####################
# Prompts DB Schema
####################


class Prompt(Base):
    __tablename__ = "prompt"

    id = Column(Text, primary_key=True)
    command = Column(String, unique=True, index=True)
    user_id = Column(String)
    name = Column(Text)
    content = Column(Text)

    data = Column(JSON, nullable=True)
    meta = Column(JSON, nullable=True)
    tags = Column(JSON, nullable=True)

    is_active = Column(Boolean, server_default="1", nullable=False)
    version_id = Column(Text, nullable=True)

    access_control = Column(JSON, nullable=True)

    created_at = Column(BigInteger, nullable=True)
    updated_at = Column(BigInteger, nullable=True)

    # Legacy — kept for migration compat only
    title = Column(Text, nullable=True)
    timestamp = Column(BigInteger, nullable=True)


class PromptAttachment(BaseModel):
    id: str
    name: str
    original: str
    size: Optional[int] = None
    mime: str = ""


class PromptModel(BaseModel):
    id: str
    command: str
    user_id: str
    name: str
    content: str

    attachments: list[PromptAttachment] = Field(default_factory=list)
    missing_file_count: int = 0
    data: Optional[dict] = None
    meta: Optional[dict] = None
    tags: Optional[list] = None

    is_active: bool = True
    version_id: Optional[str] = None

    access_control: Optional[dict] = None

    created_at: Optional[int] = None
    updated_at: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)


####################
# Version History
####################


class PromptVersion(BaseModel):
    """Snapshot of a prompt at a point in time."""

    id: str
    prompt_id: str
    name: str
    command: str
    content: str
    data: Optional[dict] = None
    meta: Optional[dict] = None
    tags: Optional[list] = None
    access_control: Optional[dict] = None
    commit_message: str = ""
    created_at: int = 0

    model_config = ConfigDict(from_attributes=True)


####################
# Forms & Responses
####################


class PromptUserResponse(PromptModel):
    user: Optional[UserResponse] = None


class PromptListResponse(BaseModel):
    items: list[PromptUserResponse]
    total: int


class PromptForm(BaseModel):
    command: str = ""
    name: str
    content: str
    data: Optional[dict] = None
    meta: Optional[dict] = None
    tags: Optional[list] = None
    is_active: Optional[bool] = None
    access_control: Optional[dict] = None
    commit_message: Optional[str] = None


class PromptMetaForm(BaseModel):
    """For partial meta/tags-only updates."""

    meta: Optional[dict] = None
    tags: Optional[list] = None


####################
# Table Operations
####################


class PromptsTable:
    @staticmethod
    def _normalize_command(command: str) -> str:
        command = (command or "").strip()
        return command[1:] if command.startswith("/") else command

    def _command_candidates(self, command: str) -> list[str]:
        normalized = self._normalize_command(command)
        if not normalized:
            return []
        return list(dict.fromkeys([normalized, f"/{normalized}"]))

    def _to_prompt_model(self, prompt: Prompt) -> PromptModel:
        created_at = getattr(prompt, "created_at", None)
        updated_at = getattr(prompt, "updated_at", None)

        payload = {
            "id": str(getattr(prompt, "id", "") or ""),
            "command": self._normalize_command(getattr(prompt, "command", "") or ""),
            "user_id": getattr(prompt, "user_id", "") or "",
            "name": getattr(prompt, "name", None) or getattr(prompt, "title", None) or "",
            "content": getattr(prompt, "content", "") or "",
            "data": getattr(prompt, "data", None),
            "meta": getattr(prompt, "meta", None),
            "tags": getattr(prompt, "tags", None),
            "is_active": True
            if getattr(prompt, "is_active", None) is None
            else prompt.is_active,
            "version_id": getattr(prompt, "version_id", None),
            "access_control": getattr(prompt, "access_control", None),
            "created_at": int(created_at) if created_at is not None else None,
            "updated_at": int(updated_at) if updated_at is not None else None,
        }
        return PromptModel.model_validate(payload)

    def _uses_legacy_integer_id(self, db) -> bool:
        try:
            column_info = next(
                (
                    column
                    for column in inspect(db.bind).get_columns("prompt")
                    if column["name"] == "id"
                ),
                None,
            )
            if column_info is None:
                return False

            try:
                return column_info["type"].python_type is int
            except Exception:
                return "INT" in str(column_info["type"]).upper()
        except Exception:
            log.exception("PromptsTable._uses_legacy_integer_id failed")
            return False

    def _coerce_prompt_id(self, db, prompt_id: str):
        if not self._uses_legacy_integer_id(db):
            return prompt_id

        if isinstance(prompt_id, str) and prompt_id.strip().isdigit():
            return int(prompt_id.strip())

        return prompt_id

    def _next_legacy_prompt_id(self, db) -> int:
        result = db.execute(text('SELECT COALESCE(MAX(id), 0) + 1 FROM "prompt"'))
        return int(result.scalar() or 1)

    def build_prompt(self, db, user_id: str, form_data: PromptForm, now: int) -> Prompt:
        """Build a new row without committing the caller's transaction."""
        prompt_id = (
            self._next_legacy_prompt_id(db)
            if self._uses_legacy_integer_id(db)
            else str(uuid.uuid4())
        )

        result = Prompt(
            id=prompt_id,
            user_id=user_id,
            command=self._normalize_command(form_data.command),
            name=form_data.name,
            content=form_data.content,
            data=form_data.data,
            meta=form_data.meta,
            tags=form_data.tags,
            is_active=form_data.is_active if form_data.is_active is not None else True,
            access_control=form_data.access_control,
            created_at=now,
            updated_at=now,
        )
        # Legacy compat fields
        result.title = form_data.name
        result.timestamp = now
        return result

    def insert_new_prompt(
        self, user_id: str, form_data: PromptForm
    ) -> Optional[PromptModel]:
        now = int(time.time())

        try:
            with get_db() as db:
                result = self.build_prompt(db, user_id, form_data, now)
                db.add(result)
                db.commit()
                db.refresh(result)
                if result:
                    return self._to_prompt_model(result)
                return None
        except Exception:
            log.exception("Failed to insert prompt %s", form_data.command)
            return None

    def get_prompt_by_id(self, prompt_id: str) -> Optional[PromptModel]:
        try:
            with get_db() as db:
                prompt = (
                    db.query(Prompt)
                    .filter_by(id=self._coerce_prompt_id(db, prompt_id))
                    .first()
                )
                if prompt:
                    return self._to_prompt_model(prompt)
                return None
        except Exception:
            log.exception("PromptsTable.get_prompt_by_id failed (prompt_id=%s)", prompt_id)
            return None

    def get_prompt_by_command(self, command: str) -> Optional[PromptModel]:
        try:
            with get_db() as db:
                candidates = self._command_candidates(command)
                if not candidates:
                    return None
                prompt = db.query(Prompt).filter(Prompt.command.in_(candidates)).first()
                if prompt:
                    return self._to_prompt_model(prompt)
                return None
        except Exception:
            log.exception("PromptsTable.get_prompt_by_command failed (command=%s)", command)
            return None

    def get_prompts(self) -> list[PromptUserResponse]:
        with get_db() as db:
            prompts = []
            for prompt in db.query(Prompt).order_by(Prompt.updated_at.desc()).all():
                user = Users.get_user_by_id(prompt.user_id)
                prompts.append(
                    PromptUserResponse.model_validate(
                        {
                            **self._to_prompt_model(prompt).model_dump(),
                            "user": user.model_dump() if user else None,
                        }
                    )
                )
            return prompts

    def get_prompts_paginated(
        self,
        page: int = 1,
        limit: int = 30,
        order_by: str = "updated_at",
    ) -> PromptListResponse:
        with get_db() as db:
            query = db.query(Prompt)

            if order_by == "name":
                query = query.order_by(Prompt.name)
            elif order_by == "created_at":
                query = query.order_by(Prompt.created_at.desc())
            else:
                query = query.order_by(Prompt.updated_at.desc())

            total = query.count()
            offset = (page - 1) * limit
            items_raw = query.offset(offset).limit(limit).all()

            items = []
            for prompt in items_raw:
                user = Users.get_user_by_id(prompt.user_id)
                items.append(
                    PromptUserResponse.model_validate(
                        {
                            **self._to_prompt_model(prompt).model_dump(),
                            "user": user.model_dump() if user else None,
                        }
                    )
                )
            return PromptListResponse(items=items, total=total)

    def get_prompts_by_user_id(
        self, user_id: str, permission: str = "write"
    ) -> list[PromptUserResponse]:
        prompts = self.get_prompts()
        return [
            prompt
            for prompt in prompts
            if prompt.user_id == user_id
            or has_access(user_id, permission, prompt.access_control)
        ]

    def update_prompt_by_id(
        self, prompt_id: str, form_data: PromptForm
    ) -> Optional[PromptModel]:
        try:
            with get_db() as db:
                prompt = (
                    db.query(Prompt)
                    .filter_by(id=self._coerce_prompt_id(db, prompt_id))
                    .first()
                )
                if not prompt:
                    return None

                prompt.name = form_data.name
                prompt.command = self._normalize_command(form_data.command) or prompt.command
                prompt.content = form_data.content
                prompt.access_control = form_data.access_control

                if form_data.data is not None:
                    prompt.data = form_data.data
                if form_data.meta is not None:
                    prompt.meta = form_data.meta
                if form_data.tags is not None:
                    prompt.tags = form_data.tags
                if form_data.is_active is not None:
                    prompt.is_active = form_data.is_active

                now = int(time.time())
                prompt.updated_at = now
                prompt.title = form_data.name
                prompt.timestamp = now

                db.commit()
                return self._to_prompt_model(prompt)
        except Exception:
            log.exception("PromptsTable.update_prompt_by_id failed (prompt_id=%s)", prompt_id)
            return None

    def update_prompt_by_command(
        self, command: str, form_data: PromptForm
    ) -> Optional[PromptModel]:
        """Legacy command-based update for backward compatibility."""
        try:
            with get_db() as db:
                candidates = self._command_candidates(command)
                if not candidates:
                    return None
                prompt = db.query(Prompt).filter(Prompt.command.in_(candidates)).first()
                if not prompt:
                    return None

                prompt.name = form_data.name
                prompt.command = self._normalize_command(form_data.command) or prompt.command
                prompt.content = form_data.content
                prompt.access_control = form_data.access_control

                if form_data.data is not None:
                    prompt.data = form_data.data
                if form_data.meta is not None:
                    prompt.meta = form_data.meta
                if form_data.tags is not None:
                    prompt.tags = form_data.tags
                if form_data.is_active is not None:
                    prompt.is_active = form_data.is_active

                now = int(time.time())
                prompt.updated_at = now
                prompt.title = form_data.name
                prompt.timestamp = now

                db.commit()
                return self._to_prompt_model(prompt)
        except Exception:
            log.exception("PromptsTable.update_prompt_by_command failed (command=%s)", command)
            return None

    def update_prompt_meta_by_id(
        self, prompt_id: str, form_data: PromptMetaForm
    ) -> Optional[PromptModel]:
        try:
            with get_db() as db:
                prompt = (
                    db.query(Prompt)
                    .filter_by(id=self._coerce_prompt_id(db, prompt_id))
                    .first()
                )
                if not prompt:
                    return None

                if form_data.meta is not None:
                    prompt.meta = form_data.meta
                if form_data.tags is not None:
                    prompt.tags = form_data.tags

                prompt.updated_at = int(time.time())
                db.commit()
                return self._to_prompt_model(prompt)
        except Exception:
            log.exception("PromptsTable.update_prompt_meta_by_id failed (prompt_id=%s)", prompt_id)
            return None

    def mark_used(self, prompt_id: str, now: Optional[int] = None) -> bool:
        """Counts one use in meta.used ({"n", "at"}). Not an edit: updated_at stays."""
        try:
            with get_db() as db:
                prompt = (
                    db.query(Prompt)
                    .filter_by(id=self._coerce_prompt_id(db, prompt_id))
                    .first()
                )
                if not prompt:
                    return False
                meta = dict(prompt.meta) if isinstance(prompt.meta, dict) else {}
                used = meta.get("used") if isinstance(meta.get("used"), dict) else {}
                count = used.get("n") if type(used.get("n")) is int else 0
                prompt.meta = {**meta, "used": {"n": count + 1, "at": int(now or time.time())}}
                db.commit()
                return True
        except Exception:
            log.exception("PromptsTable.mark_used failed (prompt_id=%s)", prompt_id)
            return False

    def toggle_prompt_by_id(
        self, prompt_id: str, is_active: bool
    ) -> Optional[PromptModel]:
        try:
            with get_db() as db:
                prompt = (
                    db.query(Prompt)
                    .filter_by(id=self._coerce_prompt_id(db, prompt_id))
                    .first()
                )
                if not prompt:
                    return None
                prompt.is_active = is_active
                prompt.updated_at = int(time.time())
                db.commit()
                return self._to_prompt_model(prompt)
        except Exception:
            log.exception("PromptsTable.toggle_prompt_by_id failed (prompt_id=%s)", prompt_id)
            return None

    def toggle_prompt_by_command(
        self, command: str, is_active: bool
    ) -> Optional[PromptModel]:
        """Legacy command-based toggle."""
        try:
            with get_db() as db:
                candidates = self._command_candidates(command)
                if not candidates:
                    return None
                prompt = db.query(Prompt).filter(Prompt.command.in_(candidates)).first()
                if not prompt:
                    return None
                prompt.is_active = is_active
                prompt.updated_at = int(time.time())
                db.commit()
                return self._to_prompt_model(prompt)
        except Exception:
            log.exception("PromptsTable.toggle_prompt_by_command failed (command=%s)", command)
            return None

    def delete_prompt_by_id(self, prompt_id: str) -> bool:
        try:
            with get_db() as db:
                db.query(Prompt).filter_by(id=self._coerce_prompt_id(db, prompt_id)).delete()
                db.commit()
                return True
        except Exception:
            log.exception("PromptsTable.delete_prompt_by_id failed (prompt_id=%s)", prompt_id)
            return False

    def delete_prompt_by_command(self, command: str) -> bool:
        try:
            with get_db() as db:
                candidates = self._command_candidates(command)
                if not candidates:
                    return False
                db.query(Prompt).filter(Prompt.command.in_(candidates)).delete()
                db.commit()
                return True
        except Exception:
            log.exception("PromptsTable.delete_prompt_by_command failed (command=%s)", command)
            return False

    def delete_prompts_by_user_id(self, user_id: str) -> bool:
        try:
            with get_db() as db:
                db.query(Prompt).filter_by(user_id=user_id).delete()
                db.commit()
                return True
        except Exception:
            log.exception("PromptsTable.delete_prompts_by_user_id failed (user_id=%s)", user_id)
            return False


Prompts = PromptsTable()
