"""精答, 讨论台, 自动分流 and 链接要点 from Telegram / QQ: Hermes asks on the user's behalf.

The halowebui-teams Hermes plugin (its ``remote.py``) turns ``/answer``, ``/discuss``, ``/auto`` and ``/link``
in a linked Telegram or QQ chat into a run here, then reads it back until it is finished and sends
the result to that chat. A run started this way is an ordinary 精答 / discussion / 分流 of the user
(listed on its page, named and filed like one started in the browser); only the start and the
read-back live here; a 链接要点 (``/link``) is kept in memory only, as on its page. It authenticates as the 协作台's Hermes routes do (``X-Hermes-Key`` = the key of
the user's Hermes connection, ``X-Halo-Owner`` = the user). ``/search`` is Hermes' web search
(``utils/agent_web_search.py``).
"""

import asyncio
import hashlib
import logging
import re
import time
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from open_webui.models.chats import Chats
from open_webui.routers.teams import _authenticated_hermes_caller

router = APIRouter()
log = logging.getLogger(__name__)

Kind = Literal["answer", "discuss", "auto", "link"]
PAGES = {"answer": "/answer/", "discuss": "/discuss/"}
# what the chat messages carry of the result (all of it, short of a very long one)
TEXT_MAX_CHARS = 30000
# 「done」 a moment after the text: the run takes its picture's slot right after it ends
SETTLE_SECONDS = 10
# a resent command (same key) within this window is the run it already started
KEY_WINDOW = 30 * 60
_keys: dict[tuple[str, str], tuple[float, dict]] = {}
_key_lock = asyncio.Lock()
_FILE_URL_RE = re.compile(r"^/api/v1/files/([A-Za-z0-9-]{8,64})/content$")


class StartForm(BaseModel):
    question: str = Field(min_length=1, max_length=8000)
    # one per chat message (platform:chat:message), so a redelivered command starts nothing new;
    # QQ's openids and message ids alone come to ~120 characters
    key: str = Field(min_length=1, max_length=512)
    # the Telegram / QQ chat the command came from: a team 自动分流 starts sends its plan there
    origin: dict = Field(default_factory=dict)


def _auto_key(key: str) -> str:
    """The 分流's client_key (≤128): the message key itself, or its digest when that is too long."""
    out = f"remote:{key}"
    return out if len(out) <= 128 else "remote:sha256:" + hashlib.sha256(key.encode()).hexdigest()


def _remember(user_id: str, key: str, value: dict) -> None:
    now = time.time()
    for stale in [k for k, (at, _v) in _keys.items() if now - at > KEY_WINDOW]:
        _keys.pop(stale, None)
    _keys[(user_id, key)] = (now, value)


class ClarifyForm(BaseModel):
    """The answer to 「开聊前先问一句」 from the chat: options picked (question id → index) and / or the user's own words."""
    ask_id: str = Field(min_length=1, max_length=64)
    execution_id: str = Field(min_length=1, max_length=64)
    picks: dict[str, int] = Field(default_factory=dict, max_length=8)
    text: str = Field(default="", max_length=1000)


class SearchForm(BaseModel):
    question: str = Field(min_length=1, max_length=8000)


class ChatReplyForm(BaseModel):
    text: str = Field(min_length=1, max_length=8000)
    # one per Telegram message (platform:chat:message): a redelivered reply starts nothing new
    key: str = Field(min_length=1, max_length=512)
    platform: str = Field(default="telegram", max_length=32)
    # the message replied to is an approval's push: 「允许」 after it ended is not a new turn
    approval: bool = False
    approval_ref: str = Field(default="", max_length=64)


