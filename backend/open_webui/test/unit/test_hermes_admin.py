import asyncio
from unittest.mock import AsyncMock, MagicMock

import aiohttp
import pytest

from open_webui.utils import hermes_admin as admin
from open_webui.utils.hermes_sessions import HermesSessionsError


@pytest.fixture
def gateway(monkeypatch):
    response = MagicMock(status=200, json=AsyncMock())
    client = MagicMock()
    client.request.return_value.__aenter__.return_value = response
    session = MagicMock()
    session.return_value.__aenter__.return_value = client
    monkeypatch.setattr(admin.aiohttp, "ClientSession", session)
    monkeypatch.setattr(admin, "resolve_hermes_model", AsyncMock(return_value={}))
    monkeypatch.setattr(admin, "_connection", lambda *_: ("http://hermes.test", {}))
    return response, client.request


def test_status_only_exposes_public_readiness_fields(gateway):
    resp, request = gateway
    resp.json.return_value = {
        "status": "degraded",
        "version": "0.21.2",
        "gateway_state": "running",
        "gateway_busy": True,
        "active_agents": 2,
        "pid": 999,
        "exit_reason": "/private/root",
        "updated_at": "/private/timestamp",
        "platforms": {
            "telegram": "connected",
            "qqbot": {"state": "retrying", "error_message": "/private/key"},
        },
        "readiness": {
            "checks": {
                "disk": {"status": "degraded", "path": "/private/disk"},
                "background_queues": {
                    "status": "ok",
                    "active_api_runs": 0,
                    "active_delegations": 3,
                },
                "unexpected": {"status": "ok"},
            }
        },
    }
    snapshot = asyncio.run(admin.get_status(None, None))
    assert request.call_args.args == ("GET", "http://hermes.test/health/detailed")
    assert snapshot["status"] == "degraded" and snapshot["gateway_busy"]
    assert snapshot["version"] == "0.21.2" and snapshot["active_agents"] == 2
    assert snapshot["platforms"] == [
        {"id": "telegram", "state": "connected", "error": None},
        {"id": "qqbot", "state": "retrying", "error": "平台连接异常"},
    ]
    assert snapshot["checks"] == {
        "disk": {"status": "degraded"},
        "background_queues": {
            "status": "ok",
            "active_api_runs": 0,
            "active_delegations": 3,
        },
    }
    assert "/private" not in str(snapshot) and "pid" not in snapshot


def test_skills_read_native_data_and_drop_unexpected_fields(gateway):
    resp, request = gateway
    resp.json.return_value = {
        "data": [None, {"name": 42}, {"name": "notes", "path": "/private"}]
    }
    assert asyncio.run(admin.list_skills(None, None)) == {
        "skills": [{"name": "notes", "description": "", "category": ""}]
    }
    assert request.call_args.args == ("GET", "http://hermes.test/v1/skills")
    resp.json.return_value = {}
    with pytest.raises(HermesSessionsError) as error:
        asyncio.run(admin.list_skills(None, None))
    assert error.value.status_code == 502


def test_the_catalog_and_runner_check_calls_are_gone():
    # The capability tab was dropped (2026-12-02): only status and skills remain.
    for name in ("list_toolsets", "check_runners", "normalize_toolsets", "normalize_runner_checks"):
        assert not hasattr(admin, name)


@pytest.mark.parametrize(
    "upstream,body,expected",
    [
        (404, {}, 501),
        (404, {"detail": "detail"}, 404),
        (403, {}, 403),
        (400, {}, 400),
        (503, {}, 502),
    ],
)
def test_upstream_errors(gateway, upstream, body, expected):
    resp, _ = gateway
    resp.status, resp.json.return_value = upstream, body
    with pytest.raises(HermesSessionsError) as error:
        asyncio.run(admin.get_status(None, None))
    assert error.value.status_code == expected


@pytest.mark.parametrize(
    "failure", [aiohttp.ClientConnectionError("private-url"), TimeoutError()]
)
def test_transport_errors(gateway, failure):
    _, request = gateway
    request.side_effect = failure
    with pytest.raises(HermesSessionsError) as error:
        asyncio.run(admin.get_status(None, None))
    assert error.value.status_code == 502 and "private-url" not in error.value.detail


