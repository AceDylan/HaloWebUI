"""精答工作台 API: /api/v1/answers.

A run is one of the user's chats (see utils/answer_desk.py): created, listed and driven here,
deleted like any chat. Every route is per user.
"""

import asyncio
import logging
import time
from copy import deepcopy
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from open_webui.models.chats import DISPATCHED_FROM_META_KEY, ChatForm, Chats
from open_webui.socket.main import get_event_emitter
from open_webui.utils import mode_stop
from open_webui.utils.vault_notes import notes_for
from open_webui.utils.local_inspect import inspect_host, may_inspect
from open_webui.utils.auth import get_verified_user
from open_webui.utils import answer_desk as desk
from open_webui.utils import deep_research
from open_webui.utils import assistant_library as lib
from open_webui.utils.answer_desk import CHAT_KEY, LIVE, MESSAGE_KEY, META_KEY
from open_webui.utils.discussion_room import clean_context, model_sees_images
from open_webui.utils.discussion_profiles import default_lead
from open_webui.utils.model_identity import resolve_model_from_lookup
from open_webui.utils.recent_run_creates import RecentCreates, digest, submission
from open_webui.routers.discussions import _load_files, _ask_images, _message_files

log = logging.getLogger(__name__)
router = APIRouter()

DEFAULT_TITLE = "新精答"
# 抽查出处, in the chat's meta (noting it moves nothing in the list)
CHECK_META_KEY = "answer_check"
_recent = RecentCreates(CHAT_KEY, META_KEY, LIVE)
# Like LIVE, scoped to this worker/event loop. Covers the yield while resolving the catalog.
_preparing_retries: set[str] = set()


class StopForm(BaseModel):
    execution_id: str


class CreateForm(BaseModel):
    question: str
    files: list[str] = []
    # the model that picks (and writes) the assistant; the strongest text model by default
    planner: Optional[str] = None
    # may the dispatcher look things up on the web (it decides whether the question needs it)
    research: bool = True
    # 深度研究 (utils/deep_research.py): ``question`` is a subject, researched in rounds once the
    # user has confirmed the questions it is split into
    deep: bool = False
    # admin-only: read-only local host evidence collection via Hermes before answering
    local_inspect: bool = False
    # the user's Hermes 画像 and saved memories go with it while their 记忆 switch is on; False: not this time
    memory: bool = True
    # the conversation it was asked from (text, title, chat_id): background for the dispatcher
    # and the assistant
    context: Optional[dict] = None
    # set once per question by the page and sent again when it retries
    client_key: Optional[str] = None
    # 「用于精答」 from the assistant library: this assistant answers (model:<id> / builtin:<id>)
    assistant: Optional[str] = None


class ConfirmForm(BaseModel):
    # the questions of a 深度研究 as the user left them
    questions: list[str]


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
        if deep_research.is_deep(run):
            deep_research.settle_interrupted(run)
        _persist(chat.id, run)
    elif run and deep_research.settle_dig(run):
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
        # 抽查出处: what the user said of its three sentences, and of which writing of the answer
        "check": (chat.meta or {}).get(CHECK_META_KEY),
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


async def _illustrate(
    request: Request, user, chat_id: str, run: dict, answer: str, held: Optional[dict] = None, again: Optional[dict] = None
) -> None:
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
        again=again,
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


def start_picture(
    request: Request, user, chat_id: str, message_id: Optional[str] = None, wish: Optional[str] = None
) -> dict:
    """「生成配图」 / 「重画」 for a finished answer: drawn in the background; the run as it stands."""
    from open_webui.utils import mode_illustrate

    run = _finished_run(user, chat_id, message_id)
    if not mode_illustrate.may_illustrate(request, user):
        raise HTTPException(status_code=403, detail="生图没有开启，或你没有生图权限")
    if not mode_illustrate.busy(run.get("illustration")):
        chat = _own(chat_id, user)
        # 运行中 shows the answer while its picture is drawn
        held = mode_illustrate.hold(request, user, chat_id, {
            "kind": "answer", "title": chat.title or run.get("question"), "started_at": time.time()})
        again = mode_illustrate.redraw(run.get("illustration"), wish)
        run["illustration"] = {"status": "generating", "startedAt": desk.now_ms(), **again}
        _persist(chat_id, run)
        answer = (run.get("answer") or {}).get("content") or ""
        mode_illustrate.later(_illustrate(request, user, chat_id, run, answer, held, again))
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