# declared before ``/{kind}``, which would take "chat" for a kind
@router.post("/chat/{chat_id}/reply")
async def chat_reply(request: Request, chat_id: str, form: ChatReplyForm,
                     caller=Depends(_authenticated_hermes_caller)):
    """A Telegram reply to this chat's push (see utils/chat_reply.py): the answer to the
    approval its run waits on, an addition to the run still answering, else the chat's next
    turn — read back with GET .../reply/{id}."""
    from open_webui.utils import chat_reply as replies
    from open_webui.utils.hermes_agent import HermesSteerError, answer_approval, pending_approval, steer_active_run
    from open_webui.utils.hermes_notify import HermesNotifyError, start_follow_up_turn

    user, _target = caller
    text = form.text.strip()
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    if chat is None:
        raise HTTPException(status_code=404, detail="这个对话已经不在了（可能被删了）")
    title = chat.title or ""
    async with _key_lock:
        known = _keys.get((user.id, form.key))
        if known and time.time() - known[0] <= KEY_WINDOW:
            return {**known[1], "deduplicated": True}
        approval = pending_approval(chat_id, user.id)
        choice = replies.approval_word(text)
        if approval is not None:
            if choice and (not form.approval or form.approval_ref != approval.get("approval_ref") or not form.approval_ref):
                raise HTTPException(status_code=409, detail="这条消息不能确认当前审批；请回复最新审批通知或打开网页核对。")
            if choice is None or answer_approval(chat_id, user.id, choice, form.approval_ref) is None:
                left = max(0, int(float(approval.get("deadline") or 0) - time.time()))
                raise HTTPException(
                    status_code=409,
                    detail=f"这个对话在等你批准一条命令（{left} 秒后自动拒绝）：{replies.approval_hint(approval)}。",
                )
            out = {"kind": "approval", "chat_id": chat_id, "title": title, "choice": choice,
                   "label": replies.CHOICE_LABELS.get(choice, choice), "command": approval.get("command") or ""}
            _remember(user.id, form.key, out)
            return out
        if form.approval and choice is not None:
            raise HTTPException(status_code=409, detail="这次命令审批已经结束了（已处理或超时自动拒绝）。要接着做，直接回复说要做什么。")
        # 「换 codex 接手」 to a video task that ended short of its video or waits for its quota:
        # the card's 换人接手, the task follows it
        from open_webui.utils import video_tasks

        handoff = video_tasks.handoff_request(text)
        task = (video_tasks.task_of(chat, user.id)
                if handoff and isinstance((getattr(chat, "meta", None) or {}).get(video_tasks.TASK_META_KEY), dict)
                else None)
        if task and handoff[0] in {t["key"] for t in (task.get("takeover") or {}).get("targets") or []}:
            try:
                handed = await video_tasks.reply(
                    request, user, chat_id, action="handoff", target=handoff[0], text=handoff[1],
                    expected_ref=task["messageId"], client_key=f"remote:{form.key}", answered_elsewhere=True)
            except video_tasks.VideoTaskError as exc:
                raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
            out = {"kind": "chat", "chat_id": chat_id, "title": title, "message_id": handed["messageId"]}
            _remember(user.id, form.key, out)
            log.info("remote reply from %s handed video task %s to %s", form.platform, chat_id, handoff[0])
            return out
        # a video task waiting in a runner's session (its 画面小样 or a QUESTION): the answer goes
        # back to that session, as the page's 「接着上次」 does (Hermes' gateway does not do it for
        # turns from HaloWebUI), and the task follows it
        options = video_tasks.continue_options_for_chat(chat)
        video = {"hermes_options": options, "reply_fields": {"video_task": True}} if options else {}
        try:
            started = await start_follow_up_turn(request, chat_id=chat_id, prompt=text,
                                                 source=form.platform[:32], answered_elsewhere=True, **video)
        except HermesNotifyError as exc:
            if exc.status_code == 409:
                # still answering: the reply joins that run, as the page's 「补充」 does
                try:
                    await steer_active_run(chat_id=chat_id, user_id=user.id, text=text)
                except HermesSteerError:
                    pass
                else:
                    out = {"kind": "steer", "chat_id": chat_id, "title": title}
                    _remember(user.id, form.key, out)
                    return out
            detail = {
                409: "网页里这个对话还在回答上一条，等它答完再回复。",
                422: "这个对话没有可以接着回答的模型，请到网页里发。",
                404: "这个对话已经不在了（可能被删了）",
            }.get(exc.status_code, f"没能接着这个对话：{exc.detail}")
            raise HTTPException(status_code=exc.status_code, detail=detail)
        out = {"kind": "chat", "chat_id": chat_id, "title": title,
               "message_id": started["assistant_message_id"]}
        _remember(user.id, form.key, out)
    log.info("remote reply from %s continued chat %s (%s)", form.platform, chat_id, out["message_id"])
    return out


@router.get("/chat/{chat_id}/reply/{message_id}")
async def chat_reply_state(chat_id: str, message_id: str, caller=Depends(_authenticated_hermes_caller)):
    from open_webui.utils.chat_reply import reply_state

    user, _target = caller
    return await asyncio.to_thread(reply_state, chat_id, message_id, user.id)


