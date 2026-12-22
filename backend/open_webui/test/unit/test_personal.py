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
    item = me.get("/saved/chat/new").json()
    assert item == me.get("/saved/chat").json()[0]
    assert item["attachments"][0]["name"] == "日报"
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
    hits = me.get("/search", params={"q": "10%"}).json()
    prompt_id = me.get("/legacy-template/one").json()["prompt_id"]
    assert prompt_id and other.get("/legacy-template/one").json() == {"prompt_id": None}
    assert hits == [
        {"id": folder.id, "kind": "projects", "title": "复盘 10%"},
        {"id": prompt_id, "kind": "prompt", "title": "会议"},
        {"id": "one", "kind": "chat", "title": "会议"},
    ]
    assert len(me.get("/search", params={"q": "review"}).json()) == 2
    for term in (" ", "_", "10_"):
        assert me.get("/search", params={"q": term}).json() == []
    assert other.get("/search", params={"q": "10%"}).json() == []


def test_search_prompts_checks_sharing_for_admin_and_chinese_tags():
    from open_webui.models.prompts import Prompts, PromptForm

    owner, reader = uuid.uuid4().hex, uuid.uuid4().hex
    me, other = client(owner), client(reader)
    marker = uuid.uuid4().hex
    for name, active, acl in (
        ("共享", True, {"read": {"user_ids": [reader]}}),
        ("私有", True, {}),
        ("停用", False, {"read": {"user_ids": [reader]}}),
    ):
        assert Prompts.insert_new_prompt(owner, PromptForm(
            name=name, content="正文", command=uuid.uuid4().hex, tags=["中文周报" + marker],
            is_active=active, access_control=acl,
        ))
    query = {"q": "周报" + marker.upper()}
    assert sorted(hit["title"] for hit in me.get("/search", params=query).json()) == ["共享", "私有"]
    assert [hit["title"] for hit in other.get("/search", params=query).json()] == ["共享"]


def test_single_snapshot_defaults_ownership_and_deleted_chats():
    from open_webui.internal.db import get_db
    from open_webui.models.chats import Chat
    from open_webui.models.mode_drafts import ModeDraft

    owner, chat_id = uuid.uuid4().hex, uuid.uuid4().hex
    me, other = client(owner), client(uuid.uuid4().hex)
    with get_db() as db:
        db.add(Chat(id=chat_id, user_id=owner, title="标题", chat={}, created_at=1, updated_at=1))
        db.add(ModeDraft(user_id=owner, mode="chat:manual", revision="old", data={
            "title": "草稿", "text": "正文", "files": [], "origin": chat_id, "at": 1,
        }))
        db.commit()
    base = "/saved/chat"
    legacy = me.get(base + "/manual").json()
    assert legacy["device_id"] == "" and legacy["auto"] is False
    value = {"title": "草稿", "text": "正文", "auto": True, "device_id": "device-a"}
    for key, origin in (("new", ""), (chat_id, chat_id)):
        path = base + "/" + key
        rev = me.put(path, json={"expected": None, "value": {**value, "origin": origin}}).json()["revision"]
        saved = me.get(path).json()
        assert saved["revision"] == rev and saved["device_id"] == "device-a" and saved["auto"] is True
        assert saved in me.get(base).json()
        assert other.get(path).json() is None
    assert me.put(base + "/invalid", json={
        "expected": None, "value": {**value, "device_id": "x" * 65}
    }).status_code == 422
    with get_db() as db:
        db.query(Chat).filter_by(id=chat_id).delete()
        db.commit()
    assert [item["id"] for item in me.get(base).json()] == ["new", "manual"]
    assert [item["id"] for item in me.get("/search", params={"q": "草稿"}).json()] == ["new", "manual"]
