"""One-way model & User-Agent sync from HaloWebUI to Hermes.

  POST /v1/halo-teams/model-sync/preview   compute diff (added/updated/removed/protected/UA), no writes
  POST /v1/halo-teams/model-sync/apply     apply diff to .env + config.yaml, record routing-admin history

HaloWebUI is the single source of truth for which chat models exist and their live User-Agent
headers; Hermes keeps ownership of routing (main/fallback/delegation/auxiliary/media) and of
per-model Hermes-only overrides stored under ``halowebui_models`` in ``config.yaml``.

Security:
  - Raw API keys are matched by value against ``~/.hermes/.env`` and never written into
    ``config.yaml``, logged, or returned in any HTTP response or history record.
  - New keys are written to ``~/.hermes/.env`` via ``hermes_cli.config.save_env_value`` (which
    also updates the running process environment so new providers work without a restart).
"""

from __future__ import annotations

import copy
import os
import re
import threading
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse, urlunparse

from .common import logger
from .teams import TeamError

_SYNC_LOCK = threading.Lock()

_ALLOWED_UA_SLOTS = frozenset({"claude", "gpt", "gemini"})
_MAX_UA_LEN = 2048

_PREFERRED_KEY_ENVS = (
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "TTS_GEMINI_API_KEY",
    "STT_GEMINI_API_KEY",
)
_EXCLUDED_KEY_ENVS = frozenset(
    {
        "API_SERVER_KEY",
        "API_SERVER_NOTIFY_WEBHOOK_TOKEN",
        "TELEGRAM_BOT_TOKEN",
        "QQ_CLIENT_SECRET",
    }
)
_EXCLUDED_KEY_PREFIXES = (
    "TELEGRAM_",
    "QQ_",
    "BROWSERBASE_",
    "FIRECRAWL_",
    "EXA_",
    "AMAP_",
)

_MODEL_OVERRIDE_KEYS = (
    "context_length",
    "stale_timeout_seconds",
    "request_timeout_seconds",
    "timeout_seconds",
    "supports_vision",
    "supports_tools",
    "max_tokens",
)
_TIMEOUT_MODEL_KEYS = frozenset(
    {"stale_timeout_seconds", "request_timeout_seconds", "timeout_seconds"}
)
_PROVIDER_OVERRIDE_KEYS = (
    "api_mode",
    "base_url",
    "key_env",
    "discover_models",
    "extra_body",
    "rate_limit_delay",
    "ssl_verify",
    "ssl_ca_cert",
)

# Entry keys only Hermes sets (never derived from HaloWebUI): a hand edit to one is kept.
_HERMES_ONLY_ENTRY_KEYS = ("extra_body", "rate_limit_delay", "ssl_verify", "ssl_ca_cert")

_FIELD_CHANGE_LABELS = {
    "base_url": "接口地址",
    "api_mode": "接口协议",
    "key_env": "密钥变量",
    "model": "上游模型名",
    "models": "模型能力/参数",
    "extra_headers": "UA 兜底",
    "discover_models": "模型发现",
}


# ---------------------------------------------------------------------------
# Pure helpers
# ---------------------------------------------------------------------------


def ua_slot_for_model(model_id: str) -> Optional[str]:
    """Same prefix rule as HaloWebUI ``utils/headers.py:set_model_user_agent``."""
    lower = str(model_id or "").strip().lower()
    if lower.startswith("claude"):
        return "claude"
    if lower.startswith("gpt"):
        return "gpt"
    if lower.startswith("gemini"):
        return "gemini"
    return None


