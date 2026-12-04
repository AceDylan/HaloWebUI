"""精答工作台 API: /api/v1/answers.

A run is one of the user's chats (see utils/answer_desk.py): created, listed and driven here,
deleted like any chat. Every route is per user.
"""

import asyncio
import logging
import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from open_webui.models.chats import DISPATCHED_FROM_META_KEY, ChatForm, Chats
from open_webui.socket.main import get_event_emitter
from open_webui.utils.vault_notes import notes_for
from open_webui.utils.local_inspect import inspect_host, may_inspect
from open_webui.utils.auth import get_verified_user
from open_webui.utils import answer_desk as desk
from open_webui.utils import assistant_library as lib
from open_webui.utils.answer_desk import CHAT_KEY, LIVE, MESSAGE_KEY, META_KEY
from open_webui.utils.discussion_room import clean_context, model_sees_images
from open_webui.utils.discussion_profiles import default_lead
from open_webui.utils.model_identity import resolve_model_from_lookup
from open_webui.routers.discussions import _load_files, _ask_images, _message_files

log = logging.getLogger(__name__)
router = APIRouter()

DEFAULT_TITLE = "新精答"
RECENT_SECONDS = 120


class CreateForm(BaseModel):
    question: str
    files: list[str] = []
    # the model that picks (and writes) the assistant; the strongest text model by default
    planner: Optional[str] = None
    # may the dispatcher look things up on the web (it decides whether the question needs it)
    research: bool = True
    # admin-only: read-only local host evidence collection via Hermes before answering
    local_inspect: bool = False
    # the 抖音 chip: search inside Douyin too (otherwise only when the question is about Douyin)
    douyin: bool = False
    # explicitly also fetch representative Douyin image-text photos / covers
    douyin_images: bool = False
    # the conversation it was asked from (text, title, chat_id): background for the dispatcher
    # and the assistant
    context: Optional[dict] = None
    # set once per question by the page and sent again when it retries
    client_key: Optional[str] = None
    # 「用于精答」 from the assistant library: this assistant answers (model:<id> / builtin:<id>)
    assistant: Optional[str] = None


# Recently created runs, so a retry after a dropped response (same key) or a double tap (same
# question) never becomes a second run.
_recent: dict[str, list[dict]] = {}


def _recent_duplicate(user, key: Optional[str], question: str, files: Optional[list[str]] = None) -> Optional[str]:
    now = time.time()
    entries = [e for e in _recent.get(user.id, []) if now - e["at"] < RECENT_SECONDS or e["chat_id"] in LIVE]
    _recent[user.id] = entries
    for entry in reversed(entries):
        same_request = bool(key) and entry["key"] == key
        if not same_request and (entry["question"] != question or sorted(set(entry.get("files") or [])) != sorted(set(files or []))):
            continue
        chat = Chats.get_chat_by_id_and_user_id(entry["chat_id"], user.id)
        if chat is None or not isinstance((chat.chat or {}).get(CHAT_KEY), dict):
            continue
        status = ((chat.meta or {}).get(META_KEY) or {}).get("status")
        if same_request or chat.id in LIVE or status not in {"error", "stopped", "interrupted"}:
            return chat.id
    return None


async def _models(request: Request, user, refresh: bool = False) -> tuple[dict, set]:
    from open_webui.utils.models import get_all_models

    if refresh or not getattr(request.state, "MODELS", None):
        await get_all_models(request, user=user)
    return (
        getattr(request.state, "MODELS", None) or {},
        getattr(request.state, "MODELS_AMBIGUOUS", set()) or set(),
    )


def _may_write_library(request: Request, user) -> bool:
    from open_webui.utils.access_control import has_permission

    if getattr(user, "role", None) == "admin":
        return True
    return has_permission(user.id, "workspace.models", request.app.state.config.USER_PERMISSIONS)


def _own(chat_id: str, user):
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    if chat is None or not isinstance((chat.chat or {}).get(CHAT_KEY), dict):
        raise HTTPException(status_code=404, detail="这条精答不存在")
    return chat


def _run_of(chat) -> Optional[dict]:
    data = (chat.chat or {}).get(CHAT_KEY) or {}
    live = LIVE.get(chat.id)
    if live:
        return desk.public_run(live.run)
    message = (((chat.chat or {}).get("history") or {}).get("messages") or {}).get(data.get("messageId")) or {}
    run = message.get(MESSAGE_KEY)
    return desk.public_run(run) if isinstance(run, dict) else None


