"""「Hermes 模型」 page: the pass-through to hermes /api/admin/routing (utils/hermes_routing.py)."""

import asyncio
from types import SimpleNamespace

import pytest

from open_webui.utils import hermes_routing
from open_webui.utils.hermes_sessions import _MODEL_OPTIONS_CACHE, HermesSessionsError


class _Response:
    def __init__(self, status, body):
        self.status, self.body = status, body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    async def json(self, content_type=None):
        return self.body


class _Session:
    def __init__(self, answer, calls):
        self.answer, self.calls = answer, calls

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    def request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs.get("json")))
        return _Response(*self.answer)


def _world(monkeypatch, answer):
    calls = []

    async def resolve(request, user, model_id=None):
        return {"id": "hermes-agent"}

    monkeypatch.setattr(hermes_routing, "resolve_hermes_model", resolve)
    monkeypatch.setattr(hermes_routing, "_connection", lambda *_a: ("http://hermes.test", {}))
    monkeypatch.setattr(
        hermes_routing.aiohttp, "ClientSession", lambda **_kw: _Session(answer, calls)
    )
    return calls


USER = SimpleNamespace(id="u1")


def test_save_forwards_routing_and_revision_and_drops_picker_cache(monkeypatch):
    calls = _world(monkeypatch, (200, {"routing": {"main": "gpt-chat"}, "changes": [{"path": "main"}]}))
    _MODEL_OPTIONS_CACHE["u1"] = (0, {})
    out = asyncio.run(hermes_routing.save_routing(None, USER, {"main": "gpt-chat"}, "rev"))
    assert out["routing"]["main"] == "gpt-chat"
    assert calls == [
        ("PUT", "http://hermes.test/api/admin/routing",
         {"routing": {"main": "gpt-chat"}, "revision": "rev", "source": "halowebui"})
    ]
    assert _MODEL_OPTIONS_CACHE == {}


def test_unchanged_save_keeps_picker_cache(monkeypatch):
    _world(monkeypatch, (200, {"changes": []}))
    _MODEL_OPTIONS_CACHE["u1"] = (0, {})
    asyncio.run(hermes_routing.save_routing(None, USER, {}, None))
    assert "u1" in _MODEL_OPTIONS_CACHE
    _MODEL_OPTIONS_CACHE.clear()


def test_rollback_and_probe_paths(monkeypatch):
    calls = _world(monkeypatch, (200, {"ok": True}))
    asyncio.run(hermes_routing.rollback_routing(None, USER, "20261123-1", "rev"))
    asyncio.run(hermes_routing.probe_model(None, USER, "gemini-chat"))
    assert [c[1] for c in calls] == [
        "http://hermes.test/api/admin/routing/rollback",
        "http://hermes.test/api/admin/routing/probe",
    ]
    assert calls[0][2] == {"id": "20261123-1", "revision": "rev"}


@pytest.mark.parametrize(
    "status, body, expect_status, expect_text",
    [
        (409, {"error": {"message": "配置已被别处修改"}}, 409, "别处修改"),
        (400, {"error": {"message": "主模型：未知模型 x"}}, 400, "未知模型"),
        (403, {"error": {"message": "Routing admin needs API_SERVER_KEY."}}, 403, "API_SERVER_KEY"),
        (404, {}, 501, "更新 Hermes"),
        (500, {"error": {"message": "boom"}}, 502, "boom"),
    ],
)
def test_errors_keep_hermes_message(monkeypatch, status, body, expect_status, expect_text):
    _world(monkeypatch, (status, body))
    with pytest.raises(HermesSessionsError) as e:
        asyncio.run(hermes_routing.get_routing(None, USER))
    assert e.value.status_code == expect_status
    assert expect_text in e.value.detail


