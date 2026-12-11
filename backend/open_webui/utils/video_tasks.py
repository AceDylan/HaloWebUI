"""The video studio's tasks: a video is made from the workbench itself.

开始制作 used to hand the brief to the chat page, which opened a new Hermes chat and sent it
there: the workbench was left behind. Now the server writes that chat (the brief as the user's
message, the files with it, an empty reply carrying ``video_task``) and starts the Hermes turn
for it the way a runner's notification starts one (hermes_notify.start_follow_up_turn): the
workbench stays where it is and lists the task, the chat is an ordinary chat that shows the
same task as a card on its reply, and either leads to the other.

A task is its chat (``chat.meta.video_task``); only a small keyed submission receipt is separate.
Its state is read from the
chat as it is — the reply's statusHistory while Hermes works (the 提示词增强 that the brief may
still be waiting for, then the tools it runs), the runner it handed the work to and that
runner's progress reports, the report coming back, and the videos the library filed for the
chat (utils/video_library.py). Deleting the chat deletes the task.
"""

import asyncio
import hashlib
import html
import json
import logging
import re
import time
import uuid
from typing import Any, Optional

from sqlalchemy.exc import IntegrityError

from open_webui.models.chats import ChatForm, Chats
from open_webui.models.video_task_receipts import VideoTaskReceipt, mark_ready, read_receipt

log = logging.getLogger(__name__)

TASK_META_KEY = "video_task"
BRIEF_MAX_CHARS = 8000  # the workbench's own limit (handoff.ts HANDOFF_TEXT_MAX)
FILES_MAX = 9  # 8 attachments + the background music
LIST_LIMIT = 8
TITLE_MAX_CHARS = 40
IDEA_KEEP_CHARS = 4000  # what 「用同样需求再做」 puts back in the workbench
NOW_MAX_CHARS = 140
# Only coalesce simultaneous requests in this event loop. Identity lives in the
# database and survives a worker restart or a retry at a different worker.
_STARTED: dict[tuple[asyncio.AbstractEventLoop, str], asyncio.Future] = {}


# what a reply's status says while nothing specific is going on (i18n keys, model requests)
_QUIET_STATUS = {"model_request", "web_search", "hermes_start_retry"}
_TOOL_RE = re.compile(r'<details type="tool_calls" done="(true|false)"[^>]*?\sname="([^"]*)"[^>]*?\sarguments="([^"]*)"')


class VideoTaskError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _title_of(idea: str) -> str:
    text = " ".join(str(idea or "").split()) or "视频任务"
    return text[:TITLE_MAX_CHARS] + ("…" if len(text) > TITLE_MAX_CHARS else "")


def _checked_files(files: list[dict], user) -> list[dict]:
    """The attachments as the chat page sends them: the user's own uploads only."""
    from open_webui.models.files import Files
    from open_webui.utils.chat_image_refs import build_chat_image_content_url

    out, seen = [], set()
    for item in files[:FILES_MAX]:
        file_id = str((item or {}).get("id") or "").strip()
        if not file_id or file_id in seen:
            continue
        seen.add(file_id)
        record = Files.get_file_by_id(file_id)
        if record is None or (record.user_id != user.id and getattr(user, "role", "") != "admin"):
            raise VideoTaskError(404, "附件不存在，重新上传后再试")
        meta = record.meta if isinstance(record.meta, dict) else {}
        name = str(item.get("name") or meta.get("name") or record.filename)[:200]
        if item.get("type") == "image":
            out.append({"type": "image", "id": file_id, "url": build_chat_image_content_url(file_id),
                        "name": name, "status": "uploaded"})
        else:
            out.append({"type": "file", "id": file_id, "url": f"/api/v1/files/{file_id}",
                        "name": name, "status": "uploaded"})
    return out


def _html_mode(user) -> str:
    """The user's 「HTML 卡片」 setting, as the chat page would send it (default: force)."""
    settings = getattr(user, "settings", None)
    ui = settings.get("ui") if isinstance(settings, dict) else getattr(settings, "ui", None)
    value = ui.get("htmlVisualArtifacts") if isinstance(ui, dict) else None
    if value is None or value is True:
        return "force"
    if value is False:
        return "off"
    value = str(value).strip().lower()
    return value if value in ("off", "auto", "force") else "off"


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()).hexdigest()


