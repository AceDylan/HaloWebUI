"""Hermes skills and plugins switched from HaloWebUI (extensions.py)."""

import subprocess

import pytest
import yaml

import halowebui_teams.extensions as ex
import halowebui_teams.gateway_ctl as ctl
from halowebui_teams.teams import TeamError

SKILLS = [
    {"name": "codex", "category": "runners", "description": "交给 Codex"},
    {"name": "video-studio", "category": "creative", "description": "做视频"},
]
PLUGINS = [  # (name, version, description, source, dir, key)
    ("halowebui-teams", "1", "协作台", "user", None, "halowebui-teams"),
    ("rtk-rewrite", "1", "改写命令", "user", None, "rtk-rewrite"),
    ("web-exa", "1", "Exa 搜索", "bundled", None, "web/exa"),
]


@pytest.fixture
def world(monkeypatch):
    import hermes_cli.plugins_cmd as plugins_cmd
    import tools.skills_tool as skills_tool

    monkeypatch.setattr(skills_tool, "_find_all_skills", lambda skip_disabled=False: [dict(s) for s in SKILLS])
    monkeypatch.setattr(plugins_cmd, "_discover_all_plugins", lambda: list(PLUGINS))
    path = ctl._config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump({
        "model": {"default": "x"},
        "skills": {"external_dirs": ["~/.agents/skills"], "disabled": ["video-studio"]},
        "plugins": {"enabled": ["halowebui-teams", "rtk-rewrite"], "disabled": []},
    }))
    yield path
    path.unlink(missing_ok=True)


def _config(path):
    return yaml.safe_load(path.read_text())


def test_snapshot_lists_skills_and_plugins_with_their_state(world):
    snap = ex.snapshot()
    assert {s["name"]: s["enabled"] for s in snap["skills"]} == {"codex": True, "video-studio": False}
    plugins = {p["name"]: p for p in snap["plugins"]}
    assert plugins["rtk-rewrite"]["enabled"] and plugins["rtk-rewrite"]["switchable"]
    assert plugins["halowebui-teams"]["switchable"] is False
    assert plugins["web/exa"]["enabled"] is False and plugins["web/exa"]["source"] == "bundled"
    assert snap["plugins_apply_on_restart"] is True


def test_a_skill_switch_keeps_the_rest_of_config(world):
    snap = ex.switch("skills", "video-studio", True)
    assert all(s["enabled"] for s in snap["skills"])
    snap = ex.switch("skills", "codex", False)
    cfg = _config(world)
    assert cfg["skills"] == {"external_dirs": ["~/.agents/skills"], "disabled": ["codex"]}
    assert cfg["model"] == {"default": "x"} and cfg["plugins"]["enabled"] == ["halowebui-teams", "rtk-rewrite"]
    assert {s["name"]: s["enabled"] for s in snap["skills"]} == {"codex": False, "video-studio": True}
    with pytest.raises(TeamError) as missing:
        ex.switch("skills", "no-such-skill", False)
    assert missing.value.status == 404
    with pytest.raises(TeamError) as bad:
        ex.switch("skills", "../etc", False)
    assert bad.value.status == 400


def test_a_plugin_goes_through_hermes_own_cli_without_the_tool_override(world, monkeypatch):
    calls = []

    def fake_run(command, **kwargs):
        calls.append(command)
        cfg = _config(world)
        name = command[-2] if command[-1].startswith("--") else command[-1]
        if "enable" in command:
            cfg["plugins"]["enabled"].append(name)
        else:
            cfg["plugins"]["enabled"].remove(name)
            cfg["plugins"]["disabled"].append(name)
        world.write_text(yaml.safe_dump(cfg))
        assert kwargs["stdin"] is subprocess.DEVNULL and kwargs["timeout"] == ex.CLI_TIMEOUT
        return subprocess.CompletedProcess(command, 0, "ok", "")

    monkeypatch.setattr(ex.subprocess, "run", fake_run)
    snap = ex.switch("plugins", "web/exa", True)
    assert calls[-1][-3:] == ["enable", "web/exa", "--no-allow-tool-override"]
    assert next(p for p in snap["plugins"] if p["name"] == "web/exa")["enabled"] is True
    ex.switch("plugins", "rtk-rewrite", False)
    assert calls[-1][-2:] == ["disable", "rtk-rewrite"]
    # already in that state: nothing run
    ex.switch("plugins", "rtk-rewrite", False)
    assert len(calls) == 2


def test_hermes_own_plugins_and_guards_are_never_switched_here(world, monkeypatch):
    monkeypatch.setattr(ex.subprocess, "run", lambda *a, **k: pytest.fail("ran the CLI"))
    with pytest.raises(TeamError) as locked:
        ex.switch("plugins", "halowebui-teams", False)
    assert locked.value.status == 400
    with pytest.raises(TeamError):
        ex.switch("tools", "x", False)


def test_a_refused_plugin_switch_says_why(world, monkeypatch):
    monkeypatch.setattr(ex.subprocess, "run", lambda command, **k: subprocess.CompletedProcess(
        command, 1, "", "\x1b[31mPlugin 'web/exa' needs consent\x1b[0m"))
    with pytest.raises(TeamError) as refused:
        ex.switch("plugins", "web/exa", True)
    assert refused.value.status == 409 and "needs consent" in refused.value.message
    assert "\x1b" not in refused.value.message and "hermes plugins enable" in refused.value.message
