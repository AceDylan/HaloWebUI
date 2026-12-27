"""提取画风: the 看图模型 turns the user's own reference pictures into a style card's text."""

import asyncio
import base64
import io
import json
import os
import tempfile
import uuid
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from open_webui.models.files import FileForm, Files
from open_webui.routers import image_studio
from open_webui.utils import chat, models, style_extract
from open_webui.utils.auth import get_verified_user

ANSWER = {"name": "暖调 水彩", "style": "透明水彩\n插画", "palette": "低饱和暖黄", "light": "", "avoid": 3}


def _picture(user_id, size=(2400, 1200), content_type="image/png", data=None):
    file_id = uuid.uuid4().hex
    path = os.path.join(tempfile.mkdtemp(prefix="halo-style-"), "p.png")
    if data is None:
        Image.new("RGB", size, "orange").save(path)
    else:
        with open(path, "wb") as f:
            f.write(data)
    Files.insert_new_file(
        user_id,
        FileForm(id=file_id, filename="p.png", path=path, data={}, meta={"name": "p.png", "content_type": content_type}),
    )
    return file_id


@pytest.fixture
def studio(monkeypatch):
    """The endpoint for one user, with a 看图模型 that answers ``state.answer``."""
    state = SimpleNamespace(answer=json.dumps(ANSWER, ensure_ascii=False), asked=[], user=f"style-{uuid.uuid4().hex[:8]}")

    async def complete(request, form_data, user, bypass_filter=False):
        state.asked.append(form_data)
        if isinstance(state.answer, Exception):
            raise state.answer
        if state.answer is None:
            await asyncio.sleep(5)
        return {"choices": [{"message": {"content": state.answer}}]}

    async def no_models(request, user=None):
        return []

    monkeypatch.setattr(chat, "generate_chat_completion", complete)
    monkeypatch.setattr(models, "get_all_models", no_models)
    app = FastAPI()
    app.state.config = SimpleNamespace(VISION_FALLBACK_MODEL="看图")
    app.include_router(image_studio.router, prefix="/s")
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id=state.user, role="user")
    state.config = app.state.config
    client = TestClient(app)
    state.post = lambda *ids: client.post("/s/style-extract", json={"file_ids": list(ids)})
    return state


def test_the_answer_becomes_the_cards_text(studio):
    first, second = _picture(studio.user), _picture(studio.user, size=(64, 64))
    studio.answer = f"好的：\n```json\n{studio.answer}\n```"
    got = studio.post(first, second, first)
    assert got.status_code == 200
    # one line each, the empty and the malformed ones left out
    assert got.json() == {"name": "暖调 水彩", "description": "画风：透明水彩 插画\n配色：低饱和暖黄"}

    [asked] = studio.asked
    assert asked["model"] == "看图" and asked["stream"] is False
    text, *pictures = asked["messages"][0]["content"]
    assert "不写画了什么" in text["text"]
    urls = [p["image_url"]["url"] for p in pictures]
    assert [u.split(";")[0] for u in urls] == ["data:image/webp", "data:image/png"]  # each picture once
    with Image.open(io.BytesIO(base64.b64decode(urls[0].split(",")[1]))) as sent:
        assert sent.size == (style_extract.MAX_SIDE, style_extract.MAX_SIDE // 2)


def test_only_the_users_own_pictures_are_read(studio):
    assert studio.post(_picture("someone-else")).status_code == 404
    assert studio.post("missing").status_code == 404
    assert studio.post(_picture(studio.user, content_type="text/plain", data=b"notes")).status_code == 422
    assert studio.post().status_code == 422
    assert studio.post(*"abcde").status_code == 422
    assert studio.asked == []


def test_without_a_vision_model_it_says_where_to_choose_one(studio):
    studio.config.VISION_FALLBACK_MODEL = " "
    got = studio.post(_picture(studio.user))
    assert got.status_code == 400 and "看图模型" in got.json()["detail"]


@pytest.mark.parametrize("answer", [RuntimeError("upstream key=secret"), "我看不了图片", '{"name": "空"}'])
def test_a_useless_answer_is_a_failure_without_upstream_details(studio, answer):
    studio.answer = answer
    got = studio.post(_picture(studio.user))
    assert got.status_code == 502 and "secret" not in got.text


def test_a_silent_model_times_out(studio, monkeypatch):
    monkeypatch.setattr(style_extract, "TIMEOUT_SECONDS", 0.05)
    studio.answer = None
    assert studio.post(_picture(studio.user)).status_code == 504
