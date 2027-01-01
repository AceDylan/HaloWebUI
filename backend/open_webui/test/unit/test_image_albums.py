"""画册: the gallery's pictures sorted by theme (utils/image_albums.py and its endpoints)."""

import asyncio
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

_TMP = Path(tempfile.mkdtemp(prefix="halo-image-albums-test-"))
os.environ.setdefault("DATA_DIR", str(_TMP))
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP}/webui.db")
os.environ.setdefault("WEBUI_SECRET_KEY", "image-albums-test-secret")
os.environ.setdefault("HALO_RUNTIME_MIGRATION_DONE", "true")

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from typing import get_args  # noqa: E402

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import open_webui.config  # noqa: E402,F401  (runs the Alembic migrations)
from open_webui.models.image_studio import ImageStudioItemForm, ImageStudioItems  # noqa: E402
from open_webui.routers import image_studio  # noqa: E402
from open_webui.utils import image_albums  # noqa: E402
from open_webui.utils.auth import get_verified_user  # noqa: E402


def _client(user_id: str) -> TestClient:
    app = FastAPI()
    app.include_router(image_studio.router, prefix="/api/v1/image-studio")
    app.state.config = SimpleNamespace(TASK_MODEL_EXTERNAL="")
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id=user_id, role="user")
    return TestClient(app)


def _file(user_id: str, *pictures: tuple[str, str]):
    ImageStudioItems.upsert_items(user_id, [
        ImageStudioItemForm(id=id_, kind="gallery", data={"id": id_, "url": f"/{id_}", "prompt": prompt, "createdAt": 1000 + i})
        for i, (id_, prompt) in enumerate(pictures)
    ])


def test_the_router_and_the_albums_name_the_same_themes():
    assert set(get_args(image_studio.AlbumId)) == set(image_albums.NAMES)


def test_words_give_every_picture_a_theme_at_once():
    guess = image_albums.guess
    assert guess({"prompt": "白衣剑客御剑飞过云海，仙侠风"}) == "sword"
    assert guess({"prompt": "一只橘猫趴在窗台上"}) == "pets"
    assert guess({"title": "养猫信息图", "prompt": "把养猫要点画成信息图"}) == "info"
    assert guess({"prompt": "一团说不清的颜色"}) == guess({}) == "art"


def test_what_was_kept_wins_over_the_words_and_nonsense_does_not():
    assert image_albums.album_of({"prompt": "橘猫", "album": "food"}) == "food"
    assert image_albums.album_of({"prompt": "橘猫", "album": "nope"}) == "pets"


def test_the_models_answer_is_taken_picture_by_picture():
    items = [("a", {}), ("b", {}), ("c", {})]
    assert image_albums.read_answer({"1": "pets", "2": "没有这个", "9": "info"}, items) == {"a": "pets"}
    assert image_albums.read_answer(["pets"], items) == {}


def test_albums_count_page_and_move(monkeypatch):
    _file("albums-u1", ("p1", "橘猫"), ("p2", "黑猫"), ("p3", "雪山风景"))
    _file("albums-u2", ("q1", "橘猫"))
    client = _client("albums-u1")
    found = client.get("/api/v1/image-studio/albums").json()
    by_id = {a["id"]: a for a in found["albums"]}
    assert (by_id["pets"]["count"], by_id["land"]["count"]) == (2, 1)
    assert by_id["pets"]["recent"] == [{"id": "p2", "url": "/p2"}, {"id": "p1", "url": "/p1"}]
    assert found["unsorted"] == 3

    # no task model: the words stand, and the pictures are asked about another time
    assert client.post("/api/v1/image-studio/albums/sort").json() == {"sorted": 0, "left": 3}

    async def answer(request, user, items):
        assert [i for i, _ in items] == ["p3", "p2", "p1"]
        return {"p3": "art", "p2": "pets"}

    monkeypatch.setattr(image_albums, "ask_model", answer)
    assert client.post("/api/v1/image-studio/albums/sort").json() == {"sorted": 2, "left": 1}

    assert client.patch("/api/v1/image-studio/items/p1/album", json={"album": "food"}).json() is True
    assert client.patch("/api/v1/image-studio/items/q1/album", json={"album": "food"}).json() is False
    assert client.patch("/api/v1/image-studio/items/p1/album", json={"album": "x"}).status_code == 422

    def page(album):
        return [i["id"] for i in client.get(f"/api/v1/image-studio/items/page?kind=gallery&album={album}").json()["items"]]

    assert (page("pets"), page("art"), page("food"), page("land")) == (["p2"], ["p3"], ["p1"], [])
    assert client.post("/api/v1/image-studio/albums/sort").json() == {"sorted": 0, "left": 0}


def test_a_model_that_fails_changes_nothing(monkeypatch):
    from open_webui.utils import chat

    async def broken(*_args, **_kwargs):
        raise RuntimeError("upstream")

    monkeypatch.setattr(chat, "generate_chat_completion", broken)
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(config=SimpleNamespace(TASK_MODEL_EXTERNAL="m"))),
        state=SimpleNamespace(MODELS={"m": {}}),
    )
    assert asyncio.run(image_albums.ask_model(request, None, [("a", {"prompt": "猫"})])) is None
