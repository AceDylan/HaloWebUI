"""Server-side storage for workspace image studio templates / gallery / history.

Runs against a throwaway SQLite database: the environment is pointed at a temp
directory before any open_webui module is imported, so the app's own peewee +
Alembic migrations create the schema (which also exercises the new revision).
"""

import os
import sys
import tempfile
import time
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="halo-image-studio-test-"))
os.environ["DATA_DIR"] = str(_TMP)
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP}/webui.db"
os.environ.setdefault("WEBUI_SECRET_KEY", "image-studio-test-secret")
os.environ.setdefault("HALO_RUNTIME_MIGRATION_DONE", "true")

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import sqlalchemy as sa  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import open_webui.config  # noqa: E402,F401  (runs the Alembic migrations)
from open_webui.internal.db import engine  # noqa: E402
from open_webui.models.image_studio import (  # noqa: E402
    IMAGE_STUDIO_HISTORY_LIMIT,
    ImageStudioItemForm,
    ImageStudioItems,
)
from open_webui.routers import image_studio  # noqa: E402
from open_webui.utils.auth import get_verified_user  # noqa: E402


class _User:
    def __init__(self, id: str):
        self.id = id
        self.role = "user"


def _client(user_id: str) -> TestClient:
    app = FastAPI()
    app.include_router(image_studio.router, prefix="/api/v1/image-studio")
    app.dependency_overrides[get_verified_user] = lambda: _User(user_id)
    return TestClient(app)


def test_migration_created_the_table_with_composite_key():
    inspector = sa.inspect(engine)
    assert "image_studio_item" in inspector.get_table_names()
    pk = inspector.get_pk_constraint("image_studio_item")["constrained_columns"]
    assert set(pk) == {"id", "user_id"}
    index_names = {
        index["name"] for index in inspector.get_indexes("image_studio_item")
    }
    assert "ix_image_studio_item_user_kind_created" in index_names


def test_upsert_list_delete_and_clear_are_scoped_to_the_user():
    # In a full run open_webui is already imported with the shared test database
    # (not this module's temp one), and test_hermes_image_gallery files a picture
    # for "bob" there: start both users from nothing.
    for user_id in ("alice", "bob"):
        ImageStudioItems.delete_items_by_user_id(user_id)
    alice = _client("alice")
    bob = _client("bob")

    payload = {
        "items": [
            {
                "id": "template_1",
                "kind": "template",
                "data": {
                    "id": "template_1",
                    "name": "Poster",
                    "config": {"prompt": "x"},
                },
            },
            {
                "id": "gallery_1",
                "kind": "gallery",
                "data": {
                    "id": "gallery_1",
                    "url": "/api/v1/files/a/content",
                    "createdAt": 1700000000000,
                },
            },
            {
                "id": "history_1",
                "kind": "history",
                "data": {"id": "history_1", "prompt": "x", "status": "success"},
            },
        ]
    }
    res = alice.post("/api/v1/image-studio/items/upsert", json=payload)
    assert res.status_code == 200, res.text
    assert {item["id"] for item in res.json()} == {
        "template_1",
        "gallery_1",
        "history_1",
    }
    assert all(item["user_id"] == "alice" for item in res.json())
    gallery_row = next(item for item in res.json() if item["id"] == "gallery_1")
    assert gallery_row["created_at"] == 1700000000  # taken from data.createdAt (ms)

    # Bob sees nothing of Alice's and may reuse the same ids for his own rows.
    assert bob.get("/api/v1/image-studio/items").json() == []
    res = bob.post(
        "/api/v1/image-studio/items/upsert",
        json={
            "items": [
                {"id": "template_1", "kind": "template", "data": {"name": "Bob's"}}
            ]
        },
    )
    assert res.status_code == 200, res.text
    assert (
        alice.get("/api/v1/image-studio/items?kind=template").json()[0]["data"]["name"]
        == "Poster"
    )
    assert (
        bob.get("/api/v1/image-studio/items?kind=template").json()[0]["data"]["name"]
        == "Bob's"
    )

    # Upsert replaces data in place and keeps created_at.
    res = alice.post(
        "/api/v1/image-studio/items/upsert",
        json={
            "items": [
                {
                    "id": "gallery_1",
                    "kind": "gallery",
                    "data": {"id": "gallery_1", "url": "/x", "favorite": True},
                }
            ]
        },
    )
    assert res.status_code == 200, res.text
    assert res.json()[0]["data"]["favorite"] is True
    assert res.json()[0]["created_at"] == 1700000000
    assert len(alice.get("/api/v1/image-studio/items?kind=gallery").json()) == 1

    # Deleting through Bob's session cannot touch Alice's rows.
    assert bob.delete("/api/v1/image-studio/items/gallery_1").json() is False
    assert len(alice.get("/api/v1/image-studio/items").json()) == 3
    assert alice.delete("/api/v1/image-studio/items/gallery_1").json() is True
    assert len(alice.get("/api/v1/image-studio/items").json()) == 2

    # Clearing one kind leaves the others alone and is scoped to the caller.
    assert (
        alice.post("/api/v1/image-studio/items/clear", json={"kind": "history"}).json()
        is True
    )
    kinds = sorted(
        item["kind"] for item in alice.get("/api/v1/image-studio/items").json()
    )
    assert kinds == ["template"]
    assert len(bob.get("/api/v1/image-studio/items").json()) == 1

    assert ImageStudioItems.delete_items_by_user_id("alice") is True
    assert ImageStudioItems.delete_items_by_user_id("bob") is True
    assert alice.get("/api/v1/image-studio/items").json() == []


