"""Browse hermes sessions from the other surfaces (Telegram, QQ, CLI) and import
one as a HaloWebUI chat that continues that very session.

The HaloWebUI chat id IS the hermes session id: run_hermes_agent sends
``session_id = chat_id`` to /v1/runs, so a chat created under a hermes session's
id appends to the transcript hermes already keeps for that Telegram/QQ session
(hermes upserts the session row on conflict, source untouched). What is said
here is there when the session is picked up from Telegram again.
"""

import asyncio
import hashlib
import json
import logging
import re
import time
import uuid
from collections import Counter
from typing import Any, Optional

import aiohttp
from fastapi import HTTPException
from sqlalchemy import text as sql_text
from sqlalchemy.orm.attributes import flag_modified

from open_webui.env import AIOHTTP_CLIENT_SESSION_SSL, SRC_LOG_LEVELS
from open_webui.internal.db import get_db
from open_webui.models.chats import Chat, ChatModel, Chats, chat_write_lock
from open_webui.utils.hermes_agent import (
    _resolve_hermes_connection,
    _serialize_blocks,
    is_hermes_agent_model,
)
from open_webui.utils.hermes_wrappers import (
    REPLY_QUOTE_PREFIX,
    clean_session_preview,
    internal_notice,
    is_continuation_nudge,
    unwrap_user_text,
)

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

# Surfaces a person talks to hermes on. api_server sessions are HaloWebUI chats
# already; subagent/cron/specialist sessions are machinery, not conversations.
SOURCES = ("telegram", "qqbot", "cli")
LIST_LIMIT_DEFAULT = 50
LIST_LIMIT_MAX = 100
# hermes clamps its own offset at 1_000_000; asking for more is a 400 waiting
# to happen, so refuse it here where the message can say why.
LIST_OFFSET_MAX = 1_000_000
# One page of ours can need several hermes windows, because the empty shells
# hermes leaves behind are dropped below. Bound the walk so a long stretch of
# them cannot turn one request into an unbounded fan-out: the short page comes
# back with has_more set and the caller asks again.
LIST_MAX_UPSTREAM_ROUNDS = 5
IMPORT_MESSAGE_LIMIT = 500  # Hermes window size, not the transcript length
IMPORT_MAX_MESSAGES = 5_000
IMPORT_MAX_PAGES = 11  # ten full windows plus one end-of-stream probe
TOOL_PREVIEW_MAX_CHARS = 200
HERMES_SESSION_META_KEY = "hermes_session"
SESSION_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")

# A background runner's completion notice as a Telegram / QQ session records it
# (integrations/hermes-runner/reclaude-notify.py, build_session_notice): a user-role
# row whose first line is the notice, then a "（下面的报告已由 runner 直接发给用户…）"
# line for the model, a blank line, and the report the runner already sent to the
# chat. The older follow-up form (build_prompt) has instruction lines and no report;
# hermes' own reply under it is the report then.
RUN_NOTICE_RE = re.compile(r"^\s*\[后台任务完成通知\]\s*(\S+)\s+运行\s+(\S+)\s+已结束")
# The report's own cut ("…（后面还有约 N 字，完整结果在 <result.md>，需要时让 Hermes 读取）",
# build_digest): Telegram gets at most 6000 characters of result.md.
TRUNCATED_REPORT_RE = re.compile(
    r"\n\n…（后面还有约 \d+ 字，完整结果在 (/[^\s，]+/result\.md)，需要时让 Hermes 读取）"
)
FULL_REPORT_MAX_BYTES = 1024 * 1024
FULL_REPORT_TIMEOUT_SECONDS = 15
QUOTA_FOOTER_MARKERS = ("reclaude 额度", "官方 Claude 额度", "offiagy 额度", "Hermes Codex 额度")