def _safe_user_agent(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or len(text) > _MAX_UA_LEN:
        return None
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        return None
    try:
        text.encode("ascii")
    except UnicodeEncodeError:
        return None
    return text


def normalize_hermes_base_url(base_url: str, provider: str = "") -> str:
    """Translate HaloWebUI container/public URLs into Hermes host-reachable URLs."""
    raw = str(base_url or "").strip().rstrip("/")
    if not raw:
        return ""
    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise TeamError(400, f"无效的接口地址：{raw[:120]}")

    host = parsed.hostname.lower()
    port = parsed.port
    scheme = parsed.scheme
    path = (parsed.path or "").rstrip("/")

    if host == "host.docker.internal":
        # 127.0.0.1 is in standard NO_PROXY (unlike 172.17.0.1), so host scripts
        # invoked under proxy-wrapped runners (e.g. reclaude) connect directly to
        # local gateways instead of detouring through a short-timeout HTTP proxy.
        host = "127.0.0.1"
    elif host == "host.acedylan.us" and port == 3002:
        # 3002 is magpie's page (replaced CPA + CPAMP on 2026-12-17); Hermes on this host
        # calls magpie's gateway port directly.
        scheme = "http"
        host = "127.0.0.1"
        port = 3425

    prov = str(provider or "").strip().lower()
    if prov == "gemini":
        if not path.endswith("/v1beta"):
            if path.endswith("/v1"):
                path = path[:-3] + "/v1beta"
            else:
                path = f"{path}/v1beta" if path else "/v1beta"

    netloc = f"{host}:{port}" if port is not None else host
    return urlunparse((scheme, netloc, path, "", "", "")).rstrip("/")


def resolve_api_mode(provider: str, use_responses_api: bool = False) -> str:
    prov = str(provider or "").strip().lower()
    if prov == "anthropic":
        return "anthropic_messages"
    if prov == "gemini":
        return "chat_completions"
    if prov == "openai" and bool(use_responses_api):
        return "codex_responses"
    return "chat_completions"


def _sanitize_conn_tag(name: str) -> str:
    cleaned = re.sub(r"\s+", "-", str(name or "").strip())
    cleaned = re.sub(r"[^A-Za-z0-9._\-\u4e00-\u9fff]+", "-", cleaned).strip("-")
    return cleaned or "conn"


def _halo_key_env_name(connection_id: str, connection_name: str) -> str:
    raw = str(connection_id or "").strip() or str(connection_name or "").strip() or "CONN"
    slug = re.sub(r"[^A-Z0-9]+", "_", raw.upper()).strip("_") or "CONN"
    return f"HALO_MODEL_KEY_{slug}"


def _is_eligible_env_key(name: str) -> bool:
    if not name or name in _EXCLUDED_KEY_ENVS:
        return False
    if any(name.startswith(prefix) for prefix in _EXCLUDED_KEY_PREFIXES):
        return False
    return name.endswith(("_KEY", "_TOKEN"))


def _resolve_key_env(
    api_key: str,
    *,
    connection_id: str,
    connection_name: str,
    existing_key_env: str,
    env_map: Dict[str, str],
    pending_writes: Dict[str, str],
) -> Tuple[str, str]:
    """Match *api_key* against existing ``.env`` variables by value, or assign ``HALO_MODEL_KEY_*``.

    Returns ``(env_var_name, action)`` where action is one of ``none``, ``reuse``, ``create``, ``update``.
    """
    secret = str(api_key or "").strip()
    if not secret:
        return "", "none"

    # 1. Keep this provider's current key_env if it already holds the exact same secret.
    if existing_key_env and env_map.get(existing_key_env) == secret:
        return existing_key_env, "reuse"

    # 2. Match a key already staged for creation/update in this same sync batch.
    for var_name, staged_val in pending_writes.items():
        if staged_val == secret:
            return var_name, "reuse"

    # 3. Prefer canonical LLM env vars in stable order.
    for candidate in _PREFERRED_KEY_ENVS:
        if env_map.get(candidate) == secret:
            return candidate, "reuse"

    # 4. Check the connection's own HALO_MODEL_KEY_* slot.
    target_var = _halo_key_env_name(connection_id, connection_name)
    if env_map.get(target_var) == secret:
        return target_var, "reuse"

    # 5. Match any other eligible LLM key/token already in .env (sorted for determinism).
    for candidate in sorted(env_map):
        if _is_eligible_env_key(candidate) and env_map.get(candidate) == secret:
            return candidate, "reuse"

    # 6. Brand new secret: allocate HALO_MODEL_KEY_<prefix_id>.
    action = "update" if target_var in env_map else "create"
    pending_writes[target_var] = secret
    return target_var, action


def _source_key(provider: str, connection_id: str, connection_name: str, model_id: str) -> str:
    conn = str(connection_id or "").strip() or str(connection_name or "").strip() or "default"
    return f"{str(provider or '').strip().lower()}:{conn}:{str(model_id or '').strip()}"


def _normalize_incoming_models(raw_models: Any) -> List[Dict[str, Any]]:
    if not isinstance(raw_models, list):
        raise TeamError(400, "models 必须是列表")
    out: List[Dict[str, Any]] = []
    seen_source_keys: set[str] = set()
    for item in raw_models:
        if not isinstance(item, dict):
            continue
        provider = str(item.get("provider") or "").strip().lower()
        model_id = str(item.get("model_id") or "").strip()
        raw_url = str(item.get("base_url") or "").strip()
        if not provider or not model_id or not raw_url:
            continue
        if provider == "ollama":
            continue
        connection_id = str(item.get("connection_id") or "").strip()
        connection_name = str(item.get("connection_name") or "").strip() or provider
        src_key = _source_key(provider, connection_id, connection_name, model_id)
        if src_key in seen_source_keys:
            continue
        seen_source_keys.add(src_key)

        hermes_url = normalize_hermes_base_url(raw_url, provider)
        api_mode = resolve_api_mode(provider, bool(item.get("use_responses_api")))

        raw_vision = item.get("supports_vision")
        supports_vision: Optional[bool] = raw_vision if isinstance(raw_vision, bool) else None

        raw_ctx = item.get("context_length")
        context_length: Optional[int] = None
        if isinstance(raw_ctx, int) and not isinstance(raw_ctx, bool) and raw_ctx > 0:
            context_length = raw_ctx

        out.append(
            {
                "source_key": src_key,
                "provider": provider,
                "connection_id": connection_id,
                "connection_name": connection_name,
                "base_url": hermes_url,
                "api_mode": api_mode,
                "api_key": str(item.get("api_key") or "").strip(),
                "model_id": model_id,
                "supports_vision": supports_vision,
                "context_length": context_length,
            }
        )
    return out


def _normalize_incoming_uas(raw_uas: Any) -> Dict[str, str]:
    if not isinstance(raw_uas, dict):
        return {}
    out: Dict[str, str] = {}
    for slot in _ALLOWED_UA_SLOTS:
        safe = _safe_user_agent(raw_uas.get(slot))
        if safe:
            out[slot] = safe
    return out


def _extract_model_attrs(entry: Dict[str, Any]) -> Dict[str, Any]:
    """Pull per-model attribute dict from a custom_providers entry if present."""
    model_id = str(entry.get("model") or entry.get("name") or "").strip()
    models_field = entry.get("models")
    if isinstance(models_field, dict):
        attrs = models_field.get(model_id)
        if isinstance(attrs, dict):
            return copy.deepcopy(attrs)
    return {}


def _find_references(cfg: Dict[str, Any], name: str, model: str, base_url: str) -> List[str]:
    from hermes_cli import routing_admin

    return routing_admin.find_model_references(cfg, name, model=model, base_url=base_url)


def _describe_entry_diff(old_entry: Dict[str, Any], new_entry: Dict[str, Any]) -> List[str]:
    changed: List[str] = []
    keys = sorted(set(old_entry.keys()) | set(new_entry.keys()))
    for key in keys:
        if old_entry.get(key) != new_entry.get(key):
            changed.append(_FIELD_CHANGE_LABELS.get(key, key))
    return changed


def _build_entry(
    item: Dict[str, Any],
    *,
    hermes_name: str,
    key_env: str,
    override: Dict[str, Any],
    live_uas: Dict[str, str],
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """Build a ``custom_providers`` entry and its merged per-model attrs dict."""
    model_id = item["model_id"]
    entry: Dict[str, Any] = {
        "api_mode": item["api_mode"],
        "base_url": item["base_url"],
        "discover_models": False,
    }
    if key_env:
        entry["key_env"] = key_env
    entry["model"] = model_id
    entry["name"] = hermes_name

    # Merge per-model attributes: HaloWebUI base -> Hermes overlay wins.
    model_attrs: Dict[str, Any] = {}
    if item["context_length"] is not None:
        model_attrs["context_length"] = item["context_length"]
    if item["supports_vision"] is not None:
        model_attrs["supports_vision"] = item["supports_vision"]

    if isinstance(override, dict):
        for k in _MODEL_OVERRIDE_KEYS:
            if k in override and override[k] is not None:
                model_attrs[k] = copy.deepcopy(override[k])
        extra_mp = override.get("model_params")
        if isinstance(extra_mp, dict):
            for k, v in extra_mp.items():
                if v is not None:
                    model_attrs[k] = copy.deepcopy(v)
        for k in _PROVIDER_OVERRIDE_KEYS:
            if k in override and override[k] is not None:
                entry[k] = copy.deepcopy(override[k])

    # Extra headers: preserve non-UA headers from overlay, refresh live UA fallback by prefix.
    extra_headers: Dict[str, str] = {}
    if isinstance(override, dict) and isinstance(override.get("extra_headers"), dict):
        for hk, hv in override["extra_headers"].items():
            if isinstance(hk, str) and hk.lower() != "user-agent" and isinstance(hv, str) and hv.strip():
                extra_headers[hk] = hv.strip()

    ua_slot = ua_slot_for_model(model_id) or ua_slot_for_model(hermes_name)
    if ua_slot and ua_slot in live_uas:
        extra_headers["User-Agent"] = live_uas[ua_slot]
    if extra_headers:
        entry["extra_headers"] = extra_headers

    if model_attrs:
        entry["models"] = {model_id: model_attrs}
    else:
        entry["models"] = [model_id]

    return entry, model_attrs


def _plain_headers(headers: Any) -> Dict[str, str]:
    """Non-User-Agent headers (the UA is HaloWebUI's; everything else is Hermes')."""
    if not isinstance(headers, dict):
        return {}
    return {
        k: v.strip()
        for k, v in headers.items()
        if isinstance(k, str) and k.lower() != "user-agent" and isinstance(v, str) and v.strip()
    }


def _adopt_manual_edits(
    existing_entry: Dict[str, Any],
    baseline_attrs: Any,
    override: Dict[str, Any],
) -> Tuple[Dict[str, Any], List[str]]:
    """Fold hand edits made to a managed ``custom_providers`` entry into its Hermes-only overlay.

    Model attributes are compared with what the last sync wrote (``baseline_attrs``, stored in
    ``halowebui_models.managed.<name>.attrs``); without that baseline (written before this check
    existed) they are left alone. Hermes-only entry keys and non-UA headers are always the
    overlay's, so any difference there is a hand edit.
    """
    out = copy.deepcopy(override) if isinstance(override, dict) else {}
    kept: List[str] = []

    if isinstance(baseline_attrs, dict):
        current = _extract_model_attrs(existing_entry)
        for k in sorted(set(current) | set(baseline_attrs)):
            if current.get(k) == baseline_attrs.get(k):
                continue
            if k in _MODEL_OVERRIDE_KEYS:
                target = out
            else:
                target = out.setdefault("model_params", {})
                if not isinstance(target, dict):
                    target = out["model_params"] = {}
            before = copy.deepcopy(target.get(k))
            if k in current:
                target[k] = copy.deepcopy(current[k])
            else:  # removed by hand; a value HaloWebUI itself sends comes back on its own
                target.pop(k, None)
            if target.get(k) != before:
                kept.append(k)
        if out.get("model_params") == {}:
            out.pop("model_params")

    for k in _HERMES_ONLY_ENTRY_KEYS:
        if k in existing_entry and existing_entry[k] != out.get(k):
            out[k] = copy.deepcopy(existing_entry[k])
            kept.append(k)
        elif k not in existing_entry and k in out:
            out.pop(k)
            kept.append(k)

    current_headers = _plain_headers(existing_entry.get("extra_headers"))
    if current_headers != _plain_headers(out.get("extra_headers")):
        if current_headers:
            out["extra_headers"] = current_headers
        else:
            out.pop("extra_headers", None)
        kept.append("extra_headers")
    return out, kept


def _norm_url(value: Any) -> str:
    return str(value or "").strip().rstrip("/").lower()


def _iter_route_slots(cfg: Dict[str, Any]):
    """Yield ``(label, entry, model_key)`` for every routing slot that may hold an inline endpoint."""

    def chain(raw: Any, label: str):
        for item in [raw] if isinstance(raw, dict) else raw if isinstance(raw, list) else []:
            if isinstance(item, dict):
                yield label, item, "model"

    if isinstance(cfg.get("model"), dict):
        yield "主模型", cfg["model"], "default"
    yield from chain(cfg.get("fallback_providers"), "主模型兜底链")
    yield from chain(cfg.get("fallback_model"), "主模型兜底链")
    deleg = cfg.get("delegation")
    if isinstance(deleg, dict):
        yield "子代理", deleg, "model"
        yield from chain(deleg.get("fallback_providers"), "子代理兜底链")
    aux = cfg.get("auxiliary")
    if isinstance(aux, dict):
        for task, entry in aux.items():
            if isinstance(entry, dict):
                yield f"辅助任务 {task}", entry, "model"
                yield from chain(entry.get("fallback_chain"), f"辅助任务 {task} 兜底链")
    if isinstance(cfg.get("media_understanding"), dict):
        yield "媒体识别", cfg["media_understanding"], "model"


def _retarget_inline_routes(
    cfg: Dict[str, Any],
    old_entries: Dict[str, Dict[str, Any]],
    new_entries: Dict[str, Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Make inline copies of a managed model follow it (in place).

    The 「Hermes 模型」 page writes fallback chains as ``provider: custom`` + ``base_url`` +
    ``api_mode`` copies instead of ``custom:<name>``; without this they keep the old endpoint,
    protocol and key after HaloWebUI changes a connection, and only fail once the main model does.
    A copy is recognised by the managed entry's previous model + base_url. Without ``key_env`` it
    is sent with ``OPENAI_API_KEY``, so ``key_env`` is written when the model's key lives elsewhere.
    """
    targets: Dict[Tuple[str, str], Optional[str]] = {}
    for name, old in old_entries.items():
        if name not in new_entries:
            continue
        key = (str(old.get("model") or name).strip().lower(), _norm_url(old.get("base_url")))
        if not key[1]:
            continue
        targets[key] = None if key in targets else name  # ambiguous: leave such copies alone

    changes: List[Dict[str, Any]] = []
    for label, entry, model_key in _iter_route_slots(cfg):
        if str(entry.get("provider") or "").strip().lower() not in ("custom", ""):
            continue
        url = _norm_url(entry.get("base_url"))
        model = str(entry.get(model_key) or "").strip().lower()
        name = targets.get((model, url)) if url and model else None
        if not name:
            continue
        new = new_entries[name]
        fields: List[str] = []
        if _norm_url(new["base_url"]) != url:
            entry["base_url"] = new["base_url"]
            fields.append("接口地址")
        if str(entry.get(model_key) or "").strip() != new["model"]:
            entry[model_key] = new["model"]
            fields.append("上游模型名")
        if "api_mode" in entry and entry.get("api_mode") != new["api_mode"]:
            entry["api_mode"] = new["api_mode"]
            fields.append("接口协议")
        wanted_env = str(new.get("key_env") or "").strip()
        current_env = str(entry.get("key_env") or entry.get("api_key_env") or "").strip()
        if wanted_env and (
            "api_key" in entry
            or ((current_env or wanted_env != "OPENAI_API_KEY") and current_env != wanted_env)
        ):
            entry.pop("api_key", None)
            entry.pop("api_key_env", None)
            entry["key_env"] = wanted_env
            fields.append("密钥变量")
        if fields:
            changes.append({"where": label, "id": name, "changes": fields})
    return changes


# ---------------------------------------------------------------------------
# Core planning & apply
# ---------------------------------------------------------------------------


# Hermes' image engines and the HaloWebUI provider whose image models feed each one:
# (provider, image_gen sub-key, model field, engine name shown to the user, model ids it can draw
# with). The gpt-image engine speaks OpenAI's images API with gpt-image options, so another
# vendor's image model on an OpenAI-compatible connection must never be pointed at it.
_IMAGE_ENGINES = (
    ("openai", "openai", "api_model", "gpt-image", lambda mid: "gpt-image" in mid or "dall-e" in mid),
    ("gemini", "google", "model", "google", lambda mid: True),
)
_ENV_REF = re.compile(r"^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$")


def _plan_image_engines(
    next_cfg: Dict[str, Any],
    raw_images: Any,
    env_map: Dict[str, str],
    pending_env_writes: Dict[str, str],
    env_write_actions: Dict[str, str],
) -> List[Dict[str, Any]]:
    """Point ``image_gen.openai`` / ``image_gen.google`` at HaloWebUI's image models (in place).

    Per engine the model is HaloWebUI's 默认生图模型 when it is one of them, else the one Hermes
    already uses when still there, else the first. An engine with no HaloWebUI image model, or a
    config without an ``image_gen`` mapping, is left as it is (never created or emptied).
    """
    section = next_cfg.get("image_gen")
    if not isinstance(section, dict) or not isinstance(raw_images, list):
        return []
    images = _normalize_incoming_models(raw_images)
    defaults = {
        _source_key(
            str(i.get("provider") or "").strip().lower(),
            str(i.get("connection_id") or "").strip(),
            str(i.get("connection_name") or "").strip() or str(i.get("provider") or "").strip().lower(),
            str(i.get("model_id") or "").strip(),
        )
        for i in raw_images
        if isinstance(i, dict) and i.get("default") is True
    }
    changes: List[Dict[str, Any]] = []
    for provider, key, model_field, engine_name, draws in _IMAGE_ENGINES:
        pool = [m for m in images if m["provider"] == provider and draws(m["model_id"].lower())]
        engine = section.get(key)
        if not pool or (engine is not None and not isinstance(engine, dict)):
            continue
        engine = engine or {}
        current_model = str(engine.get(model_field) or "").strip()
        pick = (
            next((m for m in pool if m["source_key"] in defaults), None)
            or next((m for m in pool if m["model_id"] == current_model), None)
            or pool[0]
        )
        ref = _ENV_REF.match(str(engine.get("api_key") or "").strip())
        key_env, env_action = _resolve_key_env(
            pick["api_key"],
            connection_id=pick["connection_id"],
            connection_name=pick["connection_name"],
            existing_key_env=ref.group(1) if ref else "",
            env_map=env_map,
            pending_writes=pending_env_writes,
        )
        if env_action in ("create", "update") and key_env:
            env_write_actions[key_env] = env_action
        wanted = {**engine, "base_url": pick["base_url"], model_field: pick["model_id"]}
        if key_env:
            wanted["api_key"] = "${%s}" % key_env
        fields = [
            label
            for label, field in (("地址", "base_url"), ("模型", model_field), ("密钥", "api_key"))
            if engine.get(field) != wanted.get(field)
        ]
        if fields:
            section[key] = wanted
            changes.append(
                {
                    "engine": engine_name,
                    "model": pick["model_id"],
                    "connection_name": pick["connection_name"],
                    "changes": fields,
                }
            )
    return changes


def plan_sync(
    cfg: Dict[str, Any],
    env_map: Dict[str, str],
    body: Dict[str, Any],
) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, str]]:
    """Compute ``(next_cfg, summary, pending_env_writes)`` without mutating disk."""
    incoming = _normalize_incoming_models((body or {}).get("models", []))
    live_uas = _normalize_incoming_uas((body or {}).get("user_agents"))
    adopt_existing = bool((body or {}).get("adopt_existing", False))

    next_cfg = copy.deepcopy(cfg if isinstance(cfg, dict) else {})
    existing_cp_list = [
        copy.deepcopy(e)
        for e in (next_cfg.get("custom_providers") or [])
        if isinstance(e, dict) and str(e.get("name") or "").strip()
    ]
    existing_by_name: Dict[str, Dict[str, Any]] = {
        str(e["name"]).strip(): e for e in existing_cp_list
    }

    hw_section = next_cfg.get("halowebui_models")
    hw_initialized = isinstance(hw_section, dict) and isinstance(hw_section.get("managed"), dict)
    hw_section = copy.deepcopy(hw_section) if isinstance(hw_section, dict) else {}

    bindings: Dict[str, str] = {}
    if isinstance(hw_section.get("bindings"), dict):
        for k, v in hw_section["bindings"].items():
            ks, vs = str(k or "").strip(), str(v or "").strip()
            if ks and vs:
                bindings[ks] = vs

    overrides: Dict[str, Dict[str, Any]] = {}
    if isinstance(hw_section.get("overrides"), dict):
        for k, v in hw_section["overrides"].items():
            ks = str(k or "").strip()
            if ks and isinstance(v, dict):
                overrides[ks] = copy.deepcopy(v)

    prev_managed: Dict[str, Dict[str, Any]] = {}
    if isinstance(hw_section.get("managed"), dict):
        for k, v in hw_section["managed"].items():
            ks = str(k or "").strip()
            if ks:
                prev_managed[ks] = copy.deepcopy(v) if isinstance(v, dict) else {}

    # Unmanaged existing custom_providers names cannot be overwritten during normal sync.
    unmanaged_names = {
        name for name in existing_by_name if name not in prev_managed
    }
    if adopt_existing or not hw_initialized:
        # First-time adoption: entries whose base_url + model match an incoming HaloWebUI model
        # can be adopted in-place instead of colliding.
        adoptable: set[str] = set()
        for item in incoming:
            bound = bindings.get(item["source_key"]) or bindings.get(item["model_id"])
            for cname, centry in existing_by_name.items():
                if cname in prev_managed:
                    continue
                same_target = (
                    str(centry.get("model") or cname).strip() == item["model_id"]
                    and str(centry.get("base_url") or "").strip().rstrip("/").lower()
                    == item["base_url"].rstrip("/").lower()
                )
                if (bound and cname == bound) or (cname == item["model_id"] and same_target):
                    adoptable.add(cname)
        unmanaged_names -= adoptable

    # Map existing managed source_key -> previous hermes name so connection reordering keeps names stable.
    prev_name_by_source: Dict[str, str] = {}
    for mname, mmeta in prev_managed.items():
        sk = str(mmeta.get("source_key") or "").strip()
        if sk:
            prev_name_by_source[sk] = mname

    used_names: set[str] = set(unmanaged_names)
    pending_env_writes: Dict[str, str] = {}
    env_write_actions: Dict[str, str] = {}

    desired_entries: Dict[str, Dict[str, Any]] = {}
    desired_model_attrs: Dict[str, Dict[str, Any]] = {}
    desired_managed: Dict[str, Dict[str, Any]] = {}
    desired_order: List[str] = []

    added_summary: List[Dict[str, Any]] = []
    updated_summary: List[Dict[str, Any]] = []
    unchanged_names: List[str] = []
    manual_kept: List[Dict[str, Any]] = []

    for item in incoming:
        src_key = item["source_key"]
        model_id = item["model_id"]
        conn_tag = _sanitize_conn_tag(item["connection_name"])

        bound = bindings.get(src_key) or bindings.get(model_id)
        prev_for_src = prev_name_by_source.get(src_key)

        if bound and bound not in used_names:
            hermes_name = bound
        elif prev_for_src and prev_for_src not in used_names:
            hermes_name = prev_for_src
        elif model_id not in used_names:
            hermes_name = model_id
        else:
            candidate = f"{model_id}@{conn_tag}"
            if candidate in used_names and item["connection_id"]:
                candidate = f"{model_id}@{conn_tag}-{item['connection_id'][:4]}"
            suffix = 2
            base_candidate = candidate
            while candidate in used_names:
                candidate = f"{base_candidate}-{suffix}"
                suffix += 1
            hermes_name = candidate

        used_names.add(hermes_name)
        existing_entry = existing_by_name.get(hermes_name)
        existing_key_env = str((existing_entry or {}).get("key_env") or "").strip()

        # When adopting an existing entry without an explicit override yet, preserve its
        # Hermes-only model attributes (context_length, stale_timeout_seconds, supports_vision)
        # into the overlay so nothing is lost.
        if existing_entry is not None and hermes_name not in prev_managed and hermes_name not in overrides:
            existing_attrs = _extract_model_attrs(existing_entry)
            if existing_attrs:
                overrides[hermes_name] = existing_attrs
        # Hand edits to a managed entry in config.yaml since the last sync are kept, not overwritten.
        if existing_entry is not None and hermes_name in prev_managed:
            adopted, kept_keys = _adopt_manual_edits(
                existing_entry,
                prev_managed[hermes_name].get("attrs"),
                overrides.get(hermes_name, {}),
            )
            if kept_keys:
                if adopted:
                    overrides[hermes_name] = adopted
                else:
                    overrides.pop(hermes_name, None)
                manual_kept.append({"id": hermes_name, "keys": kept_keys})

        key_env, env_action = _resolve_key_env(
            item["api_key"],
            connection_id=item["connection_id"],
            connection_name=item["connection_name"],
            existing_key_env=existing_key_env,
            env_map=env_map,
            pending_writes=pending_env_writes,
        )
        if env_action in ("create", "update") and key_env:
            env_write_actions[key_env] = env_action

        override = overrides.get(hermes_name, {})
        new_entry, model_attrs = _build_entry(
            item,
            hermes_name=hermes_name,
            key_env=key_env,
            override=override,
            live_uas=live_uas,
        )

        desired_entries[hermes_name] = new_entry
        desired_model_attrs[hermes_name] = model_attrs
        desired_managed[hermes_name] = {
            "source_key": src_key,
            "provider": item["provider"],
            "connection_id": item["connection_id"],
            "connection_name": item["connection_name"],
            "model": model_id,
            # what this sync wrote, so a later hand edit can be told apart (see _adopt_manual_edits)
            "attrs": copy.deepcopy(model_attrs),
        }
        desired_order.append(hermes_name)

        if existing_entry is None:
            added_summary.append(
                {
                    "id": hermes_name,
                    "model": model_id,
                    "provider": item["provider"],
                    "connection_name": item["connection_name"],
                    "api_mode": new_entry["api_mode"],
                    "base_url": new_entry["base_url"],
                    "key_env": key_env,
                    "env_action": env_action,
                    "vision": bool(model_attrs.get("supports_vision")),
                }
            )
        else:
            diff_fields = _describe_entry_diff(existing_entry, new_entry)
            if hermes_name not in prev_managed:
                diff_fields = ["纳入 HaloWebUI 托管", *diff_fields]
            if diff_fields or env_action in ("create", "update"):
                updated_summary.append(
                    {
                        "id": hermes_name,
                        "model": model_id,
                        "provider": item["provider"],
                        "connection_name": item["connection_name"],
                        "changes": diff_fields or ["密钥更新"],
                        "env_action": env_action,
                    }
                )
            else:
                unchanged_names.append(hermes_name)

    # Check previously managed entries that disappeared from HaloWebUI.
    removed_summary: List[Dict[str, Any]] = []
    protected_summary: List[Dict[str, Any]] = []
    kept_protected_entries: Dict[str, Dict[str, Any]] = {}
    deleted_names: set[str] = set()

    for old_name in prev_managed:
        if old_name in desired_entries:
            continue
        old_entry = existing_by_name.get(old_name)
        if old_entry is None:
            deleted_names.add(old_name)
            continue
        old_model = str(old_entry.get("model") or old_name).strip()
        old_base_url = str(old_entry.get("base_url") or "").strip()
        refs = _find_references(next_cfg, old_name, old_model, old_base_url)
        if refs:
            kept_protected_entries[old_name] = copy.deepcopy(old_entry)
            desired_managed[old_name] = copy.deepcopy(prev_managed[old_name])
            protected_summary.append(
                {
                    "id": old_name,
                    "model": old_model,
                    "references": refs,
                    "reason": f"模型 {old_name} 仍被 {'、'.join(refs)} 使用，请先在「Hermes 模型」页换掉 {old_name}",
                }
            )
        else:
            deleted_names.add(old_name)
            removed_summary.append({"id": old_name, "model": old_model})

    # Inline copies of managed models in routing slots follow their new endpoint / protocol / key.
    routes_retargeted = _retarget_inline_routes(
        next_cfg,
        {n: e for n, e in existing_by_name.items() if n in desired_entries},
        desired_entries,
    )

    # Rebuild custom_providers preserving existing order, then appending new ones.
    new_cp_list: List[Dict[str, Any]] = []
    emitted: set[str] = set()
    for old_entry in existing_cp_list:
        cname = str(old_entry["name"]).strip()
        if cname in unmanaged_names:
            new_cp_list.append(old_entry)
            emitted.add(cname)
        elif cname in desired_entries:
            new_cp_list.append(desired_entries[cname])
            emitted.add(cname)
        elif cname in kept_protected_entries:
            new_cp_list.append(kept_protected_entries[cname])
            emitted.add(cname)
    for cname in desired_order:
        if cname not in emitted:
            new_cp_list.append(desired_entries[cname])
            emitted.add(cname)
    next_cfg["custom_providers"] = new_cp_list

    # Sync providers.custom.models for entries carrying timeout overrides or already mirrored there.
    providers_cfg = next_cfg.get("providers")
    if isinstance(providers_cfg, dict) and isinstance(providers_cfg.get("custom"), dict):
        custom_models_cfg = providers_cfg["custom"].get("models")
        if not isinstance(custom_models_cfg, dict):
            custom_models_cfg = {}
    else:
        custom_models_cfg = None

    active_models_by_id: Dict[str, Dict[str, Any]] = {}
    for cname, attrs in desired_model_attrs.items():
        mid = desired_entries[cname]["model"]
        if attrs and (
            any(k in attrs for k in _TIMEOUT_MODEL_KEYS)
            or (custom_models_cfg is not None and mid in custom_models_cfg)
        ):
            active_models_by_id[mid] = copy.deepcopy(attrs)

    if active_models_by_id or (custom_models_cfg is not None and deleted_names):
        providers_dict = next_cfg.setdefault("providers", {})
        if isinstance(providers_dict, dict):
            custom_block = providers_dict.setdefault("custom", {})
            if isinstance(custom_block, dict):
                models_block = custom_block.setdefault("models", {})
                if isinstance(models_block, dict):
                    for mid, attrs in active_models_by_id.items():
                        models_block[mid] = attrs
                    for dname in deleted_names:
                        old_entry = existing_by_name.get(dname)
                        old_mid = str((old_entry or {}).get("model") or dname).strip()
                        if old_mid and old_mid not in active_models_by_id:
                            # Only drop if no remaining custom provider still serves old_mid.
                            still_used = any(
                                str(e.get("model") or e.get("name") or "").strip() == old_mid
                                for e in new_cp_list
                            )
                            if not still_used:
                                models_block.pop(old_mid, None)

    # Sync model_aliases for all managed entries; never touch unmanaged aliases.
    aliases = next_cfg.get("model_aliases")
    aliases = copy.deepcopy(aliases) if isinstance(aliases, dict) else {}
    for dname in deleted_names:
        existing_alias = aliases.get(dname)
        if isinstance(existing_alias, dict) and str(existing_alias.get("provider") or "").strip() == f"custom:{dname}":
            aliases.pop(dname, None)
    for cname in desired_order:
        entry = desired_entries[cname]
        aliases[cname] = {
            "base_url": entry["base_url"],
            "model": entry["model"],
            "provider": f"custom:{cname}",
        }
    for pname, pentry in kept_protected_entries.items():
        aliases[pname] = {
            "base_url": pentry["base_url"],
            "model": str(pentry.get("model") or pname),
            "provider": f"custom:{pname}",
        }
    if aliases:
        next_cfg["model_aliases"] = aliases
    elif "model_aliases" in next_cfg:
        next_cfg.pop("model_aliases", None)

    # Sync halowebui_user_agent.model_map using HaloWebUI's exact prefix rule.
    # Never touch model.default_headers or non-model_map keys in halowebui_user_agent.
    ua_cfg = next_cfg.get("halowebui_user_agent")
    ua_cfg = copy.deepcopy(ua_cfg) if isinstance(ua_cfg, dict) else {}
    old_model_map = copy.deepcopy(ua_cfg.get("model_map")) if isinstance(ua_cfg.get("model_map"), dict) else {}
    new_model_map = dict(old_model_map)

    # Collect keys owned by previously managed models so stale/deleted ones can be cleaned up.
    prev_managed_keys: set[str] = set()
    for mname, mmeta in prev_managed.items():
        prev_managed_keys.add(mname)
        mmodel = str(mmeta.get("model") or "").strip()
        if mmodel:
            prev_managed_keys.add(mmodel)
        old_entry = existing_by_name.get(mname)
        if old_entry:
            old_m = str(old_entry.get("model") or "").strip()
            if old_m:
                prev_managed_keys.add(old_m)

    # Keep entries for non-managed models and protected models; rebuild managed entries cleanly.
    active_managed_slots: Dict[str, str] = {}
    for cname in desired_order:
        entry = desired_entries[cname]
        mid = entry["model"]
        slot = ua_slot_for_model(mid) or ua_slot_for_model(cname)
        if slot:
            active_managed_slots[mid] = slot
            if cname != mid:
                active_managed_slots[cname] = slot
    for pname, pentry in kept_protected_entries.items():
        pmid = str(pentry.get("model") or pname).strip()
        slot = ua_slot_for_model(pmid) or ua_slot_for_model(pname)
        if slot:
            active_managed_slots[pmid] = slot
            if pname != pmid:
                active_managed_slots[pname] = slot

    for key in list(new_model_map.keys()):
        if key in prev_managed_keys and key not in active_managed_slots:
            new_model_map.pop(key, None)
    for key, slot in sorted(active_managed_slots.items()):
        new_model_map[key] = slot

    ua_changes: List[Dict[str, Any]] = []
    for key in sorted(set(old_model_map.keys()) | set(new_model_map.keys())):
        if old_model_map.get(key) != new_model_map.get(key):
            ua_changes.append(
                {"key": key, "before": old_model_map.get(key), "after": new_model_map.get(key)}
            )

    if ua_cfg or new_model_map:
        ua_cfg["model_map"] = new_model_map
        next_cfg["halowebui_user_agent"] = ua_cfg

    image_changes = _plan_image_engines(
        next_cfg,
        (body or {}).get("image_models"),
        env_map,
        pending_env_writes,
        env_write_actions,
    )

    # Persist halowebui_models section.
    next_hw: Dict[str, Any] = {}
    if bindings:
        next_hw["bindings"] = bindings
    if overrides:
        next_hw["overrides"] = overrides
    next_hw["managed"] = desired_managed
    next_cfg["halowebui_models"] = next_hw

    has_changes = (next_cfg != cfg) or bool(pending_env_writes)
    summary = {
        "applied": False,
        "has_changes": has_changes,
        "added": added_summary,
        "updated": updated_summary,
        "removed": removed_summary,
        "protected": protected_summary,
        "unchanged": unchanged_names,
        "ua_changes": ua_changes,
        "image_changes": image_changes,
        "routes_retargeted": routes_retargeted,
        "manual_kept": manual_kept,
        "env_writes": [
            {"var": var, "action": env_write_actions[var]}
            for var in sorted(env_write_actions)
        ],
    }
    return next_cfg, summary, pending_env_writes


def _history_changes(summary: Dict[str, Any]) -> List[Dict[str, Any]]:
    changes: List[Dict[str, Any]] = []
    if summary["added"]:
        changes.append(
            {"path": "models.added", "before": [], "after": [m["id"] for m in summary["added"]]}
        )
    if summary["updated"]:
        changes.append(
            {"path": "models.updated", "before": [], "after": [m["id"] for m in summary["updated"]]}
        )
    if summary["removed"]:
        changes.append(
            {"path": "models.removed", "before": [m["id"] for m in summary["removed"]], "after": []}
        )
    if summary["protected"]:
        changes.append(
            {
                "path": "models.protected",
                "before": [],
                "after": [m["id"] for m in summary["protected"]],
            }
        )
    if summary["ua_changes"]:
        changes.append(
            {
                "path": "ua.model_map",
                "before": len([c for c in summary["ua_changes"] if c.get("before")]),
                "after": [c["key"] for c in summary["ua_changes"] if c.get("after")],
            }
        )
    if summary.get("routes_retargeted"):
        changes.append(
            {
                "path": "routes.retargeted",
                "before": [],
                "after": [f"{c['where']}: {c['id']}" for c in summary["routes_retargeted"]],
            }
        )
    if summary.get("manual_kept"):
        changes.append(
            {
                "path": "models.manual_kept",
                "before": [],
                "after": [f"{c['id']}: {'、'.join(c['keys'])}" for c in summary["manual_kept"]],
            }
        )
    if summary.get("image_changes"):
        changes.append(
            {
                "path": "image_gen.engines",
                "before": [],
                "after": [f"{c['engine']}: {c['model']}" for c in summary["image_changes"]],
            }
        )
    if not changes:
        changes.append({"path": "models.sync", "before": "", "after": "synced"})
    return changes


def preview(body: Dict[str, Any]) -> Dict[str, Any]:
    """Dry-run sync: return the diff without writing ``config.yaml`` or ``.env``."""
    from hermes_cli.config import load_env
    from .gateway_ctl import _read_raw, config_lock

    with _SYNC_LOCK, config_lock():
        cfg = _read_raw()
        env_map = load_env()
        _, summary, _ = plan_sync(cfg, env_map, body or {})
        return summary


def apply(body: Dict[str, Any]) -> Dict[str, Any]:
    """Execute sync: update ``.env`` for new keys, record history, write ``config.yaml``."""
    from hermes_cli import routing_admin
    from hermes_cli.config import (
        _write_user_config,
        get_config_path,
        load_env,
        require_readable_config_before_write,
        save_env_value,
    )
    from .gateway_ctl import _read_raw, config_lock

    source = str((body or {}).get("source") or "halowebui-sync").strip()[:40] or "halowebui-sync"
    with _SYNC_LOCK, config_lock():
        path = get_config_path()
        require_readable_config_before_write(path)
        cfg = _read_raw()
        env_map = load_env()
        next_cfg, summary, pending_env_writes = plan_sync(cfg, env_map, body or {})

        if not summary["has_changes"]:
            summary["applied"] = True
            return summary

        # Write new/rotated API keys to .env first (never logged).
        for var_name, secret_val in pending_env_writes.items():
            save_env_value(var_name, secret_val)

        changes = _history_changes(summary)
        entry_id = ""
        if next_cfg != cfg:
            if hasattr(routing_admin, "record_model_sync_history"):
                entry_id = routing_admin.record_model_sync_history(
                    path, cfg, next_cfg, changes, source=source
                )
            else:
                entry_id = routing_admin._write_history(path, {}, {}, changes, source)
            _write_user_config(path, next_cfg)
            os.chmod(path, 0o600)

        summary["applied"] = True
        if entry_id:
            summary["history_id"] = entry_id
        logger.info(
            "halowebui-teams: model-sync applied (+%d ~%d -%d protected=%d env=%d history=%s)",
            len(summary["added"]),
            len(summary["updated"]),
            len(summary["removed"]),
            len(summary["protected"]),
            len(pending_env_writes),
            entry_id or "-",
        )
        return summary