@pytest.fixture
def fresh_health(monkeypatch):
    monkeypatch.setattr(admin, "_health_cache", {})
    monkeypatch.setattr(admin, "_health_locks", {})
    clock = {"now": 1000.0}
    monkeypatch.setattr(admin.time, "monotonic", lambda: clock["now"])
    return clock


@pytest.mark.parametrize(
    "body,expected",
    [
        ({"status": "ok", "gateway_state": "running"}, "ok"),
        ({"status": "ok"}, "ok"),
        ({"status": "degraded", "gateway_state": "running"}, "degraded"),
        ({"status": "ok", "gateway_state": "draining"}, "degraded"),
    ],
)
def test_health_reads_the_gateway_in_one_word(gateway, fresh_health, body, expected):
    resp, request = gateway
    resp.json.return_value = body
    user = type("U", (), {"id": "u1"})()
    assert asyncio.run(admin.health_state(None, user)) == expected
    assert request.call_args.args == ("GET", "http://hermes.test/health/detailed")


@pytest.mark.parametrize(
    "upstream,body,expected",
    [(404, {}, "ok"), (403, {}, "degraded"), (401, {}, "down"), (503, {}, "down")],
)
def test_health_maps_refusals_and_failures(gateway, fresh_health, upstream, body, expected):
    resp, _ = gateway
    resp.status, resp.json.return_value = upstream, body
    user = type("U", (), {"id": "u1"})()
    assert asyncio.run(admin.health_state(None, user)) == expected


@pytest.mark.parametrize(
    "failure", [aiohttp.ClientConnectionError("private-url"), TimeoutError(), RuntimeError("x")]
)
def test_health_is_down_when_the_gateway_cannot_be_reached(gateway, fresh_health, failure):
    _, request = gateway
    request.side_effect = failure
    user = type("U", (), {"id": "u1"})()
    assert asyncio.run(admin.health_state(None, user)) == "down"


def test_health_probe_is_short_and_cached_per_user(gateway, fresh_health, monkeypatch):
    resp, request = gateway
    resp.json.return_value = {"status": "ok"}
    timeouts = []
    real_timeout = admin.aiohttp.ClientTimeout
    monkeypatch.setattr(
        admin.aiohttp,
        "ClientTimeout",
        lambda **kw: timeouts.append(kw) or real_timeout(**kw),
    )
    alice = type("U", (), {"id": "alice"})()
    bob = type("U", (), {"id": "bob"})()
    assert asyncio.run(admin.health_state(None, alice)) == "ok"
    assert timeouts == [{"total": 3}]
    resp.json.return_value = {"status": "degraded"}
    fresh_health["now"] += 9
    assert asyncio.run(admin.health_state(None, alice)) == "ok"  # cached
    assert request.call_count == 1
    assert asyncio.run(admin.health_state(None, bob)) == "degraded"  # per user
    fresh_health["now"] += 2
    assert asyncio.run(admin.health_state(None, alice)) == "degraded"  # expired
    assert request.call_count == 3


def test_session_rename_and_delete_go_to_hermes_own_session_api(gateway):
    resp, request = gateway
    resp.json.return_value = {"object": "hermes.session", "session": {"id": "20261214_230604_f05e486b",
                                                                       "title": "新名字", "secret": "x"}}
    out = asyncio.run(admin.rename_session(None, None, "20261214_230604_f05e486b", "  新名字  "))
    assert out == {"id": "20261214_230604_f05e486b", "title": "新名字"}
    method, url = request.call_args.args[:2]
    assert method == "PATCH" and url == "http://hermes.test/api/sessions/20261214_230604_f05e486b"
    assert request.call_args.kwargs["json"] == {"title": "新名字"}

    resp.json.return_value = {"object": "hermes.session.deleted", "id": "20261214_230604_f05e486b", "deleted": True}
    out = asyncio.run(admin.delete_session(None, None, "20261214_230604_f05e486b"))
    assert out == {"id": "20261214_230604_f05e486b", "deleted": True}
    assert request.call_args.args[0] == "DELETE"

    with pytest.raises(HermesSessionsError) as bad:
        asyncio.run(admin.delete_session(None, None, "../config"))
    assert bad.value.status_code == 400


