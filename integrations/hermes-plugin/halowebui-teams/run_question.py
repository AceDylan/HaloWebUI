"""What a background run asked before it can go on, read and answered from HaloWebUI (the 置顶小窗).

A run started on Telegram / QQ waits in that chat: the answer goes in there as the message its
person would have typed, quoting the report — exactly what a tap on the report's own buttons does
(gateway/runner_buttons.py) — and takes the same claim, so a question is answered once. A run
started on a HaloWebUI page is only read here; the page's backend goes on with it in its own chat.
"""
import asyncio
import logging
import os
import uuid

from .teams import TeamError

logger = logging.getLogger(__name__)
CHATS = ("telegram", "qqbot")
TEXT_MAX_CHARS = 12000


def _home() -> str:
    from hermes_constants import get_hermes_home

    return str(get_hermes_home())


def _load(run_id: str) -> tuple[str, str, dict]:
    """(runner, run dir, meta) of a run still waiting for its answer."""
    from gateway import runner_dispatch as rd

    if not rd.RUN_ID_RE.match(run_id or ""):
        raise TeamError(400, "任务号不对")
    for runner, (folder, *_rest) in rd.RUNNERS.items():
        run_dir = os.path.join(_home(), folder, run_id)
        meta = rd._read_json(os.path.join(run_dir, "meta.json"))
        if meta is not None:
            if str(meta.get("status") or "") != "question":
                raise TeamError(409, "这个任务已经不在等你回答了")
            return runner, run_dir, meta
    raise TeamError(404, "找不到这个任务")


def _answered(run_dir: str) -> bool:
    return os.path.exists(os.path.join(run_dir, "button-report.claimed"))


def read(run_id: str) -> dict:
    """The run's QUESTION block, unformatted, and where the answer belongs."""
    from gateway import runner_dispatch as rd
    from gateway import runner_questions

    runner, run_dir, meta = _load(run_id)
    lines = runner_questions._lines(rd._read_text(os.path.join(run_dir, "result.md"))) or []
    platform = str(meta.get("origin_platform") or "")
    return {
        "run_id": run_id, "runner": runner, "platform": platform,
        "session_id": str(meta.get("origin_session_id") or ""),
        "answered": platform in CHATS and _answered(run_dir),
        "question": rd._redact("\n".join(["QUESTION:", *lines]))[:TEXT_MAX_CHARS] if lines else "",
    }


def _take(run_id: str, text: str) -> tuple[str, str, str, str]:
    """Claim the answer: (platform, chat id, quoted headline, claim path)."""
    from gateway import runner_buttons
    from gateway import runner_dispatch as rd

    runner, run_dir, meta = _load(run_id)
    platform, chat_id = str(meta.get("origin_platform") or ""), str(meta.get("origin_chat_id") or "")
    if platform not in CHATS or not chat_id or chat_id.startswith("-"):  # "-…": a Telegram group
        raise TeamError(409, "这个任务要到发起它的地方回答")
    if _answered(run_dir):
        raise TeamError(409, "已经回答过了")
    continued, why, going = rd.continuable_run(_home(), runner, run_id, "", platform=platform, chat_id=chat_id)
    if continued is None:
        raise TeamError(409, "它还在跑，等这一轮跑完再答" if going else f"没法接着做：{why}")
    claim = runner_buttons._claim(run_dir, "report")
    if not claim:
        raise TeamError(409, "已经回答过了")
    return platform, chat_id, runner_buttons._headline(runner, run_id), claim


async def answer(run_id: str, text: str, adapters: dict) -> dict:
    """Put *text* into the run's Telegram / QQ chat as its person's reply to the report."""
    from gateway.platforms.base import BasePlatformAdapter
    from gateway.platforms.event import MessageEvent, MessageType

    text = str(text or "").strip()
    if not text or text.startswith("/"):
        raise TeamError(400, "先选好或写下回答")
    if len(text) > TEXT_MAX_CHARS:
        raise TeamError(400, "回答太长了")
    platform, chat_id, headline, claim = await asyncio.to_thread(_take, run_id, text)
    adapter = next((a for key, a in adapters.items() if str(getattr(key, "value", key)) == platform), None)
    try:
        if adapter is None:
            raise TeamError(409, "这个消息渠道现在没有连上，稍后再试")
        said = f"halo-{uuid.uuid4().hex}"
        event = MessageEvent(
            text=text, message_type=MessageType.TEXT,
            # a direct chat's id is its person's id on both; the usual sender check still applies
            source=adapter.build_source(chat_id=chat_id, chat_type="dm", user_id=chat_id),
            message_id=None if platform == "telegram" else said, reply_to_text=headline, metadata={"tap_id": said})
        if platform == "qqbot":
            adapter._chat_type_map[chat_id] = "c2c"
            # not the adapter's own handle_message: "halo-…" is no QQ message id to reply to
            await BasePlatformAdapter.handle_message(adapter, event)
        else:
            await adapter.handle_message(event)
    except BaseException:
        try:
            os.unlink(claim)
        except OSError:
            pass
        raise
    logger.info("halowebui-teams: %s run %s answered from HaloWebUI", platform, run_id)
    if platform == "telegram":  # QQ limits what a bot may say on its own
        try:
            await adapter.send(chat_id, "🪟 在网页小窗里回答了：\n" + text[:800])
        except Exception:  # noqa: BLE001 — the answer is already in
            logger.warning("halowebui-teams: could not say what was answered in %s", platform)
    return {"sent": True, "platform": platform}