def test_work_config_forwards_get_and_put(monkeypatch):
    config = {"plan_review": True, "split_dev": True, "codex_review": False, "steps": {
        "plan": {"runner": "offiagy", "fallback": ["agy"]},
        "plan_review": {"runner": "officlaude", "fallback": ["codex"]},
        "dev": {"runner": "codex", "fallback": []},
        "frontend": {"runner": "offiagy", "fallback": ["agy"]},
        "review": {"runner": "officlaude", "fallback": ["cchclaude"]},
    }}
    response = {"config": config, "defaults": {}, "runners": [], "steps_meta": [], "presets_meta": []}
    calls = _world(monkeypatch, (200, response))
    assert asyncio.run(hermes_routing.get_work_config(None, USER)) == response
    assert asyncio.run(hermes_routing.save_work_config(None, USER, config)) == response
    path = "http://hermes.test/v1/halo-teams/work-config"
    assert calls == [("GET", path, None), ("PUT", path, config)]


@pytest.mark.parametrize("status, body, expected, message", [
    (400, {"error": {"message": "开发的兜底不能包含首选执行器"}}, 400, "不能包含首选执行器"),
    (403, {}, 403, "HTTP 403"),
    (409, {}, 409, "HTTP 409"),
    (404, {}, 501, "网页配置 /work"),
    (500, {"error": {"message": "upstream error"}}, 502, "upstream error"),
])
def test_work_config_keeps_gateway_error_semantics(monkeypatch, status, body, expected, message):
    _world(monkeypatch, (status, body))
    with pytest.raises(HermesSessionsError) as error:
        asyncio.run(hermes_routing.save_work_config(None, USER, {}))
    assert error.value.status_code == expected
    assert message in error.value.detail


def test_work_config_routes_require_an_admin(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.routers.hermes import router
    from open_webui.utils.auth import get_current_user

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    profile = {
        "plan_review": True,
        "dual_plan": False,
        "plan_approval": False,
        "ui_review": False,
        "split_dev": True,
        "codex_review": False,
        "steps": {
            step: {"runner": "codex", "fallback": []}
            for step in ("plan", "plan_review", "dev", "frontend", "review")
        },
    }
    payload = {
        **profile,
        "presets": {
            "deep": {**profile, "dual_plan": True, "codex_review": True},
            "fast": {**profile, "plan_review": False, "split_dev": False},
        },
    }
    calls = []

    async def get_config(_request, user):
        calls.append(("GET", user.role))
        return {"config": payload}

    async def save_config(_request, user, config):
        calls.append(("PUT", user.role, config))
        return {"config": config}

    monkeypatch.setattr(hermes_routing, "get_work_config", get_config)
    monkeypatch.setattr(hermes_routing, "save_work_config", save_config)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="user")
    assert client.get("/work-config").status_code in (401, 403)
    assert client.put("/work-config", json=payload).status_code in (401, 403)
    assert not calls
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="admin")
    assert client.get("/work-config").json() == {"config": payload}
    assert client.put("/work-config", json=payload).json() == {"config": payload}
    assert client.put("/work-config", json={**payload, "plan_review": "true"}).status_code == 422
    assert client.put("/work-config", json={**payload, "codex_review": "yes"}).status_code == 422
    assert client.put("/work-config", json={**payload, "presets": {"deep": {**profile, "split_dev": "no"}}}).status_code == 422
    assert calls == [("GET", "admin"), ("PUT", "admin", payload)]


def test_work_config_forwards_preview_and_rollback(monkeypatch):
    calls = _world(monkeypatch, (200, {"ok": True, "flow": "x"}))
    body = {"preset": "deep", "scenario": "backend", "named": "cchclaude"}
    assert asyncio.run(hermes_routing.preview_work_config(None, USER, body)) == {"ok": True, "flow": "x"}
    assert asyncio.run(hermes_routing.rollback_work_config(None, USER)) == {"ok": True, "flow": "x"}
    path = "http://hermes.test/v1/halo-teams/work-config"
    action = {"action": "preview", "revision": "a" * 64, "id": "b" * 64}
    assert asyncio.run(hermes_routing.work_config_history(None, USER, action))["ok"]
    assert calls == [("POST", path + "/preview", body), ("POST", path + "/rollback", {}),
                     ("POST", path + "/history", action)]