def _submission(user_id: str, key: str, request_hash: str | None = None) -> dict:
    receipt = read_receipt(key)
    if receipt is None:
        return {"status": "missing"}
    fingerprint, chat_id, ready = receipt
    if request_hash is not None and fingerprint != request_hash:
        raise VideoTaskError(409, "这次提交与原需求不一致，请先找回原任务；另做一版请重新发起")
    # Recheck ownership even for a known receipt, and never recreate deleted chats.
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user_id)
    task = task_of(chat, user_id) if chat else None
    if task:
        # If the worker died before recording its ACK, actual progress can still
        # establish that the original exists. A bare assistant placeholder cannot.
        reply = ((chat.chat or {}).get("history") or {}).get("messages", {}).get(task["messageId"]) or {}
        if ready or task["state"] != "failed" or reply.get("error") or task["videos"]:
            return {"status": "found", "task": task}
    return {"status": "pending"}


def submission_receipt(user_id: str, client_key: str) -> dict:
    """Read-only; neither an unknown result nor an absent chat starts work."""
    return _submission(user_id, _digest([user_id, client_key]))


def _original(receipt: dict) -> dict:
    if receipt["status"] == "found":
        return receipt["task"]
    raise VideoTaskError(409, "原提交已登记，但结果尚不能确认。请找回原任务；没有再次开始制作")


async def start_task(request, user, *, brief: str, idea: str = "", files: Optional[list[dict]] = None,
                     maker: str = "", client_key: str = "", idea_note: str = "") -> dict:
    args = dict(brief=brief, idea=idea, files=files, maker=maker, idea_note=idea_note)
    if not client_key:
        return await _start_task(request, user, **args)
    key = _digest([user.id, client_key])
    fingerprint = _digest({**args, "files": files or []})
    loop = asyncio.get_running_loop()
    local_key = (loop, key)
    if (held := _STARTED.get(local_key)) is not None:
        try:
            await asyncio.wait_for(asyncio.shield(held), timeout=3.0)
        except asyncio.TimeoutError:
            raise VideoTaskError(409, "原提交仍在处理中，请稍后找回原任务") from None
    existing = _submission(user.id, key, fingerprint)
    if existing["status"] != "missing":
        return _original(existing)
    started = _STARTED[local_key] = loop.create_future()
    try:
        return await _start_task(request, user, **args, receipt=(key, fingerprint))
    finally:
        started.set_result(None)
        if _STARTED.get(local_key) is started:
            _STARTED.pop(local_key)


