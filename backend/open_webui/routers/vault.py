"""Obsidian 笔记 for the composer (utils/vault_notes.py) and manual conclusion saves.

Admin only: the vault is the owner's private notes.

GET  /api/v1/vault/notes?q= — matching notes (newest without q); scope=video_ideas limits the search folder
GET  /api/v1/vault/note?path= — one note's text, to attach to a message
POST /api/v1/vault/save — save a finished 精答/讨论台 conclusion via Hermes vault-archive.py
"""

import asyncio
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from open_webui.models.agent_teams import AgentTeams
from open_webui.utils.agent_teams import TeamsError, hermes_call, hermes_target
from open_webui.utils.auth import get_admin_user
from open_webui.utils.vault_notes import VaultError, read_note, search_notes, team_vault_mode, vault_dir

router = APIRouter()


class SaveVaultSource(BaseModel):
    title: Optional[str] = Field(default="", max_length=200)
    url: Optional[str] = Field(default="", max_length=600)


class SaveVaultNoteForm(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    content: str = Field(..., min_length=1, max_length=36000)
    category: Literal["knowledge", "travel", "video", "inbox"] = "knowledge"
    question: Optional[str] = Field(default="", max_length=1200)
    source_kind: Literal["answer", "discuss", "chat", "team"] = "answer"
    source_id: Optional[str] = Field(default="", max_length=120)
    sources: list[SaveVaultSource] = Field(default_factory=list, max_length=12)
    illustration_url: Optional[str] = Field(default="", max_length=600)
    idempotency_key: Optional[str] = Field(default="", max_length=160)
    archive_protocol: Optional[Literal[2]] = None
    confirm_revision: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{64}$")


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
    if form_data.source_kind == "team":
        team = AgentTeams.get(form_data.source_id or "", user.id)
        if team is None:
            raise HTTPException(status_code=404, detail="协作任务不存在")
        if team_vault_mode(team.meta) != "legacy":
            raise HTTPException(status_code=403, detail="本次协作已关闭 Obsidian 写回")
    try:
        target = await hermes_target(request, user)
        return await hermes_call(
            target,
            "POST",
            "/vault-save",
            json_body=form_data.model_dump(),
            timeout=30,
        )
    except TeamsError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)
