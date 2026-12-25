"""Hermes background-task notifications for HaloWebUI Web Chat.

Hermes's API server is stateless: once a ``/v1/runs`` turn ends it has no channel
back to the browser, so a background process that finishes later (for example a
``reclaude-run.sh`` run launched by hermes) cannot be reported into the chat.
This module closes the loop from the other side: the finished process POSTs to
``/api/v1/hermes/notifications`` and HaloWebUI appends a follow-up user turn to
the chat and starts a normal hermes run for it, so the report streams into the
chat exactly like any other reply (tool chain, AGY post-pass, socket updates,
persistence).

Configuration (environment variables):

- HERMES_AGENT_NOTIFY_TOKEN: shared bearer token the notifier must present.
  The endpoint answers 503 while it is unset.
"""

import asyncio
import hmac
import logging
import os
import re
import time
import uuid
from typing import Any, Callable, Optional

from open_webui.env import SRC_LOG_LEVELS
from open_webui.models.chats import Chats
from open_webui.models.users import Users
from open_webui.socket.main import get_event_emitter
from open_webui.tasks import list_task_ids_by_chat_id

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

HERMES_AGENT_NOTIFY_TOKEN_ENV = "HERMES_AGENT_NOTIFY_TOKEN"
NOTIFICATION_PROMPT_MAX_CHARS = 8000
# mode=display: the runner's own report, shown as the reply (runner caps it near 6000).
NOTIFICATION_CONTENT_MAX_CHARS = 20000
NOTIFICATION_NOTICE_MAX_CHARS = 1000
DEFAULT_REPORT_NOTICE = "[后台任务完成通知]"
CONVERSATION_MESSAGE_LIMIT = 20
RELOAD_EVENT_TYPE = "chat:reload"
# Give the browser a moment to reload the chat (and register the placeholder
# message) before the run starts streaming into it.
RELOAD_SETTLE_SECONDS = 1.0

_DETAILS_BLOCK_RE = re.compile(r"<details\b[^>]*>.*?</details\s*>", re.IGNORECASE | re.DOTALL)
_WHITESPACE_RUN_RE = re.compile(r"[ \t]+")

# The away push of a runner report (usually into the same Telegram chat hermes talks in).
# The report's "↩️ 直接回复…" line is for the page; on Telegram a reply to the push goes on
# in this chat (routers/remote.py). A QUESTION report's push leads with the question itself,
# what the run found under it.
_REPLY_HINT_LINE_RE = re.compile(r"^↩️.*(?:\n|$)", re.MULTILINE)
# Runner quota footers: 「**reclaude 额度**」「**官方 Claude 额度**」「**offiagy 额度**」「**Hermes Codex 额度**」
_QUOTA_FOOTER_LINE_RE = re.compile(r"^\*\*(?:reclaude|官方 Claude|offiagy|Hermes Codex) 额度\*\*.*(?:\n|$)", re.MULTILINE)
_QUESTION_START_RE = re.compile(r"^\s*(?:\*\*)?QUESTION(?:\*\*)?\s*[:：]", re.MULTILINE)
_QUESTION_END_RE = re.compile(r"\n\s*(?:---+|\*\*Obsidian 归档|\*\*runner 提示\*\*)")
PUSH_QUESTION_MAX_CHARS = 8000
PUSH_REPLY_HINT = "↩️ 直接回复这条消息就能答它（接着网页里的这个对话），也可以打开上面的链接在网页里说。"