def _assistant_of(chat_id: str, choice: dict, bases: list[dict], default_base: str) -> dict:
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


def _deep_writer(user, chat_id: str, run: dict, models_map: dict) -> tuple[dict, str]:
    """Who writes a 深度研究's report, and a word on it: the assistant the user picked, else the
    model that planned the research. No assistant is looked for or made."""
    planner = run["planner"]
    direct = {
        "id": planner["model"], "name": planner["name"], "emoji": "", "action": "direct", "saved": True,
        "base": planner["model"], "baseName": planner["name"],
    }
    chosen = str(run.get("chosen") or "")
    if not chosen:
        return direct, ""
    assistants, bases = lib.library(models_map, user)
    default_base = planner["model"] if any(b["id"] == planner["model"] for b in bases) else (bases[0]["id"] if bases else "")
    try:
        plan = desk.normalize_plan(
            {}, assistants, [], bases, default_base=default_base, may_create=False, web_allowed=True, chosen=chosen, user=user
        )
    except ValueError:
        return direct, f"指定的助手已经不可用，改由 {planner['name']} 写报告"
    choice = lib.carry_out(
        user, {"q": plan["decision"]}, source="answer", run_ref=f"answer:{chat_id}", question=run["question"], may_write=False
    )["q"]
    return _assistant_of(chat_id, choice, bases, default_base), choice.get("note") or ""


def _deep_live(request: Request, user, chat_id: str, run: dict, common: dict) -> desk.LiveAnswer:
    """The worker of a 深度研究: the app's own web search, one query at a time, with a limit of its
    own on the search sources that cost money."""
    from open_webui.retrieval.web.search_plan import SearchMeter, search_scope

    used = dict(run["deep"]["spent"].get("providers") or {})
    meter = SearchMeter(deep_research.paid_limits(None, used), used)

    async def search_one(query: str, seconds: float) -> list[dict]:
        from open_webui.routers.retrieval import SearchForm, process_web_search

        # the searches end themselves a little before the timeout, so what they read by then is kept
        with search_scope(
            "answer", tier=deep_research.TIER, pages=deep_research.SEARCH_PAGES, seconds=max(1.0, seconds - 1), meter=meter,
            request=f"deep-{run['id'].replace('-', '')[:12]}",
        ):
            try:
                found = await asyncio.wait_for(process_web_search(request, SearchForm(query=query), user=user), seconds)
            except asyncio.TimeoutError as exc:
                raise TimeoutError(f"搜索词超时（>{seconds:.0f}s）：{query}") from exc
        pages = []
        for doc in (found or {}).get("docs") or []:
            meta = doc.get("metadata") or {}
            pages.append(
                {
                    "url": meta.get("source") or meta.get("url") or "",
                    "title": meta.get("title") or "",
                    "content": doc.get("content") or "",
                    "published": meta.get("published") or "",
                }
            )
        return pages

    async def before_round() -> None:
        from open_webui.retrieval.web.smart_search import smart_search_usage

        if str(getattr(request.app.state.config, "WEB_SEARCH_ENGINE", "") or "").strip() != "smart_search":
            return
        try:
            usage = await asyncio.to_thread(smart_search_usage)
        except Exception as exc:
            log.info("deep research %s: usage of the search sources unknown: %s", chat_id, exc)
            usage = None
        for provider, calls in deep_research.paid_limits(usage, meter.used).items():
            meter.limit(provider, calls)

    return deep_research.LiveDeepResearch(
        **common, search_one=search_one, before_round=before_round, providers=lambda: meter.used
    )


