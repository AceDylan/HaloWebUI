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


def test_catalogs_read_native_data_and_drop_unexpected_fields(gateway):
    resp, request = gateway
    resp.json.return_value = {
        "data": [None, {"name": 42}, {"name": "notes", "path": "/private"}]
    }
    assert asyncio.run(admin.list_skills(None, None)) == {
        "skills": [{"name": "notes", "description": "", "category": ""}]
    }
    assert request.call_args.args == ("GET", "http://hermes.test/v1/skills")
    resp.json.return_value = {
        "platform": "api_server",
        "data": [
            {
                "name": "web",
                "enabled": True,
                "configured": False,
                "tools": [123, "search"],
                "env": "private",
            },
        ],
    }
    assert asyncio.run(admin.list_toolsets(None, None)) == {
        "platform": "api_server",
        "toolsets": [
            {
                "name": "web",
                "description": "",
                "label": "",
                "enabled": True,
                "configured": False,
                "tools": ["search"],
            }
        ],
    }
    assert request.call_args.args == ("GET", "http://hermes.test/v1/toolsets")
    resp.json.return_value = {}
    with pytest.raises(HermesSessionsError) as error:
        asyncio.run(admin.list_skills(None, None))
    assert error.value.status_code == 502


def test_runner_names_and_layer_allowlist(gateway):
    resp, request = gateway
    for invalid in (["x"] * 17, ["x/y"], ["x" * 33]):
        with pytest.raises(HermesSessionsError) as error:
            asyncio.run(admin.check_runners(None, None, invalid))
        assert error.value.status_code == 400
    request.assert_not_called()
    resp.json.return_value = {
        "runners": [
            None,
            {
                "name": "codex",
                "available": True,
                "engine": "Codex",
                "state": "ok",
                "private": 1,
                "layers": [
                    None,
                    {"layer": "account", "ok": True, "detail": "ready", "private": 1},
                ],
            },
        ]
    }
    for names in (None, [], ["codex"]):
        result = asyncio.run(admin.check_runners(None, None, names))
        assert request.call_args.args == (
            "POST",
            "http://hermes.test/v1/halo-teams/runners/check",
        )
        assert request.call_args.kwargs["json"] == {"names": names or []}
        assert result["runners"][0]["available"]
        assert result["runners"][0]["layers"] == [
            {"layer": "account", "ok": True, "detail": "ready"}
        ]
        assert "private" not in str(result)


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
