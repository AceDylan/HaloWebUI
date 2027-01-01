"""「精答」 and 「讨论」 from a chat: the message — with what was said before it — is asked another
way, and the result comes back into the chat.

The chat's Hermes 派发方式 「精答」 / 「讨论」 (``hermes_options.dispatch`` ``"answer"`` /
``"discuss"``) lands here instead of a Hermes run, as 「协作台」 lands in agent_team_dispatch:

- the message becomes a 精答 run / a 讨论台 discussion in a chat of its own (listed on the 精答 /
  讨论台 page, as one started there): the conversation before the message is its
  background (the dispatcher and every seat read it), the message's files are passed to both 精答 and the discussion;
- the history lists this chat for it, marked 精答 / 讨论 (``meta.mode_dispatch`` here, the run's
  chat carries ``meta.dispatched_from`` and is listed on its own page only), as a 协作台 team's
  chat stands for the team;
- this chat's reply finishes at once (no model turn) and carries ``mode_dispatch: {kind,
  chat_id}``, which the page shows as a live card (ModeDispatchCard);
- once the answer / the conclusion is written it comes back into this chat as a finished reply
  under a notice line, like a runner's report, so the conversation carries on with it (the next
  Hermes turn reads it). A chat busy answering something else gets it as soon as it is free.
"""

import asyncio
import logging
import time
from typing import Any, Optional

from open_webui.models.chats import DISPATCHED_FROM_META_KEY, Chats
from open_webui.utils.dispatch_files import conversation_file_ids, message_file_ids as message_file_ids
from open_webui.utils.mode_card import block

log = logging.getLogger(__name__)

MODES: dict[str, dict] = {
    "answer": {"label": "精答", "page": "/answer", "notice": "[精答结果]"},
    "discuss": {"label": "讨论", "page": "/discuss", "notice": "[讨论结论]"},
}
DEFAULT_TITLES = {"", "New Chat", "新对话", "新聊天"}
# chat.meta of a chat that handed messages over: the kinds (["answer", "discuss"]), for its mark
# in the history (utils/chat_kinds.py)
CHAT_META_KEY = "mode_dispatch"
# what a run's chat keeps of the run, per kind (the message key holding the run, with ``origin``)
RUN_KEYS = {"answer": "answer_desk", "discuss": "discussion_room"}
BACKFILL_LIMIT = 200
# what the run reads of the conversation before the message
CONTEXT_TURNS = 10
CONTEXT_TURN_CHARS = 2000
CONTEXT_CHARS = 8000
# the result as a reply: whole up to this size (the chat's next Hermes turn reads it)
REPORT_CONTENT_MAX_CHARS = 60000
REPORT_POST_MAX_CHARS = REPORT_CONTENT_MAX_CHARS + 4000
# a chat busy answering something else is tried again, for about ten minutes
RETRY_SECONDS = 15
RETRY_LIMIT = 40

_background: set = set()
# reports on their way into a chat, by run ("<kind>:<chat id>:<run id>")
_delivering: dict[str, asyncio.Task] = {}
_backfilled: set[str] = set()
# run chat id → the socket of the tab the message was sent from (in memory: only a hint for the
# away push, so a tab whose socket is not registered still counts as someone looking)
_sessions: dict[str, str] = {}


class ReportError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def conversation_of(messages: Any) -> tuple[str, str]:
    """(the user's own words in the last message, what was said before it as background)."""
    from open_webui.utils.agent_team_dispatch import split_conversation

    ask, lines = split_conversation(messages, turns=CONTEXT_TURNS, each=CONTEXT_TURN_CHARS, total=CONTEXT_CHARS)
    return ask, "\n\n".join(lines)


def mark_chat(chat_id: str, kind: str) -> None:
    """The chat handed a message to ``kind``: the history marks it so (it stands for the run)."""
    chat = Chats.get_chat_by_id(chat_id)
    if chat is None:
        return
    handed = (chat.meta or {}).get(CHAT_META_KEY)
    handed = [k for k in handed if k in MODES] if isinstance(handed, list) else []
    if kind not in handed:
        Chats.set_chat_meta_value_by_id(chat_id, CHAT_META_KEY, [*handed, kind])


def _origin_of(chat_json: Any) -> tuple[Optional[str], Optional[str]]:
    """(kind, the chat it was sent from) of a run's chat, from the run kept on its messages."""
    history = chat_json.get("history") if isinstance(chat_json, dict) else None
    messages = history.get("messages") if isinstance(history, dict) else None
    for message in messages.values() if isinstance(messages, dict) else []:
        if not isinstance(message, dict):
            continue
        for kind, key in RUN_KEYS.items():
            run = message.get(key)
            origin = run.get("origin") if isinstance(run, dict) else None
            if isinstance(origin, dict) and origin.get("chatId"):
                return kind, str(origin["chatId"])
    return None, None