def _dig_live(request: Request, user, chat_id: str, run: dict, common: dict, question_id: str) -> desk.LiveAnswer:
    """The worker of a 补查: on a copy, which tells and keeps nothing by itself."""
    draft = deepcopy(run)
    worker = _deep_live(request, user, chat_id, draft, {**common, "run": draft, "persist": lambda _run: None, "after_done": None})

    async def done(current: dict) -> None:
        # the reply in the chat view has the new text, and no card made from the old one
        from open_webui.utils import message_card

        await message_card.tell(user.id, chat_id, current["id"], None, desk.stored_content(current))

    return deep_research.LiveDig(**{**common, "after_done": done}, worker=worker, question_id=question_id)


def _start(request: Request, user, chat, run: dict, dig: str = "") -> desk.LiveAnswer:
    chat_id = chat.id
    question = run["question"]
    may_write = _may_write_library(request, user)
    images = _ask_images(run, user) if run.get("files") else []

    async def call_model(model_id: str, messages: list[dict], browse: bool = False, attach: bool = True):
        from open_webui.utils.chat import generate_chat_completion

        if run.get("files") and attach:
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
        return plan, _assistant_of(chat_id, choice, bases, default_base)

    async def search(text: str, on_progress=None):
        # the discussion room's evidence pack: the app's own web search, with a second look
        from open_webui.routers import discussions

        return await discussions._search(
            request, user, run["planner"]["model"], text, [],
            budget=desk.RESEARCH_BUDGET_SECONDS, on_progress=on_progress, origin="answer",
            include_candidates=True,
        )

    async def inspect(text: str, background: str):
        return await inspect_host(request, user, text, context=background, mode="answer")

    async def recall(text: str) -> list[dict]:
        from open_webui.utils.memory_index import memories_for_run

        return await memories_for_run(request, user, text)

    async def can_browse(model_id: str) -> bool:
        from open_webui.utils.mode_chats import native_search_models

        return model_id in await native_search_models(request, user, [model_id])

    async def after_done(done: dict):
        await _after_done(request, user, chat_id, done)

    common = {
        "chat_id": chat_id,
        "user_id": user.id,
        "run": run,
        "emit": _emitter(user, chat_id, run["id"]),
        "call_model": call_model,
        "route": route,
        "persist": lambda current: _persist(chat_id, current),
        "after_done": after_done,
    }
    if dig:
        live = _dig_live(request, user, chat_id, run, common, dig)
    elif deep_research.is_deep(run):
        live = _deep_live(request, user, chat_id, run, common)
    else:
        live = desk.LiveAnswer(**common, search=search, inspect=inspect, recall=recall, can_browse=can_browse)
    desk.start_live(live)
    return live


def _check_capacity(user):
    if desk.running_for_user(user.id) >= desk.MAX_RUNNING_PER_USER:
        raise HTTPException(status_code=429, detail=f"已有 {desk.MAX_RUNNING_PER_USER} 个精答在进行，等它们答完再问")


def _check_deep(request: Request, user) -> None:
    """May a 深度研究 start searching now? It is long and heavy: one per person, two in all."""
    if not getattr(request.app.state.config, "ENABLE_WEB_SEARCH", True):
        raise HTTPException(status_code=400, detail="管理员关闭了联网搜索，深度研究用不了")
    if deep_research.running(user.id) >= deep_research.MAX_RUNNING_PER_USER:
        raise HTTPException(status_code=429, detail="已有一个深度研究在查，等它写完再开始")
    if deep_research.running() >= deep_research.MAX_RUNNING:
        raise HTTPException(status_code=429, detail="现在有别人的深度研究在查，过几分钟再开始")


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
    deep: bool = False,
    count: bool = True,
):
    """A page of the user's runs, newest first: ``{items, next, total, live}``. ``next`` is the
    cursor for the page after (``before``), null at the end; ``q`` searches the title, question,
    answer preview and assistant; ``status`` ``live`` (the runs being answered, from memory: no scan
    of the history, what the sidebar badge reads) or ``ended``; ``deep``: only 深度研究. ``total`` comes with the first page
    (``count=false``: not even then — a refresh of the first page while a run goes)."""
    limit = max(1, min(int(limit), PAGE_MAX))
    mine = [chat_id for chat_id, live in LIVE.items() if live.user_id == user.id]
    having = "deep" if deep else None
    if status == "live":
        rows, more = Chats.page_chats_with_meta_key(
            user.id, META_KEY, limit=PAGE_MAX, query=q, include_archived=archived, ids=mine, having=having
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
            having=having,
        )
    total = None
    if not before and count:
        total = len(rows) if status == "live" else Chats.count_chats_with_meta_key(
            user.id, META_KEY, query=q, include_archived=archived, having=having
        ) - (len(mine) if status == "ended" else 0)
    return {
        "items": [_summary(row) for row in rows],
        "next": cursor_of(rows[-1]) if more and rows and status != "live" else None,
        "total": max(0, total) if total is not None else None,
        "live": len(mine),
    }


