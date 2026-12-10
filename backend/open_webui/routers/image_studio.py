"""Per-user storage API for the workspace image studio (templates, gallery, history)."""

import asyncio
import logging
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from open_webui.constants import ERROR_MESSAGES
from open_webui.env import SRC_LOG_LEVELS
from open_webui.models.image_studio import (
    IMAGE_STUDIO_HISTORY_LIMIT,
    IMAGE_STUDIO_MAX_ITEM_BYTES,
    IMAGE_STUDIO_MAX_ITEMS_PER_REQUEST,
    ImageStudioItemForm,
    ImageStudioItemModel,
    ImageStudioItems,
    ImageStudioKind,
    ImageStudioMigrationModel,
    ImageStudioMigrations,
    archive_ids,
    image_studio_item_size,
)
from open_webui.utils.auth import get_verified_user
from pydantic import BaseModel, Field

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MAIN"])

router = APIRouter()


class ImageStudioUpsertForm(BaseModel):
    items: list[ImageStudioItemForm] = Field(
        default_factory=list, max_length=IMAGE_STUDIO_MAX_ITEMS_PER_REQUEST
    )


class ImageStudioClearForm(BaseModel):
    kind: ImageStudioKind


class ImageStudioLegacyImportForm(BaseModel):
    items: list[ImageStudioItemForm] = Field(
        min_length=1, max_length=IMAGE_STUDIO_MAX_ITEMS_PER_REQUEST
    )


class ImageStudioLegacyImportResult(BaseModel):
    accepted: bool
    uploaded: int
    migration: Optional[ImageStudioMigrationModel] = None


def _reject_oversized(items: list[ImageStudioItemForm]) -> None:
    for item in items:
        if image_studio_item_size(item.data) > IMAGE_STUDIO_MAX_ITEM_BYTES:
            raise HTTPException(
                status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=ERROR_MESSAGES.DEFAULT(
                    f"Image studio item '{item.id}' exceeds {IMAGE_STUDIO_MAX_ITEM_BYTES} bytes"
                ),
            )


def _close_legacy_migration(user_id: str, source: str) -> None:
    """Best effort: never let the migration bookkeeping break a data request."""
    try:
        ImageStudioMigrations.close(user_id, source)
    except Exception as exc:
        log.warning("Failed to close image studio legacy migration: %s", exc)


@router.get("/items", response_model=list[ImageStudioItemModel])
async def get_image_studio_items(
    kind: Optional[ImageStudioKind] = None,
    limit: Optional[int] = Query(default=None, ge=1, le=5000),
    user=Depends(get_verified_user),
):
    """List the current user's items, newest first."""
    items = ImageStudioItems.get_items_by_user_id(user.id, kind=kind, limit=limit)
    # An account that already holds server data has nothing left to migrate;
    # closing it here (before any delete can happen) keeps stale browser copies
    # from re-uploading items later.
    try:
        ImageStudioMigrations.close_if_account_has_data(user.id)
    except Exception as exc:
        log.warning("Failed to record image studio migration state: %s", exc)
    return items


class ImageStudioItemPage(BaseModel):
    items: list[ImageStudioItemModel]
    # the cursor of the page after (pass it as ``before``), null at the end
    next: Optional[str] = None


@router.get("/items/page", response_model=ImageStudioItemPage)
async def get_image_studio_item_page(
    kind: Literal["gallery", "history"],
    limit: int = Query(default=60, ge=1, le=200),
    before: Optional[str] = None,
    q: Optional[str] = None,
    favorites: bool = False,
    user=Depends(get_verified_user),
):
    """One page of the gallery or the history, newest first: the studio shows the first pages and
    reads on as you scroll, however many pictures have piled up. ``q`` searches the prompt, model
    and tags; ``favorites`` keeps the starred pictures."""
    at, _, last_id = str(before or "").partition(":")
    try:
        cursor = (int(at), last_id) if last_id else None
    except ValueError:
        cursor = None
    items, more = ImageStudioItems.page_items(
        user.id, kind, limit=limit, before=cursor, query=q, favorites=favorites
    )
    try:
        ImageStudioMigrations.close_if_account_has_data(user.id)
    except Exception as exc:
        log.warning("Failed to record image studio migration state: %s", exc)
    return {
        "items": items,
        "next": f"{items[-1].created_at}:{items[-1].id}" if more and items else None,
    }


@router.post("/items/upsert", response_model=list[ImageStudioItemModel])
async def upsert_image_studio_items(
    form_data: ImageStudioUpsertForm, user=Depends(get_verified_user)
):
    """Create or replace items by id. Only the caller's own rows are touched."""
    _reject_oversized(form_data.items)

    if not form_data.items:
        return []

    try:
        items = ImageStudioItems.upsert_items(user.id, form_data.items)
        if any(item.kind == "history" for item in items):
            ImageStudioItems.trim_items(user.id, "history", IMAGE_STUDIO_HISTORY_LIMIT)
        return items
    except Exception as exc:
        log.exception("Failed to upsert image studio items: %s", exc)
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=ERROR_MESSAGES.DEFAULT("Error saving image studio items"),
        )


