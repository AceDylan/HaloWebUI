"""Hermes 定时任务 (cron jobs) for the 定时任务 page: a thin pass-through to hermes /api/jobs.

The jobs run on the hermes host with its tools (a job is an agent turn or a script), so only an
admin reaches these. A job is trimmed to what the page shows: hermes keeps scheduler bookkeeping
(fire claims, snapshots, origin) the page has no use for.
"""

import asyncio
import logging
import math
import re
import time
from typing import Any, Optional

import aiohttp

from open_webui.env import AIOHTTP_CLIENT_SESSION_SSL, SRC_LOG_LEVELS
from open_webui.utils import runner_voyages
from open_webui.utils.hermes_sessions import (
    HermesSessionsError,
    _connection,
    _hermes_error_message,
    resolve_hermes_model,
)

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

JOB_ID_RE = re.compile(r"^[a-f0-9]{12}$")
JOB_ACTIONS = ("pause", "resume", "run")
JOBS_TIMEOUT_SECONDS = 30
OUTPUTS_LIMIT_MAX = 10
QUOTA_CACHE_TTL_SECONDS = 60

_QUOTA_DEFAULT_LABELS = {
    "officlaude": "官方 Claude",
    "offiagy": "offiagy",
    "openai-codex": "Hermes Codex",
}
_QUOTA_PUBLIC_ERRORS = {
    "days must be an integer",
    "Invalid gateway API key (API_SERVER_KEY)",
}

_JOB_FIELDS = (
    "id",
    "name",
    "prompt",
    "script",
    "no_agent",
    "skills",
    "model",
    "provider",
    "schedule",
    "schedule_display",
    "repeat",
    "enabled",
    "state",
    "paused_at",
    "paused_reason",
    "created_at",
    "next_run_at",
    "last_run_at",
    "last_status",
    "last_error",
    "last_delivery_error",
    "deliver",
    "failure_streak",
)
_EXECUTION_FIELDS = ("status", "started_at", "finished_at", "error", "delivery_outcome")


def validate_job_id(job_id: str) -> str:
    if not JOB_ID_RE.match(job_id or ""):
        raise HermesSessionsError(400, "invalid job id")
    return job_id


def trim_job(job: Any) -> dict:
    if not isinstance(job, dict):
        return {}
    out = {key: job.get(key) for key in _JOB_FIELDS}
    execution = job.get("latest_execution")
    out["latest_execution"] = (
        {key: execution.get(key) for key in _EXECUTION_FIELDS}
        if isinstance(execution, dict)
        else None
    )
    return out


async def _jobs_call(
    request,
    user,
    method: str,
    path: str,
    *,
    json: Optional[dict] = None,
    params: Optional[dict] = None,
) -> dict:
    model = await resolve_hermes_model(request, user, None)
    root, headers = _connection(request, user, model)
    timeout = aiohttp.ClientTimeout(total=JOBS_TIMEOUT_SECONDS)
    try:
        async with aiohttp.ClientSession(trust_env=True, timeout=timeout) as session:
            async with session.request(
                method,
                f"{root}/api/jobs{path}",
                json=json,
                params=params,
                headers=headers,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
            ) as resp:
                try:
                    body = await resp.json(content_type=None)
                except Exception:
                    body = {}
                if resp.status < 400:
                    return body if isinstance(body, dict) else {}
                message = _hermes_error_message(body)
                if resp.status == 404 and not message:
                    # an older hermes without this route
                    raise HermesSessionsError(501, "这个 Hermes 还不支持这项操作，更新 Hermes 并重启网关后再试")
                if resp.status in (400, 404, 424):
                    raise HermesSessionsError(resp.status, message or f"HTTP {resp.status}")
                if resp.status == 501:
                    raise HermesSessionsError(501, "Hermes 没有启用定时任务模块")
                raise HermesSessionsError(502, f"Hermes 返回 {resp.status}：{message or '未知错误'}")
    except (aiohttp.ClientError, TimeoutError) as e:
        raise HermesSessionsError(502, f"连不上 Hermes：{e}")