async def _start_task(request, user, *, brief: str, idea: str, files: Optional[list[dict]], maker: str,
                      idea_note: str = "", receipt: tuple[str, str] | None = None) -> dict:
    from open_webui.main import chat_completion
    from open_webui.utils.hermes_notify import append_follow_up_turn
    from open_webui.utils.hermes_sessions import HermesSessionsError, resolve_hermes_model
    from open_webui.utils.mode_chats import schedule_chat_metadata
    from open_webui.utils.team_chats import _dual_write, _model_info, emit_chat_event
    from open_webui.utils.video_library import CHAT_META_KEY, is_video_brief

    brief = str(brief or "").strip()
    if not brief or not is_video_brief(brief):
        raise VideoTaskError(422, "不是视频工作台的需求")
    if len(brief) > BRIEF_MAX_CHARS:
        raise VideoTaskError(422, "需求较长，请精简后再制作")
    if idea_note:
        # Only an opaque vault-relative locator is persisted. Never load the note into the
        # model prompt, accept host paths, or write back when a video completes.
        from open_webui.utils.vault_notes import VaultError, resolve_note
        if user.role != "admin":
            raise VideoTaskError(403, "仅管理员可关联个人笔记库")
        if (not idea_note.startswith("知识库/视频选题/") or not idea_note.endswith(".md")
                or any(ord(c) < 32 or ord(c) == 127 for c in idea_note)):
            raise VideoTaskError(422, "请选择视频选题目录内的笔记")
        try:
            root, note = await asyncio.to_thread(resolve_note, idea_note)
            if note.resolve() != root.resolve() / idea_note:
                raise VideoTaskError(422, "选题路径不能通过软链接跳转")
        except VaultError as exc:
            raise VideoTaskError(exc.status_code, exc.detail) from exc
    try:
        model = await resolve_hermes_model(request, user)
    except HermesSessionsError as exc:
        raise VideoTaskError(exc.status_code, "没有可用的 Hermes 模型：视频由 Hermes 或 runner 制作")
    info = _model_info(model)
    attached = _checked_files(list(files or []), user)

    chat_dict: dict[str, Any] = {"history": {"messages": {}, "currentId": None}}
    user_id, reply_id = append_follow_up_turn(chat_dict, brief, info)
    messages = chat_dict["history"]["messages"]
    messages[user_id].update({"files": attached, "models": [info["model"]]})
    messages[reply_id]["video_task"] = True
    started = int(time.time())
    title = _title_of(idea)
    payload = {
        "id": "",
        "title": title,
        "models": [info["model"]],
        "params": {},
        "files": [],
        "history": chat_dict["history"],
        "messages": [messages[user_id], messages[reply_id]],
        "tags": [],
        "timestamp": started * 1000,
    }
    task_meta = {"messageId": reply_id, "startedAt": started, "maker": str(maker or "")[:32]}
    if idea_note:
        task_meta["ideaNote"] = idea_note
    if str(idea or "").strip():
        task_meta["idea"] = str(idea).strip()[:IDEA_KEEP_CHARS]
    def claim(db, chat_id):
        db.add(VideoTaskReceipt(id=receipt[0], request_hash=receipt[1], chat_id=chat_id, ready=False))

    try:
        chat = Chats.insert_new_chat(
            user.id, ChatForm(chat=payload, title_auto_generated=True),
            meta={TASK_META_KEY: task_meta, CHAT_META_KEY: True},
            on_insert=claim if receipt else None,
        )
    except IntegrityError:
        # A concurrent worker that won the PK owns the one chat and the one
        # dispatch. Its transaction is visible now; our chat was rolled back.
        existing = _submission(user.id, *receipt) if receipt else {"status": "missing"}
        if existing["status"] == "missing":
            raise
        return _original(existing)
    if chat is None:
        raise VideoTaskError(500, "对话没能建立，请稍后再试")
    _dual_write(chat.id, user.id, [messages[user_id], messages[reply_id]])

    images = [f for f in attached if f["type"] == "image"]
    content: Any = brief
    if images:
        content = [{"type": "text", "text": brief},
                   *({"type": "image_url", "image_url": {"url": f["url"]}} for f in images)]
    form_data = {
        "stream": True,
        "model": info["model"],
        "messages": [{"role": "user", "content": content}],
        "params": {},
        "files": attached,
        "features": {"html_visual_artifacts": _html_mode(user), "html_visual_surface": "halowebui-web"},
        "chat_id": chat.id,
        "id": reply_id,
        # the Hermes path needs a session id; its events go to every tab of the user anyway
        "session_id": f"video-studio:{uuid.uuid4()}",
        "background_tasks": {"title_generation": False, "tags_generation": False,
                             "follow_up_generation": False},
    }
    try:
        await chat_completion(request, form_data, user)
    except Exception as exc:  # noqa: BLE001 — the chat stays, with what went wrong on its reply
        detail = getattr(exc, "detail", None) or "Hermes 没能开始，请稍后再试"
        log.warning("video studio: the Hermes turn of chat %s did not start: %s", chat.id, exc)
        Chats.upsert_message_to_chat_by_id_and_message_id(
            chat.id, reply_id, {"done": True, "completedAt": int(time.time()), "error": {"content": str(detail)}},
            set_current=False,
        )
    if receipt:
        mark_ready(receipt[0])
    await emit_chat_event(user.id, chat.id, "chat:title", title)
    schedule_chat_metadata(request, user, chat.id, model_id=info["model"],
                           messages=[{"role": "user", "content": idea or title}], message_id=reply_id)
    return task_of(Chats.get_chat_by_id_and_user_id(chat.id, user.id) or chat, user.id)


# ---- reading a task -----------------------------------------------------------------------------


