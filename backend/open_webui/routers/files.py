import hashlib
import logging
import os
import uuid
from fnmatch import fnmatch
from pathlib import Path
from typing import Optional
from urllib.parse import quote

from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    Request,
    UploadFile,
    status,
    Query,
)
from fastapi.responses import FileResponse, Response, StreamingResponse
from open_webui.constants import ERROR_MESSAGES
from open_webui.env import SRC_LOG_LEVELS
from open_webui.models.files import (
    FileForm,
    FileModel,
    FileModelResponse,
    Files,
)
from open_webui.models.knowledge import Knowledges

from open_webui.routers.knowledge import get_knowledge, get_knowledge_list
from open_webui.routers.retrieval import ProcessFileForm, process_file
from open_webui.routers.audio import transcribe, transcribe_hermes_stream, use_hermes_voice
from open_webui.retrieval.document_processing import (
    get_file_effective_processing_mode,
    resolve_file_processing_mode_from_config,
)
from open_webui.retrieval.vector.connector import VECTOR_DB_CLIENT
from open_webui.storage.provider import Storage
from open_webui.utils.auth import get_admin_user, get_verified_user
from open_webui.utils.file_resource_access import can_access_file_metadata
from open_webui.utils.file_upload_diagnostics import (
    build_file_upload_error_detail,
    classify_file_upload_error,
    keeps_raw_attachment,
    make_raw_attachment_diagnostic,
)
from pydantic import BaseModel

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])


router = APIRouter()


HTML_PREVIEW_CONTENT_SECURITY_POLICY = "; ".join(
    [
        "default-src 'none'",
        "base-uri 'none'",
        "object-src 'none'",
        "frame-src 'none'",
        "frame-ancestors 'self'",
        "connect-src 'none'",
        "form-action 'none'",
        "script-src 'unsafe-inline' blob:",
        "style-src 'unsafe-inline'",
        "img-src data: blob:",
        "font-src data:",
        "media-src data: blob:",
        "worker-src blob:",
        # Scripts run, but in an opaque origin: no access to this site's cookies,
        # storage or pages, also when the file is opened in a tab of its own.
        # The chat already frames these with sandbox="allow-scripts" and never
        # reaches into them, so nothing that worked depends on being same-origin.
        "sandbox allow-scripts",
    ]
)


