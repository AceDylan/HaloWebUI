"""「交给协作台」 from a chat: the message — with what was said before it and its attachments —
becomes a 协作台 team's goal, the reply is a live team card, and the team's result comes back into
this chat when it is done (agent_team_outputs.concluded).

The chat's Hermes 派发方式 「协作台」 (``hermes_options.dispatch == "team"``) lands here instead of
a Hermes run: no model turn. The team starts planning at once with 直接开始 (it runs without an
approval step when every member has a runner; otherwise the card asks for the approval), and the
reply carries ``team_dispatch: {team_id}`` for the card.
"""

import logging
import re
import time
from pathlib import Path
from typing import Any, Optional

from open_webui.models.agent_teams import AgentTeams
from open_webui.models.chats import Chats
from open_webui.utils.vault_notes import with_goal_notes
from open_webui.utils.agent_teams import (
    ENABLE_AGENT_TEAMS,
    GOAL_MAX_CHARS,
    AssistantAccess,
    TeamsError,
    default_title,
    hermes_target,
    start_planning,
)
from open_webui.utils.team_chats import card_text
from open_webui.utils.dispatch_files import conversation_file_ids

log = logging.getLogger(__name__)

CONTEXT_MESSAGES = 6          # earlier turns the team sees
CONTEXT_MESSAGE_CHARS = 1200  # of each
CONTEXT_CHARS = 4000          # of all of them together


def _text(content: Any) -> str:
    """The text of a chat message's content (a string or a list of parts)."""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = [str(p.get("text") or "") for p in content if isinstance(p, dict) and p.get("type") == "text"]
        return "\n".join(p for p in parts if p).strip()
    return ""


def split_conversation(
    messages: Any, *, turns: int = CONTEXT_MESSAGES, each: int = CONTEXT_MESSAGE_CHARS, total: int = CONTEXT_CHARS
) -> tuple[str, list[str]]:
    """(the user's own words in the last user message, what was said before it): the earlier turns
    as 「用户：」 / 「Hermes：」 lines, oldest first — the newest ``turns`` of them, each cut at
    ``each`` characters, ``total`` at most. ("", []) when there is no user message."""
    rows = [m for m in (messages or []) if isinstance(m, dict) and m.get("role") in ("user", "assistant")]
    ask_index = next((i for i in range(len(rows) - 1, -1, -1) if rows[i].get("role") == "user"), None)
    if ask_index is None:
        return "", []
    ask = _text(rows[ask_index].get("content"))
    lines: list[str] = []
    used = 0
    for row in reversed(rows[max(0, ask_index - turns):ask_index]):
        text = _text(row.get("content"))
        if not text:
            continue
        text = text[:each] + ("…" if len(text) > each else "")
        if used + len(text) > total:
            break
        used += len(text)
        lines.append(("用户：" if row.get("role") == "user" else "Hermes：") + text)
    return ask, list(reversed(lines))


def goal_from(messages: Any, ask: Optional[str] = None) -> tuple[str, str]:
    """(goal, the user's own words) from the request's messages: the last user message (or ``ask``,
    its words without a /work command), then what was said before it (newest last), so the team
    knows the conversation it came from."""
    own, lines = split_conversation(messages)
    ask = own if ask is None else ask
    goal = ask
    if lines:
        goal += "\n\n（这是在对话里交给协作台的；对话里之前说的，供参考）\n" + "\n\n".join(lines)
    return goal[:GOAL_MAX_CHARS], ask