class HermesSessionsError(Exception):
    """A request that cannot be served; carries the HTTP status to answer with."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


class HermesNotConfigured(HermesSessionsError):
    """The caller has no usable Hermes model/connection, not a remote request failure."""


def validate_session_id(session_id: str) -> str:
    if not SESSION_ID_RE.match(session_id or ""):
        raise HermesSessionsError(400, "invalid hermes session id")
    return session_id


async def resolve_hermes_model(request, user, model_id: Optional[str] = None) -> dict:
    """The hermes model dict the imported chat answers with.

    Models are user-scoped in this fork: ``get_all_models`` builds the caller's
    list from their own connections, fills ``request.state.MODELS`` (the alias →
    model lookup chat_completion routes with) and returns the list;
    ``app.state.MODELS`` is deliberately never populated. An explicit
    ``model_id`` must resolve to a hermes model; otherwise the first hermes
    model in the caller's list is used (this deployment has exactly one).
    """
    from open_webui.utils.model_identity import resolve_model_from_lookup
    from open_webui.utils.models import get_all_models

    models = await get_all_models(request, user=user) or []
    state = getattr(request, "state", None)
    lookup = getattr(state, "MODELS", None) or {}
    ambiguous = getattr(state, "MODELS_AMBIGUOUS", None) or set()
    if model_id:
        try:
            model = resolve_model_from_lookup(lookup, ambiguous, model_id)
        except HTTPException as e:
            raise HermesSessionsError(e.status_code, str(e.detail))
        if not isinstance(model, dict) or not is_hermes_agent_model(model):
            raise HermesSessionsError(422, f"{model_id} is not a hermes agent model")
        return model
    for model in models:
        if isinstance(model, dict) and is_hermes_agent_model(model):
            return model
    raise HermesNotConfigured(422, "no hermes agent model is available")


def _api_root(base_url: str) -> str:
    # _resolve_hermes_connection normalises to .../v1; the session API is /api/...
    return base_url[: -len("/v1")] if base_url.endswith("/v1") else base_url


def _connection(request, user, model, *, user_only=False) -> tuple[str, dict]:
    from open_webui.utils.hermes_agent import _user_hermes_connection

    resolve = _user_hermes_connection if user_only else _resolve_hermes_connection
    base_url, api_key, _ = resolve(request, user, model, model.get("id"))
    if not base_url:
        raise HermesNotConfigured(503, "hermes connection is not configured")
    headers = {"Accept": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return _api_root(base_url), headers


async def _get_json(url: str, headers: dict, params: Optional[dict] = None):
    timeout = aiohttp.ClientTimeout(total=30)
    async with aiohttp.ClientSession(trust_env=True, timeout=timeout) as session:
        async with session.get(
            url, headers=headers, params=params, ssl=AIOHTTP_CLIENT_SESSION_SSL
        ) as resp:
            if resp.status == 404:
                raise HermesSessionsError(404, "hermes session not found")
            if resp.status >= 400:
                body = await resp.text()
                raise HermesSessionsError(
                    502, f"hermes returned {resp.status}: {body[:300]}"
                )
            return await resp.json()


def unwrap_session(body: Any) -> dict:
    """The session dict out of whatever envelope hermes answers with.

    ``GET /api/sessions/{id}`` wraps it as ``{"object": "hermes.session",
    "session": {...}}`` (gateway/platforms/api_server.py, _handle_get_session);
    earlier builds answered ``{"data": {...}}``; a bare dict passes through.
    """
    if not isinstance(body, dict):
        return {}
    for key in ("session", "data"):
        inner = body.get(key)
        if isinstance(inner, dict):
            return inner
    return body


async def list_sessions(
    request,
    user,
    *,
    source: str,
    limit: int = LIST_LIMIT_DEFAULT,
    offset: int = 0,
    model_id: Optional[str] = None,
) -> dict:
    """One page of a surface's hermes sessions, newest first.

    Paging is by cursor, not page number: hermes' ``GET /api/sessions`` answers
    ``limit``/``offset``/``has_more`` and no total, so there is no count to
    build a numbered pager from. ``next_offset`` is the hermes offset the page
    stopped at; hand it back to read the next one.

    Two quirks of that endpoint shape the loop below:

    * The empty shells hermes leaves behind when it rotates a session on idle
      are dropped here, so a hermes window of N rows can yield fewer than N
      conversations. We keep reading windows until the page is full rather
      than handing back a page that is short for no visible reason.
    * hermes back-fills every *pinned* conversation the window missed into the
      response (``include_pinned=True`` in its handler), so a pin would repeat
      on every page. They all land on the first page, so later pages drop them
      instead of showing the same conversation twice.
    """
    if source not in SOURCES:
        raise HermesSessionsError(400, f"source must be one of: {', '.join(SOURCES)}")
    limit = max(1, min(int(limit), LIST_LIMIT_MAX))
    offset = int(offset)
    if offset < 0 or offset > LIST_OFFSET_MAX:
        raise HermesSessionsError(400, f"offset must be 0..{LIST_OFFSET_MAX}")
    model = await resolve_hermes_model(request, user, model_id)
    root, headers = _connection(request, user, model)

    kept: list[dict] = []
    seen: set[str] = set()
    cursor = offset
    exhausted = False
    for _ in range(LIST_MAX_UPSTREAM_ROUNDS):
        data = await _get_json(
            f"{root}/api/sessions",
            headers,
            {"source": source, "limit": str(limit), "offset": str(cursor)},
        )
        if not isinstance(data, dict) or not isinstance(data.get("data"), list):
            raise HermesSessionsError(502, "Hermes session list returned an unexpected response")
        rows = [row for row in data["data"] if isinstance(row, dict)]
        cursor += limit
        for item in rows:
            session_id = item.get("id")
            if not session_id or not SESSION_ID_RE.match(str(session_id)):
                continue
            if session_id in seen:
                continue
            if not (item.get("message_count") or 0):
                continue
            if offset and item.get("pinned"):
                continue
            seen.add(session_id)
            kept.append(item)
        # Back-filled pins arrive past the window, so a *full* response proves
        # nothing; only a short one proves the window ran out. hermes' own
        # has_more discounts pinned rows and can say False while rows remain,
        # so it is read as a hint, never as the only reason to keep going.
        if len(rows) < limit and not data.get("has_more"):
            exhausted = True
            break
        if len(kept) >= limit:
            break

    imported_ids = Chats.get_existing_chat_ids_by_user_id(
        [item["id"] for item in kept], user.id
    )
    sessions = [
        {
            "id": item["id"],
            "source": item.get("source") or source,
            "title": (item.get("title") or "").strip(),
            "preview": clean_session_preview(item.get("preview") or ""),
            "message_count": item.get("message_count") or 0,
            "started_at": item.get("started_at"),
            "last_active": item.get("last_active"),
            "model": item.get("model"),
            "imported": item["id"] in imported_ids,
            "pinned": bool(item.get("pinned")),
        }
        for item in kept
    ]
    return {
        "sessions": sessions,
        "offset": offset,
        "next_offset": cursor,
        "has_more": not exhausted,
    }


# ---------------------------------------------------------- cross-channel search

SEARCH_POOL_TTL_SECONDS = 30
SEARCH_POOL_PER_SOURCE = 80
SEARCH_LIMIT_DEFAULT = 8
SEARCH_LIMIT_MAX = 30
_SEARCH_POOL_CACHE: dict[tuple[str, str, str], tuple[float, list[dict]]] = {}


def _session_sort_ts(item: dict) -> float:
    raw = item.get("last_active") or item.get("started_at")
    if isinstance(raw, (int, float)):
        return float(raw) / 1000.0 if float(raw) > 1e12 else float(raw)
    if isinstance(raw, str) and raw.strip():
        try:
            v = float(raw.strip())
            return v / 1000.0 if v > 1e12 else v
        except ValueError:
            from datetime import datetime

            try:
                return datetime.fromisoformat(raw.strip().replace("Z", "+00:00")).timestamp()
            except ValueError:
                return 0.0
    return 0.0


async def _fetch_search_pool(request, user, model_id: Optional[str] = None, source: Optional[str] = None) -> tuple[list[dict], list[str]]:
    """Fetch recent sessions across Telegram, QQ, CLI in parallel with a short per-user TTL."""
    now = time.time()

    model = await resolve_hermes_model(request, user, model_id)
    root, headers = _connection(request, user, model)

    async def fetch_source(src: str) -> Optional[list[dict]]:
        key = (user.id, model["id"], src)
        cached = _SEARCH_POOL_CACHE.get(key)
        if cached and cached[0] > now:
            return cached[1]
        try:
            data = await _get_json(
                f"{root}/api/sessions",
                headers,
                {"source": src, "limit": str(SEARCH_POOL_PER_SOURCE), "offset": "0"},
            )
            if not isinstance(data, dict) or not isinstance(data.get("data"), list):
                raise ValueError("Unexpected session list")
        except Exception:
            log.debug("hermes session search: source %s unavailable", src, exc_info=True)
            return None
        out: list[dict] = []
        seen: set[str] = set()
        for item in data.get("data") or []:
            if not isinstance(item, dict):
                continue
            sid = item.get("id")
            if not sid or sid in seen or not SESSION_ID_RE.match(str(sid)):
                continue
            if not (item.get("message_count") or 0):
                continue
            seen.add(sid)
            out.append(
                {
                    "id": sid,
                    "source": item.get("source") or src,
                    "title": (item.get("title") or "").strip(),
                    "preview": clean_session_preview(item.get("preview") or ""),
                    "message_count": item.get("message_count") or 0,
                    "started_at": item.get("started_at"),
                    "last_active": item.get("last_active"),
                    "model": item.get("model"),
                }
            )
        _SEARCH_POOL_CACHE[key] = (now + SEARCH_POOL_TTL_SECONDS, out)
        return out

    wanted = (source,) if source else SOURCES
    pages = await asyncio.gather(*(fetch_source(src) for src in wanted))
    unavailable = [src for src, rows in zip(wanted, pages) if rows is None]
    pool: list[dict] = []
    seen_all: set[str] = set()
    for page in pages:
        for item in page or []:
            if item["id"] in seen_all:
                continue
            seen_all.add(item["id"])
            pool.append(item)
    pool.sort(key=_session_sort_ts, reverse=True)
    return pool, unavailable


async def search_sessions(
    request,
    user,
    *,
    query: str,
    limit: int = SEARCH_LIMIT_DEFAULT,
    source: Optional[str] = None,
    include_imported: bool = False,
    model_id: Optional[str] = None,
) -> dict:
    """Search recent Telegram / QQ / CLI Hermes sessions by title, preview or id.

    Designed for ⌘K / Ctrl+K unified search: by default returns only sessions not
    yet imported into HaloWebUI (already-imported ones are found by chat search),
    with a live check against the Chats table so newly imported sessions drop out
    immediately.
    """
    q = (query or "").strip()
    if not q:
        return {"sessions": [], "query": ""}
    if source and source not in SOURCES:
        raise HermesSessionsError(400, f"source must be one of: {', '.join(SOURCES)}")
    limit = max(1, min(int(limit), SEARCH_LIMIT_MAX))

    try:
        pool, unavailable = await _fetch_search_pool(request, user, model_id=model_id, source=source)
    except HermesNotConfigured as exc:
        if not source and not model_id and exc.status_code == 422:
            # Unified search is also used in installations without a Hermes model.
            return {"sessions": [], "query": q, "unavailable_sources": []}
        raise
    tokens = [tok.lower() for tok in q.split() if tok]

    matched: list[dict] = []
    for item in pool:
        if source and item.get("source") != source:
            continue
        haystack = f"{item.get('title') or ''} {item.get('preview') or ''} {item.get('id') or ''}".lower()
        if all(tok in haystack for tok in tokens):
            matched.append(item)

    if not matched:
        return {"sessions": [], "query": q, "unavailable_sources": unavailable}

    imported_ids = Chats.get_existing_chat_ids_by_user_id(
        [item["id"] for item in matched], user.id
    )
    results: list[dict] = []
    for item in matched:
        imported = item["id"] in imported_ids
        if imported and not include_imported:
            continue
        results.append({**item, "imported": imported})
        if len(results) >= limit:
            break
    return {"sessions": results, "query": q, "unavailable_sources": unavailable}


# ---------------------------------------------------------------- transcript


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = []
        for part in content:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict) and part.get("type") in {"text", "input_text"}:
                parts.append(str(part.get("text") or part.get("content") or ""))
        return "\n".join(part for part in parts if part).strip()
    return str(content).strip() if content is not None else ""


def _timestamp(message: dict) -> int:
    raw = message.get("timestamp")
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return int(time.time())
    # hermes stores epoch seconds; guard against a millisecond value anyway.
    return int(value / 1000) if value > 1e12 else int(value)


def _tool_calls(raw: Any) -> list[dict]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return []
    if not isinstance(raw, list):
        return []
    return [call for call in raw if isinstance(call, dict)]


def _tool_block(index: int, call: dict) -> str:
    function = call.get("function") if isinstance(call.get("function"), dict) else {}
    name = function.get("name") or call.get("name") or "tool"
    arguments = function.get("arguments") or call.get("arguments") or ""
    if not isinstance(arguments, str):
        arguments = json.dumps(arguments, ensure_ascii=False)
    # Same renderer as live runs, so imported tool cards look identical.
    return _serialize_blocks(
        [
            {
                "type": "tool",
                "id": f"hermes-import-{index}",
                "name": str(name),
                "preview": arguments[:TOOL_PREVIEW_MAX_CHARS],
                "done": True,
                "duration": 0,
            }
        ]
    )


def split_run_notice(text: str) -> Optional[dict]:
    """A runner's completion notice row, split into what the chat shows.

    ``{"notice": first line, "agent", "run_id", "report"}``; ``report`` is the
    text after the first blank line (the runner's report, already sent to the
    person) and empty for the older form whose extra lines only instruct the
    model. None for any other text.
    """
    match = RUN_NOTICE_RE.match(text or "")
    if not match:
        return None
    first, _, rest = (text or "").strip().partition("\n")
    # The lines up to the first blank one tell hermes what to do with the
    # report ("不要再转述…完整结果见 …"); they are not for the person.
    _instructions, sep, report = rest.partition("\n\n")
    return {
        "notice": first.strip(),
        "agent": match.group(1),
        "run_id": match.group(2),
        "report": report.strip() if sep else "",
    }


def _row_id(row: dict) -> Optional[str]:
    value = row.get("id")
    return str(value) if type(value) in (str, int) and str(value) else None


async def _read_import_rows(root: str, headers: dict, session_id: str, session: dict) -> list[dict]:
    """Read in ascending order and fold *after* paging: a reply may start on the next page.

    A bounded partial prefix must never replace an existing conversation, or be cached as
    its current fingerprint. Older gateways without paging metadata get an explicit EOF
    probe, including when they silently clamp the requested page size.
    """
    url = f"{root}/api/sessions/{session_id}/messages"
    expected = session.get("message_count")
    expected = expected if type(expected) is int and expected >= 0 else 0
    offset = 0
    next_page_promised = False
    seen_ids = set()
    seen_pages = set()
    kept = []
    incomplete = "未能确认 Hermes 会话记录完整，对话没有更新，请重试"
    too_large = f"Hermes 会话超过单次导入上限（{IMPORT_MAX_MESSAGES} 条原始消息），未导入或覆盖对话"
    for _ in range(IMPORT_MAX_PAGES):
        limit = min(IMPORT_MESSAGE_LIMIT, IMPORT_MAX_MESSAGES - offset) or 1
        try:
            page = await _get_json(url, headers, {"order": "oldest", "limit": str(limit), "offset": str(offset)})
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as e:
            raise HermesSessionsError(502, incomplete) from e
        rows = page.get("data") if isinstance(page, dict) else None
        if (not isinstance(rows, list) or len(rows) > limit
                or not all(isinstance(row, dict) and isinstance(row.get("role"), str) for row in rows)
                or ("offset" in page and page["offset"] != offset)):
            raise HermesSessionsError(502, incomplete)
        total = page.get("total")
        if type(total) is int:
            expected = max(expected, total)
        has_more = page.get("has_more")
        if has_more is not None and not isinstance(has_more, bool):
            raise HermesSessionsError(502, incomplete)
        if not rows:
            # An empty probe is EOF only if the previous page did not promise more rows.
            if next_page_promised or has_more or offset < expected:
                raise HermesSessionsError(502, incomplete)
            return kept
        next_page_promised = has_more is True
        offset += len(rows)
        if offset > IMPORT_MAX_MESSAGES or (offset == IMPORT_MAX_MESSAGES and (has_more or expected > offset)):
            raise HermesSessionsError(413, too_large)
        ids = [key for row in rows if (key := _row_id(row)) is not None]
        if len(set(ids)) != len(ids) or seen_ids.intersection(ids):
            raise HermesSessionsError(502, incomplete)
        seen_ids.update(ids)
        if not ids:  # older gateways may not expose row IDs; catch one ignoring offset
            signature = _digest(rows)
            if signature in seen_pages:
                raise HermesSessionsError(502, incomplete)
            seen_pages.add(signature)
        # Tool results can be large and are never shown by fold_transcript.
        kept.extend(row for row in rows if row["role"] in ("user", "assistant") and row.get("display_kind") != "hidden")
        if has_more is False and offset == expected and len(rows) < limit:
            return kept
    raise HermesSessionsError(502, f"达到 Hermes 分页次数上限，{incomplete}")


def fold_transcript(messages: list[dict]) -> list[dict]:
    """One chat turn per user message.

    hermes stores a row per model call and per tool result. The chat wants a
    user message followed by a single assistant message, so assistant text and
    tool calls are appended to the current turn in order; tool results and
    system rows are dropped (live runs show tool cards as "Tool Executed" too).

    A runner's completion notice (see :data:`RUN_NOTICE_RE`) becomes the notice
    line plus the report as its reply, the way a report delivered to this web
    chat is stored (hermes_notify.append_report_turn): the turn carries
    ``notice`` ({"source", "run_id"}) for the user message's ``hermes_notice``.
    A turn may end up with no reply at all (a question the session never
    answered); build_chat_payload leaves its user message as the leaf instead
    of inventing an empty reply.

    What the gateway wrapped around a message (a skill bundle, the origin
    block, image and file notes, the knowledge-base recall list) is taken off
    (hermes_wrappers.unwrap_user_text); hermes' own notices (a background
    delegation or process reporting back) become notice lines with no report
    of their own; the agent loop's re-prompts are no turn, the reply after one
    stays in the turn it continues.
    """
    turns: list[dict] = []
    current: Optional[dict] = None
    tool_index = 0
    for message in messages:
        if not isinstance(message, dict):
            continue
        # Compaction scaffolding hermes blanks out for clients.
        if message.get("display_kind") == "hidden":
            continue
        role = message.get("role")
        if role == "user":
            text = _text(message.get("content"))
            if is_continuation_nudge(text):
                continue
            notice = split_run_notice(text)
            internal = None if notice else internal_notice(text, message.get("display_kind"))
            if notice:
                shown = notice["notice"]
            elif internal:
                shown = internal["notice"]
            else:
                shown = unwrap_user_text(text)
            current = {
                "user": shown,
                "assistant": [],
                "timestamp": _timestamp(message),
                "completed_at": None,
            }
            if message.get("timestamp") is None:
                current["missing_timestamp"] = True
            if (key := _row_id(message)) is not None:
                current["source_turn_id"] = f"user:{key}"
            if notice:
                current["notice"] = {
                    "source": f"{notice['agent']}-runner"[:64],
                    "run_id": notice["run_id"][:128],
                }
                if notice["report"]:
                    current["assistant"].append(notice["report"])
                    current["completed_at"] = current["timestamp"]
            elif internal:
                current["notice"] = {
                    "source": internal["source"],
                    "run_id": internal["run_id"][:128],
                }
            turns.append(current)
        elif role == "assistant":
            if current is None:
                current = {
                    "user": "",
                    "assistant": [],
                    "timestamp": _timestamp(message),
                    "completed_at": None,
                }
                if message.get("timestamp") is None:
                    current["missing_timestamp"] = True
                if (key := _row_id(message)) is not None:
                    current["source_turn_id"] = f"assistant:{key}"
                turns.append(current)
            text = _text(message.get("content"))
            if text:
                current["assistant"].append(text)
            for call in _tool_calls(message.get("tool_calls")):
                tool_index += 1
                current["assistant"].append(_tool_block(tool_index, call))
            current["completed_at"] = _timestamp(message)
    return [turn for turn in turns if turn["user"] or turn["assistant"]]


def _previous_ids(turns: list[dict], previous: Optional[dict]) -> dict[int, tuple[str, Optional[str]]]:
    """Keep anchors (including pre-upgrade UUIDs) without handing a bookmark to some
    other reply merely because it occupies the old row number. The upstream user row
    identifies its whole folded turn, even as the assistant adds text. For legacy
    imports use unambiguous timestamp + question matches, never two distinct source IDs.
    """
    history = (previous or {}).get("history") or {}
    nodes = history.get("messages") or {}
    if not nodes:
        return {}

    def options(source_id, stamp, question, answer):
        return [
            ("source", source_id) if source_id else None,
            ("exchange", stamp, question, answer),
            ("question", stamp, question),
            ("unstamped_exchange", question, answer),
        ]

    old = {}
    source_ids = {}
    for uid, node in nodes.items():
        if node.get("role") != "user":
            continue
        child_ids = node.get("childrenIds") or []
        aid = child_ids[0] if len(child_ids) == 1 else None
        reply = nodes.get(aid) or {}
        if reply.get("role") != "assistant" or reply.get("parentId") != uid:
            aid, reply = None, {}
        src = node.get("hermes_turn_id")
        content = _text(node.get("content"))
        notice = split_run_notice(content) or internal_notice(content)
        question = notice["notice"] if notice else unwrap_user_text(content)
        for k in options(src, node.get("timestamp"), question, _text(reply.get("content"))):
            if k is not None:
                old[k] = (uid, aid) if k not in old else None
        source_ids[uid] = src

    candidates = [
        options(t.get("source_turn_id"), t["timestamp"], t["user"],
                "\n\n".join(part for part in t["assistant"] if part).strip()) for t in turns
    ]
    counts = Counter(k for keys in candidates for k in keys if k is not None)
    matches = {}
    occupied = set()
    # Reserve strong matches first, so a weaker legacy match cannot steal one.
    for rank in range(4):
        for i, keys in enumerate(candidates):
            if rank == 3 and not turns[i].get("missing_timestamp"):
                continue
            k = keys[rank]
            pair = old.get(k)
            if i in matches or not pair or counts[k] != 1 or pair[0] in occupied:
                continue
            prior_source, new_source = source_ids[pair[0]], turns[i].get("source_turn_id")
            if prior_source and new_source and prior_source != new_source:
                continue
            matches[i] = pair
            occupied.add(pair[0])
    return matches


# An imported chat's title when neither the session nor a question gives one.
IMPORT_PLACEHOLDER_TITLE = "Hermes session"


def _first_question_title(questions) -> str:
    """The title an import gives a session without one: the first line of the first question
    (what the person said, not the quote of the message they replied to)."""
    for text in questions:
        lines = [
            line.strip() for line in str(text or "").splitlines()
            if line.strip() and not line.startswith(REPLY_QUOTE_PREFIX)
        ]
        if lines:
            return lines[0][:60]
    return ""


def build_chat_payload(session: dict, turns: list[dict], model: dict, previous: Optional[dict] = None) -> dict:
    """The chat JSON the web client would have produced for these turns.

    Never an assistant message without content: the page shows a finished
    empty reply as "the model returned an empty response". A turn with no
    reply leaves its user message as the next node's parent (or the leaf),
    marked ``done`` so the composer does not take it for a reply still
    streaming (Chat.svelte's ``messages.at(-1).done != true`` check) and
    queue the next message behind it forever.
    """
    model_id = model["id"]
    model_name = model.get("name") or model_id
    messages: dict[str, dict] = {}
    order: list[str] = []
    parent_id: Optional[str] = None

    def add(message: dict) -> None:
        nonlocal parent_id
        message["parentId"] = parent_id
        message["childrenIds"] = []
        if parent_id is not None:
            messages[parent_id]["childrenIds"].append(message["id"])
        messages[message["id"]] = message
        order.append(message["id"])
        parent_id = message["id"]

    prior_ids = _previous_ids(turns, previous)
    for i, turn in enumerate(turns):
        user_id, assistant_id = prior_ids.get(i, (None, None))
        reply = "\n\n".join(part for part in turn["assistant"] if part).strip()
        user = {
            "id": user_id or str(uuid.uuid4()),
            "role": "user",
            "content": turn["user"],
            "timestamp": turn["timestamp"],
            "models": [model_id],
        }
        if turn.get("source_turn_id"):
            user["hermes_turn_id"] = turn["source_turn_id"]
        if turn.get("notice"):
            user["hermes_notice"] = dict(turn["notice"])
        if not reply:
            user["done"] = True
        add(user)
        if not reply:
            continue
        assistant = {
            "id": assistant_id or str(uuid.uuid4()),
            "role": "assistant",
            "content": reply,
            "model": model_id,
            "modelName": model_name,
            "modelIdx": 0,
            "timestamp": turn["timestamp"],
            "done": True,
        }
        if turn.get("completed_at"):
            assistant["completedAt"] = turn["completed_at"]
        if model.get("model_ref") is not None:
            assistant["model_ref"] = model["model_ref"]
        add(assistant)

    title = (session.get("title") or "").strip() or _first_question_title(
        turn["user"] for turn in turns if not turn.get("notice")
    )
    return {
        "id": session["id"],
        "title": title or IMPORT_PLACEHOLDER_TITLE,
        "models": [model_id],
        "params": {},
        "files": [],
        "history": {"messages": messages, "currentId": parent_id},
        "messages": [messages[message_id] for message_id in order],
        "tags": [],
        "timestamp": int(time.time() * 1000),
    }


def _insert_chat_with_id(user_id: str, chat_id: str, payload: dict, meta: dict) -> ChatModel:
    # Same row builder as Chats.import_chat; only the id is ours.
    with get_db() as db:
        row = Chats._build_chat_row(
            user_id=user_id,
            chat_payload=payload,
            meta=meta,
            now=Chats._next_user_chat_timestamp(db, user_id),
        )
        row.id = chat_id
        db.add(row)
        db.commit()
        db.refresh(row)
        return ChatModel.model_validate(row)


def _digest(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, ensure_ascii=False, sort_keys=True, default=str).encode("utf-8")
    ).hexdigest()


def history_fingerprint(chat: Optional[dict]) -> str:
    """What the person can change in a chat: its messages' ids, roles and text.

    Other per-message fields (status history, a rendered card, a read mark)
    are written by the page as it shows the chat and say nothing about the
    chat having been continued.
    """
    history = (chat or {}).get("history") if isinstance(chat, dict) else None
    messages = history.get("messages") if isinstance(history, dict) else None
    items = sorted(
        (str(message_id), message.get("role"), message.get("content"))
        for message_id, message in (messages or {}).items()
        if isinstance(message, dict)
    ) if isinstance(messages, dict) else []
    return _digest(items)


def imported_chat_untouched(chat: Optional[dict], meta: Optional[dict]) -> bool:
    """True when an imported chat is still exactly what the import wrote.

    A chat continued here (a message sent, a reply regenerated, an answer
    edited, a runner report delivered) is the person's own from then on and
    a new import must not replace it. Imports since this check record the
    fingerprint of what they wrote; earlier ones always wrote exactly two
    messages per imported turn, so for those the message count is the
    preliminary check. Before replacing those older imports we also verify
    their content against the fetched transcript (_legacy_matches_remote).
    """
    entry = (meta or {}).get(HERMES_SESSION_META_KEY) if isinstance(meta, dict) else None
    if not isinstance(entry, dict):
        return False
    recorded = entry.get("history_fingerprint")
    if recorded:
        return history_fingerprint(chat) == recorded
    history = (chat or {}).get("history") if isinstance(chat, dict) else None
    messages = history.get("messages") if isinstance(history, dict) else None
    turns = entry.get("imported_turns")
    if not isinstance(messages, dict) or not isinstance(turns, int) or turns <= 0:
        return False
    return len(messages) == 2 * turns and not any(
        isinstance(message, dict) and message.get("hermes_notice")
        for message in messages.values()
    )


def _legacy_matches_remote(chat: dict, turns: list[dict]) -> bool:
    """Pre-fingerprint imports can pass the count check after an in-place edit.
    Replay their one saved branch through the current normalizer and require its
    content to match the upstream prefix before migrating it. Do not guess when
    Hermes has rewritten history either.
    """
    history = chat.get("history") or {}
    nodes = history.get("messages") or {}
    current = history.get("currentId")
    branch, visited = [], set()
    while current and current in nodes and current not in visited:
        node = nodes[current]
        if not isinstance(node, dict):
            return False
        visited.add(current)
        branch.append(node)
        current = node.get("parentId")
    if current or len(visited) != len(nodes):
        return False
    old = fold_transcript(list(reversed(branch)))
    if not old or len(old) > len(turns):
        return False
    for i, (left, right) in enumerate(zip(old, turns)):
        if left["user"] != right["user"]:
            return False
        before = "\n\n".join(left["assistant"])
        after = "\n\n".join(right["assistant"])
        if before != after and not (i == len(old) - 1 and (not before or after.startswith(before + "\n\n"))):
            return False
    return True


def _strip_result_header(body: str, agent: str, run_id: str) -> str:
    """result.md without the runner's own header (reclaude-notify.py's
    _strip_result_header): the report's first two lines already say it."""
    lines = body.splitlines()
    if not lines or not re.match(
        rf"#\s+{re.escape(agent)}\s+run\s+{re.escape(run_id)}\s*$", lines[0].strip()
    ):
        return body
    for index, line in enumerate(lines[1:], start=1):
        if line.strip() == "---":
            return "\n".join(lines[index + 1 :]).strip()
        if line.strip() and not line.lstrip().startswith("- "):
            break
    return body


