"""The video studio's library (/workspace/videos): the videos Hermes and the runners made.

Rows are written by utils/video_library.py when a reply or a report hands a video over;
this lists them a page at a time (newest first, the same cursor as the image gallery) and
takes one out of the library.

The workbench starts its work here (``/tasks``, utils/video_tasks.py): a new Hermes chat with
the brief, its turn started on the server, so the workbench stays and follows the task while
the chat shows the same task as a card. Hermes or a runner does the making.

A runner started from Telegram reports there and never reaches a HaloWebUI chat: its notifier
(integrations/hermes-runner/reclaude-notify.py) posts the run's videos to ``/runner-videos``
with the notification token, and they are filed in the Hermes owner's library.

The workbench's 背景音乐 is an MP3 the user uploads (an ordinary file upload, not processed)
or picks again from their earlier ones: ``/music`` lists those.
"""

import asyncio
import logging
import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, or_

from open_webui.internal.db import get_db
from open_webui.models.chats import Chat, ChatMessage
from open_webui.models.files import File
from open_webui.models.image_studio import ImageStudioItem, ImageStudioItemModel, ImageStudioItems
from open_webui.models.users import Users
from open_webui.utils.auth import get_verified_user
from open_webui.utils.hermes_notify import notify_token_configured, verify_notify_token
from open_webui.utils.video_library import MediaDeleteError, RUN_VIDEOS_MAX, VIDEO_KIND, import_run_videos
from open_webui.utils import video_notes, video_tasks

log = logging.getLogger(__name__)

router = APIRouter()


class VideoPage(BaseModel):
    items: list[ImageStudioItemModel]
    # the cursor of the page after (pass it as ``before``), null at the end
    next: Optional[str] = None


@router.get("/items", response_model=VideoPage)
async def get_video_page(
    limit: int = Query(default=24, ge=1, le=100),
    before: Optional[str] = None,
    q: Optional[str] = None,
    user=Depends(get_verified_user),
    item_id: Optional[str] = None,
):
    """Newest-first keyset page. Search the card title as currently displayed, or the filename."""
    at, _, last_id = str(before or "").partition(":")
    try:
        cursor = (int(at), last_id) if last_id else None
    except ValueError:
        cursor = None

    item = ImageStudioItem
    filename = item.data["name"].as_string()
    with get_db() as db:
        rows = (
            db.query(item, Chat.id, Chat.title)
            .outerjoin(Chat, and_(Chat.id == item.data["chatId"].as_string(), Chat.user_id == item.user_id))
            .filter(item.user_id == user.id, item.kind == VIDEO_KIND)
        )
        if item_id is not None:
            rows = rows.filter(item.id == item_id)
        needle = (q or "").strip()[:200]
        if needle:
            # Match Videos.svelte's videoTitle fallback. Never trust a cached chat title:
            # renames take effect at once, and deleted/foreign chats cannot supply a label.
            card_title = func.coalesce(
                func.nullif(Chat.title, ""), func.nullif(item.data["runTitle"].as_string(), ""),
                func.nullif(item.data["title"].as_string(), ""), filename,
            )
            rows = rows.filter(or_(card_title.icontains(needle, autoescape=True),
                                   filename.icontains(needle, autoescape=True)))
        if cursor:
            stamp, key = cursor
            rows = rows.filter(or_(item.created_at < stamp, and_(item.created_at == stamp, item.id < key)))
        page = rows.order_by(item.created_at.desc(), item.id.desc()).limit(limit + 1).all()
        shown = []
        for row, chat_id, chat_title in page[:limit]:
            model = ImageStudioItemModel.model_validate(row)
            data = dict(model.data)
            if chat_id is not None:
                data["chatTitle"] = chat_title or ""
            else:
                data.pop("chatId", None)
                data.pop("chatTitle", None)
            # the notes themselves are read with the video that is opened
            notes = video_notes.count(data)
            data.pop(video_notes.FIELD, None)
            if notes:
                data["noteCount"] = notes
            shown.append(model.model_copy(update={"data": data}))
    return {"items": shown, "next": f"{shown[-1].created_at}:{shown[-1].id}" if len(page) > limit else None}