async def _prepare(request: Request, user, planner_ref: Optional[str], research: bool) -> tuple[dict, bool]:
    """The dispatcher's model and whether it may look things up."""
    models_map, ambiguous = await _models(request, user)
    planner = _resolve_planner(planner_ref, models_map, ambiguous, user)
    web_allowed = bool(research) and bool(getattr(request.app.state.config, "ENABLE_WEB_SEARCH", True))
    return planner, web_allowed


def _open(
    request: Request,
    user,
    *,
    question: str,
    notes: list[dict],
    planner: dict,
    web_allowed: bool,
    local_inspect: bool = False,
    context: Optional[dict] = None,
    chosen: str = "",
    origin: Optional[dict] = None,
    files: Optional[list[dict]] = None,
    deep: bool = False,
    memory: bool = True,
    on_created=None,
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
        notes=notes,
        memory=memory,
    )
    if chosen.startswith(("model:", "builtin:")):
        run["chosen"] = chosen
    if deep:
        run.update({"deep": deep_research.new_deep(), "status": "planning"})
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
            "modelName": "深度研究" if deep else "精答",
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
    notes = await asyncio.to_thread(notes_for, user, question)
    _check_capacity(user)
    return _open(
        request,
        user,
        question=question,
        notes=notes,
        planner=planner,
        web_allowed=web_allowed,
        local_inspect=local_inspect,
        context=clean_context(context),
        origin=origin,
        files=loaded,
    ).id


@router.post("/")
async def create_answer(request: Request, form: CreateForm, user=Depends(get_verified_user)):
    question = desk.clean_text(form.question, desk.QUESTION_MAX_CHARS)
    if not question:
        raise HTTPException(status_code=400, detail="先写下要问的问题")
    context = clean_context(form.context)
    key, submitted = submission(form, question, context)
    existing = _recent.find(user.id, key, submitted)
    if existing:
        return {**_detail(existing, user), "deduplicated": True}

    files = await asyncio.to_thread(_load_files, form.files, user)
    planner, web_allowed = await _prepare(request, user, form.planner, form.research)
    chosen = str(form.assistant or "").strip()[:200]
    chosen = chosen if chosen.startswith(("model:", "builtin:")) else ""
    if form.deep:
        _check_deep(request, user)
    inspect = bool(form.local_inspect) and may_inspect(user) and not form.deep
    effective = digest([question, files, planner, chosen, web_allowed, inspect, context, form.deep, form.memory])
    # a 深度研究 reports on what it finds on the web; the knowledge base and the memories stay out of it
    notes = [] if form.deep else await asyncio.to_thread(notes_for, user, question)
    # No await from this final check through insert/receipt, also for simultaneous clicks.
    existing = _recent.find(user.id, key, submitted, effective)
    if existing:
        return {**_detail(existing, user), "deduplicated": True}
    _check_capacity(user)
    chat = _open(
        request, user, question=question, notes=notes, planner=planner, web_allowed=web_allowed,
        local_inspect=inspect, context=context, chosen=chosen, files=files, deep=form.deep, memory=form.memory,
        on_created=_recent.on_create(user.id, key, submitted, effective),
    )
    return _detail(chat.id, user)


@router.get("/{chat_id}")
async def get_answer(chat_id: str, user=Depends(get_verified_user)):
    return _detail(chat_id, user)