def backfill(user_id: str) -> int:
    """Runs sent from a chat before their chats were marked (they showed in the history next to
    the chat they came from): marked now, once per user and process. Returns how many."""
    if user_id in _backfilled:
        return 0
    _backfilled.add(user_id)
    found: list[tuple[str, str, str]] = []
    try:
        rows = Chats.get_unmarked_runs_with_origin(user_id, list(RUN_KEYS.values()), limit=BACKFILL_LIMIT)
        for chat_id, chat_json in rows:
            kind, origin_id = _origin_of(chat_json)
            # a run whose chat is gone stays in the history: nothing else stands for it there
            if kind and origin_id and origin_id != chat_id and Chats.get_chat_by_id_and_user_id(origin_id, user_id):
                found.append((chat_id, kind, origin_id))
        for chat_id, kind, origin_id in found:
            Chats.set_chat_meta_value_by_id(chat_id, DISPATCHED_FROM_META_KEY, origin_id)
            mark_chat(origin_id, kind)
    except Exception:  # noqa: BLE001 — the list reads as before
        log.exception("mode dispatch: marking earlier runs of %s failed", user_id)
        return 0
    if found:
        log.info("mode dispatch: marked %d earlier runs of %s", len(found), user_id)
    return len(found)


def card_text(kind: str, *, error: Optional[str] = None, files: int = 0) -> str:
    """The reply's words (what Hermes reads on the next turn, and what shows without the card)."""
    label = MODES[kind]["label"]
    if error:
        return f"没能交给{label}：{error}"
    if kind == "answer":
        extra = f"，附带的 {files} 个文件会一起交给助手" if files else ""
        return (f"🎯 已交给精答：调度器在挑最合适的助手来回答{extra}。"
                "进度在下面的卡片里，答完后回答会发回这个对话。")
    extra = f"，附带的 {files} 个文件会放上讨论桌" if files else ""
    return (f"💬 已交给讨论台：主持人先按问题安排怎么讨论、谁参加{extra}，最后写结论。"
            "进度在下面的卡片里，结论写好后会发回这个对话。")


async def run_mode_dispatch(request, form_data: dict, user, metadata: dict, model_id: str, kind: str) -> dict:
    """The chat's message → a 精答 run / a discussion. Finishes the reply at once (no model turn)."""
    from fastapi import HTTPException

    from open_webui.socket.main import get_event_emitter
    from open_webui.tasks import create_task
    from open_webui.utils.hermes_agent import is_temporary_chat_id

    chat_id, message_id = metadata["chat_id"], metadata["message_id"]
    emitter = get_event_emitter(metadata)
    ask, background = conversation_of(form_data.get("messages"))
    files = conversation_file_ids(metadata, form_data.get("messages"))
    label = MODES[kind]["label"]

    async def handler():
        run_chat_id = None
        error = None
        if is_temporary_chat_id(chat_id):
            error = "临时对话不保存，结果没处发回；关掉临时对话再试"
        elif not ask:
            error = f"{label}要一个写出来的问题，光有附件不够" if files else "消息是空的"
        else:
            try:
                title = (Chats.get_chat_title_by_id(chat_id) or "").strip()
                context = {"text": background, "title": "" if title in DEFAULT_TITLES else title, "chat_id": chat_id}
                origin = {"chatId": chat_id, "messageId": message_id}
                if kind == "answer":
                    from open_webui.routers import answers

                    run_chat_id = await answers.open_for_chat(request, user, question=ask, context=context, origin=origin, files=files)
                else:
                    from open_webui.routers import discussions

                    run_chat_id = await discussions.open_for_chat(
                        request, user, question=ask, context=context, origin=origin, files=files
                    )
            except HTTPException as exc:
                error = str(exc.detail)
            except Exception as exc:  # noqa: BLE001
                log.exception("mode dispatch (%s) failed", kind)
                error = type(exc).__name__
        if run_chat_id:
            try:
                mark_chat(chat_id, kind)
            except Exception:  # noqa: BLE001
                log.warning("mode dispatch: could not mark the chat", exc_info=True)
        if run_chat_id and metadata.get("session_id"):
            _sessions[run_chat_id] = str(metadata["session_id"])
        content = card_text(kind, error=error, files=len(files))
        fields: dict = {"content": content, "done": True, "completedAt": int(time.time()), "model": model_id}
        if run_chat_id:
            fields["mode_dispatch"] = {"kind": kind, "chat_id": run_chat_id}
        if error:
            fields["error"] = {"content": content}
        try:
            Chats.upsert_message_to_chat_by_id_and_message_id(chat_id, message_id, fields)
        except Exception:  # noqa: BLE001
            log.warning("mode dispatch: could not save the reply", exc_info=True)
        data = dict(fields)
        if run_chat_id:
            try:  # a new chat is named after its question (no model turn ran to name it)
                data["title"] = Chats.get_chat_title_by_id(chat_id)
            except Exception:  # noqa: BLE001
                pass
        try:
            await emitter({"type": "chat:completion", "data": data})
            if data.get("title"):
                # the sidebar reads its list again: the chat's new name and its 精答 / 讨论 mark
                await emitter({"type": "chat:title", "data": data["title"]})
        except Exception:  # noqa: BLE001
            log.debug("mode dispatch: reply emit failed", exc_info=True)
        if run_chat_id:
            # and into a folder (对话分组), as an ordinary chat is at this turn
            from open_webui.utils.mode_chats import schedule_chat_metadata

            asks = [m for m in (form_data.get("messages") or []) if isinstance(m, dict) and m.get("role") == "user"]
            schedule_chat_metadata(request, user, chat_id, model_id=model_id,
                messages=[{"role": "user", "content": ask}], message_id=message_id,
                user_message_count=max(1, len(asks)))

    task_id, _ = create_task(handler(), id=chat_id, owner_id=user.id, kind="dispatch")
    return {"status": True, "task_id": task_id}


