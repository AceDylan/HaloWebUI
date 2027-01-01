"""讨论台 API: /api/v1/discussions.

A discussion is one of the user's chats (see utils/discussion_room.py): created, listed and
driven here, deleted like any chat. Every route is per user.
"""

import asyncio
from copy import deepcopy
import json
import logging
import time
from typing import Any, Awaitable, Callable, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from open_webui.models.chats import DISPATCHED_FROM_META_KEY, ChatForm, Chats
from open_webui.socket.main import get_event_emitter
from open_webui.utils import mode_stop
from open_webui.utils.vault_notes import notes_for
from open_webui.utils.local_inspect import inspect_host, may_inspect
from open_webui.utils.access_control import has_permission
from open_webui.utils.auth import get_verified_user
from open_webui.utils import discussion_room as room
from open_webui.utils.discussion_profiles import default_lead, family_of, planning_profile
from open_webui.utils.model_identity import resolve_model_from_lookup
from open_webui.utils.recent_run_creates import RecentCreates, digest, submission
from open_webui.utils.discussion_room import (
    CHAT_KEY,
    LIVE,
    MESSAGE_KEY,
    META_KEY,
    DiscussError,
)

log = logging.getLogger(__name__)
router = APIRouter()

DEFAULT_TITLE = "新讨论"


class SeatForm(BaseModel):
    model: str
    role: Optional[str] = ""
    # auto: an assistant matched to the question · pick: the one in `assistant` · generic: the role only
    assist: Optional[str] = None
    # model:<id> or builtin:<id> (pick)
    assistant: Optional[str] = None
    # what this seat does in this discussion
    duty: Optional[str] = ""


class CreateForm(BaseModel):
    question: str
    mode: Optional[str] = "roundtable"
    seats: list[SeatForm] = []
    rounds: Optional[int] = None
    moderator: Optional[str] = None
    # 联网查资料 before the first round, unless the user turned it off
    research: bool = True
    local_inspect: bool = False
    files: list[str] = []
    # the conversation a discussion was started from (text, title, chat_id): background for every seat
    context: Optional[dict] = None
    # set once per question by the page and sent again when it retries: the same key is the same
    # discussion, never a second one
    client_key: Optional[str] = None
    # 自动匹配助手: seats without a choice of their own get an assistant matched to each question
    auto_match: bool = False
    # 主持人安排: no seats, mode or rounds from the page; the moderator chooses them for the question
    smart: bool = False
    # the user's Hermes 画像 and saved memories go to the table while their 记忆 switch is on; False: not this time
    memory: bool = True
    # 蒙眼挑 (各自回答 / 独立评审): who wrote which answer stays covered until the user picked one
    blind: bool = False


class AskForm(BaseModel):
    # The last ask shown to this client, so replaying an old draft cannot append twice.
    parent_ask_id: Optional[str] = None
    question: str
    rounds: Optional[int] = None
    files: list[str] = []


class StopForm(BaseModel):
    ask_id: str
    execution_id: str

    def require(self, ask):
        if not self.execution_id or (self.ask_id, self.execution_id) != (ask.get("id"), ask.get("executionId")):
            raise HTTPException(409, "讨论已变化，请查看最新状态后再操作")


class InterjectForm(StopForm):
    text: str
    # 举牌: the turn these words are about, and which card was raised
    turn_id: Optional[str] = None
    card: Optional[Literal["doubt", "source"]] = None


class ClarifyForm(StopForm):
    question: str
    option: int


class RetryForm(BaseModel):
    turn: str


class UndoAssistantForm(BaseModel):
    seat: str


_recent = RecentCreates(CHAT_KEY, META_KEY, LIVE)
# 蒙眼挑: question id → {"pick", "at"}, in the chat's meta (noting it moves nothing in the list)
PICKS_KEY = "discussion_picks"
# 先选边 (正反辩论): question id → {"before", "after", "by", "at"}, kept the same way
SIDES_KEY = "discussion_sides"


def _raise(exc: DiscussError):
    raise HTTPException(status_code=exc.status_code, detail=exc.detail)


async def _models(request: Request, user) -> tuple[dict, set]:
    from open_webui.utils.models import get_all_models

    if not getattr(request.state, "MODELS", None):
        await get_all_models(request, user=user)
    return (
        getattr(request.state, "MODELS", None) or {},
        getattr(request.state, "MODELS_AMBIGUOUS", set()) or set(),
    )


def web_search_on(request: Request) -> bool:
    """Whether the admin left web search on: a discussion asks for it by default."""
    return bool(getattr(getattr(request.app.state, "config", None), "ENABLE_WEB_SEARCH", True))


def _own(chat_id: str, user):
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    if chat is None or not isinstance((chat.chat or {}).get(CHAT_KEY), dict):
        raise HTTPException(status_code=404, detail="讨论不存在")
    return chat


def _setup_of(chat) -> dict:
    data = (chat.chat or {}).get(CHAT_KEY) or {}
    setup = {key: data.get(key) for key in ("mode", "rounds", "seats", "moderator")}
    setup["research"] = bool(data.get("research"))
    setup["localInspect"] = bool(data.get("localInspect"))
    setup["autoMatch"] = bool(data.get("autoMatch"))
    setup["smart"] = bool(data.get("smart"))
    setup["memory"] = data.get("memory") is not False
    setup["blind"] = bool(data.get("blind"))
    return setup


def _asks_of(chat) -> list[dict]:
    """The questions asked in this discussion, oldest first; the running one from memory."""
    data = (chat.chat or {}).get(CHAT_KEY) or {}
    messages = ((chat.chat or {}).get("history") or {}).get("messages") or {}
    live = LIVE.get(chat.id)
    asks = []
    for message_id in data.get("asks") or []:
        if live and live.ask.get("id") == message_id:
            asks.append(room.public_ask(live.ask))
            continue
        message = messages.get(message_id) or {}
        ask = message.get(MESSAGE_KEY)
        if isinstance(ask, dict):
            # Historical questions predate execution IDs. This only targets that stored snapshot;
            # starting any worker (including on the same question) replaces it with a fresh ID.
            asks.append(ask if ask.get("executionId") else {**ask, "executionId": f"stored:{message_id}"})
    return asks


def _settle_interrupted(chat) -> None:
    """A question still marked running with no live task was cut off by a restart."""
    if chat.id in LIVE:
        return
    for ask in _asks_of(chat):
        if ask.get("status") in room.RUNNING_STATUSES:
            ask["status"] = "interrupted"
            ask["endedAt"] = ask.get("endedAt") or room.now_ms()
            for turn in ask.get("turns") or []:
                if turn.get("status") in {"waiting", "streaming"}:
                    turn["status"] = "stopped"
            if (ask.get("conclusion") or {}).get("status") in {"waiting", "streaming"}:
                ask["conclusion"]["status"] = "stopped" if ask["conclusion"].get("content") else "waiting"
            if isinstance(ask.get("localInspect"), dict) and ask["localInspect"].get("status") == "running":
                ask["localInspect"]["status"] = "stopped"
            _persist_ask(chat.id, ask, _setup_of(chat))


def _detail(chat_id: str, user) -> dict:
    chat = _own(chat_id, user)
    _settle_interrupted(chat)
    chat = _own(chat_id, user)
    return {
        "id": chat.id,
        "title": chat.title,
        "folder_id": chat.folder_id,
        "report": (chat.meta or {}).get("dispatch_report"),
        "outcomes": (chat.meta or {}).get("discussion_outcomes") or {},
        "picks": (chat.meta or {}).get(PICKS_KEY) or {},
        "sides": (chat.meta or {}).get(SIDES_KEY) or {},
        "updated_at": chat.updated_at,
        "created_at": chat.created_at,
        "setup": _setup_of(chat),
        "asks": _asks_of(chat),
        "running": chat.id in LIVE,
    }


def _persist_ask(chat_id: str, ask: dict, setup: dict) -> None:
    terminal = ask.get("status") in room.TERMINAL_STATUSES
    update = {
        "content": room.stored_content(ask),
        "done": terminal,
        MESSAGE_KEY: room.public_ask(ask),
    }
    if terminal:
        update["completedAt"] = int((ask.get("endedAt") or room.now_ms()) / 1000)
    Chats.upsert_message_to_chat_by_id_and_message_id(chat_id, ask["id"], update)
    chat = Chats.get_chat_by_id(chat_id)
    if chat is not None:
        Chats.set_chat_meta_value_by_id(chat_id, META_KEY, room.summary_meta(setup, _asks_of(chat)))


def _stand_in(table: dict, models_map: dict, ambiguous: set, user) -> list[str]:
    """Seats whose model is gone go to the moderator's model (room.stand_in_gone); the default
    moderator steps in for a gone one."""
    from open_webui.utils import assistant_library as lib

    def lead() -> Optional[dict]:
        _, bases = lib.library(models_map, user)
        entry = default_lead(bases, lambda b: resolve_model_from_lookup(models_map, ambiguous, b["id"]))
        if entry is None:
            return None
        try:
            return room.neutral_moderator(room.resolve_seat_model(entry["id"], models_map, ambiguous, user), models_map, ambiguous, user)
        except DiscussError:
            return None

    try:
        return room.stand_in_gone(table, models_map, ambiguous, user, lead)
    except DiscussError as exc:
        _raise(exc)


def _swap_gone(chat, ask: dict, models_map: dict, ambiguous: set, user):
    """Before an ask runs again: gone models out of the ask and the table, the moderator's in,
    said in ``ask["swaps"]``. Returns the chat as stored now (the run reads its table)."""
    swaps = _stand_in(ask, models_map, ambiguous, user)
    if swaps:
        ask["swaps"] = [*(ask.get("swaps") or []), *swaps]
    setup = _setup_of(chat)
    if _stand_in(setup, models_map, ambiguous, user):
        payload = dict(chat.chat or {})
        payload[CHAT_KEY] = {**(payload.get(CHAT_KEY) or {}), "seats": setup["seats"], "moderator": setup["moderator"]}
        Chats.update_chat_by_id(chat.id, payload, update_title=False)
        chat = _own(chat.id, user)
    return chat


def _persist_setup(chat_id: str, setup: dict) -> None:
    """The table the moderator set (主持人安排) written to the chat: later questions sit at it."""
    chat = Chats.get_chat_by_id(chat_id)
    if chat is None:
        return
    payload = dict(chat.chat or {})
    data = dict(payload.get(CHAT_KEY) or {})
    data.update({key: setup[key] for key in ("mode", "rounds", "seats")})
    payload[CHAT_KEY] = data
    payload["models"] = [seat["model"] for seat in setup["seats"]]
    Chats.update_chat_by_id(chat_id, payload, update_title=False)


def _history(chat, before_ask_id: Optional[str] = None) -> list[dict]:
    out = []
    for ask in _asks_of(chat):
        if ask.get("id") == before_ask_id:
            break
        content = (ask.get("conclusion") or {}).get("content") or ""
        if content:
            out.append({"question": ask.get("question"), "conclusion": content})
    return out


