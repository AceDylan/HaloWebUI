"""「Runner」 settings (runner_settings.py): each runner's own configuration file is what the page shows and
writes; what can be picked comes from the runners."""

import json
import os
import tomllib

import pytest

import halowebui_teams.runner_settings as rs
from halowebui_teams import runners
from halowebui_teams.teams import TeamError

EFFORTS = ["low", "medium", "high", "xhigh", "max"]
HANDSHAKE = {"models": [
    {"value": "default", "resolvedModel": "claude-opus-5-6", "displayName": "Default", "supportedEffortLevels": EFFORTS},
    {"value": "opus", "resolvedModel": "claude-opus-5-6", "displayName": "Opus 5.6", "supportedEffortLevels": EFFORTS},
    {"value": "claude-opus-5-5", "resolvedModel": "claude-opus-5-5", "displayName": "Opus 5.5",
     "supportedEffortLevels": EFFORTS},
    {"value": "claude-haiku-4-5", "resolvedModel": "claude-haiku-4-5", "displayName": "Haiku 4.5"},
]}
CODEX = """# mine
model_provider = "openai"
model = "gpt-6.3-astra"  # picked by hand
model_reasoning_effort = "high"

[features]
model = "not this one"
"""


@pytest.fixture
def files(tmp_path, monkeypatch):
    """Every runner's settings in a throwaway place, and canned model lists."""
    official, overlay = tmp_path / "official.json", tmp_path / "overlay.json"
    official.write_text(json.dumps({"env": {"KEEP": "1"}, "model": "opus", "effortLevel": "high", "theme": "dark",
                                    "modelSettings": {"claude-opus-5-6": {"effortLevel": "high", "autoCompactWindow": 400000}}}))
    relays = {}
    for name, model in (("cchclaude", "claude-opus-5-5[1m]"), ("anyclaude", "gemini-4-neon-cc-format")):
        relays[name] = tmp_path / f"{name}.json"
        relays[name].write_text(json.dumps({"env": {"ANTHROPIC_MODEL": model, "ANTHROPIC_AUTH_TOKEN": "sk-secret"},
                                            "effortLevel": "high"}))
        relays[name].chmod(0o600)
    codex, override = tmp_path / "config.toml", tmp_path / "runners.json"
    codex.write_text(CODEX)
    override.write_text(json.dumps({"kinds": {"ui": "agy"}}))
    agy = tmp_path / "agy.json"
    agy.write_text(json.dumps({"model": "Gemini 4 Neon (XHigh)"}))
    monkeypatch.setattr(rs, "OFFICIAL_SETTINGS", official)
    monkeypatch.setattr(rs, "RECLAUDE_OVERLAY", overlay)
    monkeypatch.setattr(rs, "_relay_file", lambda name: relays[name])
    monkeypatch.setattr(runners, "CODEX_CONFIG", codex)
    monkeypatch.setattr(runners, "OVERRIDE_FILE", override)
    monkeypatch.setattr(runners, "AGY_SETTINGS", agy)
    monkeypatch.setattr(rs, "_catalogs", {})
    monkeypatch.setattr(rs, "_claude_models", lambda: rs._parse_claude_models(HANDSHAKE))
    monkeypatch.setattr(rs, "_codex_models", lambda: [
        {"id": "gpt-6.3-astra", "name": "GPT-6.3-Astra", "efforts": ["low", "high", "ultra"], "default_effort": "low"},
        {"id": "gpt-6-luna", "name": "GPT-6-Luna", "efforts": ["low", "high"], "default_effort": "low"}])
    many = [f"vendor/model-{i}" for i in range(60)]
    monkeypatch.setattr(rs, "_relay_models", lambda name: rs._model_ids(
        [*many, "claude-opus-5-5", "claude-chat", "claude-opus-5[1m]", "GPT 6 (High)"]
        if name == "cchclaude" else ["claude-opus-5-5", "gemini-4-neon"]))
    monkeypatch.setattr(rs, "_agy_models", lambda: rs._model_ids([*many, "gemini-chat"]))
    monkeypatch.setattr(rs, "_agy_on_gateway", lambda: True)
    monkeypatch.setattr(rs, "_usual_names", lambda: {"claude-chat", "gemini-chat"})
    monkeypatch.setattr(runners, "offiagy_models", lambda *, force=False: [
        {"id": "gemini-4-neon-high", "name": "Gemini Neon (High)"}, {"id": "gemini-4-neon-low", "name": "Gemini Neon (Low)"},
        {"id": "gemini-pro-orchestrator", "name": "Orchestrator (Carbon)"}])
    synced = []
    monkeypatch.setattr(rs, "_sync_reclaude", lambda: synced.append(1))
    return {"official": official, "overlay": overlay, "codex": codex, "override": override, "synced": synced, **relays}


def rows(data=None):
    return {row["name"]: row for row in (data or rs.get())["runners"]}


def read(path):
    return json.loads(path.read_text())