class VideoNotesForm(BaseModel):
    """What one device has (utils/video_notes.py): anything that is no note is left out."""

    rows: list[dict] = Field(default_factory=list, max_length=video_notes.ROWS_MAX * 2)
    gone: dict[str, float] = Field(default_factory=dict, max_length=video_notes.GONE_MAX * 2)
    checked: dict[str, dict] = Field(default_factory=dict, max_length=video_notes.CHECKED_MAX * 2)


@router.get("/items/{item_id}/notes")
async def get_video_notes(item_id: str, user=Depends(get_verified_user)):
    """时间码批注 of a library video, the same on every device."""
    found = video_notes.notes_of(user.id, item_id)
    if found is None:
        raise HTTPException(404, "视频不存在")
    return found


@router.put("/items/{item_id}/notes")
async def put_video_notes(item_id: str, form: VideoNotesForm, user=Depends(get_verified_user)):
    """Merges what a device has into what is kept and returns the whole."""
    found = video_notes.add_notes(user.id, item_id, form.model_dump())
    if found is None:
        raise HTTPException(404, "视频不存在")
    return found


class CoverLookup(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=100)


@router.post("/items/cover-status")
async def video_cover_status(form: CoverLookup, user=Depends(get_verified_user)):
    """Read only the requested covers, independent of their current keyset page."""
    with get_db() as db:
        rows = (db.query(ImageStudioItem.id, ImageStudioItem.data)
                .filter(ImageStudioItem.user_id == user.id, ImageStudioItem.kind == VIDEO_KIND,
                        ImageStudioItem.id.in_(form.ids)).all())
    return [{"id": row.id, **{k: row.data[k] for k in ("cover", "coverStatus", "coverError")
                              if k in (row.data or {})}} for row in rows]


# The home PC's state, published by the host (pc-status-publish.timer runs `pc status` every 30 s
# and writes it into the data volume): this container cannot reach the PC itself.
PC_STATUS_FILE = "pc-status.json"
PC_STATUS_STALE_SECONDS = 180
PC_STATES = ("ready", "off", "on-no-ssh", "on-untrusted", "on-wsl-hung")


@router.get("/pc")
async def get_pc_status(user=Depends(get_verified_user)):
    """家里电脑在不在线 (生成位置): ``state`` ready | off | on-no-ssh | on-untrusted | on-wsl-hung | unknown
    (no report, or none for PC_STATUS_STALE_SECONDS), ``checkedAt`` (ms) of the last check."""
    import json
    import os
    import time

    from open_webui.env import DATA_DIR

    try:
        with open(os.path.join(DATA_DIR, PC_STATUS_FILE), encoding="utf-8") as f:
            data = json.load(f)
        state, checked = str(data.get("state") or ""), int(data.get("checked") or 0)
    except (OSError, ValueError, TypeError, AttributeError):
        return {"state": "unknown", "checkedAt": None}
    if state not in PC_STATES or time.time() - checked > PC_STATUS_STALE_SECONDS:
        return {"state": "unknown", "checkedAt": checked * 1000 or None}
    return {"state": state, "checkedAt": checked * 1000}


class MusicFile(BaseModel):
    id: str
    name: str
    size: int = 0
    createdAt: int = 0


class MusicPage(BaseModel):
    items: list[MusicFile]
    next: Optional[str] = None


# The audio the workbench takes as music, a song or a poem read aloud (src/lib/utils/video-brief.ts
# musicFileProblem). Earlier M4A / WAV uploads (a voice memo sent to a chat) are listed too.
MUSIC_EXTENSIONS = ("mp3", "m4a", "wav")


def _is_music():
    return or_(*(File.filename.ilike(f"%.{ext}") for ext in MUSIC_EXTENSIONS))


