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