def _videos_by_chat(user_id: str, chat_ids: list[str]) -> dict[str, list[dict]]:
    from open_webui.models.image_studio import ImageStudioItems

    found: dict[str, list[dict]] = {}
    for row in ImageStudioItems.get_task_videos(user_id, chat_ids):
        data = row.data or {}
        chat_id = data.get("chatId")
        file_id = data.get("fileId")
        if (chat_id and isinstance(file_id, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", file_id)
                and data.get("url") == f"/api/v1/files/{file_id}/content"):
            video = {key: data[key] for key in ("fileId", "url", "name", "title", "size", "contentType",
                                                "createdAt", "runner", "cover", "coverStatus")
                     if data.get(key) is not None}
            found.setdefault(chat_id, []).append({**video, "id": row.id})
    for videos in found.values():
        videos.sort(key=lambda v: v.get("createdAt") or 0)
    return found


def _clip(text: str, limit: int = NOW_MAX_CHARS) -> str:
    text = " ".join(str(text or "").split())
    return text[:limit] + ("…" if len(text) > limit else "")


def _last_tool(content: str) -> tuple[int, Optional[dict]]:
    """(how many tool calls the reply made, the newest one: name, its input, still running)."""
    calls = _TOOL_RE.findall(str(content or ""))
    if not calls:
        return 0, None
    done, name, arguments = calls[-1]
    try:
        preview = json.loads(html.unescape(arguments)).get("input") or ""
    except (ValueError, AttributeError):
        preview = ""
    return len(calls), {"name": html.unescape(name), "input": _clip(preview, 100), "running": done == "false"}


def _status_line(reply: dict) -> tuple[str, Optional[str]]:
    """(the newest status worth showing, the 提示词增强's state: running / done / None)."""
    history = [s for s in (reply.get("statusHistory") or []) if isinstance(s, dict)]
    prep = [s for s in history if s.get("action") == "studio_prep"]
    prep_state = None
    if prep:
        prep_state = "done" if any(s.get("done") for s in prep) else "running"
    for item in reversed(history):
        text = str(item.get("description") or "")
        if text and "{{" not in text and item.get("action") not in _QUIET_STATUS:
            return _clip(text), prep_state
    return "", prep_state


# A video made on the home PC stays there (pc-video deliver): the reply names it by its Windows
# path instead of handing a file over, and that counts as the finished video.
_PC_VIDEO_RE = re.compile(r"[A-Za-z]:\\HermesWork\\视频\\[^\s`'\"<>|*?]+?\.(?:mp4|mov|webm|mkv|m4v)", re.IGNORECASE)
PC_VIDEOS_MAX = 6


def _pc_videos(*texts) -> list[str]:
    found: list[str] = []
    for text in texts:
        for path in _PC_VIDEO_RE.findall(str(text or "")):
            if path not in found:
                found.append(path)
    return found[:PC_VIDEOS_MAX]


def _report_after(messages: dict, reply: dict, run_id: str) -> Optional[dict]:
    """The runner's report that came back into the chat after the reply that launched it."""
    since = int(reply.get("timestamp") or 0)
    for message in messages.values():
        notice = message.get("hermes_notice") if isinstance(message, dict) else None
        if not isinstance(notice, dict) or message.get("role") != "user":
            continue
        if run_id and notice.get("run_id") != run_id:
            continue
        if int(message.get("timestamp") or 0) < since:
            continue
        child = next((messages.get(c) for c in message.get("childrenIds") or [] if messages.get(c)), None)
        return {"messageId": (child or message).get("id"), "at": int(message.get("timestamp") or 0),
                "content": str((child or {}).get("content") or "")}
    return None


def task_of(chat, user_id: str, videos: Optional[dict[str, list[dict]]] = None) -> Optional[dict]:
    """The task a chat stands for, as the workbench and the chat's card show it; None when the
    chat is not one."""
    from open_webui.tasks import list_task_ids_by_chat_id
    from open_webui.utils.hermes_runner_progress import get_runner_progress
    from open_webui.utils.studio_prep import prep_job_in

    meta = (chat.meta or {}).get(TASK_META_KEY) if chat is not None else None
    if not isinstance(meta, dict):
        return None
    history = (chat.chat or {}).get("history") or {}
    messages = history.get("messages") if isinstance(history.get("messages"), dict) else {}
    reply = messages.get(meta.get("messageId")) or {}
    asked = messages.get(reply.get("parentId") or "") or {}
    run = reply.get("hermes_run") if isinstance(reply.get("hermes_run"), dict) else {}
    runner = str(run.get("dispatch") or meta.get("maker") or "").strip()
    runner_run_id = str(run.get("runner_run_id") or "").strip()
    if videos is None:
        videos = _videos_by_chat(user_id, [chat.id])
    made = videos.get(chat.id, [])
    working = bool(list_task_ids_by_chat_id(chat.id, blocks_completion_only=True))
    replied = reply.get("done") is True
    now_line, prep = _status_line(reply)
    steps, last_tool = _last_tool(reply.get("content"))
    launched = replied and bool(runner_run_id or run.get("fast_dispatch")
                                or (runner and runner != "hermes" and not made))
    report = _report_after(messages, reply, runner_run_id) if launched else None
    progress = get_runner_progress(runner_run_id) if launched and not report else None
    error = reply.get("error")
    error = str(error.get("content") or "") if isinstance(error, dict) else ("出错了" if error else "")

    task: dict[str, Any] = {
        "id": chat.id,
        "chatId": chat.id,
        "messageId": reply.get("id") or meta.get("messageId"),
        "title": chat.title or "视频任务",
        "maker": runner if runner and runner != "hermes" else "Hermes",
        "ideaNote": meta.get("ideaNote"),
        "startedAt": int(meta.get("startedAt") or chat.created_at or 0),
        "endedAt": None,
        # before the turn's first status the brief still carries the enhancement's number
        "prep": prep or ("running" if not replied and prep_job_in(asked.get("content")) else None),
        "steps": steps,
        "videos": made,
        "pcVideos": [],
        "runner": None,
        "now": "",
        "error": "",
        # where a stopped or failed task ended: prep (增强需求), make (Hermes' turn), runner
        "endedIn": None,
    }
    # 「用同样需求再做」: what was asked and the files it came with, put back in the workbench.
    # Tasks from before the idea was kept fall back to the title (the idea's first line).
    task["again"] = {
        "idea": str(meta.get("idea") or "").strip() or ((chat.title or "").rstrip("…")),
        "files": [
            {"id": f["id"], "name": str(f.get("name") or "")[:200], "type": f.get("type") or "file"}
            for f in (asked.get("files") or [])
            if isinstance(f, dict) and isinstance(f.get("id"), str)
            and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", f["id"])
        ],
    }
    where = "prep" if task["prep"] == "running" else "make"
    # A successful stop also posts a normal-looking runner receipt. A receipt or
    # already-filed version is not evidence that the stopped job finished.
    if meta.get("stoppedAt"):
        task.update(state="stopped", now="已停止", endedAt=int(meta["stoppedAt"]),
                    endedIn="runner" if launched else where)
        return task
    if not replied and (working or run.get("active")):
        task["state"] = "running"
        task["stopRef"] = inbox_stop_ref(task, user_id)
        if task["prep"] == "running":
            task["now"] = now_line or "正在增强需求"
        elif last_tool and last_tool["running"]:
            task["now"] = _clip(f"在执行 {last_tool['name']}：{last_tool['input']}" if last_tool["input"]
                                else f"在执行 {last_tool['name']}")
        else:
            task["now"] = now_line or "Hermes 在制作"
        return task
    if error:
        task.update(state="failed", now=_clip(error), error=_clip(error, 400),
                    endedAt=int(reply.get("completedAt") or 0) or None, endedIn=where)
        return task
    if not replied:
        task.update(state="failed", now="制作中断了，打开对话看看停在哪里", error="制作中断了", endedIn=where)
        return task
    if launched and not report:
        task["state"] = "background"
        if progress:
            task["runner"] = {"runId": runner_run_id, "agent": progress.get("agent") or runner,
                              "step": progress.get("step"), "startedAt": progress.get("started_at"),
                              "activity": _clip(progress.get("last_activity") or "")}
            task["now"] = task["runner"]["activity"] or f"{task['maker']} 在后台制作"
        else:
            task["runner"] = {"runId": runner_run_id, "agent": runner}
            task["now"] = f"{task['maker']} 在后台制作，做好后报告会发回对话"
        task["stopRef"] = inbox_stop_ref(task, user_id)
        return task
    task["endedAt"] = (report or {}).get("at") or int(reply.get("completedAt") or 0) or None
    pc = [] if made else _pc_videos((report or {}).get("content"), reply.get("content"))
    if made:
        task.update(state="done", now=f"成片 {len(made)} 个，已进视频库")
    elif pc:
        task.update(state="done", pcVideos=pc,
                    now=f"成片在家里电脑：{pc[0]}" + (f" 等 {len(pc)} 个" if len(pc) > 1 else ""))
    else:
        task.update(state="replied", now="已回复，但还没有成片：打开对话看看（可能在等你确认）")
    return task


def get_task(user_id: str, chat_id: str) -> Optional[dict]:
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user_id)
    return task_of(chat, user_id) if chat is not None else None