# --- 方式 with any model --------------------------------------------------------------------------

# The composer's 方式 (ModePicker) that work with every model: they ask the message another way and
# never run the model picked. 自动 may answer with Hermes itself, so it stays with Hermes models
# (run_hermes_agent), as the runners do.
ANY_MODEL_DISPATCHES = ("answer", "discuss", "team")


def chat_mode_for_model(form_data: Any, model: Any) -> Optional[str]:
    """``"answer"`` / ``"discuss"`` / ``"team"`` when a message to a model other than Hermes was
    sent with that 方式 (``hermes_options.dispatch``; a message that starts with a command of its own
    is not handed over — the same rule as with Hermes). None for a Hermes model, which hands over in
    run_hermes_agent, and for anything else (no 方式, 自动, a runner): an ordinary turn."""
    from open_webui.utils.hermes_agent import _mode_dispatch, is_hermes_agent_model

    if not isinstance(form_data, dict):
        return None
    if is_hermes_agent_model(model) or is_hermes_agent_model(form_data.get("model")):
        return None
    mode = _mode_dispatch(form_data)
    return mode if mode in ANY_MODEL_DISPATCHES else None


async def run_chat_mode_dispatch(request, form_data: dict, user, metadata: dict, model: Any) -> Optional[dict]:
    """The chat completion of a model other than Hermes, before anything runs for a model turn (web
    search, knowledge, image generation, a multi-model discussion — the 方式 wins over that too): a
    message sent with 精答 / 讨论 / 协作 is handed over as from Hermes, the reply finishes at once
    and carries ``mode_dispatch`` / ``team_dispatch`` for its live card. Returns what the request
    returns (``{"status", "task_id"}``), or None for an ordinary turn — also when the request has no
    chat message to answer into (no socket, chat or message id), as run_hermes_agent does."""
    mode = chat_mode_for_model(form_data, model)
    if mode is None:
        return None
    if not (metadata.get("session_id") and metadata.get("chat_id") and metadata.get("message_id")):
        return None
    from open_webui.utils.html_visual_prompt import compact_html_cards_in_history

    # what the run reads of the conversation: earlier replies without their visual cards, as a
    # model turn reads it (process_chat_payload)
    form_data["messages"] = compact_html_cards_in_history(form_data.get("messages"))
    model_id = form_data.get("model")
    if mode == "team":
        from open_webui.utils.agent_team_dispatch import run_team_dispatch

        return await run_team_dispatch(request, form_data, user, metadata, model_id)
    return await run_mode_dispatch(request, form_data, user, metadata, model_id, mode)


# --- the result, back into the chat -----------------------------------------------------------------

def _quote(text: Any, limit: int = 60) -> str:
    line = " ".join(str(text or "").split())
    return line[:limit] + ("…" if len(line) > limit else "")


def sources_tail(sources: list[dict]) -> str:
    lines = [f"{s['n']}. [{s.get('title') or s['url']}]({s['url']})" for s in sources if s.get("url")]
    return "\n\n---\n**资料来源**\n\n" + "\n".join(lines) if lines else ""


