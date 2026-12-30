"""链接要点 (utils/link_digest.py): start one from a link, pasted text or a video file, then read it
while it runs."""

import logging
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from open_webui.utils import link_digest as digest
from open_webui.utils import vault_notes
from open_webui.utils.auth import get_verified_user

log = logging.getLogger(__name__)
router = APIRouter()

# the Gemini models that take a video, the cheap one first
VIDEO_MODELS = ("gemini-flash", "gemini-chat")


class DigestForm(BaseModel):
    text: str = Field(min_length=1, max_length=digest.INPUT_MAX_CHARS)


def video_model(models: dict, user) -> tuple[str, str]:
    """(id, name) of the user's Gemini model that watches videos. One hidden from the model menus
    counts too: hiding only keeps it out of the menus."""
    from open_webui.utils.assistant_library import selection_id
    from open_webui.utils.decision_model import _allowed

    names: dict[str, dict] = {}
    for model in models.values():
        if model.get("owned_by") != "google" or (model.get("info") or {}).get("base_model_id") or not _allowed(model, user):
            continue
        for value in (model.get("model_id"), model.get("original_id"), model.get("id")):
            names.setdefault(str(value or "").lower().split("/")[-1], model)
    for name in VIDEO_MODELS:
        if name in names:
            return selection_id(names[name]), str(names[name].get("name") or name)
    raise digest.DigestError("没有能看视频的模型：在 Gemini 连接里加上 gemini-flash 后再试")


def _tools(request: Request, user) -> digest.Tools:
    from open_webui.utils.chat import generate_chat_completion
    from open_webui.utils.discussion_room import iterate_completion

    async def pick(video: bool) -> tuple[str, str]:
        if video:
            from open_webui.routers import answers

            models, _ = await answers._models(request, user)
            return video_model(models, user)
        from open_webui.routers.studio_prep import prep_model

        return await prep_model(request, user)

    async def ask(model_id: str, messages: list[dict]):
        payload = {"model": model_id, "stream": True, "messages": messages, "metadata": {"task": "link_digest"}}
        async for kind, part in iterate_completion(await generate_chat_completion(request, payload, user)):
            if kind == "content":
                yield part

    return digest.Tools(pick=pick, ask=ask, mine=lambda: vault_notes.inventory_for(user))


def _room_for(user) -> None:
    if digest.running_for(user.id) >= digest.MAX_RUNNING_PER_USER:
        raise HTTPException(429, f"已有 {digest.MAX_RUNNING_PER_USER} 个在整理，等它们完成再试")


def _own(job_id: str, user) -> digest.Job:
    job = digest.get_job(job_id, user.id)
    if job is None:
        raise HTTPException(404, "这次整理已经不在了，请重新提交")
    return job


def open_digest(request: Request, user, text: str) -> digest.Job:
    """Start on a pasted link or article (the page, and ``/link`` in Telegram / QQ)."""
    try:
        url, body = digest.parse_input(text)
    except digest.DigestError as e:
        raise HTTPException(400, str(e))
    _room_for(user)
    return digest.start_job(user.id, _tools(request, user), url=url, body=body)


@router.post("/digest")
async def start(request: Request, form: DigestForm, user=Depends(get_verified_user)):
    return open_digest(request, user, form.text).public()


@router.post("/digest/video")
async def start_video(request: Request, file: UploadFile = File(...), user=Depends(get_verified_user)):
    _room_for(user)
    folder = tempfile.TemporaryDirectory(prefix="halo-digest-")
    try:
        source = Path(folder.name) / "source"
        size = 0
        with source.open("wb") as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > digest.VIDEO_MAX_BYTES:
                    raise HTTPException(413, "视频不能超过 95 MB")
                out.write(chunk)
        with source.open("rb") as head:
            digest.video_format(head.read(16))
        # the uploads were awaited: another may have started meanwhile
        _room_for(user)
        title = Path(file.filename or "").stem[:200]
        return digest.start_job(user.id, _tools(request, user), upload=source, title=title, cleanup=folder.cleanup).public()
    except digest.DigestError as e:
        folder.cleanup()
        raise HTTPException(400, str(e))
    except BaseException:
        folder.cleanup()
        raise


@router.get("/digest/{job_id}")
async def get(job_id: str, user=Depends(get_verified_user)):
    return _own(job_id, user).public()


@router.get("/digest/{job_id}/material")
async def material(job_id: str, user=Depends(get_verified_user)):
    """The article (or README) a digest was made from; "" for a video. 「接着问」 takes it along."""
    return {"text": _own(job_id, user).material}


@router.post("/digest/{job_id}/cancel")
async def cancel(job_id: str, user=Depends(get_verified_user)):
    return digest.cancel_job(_own(job_id, user))
