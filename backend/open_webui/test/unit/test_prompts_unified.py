import hashlib
import re
import uuid
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event

import open_webui.config  # noqa: F401
from open_webui.internal.db import get_db
from open_webui.models.files import File, FileForm, Files
from open_webui.models.mode_drafts import ModeDraft
from open_webui.models.prompts import Prompt, Prompts
from open_webui.routers import personal, prompts
from open_webui.utils.auth import get_verified_user


def client(owner, role="user", manage=False):
    app = FastAPI()
    app.state.config = SimpleNamespace(
        USER_PERMISSIONS={"workspace": {"prompts": manage}, "sharing": {"public_prompts": False}}
    )
    app.include_router(prompts.router)
    app.include_router(personal.router, prefix="/personal")
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id=owner, role=role)
    return TestClient(app)


def add_file(owner):
    key = uuid.uuid4().hex
    assert Files.insert_new_file(
        owner,
        FileForm(
            id=key,
            filename="report.pdf",
            path="/tmp/report.pdf",
            meta={"size": 123, "content_type": "application/pdf"},
        ),
    )
    return key


def form(**changes):
    return {"name": "周报", "content": "正文", "access_control": {}, **changes}


def test_private_creation_and_command_validation():
    owner = uuid.uuid4().hex
    me = client(owner)
    created = me.post("/create", json=form())
    assert created.status_code == 200
    command = created.json()["command"]
    assert re.fullmatch(r"tpl-[0-9a-f]{8}", command)
    second = me.post(
        "/create", json=form(command="", access_control={"read": {}, "write": {}})
    ).json()
    assert second["command"] != command
    for invalid in ("bad_cmd", "中文", command):
        assert me.post("/create", json=form(command=invalid)).status_code == 400
        assert me.post(f"/id/{second['id']}/update", json=form(command=invalid)).status_code == 400
    for path in (f"/id/{second['id']}", f"/command/{second['command']}"):
        assert (
            me.post(path + "/update", json=form(command="")).json()["command"] == second["command"]
        )
    assert (
        client(owner, manage=True).post("/create", json=form(access_control=None)).status_code
        == 403
    )


@pytest.mark.parametrize(
    "acl",
    [
        None,
        {"read": {"user_ids": ["*"]}},
        {"write": {"group_ids": ["group"]}},
    ],
)
def test_no_workspace_permission_cannot_share_at_create_or_update(acl):
    owner, command = uuid.uuid4().hex, uuid.uuid4().hex
    me = client(owner)
    body = form(command=command, access_control=acl)
    assert me.post("/create", json=body).status_code == 401
    original = client(owner, manage=True).post("/create", json=form(command=command)).json()
    for path in (f"/id/{original['id']}", f"/command/{command}"):
        assert me.post(path + "/update", json=body).status_code == 401
        assert me.get(path).json()["access_control"] == {}


def test_validate_prompt_data_and_resolve_only_existing_files():
    owner = uuid.uuid4().hex
    me = client(owner)
    keys = [add_file(owner) for _ in range(9)]
    other = add_file(uuid.uuid4().hex)
    assert me.patch("/personal/files", json={"ids": [keys[0]], "name": "别名"}).is_success
    data = {"files": [*keys[:8], keys[0]], "dispatch": "x" * 64}
    saved = me.post("/create", json=form(data=data)).json()
    assert saved["data"]["files"] == keys[:8]
    assert saved["attachments"][0] == {
        "id": keys[0],
        "name": "别名",
        "original": "report.pdf",
        "size": 123,
        "mime": "application/pdf",
    }
    path = f"/id/{saved['id']}"
    for bad in (
        {"files": keys},
        {"files": [other]},
        {"files": ["missing"]},
        {"files": keys[0]},
        {"files": [1]},
        {"dispatch": 1},
        {"dispatch": "x" * 65},
    ):
        for url in ("/create", path + "/update"):
            assert me.post(url, json=form(data=bad)).status_code == 400
    with get_db() as db:
        db.query(File).filter_by(id=keys[1]).delete()
        db.commit()
    found = me.post(path + "/update", json=form(data=None)).json()
    assert found["data"] == saved["data"]
    assert found["missing_file_count"] == 1
    assert [item["id"] for item in found["attachments"]] == [keys[0], *keys[2:8]]


@pytest.mark.parametrize("role", ["admin", "user"])
def test_non_owner_never_sees_or_overwrites_private_data(role):
    owner, writer, command = uuid.uuid4().hex, uuid.uuid4().hex, uuid.uuid4().hex
    me, other = client(owner, manage=True), client(writer, role)
    private = {
        "files": [add_file(owner)],
        "source": {"chat_id": "secret"},
        "migrated_from": "template:id",
    }
    acl = {perm: {"user_ids": [writer]} for perm in ("read", "write")} if role == "user" else {}
    body = form(command=command, access_control=acl, data={**private, "dispatch": "codex"})
    saved = me.post("/create", json=body).json()
    by_id, by_cmd = f"/id/{saved['id']}", f"/command/{command}"

    def check(item):
        assert item["data"] == {"dispatch": "codex"}
        assert item["attachments"] == []
        assert item["missing_file_count"] == 0

    for items in (other.get("/").json(), other.get("/list?limit=100").json()["items"]):
        check(next(item for item in items if item["id"] == saved["id"]))
    check(other.post(by_id + "/meta", json={"tags": ["标签"]}).json())
    for url in (by_id, by_cmd):
        check(other.get(url).json())
        check(other.post(url + "/toggle").json())
        assert other.post(url + "/update", json={**body, "data": {"files": []}}).status_code == 400
        public = {"dispatch": "codex", "source": {}, "migrated_from": "spoof"}
        check(other.post(url + "/update", json={**body, "data": public}).json())
        assert me.get(url).json()["data"] == body["data"]