def _stored_run(chat) -> Optional[dict]:
    """The run as written (with the private parts the page never sees)."""
    data = (chat.chat or {}).get(CHAT_KEY) or {}
    message = (((chat.chat or {}).get("history") or {}).get("messages") or {}).get(data.get("messageId")) or {}
    run = message.get(MESSAGE_KEY)
    return run if isinstance(run, dict) else None


def _settle_interrupted(chat) -> None:
    """A run still marked going with no live task was cut off by a restart."""
    if chat.id in LIVE:
        return
    run = _stored_run(chat)
    if run and run.get("status") in desk.RUNNING_STATUSES:
        run["status"] = "interrupted"
        run["endedAt"] = run.get("endedAt") or desk.now_ms()
        for key in ("plan", "localInspect", "answer"):
            part = run.get(key) or {}
            if part.get("status") in {"running", "streaming", "waiting"} and part.get("startedAt"):
                part["status"] = "stopped"
        _persist(chat.id, run)


def _detail(chat_id: str, user) -> dict:
    chat = _own(chat_id, user)
    _settle_interrupted(chat)
    chat = _own(chat_id, user)
    data = (chat.chat or {}).get(CHAT_KEY) or {}
    messages = ((chat.chat or {}).get("history") or {}).get("messages") or {}
    return {
        "id": chat.id,
        "title": chat.title,
        "folder_id": chat.folder_id,
        "report": (chat.meta or {}).get("dispatch_report"),
        "updated_at": chat.updated_at,
        "created_at": chat.created_at,
        "run": _run_of(chat),
        "running": chat.id in LIVE,
        # follow-ups asked in the chat afterwards
        "followups": max(0, sum(1 for m in messages.values() if m.get("role") == "user") - 1),
        "messageId": data.get("messageId"),
    }


def _persist(chat_id: str, run: dict) -> None:
    assistant = run.get("assistant") or {}
    terminal = run.get("status") in desk.TERMINAL_STATUSES
    update = {"content": desk.stored_content(run), "done": terminal, MESSAGE_KEY: run}
    if assistant.get("id"):
        update["model"] = assistant["id"]
        update["modelName"] = assistant.get("name") or assistant["id"]
    if terminal:
        update["completedAt"] = int((run.get("endedAt") or desk.now_ms()) / 1000)
    Chats.upsert_message_to_chat_by_id_and_message_id(chat_id, run["id"], update)
    chat = Chats.get_chat_by_id(chat_id)
    if chat is None:
        return
    if assistant.get("id") and assistant.get("saved") and (chat.chat or {}).get("models") != [assistant["id"]]:
        # the chat continues with the assistant that answered
        payload = dict(chat.chat or {})
        payload["models"] = [assistant["id"]]
        user_message = (payload.get("history") or {}).get("messages", {}).get(run.get("userMessageId"))
        if isinstance(user_message, dict):
            user_message["models"] = [assistant["id"]]
        Chats.update_chat_by_id(chat_id, payload, update_title=False)
    Chats.set_chat_meta_value_by_id(chat_id, META_KEY, desk.summary_meta(run))


def _emitter(user, chat_id: str, message_id: str):
    return get_event_emitter(
        {"user_id": user.id, "chat_id": chat_id, "message_id": message_id, "session_id": None},
        update_db=False,
    )


async def _after_done(request: Request, user, chat_id: str, run: dict) -> None:
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    if chat is None:
        return
    if run.get("origin"):
        from open_webui.utils import mode_dispatch
        from open_webui.utils.mode_chats import schedule_origin_metadata

        # Delivery can start as soon as the text is ready. The origin's title
        # and folder still use the metadata generated for the child.
        mode_dispatch.report_back_later(request, "answer", chat_id, run)
        await _name(request, user, chat_id, chat, run)
        schedule_origin_metadata(request, user, chat_id, run)
        return

    title = await _name(request, user, chat_id, chat, run)
    answer = (run.get("answer") or {}).get("content") or ""
    try:
        await _emitter(user, chat_id, run["id"])(
            {"type": "chat:completion", "data": {"done": True, "title": title, "content": answer[:400], "answer_desk": True}}
        )
    except Exception:
        pass