@router.get("/{chat_id}/excerpts")
async def source_excerpts(chat_id: str, user=Depends(get_verified_user)):
    """抽查出处 in 深度研究: what was kept of each page, which the progress events leave out."""
    run = _stored_run(_own(chat_id, user)) or {}
    sources = (run.get("research") or {}).get("sources") or []
    return {"excerpts": {str(source.get("n")): source.get("excerpt") or "" for source in sources}}


class CheckForm(BaseModel):
    # one writing of one answer (src/lib/components/answer/AnswerRun.svelte checkKey)
    key: str = Field(min_length=1, max_length=200)
    verdicts: list[Literal["yes", "no", "unsure"]] = Field(min_length=1, max_length=3)


@router.post("/{chat_id}/check")
async def keep_check(chat_id: str, form: CheckForm, user=Depends(get_verified_user)):
    """抽查出处: what was said so far, for the user's other devices. One said on two at once: the
    further one stands. Nothing is checked here and no model sees it."""
    chat = _own(chat_id, user)
    kept = (chat.meta or {}).get(CHECK_META_KEY) or {}
    if kept.get("key") == form.key and len(kept.get("verdicts") or []) >= len(form.verdicts):
        return kept
    entry = {"key": form.key, "verdicts": list(form.verdicts), "at": desk.now_ms()}
    Chats.set_chat_meta_value_by_id(chat_id, CHECK_META_KEY, entry)
    return entry


@router.post("/{chat_id}/stop")
async def stop_answer(chat_id: str, form: StopForm, user=Depends(get_verified_user)):
    chat = _own(chat_id, user)

    def check_target(run):
        if not form.execution_id or (run or {}).get("executionId") != form.execution_id:
            raise HTTPException(409, "精答已变化，请查看最新状态再决定是否停止")

    live = LIVE.get(chat_id)
    check_target(live.run if live else _stored_run(chat))
    had_worker = live is not None
    if isinstance(live, deep_research.LiveDig):
        # the report is done and stays; what ends is the 补查
        outcome = await mode_stop.request_stop(LIVE, chat_id, live.state_key)
        detail = _detail(chat_id, user)
        return mode_stop.receipt(outcome, detail, ((detail.get("run") or {}).get("deep") or {}).get("dig", {}).get("status"), had_worker=True)
    outcome = await mode_stop.request_stop(LIVE, chat_id, "run")
    detail = _detail(chat_id, user)
    check_target(detail.get("run"))
    return mode_stop.receipt(outcome, detail, (detail.get("run") or {}).get("status"), had_worker=had_worker)


@router.post("/{chat_id}/confirm")
async def confirm_questions(request: Request, chat_id: str, form: ConfirmForm, user=Depends(get_verified_user)):
    """「开始查」: the questions of a 深度研究 as the user left them; the searching starts."""
    _own(chat_id, user)
    if chat_id in LIVE or chat_id in _preparing_retries:
        raise HTTPException(status_code=409, detail="已经开始查了")
    _preparing_retries.add(chat_id)
    try:
        models_map, ambiguous = await _models(request, user)
        # Fresh state and capacity after the yield; no await before registration.
        chat = _own(chat_id, user)
        run = _stored_run(chat)
        if not deep_research.is_deep(run):
            raise HTTPException(status_code=400, detail="这条不是深度研究")
        if chat_id in LIVE or run.get("status") != deep_research.CONFIRMING:
            raise HTTPException(status_code=409, detail="已经开始查了")
        questions = deep_research.confirm_questions(run["deep"], form.questions)
        if not questions:
            raise HTTPException(status_code=400, detail="至少留一个要查的小问题")
        _check_capacity(user)
        _check_deep(request, user)
        _stand_in_gone(run, models_map, ambiguous, user)
        run["assistant"], note = _deep_writer(user, chat_id, run, models_map)
        run["plan"] = {**run["plan"], "note": note}
        run["deep"].update({"questions": questions, "confirmed": True})
        run.update({"status": "researching", "endedAt": None, "error": None})
        _persist(chat_id, run)
        _start(request, user, chat, run)
        return _detail(chat_id, user)
    finally:
        _preparing_retries.discard(chat_id)