def test_validation_rejects_bad_kind_empty_id_and_oversized_items():
    client = _client("carol")
    res = client.post(
        "/api/v1/image-studio/items/upsert",
        json={"items": [{"id": "x", "kind": "prefs", "data": {}}]},
    )
    assert res.status_code == 422
    res = client.post(
        "/api/v1/image-studio/items/upsert",
        json={"items": [{"id": "", "kind": "template", "data": {}}]},
    )
    assert res.status_code == 422
    res = client.post(
        "/api/v1/image-studio/items/upsert",
        json={
            "items": [
                {"id": "big", "kind": "template", "data": {"prompt": "x" * (70 * 1024)}}
            ]
        },
    )
    assert res.status_code == 413
    assert client.get("/api/v1/image-studio/items?kind=prefs").status_code == 422
    assert (
        client.post("/api/v1/image-studio/items/upsert", json={"items": []}).json()
        == []
    )
    assert client.get("/api/v1/image-studio/items").json() == []


def test_history_is_trimmed_to_the_newest_entries():
    user_id = "dave"
    now_ms = int(time.time() * 1000)
    forms = [
        ImageStudioItemForm(
            id=f"history_{index}",
            kind="history",
            data={"id": f"history_{index}", "createdAt": now_ms - (index * 1000)},
        )
        for index in range(IMAGE_STUDIO_HISTORY_LIMIT + 7)
    ]
    ImageStudioItems.upsert_items(user_id, forms)
    trimmed = ImageStudioItems.trim_items(
        user_id, "history", IMAGE_STUDIO_HISTORY_LIMIT
    )
    assert len(trimmed) == 7
    # The oldest ones (largest index) are the ones that went away.
    assert set(trimmed) == {
        f"history_{index}"
        for index in range(IMAGE_STUDIO_HISTORY_LIMIT, IMAGE_STUDIO_HISTORY_LIMIT + 7)
    }
    remaining = ImageStudioItems.get_items_by_user_id(user_id, kind="history")
    assert len(remaining) == IMAGE_STUDIO_HISTORY_LIMIT
    assert remaining[0].id == "history_0"

    # The router applies the same trim after a history upsert.
    client = _client(user_id)
    res = client.post(
        "/api/v1/image-studio/items/upsert",
        json={
            "items": [
                {
                    "id": "history_new",
                    "kind": "history",
                    "data": {"createdAt": now_ms + 5000},
                }
            ]
        },
    )
    assert res.status_code == 200, res.text
    items = client.get("/api/v1/image-studio/items?kind=history").json()
    assert len(items) == IMAGE_STUDIO_HISTORY_LIMIT
    assert items[0]["id"] == "history_new"
    assert ImageStudioItems.delete_items_by_user_id(user_id) is True