def _load_files(file_ids: list[str], user) -> list[dict]:
    """The user's own uploaded files for a question: images by reference, documents with their text."""
    from open_webui.models.files import Files

    out = []
    for file_id in list(dict.fromkeys(str(f or "").strip() for f in file_ids or []))[: room.MAX_FILES + 1]:
        if not file_id:
            continue
        item = Files.get_file_by_id(file_id)
        if item is None or (item.user_id != user.id and getattr(user, "role", None) != "admin"):
            raise HTTPException(status_code=404, detail="附件不存在")
        meta = item.meta or {}
        content_type = str(meta.get("content_type") or "")
        is_image = content_type.startswith("image/")
        entry = {
            "id": item.id,
            "name": str(meta.get("name") or item.filename or "附件")[:200],
            "type": "image" if is_image else "file",
            "content_type": content_type,
            "size": meta.get("size"),
        }
        if not is_image:
            entry["text"] = str((item.data or {}).get("content") or "")[: room.FILE_TEXT_CHARS]
            if not entry["text"] and getattr(item, "path", None):
                entry["text"] = _read_raw_document(item)
        out.append(entry)
    if len(out) > room.MAX_FILES:
        raise HTTPException(status_code=400, detail=f"最多 {room.MAX_FILES} 个附件")
    return out


def _read_raw_document(item) -> str:
    """Hermes uploads use process=false: extract locally, without a vector index.

    Keep existing cached text when present. Unsupported or unreadable files retain
    the explicit content-unavailable notice in the model's attachment block.
    """
    from pathlib import Path

    from open_webui.retrieval.loaders.main import Loader
    from open_webui.storage.provider import Storage

    try:
        path = Storage.get_file(item.path)
        # Bound extra work when handing a raw upload to a text model.
        if Path(path).stat().st_size > 20 * 1024 * 1024:
            return ""
        docs = Loader(engine="").load(item.filename, (item.meta or {}).get("content_type") or "", path)
        parts, remaining = [], room.FILE_TEXT_CHARS
        for doc in docs:
            text = str(doc.page_content or "")[:remaining]
            parts.append(text)
            remaining -= len(text) + 2
            if remaining <= 0:
                break
        return "\n\n".join(parts)[:room.FILE_TEXT_CHARS]
    except Exception as exc:
        log.warning("dispatch: document %s could not be extracted (%s)", item.id, type(exc).__name__)
        return ""


def _ask_images(ask: dict, user) -> list[str]:
    """Data URLs of the question's images (what the providers accept)."""
    from open_webui.utils.chat_image_refs import build_chat_image_content_url, materialize_image_url_for_openai

    urls = []
    for item in ask.get("files") or []:
        if item.get("type") != "image":
            continue
        try:
            url = materialize_image_url_for_openai(
                build_chat_image_content_url(item["id"]),
                user_id=user.id,
                is_admin=getattr(user, "role", None) == "admin",
            )
            if isinstance(url, str) and url.startswith("data:"):
                urls.append(url)
        except Exception as exc:
            log.warning("discussion: image %s not readable: %s", item.get("id"), exc)
    return urls


def _message_files(files: list[dict]) -> list[dict]:
    """The same attachments as the chat view lists them on a user message."""
    out = []
    for item in files:
        if item.get("type") == "image":
            out.append({"type": "image", "id": item["id"], "name": item["name"], "url": f"/api/v1/files/{item['id']}/content"})
        else:
            out.append({"type": "file", "id": item["id"], "name": item["name"], "url": f"/api/v1/files/{item['id']}", "size": item.get("size")})
    return out


def _emitter(user, chat_id: str, message_id: str):
    return get_event_emitter(
        {"user_id": user.id, "chat_id": chat_id, "message_id": message_id, "session_id": None},
        update_db=False,
    )


async def _after_done(request: Request, user, chat_id: str, ask: dict) -> None:
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    if chat is None:
        return
    if ask.get("origin"):
        from open_webui.utils import mode_dispatch
        from open_webui.utils.mode_chats import schedule_origin_metadata

        # Delivery can start as soon as the text is ready. The origin's title
        # and folder still use the metadata generated for the child.
        mode_dispatch.report_back_later(request, "discuss", chat_id, ask)
        await _name(request, user, chat_id, chat, ask)
        schedule_origin_metadata(request, user, chat_id, ask)
        return

    title = await _name(request, user, chat_id, chat, ask)
    answer = room.conclusion_answer((ask.get("conclusion") or {}).get("content") or "")
    await _tell(request, user, chat_id, ask, title, answer)


async def _after_signoff(request: Request, chat_id: str, ask: dict, written: str, section: str) -> None:
    """The participants' objections came after the conclusion had gone back to its chat: under it."""
    if ask.get("origin"):
        from open_webui.utils import mode_dispatch

        mode_dispatch.amend_report_later("discuss", chat_id, ask, written, section)


async def _after_failed(request: Request, user, chat_id: str, ask: dict) -> None:
    """A discussion that ended with an error says so, wherever it was started: nobody else would."""
    if Chats.get_chat_by_id_and_user_id(chat_id, user.id) is None:
        return
    reason = room._clean_text(ask.get("error") or "", 200) or "原因未知"
    await _tell(request, user, chat_id, ask, f"讨论没做完：{room._clean_text(ask.get('question') or '', 60)}",
                f"{reason}。打开后可以从停下的地方继续。", failed=True)


async def _tell(request: Request, user, chat_id: str, ask: dict, title: str, text: str, *, failed: bool = False) -> None:
    """The app's toast for whoever is on another page, and the away push (设置里的通知) for whoever has
    left: as for a chat's reply, only when no tab of theirs is on screen."""
    try:
        await _emitter(user, chat_id, ask["id"])(
            {"type": "chat:completion", "data": {"done": True, "title": title, "content": text[:400], "discussion_room": True}}
        )
    except Exception:
        pass
    try:
        from open_webui.utils.hermes_agent import _webhook_summary
        from open_webui.utils.presence import schedule_away_webhook

        origin = (ask.get("origin") or {}).get("chatId")
        url = f"{request.app.state.config.WEBUI_URL}/{f'c/{origin}' if origin else f'discuss/{chat_id}'}"
        heading = title if failed else f"讨论好了：{title or room._clean_text(ask.get('question') or '', 60)}"
        summary = _webhook_summary(text)
        schedule_away_webhook(
            user_id=user.id, session_id=None, name=request.app.state.WEBUI_NAME, message=f"{heading} - {url}\n\n{summary}",
            event_data={"action": "chat", "message": summary, "title": heading, "url": url},
            log_tag="discussion", message_id=ask["id"],
        )
    except Exception as exc:
        log.warning("discussion %s: away push failed: %s", chat_id, exc)


async def _name(request: Request, user, chat_id: str, chat, ask: dict) -> str:
    """Automatic title and folder, on the same cadence as ordinary chats."""
    from open_webui.utils.mode_chats import auto_title_and_folder

    asks = _asks_of(chat)
    messages = []
    for item in asks:
        messages.append({"role": "user", "content": item.get("question") or ""})
        answer = room.conclusion_answer((item.get("conclusion") or {}).get("content") or "")
        if answer:
            messages.append({"role": "assistant", "content": answer})
    title, folder_id = await auto_title_and_folder(
        request,
        user,
        chat,
        messages=messages,
        model_id=(ask.get("moderator") or {}).get("model") or "",
        message_id=ask["id"],
        user_message_count=len(asks),
        label="discussion",
        folder=DISPATCHED_FROM_META_KEY not in (chat.meta or {}),
    )
    emit = _emitter(user, chat_id, ask["id"])
    try:
        await emit({"type": "discuss", "data": {"kind": "meta", "chatId": chat_id, "title": title, "folderId": folder_id}})
        await emit({"type": "chat:title", "data": title})
    except Exception:
        pass
    return title

def _artifact_parent(user, chat_id: str, ask: dict, key: str):
    """Match both the conclusion's execution and this particular background request."""
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    messages = (((chat.chat or {}).get("history") or {}).get("messages") or {}) if chat is not None else {}
    stored = (messages.get(ask["id"]) or {}).get(MESSAGE_KEY) or {}
    request_id = (ask.get(key) or {}).get("requestId")
    live = LIVE.get(chat_id)
    if (not request_id or stored.get("status") != "done" or stored.get("executionId") != ask.get("executionId")
            or (stored.get(key) or {}).get("requestId") != request_id or (live and live.ask.get("id") == ask["id"])):
        return None
    return chat, stored


async def _keep(user, chat_id: str, ask: dict, key: str, entry: dict) -> None:
    parent = _artifact_parent(user, chat_id, ask, key)
    if not parent:
        return
    chat, stored = parent
    entry = {**entry, "requestId": ask[key]["requestId"]}
    stored[key] = entry
    _persist_ask(chat_id, stored, _setup_of(chat))
    await _emitter(user, chat_id, ask["id"])(
        {"type": "discuss", "data": {"kind": "state", "chatId": chat_id, "askId": ask["id"], "ask": room.public_ask(stored)}}
    )
    # the reply in the chat view: its content (picture / card in it), and the card's state
    from open_webui.utils import message_card

    if _artifact_parent(user, chat_id, ask, key):
        await message_card.tell(user.id, chat_id, ask["id"], entry if key == "card" else None, room.stored_content(stored))


async def _illustrate(
    request: Request, user, chat_id: str, ask: dict, held: Optional[dict] = None, again: Optional[dict] = None
) -> None:
    """The finished conclusion's picture (utils/mode_illustrate.py): kept on the ask, in the
    chat's message and in the image studio gallery; the room is told as it moves."""
    from open_webui.utils.mode_illustrate import illustrate

    async def on_change(entry: dict) -> None:
        await _keep(user, chat_id, ask, "illustration", entry)

    await illustrate(
        request,
        user,
        chat_id=chat_id,
        message_id=ask["id"],
        text=(ask.get("conclusion") or {}).get("content") or "",
        model_id=(ask.get("conclusion") or {}).get("model") or (ask.get("moderator") or {}).get("model") or "",
        task="discussion_room_illustration",
        still_current=lambda: _artifact_parent(user, chat_id, ask, "illustration") is not None,
        on_change=on_change,
        held=held,
        again=again,
    )


async def _card(user, chat_id: str, ask: dict) -> None:
    """The finished conclusion's HTML card (utils/mode_card.py), kept like its picture. Designed
    from the conclusion with its sources listed, as it goes back into a chat."""
    from open_webui.utils import mode_card
    from open_webui.utils.mode_dispatch import sources_tail

    async def on_change(entry: dict) -> None:
        await _keep(user, chat_id, ask, "card", entry)

    text = ((ask.get("conclusion") or {}).get("content") or "").strip()
    await mode_card.make(text + sources_tail(room.research_sources(ask)) if text else "", on_change, allow_brief=True)


def _finished_ask(user, chat_id: str, ask_id: Optional[str]) -> tuple[Any, dict]:
    """The chat and a finished question of it (the last one unless *ask_id*), the one a picture
    or card is asked for."""
    chat = _own(chat_id, user)
    asks = _asks_of(chat)
    ask = next((a for a in asks if a.get("id") == ask_id), None) if ask_id else (asks[-1] if asks else None)
    if ask is None:
        raise HTTPException(status_code=404, detail="没有这个问题")
    live = LIVE.get(chat_id)
    if ask.get("status") != "done" or (live and live.ask.get("id") == ask.get("id")):
        raise HTTPException(status_code=409, detail="讨论有结论后才能生成")
    return chat, ask


