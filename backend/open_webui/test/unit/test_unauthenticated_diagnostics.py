"""Two diagnostic routes used to answer anyone: /memories/ef spent the embedding
quota on every call, and /retrieval/ showed the knowledge-base configuration."""

from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from open_webui.routers import memories, retrieval
from open_webui.utils.auth import get_current_user

ADMIN = SimpleNamespace(id="admin-1", role="admin")
MEMBER = SimpleNamespace(id="member-1", role="user")


def make_client(user):
    app = FastAPI()
    calls = []

    def embed(text):
        calls.append(text)
        return [0.1, 0.2]

    app.state.EMBEDDING_FUNCTION = embed
    app.state.config = SimpleNamespace(
        CHUNK_SIZE=1000,
        CHUNK_OVERLAP=100,
        RAG_TEMPLATE="template",
        RAG_EMBEDDING_ENGINE="openai",
        RAG_EMBEDDING_MODEL="embed-model",
        RAG_RERANKING_ENGINE="",
        RAG_RERANKING_MODEL="",
        RAG_EMBEDDING_BATCH_SIZE=1,
        RAG_EMBEDDING_CONCURRENT_REQUESTS=1,
    )
    if user is not None:
        app.dependency_overrides[get_current_user] = lambda: user
    app.include_router(memories.router, prefix="/api/v1/memories")
    app.include_router(retrieval.router, prefix="/api/v1/retrieval")
    return TestClient(app), calls


@pytest.mark.parametrize("user", [None, MEMBER])
def test_embedding_check_refuses_non_admins_without_spending_quota(user):
    client, calls = make_client(user)
    response = client.get("/api/v1/memories/ef")
    assert response.status_code in (401, 403)
    assert calls == []


@pytest.mark.parametrize("user", [None, MEMBER])
def test_retrieval_status_refuses_non_admins(user):
    client, _ = make_client(user)
    response = client.get("/api/v1/retrieval/")
    assert response.status_code in (401, 403)
    assert "embed-model" not in response.text


def test_admin_still_reaches_both():
    client, calls = make_client(ADMIN)
    assert client.get("/api/v1/memories/ef").status_code == 200
    assert calls == ["hello world"]
    response = client.get("/api/v1/retrieval/")
    assert response.status_code == 200
    assert response.json()["embedding_model"] == "embed-model"