def result_content(kind: str, run: dict, *, picture: bool = True) -> str:
    """The answer / the conclusion of a finished run as Markdown, with its sources and (unless
    ``picture`` is False) its picture, without its card."""
    plain_run = {**run, "card": None, **({} if picture else {"illustration": None})}
    if kind == "answer":
        from open_webui.utils import answer_desk as desk

        return desk.stored_content(plain_run).strip()
    from open_webui.utils import discussion_room as room

    return room.stored_content(plain_run, tail=sources_tail(room.research_sources(run))).strip()


def report_of(kind: str, chat_id: str, run: dict) -> tuple[str, str, str]:
    """(notice, content, run id) of a finished run, as its chat of origin shows it. The notice is
    what Hermes reads on the next turn: what was asked, who answered, where the run is."""
    question = _quote(run.get("question"))
    if kind == "answer":
        assistant = run.get("assistant") or {}
        name = f"{assistant.get('emoji') or ''}{assistant.get('name') or '助手'}".strip()
        web = "（查了网上的资料）" if (run.get("research") or {}).get("sources") else ""
        notice = f"{MODES[kind]['notice']} 「{question}」由「{name}」回答{web}，下面是它的回答。精答：/answer/{chat_id}"
    else:
        from open_webui.utils import discussion_room as room

        seats = [s.get("label") or s.get("name") or "" for s in run.get("seats") or []]
        mode = room.MODES.get(run.get("mode") or "", {}).get("label") or "讨论"
        moderator = ((run.get("conclusion") or {}).get("name") or (run.get("moderator") or {}).get("name") or "主持人")
        notice = (f"{MODES[kind]['notice']} 「{question}」：{len(seats)} 个模型{mode}（{'、'.join(seats)}），"
                  f"下面是 {moderator} 整理的结论。讨论台：/discuss/{chat_id}")
        if (run.get("adapt") or {}).get("kind") == "agreed":
            notice += " · 第一轮说法一致，没有开第二轮"
        if run.get("critique"):
            by = (run["critique"].get("model") or "").strip()
            notice = (f"{MODES[kind]['notice']} 「{question}」：{len(seats)} 个模型挑毛病（{'、'.join(seats)}），只找"
                      f"{f' {by} ' if by else '前面'}那条回答的错误和遗漏，下面是 {moderator} 合并的结果。讨论台：/discuss/{chat_id}")
    if kind == "answer":
        base = assistant.get("baseName") or assistant.get("base")
        if base:
            notice += f" · 作答模型 {base}"
    else:
        stand_in = (run.get("conclusion") or {}).get("standIn")
        if stand_in:
            orig = (stand_in.get("for") if isinstance(stand_in, dict) else None) or (run.get("moderator") or {}).get("name")
            notice += f" · 替 {orig} 代写" if orig and orig != moderator else " · 代写结论"
    if (run.get("localInspect") or {}).get("status") == "done":
        notice += " · 已使用本机取证"
    content = result_content(kind, run)
    if len(content) > REPORT_CONTENT_MAX_CHARS:
        content = content[:REPORT_CONTENT_MAX_CHARS].rstrip() + f"\n\n…（太长了，后面的部分请到{MODES[kind]['label']}页看）"
    # its card (结论卡片) whole after the text, as long as the reply still fits
    card = block(run.get("card"))
    if card and content and len(content) + len(card) + 2 <= REPORT_POST_MAX_CHARS:
        content = f"{content}\n\n{card}"
    return notice[:900], content, f"{kind}:{chat_id}:{run.get('id') or ''}"[:128]