def start_card(user, chat_id: str, ask_id: Optional[str] = None) -> dict:
    """「生成 HTML 卡片」 for a conclusion: designed in the background; the card as it stands."""
    from open_webui.utils import mode_card

    if not mode_card.enabled():
        raise HTTPException(status_code=403, detail="HTML 卡片已在服务端关闭")
    chat, ask = _finished_ask(user, chat_id, ask_id)
    if mode_card.busy(ask.get("card")):
        return ask["card"]
    ask["card"] = {"status": "designing", "startedAt": room.now_ms(), "requestId": room.new_id()}
    _persist_ask(chat_id, ask, _setup_of(chat))
    mode_card.later(_card(user, chat_id, ask))
    return ask["card"]


def start_picture(
    request: Request, user, chat_id: str, ask_id: Optional[str] = None, wish: Optional[str] = None
) -> dict:
    """「生成配图」 / 「重画」 for a conclusion: drawn in the background; the question as it stands."""
    from open_webui.utils import mode_illustrate

    chat, ask = _finished_ask(user, chat_id, ask_id)
    if not mode_illustrate.may_illustrate(request, user):
        raise HTTPException(status_code=403, detail="生图没有开启，或你没有生图权限")
    if not mode_illustrate.busy(ask.get("illustration")):
        # 运行中 shows the discussion while its picture is drawn
        held = mode_illustrate.hold(request, user, chat_id, {
            "kind": "discuss", "title": chat.title or ask.get("question"), "started_at": time.time()})
        again = mode_illustrate.redraw(ask.get("illustration"), wish)
        ask["illustration"] = {"status": "generating", "startedAt": room.now_ms(), "requestId": room.new_id(), **again}
        _persist_ask(chat_id, ask, _setup_of(chat))
        mode_illustrate.later(_illustrate(request, user, chat_id, ask, held, again))
    return room.public_ask(ask)


def _parse_queries(res: Any) -> Optional[list[str]]:
    """The queries in a query-writer response; ``[]`` when it says nothing needs looking up,
    None when there is no usable answer."""
    content = ""
    if isinstance(res, dict):
        choices = res.get("choices") or []
        if choices and isinstance(choices[0], dict):
            content = str((choices[0].get("message") or {}).get("content") or "")
    start, end = content.find("{"), content.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        queries = json.loads(content[start : end + 1]).get("queries")
    except Exception:
        return None
    if not isinstance(queries, list):
        return None
    # a leading dash would reach the search CLI as an option
    cleaned = [str(q or "").strip().lstrip("-").strip()[:200] for q in queries]
    return [q for q in cleaned if q]


SEARCH_QUERIES = 3
FOLLOWUP_QUERIES = 2
FOLLOWUP_NOTE_CHARS = 500
QUERY_TIMEOUT_SECONDS = 55
FOLLOWUP_QUERY_TIMEOUT_SECONDS = 40
QUERY_WRITE_TIMEOUT_SECONDS = 25
FOLLOWUP_WRITE_TIMEOUT_SECONDS = 20
FOLLOWUP_MIN_SECONDS = 20
FOLLOWUP_RESERVE_SECONDS = 10


async def _run_queries(
    request: Request,
    user,
    queries: list[str],
    *,
    timeout_seconds: Optional[float] = None,
) -> tuple[list[dict], list[str]]:
    """The pages the app's own web search finds for the queries (run together), and the errors of
    the ones that failed."""
    from open_webui.retrieval.web.search_plan import current_scope, search_scope
    from open_webui.routers.retrieval import SearchForm, process_web_search

    limit = QUERY_TIMEOUT_SECONDS if timeout_seconds is None else timeout_seconds

    async def _run_one(query: str):
        coro = process_web_search(request, SearchForm(query=query), user=user)
        if limit <= 0:
            return await coro
        try:
            return await asyncio.wait_for(coro, limit)
        except asyncio.TimeoutError as exc:
            log.warning("discussion search: query timed out after %gs: %s", limit, query)
            raise TimeoutError(f"搜索词超时（>{limit:g}s）: {query}") from exc

    # The searches end themselves a little before the timeout, so what they read by then is kept.
    question = current_scope()
    with search_scope(question.origin if question else "discuss", tier=question.tier if question else "research", seconds=limit - 1 if limit > 2 else None):
        results = await asyncio.gather(
            *(_run_one(query) for query in queries),
            return_exceptions=True,
        )
    docs, errors = [], []
    for result in results:
        if isinstance(result, asyncio.CancelledError):
            raise result
        if isinstance(result, BaseException):
            errors.append(str(getattr(result, "detail", None) or result))
            continue
        for doc in (result or {}).get("docs") or []:
            meta = doc.get("metadata") or {}
            docs.append(
                {
                    "url": meta.get("source") or meta.get("url") or "",
                    "title": meta.get("title") or "",
                    "content": doc.get("content") or "",
                }
            )
    return docs, errors


async def _followup_queries(request: Request, user, moderator: str, question: str, asked: list[str], docs: list[dict]) -> list[str]:
    """A second look: the queries for what the notes found so far still miss (none when they
    cover the question)."""
    from open_webui.routers.tasks import generate_followup_queries
    from open_webui.utils.mode_chats import relevant_excerpt, search_terms

    terms = search_terms(question, *asked)
    seen, notes = set(), []
    for doc in docs:
        url = doc.get("url") or ""
        if not url or url in seen:
            continue
        seen.add(url)
        notes.append(f"[{len(notes) + 1}] {doc.get('title') or url} — {url}\n{relevant_excerpt(doc.get('content') or '', terms, FOLLOWUP_NOTE_CHARS)}")
        if len(notes) >= 10:
            break
    res = await generate_followup_queries(
        request,
        {"model": moderator, "question": question, "asked": asked, "notes": "\n\n".join(notes) or "(nothing found)"},
        user,
    )
    known = {q.lower() for q in asked}
    return [q for q in (_parse_queries(res) or []) if q.lower() not in known][:FOLLOWUP_QUERIES]


async def _search(
    request: Request,
    user,
    moderator: str,
    question: str,
    history: list[dict],
    *,
    origin: str = "discuss",
    **options,
) -> dict:
    """See _search_in_rounds; ``origin`` names the caller in the search statistics, where both
    rounds count as one question."""
    from open_webui.retrieval.web.search_plan import QUICK, pick_tier, search_scope

    with search_scope(origin, tier="quick" if pick_tier(question) is QUICK else "research"):
        return await _search_in_rounds(request, user, moderator, question, history, **options)


async def _search_in_rounds(
    request: Request,
    user,
    moderator: str,
    question: str,
    history: list[dict],
    *,
    budget: Optional[float] = None,
    on_progress: Optional[Callable[[dict], Awaitable[None]]] = None,
    include_candidates: bool = False,
) -> dict:
    """One shared evidence pack for a question: up to three queries through the app's own web
    search, then a second look for what those pages miss (up to two more queries). One plain fact
    is looked up with one query, and that is all when its pages answer it. Pages the question
    links to are read first. When the query writer says nothing can be looked up,
    ``{"skipped": True}`` and no search."""
    from open_webui.retrieval.web.search_plan import QUICK, judge_results, links_in, pick_tier, with_links
    from open_webui.routers.tasks import generate_queries

    if not getattr(request.app.state.config, "ENABLE_WEB_SEARCH", True):
        raise ValueError("管理员关闭了联网搜索")
    loop = asyncio.get_running_loop()
    deadline = loop.time() + budget if budget is not None else None
    notes: list[str] = []

    def remaining() -> float:
        return deadline - loop.time() if deadline is not None else float("inf")

    async def _emit_progress(payload: dict) -> None:
        if on_progress is not None:
            try:
                # Progress delivery shares the search deadline.
                async with asyncio.timeout_at(deadline):
                    await on_progress(payload)
            except Exception:
                log.debug("discussion search: progress not delivered", exc_info=True)

    async def _emit_found(docs: list[dict]) -> None:
        if on_progress is not None:
            urls = {str(doc.get("url") or "").strip() for doc in docs}
            urls.discard("")
            payload: dict[str, Any] = {"found": len(urls)}
            if include_candidates and docs:
                seen_urls: set[str] = set()
                candidates: list[dict[str, str]] = []
                for doc in docs:
                    url = str(doc.get("url") or "").strip()
                    if not url or url in seen_urls:
                        continue
                    seen_urls.add(url)
                    candidates.append(
                        {
                            "url": url,
                            "title": str(doc.get("title") or "").strip()[:120],
                            "snippet": str(doc.get("content") or doc.get("snippet") or "").replace("\n", " ").strip()[:140],
                        }
                    )
                    if len(candidates) >= 12:
                        break
                if candidates:
                    payload["candidates"] = candidates
            await _emit_progress(payload)

    messages = []
    for item in history[-2:]:
        messages += [
            {"role": "user", "content": item.get("question") or ""},
            {"role": "assistant", "content": room.conclusion_answer(item.get("conclusion") or "")[:1500]},
        ]
    messages.append({"role": "user", "content": question})
    queries: Optional[list[str]] = None
    time_left = remaining()
    if time_left <= 0:
        raise ValueError("联网搜索超时，未能开始搜索")
    try:
        write = generate_queries(
            request,
            {"model": moderator, "messages": messages, "prompt": question, "type": "web_search"},
            user,
        )
        result = await write if deadline is None else await asyncio.wait_for(write, min(QUERY_WRITE_TIMEOUT_SECONDS, time_left))
        queries = _parse_queries(result)
    except Exception as exc:
        log.info("discussion search: query generation failed: %s", exc)
        if deadline is not None and isinstance(exc, asyncio.TimeoutError):
            notes.append("生成搜索词超时，已按原问题搜索")
    links = links_in(question)
    if queries == [] and not links:
        return {"queries": [], "docs": [], "skipped": True}
    if queries is None:
        queries = [question[:200]]
    queries = with_links(question, queries[:SEARCH_QUERIES])
    docs: list[dict] = []
    errors: list[str] = []
    waiting = queries
    if pick_tier(question) is QUICK and len(queries) > len(links) + 1:
        first, waiting = queries[: len(links) + 1], queries[len(links) + 1 :]
        await _emit_progress({"queries": first})
        docs, errors = await _run_queries(request, user, first, timeout_seconds=min(QUERY_TIMEOUT_SECONDS, max(1.0, remaining())))
        await _emit_found(docs)
        pages = [{"content": doc["content"], "metadata": {"source": doc["url"]}} for doc in docs]
        if not judge_results(question, [{"docs": pages}]).is_weak(QUICK):
            return {"queries": first, "docs": docs}
    await _emit_progress({"queries": list(queries)})
    time_left = remaining()
    if time_left <= 0:
        errors.append("联网搜索超时，未能开始搜索")
    else:
        more_docs, more_errors = await _run_queries(
            request, user, waiting, timeout_seconds=min(QUERY_TIMEOUT_SECONDS, time_left)
        )
        docs += more_docs
        errors += more_errors
    await _emit_found(docs)

    more: list[str] = []
    time_left = remaining()
    skip_followup = "时间不够，跳过二次补查"
    if time_left < FOLLOWUP_MIN_SECONDS:
        notes.append(skip_followup)
    else:
        try:
            write_followup = _followup_queries(request, user, moderator, question, queries, docs)
            if deadline is None:
                more = await write_followup
            else:
                write_limit = min(FOLLOWUP_WRITE_TIMEOUT_SECONDS, max(1.0, time_left - FOLLOWUP_RESERVE_SECONDS))
                more = await asyncio.wait_for(write_followup, write_limit)
        except Exception as exc:
            log.info("discussion search: follow-up queries failed: %s", exc)
            if deadline is not None and isinstance(exc, asyncio.TimeoutError):
                notes.append("二次补查超时，已用首轮查到的资料")
    if more:
        if remaining() > 1.0:
            await _emit_progress({"queries": queries + more})
        time_left = remaining()
        if time_left <= 1.0:
            notes.append(skip_followup)
        else:
            extra_docs, extra_errors = await _run_queries(
                request, user, more, timeout_seconds=min(FOLLOWUP_QUERY_TIMEOUT_SECONDS, time_left)
            )
            docs += extra_docs
            errors += extra_errors
            queries = queries + more
            await _emit_found(docs)

    if not docs and errors:
        raise ValueError(errors[0][:200])
    evidence = {"queries": queries, "docs": docs}
    if deadline is not None and docs:
        timeouts = sum("超时" in error for error in errors)
        failures = len(errors) - timeouts
        if timeouts:
            notes.append(f"{timeouts} 个搜索词超时，已用查到的资料")
        if failures:
            notes.append(f"{failures} 个搜索词失败，已用查到的资料")
        if notes:
            evidence["note"] = "；".join(dict.fromkeys(notes))[:120]
    return evidence