def test_the_gallery_comes_a_page_at_a_time_with_search_and_favorites():
    client = _client("pager")
    items = []
    for n in range(7):
        items.append({
            "id": f"g{n}",
            "kind": "gallery",
            "data": {"id": f"g{n}", "url": f"/f/{n}.png", "prompt": "一只猫" if n % 2 else "a dog",
                     "model": "gpt-image", "tags": ["宠物"] if n == 4 else [], "favorite": n in (1, 5),
                     "createdAt": 1_800_000_000_000 + n * 1000},
        })
    assert client.post("/api/v1/image-studio/items/upsert", json={"items": items}).status_code == 200

    first = client.get("/api/v1/image-studio/items/page?kind=gallery&limit=3").json()
    assert [i["id"] for i in first["items"]] == ["g6", "g5", "g4"] and first["next"]
    second = client.get(f"/api/v1/image-studio/items/page?kind=gallery&limit=3&before={first['next']}").json()
    third = client.get(f"/api/v1/image-studio/items/page?kind=gallery&limit=3&before={second['next']}").json()
    assert [i["id"] for i in second["items"] + third["items"]] == ["g3", "g2", "g1", "g0"]
    assert third["next"] is None

    cats = client.get("/api/v1/image-studio/items/page", params={"kind": "gallery", "q": "猫"}).json()
    assert [i["id"] for i in cats["items"]] == ["g5", "g3", "g1"]
    tagged = client.get("/api/v1/image-studio/items/page", params={"kind": "gallery", "q": "宠物"}).json()
    assert [i["id"] for i in tagged["items"]] == ["g4"]
    # the url and other fields are not searched: "png" is in every url, in no prompt
    assert client.get("/api/v1/image-studio/items/page", params={"kind": "gallery", "q": "png"}).json()["items"] == []
    starred = client.get("/api/v1/image-studio/items/page?kind=gallery&favorites=true&limit=1").json()
    assert [i["id"] for i in starred["items"]] == ["g5"] and starred["next"]
    rest = client.get(f"/api/v1/image-studio/items/page?kind=gallery&favorites=true&before={starred['next']}").json()
    assert [i["id"] for i in rest["items"]] == ["g1"] and rest["next"] is None
    # someone else's gallery is not theirs to page through
    assert _client("other").get("/api/v1/image-studio/items/page?kind=gallery").json()["items"] == []
    assert client.get("/api/v1/image-studio/items/page?kind=template").status_code == 422