class HermesNotifyError(Exception):
    """Notification could not be turned into a follow-up turn."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def notify_token_configured() -> bool:
    return bool(os.environ.get(HERMES_AGENT_NOTIFY_TOKEN_ENV, "").strip())


def verify_notify_token(authorization: Optional[str]) -> bool:
    """Constant-time check of ``Authorization: Bearer <token>``."""
    expected = os.environ.get(HERMES_AGENT_NOTIFY_TOKEN_ENV, "").strip()
    if not expected or not authorization:
        return False
    scheme, _, presented = authorization.strip().partition(" ")
    if scheme.lower() != "bearer":
        return False
    return hmac.compare_digest(presented.strip(), expected)


def _history(chat_dict: dict[str, Any]) -> dict[str, Any]:
    history = chat_dict.get("history")
    if not isinstance(history, dict):
        history = {}
        chat_dict["history"] = history
    messages = history.get("messages")
    if not isinstance(messages, dict):
        history["messages"] = {}
    return history


def message_chain(chat_dict: dict[str, Any], leaf_id: Optional[str]) -> list[dict[str, Any]]:
    """Messages from the root down to ``leaf_id`` following ``parentId`` links."""
    messages = _history(chat_dict)["messages"]
    chain: list[dict[str, Any]] = []
    seen: set[str] = set()
    current = leaf_id
    while current and current not in seen:
        message = messages.get(current)
        if not isinstance(message, dict):
            break
        seen.add(current)
        chain.append(message)
        current = message.get("parentId")
    chain.reverse()
    return chain


def find_chat_model(chat_dict: dict[str, Any]) -> Optional[dict[str, Any]]:
    """Model fields of the newest assistant message on the current branch."""
    history = _history(chat_dict)
    for message in reversed(message_chain(chat_dict, history.get("currentId"))):
        if message.get("role") == "assistant" and message.get("model"):
            info = {"model": message["model"]}
            for key in ("modelName", "model_ref", "modelIdx"):
                if message.get(key) is not None:
                    info[key] = message[key]
            return info
    return None


def _plain_text(content: Any) -> str:
    if isinstance(content, list):
        parts = []
        for part in content:
            if isinstance(part, dict) and part.get("type") == "text":
                parts.append(str(part.get("text", "")))
        content = "\n".join(parts)
    text = _DETAILS_BLOCK_RE.sub("", str(content or ""))
    return _WHITESPACE_RUN_RE.sub(" ", text).strip()


def build_conversation_messages(
    chat_dict: dict[str, Any], leaf_id: str, limit: int = CONVERSATION_MESSAGE_LIMIT
) -> list[dict[str, str]]:
    """OpenAI-style ``messages`` for the branch ending at ``leaf_id``.

    Mirrors what the web client sends: the branch's user/assistant turns as
    text. Tool-call ``<details>`` blocks are dropped; hermes keeps its own
    session history and only needs the conversational text.
    """
    chain = message_chain(chat_dict, leaf_id)
    messages = []
    for message in chain:
        role = message.get("role")
        if role not in ("user", "assistant"):
            continue
        text = _plain_text(message.get("content"))
        if role == "assistant" and not text:
            continue
        messages.append({"role": role, "content": text})
    if limit and len(messages) > limit:
        messages = messages[-limit:]
    return messages


_AUTO_ROUND_RE = re.compile(r"-a\d+$")


def report_leaf(chat_dict: dict[str, Any], run_id: str) -> Optional[str]:
    """The message a run's report goes under: the end of the answer version the run was started
    in, which need not be the one on show when it ends (the question was edited or answered
    again meanwhile). The current leaf for a run this chat did not start."""
    history = _history(chat_dict)
    messages, leaf_id = history["messages"], history.get("currentId")
    shown = {message.get("id") for message in message_chain(chat_dict, leaf_id)}
    run_id = (run_id or "").strip()
    while run_id:
        launches = [
            message_id
            for message_id, message in messages.items()
            if isinstance(message, dict)
            and isinstance(message.get("hermes_run"), dict)
            and message["hermes_run"].get("runner_run_id") == run_id
        ]
        if launches:
            if shown.intersection(launches):
                return leaf_id
            cursor = max(launches, key=lambda message_id: messages[message_id].get("timestamp") or 0)
            seen: set[str] = set()
            while cursor not in seen:
                seen.add(cursor)
                children = [child for child in messages[cursor].get("childrenIds") or [] if child in messages]
                if not children:
                    break
                cursor = children[-1]  # as the page does on going to another version
            return cursor
        # A round the runner went on with by itself has no message of its own.
        parent = _AUTO_ROUND_RE.sub("", run_id)
        if parent == run_id:
            break
        run_id = parent
    return leaf_id


def append_follow_up_turn(
    chat_dict: dict[str, Any],
    prompt: str,
    model_info: dict[str, Any],
    *,
    now: Optional[int] = None,
    leaf_id: Optional[str] = None,
) -> tuple[str, str]:
    """Append a user message plus an empty assistant placeholder to the chat.

    Both messages hang off ``leaf_id`` (the current branch leaf, ``history.currentId``), and
    ``currentId`` moves to the placeholder, exactly like the web client does when
    the user sends a prompt. Returns ``(user_message_id, assistant_message_id)``.
    """
    history = _history(chat_dict)
    messages = history["messages"]
    timestamp = int(now if now is not None else time.time())
    leaf_id = leaf_id or history.get("currentId")
    leaf = messages.get(leaf_id) if leaf_id else None

    user_id = str(uuid.uuid4())
    assistant_id = str(uuid.uuid4())

    messages[user_id] = {
        "id": user_id,
        "parentId": leaf_id if isinstance(leaf, dict) else None,
        "childrenIds": [assistant_id],
        "role": "user",
        "content": prompt,
        "timestamp": timestamp,
    }
    assistant: dict[str, Any] = {
        "id": assistant_id,
        "parentId": user_id,
        "childrenIds": [],
        "role": "assistant",
        "content": "",
        "model": model_info["model"],
        "modelName": model_info.get("modelName") or model_info["model"],
        "modelIdx": model_info.get("modelIdx", 0),
        "timestamp": timestamp,
        "done": False,
    }
    if model_info.get("model_ref") is not None:
        assistant["model_ref"] = model_info["model_ref"]
    messages[assistant_id] = assistant

    if isinstance(leaf, dict):
        children = leaf.get("childrenIds")
        if not isinstance(children, list):
            children = []
        if user_id not in children:
            children.append(user_id)
        leaf["childrenIds"] = children

    history["currentId"] = assistant_id
    return user_id, assistant_id


def append_report_turn(
    chat_dict: dict[str, Any],
    notice: str,
    content: str,
    model_info: dict[str, Any],
    *,
    now: Optional[int] = None,
    source: str = "",
    run_id: str = "",
) -> tuple[str, str]:
    """Append the notice as a user message and the report as a finished reply.

    It goes to the answer version the run was started in (:func:`report_leaf`), which
    becomes the one on show; the assistant message is
    complete (``done``) instead of a placeholder for a model turn to fill. The notice
    stays a user message (hermes reads the run id and session from it on the next
    turn) but carries ``hermes_notice``, so the page shows it as a system line
    instead of something the person said.
    """
    timestamp = int(now if now is not None else time.time())
    user_id, assistant_id = append_follow_up_turn(
        chat_dict, notice, model_info, now=timestamp, leaf_id=report_leaf(chat_dict, run_id)
    )
    messages = _history(chat_dict)["messages"]
    messages[user_id]["hermes_notice"] = {
        key: value for key, value in {"source": source, "run_id": run_id}.items() if value
    } or {"source": "runner"}
    messages[assistant_id].update({"content": content, "done": True, "completedAt": timestamp})
    return user_id, assistant_id


def build_follow_up_form_data(
    *,
    model_id: str,
    messages: list[dict[str, str]],
    chat_id: str,
    assistant_message_id: str,
) -> dict[str, Any]:
    """Request body equivalent to the web client's chat completion call."""
    return {
        "stream": True,
        "model": model_id,
        "messages": messages,
        "params": {},
        "features": {
            "html_visual_artifacts": "force",
            "html_visual_surface": "halowebui-web",
        },
        "chat_id": chat_id,
        "id": assistant_message_id,
        # A truthy socket session id is required by the hermes path; events are
        # fanned out to every live socket of the chat owner anyway.
        "session_id": f"hermes-notify:{uuid.uuid4()}",
        "background_tasks": {
            "title_generation": False,
            "tags_generation": False,
            "follow_up_generation": False,
        },
    }