async def _lookup(request: Request, user, queries: list[str]) -> dict:
    """The seats' own follow-up searches (补查) between rounds."""
    docs, errors = await _run_queries(request, user, queries)
    if not docs and errors:
        raise ValueError(errors[0][:200])
    return {"queries": queries, "docs": docs}


# 辅助决策模型 on the moderator's table: advice, so it does not hold the start up for long
PLAN_ADVICE_SECONDS = 30

# How each format staffs its seats (the shared library's rules apply on top).
MODE_MATCH_RULES = {
    "roundtable": "Roundtable: give the seats complementary specialists (different angles on the question); avoid two seats with the same assistant unless the question needs it.",
    "brainstorm": "Brainstorm: give the seats complementary specialists from different fields, so the ideas differ.",
    "debate": "Debate: the specialist brings expertise in the question's field; the side (正方 / 反方) in a unit's role is this debate's stance and never goes into an assistant. A unit whose role is 评审 (or a judge) gets a neutral reviewer / judge specialist and no side.",
    "review": "Review: staff the seats by review duty (the proposal itself, its risks, how to verify it, ...).",
    "compare": "Compare: give EVERY unit the same assistant (the best one for the question): the comparison is between the models.",
}


def _unit_of(seat: dict, last_choice: Optional[dict], advice: Optional[str] = None) -> dict:
    unit = {"key": seat["id"], "model": seat["name"]}
    if advice:
        unit["advice"] = advice
    if seat.get("role"):
        unit["role"] = seat["role"]
    if seat.get("duty"):
        unit["duty"] = seat["duty"]
    if last_choice and last_choice.get("name"):
        unit["last_time"] = last_choice["name"]
    return unit


def _picked(ref: str, assistants: list[dict]) -> Optional[dict]:
    """A seat's own choice as a decision (no dispatcher, nothing written)."""
    from open_webui.utils import assistant_library as lib

    target = next((a for a in assistants if a["ref"] == ref), None)
    if target is not None:
        return {"action": "use", "target": target, "template": None, "spec": {}, "reason": "你指定的助手", "change": "", "note": ""}
    template = lib.builtin_by_ref(ref) if ref.startswith("builtin:") else None
    if template is not None:
        return {"action": "template", "target": None, "template": template, "spec": {"base": ""}, "reason": "你指定的模板", "change": "", "note": ""}
    return None


def _default_base(moderator: str, bases: list[dict]) -> str:
    return moderator if any(b["id"] == moderator for b in bases) else (bases[0]["id"] if bases else "")


def _may_write(request: Request, user) -> bool:
    return user.role == "admin" or has_permission(user.id, "workspace.models", request.app.state.config.USER_PERMISSIONS)


async def _match(request: Request, user, chat_id: str, ask: dict, call_model, staff: Optional[dict] = None) -> dict:
    """Each seat's assistant for this question: picked ones as they are, the automatic ones from
    one dispatcher call for all of them (writes to the library once, by the shared rules). ``staff``
    (seat id → pick): the moderator chose them in the reply that set the table (_plan), so there is
    nothing left to ask; the picks pass the same checks."""
    from open_webui.utils import assistant_library as lib
    from open_webui.utils.models import get_all_models

    await get_all_models(request, user=user)
    models_map = getattr(request.state, "MODELS", None) or {}
    assistants, bases = lib.library(models_map, user)
    may_write = _may_write(request, user)
    seats = ask.get("seats") or []
    mode = ask.get("mode") or "roundtable"
    decisions: dict[str, dict] = {}
    notes: dict[str, str] = {}
    auto = []
    for seat in seats:
        if seat.get("assist") == "pick":
            decision = _picked(str(seat.get("assistant") or ""), assistants)
            if decision is None:
                notes[seat["id"]] = "指定的助手已不可用，用通用角色"
            else:
                decisions[seat["id"]] = decision
        elif seat.get("assist") == "auto":
            auto.append(seat)

    error = None
    trace = None
    duties: dict[str, str] = {}
    if auto and staff:
        picks = {"units": [{**staff[seat["id"]], "key": seat["id"]} for seat in auto if staff.get(seat["id"])]}
        decided = lib.normalize_decisions(
            picks, [_unit_of(seat, None) for seat in auto], assistants, [], bases, allow_generic=True, may_write=may_write,
            default_base=_default_base((ask.get("moderator") or {}).get("model") or auto[0]["model"], bases),
        )
        if decided:  # (none usable: the dispatcher is asked after all)
            decisions.update(decided)
            notes.update({seat["id"]: "没匹配到合适的助手，用通用角色" for seat in auto if seat["id"] not in decided})
            auto = []
    if auto:
        previous = _last_choices(chat_id, user, ask["id"])
        question = ask.get("question") or ""
        context = (ask.get("context") or {}).get("text") or ""
        roles = " ".join(f"{s.get('role') or ''} {s.get('duty') or ''}" for s in auto)
        short_assistants, templates = lib.shortlist(f"{question}\n{roles}\n{context[:500]}", assistants, favorites=lib.favorites_of(user))
        moderator = (ask.get("moderator") or {}).get("model") or auto[0]["model"]
        options = {"default_base": _default_base(moderator, bases), "may_write": may_write}
        from open_webui.utils import decision_model as dm

        async def advise(decider):
            # 辅助决策模型 (another model than the moderator): a suggestion for each automatic seat,
            # which the moderator weighs when it staffs them below
            last = {sid: (c or {}).get("name") for sid, c in previous.items()}
            state, questions, keys = room.match_decision_request(ask=ask, seats=auto, assistants=short_assistants, templates=templates, last=last)
            answers, _ = await decider.judge(state, questions)
            names = {entry["ref"]: entry["name"] for entry in [*short_assistants, *templates]}
            advice = room.match_advice(answers, keys, auto, names)
            return advice, {**advice, "advice": True}

        advice, trace = await dm.decide(request, user, "discuss", advise, lead=moderator)
        units = [_unit_of(seat, previous.get(seat["id"]), (advice or {}).get(seat["id"])) for seat in auto]
    if auto:
        messages = lib.dispatch_messages(
            units,
            short_assistants,
            templates,
            bases,
            lang_hint="Chinese" if room.detect_lang(question) == "zh" else "the question's language",
            task=f"讨论台 discussion ({room.MODES.get(mode, {}).get('label', mode)}) on the question below: staff each seat (unit) with an assistant. The seat keeps its model; the assistant gives it a specialist profile.\nQuestion: {question}",
            allow_generic=True,
            rules=[
                MODE_MATCH_RULES.get(mode, ""),
                'For each unit also give "duty": one short sentence in the user\'s language, what this seat should cover in this discussion (keep the unit\'s own duty if it has one).',
                "A unit with \"last_time\" had that assistant for the previous question of this discussion: keep it if it still fits.",
                "A unit with \"advice\" carries another model's suggestion (an assistant's name, \"generic\" or \"new\"): weigh it; you decide.",
            ],
            background=context,
            **options,
        )
        try:
            text = ""
            async for kind, part in room.iterate_completion(await call_model(moderator, messages)):
                if kind == "content":
                    text += part
            raw = lib.parse_json_object(text)
            decisions.update(lib.normalize_decisions(raw, units, assistants, templates, bases, allow_generic=True, **options))
            for item in raw.get("units") or []:
                if isinstance(item, dict) and item.get("key") and item.get("duty"):
                    duties[str(item["key"])] = str(item["duty"])
            for seat in auto:
                if seat["id"] not in decisions:
                    notes[seat["id"]] = "没匹配到合适的助手，用通用角色"
        except Exception as exc:
            log.info("discussion %s: dispatcher failed: %s", chat_id, exc)
            error = f"匹配助手失败（{room._user_error(exc, 120)}），自动席位用通用角色"

    automatic = [seat["id"] for seat in seats if seat.get("assist") == "auto"]
    first = next((decisions[key] for key in automatic if decisions.get(key)), None)
    if mode == "compare" and first:
        # one assistant for every automatic seat: the comparison is between the models
        decisions.update({key: first for key in automatic})
    choices = lib.carry_out(
        user, decisions, source="discuss", run_ref=f"discuss:{chat_id}:{ask['id']}", question=ask.get("question") or "", may_write=may_write
    )
    for seat_id, note in notes.items():
        choices.setdefault(seat_id, {"action": "generic", "saved": False, "note": note})
    return {"choices": choices, "duties": duties, "error": error, "decider": trace}


