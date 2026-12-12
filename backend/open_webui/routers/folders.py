import logging
import os
import shutil
import time
import uuid
from pathlib import Path
from typing import Optional
from pydantic import BaseModel, Field
import mimetypes


from open_webui.models.folders import (
    FolderScopeChanged,
    FolderDeletePreview,
    FolderForm,
    FolderModel,
    Folders,
)
from open_webui.models.chats import Chats
from open_webui.utils.chat_kinds import chat_kinds, chat_origins

from open_webui.config import UPLOAD_DIR
from open_webui.env import SRC_LOG_LEVELS
from open_webui.constants import ERROR_MESSAGES


from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse


from open_webui.utils.auth import get_admin_user, get_verified_user
from open_webui.utils.access_control import has_access, has_permission
from open_webui.models.knowledge import Knowledges
from open_webui.utils.folder_instructions import (
    MAX_MEMORY_CHARS,
    MAX_PROJECT_KNOWLEDGE,
    MAX_PROJECT_MEMORIES,
)


log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])


router = APIRouter()


############################
# Get Folders
############################


@router.get("/", response_model=list[FolderModel])
async def get_folders(user=Depends(get_verified_user)):
    folders = Folders.get_folders_by_user_id(user.id)
    # One query for every folder's list rows (it used to be one query per folder, each
    # reading the whole JSON of every chat in it).
    chats_by_folder = Chats.get_folder_chat_lists_by_user_id(
        [folder.id for folder in folders], user.id
    )
    # the sidebar marks a chat in a folder as it does in the list (精答, 讨论, 协作, 生图)
    chat_ids = [chat.id for chats in chats_by_folder.values() for chat in chats]
    kinds = chat_kinds(user.id, chat_ids)
    # and where an imported chat came from (Telegram / QQ / CLI)
    origins = chat_origins(user.id, chat_ids)

    return [
        {
            **folder.model_dump(),
            "items": {
                "chats": [
                    {
                        "title": chat.title,
                        "id": chat.id,
                        "folder_id": chat.folder_id,
                        "assistant_id": chat.assistant_id,
                        "kind": kinds.get(chat.id),
                        "origin": origins.get(chat.id),
                    }
                    for chat in chats_by_folder.get(folder.id, [])
                ]
            },
        }
        for folder in folders
    ]


############################
# Create Folder
############################


@router.post("/")
def create_folder(form_data: FolderForm, user=Depends(get_verified_user)):
    folder = Folders.get_folder_by_parent_id_and_user_id_and_name(
        None, user.id, form_data.name
    )

    if folder:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ERROR_MESSAGES.DEFAULT("Folder already exists"),
        )

    try:
        folder = Folders.insert_new_folder(user.id, form_data.name)
        return folder
    except Exception as e:
        log.exception(e)
        log.error("Error creating folder")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ERROR_MESSAGES.DEFAULT("Error creating folder"),
        )


############################
# Get Folders By Id
############################


@router.get("/{id}", response_model=Optional[FolderModel])
async def get_folder_by_id(id: str, user=Depends(get_verified_user)):
    folder = Folders.get_folder_by_id_and_user_id(id, user.id)
    if folder:
        return folder
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# Update Folder Name By Id
############################


@router.post("/{id}/update")
async def update_folder_name_by_id(
    id: str, form_data: FolderForm, user=Depends(get_verified_user)
):
    folder = Folders.get_folder_by_id_and_user_id(id, user.id)
    if folder:
        existing_folder = Folders.get_folder_by_parent_id_and_user_id_and_name(
            folder.parent_id, user.id, form_data.name
        )
        if existing_folder:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Folder already exists"),
            )

        try:
            folder = Folders.update_folder_name_by_id_and_user_id(
                id, user.id, form_data.name
            )

            return folder
        except Exception as e:
            log.exception(e)
            log.error(f"Error updating folder: {id}")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Error updating folder"),
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# Update Folder Parent Id By Id
############################


class FolderParentIdForm(BaseModel):
    parent_id: Optional[str] = None


@router.post("/{id}/update/parent")
async def update_folder_parent_id_by_id(
    id: str, form_data: FolderParentIdForm, user=Depends(get_verified_user)
):
    folder = Folders.get_folder_by_id_and_user_id(id, user.id)
    if folder:
        existing_folder = Folders.get_folder_by_parent_id_and_user_id_and_name(
            form_data.parent_id, user.id, folder.name
        )

        if existing_folder:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Folder already exists"),
            )

        try:
            folder = Folders.update_folder_parent_id_by_id_and_user_id(
                id, user.id, form_data.parent_id
            )
            return folder
        except Exception as e:
            log.exception(e)
            log.error(f"Error updating folder: {id}")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Error updating folder"),
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# Update Folder Is Expanded By Id
############################


class FolderIsExpandedForm(BaseModel):
    is_expanded: bool


@router.post("/{id}/update/expanded")
async def update_folder_is_expanded_by_id(
    id: str, form_data: FolderIsExpandedForm, user=Depends(get_verified_user)
):
    folder = Folders.get_folder_by_id_and_user_id(id, user.id)
    if folder:
        try:
            folder = Folders.update_folder_is_expanded_by_id_and_user_id(
                id, user.id, form_data.is_expanded
            )
            return folder
        except Exception as e:
            log.exception(e)
            log.error(f"Error updating folder: {id}")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Error updating folder"),
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# Update Folder Icon By Id
############################


class FolderIconForm(BaseModel):
    icon: Optional[str] = None