def _music_page(user_id, limit, before=None, q=None):
    with get_db() as db:
        rows = db.query(File.id, File.filename, File.meta, File.created_at).filter(
            File.user_id == user_id, File.path.isnot(None), _is_music()
        )
        needle = (q or "").strip()
        if needle:
            display = func.coalesce(func.nullif(File.meta["name"].as_string(), ""), File.filename)
            rows = rows.filter(display.icontains(needle, autoescape=True))
        if before is not None:
            match = re.fullmatch(r"([0-9]{1,15}):([A-Za-z0-9_-]{1,128})", before)
            if not match:
                raise HTTPException(400, "无效的音乐分页位置，请刷新重试")
            stamp, key = int(match[1]), match[2]
            rows = rows.filter(or_(File.created_at < stamp, and_(File.created_at == stamp, File.id < key)))
        page = rows.order_by(File.created_at.desc(), File.id.desc()).limit(limit + 1).all()
    items = []
    for row in page[:limit]:
        meta = row.meta if isinstance(row.meta, dict) else {}
        name = str(meta.get("name") or row.filename)
        items.append(MusicFile(id=row.id, name=name, size=int(meta.get("size") or 0),
                               createdAt=int(row.created_at or 0) * 1000))
    last = page[limit - 1] if len(page) > limit else None
    return MusicPage(items=items, next=f"{last.created_at}:{last.id}" if last else None)


@router.get("/music", response_model=list[MusicFile])
async def get_music(limit: int = Query(default=12, ge=1, le=50), user=Depends(get_verified_user)):
    """Recent own MP3 / M4A / WAV uploads, kept for older clients."""
    return _music_page(user.id, limit).items


@router.get("/music/page", response_model=MusicPage)
async def get_music_page(limit: int = Query(default=24, ge=1, le=50),
                         before: Optional[str] = Query(default=None, max_length=150),
                         q: Optional[str] = Query(default=None, max_length=200), user=Depends(get_verified_user)):
    """Search all earlier uploads, not just names on the first page."""
    return _music_page(user.id, limit, before, q)



def _delete_incomplete(freed: int):
    detail = f"已移除 {freed} 字节；其余删除未完成，保留记录，可重试。" if freed else "删除未完成，保留记录，可重试。"
    return JSONResponse(status_code=503, content={"deleted": False, "freed": freed, "detail": detail})


@router.delete("/items/{item_id}")
async def delete_video(item_id: str, files: bool = False, user=Depends(get_verified_user)):
    """Takes a video out of the library; ``files=true`` also deletes the video file and its cover
    for good (frees the space; the chat that showed it can no longer play it). Returns
    ``{"deleted": true, "freed": <bytes>}``."""
    from open_webui.utils.video_library import delete_video as remove

    if not item_id.startswith("video_"):
        raise HTTPException(404, "视频不存在")
    try:
        freed = remove(user.id, item_id, files=files)
    except MediaDeleteError as exc:
        return _delete_incomplete(exc.freed)
    if freed is None:
        raise HTTPException(404, "视频不存在")
    return {"deleted": True, "freed": freed}


@router.delete("/music/{file_id}")
async def delete_music(file_id: str, user=Depends(get_verified_user)):
    """Delete exactly the selected upload, never another mix with matching name/size."""
    from open_webui.utils.video_library import delete_owned_file

    with get_db() as db:
        row = db.query(File.id).filter(File.id == file_id, File.user_id == user.id, _is_music()).first()
        if row is None:
            raise HTTPException(404, "音乐不存在")
    try:
        return {"deleted": 1, "freed": delete_owned_file(user.id, file_id)}
    except MediaDeleteError as exc:
        return _delete_incomplete(exc.freed)


THUMB_CACHE_SECONDS = 7 * 24 * 3600


@router.get("/thumb/{file_id}")
async def get_video_thumb(file_id: str, user=Depends(get_verified_user)):
    """缩略图: the first frame of one of the user's video files as a small JPEG (at most
    video_cover.THUMB_MAX_SIDE), for the tiles and players of a video without a cover. A file
    never changes under its id, so the browser keeps it."""
    from open_webui.models.files import Files
    from open_webui.storage.provider import Storage
    from open_webui.utils import video_cover

    file = Files.get_file_by_id(file_id)
    if file is None or not file.path or (file.user_id != user.id and getattr(user, "role", "") != "admin"):
        raise HTTPException(404, "视频不存在")
    meta = file.meta or {}
    kind = str(meta.get("content_type") or "")
    if not kind.startswith("video/") and not str(file.filename or "").lower().endswith(
        (".mp4", ".m4v", ".mov", ".webm", ".mkv")
    ):
        raise HTTPException(404, "不是视频")
    try:
        jpeg = await video_cover.thumbnail(file.id, Storage.get_file(file.path))
    except Exception as exc:  # noqa: BLE001 — the tile stays dark
        log.info("video thumb for %s unavailable: %r", file_id, exc)
        raise HTTPException(404, "读不出画面")
    return Response(
        jpeg, media_type="image/jpeg", headers={"Cache-Control": f"private, max-age={THUMB_CACHE_SECONDS}"}
    )