# "/work [深度|快速] <需求>" typed in a Hermes chat: Telegram's /work (halowebui-teams
# tg.parse_work_args), a team on the /work workflow. Hermes' /v1/runs has no /work — sent on, the
# command was only words to a model — so the page starts the team itself. "只读", in any order with
# the preset and runner names, comes back as the goal's leading word: the workflow reads it there
# (workflow.read_only_goal), as Telegram's tg.parse_work_args hands it on.
_WORK_COMMAND_RE = re.compile(r"^\s*/work(?:@[A-Za-z0-9_]+)?(?=[\s:：]|$)", re.IGNORECASE)
_WORK_SEPARATORS = " \t\r\n\u3000：:，,"
_WORK_READ_ONLY_WORD = "只读"
_WORK_PRESET_WORDS = (
    ("深度多模型", "deep"), ("多模型研发", "deep"), ("多模型", "deep"), ("深度", "deep"), ("deep", "deep"),
    ("快速精简", "fast"), ("快速", "fast"), ("fast", "fast"),
)
# "/work 进度", "/work help": about /work, not a goal — left to Hermes as typed.
_WORK_NOT_A_GOAL_RE = re.compile(r"^(?:进度|状态|详情|help|帮助|[?？])(?:[\s:：，,]|$)", re.IGNORECASE)


# A runner named before the goal ("/work cchclaude 快速 …"): used for its family, as in Telegram
# (halowebui-teams tg.parse_work_args, runners.SPECS) and the page (work-command.ts WORK_RUNNERS).
_WORK_RUNNERS = {"officlaude": "claude", "cchclaude": "claude", "anyclaude": "claude", "reclaude": "claude",
                 "offiagy": "agy", "agy": "agy", "codex": "codex"}
_WORK_RUNNER_RE = re.compile(r"([A-Za-z]+)(?=$|[\s：:，,\u3000])")


def work_command(text: Any) -> Optional[tuple[str, str, dict]]:
    """(preset, goal, runner_prefs) for "/work [深度|快速] [runner …] <需求>" — preset "deep" / "fast"
    / "" (the saved strategy), runner_prefs {family: runner}. Preset words and runner names may come
    in any order before the goal. None when the text is no /work, or asks about it rather than giving
    a goal. A preset word needs a separator after it, so "/work 深度优化接口" is a goal."""
    match = _WORK_COMMAND_RE.match(text) if isinstance(text, str) else None
    if not match:
        return None
    rest = text[match.end():].lstrip(_WORK_SEPARATORS)
    preset = ""
    read_only = False
    prefs: dict[str, str] = {}
    while rest:
        if not read_only and rest.startswith(_WORK_READ_ONLY_WORD) and (
                len(rest) == len(_WORK_READ_ONLY_WORD) or rest[len(_WORK_READ_ONLY_WORD)] in _WORK_SEPARATORS):
            read_only, rest = True, rest[len(_WORK_READ_ONLY_WORD):].lstrip(_WORK_SEPARATORS)
            continue
        if not preset:
            low = rest.lower()
            word_key = next(((word, key) for word, key in _WORK_PRESET_WORDS if low.startswith(word) and (
                len(rest) == len(word) or rest[len(word)] in _WORK_SEPARATORS)), None)
            if word_key:
                preset, rest = word_key[1], rest[len(word_key[0]):].lstrip(_WORK_SEPARATORS)
                continue
        found = _WORK_RUNNER_RE.match(rest)
        family = _WORK_RUNNERS.get(found[1].lower()) if found else None
        if family is None or family in prefs:
            break
        prefs[family] = found[1].lower()
        rest = rest[found.end():].lstrip(_WORK_SEPARATORS)
    if _WORK_NOT_A_GOAL_RE.match(rest):
        return None
    goal = rest.strip()
    if read_only and goal:
        goal = f"{_WORK_READ_ONLY_WORD} {goal}"
    return preset, goal, prefs


def work_dispatch(form_data: Any) -> Optional[tuple[str, str, dict]]:
    """work_command of the request's last user message."""
    messages = form_data.get("messages") if isinstance(form_data, dict) else None
    return work_command(split_conversation(messages)[0])


