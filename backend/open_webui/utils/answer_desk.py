"""精答工作台 (answer desk) engine.

One question, answered by the right assistant. A dispatcher model reads a shortlist of the
shared assistant library (utils/assistant_library.py: the user's assistants and the built-in
templates) and, by the library's rules, uses one as it is, upgrades one whose field fits but lacks
what the question needs (a new version, undoable), or creates a new reusable specialist (hidden
from the model menus) when none fits. It also decides whether the question needs fresh facts from
the web. The chosen assistant then answers, streaming to the page.

A run is an ordinary chat with the assistant as its model (so it gets an automatic title, folder
auto-assignment, search and a place in the sidebar, and follow-ups happen in the normal chat),
marked by ``chat.meta.answer_desk`` and ``chat.chat.answerDesk``. Its assistant message's
``content`` is the answer; ``answer_desk`` on that message holds the run: the plan, the
assistant, the web sources and the answer's timings. Live state lives in memory while a run
goes (single worker); events reach the page over the socket (``chat-events`` with
``type: "answer"``).
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import uuid
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

from open_webui.env import GLOBAL_LOG_LEVEL, SRC_LOG_LEVELS
from open_webui.utils.discussion_room import (
    RECALL_TIMEOUT_SECONDS,
    Search,
    _search_with_progress,
    _short_error,
    _user_error,
    detect_lang,
    iterate_completion,
    memory_block,
    now_ms,
    retry_wait,
    strip_think,
    transient_reason,
)
from open_webui.utils import assistant_library as lib
from open_webui.utils.mode_chats import native_search_failed, sources_from_docs
from open_webui.utils.vault_notes import notes_block, notes_tail
from open_webui.utils.local_inspect import inspect_block, inspect_tail
from open_webui.utils.mode_illustrate import picture_summary

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", GLOBAL_LOG_LEVEL))

META_KEY = "answer_desk"
CHAT_KEY = "answerDesk"
MESSAGE_KEY = "answer_desk"

QUESTION_MAX_CHARS = 8000
MAX_RUNNING_PER_USER = 3
PLAN_TIMEOUT_SECONDS = 135  # 辅助决策模型 (up to 60s) and then the dispatcher
ANSWER_TIMEOUT_SECONDS = 300
INSPECT_TIMEOUT_SECONDS = 100
RESEARCH_TIMEOUT_SECONDS = 150
RESEARCH_BUDGET_SECONDS = 135
RESEARCH_MAX_SOURCES = 8
RESEARCH_EXCERPT_CHARS = 2800
DELTA_FLUSH_SECONDS = 0.12
RETRY_DELAYS = (8, 20, 45)

# "planning" and, between runs, "confirming" (waiting for the user) are a 深度研究's (utils/deep_research.py)
RUNNING_STATUSES = {"routing", "inspecting", "planning", "researching", "answering"}
TERMINAL_STATUSES = {"done", "stopped", "error", "interrupted"}


class AnswerError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def clean_text(value: Any, limit: int) -> str:
    return str(value or "").replace("\r\n", "\n").strip()[:limit]


def new_id() -> str:
    return str(uuid.uuid4())


# ---------------------------------------------------------------------------------------------
# The dispatcher: the shared library's rules (utils/assistant_library.py), one unit — the question


UNIT_KEY = "q"
WEB_RULE = (
    'Also give a top-level "web_search": true only when a good answer needs current or real-world facts that may '
    "have changed (news, prices, releases, versions, schedules, recent events, specific products or people); false "
    "for reasoning, writing, coding, maths, explanations of stable knowledge, or anything personal. Also true when the "
    "question hangs on a title or name that could be several works or things (a film, series, song, book, product, person) "
    "and nothing says which: the search settles it."
)
# 「谷雨 讲的什么故事」 (a TV series on air) went to a music assistant, unsearched, to ask which song was meant.
AMBIGUOUS_RULE = (
    "A title or name that could be several works or things belongs to no single field: do not guess one and do not pick an "
    "assistant just to ask back. Pick one that can cover the likeliest meanings; it answers the likeliest and names the others."
)


def plan_messages(
    question: str,
    assistants: list[dict],
    templates: list[dict],
    bases: list[dict],
    *,
    default_base: str,
    may_create: bool,
    web_allowed: bool,
    background: str = "",
    chosen: str = "",
    advice: str = "",
) -> list[dict]:
    rules = [WEB_RULE if web_allowed else 'Web search is off for this question: "web_search" must be false.']
    if advice:
        rules.append(advice)
    if not chosen:
        rules.append(AMBIGUOUS_RULE)
    if chosen:
        rules.append(
            f'The user chose "{chosen}" for this question: it answers. Keep it as it is ("use") unless the question is squarely in '
            'its field and it lacks a reusable capability ("update"); never widen it into another field.'
        )
    return lib.dispatch_messages(
        [{"key": UNIT_KEY, "question": question}],
        assistants,
        templates,
        bases,
        default_base=default_base,
        may_write=may_create,
        lang_hint="Chinese" if detect_lang(question) == "zh" else "the question's language",
        task="精答 (precise answers): one assistant answers the user's question",
        rules=rules,
        extra_fields=', "web_search": true | false',
        background=background,
        max_create=1,
        max_update=1,
    )


def normalize_plan(
    raw: dict,
    assistants: list[dict],
    templates: list[dict],
    bases: list[dict],
    *,
    default_base: str,
    may_create: bool,
    web_allowed: bool,
    chosen: str = "",
    user: Any = None,
) -> dict:
    """The dispatcher's answer for the question: ``{"decision" (see
    assistant_library.normalize_decisions), "reason", "change", "webSearch", "note"}``; raises
    ValueError when nothing usable came back."""
    decisions = lib.normalize_decisions(
        raw,
        [{"key": UNIT_KEY}],
        assistants,
        templates,
        bases,
        default_base=default_base,
        may_write=may_create,
        max_create=1,
        max_update=1,
    )
    decision = decisions.get(UNIT_KEY)
    if chosen and (decision is None or not _is_chosen(decision, chosen)):
        # the user picked the assistant: the dispatcher only decides the rest
        target = next((a for a in assistants if a["ref"] == chosen), None)
        template = lib.builtin_by_ref(chosen) if target is None else None
        gone = lib.gone_assistant(chosen, user) if target is None and template is None else None
        if target is None and template is None and gone is None:
            raise ValueError("选定的助手已经不可用")
        if gone is not None:
            # its model is gone: the dispatcher's model answers with its prompt, this run only
            decision = stand_in_decision(gone, bases, default_base)
        else:
            decision = {
                "action": "use" if target else "template",
                "target": target,
                "template": template,
                "spec": lib.spec_of({}, bases, default_base),
                "reason": "你指定的助手",
                "change": "",
                "note": "",
            }
    if decision is None:
        raise ValueError("调度模型没有给出可用的助手")
    item = raw.get("units")[0] if isinstance(raw.get("units"), list) and raw["units"] and isinstance(raw["units"][0], dict) else raw
    return {
        "decision": decision,
        "action": decision["action"],
        "reason": decision.get("reason") or clean_text(item.get("reason"), 300),
        "change": decision.get("change") or "",
        "webSearch": bool(raw.get("web_search", item.get("web_search"))) and web_allowed,
        "note": decision.get("note") or "",
    }


def stand_in_decision(gone: dict, bases: list[dict], default_base: str) -> dict:
    """A chosen assistant whose model is gone, answered this once by ``default_base`` (the
    dispatcher's model) with the assistant's own prompt; the library is not written."""
    base_name = lib.base_name(bases, default_base)
    gone_name = (gone.get("gone_base") or "").rsplit("::", 1)[-1]
    return {
        "action": "temporary",
        "target": None,
        "template": None,
        "spec": {**gone, "base": default_base},
        "reason": "你指定的助手",
        "change": "",
        "note": f"它的模型 {gone_name} 已不可用，这次由调度模型 {base_name} 按它的设定代答",
    }


# 辅助决策 (utils/decision_model.py): the dispatcher's choices as typed questions over the shortlist.
# "new" (none fits: design or upgrade one) goes to the dispatcher, which writes the assistant.
NEW_KEY = "new"
DECISION_ASSISTANTS = 7
DECISION_TEMPLATES = 4


def _candidate_text(entry: dict) -> str:
    about = entry.get("description") or entry.get("domain") or clean_text(entry.get("prompt"), 160)
    return clean_text(f"{entry.get('name') or entry.get('ref')} — {about}", 300)


def decision_request(
    question: str,
    assistants: list[dict],
    templates: list[dict],
    bases: list[dict],
    *,
    default_base: str,
    web_allowed: bool,
    background: str = "",
    chosen: str = "",
) -> tuple[dict, dict, dict]:
    """(state, questions, keys) for the decision model: which assistant (unless the user chose
    one), which model answers when it is a template or a new one, and whether to search the web.
    ``keys`` maps option keys back to refs and base ids."""
    from open_webui.utils import decision_model as dm

    keys: dict = {"assistant": {}, "base": {}}
    questions: dict = {}
    options: dict = {}
    if not chosen:
        for index, entry in enumerate(assistants[:DECISION_ASSISTANTS], 1):
            keys["assistant"][f"a{index}"] = entry["ref"]
            options[f"a{index}"] = _candidate_text(entry)
        for index, entry in enumerate(templates[:DECISION_TEMPLATES], 1):
            keys["assistant"][f"t{index}"] = entry["ref"]
            options[f"t{index}"] = _candidate_text(entry) + " (template)"
        options[NEW_KEY] = (
            "None of the assistants above can answer this question at all, so a new specialist must be designed first "
            "(slow; choose this only when every listed assistant is clearly outside the question's field)."
        )
        questions["assistant"] = dm.choice(
            "Which assistant should answer `question` (see `background`)? Pick the one whose field fits the question best.", options
        )
    pool = [b for b in bases if b["id"] == default_base] + [b for b in bases if b["id"] != default_base]
    for index, base in enumerate(pool[: dm.MAX_OPTIONS], 1):
        keys["base"][f"m{index}"] = base["id"]
    if len(keys["base"]) >= 2:
        questions["base"] = dm.choice(
            "Which model should write the answer to `question` when the assistant is a template or a new one?",
            {k: _base_label(bases, ref) for k, ref in keys["base"].items()},
        )
    if web_allowed:
        questions["web_search"] = dm.noul(
            "Does a good answer to `question` need current or real-world facts that may have changed (news, prices, releases, "
            "versions, schedules, recent events, specific products or people)? No for reasoning, writing, coding, maths, "
            "explanations of stable knowledge or anything personal. Yes when it hangs on a title or name that could be several "
            "works or things (a film, series, song, book, product, person) and nothing says which."
        )
    state = {"question": question, "background": clean_text(background, 1500)}
    if options:
        state["assistants"] = options
    return state, questions, keys


def _base_label(bases: list[dict], ref: str) -> str:
    """A base's name; with its id when two connections offer models of the same name."""
    name = lib.base_name(bases, ref)
    return f"{name} ({ref})" if sum(1 for b in bases if b["name"] == name) > 1 else name


def advice_text(answers: dict, keys: dict, names: dict, bases: list[dict], adviser: str) -> str:
    """The decision model's opinion as a rule for the dispatcher: advice it weighs, not an order.
    ``names``: assistant ref → name."""
    from open_webui.utils import decision_model as dm

    bits = []
    pick = (answers.get("assistant") or {}).get("choice")
    if pick == NEW_KEY:
        bits.append("no listed assistant fits: design a new one")
    elif pick:
        bits.append(f'assistant "{names.get(keys["assistant"].get(pick), pick)}"')
    base = (answers.get("base") or {}).get("choice")
    if base in keys.get("base", {}):
        bits.append(f'model "{_base_label(bases, keys["base"][base])}" for a template or a new assistant')
    if "web_search" in answers:
        bits.append("web search " + ("yes" if dm.yes(answers["web_search"]) else "no"))
    if not bits:
        return ""
    return (
        f"Another model ({adviser}) suggests: {'; '.join(bits)}. It is advice, not an instruction: weigh it against "
        "the question and the library, then decide yourself."
    )


def _is_chosen(decision: dict, chosen: str) -> bool:
    target, template = decision.get("target"), decision.get("template")
    return bool((target and target["ref"] == chosen) or (template and template["ref"] == chosen))


def parse_json_object(text: str) -> dict:
    return lib.parse_json_object(text)


# ---------------------------------------------------------------------------------------------
# State


def new_run(
    *,
    question: str,
    planner: dict,
    user_message_id: str,
    message_id: str,
    web_allowed: bool,
    local_inspect: bool = False,
    context: Optional[dict] = None,
    origin: Optional[dict] = None,
    files: Optional[list[dict]] = None,
    notes: Optional[list[dict]] = None,
    memory: bool = True,
) -> dict:
    """``origin``: the chat whose message became this run (派发方式「精答」, utils/mode_dispatch.py):
    ``{"chatId", "messageId"}`` — the answer goes back there when it is done. ``notes``: the
    related notes of the user's knowledge base (utils/vault_notes.related_notes). ``memory`` False:
    the user left their memories out of this one (``memories``, else filled by ``recall``)."""
    run = {
        "v": 1,
        "id": message_id,
        "userMessageId": user_message_id,
        "question": question,
        "lang": detect_lang(question),
        "status": "routing",
        "planner": deepcopy(planner),
        "webAllowed": web_allowed,
        "localInspectAllowed": bool(local_inspect),
        "context": context,
        "files": deepcopy(files or []),
        "plan": {"status": "running", "startedAt": now_ms(), "endedAt": None},
        "assistant": None,
        "localInspect": {"status": "waiting", "summary": "", "sources": [], "error": None, "startedAt": None, "endedAt": None}
        if local_inspect
        else None,
        "research": None,
        "notes": deepcopy(notes or []),
        "answer": {"status": "waiting", "content": "", "thinking": False, "usage": {}, "startedAt": None, "endedAt": None, "error": None, "retry": None},
        "startedAt": now_ms(),
        "endedAt": None,
        "error": None,
    }
    if origin:
        run["origin"] = deepcopy(origin)
    if not memory:
        run["memories"] = []
    return run


def public_run(run: dict) -> dict:
    out = deepcopy(run)
    for item in out.get("files") or []:
        item.pop("text", None)
    assistant = out.get("assistant")
    if isinstance(assistant, dict):
        # what was written into the assistant, for 「看看它的设定」; the old prompt stays private
        assistant.pop("before", None)
    if isinstance(out.get("deep"), dict):
        from open_webui.utils.deep_research import public_deep

        public_deep(out)
    return out


def _plain(markdown: str) -> str:
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", markdown or "")
    text = re.sub(r"(\*\*|__|\*|`|~~)", "", text)
    text = re.sub(r"^\s{0,3}(#+|>|[-*+]|\d+\.)\s+", "", text, flags=re.M)
    return re.sub(r"\s+", " ", text).strip()


def summary_meta(run: dict) -> dict:
    from open_webui.utils import deep_research

    assistant = run.get("assistant") or {}
    return {
        "v": 1,
        "status": run.get("status"),
        "question": clean_text(run.get("question"), 200),
        "preview": clean_text(_plain((run.get("answer") or {}).get("content") or ""), 180),
        "assistant": {k: assistant.get(k) for k in ("id", "name", "emoji", "action")} if assistant else None,
        "research": bool((run.get("research") or {}).get("sources")),
        "localInspect": bool((run.get("localInspect") or {}).get("summary")),
        "picture": picture_summary(run.get("illustration")),
        "updatedAt": now_ms(),
        **({"deep": deep_research.summary(run)} if deep_research.is_deep(run) else {}),
    }


def research_block(sources: list[dict]) -> str:
    parts = [
        "Notes gathered from the web for this question. Cite them as [n] right after a claim that relies "
        "on them; they can be incomplete, outdated or wrong, so weigh them:"
    ]
    for source in sources:
        parts.append(f"[{source['n']}] {source.get('title') or source.get('url')} — {source.get('url')}\n{source.get('excerpt') or ''}")
    return "\n\n".join(parts)


def with_attachments(messages: list[dict], files: list[dict], images: list[str]) -> list[dict]:
    """Send the same bounded document text and image payloads to dispatcher and answerer.
    Only references/text are stored; image data is materialized for this run, never persisted.
    """
    from open_webui.utils.discussion_room import _files_block, _with_images

    documents = _files_block({"files": [f for f in files if f.get("type") != "image"]}, sees_images=False, gets_images=False)
    image_count = sum(f.get("type") == "image" for f in files)
    notes = [documents] if documents else []
    if image_count:
        notes.append(
            f"The user attached {image_count} image(s); {len(images)} are included with this message. "
            "If any image is unavailable, say so and do not invent its contents. Prefer an assistant whose base model supports vision."
        )
    out = deepcopy(messages)
    for message in reversed(out):
        if message.get("role") == "user":
            message["content"] = _with_images(message["content"] + "\n\n---\nAttachments (user-provided reference material):\n" + "\n\n".join(notes), images)
            break
    return out


def answer_messages(run: dict, browse: bool = False) -> list[dict]:
    """What the assistant is sent. A saved assistant brings its own system prompt (applied by the
    app when it is called by its id); a temporary one or the dispatcher's fallback gets it here.
    ``browse``: the model can search the web itself (native web search) while answering."""
    assistant = run.get("assistant") or {}
    messages = []
    if not assistant.get("saved") and assistant.get("system"):
        messages.append({"role": "system", "content": assistant["system"]})
    content = run["question"]
    context = run.get("context") or {}
    if context.get("text"):
        title = f"「{context['title']}」" if context.get("title") else ""
        content = (
            f"Background: the user's earlier conversation{title}, which led to this question. Use it to "
            f"understand what they need; answer the question itself.\n\n{context['text']}\n\n---\nQuestion: {content}"
        )
    known = memory_block(run.get("memories") or [])
    if known:
        content = f"{content}\n\n---\n{known}"
    notes = notes_block(run.get("notes") or [])
    if notes:
        content = f"{content}\n\n---\n{notes}"
    local = inspect_block(run.get("localInspect"))
    if local:
        content = f"{content}\n\n---\n{local}"
    sources = (run.get("research") or {}).get("sources") or []
    if sources:
        content = f"{content}\n\n---\n{research_block(sources)}"
    if browse:
        content += (
            "\n\n---\nYou can also search the web yourself when "
            + ("the notes miss something you need; cite those pages as markdown links." if sources else "the question needs current facts; cite the pages as markdown links.")
        )
    messages.append({"role": "user", "content": content})
    return messages


def stored_content(run: dict) -> str:
    """The answer as the chat keeps it: with its picture (结论配图) and its sources listed, since
    the chat view has no panel, then its card (结论卡片)."""
    from open_webui.utils import deep_research
    from open_webui.utils.mode_card import with_card
    from open_webui.utils.mode_dispatch import sources_tail
    from open_webui.utils.mode_illustrate import with_picture

    content = with_picture(((run.get("answer") or {}).get("content") or "").strip(), run.get("illustration"))
    # a 深度研究 reads many more pages than its report cites
    sources = deep_research.cited(run) if deep_research.is_deep(run) else (run.get("research") or {}).get("sources") or []
    if content:
        content += sources_tail(sources) + notes_tail(run.get("notes") or []) + inspect_tail(run.get("localInspect"))
    return with_card(content, run.get("card"))


def card_source(run: dict) -> str:
    """What the answer's card is designed from: the answer and its sources, no picture."""
    return stored_content({**run, "illustration": None, "card": None})


# ---------------------------------------------------------------------------------------------
# Runner


Emit = Callable[[dict], Awaitable[None]]
CallModel = Callable[[str, list[dict]], Awaitable[Any]]


@dataclass
class LiveAnswer:
    chat_id: str
    user_id: str
    run: dict
    emit: Emit
    call_model: CallModel
    # (run) -> (plan, assistant): the dispatcher's decision, carried out (assistant written)
    route: Callable[[dict], Awaitable[tuple[dict, dict]]]
    persist: Callable[[dict], None]
    after_done: Optional[Callable[[dict], Awaitable[None]]] = None
    # (question, on_progress=None) -> {"queries": [...], "docs": [...], "note"?: str}
    search: Optional[Search] = None
    # (question, background) -> {"summary": str, "sources": [...], "model": str}
    inspect: Optional[Callable[[str, str], Awaitable[dict]]] = None
    # (question) -> memory_index.memories_for_run: what is known about the user ([] while 记忆 is off)
    recall: Optional[Callable[[str], Awaitable[list[dict]]]] = None
    # (model id) -> whether it searches the web itself (native web search) when the plan looks things up
    can_browse: Optional[Callable[[str], Awaitable[bool]]] = None
    browse: bool = False
    task: Optional[asyncio.Task] = None
    pending: Optional[dict] = None
    version: int = 0
    retry_delays: tuple = RETRY_DELAYS
    prefetch: Optional[asyncio.Task] = None
    prefetch_started: Optional[int] = None
    prefetch_started_mono: Optional[float] = None
    progress_buffer: dict = field(default_factory=dict)
    # where its status stands, for a stop (补查 of a finished report has one of its own)
    state_key = "run"

    async def send(self, kind: str, **data):
        self.version += 1
        try:
            await self.emit({"type": "answer", "data": {"kind": kind, "chatId": self.chat_id, "runId": self.run["id"], "v": self.version, **data}})
        except Exception:
            log.debug("answer event %s not delivered", kind, exc_info=True)

    async def send_state(self):
        await self.send("state", run=public_run(self.run))

    def save(self):
        try:
            self.persist(self.run)
        except Exception:
            log.exception("could not persist answer %s", self.chat_id)

    def queue_delta(self, offset: int, text: str):
        part = self.pending
        if part is None or offset <= part["o"]:
            self.pending = {"o": offset, "x": text}
        else:
            part["x"] = part["x"][: offset - part["o"]] + text

    async def flush(self):
        if not self.pending:
            return
        part, self.pending = self.pending, None
        await self.send("delta", offset=part["o"], text=part["x"])

    async def _flush_loop(self):
        try:
            while True:
                await asyncio.sleep(DELTA_FLUSH_SECONDS)
                await self.flush()
        except asyncio.CancelledError:
            pass

    # -- steps -------------------------------------------------------------------------------

    async def _route(self):
        run = self.run
        run["status"] = "routing"
        run["plan"] = {"status": "running", "startedAt": now_ms(), "endedAt": None}
        await self.send_state()
        try:
            plan, assistant = await asyncio.wait_for(self.route(run), PLAN_TIMEOUT_SECONDS)
            run["plan"].update(plan)
            run["plan"]["status"] = "done"
        except (asyncio.CancelledError, AnswerError):
            raise
        except Exception as exc:
            # the dispatcher failed: the dispatcher's own model answers, so the question still is
            planner = run["planner"]
            log.info("answer %s: dispatch failed (%s), %s answers directly", self.chat_id, exc, planner["model"])
            run["plan"].update(
                {"status": "error", "action": "direct", "error": _user_error(exc, 200), "reason": f"调度没成功，直接由 {planner['name']} 回答", "webSearch": False}
            )
            assistant = {"id": planner["model"], "name": planner["name"], "emoji": "", "action": "direct", "saved": True, "base": planner["model"], "baseName": planner["name"]}
        run["plan"]["endedAt"] = now_ms()
        run["assistant"] = assistant
        self.save()
        await self.send_state()

    async def _recall(self):
        """The user's 画像 and saved memories, for the assistant that answers (not the dispatcher, which
        writes reusable assistants); without them the answer is what it was."""
        run = self.run
        try:
            run["memories"] = await asyncio.wait_for(self.recall(run["question"]), RECALL_TIMEOUT_SECONDS) or []
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.info("answer %s: memories not read: %s", self.chat_id, _user_error(exc, 120))
            run["memories"] = []
        if run["memories"]:
            await self.send_state()

    async def _inspect(self):
        run = self.run
        local = run["localInspect"]
        if not isinstance(local, dict):
            return
        local.update({"status": "running", "error": None, "startedAt": now_ms(), "endedAt": None})
        if run.get("status") not in {"routing", "researching"}:
            run["status"] = "inspecting"
        try:
            await self.send_state()
            if self.inspect is None:
                raise ValueError("本机只读取证不可用")
            background = (run.get("context") or {}).get("text") or ""
            found = await asyncio.wait_for(self.inspect(run["question"], background), INSPECT_TIMEOUT_SECONDS)
            summary = str((found or {}).get("summary") or "").strip()
            local["summary"] = summary
            local["sources"] = list((found or {}).get("sources") or [])
            if (found or {}).get("model"):
                local["model"] = str(found["model"])
            local["status"] = "skipped" if (found or {}).get("skipped") else ("done" if summary else "empty")
        except asyncio.CancelledError:
            local["status"] = "stopped"
            raise
        except asyncio.TimeoutError:
            local.update({"status": "error", "error": f"超过 {INSPECT_TIMEOUT_SECONDS} 秒没取证完，直接回答"})
        except Exception as exc:
            local.update({"status": "error", "error": _user_error(exc, 200)})
        finally:
            local["endedAt"] = now_ms()
            self.save()
            await self.send_state()

    async def _call_search(self, question: str, on_progress: Optional[Emit] = None) -> dict:
        return await _search_with_progress(self.search, question, on_progress=on_progress)

    async def _on_research_progress(self, event: dict) -> None:
        progress = {}
        if "queries" in event:
            progress["queries"] = [q for q in event["queries"] if q][:6]
        if "found" in event:
            progress["found"] = int(event["found"])
        if "candidates" in event and isinstance(event["candidates"], list):
            clean_candidates = []
            for item in event["candidates"][:12]:
                if not isinstance(item, dict):
                    continue
                url = str(item.get("url") or "").strip()
                if not url:
                    continue
                clean_candidates.append(
                    {
                        "url": url,
                        "title": str(item.get("title") or "").strip()[:120],
                        "snippet": str(item.get("snippet") or "").strip()[:140],
                    }
                )
            if clean_candidates:
                progress["candidates"] = clean_candidates
        if self.prefetch is not None:
            self.progress_buffer.update(progress)
            return
        research = self.run.get("research")
        if research and research["status"] == "running" and any(research.get(key) != value for key, value in progress.items()):
            research.update(progress)
            await self.send_state()

    @staticmethod
    async def _cancel_task(task: Optional[asyncio.Task]) -> None:
        if task is not None:
            if not task.done() and not task.cancelling():
                task.cancel()
            await asyncio.gather(asyncio.shield(task), return_exceptions=True)

    async def _research(self):
        run = self.run
        prefetch, self.prefetch = self.prefetch, None
        research = run["research"] = {
            "status": "running", "queries": [], "sources": [], "error": None,
            "startedAt": (self.prefetch_started if prefetch is not None else None) or now_ms(),
            "endedAt": None,
        }
        if prefetch is not None:
            research.update(self.progress_buffer)
            self.progress_buffer.clear()
        run["status"] = "researching"
        try:
            await self.send_state()
            if prefetch is not None:
                started = self.prefetch_started_mono
                elapsed = max(0.0, asyncio.get_running_loop().time() - started) if started is not None else 0.0
                found = await asyncio.wait_for(prefetch, max(1.0, RESEARCH_TIMEOUT_SECONDS - elapsed))
            else:
                found = await asyncio.wait_for(
                    self._call_search(run["question"], on_progress=self._on_research_progress), RESEARCH_TIMEOUT_SECONDS
                )
            found = found or {}
            research["queries"] = [q for q in found.get("queries") or [] if q][:6]
            research["sources"] = sources_from_docs(found, RESEARCH_MAX_SOURCES, RESEARCH_EXCERPT_CHARS, question=run["question"])
            research["status"] = "skipped" if found.get("skipped") else "done" if research["sources"] else "empty"
            note = str(found.get("note") or "").strip()[:120]
            if note:
                research["note"] = note
        except asyncio.CancelledError:
            research["status"] = "stopped"
            raise
        except asyncio.TimeoutError:
            research.update({"status": "error", "error": f"超过 {RESEARCH_TIMEOUT_SECONDS} 秒没查完，直接回答"})
        except Exception as exc:
            research.update({"status": "error", "error": _user_error(exc, 200)})
        finally:
            await self._cancel_task(prefetch)
            research["endedAt"] = now_ms()
            local = run.get("localInspect")
            if isinstance(local, dict) and local.get("status") == "running":
                run["status"] = "inspecting"
            await self.send_state()

    async def _stream_answer(self):
        answer = self.run["answer"]
        answer.update({"status": "streaming", "startedAt": now_ms(), "content": "", "thinking": False, "retry": None, "error": None})
        await self.send_state()
        raw = ""
        model = self.run["assistant"]["id"]
        messages = answer_messages(self.run, browse=self.browse)
        response = await (self.call_model(model, messages, browse=True) if self.browse else self.call_model(model, messages))
        async for kind, text in iterate_completion(response):
            if kind == "usage":
                answer["usage"] = text
            elif kind == "reasoning":
                if not answer.get("thinking"):
                    answer["thinking"] = True
                    await self.send("answer", answer=_brief(answer))
            elif kind == "content":
                raw += text
                visible = strip_think(raw)
                previous = answer["content"]
                if visible.startswith(previous):
                    if len(visible) > len(previous):
                        self.queue_delta(len(previous), visible[len(previous):])
                else:
                    self.queue_delta(0, visible)
                answer["content"] = visible
                if answer.get("thinking") and visible:
                    answer["thinking"] = False
        answer["content"] = strip_think(raw).strip()
        if not answer["content"]:
            raise ValueError("模型返回了空内容")

    async def _answer(self):
        run = self.run
        run["status"] = "answering"
        answer = run["answer"]
        if self.can_browse is not None and (run.get("plan") or {}).get("webSearch"):
            try:
                self.browse = bool(await self.can_browse(run["assistant"]["id"]))
            except Exception as exc:
                log.info("answer %s: native web search check failed: %s", self.chat_id, exc)
        tries = 0
        while True:
            try:
                await asyncio.wait_for(self._stream_answer(), ANSWER_TIMEOUT_SECONDS)
                break
            except asyncio.CancelledError:
                raise
            except asyncio.TimeoutError:
                raise ValueError(f"超过 {ANSWER_TIMEOUT_SECONDS} 秒没答完")
            except Exception as exc:
                if self.browse:
                    # the model's own web search is what failed: answer again without it
                    log.info("answer %s: failed with native web search (%s), again without", self.chat_id, _short_error(exc)[:120])
                    self.browse = False
                    native_search_failed(run["assistant"]["id"])
                    self.pending = None
                    continue
                reason = transient_reason(exc)
                if not reason or tries >= len(self.retry_delays):
                    raise
                wait = retry_wait(exc, self.retry_delays[tries])
                tries += 1
                answer.update(
                    {
                        "status": "waiting",
                        "thinking": False,
                        "retry": {"n": tries, "of": len(self.retry_delays), "reason": reason, "until": now_ms() + int(wait * 1000), "error": _user_error(exc, 160)},
                    }
                )
                self.pending = None
                await self.send_state()
                await asyncio.sleep(wait)
        await self.flush()
        answer.update({"status": "done", "endedAt": now_ms(), "thinking": False, "retry": None})

    async def run_all(self):
        run = self.run
        run.pop("illustration", None)  # a new answer gets its own picture and card when asked for
        run.pop("card", None)
        flusher = asyncio.create_task(self._flush_loop())
        inspect_task = research_task = recall_task = None
        try:
            try:
                local = run.get("localInspect")
                if isinstance(local, dict) and local.get("status") in {"waiting", "stopped", "running"}:
                    inspect_task = asyncio.create_task(self._inspect())
                if self.recall is not None and "memories" not in run:
                    recall_task = asyncio.create_task(self._recall())
                if not run.get("assistant"):
                    if (
                        run.get("webAllowed") and self.search is not None
                        and (run.get("research") or {}).get("status") not in {"done", "skipped"}
                    ):
                        self.progress_buffer.clear()
                        self.prefetch_started = now_ms()
                        self.prefetch_started_mono = asyncio.get_running_loop().time()
                        self.prefetch = asyncio.create_task(self._call_search(run["question"], on_progress=self._on_research_progress))
                    await self._route()

                needs_research = bool(
                    (run.get("plan") or {}).get("webSearch")
                    and (run.get("research") or {}).get("status") not in {"done", "skipped"}
                )
                if not needs_research and self.prefetch is not None:
                    await self._cancel_task(self.prefetch)
                    self.prefetch = None
                if needs_research and inspect_task is not None:
                    research_task = asyncio.create_task(self._research())
                    await asyncio.gather(inspect_task, research_task)
                elif needs_research:
                    await self._research()
                elif inspect_task is not None:
                    if not inspect_task.done():
                        run["status"] = "inspecting"
                        await self.send_state()
                    await inspect_task
                if recall_task is not None:
                    await recall_task
            finally:
                # Wait for child tasks before settling or saving the run, even when dispatch fails.
                await asyncio.gather(*(
                    self._cancel_task(task) for task in (self.prefetch, inspect_task, research_task, recall_task) if task is not None
                ))
                self.prefetch = None
            await self._answer()
            run["status"] = "done"
        except asyncio.CancelledError:
            run["status"] = "stopped"
            if run.get("plan", {}).get("status") == "running":
                run["plan"].update({"status": "stopped", "endedAt": now_ms()})
            if inspect_task is not None and run["localInspect"].get("status") in {"waiting", "running"}:
                run["localInspect"].update({"status": "stopped", "endedAt": now_ms()})
            self._settle_answer("stopped")
        except Exception as exc:
            log.warning("answer %s failed: %s", self.chat_id, exc)
            run["status"] = "error"
            run["error"] = _user_error(exc, 300)
            if run.get("plan", {}).get("status") == "running":
                run["plan"].update({"status": "error", "error": run["error"], "endedAt": now_ms()})
            if isinstance(run.get("localInspect"), dict) and run["localInspect"].get("status") == "running":
                run["localInspect"].update({"status": "error", "error": run["error"], "endedAt": now_ms()})
            self._settle_answer("error", run["error"])
        finally:
            flusher.cancel()
            try:
                await self.flush()
            except Exception:
                pass
            run["endedAt"] = now_ms()
            self.save()
            await self.send_state()
            await self.send("end", status=run["status"])
            if LIVE.get(self.chat_id) is self:
                LIVE.pop(self.chat_id)
            if run["status"] == "done" and self.after_done is not None:
                try:
                    await self.after_done(run)
                except Exception:
                    log.exception("answer %s after-done hook failed", self.chat_id)

    def _settle_answer(self, status: str, error: Optional[str] = None):
        answer = self.run["answer"]
        if answer.get("status") in {"streaming", "waiting"} and (answer.get("startedAt") or answer.get("retry")):
            answer.update({"status": status, "endedAt": now_ms(), "thinking": False, "retry": None})
            if error:
                answer["error"] = error


def _brief(answer: dict) -> dict:
    return {k: answer.get(k) for k in ("status", "thinking", "startedAt", "endedAt", "usage", "error", "retry")}


LIVE: dict[str, LiveAnswer] = {}


def running_for_user(user_id: str) -> int:
    return sum(1 for live in LIVE.values() if live.user_id == user_id)


def start_live(live: LiveAnswer) -> LiveAnswer:
    from open_webui.tasks import create_task
    from open_webui.utils.mode_stop import settle_cancelled

    LIVE[live.chat_id] = live
    task_id, task = create_task(live.run_all(), id=f"answer-{live.chat_id}", owner_id=live.user_id, kind="answer")
    live.run["executionId"] = task_id
    live.task = task
    task.add_done_callback(lambda t: settle_cancelled(LIVE, live, getattr(live, live.state_key), t))
    return live


async def stop_live(chat_id: str) -> bool:
    """Compatibility for Task Inbox: only a terminal local worker is acknowledged."""
    from open_webui.utils.mode_stop import request_stop

    return await request_stop(LIVE, chat_id, getattr(LIVE.get(chat_id), "state_key", "run")) in {"stopped", "ended"}