async def _name(request: Request, user, chat_id: str, chat, run: dict) -> str:
    """Automatic title and folder, on the same cadence as ordinary chats."""
    from open_webui.utils.mode_chats import auto_title_and_folder

    answer = (run.get("answer") or {}).get("content") or ""
    messages = [{"role": "user", "content": run["question"]}, {"role": "assistant", "content": answer}]
    title, folder_id = await auto_title_and_folder(
        request,
        user,
        chat,
        messages=messages,
        model_id=run["planner"]["model"],
        message_id=run["id"],
        user_message_count=1,
        label="answer",
        folder=DISPATCHED_FROM_META_KEY not in (chat.meta or {}),
    )
    emit = _emitter(user, chat_id, run["id"])
    try:
        await emit({"type": "answer", "data": {"kind": "meta", "chatId": chat_id, "title": title, "folderId": folder_id}})
        await emit({"type": "chat:title", "data": title})
    except Exception:
        pass
    return title

async def _keep(user, chat_id: str, run: dict, key: str, entry: dict) -> None:
    """Where a finishing step (``illustration``, ``card``) stands: kept on the run and in the
    chat's message, and told to the page."""
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    stored = _stored_run(chat) if chat is not None else None
    if chat_id in LIVE or not stored or stored.get("id") != run["id"] or stored.get("status") != "done":
        return  # deleted or asked again meanwhile
    stored[key] = entry
    run[key] = entry
    _persist(chat_id, stored)
    await _emitter(user, chat_id, run["id"])(
        {"type": "answer", "data": {"kind": "state", "chatId": chat_id, "runId": run["id"], "run": desk.public_run(stored)}}
    )
    # the reply in the chat view: its content (picture / card in it), and the card's state
    from open_webui.utils import message_card

    await message_card.tell(user.id, chat_id, run["id"], entry if key == "card" else None, desk.stored_content(stored))


async def _illustrate(request: Request, user, chat_id: str, run: dict, answer: str, held: Optional[dict] = None) -> None:
    """The finished answer's picture (utils/mode_illustrate.py): kept on the run, in the chat's
    message and in the image studio gallery; the page is told as it moves."""
    from open_webui.utils.mode_illustrate import illustrate

    async def on_change(entry: dict) -> None:
        await _keep(user, chat_id, run, "illustration", entry)

    await illustrate(
        request,
        user,
        chat_id=chat_id,
        message_id=run["id"],
        text=answer,
        model_id=run["planner"]["model"],
        task="answer_desk_illustration",
        on_change=on_change,
        held=held,
    )


async def _card(user, chat_id: str, run: dict) -> None:
    """The finished answer's HTML card (utils/mode_card.py), kept like its picture."""
    from open_webui.utils import mode_card

    async def on_change(entry: dict) -> None:
        await _keep(user, chat_id, run, "card", entry)

    await mode_card.make(desk.card_source(run), on_change, allow_brief=True)


def _finished_run(user, chat_id: str, message_id: Optional[str]) -> dict:
    """The stored run of a finished answer (the one a picture or card is asked for)."""
    chat = _own(chat_id, user)
    run = _stored_run(chat)
    if not run or (message_id and run.get("id") != message_id):
        raise HTTPException(status_code=404, detail="没有这个回答")
    if chat_id in LIVE or run.get("status") != "done":
        raise HTTPException(status_code=409, detail="回答完成后才能生成")
    return run


def start_card(user, chat_id: str, message_id: Optional[str] = None) -> dict:
    """「生成 HTML 卡片」 for a finished answer: designed in the background; the card as it stands."""
    from open_webui.utils import mode_card

    if not mode_card.enabled():
        raise HTTPException(status_code=403, detail="HTML 卡片已在服务端关闭")
    run = _finished_run(user, chat_id, message_id)
    if mode_card.busy(run.get("card")):
        return run["card"]
    run["card"] = {"status": "designing", "startedAt": desk.now_ms()}
    _persist(chat_id, run)
    mode_card.later(_card(user, chat_id, run))
    return run["card"]


