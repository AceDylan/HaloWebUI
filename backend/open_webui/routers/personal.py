"""Private workspace. Never use the administrator's all-users file listing here."""
import time
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError

from open_webui.internal.db import get_db
from open_webui.models.agent_teams import AgentTeam
from open_webui.models.chats import Chat
from open_webui.models.files import File
from open_webui.models.folders import Folder
from open_webui.models.mode_drafts import ModeDraft
from open_webui.models.notes import Note
from open_webui.models.prompts import Prompt
from open_webui.utils.access_control import has_access
from open_webui.utils.auth import get_verified_user
from open_webui.utils.prompt_migration import migrate_user_legacy_templates, resolve_legacy_template

router = APIRouter()


def owner_files(db, owner):
    return db.query(File.id, File.filename, File.meta, File.created_at).filter(File.user_id == owner)


def describe(row, label=None):
    meta = row.meta if isinstance(row.meta, dict) else {}
    data = meta.get("data") if isinstance(meta.get("data"), dict) else {}
    label = label or {}
    return {"id": row.id, "name": label.get("name") or row.filename, "original": row.filename,
            "favorite": bool(label.get("favorite")), "size": meta.get("size"),
            "mime": meta.get("content_type") or "", "created": row.created_at,
            "generated": bool(data.get("source") or data.get("model") or meta.get("model")),
            "chat": data.get("chat_id") if isinstance(data.get("chat_id"), str) else None}


@router.get("/files")
def library(q: str = Query("", max_length=256), offset: int = Query(0, ge=0),
            limit: int = Query(36, ge=1, le=80), favorite: bool = False,
            item: str = Query("", max_length=128), order: Literal["recent", "oldest"] = "recent",
            kind: Literal["", "image", "video", "audio", "document", "archive"] = "",
            origin: Literal["", "generated", "upload"] = "", user=Depends(get_verified_user)):
    with get_db() as db:
        labels = {key[5:]: data for key, data in db.query(ModeDraft.mode, ModeDraft.data).filter(
            ModeDraft.user_id == user.id, ModeDraft.mode.like("file:%"))}
        rows = owner_files(db, user.id)
        # A permalink must still work after a rename or when the hit has moved off page one.
        target = rows.filter(File.id == item).first() if item else None
        preview = describe(target, labels.get(item)) if target else None
        term = q.strip().casefold()
        if term:
            aliases = [k for k, v in labels.items() if term in v.get("name", "").casefold()]
            rows = rows.filter(or_(func.lower(File.filename).contains(term, autoescape=True), File.id.in_(aliases)))
        if favorite:
            rows = rows.filter(File.id.in_([k for k, v in labels.items() if v.get("favorite")]))
        items = []
        total = size = 0
        ordering = (File.created_at, File.id) if order == "oldest" else (File.created_at.desc(), File.id.desc())
        for row in rows.order_by(*ordering).yield_per(128):
            info = describe(row, labels.get(row.id))
            if origin and info["generated"] != (origin == "generated"):
                continue
            mime = info["mime"].partition("/")[0]
            group = mime if mime in ("image", "video", "audio") else (
                "archive" if row.filename.lower().endswith((".zip", ".rar", ".tar", ".gz", ".7z", ".xz")) else "document")
            if kind and kind != group:
                continue
            if offset <= total < offset + limit:
                items.append(info)
            total += 1
            if isinstance(info["size"], int):
                size += info["size"]
        returned = [*items, preview] if preview else items
        ids = [i["chat"] for i in returned if i["chat"]]
        visible = {v[0] for v in db.query(Chat.id).filter(Chat.user_id == user.id, Chat.id.in_(ids))} if ids else set()
        for entry in returned:
            if entry["chat"] not in visible:
                entry["chat"] = None
        return {"items": items, "total": total, "bytes": size, "preview": preview}


class Label(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=80)
    name: Optional[str] = Field(None, max_length=200)
    favorite: Optional[bool] = None


@router.patch("/files")
def label_files(form: Label, user=Depends(get_verified_user)):
    ids = set(form.ids)
    if form.name is not None and (len(ids) != 1 or any(c in form.name for c in "/\\\n\r")):
        raise HTTPException(400, "请逐个修改显示名称，不能含路径")
    with get_db() as db:
        if owner_files(db, user.id).filter(File.id.in_(ids)).count() != len(ids):
            raise HTTPException(404, "文件已失效，请重新上传或返回原任务")
        for key in ids:
            row = db.get(ModeDraft, (user.id, "file:" + key))
            if not row:
                row = ModeDraft(user_id=user.id, mode="file:" + key, data={})
                db.add(row)
            row.revision = uuid.uuid4().hex
            row.data = {**row.data, **form.model_dump(exclude={"ids"}, exclude_none=True)}
        db.commit()
    return True


