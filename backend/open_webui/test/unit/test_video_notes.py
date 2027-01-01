"""时间码批注 on the server: devices write in any order, a later edit wins, a deleted note stays
deleted, and neither a cover nor the video filed again takes them away."""

import os
import sys
import tempfile
import time
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="halo-video-notes-test-"))
os.environ["DATA_DIR"] = str(_TMP)
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP}/webui.db"
os.environ.setdefault("WEBUI_SECRET_KEY", "video-notes-test-secret")
os.environ.setdefault("HALO_RUNTIME_MIGRATION_DONE", "true")

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import open_webui.config  # noqa: E402,F401  (runs the Alembic migrations)
from open_webui.routers import video_studio  # noqa: E402
from open_webui.utils import video_notes  # noqa: E402
from open_webui.utils.auth import get_verified_user  # noqa: E402
from open_webui.utils.video_library import record_video, set_video_fields  # noqa: E402


class _User:
    def __init__(self, id: str):
        self.id = id
        self.role = "user"


def _client(user_id: str) -> TestClient:
    app = FastAPI()
    app.include_router(video_studio.router, prefix="/api/v1/video-studio")
    app.dependency_overrides[get_verified_user] = lambda: _User(user_id)
    return TestClient(app)


def _row(id, at, text, t):
    return {"id": id, "at": at, "text": text, "t": t}


def test_two_devices_come_to_the_same_notes_in_either_order():
    phone = {"rows": [_row("a", 3, "字幕错", 10), _row("b", 9.14, "太快", 20)], "gone": {}, "checked": {"x": {"ok": False, "t": 5}}}
    desk = {"rows": [_row("a", 3, "字幕错两处", 30), _row("c", 1, "", 12)], "gone": {"b": 25}, "checked": {"x": {"ok": True, "t": 9}}}
    one, other = video_notes.merge(phone, desk), video_notes.merge(desk, phone)
    assert one == other
    assert [(r["id"], r["at"], r["text"]) for r in one["rows"]] == [("c", 1, ""), ("a", 3, "字幕错两处")]
    assert one["gone"] == {"b": 25} and one["checked"] == {"x": {"ok": True, "t": 9}}
    assert video_notes.merge(one, phone) == one
    # written again after it was deleted elsewhere: it is there
    assert [r["id"] for r in video_notes.merge(one, {"rows": [_row("b", 9, "还是太快", 40)]})["rows"]] == ["c", "a", "b"]


def test_what_is_no_note_is_left_out_and_a_fast_clock_does_not_win_for_ever():
    ahead = int(time.time() * 1000) + 10**9
    found = video_notes.normalize({
        "rows": [_row("a", -1, "x", 1), _row("", 1, "x", 1), _row("b", 2, 5, 1), _row("c", float("nan"), "x", 1), "d", _row("e", 2.26, "y" * 2000, ahead)],
        "gone": {"g": "x", "h" * 200: 3}, "checked": {"k": {"ok": 1}, "m": {"ok": False}},
    })
    assert [r["id"] for r in found["rows"]] == ["e"]
    assert found["rows"][0]["at"] == 2.3 and len(found["rows"][0]["text"]) == video_notes.TEXT_MAX
    assert found["rows"][0]["t"] < ahead - 10**8
    assert found["gone"] == {"g": 0} and found["checked"] == {"m": {"ok": False, "t": 0}}
    many = {"rows": [_row(str(i), 1, "x", i) for i in range(500)], "gone": {f"g{i}": i for i in range(900)}}
    kept = video_notes.merge(many, {})
    assert len(kept["rows"]) == video_notes.ROWS_MAX and len(kept["gone"]) == video_notes.GONE_MAX
    assert video_notes.merge(None, "nonsense") == {"rows": [], "gone": {}, "checked": {}}


def test_the_notes_of_a_video_are_its_owners_and_outlive_a_cover_and_a_second_filing():
    kwargs = {"file_id": "vn-1", "name": "片子.mp4", "size": 10, "content_type": "video/mp4", "chat_id": "chat-n"}
    item_id = record_video("vn-ann", **kwargs)
    client, url = _client("vn-ann"), f"/api/v1/video-studio/items/{item_id}/notes"
    assert client.get(url).json() == {"rows": [], "gone": {}, "checked": {}}
    put = client.put(url, json={"rows": [_row("a", 3, "字幕错", 10)]})
    assert put.status_code == 200 and [r["id"] for r in put.json()["rows"]] == ["a"]
    assert _client("vn-bob").get(url).status_code == 404 and _client("vn-bob").put(url, json={}).status_code == 404
    set_video_fields("vn-ann", item_id, {"coverStatus": "ready"})
    assert record_video("vn-ann", **kwargs) == item_id
    assert [r["text"] for r in client.get(url).json()["rows"]] == ["字幕错"]
    # the list says how many, and is not made heavier by them
    listed = client.get("/api/v1/video-studio/items").json()["items"][0]["data"]
    assert listed["noteCount"] == 1 and "notes" not in listed and listed["coverStatus"] == "ready"
    client.put(url, json={"gone": {"a": 11}})
    assert client.get(url).json()["rows"] == []
    assert "noteCount" not in client.get("/api/v1/video-studio/items").json()["items"][0]["data"]
    assert client.delete(f"/api/v1/video-studio/items/{item_id}").status_code == 200
    assert client.get(url).status_code == 404