async def report_back(request, kind: str, chat_id: str, run: dict, *, quiet: bool = False, edition: int = 0) -> dict:
    """The answer / conclusion of the run in ``chat_id`` into the chat it was dispatched from (once
    per run). ``quiet``: the user asked for it and is looking (no unread mark, no push). ``edition``: the
    text was changed since (补查 of a 深度研究); each edition goes there once."""
    from open_webui.utils.hermes_notify import HermesNotifyError, show_notification_report

    origin = run.get("origin") or {}
    origin_id = str(origin.get("chatId") or "")
    source = Chats.get_chat_by_id(chat_id)
    if not origin_id or source is None or Chats.get_chat_by_id_and_user_id(origin_id, source.user_id) is None:
        raise ReportError(404, "派发它的那个对话已经不在了")
    notice, content, run_id = report_of(kind, chat_id, run)
    if not content:
        raise ReportError(409, "还没有可以放进对话的内容")
    if edition:
        run_id = f"{run_id}:{edition}"
    try:
        result = await show_notification_report(
            request,
            chat_id=origin_id,
            content=content,
            notice=notice,
            source=kind,
            run_id=run_id,
            quiet=quiet,
            max_chars=REPORT_POST_MAX_CHARS,
            session_id=_sessions.get(chat_id),
        )
    except HermesNotifyError as exc:
        if exc.status_code == 409:
            raise ReportError(409, "这个对话正在回答别的问题，等它答完再试") from exc
        raise ReportError(exc.status_code if exc.status_code in (404, 422) else 502,
                          f"没能放进对话：{exc.detail}") from exc
    from open_webui.utils.team_chats import emit_chat_event

    Chats.set_chat_meta_value_by_id(chat_id, "dispatch_report", {
        "run_id": run.get("id"), "message_id": result.get("assistant_message_id"), "chat_id": origin_id,
        **({"edition": edition} if edition else {})})
    await emit_chat_event(source.user_id, chat_id, kind, {"kind": "delivery"})
    _sessions.pop(chat_id, None)
    return {**({"message_id": result["assistant_message_id"]} if result.get("assistant_message_id") else {}), "chat_id": origin_id, "posted": not result.get("duplicate"), "duplicate": bool(result.get("duplicate"))}


def report_back_later(request, kind: str, chat_id: str, run: dict) -> None:
    """report_back after the run's own wrap-up, tried again while the chat is busy."""

    async def go():
        for _ in range(RETRY_LIMIT):
            try:
                await report_back(request, kind, chat_id, run)
                return
            except ReportError as exc:
                if exc.status_code != 409:
                    log.info("mode dispatch: %s %s not reported back: %s", kind, chat_id, exc.detail)
                    return
            except Exception:  # noqa: BLE001
                log.exception("mode dispatch: reporting %s %s back failed", kind, chat_id)
                return
            await asyncio.sleep(RETRY_SECONDS)
        log.info("mode dispatch: %s %s not reported back, the chat stayed busy", kind, chat_id)

    task = asyncio.create_task(go())
    _background.add(task)
    task.add_done_callback(_background.discard)
    key = f"{kind}:{chat_id}:{run.get('id') or ''}"
    _delivering[key] = task
    task.add_done_callback(lambda _t: _delivering.pop(key, None))


async def amend_report(kind: str, chat_id: str, run: dict, written: str, section: str) -> bool:
    """Add ``section`` (参与者复核) to the reply a run already became in its chat of origin: right under
    the text it checks (``written``), else, when the reply was edited since, at its end. A reply that is
    gone, was stopped or has the section stays as it is. Whether it was added."""
    from open_webui.utils import message_card
    from open_webui.utils.hermes_notify import _delivered_report_turn

    origin_id = str((run.get("origin") or {}).get("chatId") or "")
    source = Chats.get_chat_by_id(chat_id)
    chat = Chats.get_chat_by_id_and_user_id(origin_id, source.user_id) if origin_id and source is not None else None
    if chat is None:
        return False
    delivered = _delivered_report_turn(chat.chat or {}, f"{kind}:{chat_id}:{run.get('id') or ''}"[:128])
    reply = (((chat.chat or {}).get("history") or {}).get("messages") or {}).get(delivered[1] if delivered else "") or {}
    current = str(reply.get("content") or "")
    if not current or section in current or reply.get("stoppedByUser"):
        return False
    content = current.replace(written, f"{written}\n\n{section}", 1) if written and written in current else f"{current.rstrip()}\n\n{section}"
    # (no await between the read above and this write; the user may have gone on: the chat stays where it is)
    if Chats.upsert_message_to_chat_by_id_and_message_id(
        origin_id, delivered[1], {"content": content}, guard_stopped=True, set_current=False, require_existing=True
    ) is None:
        return False
    await message_card.tell(source.user_id, origin_id, delivered[1], None, content)
    return True


def amend_report_later(kind: str, chat_id: str, run: dict, written: str, section: str) -> None:
    """amend_report once the report is in (it may still wait for the chat to be free)."""

    async def go():
        delivery = _delivering.get(f"{kind}:{chat_id}:{run.get('id') or ''}")
        if delivery is not None:
            await asyncio.wait({delivery})
        try:
            await amend_report(kind, chat_id, run, written, section)
        except Exception:  # noqa: BLE001 — the conclusion is there; its page has the check
            log.exception("mode dispatch: the check of %s %s did not reach the chat", kind, chat_id)

    task = asyncio.create_task(go())
    _background.add(task)
    task.add_done_callback(_background.discard)