def test_work_config_v2_fields_pass_through_and_new_routes_are_admin_only(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.routers.hermes import router
    from open_webui.utils.auth import get_current_user

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    seat_ref = {"seat": "backend", "runner": "codex", "fallback": [], "model": "gpt-6.2-astra", "effort": "xhigh",
                "on_fail": "fallback"}
    profile = {
        "plan_review": True, "dual_plan": False, "plan_approval": False, "ui_review": False, "split_dev": True,
        "codex_review": True,
        "steps": {step: {"seat": "backend"} for step in ("plan", "plan_review", "frontend", "review")} | {"dev": seat_ref},
        "substeps": {"plan_alt": {"runner": "codex", "fallback": [], "effort": "high", "on_fail": "pause"}},
        "review": {"fix_by": "fixer", "split": "separate", "rounds": 2, "fixer": {"seat": "backend"}},
        "audit": {"reviewer": {"seat": "auditor"}, "rounds": 3, "split": "together"},
    }
    payload = {
        "version": 2,
        "seats": [{"id": "backend", "label": "后端席", "runner": "codex", "fallback": [], "model": "gpt-6.2-astra",
                   "effort": "xhigh", "on_fail": "fallback"}],
        **profile,
        "presets": {"deep": profile, "fast": profile},
    }
    calls = []

    async def save_config(_request, user, config):
        calls.append(("PUT", config))
        return {"config": config}

    async def preview(_request, user, body):
        calls.append(("PREVIEW", body))
        return {"ok": True}

    async def rollback(_request, user):
        calls.append(("ROLLBACK",))
        return {"rolled_back": True}

    monkeypatch.setattr(hermes_routing, "save_work_config", save_config)
    monkeypatch.setattr(hermes_routing, "preview_work_config", preview)
    monkeypatch.setattr(hermes_routing, "rollback_work_config", rollback)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="user")
    assert client.post("/work-config/preview", json={}).status_code in (401, 403)
    assert client.post("/work-config/rollback").status_code in (401, 403)
    action = {"action": "mark", "revision": "c" * 64, "id": "a" * 64}
    assert client.post("/work-config/history", json=action).status_code in (401, 403)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="admin")
    sent = client.put("/work-config", json=payload).json()["config"]
    assert sent["version"] == 2 and sent["seats"] == payload["seats"]
    assert sent["steps"]["dev"] == seat_ref and sent["steps"]["plan"]["seat"] == "backend"
    assert sent["substeps"] == {"plan_alt": {"runner": "codex", "fallback": [], "effort": "high", "on_fail": "pause"}}
    assert sent["review"] == {"fix_by": "fixer", "split": "separate", "rounds": 2,
                              "fixer": {"seat": "backend", "fallback": []}}
    assert sent["audit"] == {"reviewer": {"seat": "auditor", "fallback": []}, "rounds": 3, "split": "together"}
    assert sent["presets"]["deep"]["review"]["fix_by"] == "fixer"
    assert client.post("/work-config/preview", json={"config": payload, "preset": "deep", "scenario": "backend"}).json() \
        == {"ok": True}
    assert client.post("/work-config/rollback").json() == {"rolled_back": True}
    assert calls[1][1]["config"] == sent and calls[1][1]["scenario"] == "backend" and calls[2] == ("ROLLBACK",)
    # shapes are checked here, values by Hermes (its 400 says which profile and step, in Chinese)
    assert client.put("/work-config", json={**payload, "steps": {**payload["steps"], "dev": {}}}).status_code == 422
    assert client.put("/work-config", json={**payload, "review": {**profile["review"], "rounds": "2"}}).status_code == 422
    assert client.put("/work-config", json={**payload, "version": 3}).status_code == 422
    assert client.post("/work-config/preview", json={"scenario": "mobile"}).status_code == 422
    assert len(calls) == 3
    monkeypatch.setattr(hermes_routing, "work_config_history", preview)
    assert client.post("/work-config/history", json={**action, "action": "delete"}).status_code == 422
    assert client.post("/work-config/history", json={**action, "revision": "bad"}).status_code == 422
    assert client.post("/work-config/history", json=action).json() == {"ok": True}
    checked = {"revision": "d"*64, "config": payload}
    monkeypatch.setattr(hermes_routing, "save_checked_work_config", save_config)
    assert client.put("/work-config/checked", json=checked).json()["config"] == {"revision": "d"*64, "config": sent}
    assert client.put("/work-config/checked", json={"config": payload}).status_code == 422
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="user")
    assert client.put("/work-config/checked", json=checked).status_code in (401, 403)



