"""HaloWebUI → Hermes unified model & User-Agent sync.

HaloWebUI is the single source of truth for enabled chat models (admin's
``user.settings.ui.connections``) and outbound User-Agent headers.  Hermes
keeps routing (main / fallback / delegation / auxiliary / media) and any
Hermes-specific per-model overrides under ``halowebui_models`` in its
``config.yaml``.

Triggers (admin-only, non-blocking, never fail the save):
  - Saving connections (``POST /api/v1/users/user/settings/update`` when connections changed)
  - Saving User-Agent settings (``POST /api/v1/configs/user_agent``)
  - Toggling / updating base model overrides (``routers/models.py``)
  - Saving the admin's 默认生图模型 (``routers/image_default_model.py``)

Image models are not chat models: they point Hermes' image engines (``image_gen.openai`` for
gpt-image, ``image_gen.google``) at the same connection, model and key instead. Judgment models
(Jev, Gemini Decision) only answer typed questions and are not synced at all; one synced before
is removed from Hermes on the next sync like any model that left HaloWebUI.

If Hermes is unreachable during an auto-sync, the state is recorded as
``pending: true`` in ``HERMES_MODEL_SYNC_STATE``.  Recovery runs automatically
via a lightweight background retry loop and whenever an admin opens the
「Hermes 模型」 page (``GET /api/v1/hermes/routing``).
"""

from __future__ import annotations

import asyncio
import copy
import logging
import threading
import time
from typing import Any, Optional
from urllib.parse import urlparse

from open_webui.env import SRC_LOG_LEVELS
from open_webui.utils.headers import (
    DEFAULT_USER_AGENT_CLAUDE,
    DEFAULT_USER_AGENT_GEMINI,
    DEFAULT_USER_AGENT_GPT,
    get_user_agent_config,
)
from open_webui.utils.hermes_agent import HERMES_AGENT_BASE_URL, is_hermes_agent_model
from open_webui.utils.hermes_sessions import _MODEL_OPTIONS_CACHE, HermesSessionsError
from open_webui.utils.model_identity import build_selection_id, parse_selection_id
from open_webui.utils.system_one import is_system_one_model
from open_webui.utils.task import is_dedicated_image_generation_model
from open_webui.utils.user_connections import (
    CONNECTION_PROVIDER_SPECS,
    get_user_connections,
    maybe_migrate_user_connections,
)

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

TEAMS_MODEL_SYNC_PATH = "/v1/halo-teams/model-sync"
SYNC_PROVIDERS = ("openai", "gemini", "anthropic", "grok")
# Providers whose image models Hermes can draw with (gpt-image → openai, google → gemini).
IMAGE_SYNC_PROVIDERS = ("openai", "gemini")
PREVIEW_TIMEOUT_SECONDS = 20
APPLY_TIMEOUT_SECONDS = 25
AUTO_RETRY_TIMEOUT_SECONDS = 12
AUTO_RETRY_INTERVAL_SECONDS = 60
AUTO_RETRY_MAX_ATTEMPTS = 30

_STATE_LOCK = threading.Lock()
_RUN_LOCK: Optional[asyncio.Lock] = None
_RUN_LOCK_LOOP: Optional[asyncio.AbstractEventLoop] = None
_AUTO_TASK: Optional[asyncio.Task] = None
_AUTO_RESCHEDULE = False
_AUTO_LATEST_ARGS: Optional[tuple[Any, Any, str]] = None


def _get_run_lock() -> asyncio.Lock:
    global _RUN_LOCK, _RUN_LOCK_LOOP
    loop = asyncio.get_running_loop()
    if _RUN_LOCK is None or _RUN_LOCK_LOOP is not loop:
        _RUN_LOCK = asyncio.Lock()
        _RUN_LOCK_LOOP = loop
    return _RUN_LOCK


def _sanitize_error(exc: BaseException) -> str:
    detail = getattr(exc, "detail", None) or getattr(exc, "message", None) or str(exc)
    text = " ".join(str(detail or type(exc).__name__).split())
    return text[:200] or "连不上 Hermes"


# ---------------------------------------------------------------------------
# Persistent pending / status state (no secrets ever stored)
# ---------------------------------------------------------------------------


def _default_state() -> dict[str, Any]:
    return {
        "pending": False,
        "reason": "",
        "pending_since": 0,
        "last_attempt_at": 0,
        "last_sync_at": 0,
        "last_error": "",
        "last_summary": None,
        "user_id": "",
    }