def start_picture(request: Request, user, chat_id: str, message_id: Optional[str] = None) -> dict:
    """「生成配图」 for a finished answer: drawn in the background; the run as it stands."""
    from open_webui.utils import mode_illustrate

    run = _finished_run(user, chat_id, message_id)
    if not mode_illustrate.may_illustrate(request, user):
        raise HTTPException(status_code=403, detail="生图没有开启，或你没有生图权限")
    if not mode_illustrate.busy(run.get("illustration")):
        chat = _own(chat_id, user)
        # 运行中 shows the answer while its picture is drawn
        held = mode_illustrate.hold(request, user, chat_id, {
            "kind": "answer", "title": chat.title or run.get("question"), "started_at": time.time()})
        run["illustration"] = {"status": "generating", "startedAt": desk.now_ms()}
        _persist(chat_id, run)
        answer = (run.get("answer") or {}).get("content") or ""
        mode_illustrate.later(_illustrate(request, user, chat_id, run, answer, held))
    return desk.public_run(run)


def _resolve_planner(requested: Optional[str], models_map: dict, ambiguous: set, user) -> dict:
    """The dispatcher's model: the one asked for, else a strong text model."""
    from open_webui.utils.discussion_room import DiscussError, resolve_seat_model

    if requested:
        try:
            return resolve_seat_model(requested, models_map, ambiguous, user)
        except DiscussError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail)
    _, bases = lib.library(models_map, user)
    if not bases:
        raise HTTPException(status_code=400, detail="没有可用的文本模型")
    strong = default_lead(bases, lambda b: resolve_model_from_lookup(models_map, ambiguous, b["id"]))
    return resolve_seat_model(strong["id"], models_map, ambiguous, user)


def _stand_in_gone(run: dict, models_map: dict, ambiguous: set, user) -> None:
    """Before a run goes again: a dispatcher whose model is gone gives way to the default one, and
    an assistant whose model is gone answers through the dispatcher's model with its own prompt."""
    from open_webui.utils.discussion_room import DiscussError, resolve_seat_model

    def usable(model_id: str) -> bool:
        try:
            resolve_seat_model(model_id, models_map, ambiguous, user)
            return True
        except DiscussError:
            return False

    planner = run.get("planner") or {}
    if not usable(planner.get("model")):
        run["planner"] = _resolve_planner(None, models_map, ambiguous, user)
    assistant = run.get("assistant")
    if assistant and not usable(assistant.get("id")):
        heir = run["planner"]
        gone = assistant.get("baseName") or assistant.get("base") or assistant.get("id") or ""
        note = f"它的模型 {gone} 已不可用，由调度模型 {heir['name']} 按它的设定代答"
        run["assistant"] = {**assistant, "id": heir["model"], "saved": False, "base": heir["model"], "baseName": heir["name"], "note": note}
        if isinstance(run.get("plan"), dict):
            run["plan"] = {**run["plan"], "note": note}