@router.post("/{id}/update/icon")
async def update_folder_icon_by_id(
    id: str, form_data: FolderIconForm, user=Depends(get_verified_user)
):
    folder = Folders.get_folder_by_id_and_user_id(id, user.id)
    if folder:
        try:
            folder = Folders.update_folder_icon_by_id_and_user_id(
                id, user.id, form_data.icon
            )
            return folder
        except Exception as e:
            log.exception(e)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Error updating folder icon"),
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# Update Folder Project By Id
############################


class FolderProjectKnowledge(BaseModel):
    id: str = Field(max_length=128)
    name: Optional[str] = Field(default=None, max_length=256)
    description: Optional[str] = Field(default=None, max_length=1_000)
    type: str = "collection"


class FolderProjectMemory(BaseModel):
    id: Optional[str] = Field(default=None, max_length=64)
    content: str = Field(min_length=1, max_length=MAX_MEMORY_CHARS)
    created_at: Optional[int] = None


class FolderProjectForm(BaseModel):
    # 项目设置 (utils/folder_instructions.py): the model a new chat here starts with,
    # knowledge searched for every chat in the folder, and the project's memories.
    model: Optional[str] = Field(default=None, max_length=256)
    knowledge: list[FolderProjectKnowledge] = Field(
        default_factory=list, max_length=MAX_PROJECT_KNOWLEDGE
    )
    memories: list[FolderProjectMemory] = Field(
        default_factory=list, max_length=MAX_PROJECT_MEMORIES
    )


def _readable_knowledge(item: FolderProjectKnowledge, user) -> Optional[dict]:
    knowledge = Knowledges.get_knowledge_by_id(item.id)
    if knowledge is None:
        return None
    if not (
        user.role == "admin"
        or knowledge.user_id == user.id
        or has_access(user.id, "read", knowledge.access_control)
    ):
        return None
    return {
        "id": knowledge.id,
        "name": knowledge.name,
        "description": knowledge.description,
        "type": "collection",
    }


@router.post("/{id}/update/project")
async def update_folder_project_by_id(
    id: str, form_data: FolderProjectForm, user=Depends(get_verified_user)
):
    folder = Folders.get_folder_by_id_and_user_id(id, user.id)
    if not folder:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    knowledge = []
    for item in form_data.knowledge:
        readable = _readable_knowledge(item, user)
        if readable is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT(f"Knowledge not available: {item.name or item.id}"),
            )
        if all(k["id"] != readable["id"] for k in knowledge):
            knowledge.append(readable)

    now = int(time.time())
    memories = [
        {
            "id": memory.id or str(uuid.uuid4()),
            "content": " ".join(memory.content.split()),
            "created_at": memory.created_at or now,
        }
        for memory in form_data.memories
        if memory.content.strip()
    ]
    project = {
        key: value
        for key, value in {
            "model": (form_data.model or "").strip() or None,
            "knowledge": knowledge,
            "memories": memories,
        }.items()
        if value
    }
    updated = Folders.update_folder_project_by_id_and_user_id(id, user.id, project)
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ERROR_MESSAGES.DEFAULT("Error updating folder project"),
        )
    return updated


############################
# Update Folder System Prompt By Id
############################


class FolderSystemPromptForm(BaseModel):
    # 分组指令: read before every reply in the folder (utils/folder_instructions.py)
    system_prompt: Optional[str] = Field(default=None, max_length=20_000)


@router.post("/{id}/update/system-prompt")
async def update_folder_system_prompt_by_id(
    id: str, form_data: FolderSystemPromptForm, user=Depends(get_verified_user)
):
    folder = Folders.get_folder_by_id_and_user_id(id, user.id)
    if folder:
        try:
            folder = Folders.update_folder_system_prompt_by_id_and_user_id(
                id, user.id, form_data.system_prompt
            )
            return folder
        except Exception as e:
            log.exception(e)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Error updating folder system prompt"),
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# Delete Folder By Id
############################


def _folder_not_found():
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)


def _scope_changed():
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Folder contents changed; review the updated preview.")


@router.get("/{id}/delete-preview", response_model=FolderDeletePreview)
def get_folder_delete_preview(id: str, user=Depends(get_verified_user)):
    preview = Folders.get_delete_preview(id, user.id)
    if preview is None:
        raise _folder_not_found()
    return preview


@router.get("/{id}/export")
def export_folder_chats(id: str, expected_revision: Optional[str] = None, user=Depends(get_verified_user)):
    try:
        backup = Folders.export_subtree_chats(id, user.id, expected_revision)
    except FolderScopeChanged:
        raise _scope_changed()
    if backup is None:
        raise _folder_not_found()
    return JSONResponse(backup)


def _delete_folder(request: Request, id: str, user, expected_revision: Optional[str] = None):
    chat_delete_permission = has_permission(
        user.id, "chat.delete", request.app.state.config.USER_PERMISSIONS
    )

    if user.role != "admin" and not chat_delete_permission:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )

    try:
        if Folders.delete_folder_by_id_and_user_id(id, user.id, expected_revision=expected_revision):
            return True
    except FolderScopeChanged:
        raise _scope_changed()
    raise _folder_not_found()


class FolderDeleteConfirmation(BaseModel):
    expected_revision: str = Field(pattern=r"^[0-9a-f]{64}$")


@router.post("/{id}/delete-reviewed")
def delete_reviewed_folder(request: Request, id: str, form: FolderDeleteConfirmation, user=Depends(get_verified_user)):
    # Dedicated endpoint: an old/mixed-version server cannot ignore our precondition.
    return _delete_folder(request, id, user, form.expected_revision)


@router.delete("/{id}")
def delete_folder_by_id(request: Request, id: str, user=Depends(get_verified_user)):
    # Preserve callers of the legacy endpoint. The sidebar only offers the guarded endpoint.
    return _delete_folder(request, id, user)
