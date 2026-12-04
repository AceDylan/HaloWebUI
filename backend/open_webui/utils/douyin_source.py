"""抖音来源: works and accounts found inside Douyin (抖音), as research notes for 精答, 讨论台 and chat.

Douyin is searched on the host, not here: Hermes' halowebui-teams plugin (``POST
/v1/halo-teams/douyin`` → its ``douyin-research`` command) runs the official douyin-open-cli,
whose login is tied to that machine. When that login has expired the plugin sends its QR code to
the user's Telegram and this run goes on without Douyin (``status`` auth_required).

``mode``: ``force`` (the user asked for it: the 抖音 chip, ``/douyin``), ``auto`` (only when the
question is about Douyin), ``off``. ``HALO_DOUYIN_SOURCE=0`` turns it off everywhere.
"""

from __future__ import annotations

import logging
import os
import re
from typing import Any, Optional

from open_webui.env import SRC_LOG_LEVELS

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

ENV = "HALO_DOUYIN_SOURCE"
MODES = ("auto", "force", "off")
TIMEOUT_SECONDS = 120
MAX_KEYWORDS = 3
MAX_DOCS = 16
KEYWORD_MAX_CHARS = 30
# a question about Douyin content: the 抖音来源 joins the web search by itself
ABOUT_DOUYIN_RE = re.compile(r"抖音|douyin|短视频|博主|达人|网红|爆款|带货|直播间|dy\s*上", re.I)
# words that only say "on Douyin" (or steer a web search) — noise inside Douyin's own search
_NOISE_RE = re.compile(
    r"site:\S+|抖音上?的?|douyin|短视频平台|平台上的?|上的|有哪些|是什么|怎么样|搜索一?下?|帮我|整理|分析|调研|"
    r"最近一个?月|最近|近期|热门|最火|20\d\d\s*年?|关于|相关|一下|视频|图文|作品|内容|主题|的",
    re.I,
)


def enabled() -> bool:
    return os.environ.get(ENV, "1").strip().lower() not in {"0", "false", "off", "no"}


def clean_mode(value: Any) -> str:
    if value is True:
        return "force"
    return value if value in MODES else "auto"


def wanted(mode: Any, question: str) -> bool:
    """Search Douyin for this question?"""
    mode = clean_mode(mode)
    if not enabled() or mode == "off":
        return False
    return mode == "force" or bool(ABOUT_DOUYIN_RE.search(question or ""))


def keyword_of(text: str) -> str:
    words = _NOISE_RE.sub(" ", str(text or ""))
    words = re.sub(r"[，。！？、,.!?：:；;“”\"'（）()【】\[\]]+", " ", words)
    return " ".join(words.split())[:KEYWORD_MAX_CHARS].strip()


def keywords(question: str, queries: Optional[list[str]] = None) -> list[str]:
    """Short Douyin search words: the web search's queries without their "on Douyin" words, else
    the question's."""
    out: list[str] = []
    for text in [*(queries or []), question]:
        word = keyword_of(text)
        if len(word) >= 2 and word.lower() not in {w.lower() for w in out}:
            out.append(word)
        if len(out) >= MAX_KEYWORDS:
            break
    return out


def docs_of(record: dict) -> list[dict]:
    """The plugin's evidence items as web-search-shaped docs ({url, title, content})."""
    docs = []
    for item in (record or {}).get("evidence_items") or []:
        if not isinstance(item, dict) or not item.get("url"):
            continue
        title = str(item.get("title") or "").strip()
        docs.append({"url": str(item["url"]), "title": f"抖音｜{title}"[:160], "content": str(item.get("content") or "")})
        if len(docs) >= MAX_DOCS:
            break
    return docs


async def search(request: Any, user: Any, question: str, queries: Optional[list[str]] = None) -> dict:
    """{"status", "keywords", "docs", "error"?, "login"?}; never raises (the web search goes on)."""
    words = keywords(question, queries)
    if not words:
        return {"status": "skipped", "keywords": [], "docs": []}
    from open_webui.utils.agent_teams import TeamsError, hermes_call, hermes_target

    try:
        target = await hermes_target(request, user)
        record = await hermes_call(
            target,
            "POST",
            "/douyin",
            json_body={"keywords": words, "question": str(question or "")[:500]},
            timeout=TIMEOUT_SECONDS,
        )
    except TeamsError as exc:
        log.info("douyin source: %s", exc)
        return {"status": "error", "keywords": words, "docs": [], "error": str(exc.detail)[:200]}
    except Exception as exc:  # noqa: BLE001 — the run goes on without Douyin
        log.warning("douyin source failed: %s", exc)
        return {"status": "error", "keywords": words, "docs": [], "error": type(exc).__name__}
    record = record if isinstance(record, dict) else {}
    out = {"status": str(record.get("status") or "error"), "keywords": words, "docs": docs_of(record)}
    if record.get("error"):
        out["error"] = str(record["error"])[:200]
    if isinstance(record.get("login"), dict) and record["login"].get("notified"):
        out["login"] = {"where": str(record["login"].get("where") or "")}
    return out