def test_the_gallery_filters_by_origin_server_side_and_pages_within_it():
    ImageStudioItems.delete_items_by_user_id("origin-user")
    client = _client("origin-user")
    kinds = {
        "w0": {}, "c1": {"chatId": "chat-x"}, "h2": {"source": "hermes", "chatId": "chat-x"},
        "t3": {"teamId": "team-1", "chatId": "chat-x"}, "w4": {}, "c5": {"chatId": "chat-y"},
        "h6": {"source": "hermes"}, "w7": {},
    }
    items = [
        {"id": key, "kind": "gallery",
         "data": {"id": key, "url": f"/f/{key}.png", "prompt": "猫" if key in ("c1", "w4") else "狗",
                  "model": "gpt-image", "favorite": key in ("w0", "c5"),
                  "createdAt": 1_800_000_000_000 + n * 1000, **extra}}
        for n, (key, extra) in enumerate(kinds.items())
    ]
    assert client.post("/api/v1/image-studio/items/upsert", json={"items": items}).status_code == 200

    def ids(**params):
        page = client.get("/api/v1/image-studio/items/page", params={"kind": "gallery", **params}).json()
        return [i["id"] for i in page["items"]], page["next"]

    assert ids(origin="workbench") == (["w7", "w4", "w0"], None)
    assert ids(origin="chat") == (["c5", "c1"], None)
    assert ids(origin="hermes") == (["h6", "h2"], None)
    assert ids(origin="team") == (["t3"], None)
    # a page of one inside the filter: the cursor goes on within it, not past other origins
    first, cursor = ids(origin="workbench", limit=1)
    assert first == ["w7"] and cursor
    assert ids(origin="workbench", limit=1, before=cursor)[0] == ["w4"]
    # with the search and the stars
    assert ids(origin="workbench", q="猫")[0] == ["w4"]
    assert ids(origin="chat", favorites="true")[0] == ["c5"]
    assert ids()[0] == ["w7", "h6", "c5", "w4", "t3", "h2", "c1", "w0"]
    assert client.get("/api/v1/image-studio/items/page", params={"kind": "gallery", "origin": "x"}).status_code == 422


def test_gallery_pictures_from_the_users_own_chats_carry_the_chat_title():
    from open_webui.models.chats import ChatForm, Chats

    for user_id in ("title-user", "title-other"):
        ImageStudioItems.delete_items_by_user_id(user_id)
    mine = Chats.insert_new_chat("title-user", ChatForm(chat={"title": "海边小屋"}))
    theirs = Chats.insert_new_chat("title-other", ChatForm(chat={"title": "别人的对话"}))
    client = _client("title-user")
    items = [
        {"id": key, "kind": "gallery",
         "data": {"id": key, "url": f"/f/{key}.png", "prompt": "p", "model": "m",
                  "createdAt": 1_800_000_000_000 + n, **extra}}
        for n, (key, extra) in enumerate({
            "own": {"chatId": mine.id}, "foreign": {"chatId": theirs.id},
            "gone": {"chatId": "no-such-chat"}, "studio": {},
        }.items())
    ]
    assert client.post("/api/v1/image-studio/items/upsert", json={"items": items}).status_code == 200

    rows = {i["id"]: i["data"] for i in client.get(
        "/api/v1/image-studio/items/page", params={"kind": "gallery"}).json()["items"]}
    assert rows["own"]["chatTitle"] == "海边小屋"
    assert "chatTitle" not in rows["foreign"]
    assert "chatTitle" not in rows["gone"] and "chatTitle" not in rows["studio"]
    # read at listing time, never stored
    stored = ImageStudioItems.page_items("title-user", "gallery")[0]
    assert all("chatTitle" not in item.data for item in stored)
    Chats.update_chat_title_by_id(mine.id, "改过的标题")
    renamed = client.get("/api/v1/image-studio/items/page", params={"kind": "gallery"}).json()["items"]
    assert next(i for i in renamed if i["id"] == "own")["data"]["chatTitle"] == "改过的标题"