# ---- AGY 优先 ----


class _Card:
    def __init__(self, value):
        self.value, self.config_value, self.saved = value, None, 0

    def save(self):
        self.saved += 1
        self.config_value = self.value


def _card(monkeypatch, value="gemini-4-argon-high"):
    import open_webui.config as config

    card = _Card(value)
    monkeypatch.setattr(config, "HTML_VISUAL_AGY_CARD_MODEL", card, raising=False)
    monkeypatch.setenv("HALOWEBUI_AGY_OAUTH_TOKEN_FILE", "/x/token")
    return card


def test_agy_prefs_combines_card_and_teams(monkeypatch):
    calls = _world(monkeypatch, (200, {"ui_runner": "offiagy", "offiagy_models": []}))
    _card(monkeypatch)
    out = asyncio.run(hermes_routing.get_agy_prefs(None, USER))
    assert out["card"] == {"model": "gemini-4-argon-high", "default": "gemini-4-argon-high", "signed_in": True}
    assert out["teams"]["ui_runner"] == "offiagy"
    assert calls == [("GET", "http://hermes.test/v1/halo-teams/agy-prefs", None)]
    calls.clear()
    asyncio.run(hermes_routing.get_agy_prefs(None, USER, refresh=True))
    assert calls == [("GET", "http://hermes.test/v1/halo-teams/agy-prefs?refresh=1", None)]


def test_agy_prefs_card_still_shows_when_hermes_is_down(monkeypatch):
    _world(monkeypatch, (500, {"error": {"message": "boom"}}))
    _card(monkeypatch, "")
    out = asyncio.run(hermes_routing.get_agy_prefs(None, USER))
    assert out["card"]["model"] == "" and "boom" in out["teams"]["error"]


def test_agy_prefs_save_card_locally_and_teams_on_hermes(monkeypatch):
    calls = _world(monkeypatch, (200, {"ui_runner": "agy"}))
    card = _card(monkeypatch)
    asyncio.run(
        hermes_routing.save_agy_prefs(
            None, USER, {"card_model": "", "ui_runner": "agy", "offiagy_model": "gemini-4-neon-high"}
        )
    )
    assert card.value == "" and card.saved == 1
    assert calls[0] == (
        "PUT", "http://hermes.test/v1/halo-teams/agy-prefs",
        {"ui_runner": "agy", "offiagy_model": "gemini-4-neon-high"},
    )
    # only the card: nothing goes to hermes but the re-read
    calls.clear()
    asyncio.run(hermes_routing.save_agy_prefs(None, USER, {"card_model": "gemini-4-neon-low"}))
    assert card.value == "gemini-4-neon-low" and [c[0] for c in calls] == ["GET"]
    with pytest.raises(HermesSessionsError) as e:
        asyncio.run(hermes_routing.save_agy_prefs(None, USER, {"card_model": "--evil flag"}))
    assert e.value.status_code == 400 and card.value == "gemini-4-neon-low"


def test_html_card_prefers_the_model_saved_on_the_page(monkeypatch):
    from open_webui.utils import html_visual_prompt

    card = _card(monkeypatch)
    monkeypatch.setenv("HALOWEBUI_AGY_PREFERRED_MODEL", "from-env")
    assert html_visual_prompt._agy_preferred_model() == "from-env"  # nothing saved yet
    card.value = "gemini-4-neon-high"
    card.save()
    assert html_visual_prompt._agy_preferred_model() == "gemini-4-neon-high"
    card.value = ""
    card.save()
    assert html_visual_prompt._agy_preferred_model() is None  # switched off on the page


