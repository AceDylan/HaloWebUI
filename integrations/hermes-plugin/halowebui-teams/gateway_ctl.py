"""Hermes' own message gateway (Telegram, QQ, …) on HaloWebUI's 「消息网关」 settings page.

  GET  /v1/halo-teams/gateway                                   the gateway and each platform
  POST /v1/halo-teams/gateway/platforms/{name}/{enable|disable} switch one platform on or off
  POST /v1/halo-teams/gateway/restart                           drain and restart (same as /restart)

``GET`` also carries the emergency stop (``estop``); switching it lives in ops.py.

A switch is kept in config.yaml as ``platforms.<name>.enabled: false`` (it beats the .env
credentials, so a restart and ``hermes status`` see the same thing) and applied to the running
gateway at once, through the gateway's own reconnect queue:

* off → the adapter leaves ``runner.adapters`` and waits *paused* in the queue, then disconnects.
  A paused entry also keeps the gateway from exiting for "no platform left".
* on  → the platform (re)enters the queue with a freshly loaded config; the reconnect watcher
  connects it within about ten seconds, the same way it recovers a dropped connection.

``api_server`` carries HaloWebUI itself and is never switched from here. Everything touching the
runner runs on the gateway loop (these handlers do); only the config file is read and written
in a thread.
"""

from __future__ import annotations

import asyncio
import copy
import os
import threading
import re
import time
from typing import Any, Optional

from .common import logger
from .teams import TeamError

LOCKED = frozenset({"api_server"})
HIDDEN = frozenset({"local"})
PAUSE_REASON = "在 HaloWebUI 关闭"
_ERROR_CODE = re.compile(r"[a-z][a-z0-9_.-]{0,47}")
# Restart only after the HTTP answer is out: the restart stops this very server.
RESTART_DELAY = 0.5


# --- the runner ------------------------------------------------------------------------------------

def _runner():
    try:
        from gateway.run import _gateway_runner_ref

        runner = _gateway_runner_ref()
    except Exception:
        runner = None
    if runner is None:
        raise TeamError(503, "Hermes 网关没在运行")
    return runner


def _platform(name: str):
    from gateway.config import Platform

    key = str(name or "").strip().lower()
    try:
        platform = Platform(key)
    except ValueError:
        raise TeamError(404, f"没有这个平台：{key[:40]}") from None
    if key in HIDDEN:
        raise TeamError(404, f"没有这个平台：{key}")
    if key in LOCKED:
        raise TeamError(400, "HaloWebUI 通过网页接口连接 Hermes，这里不能关它")
    return platform


def _restarting(runner) -> bool:
    return bool(getattr(runner, "_restart_requested", False) or getattr(runner, "_draining", False))


def _active_work(runner) -> int:
    total = 0
    for name in ("_running_agent_count", "_active_api_run_count"):
        fn = getattr(runner, name, None)
        try:
            total += int(fn()) if callable(fn) else 0
        except Exception:
            pass
    return total


# --- config.yaml -----------------------------------------------------------------------------------

def _config_path():
    from hermes_cli.config import get_config_path

    return get_config_path()


_FALLBACK_CONFIG_LOCK = threading.RLock()


def config_lock():
    """Hermes' own config lock (``hermes_cli.config._CONFIG_LOCK``), held around every
    read-modify-write of config.yaml so concurrent writers (routing page, model sync, gateway
    switches, image default) never drop each other's change. Re-entrant."""
    try:
        from hermes_cli.config import _CONFIG_LOCK

        return _CONFIG_LOCK
    except Exception:  # noqa: BLE001 — older Hermes without it
        return _FALLBACK_CONFIG_LOCK


def _read_raw() -> dict:
    import yaml

    path = _config_path()
    if not path.exists():
        return {}
    with open(path, encoding="utf-8") as fh:
        data = yaml.safe_load(fh) or {}
    return data if isinstance(data, dict) else {}


def _write_raw(data: dict) -> None:
    from hermes_cli.config import _write_user_config, require_readable_config_before_write

    path = _config_path()
    require_readable_config_before_write(path)
    _write_user_config(path, data)
    os.chmod(path, 0o600)