def summary(found: Optional[dict]) -> Optional[dict]:
    """What a run keeps about its Douyin search (no docs: they are its sources)."""
    if not isinstance(found, dict):
        return None
    out = {"status": found.get("status") or "", "keywords": list(found.get("keywords") or []), "count": len(found.get("docs") or [])}
    for key in ("error", "login", "fallback_web"):
        if found.get(key):
            out[key] = found[key]
    return out


def prompt_note(info: Optional[dict]) -> str:
    """Short note injected into the answering/discussion prompt when Douyin did not return works."""
    if not isinstance(info, dict):
        return ""
    status = info.get("status")
    words = "、".join(info.get("keywords") or [])
    fallback = bool(info.get("fallback_web"))
    if status == "empty":
        tail_hint = "已改用下方网页搜索结果继续，回答时必须明确说明「抖音这次没返回结果」，并基于网页资料作答，切勿编造抖音作品、链接、作者或点赞数据。" if fallback else "回答时必须明确说明「抖音这次没返回结果」，切勿编造抖音作品、链接、作者或点赞数据。"
        return f"Douyin source status: empty（搜索词：{words}）。{tail_hint}"
    if status == "auth_required":
        where = {"telegram": "Telegram", "qqbot": "QQ"}.get((info.get("login") or {}).get("where") or "", "")
        sent = f"（登录二维码已发到 {where}）" if where else ""
        return f"Douyin source status: auth_required{sent}。本次未拿到抖音站内数据；切勿编造抖音作品、链接、作者或点赞数据，并如实告知用户需要重新扫码。"
    if status == "error":
        return f"Douyin source status: error（{info.get('error') or '未知错误'}）。本次未拿到抖音站内数据；切勿编造抖音作品、链接、作者或点赞数据。"
    return ""


def tail(info: Optional[dict]) -> str:
    """A line under the answer when the Douyin search did not help (the sources list the rest)."""
    if not isinstance(info, dict):
        return ""
    status = info.get("status")
    if status == "auth_required":
        where = {"telegram": "Telegram", "qqbot": "QQ"}.get((info.get("login") or {}).get("where") or "", "")
        sent = f"登录二维码已发到 {where}，" if where else ""
        return f"\n\n> 抖音来源：抖音登录过期，{sent}扫码后再问一次即可用上抖音数据；这次没有用到。"
    if status == "empty":
        suffix = "，已改用联网搜索继续。" if info.get("fallback_web") else "，可以稍后再试。"
        return "\n\n> 抖音来源：抖音这次没返回结果（" + "、".join(info.get("keywords") or []) + "）" + suffix
    if status == "error":
        return f"\n\n> 抖音来源：没查成（{info.get('error') or '未知错误'}）。"
    return ""


def _status(description: str, *, done: bool, urls: Optional[list[str]] = None) -> dict:
    return {"type": "status", "data": {"action": "douyin_search", "description": description, "done": done,
                                       **({"urls": urls, "count": len(urls)} if urls is not None else {})}}


async def add_to_chat(request: Any, user: Any, form_data: dict, question: str, event_emitter: Any = None,
                      *, queries: Optional[list[str]] = None) -> dict:
    """A chat turn with the 抖音 switch on (or a web-searched question about Douyin): the works found
    join the request as web-search files, so the reply cites them like the pages it searched."""
    if event_emitter:
        await event_emitter(_status("正在搜索抖音…", done=False))
    found = await search(request, user, question, queries)
    files = form_data.get("files") or []
    name = "抖音：" + "、".join(found["keywords"])
    for doc in found["docs"]:
        files.append({
            "docs": [{"content": doc["content"], "metadata": {"source": doc["url"], "title": doc["title"]}}],
            "name": name,
            "type": "web_search",
            "urls": [doc["url"]],
        })
    form_data["files"] = files
    if event_emitter:
        urls = [doc["url"] for doc in found["docs"]]
        if urls:
            text = f"抖音找到 {len(urls)} 条相关作品/博主"
        else:
            text = (tail(summary(found)).strip().lstrip(">").strip()
                    or "抖音这次没有找到相关内容")
        await event_emitter(_status(text, done=True, urls=urls))
    return form_data
