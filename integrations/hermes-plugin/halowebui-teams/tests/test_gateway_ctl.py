"""Hermes' message gateway on HaloWebUI's 「消息网关」 page (gateway_ctl.py).

The runner here is Hermes' own adapter-lifecycle and shutdown mixins (the queue, pause and
resume code the switch relies on) over fake adapters, so a Hermes change to those breaks this.
"""

import asyncio
import time

import pytest
import yaml

from gateway.config import Platform, PlatformConfig
from gateway.run_adapters import GatewayAdapterLifecycleMixin
from gateway.run_shutdown import GatewayShutdownMixin

import halowebui_teams.gateway_ctl as ctl
import halowebui_teams.remote as remote
import halowebui_teams.tg as tg
from halowebui_teams.teams import TeamError

TOKEN = "123456789:telegram-test-token-value"


class FakeAdapter:
    def __init__(self, platform, *, connected=True):
        self.platform = platform
        self.is_connected = connected
        self.send_path_degraded = False
        self.disconnected = False

    async def cancel_background_tasks(self):
        return None

    async def disconnect(self):
        self.disconnected = True


class Router:
    adapters: dict = {}


class Config:
    def __init__(self):
        self.platforms = {}


class Runner(GatewayAdapterLifecycleMixin, GatewayShutdownMixin):
    def __init__(self):
        self.adapters = {}
        self._failed_platforms = {}
        self.config = Config()
        self.delivery_router = Router()
        self._restart_requested = False
        self._draining = False
        self.status = {}
        self.watcher_nudged = 0
        self.restarts = []
        self.agents = 0

    def _update_platform_runtime_status(self, platform, *, platform_state=None, **_):
        self.status[platform] = platform_state

    def _ensure_reconnect_watcher_running(self):
        self.watcher_nudged += 1

    def _running_agent_count(self):
        return self.agents

    def _active_api_run_count(self):
        return 0

    def request_restart(self, *, detached=False, via_service=False):
        self.restarts.append((detached, via_service))
        self._restart_requested = True
        return True


@pytest.fixture
def runner(monkeypatch):
    import gateway.run as gw_run

    r = Runner()
    tg_cfg = PlatformConfig(enabled=True, token=TOKEN)
    r.config.platforms = {Platform.TELEGRAM: tg_cfg, Platform.API_SERVER: PlatformConfig(enabled=True)}
    r.adapters = {Platform.TELEGRAM: FakeAdapter(Platform.TELEGRAM),
                  Platform.API_SERVER: FakeAdapter(Platform.API_SERVER)}
    monkeypatch.setattr(gw_run, "_gateway_runner_ref", lambda: r)
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", TOKEN)
    monkeypatch.setattr(ctl, "_runtime_errors", lambda: {})
    ctl._config_path().unlink(missing_ok=True)
    yield r
    ctl._config_path().unlink(missing_ok=True)


def _raw():
    path = ctl._config_path()
    return yaml.safe_load(path.read_text()) if path.exists() else {}


def _row(snap, name):
    return next(row for row in snap["platforms"] if row["id"] == name)


def test_snapshot_lists_platforms_with_api_server_locked_first(runner):
    runner._failed_platforms[Platform.QQBOT] = {"attempts": 3, "next_retry": 0, "config": None}
    snap = asyncio.run(ctl.get())
    assert [row["id"] for row in snap["platforms"]] == ["api_server", "qqbot", "telegram"]
    assert _row(snap, "api_server") == {"id": "api_server", "state": "connected", "enabled": True,
                                        "switchable": False, "error": None}
    assert _row(snap, "qqbot")["state"] == "retrying"
    assert _row(snap, "telegram")["state"] == "connected"
    assert snap["gateway"] == {"state": "running", "active": 0}