async def start_follow_up_turn(
    request,
    *,
    chat_id: str,
    prompt: str,
    source: str = "",
    answered_elsewhere: bool = False,
    hermes_options: Optional[dict[str, Any]] = None,
    reply_fields: Optional[dict[str, Any]] = None,
    on_persisted: Optional[Callable[[str, str], None]] = None,
    files: Optional[list[dict[str, Any]]] = None,
    max_chars: Optional[int] = None,
) -> dict[str, Any]:
    """Append the notification as a user turn and run hermes for it.

    ``answered_elsewhere``: the caller delivers the reply where the turn was asked (a
    Telegram reply to a push), so the away push stays quiet for it.

    ``hermes_options``: what the chat page would send with the message (``{"dispatch":
    <runner>, "continue_run": <run id>}`` goes back to that run's own session); it is kept on
    the user message as the page keeps it. ``reply_fields`` are set on the new reply (the video
    studio's ``video_task``); ``on_persisted(user_message_id, assistant_message_id)`` runs once
    the turn is saved, before hermes starts. ``files``: attachments of the turn, as the chat
    page sends them (checked by the caller; pictures go along as the message's images);
    ``max_chars``: a longer limit for the prompt than a notification's.

    Raises :class:`HermesNotifyError` with an HTTP status when the chat is
    unknown, has no model to answer with, or is still busy with another run.
    """
    prompt = (prompt or "").strip()
    if not prompt:
        raise HermesNotifyError(422, "prompt is empty")
    if len(prompt) > (max_chars or NOTIFICATION_PROMPT_MAX_CHARS):
        raise HermesNotifyError(422, "prompt is too long")

    chat = Chats.get_chat_by_id(chat_id)
    if chat is None:
        raise HermesNotifyError(404, "chat not found")
    user = Users.get_user_by_id(chat.user_id)
    if user is None:
        raise HermesNotifyError(404, "chat owner not found")

    # Only a turn that is still producing its reply makes the chat busy. A finished
    # reply's post-processing (title/tags, follow-ups) runs as a
    # non-blocking task and used to hold every notice back until it ended (a 409
    # per 30 s retry: about a minute for runs that finish right after launching).
    running = list_task_ids_by_chat_id(chat_id, blocks_completion_only=True)
    if running:
        raise HermesNotifyError(409, "chat is busy with another run; retry later")

    chat_dict = dict(chat.chat or {})
    model_info = find_chat_model(chat_dict)
    if not model_info:
        raise HermesNotifyError(422, "chat has no assistant model to continue with")

    user_message_id, assistant_message_id = append_follow_up_turn(
        chat_dict, prompt, model_info
    )
    turn = _history(chat_dict)["messages"]
    if hermes_options:
        turn[user_message_id]["hermesOptions"] = {"model": "", "provider": "", **hermes_options}
    if reply_fields:
        turn[assistant_message_id].update(reply_fields)
    if files:
        turn[user_message_id]["files"] = list(files)
    if Chats.update_chat_by_id(chat_id, chat_dict, update_title=False) is None:
        raise HermesNotifyError(500, "failed to persist the follow-up turn")
    if on_persisted is not None:
        on_persisted(user_message_id, assistant_message_id)
    if answered_elsewhere:
        from open_webui.utils.presence import answered_elsewhere as quiet_push

        quiet_push(assistant_message_id)

    emitter = get_event_emitter(
        {
            "user_id": user.id,
            "chat_id": chat_id,
            "message_id": assistant_message_id,
        },
        update_db=False,
    )
    try:
        await emitter(
            {
                "type": RELOAD_EVENT_TYPE,
                "data": {
                    "reason": "hermes_notification",
                    "source": source or "",
                    "user_message_id": user_message_id,
                    "message_id": assistant_message_id,
                },
            }
        )
    except Exception as e:  # the turn still runs; the chat is reloaded on next open
        log.warning(f"hermes notification reload event failed for chat {chat_id}: {e}")
    await asyncio.sleep(RELOAD_SETTLE_SECONDS)

    form_data = build_follow_up_form_data(
        model_id=model_info["model"],
        messages=build_conversation_messages(chat_dict, assistant_message_id),
        chat_id=chat_id,
        assistant_message_id=assistant_message_id,
    )
    if hermes_options:
        form_data["hermes_options"] = dict(hermes_options)
    if files:
        form_data["files"] = list(files)
        images = [f for f in files if isinstance(f, dict) and f.get("type") == "image" and f.get("url")]
        if images and form_data["messages"] and form_data["messages"][-1].get("role") == "user":
            form_data["messages"][-1] = {
                "role": "user",
                "content": [{"type": "text", "text": form_data["messages"][-1]["content"]},
                            *({"type": "image_url", "image_url": {"url": f["url"]}} for f in images)],
            }

    # Imported lazily: open_webui.main imports the routers at import time.
    from open_webui.main import chat_completion

    result = await chat_completion(request, form_data, user)
    log.info(
        "hermes notification started follow-up turn chat=%s source=%s message=%s",
        chat_id,
        source or "",
        assistant_message_id,
    )
    return {
        "status": True,
        "chat_id": chat_id,
        "user_message_id": user_message_id,
        "assistant_message_id": assistant_message_id,
        "result": result,
    }