def picked_delivery(form_data: Any) -> str:
    """What the composer's 协作 chip says becomes of the changes (``hermes_options.delivery``): "auto",
    "manual" or "analysis"; "" when the message carries none."""
    from open_webui.utils.agent_teams import DELIVERY_POLICIES

    options = form_data.get("hermes_options") if isinstance(form_data, dict) else None
    value = str(options.get("delivery") or "") if isinstance(options, dict) else ""
    return value if value in DELIVERY_POLICIES else ""


def attachments(metadata: dict, user) -> list[dict]:
    """The files attached to this message (images too), as the Hermes host sees them."""
    from open_webui.utils.hermes_agent import DATA_DIR, _attachment_host_paths, _host_data_dir

    try:
        host_root = _host_data_dir()
        paths = _attachment_host_paths(metadata, user, images=True)
        # A file record can outlive its uploaded bytes; Hermes needs the actual shared file.
        return [{"name": name, "path": path} for name, path in paths if host_root
                and Path(DATA_DIR, Path(path).relative_to(host_root)).is_file()]
    except Exception:  # caller rejects unresolved files explicitly attached to this turn
        log.warning("teams: could not resolve the attachments of a chat dispatch", exc_info=True)
        return []


def _unresolved_current_attachment(metadata, last_user):
    """An inline/external image or a file without a local id cannot be staged on Hermes.
    Never fetch external URLs; the user can upload the file and send again."""
    from open_webui.utils.chat_image_refs import extract_chat_image_file_id
    from open_webui.utils.dispatch_files import message_file_ids

    for entry in metadata.get("files") or []:
        if isinstance(entry, dict) and entry.get("type") in (None, "file", "image"):
            if not message_file_ids({"files": [entry]}):
                return True
    content = last_user.get("content")
    for part in content if isinstance(content, list) else []:
        if isinstance(part, dict) and part.get("type") == "image_url":
            ref = part.get("image_url")
            if not extract_chat_image_file_id(ref.get("url") if isinstance(ref, dict) else ref):
                return True
    return False


def dispatch_inputs(metadata, messages, user):
    """The current turn is required; older images are optional context only."""
    last_user = next((row for row in reversed(messages)
                      if isinstance(row, dict) and row.get("role") == "user"), {})
    required = conversation_file_ids(metadata, [last_user])
    inputs = attachments({"files": [{"type": "file", "id": fid} for fid in required]}, user)
    if len(inputs) < len(required) or _unresolved_current_attachment(metadata, last_user):
        raise TeamsError(404, "本轮附件找不到或无法交给协作台，未开始。请重新上传附件后重试")
    ids = set(required)
    history = [fid for fid in conversation_file_ids({}, messages) if fid not in ids]
    if history:
        inputs.extend(attachments({"files": [{"type": "file", "id": fid} for fid in history]}, user))
    return inputs


