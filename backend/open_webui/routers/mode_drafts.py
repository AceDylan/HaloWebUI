"""Manual cross-device snapshots. Restoring one never starts a run."""
import json
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError

from open_webui.internal.db import get_db
from open_webui.models.files import File
from open_webui.models.mode_drafts import ModeDraft
from open_webui.utils.auth import get_verified_user

router = APIRouter()
Mode = Literal["answer", "discuss"]


class DraftFile(BaseModel):
    id: str = Field(pattern=r"^[\w-]{1,128}$")
    name: str
    type: Literal["image", "file"]


class DraftOrigin(BaseModel):
    kind: Literal["chat", "answer", "discuss", "team", "studio"]
    id: str
    title: str


class DraftSeat(BaseModel):
    model: str
    role: str
    assist: Optional[Literal["auto", "pick", "generic"]] = None
    assistant: Optional[str] = None
    assistantName: Optional[str] = None
    duty: Optional[str] = None


class DraftAssistant(BaseModel):
    ref: str
    name: str


class DraftOptions(BaseModel):
    mode: Optional[Literal["roundtable", "compare", "debate", "review", "brainstorm"]] = None
    seats: Optional[list[DraftSeat]] = None
    rounds: Optional[int] = None
    moderator: Optional[str] = None
    autoMatch: Optional[bool] = None
    smart: Optional[bool] = None
    research: Optional[bool] = None
    memory: Optional[bool] = None
    localInspect: Optional[bool] = None
    deep: Optional[bool] = None
    planner: Optional[str] = None
    chosen: Optional[DraftAssistant] = None


class DraftData(BaseModel):
    question: str
    background: str
    origin: Optional[DraftOrigin] = None
    files: list[DraftFile] = Field(max_length=4)
    options: DraftOptions


class SaveDraft(BaseModel):
    expected_revision: Optional[str]
    draft: DraftData


def conflict():
    return HTTPException(409, "账号草稿已在另一处更新，请查看最新草稿后再操作")


def missing_files(db, user_id, data):
    ids = [f["id"] for f in data["files"]]
    if not ids:
        return []
    found = {row[0] for row in db.query(File.id).filter(File.user_id == user_id, File.id.in_(ids))}
    return [key for key in ids if key not in found]


@router.get("/{mode}")
def read_draft(mode: Mode, user=Depends(get_verified_user)):
    with get_db() as db:
        row = db.get(ModeDraft, (user.id, mode))
        if row is None:
            return None
        return {"revision": row.revision, "draft": row.data, "missing_files": missing_files(db, user.id, row.data)}


@router.put("/{mode}")
def save_draft(mode: Mode, form: SaveDraft, user=Depends(get_verified_user)):
    data = form.draft.model_dump(exclude_unset=True)
    if len(json.dumps(data, ensure_ascii=False).encode()) > 512 * 1024:
        raise HTTPException(413, "草稿超过 512 KB，请缩短后再保存")
    revision = uuid.uuid4().hex
    with get_db() as db:
        if missing_files(db, user.id, data):
            raise HTTPException(400, "部分附件已不可用，请移除或重新上传后保存")
        if form.expected_revision is None:
            db.add(ModeDraft(user_id=user.id, mode=mode, revision=revision, data=data))
        else:
            updated = db.query(ModeDraft).filter_by(user_id=user.id, mode=mode, revision=form.expected_revision).update(
                {"revision": revision, "data": data})
            if not updated:
                raise conflict()
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raise conflict()
    return {"revision": revision, "draft": data, "missing_files": []}


@router.delete("/{mode}")
def forget_draft(mode: Mode, revision: str, user=Depends(get_verified_user)):
    with get_db() as db:
        if not db.query(ModeDraft).filter_by(user_id=user.id, mode=mode, revision=revision).delete():
            raise conflict()
        db.commit()
    return True