def _report_body(result_md: str, agent: str, run_id: str) -> str:
    """result.md as build_digest puts it under the report's header lines."""
    body = _strip_result_header(result_md.strip(), agent, run_id)
    head, _, last = body.rpartition("\n")
    if any(marker in last for marker in QUOTA_FOOTER_MARKERS):
        body = re.sub(r"\n+-{3,}\s*$", "", head.rstrip()).rstrip()
    return body


def expand_truncated_report(report: str, result_md: str, agent: str, run_id: str) -> Optional[str]:
    """The report with its cut body replaced by the whole of result.md.

    None when the report was not cut, or when result.md does not continue the
    excerpt the report holds (a different file, a rewritten body) — then the
    report stays as Telegram got it.
    """
    match = TRUNCATED_REPORT_RE.search(report or "")
    if not match:
        return None
    start = report.find("\n\n")
    if start < 0 or start >= match.start():
        return None
    excerpt = report[start + 2 : match.start()].rstrip()
    body = _report_body(result_md or "", agent, run_id)
    if not excerpt or not body.startswith(excerpt) or len(body) <= len(excerpt):
        return None
    return report[: start + 2] + body + report[match.end() :]


async def _fetch_result_md(root: str, headers: dict, path: str) -> Optional[str]:
    """result.md through hermes' GET /v1/media (the endpoint HaloWebUI already
    reads a report's MEDIA files from); None when hermes refuses or is away."""
    timeout = aiohttp.ClientTimeout(total=FULL_REPORT_TIMEOUT_SECONDS)
    try:
        async with aiohttp.ClientSession(trust_env=True, timeout=timeout) as session:
            async with session.get(
                f"{root}/v1/media",
                params={"path": path},
                headers=headers,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
            ) as resp:
                if resp.status != 200:
                    return None
                data = await resp.content.read(FULL_REPORT_MAX_BYTES + 1)
                if len(data) > FULL_REPORT_MAX_BYTES:
                    return None
                return data.decode("utf-8", errors="replace")
    except Exception as e:
        log.info("hermes session import: full report %s not read: %s", path, e)
        return None