def list_tasks(user_id: str, limit: int = LIST_LIMIT, since: Optional[int] = None) -> list[dict]:
    return task_page(user_id, limit, since=since)["items"]


def task_page(user_id: str, limit: int, before: Optional[str] = None, since: Optional[int] = None) -> dict:
    """Newest-first keyset page. Cursor includes the id because chat timestamps have second precision."""
    from sqlalchemy import String, and_, cast, or_

    from open_webui.internal.db import get_db
    from open_webui.models.chats import Chat, ChatModel

    size = max(1, min(int(limit), 30))
    with get_db() as db:
        query = db.query(Chat).filter(Chat.user_id == user_id,
                                      cast(Chat.meta, String).like(f'%"{TASK_META_KEY}"%'))
        if since is not None:
            query = query.filter(Chat.created_at >= since)
        if before is not None:
            match = re.fullmatch(r"([0-9]{1,15}):([A-Za-z0-9_-]{1,128})", before)
            if not match:
                raise VideoTaskError(400, "任务翻页标记无效，请刷新")
            stamp, key = int(match[1]), match[2]
            query = query.filter(or_(Chat.created_at < stamp, and_(Chat.created_at == stamp, Chat.id < key)))
        rows = query.order_by(Chat.created_at.desc(), Chat.id.desc()).limit(size + 1).all()
        chats = [ChatModel.model_validate(row) for row in rows[:size]]
        cursor = f"{chats[-1].created_at}:{chats[-1].id}" if len(rows) > size else None
    videos = _videos_by_chat(user_id, [chat.id for chat in chats]) if chats else {}
    return {"items": [task for task in (task_of(chat, user_id, videos) for chat in chats) if task], "next": cursor}