class TrimSegmentForm(BaseModel):
    start: float = Field(ge=0)
    end: float = Field(gt=0)
    mute: bool = False


class VideoTrimForm(BaseModel):
    segments: list[TrimSegmentForm] = Field(min_length=1, max_length=20)
    title: Optional[str] = Field(default=None, max_length=160)


@router.post("/items/{item_id}/trim", response_model=ImageStudioItemModel)
async def trim_library_video(
    request: Request,
    item_id: str,
    form: VideoTrimForm,
    user=Depends(get_verified_user),
):
    """Lightweight head/tail trim or multi-segment cut of an owned library video.

    Always creates a new library video and leaves the original untouched.
    """
    import asyncio
    import os
    import tempfile
    import time
    import uuid

    from open_webui.models.files import FileForm, Files
    from open_webui.storage.provider import Storage
    from open_webui.utils import video_cover
    from open_webui.utils.video_library import DigestingUpload, record_video, set_video_fields
    from open_webui.utils.video_trim import TrimSegment, VideoTrimError, trim_video

    row = ImageStudioItems.get_item(user.id, item_id, kind=VIDEO_KIND)
    if row is None:
        raise HTTPException(404, "视频不存在")
    src_data = row.data or {}
    src_file_id = str(src_data.get("fileId") or "").strip()
    src_file = Files.get_file_by_id(src_file_id) if src_file_id else None
    if src_file is None or not src_file.path or (src_file.user_id != user.id and getattr(user, "role", "") != "admin"):
        raise HTTPException(404, "原视频文件不存在")

    try:
        src_path = Storage.get_file(src_file.path)
    except (FileNotFoundError, OSError) as exc:
        raise HTTPException(404, "原视频文件不存在") from exc
    if not src_path or not os.path.isfile(src_path):
        raise HTTPException(404, "原视频文件不存在")

    base_title = str(form.title or "").strip() or f"{src_data.get('title') or os.path.splitext(src_data.get('name') or 'video')[0]}（裁切）"
    base_title = base_title[:160]
    safe_stem = re.sub(r"[^\u4e00-\u9fa5A-Za-z0-9._-]+", "_", base_title).strip("._-") or "trimmed"
    out_name = f"{safe_stem[:80]}.mp4"

    def _store_trimmed(path: str, storage_name: str) -> tuple[int, str, str]:
        with open(path, "rb") as handle:
            digesting = DigestingUpload(handle)
            uploaded_size, uploaded_path = Storage.upload_file(digesting, storage_name)
            return uploaded_size, uploaded_path, digesting.digest.hexdigest()

    with tempfile.TemporaryDirectory(prefix="halo-trim-") as tmpdir:
        dst_path = os.path.join(tmpdir, "trimmed.mp4")
        try:
            await trim_video(
                src_path,
                dst_path,
                [TrimSegment(start=s.start, end=s.end, mute=s.mute) for s in form.segments],
            )
        except VideoTrimError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc

        file_id = str(uuid.uuid4())
        size, stored_path, sha256 = await asyncio.to_thread(
            _store_trimmed, dst_path, f"{file_id}_{out_name}"
        )

    def _cleanup_orphan() -> None:
        # insert_new_file can return None even after commit (refresh failed).
        # This UUID belongs only to this attempt; deleting an absent row is safe.
        try:
            if not Files.delete_file_by_id(file_id):
                log.warning("cleanup orphan file row %s failed", file_id)
        except Exception:  # noqa: BLE001 — best-effort rollback
            log.warning("cleanup orphan file row %s failed", file_id, exc_info=True)
        try:
            Storage.delete_file(stored_path)
        except Exception:  # noqa: BLE001 — best-effort rollback
            log.warning("cleanup orphan trimmed file %s failed", stored_path, exc_info=True)

    try:
        stored = Files.insert_new_file(
            user.id,
            FileForm(
                id=file_id,
                filename=out_name,
                path=stored_path,
                meta={
                    "name": out_name,
                    "content_type": "video/mp4",
                    "size": size,
                    "data": {"source": "video-trim", "trimmed_from": item_id},
                },
            ),
        )
        if stored is None:
            raise HTTPException(500, "裁切完成但保存文件记录失败")
        new_id = record_video(
            user.id,
            file_id=file_id,
            name=out_name,
            size=size,
            content_type="video/mp4",
            origin=str(src_data.get("origin") or "hermes"),
            created_at_ms=int(time.time() * 1000),
            content_sha256=sha256,
        )
        if not new_id:
            raise HTTPException(500, "裁切完成但写入视频库失败")
    except Exception:
        _cleanup_orphan()
        raise
    set_video_fields(user.id, new_id, {"title": base_title})
    if video_cover.may_cover(request, user):
        try:
            video_cover.start(request, user, new_id)
        except Exception:  # noqa: BLE001 — cover is optional
            log.info("skip cover trigger for trimmed video %s", new_id)
    created = ImageStudioItems.get_item(user.id, new_id, kind=VIDEO_KIND)
    if created is None:
        raise HTTPException(500, "读取裁切后的视频记录失败")
    return created