async def complete_truncated_reports(turns: list[dict], root: str, headers: dict) -> None:
    """Telegram gets a runner report cut at 6000 characters; the chat shows the
    whole result.md when hermes can hand it over, the cut report otherwise."""
    for turn in turns:
        notice = turn.get("notice")
        if not notice or not turn["assistant"]:
            continue
        report = turn["assistant"][0]
        match = TRUNCATED_REPORT_RE.search(report)
        if not match:
            continue
        path = match.group(1)
        run_id = notice.get("run_id") or ""
        # Only the run's own result.md, never a path the text merely names.
        if not run_id or f"/{run_id}/" not in path or ".." in path:
            continue
        result_md = await _fetch_result_md(root, headers, path)
        if not result_md:
            continue
        agent = (notice.get("source") or "").removesuffix("-runner")
        expanded = expand_truncated_report(report, result_md, agent, run_id)
        if expanded:
            turn["assistant"][0] = expanded


def _transcript_fingerprint(turns: list[dict]) -> str:
    # Without the times: a row hermes stored without one is stamped "now".
    return _digest(
        [
            {k: v for k, v in turn.items() if k not in ("timestamp", "completed_at")}
            for turn in turns
        ]
    )


def _import_meta_entry(
    session_id: str, session: dict, turns: list[dict], payload: dict,
    transcript_fingerprint: str, media: Optional[dict] = None,
) -> dict:
    """*transcript_fingerprint*: of hermes' turns as read (before files were swapped in), so
    an unchanged session is never imported again. *media*: what :func:`_show_imported_media`
    stored, reused by the next import."""
    return {
        "session_id": session_id,
        "source": session.get("source"),
        "imported_at": int(time.time()),
        "imported_turns": len(turns),
        "transcript_fingerprint": transcript_fingerprint,
        "history_fingerprint": history_fingerprint(payload),
        **({"media": media} if media is not None else {}),
    }


def _turns_have_media(turns: list[dict]) -> bool:
    from open_webui.utils.hermes_media import has_media

    return any(has_media(part) for turn in turns for part in turn["assistant"])