class GenerationArchiveForm(BaseModel):
    run_id: str = Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")
    items: list[ImageStudioItemForm] = Field(min_length=1, max_length=IMAGE_STUDIO_MAX_ITEMS_PER_REQUEST)


class GenerationArchiveResult(BaseModel):
    created: bool
    items: list[ImageStudioItemModel]


@router.post("/generations/file", response_model=GenerationArchiveResult)
async def file_generation(form: GenerationArchiveForm, user=Depends(get_verified_user)):
    """File one settled workbench run; replay only returns what still exists."""
    ids = archive_ids(form.run_id, len(form.items) - 1)
    for i, item in enumerate(form.items):
        kind = "history" if i == len(ids) - 1 else "gallery"
        if item.id != ids[i] or item.data.get("id") != item.id or item.kind != kind:
            raise HTTPException(422, "Unexpected item identity in generation archive")
    _reject_oversized(form.items)
    return ImageStudioItems.file_generation(user.id, form.run_id, form.items)


class ImageTitleForm(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=20)


@router.post("/items/title")
async def title_image_items(request: Request, form: ImageTitleForm, user=Depends(get_verified_user)):
    from open_webui.routers.tasks import generate_title
    from open_webui.utils.mode_chats import title_from
    rows = ImageStudioItems.title_items(user.id, form.ids)
    if not rows:
        raise HTTPException(404, "生图记录不存在")
    source = next((r for r in rows if r.kind == "history"), rows[0])
    prompt = str(source.data.get("prompt") or "")
    title = " ".join(prompt.split())[:80] or "生图"
    if getattr(request.app.state.config, "ENABLE_TITLE_GENERATION", True):
        try:
            model = (source.data.get("parameters") or {}).get("modelId") or source.data.get("model") or ""
            result = await asyncio.wait_for(generate_title(request, {
                "model": model, "messages": [{"role": "user", "content": prompt[:8000]}],
                "require_external_task_model": True,
            }, user), timeout=25)
            title = title_from(result) or title
        except Exception:
            log.info("image studio title generation unavailable")
    updated = ImageStudioItems.title_items(user.id, form.ids, title=title, prompt=prompt)
    return {"title": title, "ids": [row.id for row in updated]}


class GalleryFavoriteForm(BaseModel):
    favorite: bool


@router.patch("/items/{item_id}/favorite", response_model=bool)
async def set_gallery_favorite(item_id: str, form: GalleryFavoriteForm, user=Depends(get_verified_user)):
    """Set the star on an existing owned gallery entry. False means the entry no longer exists."""
    return ImageStudioItems.set_gallery_favorite(user.id, item_id, form.favorite)


@router.delete("/items/{item_id}", response_model=bool)
async def delete_image_studio_item(item_id: str, user=Depends(get_verified_user)):
    try:
        deleted = ImageStudioItems.delete_item_by_id_and_user_id(item_id, user.id)
    except Exception as exc:
        log.exception("Failed to delete image studio item: %s", exc)
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=ERROR_MESSAGES.DEFAULT("Error deleting image studio item"),
        )
    if deleted:
        _close_legacy_migration(user.id, "curated")
    return deleted


@router.post("/items/clear", response_model=bool)
async def clear_image_studio_items(
    form_data: ImageStudioClearForm, user=Depends(get_verified_user)
):
    """Remove every item of one kind (e.g. "clear history") for the current user."""
    if not ImageStudioItems.delete_items_by_user_id_and_kind(user.id, form_data.kind):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=ERROR_MESSAGES.DEFAULT("Error clearing image studio items"),
        )
    _close_legacy_migration(user.id, "curated")
    return True


@router.get("/legacy-migration", response_model=Optional[ImageStudioMigrationModel])
async def get_image_studio_legacy_migration(user=Depends(get_verified_user)):
    """The account's legacy-upload state; ``null`` while a first upload is still possible."""
    return ImageStudioMigrations.get_by_user_id(user.id)


@router.post("/legacy-migration", response_model=ImageStudioLegacyImportResult)
async def import_image_studio_legacy_items(
    form_data: ImageStudioLegacyImportForm, user=Depends(get_verified_user)
):
    """Upload what a browser still holds only in localStorage, once per account.

    Unlike ``/items/upsert`` this is refused (``accepted: false``, nothing
    stored) as soon as the account has been through its legacy upload, already
    holds server items, or has deleted items on the server. Deliberate imports
    from the templates tab keep using ``/items/upsert``.
    """
    _reject_oversized(form_data.items)

    try:
        migration, items = ImageStudioMigrations.import_legacy_items(
            user.id, form_data.items
        )
    except Exception as exc:
        log.exception("Failed to import legacy image studio items: %s", exc)
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=ERROR_MESSAGES.DEFAULT("Error saving image studio items"),
        )

    accepted = bool(items)
    if accepted and any(item.kind == "history" for item in items):
        ImageStudioItems.trim_items(user.id, "history", IMAGE_STUDIO_HISTORY_LIMIT)
    return ImageStudioLegacyImportResult(
        accepted=accepted, uploaded=len(items), migration=migration
    )