def _build_html_preview_response(file_path: Path, filename: str) -> FileResponse:
    encoded_filename = quote(filename)
    return FileResponse(
        file_path,
        media_type="text/html",
        headers={
            "Content-Disposition": f"inline; filename*=UTF-8''{encoded_filename}",
            "Content-Security-Policy": HTML_PREVIEW_CONTENT_SECURITY_POLICY,
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "no-store",
            "X-Frame-Options": "SAMEORIGIN",
            "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        },
    )


def _cleanup_failed_uploaded_file(file_id: str, file_path: str | None) -> None:
    if file_id:
        try:
            file_collection = f"file-{file_id}"
            if VECTOR_DB_CLIENT.has_collection(collection_name=file_collection):
                VECTOR_DB_CLIENT.delete_collection(collection_name=file_collection)
        except Exception as exc:
            log.debug("Failed to delete temporary file collection %s: %s", file_id, exc)

        try:
            Files.delete_file_by_id(file_id)
        except Exception as exc:
            log.debug("Failed to delete file record %s: %s", file_id, exc)

    if file_path:
        try:
            Storage.delete_file(file_path)
        except Exception as exc:
            log.debug("Failed to delete uploaded file %s: %s", file_path, exc)


############################
# Check if the current user has access to a file through any knowledge bases the user may be in.
############################


def has_access_to_file(
    file_id: Optional[str], access_type: str, user=Depends(get_verified_user)
) -> bool:
    file = Files.get_file_by_id(file_id)
    log.debug(f"Checking if user has {access_type} access to file")

    if not file:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    has_access = False
    knowledge_base_id = file.meta.get("collection_name") if file.meta else None

    if knowledge_base_id:
        knowledge_bases = Knowledges.get_knowledge_bases_by_user_id(
            user.id, access_type
        )
        for knowledge_base in knowledge_bases:
            if knowledge_base.id == knowledge_base_id:
                has_access = True
                break

    return has_access


def _user_can_access_file(
    file: Optional[FileModel], user, access_type: str = "read"
) -> bool:
    return bool(file and can_access_file_metadata(
        user, owner=file.user_id, acl=file.access_control,
        collection=(file.meta or {}).get("collection_name"), permission=access_type,
    ))


def _sha256_of_upload(stream) -> str:
    digest = hashlib.sha256()
    stream.seek(0)
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    stream.seek(0)
    return digest.hexdigest()


############################
# Upload File
############################


@router.post("/", response_model=FileModelResponse)
def upload_file(
    request: Request,
    file: UploadFile = File(...),
    user=Depends(get_verified_user),
    file_metadata: dict = {},
    process: bool = Query(True),
    processing_mode: Optional[str] = Query(None),
    reuse: bool = Query(False),
):
    log.info(f"file.content_type: {file.content_type}")
    file_path = None
    id = None
    try:
        unsanitized_filename = file.filename
        filename = os.path.basename(unsanitized_filename)

        file_extension = os.path.splitext(filename)[1]
        file_extension = file_extension[1:].lower() if file_extension else ""
        allowed_extensions = getattr(
            request.app.state.config, "ALLOWED_FILE_EXTENSIONS", None
        )
        if process and allowed_extensions:
            normalized_extensions = [
                str(ext).strip().lower().lstrip(".")
                for ext in allowed_extensions
                if str(ext).strip()
            ]
            if file_extension not in normalized_extensions:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=ERROR_MESSAGES.DEFAULT(
                        f"File type {file_extension} is not allowed"
                    ),
                )

        # replace filename with uuid
        id = str(uuid.uuid4())
        name = filename
        filename = f"{id}_{filename}"
        digest = _sha256_of_upload(file.file) if reuse else None
        file_size, file_path = Storage.upload_file(file.file, filename)
        requested_processing_mode = resolve_file_processing_mode_from_config(
            request.app.state.config, processing_mode
        )

        file_item = Files.insert_new_file(
            user.id,
            FileForm(
                **{
                    "id": id,
                    "filename": name,
                    "path": file_path,
                    "meta": {
                        "name": name,
                        "content_type": file.content_type,
                        "size": file_size,
                        "data": file_metadata,
                        "processing_mode": requested_processing_mode,
                        "resolved_processing_mode": requested_processing_mode,
                    },
                }
            ),
        )
        if process:
            try:
                warning_message = None
                hermes_audio = use_hermes_voice(request) and str(file.content_type or "").lower().startswith("audio/")
                if hermes_audio or file.content_type in [
                    "audio/mpeg",
                    "audio/wav",
                    "audio/ogg",
                    "audio/x-m4a",
                ]:
                    file_path = Storage.get_file(file_path)
                    if hermes_audio:
                        with open(file_path, "rb") as stream:
                            result = transcribe_hermes_stream(request, user, stream)
                    else:
                        result = transcribe(request, file_path)

                    process_file(
                        request,
                        ProcessFileForm(
                            file_id=id,
                            content=result.get("text", ""),
                            processing_mode=requested_processing_mode,
                        ),
                        user=user,
                    )
                elif not str(file.content_type or "").startswith("image/"):
                    process_result = process_file(
                        request,
                        ProcessFileForm(
                            file_id=id,
                            processing_mode=requested_processing_mode,
                        ),
                        user=user,
                    )
                    warning_message = process_result.get("notice") if process_result else None

                file_item = Files.get_file_by_id(id=id)
                if warning_message:
                    file_item = FileModelResponse(
                        **{
                            **file_item.model_dump(),
                            "error": warning_message,
                        }
                    )
            except Exception as e:
                diagnostic = classify_file_upload_error(
                    e,
                    filename=name,
                    content_type=file.content_type,
                    user=user,
                )
                if keeps_raw_attachment(diagnostic, file.content_type):
                    log.info(
                        "Keeping %s (%s) as a raw attachment: %s",
                        file_item.id,
                        file.content_type,
                        diagnostic["code"],
                    )
                    diagnostic = make_raw_attachment_diagnostic(name)
                    file_item = (
                        Files.update_file_metadata_by_id(id, {"raw_attachment": True})
                        or file_item
                    )
                else:
                    log.exception(e)
                    log.error(f"Error processing file: {file_item.id}")
                if diagnostic.get("blocking", True):
                    _cleanup_failed_uploaded_file(id, file_path)
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=build_file_upload_error_detail(diagnostic),
                    )

                file_item = FileModelResponse(
                    **{
                        **file_item.model_dump(),
                        "error": diagnostic["message"],
                        "diagnostic": diagnostic,
                    }
                )

        if file_item and digest:
            # Written last: only a finished upload can be found by GET /reusable.
            Files.update_file_metadata_by_id(
                id, {"sha256": digest, "upload_process": process}
            )

        if file_item:
            if isinstance(file_item, FileModelResponse):
                return file_item
            effective_mode = get_file_effective_processing_mode(
                file_item,
                default_mode=requested_processing_mode,
            )
            if effective_mode != requested_processing_mode:
                file_item = FileModelResponse(
                    **{
                        **file_item.model_dump(),
                        "error": (
                            f"文件当前已按 {effective_mode} 模式保存，"
                            f"与请求的 {requested_processing_mode} 不一致。"
                        ),
                    }
                )
            return file_item
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Error uploading file"),
            )

    except HTTPException:
        raise
    except Exception as e:
        log.exception(e)
        if id:
            _cleanup_failed_uploaded_file(id, file_path)
        diagnostic = classify_file_upload_error(
            e,
            filename=getattr(file, "filename", None),
            content_type=getattr(file, "content_type", None),
            user=user,
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=build_file_upload_error_detail(diagnostic),
        )


