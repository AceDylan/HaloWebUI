"""Per-user storage API for the workspace image studio (templates, gallery, history)."""

import asyncio
import logging
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import FileResponse
from open_webui.constants import ERROR_MESSAGES
from open_webui.env import DATA_DIR, SRC_LOG_LEVELS
from open_webui.internal.db import get_db
from open_webui.models.chats import Chat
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
from open_webui.utils import image_albums, image_compares
from open_webui.utils.auth import get_admin_user, get_verified_user
from open_webui.utils.image_inspiration import InspirationLibrary
from pydantic import BaseModel, Field

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MAIN"])

router = APIRouter()

AlbumId = Literal["info", "sword", "pets", "people", "land", "mecha", "food", "art"]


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
    origin: Optional[Literal["workbench", "chat", "hermes", "team"]] = None,
    album: Optional[AlbumId] = None,
    user=Depends(get_verified_user),
):
    """One page of the gallery or the history, newest first: the studio shows the first pages and
    reads on as you scroll, however many pictures have piled up. ``q`` searches the prompt, model
    and tags; ``favorites`` keeps the starred pictures; ``origin`` the pictures made in the studio,
    a chat, Hermes or a team; ``album`` the pictures of one theme. A picture made in one of the user's chats carries that chat's
    current title (``chatTitle``) for its caption."""
    at, _, last_id = str(before or "").partition(":")
    try:
        cursor = (int(at), last_id) if last_id else None
    except ValueError:
        cursor = None
    items, more = ImageStudioItems.page_items(
        user.id, kind, limit=limit, before=cursor, query=q, favorites=favorites, origin=origin, album=album
    )
    if kind == "gallery":
        items = _with_chat_titles(user.id, items)
    try:
        ImageStudioMigrations.close_if_account_has_data(user.id)
    except Exception as exc:
        log.warning("Failed to record image studio migration state: %s", exc)
    return {
        "items": items,
        "next": f"{items[-1].created_at}:{items[-1].id}" if more and items else None,
    }


def _with_chat_titles(
    user_id: str, items: list[ImageStudioItemModel]
) -> list[ImageStudioItemModel]:
    """One query for the page: the titles of the user's own chats its pictures were made in.
    Read now, never stored, so a renamed chat shows its new name."""
    chat_ids = {
        str(item.data.get("chatId") or "").strip() for item in items
    } - {""}
    if not chat_ids:
        return items
    try:
        with get_db() as db:
            titles = dict(
                db.query(Chat.id, Chat.title)
                .filter(Chat.user_id == user_id, Chat.id.in_(chat_ids))
                .all()
            )
    except Exception as exc:
        log.warning("Failed to read chat titles for the gallery: %s", exc)
        return items
    out = []
    for item in items:
        title = titles.get(str(item.data.get("chatId") or "").strip())
        if title:
            item = item.model_copy(update={"data": {**item.data, "chatTitle": title}})
        out.append(item)
    return out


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
    made = next((row for row in updated if row.kind == "gallery"), None)
    album = image_albums.album_of(made.data) if made else None
    return {"title": title, "ids": [row.id for row in updated], "album": image_albums.NAMES.get(album)}


class GalleryFavoriteForm(BaseModel):
    favorite: bool


@router.patch("/items/{item_id}/favorite", response_model=bool)
async def set_gallery_favorite(item_id: str, form: GalleryFavoriteForm, user=Depends(get_verified_user)):
    """Set the star on an existing owned gallery entry. False means the entry no longer exists."""
    return ImageStudioItems.set_gallery_favorite(user.id, item_id, form.favorite)


class StyleExtractForm(BaseModel):
    file_ids: list[str] = Field(min_length=1, max_length=4)


@router.get("/albums")
async def get_gallery_albums(user=Depends(get_verified_user)):
    """画册: how many pictures each theme has, its newest ones, and how many no model has read yet."""
    rows = await asyncio.to_thread(ImageStudioItems.gallery_data, user.id)
    return image_albums.summary([data for _, data in rows])


_sorting_albums: set[str] = set()


@router.post("/albums/sort")
async def sort_gallery_albums(request: Request, user=Depends(get_verified_user)):
    """Have the task model read the themes of the next pictures it has not seen. ``left`` is how many
    still wait, ``sorted`` how many it settled now (0: nothing to ask, or no model to ask)."""
    rows = await asyncio.to_thread(ImageStudioItems.gallery_data, user.id)
    unread = [row for row in rows if row[1].get("album") not in image_albums.NAMES]
    if not unread or user.id in _sorting_albums:
        return {"sorted": 0, "left": len(unread)}
    _sorting_albums.add(user.id)
    try:
        found = await image_albums.ask_model(request, user, unread[: image_albums.SORT_BATCH])
    finally:
        _sorting_albums.discard(user.id)
    count = await asyncio.to_thread(ImageStudioItems.set_gallery_albums, user.id, found) if found else 0
    return {"sorted": count, "left": len(unread) - count}


class GalleryAlbumForm(BaseModel):
    album: AlbumId