def _delivered_report_turn(chat_dict: dict[str, Any], run_id: str) -> Optional[tuple[str, str]]:
    """(notice id, report id) of the report already shown for `run_id`, if any."""
    run_id = (run_id or "").strip()[:128]
    if not run_id:
        return None
    messages = _history(chat_dict).get("messages") or {}
    for message_id, message in messages.items():
        notice = message.get("hermes_notice") if isinstance(message, dict) else None
        if isinstance(notice, dict) and notice.get("run_id") == run_id:
            children = message.get("childrenIds") or []
            return message_id, (children[0] if children else "")
    return None


def report_push_text(content: str) -> str:
    """A runner report as the away push shows it: the status lines, then the QUESTION
    itself when the run is waiting for an answer, and where to answer."""
    text = _QUOTA_FOOTER_LINE_RE.sub("", _REPLY_HINT_LINE_RE.sub("", content or "")).strip()
    # The headline says who finished and how; the details line (model, session, cost, turns)
    # is for the page.
    header, body = split_report_header(text)
    if header:
        text = f"{header.splitlines()[0]}\n\n{body}".strip()
    questions = list(_QUESTION_START_RE.finditer(text))
    if not questions:
        return text
    head, _, rest = text.partition("\n")
    head = head.strip()
    start = questions[-1].start()
    question = text[start:].strip()
    end = _QUESTION_END_RE.search(question)
    question = question[: end.start()].strip() if end else question
    if len(question) > PUSH_QUESTION_MAX_CHARS:
        question = question[:PUSH_QUESTION_MAX_CHARS].rstrip() + "…"
    # what the run found before it asked, under the question: no need to open the page to decide
    preamble = text[len(head):start].strip()
    detail = f"\n\n—— 说明 ——\n{preamble}" if preamble else ""
    return f"{head}\n\n{question}{detail}\n\n{PUSH_REPLY_HINT}"