async def list_jobs(request, user) -> list[dict]:
    body = await _jobs_call(request, user, "GET", "", params={"include_disabled": "true"})
    return [trim_job(job) for job in body.get("jobs") or []]


async def create_job(request, user, fields: dict) -> dict:
    body = await _jobs_call(request, user, "POST", "", json=fields)
    return trim_job(body.get("job"))


async def update_job(request, user, job_id: str, fields: dict) -> dict:
    body = await _jobs_call(request, user, "PATCH", f"/{validate_job_id(job_id)}", json=fields)
    return trim_job(body.get("job"))


async def delete_job(request, user, job_id: str) -> None:
    await _jobs_call(request, user, "DELETE", f"/{validate_job_id(job_id)}")


async def job_action(request, user, job_id: str, action: str) -> dict:
    if action not in JOB_ACTIONS:
        raise HermesSessionsError(400, f"unknown action: {action}")
    body = await _jobs_call(request, user, "POST", f"/{validate_job_id(job_id)}/{action}")
    return trim_job(body.get("job"))


async def job_outputs(request, user, job_id: str, limit: int = 3) -> list[dict]:
    limit = max(1, min(int(limit), OUTPUTS_LIMIT_MAX))
    body = await _jobs_call(
        request, user, "GET", f"/{validate_job_id(job_id)}/outputs", params={"limit": str(limit)}
    )
    return [item for item in body.get("outputs") or [] if isinstance(item, dict)]


RUNNER_STATS_MAX_DAYS = 90


async def runner_stats(request, user, days: int = 30) -> dict:
    """Every background runner run of the last ``days`` days with its reported cost, duration,
    turns and project (hermes GET /v1/runners/stats), for the 后台任务 tab of the usage page."""
    days = max(1, min(int(days), RUNNER_STATS_MAX_DAYS))
    model = await resolve_hermes_model(request, user, None)
    root, headers = _connection(request, user, model)
    timeout = aiohttp.ClientTimeout(total=JOBS_TIMEOUT_SECONDS)
    try:
        async with aiohttp.ClientSession(trust_env=True, timeout=timeout) as session:
            async with session.get(
                f"{root}/v1/runners/stats",
                params={"days": str(days)},
                headers=headers,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
            ) as resp:
                try:
                    body = await resp.json(content_type=None)
                except Exception:
                    body = {}
                if resp.status == 404:
                    raise HermesSessionsError(501, "这个 Hermes 还不支持后台任务统计，更新 Hermes 并重启网关后再试")
                if resp.status >= 400:
                    message = _hermes_error_message(body) or f"HTTP {resp.status}"
                    raise HermesSessionsError(502, f"Hermes 返回 {resp.status}：{message}")
    except (aiohttp.ClientError, TimeoutError) as e:
        raise HermesSessionsError(502, f"连不上 Hermes：{e}")
    if not isinstance(body, dict) or not isinstance(body.get("runs"), list):
        raise HermesSessionsError(502, "Hermes 后台任务统计返回格式异常")
    runs = [row for row in body["runs"] if isinstance(row, dict)]
    await runner_voyages.remember(runs, full=days == RUNNER_STATS_MAX_DAYS, days=days)
    out = {"days": body.get("days") or days, "runs": runs}
    if isinstance(body.get("quota"), dict):
        out["quota"] = body["quota"]
    # Every official account (官方 Claude, offiagy, Hermes Codex); older Hermes sends only "quota".
    if isinstance(body.get("quotas"), list):
        out["quotas"] = [q for q in body["quotas"] if isinstance(q, dict)]
    return out


_voyages_inflight: dict[int, asyncio.Task] = {}


