"""Telegram: a reply to a HaloWebUI push goes on in that HaloWebUI chat — no model turn here.

HaloWebUI pushes a finished reply, a runner's report or a command approval to Telegram when its
page is not open (its notification webhook). Each push carries the chat's link: at the end of its
heading (the first line, or the second for an approval) and on a ``🌐`` line of every later part
and of the files sent with it. A reply to such a message from a linked user (``telegram.owners``)
is handed to that chat (``/api/v1/remote/chat/{id}/reply``):

* an approval waiting there: 「允许」/「拒绝」 answer it, as the page's dialog would;
* a reply still being written there: the text joins it (the page's 「补充」);
* otherwise the text is the chat's next message. The answer streams on the page as usual and
  comes back here as a reply to the message (read back by ``tick_job`` from remote.py's loop),
  headed by the chat's link, so replying to it goes on again.

A chat's link with an id of Hermes' own session form (``/c/20261208_190801_…``, a runner report
from Telegram) is not one of these: its reply goes on in the runner (Hermes' fast path).
"""

from __future__ import annotations

import asyncio
import re
import tempfile
import time
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlparse

from . import link
from .common import logger
from .notify import clip

KIND = "chat"
LABEL = "网页对话"
MAX_AGE = 2 * 3600
_CHAT_LINK_RE = re.compile(
    r"(https?://[^\s/]+)/c/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/?$", re.I)
# the first line of an approval's push (hermes_agent APPROVAL_TITLE)
_APPROVAL_HEAD_RE = re.compile(r"^\s*⏳\s*Hermes 请求执行命令")
_HEAD_LINES = 2


def quoted_chat(quoted: str) -> Optional[str]:
    """The HaloWebUI chat the quoted message is a push of, else None: its link ends one of the
    first two lines (``标题 - <link>``) or a ``🌐`` line, on HaloWebUI's own host."""
    host = urlparse(link.public_url()).netloc.lower()
    lines = [line.strip() for line in str(quoted or "").splitlines() if line.strip()]
    for index, line in enumerate(lines):
        if index >= _HEAD_LINES and not line.startswith("🌐"):
            continue
        match = _CHAT_LINK_RE.search(line)
        if match and (not host or urlparse(match.group(1)).netloc.lower() == host):
            return match.group(2).lower()
    return None


def is_approval_push(quoted: str) -> bool:
    return bool(_APPROVAL_HEAD_RE.match(str(quoted or "")))


def chat_url(chat_id: str) -> str:
    return link.public_url(f"/c/{chat_id}")


def _heading(title: str, chat_id: str) -> str:
    """``💬 标题 - <link>``: the push's own heading form, so a reply to the answer goes on too."""
    url = chat_url(chat_id)
    name = clip(title or "网页对话", 60)
    return f"💬 {name} - {url}" if url else f"💬 {name}"


# --- incoming ------------------------------------------------------------------------------------

async def continue_chat(source: Any, owner: str, chat_id: str, text: str, event: Any) -> None:
    """Hand the reply to the chat; tell this chat what came of it (the answer comes later)."""
    from . import remote

    quoted = str(getattr(event, "reply_to_text", "") or "")
    key = f"telegram:{source.chat_id}:{getattr(event, 'message_id', '') or int(time.time())}"
    marker = re.match(r"^\s*⏳\s*Hermes 请求执行命令 \[([0-9a-f]{32})\]", quoted)
    try:
        started = await asyncio.to_thread(link.chat_reply, owner, chat_id, text, key,
                                          approval=is_approval_push(quoted), **({"approval_ref": marker.group(1)} if marker else {}))
    except link.HaloError as exc:
        await remote._say(source, f"⚠️ {exc.message}" + _link_tail(chat_id), event)
        return
    if started.get("deduplicated"):
        return  # the same message came twice: the first one is under way and was answered
    title = clip(started.get("title") or "网页对话", 40)
    kind = started.get("kind")
    if kind == "approval":
        await remote._say(source, f"已提交「{started.get('label') or '处理'}」给「{title}」的这次审批，"
                                  "以 Hermes 确认结果为准。", event)
        return
    if kind == "steer":
        await remote._say(source, f"➕ 已补充给「{title}」正在回答的这一轮，答好了照常推送到这里。", event)
        return
    remote.put_job({**remote._job_base(source, event), "kind": KIND, "id": started["message_id"],
                    "chat": chat_id, "owner": owner, "question": text[:200], "title": started.get("title") or ""})
    media_note = "（图片和文件没有带过去，需要的话到网页里发。）" if getattr(event, "media_urls", None) else ""
    logger.info("halowebui-teams: Telegram reply continued chat %s (%s)", chat_id, started["message_id"])
    await remote._say(source, f"💬 已接着网页对话「{title}」，答好了回到这里。{media_note}", event)


def _link_tail(chat_id: str) -> str:
    url = chat_url(chat_id)
    return f"\n🌐 {url}" if url else ""


# --- the read-back (remote.tick) -------------------------------------------------------------------

def tick_job(key: str, job: dict) -> None:
    from . import remote

    state = link.chat_reply_state(job["owner"], job["chat"], job["id"])
    status = state.get("status")
    if status == "running":
        return
    title = state.get("title") or job.get("title") or ""
    if status == "gone":
        if remote.send(job, f"⚠️ 网页对话「{clip(title or job.get('question'), 40)}」里这条回答不见了（对话可能被删了）。"):
            remote.drop_job(key)
        return
    if status != "done":
        why = f"：{state['error']}" if state.get("error") else ""
        if remote.send(job, f"⚠️ 「{clip(title, 40)}」这一轮没答完{why}" + _link_tail(job["chat"])):
            remote.drop_job(key)
        return
    body = remote.whole(str(state.get("text") or "").strip()) or "（回答是空的，详情到网页看）"
    if not remote.send(job, f"{_heading(title, job['chat'])}\n\n{body}"):
        return  # not sent: tried again on the next tick
    remote.drop_job(key)
    for item in state.get("media") or []:
        _send_media(job, item)


def _send_media(job: dict, item: dict) -> None:
    from . import remote

    try:
        data = link.chat_file(job["owner"], job["chat"], str(item.get("id") or ""))
    except link.HaloError as exc:
        logger.info("halowebui-teams: chat file %s not fetched (%s)", item.get("id"), exc.message)
        return
    name = Path(str(item.get("name") or "file")).name or "file"
    with tempfile.TemporaryDirectory(prefix="halo-chat-") as folder:
        path = Path(folder) / name
        path.write_bytes(data)
        remote.send_media(job, path, str(item.get("content_type") or ""), f"🌐 {chat_url(job['chat'])}")
