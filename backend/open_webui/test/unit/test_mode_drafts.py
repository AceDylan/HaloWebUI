import uuid
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

import open_webui.config  # noqa: F401
from open_webui.routers import mode_drafts
from open_webui.utils.auth import get_verified_user


def client(owner):
    app = FastAPI()
    app.include_router(mode_drafts.router)
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id=owner)
    return TestClient(app)


def test_account_snapshot_round_trip_and_stale_device():
    owner = uuid.uuid4().hex
    phone, desktop, other = client(owner), client(owner), client(uuid.uuid4().hex)
    draft = {"question": "draft", "background": "notes", "origin": None, "files": [],
             "options": {"seats": [{"model": "seat", "role": "reviewer"}]}}
    form = {"expected_revision": None, "draft": draft}
    first = phone.put("/discuss", json=form).json()
    assert desktop.get("/discuss").json() == first
    assert first["draft"] == draft
    assert desktop.get("/answer").json() is None
    assert other.get("/discuss").json() is None
    assert desktop.put("/discuss", json=form).status_code == 409
    form["expected_revision"] = first["revision"]
    form["draft"]["background"] = "revised"
    second = desktop.put("/discuss", json=form).json()
    assert phone.put("/discuss", json=form).status_code == 409
    assert phone.delete("/discuss", params={"revision": first["revision"]}).status_code == 409
    assert other.delete("/discuss", params={"revision": second["revision"]}).status_code == 409
    assert phone.get("/discuss").json()["draft"]["background"] == "revised"
    assert phone.delete("/discuss", params={"revision": second["revision"]}).status_code == 200
    form["expected_revision"] = None
    form["draft"]["files"] = [{"id": "absent", "name": "file", "type": "file"}]
    assert phone.put("/answer", json=form).status_code == 400


def test_attachment_reference_stays_private_and_a_missing_file_is_reported():
    from open_webui.internal.db import get_db
    from open_webui.models.files import File, FileForm, Files

    owner_id, file_id = uuid.uuid4().hex, uuid.uuid4().hex
    owner, other = client(owner_id), client(uuid.uuid4().hex)
    assert Files.insert_new_file(owner_id, FileForm(id=file_id, filename="brief.pdf", path="/tmp/brief.pdf"))
    draft = {"question": "later", "background": "", "files": [{"id": file_id, "name": "brief.pdf", "type": "file"}],
             "options": {}}
    form = {"draft": draft, "expected_revision": None}
    assert owner.put("/answer", json=form).status_code == 200
    assert other.put("/answer", json=form).status_code == 400
    assert owner.get("/answer").json()["draft"]["files"] == draft["files"]
    with get_db() as db:
        db.query(File).filter_by(id=file_id).delete()
        db.commit()
    assert owner.get("/answer").json()["missing_files"] == [file_id]
