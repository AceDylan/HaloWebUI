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


def _pick(user_id: str, client: TestClient, n: int, won: str, prompt: str = "白衣剑客御剑"):
    a, b = f"{won}-{prompt[:2]}-{n}-a", f"{won}-{prompt[:2]}-{n}-b"
    _file(user_id, (a, prompt), (b, prompt))
    other = "gemini" if won == "gpt" else "gpt"
    shown = [{"id": a, "model": won}, {"id": b, "model": other}]
    return client.post("/api/v1/image-studio/compare-picks", json={"row": f"row-{won}-{prompt[:2]}-{n}", "shown": shown, "won": a})


def test_what_is_picked_blind_is_counted_by_theme_and_says_so_only_when_it_is_clear():
    user = "taste-user"
    client = _client(user)
    taste = lambda: client.get("/api/v1/image-studio/taste").json()["themes"]  # noqa: E731
    assert taste() == []
    for n in range(7):
        assert _pick(user, client, n, "gpt").json() == {"kept": 2}
    assert taste() == []  # seven rows are too few
    assert _pick(user, client, 7, "gemini").status_code == 200
    assert taste() == [{"album": "sword", "name": "仙侠剑客", "model": "gpt", "shown": 8, "won": 7}]
    # another theme is counted on its own, and another account sees nothing of it
    _pick(user, client, 0, "gemini", "一只橘猫")
    assert [row["album"] for row in taste()] == ["sword"]
    assert _client("taste-other").get("/api/v1/image-studio/taste").json() == {"themes": []}


def test_a_pick_changes_only_the_users_own_pictures_and_nothing_else_about_them():
    user = "taste-own"
    _file(user, ("own-1", "一只橘猫"), ("own-2", "一只橘猫"))
    _file("taste-someone", ("own-1", "一只橘猫"))
    client = _client(user)
    shown = [{"id": "own-1", "model": "gpt"}, {"id": "gone", "model": "gemini"}]
    assert client.post("/api/v1/image-studio/compare-picks", json={"row": "r", "shown": shown, "won": None}).json() == {"kept": 1}
    mine = ImageStudioItems.get_item(user, "own-1").data
    assert mine["compare"] == {"row": "r", "model": "gpt", "won": False} and mine["prompt"] == "一只橘猫"
    assert "compare" not in ImageStudioItems.get_item("taste-someone", "own-1").data
    assert client.post("/api/v1/image-studio/compare-picks", json={"row": "r", "shown": shown[:1], "won": None}).status_code == 422