def test_favorite_is_a_field_patch_on_an_existing_owned_gallery_row():
    alice, bob = _client("favorite-alice"), _client("favorite-bob")
    base = "/api/v1/image-studio/items"
    data = {"id": "photo", "prompt": "城外的一幅画", "url": "/file", "tags": ["画"], "source_meta": {"v": 1}}
    forms = [ImageStudioItemForm(id="photo", kind="gallery", data=data),
             ImageStudioItemForm(id="history", kind="history", data={"prompt": data["prompt"]})]
    for owner in ("favorite-alice", "favorite-bob"):
        ImageStudioItems.upsert_items(owner, forms)
    # Another device assigned this title after the old gallery opened.
    ImageStudioItems.title_items("favorite-alice", ["photo"], title="落霞", prompt=data["prompt"])
    for _ in range(2):  # replaying the same write is not a toggle
        assert alice.patch(f"{base}/photo/favorite", json={"favorite": True}).json() is True
    assert ImageStudioItems.get_item("favorite-alice", "photo").data == {**data, "title": "落霞", "favorite": True}
    assert ImageStudioItems.get_item("favorite-bob", "photo").data == data
    # A late title write must preserve the star, and must still match its source prompt.
    assert ImageStudioItems.title_items("favorite-alice", ["photo"], title="错图", prompt="other") == []
    ImageStudioItems.title_items("favorite-alice", ["photo"], title="霞光", prompt=data["prompt"])
    matching = alice.get(f"{base}/page", params={"kind": "gallery", "favorites": True, "q": "霞光"}).json()["items"]
    assert len(matching) == 1 and matching[0]["data"]["favorite"] is True
    assert alice.patch(f"{base}/photo/favorite", json={"favorite": False}).json() is True
    assert ImageStudioItems.get_item("favorite-alice", "photo").data["favorite"] is False
    assert alice.delete(f"{base}/photo").json() is True
    assert alice.patch(f"{base}/photo/favorite", json={"favorite": True}).json() is False
    assert ImageStudioItems.get_item("favorite-alice", "photo") is None
    assert bob.patch(f"{base}/history/favorite", json={"favorite": True}).json() is False
    assert "favorite" not in ImageStudioItems.get_item("favorite-bob", "history").data


def test_title_updates_keep_favorites_and_never_resurrect_deleted_rows():
    forms = [ImageStudioItemForm(id="title-gallery", kind="gallery", data={"prompt": "夕阳", "favorite": True}),
             ImageStudioItemForm(id="title-history", kind="history", data={"prompt": "夕阳"})]
    ImageStudioItems.upsert_items("title-user", forms)
    ImageStudioItems.upsert_items("other-title-user", forms)
    ImageStudioItems.delete_item_by_id_and_user_id("title-history", "title-user")
    updated = ImageStudioItems.title_items("title-user", [f.id for f in forms], title="海边夕照", prompt="夕阳")
    assert len(updated) == 1 and updated[0].data == {"prompt": "夕阳", "favorite": True, "title": "海边夕照"}
    assert not ImageStudioItems.title_items("title-user", ["title-history"])
    assert all("title" not in r.data for r in ImageStudioItems.title_items("other-title-user", [f.id for f in forms]))


def test_image_title_endpoint_reuses_chat_title_service_once_per_generation(monkeypatch):
    from types import SimpleNamespace
    from open_webui.routers import tasks
    client = _client("smart-image-user")
    client.app.state.config = SimpleNamespace(ENABLE_TITLE_GENERATION=True)
    calls = []

    async def generate(request, form, user):
        calls.append(form)
        return {"choices": [{"message": {"content": '{"title":"海边夕照"}'}}]}

    monkeypatch.setattr(tasks, "generate_title", generate)
    forms = [ImageStudioItemForm(id="smart-gallery", kind="gallery", data={"prompt": "夕阳", "favorite": True}),
             ImageStudioItemForm(id="smart-history", kind="history", data={"prompt": "夕阳", "parameters": {"modelId": "image-model"}})]
    ImageStudioItems.upsert_items("smart-image-user", forms)
    response = client.post("/api/v1/image-studio/items/title", json={"ids": [f.id for f in forms]})
    assert response.status_code == 200 and response.json()["title"] == "海边夕照"
    assert len(ImageStudioItems.page_items("smart-image-user", "gallery", query="海边夕照")[0]) == 1
    assert len(calls) == 1 and calls[0]["require_external_task_model"] is True
    assert calls[0]["model"] == "image-model"
    assert all(r.data["prompt"] == "夕阳" and r.data["title"] == "海边夕照"
               for r in ImageStudioItems.title_items("smart-image-user", [f.id for f in forms]))
    assert _client("another-user").post("/api/v1/image-studio/items/title", json={"ids": [f.id for f in forms]}).status_code == 404