async def show_notification_report(
    request,
    *,
    chat_id: str,
    content: str,
    notice: str = "",
    source: str = "",
    run_id: str = "",
    quiet: bool = False,
    push: bool = True,
    max_chars: int = NOTIFICATION_CONTENT_MAX_CHARS,
    session_id: Optional[str] = None,
) -> dict[str, Any]:
    """mode=display: show a finished background run's report as the reply, no model turn.

    The runner already wrote the report (its result.md plus a status line), so a hermes
    turn that only reads the file and retypes it (about two minutes) adds nothing. The
    chat gets the notice as a user message and the report as a finished assistant
    reply; open tabs reload, the chat is marked unread and the away webhook fires, as
    for a finished hermes run. Like a normal reply, its HTML card is made only when the person
    asks for it (utils/message_card.py). Same errors as :func:`start_follow_up_turn`.

    ``push=False``: no away push (the sender already told the person elsewhere, e.g. a team's
    Telegram notice).
    ``max_chars``: in-process callers with longer content (a team's complete result).
    ``session_id``: the socket of the tab the work was started from, so the away push also counts
    that tab as someone looking (presence.has_live_tab) — not only the registered sockets.
    """
    content = (content or "").strip()
    notice = (notice or "").strip() or DEFAULT_REPORT_NOTICE
    if not content:
        raise HermesNotifyError(422, "content is empty")
    if len(content) > max_chars:
        raise HermesNotifyError(422, "content is too long")
    if len(notice) > NOTIFICATION_NOTICE_MAX_CHARS:
        notice = notice[:NOTIFICATION_NOTICE_MAX_CHARS]

    chat = Chats.get_chat_by_id(chat_id)
    if chat is None:
        raise HermesNotifyError(404, "chat not found")
    user = Users.get_user_by_id(chat.user_id)
    if user is None:
        raise HermesNotifyError(404, "chat owner not found")
    chat_dict = dict(chat.chat or {})
    delivered = _delivered_report_turn(chat_dict, run_id)
    if delivered:
        # The notifier re-posts after a timeout even when the report was saved;
        # the second copy would show the same report twice.
        log.info("hermes report for run %s already in chat %s", run_id, chat_id)
        return {
            "status": True,
            "chat_id": chat_id,
            "user_message_id": delivered[0],
            "assistant_message_id": delivered[1],
            "duplicate": True,
        }
    if list_task_ids_by_chat_id(chat_id, blocks_completion_only=True):
        raise HermesNotifyError(409, "chat is busy with another run; retry later")
    model_info = find_chat_model(chat_dict)
    if not model_info:
        raise HermesNotifyError(422, "chat has no assistant model to continue with")
    content = await _show_report_media(
        request, user, chat_id, content,
        run={"run_id": run_id, "runner": source, "platform": "api_server"} if run_id else None,
    )

    user_message_id, assistant_message_id = append_report_turn(
        chat_dict,
        notice,
        content,
        model_info,
        source=(source or "")[:64],
        run_id=(run_id or "")[:128],
    )
    if Chats.update_chat_by_id(chat_id, chat_dict, update_title=False) is None:
        raise HermesNotifyError(500, "failed to persist the report")

    # Imported lazily: hermes_agent pulls in the socket and middleware stack.
    from open_webui.utils.hermes_agent import _schedule_completion_webhook
    from open_webui.utils.hermes_unread import mark_unread

    metadata = {
        "user_id": user.id,
        "chat_id": chat_id,
        "message_id": assistant_message_id,
    }
    if session_id:
        metadata["session_id"] = session_id
    emitter = get_event_emitter(metadata, update_db=False)
    try:
        await emitter(
            {
                "type": RELOAD_EVENT_TYPE,
                "data": {
                    "reason": "hermes_notification",
                    "source": source or "",
                    "user_message_id": user_message_id,
                    "message_id": assistant_message_id,
                },
            }
        )
    except Exception as e:  # the report is saved; the chat shows it on next open
        log.warning(f"hermes report reload event failed for chat {chat_id}: {e}")
    if quiet:
        # The person caused it (a run they stopped) and is looking at the page:
        # no unread mark, no push for a three-line notice.
        return {
            "status": True,
            "chat_id": chat_id,
            "user_message_id": user_message_id,
            "assistant_message_id": assistant_message_id,
        }
    mark_unread(chat_id, user.id)
    if push:
        text = report_push_text(content)
        if source in ("answer", "discuss"):
            label = "精答回答" if source == "answer" else "讨论结论"
            text = f"{label}已送达原对话\n\n{text}"
        _schedule_completion_webhook(
            request,
            user,
            metadata,
            Chats.get_chat_title_by_id(chat_id),
            text,
        )

    log.info(
        "hermes notification shown as a report chat=%s source=%s message=%s",
        chat_id,
        source or "",
        assistant_message_id,
    )
    return {
        "status": True,
        "chat_id": chat_id,
        "user_message_id": user_message_id,
        "assistant_message_id": assistant_message_id,
    }