async def _plan(request: Request, user, ask: dict, call_model, history: list[dict]) -> dict:
    """主持人安排: the moderator reads the question and sets the table (format, rounds, seats with
    role and duty) from the text models the user may use, and gives each seat its assistant in the
    same reply (``staff``: seat id → pick, for _match). A failed or unusable answer gives the
    default table (three models of different families, roundtable, two rounds) and says so."""
    from open_webui.utils import assistant_library as lib

    models_map, ambiguous = await _models(request, user)
    assistants, bases = lib.library(models_map, user)
    # the moderator picks by a short id (the model's name, numbered when two share it): long
    # selection ids get copied wrong
    pool = []
    for base in bases:
        try:
            seat = room.resolve_seat_model(base["id"], models_map, ambiguous, user)
        except DiscussError:
            continue
        short = seat["name"]
        taken = {entry["id"] for entry in pool}
        n = 2
        while short in taken:
            short, n = f"{seat['name']} #{n}", n + 1
        model = resolve_model_from_lookup(models_map, ambiguous, base["id"]) or {}
        pool.append({"id": short, "name": seat["name"], "vision": seat["vision"], "ref": seat["model"],
                     "profile": planning_profile(model)})
        if len(pool) >= room.PLAN_POOL_MAX:
            break
    moderator = ask["moderator"]["model"]
    # the moderator judges the discussion, so it does not take a seat in it (unless too few others)
    others = [entry for entry in pool if entry["ref"] != moderator]
    if len(others) >= room.MIN_SEATS:
        pool = others
    from open_webui.utils import decision_model as dm

    async def advise(decider):
        # 辅助决策模型 (another model than the moderator): its opinion goes into the moderator's prompt
        state, questions, keys = room.plan_advice_request(ask=ask, pool=pool)
        answers, reason = await decider.judge(state, questions)
        advice = room.plan_advice(answers, keys, reason)
        return advice, {"mode": advice["mode"], "rounds": advice["rounds"], "seats": advice["seats"], "advice": True}

    advice, trace = await dm.decide(request, user, "discuss", advise, models_map=models_map, ambiguous=ambiguous, lead=moderator,
                                    timeout=PLAN_ADVICE_SECONDS)
    context = (ask.get("context") or {}).get("text") or ""
    shown, templates = lib.shortlist(f"{ask.get('question') or ''}\n{context[:500]}", assistants, favorites=lib.favorites_of(user))
    staffing = lib.staffing_brief(
        shown, templates, bases, default_base=_default_base(moderator, bases), may_write=_may_write(request, user),
        rules=MODE_MATCH_RULES.values(),
    )
    error = None
    try:
        messages = room.build_plan_messages(
            ask=ask, pool=pool, history=history, advice=room.advice_block(advice, (trace or {}).get("name") or ""), staffing=staffing
        )

        async def answer() -> str:
            text = ""
            async for kind, part in room.iterate_completion(await call_model(moderator, messages)):
                if kind == "content":
                    text += part
            return text

        draft = room.plan_from(lib.parse_json_object(await asyncio.wait_for(answer(), room.PLAN_TIMEOUT_SECONDS)), pool)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        reason = "超时" if isinstance(exc, asyncio.TimeoutError) else room._user_error(exc, 120)
        log.info("discussion %s: planning failed: %s", ask.get("id"), reason)
        error = f"主持人没能安排（{reason}），用默认阵容"
        draft = {
            "mode": "roundtable",
            "rounds": 2,
            "seats": [{"model": entry["ref"]} for entry in _diverse(pool, 3)],
            "reason": "不同家族的模型圆桌讨论两轮",
        }

    setup = room.normalize_setup(
        {"mode": draft["mode"], "rounds": draft["rounds"], "seats": draft["seats"], "moderator": moderator, "smart": True},
        models_map,
        ambiguous,
        user,
    )
    staff = {seat["id"]: item["staff"] for seat, item in zip(setup["seats"], draft["seats"]) if item.get("staff")}
    return {"setup": setup, "reason": draft["reason"], "error": error, "decider": trace, "staff": staff}


def _last_choices(chat_id: str, user, current_ask_id: str) -> dict:
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    if chat is None:
        return {}
    asks = [a for a in _asks_of(chat) if a.get("id") != current_ask_id]
    if not asks:
        return {}
    return {seat["id"]: room.seat_choice(asks[-1], seat["id"]) for seat in asks[-1].get("seats") or [] if room.seat_choice(asks[-1], seat["id"])}


def _start(
    request: Request,
    user,
    chat,
    ask: dict,
    *,
    history: list[dict],
    conclude_only=False,
    from_round=1,
    retry_turn: Optional[str] = None,
    resume: bool = False,
    adapt_rounds: bool = True,
):
    setup = _setup_of(chat)
    chat_id = chat.id

    async def call_model(model_id: str, messages: list[dict], browse: bool = False):
        from open_webui.utils.chat import generate_chat_completion

        payload = {
            "model": model_id,
            "messages": messages,
            "stream": True,
            "metadata": {"chat_id": chat_id, "message_id": ask["id"], "task": "discussion_room"},
        }
        if browse:
            # offered, not forced: the seat searches when the notes miss something
            payload["native_web_search"] = True
        return await generate_chat_completion(request, payload, user)

    async def after_done(done_ask: dict):
        await _after_done(request, user, chat_id, done_ask)

    async def after_signoff(checked_ask: dict, written: str, section: str):
        await _after_signoff(request, chat_id, checked_ask, written, section)

    async def after_failed(failed_ask: dict):
        await _after_failed(request, user, chat_id, failed_ask)

    async def search(question: str, past: list[dict], on_progress=None):
        return await _search(
            request, user, ask["moderator"]["model"], question, past,
            budget=room.RESEARCH_BUDGET_SECONDS, on_progress=on_progress,
        )

    async def inspect(question: str, past: list[dict]):
        parts = []
        bg = (ask.get("context") or {}).get("text") or ""
        if bg:
            parts.append(bg[:1200])
        for item in past[-2:]:
            q_prev = item.get("question") or ""
            if q_prev:
                parts.append(f"Earlier question: {q_prev[:300]}")
        return await inspect_host(request, user, question, context="\n\n".join(parts), mode="discuss")

    staff: dict = {}  # the assistants the moderator picked with the table; only this run knows them

    async def match(current: dict) -> dict:
        return await _match(request, user, chat_id, current, call_model, staff)

    async def lookup(queries: list[str]) -> dict:
        return await _lookup(request, user, queries)

    async def plan(current: dict) -> dict:
        planned = await _plan(request, user, current, call_model, history)
        staff.update(planned.pop("staff", None) or {})
        return planned

    async def recall(question: str) -> list[dict]:
        from open_webui.utils.memory_index import memories_for_run

        if setup.get("memory") is False:
            return []
        return await memories_for_run(request, user, question)

    async def browsers(current: dict) -> set:
        from open_webui.utils.mode_chats import native_search_models

        return await native_search_models(request, user, [seat["model"] for seat in current.get("seats") or []])

    live = room.LiveDiscussion(
        chat_id=chat_id,
        user_id=user.id,
        setup=setup,
        ask=ask,
        history=history,
        emit=_emitter(user, chat_id, ask["id"]),
        call_model=call_model,
        persist=lambda current: _persist_ask(chat_id, current, setup),
        after_done=after_done,
        after_failed=after_failed,
        after_signoff=after_signoff,
        conclude_only=conclude_only,
        from_round=from_round,
        search=search,
        inspect=inspect,
        retry_turn=retry_turn,
        resume=resume,
        adapt_rounds=adapt_rounds,
        images=_ask_images(ask, user) if ask.get("files") else [],
        match=match,
        lookup=lookup,
        recall=recall,
        browsers=browsers,
        plan=plan,
        persist_setup=lambda planned: _persist_setup(chat_id, planned),
    )
    room.start_live(live)
    return live


def _check_capacity(user):
    if room.running_for_user(user.id) >= room.MAX_RUNNING_PER_USER:
        raise HTTPException(status_code=429, detail=f"已有 {room.MAX_RUNNING_PER_USER} 个讨论在进行，等它们结束再开")


def _user_message(
    message_id: str, question: str, parent_id: Optional[str], child_id: str, model: str, files: Optional[list[dict]] = None
) -> dict:
    message = {
        "id": message_id,
        "parentId": parent_id,
        "childrenIds": [child_id],
        "role": "user",
        "content": question,
        "timestamp": int(time.time()),
        "models": [model],
    }
    if files:
        message["files"] = _message_files(files)
    return message


def _assistant_message(message_id: str, parent_id: str, ask: dict) -> dict:
    return {
        "id": message_id,
        "parentId": parent_id,
        "childrenIds": [],
        "role": "assistant",
        "content": "",
        "model": ask["moderator"]["model"],
        "modelName": "讨论台",
        "modelIdx": 0,
        "timestamp": int(time.time()),
        "done": False,
        MESSAGE_KEY: room.public_ask(ask),
    }


############################
# Routes
############################


PAGE_SIZE = 30
PAGE_MAX = 100


def _summary(row: dict) -> dict:
    summary = dict(row["meta"].get(META_KEY) or {})
    if row["id"] in LIVE:
        live = LIVE[row["id"]]
        summary["status"] = live.ask.get("status")
        summary["round"] = live.ask.get("round")
    elif summary.get("status") in room.RUNNING_STATUSES:
        # marked running with no live task: a restart cut it off (the room settles it on open)
        summary["status"] = "interrupted"
    blind = summary.pop("blind", None)
    if blind and blind not in (row["meta"].get(PICKS_KEY) or {}):
        summary["covered"] = True  # 蒙眼挑: nobody picked yet
    return {
        "id": row["id"],
        "title": row["title"],
        "updated_at": row["updated_at"],
        "created_at": row["created_at"],
        "folder_id": row["folder_id"],
        "archived": row["archived"],
        "running": row["id"] in LIVE,
        **summary,
    }


@router.get("/")
async def list_discussions(
    user=Depends(get_verified_user),
    archived: bool = False,
    limit: int = PAGE_SIZE,
    before: Optional[str] = None,
    q: Optional[str] = None,
    status: Optional[str] = None,
    count: bool = True,
):
    """A page of the user's discussions, newest first: ``{items, next, total, live}`` (the same
    paging as the 精答 list: ``before`` = the ``next`` of the page before, ``q`` searches, ``status``
    ``live`` — from memory, what the sidebar badge reads — or ``ended``)."""
    from open_webui.routers.answers import cursor_of, parse_cursor

    limit = max(1, min(int(limit), PAGE_MAX))
    mine = [chat_id for chat_id, live in LIVE.items() if live.user_id == user.id]
    if status == "live":
        rows, more = Chats.page_chats_with_meta_key(
            user.id, META_KEY, limit=PAGE_MAX, query=q, include_archived=archived, ids=mine
        ) if mine else ([], False)
    else:
        rows, more = Chats.page_chats_with_meta_key(
            user.id,
            META_KEY,
            limit=limit,
            before=parse_cursor(before),
            query=q,
            include_archived=archived,
            exclude_ids=set(mine) if status == "ended" else None,
        )
    total = None
    if not before and count:
        total = len(rows) if status == "live" else Chats.count_chats_with_meta_key(
            user.id, META_KEY, query=q, include_archived=archived
        ) - (len(mine) if status == "ended" else 0)
    return {
        "items": [_summary(row) for row in rows],
        "next": cursor_of(rows[-1]) if more and rows and status != "live" else None,
        "total": max(0, total) if total is not None else None,
        "live": len(mine),
    }


@router.get("/look-back")
async def look_back(user=Depends(get_verified_user)):
    """「后来怎么样」: one choice settled here some weeks ago that has no outcome yet, or null."""
    import time

    from open_webui.utils import discussion_outcomes as outcomes

    now = int(time.time())
    rows, _more = Chats.page_chats_with_meta_key(user.id, META_KEY, limit=outcomes.LOOK, before=(now - outcomes.AFTER, ""))
    for row in rows:
        summary = row["meta"].get(META_KEY)
        if not outcomes.due(row["meta"], row["updated_at"], summary, now):
            continue
        asks = _asks_of(_own(row["id"], user))
        if asks:
            return {"item": {"id": row["id"], "ask_id": asks[-1]["id"], "title": row["title"], "question": summary["question"],
                             "preview": summary["preview"], "updated_at": row["updated_at"]}}
    return {"item": None}