async def _show_imported_media(
    request, user, chat_id: str, turns: list[dict], root: str, headers: dict, stored: dict
) -> None:
    """The files Telegram / QQ replies hand over (``MEDIA:<path>``: a runner's video,
    picture or document) fetched from Hermes into the user's files and shown in place, the
    way a report delivered to a web chat shows them (hermes_notify._show_report_media).
    *stored* (path → [url, content type]) is filled, and a path already in it (an earlier
    import of this chat) is not stored twice. A file Hermes cannot hand out stays named."""
    from open_webui.utils.hermes_agent import _store_generated_file
    from open_webui.utils.hermes_media import has_media, hermes_media_url, localize_media_tags
    from open_webui.utils.video_library import sample_aware

    media_url = hermes_media_url(root)
    for turn in turns:
        if not any(has_media(part) for part in turn["assistant"]):
            continue
        run_id = (turn.get("notice") or {}).get("run_id")
        metadata = {
            "chat_id": chat_id,
            "media_origin": "runner" if run_id else "hermes",
            "video_run": {"run_id": run_id, "runner": turn["notice"]["source"]} if run_id else None,
        }

        def _storer(part, metadata=metadata):
            metadata = sample_aware(metadata, part)  # 画面小样 stay out of the library

            def _store(name, handle, content_type):
                return _store_generated_file(request, user, metadata, name, handle, content_type)

            return _store

        try:
            turn["assistant"] = [
                await localize_media_tags(part, media_url, headers, _storer(part), stored=stored)
                if has_media(part) else part
                for part in turn["assistant"]
            ]
        except Exception as e:  # never lose the import over a file
            log.warning(f"hermes session media skipped for chat {chat_id}: {e}")


def _replace_imported_chat(
    user_id: str, chat_id: str, payload: dict, entry: dict, expected_history: str
) -> Optional[ChatModel]:
    """Swap an untouched imported chat's messages for a fresh import.

    The check is repeated under the row lock, so a message sent from the page
    between reading the chat and writing it wins over the import. The title,
    folder, pins, tags and composer settings stay; None when the chat was continued
    meanwhile. A competing refresh or deletion is an explicit conflict or not-found.
    """
    with chat_write_lock(chat_id), get_db() as db:
        # SQLite ignores FOR UPDATE. Take its write reservation before reading the
        # current history; another worker must not insert a local reply between
        # this check and the replacement. No upstream I/O is done in this block.
        if db.get_bind().dialect.name == "sqlite":
            db.execute(sql_text("BEGIN IMMEDIATE"))
        row = (
            db.query(Chat)
            .filter(Chat.id == chat_id, Chat.user_id == user_id)
            .with_for_update()
            .first()
        )
        if row is None:
            raise HermesSessionsError(404, "导入期间对话已被删除")
        if not imported_chat_untouched(row.chat, row.meta):
            return None
        if history_fingerprint(row.chat) != expected_history:
            raise HermesSessionsError(409, "另一项导入已更新这条对话，请重新打开以同步")
        chat = dict(row.chat or {})
        chat.pop("messages", None)
        chat["history"] = payload["history"]
        chat["models"] = payload["models"]
        chat["title"] = row.title or chat.get("title") or payload["title"]
        row.chat = chat
        flag_modified(row, "chat")
        meta = dict(row.meta) if isinstance(row.meta, dict) else {}
        meta[HERMES_SESSION_META_KEY] = entry
        row.meta = meta
        flag_modified(row, "meta")
        row.updated_at = Chats._next_user_chat_timestamp(db, user_id)
        db.commit()
        db.refresh(row)
        return ChatModel.model_validate(row)


async def _announce_reimport(user_id: str, chat_id: str) -> None:
    """Tell open tabs of the chat to reload it (Chat.svelte: chat:reload)."""
    try:
        from open_webui.socket.main import get_event_emitter

        emitter = get_event_emitter(
            {"user_id": user_id, "chat_id": chat_id, "message_id": ""}, update_db=False
        )
        await emitter(
            {"type": "chat:reload", "data": {"reason": "hermes_import", "source": "hermes_import"}}
        )
    except Exception as e:  # the chat is saved; it shows on the next open
        log.info("hermes session re-import: reload event for %s failed: %s", chat_id, e)


async def import_session(
    request, user, *, session_id: str, model_id: Optional[str] = None
) -> dict:
    """Import a hermes session as the chat with the session's id.

    Importing again refreshes the chat from hermes' transcript (turns said on
    Telegram since, or what an earlier import got wrong) as long as nobody
    continued the chat here (:func:`imported_chat_untouched`); a continued
    chat is left as it is.

    Then the chat is titled and sorted into one of the person's folders in the
    background (:func:`schedule_import_tasks`); the answer does not wait.
    """
    result = await _import_session(request, user, session_id=session_id, model_id=model_id)
    schedule_import_tasks(
        request, user, result["chat_id"], refreshed=bool(result["created"] or result["updated"])
    )
    return result


async def _import_session(
    request, user, *, session_id: str, model_id: Optional[str] = None
) -> dict:
    validate_session_id(session_id)
    existing = Chats.get_chat_by_id_and_user_id(session_id, user.id)
    unchanged = {
        "chat_id": existing.id if existing else session_id,
        "title": existing.title if existing else "",
        "created": False,
        "updated": False,
        "imported_turns": 0,
    }
    if existing is not None and not imported_chat_untouched(existing.chat, existing.meta):
        # Continued here: never overwritten. What was said on Telegram / QQ since is added
        # after the page's own messages (_append_session_tail); the page says so (TaskInboxModal).
        return await _append_session_tail(request, user, existing, unchanged, model_id)
    if existing is None and Chats.get_chat_by_id(session_id) is not None:
        raise HermesSessionsError(409, "this hermes session is already another user's chat")

    model = await resolve_hermes_model(request, user, model_id)
    root, headers = _connection(request, user, model)
    session = unwrap_session(
        await _get_json(f"{root}/api/sessions/{session_id}", headers)
    )
    source = session.get("source")
    if source not in SOURCES:
        raise HermesSessionsError(
            400,
            "only Telegram, QQ and CLI sessions can be imported "
            f"(this one is {source or 'unknown'})",
        )
    rows = await _read_import_rows(root, headers, session_id, session)
    turns = fold_transcript(rows)
    if not turns:
        raise HermesSessionsError(422, "Hermes 会话没有可导入的消息，对话没有更新")
    previous = ((existing.meta or {}).get(HERMES_SESSION_META_KEY) or {}) if existing else {}
    if existing and not previous.get("history_fingerprint") and not _legacy_matches_remote(existing.chat, turns):
        return {**unchanged, "continued_here": True}
    await complete_truncated_reports(turns, root, headers)
    fingerprint = _transcript_fingerprint(turns)
    has_files = _turns_have_media(turns)
    # An import from before files were shown has no "media" yet: it is imported once more.
    if (existing is not None and previous.get("transcript_fingerprint") == fingerprint
            and (not has_files or isinstance(previous.get("media"), dict))):
        return unchanged  # nothing new in hermes since the last import
    media = None
    if has_files:
        media = dict(previous["media"]) if isinstance(previous.get("media"), dict) else {}
        await _show_imported_media(request, user, session_id, turns, root, headers, media)

    payload = build_chat_payload({**session, "id": session_id}, turns, model, existing.chat if existing else None)
    entry = _import_meta_entry(session_id, session, turns, payload, fingerprint, media)

    if existing is not None:
        chat = _replace_imported_chat(user.id, session_id, payload, entry, history_fingerprint(existing.chat))
        if chat is None:
            return {**unchanged, "continued_here": True}
        await _announce_reimport(user.id, session_id)
        log.info(
            f"re-imported hermes {source} session {session_id} for user {user.id} "
            f"({len(turns)} turns)"
        )
        return {
            "chat_id": chat.id,
            "title": chat.title,
            "created": False,
            "updated": True,
            "imported_turns": len(turns),
        }

    chat = _insert_chat_with_id(
        user.id, session_id, payload, {HERMES_SESSION_META_KEY: entry}
    )
    log.info(
        f"imported hermes {source} session {session_id} "
        f"as chat for user {user.id} ({len(turns)} turns)"
    )
    return {
        "chat_id": chat.id,
        "title": chat.title,
        "created": True,
        "updated": False,
        "imported_turns": len(turns),
    }


# ------------------------------------------------- continued here: add the new turns

_WS_RE = re.compile(r"\s+")


def _turn_text_key(text: Any) -> str:
    return _WS_RE.sub(" ", str(text or "")).strip()[:500]


def _local_turn_keys(node: dict) -> dict:
    """What identifies a user message of this chat in hermes' transcript: the row an import
    took it from, the runner run its notice reports, else what the person said."""
    content = _text(node.get("content"))
    notice = node.get("hermes_notice") if isinstance(node.get("hermes_notice"), dict) else None
    run_id = (notice or {}).get("run_id") or ((split_run_notice(content) or {}).get("run_id"))
    return {
        "source": node.get("hermes_turn_id") or None,
        "run": run_id or None,
        "text": _turn_text_key(unwrap_user_text(content)),
        "notice": bool(notice or run_id),
    }


def _turn_matches(local: dict, turn: dict) -> bool:
    if local["source"]:
        return local["source"] == turn.get("source_turn_id")
    if local["run"]:
        return local["run"] == (turn.get("notice") or {}).get("run_id")
    return bool(local["text"]) and local["text"] == _turn_text_key(turn["user"])


def session_tail(branch: list[dict], turns: list[dict]) -> list[dict]:
    """The turns of hermes' transcript said after this chat's current branch: on Telegram /
    QQ after the person continued the chat here (a turn sent from here is in the transcript
    too, the chat continues the same session).

    The branch's user messages are matched to the transcript in order; a report delivered
    only to this page, or a turn sent to another model, has no row there and is passed
    over. Nothing when the last thing the person said here is not in the transcript (the
    branch cannot be placed), or when nothing of it is. A report this page already shows is
    not added again, nor a question at the end hermes has not answered yet (it comes with
    the next refresh, with its answer)."""
    local = [_local_turn_keys(node) for node in branch if node.get("role") == "user"]
    if not local or not turns:
        return []
    position, last_matched = 0, -1
    said_matched = None  # whether the latest non-notice message here was found
    for keys in local:
        found = next((k for k in range(position, len(turns)) if _turn_matches(keys, turns[k])), None)
        if found is not None:
            position, last_matched = found + 1, found
        if not keys["notice"]:
            said_matched = found is not None
    if last_matched < 0 or said_matched is False:
        return []
    shown_runs = {keys["run"] for keys in local if keys["run"]}
    tail = [
        turn for turn in turns[last_matched + 1:]
        if (turn.get("notice") or {}).get("run_id") not in shown_runs
    ]
    while tail and not tail[-1]["assistant"] and not tail[-1].get("notice"):
        tail.pop()
    return tail


