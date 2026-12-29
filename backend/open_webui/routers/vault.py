"""Obsidian 笔记 for the composer (utils/vault_notes.py) and manual conclusion saves.

Admin only: the vault is the owner's private notes.

GET  /api/v1/vault/notes?q= — matching notes (newest without q); scope=video_ideas limits the search folder
GET  /api/v1/vault/note?path= — one note's text, to attach to a message
POST /api/v1/vault/save — save a finished 精答/讨论台 conclusion via Hermes vault-archive.py
GET  /api/v1/vault/journal — today's 日志 and the days before it (?before=DAY: further back)
POST /api/v1/vault/journal — add an entry to today's 日志, or an earlier day's (one note a day) via Hermes vault-archive.py
"""

import asyncio
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from open_webui.models.agent_teams import AgentTeams
from open_webui.utils.agent_team_outputs import TEAM_NOTE_MAX_CHARS, TEAM_NOTE_TOO_LONG
from open_webui.utils.agent_teams import TeamsError, hermes_call, hermes_target
from open_webui.utils.auth import get_admin_user
from open_webui.utils.vault_notes import VaultError, journal_days, read_note, search_notes, team_vault_mode, vault_dir

router = APIRouter()


class SaveVaultSource(BaseModel):
    title: Optional[str] = Field(default="", max_length=200)
    url: Optional[str] = Field(default="", max_length=600)


class EvidenceWeb(BaseModel):
    title: str = Field(default="", max_length=120)
    url: str = Field(min_length=1, max_length=2048)


class CitedWeb(EvidenceWeb):
    n: int = Field(ge=1, le=99)


class EvidenceNote(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    path: str = Field(min_length=1, max_length=1024)
    verificationStatus: Optional[Literal["ai_draft", "draft", "human_verified", "marked_verified", "unknown"]] = None


class ArchiveEvidence(BaseModel):
    web: list[CitedWeb] = Field(max_length=32)
    background: list[EvidenceWeb] = Field(max_length=12)
    notes: list[EvidenceNote] = Field(max_length=24)
    omitted: bool = False


class SaveVaultNoteForm(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    content: str = Field(..., min_length=1, max_length=36000)
    category: Literal["knowledge", "travel", "video", "inbox"] = "knowledge"
    question: Optional[str] = Field(default="", max_length=8000)
    source_kind: Literal["answer", "discuss", "chat", "team"] = "answer"
    source_id: Optional[str] = Field(default="", max_length=120)
    sources: list[SaveVaultSource] = Field(default_factory=list, max_length=12)
    illustration_url: Optional[str] = Field(default="", max_length=600)
    idempotency_key: Optional[str] = Field(default="", max_length=160)
    archive_protocol: Optional[Literal[2, 3]] = None
    evidence: Optional[ArchiveEvidence] = None
    confirm_revision: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{64}$")


DAY_PATTERN = r"^20\d\d-\d\d-\d\d$"


class JournalEntryForm(BaseModel):
    title: str = Field(default="", max_length=200)
    content: str = Field(..., min_length=1, max_length=32000)
    # one draft and text: saving it again after a lost answer writes nothing new
    key: str = Field(..., pattern=r"^[A-Za-z0-9_.:-]{8,160}$")
    # 补记: an earlier day; without it the entry is today's
    date: Optional[str] = Field(default=None, pattern=DAY_PATTERN)


@router.get("/journal")
async def get_journal(before: Optional[str] = Query(None, pattern=DAY_PATTERN), user=Depends(get_admin_user)):
    if vault_dir() is None:
        return {"enabled": False, "today": None, "days": [], "more": False}
    return {"enabled": True, **await asyncio.to_thread(journal_days, before=before)}


@router.post("/journal")
async def add_journal_entry(request: Request, form_data: JournalEntryForm, user=Depends(get_admin_user)):
    try:
        target = await hermes_target(request, user)
        return await hermes_call(target, "POST", "/journal", json_body=form_data.model_dump(exclude_none=True), timeout=30)
    except TeamsError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)


@router.get("/notes")
async def list_vault_notes(
    q: str = Query("", max_length=200),
    limit: int = Query(12, ge=1, le=50),
    scope: Literal["all", "video_ideas"] = "all",
    user=Depends(get_admin_user),
):
    if vault_dir() is None:
        return {"enabled": False, "notes": []}
    notes = await asyncio.to_thread(search_notes, q, limit, video_ideas_only=scope == "video_ideas")
    return {"enabled": True, "notes": notes}


@router.get("/note")
async def get_vault_note(path: str = Query(..., max_length=1024), user=Depends(get_admin_user)):
    try:
        return await asyncio.to_thread(read_note, path)
    except VaultError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


@router.post("/save")
async def save_vault_note(request: Request, form_data: SaveVaultNoteForm, user=Depends(get_admin_user)):
    rich = form_data.archive_protocol == 3
    if rich != (form_data.evidence is not None) or rich and (
        form_data.source_kind not in {"answer", "discuss"} or not form_data.source_id
    ):
        raise HTTPException(status_code=422, detail="引用归档需要完整的精答或讨论来源")
    if form_data.source_kind == "team":
        team = AgentTeams.get(form_data.source_id or "", user.id)
        if team is None:
            raise HTTPException(status_code=404, detail="协作任务不存在")
        if team_vault_mode(team.meta) != "legacy":
            raise HTTPException(status_code=403, detail="本次协作已关闭 Obsidian 写回")
        if len(form_data.content.strip()) > TEAM_NOTE_MAX_CHARS:
            raise HTTPException(status_code=422, detail=TEAM_NOTE_TOO_LONG)
    try:
        target = await hermes_target(request, user)
        return await hermes_call(
            target,
            "POST",
            "/vault-save/v3" if rich else "/vault-save",
            json_body=form_data.model_dump(),
            timeout=30,
        )
    except TeamsError as exc:
        if rich and exc.status_code in (404, 405):
            raise HTTPException(status_code=503, detail="Hermes 插件尚不支持带引用归档，请先更新插件；没有退回旧写入。")
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)
