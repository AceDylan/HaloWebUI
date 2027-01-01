"""The video library: every video Hermes hands over, in a chat reply or a runner's report.

Hermes and the runners make videos on the host and name them with ``MEDIA:<path>``;
hermes_media fetches each one into the user's files (hermes_agent._store_generated_file).
A video stored there is also written here, as one row of the studio item table
(models/image_studio.py) with kind ``video``, so the video studio (/workspace/videos) lists
them a page at a time however many pile up. The file stays where the chat shows it: taking
a video out of the library leaves the chat alone.

One row per video, not per stored copy: a reply recovered after a reconnect fetches the
same file again, and a later reply may hand the same file over once more. Chat deliveries
are told apart by chat, name and uploaded bytes (a re-cut of the same length is a new row);
runner imports retain their run/path/revision identity. Existing legacy name/size rows stay
untouched.
"""

import asyncio
import hashlib
import json
import logging
import os
import re
import threading
import time
from typing import Optional

from open_webui.models.image_studio import ImageStudioItemForm, ImageStudioItems

log = logging.getLogger(__name__)

VIDEO_KIND = "video"
# Where a video came from: Hermes' own reply, or a runner's report (codex, reclaude, …).
VIDEO_ORIGINS = ("hermes", "runner")


class DigestingUpload:
    """Hash bytes as storage reads the upload in chunks; no second read or full-video copy."""

    def __init__(self, stream):
        self.stream = stream
        self.digest = hashlib.sha256()

    def read(self, size=-1):
        data = self.stream.read(size)
        self.digest.update(data)
        return data


def _delivery_id(*, file_id, name, chat_id, run, content_sha256):
    # The same bytes shown again in one chat (a retry, a report repeating the file) are the
    # same video and keep their cover; for incomplete provenance a second row is safer than
    # overwriting a different cut.
    scope = chat_id or (run or {}).get("run_id")
    if scope and re.fullmatch(r"[0-9a-f]{64}", content_sha256 or ""):
        parts = ["delivery-v1", scope, name, content_sha256]
    else:
        parts = ["file-v1", file_id]
    payload = json.dumps(parts, separators=(",", ":"), ensure_ascii=False).encode()
    return "video_" + hashlib.sha256(payload).hexdigest()


def _run_fields(run: Optional[dict]) -> dict:
    """Which background run made it (a runner's report): ``runId``, ``runner``, ``platform``
    (where the run was started: ``telegram``, ``api_server`` …), ``runTitle`` (its task)."""
    if not isinstance(run, dict):
        return {}
    fields = {
        "runId": str(run.get("run_id") or "").strip()[:64],
        "runner": re.sub(r"-runner$", "", str(run.get("runner") or "").strip().lower())[:32],
        "platform": str(run.get("platform") or "").strip()[:32],
        "runTitle": " ".join(str(run.get("title") or "").split())[:120],
    }
    return {key: value for key, value in fields.items() if value}


def video_form(
    *,
    file_id: str,
    name: str,
    size: int,
    content_type: str,
    chat_id: Optional[str] = None,
    origin: str = "hermes",
    created_at_ms: Optional[int] = None,
    run: Optional[dict] = None,
    content_sha256: Optional[str] = None,
) -> ImageStudioItemForm:
    name = os.path.basename(str(name or "").strip()) or "video.mp4"
    # Only the authenticated runner importer supplies this server-computed identity.
    source_key = (run or {}).get("_artifact_key", "") if origin == "runner" else ""
    if isinstance(source_key, str) and re.fullmatch(r"[a-f0-9]{40}", source_key):
        item_id = f"video_{source_key}"
    else:
        item_id = _delivery_id(file_id=file_id, name=name, chat_id=chat_id, run=run,
                               content_sha256=content_sha256)
    data = {
        "id": item_id,
        "fileId": file_id,
        "url": f"/api/v1/files/{file_id}/content",
        "name": name,
        "title": os.path.splitext(name)[0] or name,
        "size": int(size or 0),
        "contentType": content_type or "video/mp4",
        "origin": origin if origin in VIDEO_ORIGINS else "hermes",
        "createdAt": int(created_at_ms or time.time() * 1000),
        **_run_fields(run),
    }
    chat_id = str(chat_id or "").strip()
    if chat_id and not chat_id.startswith("local:"):
        data["chatId"] = chat_id
    return ImageStudioItemForm(id=item_id, kind=VIDEO_KIND, data=data)


# The cover drawn for a video once it is in (utils/video_cover.py): kept when the same video
# is filed again (a reply recovered after a reconnect fetches it a second time).
COVER_FIELDS = ("cover", "coverFileId", "coverStatus", "coverStartedAt", "coverAt", "coverModel", "coverError")
# …and so are the notes written on it (utils/video_notes.py)
KEPT_FIELDS = (*COVER_FIELDS, "notes")

# A cover being drawn and a note being written both read a video's row and write it back: one at a
# time, or the slower one would put the other's work back to what it was.
ROW_LOCK = threading.RLock()


