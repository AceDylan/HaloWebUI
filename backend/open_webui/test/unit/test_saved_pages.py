import uuid
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

import open_webui.config  # noqa: F401
from open_webui.models.chats import ChatForm, Chats
from open_webui.routers import pages
from open_webui.utils.auth import get_verified_user

HTML = "<!DOCTYPE html><html><body><h1>清单</h1></body></html>"


def client(owner):
    app = FastAPI()
    app.include_router(pages.router, prefix="/pages")
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id=owner, role="user")
    return TestClient(app)


def test_keep_open_rename_and_delete_a_page_of_ones_own():
    owner = uuid.uuid4().hex
    me, other = client(owner), client(uuid.uuid4().hex)
    chat = Chats.insert_new_chat(owner, ChatForm(chat={"title": "出行"}))
    made = me.post("/pages", json={"title": " 出行  清单 ", "html": HTML, "chat_id": chat.id, "message_id": "m1"}).json()
    assert made["title"] == "出行 清单" and made["existing"] is False and made["chat_id"] == chat.id

    listed = me.get("/pages").json()
    assert [row["id"] for row in listed] == [made["id"]]
    assert "html" not in listed[0] and listed[0]["size"] == len(HTML.encode())
    assert other.get("/pages").json() == []
    for call in (other.get(f"/pages/{made['id']}"), other.delete(f"/pages/{made['id']}"),
                 other.put(f"/pages/{made['id']}/state", json={"state": {}}),
                 other.patch(f"/pages/{made['id']}", json={"title": "x"})):
        assert call.status_code == 404

    # the same page again is the one already kept
    again = me.post("/pages", json={"title": "另一个名字", "html": HTML}).json()
    assert again["existing"] is True and again["id"] == made["id"] and len(me.get("/pages").json()) == 1

    # what the page stored comes back with it, and a rename leaves it alone
    assert me.put(f"/pages/{made['id']}/state", json={"state": {"done": "[1,2]"}}).json() is True
    assert me.patch(f"/pages/{made['id']}", json={"title": "旅行清单"}).json()["title"] == "旅行清单"
    opened = me.get(f"/pages/{made['id']}").json()
    assert opened["html"] == HTML and opened["state"] == {"done": "[1,2]"} and opened["chat_id"] == chat.id

    # a page outlives the chat it was made in
    Chats.delete_chat_by_id_and_user_id(chat.id, owner)
    assert me.get(f"/pages/{made['id']}").json()["chat_id"] == ""
    assert me.delete(f"/pages/{made['id']}").json() is True
    assert me.get(f"/pages/{made['id']}").status_code == 404 and me.get("/pages").json() == []


def test_limits_and_foreign_chats(monkeypatch):
    owner = uuid.uuid4().hex
    me = client(owner)
    foreign = Chats.insert_new_chat(uuid.uuid4().hex, ChatForm(chat={"title": "x"}))
    assert me.post("/pages", json={"title": "a", "html": HTML, "chat_id": foreign.id, "message_id": "m"}).json()["chat_id"] == ""
    assert me.post("/pages", json={"title": "  ", "html": "x"}).status_code == 422
    assert me.post("/pages", json={"title": "b", "html": "汉" * 700_000}).status_code == 413
    key = me.get("/pages").json()[0]["id"]
    assert me.put(f"/pages/{key}/state", json={"state": {"k": "v" * pages.STATE_MAX_BYTES}}).status_code == 413
    assert me.put(f"/pages/{key}/state", json={"state": {"k": 1}}).status_code == 422
    monkeypatch.setattr(pages, "PAGES_MAX", 1)
    assert me.post("/pages", json={"title": "c", "html": "<p>new</p>"}).status_code == 409
