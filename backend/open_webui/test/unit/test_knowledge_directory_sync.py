"""Real router/SQLite publication; fake only extraction and vector storage."""

import uuid
from contextlib import contextmanager
from types import SimpleNamespace

from fastapi import HTTPException
import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from open_webui.models import files, knowledge
from open_webui.retrieval.vector.connector import KnowledgeVectorClient
from open_webui.routers import knowledge_sync as api


@pytest.fixture
def folder(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'sync.db'}")
    files.File.__table__.create(engine)
    knowledge.Knowledge.__table__.create(engine)

    @contextmanager
    def get_db():
        with Session(engine) as session:
            yield session

    monkeypatch.setattr(knowledge, "get_db", get_db)
    monkeypatch.setattr(files, "get_db", get_db)
    public = str(uuid.uuid4())
    index = {public: ["old"]}
    actor = SimpleNamespace(id="owner", role="user")
    with get_db() as session:
        session.add(
            knowledge.Knowledge(
                id=public,
                user_id=actor.id,
                name="folder",
                description="",
                created_at=1,
                updated_at=1,
                data={"file_ids": ["old"], "keep": "extra"},
                access_control={},
            )
        )
        for fid in ("old", "a", "b"):
            session.add(
                files.File(
                    id=fid,
                    user_id=actor.id,
                    filename=fid,
                    created_at=1,
                    updated_at=1,
                    meta={"collection_name": public if fid == "old" else None},
                )
            )
        session.commit()

    def query(name, filter=None, limit=None):
        ids = index.get(name, [])
        hits = [fid for fid in ids if not filter or fid == filter["file_id"]]
        return SimpleNamespace(
            ids=[hits], metadatas=[[{"file_id": fid} for fid in hits]]
        )

    raw = SimpleNamespace(
        query=query, has_collection=index.__contains__, delete_collection=index.pop
    )
    client = KnowledgeVectorClient(raw)
    monkeypatch.setattr(api, "VECTOR_DB_CLIENT", client)

    def stage(_request, fid, generation, _actor):
        assert client.query(public).ids == [
            ["old"]
        ]  # old index remains live throughout extraction
        index.setdefault(generation, []).append(fid)
        return {"status": True, "collection_name": generation}

    monkeypatch.setattr(api, "stage_file", stage)

    def sync(*ids):
        return api.sync_knowledge_directory(
            None,
            public,
            api.DirectorySyncForm(expected_file_ids=["old"], file_ids=list(ids)),
            actor,
        )

    return SimpleNamespace(
        sync=sync, public=public, index=index, client=client, stage=stage
    )


def test_success_publishes_complete_generations_through_existing_knowledge_id(folder):
    saved = folder.sync("a", "b")
    assert saved.data == {"file_ids": ["a", "b"], "keep": "extra"}
    assert saved.id == folder.public and [f.id for f in saved.files] == ["a", "b"]
    assert folder.client.query(folder.public).ids == [["a", "b"]]
    assert list(folder.index) == [saved.meta["active_index"]]
    assert files.Files.get_file_by_id("a").meta["collection_name"] == folder.public
    assert files.Files.get_file_by_id("old").meta["collection_name"] is None


@pytest.mark.parametrize(
    "failure", ["read", "empty_receipt", "not_indexed", "conflict"]
)
def test_partial_staging_or_publish_conflict_keeps_original_queryable(
    folder, monkeypatch, failure
):
    def broken(req, fid, gen, actor):
        if fid == "b":
            if failure == "read":
                raise ValueError("unreadable")
            if failure == "empty_receipt":
                return {}
            if failure == "not_indexed":
                return {"status": True, "collection_name": gen}
            # Concurrent same-second membership write wins; stale sync cannot overwrite it.
            knowledge.Knowledges.update_knowledge_data_by_id(
                folder.public, {"file_ids": ["old"], "other": 1}
            )
        return folder.stage(req, fid, gen, actor)

    monkeypatch.setattr(api, "stage_file", broken)
    with pytest.raises((HTTPException, ValueError)):
        folder.sync("a", "b")
    assert folder.index == {folder.public: ["old"]}
    assert folder.client.query(folder.public).ids == [["old"]]
    assert knowledge.Knowledges.get_knowledge_by_id(folder.public).data["file_ids"] == [
        "old"
    ]
    assert files.Files.get_file_by_id("a").meta["collection_name"] is None


