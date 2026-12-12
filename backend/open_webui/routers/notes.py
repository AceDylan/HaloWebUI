import logging
from typing import Literal, Optional

from open_webui.models.notes import (
    NoteForm,
    NoteModel,
    NoteUpdateForm,
    NoteVersionConflict,
    Notes,
)
from open_webui.models.users import UserNameResponse
from open_webui.constants import ERROR_MESSAGES
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel
from open_webui.utils.auth import get_verified_user
from open_webui.utils.access_control import has_access
from open_webui.env import SRC_LOG_LEVELS
from open_webui.socket.main import sio

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MAIN"])

router = APIRouter()


############################
# GetNotes
############################


def _can_read_note(user, note) -> bool:
    # The common personal scope needs no group lookup for each other member's note.
    return (
        user.role == "admin"
        or note.user_id == user.id
        or (note.access_control != {} and has_access(user.id, "read", note.access_control))
    )


@router.get("/", response_model=list[NoteModel])
async def get_notes(request: Request, user=Depends(get_verified_user)):
    """List all notes visible to the current user, with content truncated at DB level."""
    return [note for note in Notes.get_notes_preview() if _can_read_note(user, note)]


############################
# CreateNote
############################


class NoteSearchPage(BaseModel):
    items: list[NoteModel]
    has_more: bool


@router.get("/search", response_model=NoteSearchPage)
def search_notes(q: str = Query(min_length=1, max_length=512), offset: int = Query(0, ge=0),
                 limit: int = Query(40, ge=1, le=100), sort: Literal["updated", "name", "created"] = "updated",
                 user=Depends(get_verified_user)):
    items, has_more = Notes.search_previews(q, offset, limit, sort, lambda note: _can_read_note(user, note))
    return NoteSearchPage(items=items, has_more=has_more)


@router.post("/create", response_model=NoteModel)
async def create_note(
    request: Request,
    form_data: NoteForm,
    user=Depends(get_verified_user),
):
    note = Notes.insert_new_note(user.id, form_data)
    if not note:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=ERROR_MESSAGES.DEFAULT("Error creating note"),
        )
    return note


############################
# GetNoteById
############################


@router.get("/{note_id}", response_model=NoteModel)
async def get_note_by_id(note_id: str, user=Depends(get_verified_user)):
    note = Notes.get_note_by_id(note_id)
    if not note:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND
        )

    if not _can_read_note(user, note):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail=ERROR_MESSAGES.ACCESS_PROHIBITED)

    return note


############################
# UpdateNoteById
############################


@router.post("/{note_id}/update", response_model=NoteModel)
async def update_note_by_id(
    note_id: str,
    form_data: NoteUpdateForm,
    user=Depends(get_verified_user),
):
    note = Notes.get_note_by_id(note_id)
    if not note:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND
        )

    if note.user_id != user.id and user.role != "admin":
        # A collaborator may edit the text, but cannot change who can read it.
        if not has_access(user.id, "write", note.access_control) or (
            "access_control" in form_data.model_fields_set
            and form_data.access_control != note.access_control
        ):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
            )

    # Older editors sent back meta.version instead of expected_version. A write
    # with neither token may only update an unversioned (revision zero) note.
    provided_meta = form_data.meta or {}
    expected = form_data.expected_version
    if expected is None:
        expected = provided_meta.get("version", 0)
    current = (note.meta or {}).get("version", 0)
    conflict = HTTPException(status.HTTP_409_CONFLICT, detail="note_version_conflict")
    if not isinstance(expected, int) or expected != current:
        raise conflict
    meta = {**(note.meta or {}), **provided_meta, "version": current + 1,
            "last_modified_by": user.id}
    try:
        updated = Notes.update_note_by_id(note_id, form_data, expected_version=expected, meta=meta)
    except NoteVersionConflict:
        raise conflict

    # A reader can lose access after joining a room. Send an invalidation, never note text.
    # The editor refetches the current contents through the authenticated read endpoint.
    await sio.emit(
        "note-events",
        {
            "note_id": note_id,
            "data": {
                "type": "content:update",
                "version": meta["version"],
            },
            "user": UserNameResponse(**user.model_dump()).model_dump(),
        },
        room=f"note:{note_id}",
    )

    return updated


############################
# DeleteNoteById
############################


@router.delete("/{note_id}/delete", response_model=bool)
async def delete_note_by_id(note_id: str, user=Depends(get_verified_user)):
    note = Notes.get_note_by_id(note_id)
    if not note:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND
        )

    if note.user_id != user.id and user.role != "admin":
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )

    return Notes.delete_note_by_id(note_id)