class DigForm(BaseModel):
    question: str


@router.post("/{chat_id}/dig")
async def dig_question(request: Request, chat_id: str, form: DigForm, user=Depends(get_verified_user)):
    """「补查这一题」: one question a finished 深度研究 could not fully answer, looked into again."""
    from open_webui.utils import mode_card, mode_illustrate

    _own(chat_id, user)
    if chat_id in LIVE or chat_id in _preparing_retries:
        raise HTTPException(status_code=409, detail="已经在补查了")
    _preparing_retries.add(chat_id)
    try:
        models_map, ambiguous = await _models(request, user)
        # Fresh state and capacity after the yield; no await before registration.
        chat = _own(chat_id, user)
        _settle_interrupted(chat)
        chat = _own(chat_id, user)
        run = _stored_run(chat)
        if not deep_research.is_deep(run):
            raise HTTPException(status_code=400, detail="这条不是深度研究")
        if chat_id in LIVE or run.get("status") != "done":
            raise HTTPException(status_code=409, detail="报告写完后才能补查")
        if mode_card.busy(run.get("card")) or mode_illustrate.busy(run.get("illustration")):
            raise HTTPException(status_code=409, detail="卡片或配图还在做，等它做完再补查")
        _check_capacity(user)
        _check_deep(request, user)
        _stand_in_gone(run, models_map, ambiguous, user)
        try:
            deep_research.begin_dig(run, form.question)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        _persist(chat_id, run)
        _start(request, user, chat, run, dig=form.question)
        return _detail(chat_id, user)
    finally:
        _preparing_retries.discard(chat_id)


def _reopen_deep(run: dict) -> None:
    """A 深度研究 that was stopped, failed or cut off, about to go on from what it has."""
    deep_research.reopen(run)
    run["answer"] = {**(run.get("answer") or {}), "status": "waiting", "error": None, "retry": None, "endedAt": None}
    confirmed, researched = run["deep"]["confirmed"], run["deep"]["researched"]
    run.update({"status": "planning" if not confirmed else "answering" if researched else "researching", "endedAt": None, "error": None})


RESUME_TRIES = 3


async def resume_deep_research(app, delay: float = 15, again: float = 45) -> int:
    """After a restart: the 深度研究 it cut off go on by themselves, from the last round or section
    that was saved. Not the ones a person stopped, nor one that was cut off again and again. One
    whose model cannot be reached yet is tried again a little later, then left to its user.
    Returns how many went on."""
    # the model connections and the search engine first
    await asyncio.sleep(delay)
    resumed = 0
    for turn in range(RESUME_TRIES):
        waiting = False
        for chat_id, user_id, meta in Chats.get_recent_chats_by_meta_key(META_KEY, "deep", since=int(time.time()) - 6 * 3600):
            if chat_id in LIVE or (meta.get(META_KEY) or {}).get("status") not in _CUT_OFF:
                continue
            try:
                went_on = await _resume_deep(app, chat_id, user_id)
                resumed += went_on is True
                waiting = waiting or went_on is None
            except Exception as exc:
                # it reads as interrupted, and the user can have it go on
                log.warning("deep research %s was not resumed: %s", chat_id, getattr(exc, "detail", None) or exc)
        if not waiting or turn == RESUME_TRIES - 1:
            break
        await asyncio.sleep(again)
    if resumed:
        log.info("resumed %d deep research run(s) cut off by the restart", resumed)
    return resumed


_CUT_OFF = {*desk.RUNNING_STATUSES, "interrupted"}