@router.get("/chat/{chat_id}/file/{file_id}")
def chat_file(chat_id: str, file_id: str, caller=Depends(_authenticated_hermes_caller)):
    """A picture / video / file an answer read back shows (``media`` of the reply state)."""
    from open_webui.models.files import Files
    from open_webui.storage.provider import Storage

    user, _target = caller
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    file = Files.get_file_by_id(file_id) if chat is not None else None
    if file is None or file.user_id != user.id or not file.path or f"/api/v1/files/{file_id}/" not in str(chat.chat):
        raise HTTPException(status_code=404, detail="没有这个文件")
    meta = file.meta or {}
    return FileResponse(Storage.get_file(file.path), media_type=meta.get("content_type") or None,
                        filename=meta.get("name") or file.filename)


@router.post("/search")
async def search(request: Request, form: SearchForm, caller=Depends(_authenticated_hermes_caller)):
    """Hermes' web search (its ``halo-search`` command): what a chat here with search on finds."""
    from open_webui.utils.agent_web_search import search_for_agent

    user, _target = caller
    question = form.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="先写下要搜的问题")
    return await search_for_agent(request, user, question)


@router.post("/{kind}")
async def start(request: Request, kind: Kind, form: StartForm, caller=Depends(_authenticated_hermes_caller)):
    user, _target = caller
    question = form.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="先写下问题")
    async with _key_lock:
        known = _keys.get((user.id, form.key))
        if known and time.time() - known[0] <= KEY_WINDOW:
            return {**known[1], "deduplicated": True}
        if kind == "answer":
            from open_webui.routers import answers

            run_id = await answers.open_for_chat(request, user, question=question, context=None, origin=None)
        elif kind == "discuss":
            from open_webui.routers import discussions

            run_id = await discussions.open_for_chat(request, user, question=question, context=None, origin=None)
        elif kind == "link":
            from open_webui.routers import links

            run_id = links.open_digest(request, user, question).id
        else:
            from open_webui.routers import auto
            from open_webui.routers.teams import _clean_origin

            row = await auto.start(request, user, auto.CreateForm(question=question, client_key=_auto_key(form.key)),
                                   remote=_clean_origin(form.origin))
            run_id = row["id"]
        out = {"kind": kind, "id": run_id}
        _remember(user.id, form.key, out)
    return out


def _chat_run(kind: str, chat_id: str, user) -> tuple[Optional[object], Optional[dict]]:
    """(chat, its latest run) of a 精答 / discussion of this user."""
    if kind == "answer":
        from open_webui.routers import answers

        chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
        if chat is None or not isinstance((chat.chat or {}).get(answers.CHAT_KEY), dict):
            return None, None
        return chat, answers._run_of(chat)
    from open_webui.routers import discussions

    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    if chat is None or not isinstance((chat.chat or {}).get(discussions.CHAT_KEY), dict):
        return None, None
    asks = discussions._asks_of(chat)
    return chat, (asks[-1] if asks else None)


def _open_questions(chat_id: str) -> Optional[dict]:
    """What a discussion under way asked the user (开聊前先问一句) while an answer still reaches it."""
    from open_webui.routers.discussions import LIVE
    from open_webui.utils import discussion_room as room

    live = LIVE.get(chat_id)
    ask = live.ask if live is not None else {}
    questions = room.clarify_questions(ask)
    if not questions or ask.get("status") != "running" or not ask.get("executionId"):
        return None
    return {"ask_id": ask["id"], "execution_id": ask["executionId"],
            "questions": [{k: q.get(k) for k in ("id", "text", "options", "usual", "answer")} for q in questions]}


def _live(kind: str) -> dict:
    if kind == "answer":
        from open_webui.routers.answers import LIVE
    else:
        from open_webui.routers.discussions import LIVE
    return LIVE


def chat_state(kind: str, chat_id: str, user) -> dict:
    """Where a 精答 / discussion stands, as Telegram / QQ is told it."""
    from open_webui.utils import mode_dispatch
    from open_webui.utils.mode_illustrate import DRAWING

    chat, run = _chat_run(kind, chat_id, user)
    out: dict = {"kind": kind, "id": chat_id, "url": PAGES[kind] + chat_id}
    if chat is None:
        return {**out, "status": "gone"}
    question = str((run or {}).get("question") or "")
    title = chat.title if chat.title and chat.title not in mode_dispatch.DEFAULT_TITLES else question[:60]
    out["title"] = title
    status = str((run or {}).get("status") or "")
    ended = ((run or {}).get("endedAt") or 0) / 1000
    if (not run or chat_id in _live(kind) or chat_id in DRAWING
            or status not in ("done", "stopped", "error", "interrupted")
            or (status == "done" and time.time() - ended < SETTLE_SECONDS)):
        asked = _open_questions(chat_id) if kind == "discuss" else None
        return {**out, "status": "running", "stage": status, **({"clarify": asked} if asked else {})}
    if status != "done":
        return {**out, "status": "failed" if status in ("error", "interrupted") else "stopped",
                "error": str(run.get("error") or "")[:300]}
    text = mode_dispatch.result_content(kind, run, picture=False)
    if len(text) > TEXT_MAX_CHARS:
        text = text[:TEXT_MAX_CHARS].rstrip() + "\n\n…（太长了，完整内容在网页）"
    if kind == "answer":
        assistant = run.get("assistant") or {}
        by = f"{assistant.get('emoji') or ''}{assistant.get('name') or ''}".strip()
    else:
        seats = [s.get("label") or s.get("name") or "" for s in run.get("seats") or []]
        by = "、".join(s for s in seats if s)
    picture = run.get("illustration") or {}
    return {**out, "status": "done", "text": text, "by": by,
            "picture": picture.get("status") == "ready" and bool(_FILE_URL_RE.match(str(picture.get("url") or "")))}