@router.post("/items/{item_id}/cover", response_model=ImageStudioItemModel)
async def redraw_cover(request: Request, item_id: str, user=Depends(get_verified_user)):
    """重新生成封面: draws a new cover for one of the user's videos (in the background; the row's
    ``coverStatus`` says how it goes). 409 while one is already being drawn."""
    from open_webui.utils import video_cover

    row = ImageStudioItems.get_item(user.id, item_id, kind=VIDEO_KIND)
    if row is None:
        raise HTTPException(404, "视频不存在")
    if not video_cover.may_cover(request, user):
        raise HTTPException(403, "生图未开启或无权使用，不能生成封面")
    if video_cover.busy(row.data or {}, force=True):
        raise HTTPException(409, "封面正在生成")
    video_cover.start(request, user, item_id, force=True)
    return row.model_copy(update={"data": {**(row.data or {}), "coverStatus": "generating",
                                           "coverStartedAt": video_cover.now_ms()}})


class CoverImageForm(BaseModel):
    # the video's frame to redraw (JPEG/PNG, base64), the video's size and its title
    frame: str = Field(min_length=100, max_length=8 * 1024 * 1024)
    width: int = Field(ge=16, le=8192)
    height: int = Field(ge=16, le=8192)
    title: str = Field(default="", max_length=200)


@router.post("/cover-image")
async def draw_cover_image(request: Request, form: CoverImageForm):
    """封面 for a video the studio pipeline made (skill video-studio scripts/cover.py, on this host,
    for videos rendered here or on the home PC): gpt-image redraws the frame as the cover (offiagy when
    gpt-image fails), cut to the video's size, drawn as the Hermes owner (the admin). Notification
    token, like /runner-videos. Returns ``{"image": <JPEG base64>, "model"}``; the pipeline puts it
    in frame 0 of the video."""
    import base64
    import binascii

    from open_webui.utils import video_cover

    if not notify_token_configured():
        raise HTTPException(503, "HERMES_AGENT_NOTIFY_TOKEN is not set")
    if not verify_notify_token(request.headers.get("Authorization")):
        raise HTTPException(401, "invalid notification token")
    owner = Users.get_first_user()
    if owner is None:
        raise HTTPException(503, "no account to draw the cover for")
    if not video_cover.may_cover(request, owner):
        raise HTTPException(403, "生图未开启或无权使用，不能生成封面")
    try:
        frame = base64.b64decode(form.frame.split(",", 1)[-1], validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(400, "frame is not base64")
    title = video_cover.cover_title("", form.title) if form.title.strip() else "视频"
    try:
        cover, model = await asyncio.wait_for(
            video_cover.draw_from_frame(request, owner, frame, form.width, form.height, title),
            video_cover.TIMEOUT_SECONDS,
        )
    except HTTPException:
        raise
    except asyncio.TimeoutError:
        raise HTTPException(504, "封面没画出来：封面生成超时")
    except Exception as exc:  # noqa: BLE001
        log.warning("cover-image failed: %r", exc)
        raise HTTPException(502, f"封面没画出来：{video_cover.error_text(exc)}")
    return {"image": base64.b64encode(cover).decode("ascii"), "model": model}


class RunnerVideosForm(BaseModel):
    run_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9._-]+$")
    runner: str = Field(default="", max_length=32)
    platform: str = Field(default="", max_length=32)
    title: str = Field(default="", max_length=400)
    paths: list[str] = Field(min_length=1, max_length=RUN_VIDEOS_MAX)
    versions: dict[str, str] = Field(default_factory=dict, max_length=RUN_VIDEOS_MAX)