def _append_imported_turns(
    user_id: str, chat_id: str, payload: dict, expected_history: str, leaf: str, entry: dict
) -> Optional[ChatModel]:
    """Hang *payload*'s messages under the chat's current leaf. None when the chat changed
    since it was read (a message sent here wins; the next refresh tries again)."""
    with chat_write_lock(chat_id), get_db() as db:
        if db.get_bind().dialect.name == "sqlite":
            db.execute(sql_text("BEGIN IMMEDIATE"))
        row = (
            db.query(Chat)
            .filter(Chat.id == chat_id, Chat.user_id == user_id)
            .with_for_update()
            .first()
        )
        if row is None or history_fingerprint(row.chat) != expected_history:
            return None
        chat = dict(row.chat or {})
        history = dict(chat.get("history") or {})
        messages = dict(history.get("messages") or {})
        if history.get("currentId") != leaf or leaf not in messages:
            return None
        added = payload["history"]["messages"]
        first = next(m for m in added.values() if m.get("parentId") is None)
        first["parentId"] = leaf
        parent = dict(messages[leaf])
        parent["childrenIds"] = [*(parent.get("childrenIds") or []), first["id"]]
        messages[leaf] = parent
        messages.update(added)
        history["messages"] = messages
        history["currentId"] = payload["history"]["currentId"]
        chat["history"] = history
        chat.pop("messages", None)
        row.chat = chat
        flag_modified(row, "chat")
        meta = dict(row.meta) if isinstance(row.meta, dict) else {}
        meta[HERMES_SESSION_META_KEY] = entry
        row.meta = meta
        flag_modified(row, "meta")
        row.updated_at = Chats._next_user_chat_timestamp(db, user_id)
        db.commit()
        db.refresh(row)
        return ChatModel.model_validate(row)


def _settled_leaf(branch: list[dict]) -> bool:
    """No reply of this page is still being written at the end of the branch."""
    last = branch[-1] if branch else None
    return isinstance(last, dict) and (last.get("role") == "user" or last.get("done") is not False)


async def _append_session_tail(request, user, existing: ChatModel, unchanged: dict,
                               model_id: Optional[str]) -> dict:
    continued = {**unchanged, "continued_here": True}
    branch, leaf = _branch(existing.chat)
    previous = (existing.meta or {}).get(HERMES_SESSION_META_KEY)
    if not branch or not leaf or not isinstance(previous, dict) or not _settled_leaf(branch):
        return continued
    model = await resolve_hermes_model(request, user, model_id)
    root, headers = _connection(request, user, model)
    session_id = existing.id
    session = unwrap_session(await _get_json(f"{root}/api/sessions/{session_id}", headers))
    if session.get("source") not in SOURCES:
        return continued
    turns = fold_transcript(await _read_import_rows(root, headers, session_id, session))
    fingerprint = _transcript_fingerprint(turns)
    if previous.get("tail_fingerprint") == fingerprint:
        return continued  # nothing new in hermes since the last look
    tail = session_tail(branch, turns)
    entry = {**previous, "tail_fingerprint": fingerprint}
    if tail:
        await complete_truncated_reports(tail, root, headers)
        if _turns_have_media(tail):
            media = dict(previous["media"]) if isinstance(previous.get("media"), dict) else {}
            await _show_imported_media(request, user, session_id, tail, root, headers, media)
            entry["media"] = media
        entry["appended_at"] = int(time.time())
    payload = build_chat_payload({**session, "id": session_id}, tail, model) if tail else None
    if payload is None:
        _store_tail_fingerprint(user.id, session_id, history_fingerprint(existing.chat), entry)
        return continued
    chat = _append_imported_turns(user.id, session_id, payload, history_fingerprint(existing.chat), leaf, entry)
    if chat is None:
        return continued
    await _announce_reimport(user.id, session_id)
    log.info(f"hermes {session.get('source')} session {session_id}: added {len(tail)} turns after the page's own")
    return {**continued, "title": chat.title, "updated": True, "imported_turns": len(tail), "appended_turns": len(tail)}


def _store_tail_fingerprint(user_id: str, chat_id: str, expected_history: str, entry: dict) -> None:
    """Remember a transcript with nothing to add, so the next look skips it."""
    with chat_write_lock(chat_id), get_db() as db:
        row = db.query(Chat).filter(Chat.id == chat_id, Chat.user_id == user_id).first()
        if row is None or history_fingerprint(row.chat) != expected_history:
            return
        meta = dict(row.meta) if isinstance(row.meta, dict) else {}
        meta[HERMES_SESSION_META_KEY] = entry
        row.meta = meta
        flag_modified(row, "meta")
        db.commit()


# ------------------------------------------------------------ folder (对话分组)

# What the folder classifier reads of an imported chat: the opening exchange and
# the latest messages, each cut to the part about the person's questions
# (mode_chats.relevant_excerpt) — a runner report can run to tens of thousands
# of characters. Within format_chat_history's 8 messages and 3000 characters, so
# the opening question is never what falls off.
FOLDER_EXCERPT_MESSAGES = 8
FOLDER_EXCERPT_CHARS = {"user": 300, "assistant": 400}
_DETAILS_BLOCK_RE = re.compile(r"<details\b[^>]*>.*?</details>", re.S | re.I)
_import_tasks: dict[str, asyncio.Task] = {}


def _branch(chat: Optional[dict]) -> tuple[list[dict], Optional[str]]:
    """The user and assistant messages on the chat's current branch, and its leaf id."""
    from open_webui.utils.misc import get_message_list

    history = chat.get("history") if isinstance(chat, dict) else None
    history = history if isinstance(history, dict) else {}
    leaf = history.get("currentId")
    messages = history.get("messages")
    path = (get_message_list(messages, leaf) if isinstance(messages, dict) and leaf else None) or []
    branch = [
        message for message in path
        if isinstance(message, dict) and message.get("role") in FOLDER_EXCERPT_CHARS
    ]
    return branch, leaf


def folder_inputs(chat: Optional[dict]) -> tuple[list[dict], int, Optional[str]]:
    """``(messages, user_message_count, leaf id)`` of a chat for the folder classifier.

    Counted like an ordinary chat's background tasks (every user message on
    the branch), so the milestones of a chat continued here go on from there.
    """
    from open_webui.utils.mode_chats import relevant_excerpt, search_terms

    branch, leaf = _branch(chat)
    count = sum(1 for message in branch if message["role"] == "user")
    terms = search_terms(
        *(_text(m.get("content")) for m in branch if m["role"] == "user" and not m.get("hermes_notice"))
    )
    excerpts = []
    for message in branch[:2] + branch[2:][-(FOLDER_EXCERPT_MESSAGES - 2):]:
        text = _DETAILS_BLOCK_RE.sub("", _text(message.get("content")))  # tool cards
        text = relevant_excerpt(text, terms, FOLDER_EXCERPT_CHARS[message["role"]])
        if text:
            excerpts.append({"role": message["role"], "content": text})
    return excerpts, count, leaf


_session_refresh_tasks: dict[str, asyncio.Task] = {}
# Asked again while a refresh ran (the reporter's "over" usually comes before the report is
# delivered, the notifier's after): that refresh goes once more when it is done.
_session_refresh_again: set[str] = set()


def schedule_imported_session_refresh(request, chat_id: str) -> Optional[asyncio.Task]:
    """A Telegram / QQ runner's report reached its conversation (reclaude-notify.py posts
    mode=progress, finished, for the session): when that conversation is imported here,
    re-import it in the background so the report shows in the chat too. import_session
    leaves a chat continued here alone and tells open tabs to reload. One at a time per chat."""
    if not SESSION_ID_RE.match(chat_id or ""):
        return None
    if chat_id in _session_refresh_tasks:
        _session_refresh_again.add(chat_id)
        return _session_refresh_tasks[chat_id]
    chat = Chats.get_chat_by_id(chat_id)
    if chat is None or not (chat.meta or {}).get(HERMES_SESSION_META_KEY):
        return None
    from open_webui.models.users import Users

    user = Users.get_user_by_id(chat.user_id)
    if user is None:
        return None

    async def refresh() -> None:
        while True:
            _session_refresh_again.discard(chat_id)
            try:
                await import_session(request, user, session_id=chat_id)
            except Exception as e:  # the report is in Telegram / QQ either way
                log.info("hermes session %s: refresh after a runner report failed: %s", chat_id, e)
            if chat_id not in _session_refresh_again:
                return

    task = asyncio.create_task(refresh())
    _session_refresh_tasks[chat_id] = task
    task.add_done_callback(lambda _task: _session_refresh_tasks.pop(chat_id, None))
    return task


def _titles_enabled(request, user) -> bool:
    """Automatic titles are on (admin: ENABLE_TITLE_GENERATION; the person: 设置 › 自动生成标题,
    ``ui.title.auto``)."""
    config = getattr(getattr(getattr(request, "app", None), "state", None), "config", None)
    if not getattr(config, "ENABLE_TITLE_GENERATION", True):
        return False
    settings = getattr(user, "settings", None)
    ui = settings.get("ui") if isinstance(settings, dict) else getattr(settings, "ui", None)
    title = ui.get("title") if isinstance(ui, dict) else None
    return not (isinstance(title, dict) and title.get("auto") is False)