def test_extensions_keep_known_fields_only():
    out = admin.normalize_extensions({
        "skills": [{"name": "codex", "category": "runners", "description": "d", "enabled": True, "path": "/root/x"},
                   {"name": "../bad", "enabled": True}, "junk"],
        "plugins": [{"name": "web/exa", "source": "bundled", "enabled": False, "switchable": True, "dir": "/x"},
                    {"name": "halowebui-teams", "source": "user", "enabled": True, "switchable": "yes"}],
        "plugins_apply_on_restart": True,
    })
    assert out["skills"] == [{"name": "codex", "description": "d", "enabled": True, "category": "runners"}]
    assert out["plugins"] == [
        {"name": "web/exa", "description": "", "enabled": False, "source": "bundled", "switchable": True},
        {"name": "halowebui-teams", "description": "", "enabled": True, "source": "user", "switchable": False},
    ]
    assert out["plugins_apply_on_restart"] is True


def test_an_extension_switch_waits_for_the_plugin_cli(monkeypatch):
    calls = []

    async def fake_call(request, user, method, path="", json=None, timeout=None):
        calls.append((method, path, json, timeout))
        return {"skills": [], "plugins": []}

    monkeypatch.setattr(admin, "_gateway_call", fake_call)
    asyncio.run(admin.switch_extension(None, None, "plugins", "web/exa", True))
    assert calls == [("POST", "/extensions", {"kind": "plugins", "name": "web/exa", "enabled": True},
                      admin.EXTENSION_SWITCH_TIMEOUT)]


def test_model_calls_keep_only_what_the_page_shows():
    out = admin.normalize_model_calls({
        "at": 100, "midnight": 50,
        "today": {"gpt-chat": {"n": 3, "bad": 1, "gone": "x", "ms": 900, "tokens": 20, "cost": 0.123456, "key": "sk-abc"}, "bad": 3},
        "week": None,
        "days": [{"gpt-chat": 3, "none": 0}, "junk"],
        "running": [{"id": "r", "model": "gpt-chat", "at": 99, "source": "root", "error": "sk-abc"}],
        "latest": {"gpt-chat": {"upstream": "gpt-6", "reported": "gpt-6-mini", "channel": "main", "at": 90, "ms": 5, "id": "x"}},
        "hours": {"gpt-chat": [1, "x"] * 20},
        "sources": {"halo": 3, "root": 4},
        "feed": [{"id": "f", "model": "gpt-chat", "reported": ["sk-abc"], "ok": True, "gone": 1}],
        "faults": [
            {"model": "gpt-chat", "channel": "main", "kind": "limit", "n": 2, "at": 90, "status": 429, "error": "sk-abc"},
            {"model": "gpt-chat", "kind": "anything", "n": 1},
        ],
        "served": ["gpt-chat", 4],
    })
    assert out["today"] == {"gpt-chat": {"n": 3, "bad": 1, "gone": 0, "ms": 900, "tokens": 20, "cost": 0.1235}}
    assert out["week"] == {} and out["month"] == {}
    assert out["days"] == [{"gpt-chat": 3}]
    assert out["running"][0]["source"] == "halo"
    assert out["latest"] == {"gpt-chat": {"upstream": "gpt-6", "reported": "gpt-6-mini", "channel": "main", "at": 90, "ms": 5}}
    assert len(out["hours"]["gpt-chat"]) == 24
    assert out["sources"] == {"halo": 3}
    assert out["feed"][0]["reported"] == "" and out["feed"][0]["ok"] is True and out["feed"][0]["gone"] is False
    assert [one["kind"] for one in out["faults"]] == ["limit"]
    assert out["served"] == ["gpt-chat"]
    assert "sk-abc" not in str(out)


def test_model_calls_of_an_odd_answer_are_empty():
    out = admin.normalize_model_calls({"today": [], "days": {}, "latest": 3, "hours": [], "faults": "x", "served": "gpt"})
    assert out["today"] == {} and out["latest"] == {} and out["faults"] == [] and out["served"] == [] and out["days"] == []


def test_model_calls_ask_the_plugin_since_midnight(monkeypatch):
    asked = []

    async def fake_call(request, user, method, path, **more):
        asked.append((method, path))
        return {"at": 5}

    monkeypatch.setattr(admin, "_admin_call", fake_call)
    assert asyncio.run(admin.model_calls(None, None, 1234))["at"] == 5
    assert asked == [("GET", "/v1/halo-teams/model-calls?since=1234")]