def test_get_routing_supports_refresh_and_attaches_halo_reasoning_effort(monkeypatch):
    import open_webui.haloclaw.config as hc

    effort_cfg = _Card("high")
    monkeypatch.setattr(hc, "HALOCLAW_DEFAULT_REASONING_EFFORT", effort_cfg, raising=False)
    calls = _world(monkeypatch, (200, {"models": [], "routing": {"main": "gpt-chat"}}))
    _MODEL_OPTIONS_CACHE["u1"] = (0, {})
    out = asyncio.run(hermes_routing.get_routing(None, USER, refresh=True))
    assert calls == [("GET", "http://hermes.test/api/admin/routing?refresh=1", None)]
    assert out["halo_reasoning_effort"] == "high"
    assert _MODEL_OPTIONS_CACHE == {}


def test_save_and_rollback_routing_sync_halo_reasoning_effort(monkeypatch):
    import open_webui.haloclaw.config as hc

    effort_cfg = _Card("medium")
    monkeypatch.setattr(hc, "HALOCLAW_DEFAULT_REASONING_EFFORT", effort_cfg, raising=False)
    _world(
        monkeypatch,
        (200, {"routing": {"main": "gpt-chat", "reasoning_effort": "high"}, "changes": []}),
    )
    out = asyncio.run(
        hermes_routing.save_routing(
            None, USER, {"main": "gpt-chat", "reasoning_effort": "high"}, "rev"
        )
    )
    assert effort_cfg.value == "high" and effort_cfg.saved == 1
    assert out["halo_reasoning_effort"] == "high"
    assert out["changes"] == [{"path": "reasoning_effort", "before": "medium", "after": "high"}]

    _world(
        monkeypatch,
        (
            200,
            {
                "routing": {"main": "gpt-chat", "reasoning_effort": "low"},
                "changes": [{"path": "reasoning_effort", "before": "high", "after": "low"}],
            },
        ),
    )
    rolled = asyncio.run(hermes_routing.rollback_routing(None, USER, "20261125-1", "rev"))
    assert effort_cfg.value == "low" and effort_cfg.saved == 2
    assert rolled["halo_reasoning_effort"] == "low"


# ---- Hermes' message gateway on 「消息网关」 (hermes_admin, through this transport) ----


def test_gateway_snapshot_keeps_known_states_and_error_codes_only(monkeypatch):
    from open_webui.utils import hermes_admin

    calls = _world(monkeypatch, (200, {
        "gateway": {"state": "running", "active": 2, "pid": 9},
        "platforms": [
            {"id": "api_server", "state": "connected", "enabled": True, "switchable": False},
            {"id": "telegram", "state": "retrying", "enabled": True, "switchable": True,
             "error": "telegram_conflict"},
            {"id": "qqbot", "state": "weird", "enabled": False, "switchable": True,
             "error": "token 123:abc at /root/.hermes"},
            {"id": "../etc", "state": "connected"},
            "junk",
        ],
    }))
    out = asyncio.run(hermes_admin.get_gateway(None, USER))
    assert calls == [("GET", "http://hermes.test/v1/halo-teams/gateway", None)]
    assert out == {
        "gateway": {"state": "running", "active": 2},
        "platforms": [
            {"id": "api_server", "state": "connected", "enabled": True, "switchable": False, "error": None},
            {"id": "telegram", "state": "retrying", "enabled": True, "switchable": True,
             "error": "telegram_conflict"},
            {"id": "qqbot", "state": "unknown", "enabled": False, "switchable": True, "error": None},
        ],
        # an older plugin without the emergency stop: the page hides its button
        "estop": None,
    }


def test_gateway_switch_and_restart_reach_the_plugin_routes(monkeypatch):
    from open_webui.utils import hermes_admin

    calls = _world(monkeypatch, (200, {"gateway": {"state": "running"}, "platforms": []}))
    asyncio.run(hermes_admin.switch_gateway_platform(None, USER, "telegram", False))
    asyncio.run(hermes_admin.switch_gateway_platform(None, USER, "qqbot", True))
    hermes_admin._health_cache["u1"] = (0, "ok")
    calls2 = _world(monkeypatch, (202, {"restarting": True, "active": 1}))
    assert asyncio.run(hermes_admin.restart_gateway(None, USER)) == {"restarting": True, "active": 1}
    assert [c[:2] for c in calls] == [
        ("POST", "http://hermes.test/v1/halo-teams/gateway/platforms/telegram/disable"),
        ("POST", "http://hermes.test/v1/halo-teams/gateway/platforms/qqbot/enable"),
    ]
    assert calls2[0][:2] == ("POST", "http://hermes.test/v1/halo-teams/gateway/restart")
    assert hermes_admin._health_cache == {}


