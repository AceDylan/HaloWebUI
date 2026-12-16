"""HaloWebUI → Hermes model & User-Agent sync (utils/hermes_model_sync.py + routers)."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from open_webui.utils import hermes_model_sync as hms
from open_webui.utils import hermes_routing
from open_webui.utils.hermes_sessions import _MODEL_OPTIONS_CACHE, HermesSessionsError


class _StateBox:
    def __init__(self, initial=None):
        self.value = initial if initial is not None else {}
        self.saves = 0

    def save(self):
        self.saves += 1


def _admin_user(connections: dict):
    return SimpleNamespace(
        id="admin-1",
        role="admin",
        name="Admin",
        settings=SimpleNamespace(ui={"connections": connections}),
    )


def _sample_connections() -> dict:
    return {
        "openai": {
            "OPENAI_API_BASE_URLS": [
                "http://host.docker.internal:8081/v1",
                "http://host.docker.internal:8081/v1",
                "http://host.docker.internal:8642/v1",
                "http://disabled.local/v1",
            ],
            "OPENAI_API_KEYS": ["sk-cch", "sk-cch", "sk-hermes", "sk-off"],
            "OPENAI_API_CONFIGS": {
                "0": {
                    "enable": True,
                    "prefix_id": "13c104eb",
                    "name": "cch",
                    "model_ids": ["gpt-chat"],
                    "use_responses_api": True,
                    "responses_api_exclude_patterns": ["gemini"],
                    "api_key_pool": {"keys": [{"key": "sk-cch-pool", "enabled": True}]},
                },
                "1": {
                    "enable": True,
                    "prefix_id": "c153e2d2",
                    "name": "cch",
                    "model_ids": [
                        "deepseek-chat",
                        "gpt-image",
                        "grok-chat",
                        "glm-chat",
                        "kimi-chat",
                        "disabled-model",
                    ],
                },
                "2": {
                    "enable": True,
                    "prefix_id": "ee5e02db",
                    "name": "hermes",
                    "model_ids": ["hermes-agent"],
                },
                "3": {
                    "enable": False,
                    "prefix_id": "deadbeef",
                    "name": "off",
                    "model_ids": ["should-not-sync"],
                },
            },
        },
        "gemini": {
            "GEMINI_API_BASE_URLS": [
                "http://host.docker.internal:8081/v1beta",
                "https://host.acedylan.us:3002/v1beta",
            ],
            "GEMINI_API_KEYS": ["sk-cch", "sk-cpa"],
            "GEMINI_API_CONFIGS": {
                "0": {"enable": True, "prefix_id": "09b78e68", "name": "cch", "model_ids": ["gemini-chat"]},
                "1": {
                    "enable": True,
                    "prefix_id": "17d19850",
                    "name": "cpa",
                    "model_ids": ["gemini-nano-banana-3", "gemini-3.5-flash-lite"],
                },
            },
        },
        "anthropic": {
            "ANTHROPIC_API_BASE_URLS": ["http://host.docker.internal:8081/v1"],
            "ANTHROPIC_API_KEYS": ["sk-cch"],
            "ANTHROPIC_API_CONFIGS": {
                "0": {"enable": True, "prefix_id": "f1c11c94", "name": "cch", "model_ids": ["claude-chat"]},
            },
        },
        "ollama": {
            "OLLAMA_BASE_URLS": ["http://host.docker.internal:11434"],
            "OLLAMA_API_CONFIGS": {"0": {"enable": True, "prefix_id": "ol11", "model_ids": ["llama3"]}},
        },
    }


def _fake_request():
    return SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                config=SimpleNamespace(
                    USER_AGENT_CLAUDE="claude-cli/2.1.340 (external, cli)",
                    USER_AGENT_GPT="codex-cli/0.174.0 (linux; x64; terminal)",
                    USER_AGENT_GEMINI="AntigravityCLI-tui/1.5.26/gemini-3.6-flash (linux; x64; terminal)",
                )
            )
        )
    )


@pytest.fixture
def sync_state_box(monkeypatch):
    import open_webui.config as cfg_mod

    box = _StateBox({})
    monkeypatch.setattr(cfg_mod, "HERMES_MODEL_SYNC_STATE", box, raising=False)
    monkeypatch.setattr(hms, "AUTO_RETRY_INTERVAL_SECONDS", 0)
    monkeypatch.setattr(hms, "AUTO_RETRY_MAX_ATTEMPTS", 1)
    return box


def test_build_sync_payload_filters_hermes_image_ollama_disabled_and_reads_capabilities(monkeypatch):
    admin = _admin_user(_sample_connections())
    monkeypatch.setattr(hms, "_fresh_admin_user", lambda _req, u: u)

    base_rows = {
        "modelref::openai::personal::id:c153e2d2::disabled-model": SimpleNamespace(
            id="modelref::openai::personal::id:c153e2d2::disabled-model",
            is_active=False,
            meta={},
            params={},
        ),
        "modelref::openai::personal::id:c153e2d2::grok-chat": SimpleNamespace(
            id="modelref::openai::personal::id:c153e2d2::grok-chat",
            is_active=True,
            meta={"capabilities": {"vision": True}},
            params={},
        ),
        # hidden only keeps it out of HaloWebUI's picker: Hermes still gets it
        "modelref::openai::personal::id:c153e2d2::kimi-chat": SimpleNamespace(
            id="modelref::openai::personal::id:c153e2d2::kimi-chat",
            is_active=True,
            meta={"hidden": True},
            params={"num_ctx": 131072},
        ),
    }
    monkeypatch.setattr(hms, "_load_base_model_overrides", lambda: (base_rows, {}))

    payload = hms.build_sync_payload(_fake_request(), admin)
    ids = [m["model_id"] for m in payload["models"]]
    assert ids == [
        "gpt-chat",
        "deepseek-chat",
        "grok-chat",
        "glm-chat",
        "kimi-chat",
        "gemini-chat",
        "gemini-3.5-flash-lite",
        "claude-chat",
    ]
    by_id = {m["model_id"]: m for m in payload["models"]}
    assert by_id["gpt-chat"]["use_responses_api"] is True
    assert by_id["gpt-chat"]["api_key"] == "sk-cch-pool"
    assert by_id["gpt-chat"]["supports_vision"] is None
    assert by_id["deepseek-chat"]["use_responses_api"] is False
    assert by_id["grok-chat"]["supports_vision"] is True
    assert by_id["kimi-chat"]["context_length"] == 131072
    assert by_id["gemini-3.5-flash-lite"]["connection_name"] == "cpa"
    assert by_id["claude-chat"]["provider"] == "anthropic"
    assert payload["user_agents"] == {
        "claude": "claude-cli/2.1.340 (external, cli)",
        "gpt": "codex-cli/0.174.0 (linux; x64; terminal)",
        "gemini": "AntigravityCLI-tui/1.5.26/gemini-3.6-flash (linux; x64; terminal)",
    }


def test_offline_auto_sync_marks_pending_and_recovers_when_hermes_returns(monkeypatch, sync_state_box):
    admin = _admin_user(_sample_connections())
    normal_user = SimpleNamespace(id="u2", role="user", settings=admin.settings)
    monkeypatch.setattr(hms, "_fresh_admin_user", lambda _req, u: u)
    monkeypatch.setattr(hms, "_load_base_model_overrides", lambda: ({}, {}))

    # Non-admin saves never trigger sync or mark pending.
    assert hms.schedule_auto_sync(_fake_request(), normal_user, reason="connections_updated") is False
    assert hms.get_sync_state()["pending"] is False

    hermes_online = {"ok": False}
    calls = []

    async def fake_routing_call(_request, _user, method, path="", *, json=None, base="/api/admin/routing", **_kw):
        calls.append((method, base + path))
        if not hermes_online["ok"]:
            raise HermesSessionsError(502, "连不上 Hermes：connection refused")
        if base == hms.TEAMS_MODEL_SYNC_PATH and path == "/apply":
            return {"applied": True, "has_changes": True, "added": [{"id": "grok-chat"}], "updated": [], "removed": [], "protected": []}
        return {"models": [], "routing": {"main": "gpt-chat"}, "revision": "r1", "history": []}

    monkeypatch.setattr(hermes_routing, "_routing_call", fake_routing_call)

    async def run_scenario():
        # Save while Hermes is offline -> marks pending, does not raise.
        assert hms.schedule_auto_sync(_fake_request(), admin, reason="connections_updated") is True
        if hms._AUTO_TASK is not None:
            await hms._AUTO_TASK
        state = hms.get_sync_state()
        assert state["pending"] is True
        assert "连不上 Hermes" in state["last_error"]

        # Hermes comes back online -> opening 「Hermes 模型」 (get_routing) auto-recovers!
        hermes_online["ok"] = True
        _MODEL_OPTIONS_CACHE["admin-1"] = (0, {})
        snap = await hermes_routing.get_routing(_fake_request(), admin)
        assert snap["model_sync"]["pending"] is False
        assert snap["model_sync"]["auto_recovered"] is True
        assert snap["model_sync"]["last_summary"]["added"] == 1
        assert _MODEL_OPTIONS_CACHE == {}

    asyncio.run(run_scenario())
    assert ("POST", "/v1/halo-teams/model-sync/apply") in calls
    assert ("GET", "/api/admin/routing") in calls


def test_model_sync_routes_are_admin_only(monkeypatch, sync_state_box):
    from open_webui.routers.hermes import router
    from open_webui.utils.auth import get_current_user

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)

    async def fake_preview(_req, _user):
        return {"applied": False, "has_changes": True, "added": [{"id": "grok-chat"}], "updated": [], "removed": [], "protected": []}

    async def fake_apply(_req, _user, **_kw):
        return {"applied": True, "has_changes": True, "added": [{"id": "grok-chat"}], "updated": [], "removed": [], "protected": []}

    monkeypatch.setattr(hms, "preview_sync", fake_preview)
    monkeypatch.setattr(hms, "apply_sync", fake_apply)

    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="u2", role="user")
    assert client.get("/model-sync").status_code in (401, 403)
    assert client.post("/model-sync/preview").status_code in (401, 403)
    assert client.post("/model-sync/apply").status_code in (401, 403)

    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="admin-1", role="admin")
    assert client.get("/model-sync").status_code == 200
    assert client.post("/model-sync/preview").json()["added"] == [{"id": "grok-chat"}]
    assert client.post("/model-sync/apply").json()["applied"] is True


def test_user_agent_save_triggers_auto_sync(monkeypatch, sync_state_box):
    from open_webui.routers.configs import UserAgentConfigForm, set_user_agent_config

    triggered = []
    monkeypatch.setattr(
        hms,
        "schedule_auto_sync",
        lambda _req, user, *, reason: triggered.append((user.role, reason)) or True,
    )
    req = _fake_request()
    admin = SimpleNamespace(id="admin-1", role="admin")
    out = asyncio.run(
        set_user_agent_config(
            req,
            UserAgentConfigForm(
                USER_AGENT_CLAUDE="claude-cli/9.9.9",
                USER_AGENT_GPT="codex-cli/9.9.9",
                USER_AGENT_GEMINI="AntigravityCLI-tui/9.9.9",
            ),
            user=admin,
        )
    )
    assert out["USER_AGENT_CLAUDE"] == "claude-cli/9.9.9"
    assert triggered == [("admin", "user_agent_updated")]



def test_build_sync_payload_sends_image_models_for_hermes_image_engines(monkeypatch):
    from open_webui.utils import image_default_model

    admin = _admin_user(_sample_connections())
    monkeypatch.setattr(hms, "_fresh_admin_user", lambda _req, u: u)
    monkeypatch.setattr(hms, "_load_base_model_overrides", lambda: ({}, {}))
    monkeypatch.setattr(
        image_default_model,
        "configured",
        lambda _u: "modelref::gemini::personal::id:17d19850::gemini-nano-banana-3",
    )

    payload = hms.build_sync_payload(_fake_request(), admin)
    assert "gpt-image" not in [m["model_id"] for m in payload["models"]]
    assert payload["image_models"] == [
        {
            "provider": "openai",
            "connection_id": "c153e2d2",
            "connection_name": "cch",
            "base_url": "http://host.docker.internal:8081/v1",
            "api_key": "sk-cch",
            "model_id": "gpt-image",
            "default": False,
        },
        {
            "provider": "gemini",
            "connection_id": "17d19850",
            "connection_name": "cpa",
            "base_url": "https://host.acedylan.us:3002/v1beta",
            "api_key": "sk-cpa",
            "model_id": "gemini-nano-banana-3",
            "default": True,
        },
    ]


def test_google_aliases_are_synced_to_the_right_engines(monkeypatch):
    connections = _sample_connections()
    connections["gemini"]["GEMINI_API_CONFIGS"]["1"]["model_ids"] = ["gemini-flash", "gemini-image"]
    admin = _admin_user(connections)
    monkeypatch.setattr(hms, "_fresh_admin_user", lambda _req, u: u)
    monkeypatch.setattr(hms, "_load_base_model_overrides", lambda: ({}, {}))
    payload = hms.build_sync_payload(_fake_request(), admin)
    assert "gemini-flash" in [m["model_id"] for m in payload["models"]]
    assert "gemini-image" not in [m["model_id"] for m in payload["models"]]
    assert "gemini-image" in [m["model_id"] for m in payload["image_models"]]


def test_judgment_models_are_not_synced_as_hermes_chat_models(monkeypatch):
    connections = _sample_connections()
    connections["gemini"]["GEMINI_API_CONFIGS"]["1"]["model_ids"] = [
        "gemini-flash",
        "gemini-decision",
        "gemini-decision-2",
        "gemini-image",
    ]
    connections["openai"]["OPENAI_API_CONFIGS"]["1"]["model_ids"] = ["deepseek-chat", "jev-latest"]
    admin = _admin_user(connections)
    monkeypatch.setattr(hms, "_fresh_admin_user", lambda _req, u: u)
    monkeypatch.setattr(hms, "_load_base_model_overrides", lambda: ({}, {}))
    payload = hms.build_sync_payload(_fake_request(), admin)
    chat = [m["model_id"] for m in payload["models"]]
    image = [m["model_id"] for m in payload["image_models"]]
    assert "gemini-flash" in chat and "deepseek-chat" in chat
    for judge in ("gemini-decision", "gemini-decision-2", "jev-latest"):
        assert judge not in chat and judge not in image