def import_title_due(chat: ChatModel, user_message_count: int) -> bool:
    """Whether the task after an import may (re)title the chat, on an ordinary chat's cadence.

    The title the import gave it (the first question, or the placeholder) gives way to a
    generated one, which is refreshed at the title milestones (turn 3, 6, 9 ...) as turns come
    in. A session's own title (Hermes', or one set with /title) and a title renamed here stay.
    """
    from open_webui.models.chats import DEFAULT_CHAT_TITLE, get_title_generation_metadata
    from open_webui.utils.folder_assignment import (
        is_folder_assignment_milestone,
        missed_folder_assignment_milestone,
    )

    marker = get_title_generation_metadata(chat.meta)
    if not marker:
        title = (chat.title or "").strip()
        branch, _leaf = _branch(chat.chat)
        first = _first_question_title(
            _text(m.get("content")) for m in branch if m["role"] == "user" and not m.get("hermes_notice")
        )
        return title in {"", IMPORT_PLACEHOLDER_TITLE, DEFAULT_CHAT_TITLE} or title == first
    if marker.get("auto_generated") is not True:
        return False
    if marker.get("last_status") != "generated":
        return True
    last = marker.get("last_user_message_count")
    if isinstance(last, bool) or not isinstance(last, int):
        return True
    return user_message_count > last and (
        is_folder_assignment_milestone(user_message_count)
        or missed_folder_assignment_milestone(last, user_message_count)
    )


def _mark_import_title(chat_id: str, user_id: str, title: str) -> bool:
    """Record the title an import gave the chat as an automatic one (``last_status``
    ``fallback``), so a generated title may replace it; False when it was renamed meanwhile."""
    from open_webui.models.chats import TITLE_GENERATION_META_KEY

    with chat_write_lock(chat_id), get_db() as db:
        row = db.query(Chat).filter(Chat.id == chat_id, Chat.user_id == user_id).first()
        if row is None or (row.title or "") != (title or ""):
            return False
        meta = dict(row.meta) if isinstance(row.meta, dict) else {}
        if TITLE_GENERATION_META_KEY in meta:
            marker = meta[TITLE_GENERATION_META_KEY]
            return isinstance(marker, dict) and marker.get("auto_generated") is True
        meta[TITLE_GENERATION_META_KEY] = {"auto_generated": True, "last_status": "fallback"}
        row.meta = meta
        flag_modified(row, "meta")
        db.commit()
        return True


async def _title_imported_chat(
    request, user, chat: ChatModel, *, messages: list[dict], count: int, leaf: Optional[str], model_id: str
) -> Optional[str]:
    """Generate the imported chat's title on the external task model (the title rule of
    utils/task.py holds); the new title, or None when it stayed (a failure is tried again at
    the next import)."""
    from open_webui.env import TITLE_GENERATION_TIMEOUT
    from open_webui.models.chats import get_title_generation_metadata
    from open_webui.routers.tasks import generate_title
    from open_webui.utils.mode_chats import title_from

    if not get_title_generation_metadata(chat.meta) and not _mark_import_title(chat.id, user.id, chat.title):
        return None
    try:
        title = title_from(await asyncio.wait_for(
            generate_title(request, {
                "model": model_id,
                "messages": [dict(message) for message in messages],
                "chat_id": chat.id,
                "require_external_task_model": True,
            }, user),
            timeout=TITLE_GENERATION_TIMEOUT,
        ))
    except Exception as exc:
        log.info("imported chat %s: title generation failed: %s", chat.id, exc)
        return None
    if not title:
        log.info("imported chat %s: no title fit the title rule", chat.id)
        return None
    updated = Chats.update_chat_title_by_id(
        chat.id, title, auto_generated=True, last_user_message_count=count,
        source_message_id=leaf, generation_status="generated",
    )
    return updated.title if updated else None


def schedule_import_tasks(request, user, chat_id: str, *, refreshed: bool) -> Optional[asyncio.Task]:
    """Title an imported chat and sort it into one of the person's folders in the background,
    on the ordinary chat's rules (:func:`import_title_due`; utils/folder_assignment.py,
    ``on_import``).

    ``refreshed``: this import wrote the chat (new, or re-imported with new turns). Otherwise
    only a chat never sorted is sorted (an import from before this existed, or one continued
    here: never_sorted_into_folder), and only a title still due is made. One task per chat at a
    time, referenced until it ends.
    """
    config = getattr(getattr(getattr(request, "app", None), "state", None), "config", None)
    if not (getattr(config, "ENABLE_FOLDER_AUTO_ASSIGNMENT", False) or _titles_enabled(request, user)):
        return None
    if chat_id in _import_tasks:
        log.info("imported chat %s: title and folder already running", chat_id)
        return None
    task = asyncio.create_task(_organize_imported_chat(request, user, chat_id, refreshed=refreshed))
    _import_tasks[chat_id] = task
    task.add_done_callback(lambda _task: _import_tasks.pop(chat_id, None))
    return task


async def _organize_imported_chat(request, user, chat_id: str, *, refreshed: bool) -> None:
    from open_webui.models.folders import Folders
    from open_webui.routers.tasks import external_task_model_problem
    from open_webui.utils.folder_assignment import build_folder_candidates, never_sorted_into_folder
    from open_webui.utils.mode_chats import auto_folder
    from open_webui.utils.team_chats import emit_chat_event

    try:
        chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
        if chat is None or chat.archived or not isinstance(
            (chat.meta or {}).get(HERMES_SESSION_META_KEY), dict
        ):
            return
        messages, count, leaf = folder_inputs(chat.chat)
        models = (chat.chat or {}).get("models") or []
        model_id = str(models[0] or "") if models else ""
        if not messages or not model_id:
            return
        title_due = _titles_enabled(request, user) and import_title_due(chat, count)
        config = getattr(getattr(getattr(request, "app", None), "state", None), "config", None)
        sort_due = (
            getattr(config, "ENABLE_FOLDER_AUTO_ASSIGNMENT", False)
            and (refreshed or never_sorted_into_folder(chat.folder_id, chat.meta))
        )
        if sort_due and not build_folder_candidates(Folders.get_folders_by_user_id(user.id)):
            log.info("imported chat %s: no folders to sort it into", chat_id)
            sort_due = False
        if not (title_due or sort_due):
            return
        # The chat's model is a Hermes agent: asking it would start a run. Only an
        # external text task model titles and classifies; without one, nothing is recorded.
        problem = await external_task_model_problem(request, user, model_id)
        if problem:
            log.info("imported chat %s: not titled or sorted into a folder: %s", chat_id, problem)
            return
        if title_due:
            title = await _title_imported_chat(
                request, user, chat, messages=messages, count=count, leaf=leaf, model_id=model_id
            )
            if title:
                # The sidebar and an open tab show it at once (+layout.svelte, Chat.svelte).
                await emit_chat_event(user.id, chat_id, "chat:title", title)
        if not sort_due:
            return
        title = Chats.get_chat_title_by_id(chat_id) or chat.title
        folder_id = await auto_folder(
            request, user, chat, messages=messages, model_id=model_id, message_id=leaf,
            user_message_count=count, title=title, label="imported chat",
            on_import=True, require_external_task_model=True,
        )
        if folder_id != chat.folder_id:
            # The sidebar reloads its chats and folders on chat:title (+layout.svelte).
            title = Chats.get_chat_title_by_id(chat_id) or title
            await emit_chat_event(user.id, chat_id, "chat:title", title)
    except Exception:
        log.exception("imported chat %s: title or folder assignment failed", chat_id)


# ------------------------------------------------------------ model options

MODEL_OPTIONS_CACHE_SECONDS = 300
_MODEL_OPTIONS_CACHE: dict = {}
_MODEL_OPTIONS_REFRESH: dict = {}


def _model_option_id(model: Any) -> str:
    if isinstance(model, dict):
        model = model.get("id") or model.get("name")
    return str(model or "").strip()


OAUTH_MODEL_PROVIDERS = frozenset(
    {"openai-codex", "nous", "qwen-oauth", "minimax-oauth", "xai-oauth"}
)


def condense_model_options(body: Any) -> dict:
    """hermes' GET /api/model/options, reduced to the models its config
    chooses: hermes' default, every user-defined provider's selected model
    (custom_providers / providers), and every authenticated OAuth provider's
    model list (e.g. openai-codex).

    The inventory is hermes' whole picker: providers it found through ambient
    credentials (anthropic, openai-api, moa) and every id an endpoint's
    /v1/models advertises — thousands on a relay — none of which the config
    picked. Hermes lists a custom entry's selected model first; the current
    provider's list is re-probed and sorted, so its choice is the top-level
    `model`."""
    body = body if isinstance(body, dict) else {}
    default_model = _model_option_id(body.get("model"))
    default_provider = str(body.get("provider") or "").strip()

    def is_current(row: dict) -> bool:
        slug = str(row.get("slug") or "").strip()
        return bool(row.get("is_current")) or bool(slug and slug == default_provider)

    providers = []
    seen_custom = set()
    seen_slugs = set()
    rows = [row for row in body.get("providers") or [] if isinstance(row, dict)]
    # The current provider first: the model it runs is the one to keep when
    # another row repeats it.
    rows.sort(key=lambda row: not is_current(row))
    for provider in rows:
        slug = str(provider.get("slug") or "").strip()
        if not slug or slug in seen_slugs or not provider.get("authenticated"):
            continue
        current = is_current(provider)
        is_oauth = slug in OAUTH_MODEL_PROVIDERS
        if not current and not provider.get("is_user_defined") and not is_oauth:
            continue
        if is_oauth:
            models: list[str] = []
            seen_in_provider: set[str] = set()
            if current and default_model:
                models.append(default_model)
                seen_in_provider.add(default_model)
            for model_id in map(_model_option_id, provider.get("models") or []):
                if model_id and model_id not in seen_in_provider:
                    seen_in_provider.add(model_id)
                    models.append(model_id)
            if not models:
                continue
            seen_slugs.add(slug)
            providers.append(
                {
                    "slug": slug,
                    "name": str(provider.get("name") or slug),
                    "current": current,
                    "models": models,
                }
            )
            continue
        if current and default_model:
            model = default_model
        else:
            model = next(
                (
                    model_id
                    for model_id in map(_model_option_id, provider.get("models") or [])
                    if model_id
                ),
                "",
            )
        # `providers: custom: models:` (per-model settings, no endpoint of its
        # own) repeats the default model under a bare "custom" row.
        if not model or model in seen_custom:
            continue
        seen_custom.add(model)
        seen_slugs.add(slug)
        providers.append(
            {
                "slug": slug,
                "name": str(provider.get("name") or slug),
                "current": current,
                "models": [model],
            }
        )
    providers.sort(
        key=lambda item: (
            not item["current"],
            item["slug"] in OAUTH_MODEL_PROVIDERS,
            item["name"].lower(),
        )
    )
    return {
        "model": default_model,
        "provider": default_provider,
        "providers": providers,
    }