def _start(request: Request, user, chat, run: dict) -> desk.LiveAnswer:
    chat_id = chat.id
    question = run["question"]
    may_write = _may_write_library(request, user)
    images = _ask_images(run, user) if run.get("files") else []

    async def call_model(model_id: str, messages: list[dict], browse: bool = False):
        from open_webui.utils.chat import generate_chat_completion

        if run.get("files"):
            models_map, _ = await _models(request, user)
            model = models_map.get(model_id) or {}
            base = (model.get("info") or {}).get("base_model_id")
            sees_images = model_sees_images(model) and model_sees_images(models_map.get(base) or {})
            messages = desk.with_attachments(messages, run["files"], images if sees_images else [])
        payload = {
            "model": model_id,
            "messages": messages,
            "stream": True,
            "metadata": {"chat_id": chat_id, "message_id": run["id"], "task": "answer_desk"},
        }
        if browse:
            # offered, not forced: the assistant searches when the notes miss something
            payload["native_web_search"] = True
        return await generate_chat_completion(request, payload, user)

    async def route(current: dict) -> tuple[dict, dict]:
        models_map, _ = await _models(request, user, refresh=True)
        assistants, bases = lib.library(models_map, user)
        planner = current["planner"]["model"]
        default_base = planner if any(b["id"] == planner for b in bases) else (bases[0]["id"] if bases else "")
        background = (current.get("context") or {}).get("text") or ""
        if any(f.get("type") == "image" for f in current.get("files") or []):
            vision_bases = [b["name"] for b in bases if model_sees_images(models_map.get(b["id"]) or {})]
            background += "\nThe question includes images. Prefer an assistant using one of these image-capable base models: " + ", ".join(vision_bases)
        chosen = str(current.get("chosen") or "")
        short_assistants, templates = lib.shortlist(
            f"{question}\n{background[:500]}", assistants, favorites=lib.favorites_of(user), must=[chosen] if chosen else []
        )
        web_allowed = bool(current.get("webAllowed"))
        normalize = lambda raw: desk.normalize_plan(  # noqa: E731
            raw, assistants, templates, bases, default_base=default_base, may_create=may_write, web_allowed=web_allowed, chosen=chosen, user=user
        )

        from open_webui.utils import decision_model as dm

        async def advise(decider):
            # 辅助决策模型 (another model than the dispatcher): its opinion on the assistant, the
            # answering model and web search goes into the dispatcher's prompt; the dispatcher decides
            state, questions, keys = desk.decision_request(
                question, short_assistants, templates, bases, default_base=default_base, web_allowed=web_allowed, background=background, chosen=chosen
            )
            answers, _ = await decider.judge(state, questions)
            names = {entry["ref"]: entry["name"] for entry in [*short_assistants, *templates]}
            text = desk.advice_text(answers, keys, names, bases, decider.name)
            summary = {
                "assistant": names.get(keys["assistant"].get((answers.get("assistant") or {}).get("choice")))
                or (answers.get("assistant") or {}).get("choice"),
                "base": keys["base"].get((answers.get("base") or {}).get("choice")),
                "web_search": dm.yes(answers["web_search"]) if "web_search" in answers else None,
                "advice": True,
            }
            return text, summary

        advice, trace = await dm.decide(request, user, "answer", advise, models_map=models_map, lead=planner)
        messages = desk.plan_messages(
            question, short_assistants, templates, bases, default_base=default_base, may_create=may_write,
            web_allowed=web_allowed, background=background, chosen=chosen, advice=advice or "",
        )
        text = ""
        async for kind, part in desk.iterate_completion(await call_model(planner, messages)):
            if kind == "content":
                text += part
        plan = normalize(desk.parse_json_object(text))
        decision = plan.pop("decision")
        if trace:
            plan["decider"] = trace  # which decision model chose, what, and whether it fell back
        choice = lib.carry_out(user, {"q": decision}, source="answer", run_ref=f"answer:{chat_id}", question=question, may_write=may_write)["q"]
        if choice.get("saved"):
            await _models(request, user, refresh=True)
        return plan, assistant_of(choice, bases, default_base)

    def assistant_of(choice: dict, bases: list[dict], default_base: str) -> dict:
        """The run's assistant: a library one answers by its id; a template or a one-off one is
        its system prompt on a base model."""
        base = choice.get("base") or default_base
        assistant = {
            "id": choice["id"] if choice.get("saved") else base,
            "ref": choice.get("ref") or "",
            "name": choice.get("name") or "",
            "emoji": choice.get("emoji") or "",
            "description": choice.get("description") or "",
            "action": choice["action"],
            "saved": bool(choice.get("saved")),
            "base": base,
            "baseName": lib.base_name(bases, base),
            "version": choice.get("version"),
            "system": choice.get("system") or "",
            "note": choice.get("note") or "",
        }
        if choice.get("before"):
            assistant["before"] = choice["before"]
        if assistant["saved"]:
            lib.pin_chat(chat_id, assistant["id"], choice)
        return assistant

    async def search(text: str):
        # the discussion room's evidence pack: the app's own web search, with a second look
        from open_webui.routers import discussions

        return await discussions._search(
            request,
            user,
            run["planner"]["model"],
            text,
            [],
            web=bool((run.get("plan") or {}).get("webSearch")),
            douyin=run.get("douyin") or "auto",
            web_fallback=bool(run.get("webAllowed")),
            **({"douyin_images": True} if run.get("douyinImages") else {}),
        )

    async def inspect(text: str, background: str):
        return await inspect_host(request, user, text, context=background, mode="answer")

    async def can_browse(model_id: str) -> bool:
        from open_webui.utils.mode_chats import native_search_models

        return model_id in await native_search_models(request, user, [model_id])

    async def after_done(done: dict):
        await _after_done(request, user, chat_id, done)

    live = desk.LiveAnswer(
        chat_id=chat_id,
        user_id=user.id,
        run=run,
        emit=_emitter(user, chat_id, run["id"]),
        call_model=call_model,
        route=route,
        persist=lambda current: _persist(chat_id, current),
        after_done=after_done,
        search=search,
        inspect=inspect,
        can_browse=can_browse,
    )
    desk.start_live(live)
    return live