@router.post("/runner-videos")
async def file_runner_videos(request: Request, form: RunnerVideosForm):
    """A background run's videos, from its notifier, into the library of the account that
    owns Hermes (the first user, the admin): the run reported to Telegram, not to a chat here.
    Each path is fetched from Hermes like a report's MEDIA tag; a run filed before is skipped."""
    if not notify_token_configured():
        raise HTTPException(503, "HERMES_AGENT_NOTIFY_TOKEN is not set")
    if not verify_notify_token(request.headers.get("Authorization")):
        raise HTTPException(401, "invalid notification token")
    owner = Users.get_first_user()
    if owner is None:
        raise HTTPException(503, "no account to file the videos for")
    run = {"run_id": form.run_id, "runner": form.runner, "platform": form.platform, "title": form.title}
    result = await import_run_videos(request, owner, paths=form.paths, run=run, versions=form.versions)
    log.info(
        "run %s videos: %d stored, %d already filed, %d failed",
        form.run_id, len(result["stored"]), len(result["skipped"]), len(result["failed"]),
    )
    return result


class TaskFile(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    name: str = Field(default="", max_length=300)
    type: str = Field(default="file", pattern=r"^(image|file)$")


class StartTaskForm(BaseModel):
    brief: str = Field(min_length=1, max_length=video_tasks.BRIEF_MAX_CHARS)
    idea_note: str = Field(default="", max_length=1024)
    # the user's own words: the task's first name, until the chat is named
    idea: str = Field(default="", max_length=video_tasks.BRIEF_MAX_CHARS)
    files: list[TaskFile] = Field(default_factory=list, max_length=video_tasks.FILES_MAX)
    maker: str = Field(default="", max_length=32)
    # one per click of 开始制作: the same key again is the same request resent
    client_key: str = Field(default="", max_length=64, pattern=r"^[A-Za-z0-9_-]*$")


def _task_error(exc: video_tasks.VideoTaskError) -> HTTPException:
    return HTTPException(exc.status_code, exc.detail)


@router.post("/tasks")
async def start_video_task(request: Request, form: StartTaskForm, user=Depends(get_verified_user)):
    """开始制作: a new Hermes chat with the brief, its turn started here. Returns the task."""
    try:
        return await video_tasks.start_task(
            request, user, brief=form.brief, idea=form.idea, idea_note=form.idea_note,
            files=[f.model_dump() for f in form.files], maker=form.maker, client_key=form.client_key,
        )
    except video_tasks.VideoTaskError as exc:
        raise _task_error(exc)


@router.get("/tasks")
async def list_video_tasks(limit: int = Query(default=video_tasks.LIST_LIMIT, ge=1, le=30),
                           user=Depends(get_verified_user)):
    """The newest tasks, newest first, each as it stands now."""
    return video_tasks.list_tasks(user.id, limit)


@router.get("/tasks/page")
def page_video_tasks(limit: int = Query(default=24, ge=1, le=30),
                     before: Optional[str] = Query(default=None, max_length=150), user=Depends(get_verified_user)):
    try:
        return video_tasks.task_page(user.id, limit, before)
    except video_tasks.VideoTaskError as exc:
        raise _task_error(exc)


@router.get("/tasks/receipt")
async def find_video_submission(
    response: Response,
    client_key: str = Query(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$"),
    user=Depends(get_verified_user),
):
    """Find a submitted click without launching a task, even after a process restart."""
    response.headers["Cache-Control"] = "private, no-store"
    return video_tasks.submission_receipt(user.id, client_key)


@router.get("/tasks/{chat_id}")
async def get_video_task(chat_id: str, user=Depends(get_verified_user)):
    task = video_tasks.get_task(user.id, chat_id) if len(chat_id) <= 128 else None
    if task is None:
        raise HTTPException(404, "这个视频任务不存在")
    return task


@router.delete("/tasks/{chat_id}")
async def delete_video_task(chat_id: str, user=Depends(get_verified_user)):
    """删除任务: the task's chat and the videos it made (their files and covers, for good). Refused
    while it is still being made (stop it first). Videos left on the home PC are not touched.
    Returns ``{"deleted": true, "videos": <n>, "freed": <bytes>}``."""
    from open_webui.utils.video_library import delete_video as remove

    task = video_tasks.get_task(user.id, chat_id)
    if task is None:
        raise HTTPException(404, "任务不存在")
    if task["state"] in ("running", "background"):
        raise HTTPException(409, "还在制作，先停止再删除")
    freed, count = 0, 0
    for video in task.get("videos") or []:
        try:
            gone = remove(user.id, video["id"], files=True)
        except MediaDeleteError as exc:
            return _delete_incomplete(freed + exc.freed)
        if gone is not None:
            freed += gone
            count += 1
    # The generic chat deletion commits message, chat and share cleanup separately.
    # Here the chat is the retry handle: commit all three deletes or leave it intact.
    try:
        with get_db() as db:
            if db.query(Chat).filter_by(id=chat_id, user_id=user.id).delete() != 1:
                return _delete_incomplete(freed)
            db.query(ChatMessage).filter_by(chat_id=chat_id).delete()
            db.query(Chat).filter_by(user_id=f"shared-{chat_id}").delete()
            db.commit()
    except Exception:
        log.exception("Video task record cleanup failed for %s", chat_id)
        return _delete_incomplete(freed)
    return {"deleted": True, "videos": count, "freed": freed}


class VideoStopForm(BaseModel):
    expected_ref: str = Field(min_length=1, max_length=256)


@router.post("/tasks/{chat_id}/stop")
async def stop_video_task(request: Request, chat_id: str, form: VideoStopForm, user=Depends(get_verified_user)):
    """Stops the Hermes turn still working on it, or the runner it handed the work to."""
    if len(chat_id) > 128:
        raise HTTPException(404, "这个视频任务不存在")
    try:
        return await video_tasks.stop(request, user, chat_id, expected_ref=form.expected_ref)
    except video_tasks.VideoTaskError as exc:
        raise _task_error(exc)


class VideoReplyForm(BaseModel):
    # approve: 就按这个做 · revise: 按意见改小样 · answer: 回复问题 · again: 再改一版
    # resume: 继续（原执行器接着做） · handoff: 换 target 接手
    action: str = Field(pattern=r"^(approve|revise|answer|again|resume|handoff)$")
    text: str = Field(default="", max_length=video_tasks.REPLY_TEXT_MAX)
    # handoff: who takes over (officlaude / offiagy / codex)
    target: str = Field(default="", max_length=32, pattern=r"^[a-z]*$")
    # the round the card showed (its messageId): a task that moved on is not answered blindly
    expected_ref: str = Field(min_length=1, max_length=128)
    # one per click: the same key again is the same answer resent
    client_key: str = Field(default="", max_length=64, pattern=r"^[A-Za-z0-9_-]*$")


@router.post("/tasks/{chat_id}/reply")
async def reply_video_task(request: Request, chat_id: str, form: VideoReplyForm, user=Depends(get_verified_user)):
    """An answer from the task's card (画面小样 go-ahead or changes, a question's answer, another
    version of the finished video): the chat's next message, the task follows it. Returns the task."""
    if len(chat_id) > 128:
        raise HTTPException(404, "这个视频任务不存在")
    try:
        return await video_tasks.reply(request, user, chat_id, action=form.action, text=form.text, target=form.target,
                                       expected_ref=form.expected_ref, client_key=form.client_key)
    except video_tasks.VideoTaskError as exc:
        raise _task_error(exc)