@router.patch("/items/{item_id}/album", response_model=bool)
async def set_gallery_album(item_id: str, form: GalleryAlbumForm, user=Depends(get_verified_user)):
    """Move a picture to another album. False means the entry no longer exists."""
    return ImageStudioItems.set_gallery_albums(user.id, {item_id: form.album}) == 1


class ComparePicture(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    model: str = Field(min_length=1, max_length=500)


class ComparePicksForm(BaseModel):
    row: str = Field(min_length=1, max_length=80)
    shown: list[ComparePicture] = Field(min_length=2, max_length=6)
    # the id of the one picked; None: nothing was clearly the best
    won: Optional[str] = Field(default=None, max_length=128)
    # peek: the names were asked for first, which counts for no model; None: as `won` says
    end: Optional[Literal["won", "tie", "none", "peek"]] = None


@router.get("/compares")
async def get_compares(row: Optional[str] = Query(default=None, max_length=80), user=Depends(get_verified_user)):
    """最近的对比: the newest rows with the pictures still in the gallery, or the one named."""
    found = await asyncio.to_thread(ImageStudioItems.compare_pictures, user.id, row)
    return {"rows": image_compares.rows(found)}


@router.post("/compare-picks")
async def keep_compare_picks(form: ComparePicksForm, user=Depends(get_verified_user)):
    """蒙眼选 in 对比: which picture was picked before the names were shown, kept on the pictures
    themselves so that it can be counted by theme. Says how many of them are still there."""
    end = form.end or ("won" if form.won else None)
    picks = {
        p.id: {
            "row": form.row, "model": p.model,
            **({} if end == "peek" else {"won": p.id == form.won}),
            **({"end": end} if end else {}),
        }
        for p in form.shown
    }
    return {"kept": await asyncio.to_thread(ImageStudioItems.set_compare_picks, user.id, picks)}


@router.get("/taste")
async def get_image_taste(user=Depends(get_verified_user)):
    """The themes in which the user mostly picks the same model, blind."""
    rows = await asyncio.to_thread(ImageStudioItems.gallery_data, user.id)
    return {"themes": image_albums.taste([data for _, data in rows])}


@router.post("/style-extract")
async def extract_reference_style(
    request: Request, form: StyleExtractForm, user=Depends(get_verified_user)
):
    """提取画风: how the user's reference pictures are drawn, as the text of a 画风 asset card
    (utils/style_extract.py). Nothing is stored; the card editor shows it for editing."""
    from open_webui.utils.style_extract import StyleExtractError, extract_style

    try:
        return await extract_style(request, user, form.file_ids)
    except StyleExtractError as exc:
        raise HTTPException(exc.status, detail=str(exc)) from exc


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


# --- 灵感库: pictures with their prompts to pick from, read-only for everyone and the same for all
# (utils/image_inspiration.py). Plain functions, so the file reads stay off the event loop.

INSPIRATION = InspirationLibrary(DATA_DIR)
# A picture's address changes when the picture does (?v=), so a browser may keep it.
INSPIRATION_CACHE = {"Cache-Control": "private, max-age=31536000, immutable"}


class InspirationSubcategory(BaseModel):
    name: str
    count: int


class InspirationCategory(InspirationSubcategory):
    subcategories: list[InspirationSubcategory]


class InspirationSummary(BaseModel):
    # false: nothing has been brought onto this server yet (docs/image-inspiration.md)
    ready: bool
    total: int
    categories: list[InspirationCategory]


class InspirationItem(BaseModel):
    id: str
    title: str
    category: str
    subcategory: str
    width: int
    height: int
    prompt: str
    negative: str
    needs_reference: bool
    has_blanks: bool
    thumb: str


class InspirationPage(BaseModel):
    items: list[InspirationItem]
    total: int


class InspirationHiddenForm(BaseModel):
    hidden: bool


@router.get("/inspiration", response_model=InspirationSummary)
def get_inspiration_summary(user=Depends(get_verified_user)):
    return INSPIRATION.summary()


@router.get("/inspiration/items", response_model=InspirationPage)
def get_inspiration_items(
    category: str = Query(default="", max_length=60),
    subcategory: str = Query(default="", max_length=60),
    q: str = Query(default="", max_length=200),
    start: int = Query(default=0, ge=0),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=40, ge=1, le=100),
    user=Depends(get_verified_user),
):
    """``start`` picks where the mixed order begins (换一批); keep it while paging with ``offset``."""
    return INSPIRATION.page(
        category=category, subcategory=subcategory, query=q, start=start, offset=offset, limit=limit
    )


@router.get("/inspiration/{item_id}/thumb")
def get_inspiration_thumb(item_id: str, user=Depends(get_verified_user)):
    path = INSPIRATION.thumb(item_id)
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    return FileResponse(path, media_type="image/webp", headers=INSPIRATION_CACHE)


@router.post("/inspiration/{item_id}/hidden", response_model=bool)
def set_inspiration_hidden(
    item_id: str, form: InspirationHiddenForm, user=Depends(get_admin_user)
):
    """Take one picture off the tab for every account, or put it back."""
    if not INSPIRATION.set_hidden(item_id, form.hidden):
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=ERROR_MESSAGES.NOT_FOUND)
    return True