def save_template(me, key, **changes):
    value = {"title": key, "text": "正文", **changes}
    return me.put(
        f"/personal/saved/template/{key}", json={"expected": None, "value": value}
    ).json()["revision"]


def test_migrate_legacy_once_preserving_content_and_stale_revision():
    owner = uuid.uuid4().hex
    me = client(owner)
    file_id = add_file(owner)
    revision = save_template(
        me, "legacy", directory="repo", delivery="pdf", dispatch="codex", models=["old"]
    )
    save_template(me, "attachment", text="", files=[file_id])
    with get_db() as db:
        db.query(File).filter_by(id=file_id).delete()
        db.commit()
    first = me.get("/list").json()["items"]
    assert len(first) == 2
    assert len(me.get("/").json()) == 2
    migrated = {item["name"]: item for item in first}
    old = migrated["legacy"]
    assert old["access_control"] == {}
    assert old["content"] == "工作目录：repo\n正文\n交付要求：pdf"
    assert old["data"] == {"files": [], "dispatch": "codex", "migrated_from": "template:legacy"}
    assert old["command"] == "tpl-" + hashlib.sha256(f"{owner}:legacy".encode()).hexdigest()[:10]
    assert migrated["attachment"]["content"] == "attachment"
    assert migrated["attachment"]["data"]["files"] == [file_id]
    assert migrated["attachment"]["missing_file_count"] == 1
    with get_db() as db:
        row = db.get(ModeDraft, (owner, "template:legacy"))
        assert row.data["models"] == ["old"]
        assert row.data["at"] == old["created_at"] == old["updated_at"]
        assert row.revision != revision
    assert me.get("/personal/saved/template").json() == []
    assert me.get("/personal/saved/template/legacy").json() is None
    for expected in (revision, row.revision, None):
        assert (
            me.put(
                "/personal/saved/template/legacy",
                json={"expected": expected, "value": {"title": "变更", "text": "旧页面"}},
            ).status_code
            == 409
        )
    assert me.delete(f"/id/{old['id']}/delete").is_success
    assert me.get("/personal/legacy-template/legacy").json() == {"prompt_id": None}
    assert len(me.get("/").json()) == 1


def test_migration_failure_is_isolated_and_retried():
    owner = uuid.uuid4().hex
    me = client(owner)
    save_template(me, "broken")
    save_template(me, "healthy")

    def fail_insert(mapper, connection, target):
        if target.name == "broken":
            raise RuntimeError("simulated failure")

    event.listen(Prompt, "before_insert", fail_insert)
    try:
        response = me.get("/")
        assert response.status_code == 200
        assert [item["name"] for item in response.json()] == ["healthy"]
        assert [row["title"] for row in me.get("/personal/saved/template").json()] == ["broken"]
    finally:
        event.remove(Prompt, "before_insert", fail_insert)
    assert sorted(item["name"] for item in me.get("/").json()) == ["broken", "healthy"]


@pytest.mark.parametrize("same_source", [True, False])
def test_migration_command_collision(same_source):
    owner = uuid.uuid4().hex
    me = client(owner, manage=True)
    command = "tpl-" + hashlib.sha256(f"{owner}:legacy".encode()).hexdigest()[:10]
    data = {"migrated_from": "template:legacy"} if same_source else {}
    existing = me.post("/create", json=form(command=command, data=data)).json()
    save_template(me, "legacy")
    new_id = me.get("/personal/legacy-template/legacy").json()["prompt_id"]
    assert new_id and (new_id == existing["id"]) == same_source
    assert Prompts.get_prompt_by_id(new_id).data["migrated_from"] == "template:legacy"
    assert len(me.get("/").json()) == (1 if same_source else 2)


def test_migration_rolls_back_insert_when_old_page_saves_first():
    owner = uuid.uuid4().hex
    me = client(owner)
    save_template(me, "race")

    def edit_old_template(mapper, connection, target):
        with get_db() as db:
            row = db.get(ModeDraft, (owner, "template:race"))
            row.revision = uuid.uuid4().hex
            row.data = {**row.data, "text": "新版"}
            db.commit()

    event.listen(Prompt, "before_insert", edit_old_template)
    try:
        assert me.get("/").json() == []
    finally:
        event.remove(Prompt, "before_insert", edit_old_template)
    assert me.get("/personal/saved/template/race").json()["text"] == "新版"
    assert [item["content"] for item in me.get("/").json()] == ["新版"]
