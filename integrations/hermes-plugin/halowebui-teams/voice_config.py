"""Project Hermes' raw voice settings onto the fields the web administrator can edit."""

import hashlib
import importlib.util
import json
import os
import re
from urllib.parse import urlsplit, urlunsplit

from . import gateway_ctl
from .teams import TeamError


def refresh_env():
    try:
        from gateway.run import _reload_runtime_env_preserving_config_authority
    except ImportError:
        return
    _reload_runtime_env_preserving_config_authority()


def _digest(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False, default=str).encode()
    ).hexdigest()


def _revision(raw):
    return _digest([raw.get("stt"), raw.get("tts")])


# Public field names sometimes differ from the keys Hermes actually reads.
_FIELDS = {
    "stt": {
        "local": ("model",),
        "local_command": ("model",),
        "groq": ("model",),
        "openai": ("model", "base_url", "api_key"),
        "gemini": ("model", "base_url", "api_key"),
        "mistral": ("model",),
        "elevenlabs": ("model", "base_url"),
        "xai": ("base_url",),
        "deepinfra": ("model", "base_url"),
    },
    "tts": {
        "openai": ("model", "voice", "base_url", "api_key"),
        "gemini": ("model", "voice", "base_url", "api_key"),
        "edge": ("voice",),
        "kittentts": ("model", "voice"),
        "neutts": ("model",),
        "piper": ("voice",),
        "mistral": ("model", "voice", "base_url"),
        "minimax": ("model", "voice", "base_url"),
        "xai": ("voice", "base_url"),
        "elevenlabs": ("model", "voice", "base_url"),
        "deepinfra": ("model", "voice", "base_url"),
    },
}
_PACKAGES = {
    "local": "faster_whisper",
    "openai": "openai",
    "groq": "openai",
    "mistral": "mistralai",
    "edge": "edge_tts",
    "deepinfra": "openai",
    "neutts": "neutts",
    "kittentts": "kittentts",
    "piper": "piper",
}
_KEY_ENVS = {
    "openai": ("VOICE_TOOLS_OPENAI_KEY", "OPENAI_API_KEY"),
    "gemini": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
    "mistral": ("MISTRAL_API_KEY",),
    "groq": ("GROQ_API_KEY",),
    "xai": ("XAI_API_KEY",),
    "elevenlabs": ("ELEVENLABS_API_KEY",),
    "deepinfra": ("DEEPINFRA_API_KEY",),
    "minimax": ("MINIMAX_API_KEY", "MINIMAX_CN_API_KEY"),
}


def _field_key(provider, field):
    if provider == "elevenlabs" and field == "model":
        return "model_id"
    if provider in {"elevenlabs", "mistral", "minimax", "xai"} and field == "voice":
        return "voice_id"
    return field


def _key_source(section, provider, cfg):
    from hermes_cli.config import get_env_value

    key = cfg.get("api_key") if provider in {"gemini", "openai"} else None
    if key:
        ref = re.fullmatch(r"\$\{(?:env:)?([A-Za-z_]\w*)\}", str(key))
        if not ref:
            return "config"
        if get_env_value(ref[1]):
            return "env:" + ref[1]
    names = _KEY_ENVS.get(provider, ())
    if provider == "gemini":
        names = (section.upper() + "_GEMINI_API_KEY", *names)
    return next(("env:" + name for name in names if get_env_value(name)), "none")


def _public_url(url):
    try:
        parts = urlsplit(url)
        if parts.scheme in {"http", "https"} and parts.hostname:
            return urlunsplit(
                (parts.scheme, parts.netloc.rsplit("@", 1)[-1], parts.path, "", "")
            )
    except ValueError:
        pass
    return ""


def _provider_view(section, name, cfg, command):
    from hermes_cli.config import get_env_value

    fields = (
        (("model", "voice") if section == "tts" else ("model",))
        if command
        else _FIELDS[section].get(name, ())
    )
    item = {"kind": "command" if command else "builtin", "editable": list(fields)}
    for field in fields:
        if field != "api_key":
            value = str(cfg.get(_field_key(name, field)) or "")
            item[field] = _public_url(value) if field == "base_url" else value
    reason = ""
    if not command:
        package = (
            "elevenlabs"
            if (section, name) == ("tts", "elevenlabs")
            else _PACKAGES.get(name)
        )
        source = _key_source(section, name, cfg)
        item.update(api_key_configured=source != "none", api_key_source=source)
        needs_key = name in _KEY_ENVS
        if section == "stt" and name == "openai":
            from tools.transcription_cloud import _is_local_or_private_url

            needs_key = not _is_local_or_private_url(item["base_url"])
        if needs_key and source == "none":
            reason = "没有配置密钥"
        elif name == "local_command" and not get_env_value("HERMES_LOCAL_STT_COMMAND"):
            reason = "没有配置本地识别命令"
        elif package and not importlib.util.find_spec(package):
            reason = "没有安装所需依赖"
    if section == "tts" and name in {"mimo", "gemini"}:
        item["voice_options"] = (
            ["茉莉", "冰糖", "苏打", "白桦"] if name == "mimo" else ["Kore", "Puck"]
        )
    return dict(item, available=not reason, unavailable_reason=reason)


def _provider_section(section, name):
    return "local" if (section, name) == ("stt", "local_command") else name