def disabled_in_config(raw: dict) -> set:
    """Platforms config.yaml explicitly turns off (``platforms.<name>.enabled`` false-ish)."""
    from gateway.config import _coerce_bool

    platforms = raw.get("platforms") if isinstance(raw.get("platforms"), dict) else {}
    return {
        str(name) for name, block in platforms.items()
        if isinstance(block, dict) and "enabled" in block and not _coerce_bool(block.get("enabled"), False)
    }


def _fresh_platform_config(platform):
    from gateway.config import load_gateway_config

    return load_gateway_config().platforms.get(platform)


def _has_credential(platform, cfg) -> bool:
    if cfg is None or not getattr(cfg, "enabled", False):
        return False
    try:
        from gateway.run import _platform_has_bot_credential

        return bool(_platform_has_bot_credential(platform, cfg))
    except Exception:
        return True


def write_switch(platform, on: bool):
    with config_lock():
        return _write_switch(platform, on)


def _write_switch(platform, on: bool):
    """Persist the switch; for "on" also return the platform's freshly loaded config.

    "on" first just drops our ``enabled: false`` (the .env credentials enable it as before); a
    platform configured only in config.yaml needs ``enabled: true``, so that is the second try.
    With no usable credential either way the file is put back and the switch refused.
    """
    name = platform.value
    raw = _read_raw()
    original = copy.deepcopy(raw)
    platforms = raw.setdefault("platforms", {})
    if not isinstance(platforms, dict):
        raise TeamError(400, "config.yaml 的 platforms 不是映射，先手动修好")
    block = platforms.get(name)
    if not isinstance(block, dict):
        block = platforms[name] = {}
    if not on:
        block["enabled"] = False
        _write_raw(raw)
        return None
    block.pop("enabled", None)
    if not block:
        platforms.pop(name, None)
    if not platforms:
        raw.pop("platforms", None)
    _write_raw(raw)
    cfg = _fresh_platform_config(platform)
    if not _has_credential(platform, cfg):
        raw.setdefault("platforms", {}).setdefault(name, {})["enabled"] = True
        _write_raw(raw)
        cfg = _fresh_platform_config(platform)
    if not _has_credential(platform, cfg):
        _write_raw(original)
        raise TeamError(400, f"没找到 {name} 的凭据（.env 或 config.yaml），开不了")
    return cfg


# --- snapshot --------------------------------------------------------------------------------------

def _runtime_errors() -> dict:
    """Each platform's last error code from gateway_state.json (codes only: messages can carry
    tokens, paths and server answers)."""
    try:
        from gateway.status import _get_runtime_status_path, _read_json_file

        record = _read_json_file(_get_runtime_status_path()) or {}
    except Exception:
        return {}
    out = {}
    for name, item in (record.get("platforms") or {}).items():
        code = str((item or {}).get("error_code") or "").strip().lower() if isinstance(item, dict) else ""
        if code and _ERROR_CODE.fullmatch(code):
            out[str(name)] = code
    return out


def _platform_state(runner, platform, disabled: set) -> str:
    adapters = getattr(runner, "adapters", {}) or {}
    failed = getattr(runner, "_failed_platforms", {}) or {}
    name = platform.value
    adapter = adapters.get(platform)
    if adapter is not None:
        try:
            connected = bool(adapter.is_connected)
        except Exception:
            connected = False
        if not connected:
            return "connecting"
        return "degraded" if getattr(adapter, "send_path_degraded", False) else "connected"
    info = failed.get(platform)
    if info is not None:
        if info.get("paused"):
            return "off" if name in disabled else "paused"
        return "connecting" if not info.get("attempts") else "retrying"
    return "off" if name in disabled else "failed"