############################
# List Files
############################


@router.get("/", response_model=list[FileModelResponse])
async def list_files(user=Depends(get_verified_user), content: bool = Query(True)):
    if user.role == "admin":
        files = Files.get_files()
    else:
        files = Files.get_files_by_user_id(user.id)

    if not content:
        for file in files:
            # Not every file has extracted text (images, raw attachments, data=None).
            if file.data:
                file.data.pop("content", None)

    return files


############################
# Search Files
############################


@router.get("/search", response_model=list[FileModelResponse])
async def search_files(
    filename: str = Query(
        ...,
        description="Filename pattern to search for. Supports wildcards such as '*.txt'",
    ),
    content: bool = Query(True),
    user=Depends(get_verified_user),
):
    """
    Search for files by filename with support for wildcard patterns.
    """
    # Get files according to user role
    if user.role == "admin":
        files = Files.get_files()
    else:
        files = Files.get_files_by_user_id(user.id)

    # Get matching files
    matching_files = [
        file for file in files if fnmatch(file.filename.lower(), filename.lower())
    ]

    if not matching_files:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No files found matching the pattern.",
        )

    if not content:
        for file in matching_files:
            del file.data["content"]

    return matching_files


############################
# Reusable Upload
############################


@router.get("/reusable", response_model=Optional[FileModelResponse])
async def get_reusable_file(
    request: Request,
    sha256: str = Query(..., pattern="^[0-9a-f]{64}$"),
    size: int = Query(..., ge=0),
    name: Optional[str] = Query(None),
    process: bool = Query(True),
    processing_mode: Optional[str] = Query(None),
    user=Depends(get_verified_user),
):
    """The caller's own earlier upload of the same bytes (POST /?reuse=true), stored
    the same way, so the client can attach it instead of sending the file again.
    `null` when there is none."""
    return Files.get_reusable_upload(
        user.id,
        sha256,
        size,
        process,
        resolve_file_processing_mode_from_config(
            request.app.state.config, processing_mode
        ),
        name=os.path.basename(name) if name else None,
    )


############################
# Delete All Files
############################


@router.delete("/all")
async def delete_all_files(user=Depends(get_admin_user)):
    result = Files.delete_all_files()
    if result:
        try:
            Storage.delete_all_files()
        except Exception as e:
            log.exception(e)
            log.error("Error deleting files")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Error deleting files"),
            )
        return {"message": "All files deleted successfully"}
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ERROR_MESSAGES.DEFAULT("Error deleting files"),
        )


############################
# Get File By Id
############################


@router.get("/{id}", response_model=Optional[FileModel])
async def get_file_by_id(id: str, user=Depends(get_verified_user)):
    file = Files.get_file_by_id(id)

    if not file:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if _user_can_access_file(file, user, "read"):
        return file
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# Get File Data Content By Id
############################


@router.get("/{id}/data/content")
async def get_file_data_content_by_id(id: str, user=Depends(get_verified_user)):
    file = Files.get_file_by_id(id)

    if not file:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if _user_can_access_file(file, user, "read"):
        return {"content": file.data.get("content", "")}
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# Update File Data Content By Id
############################


class ContentForm(BaseModel):
    content: str


@router.post("/{id}/data/content/update")
async def update_file_data_content_by_id(
    request: Request, id: str, form_data: ContentForm, user=Depends(get_verified_user)
):
    file = Files.get_file_by_id(id)

    if not file:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if _user_can_access_file(file, user, "write"):
        try:
            process_file(
                request,
                ProcessFileForm(file_id=id, content=form_data.content),
                user=user,
            )
            file = Files.get_file_by_id(id=id)
        except Exception as e:
            log.exception(e)
            log.error(f"Error processing file: {file.id}")

        return {"content": file.data.get("content", "")}
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# Get File Content By Id
############################