# 画面小样 (skill video-studio「画面小样」): a reply or report whose first lines say 画面小样 and
# that stops on a QUESTION. A short mp4 it hands over (a poem's hardest motion, say) is a sample to
# look at, not a finished video: it is stored for the chat but kept out of the library (no cover,
# the task is not done). utils/video_tasks.py shows it on the task's card.
_SAMPLE_HEAD_RE = re.compile(r"^[\s#>*_`-]*画面小样")
_SAMPLE_QUESTION_RE = re.compile(r"^\s*(?:\*\*)?QUESTION(?:\*\*)?\s*[:：]", re.MULTILINE)
SAMPLE_HEAD_LINES = 6


def is_sample_round(text) -> bool:
    """*text* (a reply, or a runner's report with its headline) shows 画面小样 and waits."""
    text = str(text or "")
    head = [line for line in text.splitlines() if line.strip()][:SAMPLE_HEAD_LINES]
    return any(_SAMPLE_HEAD_RE.match(line) for line in head) and bool(_SAMPLE_QUESTION_RE.search(text))


def sample_aware(metadata: dict, text) -> dict:
    """*metadata* for storing the files *text* hands over: marked when they are 画面小样."""
    return {**metadata, "media_sample": True} if is_sample_round(text) else metadata


def _get_video(user_id: str, item_id: str):
    return ImageStudioItems.get_item(user_id, item_id, kind=VIDEO_KIND)


def record_video(user_id: str, **kwargs) -> Optional[str]:
    """Adds a stored video to the user's library; returns its library id (None when it could not
    be filed). Never fails the reply or report it came in."""
    if not user_id:
        return None
    try:
        form = video_form(**kwargs)
        with ROW_LOCK:
            old = _get_video(user_id, form.id)
            if old is not None:
                form.data.update({key: old.data[key] for key in KEPT_FIELDS if key in (old.data or {})})
            ImageStudioItems.upsert_items(user_id, [form])
        return form.id
    except Exception as e:  # noqa: BLE001 — the video is already in the chat
        log.warning("Could not add a video to the video library: %s", e)
        return None


def set_video_fields(user_id: str, item_id: str, fields: dict) -> Optional[dict]:
    """Merges *fields* (None removes one) into a library video's data; None when it is not
    (or no longer) in the library."""
    with ROW_LOCK:
        row = _get_video(user_id, item_id)
        if row is None:
            return None
        data = {**(row.data or {}), **fields}
        data = {key: value for key, value in data.items() if value is not None}
        ImageStudioItems.upsert_items(user_id, [ImageStudioItemForm(id=item_id, kind=VIDEO_KIND, data=data)])
        return data


# The video studio's brief (src/lib/utils/video-brief.ts) starts with this line, after a runner's
# command when a runner makes it: the chat it went out in is a video chat from its first turn
# (the history marks it 视频, utils/chat_kinds.py), before any video comes back.
VIDEO_BRIEF_HEAD = "请制作一个视频（来自 HaloWebUI 视频工作台）"
CHAT_META_KEY = "video_studio"
_COMMAND = re.compile(r"^/[A-Za-z][\w-]*\s+")


def is_video_brief(text) -> bool:
    if isinstance(text, list):
        text = "".join(str(part.get("text") or "") for part in text if isinstance(part, dict))
    return _COMMAND.sub("", str(text or "").lstrip(), count=1).startswith(VIDEO_BRIEF_HEAD)


def mark_video_chat(chat_id: str, messages) -> bool:
    """Marks the chat when its newest message is a video studio brief. Returns whether it was
    marked now (False: not a brief, already marked, or no such chat)."""
    from open_webui.models.chats import Chats

    last = next((m for m in reversed(messages or []) if isinstance(m, dict) and m.get("role") == "user"), None)
    if not chat_id or last is None or not is_video_brief(last.get("content")):
        return False
    try:
        chat = Chats.get_chat_by_id(chat_id)
        if chat is None or (chat.meta or {}).get(CHAT_META_KEY):
            return False
        Chats.set_chat_meta_value_by_id(chat_id, CHAT_META_KEY, True)
        return True
    except Exception:  # noqa: BLE001 — only the history's mark
        log.warning("Could not mark a video chat", exc_info=True)
        return False


class MediaDeleteError(Exception):
    """The delete is incomplete. Only bytes positively removed in this attempt are counted."""

    def __init__(self, freed: int = 0):
        super().__init__("媒体删除未完成，保留记录以便重试")
        self.freed = freed


def delete_owned_file(user_id: str, file_id: str) -> int:
    """Remove exactly one owned file. Storage must confirm deletion before its row is removed."""
    from open_webui.internal.db import get_db
    from open_webui.models.files import File
    from open_webui.storage.provider import Storage
    from open_webui.utils.video_cover import drop_thumb

    if not file_id:
        return 0
    freed = 0
    try:
        # Don't turn a failed database read into "file already gone". A missing row really is
        # normal on a retry, as is a missing local file after a successful unlink + failed commit.
        with get_db() as db:
            row = db.query(File).filter_by(id=file_id, user_id=user_id).first()
            if row is None:
                return 0
            if row.path:
                freed = Storage.delete_file(row.path)
            db.delete(row)
            db.commit()
    except Exception as exc:
        log.warning("media delete incomplete for %s", file_id, exc_info=True)
        raise MediaDeleteError(freed) from exc
    drop_thumb(file_id)
    return freed