async def _resume_deep(app, chat_id: str, user_id: str) -> Optional[bool]:
    """Whether it went on; None when its model is not there (yet): a research is not quietly
    handed to another model."""
    from open_webui.models.users import Users
    from open_webui.utils.discussion_room import DiscussError, resolve_seat_model
    from open_webui.utils.hermes_agent import _background_request
    from open_webui.utils.user_connections import maybe_migrate_user_connections

    user = Users.get_user_by_id(user_id)
    if user is None or user.role == "pending":
        return False
    request = _background_request(app)
    # as a signed-in request has it: the connections of an older or env-made setup included
    user = maybe_migrate_user_connections(request, user)
    models_map, ambiguous = await _models(request, user)
    chat = _own(chat_id, user)
    run = _stored_run(chat)
    if chat_id in LIVE or not deep_research.is_deep(run) or run.get("status") not in _CUT_OFF:
        return False
    if run["deep"]["resumed"] >= deep_research.MAX_AUTO_RESUMES:
        return False
    try:
        for model_id in {run["planner"]["model"], (run.get("assistant") or {}).get("id") or run["planner"]["model"]}:
            resolve_seat_model(model_id, models_map, ambiguous, user)
    except DiscussError as exc:
        log.info("deep research %s waits for its model: %s", chat_id, exc.detail)
        return None
    _check_capacity(user)
    _check_deep(request, user)
    _reopen_deep(run)
    run["deep"]["resumed"] += 1
    _start(request, user, chat, run)
    return True


@router.post("/{chat_id}/retry")
async def retry_answer(request: Request, chat_id: str, user=Depends(get_verified_user)):
    """Run it again from where it failed, stopped or was cut off: the dispatcher if it never
    decided, else the same assistant answers again. A 深度研究 goes on from what it has."""
    _own(chat_id, user)
    if chat_id in LIVE or chat_id in _preparing_retries:
        raise HTTPException(status_code=409, detail="已经在准备或执行这次精答")
    _preparing_retries.add(chat_id)
    try:
        models_map, ambiguous = await _models(request, user)
        # Fresh owner, state and per-user capacity after the yield; no await before registration.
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
        if deep_research.is_deep(run):
            if run.get("status") == deep_research.CONFIRMING:
                raise HTTPException(status_code=409, detail="先确认要查的小问题")
            _check_deep(request, user)
            _stand_in_gone(run, models_map, ambiguous, user)
            _reopen_deep(run)
            run["deep"]["resumed"] = 0
            _start(request, user, chat, run)
            return _detail(chat_id, user)
        run = dict(run)
        if (run.get("plan") or {}).get("status") != "done":
            run["assistant"] = None
        _stand_in_gone(run, models_map, ambiguous, user)
        run["answer"] = {**(run.get("answer") or {}), "status": "waiting", "content": "", "error": None, "retry": None, "startedAt": None, "endedAt": None}
        run.update({"status": "routing" if not run.get("assistant") else "answering", "endedAt": None, "error": None})
        _start(request, user, chat, run)
        return _detail(chat_id, user)
    finally:
        _preparing_retries.discard(chat_id)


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
        # a report 补查 has changed since goes there once more, as a message of its own
        return await mode_dispatch.report_back(
            request, "answer", chat_id, run, quiet=True, edition=len((run.get("deep") or {}).get("digs") or [])
        )
    except mode_dispatch.ReportError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)


@router.post("/{chat_id}/card")
async def make_card(chat_id: str, user=Depends(get_verified_user)):
    """「生成 HTML 卡片」: the answer's card, designed by AGY from the finished answer."""
    return {"card": start_card(user, chat_id)}


class PictureForm(BaseModel):
    # 「重画」: what should be different this time
    wish: Optional[str] = Field(default=None, max_length=400)


@router.post("/{chat_id}/picture")
async def make_picture(request: Request, chat_id: str, user=Depends(get_verified_user), form: Optional[PictureForm] = None):
    """「生成配图」 / 「重画」: the answer's picture, in the owner's 「手绘万能图」 template."""
    return {"run": start_picture(request, user, chat_id, wish=(form or PictureForm()).wish)}


@router.delete("/{chat_id}")
async def delete_answer(chat_id: str, user=Depends(get_verified_user)):
    _own(chat_id, user)
    if chat_id in LIVE:
        confirmed = await desk.stop_live(chat_id)
        if not confirmed or chat_id in LIVE:
            raise HTTPException(status_code=409, detail="尚未确认任务已结束，记录未删除")
    return {"ok": bool(Chats.delete_chat_by_id_and_user_id(chat_id, user.id))}
