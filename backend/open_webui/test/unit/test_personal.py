import uuid
from types import SimpleNamespace
from fastapi import FastAPI
from fastapi.testclient import TestClient

import open_webui.config  # noqa: F401
from open_webui.models.files import Files, FileForm
from open_webui.routers import personal
from open_webui.utils.auth import get_verified_user
from open_webui.utils.agent_teams import set_delivery_policy, auto_deploys


def client(owner):
    app = FastAPI()
    app.include_router(personal.router)
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id=owner, role="admin")
    return TestClient(app)


def test_personal_file_ownership_labels_and_revision():
    owner_id, key = uuid.uuid4().hex, uuid.uuid4().hex
    me, other = client(owner_id), client(uuid.uuid4().hex)
    assert Files.insert_new_file(owner_id, FileForm(id=key, filename="report.pdf", path="/tmp/only.pdf"))
    assert not other.get("/files").json()["items"]
    assert other.patch("/files", json={"ids":[key], "favorite":True}).status_code == 404
    assert me.patch("/files", json={"ids":[key], "favorite":True, "name":"日报"}).status_code == 200
    page = me.get("/files", params={"favorite":True,"q":"日报"}).json()
    assert page["items"][0]["id"] == key
    assert "path" not in page["items"][0]
    body = {"expected":None, "value":{"title":"saved","text":"draft","files":[key]}}
    assert other.put("/saved/chat/new",json=body).status_code == 400
    rev=me.put("/saved/chat/new",json=body).json()["revision"]
    assert me.put("/saved/chat/new",json=body).status_code == 409
    assert me.get("/saved/chat").json()[0]["attachments"][0]["original"]=="report.pdf"
    assert other.get("/saved/chat").json()==[]
    assert other.delete("/saved/chat/new",params={"revision":rev}).status_code==409
    assert me.delete("/saved/chat/new",params={"revision":rev}).status_code==200


def test_manual_and_analysis_never_inherit_auto_shipping():
    plan={"project":{"path":"demo"},"repo_change":True}
    for word in ("【仅分析】","【手动发布】"):
        meta={}
        set_delivery_policy(meta,word+"处理")
        assert not auto_deploys(plan,meta)
    assert auto_deploys(plan,{})
    assert not auto_deploys({"repo_change":False,"project":{"path":"demo"}},{})


def test_file_link_survives_filter_paging_and_rename_but_respects_owner():
    owner = uuid.uuid4().hex
    me, other = client(owner), client(uuid.uuid4().hex)
    for key in ("a", "b"):
        assert Files.insert_new_file(owner, FileForm(id=owner + key, filename="same.txt",
            meta={"data": {"chat_id": "foreign"}}, path="/tmp/sample"))
    key = owner + "a"
    assert me.patch("/files", json={"ids": [key], "name": "旧文档"}).is_success
    page = me.get("/files", params={"limit": 1, "item": key}).json()
    assert page["items"][0]["id"] != key
    assert page["preview"]["name"] == "旧文档"
    assert page["preview"]["chat"] is None
    assert me.get("/files", params={"order": "oldest", "limit": 1}).json()["items"][0]["id"] == key
    assert me.get("/files", params={"q": "unrelated", "item": key}).json()["preview"]["id"] == key
    assert other.get("/files", params={"item": key}).json()["preview"] is None


def test_search_matches_private_drafts_templates_and_current_folder_names():
    from open_webui.models.folders import Folders

    owner = uuid.uuid4().hex
    me, other = client(owner), client(uuid.uuid4().hex)
    folder = Folders.insert_new_folder(owner, "复盘 10%")
    for category in ("template", "chat", "video"):
        assert me.put(f"/saved/{category}/one", json={
            "expected": None, "value": {"title": "会议", "text": "RevIEW 10% 正文"}
        }).is_success
    assert me.get("/search", params={"q": "10%"}).json() == [
        {"id": folder.id, "kind": "projects", "title": "复盘 10%"},
        {"id": "one", "kind": "template", "title": "会议"},
        {"id": "one", "kind": "chat", "title": "会议"},
    ]
    assert len(me.get("/search", params={"q": "review"}).json()) == 2
    for term in (" ", "_", "10_"):
        assert me.get("/search", params={"q": term}).json() == []
    assert other.get("/search", params={"q": "10%"}).json() == []
