"""Admin diagnostics for the configured Hermes gateway, and the one-word health
every signed-in chat reads for the composer's Hermes chip."""

import asyncio
import logging
import re
import time
from datetime import datetime
from typing import Optional

import aiohttp

from open_webui.env import AIOHTTP_CLIENT_SESSION_SSL
from open_webui.utils.hermes_sessions import (
    HermesSessionsError,
    _connection,
    _hermes_error_message,
    resolve_hermes_model,
)

CHECKS = (
    "state_db",
    "session_store",
    "config",
    "model",
    "disk",
    "gateway",
    "background_queues",
)
COUNTS = ("active_api_runs", "process_completions", "active_delegations")

log = logging.getLogger(__name__)


async def _admin_call(request, user, method, path, *, json=None, timeout=30):
    model = await resolve_hermes_model(request, user, None)
    root, headers = _connection(request, user, model)
    try:
        async with aiohttp.ClientSession(
            trust_env=True, timeout=aiohttp.ClientTimeout(total=timeout)
        ) as session:
            async with session.request(
                method,
                root + path,
                headers=headers,
                json=json,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
            ) as response:
                try:
                    body = await response.json(content_type=None)
                except ValueError:
                    body = None
                status = response.status
                if status == 404 and not (
                    _hermes_error_message(body)
                    or isinstance(body, dict)
                    and body.get("detail")
                ):
                    raise HermesSessionsError(501, "当前 Hermes 版本未提供此接口")
                if status >= 400:
                    raise HermesSessionsError(
                        status if status in (400, 403, 404) else 502,
                        f"Hermes 返回 HTTP {status}",
                    )
                if not isinstance(body, dict):
                    raise HermesSessionsError(502, "Hermes 返回格式异常")
                return body
    except TimeoutError:
        raise HermesSessionsError(502, "连不上 Hermes：请求超时") from None
    except aiohttp.ClientError:
        raise HermesSessionsError(502, "连不上 Hermes：连接失败") from None


def _text(value):
    return value.strip() if isinstance(value, str) else ""


def _count(value):
    return value if type(value) is int and value >= 0 else None


def _state(value, allowed):
    return value if isinstance(value, str) and value in allowed else "unknown"


def normalize_status(body):
    # Runtime errors can include credentials, paths and server responses. Export only
    # typed counts, known states and a generic indication of platform/exit errors.
    checks = {}
    readiness = body.get("readiness")
    raw_checks = (
        readiness.get("checks") if isinstance(readiness, dict) else body.get("checks")
    )
    for key in CHECKS:
        item = raw_checks.get(key) if isinstance(raw_checks, dict) else None
        if isinstance(item, dict):
            checks[key] = {
                "status": _state(
                    item.get("status"), ("ok", "degraded", "unavailable", "retrying")
                )
            }
            if key == "background_queues":
                checks[key].update(
                    {
                        k: _count(item[k])
                        for k in COUNTS
                        if _count(item.get(k)) is not None
                    }
                )
    platforms = []
    raw = body.get("platforms")
    for name, item in raw.items() if isinstance(raw, dict) else ():
        if not re.fullmatch(r"(?:[\w-]{1,64}:)?[a-z][a-z0-9_-]{0,31}", name):
            continue
        fields = item if isinstance(item, dict) else {"state": item}
        platforms.append(
            {
                "id": name,
                "state": _state(
                    fields.get("state") or fields.get("status"),
                    (
                        "connected",
                        "connecting",
                        "disconnected",
                        "retrying",
                        "fatal",
                        "paused",
                        "running",
                        "ok",
                    ),
                ),
                "error": "平台连接异常"
                if any(fields.get(k) for k in ("error", "error_message", "error_code"))
                else None,
            }
        )
    updated_at = _text(body.get("updated_at"))
    try:
        updated_at = datetime.fromisoformat(
            updated_at.replace("Z", "+00:00")
        ).isoformat()
    except ValueError:
        updated_at = None
    version = _text(body.get("version"))
    return {
        "status": _state(body.get("status"), ("ok", "degraded")),
        "version": version
        if version == "dev"
        or re.fullmatch(r"v?\d+(?:\.\d+){1,3}(?:[-+.][\w.-]{1,40})?", version)
        else None,
        "gateway_state": _state(
            body.get("gateway_state"),
            (
                "starting",
                "running",
                "draining",
                "stopping",
                "stopped",
                "degraded",
                "startup_failed",
            ),
        ),
        "gateway_busy": body.get("gateway_busy") is True,
        "gateway_drainable": body.get("gateway_drainable") is True,
        "active_agents": _count(body.get("active_agents")),
        "exit_reason": "网关已记录退出原因" if body.get("exit_reason") else None,
        "updated_at": updated_at,
        "platforms": platforms,
        "checks": checks,
    }