async def _fetch_model_options(request, user, model_id: Optional[str]) -> dict:
    model = await resolve_hermes_model(request, user, model_id)
    root, headers = _connection(request, user, model)
    body = await _get_json(f"{root}/api/model/options", headers)
    options = condense_model_options(body)
    _MODEL_OPTIONS_CACHE[user.id] = (time.time() + MODEL_OPTIONS_CACHE_SECONDS, options)
    return options


def _refresh_model_options(request, user, model_id: Optional[str]) -> None:
    """One background refresh per user at a time; a failure keeps the old list."""
    running = _MODEL_OPTIONS_REFRESH.get(user.id)
    if running and not running.done():
        return

    async def refresh():
        try:
            await _fetch_model_options(request, user, model_id)
        except Exception as error:  # the stale list keeps being served
            log.debug("hermes model options refresh failed: %s", error)
        finally:
            _MODEL_OPTIONS_REFRESH.pop(user.id, None)

    _MODEL_OPTIONS_REFRESH[user.id] = asyncio.create_task(refresh())


async def list_model_options(request, user, model_id: Optional[str] = None) -> dict:
    """The models hermes' config offers for a chat (see condense_model_options).

    Hermes answers with its whole picker (~500 KB, 1.5-3 s). After the first
    call the panel gets the last list at once; an expired one is refreshed in
    the background for the next open."""
    cached = _MODEL_OPTIONS_CACHE.get(user.id)
    if cached:
        if cached[0] <= time.time():
            _refresh_model_options(request, user, model_id)
        return cached[1]
    return await _fetch_model_options(request, user, model_id)


# ------------------------------------------------------- background runners

RUNNER_NAMES = ("reclaude", "cchclaude", "anyclaude", "officlaude", "codex", "agy", "offiagy")
RUNNER_RUN_ID_RE = re.compile(r"^\d{8}-\d{6}-[0-9a-f]{6,32}(?:-a\d+)*$")
RUNNER_STOP_TIMEOUT_SECONDS = 60


def _hermes_error_message(body: Any) -> str:
    error = body.get("error") if isinstance(body, dict) else None
    if isinstance(error, dict) and error.get("message"):
        return str(error["message"])
    return str(error or "")


async def stop_background_runner(request, user, run_id: str, *, agent: str = "", chat_id: str = "") -> dict:
    """Stop a reclaude / cchclaude / anyclaude / officlaude / codex / agy / offiagy run one of the user's chats launched.

    The runner is detached (its own scope on the hermes host), so stopping the reply
    that launched it never reached it. Hermes stops it and answers with the notice
    and the short report the chat then shows, like a finished run's; "接着上次" can
    resume its session from there.

    *agent* and *chat_id*: the run's runner and chat as the caller has already checked them
    against the user's own chat (a run waiting for its quota reset reports no progress, so
    there is no entry to read them from); only used without a live entry. Hermes checks the
    run belongs to that chat's session."""
    from open_webui.utils.hermes_notify import HermesNotifyError, show_notification_report
    from open_webui.utils.hermes_runner_progress import (
        clear_runner_progress,
        get_runner_progress,
    )

    entry = get_runner_progress(run_id) if RUNNER_RUN_ID_RE.match(run_id or "") else None
    if entry is None and RUNNER_RUN_ID_RE.match(run_id or "") and agent and chat_id:
        entry = {"user_id": user.id, "agent": agent, "chat_id": chat_id}
    if not entry or entry.get("user_id") != user.id:
        raise HermesSessionsError(404, "这个后台任务已经结束，或者不是你的对话启动的")
    agent = str(entry.get("agent") or "")
    if agent not in RUNNER_NAMES:
        raise HermesSessionsError(400, f"不认识的后台任务类型：{agent}")
    chat_id = str(entry["chat_id"])
    model = await resolve_hermes_model(request, user, None)
    root, headers = _connection(request, user, model)
    timeout = aiohttp.ClientTimeout(total=RUNNER_STOP_TIMEOUT_SECONDS)
    async with aiohttp.ClientSession(trust_env=True, timeout=timeout) as session:
        async with session.post(
            f"{root}/v1/runners/{agent}/{run_id}/stop",
            json={"session_id": chat_id},
            headers=headers,
            ssl=AIOHTTP_CLIENT_SESSION_SSL,
        ) as resp:
            try:
                body = await resp.json(content_type=None)
            except Exception:
                body = {}
            if resp.status == 404:
                raise HermesSessionsError(
                    501, "这个 Hermes 还不能停止后台任务，更新 Hermes 并重启网关后再试"
                )
            if resp.status == 409:
                message = _hermes_error_message(body) or "这个后台任务现在不能停止"
                if "已经结束" in message:
                    clear_runner_progress(run_id)
                raise HermesSessionsError(409, message)
            if resp.status >= 400:
                message = _hermes_error_message(body) or f"HTTP {resp.status}"
                raise HermesSessionsError(502, f"停止失败：{message}")
    clear_runner_progress(run_id)
    shown = True
    try:
        await show_notification_report(
            request,
            chat_id=chat_id,
            content=str(body.get("report") or f"⏹️ {agent} 运行 {run_id} · 已停止"),
            notice=str(body.get("notice") or ""),
            source=f"{agent}-runner",
            run_id=run_id,
            quiet=True,
        )
    except HermesNotifyError as e:
        # A hermes turn is running in that chat: the run is stopped all the same.
        log.info("runner stop report for %s not shown: %s", run_id, e)
        shown = False
    log.info("stopped %s run %s from chat %s", agent, run_id, chat_id)
    return {
        "stopped": True,
        "run_id": run_id,
        "agent": agent,
        "chat_id": chat_id,
        "report_shown": shown,
        # An older hermes does not say; it always had a session to go back to then.
        "resumable": body.get("resumable") is not False,
    }




# Hermes answers a side question within 120 s (gateway/runner_sidechat.py ANSWER_SECONDS).
RUNNER_SIDE_CHAT_TIMEOUT_SECONDS = 150


async def runner_side_chat(
    request, user, run_id: str, *, agent: str, chat_id: str, question: Optional[str] = None
) -> dict:
    """旁聊: what one of the user's chats asked about a background run, and one more *question*.

    Hermes answers from the run's own record without telling the run, so its session, the chat's
    transcript and the work itself stay as they are. The conversation is kept with the run on the
    hermes host; it works on finished runs too. Returns {runner, run_id, running, exchanges}."""
    if agent not in RUNNER_NAMES or not RUNNER_RUN_ID_RE.match(run_id or ""):
        raise HermesSessionsError(400, "不认识的后台任务")
    chat = await asyncio.to_thread(Chats.get_chat_by_id_and_user_id, chat_id, user.id)
    if chat is None:
        raise HermesSessionsError(404, "找不到这个后台任务，或者它不是你的对话启动的")
    model = await resolve_hermes_model(request, user, None)
    root, headers = _connection(request, user, model)
    url = f"{root}/v1/runners/{agent}/{run_id}/side-chat"
    timeout = aiohttp.ClientTimeout(total=RUNNER_SIDE_CHAT_TIMEOUT_SECONDS)
    try:
        async with aiohttp.ClientSession(trust_env=True, timeout=timeout) as session:
            call = (
                session.get(url, params={"session_id": chat_id}, headers=headers, ssl=AIOHTTP_CLIENT_SESSION_SSL)
                if question is None
                else session.post(url, json={"session_id": chat_id, "question": question}, headers=headers,
                                  ssl=AIOHTTP_CLIENT_SESSION_SSL)
            )
            async with call as resp:
                try:
                    body = await resp.json(content_type=None)
                except Exception:
                    body = {}
                status = resp.status
    except (aiohttp.ClientError, asyncio.TimeoutError) as e:
        log.warning("side chat about %s run %s: %s", agent, run_id, type(e).__name__)
        raise HermesSessionsError(502, "连不上 Hermes，任务不受影响，稍后再试") from e
    message = _hermes_error_message(body)
    if status == 404 and not message:
        raise HermesSessionsError(501, "这个 Hermes 还不支持旁聊，更新 Hermes 并重启网关后再试")
    if status >= 400:
        # Hermes' own 400 / 404 / 409 are said to the user; its 401 is not the page's 401.
        known = status in (400, 404, 409)
        raise HermesSessionsError(status if known else 502, message or f"旁聊失败：HTTP {status}")
    return body