class Snapshot(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    text: str = Field(max_length=64000)
    models: list[str] = Field(default_factory=list, max_length=8)
    dispatch: str = Field("", max_length=64)
    files: list[str] = Field(default_factory=list, max_length=8)
    directory: str = Field("", max_length=500)
    delivery: str = Field("", max_length=500)
    origin: str = Field("", max_length=128)
    device: str = Field("", max_length=32)
    device_id: str = Field("", max_length=64)
    auto: bool = False


class Write(BaseModel):
    expected: Optional[str]
    value: Snapshot


Category = Literal["chat", "video", "template", "project", "studio", "teams"]


def _saved_rows(db, user_id, category):
    rows = db.query(ModeDraft).filter(
        ModeDraft.user_id == user_id, ModeDraft.mode.like(category + ":%")
    )
    if category == "template":
        rows = rows.filter(ModeDraft.data["migrated_prompt_id"].as_string().is_(None))
    elif category == "chat":
        # Filter before the search limit so orphaned drafts never crowd out live ones.
        origin = ModeDraft.data["origin"].as_string()
        rows = rows.filter(or_(
            ModeDraft.data["auto"].as_boolean().is_not(True),
            func.coalesce(origin, "") == "",
            origin.in_(db.query(Chat.id).filter(Chat.user_id == user_id)),
        ))
    return rows.order_by(ModeDraft.data["at"].as_integer().desc(), ModeDraft.mode)


def _search_prompts(db, user_id, term):
    rows = db.query(
        Prompt.id, Prompt.name, Prompt.command, Prompt.content, Prompt.tags,
        Prompt.user_id, Prompt.access_control,
    ).filter(Prompt.is_active.is_(True)).order_by(Prompt.updated_at.desc(), Prompt.id)
    hits = []
    # SQLite stores non-ASCII JSON tags escaped. Match decoded values instead.
    for row in rows.yield_per(128):
        fields = (row.name, row.command, row.content, *(row.tags or []))
        if not any(term in str(value).casefold() for value in fields if value):
            continue
        if row.user_id != user_id:
            # Avoid looking up group memberships for every private template.
            if row.access_control is not None and not row.access_control.get("read"):
                continue
            if not has_access(user_id, "read", row.access_control):
                continue
        hits.append({"kind": "prompt", "id": str(row.id), "title": row.name})
        if len(hits) == 6:
            break
    return hits


@router.get("/search")
def search_work(q: str = Query(min_length=1, max_length=256), user=Depends(get_verified_user)):
    """Return small hits only. Full draft text, execution settings and files stay in the editor."""
    term = q.strip().lower()
    if not term:
        return []
    migrate_user_legacy_templates(user.id)
    with get_db() as db:
        folders = db.query(Folder.id, Folder.name).filter(
            Folder.user_id == user.id, func.lower(Folder.name).contains(term, autoescape=True)
        ).order_by(Folder.updated_at.desc(), Folder.id).limit(6)
        hits = [{"kind": "projects", "id": key, "title": name} for key, name in folders]
        hits.extend(_search_prompts(db, user.id, term.casefold()))
        kept = db.query(ModeDraft.mode, ModeDraft.data["title"].as_string()).filter(
            ModeDraft.user_id == user.id, ModeDraft.mode.like("page:%"),
            func.lower(ModeDraft.data["title"].as_string()).contains(term, autoescape=True),
        ).order_by(ModeDraft.data["at"].as_integer().desc()).limit(6)
        hits.extend({"kind": "pages", "id": mode.split(":", 1)[1], "title": title} for mode, title in kept)
        fields = ("title", "text", "directory", "delivery")
        matches = _saved_rows(db, user.id, "chat").with_entities(
            ModeDraft.mode, ModeDraft.data["title"].as_string()
        ).filter(or_(*(
            func.lower(ModeDraft.data[field].as_string()).contains(term, autoescape=True)
            for field in fields
        ))).limit(6)
        hits.extend({"kind": "chat", "id": mode.split(":", 1)[1], "title": title}
                    for mode, title in matches)
        return hits


@router.get("/legacy-template/{legacy_id}")
def legacy_template(legacy_id: str, user=Depends(get_verified_user)):
    return {"prompt_id": resolve_legacy_template(user.id, legacy_id)}


def _snapshot_files(db, user_id, rows):
    ids = {key for row in rows for key in row.data.get("files", [])}
    if not ids:
        return {}
    labels = {mode[5:]: data for mode, data in db.query(ModeDraft.mode, ModeDraft.data).filter(
        ModeDraft.user_id == user_id, ModeDraft.mode.in_(["file:" + key for key in ids])
    )}
    files = owner_files(db, user_id).filter(File.id.in_(ids))
    return {f.id: describe(f, labels.get(f.id)) for f in files}


def _serialize_snapshot(row, files_by_id):
    data = {"device_id": "", "auto": False, **row.data}
    return {
        **data, "id": row.mode.split(":", 1)[1], "revision": row.revision,
        "attachments": [files_by_id[key] for key in data.get("files", []) if key in files_by_id],
    }


@router.get("/saved/{category}")
def snapshots(category: Category, user=Depends(get_verified_user)):
    with get_db() as db:
        rows = _saved_rows(db, user.id, category).all()
        files = _snapshot_files(db, user.id, rows)
        return [_serialize_snapshot(row, files) for row in rows]


@router.get("/saved/{category}/{key}")
def snapshot(category: Category, key: str = Path(min_length=1, max_length=128),
             user=Depends(get_verified_user)):
    with get_db() as db:
        row = _saved_rows(db, user.id, category).filter_by(mode=category + ":" + key).first()
        if not row:
            return None
        return _serialize_snapshot(row, _snapshot_files(db, user.id, [row]))


def stale():
    return HTTPException(409, "另一台设备已更改，请刷新后选择版本。本地内容已保留。")


@router.put("/saved/{category}/{key}")
def save_snapshot(category: Category, key: str, form: Write, user=Depends(get_verified_user)):
    value = form.value.model_dump()
    value["at"] = int(time.time())
    if not key or len(key) > 128 or len(form.model_dump_json().encode()) > 300000:
        raise HTTPException(413, "内容过长")
    mode = category + ":" + key
    revision = uuid.uuid4().hex
    with get_db() as db:
        if category == "project" and not db.query(Folder.id).filter_by(id=key, user_id=user.id).first():
            raise HTTPException(404, "分组不存在")
        ids = set(value["files"])
        if ids and owner_files(db, user.id).filter(File.id.in_(ids)).count() != len(ids):
            raise HTTPException(400, "附件已失效，请重新上传")
        if form.expected is None:
            db.add(ModeDraft(user_id=user.id, mode=mode, revision=revision, data=value))
        else:
            current = db.query(ModeDraft).filter_by(user_id=user.id, mode=mode, revision=form.expected)
            if category == "template":
                current = current.filter(ModeDraft.data["migrated_prompt_id"].as_string().is_(None))
            if not current.update({"revision": revision, "data": value}, synchronize_session=False):
                raise stale()
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raise stale()
    return {"revision": revision}


@router.delete("/saved/{category}/{key}")
def forget(category: Category, key: str, revision: str, user=Depends(get_verified_user)):
    with get_db() as db:
        if not db.query(ModeDraft).filter_by(user_id=user.id, mode=category + ":" + key, revision=revision).delete():
            raise stale()
        db.commit()
    return True


@router.get("/projects/{key}")
def project(key: str, user=Depends(get_verified_user)):
    with get_db() as db:
        folder = db.query(Folder).filter_by(id=key, user_id=user.id).first()
        if not folder:
            raise HTTPException(404, "找不到分组")
        scope = {key}
        children = db.query(Folder.id, Folder.parent_id).filter_by(user_id=user.id).all()
        while more := {i for i, parent in children if parent in scope} - scope:
            scope.update(more)
        chats = db.query(Chat.id, Chat.title).filter(Chat.user_id == user.id, Chat.folder_id.in_(scope))
        teams = db.query(AgentTeam.id, AgentTeam.title, AgentTeam.status).filter(
            AgentTeam.user_id == user.id, AgentTeam.chat_id.in_(chats.with_entities(Chat.id)))
        notes = db.query(Note.id, Note.title).filter(Note.user_id == user.id, Note.title.contains(folder.name, autoescape=True))
        linked = owner_files(db, user.id).filter(File.meta["data"]["chat_id"].as_string().in_(chats.with_entities(Chat.id)))
        files = linked.order_by(File.created_at.desc(), File.id.desc()).limit(100).all()
        labels = {k[5:]: v for k, v in db.query(ModeDraft.mode, ModeDraft.data).filter(
            ModeDraft.user_id == user.id, ModeDraft.mode.in_(["file:" + f.id for f in files]))}
        return {"chats": [dict(r._mapping) for r in chats.order_by(Chat.updated_at.desc()).limit(100)],
                "teams": [dict(r._mapping) for r in teams.order_by(AgentTeam.updated_at.desc()).limit(100)],
                "notes": [dict(r._mapping) for r in notes.order_by(Note.updated_at.desc()).limit(50)],
                "files": [describe(f, labels.get(f.id)) for f in files]}