def _named_rows(body, key):
    rows = body.get(key)
    if not isinstance(rows, list):
        raise HermesSessionsError(502, "Hermes 返回的清单格式异常")
    return [item for item in rows if isinstance(item, dict) and _text(item.get("name"))]


def normalize_skills(body):
    return [
        {k: _text(row.get(k)) for k in ("name", "description", "category")}
        for row in _named_rows(body, "data")
    ]


async def get_status(request, user):
    return normalize_status(await _admin_call(request, user, "GET", "/health/detailed"))


async def list_skills(request, user):
    return {
        "skills": normalize_skills(
            await _admin_call(request, user, "GET", "/v1/skills")
        )
    }


# ---- Hermes' message gateway on 「消息网关」 (GET/POST /api/v1/hermes/gateway…) ----
# The halowebui-teams plugin does the work in the gateway process (gateway_ctl.py): it reads
# the live adapters, keeps a switch in config.yaml and applies it at once. Exported here are
# known states and error codes only.

GATEWAY_STATES = ("running", "restarting")
GATEWAY_PLATFORM_STATES = (
    "connected",
    "connecting",
    "retrying",
    "degraded",
    "paused",
    "off",
    "failed",
)
_PLATFORM_ID = re.compile(r"[a-z][a-z0-9_]{0,31}")
_ERROR_CODE = re.compile(r"[a-z][a-z0-9_.-]{0,47}")


def normalize_gateway(body):
    gateway = body.get("gateway") if isinstance(body.get("gateway"), dict) else {}
    platforms = []
    for row in body.get("platforms") if isinstance(body.get("platforms"), list) else ():
        if not isinstance(row, dict):
            continue
        platform_id = _text(row.get("id"))
        if not _PLATFORM_ID.fullmatch(platform_id):
            continue
        error = _text(row.get("error"))
        platforms.append(
            {
                "id": platform_id,
                "state": _state(row.get("state"), GATEWAY_PLATFORM_STATES),
                "enabled": row.get("enabled") is not False,
                "switchable": row.get("switchable") is True,
                "error": error if _ERROR_CODE.fullmatch(error) else None,
            }
        )
    return {
        "gateway": {
            "state": _state(gateway.get("state"), GATEWAY_STATES),
            "active": _count(gateway.get("active")) or 0,
        },
        "platforms": platforms,
        "estop": normalize_estop(body.get("estop")),
    }


# ---- the emergency stop (hermes pause / resume) and recent errors, on the same section ----

ESTOP_REASON_MAX = 200


def normalize_estop(body):
    """``None`` when the plugin is older than the stop (the page hides its button)."""
    if not isinstance(body, dict) or body.get("supported") is not True:
        return None
    engaged = body.get("engaged") is True
    return {
        "engaged": engaged,
        "reason": _text(body.get("reason"))[:ESTOP_REASON_MAX] or None if engaged else None,
        "engaged_at": _text(body.get("engaged_at"))[:40] or None if engaged else None,
    }


async def set_estop(request, user, engaged: bool, reason: Optional[str]):
    body = await _gateway_call(
        request, user, "POST", "/estop", json={"engaged": engaged, "reason": reason or None}
    )
    return {"estop": normalize_estop(body)}


ERROR_LEVELS = ("ERROR", "CRITICAL")


def normalize_errors(body):
    entries = []
    for row in body.get("entries") if isinstance(body.get("entries"), list) else ():
        if not isinstance(row, dict):
            continue
        entries.append(
            {
                "at": _text(row.get("at"))[:32],
                "level": _state(row.get("level"), ERROR_LEVELS),
                "logger": _text(row.get("logger"))[:80],
                "message": _text(row.get("message"))[:600],
                "detail": _text(row.get("detail"))[:600] or None,
                "count": _count(row.get("count")) or 1,
            }
        )
    return {"entries": entries[:50]}


async def recent_errors(request, user):
    return normalize_errors(await _gateway_call(request, user, "GET", "/errors"))


# ---- Hermes sessions (Telegram / QQ / CLI) renamed or deleted from 「Hermes 会话」 ----
# Hermes' own PATCH / DELETE /api/sessions/{id}. A chat imported from the session is the
# person's own and stays as it is.

SESSION_TITLE_MAX = 100


