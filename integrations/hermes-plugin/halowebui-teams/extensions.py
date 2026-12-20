"""Hermes skills and plugins switched on and off from HaloWebUI's 「消息网关」 settings section.

  GET  /v1/halo-teams/gateway/extensions                                   skills and plugins
  POST /v1/halo-teams/gateway/extensions/{skills|plugins}/{name}/{enable|disable}

A skill is switched in config.yaml ``skills.disabled`` (what ``hermes skills`` writes); the next
turn already sees it. A plugin goes through ``hermes plugins enable|disable`` itself, so its key
resolution, legacy names and the privileged tool-override grant stay Hermes' own: from here a
plugin is never granted that override, and one that wants a consent screen answers with the
CLI's refusal. Plugins load when the gateway starts: a switch takes effect on the next restart.

The plugins that carry HaloWebUI itself and the guards that keep runs and the vault safe are
never switched from here (``LOCKED_PLUGINS``).
"""

from __future__ import annotations

import os
import re
import subprocess
from typing import Any

from .teams import TeamError

LOCKED_PLUGINS = frozenset({"halowebui-teams", "halowebui-run-guard", "vault-write-guard"})
_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}")
CLI_TIMEOUT = 60
OUTPUT_MAX = 300
_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


def _check_name(name: str) -> str:
    name = str(name or "").strip()
    if not _NAME.fullmatch(name) or ".." in name:
        raise TeamError(400, "名称不合法")
    return name


def _names(value: Any) -> list[str]:
    return [str(item).strip() for item in value if str(item).strip()] if isinstance(value, list) else []


# --- skills ------------------------------------------------------------------------------------------

def _skills(raw: dict) -> list[dict]:
    from tools.skills_tool import _find_all_skills

    cfg = raw.get("skills") if isinstance(raw.get("skills"), dict) else {}
    disabled = set(_names(cfg.get("disabled")))
    rows = []
    for skill in _find_all_skills(skip_disabled=True):
        name = str(skill.get("name") or "").strip()
        if name:
            rows.append({
                "name": name,
                "category": str(skill.get("category") or "").strip(),
                "description": str(skill.get("description") or "").strip()[:300],
                "enabled": name not in disabled,
            })
    return sorted(rows, key=lambda row: (row["category"], row["name"]))


def switch_skill(name: str, on: bool) -> dict:
    from .gateway_ctl import _read_raw, _write_raw, config_lock

    name = _check_name(name)
    with config_lock():
        raw = _read_raw()
        if not any(row["name"] == name for row in _skills(raw)):
            raise TeamError(404, f"没有这个技能：{name[:60]}")
        cfg = raw.get("skills") if isinstance(raw.get("skills"), dict) else {}
        disabled = set(_names(cfg.get("disabled")))
        if (name in disabled) == (not on):
            return snapshot(raw)
        disabled = disabled - {name} if on else disabled | {name}
        raw["skills"] = {**cfg, "disabled": sorted(disabled)}
        _write_raw(raw)
        return snapshot(raw)


# --- plugins -----------------------------------------------------------------------------------------

def _plugins(raw: dict) -> list[dict]:
    from hermes_cli.plugins_cmd import _discover_all_plugins, _plugin_status

    cfg = raw.get("plugins") if isinstance(raw.get("plugins"), dict) else {}
    enabled, disabled = set(_names(cfg.get("enabled"))), set(_names(cfg.get("disabled")))
    rows = []
    for name, _version, description, source, _dir, key in _discover_all_plugins():
        status = _plugin_status(name, enabled, disabled, key=key)
        rows.append({
            "name": key or name,
            "description": str(description or "").strip()[:300],
            "source": "bundled" if source == "bundled" else "user",
            "enabled": status == "enabled",
            "switchable": not ({name, key} & LOCKED_PLUGINS),
        })
    return sorted(rows, key=lambda row: (not row["enabled"], row["source"] != "user", row["name"]))


def _hermes_cli() -> list[str]:
    import sys

    return [sys.executable, "-m", "hermes_cli.main"]


def _cli_message(text: str) -> str:
    lines = [_ANSI.sub("", line).strip() for line in (text or "").splitlines()]
    message = " ".join(line for line in lines if line)
    return message if len(message) <= OUTPUT_MAX else message[: OUTPUT_MAX - 1] + "…"


def switch_plugin(name: str, on: bool) -> dict:
    from .gateway_ctl import _read_raw

    name = _check_name(name)
    plugins = _plugins(_read_raw())
    row = next((row for row in plugins if row["name"] == name), None)
    if row is None:
        raise TeamError(404, f"没有这个插件：{name[:60]}")
    if not row["switchable"]:
        raise TeamError(400, "这个插件承载 HaloWebUI 或守护任务与笔记库，不能在这里关")
    if row["enabled"] == on:
        return snapshot(_read_raw())
    command = [*_hermes_cli(), "plugins", "enable" if on else "disable", name]
    if on:
        command.append("--no-allow-tool-override")
    env = {**os.environ, "NO_COLOR": "1", "TERM": "dumb"}
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=CLI_TIMEOUT,
                              stdin=subprocess.DEVNULL, env=env, check=False)
    except subprocess.TimeoutExpired:
        raise TeamError(504, "Hermes 插件命令超时，没有改动") from None
    after = _read_raw()
    now = next((item for item in _plugins(after) if item["name"] == name), None)
    if done.returncode != 0 or now is None or now["enabled"] != on:
        reason = _cli_message(done.stderr or done.stdout) or f"退出码 {done.returncode}"
        raise TeamError(409, f"Hermes 没有{'启用' if on else '停用'}这个插件：{reason}"
                             + ("（需要授权的插件请在终端运行 hermes plugins enable）" if on else ""))
    return snapshot(after)


# --- both --------------------------------------------------------------------------------------------

def snapshot(raw: dict | None = None) -> dict:
    from .gateway_ctl import _read_raw

    raw = _read_raw() if raw is None else raw
    return {"skills": _skills(raw), "plugins": _plugins(raw), "plugins_apply_on_restart": True}


def switch(kind: str, name: str, on: bool) -> dict:
    if kind == "skills":
        return switch_skill(name, on)
    if kind == "plugins":
        return switch_plugin(name, on)
    raise TeamError(404, "只能切换技能或插件")