def test_gateway_errors_carry_the_plugin_message(monkeypatch):
    from open_webui.utils import hermes_admin

    _world(monkeypatch, (400, {"error": {"message": "没找到 qqbot 的凭据（.env 或 config.yaml），开不了"}}))
    with pytest.raises(HermesSessionsError) as err:
        asyncio.run(hermes_admin.switch_gateway_platform(None, USER, "qqbot", True))
    assert err.value.status_code == 400 and "凭据" in err.value.detail
    _world(monkeypatch, (404, {}))
    with pytest.raises(HermesSessionsError) as err:
        asyncio.run(hermes_admin.get_gateway(None, USER))
    assert err.value.status_code == 501 and "在网页管理消息网关" in err.value.detail


def test_estop_state_and_switch_reach_the_plugin(monkeypatch):
    from open_webui.utils import hermes_admin

    calls = _world(monkeypatch, (200, {
        "gateway": {"state": "running"}, "platforms": [],
        "estop": {"supported": True, "engaged": True, "reason": "维护", "engaged_at": "2026-12-19T08:00:00+00:00"},
    }))
    assert asyncio.run(hermes_admin.get_gateway(None, USER))["estop"] == {
        "engaged": True, "reason": "维护", "engaged_at": "2026-12-19T08:00:00+00:00"}

    calls = _world(monkeypatch, (200, {"supported": True, "engaged": False, "reason": "stale"}))
    assert asyncio.run(hermes_admin.set_estop(None, USER, False, None)) == {
        "estop": {"engaged": False, "reason": None, "engaged_at": None}}
    calls2 = _world(monkeypatch, (200, {"supported": True, "engaged": True, "reason": "夜里"}))
    asyncio.run(hermes_admin.set_estop(None, USER, True, "夜里"))
    assert calls == [("POST", "http://hermes.test/v1/halo-teams/gateway/estop", {"engaged": False, "reason": None})]
    assert calls2 == [("POST", "http://hermes.test/v1/halo-teams/gateway/estop", {"engaged": True, "reason": "夜里"})]


def test_recent_errors_keep_known_fields_only(monkeypatch):
    from open_webui.utils import hermes_admin

    calls = _world(monkeypatch, (200, {"log": "logs/errors.log", "entries": [
        {"at": "2026-12-19 09:11:14", "level": "ERROR", "logger": "gateway.run",
         "message": "Fatal telegram adapter error", "detail": None, "count": 2, "path": "/root/x"},
        {"at": "2026-12-19 09:00:00", "level": "SECRET", "logger": "x", "message": "m" * 900, "count": -1},
        "junk",
    ]}))
    out = asyncio.run(hermes_admin.recent_errors(None, USER))
    assert calls == [("GET", "http://hermes.test/v1/halo-teams/gateway/errors", None)]
    assert out["entries"][0] == {"at": "2026-12-19 09:11:14", "level": "ERROR", "logger": "gateway.run",
                                 "message": "Fatal telegram adapter error", "detail": None, "count": 2}
    second = out["entries"][1]
    assert second["level"] == "unknown" and second["count"] == 1 and len(second["message"]) == 600
    assert len(out["entries"]) == 2


