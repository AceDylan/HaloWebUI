"""置顶记忆: pinned memories go with every chat message, whatever the question; the
others still only when they are the closest match. A few at most can be pinned."""

import asyncio
import uuid
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from open_webui.models.memories import MAX_PINNED_MEMORIES, Memories, PinnedMemoryLimit
from open_webui.routers import memories as memories_router
from open_webui.utils import memory_index


def _request():
    embed = lambda text, user=None: [0.1, 0.2]  # noqa: E731
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(EMBEDDING_FUNCTION=embed)))


def _user(tag):
    return SimpleNamespace(id=f"memory-pin-{tag}-{uuid.uuid4().hex[:8]}")


class FakeVectorDB:
    """Answers every search with the given ids, closest first."""

    def __init__(self, ids_by_user=None):
        self.ids_by_user = ids_by_user or {}

    def search(self, collection_name, vectors, limit):
        ids = self.ids_by_user.get(collection_name, [])[:limit]
        docs = [Memories.get_memory_by_id(i).content for i in ids]
        return {"ids": [ids], "documents": [docs], "metadatas": [[{} for _ in ids]], "distances": [[0.1] * len(ids)]}

    def upsert(self, collection_name, items):
        pass

    def delete(self, collection_name, ids):
        pass


def _ask(user, question="晚饭吃什么"):
    return asyncio.run(
        memories_router.query_memory(
            _request(), memories_router.QueryMemoryForm(content=question), user=user
        )
    )


def test_pinned_memory_goes_with_every_question(monkeypatch):
    user = _user("every")
    rule = Memories.insert_new_memory(user.id, "总是用中文回答", pinned=True)
    allergy = Memories.insert_new_memory(user.id, "对花生过敏")
    city = Memories.insert_new_memory(user.id, "住在上海")
    monkeypatch.setattr(
        memory_index,
        "VECTOR_DB_CLIENT",
        FakeVectorDB({f"user-memory-{user.id}": [allergy.id, city.id]}),
    )

    result = _ask(user)
    assert result["ids"][0] == [rule.id, allergy.id]
    assert result["documents"][0] == ["总是用中文回答", "对花生过敏"]
    assert result["metadatas"][0][0]["pinned"] is True


def test_a_pinned_memory_that_also_matches_is_sent_once(monkeypatch):
    user = _user("once")
    rule = Memories.insert_new_memory(user.id, "总是用中文回答", pinned=True)
    other = Memories.insert_new_memory(user.id, "对花生过敏")
    monkeypatch.setattr(
        memory_index,
        "VECTOR_DB_CLIENT",
        FakeVectorDB({f"user-memory-{user.id}": [rule.id, other.id]}),
    )
    assert _ask(user)["ids"][0] == [rule.id]


def test_without_pins_the_answer_is_unchanged(monkeypatch):
    user = _user("none")
    first = Memories.insert_new_memory(user.id, "对花生过敏")
    Memories.insert_new_memory(user.id, "住在上海")
    monkeypatch.setattr(
        memory_index, "VECTOR_DB_CLIENT", FakeVectorDB({f"user-memory-{user.id}": [first.id]})
    )
    assert _ask(user)["ids"][0] == [first.id]


def test_pin_limit(monkeypatch):
    monkeypatch.setattr(memory_index, "VECTOR_DB_CLIENT", FakeVectorDB())
    user = _user("limit")
    for n in range(MAX_PINNED_MEMORIES):
        Memories.insert_new_memory(user.id, f"规则 {n}", pinned=True)
    with pytest.raises(PinnedMemoryLimit):
        Memories.insert_new_memory(user.id, "再来一条", pinned=True)

    extra = Memories.insert_new_memory(user.id, "没置顶的")
    with pytest.raises(HTTPException) as caught:
        asyncio.run(
            memories_router.update_memory_by_id(
                extra.id, _request(), memories_router.MemoryUpdateModel(pinned=True), user=user
            )
        )
    assert caught.value.status_code == 400
    assert Memories.get_memory_by_id(extra.id).pinned is False


def test_pin_and_unpin_through_the_api_keeps_the_content(monkeypatch):
    monkeypatch.setattr(memory_index, "VECTOR_DB_CLIENT", FakeVectorDB())
    user = _user("api")
    memory = Memories.insert_new_memory(user.id, "回答先给结论")

    pinned = asyncio.run(
        memories_router.update_memory_by_id(
            memory.id, _request(), memories_router.MemoryUpdateModel(pinned=True), user=user
        )
    )
    assert pinned.pinned is True and pinned.content == "回答先给结论"

    unpinned = asyncio.run(
        memories_router.update_memory_by_id(
            memory.id, _request(), memories_router.MemoryUpdateModel(pinned=False), user=user
        )
    )
    assert unpinned.pinned is False and unpinned.content == "回答先给结论"