def _read_raw_state() -> dict[str, Any]:
    from open_webui import config as cfg_mod

    state_cfg = getattr(cfg_mod, "HERMES_MODEL_SYNC_STATE", None)
    if state_cfg is None:
        return _default_state()
    raw = getattr(state_cfg, "value", None)
    merged = _default_state()
    if isinstance(raw, dict):
        merged.update(raw)
    return merged


def _write_raw_state(state: dict[str, Any]) -> dict[str, Any]:
    from open_webui import config as cfg_mod

    state_cfg = getattr(cfg_mod, "HERMES_MODEL_SYNC_STATE", None)
    if state_cfg is not None:
        try:
            state_cfg.value = copy.deepcopy(state)
            state_cfg.save()
        except Exception:  # noqa: BLE001 — never fail a user save because of status persistence
            log.debug("hermes model sync: failed to persist sync state", exc_info=True)
    return state


def public_sync_state(raw: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    data = raw if isinstance(raw, dict) else _read_raw_state()
    return {
        "pending": bool(data.get("pending")),
        "reason": str(data.get("reason") or ""),
        "pending_since": int(data.get("pending_since") or 0),
        "last_attempt_at": int(data.get("last_attempt_at") or 0),
        "last_sync_at": int(data.get("last_sync_at") or 0),
        "last_error": str(data.get("last_error") or ""),
        "last_summary": data.get("last_summary") if isinstance(data.get("last_summary"), dict) else None,
    }


def get_sync_state() -> dict[str, Any]:
    with _STATE_LOCK:
        return public_sync_state(_read_raw_state())


def mark_pending(reason: str, *, user_id: str = "", error: str = "") -> dict[str, Any]:
    now = int(time.time())
    with _STATE_LOCK:
        state = _read_raw_state()
        if not state.get("pending"):
            state["pending_since"] = now
        state["pending"] = True
        if reason:
            state["reason"] = str(reason)[:64]
        if user_id:
            state["user_id"] = str(user_id)
        if error:
            state["last_error"] = str(error)[:200]
            state["last_attempt_at"] = now
        _write_raw_state(state)
        return public_sync_state(state)


def record_attempt_failure(error: str, *, reason: str = "", user_id: str = "") -> dict[str, Any]:
    now = int(time.time())
    with _STATE_LOCK:
        state = _read_raw_state()
        if not state.get("pending"):
            state["pending_since"] = now
        state["pending"] = True
        if reason:
            state["reason"] = str(reason)[:64]
        if user_id:
            state["user_id"] = str(user_id)
        state["last_attempt_at"] = now
        state["last_error"] = str(error)[:200]
        _write_raw_state(state)
        return public_sync_state(state)


def clear_pending(result: dict[str, Any]) -> dict[str, Any]:
    now = int(time.time())
    summary = {
        "added": len(result.get("added") or []),
        "updated": len(result.get("updated") or []),
        "removed": len(result.get("removed") or []),
        "protected": len(result.get("protected") or []),
    }
    with _STATE_LOCK:
        state = _read_raw_state()
        state["pending"] = False
        state["reason"] = ""
        state["pending_since"] = 0
        state["last_attempt_at"] = now
        state["last_sync_at"] = now
        state["last_error"] = ""
        state["last_summary"] = summary
        _write_raw_state(state)
        return public_sync_state(state)


# ---------------------------------------------------------------------------
# Extracting models & UA from HaloWebUI
# ---------------------------------------------------------------------------


def _url_origin(url: str) -> str:
    parsed = urlparse(str(url or "").strip())
    if not parsed.hostname:
        return ""
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    return f"{parsed.hostname.lower()}:{port}"


def _hermes_origins() -> set[str]:
    origins: set[str] = set()
    if HERMES_AGENT_BASE_URL:
        origin = _url_origin(HERMES_AGENT_BASE_URL)
        if origin:
            origins.add(origin)
    return origins


def _is_hermes_connection(
    provider: str,
    url: str,
    cfg: dict[str, Any],
    model_ids: list[str],
    hermes_origins: set[str],
) -> bool:
    if provider != "openai":
        return False
    origin = _url_origin(url)
    if origin and origin in hermes_origins:
        return True
    if model_ids and all(is_hermes_agent_model(mid) for mid in model_ids):
        return True
    parsed = urlparse(url)
    label = str(cfg.get("name") or cfg.get("remark") or "").strip().lower()
    if parsed.port == 8642 and (label == "hermes" or any(is_hermes_agent_model(m) for m in model_ids)):
        return True
    return False


def _connection_api_key(cfg: dict[str, Any], keys: list[Any], idx: int) -> str:
    pool = cfg.get("api_key_pool")
    if isinstance(pool, dict) and isinstance(pool.get("keys"), list):
        for entry in pool["keys"]:
            if not isinstance(entry, dict):
                continue
            if entry.get("enabled", True) is False:
                continue
            key_val = str(entry.get("key") or "").strip()
            if key_val:
                return key_val
    if idx < len(keys):
        return str(keys[idx] or "").strip()
    return ""


def _dump_model_sub(obj: Any) -> dict[str, Any]:
    if obj is None:
        return {}
    if hasattr(obj, "model_dump"):
        try:
            dumped = obj.model_dump()
            return dumped if isinstance(dumped, dict) else {}
        except Exception:
            return {}
    return obj if isinstance(obj, dict) else {}


def _load_base_model_overrides() -> tuple[dict[str, Any], dict[tuple[str, str], list[str]]]:
    """Return ``(by_id, active_models_by_conn)`` from the ``model`` DB table (base models only)."""
    try:
        from open_webui.models.models import Models

        rows = Models.get_base_models() or []
    except Exception:  # noqa: BLE001 — lightweight tests without DB
        return {}, {}

    by_id: dict[str, Any] = {}
    by_conn: dict[tuple[str, str], list[str]] = {}
    for row in rows:
        rid = str(getattr(row, "id", "") or "").strip()
        if not rid:
            continue
        by_id[rid] = row
        parsed = parse_selection_id(rid)
        if parsed and getattr(row, "is_active", True) is not False:
            prov = str(parsed.get("provider") or "").lower()
            conn_id = str((parsed.get("model_ref") or {}).get("connection_id") or "").strip()
            mid = str(parsed.get("model_id") or "").strip()
            if prov and conn_id and mid:
                by_conn.setdefault((prov, conn_id), []).append(mid)
    return by_id, by_conn


def _lookup_base_override(
    by_id: dict[str, Any],
    *,
    provider: str,
    connection_id: str,
    model_id: str,
) -> Any:
    sel_id = build_selection_id(
        provider=provider,
        source="personal",
        connection_id=connection_id or None,
        model_id=model_id,
    )
    if sel_id in by_id:
        return by_id[sel_id]
    if connection_id:
        prefixed = f"{connection_id}.{model_id}"
        if prefixed in by_id:
            return by_id[prefixed]
    return by_id.get(model_id)


def _extract_vision_and_context(row: Any) -> tuple[Optional[bool], Optional[int], bool]:
    """Return ``(supports_vision, context_length, skip_disabled)`` for a DB base model.

    Only a disabled model is left out. A hidden one is merely kept out of HaloWebUI's model
    picker and still goes to Hermes (it may be one only Hermes uses, e.g. for media).
    """
    if row is None:
        return None, None, False
    if getattr(row, "is_active", True) is False:
        return None, None, True

    meta = _dump_model_sub(getattr(row, "meta", None))

    supports_vision: Optional[bool] = None
    caps = meta.get("capabilities")
    if isinstance(caps, dict) and "vision" in caps and isinstance(caps["vision"], bool):
        supports_vision = caps["vision"]

    params = _dump_model_sub(getattr(row, "params", None))
    context_length: Optional[int] = None
    for candidate in (params.get("num_ctx"), params.get("context_length"), meta.get("context_length")):
        if isinstance(candidate, int) and not isinstance(candidate, bool) and candidate > 0:
            context_length = candidate
            break

    return supports_vision, context_length, False


def _fresh_admin_user(request, user):
    try:
        from open_webui.models.users import Users

        uid = getattr(user, "id", None)
        fresh = Users.get_user_by_id(uid) if uid else None
    except Exception:  # noqa: BLE001
        fresh = None
    target = fresh or user
    if request is not None:
        try:
            target = maybe_migrate_user_connections(request, target)
        except Exception:  # noqa: BLE001
            pass
    return target


def _openai_use_responses(url: str, cfg: dict[str, Any], model_id: str) -> bool:
    try:
        from open_webui.routers.openai import _should_use_responses_api

        return bool(_should_use_responses_api(url, cfg, model_id))
    except Exception:  # noqa: BLE001
        if not cfg.get("use_responses_api"):
            return False
        excludes = cfg.get("responses_api_exclude_patterns") or []
        lower = model_id.lower()
        return not any(
            isinstance(p, str) and p.strip() and p.strip().lower() in lower
            for p in excludes
        )


def _default_image_ref(admin) -> Optional[tuple[str, str, str]]:
    """(provider, connection_id, model_id) of the admin's 默认生图模型, or None."""
    from open_webui.utils import image_default_model

    parsed = parse_selection_id(image_default_model.configured(admin))
    if not parsed:
        return None
    ref = parsed.get("model_ref") or {}
    return (
        str(ref.get("provider") or "").lower(),
        str(ref.get("connection_id") or "").strip(),
        str(parsed.get("model_id") or "").strip(),
    )


def build_sync_payload(
    request,
    user,
    *,
    source: str = "halowebui-sync",
    adopt_existing: bool = False,
) -> dict[str, Any]:
    """Build the canonical HaloWebUI → Hermes sync payload from admin's connections & live UA."""
    admin = _fresh_admin_user(request, user)
    connections = get_user_connections(admin) or {}
    base_by_id, base_by_conn = _load_base_model_overrides()
    hermes_origins = _hermes_origins()

    models: list[dict[str, Any]] = []
    # Image models feed Hermes' image engines (image_gen.openai / .google), not custom_providers.
    image_models: list[dict[str, Any]] = []
    default_image = _default_image_ref(admin)
    for provider in SYNC_PROVIDERS:
        spec = CONNECTION_PROVIDER_SPECS.get(provider)
        if not spec:
            continue
        provider_cfg = connections.get(provider)
        if not isinstance(provider_cfg, dict):
            continue
        urls = list(provider_cfg.get(spec["urls_key"]) or [])
        keys = list(provider_cfg.get(spec["keys_key"]) or []) if spec["keys_key"] else []
        cfgs = provider_cfg.get(spec["configs_key"]) or {}
        if not isinstance(cfgs, dict):
            cfgs = {}

        for idx, raw_url in enumerate(urls):
            url = str(raw_url or "").strip().rstrip("/")
            if not url:
                continue
            cfg = cfgs.get(str(idx), cfgs.get(raw_url, {})) or {}
            if not isinstance(cfg, dict):
                cfg = {}
            if cfg.get("enable", True) is False:
                continue

            connection_id = str(cfg.get("prefix_id") or "").strip()
            connection_name = (
                str(cfg.get("name") or cfg.get("remark") or "").strip()
                or (urlparse(url).hostname or f"{provider}-{idx + 1}")
            )

            raw_model_ids = [
                str(m).strip()
                for m in (cfg.get("model_ids") or [])
                if str(m or "").strip()
            ]
            # Order-preserving dedupe.
            model_ids = list(dict.fromkeys(raw_model_ids))
            if not model_ids and connection_id:
                model_ids = list(dict.fromkeys(base_by_conn.get((provider, connection_id), [])))

            if _is_hermes_connection(provider, url, cfg, model_ids, hermes_origins):
                continue

            api_key = _connection_api_key(cfg, keys, idx)
            for model_id in model_ids:
                if is_hermes_agent_model(model_id) or is_system_one_model(model_id, url):
                    continue
                is_image = is_dedicated_image_generation_model(
                    {"id": model_id, "model_id": model_id, "original_id": model_id, "name": model_id}
                )
                if is_image and provider not in IMAGE_SYNC_PROVIDERS:
                    continue

                row = _lookup_base_override(
                    base_by_id,
                    provider=provider,
                    connection_id=connection_id,
                    model_id=model_id,
                )
                supports_vision, context_length, skip = _extract_vision_and_context(row)
                if skip:
                    continue
                if is_image:
                    image_models.append(
                        {
                            "provider": provider,
                            "connection_id": connection_id,
                            "connection_name": connection_name,
                            "base_url": url,
                            "api_key": api_key,
                            "model_id": model_id,
                            "default": default_image == (provider, connection_id, model_id),
                        }
                    )
                    continue

                use_responses = (
                    _openai_use_responses(url, cfg, model_id) if provider == "openai" else False
                )
                models.append(
                    {
                        "provider": provider,
                        "connection_id": connection_id,
                        "connection_name": connection_name,
                        "base_url": url,
                        "api_key": api_key,
                        "model_id": model_id,
                        "use_responses_api": use_responses,
                        "supports_vision": supports_vision,
                        "context_length": context_length,
                    }
                )

    raw_ua = get_user_agent_config(request) or {}
    user_agents = {
        "claude": str(raw_ua.get("claude") or "").strip() or DEFAULT_USER_AGENT_CLAUDE,
        "gpt": str(raw_ua.get("gpt") or "").strip() or DEFAULT_USER_AGENT_GPT,
        "gemini": str(raw_ua.get("gemini") or "").strip() or DEFAULT_USER_AGENT_GEMINI,
    }
    payload: dict[str, Any] = {
        "models": models,
        "image_models": image_models,
        "user_agents": user_agents,
        "source": source,
    }
    if adopt_existing:
        payload["adopt_existing"] = True
    return payload


# ---------------------------------------------------------------------------
# Hermes RPC: preview / apply / auto-sync & pending recovery
# ---------------------------------------------------------------------------


async def preview_sync(request, user) -> dict[str, Any]:
    from open_webui.utils.hermes_routing import _routing_call

    payload = build_sync_payload(request, user, source="halowebui-sync")
    result = await _routing_call(
        request,
        user,
        "POST",
        "/preview",
        json=payload,
        base=TEAMS_MODEL_SYNC_PATH,
        timeout=PREVIEW_TIMEOUT_SECONDS,
    )
    return {**result, "sync_state": get_sync_state()}


async def apply_sync(
    request,
    user,
    *,
    source: str = "halowebui-sync",
    timeout: float = APPLY_TIMEOUT_SECONDS,
    adopt_existing: bool = False,
) -> dict[str, Any]:
    from open_webui.utils.hermes_routing import _routing_call

    payload = build_sync_payload(request, user, source=source, adopt_existing=adopt_existing)
    try:
        result = await _routing_call(
            request,
            user,
            "POST",
            "/apply",
            json=payload,
            base=TEAMS_MODEL_SYNC_PATH,
            timeout=timeout,
        )
    except Exception as exc:  # noqa: BLE001
        record_attempt_failure(
            _sanitize_error(exc),
            reason=source,
            user_id=str(getattr(user, "id", "") or ""),
        )
        raise

    if result.get("has_changes") or result.get("applied"):
        _MODEL_OPTIONS_CACHE.clear()
    sync_state = clear_pending(result)
    return {**result, "sync_state": sync_state}


async def maybe_retry_pending_sync(request, user) -> Optional[dict[str, Any]]:
    """If a previous auto-sync is pending and *user* is an admin, attempt to flush it now.

    Never raises: a still-offline Hermes simply leaves ``pending: true`` so the UI shows it.
    """
    if getattr(user, "role", None) != "admin":
        return None
    if not get_sync_state().get("pending"):
        return None
    try:
        async with _get_run_lock():
            if not get_sync_state().get("pending"):
                return None
            result = await apply_sync(
                request,
                user,
                source="halowebui-auto-sync",
                timeout=AUTO_RETRY_TIMEOUT_SECONDS,
            )
            return {**result, "auto_recovered": True}
    except Exception as exc:  # noqa: BLE001
        log.info("hermes model sync: pending retry still failed (%s)", type(exc).__name__)
        return None


async def _run_auto_sync_loop() -> None:
    global _AUTO_RESCHEDULE, _AUTO_LATEST_ARGS, _AUTO_TASK
    try:
        while True:
            args = _AUTO_LATEST_ARGS
            _AUTO_RESCHEDULE = False
            if args is None:
                return
            request, user, reason = args
            succeeded = False
            for attempt in range(AUTO_RETRY_MAX_ATTEMPTS):
                if _AUTO_RESCHEDULE:
                    break
                try:
                    async with _get_run_lock():
                        await apply_sync(
                            request,
                            user,
                            source="halowebui-auto-sync",
                            timeout=APPLY_TIMEOUT_SECONDS,
                        )
                    succeeded = True
                    break
                except Exception as exc:  # noqa: BLE001
                    log.warning(
                        "hermes model auto-sync (%s) attempt %d failed: %s",
                        reason,
                        attempt + 1,
                        _sanitize_error(exc),
                    )
                    if attempt + 1 >= AUTO_RETRY_MAX_ATTEMPTS or AUTO_RETRY_INTERVAL_SECONDS <= 0:
                        break
                    await asyncio.sleep(AUTO_RETRY_INTERVAL_SECONDS)
            if not _AUTO_RESCHEDULE:
                if not succeeded:
                    log.info("hermes model auto-sync remains pending for next visit or save")
                return
    finally:
        _AUTO_TASK = None


def schedule_auto_sync(request, user, *, reason: str) -> bool:
    """Admin-only non-blocking trigger: mark pending and coalesce a background sync task.

    Never raises and never delays the caller's save response.
    """
    global _AUTO_TASK, _AUTO_RESCHEDULE, _AUTO_LATEST_ARGS
    if getattr(user, "role", None) != "admin":
        return False

    try:
        mark_pending(reason, user_id=str(getattr(user, "id", "") or ""))
    except Exception:  # noqa: BLE001
        log.debug("hermes model sync: mark_pending failed", exc_info=True)

    _AUTO_LATEST_ARGS = (request, user, reason)
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return True

    if _AUTO_TASK is not None and not _AUTO_TASK.done():
        _AUTO_RESCHEDULE = True
        return True

    _AUTO_TASK = loop.create_task(_run_auto_sync_loop())
    return True
