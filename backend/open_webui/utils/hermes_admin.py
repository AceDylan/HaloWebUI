"""Admin diagnostics for the configured Hermes gateway."""

import re
from datetime import datetime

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
RUNNER_NAME = re.compile(r"[a-z0-9_-]{1,32}")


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


def normalize_toolsets(body):
    toolsets = []
    for row in _named_rows(body, "data"):
        tools = row.get("tools")
        toolsets.append(
            {
                **{k: _text(row.get(k)) for k in ("name", "label", "description")},
                "enabled": row.get("enabled") is True,
                "configured": row.get("configured") is True,
                "tools": [s for s in tools if _text(s)]
                if isinstance(tools, list)
                else [],
            }
        )
    return {"platform": _text(body.get("platform")), "toolsets": toolsets}


def normalize_runner_checks(body):
    runners = []
    for row in _named_rows(body, "runners"):
        layers = row.get("layers")
        runners.append(
            {
                **{
                    k: _text(row.get(k))
                    for k in ("name", "label", "engine", "family", "state", "reason")
                },
                "available": row.get("available") is True,
                "checked_at": _count(row.get("checked_at")),
                "resume_at": _text(row.get("resume_at")) or None,
                "layers": [
                    {
                        "layer": _text(layer.get("layer")),
                        "ok": layer.get("ok") is True,
                        "detail": _text(layer.get("detail")),
                    }
                    for layer in layers
                    if isinstance(layer, dict) and _text(layer.get("layer"))
                ]
                if isinstance(layers, list)
                else [],
            }
        )
    return runners


async def get_status(request, user):
    return normalize_status(await _admin_call(request, user, "GET", "/health/detailed"))


async def list_skills(request, user):
    return {
        "skills": normalize_skills(
            await _admin_call(request, user, "GET", "/v1/skills")
        )
    }


async def list_toolsets(request, user):
    return normalize_toolsets(await _admin_call(request, user, "GET", "/v1/toolsets"))


async def check_runners(request, user, names=None):
    if names is not None and (
        not isinstance(names, list)
        or len(names) > 16
        or any(not isinstance(n, str) or not RUNNER_NAME.fullmatch(n) for n in names)
    ):
        raise HermesSessionsError(400, "执行器名称无效")
    body = await _admin_call(
        request,
        user,
        "POST",
        "/v1/halo-teams/runners/check",
        json={"names": names or []},
        timeout=45,
    )
    return {"runners": normalize_runner_checks(body)}