def test_someone_else_cannot_pin_my_memory(monkeypatch):
    monkeypatch.setattr(memory_index, "VECTOR_DB_CLIENT", FakeVectorDB())
    owner, other = _user("owner"), _user("other")
    memory = Memories.insert_new_memory(owner.id, "我的规则")
    with pytest.raises(HTTPException) as caught:
        asyncio.run(
            memories_router.update_memory_by_id(
                memory.id, _request(), memories_router.MemoryUpdateModel(pinned=True), user=other
            )
        )
    assert caught.value.status_code == 404
    assert Memories.get_memory_by_id(memory.id).pinned is False
    assert Memories.set_memory_pinned(memory.id, other.id, True) is None


def _memory_tools(monkeypatch, user):
    from open_webui.utils import builtin_tools

    monkeypatch.setattr(builtin_tools, "get_user_native_tools_config",
                        lambda request, user: {"ENABLE_MEMORY_TOOLS": True})
    monkeypatch.setattr(builtin_tools, "folder_id_for_chat", lambda chat_id, user_id: None)
    monkeypatch.setattr(memory_index, "VECTOR_DB_CLIENT", FakeVectorDB())
    monkeypatch.setattr(builtin_tools, "index_memory", lambda request, user, memory: True)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config=SimpleNamespace(ENABLE_WEB_SEARCH=False))))
    return builtin_tools.get_builtin_tools(request, user, {"features": {"memory": True}})


def test_the_model_can_pin_and_rewrite_a_memory(monkeypatch):
    user = SimpleNamespace(id=f"memory-pin-tool-{uuid.uuid4().hex[:8]}", role="user")
    tools = _memory_tools(monkeypatch, user)
    assert {"add_memory", "update_memory", "search_memories", "forget_memory"} <= set(tools)

    saved = asyncio.run(tools["add_memory"]["callable"](content="总是用中文回答", pinned=True))
    assert saved["pinned"] is True

    changed = asyncio.run(
        tools["update_memory"]["callable"](memory_id=saved["id"], content="总是用简体中文回答")
    )
    assert changed["updated"] is True
    stored = Memories.get_memory_by_id(saved["id"])
    assert stored.content == "总是用简体中文回答" and stored.pinned is True

    asyncio.run(tools["update_memory"]["callable"](memory_id=saved["id"], pinned=False))
    assert Memories.get_memory_by_id(saved["id"]).pinned is False


def test_the_model_is_told_when_the_pins_are_full(monkeypatch):
    user = SimpleNamespace(id=f"memory-pin-full-{uuid.uuid4().hex[:8]}", role="user")
    tools = _memory_tools(monkeypatch, user)
    for n in range(MAX_PINNED_MEMORIES):
        Memories.insert_new_memory(user.id, f"规则 {n}", pinned=True)
    answer = asyncio.run(tools["add_memory"]["callable"](content="再来一条", pinned=True))
    assert answer["saved"] is False and "pinned" in answer["error"]


def test_the_model_cannot_change_someone_elses_memory(monkeypatch):
    owner = _user("tool-owner")
    memory = Memories.insert_new_memory(owner.id, "我的规则")
    other = SimpleNamespace(id=f"memory-pin-tool-other-{uuid.uuid4().hex[:8]}", role="user")
    tools = _memory_tools(monkeypatch, other)
    answer = asyncio.run(tools["update_memory"]["callable"](memory_id=memory.id, content="改掉"))
    assert answer["updated"] is False
    assert Memories.get_memory_by_id(memory.id).content == "我的规则"


def test_a_discussion_gets_the_pinned_and_the_closest_ones_while_memory_is_on(monkeypatch):
    user = _user("discuss")
    rule = Memories.insert_new_memory(user.id, "总是用中文回答", pinned=True)
    others = [Memories.insert_new_memory(user.id, f"喜欢的菜 {n}") for n in range(8)]
    stranger = Memories.insert_new_memory(_user("stranger").id, "别人的秘密")
    monkeypatch.setattr(memory_index, "VECTOR_DB_CLIENT",
                        FakeVectorDB({f"user-memory-{user.id}": [rule.id, *(m.id for m in others)]}))

    def read(question="晚饭吃什么"):
        return memory_index.memories_for_discussion(_request(), user, question)

    assert read() == []  # 记忆 is off until the user turns it on
    user.settings = SimpleNamespace(ui={"memory": True})
    rows = read()
    assert [(m["id"], m["pinned"]) for m in rows] == [(rule.id, True), *((m.id, False) for m in others[:4])]
    assert stranger.id not in {m["id"] for m in rows}

    # no index: the ones that share a word with the question, not simply the latest
    class Broken(FakeVectorDB):
        def search(self, *a, **k):
            raise RuntimeError("no embedding model")

    monkeypatch.setattr(memory_index, "VECTOR_DB_CLIENT", Broken())
    Memories.insert_new_memory(user.id, "厨房只有电磁炉")
    assert [m["text"] for m in read("电磁炉能做什么")] == ["总是用中文回答", "厨房只有电磁炉"]
    user.settings = {"ui": {"memory": False}}
    assert read() == []