def test_turning_off_pauses_disconnects_and_persists(runner):
    adapter = runner.adapters[Platform.TELEGRAM]
    remote._state["adapters"]["telegram"] = adapter
    tg._state["app"] = object()
    snap = asyncio.run(ctl.switch("telegram", False))
    assert _row(snap, "telegram") == {"id": "telegram", "state": "off", "enabled": False,
                                      "switchable": True, "error": None}
    assert Platform.TELEGRAM not in runner.adapters
    assert runner._failed_platforms[Platform.TELEGRAM]["paused"] is True
    assert runner._failed_platforms[Platform.TELEGRAM]["next_retry"] == float("inf")
    assert adapter.disconnected
    assert runner.status["telegram"] == "paused"
    assert "telegram" not in remote._state["adapters"] and tg._state["app"] is None
    assert _raw()["platforms"]["telegram"]["enabled"] is False


def test_turning_back_on_resumes_with_a_fresh_config_and_drops_the_key(runner):
    asyncio.run(ctl.switch("telegram", False))
    before = time.monotonic()
    snap = asyncio.run(ctl.switch("telegram", True))
    info = runner._failed_platforms[Platform.TELEGRAM]
    assert info["paused"] is False and info["next_retry"] <= time.monotonic()
    assert info["next_retry"] >= before - 1
    assert info["config"].token == TOKEN and info["config"] is runner.config.platforms[Platform.TELEGRAM]
    assert _row(snap, "telegram")["state"] == "connecting"
    assert _row(snap, "telegram")["enabled"] is True
    assert "platforms" not in _raw()  # nothing of ours left behind
    assert runner.watcher_nudged == 1


def test_turning_on_a_platform_disabled_since_startup_queues_it(runner):
    ctl._config_path().write_text(yaml.safe_dump({"platforms": {"telegram": {"enabled": False}}}))
    runner.adapters.pop(Platform.TELEGRAM)
    runner.config.platforms.pop(Platform.TELEGRAM)
    assert _row(asyncio.run(ctl.get()), "telegram")["state"] == "off"
    asyncio.run(ctl.switch("telegram", True))
    info = runner._failed_platforms[Platform.TELEGRAM]
    assert info["attempts"] == 0 and not info.get("paused")
    assert info["config"].enabled and info["config"].token == TOKEN
    assert runner.status["telegram"] == "retrying"


def test_turning_on_without_credentials_refuses_and_restores_the_file(runner, monkeypatch):
    monkeypatch.delenv("TELEGRAM_BOT_TOKEN")
    original = {"model": {"default": "x"}, "platforms": {"telegram": {"enabled": False, "extra": {"a": 1}}}}
    ctl._config_path().write_text(yaml.safe_dump(original))
    runner.adapters.pop(Platform.TELEGRAM)
    with pytest.raises(TeamError) as err:
        asyncio.run(ctl.switch("telegram", True))
    assert err.value.status == 400 and "凭据" in err.value.message
    assert _raw() == original
    assert Platform.TELEGRAM not in runner._failed_platforms


def test_api_server_and_unknown_platforms_are_refused(runner):
    with pytest.raises(TeamError) as err:
        asyncio.run(ctl.switch("api_server", False))
    assert err.value.status == 400
    with pytest.raises(TeamError) as err:
        asyncio.run(ctl.switch("nope", False))
    assert err.value.status == 404
    assert Platform.API_SERVER in runner.adapters and not ctl._config_path().exists()


def test_no_switch_while_restarting(runner):
    runner._draining = True
    with pytest.raises(TeamError) as err:
        asyncio.run(ctl.switch("telegram", False))
    assert err.value.status == 409
    assert Platform.TELEGRAM in runner.adapters


def test_restart_answers_first_then_restarts_once(runner, monkeypatch):
    import gateway.restart as gw_restart

    monkeypatch.setattr(ctl, "RESTART_DELAY", 0.01)
    monkeypatch.setattr(gw_restart, "is_gateway_supervisor_process", lambda: True)
    runner.agents = 2

    async def go():
        result = ctl.restart()
        assert runner.restarts == []  # not before the answer is out
        await asyncio.sleep(0.05)
        return result

    assert asyncio.run(go()) == {"restarting": True, "active": 2}
    assert runner.restarts == [(False, True)]
    with pytest.raises(TeamError) as err:
        ctl.restart()
    assert err.value.status == 409