def test_page_shows_what_each_runner_would_start_with(files):
    got = rows()
    assert list(got) == list(rs.NAMES)
    now = {name: (row["model"], row["effort"]) for name, row in got.items()}
    assert now == {"officlaude": ("opus", "high"), "reclaude": ("opus", "high"), "cchclaude": ("claude-opus-5-5", "high"),
                   "anyclaude": ("gemini-4-neon-cc-format", "high"), "codex": ("gpt-6.3-astra", "high"),
                   "offiagy": ("", ""), "agy": ("", "")}
    assert got["reclaude"]["follow"] is True and got["officlaude"]["resolved"] == "claude-opus-5-6"
    assert got["cchclaude"]["long_context"] is True and got["anyclaude"]["long_context"] is False
    assert "Gemini 4 Neon (XHigh)" in got["offiagy"]["default_model"] and got["codex"]["default_model"] is None
    assert "sk-secret" not in json.dumps(got)


def test_choices_come_from_the_runners(files):
    got = rows()
    models = {name: {m["id"]: m for m in row["models"]} for name, row in got.items()}
    # Claude Code's own picker; "max" is not offered (it would not be kept), and Haiku 4.5 has no efforts
    assert list(models["officlaude"]) == ["opus", "claude-opus-5-5", "claude-haiku-4-5"]
    assert models["officlaude"]["opus"]["efforts"] == ["low", "medium", "high", "xhigh"]
    assert models["officlaude"]["claude-haiku-4-5"]["efforts"] == []
    assert models["codex"]["gpt-6.3-astra"]["efforts"] == ["low", "high", "ultra"]
    # a long relay list: the usual names first, everything else by search; odd names are left out
    assert [m for m, row in models["cchclaude"].items() if row["common"]] == ["claude-opus-5-5", "claude-chat"]
    assert len(models["cchclaude"]) == 63 and "GPT 6 (High)" not in models["cchclaude"]
    # a short one is shown whole, with the model set by hand on top
    assert [m for m, row in models["anyclaude"].items() if row["common"]] == [
        "gemini-4-neon-cc-format", "claude-opus-5-5", "gemini-4-neon"]
    # AGY's efforts are part of its model ids
    assert models["offiagy"]["gemini-4-neon"]["efforts"] == ["low", "high"]
    assert models["offiagy"]["gemini-pro-orchestrator"]["efforts"] == []


def test_a_list_that_cannot_be_read_only_affects_its_runner(files, monkeypatch):
    def fail():
        raise OSError("codex missing")

    monkeypatch.setattr(rs, "_codex_models", fail)
    got = rows()
    assert "codex missing" in got["codex"]["error"] and got["officlaude"]["error"] == ""
    assert [m["id"] for m in got["codex"]["models"]] == ["gpt-6.3-astra"] and got["codex"]["model"] == "gpt-6.3-astra"


def test_official_claude_is_saved_per_model_and_reclaude_follows(files):
    out = rows(rs.save({"officlaude": {"model": "claude-opus-5-5", "effort": "xhigh", "was": {"model": "opus", "effort": "high"}}}))
    data = read(files["official"])
    assert data["model"] == "claude-opus-5-5" and data["effortLevel"] == "xhigh"
    assert data["modelSettings"]["claude-opus-5-5"] == {"autoCompactWindow": "auto", "effortLevel": "xhigh"}
    assert data["modelSettings"]["claude-opus-5-6"] == {"effortLevel": "high", "autoCompactWindow": 400000}
    assert data["env"] == {"KEEP": "1"} and data["theme"] == "dark"
    assert (out["reclaude"]["model"], out["reclaude"]["effort"]) == ("claude-opus-5-5", "xhigh") and files["synced"]
    # an alias is saved as such, its effort under the model it stands for
    rs.save({"officlaude": {"model": "opus", "effort": "low"}})
    assert read(files["official"])["modelSettings"]["claude-opus-5-6"] == {"effortLevel": "low", "autoCompactWindow": 400000}
    # Claude Code's defaults: the keys go away, the window stays
    rs.save({"officlaude": {"model": "", "effort": ""}})
    data = read(files["official"])
    assert "model" not in data and "effortLevel" not in data
    assert data["modelSettings"]["claude-opus-5-6"] == {"autoCompactWindow": 400000}


def test_reclaude_can_be_set_apart_and_follow_again(files):
    before = files["official"].read_text()
    out = rows(rs.save({"reclaude": {"model": "claude-opus-5-5", "effort": "low", "follow": False,
                                     "was": {"model": "opus", "effort": "high", "follow": True}}}))
    assert out["reclaude"]["follow"] is False and out["reclaude"]["model"] == "claude-opus-5-5"
    assert out["officlaude"]["model"] == "opus" and files["official"].read_text() == before
    assert read(files["overlay"])["modelSettings"] == {"claude-opus-5-5": {"effortLevel": "low"}}
    assert rs.claude_effort("reclaude", "claude-opus-5-5") == "low" and rs.claude_effort("officlaude", "claude-opus-5-6") == "high"
    out = rows(rs.save({"reclaude": {"follow": True}}))
    assert out["reclaude"]["follow"] is True and not files["overlay"].exists()
    assert len(files["synced"]) == 2