async def _sync_voyages(request, user) -> dict:
    running: list[str] = []
    live = True
    try:
        days = await asyncio.to_thread(runner_voyages.sync_days, RUNNER_STATS_MAX_DAYS)
        runs = (await runner_stats(request, user, days))["runs"]
        if days < RUNNER_STATS_MAX_DAYS and await asyncio.to_thread(
            runner_voyages.has_unresolved, runs
        ):
            runs = (await runner_stats(request, user, RUNNER_STATS_MAX_DAYS))["runs"]
        running = [str(row.get("agent") or "") for row in runs if row.get("status") == "running"]
    except HermesSessionsError:
        live = False
    return {
        "voyages": await asyncio.to_thread(runner_voyages.listing),
        "running": running,
        "live": live,
    }


async def voyages(request, user) -> dict:
    """The star fleet's log (utils/runner_voyages.py) with the runs Hermes has now added to it.
    ``live`` is false when Hermes could not be asked: the log is then as it was last."""
    loop_key = id(asyncio.get_running_loop())
    task = _voyages_inflight.get(loop_key)
    if task is None or task.done():
        task = asyncio.create_task(_sync_voyages(request, user))
        _voyages_inflight[loop_key] = task

        def _cleanup(done: asyncio.Task, key: int = loop_key) -> None:
            if _voyages_inflight.get(key) is done:
                _voyages_inflight.pop(key, None)
            if not done.cancelled():
                done.exception()

        task.add_done_callback(_cleanup)
    return await asyncio.shield(task)


_asked_usual_at = 0.0
USUAL_RETRY_SECONDS = 1800


async def with_usual(request, user, runs: list[dict]) -> list[dict]:
    """The background *runs* with how long their agent's tasks usually take. The log it is read from
    is otherwise brought up to date only by the pages that show it: once a day it is asked for
    here too, on the side, for whoever may ask Hermes for it. The list never waits for it or fails."""
    global _asked_usual_at
    if not runs:
        return runs
    try:
        if user.role == "admin" and time.time() - _asked_usual_at > USUAL_RETRY_SECONDS:
            _asked_usual_at = time.time()
            if await asyncio.to_thread(runner_voyages.stale):
                task = asyncio.create_task(voyages(request, user))
                task.add_done_callback(lambda done: done.cancelled() or done.exception())
        usual = await asyncio.to_thread(runner_voyages.usual)
    except Exception as e:  # noqa: BLE001 — a list without it is still the list
        log.warning("usual task times not read: %r", e)
        return runs
    return [{**run, "usual": usual[run["agent"]]} if run.get("agent") in usual else run for run in runs]