def snapshot(runner, raw: dict, errors: Optional[dict] = None) -> dict:
    from gateway.config import Platform

    disabled = disabled_in_config(raw)
    names = set(disabled)
    for source in (getattr(runner, "adapters", {}) or {}, getattr(runner, "_failed_platforms", {}) or {}):
        names.update(getattr(p, "value", str(p)) for p in source)
    config = getattr(runner, "config", None)
    for p, cfg in (getattr(config, "platforms", {}) or {}).items():
        if getattr(cfg, "enabled", False):
            names.add(getattr(p, "value", str(p)))
    rows = []
    for name in sorted(names - HIDDEN):
        try:
            platform = Platform(name)
        except ValueError:
            continue
        state = _platform_state(runner, platform, disabled)
        rows.append({
            "id": name,
            "state": state,
            "enabled": name not in disabled,
            "switchable": name not in LOCKED,
            "error": (errors or {}).get(name) if state in ("retrying", "failed") else None,
        })
    # Locked (api_server) first: it is how this page reaches Hermes at all.
    rows.sort(key=lambda r: (r["switchable"], r["id"]))
    return {
        "gateway": {
            "state": "restarting" if _restarting(runner) else "running",
            "active": _active_work(runner),
        },
        "platforms": rows,
    }


async def get() -> dict:
    from . import ops

    runner = _runner()
    raw, errors, estop = await asyncio.to_thread(lambda: (_read_raw(), _runtime_errors(), ops.estop_state()))
    return {**snapshot(runner, raw, errors), "estop": estop}


# --- switch ----------------------------------------------------------------------------------------

def _forget(name: str) -> None:
    """HaloWebUI's own pushes stop using the adapter; its connect() registers the next one."""
    from . import remote, tg

    remote._state["adapters"].pop(name, None)
    if name == "telegram":
        tg._state["app"] = None


async def _turn_off(runner, platform) -> None:
    adapters = runner.adapters
    failed = runner._failed_platforms
    adapter = adapters.get(platform)
    if adapter is not None:
        cfg = getattr(runner.config, "platforms", {}).get(platform) or getattr(adapter, "config", None)
        # Claim, queue and pause with no await in between: the watcher never sees it unpaused.
        adapters.pop(platform, None)
        runner.delivery_router.adapters = adapters
        failed[platform] = runner._reconnect_queue_entry(platform, adapter, cfg, attempts=0, delay=0.0)
        runner._pause_failed_platform(platform, reason=PAUSE_REASON)
        _forget(platform.value)
        await runner._bounded_adapter_teardown(adapter, platform)
        logger.info("halowebui-teams: %s switched off from HaloWebUI", platform.value)
        return
    info = failed.get(platform)
    if info is not None and not info.get("paused"):
        runner._pause_failed_platform(platform, reason=PAUSE_REASON)
    _forget(platform.value)


def _turn_on(runner, platform, cfg) -> None:
    if platform in runner.adapters:
        return
    runner.config.platforms[platform] = cfg
    info = runner._failed_platforms.get(platform)
    if info is not None:
        info["config"] = cfg
        if not runner._resume_paused_platform(platform):
            info["next_retry"] = time.monotonic()
    else:
        runner._failed_platforms[platform] = runner._reconnect_queue_entry(
            platform, None, cfg, attempts=0, delay=0.0)
        runner._update_platform_runtime_status(
            platform.value, platform_state="retrying", error_code=None, error_message=None)
    runner._ensure_reconnect_watcher_running()
    logger.info("halowebui-teams: %s switched on from HaloWebUI", platform.value)


async def switch(name: str, on: bool) -> dict:
    platform = _platform(name)
    runner = _runner()
    if _restarting(runner):
        raise TeamError(409, "网关正在重启，等它回来再改")
    cfg = await asyncio.to_thread(write_switch, platform, on)
    if on:
        _turn_on(runner, platform, cfg)
    else:
        await _turn_off(runner, platform)
    return await get()


# --- restart ---------------------------------------------------------------------------------------

def restart() -> dict:
    runner = _runner()
    if _restarting(runner):
        raise TeamError(409, "网关已经在重启了")
    from gateway.restart import is_container_restart_context, is_gateway_supervisor_process

    # Same choice as /restart: under systemd exit 75 and let it start us again.
    via_service = is_gateway_supervisor_process() or is_container_restart_context()
    active = _active_work(runner)

    def go() -> None:
        try:
            runner.request_restart(detached=not via_service, via_service=via_service)
        except Exception:
            logger.exception("halowebui-teams: gateway restart from HaloWebUI failed")

    asyncio.get_running_loop().call_later(RESTART_DELAY, go)
    logger.info("halowebui-teams: gateway restart requested from HaloWebUI (active=%d)", active)
    return {"restarting": True, "active": active}
