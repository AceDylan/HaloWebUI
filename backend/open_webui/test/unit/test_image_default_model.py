"""默认生图模型 (utils/image_default_model.py): where it applies and what Hermes gets."""

import asyncio
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from open_webui.routers.images import GenerateImageForm  # noqa: E402
from open_webui.utils import image_default_model as idm  # noqa: E402

GEMINI = "modelref::gemini::personal::id:17d19850::gemini-nano-banana-3"
GPT = "modelref::openai::personal::id:c153e2d2::gpt-image"
DALLE = "modelref::openai::personal::id:c153e2d2::dall-e-3"


class _User:
    id = "u1"
    role = "admin"

    def __init__(self, model=""):
        self.settings = {idm.SETTING_KEY: {"model": model}} if model else {}


def test_hermes_gets_google_with_the_model_offiagy_as_is_and_gpt_image_otherwise():
    assert idm.hermes_engine(GEMINI) == ("google", "gemini-nano-banana-3")
    assert idm.hermes_engine("offiagy-image") == ("offiagy", "")
    assert idm.hermes_engine(GPT) == ("gpt-image", "")
    assert idm.hermes_engine("") == ("gpt-image", "")
    assert idm.hermes_engine(DALLE) == ("gpt-image", "")
    assert idm.hermes_has_route(GEMINI) and idm.hermes_has_route(GPT) and idm.hermes_has_route("")
    assert not idm.hermes_has_route(DALLE)


def test_the_chat_tool_names_the_default():
    assert idm.engine_label("") == "gpt-image"
    assert idm.engine_label(GEMINI) == "Google (gemini-nano-banana-3)"
    assert idm.engine_label(GPT) == "gpt-image"


def test_a_request_without_a_model_gets_the_default_and_a_picked_one_is_kept(monkeypatch):
    monkeypatch.setattr(idm, "current", lambda user: GEMINI)
    assert idm.with_default(GenerateImageForm(prompt="猫"), _User()).model == GEMINI
    assert idm.with_default(GenerateImageForm(prompt="猫", model=GPT), _User()).model == GPT
    picked = GenerateImageForm(prompt="猫", model_ref={"provider": "openai"})
    assert idm.with_default(picked, _User()).model is None
    monkeypatch.setattr(idm, "current", lambda user: "")
    assert idm.with_default(GenerateImageForm(prompt="猫"), _User()).model is None


def test_configured_reads_the_user_setting():
    assert idm.configured(_User(GEMINI)) == GEMINI
    assert idm.configured(_User()) == ""


def test_engine_model_finds_the_studio_model_behind_an_engine(monkeypatch):
    options = [
        {"id": DALLE, "name": "dall-e-3", "connection": "cch", "provider": "openai"},
        {"id": GPT, "name": "gpt-image", "connection": "cch", "provider": "openai"},
        {"id": GEMINI, "name": "gemini-nano-banana-3", "connection": "cpa", "provider": "gemini"},
    ]

    async def candidates(request, user):
        return options

    monkeypatch.setattr(idm, "candidates", candidates)
    run = lambda engine: asyncio.run(idm.engine_model(None, _User(), engine))  # noqa: E731
    assert run("gpt-image") == GPT
    assert run("google") == GEMINI
    assert run("offiagy") == "offiagy-image"
    assert run("flux") is None
    options[:] = options[:2]
    assert run("google") is None


def test_the_engine_argument_names_the_users_default(monkeypatch):
    monkeypatch.setattr(idm, "current", lambda user: GEMINI)
    param = idm.engine_param(_User(), offiagy=False)
    assert param["enum"] == ["gpt-image", "google"]
    assert "default image model (Google (gemini-nano-banana-3)" in param["description"]
    assert idm.engine_param(_User(), offiagy=True)["enum"][-1] == "offiagy"