def _check_capacity(user):
    if desk.running_for_user(user.id) >= desk.MAX_RUNNING_PER_USER:
        raise HTTPException(status_code=429, detail=f"已有 {desk.MAX_RUNNING_PER_USER} 个精答在进行，等它们答完再问")


############################
# Routes
############################


@router.get("/assistants")
async def list_assistants(request: Request, user=Depends(get_verified_user)):
    """The library the dispatcher picks from (what the page shows), and whether it may grow."""
    models_map, _ = await _models(request, user)
    assistants, bases = lib.library(models_map, user)
    keys = ("id", "ref", "name", "description", "domain", "emoji", "base", "editable", "hidden", "source", "version")
    return {
        "assistants": [{**{k: a.get(k) for k in keys}, "baseName": lib.base_name(bases, a["base"])} for a in assistants],
        "may_create": _may_write_library(request, user),
    }


PAGE_SIZE = 30
PAGE_MAX = 100


def parse_cursor(value: Optional[str]) -> Optional[tuple[int, str]]:
    """``"<updated_at>:<id>"`` of the last row of the page before (None: the first page)."""
    at, _, last_id = str(value or "").partition(":")
    try:
        return (int(at), last_id) if last_id else None
    except ValueError:
        return None


def cursor_of(row: dict) -> str:
    return f"{int(row.get('updated_at') or 0)}:{row['id']}"


def _summary(row: dict) -> dict:
    summary = dict(row["meta"].get(META_KEY) or {})
    if row["id"] in LIVE:
        summary["status"] = LIVE[row["id"]].run.get("status")
    elif summary.get("status") in desk.RUNNING_STATUSES:
        summary["status"] = "interrupted"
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
async def list_answers(
    user=Depends(get_verified_user),
    archived: bool = False,
    limit: int = PAGE_SIZE,
    before: Optional[str] = None,
    q: Optional[str] = None,
    status: Optional[str] = None,
    count: bool = True,
):
    """A page of the user's runs, newest first: ``{items, next, total, live}``. ``next`` is the
    cursor for the page after (``before``), null at the end; ``q`` searches the title, question,
    answer preview and assistant; ``status`` ``live`` (the runs being answered, from memory: no scan
    of the history, what the sidebar badge reads) or ``ended``. ``total`` comes with the first page
    (``count=false``: not even then — a refresh of the first page while a run goes)."""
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


async def _prepare(request: Request, user, planner_ref: Optional[str], research: bool) -> tuple[dict, bool]:
    """Room for one more run, the dispatcher's model and whether it may look things up."""
    _check_capacity(user)
    models_map, ambiguous = await _models(request, user)
    planner = _resolve_planner(planner_ref, models_map, ambiguous, user)
    web_allowed = bool(research) and bool(getattr(request.app.state.config, "ENABLE_WEB_SEARCH", True))
    return planner, web_allowed


