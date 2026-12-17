"""HaloWebUI → Hermes one-way model & UA sync (model_sync.py)."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
import yaml

import halowebui_teams.model_sync as model_sync


BASE_CONFIG = {
    "model": {
        "default": "gpt-6.2-sol",
        "provider": "openai-codex",
        "default_headers": {
            "User-Agent": "codex_vscode/0.142.5 (Windows 10.0.26100; x86_64)",
        },
        "reasoning_effort": "high",
        "context_length": 500000,
    },
    "custom_providers": [
        {
            "api_mode": "codex_responses",
            "base_url": "http://127.0.0.1:8081/v1",
            "discover_models": False,
            "key_env": "OPENAI_API_KEY",
            "model": "gpt-chat",
            "models": {
                "gpt-chat": {
                    "context_length": 256000,
                    "stale_timeout_seconds": 300,
                    "supports_vision": True,
                }
            },
            "name": "gpt-chat",
        },
        {
            "api_mode": "chat_completions",
            "base_url": "http://127.0.0.1:8081/v1",
            "discover_models": False,
            "key_env": "OPENAI_API_KEY",
            "model": "deepseek-chat",
            "models": ["deepseek-chat"],
            "name": "deepseek-chat",
        },
        {
            "api_mode": "chat_completions",
            "base_url": "http://127.0.0.1:8081/v1beta",
            "discover_models": False,
            "extra_headers": {"User-Agent": "AntigravityCLI-tui/1.1.7"},
            "key_env": "OPENAI_API_KEY",
            "model": "gemini-chat",
            "models": ["gemini-chat"],
            "name": "gemini-chat",
        },
        {
            "api_mode": "anthropic_messages",
            "base_url": "http://127.0.0.1:8081/v1",
            "discover_models": False,
            "extra_headers": {"User-Agent": "claude-cli/2.1.198 (external, cli)"},
            "key_env": "OPENAI_API_KEY",
            "model": "claude-chat",
            "models": {"claude-chat": {"context_length": 1000000}},
            "name": "claude-chat",
        },
        {
            "api_mode": "chat_completions",
            "base_url": "http://127.0.0.1:3425/v1beta",
            "discover_models": False,
            "key_env": "STT_GEMINI_API_KEY",
            "model": "gemini-3.5-flash-lite",
            "models": ["gemini-3.5-flash-lite"],
            "name": "gemini-media",
        },
        {
            "api_mode": "chat_completions",
            "base_url": "http://127.0.0.1:9999/v1",
            "discover_models": False,
            "key_env": "LOCAL_KEY",
            "model": "local-unmanaged",
            "models": ["local-unmanaged"],
            "name": "local-unmanaged",
        },
    ],
    "providers": {
        "custom": {
            "models": {
                "gpt-chat": {
                    "context_length": 256000,
                    "stale_timeout_seconds": 300,
                    "supports_vision": True,
                }
            }
        }
    },
    "fallback_providers": [
        {"provider": "custom", "model": "gpt-chat", "base_url": "http://127.0.0.1:8081/v1", "api_mode": "codex_responses"},
        {"provider": "custom", "model": "gemini-chat", "base_url": "http://127.0.0.1:8081/v1beta", "api_mode": "chat_completions"},
        {"provider": "custom", "model": "deepseek-chat", "base_url": "http://127.0.0.1:8081/v1", "api_mode": "chat_completions"},
    ],
    "delegation": {
        "model": "deepseek-chat",
        "provider": "custom:deepseek-chat",
        "fallback_providers": [
            {"provider": "custom", "model": "gemini-chat", "base_url": "http://127.0.0.1:8081/v1beta", "api_mode": "chat_completions"},
        ],
    },
    "auxiliary": {
        "approval": {"provider": "custom:claude-chat", "model": "claude-chat"},
        "video": {
            "provider": "custom:gemini-media",
            "model": "gemini-3.5-flash-lite",
            "fallback_chain": [{"provider": "custom:gemini-chat", "model": "gemini-chat"}],
        },
    },
    "media_understanding": {"provider": "main", "timeout": 300},
    "model_aliases": {
        "claude-chat": {"base_url": "http://127.0.0.1:8081/v1", "model": "claude-chat", "provider": "custom:claude-chat"},
        "deepseek-chat": {"base_url": "http://127.0.0.1:8081/v1", "model": "deepseek-chat", "provider": "custom:deepseek-chat"},
        "gemini-chat": {"base_url": "http://127.0.0.1:8081/v1beta", "model": "gemini-chat", "provider": "custom:gemini-chat"},
        "gpt-chat": {"base_url": "http://127.0.0.1:8081/v1", "model": "gpt-chat", "provider": "custom:gpt-chat"},
        "hand-alias": {"base_url": "http://127.0.0.1:9999/v1", "model": "local-unmanaged", "provider": "custom:local-unmanaged"},
    },
    "halowebui_user_agent": {
        "codex_tui_emulation": True,
        "database_path": "/var/lib/docker/volumes/open-webui/_data/webui.db",
        "enabled": True,
        "default_user_agent": "gpt",
        "model_map": {"claude-chat": "claude", "gemini-chat": "gemini", "gpt-chat": "gpt"},
    },
    "halowebui_models": {
        "bindings": {"gemini:17d19850:gemini-3.5-flash-lite": "gemini-media"},
        "overrides": {
            "gpt-chat": {
                "context_length": 256000,
                "stale_timeout_seconds": 300,
                "supports_vision": True,
            },
            "claude-chat": {"context_length": 1000000},
        },
        "managed": {
            "gpt-chat": {"source_key": "openai:13c104eb:gpt-chat", "provider": "openai", "connection_id": "13c104eb", "connection_name": "cch", "model": "gpt-chat"},
            "deepseek-chat": {"source_key": "openai:c153e2d2:deepseek-chat", "provider": "openai", "connection_id": "c153e2d2", "connection_name": "cch", "model": "deepseek-chat"},
            "gemini-chat": {"source_key": "gemini:09b78e68:gemini-chat", "provider": "gemini", "connection_id": "09b78e68", "connection_name": "cch", "model": "gemini-chat"},
            "claude-chat": {"source_key": "anthropic:f1c11c94:claude-chat", "provider": "anthropic", "connection_id": "f1c11c94", "connection_name": "cch", "model": "claude-chat"},
            "gemini-media": {"source_key": "gemini:17d19850:gemini-3.5-flash-lite", "provider": "gemini", "connection_id": "17d19850", "connection_name": "cpa", "model": "gemini-3.5-flash-lite"},
        },
    },
}

LIVE_UAS = {
    "claude": "claude-cli/2.1.340 (external, cli)",
    "gpt": "codex-cli/0.174.0 (linux; x64; terminal)",
    "gemini": "AntigravityCLI-tui/1.5.26/gemini-3.6-flash (linux; x64; terminal)",
}


def _full_payload():
    return {
        "models": [
            {"provider": "openai", "connection_id": "13c104eb", "connection_name": "cch", "base_url": "http://host.docker.internal:8081/v1", "api_key": "sk-cch-secret", "model_id": "gpt-chat", "use_responses_api": True},
            {"provider": "openai", "connection_id": "c153e2d2", "connection_name": "cch", "base_url": "http://host.docker.internal:8081/v1", "api_key": "sk-cch-secret", "model_id": "deepseek-chat", "use_responses_api": False},
            {"provider": "openai", "connection_id": "c153e2d2", "connection_name": "cch", "base_url": "http://host.docker.internal:8081/v1", "api_key": "sk-cch-secret", "model_id": "grok-chat", "use_responses_api": False},
            {"provider": "openai", "connection_id": "c153e2d2", "connection_name": "cch", "base_url": "http://host.docker.internal:8081/v1", "api_key": "sk-cch-secret", "model_id": "glm-chat", "use_responses_api": False},
            {"provider": "openai", "connection_id": "c153e2d2", "connection_name": "cch", "base_url": "http://host.docker.internal:8081/v1", "api_key": "sk-cch-secret", "model_id": "kimi-chat", "use_responses_api": False},
            {"provider": "gemini", "connection_id": "09b78e68", "connection_name": "cch", "base_url": "http://host.docker.internal:8081/v1beta", "api_key": "sk-cch-secret", "model_id": "gemini-chat"},
            {"provider": "gemini", "connection_id": "17d19850", "connection_name": "cpa", "base_url": "https://host.acedylan.us:3002/v1beta", "api_key": "sk-cpa-secret", "model_id": "gemini-3.5-flash-lite"},
            {"provider": "anthropic", "connection_id": "f1c11c94", "connection_name": "cch", "base_url": "http://host.docker.internal:8081/v1", "api_key": "sk-cch-secret", "model_id": "claude-chat"},
        ],
        "user_agents": dict(LIVE_UAS),
        "source": "halowebui-sync",
    }


@pytest.fixture
def hermes_home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    from hermes_cli import config as hcfg

    hcfg.invalidate_env_cache()
    (tmp_path / "config.yaml").write_text(yaml.safe_dump(BASE_CONFIG, sort_keys=False), encoding="utf-8")
    (tmp_path / ".env").write_text(
        "OPENAI_API_KEY=sk-cch-secret\n"
        "HINDSIGHT_LLM_API_KEY=sk-cch-secret\n"
        "TTS_GEMINI_API_KEY=sk-cpa-secret\n"
        "STT_GEMINI_API_KEY=sk-cpa-secret\n"
        "LOCAL_KEY=sk-local\n",
        encoding="utf-8",
    )
    yield tmp_path
    hcfg.invalidate_env_cache()


def _read_cfg(home: Path) -> dict:
    return yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8"))


def test_url_and_api_mode_normalization():
    assert model_sync.normalize_hermes_base_url("http://host.docker.internal:8081/v1", "openai") == "http://127.0.0.1:8081/v1"
    assert model_sync.normalize_hermes_base_url("https://host.acedylan.us:3002/v1beta", "gemini") == "http://127.0.0.1:3425/v1beta"
    assert model_sync.normalize_hermes_base_url("http://host.docker.internal:8081/v1", "gemini") == "http://127.0.0.1:8081/v1beta"
    assert model_sync.resolve_api_mode("openai", True) == "codex_responses"
    assert model_sync.resolve_api_mode("openai", False) == "chat_completions"
    assert model_sync.resolve_api_mode("anthropic", False) == "anthropic_messages"
    assert model_sync.resolve_api_mode("gemini", False) == "chat_completions"


def test_preview_is_read_only_and_never_leaks_secrets(hermes_home):
    before_cfg = (hermes_home / "config.yaml").read_bytes()
    before_env = (hermes_home / ".env").read_bytes()

    payload = _full_payload()
    payload["models"].append(
        {
            "provider": "openai",
            "connection_id": "ab12cd34",
            "connection_name": "fresh",
            "base_url": "https://api.example.com/v1",
            "api_key": "sk-brand-new-secret-value",
            "model_id": "new-chat",
            "use_responses_api": False,
        }
    )
    out = model_sync.preview(payload)
    dumped = json.dumps(out, ensure_ascii=False)
    assert "sk-cch-secret" not in dumped
    assert "sk-cpa-secret" not in dumped
    assert "sk-brand-new-secret-value" not in dumped
    assert out["applied"] is False and out["has_changes"] is True
    assert [m["id"] for m in out["added"]] == ["grok-chat", "glm-chat", "kimi-chat", "new-chat"]
    assert out["env_writes"] == [{"var": "HALO_MODEL_KEY_AB12CD34", "action": "create"}]
    assert (hermes_home / "config.yaml").read_bytes() == before_cfg
    assert (hermes_home / ".env").read_bytes() == before_env


def test_apply_syncs_models_overlays_aliases_ua_and_records_history(hermes_home):
    out = model_sync.apply(_full_payload())
    assert out["applied"] is True and out["has_changes"] is True
    assert [m["id"] for m in out["added"]] == ["grok-chat", "glm-chat", "kimi-chat"]
    assert out["removed"] == [] and out["protected"] == []
    assert out.get("history_id")

    cfg = _read_cfg(hermes_home)
    by_name = {e["name"]: e for e in cfg["custom_providers"]}
    assert set(by_name) == {
        "gpt-chat", "deepseek-chat", "gemini-chat", "claude-chat", "gemini-media",
        "grok-chat", "glm-chat", "kimi-chat", "local-unmanaged",
    }
    # Overlays & bindings preserved
    assert by_name["gpt-chat"]["models"]["gpt-chat"] == {
        "context_length": 256000, "stale_timeout_seconds": 300, "supports_vision": True,
    }
    assert by_name["gpt-chat"]["api_mode"] == "codex_responses"
    assert by_name["gpt-chat"]["extra_headers"] == {"User-Agent": LIVE_UAS["gpt"]}
    assert by_name["claude-chat"]["models"]["claude-chat"] == {"context_length": 1000000}
    assert by_name["claude-chat"]["extra_headers"] == {"User-Agent": LIVE_UAS["claude"]}
    assert by_name["gemini-chat"]["extra_headers"] == {"User-Agent": LIVE_UAS["gemini"]}
    assert by_name["gemini-media"]["model"] == "gemini-3.5-flash-lite"
    assert by_name["gemini-media"]["base_url"] == "http://127.0.0.1:3425/v1beta"
    assert by_name["gemini-media"]["key_env"] == "STT_GEMINI_API_KEY"
    assert by_name["gemini-media"]["extra_headers"] == {"User-Agent": LIVE_UAS["gemini"]}
    # Non-claude/gpt/gemini models have no User-Agent extra_headers
    for name in ("deepseek-chat", "grok-chat", "glm-chat", "kimi-chat"):
        assert "extra_headers" not in by_name[name]
        assert by_name[name]["key_env"] == "OPENAI_API_KEY"
    # Unmanaged custom provider & alias untouched
    assert by_name["local-unmanaged"]["base_url"] == "http://127.0.0.1:9999/v1"
    assert cfg["model_aliases"]["hand-alias"]["provider"] == "custom:local-unmanaged"
    for name in ("grok-chat", "glm-chat", "kimi-chat", "gemini-media"):
        assert cfg["model_aliases"][name]["provider"] == f"custom:{name}"
    # Codex OAuth main model and model.default_headers untouched
    assert cfg["model"] == BASE_CONFIG["model"]
    # halowebui_user_agent.model_map covers all claude/gpt/gemini models including gemini-media
    assert cfg["halowebui_user_agent"]["model_map"] == {
        "claude-chat": "claude",
        "gemini-3.5-flash-lite": "gemini",
        "gemini-chat": "gemini",
        "gemini-media": "gemini",
        "gpt-chat": "gpt",
    }
    assert cfg["halowebui_user_agent"]["default_user_agent"] == "gpt"
    assert oct(os.stat(hermes_home / "config.yaml").st_mode & 0o777) == "0o600"

    # Second apply with same payload is idempotent no-op.
    second = model_sync.apply(_full_payload())
    assert second["has_changes"] is False and second["applied"] is True
    assert "history_id" not in second

    # Rollback via routing_admin restores pre-sync custom_providers & model_map.
    from hermes_cli import routing_admin as ra

    rolled = ra.rollback(out["history_id"], None)
    assert "grok-chat" not in {m["id"] for m in rolled["models"]}
    assert _read_cfg(hermes_home)["model_aliases"].get("grok-chat") is None


def test_deletion_protection_keeps_referenced_and_removes_unused(hermes_home):
    model_sync.apply(_full_payload())
    # Remove both deepseek-chat (referenced by fallback/delegation) and kimi-chat (unused).
    reduced = _full_payload()
    reduced["models"] = [m for m in reduced["models"] if m["model_id"] not in ("deepseek-chat", "kimi-chat")]
    out = model_sync.apply(reduced)
    assert [m["id"] for m in out["removed"]] == ["kimi-chat"]
    assert len(out["protected"]) == 1
    assert out["protected"][0]["id"] == "deepseek-chat"
    assert "先在「Hermes 模型」页换掉 deepseek-chat" in out["protected"][0]["reason"]
    assert "主模型兜底链" in out["protected"][0]["references"]
    assert "子代理" in out["protected"][0]["references"]

    cfg = _read_cfg(hermes_home)
    names = {e["name"] for e in cfg["custom_providers"]}
    assert "deepseek-chat" in names
    assert "kimi-chat" not in names
    assert "kimi-chat" not in cfg["model_aliases"]
    assert "deepseek-chat" in cfg["model_aliases"]


def test_cross_connection_collision_and_new_key_written_to_env(hermes_home):
    payload = _full_payload()
    payload["models"].append(
        {
            "provider": "openai",
            "connection_id": "99aa11bb",
            "connection_name": "backup",
            "base_url": "https://backup.example.com/v1",
            "api_key": "sk-backup-unique",
            "model_id": "deepseek-chat",
            "use_responses_api": False,
        }
    )
    out = model_sync.apply(payload)
    added_by_id = {m["id"]: m for m in out["added"]}
    assert "deepseek-chat@backup" in added_by_id
    assert added_by_id["deepseek-chat@backup"]["key_env"] == "HALO_MODEL_KEY_99AA11BB"
    assert os.environ.get("HALO_MODEL_KEY_99AA11BB") == "sk-backup-unique"
    assert "HALO_MODEL_KEY_99AA11BB" in (hermes_home / ".env").read_text(encoding="utf-8")
    assert "sk-backup-unique" not in (hermes_home / "config.yaml").read_text(encoding="utf-8")


IMAGE_GEN = {
    "model": "gpt-image-2-auto",
    "default_engine": "gpt-image",
    "openai": {"api_key": "${OPENAI_API_KEY}", "api_model": "gpt-image", "base_url": "http://127.0.0.1:8081/v1"},
    "google": {"api_key": "${TTS_GEMINI_API_KEY}", "base_url": "http://127.0.0.1:3425/v1beta", "model": "gemini-nano-banana-3"},
}

CCH_IMAGE = {"provider": "openai", "connection_id": "c153e2d2", "connection_name": "cch", "base_url": "http://host.docker.internal:8081/v1", "api_key": "sk-cch-secret", "model_id": "gpt-image"}
CPA_IMAGE = {"provider": "gemini", "connection_id": "17d19850", "connection_name": "cpa", "base_url": "https://host.acedylan.us:3002/v1beta", "api_key": "sk-cpa-secret", "model_id": "gemini-nano-banana-3"}


def _with_image_gen(home: Path) -> None:
    cfg = _read_cfg(home)
    cfg["image_gen"] = json.loads(json.dumps(IMAGE_GEN))
    (home / "config.yaml").write_text(yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")


def test_image_models_matching_the_engines_change_nothing(hermes_home):
    _with_image_gen(hermes_home)
    model_sync.apply(_full_payload())  # settle the chat models first
    payload = _full_payload()
    payload["image_models"] = [dict(CCH_IMAGE), dict(CPA_IMAGE)]
    out = model_sync.preview(payload)
    assert out["image_changes"] == [] and out["has_changes"] is False
    assert out["added"] == []  # image models never become chat models


def test_image_engines_follow_halowebui_connection_model_and_key(hermes_home):
    _with_image_gen(hermes_home)
    payload = _full_payload()
    payload["image_models"] = [
        dict(CCH_IMAGE),
        dict(CPA_IMAGE),
        # a second Gemini image model on a new connection, chosen as 默认生图模型
        {"provider": "gemini", "connection_id": "ab12cd34", "connection_name": "studio", "base_url": "https://img.example.com/v1beta", "api_key": "sk-studio-secret", "model_id": "gemini-new-image", "default": True},
    ]
    out = model_sync.apply(payload)
    assert "sk-studio-secret" not in json.dumps(out, ensure_ascii=False)
    assert out["image_changes"] == [
        {"engine": "google", "model": "gemini-new-image", "connection_name": "studio", "changes": ["地址", "模型", "密钥"]}
    ]
    cfg = _read_cfg(hermes_home)
    google = cfg["image_gen"]["google"]
    assert google == {"api_key": "${HALO_MODEL_KEY_AB12CD34}", "base_url": "https://img.example.com/v1beta", "model": "gemini-new-image"}
    assert cfg["image_gen"]["openai"] == IMAGE_GEN["openai"]
    assert cfg["image_gen"]["default_engine"] == "gpt-image" and cfg["image_gen"]["model"] == "gpt-image-2-auto"
    assert "HALO_MODEL_KEY_AB12CD34=sk-studio-secret" in (hermes_home / ".env").read_text(encoding="utf-8")


def test_image_engines_untouched_without_image_models_or_section(hermes_home):
    out = model_sync.preview({**_full_payload(), "image_models": [dict(CPA_IMAGE)]})
    assert out["image_changes"] == []  # no image_gen section: never created
    _with_image_gen(hermes_home)
    model_sync.apply(_full_payload())
    cfg = _read_cfg(hermes_home)
    assert cfg["image_gen"] == IMAGE_GEN  # removed from HaloWebUI: Hermes keeps its engines


def _moved_payload(url="http://host.docker.internal:9091/v1", key="sk-cch-secret", responses=True):
    payload = _full_payload()
    for m in payload["models"]:
        if m["connection_name"] == "cch":
            m["base_url"] = url + ("beta" if m["provider"] == "gemini" else "")
            m["api_key"] = key
            if m["model_id"] == "gpt-chat":
                m["use_responses_api"] = responses
    return payload


def test_inline_fallback_copies_follow_a_moved_connection(hermes_home):
    model_sync.apply(_full_payload())
    out = model_sync.apply(_moved_payload(responses=False))
    cfg = _read_cfg(hermes_home)
    for entry in cfg["fallback_providers"] + cfg["delegation"]["fallback_providers"]:
        assert entry["base_url"].startswith("http://127.0.0.1:9091/"), entry
        assert "key_env" not in entry  # still OPENAI_API_KEY, the default for inline copies
    gpt = next(e for e in cfg["fallback_providers"] if e["model"] == "gpt-chat")
    assert gpt["api_mode"] == "chat_completions"
    # named references follow by name and are left alone
    assert cfg["delegation"]["provider"] == "custom:deepseek-chat"
    assert cfg["auxiliary"]["video"]["fallback_chain"] == [{"provider": "custom:gemini-chat", "model": "gemini-chat"}]
    where = {(c["where"], c["id"]) for c in out["routes_retargeted"]}
    assert ("主模型兜底链", "gpt-chat") in where and ("子代理兜底链", "gemini-chat") in where
    assert next(c for c in out["routes_retargeted"] if c["id"] == "gpt-chat")["changes"] == ["接口地址", "接口协议"]
    # a referenced model removed later is still recognised at its new address
    reduced = _moved_payload(responses=False)
    reduced["models"] = [m for m in reduced["models"] if m["model_id"] != "gpt-chat"]
    assert [p["id"] for p in model_sync.preview(reduced)["protected"]] == ["gpt-chat"]


def test_inline_fallback_copies_follow_a_rotated_key(hermes_home):
    model_sync.apply(_full_payload())
    out = model_sync.apply(_moved_payload(url="http://host.docker.internal:8081/v1", key="sk-rotated"))
    cfg = _read_cfg(hermes_home)
    by_name = {e["name"]: e for e in cfg["custom_providers"]}
    assert by_name["gpt-chat"]["key_env"] == "HALO_MODEL_KEY_13C104EB"
    assert by_name["deepseek-chat"]["key_env"] == "HALO_MODEL_KEY_13C104EB"  # same secret, one variable
    for entry in cfg["fallback_providers"] + cfg["delegation"]["fallback_providers"]:
        assert entry["key_env"] == "HALO_MODEL_KEY_13C104EB", entry
        assert entry["base_url"].startswith("http://127.0.0.1:8081/")
    assert all(c["changes"] == ["密钥变量"] for c in out["routes_retargeted"])
    assert "sk-rotated" not in (hermes_home / "config.yaml").read_text(encoding="utf-8")


def test_hand_edits_to_managed_entries_are_kept(hermes_home):
    model_sync.apply(_full_payload())  # first sync records what it wrote
    cfg = _read_cfg(hermes_home)
    by_name = {e["name"]: e for e in cfg["custom_providers"]}
    by_name["gpt-chat"]["models"]["gpt-chat"]["context_length"] = 400000
    by_name["deepseek-chat"]["models"] = {"deepseek-chat": {"max_tokens": 8192}}
    by_name["deepseek-chat"]["rate_limit_delay"] = 2
    by_name["claude-chat"]["models"] = ["claude-chat"]  # context_length removed by hand
    (hermes_home / "config.yaml").write_text(yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")

    out = model_sync.apply(_full_payload())
    kept = {c["id"]: c["keys"] for c in out["manual_kept"]}
    assert kept == {
        "gpt-chat": ["context_length"],
        "deepseek-chat": ["max_tokens", "rate_limit_delay"],
        "claude-chat": ["context_length"],
    }
    assert out["updated"] == []  # nothing in custom_providers is overwritten
    cfg = _read_cfg(hermes_home)
    by_name = {e["name"]: e for e in cfg["custom_providers"]}
    assert by_name["gpt-chat"]["models"]["gpt-chat"]["context_length"] == 400000
    assert by_name["deepseek-chat"]["models"] == {"deepseek-chat": {"max_tokens": 8192}}
    assert by_name["deepseek-chat"]["rate_limit_delay"] == 2
    assert by_name["claude-chat"]["models"] == ["claude-chat"]
    overrides = cfg["halowebui_models"]["overrides"]
    assert overrides["gpt-chat"]["context_length"] == 400000
    assert overrides["deepseek-chat"] == {"max_tokens": 8192, "rate_limit_delay": 2}
    assert "claude-chat" not in overrides
    assert model_sync.apply(_full_payload())["has_changes"] is False


def test_halowebui_side_changes_are_not_taken_for_hand_edits(hermes_home):
    payload = _full_payload()
    model_sync.apply(payload)
    payload["models"][1]["context_length"] = 64000  # deepseek-chat, set in HaloWebUI
    out = model_sync.apply(payload)
    assert out["manual_kept"] == []
    assert [u["id"] for u in out["updated"]] == ["deepseek-chat"]
    payload["models"][1]["context_length"] = 128000
    out = model_sync.apply(payload)
    assert out["manual_kept"] == []
    cfg = _read_cfg(hermes_home)
    assert "deepseek-chat" not in cfg["halowebui_models"]["overrides"]
    by_name = {e["name"]: e for e in cfg["custom_providers"]}
    assert by_name["deepseek-chat"]["models"] == {"deepseek-chat": {"context_length": 128000}}


def test_gpt_image_engine_only_takes_openai_image_models(hermes_home):
    _with_image_gen(hermes_home)
    model_sync.apply(_full_payload())
    flux = {**CCH_IMAGE, "model_id": "flux-pro-image", "default": True}
    payload = {**_full_payload(), "image_models": [flux, dict(CCH_IMAGE), dict(CPA_IMAGE)]}
    assert model_sync.preview(payload)["image_changes"] == []
    only_flux = {**_full_payload(), "image_models": [flux]}
    assert model_sync.preview(only_flux)["image_changes"] == []


def test_legacy_docker_bridge_urls_migrate_to_loopback(hermes_home):
    # Pre-existing configs written with 172.17.0.1 migrate cleanly to 127.0.0.1
    # across custom_providers, inline fallback slots, model_aliases and image_gen.
    cfg = _read_cfg(hermes_home)
    cfg["image_gen"] = {
        "model": "gpt-image-2-auto",
        "default_engine": "gpt-image",
        "openai": {"api_key": "${OPENAI_API_KEY}", "api_model": "gpt-image", "base_url": "http://172.17.0.1:8081/v1"},
        "google": {"api_key": "${OPENAI_API_KEY}", "base_url": "http://172.17.0.1:8081/v1beta", "model": "gemini-image"},
    }
    for entry in cfg["custom_providers"]:
        if "127.0.0.1:8081" in entry["base_url"]:
            entry["base_url"] = entry["base_url"].replace("127.0.0.1:8081", "172.17.0.1:8081")
    for entry in cfg["fallback_providers"] + cfg["delegation"]["fallback_providers"]:
        entry["base_url"] = entry["base_url"].replace("127.0.0.1:8081", "172.17.0.1:8081")
    for alias in cfg["model_aliases"].values():
        alias["base_url"] = alias["base_url"].replace("127.0.0.1:8081", "172.17.0.1:8081")
    (hermes_home / "config.yaml").write_text(yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")

    cch_gemini_image = {
        "provider": "gemini",
        "connection_id": "09b78e68",
        "connection_name": "cch",
        "base_url": "http://host.docker.internal:8081/v1beta",
        "api_key": "sk-cch-secret",
        "model_id": "gemini-image",
    }
    payload = {**_full_payload(), "image_models": [dict(CCH_IMAGE), cch_gemini_image]}
    out = model_sync.apply(payload)
    assert out["applied"] is True and out["has_changes"] is True
    assert {c["engine"] for c in out["image_changes"]} == {"gpt-image", "google"}
    assert all(c["changes"] == ["地址"] for c in out["image_changes"])
    assert any(c["where"] == "主模型兜底链" and c["changes"] == ["接口地址"] for c in out["routes_retargeted"])

    migrated = _read_cfg(hermes_home)
    dumped = yaml.safe_dump(migrated, sort_keys=False)
    assert "172.17.0.1" not in dumped
    assert migrated["image_gen"]["openai"]["base_url"] == "http://127.0.0.1:8081/v1"
    assert migrated["image_gen"]["google"]["base_url"] == "http://127.0.0.1:8081/v1beta"
    for entry in migrated["fallback_providers"] + migrated["delegation"]["fallback_providers"]:
        assert entry["base_url"].startswith("http://127.0.0.1:8081/")
    assert model_sync.apply(payload)["has_changes"] is False