async def _show_report_media(request, user, chat_id: str, content: str, run: Optional[dict] = None) -> str:
    """The files a report hands over (``MEDIA:<path>``: the video, picture or document the
    run made) fetched from Hermes and shown in place; see hermes_media. The report stays
    as written when Hermes cannot be reached."""
    if "MEDIA:" not in content:
        return content
    from open_webui.utils.hermes_agent import _store_generated_file
    from open_webui.utils.hermes_media import hermes_media_url, localize_media_tags
    from open_webui.utils.hermes_sessions import _connection, resolve_hermes_model

    try:
        model = await resolve_hermes_model(request, user)
        api_root, headers = _connection(request, user, model)
    except Exception as e:
        log.warning(f"hermes report media skipped for chat {chat_id}: {e}")
        return content
    from open_webui.utils.video_library import sample_aware

    metadata = sample_aware({"chat_id": chat_id, "media_origin": "runner", "video_run": run}, content)

    def _store(name, handle, content_type):
        return _store_generated_file(request, user, metadata, name, handle, content_type)

    return await localize_media_tags(content, hermes_media_url(api_root), headers, _store)


# A runner report's first line ("✅ agy 运行 <id> · 已完成") and, when present, its details
# line ("AGY conversation e87… · 1 轮" / "claude-opus · Claude 会话 … · $1.12 · 26 轮 · 4m08s").
_REPORT_HEADLINE_RE = re.compile(r"^\S+\s+(?:官方\s+Claude|\S+)\s+运行\s+\S+\s+·\s+\S")
_REPORT_BODY_START_RE = re.compile(r"^(#|[-*>]|```|<)")


def split_report_header(content: str) -> tuple[str, str]:
    """(header, body) of a runner report; ("", content) when it has no runner header.

    The chat shows the header in the notice line above the report (HermesRunNotice), so the
    designed card leaves it out — the designer used to turn it into a chip row with the run
    id and "AGY conversation …" at the top of every card."""
    lines = (content or "").split("\n")
    if not lines or not _REPORT_HEADLINE_RE.match(lines[0].strip()):
        return "", content
    count = 1
    second = lines[1].strip() if len(lines) > 1 else ""
    if second and not _REPORT_BODY_START_RE.match(second):
        count = 2
    return "\n".join(lines[:count]), "\n".join(lines[count:]).lstrip("\n")


