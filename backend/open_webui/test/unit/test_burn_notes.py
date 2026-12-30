"""阅后即焚: opened once, gone after ten minutes, and never readable here."""

import pathlib
import sys

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import burn  # noqa: E402
from open_webui.utils import burn_notes  # noqa: E402
from open_webui.utils.auth import get_verified_user  # noqa: E402

BODY = {"iv": "A" * 16, "ciphertext": "c2VhbGVk"}


@pytest.fixture(autouse=True)
def empty():
    burn_notes._notes.clear()
    yield
    burn_notes._notes.clear()


def _client(user_id=None):
    app = FastAPI()
    app.include_router(burn.router, prefix="/burn")
    if user_id:
        app.dependency_overrides[get_verified_user] = lambda: type("User", (), {"id": user_id})()
    return TestClient(app)


def test_opened_once_by_someone_without_an_account():
    made = _client("u1").post("/burn/", json=BODY).json()
    visitor = _client()
    # looking (a link preview) does not use it up
    for _ in range(3):
        looked = visitor.get(f"/burn/{made['id']}")
        assert looked.json() == {"available": True, "expires_at": made["expires_at"]}
    assert looked.headers["cache-control"] == "no-store"
    opened = visitor.post(f"/burn/{made['id']}/open")
    assert opened.json() == BODY and opened.headers["cache-control"] == "no-store"
    assert visitor.post(f"/burn/{made['id']}/open").status_code == 410
    assert visitor.get(f"/burn/{made['id']}").json() == {"available": False, "expires_at": None}
    assert burn_notes._notes == {}


def test_making_one_needs_an_account():
    assert _client().post("/burn/", json=BODY).status_code in (401, 403)
    assert burn_notes._notes == {}


def test_gone_after_ten_minutes(monkeypatch):
    note_id, expires_at = burn_notes.create("u1", BODY["iv"], BODY["ciphertext"])
    monkeypatch.setattr(burn_notes.time, "time", lambda: expires_at - 1)
    assert burn_notes.peek(note_id) == expires_at
    monkeypatch.setattr(burn_notes.time, "time", lambda: expires_at)
    # the timer's sweep empties the memory without anyone asking for the note
    burn_notes.sweep()
    assert burn_notes._notes == {}
    assert burn_notes.take(note_id) is None


def test_only_the_sender_can_destroy_it_early():
    made = _client("u1").post("/burn/", json=BODY).json()
    assert _client("u2").delete(f"/burn/{made['id']}").json() is False
    assert burn_notes.peek(made["id"])
    assert _client("u1").delete(f"/burn/{made['id']}").json() is True
    assert burn_notes.peek(made["id"]) is None


def test_limits(monkeypatch):
    client = _client("u1")
    assert client.post("/burn/", json={**BODY, "ciphertext": "a" * (burn_notes.MAX_CIPHERTEXT_CHARS + 1)}).status_code == 422
    assert client.post("/burn/", json={**BODY, "ciphertext": "明文密码"}).status_code == 422
    monkeypatch.setattr(burn_notes, "MAX_PER_USER", 1)
    assert client.post("/burn/", json=BODY).status_code == 200
    assert client.post("/burn/", json=BODY).status_code == 429
    assert _client("u2").post("/burn/", json=BODY).status_code == 200