def delete_video(user_id: str, item_id: str, files: bool = True) -> Optional[int]:
    """Takes a video out of the library; with *files* also deletes the video file and its cover
    (frees the space; the chat that showed it can no longer play it). Bytes freed, None when the
    video is not in the library."""
    row = _get_video(user_id, item_id)
    if row is None:
        return None
    freed = 0
    try:
        if files:
            data = row.data or {}
            for key in ("fileId", "coverFileId"):
                freed += delete_owned_file(user_id, str(data.get(key) or ""))
        ImageStudioItems.delete_item_by_id_and_user_id(item_id, user_id)
    except MediaDeleteError as exc:
        raise MediaDeleteError(freed + exc.freed) from exc
    except Exception as exc:
        raise MediaDeleteError(freed) from exc
    return freed


VIDEO_EXTENSIONS = (".mp4", ".m4v", ".mov", ".webm", ".mkv")
RUN_VIDEOS_MAX = 12  # contract of the authenticated notification endpoint


def _artifact_key(run_id, path, stream=None, revision=None):
    """Read in bounded chunks. Same path may be overwritten by a new render of the same size."""
    key = hashlib.sha256()
    key.update(f"{run_id}\0{os.path.normpath(path)}\0".encode())
    if revision:
        key.update(b"stat\0" + revision.encode())
    else:
        key.update(b"bytes\0")
        while chunk := stream.read(1024 * 1024):
            key.update(chunk)
        stream.seek(0)
    return key.hexdigest()[:40]


async def import_run_videos(request, user, *, paths: list[str], run: dict, fetch=None, versions=None) -> dict:
    """Files the videos a background run made into *user*'s library when its report never
    reached a HaloWebUI chat (a run started from Telegram): each path is fetched from Hermes
    (GET /v1/media, as a report's MEDIA tag is) and stored as one of the user's files.
    Returns ``{"stored": [...], "skipped": [...], "failed": [{"path", "reason"}]}``.
    *fetch(path)* replaces the Hermes fetch in tests."""
    from open_webui.utils.hermes_agent import _store_generated_file
    from open_webui.utils.hermes_media import _fetch_from_hermes, hermes_media_url, media_kind

    out = {"stored": [], "skipped": [], "failed": []}
    wanted = []
    for path in paths:
        path = str(path or "").strip()
        if path.startswith("/") and path.lower().endswith(VIDEO_EXTENSIONS) and path not in wanted:
            wanted.append(path)
    for path in wanted[RUN_VIDEOS_MAX:]:
        out["failed"].append({"path": path, "reason": f"每次最多 {RUN_VIDEOS_MAX} 个视频，请分批重试"})
    wanted = wanted[:RUN_VIDEOS_MAX]
    # New notifiers report an opaque local stat revision. A byte-identical callback can skip
    # the remote download. Legacy notifications lack revisions, so compare the fetched bytes.
    keys = {p: _artifact_key(run.get("run_id"), p, revision=(versions or {})[p])
            for p in wanted if isinstance((versions or {}).get(p), str) and 0 < len(versions[p]) <= 160}
    out["skipped"] = [p for p in wanted if p in keys and _get_video(user.id, f"video_{keys[p]}") is not None]
    wanted = [p for p in wanted if p not in out["skipped"]]
    if not wanted:
        return out
    if fetch is None:
        from open_webui.utils.hermes_sessions import _connection, resolve_hermes_model

        model = await resolve_hermes_model(request, user)
        api_root, headers = _connection(request, user, model)
        media_url = hermes_media_url(api_root)

        async def fetch(path):
            return await _fetch_from_hermes(media_url, headers, path)

    for path in wanted:
        name = os.path.basename(path)
        try:
            handle, content_type, problem = await fetch(path)
        except Exception as e:  # noqa: BLE001
            handle, content_type, problem = None, None, f"取回出错：{e}"
        if handle is None:
            out["failed"].append({"path": path, "reason": problem or "取不回"})
            continue
        try:
            if media_kind(content_type or "", name) != "video":
                out["failed"].append({"path": path, "reason": f"不是视频（{content_type}）"})
                continue
            key = keys.get(path) or await asyncio.to_thread(_artifact_key, run.get("run_id") or "", path, handle)
            if _get_video(user.id, f"video_{key}") is not None:
                out["skipped"].append(path)
                continue
            metadata = {"chat_id": None, "media_origin": "runner", "video_run": {**run, "_artifact_key": key}}
            _store_generated_file(request, user, metadata, name, handle, content_type or "video/mp4")
            out["stored"].append(path)
        except Exception as e:  # noqa: BLE001
            log.warning("Could not store run video %s: %s", name, e)
            out["failed"].append({"path": path, "reason": "保存失败"})
        finally:
            handle.close()
    return out