def test_job_executions_through_the_plugin(monkeypatch):
    from open_webui.utils import hermes_jobs

    calls = _world(monkeypatch, (200, {"executions": [
        {"status": "failed", "source": "builtin", "claimed_at": "2026-12-19T05:00:37+08:00",
         "finished_at": "2026-12-19T05:00:40+08:00", "delivery": "delivered", "error": "exit 1", "pid": 3},
        {"status": "odd", "error": 5},
        None,
    ]}))
    rows = asyncio.run(hermes_jobs.list_executions(None, USER, "6a79519d2955"))
    assert calls == [("GET", "http://hermes.test/v1/halo-teams/cron/6a79519d2955/executions", None)]
    assert rows[0] == {"status": "failed", "source": "builtin", "claimed_at": "2026-12-19T05:00:37+08:00",
                       "started_at": None, "finished_at": "2026-12-19T05:00:40+08:00", "scheduled_at": None,
                       "delivery": "delivered", "error": "exit 1"}
    assert rows[1]["status"] == "unknown" and rows[1]["error"] is None
    assert len(rows) == 2
    _world(monkeypatch, (404, {}))
    with pytest.raises(HermesSessionsError) as err:
        asyncio.run(hermes_jobs.list_executions(None, USER, "6a79519d2955"))
    assert err.value.status_code == 501 and "执行记录" in err.value.detail
    with pytest.raises(HermesSessionsError):
        asyncio.run(hermes_jobs.list_executions(None, USER, "../x"))


def test_estop_errors_and_executions_routes_are_admin_only(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.routers.hermes import router
    from open_webui.utils import hermes_admin, hermes_jobs
    from open_webui.utils.auth import get_current_user

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    calls = []

    async def set_estop(_request, _user, engaged, reason):
        calls.append(("ESTOP", engaged, reason))
        return {"estop": {"engaged": engaged, "reason": reason, "engaged_at": None}}

    async def recent_errors(_request, _user):
        calls.append(("ERRORS",))
        return {"entries": []}

    async def list_executions(_request, _user, job_id):
        calls.append(("RUNS", job_id))
        return []

    monkeypatch.setattr(hermes_admin, "set_estop", set_estop)
    monkeypatch.setattr(hermes_admin, "recent_errors", recent_errors)
    monkeypatch.setattr(hermes_jobs, "list_executions", list_executions)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="user")
    assert client.post("/gateway/estop", json={"engaged": True}).status_code in (401, 403)
    assert client.get("/gateway/errors").status_code in (401, 403)
    assert client.get("/jobs/abc/executions").status_code in (401, 403)
    assert not calls
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="admin")
    assert client.post("/gateway/estop", json={"engaged": "yes"}).status_code == 422
    assert client.post("/gateway/estop", json={"engaged": True, "reason": "x" * 201}).status_code == 422
    assert client.post("/gateway/estop", json={"engaged": True, "reason": "维护"}).json()["estop"]["engaged"] is True
    assert client.get("/gateway/errors").json() == {"entries": []}
    assert client.get("/jobs/abc/executions").json() == {"executions": []}
    assert calls == [("ESTOP", True, "维护"), ("ERRORS",), ("RUNS", "abc")]


def test_gateway_routes_are_admin_only_and_check_the_platform(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.routers.hermes import router
    from open_webui.utils import hermes_admin
    from open_webui.utils.auth import get_current_user

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    calls = []

    async def get_gateway(_request, user):
        calls.append(("GET", user.role))
        return {"gateway": {"state": "running", "active": 0}, "platforms": []}

    async def switch(_request, user, platform_id, enabled):
        calls.append(("SWITCH", platform_id, enabled))
        return {"gateway": {"state": "running", "active": 0}, "platforms": []}

    async def restart(_request, user):
        calls.append(("RESTART",))
        return {"restarting": True, "active": 0}

    monkeypatch.setattr(hermes_admin, "get_gateway", get_gateway)
    monkeypatch.setattr(hermes_admin, "switch_gateway_platform", switch)
    monkeypatch.setattr(hermes_admin, "restart_gateway", restart)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="user")
    assert client.get("/gateway").status_code in (401, 403)
    assert client.post("/gateway/platforms/telegram/disable").status_code in (401, 403)
    assert client.post("/gateway/restart").status_code in (401, 403)
    assert not calls
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="admin")
    assert client.get("/gateway").status_code == 200
    assert client.post("/gateway/platforms/telegram/disable").status_code == 200
    assert client.post("/gateway/platforms/qqbot/enable").status_code == 200
    assert client.post("/gateway/platforms/Tele-gram/enable").status_code == 422
    assert client.post("/gateway/platforms/telegram/toggle").status_code == 422
    assert client.post("/gateway/restart").json() == {"restarting": True, "active": 0}
    assert calls == [("GET", "admin"), ("SWITCH", "telegram", False), ("SWITCH", "qqbot", True), ("RESTART",)]


