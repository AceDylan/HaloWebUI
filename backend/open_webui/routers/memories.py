from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
import logging
from typing import Optional

from open_webui.models.memories import (
    MAX_PINNED_MEMORIES,
    Memories,
    MemoryModel,
    PinnedMemoryLimit,
)
from open_webui.retrieval.vector.connector import VECTOR_DB_CLIENT
from open_webui.utils.auth import get_admin_user, get_verified_user
from open_webui.utils import hermes_memory
from open_webui.utils.memory_index import index_memory, memories_for_chat, unindex_memory
from open_webui.env import SRC_LOG_LEVELS


log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])

router = APIRouter()


# 只给管理员:每调一次都要花一次向量化接口的额度。
@router.get("/ef")
async def get_embeddings(request: Request, user=Depends(get_admin_user)):
    return {"result": request.app.state.EMBEDDING_FUNCTION("hello world")}


############################
# GetMemories
############################


@router.get("/", response_model=list[MemoryModel])
async def get_memories(user=Depends(get_verified_user)):
    return Memories.get_memories_by_user_id(user.id)


@router.get("/profile")
async def get_hermes_profile(request: Request, user=Depends(get_verified_user)):
    """The owner's Hermes 画像 (read-only here; utils/hermes_memory.py). Others get none."""
    return await hermes_memory.profile(request, user)


############################
# AddMemory
############################


class AddMemoryForm(BaseModel):
    content: str
    pinned: bool = False


class MemoryUpdateModel(BaseModel):
    content: Optional[str] = None
    pinned: Optional[bool] = None


PINNED_LIMIT_DETAIL = f"最多只能置顶 {MAX_PINNED_MEMORIES} 条记忆，先取消一条再置顶。"


@router.post("/add", response_model=Optional[MemoryModel])
async def add_memory(
    request: Request,
    form_data: AddMemoryForm,
    user=Depends(get_verified_user),
):
    try:
        memory = Memories.insert_new_memory(
            user.id, form_data.content, pinned=form_data.pinned
        )
    except PinnedMemoryLimit:
        raise HTTPException(status_code=400, detail=PINNED_LIMIT_DETAIL)

    if memory is None:
        raise HTTPException(status_code=500, detail="Failed to save memory")
    index_memory(request, user, memory)
    hermes_memory.memories_changed(request, user)

    return memory


############################
# QueryMemory
############################


class QueryMemoryForm(BaseModel):
    content: str
    k: Optional[int] = 1
    # The model the answer comes from: Hermes injects its own 画像, so it is not sent twice.
    model_id: Optional[str] = None


@router.post("/query")
async def query_memory(
    request: Request, form_data: QueryMemoryForm, user=Depends(get_verified_user)
):
    # The chat asks before every message while memory is on: the owner's Hermes 画像, the
    # pinned memories and the closest others.
    from open_webui.utils.hermes_agent import is_hermes_agent_model

    for_hermes = bool(form_data.model_id) and is_hermes_agent_model(form_data.model_id)
    profile = [] if for_hermes else await hermes_memory.profile_entries(request, user)
    return memories_for_chat(request, user, form_data.content, form_data.k or 1, profile=profile)


############################
# ResetMemoryFromVectorDB
############################
@router.post("/reset", response_model=bool)
async def reset_memory_from_vector_db(
    request: Request, user=Depends(get_verified_user)
):
    VECTOR_DB_CLIENT.delete_collection(f"user-memory-{user.id}")

    memories = Memories.get_memories_by_user_id(user.id)
    VECTOR_DB_CLIENT.upsert(
        collection_name=f"user-memory-{user.id}",
        items=[
            {
                "id": memory.id,
                "text": memory.content,
                "vector": request.app.state.EMBEDDING_FUNCTION(
                    memory.content, user=user
                ),
                "metadata": {
                    "created_at": memory.created_at,
                    "updated_at": memory.updated_at,
                },
            }
            for memory in memories
        ],
    )

    return True


############################
# DeleteMemoriesByUserId
############################


@router.delete("/delete/user", response_model=bool)
async def delete_memory_by_user_id(request: Request, user=Depends(get_verified_user)):
    result = Memories.delete_memories_by_user_id(user.id)

    if result:
        hermes_memory.memories_changed(request, user)
        try:
            VECTOR_DB_CLIENT.delete_collection(f"user-memory-{user.id}")
        except Exception as e:
            log.error(e)
        return True

    return False


############################
# UpdateMemoryById
############################


@router.post("/{memory_id}/update", response_model=Optional[MemoryModel])
async def update_memory_by_id(
    memory_id: str,
    request: Request,
    form_data: MemoryUpdateModel,
    user=Depends(get_verified_user),
):
    memory = Memories.get_memory_by_id(memory_id)
    if memory is None or memory.user_id != user.id:
        raise HTTPException(status_code=404, detail="Memory not found")

    if form_data.pinned is not None:
        try:
            memory = Memories.set_memory_pinned(memory_id, user.id, form_data.pinned)
        except PinnedMemoryLimit:
            raise HTTPException(status_code=400, detail=PINNED_LIMIT_DETAIL)
        if memory is None:
            raise HTTPException(status_code=404, detail="Memory not found")

    if form_data.content is not None:
        memory = Memories.update_memory_by_id_and_user_id(
            memory_id, user.id, form_data.content
        )
        if memory is None:
            raise HTTPException(status_code=404, detail="Memory not found")
        index_memory(request, user, memory)

    hermes_memory.memories_changed(request, user)
    return memory


############################
# DeleteMemoryById
############################


@router.delete("/{memory_id}", response_model=bool)
async def delete_memory_by_id(
    memory_id: str, request: Request, user=Depends(get_verified_user)
):
    result = Memories.delete_memory_by_id_and_user_id(memory_id, user.id)

    if result:
        unindex_memory(user.id, memory_id)
        hermes_memory.memories_changed(request, user)
        return True

    return False