def test_two_tabs_file_one_run_without_overwriting_edits_or_reviving_deleted_rows():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from open_webui.models.image_studio import ImageStudioArchiveReceipt
    from open_webui.internal.db import get_db

    owner, key = "archive-owner", "same-run"
    prefix = "/api/v1/image-studio"
    url = prefix + "/generations/file"
    a, b = _client(owner), _client(owner)
    ids = [f"gallery_workbench_{key}_{i}" for i in range(2)] + [f"history_workbench_{key}"]

    def payload(browser):
        return {"run_id": key, "items": [
            {"id": id, "kind": kind, "data": {"id": id, "url": "/picture", "source": browser, "prompt": "picture"}}
            for id, kind in zip(ids, ("gallery", "gallery", "history"))
        ]}

    gate = Barrier(2)
    def file(client, browser):
        gate.wait(timeout=10)
        response = client.post(url, json=payload(browser))
        assert response.status_code == 200, response.text
        return response.json()

    # Independent HTTP sessions and DB transactions, not a shared JavaScript promise.
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(file, client, name) for client, name in [(a, "A"), (b, "B")]]
        results = [f.result(timeout=20) for f in futures]
    assert sorted(r["created"] for r in results) == [False, True]
    assert results[0]["items"] == results[1]["items"]
    assert [row["id"] for row in results[0]["items"]] == ids
    assert len({row["data"]["source"] for row in results[0]["items"]}) == 1
    assert a.patch(prefix + "/items/" + ids[0] + "/favorite", json={"favorite": True}).json() is True
    ImageStudioItems.title_items(owner, ids, title="edited", prompt="picture")
    assert a.delete(prefix + "/items/" + ids[1]).json() is True
    assert a.post(prefix + "/items/clear", json={"kind": "history"}).json() is True
    replay = b.post(url, json=payload("stale")).json()
    assert replay["created"] is False
    assert [row["id"] for row in replay["items"]] == [ids[0]]
    assert replay["items"][0]["data"]["favorite"] is True
    assert replay["items"][0]["data"]["title"] == "edited"
    assert a.delete(prefix + "/items/" + ids[0]).json() is True
    assert b.post(url, json=payload("all deleted")).json() == {"created": False, "items": []}

    # Other accounts and intentional new runs keep independent claims.
    assert _client("separate-owner").post(url, json=payload("other")).json()["created"] is True
    second = payload("intentional")
    second["run_id"] += "-2"
    assert a.post(url, json=second).status_code == 422  # cannot provide another run's ids
    for item in second["items"]:
        item["id"] = item["data"]["id"] = item["id"].replace(key, second["run_id"])
    assert a.post(url, json=second).json()["created"] is True
    assert ImageStudioItems.delete_items_by_user_id(owner)
    with get_db() as db:
        assert not db.query(ImageStudioArchiveReceipt).filter_by(user_id=owner).count()


def test_uncommitted_archive_claim_does_not_block_retry():
    from sqlalchemy import event
    owner = "archive-write-failed"
    client = _client(owner)
    key, item = "failed-storage", "history_workbench_failed-storage"
    form = {"run_id": key, "items": [{"id": item, "kind": "history", "data": {"id": item}}]}

    def fail_insert(conn, cursor, statement, parameters, *args):
        if statement.startswith("INSERT INTO image_studio_item "):
            raise RuntimeError("storage full")

    event.listen(engine, "before_cursor_execute", fail_insert)
    try:
        import pytest
        with pytest.raises(RuntimeError, match="storage full"):
            client.post("/api/v1/image-studio/generations/file", json=form)
    finally:
        event.remove(engine, "before_cursor_execute", fail_insert)
    retry = client.post("/api/v1/image-studio/generations/file", json=form).json()
    assert retry["created"] and [row["id"] for row in retry["items"]] == [item]
