"""HaloWebUI ↔ Hermes memory (utils/hermes_memory.py): the owner's Hermes 画像 goes with direct-model
chats (never back to Hermes), Hindsight answers search_memories, and HaloWebUI 记忆 are copied to
Hermes after a change — only for the owner, and a Hermes outage changes nothing for the chat."""

import asyncio
import uuid
from types import SimpleNamespace

import pytest

from open_webui.models.memories import Memories
from open_webui.routers import memories as memories_router
from open_webui.utils import builtin_tools, hermes_memory, memory_index


class FakeVectorDB:
    def search(self, collection_name, vectors, limit):
        return {"ids": [[]], "documents": [[]], "metadatas": [[]], "distances": [[]]}

    def upsert(self, collection_name, items):
        pass

    def delete(self, collection_name, ids):
        pass


def _request():
    embed = lambda text, user=None: [0.1, 0.2]  # noqa: E731
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(EMBEDDING_FUNCTION=embed, config=SimpleNamespace(ENABLE_WEB_SEARCH=False, ENABLE_CHANNELS=False))))


def _user(role="admin"):
    return SimpleNamespace(id=f"hermes-mem-{uuid.uuid4().hex[:8]}", role=role)


@pytest.fixture
def hermes(monkeypatch):
    """A fake plugin API: records calls, answers from ``answers`` (an Exception is raised)."""
    calls = []
    answers = {
        "/memory/profile": {"entries": ["身份：中文交流", "回答偏好：先给结论"], "updated_at": 1},
        "/memory/recall": {"results": [{"text": "用户住在上海", "mentioned_at": "2026-12-01"}]},
        "/memory/halowebui": {"document_id": "x", "count": 0},
    }

    async def fake_call(request, user, method, path, *, body=None, timeout):
        calls.append((method, path, body))
        answer = answers[path]
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(hermes_memory, "_call", fake_call)
    monkeypatch.setattr(hermes_memory, "_profiles", {})
    monkeypatch.setattr(hermes_memory, "_pushes", {})
    monkeypatch.setattr(memory_index, "VECTOR_DB_CLIENT", FakeVectorDB())
    return SimpleNamespace(calls=calls, answers=answers)


def _ask(user, model_id=None):
    form = memories_router.QueryMemoryForm(content="晚饭吃什么", model_id=model_id)
    return asyncio.run(memories_router.query_memory(_request(), form, user=user))


def test_the_owner_gets_the_profile_before_pinned_memories(hermes):
    user = _user()
    rule = Memories.insert_new_memory(user.id, "总是用中文回答", pinned=True)
    result = _ask(user)
    assert result["documents"][0] == ["身份：中文交流", "回答偏好：先给结论", "总是用中文回答"]
    assert result["metadatas"][0][0] == {"source": "profile"}
    assert result["ids"][0][2] == rule.id and result["metadatas"][0][2]["pinned"] is True


def test_the_profile_goes_even_without_saved_memories(hermes):
    result = _ask(_user())
    assert result["documents"][0] == ["身份：中文交流", "回答偏好：先给结论"]


def test_hermes_does_not_get_its_own_profile_twice(hermes):
    user = _user()
    Memories.insert_new_memory(user.id, "总是用中文回答", pinned=True)
    result = _ask(user, model_id="hermes-agent")
    assert result["documents"][0] == ["总是用中文回答"]
    assert not any(path == "/memory/profile" for _, path, _ in hermes.calls)


def test_other_accounts_never_reach_hermes(hermes):
    result = _ask(_user(role="user"))
    assert result["documents"][0] == []
    assert hermes.calls == []
    assert asyncio.run(hermes_memory.profile(_request(), _user(role="user")))["available"] is False


def test_a_hermes_outage_leaves_the_chat_as_it_was_and_is_not_retried_every_message(hermes):
    user = _user()
    hermes.answers["/memory/profile"] = RuntimeError("down")
    assert _ask(user)["documents"][0] == []
    assert _ask(user)["documents"][0] == []
    assert sum(1 for _, path, _ in hermes.calls if path == "/memory/profile") == 1


def test_the_profile_is_cached(hermes):
    user = _user()
    _ask(user)
    _ask(user)
    assert sum(1 for _, path, _ in hermes.calls if path == "/memory/profile") == 1


def test_changes_are_copied_to_hermes_once_after_a_short_wait(hermes, monkeypatch):
    monkeypatch.setattr(hermes_memory, "PUSH_DELAY_SECONDS", 0.05)
    user = _user()

    async def scenario():
        request = _request()
        await memories_router.add_memory(request, memories_router.AddMemoryForm(content="喜欢猫"), user=user)
        await memories_router.add_memory(
            request, memories_router.AddMemoryForm(content="用中文回答", pinned=True), user=user
        )
        await asyncio.sleep(0.2)

    monkeypatch.setattr(memories_router, "index_memory", lambda request, user, memory: True)
    asyncio.run(scenario())
    pushes = [body for method, path, body in hermes.calls if path == "/memory/halowebui"]
    assert len(pushes) == 1
    assert sorted((m["content"], m["pinned"]) for m in pushes[0]["memories"]) == [
        ("喜欢猫", False),
        ("用中文回答", True),
    ]


def test_other_accounts_memories_stay_here(hermes, monkeypatch):
    monkeypatch.setattr(hermes_memory, "PUSH_DELAY_SECONDS", 0.01)
    monkeypatch.setattr(memories_router, "index_memory", lambda request, user, memory: True)
    user = _user(role="user")

    async def scenario():
        await memories_router.add_memory(_request(), memories_router.AddMemoryForm(content="喜欢猫"), user=user)
        await asyncio.sleep(0.05)

    asyncio.run(scenario())
    assert hermes.calls == []


def _tools(user, monkeypatch):
    monkeypatch.setattr(builtin_tools, "index_memory", lambda request, user, memory: True)
    return builtin_tools.get_builtin_tools(_request(), user, {"features": {"memory": True}})


def test_search_memories_reaches_hindsight_for_the_owner(hermes, monkeypatch):
    tools = _tools(_user(), monkeypatch)
    assert "hermes_memories" in tools["search_memories"]["spec"]["description"]
    answer = asyncio.run(tools["search_memories"]["callable"](query="我住哪"))
    assert answer["hermes_memories"] == [{"text": "用户住在上海", "mentioned_at": "2026-12-01"}]


def test_search_memories_without_hindsight_still_answers(hermes, monkeypatch):
    hermes.answers["/memory/recall"] = RuntimeError("down")
    answer = asyncio.run(_tools(_user(), monkeypatch)["search_memories"]["callable"](query="我住哪"))
    assert "hermes_memories" not in answer and answer["ids"] == [[]]


def test_search_memories_for_others_stays_local(hermes, monkeypatch):
    tools = _tools(_user(role="user"), monkeypatch)
    assert "hermes_memories" not in tools["search_memories"]["spec"]["description"]
    asyncio.run(tools["search_memories"]["callable"](query="我住哪"))
    assert hermes.calls == []
