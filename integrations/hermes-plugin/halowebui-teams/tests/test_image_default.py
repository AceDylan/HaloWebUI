"""「默认生图模型」 on Hermes (image_default.py): kept in config.yaml, read by image_generate."""

import os

import pytest
import yaml

import halowebui_teams.image_default as image_default
from halowebui_teams.teams import TeamError


@pytest.fixture
def config(monkeypatch):
    from hermes_cli.config import get_config_path
    from tools import image_generation_tool as tool

    path = get_config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump({"image_gen": {"provider": "openai", "model": "gpt-image-2-auto"},
                                    "agent": {"max_turns": 9}}), encoding="utf-8")
    monkeypatch.setattr(tool, "_google_available", lambda: True)
    monkeypatch.setattr(tool, "_offiagy_image_command", lambda: None)
    yield path
    path.unlink()


def test_put_keeps_the_engine_and_the_rest_of_the_file(config):
    out = image_default.put({"engine": "google", "google_model": "gemini-nano-banana-3"})
    raw = yaml.safe_load(config.read_text())
    assert raw["image_gen"]["default_engine"] == "google"
    assert raw["image_gen"]["google"] == {"model": "gemini-nano-banana-3"}
    assert raw["image_gen"]["provider"] == "openai" and raw["agent"] == {"max_turns": 9}
    assert oct(os.stat(config).st_mode & 0o777) == "0o600"
    assert out["engines"] == ["gpt-image", "google"]
    assert out["google_model"] == "gemini-nano-banana-3"
    image_default.put({"engine": "gpt-image"})
    assert yaml.safe_load(config.read_text())["image_gen"]["default_engine"] == "gpt-image"


def test_engines_that_cannot_run_here_are_refused(config, monkeypatch):
    with pytest.raises(TeamError) as exc:
        image_default.put({"engine": "offiagy"})
    assert exc.value.status == 400 and "offiagy" in str(exc.value)
    with pytest.raises(TeamError):
        image_default.put({"engine": "dall-e"})
    with pytest.raises(TeamError):
        image_default.put({"engine": "google", "google_model": "../etc"})
    assert "default_engine" not in yaml.safe_load(config.read_text())["image_gen"]