def test_reject_empty_duplicate_existing_before_any_index_write(folder):
    with pytest.raises(ValidationError):
        folder.sync()
    for ids in [("a", "a"), ("old",), ("missing",)]:
        with pytest.raises(HTTPException):
            folder.sync(*ids)
    assert folder.index == {folder.public: ["old"]}


def test_full_context_reads_current_membership_not_old_conversation_snapshot(folder):
    folder.sync("a", "b")
    assert knowledge.Knowledges.readable_file_ids(
        folder.public, SimpleNamespace(id="owner", role="user")
    ) == ["a", "b"]
    assert knowledge.Knowledges.readable_file_ids(folder.public, None) == []


def test_ambiguous_database_ack_never_discards_a_committed_generation(
    folder, monkeypatch
):
    publish = knowledge.Knowledges.publish_directory

    def lost_response(*args):
        publish(*args)
        raise ConnectionError("lost database commit acknowledgement")

    monkeypatch.setattr(knowledge.Knowledges, "publish_directory", lost_response)
    with pytest.raises(ConnectionError):
        folder.sync("a", "b")
    assert folder.client.query(folder.public).ids == [["a", "b"]]
    assert files.Files.get_file_by_id("a").meta["collection_name"] == folder.public


def test_api_contract_and_stale_expected_list(folder):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(api.router, prefix="/knowledge")
    app.dependency_overrides[api.get_verified_user] = lambda: SimpleNamespace(
        id="owner", role="user"
    )
    with TestClient(app) as client:
        endpoint = f"/knowledge/{folder.public}/directory/sync"
        assert (
            client.post(
                endpoint, json={"expected_file_ids": [], "file_ids": []}
            ).status_code
            == 422
        )
        assert (
            client.post(
                endpoint, json={"expected_file_ids": [], "file_ids": ["a"]}
            ).status_code
            == 409
        )
        assert folder.index == {folder.public: ["old"]}
        result = client.post(
            endpoint, json={"expected_file_ids": ["old"], "file_ids": ["a", "b"]}
        )
        assert result.status_code == 200 and result.json()["data"]["file_ids"] == [
            "a",
            "b",
        ]


def test_qdrant_local_filtered_readback_and_semantic_search(folder, monkeypatch):
    qdrant = pytest.importorskip("qdrant_client")
    from open_webui.retrieval.vector.dbs.qdrant import QdrantClient

    raw = QdrantClient.__new__(QdrantClient)
    raw.collection_prefix = "test"
    raw.client = qdrant.QdrantClient(":memory:")
    client = KnowledgeVectorClient(raw)

    def insert(name, fid):
        raw.insert(
            name,
            [
                {
                    "id": str(uuid.uuid4()),
                    "text": fid,
                    "vector": [0.1, 0.2],
                    "metadata": {"file_id": fid},
                }
            ],
        )

    try:
        insert(folder.public, "old")
        monkeypatch.setattr(api, "VECTOR_DB_CLIENT", client)

        def stage(_req, fid, generation, _user):
            assert client.search(folder.public, [[0.1, 0.2]], 1).documents == [["old"]]
            insert(generation, fid)
            return {"status": True, "collection_name": generation}

        monkeypatch.setattr(api, "stage_file", stage)
        saved = folder.sync("a", "b")
        assert not raw.has_collection(folder.public) and raw.has_collection(
            saved.meta["active_index"]
        )
        assert set(client.search(folder.public, [[0.1, 0.2]], 2).documents[0]) == {
            "a",
            "b",
        }
    finally:
        raw.client.close()
