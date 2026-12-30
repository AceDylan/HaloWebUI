"""What a task in the 任务收件箱 waits for, read and answered without opening it (the 置顶小窗).

Three things can be settled there: a command Hermes wants approved in a chat, the QUESTION a
background run ended on in a chat here (the answer goes back to that run's session as the page's
「接着上次」 does), and the same question of a run started on Telegram / QQ (the answer goes into
that chat, through the plugin's run_question.py). Anything else is opened. A 协作 member's
question is read and answered by the page itself with the 协作台's own calls.
"""

import asyncio
import logging
import time
from typing import Optional

from open_webui.models.chats import Chats

log = logging.getLogger(__name__)

RUN_PREFIX = "runner-stat:"
CHANNELS = {"telegram": "Telegram", "qqbot": "QQ"}
COMMAND_MAX_CHARS = 4000
ANSWERED_SECONDS = 15 * 60

_lock = asyncio.Lock()
_answered: dict[str, float] = {}  # run ids answered into a chat here, until their next round shows


class AskError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code, self.detail = status_code, detail


async def _plugin(request, user, method: str, run_id: str, action: str, json: Optional[dict] = None) -> dict:
    from open_webui.utils.hermes_routing import _routing_call
    from open_webui.utils.hermes_sessions import HermesSessionsError

    try:
        return await _routing_call(request, user, method, f"/{run_id}/{action}", json=json, base="/v1/halo-teams/runs")
    except HermesSessionsError as e:
        raise AskError(e.status_code, str(e.detail)) from None


def _chat_run(chat_id: str, user) -> Optional[dict]:
    """``{"dispatch", "continue_run"}`` of the video task waiting in this chat."""
    from open_webui.utils.video_tasks import continue_options_for_chat

    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    return continue_options_for_chat(chat) if chat is not None else None


async def _run_question(request, user, run_id: str) -> dict:
    """The plugin's reading of the run, with ``chat_id`` for one that belongs to a chat here."""
    if getattr(user, "role", None) != "admin":
        raise AskError(403, "只有管理员能在这里回答后台任务")
    found = await _plugin(request, user, "GET", run_id, "question")
    if found.get("platform") == "api_server":
        chat = await asyncio.to_thread(Chats.get_chat_by_id_and_user_id, str(found.get("session_id") or ""), user.id)
        if chat is None:
            raise AskError(404, "这个任务所在的对话已经不在了")
        found["chat_id"] = chat.id
    return found


def _is_answered(run_id: str) -> bool:
    now = time.monotonic()
    for key in [key for key, at in _answered.items() if now - at > ANSWERED_SECONDS]:
        del _answered[key]
    return run_id in _answered


async def read(request, user, item_id: str) -> dict:
    kind, _, key = item_id.partition(":")
    if kind == "hermes" and key:
        from open_webui.utils.chat_reply import CHOICE_LABELS
        from open_webui.utils.hermes_agent import pending_approval

        approval = pending_approval(key, user.id)
        if approval is None:
            return {"type": "open"}
        command = str(approval.get("command") or "")
        return {
            "type": "approval", "ref": str(approval.get("approval_ref") or ""),
            "command": command[:COMMAND_MAX_CHARS], "cut": len(command) > COMMAND_MAX_CHARS,
            "description": str(approval.get("description") or "")[:500], "deadline": approval.get("deadline"),
            "choices": [{"key": c, "label": CHOICE_LABELS.get(c, c)} for c in approval.get("choices") or ()],
        }
    run_id = item_id[len(RUN_PREFIX):] if item_id.startswith(RUN_PREFIX) else ""
    if kind == "video" and key:
        run_id = str((await asyncio.to_thread(_chat_run, key, user) or {}).get("continue_run") or "")
    if not run_id:
        return {"type": "open"}
    found = await _run_question(request, user, run_id)
    if found.get("answered") or _is_answered(run_id):
        return {"type": "answered"}
    if not found.get("question"):
        return {"type": "open"}
    return {"type": "question", "run_id": run_id, "runner": str(found.get("runner") or ""),
            "question": str(found["question"]), "where": CHANNELS.get(str(found.get("platform")), "网页")}


async def answer(request, user, item_id: str, *, text: str = "", choice: str = "", ref: str = "") -> dict:
    kind, _, key = item_id.partition(":")
    if kind == "hermes":
        from open_webui.utils.hermes_agent import answer_approval

        if not choice or answer_approval(key, user.id, choice, ref) is None:
            raise AskError(409, "这次命令审批已经结束了（已处理或超时自动拒绝）")
        return {"sent": True}
    text = text.strip()
    if not text:
        raise AskError(400, "先选好或写下回答")
    options = await asyncio.to_thread(_chat_run, key, user) if kind == "video" and key else None
    run_id = str((options or {}).get("continue_run") or "") or (
        item_id[len(RUN_PREFIX):] if item_id.startswith(RUN_PREFIX) else "")
    if not run_id:
        raise AskError(409, "这个任务要打开对话回答")
    async with _lock:
        if _is_answered(run_id):
            raise AskError(409, "已经回答过了")
        found = await _run_question(request, user, run_id)
        if found.get("platform") != "api_server":
            return await _plugin(request, user, "POST", run_id, "answer", {"text": text})
        from open_webui.utils.hermes_notify import HermesNotifyError, start_follow_up_turn

        extra = {"reply_fields": {"video_task": True}} if options else {}
        try:
            await start_follow_up_turn(
                request, chat_id=found["chat_id"], prompt=text, source="小窗",
                hermes_options=options or {"dispatch": found["runner"], "continue_run": run_id}, **extra)
        except HermesNotifyError as e:
            raise AskError(e.status_code, {
                409: "这个对话还在回答上一条，等它答完再试",
                422: "这个对话没有可以接着回答的模型，请打开对话回答",
            }.get(e.status_code, f"没能接着这个任务：{e.detail}")) from None
        _answered[run_id] = time.monotonic()
    log.info("inbox question of run %s answered in its chat", run_id)
    return {"sent": True, "platform": "api_server"}