async def run_team_dispatch(
    request, form_data: dict, user, metadata: dict, model_id: str, work: Optional[tuple[str, str, dict]] = None
) -> dict:
    """The chat's message → a team. Finishes the reply at once (no model turn). ``work`` (from
    work_dispatch): the message was "/work [深度|快速] [runner …] <需求>", a team on the /work workflow."""
    from open_webui.socket.main import get_event_emitter
    from open_webui.tasks import create_task
    from open_webui.utils.hermes_agent import is_temporary_chat_id

    chat_id, message_id = metadata["chat_id"], metadata["message_id"]
    emitter = get_event_emitter(metadata)
    goal, ask = goal_from(form_data.get("messages"), work[1] if work else None)
    messages = form_data.get("messages") or []

    async def handler():
        team = None
        created = False
        error = None
        if not ENABLE_AGENT_TEAMS:
            error = "协作台没有开启"
        elif is_temporary_chat_id(chat_id):
            error = "临时对话不保存，结果没处发回；关掉临时对话再试"
        else:
            try:
                dispatch_id = AgentTeams.dispatch_id(user.id, chat_id, message_id)
                team = AgentTeams.get(dispatch_id, user.id)
                if team is None:
                    previous = Chats.get_message_by_id_and_message_id(chat_id, message_id) or {}
                    # Pre-upgrade cards have random team IDs. A replay of the same reply
                    # must reopen that original owner's team, not submit new paid work.
                    card = previous.get("team_dispatch")
                    prior_id = card.get("team_id") if isinstance(card, dict) else None
                    if isinstance(prior_id, str) and prior_id:
                        team = AgentTeams.get(prior_id, user.id)
                        if team is None or team.chat_id != chat_id:
                            team = None
                            raise TeamsError(409, "原协作已经删除或不再属于本对话；如需重新开始，请发送一条新消息")
                if team is None:
                    inputs = dispatch_inputs(metadata, messages, user)
                    if not ask and not inputs:
                        raise TeamsError(400, "/work 后面写上要做的事，例如「/work 快速 修一下登录页」" if work else "消息是空的")
                    target = await hermes_target(request, user)
                    title = default_title(ask or "附件里的任务")
                    meta: dict = {"auto_start": True, "from_chat": True}
                    if work:
                        meta["workflow"] = "work"
                        if work[0]:
                            meta["work_preset"] = work[0]
                        if work[2]:
                            meta["runner_prefs"] = dict(work[2])
                    if inputs:
                        meta["inputs"] = inputs
                    from open_webui.utils.agent_teams import set_delivery_policy
                    set_delivery_policy(meta, ask or goal or "")  # a 【…】 typed in front of it wins
                    if "delivery_policy" not in meta and not work:
                        set_delivery_policy(meta, "", picked_delivery(form_data))
                    full_goal = with_goal_notes(goal or "处理附带的文件", user, ask, GOAL_MAX_CHARS)
                    team, created = AgentTeams.claim_dispatch(user.id, chat_id, message_id, full_goal, title, meta)
                    if created:
                        start_planning(team, target, access=AssistantAccess(request, user))
            except TeamsError as exc:
                error = exc.detail
            except Exception as exc:  # noqa: BLE001
                log.exception("teams: chat dispatch failed")
                error = f"{type(exc).__name__}"
        # the same words as a team's card anywhere else (team_chats.card_text)
        content = card_text(team) if team is not None else f"没能交给协作台：{error}"
        fields: dict = {"content": content, "done": True, "completedAt": int(time.time()), "model": model_id}
        if team is not None:
            fields["team_dispatch"] = {"team_id": team.id}
        if error:
            fields["error"] = {"content": content}
        try:
            Chats.upsert_message_to_chat_by_id_and_message_id(chat_id, message_id, fields)
        except Exception:  # noqa: BLE001
            log.warning("teams: could not save the dispatch reply", exc_info=True)
        data = dict(fields)
        title = None
        if team is not None:
            try:  # a new chat is named after its team
                title = Chats.get_chat_title_by_id(chat_id)
            except Exception:  # noqa: BLE001
                title = None
        if title:
            data["title"] = title
        try:
            await emitter({"type": "chat:completion", "data": data})
            if title:
                # the sidebar reads its list again: the chat's new name and its 协作 mark
                await emitter({"type": "chat:title", "data": title})
        except Exception:  # noqa: BLE001
            log.debug("teams: dispatch reply emit failed", exc_info=True)
        if created:
            # no model turn ran, so nothing sorted the chat into a folder (对话分组): as an ordinary
            # chat would be at this turn
            from open_webui.utils.mode_chats import schedule_chat_metadata

            asks = [m for m in (form_data.get("messages") or []) if isinstance(m, dict) and m.get("role") == "user"]
            schedule_chat_metadata(request, user, chat_id, model_id=model_id,
                messages=[{"role": "user", "content": ask}], message_id=message_id,
                user_message_count=max(1, len(asks)))

    task_id, _ = create_task(handler(), id=chat_id, owner_id=user.id, kind="dispatch")
    return {"status": True, "task_id": task_id}