@router.get("/{id}/content")
async def get_file_content_by_id(
    id: str, user=Depends(get_verified_user), attachment: bool = Query(False)
):
    file = Files.get_file_by_id(id)

    if not file:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if _user_can_access_file(file, user, "read"):
        try:
            file_path = Storage.get_file(file.path)
            file_path = Path(file_path)

            # Check if the file already exists in the cache
            if file_path.is_file():
                # Handle Unicode filenames
                filename = file.meta.get("name", file.filename)
                encoded_filename = quote(filename)  # RFC5987 encoding

                content_type = file.meta.get("content_type")
                filename = file.meta.get("name", file.filename)
                encoded_filename = quote(filename)
                headers = {}

                if attachment:
                    headers["Content-Disposition"] = (
                        f"attachment; filename*=UTF-8''{encoded_filename}"
                    )
                else:
                    if content_type == "application/pdf" or filename.lower().endswith(
                        ".pdf"
                    ):
                        headers["Content-Disposition"] = (
                            f"inline; filename*=UTF-8''{encoded_filename}"
                        )
                        content_type = "application/pdf"
                    elif content_type != "text/plain":
                        headers["Content-Disposition"] = (
                            f"attachment; filename*=UTF-8''{encoded_filename}"
                        )

                return FileResponse(file_path, headers=headers, media_type=content_type)

            else:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=ERROR_MESSAGES.NOT_FOUND,
                )
        except Exception as e:
            log.exception(e)
            log.error("Error getting file content")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Error getting file content"),
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


# A file never changes under its id, so the browser may keep its thumbnail for a week.
THUMB_CACHE_SECONDS = 7 * 24 * 3600


@router.get("/{id}/thumb")
async def get_file_thumb_by_id(id: str, user=Depends(get_verified_user)):
    """缩略图: a still picture fitted into image_thumb.THUMB_MAX_SIDE as WebP, for the image
    studio's gallery and history tiles (the preview still opens the original). Animated, small
    or unreadable pictures come back as they are."""
    from open_webui.utils import image_thumb

    file = Files.get_file_by_id(id)
    if not file or not file.path or not _user_can_access_file(file, user, "read"):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    try:
        file_path = Path(Storage.get_file(file.path))
    except Exception as e:
        log.info("thumb for %s unavailable: %r", id, e)
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    if not file_path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    content_type = str((file.meta or {}).get("content_type") or "")
    if not content_type.startswith("image/") or content_type == "image/svg+xml":
        # the tile shows only pictures; anything else goes through /content and its rules
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    cache = {"Cache-Control": f"private, max-age={THUMB_CACHE_SECONDS}"}
    data = await image_thumb.cached_thumb(file.id, str(file_path))
    if data is None:
        return FileResponse(file_path, media_type=content_type, headers=cache)
    return Response(data, media_type="image/webp", headers=cache)


@router.get("/{id}/content/html")
async def get_html_file_content_by_id(id: str, user=Depends(get_verified_user)):
    file = Files.get_file_by_id(id)

    if not file:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if _user_can_access_file(file, user, "read"):
        try:
            file_path = Storage.get_file(file.path)
            file_path = Path(file_path)

            # Check if the file already exists in the cache
            if file_path.is_file():
                filename = (file.meta or {}).get("name", file.filename)
                return _build_html_preview_response(file_path, filename)
            else:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=ERROR_MESSAGES.NOT_FOUND,
                )
        except Exception as e:
            log.exception(e)
            log.error("Error getting file content")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Error getting file content"),
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


@router.get("/{id}/content/{file_name}")
async def get_file_content_by_id(id: str, user=Depends(get_verified_user)):
    file = Files.get_file_by_id(id)

    if not file:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if _user_can_access_file(file, user, "read"):
        file_path = file.path

        # Handle Unicode filenames
        filename = file.meta.get("name", file.filename)
        encoded_filename = quote(filename)  # RFC5987 encoding
        headers = {
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_filename}"
        }

        if file_path:
            file_path = Storage.get_file(file_path)
            file_path = Path(file_path)

            # Check if the file already exists in the cache
            if file_path.is_file():
                return FileResponse(file_path, headers=headers)
            else:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=ERROR_MESSAGES.NOT_FOUND,
                )
        else:
            # File path doesn’t exist, return the content as .txt if possible
            file_content = file.content.get("content", "")
            file_name = file.filename

            # Create a generator that encodes the file content
            def generator():
                yield file_content.encode("utf-8")

            return StreamingResponse(
                generator(),
                media_type="text/plain",
                headers=headers,
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )


############################
# Delete File By Id
############################


@router.delete("/{id}")
async def delete_file_by_id(id: str, user=Depends(get_verified_user)):
    file = Files.get_file_by_id(id)

    if not file:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if _user_can_access_file(file, user, "write"):
        # We should add Chroma cleanup here

        result = Files.delete_file_by_id(id)
        if result:
            try:
                Storage.delete_file(file.path)
            except Exception as e:
                log.exception(e)
                log.error("Error deleting files")
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=ERROR_MESSAGES.DEFAULT("Error deleting files"),
                )
            return {"message": "File deleted successfully"}
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT("Error deleting file"),
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )
