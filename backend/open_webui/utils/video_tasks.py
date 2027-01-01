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
import datetime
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
from open_webui.utils.video_library import is_sample_round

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
# path instead of handing a file over, and that counts as the finished video. The 画面小样 the
# maker shows before the batch (skill video-studio「画面小样」) sit under 视频\小样\ and are not.
_PC_VIDEO_RE = re.compile(r"[A-Za-z]:\\HermesWork\\视频\\(?!小样\\)[^\s`'\"<>|*?]+?\.(?:mp4|mov|webm|mkv|m4v)",
                          re.IGNORECASE)
PC_VIDEOS_MAX = 6
# 画面小样 left on the home PC: the user opens them there (they are not sent back), so the card
# lists where they are. Files first; a report that names only the folder gives the folder.
_PC_SAMPLE_RE = re.compile(r"[A-Za-z]:\\HermesWork\\视频\\小样\\[^\s`'\"<>|*?]+?\.(?:png|jpe?g|webp|gif|mp4|mov|webm|m4v)",
                           re.IGNORECASE)
_PC_SAMPLE_DIR_RE = re.compile(r"[A-Za-z]:\\HermesWork\\视频\\小样\\[^\s`'\"<>|*?\\]+")
# 画面小样 made on the server come back as MEDIA images, which reach the chat as our own files
_IMAGE_RE = re.compile(r"!\[([^\]\n]*)\]\((/api/v1/files/([A-Za-z0-9_-]{1,128})/content)\)")
_FILE_REF_RE = re.compile(r"/api/v1/files/([A-Za-z0-9_-]{1,128})/content")
# … and a short sample clip (a poem's hardest motion) as a video player (hermes_media.media_markdown)
_VIDEO_TAG_RE = re.compile(r"<video\b[^>]*?\ssrc=\"(/api/v1/files/[A-Za-z0-9_-]{1,128}/content)\"")
_LINK_RE = re.compile(r"(?<!!)\[([^\]\n]*)\]\((/api/v1/files/[A-Za-z0-9_-]{1,128}/content)\)")
SAMPLE_VIDEOS_MAX = 3
# A poem's 「## 诗画对照」 (src/lib/utils/video-brief.ts POEM_TABLE): one line per verse, shown as
# plain text above the samples; up to the next heading, rule or QUESTION.
POEM_TABLE = "诗画对照"
_POEM_TABLE_RE = re.compile(r"^[ \t]{0,3}#{1,6}[ \t]*" + POEM_TABLE + r"[ \t#]*$", re.MULTILINE)
_TABLE_END_RE = re.compile(r"^[ \t]{0,3}(?:#{1,6}[ \t]|-{3,}[ \t]*$|(?:\*\*)?QUESTION(?:\*\*)?[ \t]*[:：])", re.MULTILINE)
_TABLE_RULE_RE = re.compile(r"^\|?[\s:|-]*-[\s:|-]*\|?$")
POEM_TABLE_MAX_LINES = 80
POEM_TABLE_MAX_CHARS = 6000
# 「## 自动审片」 in a delivery (skill video-studio scripts/review.py): one finding a line,
# 「- 0:12.5–0:16.0 · 确定 · 画面静止：…」, then 「已查：…」. Several versions have one block each.
_REVIEW_RE = re.compile(r"^[ \t]{0,3}#{1,6}[ \t]*自动审片[ \t]*(?:[:：][ \t]*(.*?))?[ \t#]*$", re.MULTILINE)
_FINDING_RE = re.compile(
    r"^\s*[-*]\s+(\d+):(\d{2}(?:\.\d+)?)(?:\s*[–—~-]\s*(\d+):(\d{2}(?:\.\d+)?))?\s*·\s*(确定|疑似)\s*·\s*(.+?)\s*$")
REVIEW_FINDINGS_MAX = 24
SAMPLES_MAX = 12
SAMPLE_WORD = "画面小样"
QUESTION_MAX_CHARS = 1500
# A runner's report that only says it paused for its quota: it goes on by itself
# (「⏳ reclaude 运行 … · 额度用完，暂停中，约 22:41 自动接着跑（不用管）」, its status error). A
# quota_blocked run (「⛔ … · 没有启动」) never started and does not go on.
_QUOTA_PAUSE_RE = re.compile(r"额度用完[，,]\s*暂停中[^\n]*?自动接着跑")
_RESUME_AT_RE = re.compile(r"约\s*((?:\d{1,2}-\d{1,2}\s+)?\d{1,2}:\d{2})\s*自动接着跑")
# the runner note's exact time: 「runner 会在北京时间 **2026-12-17 22:41** 左右自动续跑」
_RESUME_FULL_RE = re.compile(r"北京时间\s*\**\s*(\d{4}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2})\s*\**\s*左右自动续跑")
# a run that has not started yet, waiting for the quota (runner-progress.py build_payload)
_QUEUED_RE = re.compile(r"额度不足[，,]\s*排队中(?:[，,]\s*((?:\d{1,2}-\d{1,2}\s+)?\d{1,2}:\d{2}))?")
_NOTICE_STATUS_RE = re.compile(r"状态[:：]\s*([A-Za-z_]+)")
# 「<icon> <runner> 运行 <id> · <label>」, the report's first line (reclaude-notify.py build_digest)
_HEADLINE_RE = re.compile(r"^\s*(\S+)\s+(?:官方\s+Claude|\S+)\s+运行\s+\S+\s+·\s+(.+?)\s*$")
_FAILED_ICONS = ("❌", "⛔", "⏱", "⏸")
_OK_STATUSES = {"success", "question"}
_STOPPED_STATUSES = {"stopped", "cancelled", "canceled"}
RUNNER_NOTE = "**runner 提示**"
# runners say so when the session cannot be continued (reclaude-run.sh: 「原会话已续不上」)
_NO_SESSION_RE = re.compile(r"续不上")
BEIJING = datetime.timezone(datetime.timedelta(hours=8))
# the reset time passed this long ago and no continuation reported yet
PAUSE_OVERDUE_SECONDS = 15 * 60
# this long after the reset time with neither progress (reported every 180 s) nor a new report,
# the runner did not go on: the task shows as failed, to continue or hand over
PAUSE_LOST_SECONDS = 30 * 60
# a pause whose reset time cannot be read: taken to reset this long after its report
PAUSE_UNKNOWN_RESET_SECONDS = 6 * 3600
# a launch through Hermes' model never names its run: without progress or a report by then, it did not start
UNCONFIRMED_SECONDS = 10 * 60
_AUTO_ROUND_RE = re.compile(r"(?:-a\d+)+")
ROUNDS_MAX = 60
# 「换人接手」: who can take a task over (the user's choice: reclaude is not offered), in this order
TAKEOVER_TARGETS = (("officlaude", "官方 Claude"), ("offiagy", "offiagy"), ("codex", "codex"))
_RUNNER_LABELS = {"officlaude": "官方 Claude", "hermes": "Hermes"}
_DETAILS_RE = re.compile(r"<details\b[^>]*>.*?</details\s*>", re.IGNORECASE | re.DOTALL)


def _pc_videos(*texts) -> list[str]:
    found: list[str] = []
    for text in texts:
        for path in _PC_VIDEO_RE.findall(str(text or "")):
            if path not in found:
                found.append(path)
    return found[:PC_VIDEOS_MAX]


def _poem_table(text: str) -> str:
    """The round's 「## 诗画对照」 as plain lines (a Markdown table's pipes become 「｜」, its rule
    row dropped); '' when it has none."""
    found = _POEM_TABLE_RE.search(text)
    if not found:
        return ""
    body = text[found.end():]
    end = _TABLE_END_RE.search(body)
    lines = []
    for line in (body[: end.start()] if end else body).splitlines():
        line = line.strip()
        if not line or _TABLE_RULE_RE.fullmatch(line):
            continue
        if line.startswith("|"):
            line = "｜".join(cell.strip() for cell in line.strip("|").split("|"))
        lines.append(line[:300])
    table = "\n".join(lines[:POEM_TABLE_MAX_LINES])
    return table[:POEM_TABLE_MAX_CHARS]


def _review(text: str, videos: list[dict]) -> Optional[dict]:
    """What 自动审片 found in the round's finished video(s), from the delivery's own block; None
    when it has none. *videos*: the round's versions in the library (the ones it is about)."""
    text = str(text or "")
    findings: list[dict] = []
    checked: list[str] = []
    headings = list(_REVIEW_RE.finditer(text))
    for heading in headings:
        body = text[heading.end():]
        end = _TABLE_END_RE.search(body)
        for line in (body[: end.start()] if end else body).splitlines():
            hit = _FINDING_RE.match(line)
            if hit:
                at = int(hit[1]) * 60 + float(hit[2])
                until = int(hit[3]) * 60 + float(hit[4]) if hit[3] else at
                row = {"at": round(at, 1), "end": round(max(at, until), 1), "sure": hit[5] == "确定",
                       "text": hit[6][:300], "version": (heading[1] or "").strip()[:60]}
                if row not in findings:
                    findings.append(row)
            elif line.strip().startswith("已查：") and line.strip()[:300] not in checked:
                checked.append(line.strip()[:300])
    if not findings and not checked:
        return None
    return {"findings": findings[:REVIEW_FINDINGS_MAX], "checked": " ".join(checked[:2]),
            "fileIds": [str(v.get("fileId")) for v in videos if v.get("fileId")]}


_AGAIN_RE = re.compile(r"成片修改意见：(.+?)(?:\n在原来的工程上改，改好重新交付一版|\Z)", re.DOTALL)


def _asked_for(messages: dict, reply: dict, made: list[dict], fresh: list[dict]) -> Optional[dict]:
    """What the finished version was asked to change (再改一版), to hold the new one against: the
    newest such message before this round, however often the work was resumed or handed over since;
    None when another version came out after it."""
    until, found = _stamp(reply), None
    for message in messages.values():
        if not isinstance(message, dict) or message.get("role") != "user" or _stamp(message) > until:
            continue
        said = _AGAIN_RE.search(str(message.get("content") or "")) if isinstance(message.get("content"), str) else None
        if said and (found is None or _stamp(message) >= found[0]):
            found = (_stamp(message), said.group(1).strip())
    ours = {v.get("id") for v in fresh}
    if not found or not fresh or any(
        v.get("id") not in ours and found[0] * 1000 <= int(v.get("createdAt") or 0) for v in made
    ):
        return None
    return {"text": found[1][:REPLY_TEXT_MAX], "at": found[0], "fileIds": [str(v.get("fileId")) for v in fresh if v.get("fileId")]}


def _samples(text: str) -> dict:
    """The 画面小样 a round shows: Windows paths on the home PC, or our own pictures and short
    clips, and a poem's 诗画对照."""
    text = str(text or "")
    paths: list[str] = []
    for path in _PC_SAMPLE_RE.findall(text) or _PC_SAMPLE_DIR_RE.findall(text):
        path = path.rstrip("。，,.;；:：)）」』")
        if path not in paths:
            paths.append(path)
    images, seen = [], set()
    for name, url, _file_id in _IMAGE_RE.findall(text):
        if url not in seen:
            seen.add(url)
            images.append({"url": url, "name": _clip(name, 80) or "小样"})
    names = {url: name for name, url in _LINK_RE.findall(text)}
    videos = []
    for url in _VIDEO_TAG_RE.findall(text):
        if url not in seen:
            seen.add(url)
            videos.append({"url": url, "name": _clip(names.get(url, ""), 80) or "小样短片"})
    return {"paths": paths[:SAMPLES_MAX], "images": images[:SAMPLES_MAX], "videos": videos[:SAMPLE_VIDEOS_MAX],
            "table": _poem_table(text)}


def _question(text: str) -> str:
    """The QUESTION block a report ends with (the runners' way of waiting for an answer),
    without the report's own footer (「↩️ 直接回复…」, the runner's quota line)."""
    from open_webui.utils.hermes_notify import (
        _QUESTION_END_RE,
        _QUESTION_START_RE,
        _QUOTA_FOOTER_LINE_RE,
        _REPLY_HINT_LINE_RE,
    )

    text = _QUOTA_FOOTER_LINE_RE.sub("", _REPLY_HINT_LINE_RE.sub("", str(text or "")))
    found = list(_QUESTION_START_RE.finditer(text))
    if not found:
        return ""
    question = text[found[-1].end():]
    end = _QUESTION_END_RE.search(question)
    question = (question[: end.start()] if end else question).strip()
    return question[:QUESTION_MAX_CHARS] + ("…" if len(question) > QUESTION_MAX_CHARS else "")


def _same_run(run_id: str, other) -> bool:
    """*other* is the run *run_id*, or the run going on by itself after it (``<id>-a1``: a quota
    pause resumed, or a claude-type runner's answer round)."""
    other = str(other or "").strip()
    if not run_id or not other:
        return False
    return other == run_id or (other.startswith(run_id) and bool(_AUTO_ROUND_RE.fullmatch(other[len(run_id):])))


def _runner_label(runner: str) -> str:
    runner = str(runner or "").strip()
    return _RUNNER_LABELS.get(runner, runner or "Hermes")


def _resume_by(body: str, shown: str, at: int) -> Optional[float]:
    """When a run paused for its quota goes on, as a timestamp: the runner note's date and time,
    else the headline's 「22:41」 / 「12-18 04:31」 after the report. Both are Beijing time."""
    found = _RESUME_FULL_RE.search(body)
    try:
        if found:
            moment = datetime.datetime.strptime(" ".join(found.group(1).split()), "%Y-%m-%d %H:%M")
            return moment.replace(tzinfo=BEIJING).timestamp()
        if not shown:
            return None
        reported = datetime.datetime.fromtimestamp(at or time.time(), BEIJING)
        if "-" in shown:
            day, clock = shown.split()
            moment = datetime.datetime.strptime(f"{reported.year}-{day} {clock}", "%Y-%m-%d %H:%M")
            moment = moment.replace(tzinfo=BEIJING)
            if moment < reported - datetime.timedelta(days=1):
                moment = moment.replace(year=moment.year + 1)
        else:
            clock = datetime.datetime.strptime(shown, "%H:%M")
            moment = reported.replace(hour=clock.hour, minute=clock.minute, second=0, microsecond=0)
            if moment < reported - datetime.timedelta(minutes=1):
                moment += datetime.timedelta(days=1)
        return moment.timestamp()
    except ValueError:
        return None


def _reason(body: str, label: str) -> str:
    """Why a run ended without finishing: the runner note's first paragraph, else the report's
    first paragraph after its headline, else the headline's label."""
    from open_webui.utils.hermes_notify import _QUOTA_FOOTER_LINE_RE, _REPLY_HINT_LINE_RE

    text = _QUOTA_FOOTER_LINE_RE.sub("", _REPLY_HINT_LINE_RE.sub("", str(body or "")))
    head, note, after = text.partition(RUNNER_NOTE)
    paragraphs = re.split(r"\n\s*\n", (after if note else head).strip())
    if not note and paragraphs and _HEADLINE_RE.match(paragraphs[0].split("\n", 1)[0]):
        paragraphs = paragraphs[1:]  # the headline and the line under it
    for paragraph in paragraphs:
        paragraph = paragraph.replace("**", "").strip()
        if paragraph and not re.fullmatch(r"(?:-{3,}|\*{3,}|_{3,})", paragraph):
            return paragraph
    return label


def _report_info(notice: str, body: str, at: int) -> dict:
    """How the report says its run ended: ``end`` failed / stopped (None: finished, asked, or an
    older report that does not say), or ``paused`` for its quota, going on by itself."""
    body = str(body or "")
    first = next((line for line in body.splitlines() if line.strip()), "")
    head = _HEADLINE_RE.match(first)
    icon, label = (head.group(1), head.group(2)) if head else ("", "")
    found = _NOTICE_STATUS_RE.search(str(notice or ""))
    status = found.group(1).lower() if found else ""
    paused = bool(_QUOTA_PAUSE_RE.search(first))
    end = None
    if not paused and status not in _OK_STATUSES:
        if status in _STOPPED_STATUSES or icon.startswith("⏹") or label.startswith("已停止"):
            end = "stopped"
        elif status or icon.startswith(_FAILED_ICONS):
            end = "failed"
    shown = ""
    if paused:
        when = _RESUME_AT_RE.search(first)
        shown = " ".join(when.group(1).split()) if when else ""
    return {
        "status": status,
        "end": end,
        "paused": paused,
        "resumeAt": shown,
        "resumeBy": _resume_by(body, shown, at) if paused else None,
        "reason": _reason(body, label) if end else "",
        "resumable": status != "quota_blocked" and not _NO_SESSION_RE.search(body),
    }


def _stamp(message: dict) -> int:
    try:
        return int(message.get("timestamp") or 0)
    except (TypeError, ValueError):
        return 0


def _report_after(messages: dict, reply: dict, run_id: str) -> Optional[dict]:
    """The runner's report that came back into the chat after the reply that launched it: the
    newest of its run (its own automatic continuations ``-aN`` included), never one of a run
    another reply launched (the user's answer round, which may be named ``<id>-a1`` too)."""
    since = _stamp(reply)
    claimed = _claimed(messages, reply)
    found = None
    for message in messages.values():
        notice = message.get("hermes_notice") if isinstance(message, dict) else None
        if not isinstance(notice, dict) or message.get("role") != "user":
            continue
        rid = str(notice.get("run_id") or "").strip()
        if run_id and (not _same_run(run_id, rid) or (rid != run_id and rid in claimed)):
            continue
        if _stamp(message) < since:
            continue
        if found is not None and _stamp(message) < _stamp(found):
            continue
        found = message
    if found is None:
        return None
    child = next((messages.get(c) for c in found.get("childrenIds") or [] if messages.get(c)), None)
    content = str((child or {}).get("content") or "")
    return {"messageId": (child or found).get("id"), "at": _stamp(found), "content": content,
            "runId": str(found["hermes_notice"].get("run_id") or ""),
            **_report_info(str(found.get("content") or ""), content, _stamp(found))}


def _claimed(messages: dict, reply: dict) -> set:
    """The runs other replies of the chat launched."""
    return {
        str((m.get("hermes_run") or {}).get("runner_run_id") or "").strip()
        for m in messages.values()
        if isinstance(m, dict) and m.get("id") != reply.get("id") and isinstance(m.get("hermes_run"), dict)
    } - {""}


def _branch(history: dict, messages: dict) -> set:
    """The ids on the chat's current branch (what the chat page shows)."""
    ids, current = set(), history.get("currentId")
    while current and current not in ids and isinstance(messages.get(current), dict):
        ids.add(current)
        current = messages[current].get("parentId")
    return ids


def _not_started(message: dict) -> bool:
    """A reply whose turn started no run (「/reclaude 进度」, an addition kept for the run's next
    round, a 「接手」 that did not go)."""
    run = message.get("hermes_run") if isinstance(message.get("hermes_run"), dict) else {}
    return bool(run.get("progress_check")) and not str(run.get("runner_run_id") or "").strip()


def _continued(messages: dict, reply: dict, run_id: str) -> Optional[dict]:
    """The reply that went back to this round's runner session (the user's answer,
    ``continued_from``) or had another runner take the run over (``took_over``: 「/codex 接手」)."""
    since = _stamp(reply)
    found = [m for m in messages.values()
             if isinstance(m, dict) and m.get("role") == "assistant" and m.get("id") != reply.get("id")
             and _stamp(m) >= since and isinstance(m.get("hermes_run"), dict)
             and (_same_run(run_id, m["hermes_run"].get("continued_from"))
                  or _same_run(run_id, m["hermes_run"].get("took_over")))
             and not (_not_started(m) and m.get("video_task") is not True)]
    return min(found, key=_stamp) if found else None


def _next_turn(messages: dict, reply: dict, branch: set) -> Optional[dict]:
    """Hermes' reply to what the user said next under this reply."""
    def pick(ids, role):
        found = [messages.get(i) for i in ids or []]
        found = [m for m in found if isinstance(m, dict) and m.get("role") == role
                 and not (role == "user" and m.get("hermes_notice"))]
        return next((m for m in found if m.get("id") in branch), found[-1] if found else None)

    said = pick(reply.get("childrenIds"), "user")
    return pick(said.get("childrenIds"), "assistant") if said else None


def _round(meta: dict, messages: dict, reply: dict, made: list[dict], first: bool) -> dict:
    """One round of the task: Hermes' reply, the runner it launched and that runner's report,
    the videos it delivered."""
    run = reply.get("hermes_run") if isinstance(reply.get("hermes_run"), dict) else {}
    runner = str(run.get("dispatch") or (meta.get("maker") if first else "") or "").strip()
    run_id = str(run.get("runner_run_id") or "").strip()
    since = _stamp(reply) * 1000
    # a later round delivers what came after it (a version filed again keeps its old date, but
    # the round's own text links the new copy)
    fresh = made if first else [v for v in made if int(v.get("createdAt") or 0) >= since]
    replied = reply.get("done") is True
    # a round from the task's card whose turn started nothing (a 「接手」 that did not go): it ended
    not_started = replied and _not_started(reply) and reply.get("video_task") is True
    launched = replied and not _not_started(reply) and bool(
        run_id or run.get("fast_dispatch") or (runner and runner != "hermes" and not fresh))
    report = _report_after(messages, reply, run_id) if launched else None
    text = "\n".join(filter(None, [(report or {}).get("content"), str(reply.get("content") or "")]))
    if not first:
        linked = set(_FILE_REF_RE.findall(text))
        fresh = [v for v in made if v in fresh or v.get("fileId") in linked]
    if is_sample_round(text):
        # a clip the 画面小样 showed is not the finished video (one filed before samples were
        # kept out of the library, utils/video_library.sample_aware)
        shown = set(_FILE_REF_RE.findall(text))
        fresh = [v for v in fresh if v.get("fileId") not in shown]
    return {"reply": reply, "run": run, "runner": runner, "runId": run_id, "launched": launched,
            "notStarted": not_started, "report": report, "text": text, "made": fresh,
            "pc": _pc_videos((report or {}).get("content"), reply.get("content")), "prev": None}


def _current_round(meta: dict, history: dict, messages: dict, made: list[dict]) -> tuple[dict, int]:
    """The round the task is at: from the reply it started with, along the answers the user gave
    — a runner's session continued (``continued_from``), or for Hermes' own turn the next thing
    said under a reply that stopped without a video."""
    origin = meta.get("firstMessageId") or meta.get("messageId")
    reply = messages.get(meta.get("messageId")) or {}
    stopped_on = meta.get("stoppedOn") or meta.get("messageId")
    branch = _branch(history, messages)
    count, seen, prev = 0, set(), None
    while True:
        current = _round(meta, messages, reply, made, reply.get("id") == origin)
        current["prev"] = prev
        seen.add(reply.get("id"))
        if not reply or count >= ROUNDS_MAX:
            return current, count
        later = None
        if current["launched"]:
            run_id = current["runId"] or (current["report"] or {}).get("runId") or ""
            later = _continued(messages, reply, run_id) if run_id else None
        elif reply.get("done") is True and (
            (meta.get("stoppedAt") and stopped_on == reply.get("id"))
            or not (current["made"] or current["pc"])
        ):
            later = _next_turn(messages, reply, branch)
            if later and _not_started(later) and later.get("video_task") is not True:
                later = None  # 「/reclaude 进度」 typed in the chat is not the task's next round
        if not later or later.get("id") in seen:
            return current, count
        prev = {key: current[key] for key in ("reply", "run", "runner", "runId", "launched", "report")}
        reply, count = later, count + 1


def _live_run(chat_id: str, user_id: str, messages: dict, current: dict) -> Optional[dict]:
    """The progress entry of the run the round launched, or of the run going on after its report
    (``<id>-aN``: resumed after its quota pause); for a launch whose id the reply never learnt,
    any run of the chat reporting since the reply. None when nothing reports."""
    from open_webui.utils.hermes_runner_progress import chat_runner_progress

    reply, report = current["reply"], current["report"]
    claimed = _claimed(messages, reply)
    base = current["runId"] or (report or {}).get("runId") or ""
    if base:
        entry = chat_runner_progress(chat_id, base, user_id=user_id, exclude=claimed)
    else:
        entry = chat_runner_progress(chat_id, user_id=user_id, since=_stamp(reply), exclude=claimed)
    if entry and report and (str(entry.get("run_id") or "") == report["runId"]
                             or float(entry.get("updated_at") or 0) < report["at"]):
        return None  # the reported run's own entry, or one from before the report
    return entry


def _valid_run(run_id) -> str:
    from open_webui.utils.hermes_agent import HERMES_RUNNER_RUN_ID_RE

    run_id = str(run_id or "").strip()
    return run_id if HERMES_RUNNER_RUN_ID_RE.match(run_id) else ""


def _round_runs(current: dict) -> list[str]:
    """The run ids of a launched round, the one going on now first: its continuation reporting
    progress, the reported run (``-aN`` when that is the one that reported), the launched run."""
    return [rid for rid in (current.get("liveRunId"), (current["report"] or {}).get("runId"), current["runId"])
            if _valid_run(rid)]


def _resume_target(current: dict, asked: dict) -> Optional[tuple[str, str]]:
    """Where 「继续」 goes back to: (runner, run id) to continue that run's own session, ("hermes", "")
    for Hermes' next turn in the chat, None when there is nothing to continue."""
    from open_webui.utils.hermes_agent import HERMES_DISPATCH_COMMANDS

    reply, report = current["reply"], current["report"]
    if current["launched"]:
        if report and not report["resumable"]:
            return None
        runs = _round_runs(current)
        return (current["runner"], runs[0]) if runs and current["runner"] in HERMES_DISPATCH_COMMANDS else None
    handed = reply.get("video_handoff")
    if isinstance(handed, dict):
        # a 「接手」 that did not go: the run it was to take over, if that one can go on
        source, rid = str(handed.get("from") or ""), _valid_run(handed.get("run"))
        if not handed.get("resume"):
            return None
        if source in HERMES_DISPATCH_COMMANDS and rid:
            return source, rid
        return ("hermes", "") if source == "hermes" else None
    options = asked.get("hermesOptions") if isinstance(asked.get("hermesOptions"), dict) else {}
    source, rid = str(options.get("dispatch") or ""), _valid_run(options.get("continue_run"))
    if source in HERMES_DISPATCH_COMMANDS and rid:
        return source, rid  # an answer to a run that did not get through
    return "hermes", ""


def _handoff_source(current: dict, asked: dict) -> tuple[str, str]:
    """(run id, its runner) of the newest run the task really started, which 「接手」 takes over;
    ("", "") when there is none (Hermes made it, or its launch was never confirmed)."""
    reply = current["reply"]
    if current["launched"]:
        runs = _round_runs(current)
        return (runs[0], current["runner"]) if runs else ("", "")
    handed = reply.get("video_handoff")
    if isinstance(handed, dict):
        rid = _valid_run(handed.get("run"))
        return (rid, str(handed.get("from") or "")) if rid else ("", "")
    options = asked.get("hermesOptions") if isinstance(asked.get("hermesOptions"), dict) else {}
    # an answer to a run that did not get through: that run is the dispatched runner's own (a
    # 「handoff_run」's runner is not the dispatched one, and a 「接手」 is handled above)
    rid = _valid_run(options.get("continue_run"))
    return (rid, str(options.get("dispatch") or "")) if rid else ("", "")


def _takeover(reason: str, resume: bool, runner: str) -> dict:
    return {"reason": reason, "resume": bool(resume),
            "targets": [{"key": key, "label": label} for key, label in TAKEOVER_TARGETS if key != runner]}


def _pause_line(maker: str, shown: str, by: Optional[float], queued: bool = False) -> str:
    if by and time.time() > by + PAUSE_OVERDUE_SECONDS:
        return f"{maker} 额度应已重置，等它自动接着做"
    if queued:
        return f"{maker} 额度不足，排队中，约 {shown} 自动开始" if shown else f"{maker} 额度不足，排队中，额度重置后自动开始"
    return f"{maker} 额度用完，约 {shown} 自动接着做" if shown else f"{maker} 额度用完，额度重置后自动接着做"


def task_of(chat, user_id: str, videos: Optional[dict[str, list[dict]]] = None) -> Optional[dict]:
    """The task a chat stands for, as the workbench and the chat's card show it; None when the
    chat is not one. A task goes on over rounds (a sample shown, the user's answer, another
    version): it reads as its current round, with every video it made."""
    from open_webui.tasks import list_task_ids_by_chat_id
    from open_webui.utils.studio_prep import prep_job_in

    meta = (chat.meta or {}).get(TASK_META_KEY) if chat is not None else None
    if not isinstance(meta, dict):
        return None
    history = (chat.chat or {}).get("history") or {}
    messages = history.get("messages") if isinstance(history.get("messages"), dict) else {}
    if videos is None:
        videos = _videos_by_chat(user_id, [chat.id])
    made = videos.get(chat.id, [])
    start = messages.get(meta.get("firstMessageId") or meta.get("messageId")) or {}
    # 「用同样需求再做」 always takes the first round: what was asked and its files
    first_asked = messages.get(start.get("parentId") or "") or {}
    current, rounds = _current_round(meta, history, messages, made)
    if meta.get("firstMessageId") and meta.get("firstMessageId") != meta.get("messageId"):
        rounds += 1  # rounds before the one a reply from the workbench started (at least one)
    reply = current["reply"]
    asked = messages.get(reply.get("parentId") or "") or {}
    run, runner, runner_run_id = current["run"], current["runner"], current["runId"]
    launched, report = current["launched"], current["report"]
    working = bool(list_task_ids_by_chat_id(chat.id, blocks_completion_only=True))
    replied = reply.get("done") is True
    now_line, prep = _status_line(reply)
    steps, last_tool = _last_tool(reply.get("content"))
    # the run at work now: the launched one, or the one going on by itself after its report
    progress = _live_run(chat.id, user_id, messages, current) if launched else None
    current["liveRunId"] = str((progress or {}).get("run_id") or "")
    paused = bool(report and report["paused"] and not progress)
    if report and (report["paused"] or progress):
        report = None  # it goes on by itself
    error = reply.get("error")
    error = str(error.get("content") or "") if isinstance(error, dict) else ("出错了" if error else "")
    marked = [m for m in messages.values() if isinstance(m, dict) and m.get("video_task") is True
              and _stamp(m) <= max(_stamp(reply), _stamp(start))]
    round_started = _stamp(reply) or None
    handed = reply.get("video_handoff") if isinstance(reply.get("video_handoff"), dict) else None
    took_from = str((handed or {}).get("from") or "")
    if not took_from and run.get("took_over") and current["prev"]:
        took_from = current["prev"]["runner"] or "hermes"
    resume_to = _resume_target(current, asked)

    task: dict[str, Any] = {
        "id": chat.id,
        "chatId": chat.id,
        "messageId": reply.get("id") or meta.get("messageId"),
        # the reply whose card in the chat stands for this round (the newest one marked)
        "cardMessageId": (max(marked, key=_stamp).get("id") if marked else start.get("id")),
        "title": chat.title or "视频任务",
        "maker": runner if runner and runner != "hermes" else "Hermes",
        "ideaNote": meta.get("ideaNote"),
        "startedAt": int(meta.get("startedAt") or chat.created_at or 0),
        "round": rounds,
        "roundStartedAt": round_started if rounds else int(meta.get("startedAt") or chat.created_at or 0),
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
        # replied: what it waits for — sample (画面小样 to look at), question (a QUESTION), or None
        "waiting": None,
        "question": "",
        "samples": {"paths": [], "images": [], "videos": [], "table": ""},
        # done: what 自动审片 found in this round's video, to tick and send back (None: not reviewed)
        "review": None,
        # done: what this version was asked to change, to hold it against (None: the first version)
        "asked": None,
        # the task shows 画面小样 before the batch: sample (before the go-ahead), batch (after it)
        "samplePhase": None,
        # background, waiting for the runner's quota to reset: {"resumeAt": "22:41"} ("" unknown)
        "pause": None,
        # who can take over (quota / failed / stopped), and whether 「继续」 can go on as it was
        "takeover": None,
        # this round took the task over from that maker
        "tookOverFrom": _runner_label(took_from) if took_from else None,
    }
    task["again"] = {
        "idea": str(meta.get("idea") or "").strip() or ((chat.title or "").rstrip("…")),
        "files": [
            {"id": f["id"], "name": str(f.get("name") or "")[:200], "type": f.get("type") or "file"}
            for f in (first_asked.get("files") or [])
            if isinstance(f, dict) and isinstance(f.get("id"), str)
            and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", f["id"])
        ],
    }
    sampled = (SAMPLE_WORD + "：先给我看") in str(first_asked.get("content") or "") or meta.get("phase") in ("sample", "batch")
    if sampled or SAMPLE_WORD in current["text"]:
        task["samplePhase"] = meta.get("phase") or "sample"
    where = "prep" if task["prep"] == "running" else "make"
    label = _runner_label(runner if runner and runner != "hermes" else "")

    def ended(state: str, ended_in: str) -> None:
        if ended_in != "prep":
            task["takeover"] = _takeover(state if state == "stopped" else "failed", resume_to is not None, runner)

    # A successful stop also posts a normal-looking runner receipt. A receipt or
    # already-filed version is not evidence that the stopped job finished. A stop holds for
    # the round it stopped (tasks from before rounds: the first).
    if meta.get("stoppedAt") and (meta.get("stoppedOn") or meta.get("messageId")) == reply.get("id"):
        task.update(state="stopped", now="已停止", endedAt=int(meta["stoppedAt"]),
                    endedIn="runner" if launched else where)
        ended("stopped", task["endedIn"])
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
        ended("failed", where)
        return task
    if not replied:
        task.update(state="failed", now="制作中断了，打开对话看看停在哪里", error="制作中断了", endedIn=where)
        ended("failed", where)
        return task
    if current["notStarted"] and not (current["made"] or current["pc"]):
        # the turn started nothing (a 「接手」 that did not go): its reply says why
        said = _DETAILS_RE.sub("", str(reply.get("content") or ""))
        task.update(state="failed", now=_clip(said) or f"{label} 没有启动",
                    error=_clip(said, 400) or f"{label} 没有启动",
                    endedAt=int(reply.get("completedAt") or 0) or None, endedIn="runner")
        ended("failed", "runner")
        return task
    if paused:
        # parked until the quota resets: the runner goes on by itself (until then no progress)
        paused_report = current["report"]
        reset_by = paused_report["resumeBy"] or (
            (paused_report["at"] + PAUSE_UNKNOWN_RESET_SECONDS) if paused_report["at"] else None)
        if reset_by and time.time() > reset_by + PAUSE_LOST_SECONDS:
            # long past the reset and nothing heard: it did not go on (progress or a report
            # that comes after all puts the task back where it is)
            lost = f"额度重置后没看到 {label} 接着做"
            task.update(state="failed", now=lost, error=lost, endedIn="runner",
                        endedAt=paused_report["at"] or None)
            ended("failed", "runner")
            return task
        task.update(state="background", pause={"resumeAt": paused_report["resumeAt"]},
                    runner={"runId": paused_report["runId"] or runner_run_id, "agent": runner},
                    now=_pause_line(label, paused_report["resumeAt"], reset_by))
        task["stopRef"] = inbox_stop_ref(task, user_id)
        task["takeover"] = _takeover("quota", False, runner)
        return task
    if launched and not report:
        task["state"] = "background"
        if progress:
            rid = str(progress.get("run_id") or runner_run_id)
            task["runner"] = {"runId": rid, "agent": progress.get("agent") or runner,
                              "step": progress.get("step"), "startedAt": progress.get("started_at"),
                              "activity": _clip(progress.get("last_activity") or "")}
            task["now"] = task["runner"]["activity"] or f"{task['maker']} 在后台制作"
            queued = _QUEUED_RE.search(str(progress.get("last_activity") or ""))
            if queued:
                # the launch waits for the quota before it starts
                shown = " ".join((queued.group(1) or "").split())
                task["pause"] = {"resumeAt": shown}
                task["now"] = _pause_line(label, shown, None, queued=True)
                task["takeover"] = _takeover("quota", False, runner)
        elif not runner_run_id and time.time() - (
                int(reply.get("completedAt") or 0) or _stamp(reply)) > UNCONFIRMED_SECONDS:
            # launched through Hermes' model, which never named the run: nothing heard since
            task.update(state="failed", now=f"没确认到 {label} 已经启动", error=f"没确认到 {label} 已经启动",
                        endedAt=int(reply.get("completedAt") or 0) or None, endedIn="runner")
            ended("failed", "runner")
            return task
        else:
            task["runner"] = {"runId": runner_run_id, "agent": runner}
            task["now"] = f"{task['maker']} 在后台制作，做好后报告会发回对话"
        task["stopRef"] = inbox_stop_ref(task, user_id)
        return task
    task["endedAt"] = (report or {}).get("at") or int(reply.get("completedAt") or 0) or None
    fresh = current["made"]
    pc = [] if fresh else current["pc"]
    if fresh:
        task.update(state="done", now=f"成片 {len(fresh)} 个，已进视频库")
    elif pc:
        task.update(state="done", pcVideos=pc,
                    now=f"成片在家里电脑：{pc[0]}" + (f" 等 {len(pc)} 个" if len(pc) > 1 else ""))
    elif launched and report and report["end"] == "stopped":
        # stopped elsewhere (Telegram, the runs page)
        task.update(state="stopped", now="已停止", endedIn="runner")
        ended("stopped", "runner")
    elif launched and report and report["end"] == "failed":
        reason = report["reason"] or "没有正常完成"
        task.update(state="failed", now=_clip(reason), error=_clip(reason, 400), endedIn="runner")
        ended("failed", "runner")
    else:
        said = (report or {}).get("content") if launched else str(reply.get("content") or "")
        question = _question(said)
        samples = _samples(said)
        task.update(state="replied", question=question)
        if samples["paths"] or (SAMPLE_WORD in str(said or "") and (question or samples["images"] or samples["videos"])):
            task.update(waiting="sample", samples=samples, samplePhase="sample",
                        now="画面小样做好了：看看画面，满意就按这个做，或写下修改意见")
        elif question:
            task.update(waiting="question", now=_clip(f"在等你回复：{question}"))
        else:
            task["now"] = "已回复，但还没有成片：打开对话看看（可能在等你确认）"
    if task["state"] == "done":
        # a runner's report; Hermes' own reply when it made the video itself
        task["review"] = _review((report or {}).get("content") or str(reply.get("content") or ""), fresh)
        task["asked"] = _asked_for(messages, reply, made, fresh)
    if task["state"] == "done" and task["samplePhase"]:
        task["samplePhase"] = "batch"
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
        # a run parked for its quota reports no progress: its runner and chat are the task's own
        verified = ({"agent": str(task["runner"].get("agent") or ""), "chat_id": chat_id}
                    if task.get("pause") is not None else {})
        try:
            receipt = await stop_background_runner(request, user, task["runner"]["runId"], **verified)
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
    if expected_ref is not None:
        # the round may have moved on (an answer, another version) while the stop waited
        latest = get_task(user.id, chat_id) if chat else None
        if (latest or {}).get("messageId") != task.get("messageId"):
            raise VideoTaskError(409, "任务已变化，请刷新后查看")
    if meta:
        # the stop holds for this round only: a later answer goes on as a new round
        Chats.set_chat_meta_value_by_id(chat_id, TASK_META_KEY, {**meta, "stoppedAt": int(time.time()),
                                                                  "stoppedOn": task.get("messageId")})
    return get_task(user.id, chat_id) or task


# ---- answering a task ---------------------------------------------------------------------------

REPLY_ACTIONS = ("approve", "revise", "answer", "again", "resume", "handoff")
REPLY_TEXT_MAX = 4000
REPLY_KEYS_KEPT = 8
# what each answer is for: the state (and for a sample, what it waits for) it answers
_REPLY_STATES = {"approve": ("replied",), "revise": ("replied",), "answer": ("replied",), "again": ("done",),
                 # 继续 / 换人接手: a round that ended short of the video (接手: or is parked for its quota)
                 "resume": ("failed", "stopped"), "handoff": ("failed", "stopped", "background")}
# a 「接手」 that starts the task anew carries the whole brief
HANDOFF_PROMPT_MAX = BRIEF_MAX_CHARS + REPLY_TEXT_MAX + 1000
_RUNNER_PREFIX_RE = re.compile(r"^\s*/(?:reclaude|cchclaude|anyclaude|officlaude|codex|agy|offiagy)(?=\s|$)[ \t]*",
                               re.IGNORECASE)
# 「换 codex 接手」「codex 接手」「换官方 Claude 来接手，补充…」 replied from Telegram / QQ: the whole
# message starts so (a sentence that only mentions it is not one)
_HANDOFF_TEXT_RE = re.compile(
    r"^\s*(?:换\s*(?:成|给)?\s*)?(官方\s*claude|officlaude|offiagy|codex)\s*(?:来\s*)?接手"
    r"(?=$|[\s，,：:。.!！;；])[\s，,：:。.!！;；]*(.*)$",
    re.IGNORECASE | re.DOTALL)
_ADDED_RE = re.compile(r"^补充(?:要求)?\s*[:：，,]?\s*")


def handoff_request(text: str) -> Optional[tuple[str, str]]:
    """(target, what the user added) for a reply that asks another runner to take over the
    task; None for anything else."""
    found = _HANDOFF_TEXT_RE.match(str(text or ""))
    if not found:
        return None
    name = "".join(found.group(1).split()).lower()
    target = "officlaude" if name == "官方claude" else name
    return target, _ADDED_RE.sub("", found.group(2).strip()).strip()
# the stage the task is in after the answer (the card's 看小样 step)
_REPLY_PHASE = {"approve": "batch", "revise": "sample", "again": "batch"}
# one answer at a time per chat in this process (the chat's own busy check covers the rest)
_REPLYING: dict[tuple[asyncio.AbstractEventLoop, str], asyncio.Lock] = {}


def reply_prompt(action: str, text: str, *, sample_phase: Optional[str] = None) -> str:
    """What the maker is told for an answer from the task's card."""
    text = str(text or "").strip()
    if action not in REPLY_ACTIONS:
        raise VideoTaskError(422, "不认识的回复方式")
    if len(text) > REPLY_TEXT_MAX:
        raise VideoTaskError(422, f"回复太长了，请控制在 {REPLY_TEXT_MAX} 字以内")
    added = f"\n补充要求：{text}" if text else ""
    if action == "approve":
        return "画面小样可以，就按这个方向批量制作，做完整片并交付。" + added
    if action == "resume":
        return "继续把视频做完：先核对已经做好的部分，从中断的地方接着做，不要重做。" + added
    if action == "handoff":
        phase = {"batch": "\n小样已确认，直接批量做，不用再出小样。",
                 "sample": "\n小样先给我看，等我确认再批量。"}.get(sample_phase or "", "")
        return ("接手这个视频任务，接着做完并按原需求交付。先看上一个执行器已有的剧本、素材、工程和小样，"
                "能用的直接沿用，不要从头重做。" + phase + added)
    if not text:
        raise VideoTaskError(422, {"revise": "写下小样要怎么改", "again": "写下这一版要怎么改"}.get(action, "回复不能为空"))
    if action == "revise":
        return f"小样修改意见：{text}\n按意见改小样，改好再给我看一次，先不要批量制作。"
    if action == "again":
        return f"成片修改意见：{text}\n在原来的工程上改，改好重新交付一版，不用再出小样。"
    return text


def _continue_options(chat, task: dict) -> Optional[dict]:
    """``hermes_options`` that take the answer back to the round's runner session (as the chat
    page's 「接着上次」 does); None for a round Hermes made itself."""
    from open_webui.utils.hermes_agent import HERMES_DISPATCH_COMMANDS, HERMES_RUNNER_RUN_ID_RE

    meta = (chat.meta or {}).get(TASK_META_KEY) or {}
    messages = ((chat.chat or {}).get("history") or {}).get("messages") or {}
    current, _count = _current_round(meta, (chat.chat or {}).get("history") or {}, messages, task.get("videos") or [])
    runner = current["runner"].lower()
    if runner not in HERMES_DISPATCH_COMMANDS or not current["launched"]:
        return None
    for run_id in ((current["report"] or {}).get("runId"), current["runId"]):
        if run_id and HERMES_RUNNER_RUN_ID_RE.match(run_id):
            return {"dispatch": runner, "continue_run": run_id}
    return None


def continue_options_for_chat(chat) -> Optional[dict]:
    """For a reply from elsewhere (Telegram) to a video task's chat: the runner session the task's
    current round is waiting in, else None (not a task, or nothing to go back to)."""
    if chat is None or not isinstance((getattr(chat, "meta", None) or {}).get(TASK_META_KEY), dict):
        return None
    task = task_of(chat, chat.user_id)
    if not task:
        return None
    # parked for its quota (Hermes keeps the reply for the run's next round), or ended short
    # of the video in a session that can go on
    parked = task["state"] == "background" and task.get("pause") is not None
    resumable = task["state"] in ("failed", "stopped") and bool((task.get("takeover") or {}).get("resume"))
    if task["state"] not in ("replied", "done") and not parked and not resumable:
        return None
    # only right after the round's report, as the chat page goes back to a run
    history = (chat.chat or {}).get("history") or {}
    meta = (chat.meta or {}).get(TASK_META_KEY) or {}
    current, _count = _current_round(meta, history, history.get("messages") or {}, task.get("videos") or [])
    if not current["report"] or current["report"]["messageId"] != history.get("currentId"):
        return None
    return _continue_options(chat, task)


def _attachments_left(files, user) -> list[dict]:
    """The first round's attachments that are still there (the brief goes to a new maker)."""
    from open_webui.models.files import Files

    out = []
    for item in files or []:
        file_id = str((item or {}).get("id") or "") if isinstance(item, dict) else ""
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", file_id):
            continue
        record = Files.get_file_by_id(file_id)
        if record is not None and (record.user_id == user.id or getattr(user, "role", "") == "admin"):
            out.append(item)
    return out[:FILES_MAX]