def test_checked_strategy_conflict_is_forwarded_without_retrying_unconditional_put(monkeypatch):
    calls = _world(monkeypatch, (409, {"error": {"message": "草稿未保存"}}))
    data = {"config": {}, "revision": "c"*64}
    with pytest.raises(HermesSessionsError) as error:
        asyncio.run(hermes_routing.save_checked_work_config(None, USER, data))
    assert error.value.status_code == 409
    assert calls == [("PUT", "http://hermes.test/v1/halo-teams/work-config/checked", data)]


def test_runner_settings_pass_through_with_the_values_the_page_showed(monkeypatch):
    from open_webui.routers.hermes import HermesRunnerSettingsForm

    calls = _world(monkeypatch, (200, {"runners": []}))
    assert asyncio.run(hermes_routing.get_runner_settings(None, USER, refresh=True)) == {"runners": []}
    form = HermesRunnerSettingsForm(changes={
        "codex": {"model": "gpt-6-luna", "effort": "low", "was": {"model": "gpt-6.3-astra", "effort": "high"}},
        "reclaude": {"follow": False, "model": "opus", "effort": "", "was": {"follow": True}},
    })
    changes = form.model_dump(exclude_none=True)["changes"]
    asyncio.run(hermes_routing.save_runner_settings(None, USER, changes))
    url = "http://hermes.test/v1/halo-teams/runner-settings"
    assert calls == [("GET", url + "?refresh=1", None), ("PUT", url, {"changes": {
        "codex": {"model": "gpt-6-luna", "effort": "low", "was": {"model": "gpt-6.3-astra", "effort": "high"}},
        "reclaude": {"model": "opus", "effort": "", "follow": False, "was": {"follow": True}},
    }})]
    for bad in ({}, {"hermes": {"model": "x"}}):
        with pytest.raises(ValueError):
            HermesRunnerSettingsForm(changes=bad)


def test_runner_settings_conflict_and_old_hermes_are_told_apart(monkeypatch):
    _world(monkeypatch, (409, {"error": {"message": "codex 的设置刚在别处改过"}}))
    with pytest.raises(HermesSessionsError) as e:
        asyncio.run(hermes_routing.save_runner_settings(None, USER, {}))
    assert e.value.status_code == 409 and "别处改过" in e.value.detail
    _world(monkeypatch, (404, {}))
    with pytest.raises(HermesSessionsError) as e:
        asyncio.run(hermes_routing.get_runner_settings(None, USER))
    assert e.value.status_code == 501 and "runner" in e.value.detail


def test_quota_policy_is_forwarded_and_admin_only(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.routers.hermes import router
    from open_webui.utils.auth import get_current_user

    shown = {"policy": {"exhausted": "pause"}, "revision": "abc"}
    calls = _world(monkeypatch, (200, shown))
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    change = {"policy": {"exhausted": "auto", "switch_model": False}, "revision": "abc"}
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="u1", role="user", name="u", email="u@x")
    assert client.get("/quota-policy").status_code in (401, 403)
    assert client.put("/quota-policy", json=change).status_code in (401, 403) and not calls
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(**vars(USER), role="admin")
    assert client.get("/quota-policy").json() == shown
    assert client.put("/quota-policy", json=change).json() == shown
    path = "http://hermes.test/v1/halo-teams/quota-policy"
    assert calls == [("GET", path, None), ("PUT", path, change)]
    assert client.put("/quota-policy", json={"policy": {"exhausted": "maybe"}}).status_code == 422
    assert client.put("/quota-policy", json={"policy": {"surprise": 1}}).status_code == 422