async def rename_session(request, user, session_id: str, title: str):
    from urllib.parse import quote

    from open_webui.utils.hermes_sessions import unwrap_session, validate_session_id

    validate_session_id(session_id)
    body = await _admin_call(
        request, user, "PATCH", f"/api/sessions/{quote(session_id, safe='')}",
        json={"title": title.strip()[:SESSION_TITLE_MAX]},
    )
    session = unwrap_session(body)
    return {"id": session_id, "title": _text(session.get("title"))}


async def delete_session(request, user, session_id: str):
    from urllib.parse import quote

    from open_webui.utils.hermes_sessions import validate_session_id

    validate_session_id(session_id)
    body = await _admin_call(request, user, "DELETE", f"/api/sessions/{quote(session_id, safe='')}")
    return {"id": session_id, "deleted": body.get("deleted") is True}


# ---- Hermes skills and plugins on the same section (plugin extensions.py) ----

# A plugin switch runs ``hermes plugins enable|disable`` (the plugin waits up to 60 s for it).
EXTENSION_SWITCH_TIMEOUT = 75
_EXTENSION_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}")


def normalize_extensions(body):
    def rows(key, fields):
        out = []
        for row in body.get(key) if isinstance(body.get(key), list) else ():
            name = _text(row.get("name")) if isinstance(row, dict) else ""
            if not _EXTENSION_NAME.fullmatch(name):
                continue
            item = {"name": name, "description": _text(row.get("description"))[:300],
                    "enabled": row.get("enabled") is True}
            for field in fields:
                item[field] = row.get(field) is True if field == "switchable" else _text(row.get(field))[:40]
            out.append(item)
        return out

    return {
        "skills": rows("skills", ("category",)),
        "plugins": rows("plugins", ("source", "switchable")),
        "plugins_apply_on_restart": body.get("plugins_apply_on_restart") is not False,
    }


async def get_extensions(request, user):
    return normalize_extensions(await _gateway_call(request, user, "GET", "/extensions"))


async def switch_extension(request, user, kind: str, name: str, enabled: bool):
    body = await _gateway_call(
        request, user, "POST", "/extensions", json={"kind": kind, "name": name, "enabled": enabled},
        timeout=EXTENSION_SWITCH_TIMEOUT,
    )
    return normalize_extensions(body)


async def _gateway_call(request, user, method, path="", json=None, timeout=None):
    from open_webui.utils.hermes_routing import TEAMS_GATEWAY_PATH, _routing_call

    extra = {"timeout": timeout} if timeout else {}
    return await _routing_call(request, user, method, path, json=json, base=TEAMS_GATEWAY_PATH, **extra)


async def get_gateway(request, user):
    return normalize_gateway(await _gateway_call(request, user, "GET"))


async def switch_gateway_platform(request, user, platform_id: str, enabled: bool):
    action = "enable" if enabled else "disable"
    body = await _gateway_call(request, user, "POST", f"/platforms/{platform_id}/{action}")
    return normalize_gateway(body)


async def restart_gateway(request, user):
    body = await _gateway_call(request, user, "POST", "/restart")
    # The light reads the gateway again right away instead of a cached "ok".
    _health_cache.clear()
    return {"restarting": body.get("restarting") is True, "active": _count(body.get("active")) or 0}


# ---- which models really work (星港's 调度塔) ----

_CALL_SPANS = ("today", "week", "month")
_CALL_KEYS = ("n", "bad", "gone", "ms", "tokens")
_FAULT_KINDS = {"limit", "auth", "refuse", "slow", "cut", "down"}
_SOURCES = {"halo", "camera", "codex", "claude", "check"}


def _cells(raw) -> dict:
    out = {}
    for name, cell in (raw or {}).items() if isinstance(raw, dict) else ():
        if isinstance(name, str) and isinstance(cell, dict) and len(out) < 120:
            cost = cell.get("cost")
            out[name[:120]] = {
                **{key: _count(cell.get(key)) or 0 for key in _CALL_KEYS},
                "cost": round(cost, 4) if isinstance(cost, (int, float)) and not isinstance(cost, bool) and cost > 0 else 0,
            }
    return out


def _call(raw) -> dict:
    return {
        "id": _text(raw.get("id"))[:40],
        "model": _text(raw.get("model"))[:120],
        "upstream": _text(raw.get("upstream"))[:120],
        "reported": _text(raw.get("reported"))[:120],
        "channel": _text(raw.get("channel"))[:60],
        "at": _count(raw.get("at")) or 0,
        "ms": _count(raw.get("ms")) or 0,
        "source": raw.get("source") if raw.get("source") in _SOURCES else "halo",
    }


def _dicts(raw, most: int) -> list[dict]:
    return [one for one in raw if isinstance(one, dict)][:most] if isinstance(raw, list) else []