async def reply(request, user, chat_id: str, *, action: str, text: str = "", expected_ref: str,
                client_key: str = "", target: str = "", answered_elsewhere: bool = False) -> dict:
    """An answer from the task's card: the go-ahead for the 画面小样 (approve), what to change in
    them (revise), an answer to the maker's question (answer), what to change in the finished
    video (again), go on where it stopped (resume), or have another runner take it over
    (handoff, to *target*). The answer goes into the chat as the user's next message — back to
    the runner's own session when a runner made the round — and the task follows it.
    ``answered_elsewhere``: the caller delivers the reply where it was asked (Telegram)."""
    from open_webui.utils.hermes_notify import HermesNotifyError, start_follow_up_turn

    prompt = reply_prompt(action, text)
    target = str(target or "").strip().lower()
    if action == "handoff" and target not in {key for key, _label in TAKEOVER_TARGETS}:
        raise VideoTaskError(422, "选一个接手的执行器")
    loop = asyncio.get_running_loop()
    lock = _REPLYING.setdefault((loop, chat_id), asyncio.Lock())
    async with lock:
        chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
        task = task_of(chat, user.id) if chat is not None else None
        if task is None:
            raise VideoTaskError(404, "这个视频任务不存在")
        meta = dict((chat.meta or {}).get(TASK_META_KEY) or {})
        key = _digest([user.id, chat_id, client_key]) if client_key else ""
        if key and key in (meta.get("replyKeys") or []):
            return task  # the same answer resent (a phone lost the response): already on its way
        parked = task["state"] == "background" and task.get("pause") is not None
        if task["state"] == "background" and action == "handoff" and not parked:
            raise VideoTaskError(409, "额度已重置，已经自动接着做了；要换人先点停止" if _went_on(chat, task)
                                 else "还在制作，要换人先点停止")
        if task["state"] in ("running", "background") and not parked:
            raise VideoTaskError(409, "还在制作，等这一轮做完再回复")
        if expected_ref != task["messageId"]:
            raise VideoTaskError(409, "任务已变化，请刷新")
        if task["state"] not in _REPLY_STATES[action]:
            raise VideoTaskError(409, "成片还没做好，不能再改一版" if action == "again"
                                 else "在等额度重置，现在只能换人接手" if parked
                                 else "任务现在没有在等你回复，请刷新")
        takeover = task.get("takeover")
        history = (chat.chat or {}).get("history") or {}
        messages = history.get("messages") or {}
        current, _count = _current_round(meta, history, messages, task.get("videos") or [])
        live = _live_run(chat_id, user.id, messages, current) if current["launched"] else None
        current["liveRunId"] = str((live or {}).get("run_id") or "")
        asked = messages.get(current["reply"].get("parentId") or "") or {}
        fields: dict[str, Any] = {"video_task": True}
        extra: dict[str, Any] = {}
        if action == "resume":
            if not takeover or not takeover.get("resume"):
                raise VideoTaskError(409, "这一轮没法接着原来的会话做，换个执行器接手吧")
            prompt = reply_prompt(action, text)
            to = _resume_target(current, asked)
            options = {"dispatch": to[0], "continue_run": to[1]} if to and to[0] != "hermes" else None
        elif action == "handoff":
            if not takeover or target not in {t["key"] for t in takeover.get("targets") or []}:
                raise VideoTaskError(409, "现在不能换这个执行器接手，请刷新")
            prompt = reply_prompt(action, text, sample_phase=task.get("samplePhase"))
            source_run, source_runner = _handoff_source(current, asked)
            if source_run and source_runner == target:
                options = {"dispatch": target, "continue_run": source_run}
            elif source_run:
                options = {"dispatch": target, "handoff_run": source_run}
            else:
                # nothing to take over (Hermes made it, or the launch was never confirmed): the
                # brief starts anew with this runner, with its files
                options = {"dispatch": target}
                first = messages.get(meta.get("firstMessageId") or meta.get("messageId") or "") or {}
                first_asked = messages.get(first.get("parentId") or "") or {}
                brief = _RUNNER_PREFIX_RE.sub("", str(first_asked.get("content") or "")).strip()
                if brief:
                    prompt += f"\n\n原始需求：\n{brief}"
                files = _attachments_left(first_asked.get("files"), user)
                if files:
                    extra["files"] = files
                extra["max_chars"] = HANDOFF_PROMPT_MAX
            runner = current["runner"] if current["runner"] and current["runner"] != "hermes" else ""
            handed_from = source_runner if source_run else (runner or "hermes")
            fields["video_handoff"] = {
                "from": handed_from, "run": source_run,
                # what 「继续」 goes back to if this handoff does not go
                "resume": (bool(source_run) and (takeover.get("resume") or takeover.get("reason") == "quota"))
                          or (not source_run and handed_from == "hermes"),
            }
        else:
            options = _continue_options(chat, task)

        def persisted(_user_message_id: str, reply_id: str) -> None:
            fresh = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
            latest = dict(((fresh.meta or {}) if fresh else {}).get(TASK_META_KEY) or meta)
            latest.pop("stoppedAt", None)
            latest.pop("stoppedOn", None)
            latest.update({
                "firstMessageId": latest.get("firstMessageId") or latest.get("messageId"),
                "messageId": reply_id,
                "replyKeys": ([*(latest.get("replyKeys") or []), key] if key
                              else list(latest.get("replyKeys") or []))[-REPLY_KEYS_KEPT:],
            })
            phase = _REPLY_PHASE.get(action)
            if phase and (action != "again" or task.get("samplePhase")):
                latest["phase"] = phase
            Chats.set_chat_meta_value_by_id(chat_id, TASK_META_KEY, latest)
            started.append(reply_id)

        started: list[str] = []
        try:
            await start_follow_up_turn(request, chat_id=chat_id, prompt=prompt, source="video-studio",
                                       hermes_options=options, reply_fields=fields,
                                       on_persisted=persisted, answered_elsewhere=answered_elsewhere, **extra)
        except HermesNotifyError as exc:
            detail = {409: "这个对话还在回答上一条，等它答完再回复",
                      422: "这个对话没有可以接着回答的模型，请到对话里发"}.get(exc.status_code, exc.detail)
            raise VideoTaskError(exc.status_code, detail) from exc
        except Exception as exc:  # noqa: BLE001 — the answer stays in the chat, with what went wrong
            if not started:
                raise
            detail = getattr(exc, "detail", None) or "Hermes 没能开始，请稍后再试"
            log.warning("video studio: the answer turn of chat %s did not start: %s", chat_id, exc)
            Chats.upsert_message_to_chat_by_id_and_message_id(
                chat_id, started[0], {"done": True, "completedAt": int(time.time()), "error": {"content": str(detail)}},
                set_current=False,
            )
        return get_task(user.id, chat_id) or task


def _went_on(chat, task: dict) -> bool:
    """The round was parked for its quota and its runner has gone on by itself since."""
    meta = (chat.meta or {}).get(TASK_META_KEY) or {}
    history = (chat.chat or {}).get("history") or {}
    current, _count = _current_round(meta, history, history.get("messages") or {}, task.get("videos") or [])
    return bool(current["report"] and current["report"]["paused"])