def _section_view(section, raw):
    from tools.transcription_common import BUILTIN_STT_PROVIDERS
    from tools.tts_command_provider import (
        BUILTIN_TTS_PROVIDERS,
        _is_command_provider_config,
    )

    builtins = BUILTIN_STT_PROVIDERS if section == "stt" else BUILTIN_TTS_PROVIDERS
    providers = {
        name: _provider_view(
            section, name, raw.get(_provider_section(section, name)) or {}, False
        )
        for name in sorted(builtins)
    }
    # Hermes also accepts legacy top-level named command providers.
    for name, cfg in {**raw, **(raw.get("providers") or {})}.items():
        if (
            name not in providers
            and name not in {"providers", "none"}
            and _is_command_provider_config(cfg)
        ):
            providers[name] = _provider_view(section, name, cfg, True)
    fallback = raw.get("fallback_providers", raw.get("fallback_provider", [])) or []
    if isinstance(fallback, str):
        fallback = [name.strip() for name in fallback.split(",") if name.strip()]
    result = {
        "provider": raw.get("provider") or ("edge" if section == "tts" else ""),
        "fallback_providers": fallback,
        "providers": providers,
    }
    if section == "stt":
        from utils import is_truthy_value

        result.update(
            language=raw.get("language") or "",
            enabled=is_truthy_value(raw.get("enabled", True), default=True),
        )
    return result


def _view(raw):
    return {
        "revision": _revision(raw),
        **{key: _section_view(key, raw.get(key) or {}) for key in ("stt", "tts")},
    }


def get_config():
    with gateway_ctl.config_lock():
        refresh_env()
        return _view(gateway_ctl._read_raw())


def _check_fields(obj, allowed):
    if not isinstance(obj, dict) or not obj.keys() <= set(allowed):
        raise TeamError(400, "包含不支持的语音配置字段")


def _set_text(cfg, key, value):
    if (
        not isinstance(value, str)
        or len(value) > 2048
        or re.search(r"[\x00-\x1f]|\$\{", value)
    ):
        raise TeamError(400, "语音配置字段值无效")
    value = value.strip()
    if key == "base_url" and value and not _public_url(value):
        raise TeamError(400, "引擎地址必须是 HTTP 或 HTTPS 网址")
    if value:
        cfg[key] = value
    else:
        cfg.pop(key, None)


def _patch_section(section, cfg, patch, secrets):
    from hermes_cli.config import get_env_value

    view = _section_view(section, cfg)["providers"]
    _check_fields(
        patch,
        {"provider", "fallback_providers", "providers"}
        | ({"enabled", "language"} if section == "stt" else set()),
    )
    providers = patch.get("providers", {})
    _check_fields(providers, view)
    for name, changes in providers.items():
        _check_fields(changes, view[name]["editable"])
        group = (
            cfg["providers"]
            if view[name]["kind"] == "command" and name in (cfg.get("providers") or {})
            else cfg
        )
        options = group.setdefault(_provider_section(section, name), {})
        for field, value in changes.items():
            if field != "api_key":
                _set_text(options, _field_key(name, field), value)
            elif not isinstance(value, str) or re.search(r"[\x00-\x1f]", value):
                raise TeamError(400, "密钥格式无效")
            elif value.strip():
                env = f"{section}_{name}_API_KEY".upper()
                secrets[env] = value.strip()
                options["api_key"] = "${env:" + env + "}"
        if (section, name) == ("stt", "openai") and not options.get("api_key"):
            for env in _KEY_ENVS["openai"]:
                if get_env_value(env):
                    options["api_key"] = "${env:" + env + "}"
                    break
    if "enabled" in patch:
        if not isinstance(patch["enabled"], bool):
            raise TeamError(400, "识别开关必须是布尔值")
        cfg["enabled"] = patch["enabled"]
    if "language" in patch:
        _set_text(cfg, "language", patch["language"])

    if providers:
        view = _section_view(section, cfg)["providers"]

    def check_provider(name):
        if not isinstance(name, str) or name not in view:
            raise TeamError(400, "语音引擎不存在")
        if (
            not view[name]["available"]
            and f"{section}_{name}_API_KEY".upper() not in secrets
        ):
            raise TeamError(400, "选择的语音引擎不可用")

    if "provider" in patch:
        name = patch["provider"]
        if not (section == "stt" and name == ""):
            check_provider(name)
        _set_text(cfg, "provider", name)
    if "fallback_providers" in patch:
        names = patch["fallback_providers"]
        if not isinstance(names, list):
            raise TeamError(400, "备用引擎必须是列表")
        for name in names:
            check_provider(name)
        cfg["fallback_providers"] = list(dict.fromkeys(names))


def put_config(body):
    from hermes_cli.config import load_env, remove_env_value, save_env_value

    with gateway_ctl.config_lock():
        refresh_env()
        raw = gateway_ctl._read_raw()
        _check_fields(body, {"revision", "stt", "tts"})
        revision = _revision(raw)
        if "revision" in body and body["revision"] != revision:
            raise TeamError(409, "Hermes 的语音配置已改变，请重新加载后再保存")
        secrets = {}
        for section in ("stt", "tts"):
            if section in body:
                _patch_section(
                    section, raw.setdefault(section, {}), body[section], secrets
                )
        previous = load_env() if secrets else {}
        environ = {k: os.environ.get(k) for k in secrets}
        try:
            for name, value in secrets.items():
                save_env_value(name, value)
                if load_env().get(name) != value:
                    raise ValueError("readback")
            if _revision(raw) != revision:
                gateway_ctl._write_raw(raw)
        except Exception:
            for name in secrets:
                if load_env().get(name) != previous.get(name):
                    if name in previous:
                        save_env_value(name, previous[name])
                    else:
                        remove_env_value(name)
                if environ[name] is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = environ[name]
            raise TeamError(
                400, "保存语音配置失败，请检查 Hermes 配置和密钥是否可写"
            ) from None
        return _view(raw)