def normalize_model_calls(body: dict) -> dict:
    """Only what the page shows, each in its own type: counts, names and kinds of failure."""
    counts = lambda raw: {  # noqa: E731
        name[:120]: n for name, n in raw.items() if isinstance(name, str) and _count(n)
    } if isinstance(raw, dict) else {}
    return {
        "at": _count(body.get("at")) or 0,
        "midnight": _count(body.get("midnight")) or 0,
        **{span: _cells(body.get(span)) for span in _CALL_SPANS},
        "days": [counts(day) for day in _dicts(body.get("days"), 7)],
        "running": [_call(one) for one in _dicts(body.get("running"), 40)],
        "latest": {
            name[:120]: {key: value for key, value in _call(one).items() if key in ("upstream", "reported", "channel", "at", "ms")}
            for name, one in (body.get("latest") or {}).items()
            if isinstance(name, str) and isinstance(one, dict)
        } if isinstance(body.get("latest"), dict) else {},
        "hours": {
            name[:120]: [_count(n) or 0 for n in row[:24]]
            for name, row in (body.get("hours") or {}).items()
            if isinstance(name, str) and isinstance(row, list)
        } if isinstance(body.get("hours"), dict) else {},
        "sources": {name: n for name, n in counts(body.get("sources")).items() if name in _SOURCES},
        "feed": [
            {**_call(one), "ok": one.get("ok") is True, "gone": one.get("gone") is True}
            for one in _dicts(body.get("feed"), 20)
        ],
        "faults": [
            {
                "model": _text(one.get("model"))[:120],
                "channel": _text(one.get("channel"))[:60],
                "kind": one["kind"],
                "n": _count(one.get("n")) or 0,
                "at": _count(one.get("at")) or 0,
                "status": _count(one.get("status")) or 0,
            }
            for one in _dicts(body.get("faults"), 12)
            if one.get("kind") in _FAULT_KINDS
        ],
        "served": [name[:120] for name in body.get("served") or [] if isinstance(name, str)][:400]
        if isinstance(body.get("served"), list)
        else [],
    }


async def model_calls(request, user, since: int) -> dict:
    return normalize_model_calls(
        await _admin_call(request, user, "GET", f"/v1/halo-teams/model-calls?since={int(since)}", timeout=20)
    )


# ---- the chat's health light (GET /api/v1/hermes/health) ----

# One answer per user for this long: every open chat tab asks once a minute, and
# a burst of tabs coming back to the foreground must not each reach the gateway.
HEALTH_CACHE_SECONDS = 10
# The gateway probe itself is short: a light that waits longer is no light.
HEALTH_TIMEOUT_SECONDS = 3
HEALTH_CACHE_MAX_USERS = 64
_NOT_RUNNING = {"starting", "draining", "stopping", "stopped", "degraded", "startup_failed"}
_health_cache: dict = {}
_health_locks: dict = {}


async def _probe_health(request, user) -> str:
    """"ok", "degraded" (reachable, but its readiness or state is not right, or it
    refuses the call) or "down" (unreachable, timing out or failing)."""
    try:
        body = await _admin_call(
            request, user, "GET", "/health/detailed", timeout=HEALTH_TIMEOUT_SECONDS
        )
    except HermesSessionsError as e:
        if e.status_code == 501:
            return "ok"  # an older gateway without /health/detailed answered
        if e.status_code in (400, 403, 404):
            return "degraded"
        return "down"
    except Exception as e:  # never let the light raise
        log.debug(f"hermes health probe failed: {e}")
        return "down"
    if body.get("status") == "degraded" or body.get("gateway_state") in _NOT_RUNNING:
        return "degraded"
    return "ok"


async def health_state(request, user) -> str:
    """The gateway's state in one word, cached per user for HEALTH_CACHE_SECONDS.
    Carries no detail on purpose: any signed-in user may read it."""
    key = str(getattr(user, "id", "") or "")
    hit = _health_cache.get(key)
    if hit and time.monotonic() - hit[0] < HEALTH_CACHE_SECONDS:
        return hit[1]
    lock = _health_locks.setdefault(key, asyncio.Lock())
    async with lock:
        hit = _health_cache.get(key)
        if hit and time.monotonic() - hit[0] < HEALTH_CACHE_SECONDS:
            return hit[1]
        state = await _probe_health(request, user)
        _health_cache[key] = (time.monotonic(), state)
        if len(_health_cache) > HEALTH_CACHE_MAX_USERS:
            oldest = min(_health_cache, key=lambda k: _health_cache[k][0])
            _health_cache.pop(oldest, None)
            _health_locks.pop(oldest, None)
        return state