def inbox_stop_ref(task: dict, user_id: str) -> Optional[str]:
    """The handle for this exact video stage. A stale card must not follow a handoff."""
    if task.get("state") == "running":
        from open_webui.tasks import hermes_task_for_message

        return hermes_task_for_message(user_id, task.get("chatId"), task.get("messageId"))
    rid = (task.get("runner") or {}).get("runId")
    return f"runner:{rid}" if task.get("state") == "background" and rid else None


async def stop(request, user, chat_id: str, *, expected_ref: Optional[str] = None) -> dict:
    """Stops the task: the Hermes turn still working, or the runner it handed the work to."""
    from open_webui.tasks import list_task_ids_by_chat_id, stop_task
    from open_webui.utils.hermes_sessions import HermesSessionsError, stop_background_runner

    task = get_task(user.id, chat_id)
    if task is None:
        raise VideoTaskError(404, "这个视频任务不存在")
    if expected_ref is not None and inbox_stop_ref(task, user.id) != expected_ref:
        raise VideoTaskError(409, "任务已变化，请刷新后查看")
    if task["state"] == "running":
        cancelled = False
        ids = ([expected_ref] if expected_ref is not None
               else list_task_ids_by_chat_id(chat_id, blocks_completion_only=True))
        for task_id in ids:
            try:
                result = await stop_task(task_id)
                cancelled = bool(result.get("status")) or cancelled
            except ValueError:
                pass  # finished between the read and the stop
        if not cancelled:
            # An active flag can outlive the local task handle. Never persist a
            # successful stop when we didn't stop anything (or a completion won).
            latest = get_task(user.id, chat_id)
            if latest and latest["state"] != "running":
                return latest
            raise VideoTaskError(409, "未能确认已停止，请刷新任务或打开对话查看")
        await asyncio.sleep(0)  # the stopped turn's cleanup (tasks.cleanup_task) runs first
    elif task["state"] == "background" and (task.get("runner") or {}).get("runId"):
        try:
            receipt = await stop_background_runner(request, user, task["runner"]["runId"])
            if expected_ref is not None and receipt.get("stopped") is not True:
                raise VideoTaskError(409, "后台停止尚未确认")
        except HermesSessionsError as exc:
            raise VideoTaskError(exc.status_code, exc.detail)
    else:
        return task
    if expected_ref is not None:
        # A runner may have taken over while the original stop waited on I/O.
        # A valid old receipt must not hide that different live execution.
        latest = get_task(user.id, chat_id)
        latest_ref = inbox_stop_ref(latest or {}, user.id)
        if latest and latest.get("state") in ("background", "running") and (
            latest["state"] != task["state"] or (latest_ref and latest_ref != expected_ref)
        ):
            raise VideoTaskError(409, "视频任务已进入新的执行阶段，请刷新")
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    meta = dict(((chat.meta or {}) if chat else {}).get(TASK_META_KEY) or {})
    if expected_ref is not None and meta.get("messageId") != task.get("messageId"):
        raise VideoTaskError(409, "任务已变化，请刷新后查看")
    if meta:
        Chats.set_chat_meta_value_by_id(chat_id, TASK_META_KEY, {**meta, "stoppedAt": int(time.time())})
    return get_task(user.id, chat_id) or task