def test_relay_settings_keep_their_key_mode_and_window(files):
    rs.save({"cchclaude": {"model": "claude-chat", "effort": "low", "long_context": True},
             "anyclaude": {"model": "gemini-4-neon", "effort": "", "long_context": False}})
    cch, other = read(files["cchclaude"]), read(files["anyclaude"])
    assert cch["env"] == {"ANTHROPIC_MODEL": "claude-chat[1m]", "ANTHROPIC_AUTH_TOKEN": "sk-secret"}
    assert cch["effortLevel"] == "low" and other["env"]["ANTHROPIC_MODEL"] == "gemini-4-neon" and "effortLevel" not in other
    assert os.stat(files["cchclaude"]).st_mode & 0o777 == 0o600
    assert not files["synced"]


def test_codex_changes_only_its_two_lines(files):
    rs.save({"codex": {"model": "gpt-6-luna", "effort": "low"}})
    text = files["codex"].read_text()
    assert text == CODEX.replace('model = "gpt-6.3-astra"  # picked by hand', 'model = "gpt-6-luna"').replace('"high"', '"low"')
    rs.save({"codex": {"model": "gpt-6-luna", "effort": ""}})
    assert "model_reasoning_effort" not in tomllib.loads(files["codex"].read_text())
    rs.save({"codex": {"model": "gpt-6-luna", "effort": "high"}})
    assert tomllib.loads(files["codex"].read_text())["model_reasoning_effort"] == "high"


def test_agy_runners_share_the_override_file(files):
    out = rows(rs.save({"offiagy": {"model": "gemini-4-neon", "effort": "high"},
                        "agy": {"model": "vendor/model-3", "effort": "xhigh"}}))
    assert read(files["override"]) == {"kinds": {"ui": "agy"}, "offiagy_model": "gemini-4-neon-high",
                                       "agy_model": "vendor/model-3", "agy_effort": "xhigh"}
    assert (out["offiagy"]["model"], out["offiagy"]["effort"]) == ("gemini-4-neon", "high")
    rs.save({"offiagy": {"model": "", "effort": ""}, "agy": {"model": "", "effort": ""}})
    assert read(files["override"]) == {"kinds": {"ui": "agy"}}


@pytest.mark.parametrize("changes,status,words", [
    ({}, 400, "没有要保存"),
    ({"hermes": {"model": "x"}}, 400, "不认识"),
    ({"codex": {"model": "gpt-6-luna", "effort": "ultra"}}, 400, "low / high"),
    ({"codex": {"model": "", "effort": ""}}, 400, "要选一个模型"),
    ({"officlaude": {"model": "opus", "effort": "max"}}, 400, "只能是"),
    ({"cchclaude": {"model": "--evil flag", "effort": ""}}, 400, "不是合法"),
    ({"offiagy": {"model": "gemini-4-neon", "effort": ""}}, 400, "要选一个思考强度"),
    ({"officlaude": {"model": "opus", "effort": "low", "was": {"model": "sonnet", "effort": "high"}}}, 409, "别处改过"),
])
def test_refused_changes_write_nothing(files, changes, status, words):
    before = {k: p.read_text() for k, p in files.items() if k not in ("synced", "overlay")}
    # a good change beside the bad one is not saved either
    batch = {**changes, "anyclaude": {"model": "gemini-4-neon", "effort": "low"}} if changes else changes
    with pytest.raises(TeamError) as exc:
        rs.save(batch)
    assert exc.value.status == status and words in exc.value.message
    assert {k: p.read_text() for k, p in files.items() if k not in ("synced", "overlay")} == before


def test_broken_settings_file_is_never_replaced(files):
    files["official"].write_text("{broken")
    with pytest.raises(TeamError):
        rs.save({"officlaude": {"model": "opus", "effort": "low"}})
    assert files["official"].read_text() == "{broken"


def test_lists_are_cached_and_a_failed_refresh_keeps_the_last_one(files, monkeypatch):
    calls = []

    def models():
        calls.append(1)
        if len(calls) > 1:
            raise OSError("down")
        return [{"id": "gpt-6-luna", "name": "Luna", "efforts": ["low"], "default_effort": "low"}]

    monkeypatch.setattr(rs, "_codex_models", models)
    rs.get(), rs.get()
    assert len(calls) == 1
    row = rows(rs.get(refresh=True))["codex"]
    assert len(calls) == 2 and "down" in row["error"] and "gpt-6-luna" in [m["id"] for m in row["models"]]


def test_handshake_talks_to_the_wrapper(tmp_path, monkeypatch):
    fake = tmp_path / "officlaude"
    fake.write_text("#!/bin/sh\nread line\necho 'noise'\necho '{\"type\":\"system\"}'\ncat <<'X'\n"
                    + json.dumps({"type": "control_response", "response": {"response": HANDSHAKE}}) + "\nX\nsleep 30\n")
    fake.chmod(0o755)
    monkeypatch.setattr(runners, "_which", lambda command: str(fake))
    assert [m["id"] for m in rs._claude_models()] == ["default", "opus", "claude-opus-5-5", "claude-haiku-4-5"]
