"""Non-destructive directory replacement; stable public IDs map to published generations."""

import logging
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from open_webui.constants import ERROR_MESSAGES
from open_webui.models.files import FileModel, Files
from open_webui.models.knowledge import (
    Knowledges,
    KnowledgeResponse,
    KnowledgeSyncConflict,
    published_index,
)
from open_webui.retrieval.vector.connector import VECTOR_DB_CLIENT
from open_webui.utils.access_control import can_write_resource
from open_webui.utils.auth import get_verified_user

log = logging.getLogger(__name__)
router = APIRouter()


def stage_file(request, fid, generation, user):
    from open_webui.retrieval.document_processing import FILE_PROCESSING_MODE_RETRIEVAL
    from open_webui.routers.retrieval import _process_file, ProcessFileForm

    return _process_file(
        request,
        ProcessFileForm(
            file_id=fid,
            collection_name=generation,
            processing_mode=FILE_PROCESSING_MODE_RETRIEVAL,
        ),
        user,
        staging=True,
    )


class SyncedKnowledge(KnowledgeResponse):
    files: list[FileModel]


class DirectorySyncForm(BaseModel):
    expected_file_ids: list[str]
    file_ids: list[str] = Field(min_length=1)


@router.post("/{id}/directory/sync", response_model=SyncedKnowledge)
def sync_knowledge_directory(
    request: Request,
    id: str,
    form_data: DirectorySyncForm,
    user=Depends(get_verified_user),
):
    snapshot = Knowledges.get_knowledge_by_id(id=id)
    if not snapshot or not can_write_resource(user, snapshot):
        raise HTTPException(404, detail=ERROR_MESSAGES.NOT_FOUND)
    ids = form_data.file_ids
    old_ids = (snapshot.data or {}).get("file_ids", [])
    if old_ids != form_data.expected_file_ids:
        raise HTTPException(409, detail="Knowledge changed; refresh before syncing.")
    if len(set(ids)) != len(ids) or set(ids).intersection(old_ids):
        raise HTTPException(400, detail="Expected unique, newly uploaded files.")
    for fid in ids:
        file = Files.get_file_by_id(fid)
        if (
            not file
            or file.user_id != user.id
            or (file.meta or {}).get("collection_name") not in (None, f"file-{fid}")
        ):
            raise HTTPException(
                400, detail="Expected newly uploaded files belonging to you."
            )

    generation = f"ks_{uuid4().hex}"
    old_generation = published_index(id, snapshot.meta)

    def discard(name):
        try:
            # Bypass the logical alias: after publication the old ID may now resolve to the new index.
            if VECTOR_DB_CLIENT.raw.has_collection(name):
                VECTOR_DB_CLIENT.raw.delete_collection(name)
        except Exception:
            log.warning(
                "Could not remove superseded/unpublished index %s", name, exc_info=True
            )

    try:
        for fid in ids:
            result = stage_file(request, fid, generation, user)
            if (
                not result
                or result.get("collection_name") != generation
                or not result.get("status")
            ):
                raise HTTPException(
                    422, detail="A file could not be indexed; directory not replaced."
                )
            receipt = VECTOR_DB_CLIENT.query(
                generation, filter={"file_id": fid}, limit=1
            )
            if (
                not receipt
                or not receipt.ids
                or not receipt.ids[0]
                or not receipt.metadatas
                or not receipt.metadatas[0]
                or (receipt.metadatas[0][0] or {}).get("file_id") != fid
            ):
                raise HTTPException(
                    422, detail="A file could not be verified; directory not replaced."
                )
    except Exception:
        discard(generation)
        raise
    try:
        latest = Knowledges.get_knowledge_by_id(id=id)
        if not latest or not can_write_resource(user, latest):
            raise KnowledgeSyncConflict()
        saved = Knowledges.publish_directory(snapshot, ids, generation, user.id)
    except KnowledgeSyncConflict:
        discard(generation)
        raise HTTPException(
            409, detail="Knowledge or staged files changed; refresh before syncing."
        )
    # Unexpected database/transport errors at commit are ambiguous. Never delete the
    # candidate on that path: it may already be live. Likewise do not delete file blobs.
    discard(old_generation)
    return SyncedKnowledge(**saved.model_dump(), files=Files.get_files_by_ids(ids))