def _open(
    request: Request,
    user,
    *,
    question: str,
    planner: dict,
    web_allowed: bool,
    local_inspect: bool = False,
    context: Optional[dict] = None,
    chosen: str = "",
    origin: Optional[dict] = None,
    files: Optional[list[dict]] = None,
    on_created=None,
    douyin: str = "auto",
    douyin_images: bool = False,
):
    """The run's chat (the question and the reply it streams into), written and started."""
    user_message_id, message_id = desk.new_id(), desk.new_id()
    run = desk.new_run(
        question=question,
        planner={"model": planner["model"], "name": planner["name"]},
        user_message_id=user_message_id,
        message_id=message_id,
        web_allowed=web_allowed,
        local_inspect=bool(local_inspect) and may_inspect(user),
        context=context,
        origin=origin,
        files=files,
        notes=notes_for(user, question),
        douyin=douyin,
        **({"douyin_images": True} if douyin_images else {}),
    )
    if chosen.startswith(("model:", "builtin:")):
        run["chosen"] = chosen
    messages = {
        user_message_id: {
            "id": user_message_id,
            "parentId": None,
            "childrenIds": [message_id],
            "role": "user",
            "content": question,
            "files": _message_files(files or []),
            "timestamp": int(time.time()),
            "models": [planner["model"]],
        },
        message_id: {
            "id": message_id,
            "parentId": user_message_id,
            "childrenIds": [],
            "role": "assistant",
            "content": "",
            "model": planner["model"],
            "modelName": "精答",
            "modelIdx": 0,
            "timestamp": int(time.time()),
            "done": False,
            MESSAGE_KEY: run,
        },
    }
    payload = {
        "title": DEFAULT_TITLE,
        "models": [planner["model"]],
        "params": {},
        "history": {"messages": messages, "currentId": message_id},
        "tags": [],
        "timestamp": desk.now_ms(),
        CHAT_KEY: {"v": 1, "messageId": message_id},
    }
    # sent from a chat: that chat stands for it in the history (utils/mode_dispatch.py)
    meta = {DISPATCHED_FROM_META_KEY: origin["chatId"]} if origin and origin.get("chatId") else None
    chat = Chats.insert_new_chat(user.id, ChatForm(chat=payload, title_auto_generated=True), meta=meta)
    if chat is None:
        raise HTTPException(status_code=500, detail="创建精答失败")
    if on_created:
        on_created(chat.id)
    for mid in (user_message_id, message_id):
        Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, mid, messages[mid])
    Chats.set_chat_meta_value_by_id(chat.id, META_KEY, desk.summary_meta(run))
    _start(request, user, chat, run)
    return chat


async def open_for_chat(
    request: Request,
    user,
    *,
    question: str,
    context: Optional[dict],
    origin: dict,
    files: Optional[list[str]] = None,
    local_inspect: bool = False,
    douyin: str = "auto",
    douyin_images: bool = False,
) -> str:
    """派发方式「精答」 (utils/mode_dispatch.py): a chat's message as a new run, the conversation
    before it as background; the answer goes back to ``origin`` when it is done (``origin`` None: a
    run of its own, read back by routers/remote.py). Returns the run's chat id; raises HTTPException
    as the route does."""
    question = desk.clean_text(question, desk.QUESTION_MAX_CHARS)
    if not question:
        raise HTTPException(status_code=400, detail="先写下要问的问题")
    loaded = await asyncio.to_thread(_load_files, files or [], user)
    planner, web_allowed = await _prepare(request, user, None, True)
    return _open(
        request,
        user,
        question=question,
        planner=planner,
        web_allowed=web_allowed,
        local_inspect=local_inspect,
        context=clean_context(context),
        origin=origin,
        files=loaded,
        douyin=douyin,
        douyin_images=douyin_images,
    ).id


@router.post("/")
async def create_answer(request: Request, form: CreateForm, user=Depends(get_verified_user)):
    question = desk.clean_text(form.question, desk.QUESTION_MAX_CHARS)
    if not question:
        raise HTTPException(status_code=400, detail="先写下要问的问题")
    key = str(form.client_key or "").strip()[:64] or None
    if key:
        existing = _recent_duplicate(user, key, "")
        if existing:
            return {**_detail(existing, user), "deduplicated": True}
    files = await asyncio.to_thread(_load_files, form.files, user)
    file_ids = [f["id"] for f in files]
    planner, web_allowed = await _prepare(request, user, form.planner, form.research)
    # checked again after the awaits above (none from here to the insert)
    existing = _recent_duplicate(user, key, question, file_ids)
    if existing:
        return {**_detail(existing, user), "deduplicated": True}

    chat = _open(
        request,
        user,
        question=question,
        planner=planner,
        web_allowed=web_allowed,
        local_inspect=bool(form.local_inspect),
        context=clean_context(form.context),
        chosen=str(form.assistant or "").strip()[:200],
        files=files,
        douyin="force" if (form.douyin or form.douyin_images) else "auto",
        douyin_images=bool(form.douyin_images),
    )
    _recent.setdefault(user.id, []).append({"key": key, "question": question, "files": file_ids, "chat_id": chat.id, "at": time.time()})
    return _detail(chat.id, user)


@router.get("/{chat_id}")
async def get_answer(chat_id: str, user=Depends(get_verified_user)):
    return _detail(chat_id, user)