def _open(
    request: Request,
    user,
    *,
    question: str,
    notes: list[dict],
    setup: dict,
    files: list[dict],
    context: Optional[dict] = None,
    origin: Optional[dict] = None,
    critique: Optional[dict] = None,
    on_created=None,
):
    """The discussion's chat (the question and the reply the room writes into), written and started."""
    user_message_id, assistant_message_id = room.new_id(), room.new_id()
    ask = room.new_ask(
        question=question,
        setup=setup,
        user_message_id=user_message_id,
        message_id=assistant_message_id,
        files=files,
        context=context,
        origin=origin,
        notes=notes,
        critique=critique,
    )
    messages = {
        user_message_id: _user_message(user_message_id, question, None, assistant_message_id, ask["moderator"]["model"], files),
        assistant_message_id: _assistant_message(assistant_message_id, user_message_id, ask),
    }
    payload = {
        "title": DEFAULT_TITLE,
        # 主持人安排: the moderator until it has set the table
        "models": [seat["model"] for seat in setup["seats"]] or [setup["moderator"]["model"]],
        "params": {},
        "history": {"messages": messages, "currentId": assistant_message_id},
        "tags": [],
        "timestamp": room.now_ms(),
        CHAT_KEY: {"v": 1, **setup, "asks": [assistant_message_id]},
    }
    # sent from a chat: that chat stands for it in the history (utils/mode_dispatch.py)
    meta = {DISPATCHED_FROM_META_KEY: origin["chatId"]} if origin and origin.get("chatId") else None
    chat = Chats.insert_new_chat(
        user.id, ChatForm(chat=payload, title_auto_generated=True), meta=meta
    )
    if chat is None:
        raise HTTPException(status_code=500, detail="创建讨论失败")
    if on_created:
        on_created(chat.id)
    # write both messages through the normal path too (it also fills the message table)
    for message_id in (user_message_id, assistant_message_id):
        Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, message_id, messages[message_id])
    Chats.set_chat_meta_value_by_id(chat.id, META_KEY, room.summary_meta(setup, [ask]))
    _start(request, user, chat, ask, history=[])
    return chat


def _family(base: dict) -> str:
    # by the requested name (or the card), so a table set without the user gets different voices
    return family_of(f"{base.get('name') or ''} {base.get('id') or ''}", (base.get("profile") or {}).get("family") or "")


def _diverse(bases: list[dict], count: int) -> list[dict]:
    """``count`` models, one per family first."""
    picked: list[dict] = []
    families: set[str] = set()
    for base in bases:
        if _family(base) not in families:
            families.add(_family(base))
            picked.append(base)
    picked += [b for b in bases if b not in picked]
    return picked[:count]


def dispatch_setup(user, models_map: dict, ambiguous: set, *, research: bool = True) -> dict:
    """The table for a discussion started from a chat (派发方式「讨论」), where nobody picks seats:
    the moderator sets it for this question (主持人安排) — the format, the rounds and who sits there
    are never carried over from another question. Who presides is: the moderator of the user's
    latest discussion while that model is still there, else the usual lead."""
    from open_webui.utils import assistant_library as lib

    def table(moderator: Optional[str]) -> dict:
        return room.normalize_setup({"smart": True, "moderator": moderator, "research": research}, models_map, ambiguous, user)

    for row in Chats.get_chats_with_meta_key_by_user_id(user.id, META_KEY, limit=5):
        chat = Chats.get_chat_by_id_and_user_id(row["id"], user.id)
        if chat is None or ((chat.meta or {}).get(META_KEY) or {}).get("mode") == room.CRITIQUE:
            continue  # 挑毛病 has its own moderator, nobody chose it
        moderator = (((chat.chat or {}).get(CHAT_KEY) or {}).get("moderator") or {}).get("model")
        try:
            if moderator:
                return table(moderator)
        except DiscussError:
            pass  # that model is gone
        break
    _, bases = lib.library(models_map, user)
    if len(bases) < room.MIN_SEATS:
        raise HTTPException(status_code=400, detail=f"能参加讨论的文本模型不到 {room.MIN_SEATS} 个")
    try:
        return table(default_lead(bases, lambda b: resolve_model_from_lookup(models_map, ambiguous, b["id"]))["id"])
    except DiscussError as exc:
        _raise(exc)


async def open_for_chat(
    request: Request,
    user,
    *,
    question: str,
    context: Optional[dict],
    origin: dict,
    files: Optional[list[str]] = None,
    local_inspect: Optional[bool] = None,
) -> str:
    """派发方式「讨论」 (utils/mode_dispatch.py): a chat's message as a new discussion whose
    table its moderator sets (dispatch_setup), the conversation before it as background, the message's
    files on the table; the conclusion goes back to ``origin`` when it is written (``origin`` None: a
    discussion of its own, read back by routers/remote.py). Returns the discussion's chat id; raises
    HTTPException as the route does."""
    question = room._clean_text(question, room.QUESTION_MAX_CHARS)
    if not question:
        raise HTTPException(status_code=400, detail="先写下要讨论的问题")
    _check_capacity(user)
    models_map, ambiguous = await _models(request, user)
    setup = dispatch_setup(user, models_map, ambiguous, research=web_search_on(request))
    if local_inspect is not None:
        setup = {**setup, "localInspect": bool(local_inspect) and may_inspect(user)}
    loaded = []
    for file_id in (files or [])[: room.MAX_FILES]:
        try:
            loaded += await asyncio.to_thread(_load_files, [file_id], user)
        except HTTPException:
            continue  # a file that is gone: the discussion goes ahead without it
    notes = await asyncio.to_thread(notes_for, user, question)
    _check_capacity(user)
    chat = _open(
        request, user, question=question, notes=notes, setup=setup, files=loaded, context=room.clean_context(context), origin=origin
    )
    if not origin:
        told_where_asked(chat)
    return chat.id


def told_where_asked(chat) -> None:
    """Asked from Telegram / QQ (routers/remote.py): the plugin tells the result there, no push beside it."""
    from open_webui.utils.presence import answered_elsewhere

    answered_elsewhere((((chat.chat or {}).get(CHAT_KEY) or {}).get("asks") or [None])[-1])


@router.post("/")
async def create_discussion(request: Request, form: CreateForm, user=Depends(get_verified_user)):
    question = room._clean_text(form.question, room.QUESTION_MAX_CHARS)
    if not question:
        raise HTTPException(status_code=400, detail="先写下要讨论的问题")
    context = room.clean_context(form.context)
    key, submitted = submission(form, question, context)
    existing = _recent.find(user.id, key, submitted)
    if existing:
        return {**_detail(existing, user), "deduplicated": True}
    models_map, ambiguous = await _models(request, user)
    try:
        setup = room.normalize_setup(
            {
                "mode": form.mode,
                "seats": [seat.model_dump() for seat in form.seats],
                "rounds": form.rounds,
                "moderator": form.moderator,
                "research": form.research and web_search_on(request),
                "localInspect": form.local_inspect,
                "autoMatch": form.auto_match,
                "smart": form.smart,
                "memory": form.memory,
                "blind": form.blind,
            },
            models_map,
            ambiguous,
            user,
        )
    except DiscussError as exc:
        _raise(exc)

    files = await asyncio.to_thread(_load_files, form.files, user)
    notes = await asyncio.to_thread(notes_for, user, question)
    # checked again after the awaits above (no await from here to the insert): two requests that
    # arrived together cannot both get past it
    effective = digest([question, setup, files, context])
    existing = _recent.find(user.id, key, submitted, effective)
    if existing:
        return {**_detail(existing, user), "deduplicated": True}
    _check_capacity(user)
    chat = _open(
        request, user, question=question, notes=notes, setup=setup, files=files, context=context,
        on_created=_recent.on_create(user.id, key, submitted, effective),
    )
    return _detail(chat.id, user)


class CritiqueForm(BaseModel):
    """「挑毛病」 of one finished reply of the user's chat."""

    chat_id: str = Field(max_length=120)
    message_id: str = Field(max_length=120)
    # the tab that asked: its away push follows it, as for a dispatched message
    session_id: Optional[str] = Field(default=None, max_length=120)


def critique_setup(user, models_map: dict, ambiguous: set, written_by: str, writer_id: str = "") -> dict:
    """Two reviewers of other families than the model that wrote it, and the usual moderator."""
    from open_webui.utils import critique as rules

    usable = rules.usable(models_map, ambiguous, user)
    if len(usable) < room.MIN_SEATS:
        raise HTTPException(status_code=400, detail=f"能挑毛病的文本模型不到 {room.MIN_SEATS} 个")
    lead = default_lead(usable, lambda b: resolve_model_from_lookup(models_map, ambiguous, b["id"]))
    # the moderator weighs the findings, so it is not one of the reviewers (unless there are too few)
    others = [b for b in usable if b["id"] != lead["id"]]
    picked = rules.reviewers(others if len(others) >= room.MIN_SEATS else usable, written_by=written_by, writer_id=writer_id, count=room.MIN_SEATS)
    try:
        return room.normalize_setup(
            {"mode": "compare", "rounds": 1, "seats": [{"model": b["id"]} for b in picked], "moderator": lead["id"]},
            models_map, ambiguous, user,
        )
    except DiscussError as exc:
        _raise(exc)