def _finite_quota_number(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        number = float(value)
    except OverflowError:
        return None
    return number if math.isfinite(number) else None


def _normalize_quota_window(window: Any) -> Optional[dict]:
    if not isinstance(window, dict):
        return None
    key, label = window.get("key"), window.get("label")
    if not isinstance(key, str) or not isinstance(label, str):
        return None
    utilization = _finite_quota_number(window.get("utilization"))
    if utilization is None or utilization < 0:
        return None
    resets_at = window.get("resets_at")
    return {
        "key": key,
        "label": label,
        "utilization": min(utilization, 100.0),
        "resets_at": resets_at if isinstance(resets_at, str) else None,
    }


def _normalize_quota(quota: Any, fetched_at: float) -> Optional[dict]:
    if not isinstance(quota, dict):
        return None
    runner = quota.get("runner")
    runner = (runner.strip() if isinstance(runner, str) else "") or "officlaude"
    if runner not in _QUOTA_DEFAULT_LABELS:
        return None
    label = quota.get("label")
    label = (label.strip() if isinstance(label, str) else "") or _QUOTA_DEFAULT_LABELS[runner]
    checked_at = _finite_quota_number(quota.get("checked_at"))
    raw_windows = quota.get("windows")
    windows = []
    if isinstance(raw_windows, list):
        for raw_window in raw_windows:
            window = _normalize_quota_window(raw_window)
            if window is not None:
                windows.append(window)
    result = {
        "runner": runner,
        "label": label,
        "available": quota.get("available") is True and bool(windows),
        "checked_at": checked_at if checked_at is not None and checked_at > 0 else fetched_at,
        "windows": windows,
    }
    for field in ("plan", "notice"):
        value = quota.get(field)
        if isinstance(value, str) and value.strip():
            result[field] = value.strip()
    banked = quota.get("banked_resets")
    if isinstance(banked, int) and not isinstance(banked, bool) and banked > 0:
        result["banked_resets"] = banked
    return result


def _extract_quotas(body: dict, fetched_at: float) -> list[dict]:
    quotas = body.get("quotas")
    if not isinstance(quotas, list):
        legacy = body.get("quota")
        quotas = [legacy] if isinstance(legacy, dict) else []
    result = []
    for item in quotas:
        quota = _normalize_quota(item, fetched_at)
        if quota is not None:
            result.append(quota)
    return result


async def official_quotas(request, user, fresh: bool = False) -> dict:
    """Read the three official accounts from the Hermes gateway's quota cache; `fresh` (the
    modal's manual refresh) asks the gateway to re-query instead of reading its 60 s cache."""
    try:
        model = await resolve_hermes_model(request, user, None)
        root, headers = _connection(request, user, model)
    except HermesSessionsError:
        raise HermesSessionsError(502, "连不上 Hermes：未配置可用的 Hermes 网关") from None

    timeout = aiohttp.ClientTimeout(total=JOBS_TIMEOUT_SECONDS)
    try:
        async with aiohttp.ClientSession(trust_env=True, timeout=timeout) as session:
            async with session.get(
                f"{root}/v1/runners/stats",
                params={"days": "1", "fresh": "1"} if fresh else {"days": "1"},
                headers=headers,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
            ) as resp:
                if resp.status == 404:
                    raise HermesSessionsError(501, "这个 Hermes 还不支持额度查询，更新 Hermes 并重启网关后再试")
                try:
                    body = await resp.json(content_type=None)
                except ValueError:
                    body = None
                if resp.status >= 400:
                    message = _hermes_error_message(body)
                    # Only fixed gateway messages are safe to return to the browser.
                    if message not in _QUOTA_PUBLIC_ERRORS:
                        message = f"HTTP {resp.status}"
                    raise HermesSessionsError(502, f"Hermes 返回 {resp.status}：{message}")
    except TimeoutError:
        raise HermesSessionsError(502, "连不上 Hermes：请求超时") from None
    except aiohttp.ClientError:
        raise HermesSessionsError(502, "连不上 Hermes：连接失败") from None
    if not isinstance(body, dict):
        raise HermesSessionsError(502, "Hermes 额度查询返回格式异常")
    fetched_at = time.time()
    return {
        "quotas": _extract_quotas(body, fetched_at),
        "fetched_at": fetched_at,
        "cache_ttl_seconds": QUOTA_CACHE_TTL_SECONDS,
    }


# ---- one job's recent runs (cron/executions.db through the halowebui-teams plugin) ----

EXECUTION_STATUSES = ("claimed", "running", "completed", "failed", "unknown")


def trim_execution(row: Any) -> Optional[dict]:
    if not isinstance(row, dict):
        return None

    def text(key: str, limit: int) -> Optional[str]:
        value = row.get(key)
        return value.strip()[:limit] or None if isinstance(value, str) else None

    status = row.get("status")
    return {
        "status": status if status in EXECUTION_STATUSES else "unknown",
        "source": text("source", 24),
        "claimed_at": text("claimed_at", 40),
        "started_at": text("started_at", 40),
        "finished_at": text("finished_at", 40),
        "scheduled_at": text("scheduled_at", 40),
        "delivery": text("delivery", 32),
        "error": text("error", 400),
    }


async def list_executions(request, user, job_id: str) -> list[dict]:
    from open_webui.utils.hermes_routing import TEAMS_CRON_PATH, _routing_call

    validate_job_id(job_id)
    body = await _routing_call(request, user, "GET", f"/{job_id}/executions", base=TEAMS_CRON_PATH)
    rows = body.get("executions") if isinstance(body.get("executions"), list) else []
    return [row for row in map(trim_execution, rows) if row][:50]