@router.post("/{chat_id}/stop")
async def stop_answer(chat_id: str, user=Depends(get_verified_user)):
    _own(chat_id, user)
    stopped = await desk.stop_live(chat_id)
    return {"ok": True, "stopped": stopped, **_detail(chat_id, user)}


@router.post("/{chat_id}/retry")
async def retry_answer(request: Request, chat_id: str, user=Depends(get_verified_user)):
    """Run it again from where it failed, stopped or was cut off: the dispatcher if it never
    decided, else the same assistant answers again."""
    chat = _own(chat_id, user)
    if chat_id in LIVE:
        raise HTTPException(status_code=409, detail="还在回答")
    _settle_interrupted(chat)
    chat = _own(chat_id, user)
    run = _stored_run(chat)
    if run is None:
        raise HTTPException(status_code=404, detail="这条精答没有记录")
    if run.get("status") == "done":
        raise HTTPException(status_code=400, detail="已经答完；可以到对话里继续追问")
    _check_capacity(user)
    models_map, ambiguous = await _models(request, user)
    run = dict(run)
    if (run.get("plan") or {}).get("status") != "done":
        run["assistant"] = None
    _stand_in_gone(run, models_map, ambiguous, user)
    run["answer"] = {**(run.get("answer") or {}), "status": "waiting", "content": "", "error": None, "retry": None, "startedAt": None, "endedAt": None}
    run.update({"status": "routing" if not run.get("assistant") else "answering", "endedAt": None, "error": None})
    _start(request, user, chat, run)
    return _detail(chat_id, user)


@router.post("/{chat_id}/revert")
async def revert_upgrade(request: Request, chat_id: str, user=Depends(get_verified_user)):
    """Undo the upgrade this run made to an assistant (if nothing changed it since)."""
    chat = _own(chat_id, user)
    if chat_id in LIVE:
        raise HTTPException(status_code=409, detail="还在回答，等答完再撤销")
    run = _stored_run(chat)
    assistant = (run or {}).get("assistant") or {}
    if assistant.get("action") != "update" or assistant.get("reverted"):
        raise HTTPException(status_code=400, detail="这次没有升级助手")
    try:
        row = lib.undo_run(user, assistant["id"], f"answer:{chat_id}", after_system=assistant.get("system") or "")
    except lib.LibraryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)
    lib.pin_chat(
        chat_id,
        row.id,
        {"version": lib.lib_meta(row.meta)["version"], "system": row.params.model_dump().get("system") or "", "name": row.name, "base": row.base_model_id},
    )
    run = dict(run)
    run["assistant"] = {**assistant, "reverted": True}
    _persist(chat_id, run)
    return _detail(chat_id, user)


@router.post("/{chat_id}/report-back")
async def report_back(request: Request, chat_id: str, user=Depends(get_verified_user)):
    """「把结果放进这个对话」: the answer of a run dispatched from a chat, into that chat now (it
    goes there by itself when the run ends; this is for when that did not happen)."""
    from open_webui.utils import mode_dispatch

    chat = _own(chat_id, user)
    run = _stored_run(chat)
    if not run or not run.get("origin"):
        raise HTTPException(status_code=400, detail="这条精答不是从对话里派发的")
    if chat_id in LIVE or run.get("status") != "done":
        raise HTTPException(status_code=409, detail="还没答完")
    try:
        return await mode_dispatch.report_back(request, "answer", chat_id, run, quiet=True)
    except mode_dispatch.ReportError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)


@router.post("/{chat_id}/card")
async def make_card(chat_id: str, user=Depends(get_verified_user)):
    """「生成 HTML 卡片」: the answer's card, designed by AGY from the finished answer."""
    return {"card": start_card(user, chat_id)}


@router.post("/{chat_id}/picture")
async def make_picture(request: Request, chat_id: str, user=Depends(get_verified_user)):
    """「生成配图」: the answer's picture, in the owner's 「手绘万能图」 template."""
    return {"run": start_picture(request, user, chat_id)}


@router.delete("/{chat_id}")
async def delete_answer(chat_id: str, user=Depends(get_verified_user)):
    _own(chat_id, user)
    await desk.stop_live(chat_id)
    return {"ok": bool(Chats.delete_chat_by_id_and_user_id(chat_id, user.id))}