def auto_state(route_id: str, user) -> dict:
    from open_webui.routers import auto

    try:
        row = auto.public(auto._own(route_id, user), user)
    except HTTPException:
        return {"kind": "auto", "id": route_id, "status": "gone"}
    out = {"kind": "auto", "id": route_id, "title": row.get("title"), "reason": row.get("reason") or "",
           "mode": row.get("mode"), "target_id": row.get("target_id"), "read_only": row.get("read_only"),
           "degraded": row.get("degraded")}
    if row["status"] == "dispatched" and row.get("target_id"):
        return {**out, "status": "dispatched", "url": row.get("href")}
    if row["status"] in ("error", "interrupted", "cancelled"):
        return {**out, "status": "failed", "error": row.get("error") or ""}
    return {**out, "status": "running"}


def link_state(job_id: str, user) -> dict:
    from open_webui.utils import link_digest as digest

    out = {"kind": "link", "id": job_id}
    job = digest.get_job(job_id, user.id)
    if job is None:  # said, not dropped as "gone": the chat is waiting for it
        return {**out, "status": "failed", "error": "HaloWebUI 重启过，请重新发一次"}
    shown = job.public()
    out["title"] = job.title or job.source
    if job.status == "done":
        tail = [f"来源：{job.url}"] if job.url else []
        tail += [f"（{job.note}）"] if job.note else []
        return {**out, "status": "done", "text": "\n\n".join([shown["text"].strip(), *tail]), "by": job.model, "repo": job.repo}
    status = {"error": "failed", "cancelled": "stopped"}.get(job.status, "running")
    return {**out, "status": status, "error": job.error}


@router.get("/{kind}/{run_id}")
async def state(kind: Kind, run_id: str, caller=Depends(_authenticated_hermes_caller)):
    user, _target = caller
    if kind == "auto":
        return await asyncio.to_thread(auto_state, run_id, user)
    if kind == "link":
        return link_state(run_id, user)
    return await asyncio.to_thread(chat_state, kind, run_id, user)


@router.post("/discuss/{chat_id}/clarify")
async def clarify(chat_id: str, form: ClarifyForm, caller=Depends(_authenticated_hermes_caller)):
    """The user answered 「开聊前先问一句」 in Telegram / QQ, as with the page's options and its line for a note."""
    from open_webui.routers import discussions

    user, _target = caller
    target = {"ask_id": form.ask_id, "execution_id": form.execution_id}
    text = form.text.strip()
    if not form.picks and not text:
        raise HTTPException(status_code=400, detail="没有写回答")
    for question, option in form.picks.items():
        await discussions.answer_question(chat_id, discussions.ClarifyForm(**target, question=question, option=option), user)
    if text:
        await discussions.interject(chat_id, discussions.InterjectForm(**target, text=text), user)
    return {"ok": True, "clarify": _open_questions(chat_id)}


@router.get("/{kind}/{run_id}/picture")
def picture(kind: Literal["answer", "discuss"], run_id: str, caller=Depends(_authenticated_hermes_caller)):
    """The result's picture (结论配图), for the chat message that brings the result."""
    from open_webui.models.files import Files
    from open_webui.storage.provider import Storage

    user, _target = caller
    _chat, run = _chat_run(kind, run_id, user)
    entry = (run or {}).get("illustration") or {}
    match = _FILE_URL_RE.match(str(entry.get("url") or "")) if entry.get("status") == "ready" else None
    file = Files.get_file_by_id(match.group(1)) if match else None
    if file is None or file.user_id != user.id or not file.path:
        raise HTTPException(status_code=404, detail="没有配图")
    meta = file.meta or {}
    return FileResponse(Storage.get_file(file.path), media_type=meta.get("content_type") or "image/png")
