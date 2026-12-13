"""A memory query for someone with no saved memories answers empty without
embedding the question (which would load the embedding model first)."""

import asyncio
import uuid
from types import SimpleNamespace

from open_webui.models.memories import Memories
from open_webui.routers import memories as memories_router
from open_webui.utils import memory_index


def _request(embed):
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(EMBEDDING_FUNCTION=embed)))


def test_no_memories_answers_empty_without_embedding(monkeypatch):
    def embed(*args, **kwargs):
        raise AssertionError("the question must not be embedded")

    user = SimpleNamespace(id=f"memory-none-{uuid.uuid4().hex[:8]}")
    result = asyncio.run(
        memories_router.query_memory(
            _request(embed), memories_router.QueryMemoryForm(content="你好"), user=user
        )
    )
    assert result == {"ids": [[]], "documents": [[]], "metadatas": [[]], "distances": [[]]}


def test_saved_memories_are_searched(monkeypatch):
    user = SimpleNamespace(id=f"memory-some-{uuid.uuid4().hex[:8]}")
    Memories.insert_new_memory(user.id, "喜欢简洁的回答")
    assert Memories.user_has_memories(user.id) is True

    searched = []

    class FakeVectorDB:
        def search(self, collection_name, vectors, limit):
            searched.append((collection_name, vectors, limit))
            return None

    monkeypatch.setattr(memory_index, "VECTOR_DB_CLIENT", FakeVectorDB())
    asyncio.run(
        memories_router.query_memory(
            _request(lambda text, user=None: [0.1, 0.2]),
            memories_router.QueryMemoryForm(content="你好"),
            user=user,
        )
    )
    assert searched == [(f"user-memory-{user.id}", [[0.1, 0.2]], 1)]


def test_memories_work_without_an_embedding_model():
    """No embedding model installed: saving, editing and deleting still succeed, and a chat
    gets the latest memories instead of none (the save used to answer 500 after storing it)."""

    def embed(*args, **kwargs):
        raise RuntimeError("Missing module: sentence_transformers")

    user = SimpleNamespace(id=f"memory-noembed-{uuid.uuid4().hex[:8]}")
    request = _request(embed)

    def ask():
        return asyncio.run(
            memories_router.query_memory(
                request, memories_router.QueryMemoryForm(content="晚饭吃什么"), user=user
            )
        )

    saved = [
        asyncio.run(
            memories_router.add_memory(
                request, memories_router.AddMemoryForm(content=content), user=user
            )
        )
        for content in ("对花生过敏", "住在上海")
    ]
    assert all(saved)
    assert sorted(ask()["documents"][0]) == ["住在上海", "对花生过敏"]
    assert all(item["created_at"] for item in ask()["metadatas"][0])

    asyncio.run(
        memories_router.update_memory_by_id(
            saved[1].id, request, memories_router.MemoryUpdateModel(content="住在杭州"), user=user
        )
    )
    assert asyncio.run(memories_router.delete_memory_by_id(saved[0].id, request, user=user)) is True
    assert ask()["documents"] == [["住在杭州"]]