@router.post("/critique")
async def critique(request: Request, form: CritiqueForm, user=Depends(get_verified_user)):
    """「挑毛病」: two models of other families look for errors and omissions in a chat's reply (they
    do not answer again), the moderator merges them, and it comes back into that chat."""
    from open_webui.utils import mode_dispatch
    from open_webui.utils.agent_team_dispatch import split_conversation
    from open_webui.utils.assistant_library import selection_id
    from open_webui.utils.critique import plain_target
    from open_webui.utils.dispatch_files import conversation_file_ids
    from open_webui.utils.misc import get_message_list

    def reply_of():
        chat = Chats.get_chat_by_id_and_user_id(form.chat_id, user.id)
        messages = ((chat.chat or {}).get("history") or {}).get("messages") if chat is not None else None
        found = (messages or {}).get(form.message_id)
        if not isinstance(found, dict) or found.get("role") != "assistant":
            raise HTTPException(status_code=404, detail="找不到这条回答")
        return chat, messages, found

    chat, messages, reply = reply_of()
    running = (reply.get("critique") or {}).get("chat_id")
    if running in LIVE:
        return {"chat_id": running, "deduplicated": True}
    text = plain_target(reply.get("content"))
    if reply.get("done") is False or not text:
        raise HTTPException(status_code=409, detail="这条回答还没写完，或没有文字内容，挑不了毛病")
    branch = (get_message_list(messages, form.message_id) or [])[:-1]
    question, before = split_conversation(
        branch, turns=mode_dispatch.CONTEXT_TURNS, each=mode_dispatch.CONTEXT_TURN_CHARS, total=mode_dispatch.CONTEXT_CHARS
    )
    asked = next((m for m in reversed(branch) if m.get("role") == "user"), {})
    _check_capacity(user)
    models_map, ambiguous = await _models(request, user)
    model = resolve_model_from_lookup(models_map, ambiguous, str(reply.get("model") or "")) or {}
    # an assistant's reply was written by the model under it
    base = str((model.get("info") or {}).get("base_model_id") or "")
    written_by = " ".join(x for x in (base, str(model.get("name") or reply.get("modelName") or ""), str(reply.get("model") or "")) if x)
    setup = critique_setup(user, models_map, ambiguous, written_by, base or (selection_id(model) if model else ""))
    loaded = []
    for file_id in conversation_file_ids({"files": asked.get("files") or []}, [])[: room.MAX_FILES]:
        try:
            loaded += await asyncio.to_thread(_load_files, [file_id], user)
        except HTTPException:
            continue
    # no await from here to the insert: two clicks that arrived together start one check
    _, _, reply = reply_of()
    running = (reply.get("critique") or {}).get("chat_id")
    if running in LIVE:
        return {"chat_id": running, "deduplicated": True}
    _check_capacity(user)
    title = "" if (chat.title or "").strip() in mode_dispatch.DEFAULT_TITLES else chat.title
    room_chat = _open(
        request,
        user,
        question=room._clean_text(question, room.QUESTION_MAX_CHARS) or "这条回答有没有问题？",
        notes=[],
        setup=setup,
        files=loaded,
        context=room.clean_context({"text": "\n\n".join(before), "title": title, "chat_id": form.chat_id}),
        origin={"chatId": form.chat_id, "messageId": form.message_id},
        critique={"text": text, "model": str(model.get("name") or reply.get("modelName") or reply.get("model") or ""), "messageId": form.message_id},
    )
    if form.session_id:
        mode_dispatch._sessions[room_chat.id] = form.session_id
    Chats.upsert_message_to_chat_by_id_and_message_id(form.chat_id, form.message_id, {"critique": {"chat_id": room_chat.id}})
    return {"chat_id": room_chat.id}


@router.get("/{chat_id}")
async def get_discussion(chat_id: str, user=Depends(get_verified_user)):
    return _detail(chat_id, user)


@router.post("/{chat_id}/ask")
async def ask_again(request: Request, chat_id: str, form: AskForm, user=Depends(get_verified_user)):
    question = room._clean_text(form.question, room.QUESTION_MAX_CHARS)
    if not question:
        raise HTTPException(status_code=400, detail="先写下要追问的内容")
    chat = _own(chat_id, user)
    if chat_id in LIVE:
        raise HTTPException(status_code=409, detail="讨论还在进行，等它结束或先停止")
    old_ids = ((chat.chat or {}).get(CHAT_KEY) or {}).get("asks") or []
    expected = form.parent_ask_id if form.parent_ask_id is not None else (old_ids[-1] if old_ids else None)
    models_map, ambiguous = await _models(request, user)
    files = await asyncio.to_thread(_load_files, form.files, user)
    notes = await asyncio.to_thread(notes_for, user, question)
    # Recheck owner, latest history, worker and capacity after ALL awaits. No yield from
    # here through append and startup. Even a worker that already finished changed the parent.
    chat, last = _last_settled_ask(chat_id, user)
    if last.get("id") != expected:
        raise HTTPException(status_code=409, detail="讨论已有新的追问；草稿未发送，请查看最新内容再决定")
    _check_capacity(user)
    # A stand-in edits the seats in place; chat.chat must stay the untouched merge base below.
    setup = deepcopy(_setup_of(chat))
    swaps = _stand_in(setup, models_map, ambiguous, user)
    data = dict((chat.chat or {}).get(CHAT_KEY) or {})
    if swaps:
        data.update({"seats": setup["seats"], "moderator": setup["moderator"]})
    previous_id = (data.get("asks") or [None])[-1]
    user_message_id, assistant_message_id = room.new_id(), room.new_id()
    # a follow-up under a 挑毛病: an ordinary question about it, with the answer it checked at hand
    checked = last.get("critique") or (last.get("context") or {}).get("critique") or {}
    ask = room.new_ask(
        question=question,
        setup=setup,
        user_message_id=user_message_id,
        message_id=assistant_message_id,
        rounds=form.rounds,
        files=files,
        notes=notes,
        context={"text": f"The answer that was checked:\n{checked['text']}"[: room.CONTEXT_MAX_CHARS], "title": "被挑毛病的回答",
                 "chatId": None, "critique": checked} if checked.get("text") else None,
    )
    if swaps:
        ask["swaps"] = swaps
    history = _history(chat)
    chat_payload = dict(chat.chat)
    messages = dict((chat_payload.get("history") or {}).get("messages") or {})
    if previous_id and previous_id in messages:
        previous = dict(messages[previous_id])
        previous["childrenIds"] = [*(previous.get("childrenIds") or []), user_message_id]
        messages[previous_id] = previous
    messages[user_message_id] = _user_message(
        user_message_id, question, previous_id, assistant_message_id, ask["moderator"]["model"], files
    )
    messages[assistant_message_id] = _assistant_message(assistant_message_id, user_message_id, ask)
    chat_payload["history"] = {"messages": messages, "currentId": assistant_message_id}
    data["asks"] = [*(data.get("asks") or []), assistant_message_id]
    chat_payload[CHAT_KEY] = data
    if Chats.update_chat_by_id(chat_id, chat_payload, update_title=False, base_chat=chat.chat) is None:
        raise HTTPException(status_code=503, detail="未能保存追问，未启动讨论；草稿已保留")
    for message_id in (user_message_id, assistant_message_id):
        Chats.upsert_message_to_chat_by_id_and_message_id(chat_id, message_id, messages[message_id])
    chat = _own(chat_id, user)
    _start(request, user, chat, ask, history=history)
    return _detail(chat_id, user)


@router.post("/{chat_id}/interject")
async def interject(chat_id: str, form: InterjectForm, user=Depends(get_verified_user)):
    _own(chat_id, user)
    text = room._clean_text(form.text, room.INTERJECTION_MAX_CHARS)
    if not text:
        raise HTTPException(status_code=400, detail="插话内容是空的")
    live = LIVE.get(chat_id)
    if not live:
        raise HTTPException(status_code=409, detail="讨论已经结束；可以直接追问")
    form.require(live.ask)
    if live.ask.get("status") == "concluding":
        raise HTTPException(status_code=409, detail="主持人正在总结；结束后可以追问")
    items = live.ask.setdefault("interjections", [])
    if len(items) >= room.MAX_INTERJECTIONS:
        raise HTTPException(status_code=400, detail="这一问的插话已经够多了")
    # said during round N: the participants hear it from round N+1, the moderator always
    item = {"text": text, "afterRound": int(live.ask.get("round") or 0), "at": room.now_ms()}
    if form.card and form.turn_id:
        if not any(turn.get("id") == form.turn_id for turn in live.ask.get("turns") or []):
            raise HTTPException(status_code=400, detail="没有这段发言")
        # the same card twice (two devices, a double tap) is one card
        if any((note.get("turnId"), note.get("card")) == (form.turn_id, form.card) for note in items):
            return {"ok": True, "interjections": items}
        item.update({"turnId": form.turn_id, "card": form.card})
    items.append(item)
    await live.send_state()
    return {"ok": True, "interjections": items}


@router.post("/{chat_id}/clarify")
async def answer_question(chat_id: str, form: ClarifyForm, user=Depends(get_verified_user)):
    """One tap on an option of 「开聊前先问一句」: the turns written from now on, and the conclusion, go by it."""
    _own(chat_id, user)
    live = LIVE.get(chat_id)
    if not live:
        raise HTTPException(status_code=409, detail="讨论已经结束；可以直接追问")
    form.require(live.ask)
    if live.ask.get("status") == "concluding":
        raise HTTPException(status_code=409, detail="主持人正在总结；结束后可以追问")
    if not room.answer_clarify(live.ask, form.question, form.option):
        raise HTTPException(status_code=400, detail="没有这个选项")
    live.save()
    await live.send_state()
    return {"ok": True, "clarify": live.ask.get("clarify")}


@router.post("/{chat_id}/stop")
async def stop(chat_id: str, form: StopForm, user=Depends(get_verified_user)):
    chat = _own(chat_id, user)

    live = LIVE.get(chat_id)
    form.require(live.ask if live is not None else (_asks_of(chat) or [{}])[-1])
    # No yield between the comparison and request_stop capturing/cancelling the worker.
    outcome = await mode_stop.request_stop(LIVE, chat_id, "ask")
    detail = _detail(chat_id, user)
    current = (detail["asks"] or [{}])[-1]
    form.require(current)  # don't attribute this receipt to a replacement that started during the wait
    return mode_stop.receipt(outcome, detail, current.get("status"), had_worker=live is not None)


def _last_settled_ask(chat_id: str, user, target: Optional[StopForm] = None) -> tuple[Any, dict]:
    chat = _own(chat_id, user)
    if chat_id in LIVE:
        raise HTTPException(status_code=409, detail="讨论还在进行")
    if target is not None:
        # Settling an interrupted worker writes to storage. Reject a stale action before that write.
        observed = _asks_of(chat)
        target.require(observed[-1] if observed else {})
    _settle_interrupted(chat)
    chat = _own(chat_id, user)
    asks = _asks_of(chat)
    if not asks:
        raise HTTPException(status_code=404, detail="这个讨论还没有问题")
    return chat, asks[-1]


@router.post("/{chat_id}/conclude")
async def conclude_now(request: Request, chat_id: str, form: StopForm, user=Depends(get_verified_user)):
    """Write the conclusion from what was said (after a stop, an error or an interruption)."""
    _own(chat_id, user)
    await _models(request, user)
    chat, ask = _last_settled_ask(chat_id, user)
    form.require(ask)
    if not any(turn.get("status") == "done" for turn in ask.get("turns") or []):
        raise HTTPException(status_code=400, detail="还没有任何人发言，没法总结")
    _check_capacity(user)
    ask = dict(ask)
    ask.update({"status": "concluding", "endedAt": None, "error": None})
    _start(request, user, chat, ask, history=_history(chat, ask["id"]), conclude_only=True)
    return _detail(chat_id, user)


@router.post("/{chat_id}/continue")
async def continue_discussion(request: Request, chat_id: str, form: StopForm, user=Depends(get_verified_user)):
    """One more round on the last question, then a fresh conclusion."""
    _own(chat_id, user)
    models_map, ambiguous = await _models(request, user)
    chat, ask = _last_settled_ask(chat_id, user)
    form.require(ask)
    if not ask.get("seats"):
        raise HTTPException(status_code=400, detail="主持人还没安排好席位；点「从停下的地方继续」")
    if ask.get("mode") in room.ONE_SHOT_MODES:
        raise HTTPException(status_code=400, detail="挑毛病只看一遍；可以追问" if ask.get("critique") else "独立评审固定两轮；可以追问")
    done_rounds = max([turn.get("round") or 0 for turn in ask.get("turns") or []] or [0])
    if done_rounds >= room.MAX_ROUNDS + 2:
        raise HTTPException(status_code=400, detail="这一问已经讨论很多轮了；可以追问")
    _check_capacity(user)
    ask = deepcopy(ask)
    chat = _swap_gone(chat, ask, models_map, ambiguous, user)
    # drop turns of an unfinished round: it is run again from the start
    complete = {
        r
        for r in {turn.get("round") for turn in ask.get("turns") or []}
        if all(t.get("status") in {"done", "error"} for t in ask["turns"] if t.get("round") == r)
    }
    last_complete = max(complete or {0})
    ask["turns"] = [turn for turn in ask.get("turns") or [] if (turn.get("round") or 0) <= last_complete]
    ask.update({"status": "running", "endedAt": None, "error": None, "rounds": last_complete + 1})
    ask.pop("adapt", None)
    _start(request, user, chat, ask, history=_history(chat, ask["id"]), from_round=last_complete + 1, adapt_rounds=False)
    return _detail(chat_id, user)


