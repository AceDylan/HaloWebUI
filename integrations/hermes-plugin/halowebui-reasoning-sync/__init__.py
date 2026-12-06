"""Synchronize Hermes LLM requests with HaloWebUI's reasoning-effort setting
(a web chat's own 思考强度, else the Message Gateway default)."""

from __future__ import annotations

import json
import logging
import os
import time
from typing import Any
from urllib.parse import urlencode, urlsplit
from urllib.request import urlopen


DEFAULT_SYNC_URL = "http://127.0.0.1:3000/api/v1/haloclaw/runtime/reasoning-effort"
VALID_REASONING_EFFORTS = frozenset({"none", "low", "medium", "high", "xhigh", "max"})
SUPPORTED_API_MODES = frozenset({"codex_responses", "chat_completions"})
REQUEST_TIMEOUT_SECONDS = 0.75
MAX_RESPONSE_BYTES = 1024
MAX_SESSION_ID_LENGTH = 200
# Logged when the effort actually changes and when HaloWebUI cannot be read
# (at most once per FAILURE_LOG_SECONDS: every model request tries again).
FAILURE_LOG_SECONDS = 600
SOURCE = "halowebui-reasoning-sync"
logger = logging.getLogger(__name__)
_last_failure_log = 0.0


def _log_failure(reason: str) -> None:
    global _last_failure_log
    now = time.monotonic()
    if _last_failure_log and now - _last_failure_log < FAILURE_LOG_SECONDS:
        logger.debug("%s: %s", SOURCE, reason)
        return
    _last_failure_log = now
    logger.warning("%s: %s; requests keep their own reasoning effort", SOURCE, reason)


def _reasoning_effort_url() -> str | None:
    url = os.environ.get("HALOWEBUI_REASONING_SYNC_URL", DEFAULT_SYNC_URL).strip()
    try:
        parsed = urlsplit(url)
    except ValueError:
        return None
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    return url


def _fetch_reasoning_effort(session_id: Any = None) -> str | None:
    """Fetch and validate one fresh value; no result is cached. With the request's
    session id HaloWebUI answers that chat's own 思考强度 when it set one (a web
    chat's hermes session is its chat id); any other session gets the default."""
    url = _reasoning_effort_url()
    if url is None:
        return None
    if isinstance(session_id, str) and 0 < len(session_id) <= MAX_SESSION_ID_LENGTH:
        url = f"{url}{'&' if urlsplit(url).query else '?'}{urlencode({'session_id': session_id})}"

    try:
        with urlopen(url, timeout=REQUEST_TIMEOUT_SECONDS) as response:
            if getattr(response, "status", 200) != 200:
                _log_failure(f"HaloWebUI answered {getattr(response, 'status', '?')}")
                return None
            raw = response.read(MAX_RESPONSE_BYTES + 1)
        if len(raw) > MAX_RESPONSE_BYTES:
            _log_failure("HaloWebUI's answer is too long")
            return None
        payload = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        # Endpoint parsing/network failures must never block the model request.
        _log_failure(f"could not read the effort from HaloWebUI ({type(exc).__name__})")
        return None

    if not isinstance(payload, dict):
        return None
    effort = payload.get("reasoning_effort")
    return effort if effort in VALID_REASONING_EFFORTS else None


def _is_native_gemini_base_url(base_url: Any) -> bool:
    """Google's Gemini endpoint or a relay speaking its native REST shape
    (``<base>/v1beta``), as hermes' ``is_native_gemini_base_url`` decides."""
    normalized = str(base_url or "").strip().rstrip("/").lower()
    if not normalized or normalized.endswith("/openai"):
        return False
    if "generativelanguage.googleapis.com" in normalized:
        return True
    try:
        path = urlsplit(normalized).path.rstrip("/")
    except ValueError:
        return False
    return path.endswith("/v1beta") or path.endswith("/v1beta/models")


def _is_official_codex_base_url(base_url: Any) -> bool:
    normalized = str(base_url or "").strip().lower()
    if not normalized:
        return False
    try:
        host = (urlsplit(normalized).hostname or "").lower()
    except ValueError:
        return False
    return host == "chatgpt.com" or host.endswith(".chatgpt.com") or host == "api.openai.com"


def _clamp_official_codex_effort(effort: str, model: Any) -> str:
    """Keep official OpenAI/ChatGPT Codex requests within each model's wire vocabulary."""
    try:
        from agent.reasoning_effort import clamp_effort, codex_supported_efforts

        clamped = clamp_effort(effort, codex_supported_efforts(str(model or "")))
        return str(clamped) if clamped else effort
    except Exception:
        name = str(model or "").strip().lower().rsplit("/", 1)[-1]
        if name in {"gpt-6-astra", "gpt-6-astra-900k"}:
            return "low" if effort == "none" else effort
        if "gpt-5.6" not in name and effort == "max":
            return "xhigh"
        return effort


def sync_reasoning_effort(**kwargs: Any) -> dict[str, Any] | None:
    """Replace only the outbound request's reasoning-effort field."""
    api_mode = kwargs.get("api_mode")
    if api_mode not in SUPPORTED_API_MODES:
        return None
    # hermes' native Gemini client ignores reasoning_effort (thinking travels
    # in thinkingConfig), and llm_request middleware results replace each
    # other instead of chaining: whichever plugin loads last wins, so a request
    # returned here could undo halowebui-run-guard's rewrite of the same request.
    if _is_native_gemini_base_url(kwargs.get("base_url")):
        return None

    request = kwargs.get("request")
    if not isinstance(request, dict):
        return None

    effort = _fetch_reasoning_effort(kwargs.get("session_id"))
    if effort is None:
        return None

    updated_request = dict(request)
    if api_mode == "codex_responses":
        if _is_official_codex_base_url(kwargs.get("base_url")):
            effort = _clamp_official_codex_effort(effort, request.get("model"))
        existing_reasoning = request.get("reasoning")
        reasoning = (
            dict(existing_reasoning) if isinstance(existing_reasoning, dict) else {}
        )
        previous = reasoning.get("effort")
        reasoning["effort"] = effort
        updated_request["reasoning"] = reasoning
    else:
        previous = request.get("reasoning_effort")
        updated_request["reasoning_effort"] = effort
    logger.log(
        logging.INFO if previous != effort else logging.DEBUG,
        "%s: reasoning effort %s -> %s (%s, model %s)",
        SOURCE, previous or "unset", effort, api_mode, request.get("model") or "?",
    )

    return {
        "request": updated_request,
        "source": SOURCE,
        "reason": "applied the chat's or the Message Gateway's HaloWebUI reasoning effort",
    }


def register(ctx: Any) -> None:
    ctx.register_middleware("llm_request", sync_reasoning_effort)
