"""Lazy migration of private templates and user-specific prompt attachments."""

import hashlib
import logging
import uuid
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError

from open_webui.internal.db import get_db
from open_webui.models.files import File
from open_webui.models.mode_drafts import ModeDraft
from open_webui.models.prompts import Prompt, PromptAttachment, PromptForm, Prompts

log = logging.getLogger(__name__)
PRIVATE_DATA_KEYS = ("files", "source", "migrated_from")


def _legacy_form(mode, data, command):
    parts = []
    if data.get("directory", "").strip():
        parts.append("工作目录：" + data["directory"])
    if data.get("text", "").strip():
        parts.append(data["text"])
    if data.get("delivery", "").strip():
        parts.append("交付要求：" + data["delivery"])
    return PromptForm(
        command=command,
        name=data["title"],
        content="\n".join(parts) or data["title"],
        access_control={},
        data={
            "files": data.get("files", []),
            "dispatch": data.get("dispatch", ""),
            "migrated_from": mode,
        },
    )


def _migrate_one(user_id, mode, revision, data):
    legacy_id = mode.split(":", 1)[1]
    command = "tpl-" + hashlib.sha256(f"{user_id}:{legacy_id}".encode()).hexdigest()[:10]
    form = _legacy_form(mode, data, command)
    with get_db() as db:
        # A legacy command may still be stored with its leading slash.
        if db.query(Prompt.id).filter_by(command="/" + command).first():
            form.command = "tpl-" + uuid.uuid4().hex[:8]
        prompt = Prompts.build_prompt(db, user_id, form, data["at"])
        db.add(prompt)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            current = db.get(ModeDraft, (user_id, mode))
            if (
                not current
                or current.revision != revision
                or current.data.get("migrated_prompt_id")
            ):
                return False
            prompt = db.query(Prompt).filter_by(command=form.command, user_id=user_id).first()
            if not prompt or (prompt.data or {}).get("migrated_from") != mode:
                form.command = "tpl-" + uuid.uuid4().hex[:8]
                prompt = Prompts.build_prompt(db, user_id, form, data["at"])
                db.add(prompt)
                db.flush()

        # An old client may have edited/deleted the template after our initial read.
        changed = (
            db.query(ModeDraft)
            .filter_by(user_id=user_id, mode=mode, revision=revision)
            .update(
                {
                    "data": {**data, "migrated_prompt_id": str(prompt.id)},
                    "revision": uuid.uuid4().hex,
                }
            )
        )
        if not changed:
            db.rollback()
            return False
        db.commit()
        return True


def migrate_user_legacy_templates(user_id: str) -> int:
    try:
        with get_db() as db:
            pending = (
                db.query(ModeDraft.mode, ModeDraft.revision, ModeDraft.data)
                .filter(
                    ModeDraft.user_id == user_id,
                    ModeDraft.mode.like("template:%"),
                    ModeDraft.data["migrated_prompt_id"].as_string().is_(None),
                )
                .all()
            )
    except Exception as exc:
        log.warning("Template lookup failed (%s)", type(exc).__name__)
        return 0

    migrated = 0
    for mode, revision, data in pending:
        try:
            if _migrate_one(user_id, mode, revision, data):
                migrated += 1
        except Exception as exc:
            # SQL errors can include private content in their parameter dumps.
            log.warning(
                "Template migration failed for revision %s (%s)", revision, type(exc).__name__
            )
    return migrated


def resolve_legacy_template(user_id: str, legacy_id: str) -> Optional[str]:
    migrate_user_legacy_templates(user_id)
    mode = "template:" + legacy_id
    with get_db() as db:
        row = db.get(ModeDraft, (user_id, mode))
        prompt_id = row.data.get("migrated_prompt_id") if row else None
    if prompt_id:
        prompt = Prompts.get_prompt_by_id(str(prompt_id))
        # Legacy integer IDs can be reused after a deletion.
        if (
            prompt
            and prompt.user_id == user_id
            and (prompt.data or {}).get("migrated_from") == mode
        ):
            return prompt.id
    return None


def validate_and_normalize_prompt_data(user, data, existing_prompt=None) -> Optional[dict]:
    if data is None:
        return None
    result = dict(data)
    dispatch = result.get("dispatch", "")
    if not isinstance(dispatch, str) or len(dispatch) > 64:
        raise HTTPException(400, "执行器须为不超过 64 个字符的字符串")

    if existing_prompt is not None and existing_prompt.user_id != user.id:
        if "files" in result:
            raise HTTPException(400, "只有提示词所有者可设置附件")
        original = existing_prompt.data or {}
        for key in PRIVATE_DATA_KEYS:
            result.pop(key, None)
            if key in original:
                result[key] = original[key]
    elif "files" in result:
        keys = result["files"]
        if not isinstance(keys, list) or not all(isinstance(key, str) for key in keys):
            raise HTTPException(400, "附件须为文件 ID 数组")
        keys = list(dict.fromkeys(keys))
        if len(keys) > 8:
            raise HTTPException(400, "最多添加 8 个附件")
        if keys:
            with get_db() as db:
                count = db.query(File.id).filter(File.user_id == user.id, File.id.in_(keys)).count()
                if count != len(keys):
                    raise HTTPException(400, "附件已失效，请重新上传")
        result["files"] = keys
    return result


def _attachments_by_id(user_id, ids):
    if not ids:
        return {}
    with get_db() as db:
        labels = {
            mode[5:]: data.get("name")
            for mode, data in db.query(ModeDraft.mode, ModeDraft.data).filter(
                ModeDraft.user_id == user_id, ModeDraft.mode.in_(["file:" + key for key in ids])
            )
        }
        files = db.query(File.id, File.filename, File.meta).filter(
            File.user_id == user_id, File.id.in_(ids)
        )
        attachments = {}
        for row in files:
            meta = row.meta if isinstance(row.meta, dict) else {}
            attachments[row.id] = PromptAttachment(
                id=row.id,
                name=labels.get(row.id) or row.filename,
                original=row.filename,
                size=meta.get("size") if isinstance(meta.get("size"), int) else None,
                mime=meta.get("content_type") or "",
            )
        return attachments


def hydrate_prompts_for_user(prompts, user):
    def file_ids(prompt):
        keys = (prompt.data or {}).get("files")
        if prompt.user_id != user.id or not isinstance(keys, list):
            return []
        return [key for key in keys if isinstance(key, str)]

    by_id = _attachments_by_id(user.id, {key for prompt in prompts for key in file_ids(prompt)})
    result = []
    for prompt in prompts:
        data = prompt.data
        if prompt.user_id != user.id and data is not None:
            data = {k: v for k, v in data.items() if k not in PRIVATE_DATA_KEYS}
        keys = file_ids(prompt)
        attachments = [by_id[key] for key in keys if key in by_id]
        result.append(
            prompt.model_copy(
                update={
                    "data": data,
                    "attachments": attachments,
                    "missing_file_count": len(keys) - len(attachments),
                }
            )
        )
    return result