@router.post("/{chat_id}/resume")
async def resume_discussion(request: Request, chat_id: str, form: StopForm, user=Depends(get_verified_user)):
    """Pick the last question up where it failed, stopped or was cut off: the unfinished turns of
    the last round reached run again, then the rounds still to come, then the conclusion."""
    _own(chat_id, user)
    models_map, ambiguous = await _models(request, user)
    chat, ask = _last_settled_ask(chat_id, user, form)
    form.require(ask)
    turns = ask.get("turns") or []
    finished = (
        (ask.get("conclusion") or {}).get("status") == "done"
        and all(turn.get("status") == "done" for turn in turns)
    )
    if ask.get("status") == "done" or finished:
        raise HTTPException(status_code=400, detail="这一问已经完成；可以追问或再讨论一轮")
    _check_capacity(user)
    ask = deepcopy(ask)
    chat = _swap_gone(chat, ask, models_map, ambiguous, user)
    ask.update({"status": "running", "endedAt": None, "error": None})
    _start(request, user, chat, ask, history=_history(chat, ask["id"]), resume=True)
    return _detail(chat_id, user)


@router.post("/{chat_id}/retry")
async def retry_turn(request: Request, chat_id: str, form: RetryForm, user=Depends(get_verified_user)):
    """Run one seat's failed or stopped turn again, then a fresh conclusion."""
    _own(chat_id, user)
    models_map, ambiguous = await _models(request, user)
    chat, ask = _last_settled_ask(chat_id, user)
    turn = next((t for t in ask.get("turns") or [] if t.get("id") == form.turn), None)
    if turn is None:
        raise HTTPException(status_code=404, detail="找不到这段发言")
    if turn.get("status") not in {"error", "stopped"}:
        raise HTTPException(status_code=400, detail="这段发言已经完成")
    _check_capacity(user)
    ask = deepcopy(ask)
    chat = _swap_gone(chat, ask, models_map, ambiguous, user)
    ask.update({"status": "running", "endedAt": None, "error": None})
    _start(request, user, chat, ask, history=_history(chat, ask["id"]), retry_turn=form.turn)
    return _detail(chat_id, user)


@router.post("/{chat_id}/undo-assistant")
async def undo_assistant(chat_id: str, form: UndoAssistantForm, user=Depends(get_verified_user)):
    """Undo the upgrade the last question made to a seat's assistant (if nothing changed it since)."""
    from open_webui.utils import assistant_library as lib

    chat, ask = _last_settled_ask(chat_id, user)
    seat = next((s for s in ask.get("seats") or [] if s.get("id") == form.seat), None)
    choice = (seat or {}).get("assistant_choice") or {}
    if choice.get("action") != "update" or choice.get("reverted"):
        raise HTTPException(status_code=400, detail="这个席位这次没有升级助手")
    try:
        lib.undo_run(user, choice["id"], f"discuss:{chat_id}:{ask['id']}", after_system=choice.get("system") or "")
    except lib.LibraryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)
    ask = dict(ask)
    ask["seats"] = [
        {**s, "assistant_choice": {**(s.get("assistant_choice") or {}), "reverted": True}}
        if (s.get("assistant_choice") or {}).get("id") == choice["id"] and (s.get("assistant_choice") or {}).get("action") == "update"
        else s
        for s in ask.get("seats") or []
    ]
    _persist_ask(chat_id, ask, _setup_of(chat))
    return _detail(chat_id, user)


class OutcomeForm(BaseModel):
    ask_id: str = Field(max_length=120)
    # 照做了，挺好 / 照做了，不理想 / 没照它做 / 还没定 / 别问这条
    value: Literal["good", "bad", "no", "later", "skip"]


@router.post("/{chat_id}/outcome")
async def note_outcome(chat_id: str, form: OutcomeForm, user=Depends(get_verified_user)):
    """How a conclusion turned out, in one tap; a second tap says something else."""
    from open_webui.utils import discussion_outcomes as outcomes

    chat = _own(chat_id, user)
    ask = next((a for a in _asks_of(chat) if a.get("id") == form.ask_id), None)
    if ask is None or (ask.get("conclusion") or {}).get("status") != "done":
        raise HTTPException(status_code=404, detail="没有这个结论")
    entry = {"value": form.value, "at": room.now_ms()}
    Chats.set_chat_meta_value_by_id(chat_id, outcomes.KEY, {**((chat.meta or {}).get(outcomes.KEY) or {}), form.ask_id: entry})
    return entry


class PickForm(BaseModel):
    ask_id: str = Field(max_length=120)
    # a seat of that question, or: none was clearly better / the names were asked for first
    pick: str = Field(max_length=40)


@router.post("/{chat_id}/pick")
async def keep_pick(chat_id: str, form: PickForm, user=Depends(get_verified_user)):
    """蒙眼挑: which answer the user found best before seeing who wrote it. The first pick stands."""
    chat = _own(chat_id, user)
    live = LIVE.get(chat_id)
    asks = _asks_of(chat) + ([live.ask] if live else [])
    ask = next((a for a in asks if a.get("id") == form.ask_id and a.get("blind")), None)
    if ask is None:
        raise HTTPException(status_code=404, detail="没有这个问题")
    if form.pick not in {"tie", "peek", *(seat.get("id") for seat in ask.get("seats") or [])}:
        raise HTTPException(status_code=400, detail="没有这个回答")
    picks = (chat.meta or {}).get(PICKS_KEY) or {}
    if form.ask_id in picks:
        return picks[form.ask_id]
    entry = {"pick": form.pick, "at": room.now_ms()}
    Chats.set_chat_meta_value_by_id(chat_id, PICKS_KEY, {**picks, form.ask_id: entry})
    return entry


class SideForm(BaseModel):
    ask_id: str = Field(max_length=120)
    when: Literal["before", "after"]
    side: Literal["pro", "con", "unsure"]
    # who changed the user's mind: a seat of that question, or none of them
    by: Optional[str] = Field(default=None, max_length=40)


@router.post("/{chat_id}/side")
async def keep_side(chat_id: str, form: SideForm, user=Depends(get_verified_user)):
    """先选边 of a debate: where the user stands before the conclusion, and again after it. It
    reaches no model; what was said before cannot be changed once the conclusion is there."""
    chat = _own(chat_id, user)
    live = LIVE.get(chat_id)
    asks = ([live.ask] if live else []) + _asks_of(chat)
    ask = next((a for a in asks if a.get("id") == form.ask_id and a.get("mode") == "debate"), None)
    if ask is None:
        raise HTTPException(status_code=404, detail="没有这场辩论")
    if form.by and form.by != "none" and form.by not in {seat.get("id") for seat in ask.get("seats") or []}:
        raise HTTPException(status_code=400, detail="没有这位参与者")
    sides = (chat.meta or {}).get(SIDES_KEY) or {}
    entry = dict(sides.get(form.ask_id) or {})
    concluded = (ask.get("conclusion") or {}).get("status") == "done"
    if form.when == "before":
        if concluded:
            raise HTTPException(status_code=409, detail="结论已经出来了")
        entry["before"] = form.side
    elif not concluded or not entry.get("before"):
        raise HTTPException(status_code=409, detail="听完结论才能再选")
    else:
        entry["after"] = form.side
        entry.pop("by", None)
        if form.by and form.side != entry["before"]:
            entry["by"] = form.by
    entry["at"] = room.now_ms()
    Chats.set_chat_meta_value_by_id(chat_id, SIDES_KEY, {**sides, form.ask_id: entry})
    return entry


class FinishForm(BaseModel):
    ask_id: Optional[str] = Field(default=None, max_length=120)
    # 「重画」 of a picture: what should be different this time
    wish: Optional[str] = Field(default=None, max_length=400)


@router.post("/{chat_id}/report-back")
async def report_back(request: Request, chat_id: str, user=Depends(get_verified_user), form: Optional[FinishForm] = None):
    """「发回原对话」: a conclusion of a discussion dispatched from a chat, into that chat now. The
    dispatched question's goes there by itself when written (this is for when that did not happen);
    a later one, asked in the discussion itself (``ask_id``), only when the user sends it."""
    from open_webui.utils import mode_dispatch

    chat = _own(chat_id, user)
    asks = _asks_of(chat)
    sent = next((a for a in asks if a.get("origin")), None)
    if sent is None:
        raise HTTPException(status_code=400, detail="这个讨论不是从对话里派发的")
    ask = next((a for a in asks if a.get("id") == form.ask_id), None) if form and form.ask_id else sent
    if ask is None:
        raise HTTPException(status_code=404, detail="没有这个问题")
    ask = {**ask, "origin": ask.get("origin") or sent["origin"]}
    if chat_id in LIVE and (LIVE[chat_id].ask.get("id") == ask.get("id")):
        raise HTTPException(status_code=409, detail="讨论还在进行")
    if ask.get("status") != "done" or not ((ask.get("conclusion") or {}).get("content") or "").strip():
        raise HTTPException(status_code=409, detail="还没有结论（停下的讨论可以先在讨论台点「让主持人直接总结」）")
    try:
        return await mode_dispatch.report_back(request, "discuss", chat_id, ask, quiet=True)
    except mode_dispatch.ReportError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)


@router.post("/{chat_id}/card")
async def make_card(chat_id: str, form: Optional[FinishForm] = None, user=Depends(get_verified_user)):
    """「生成 HTML 卡片」: the conclusion's card, designed by AGY from the finished conclusion."""
    return {"card": start_card(user, chat_id, (form or FinishForm()).ask_id)}


@router.post("/{chat_id}/picture")
async def make_picture(request: Request, chat_id: str, form: Optional[FinishForm] = None,
                       user=Depends(get_verified_user)):
    """「生成配图」 / 「重画」: the conclusion's picture, in the owner's 「手绘万能图」 template."""
    form = form or FinishForm()
    return {"ask": start_picture(request, user, chat_id, form.ask_id, form.wish)}


@router.delete("/{chat_id}")
async def delete_discussion(chat_id: str, user=Depends(get_verified_user)):
    _own(chat_id, user)
    if chat_id in LIVE:
        confirmed = await room.stop_live(chat_id)
        if not confirmed or chat_id in LIVE:
            raise HTTPException(status_code=409, detail="尚未确认任务已结束，记录未删除")
    return {"ok": bool(Chats.delete_chat_by_id_and_user_id(chat_id, user.id))}
