"""A folder's instructions (分组指令) reach every completion of a chat filed in
it: outer folders first, the person's own system prompt kept after them, and
nothing for chats outside a folder, temporary chats or other people's folders."""

import uuid

from open_webui.models.chats import ChatForm, Chats
from open_webui.models.folders import Folders
from open_webui.utils.folder_instructions import (
    MAX_PROJECT_MEMORIES,
    MEMORIES_HEADING,
    add_project_memory,
    apply_folder_instructions_to_body,
    folder_id_for_chat,
    folder_instructions_for_chat,
    folder_knowledge_for_chat,
)


def _user() -> str:
    # The unit DB persists between runs: fresh ids keep earlier runs' rows out.
    return f"folder-instr-{uuid.uuid4().hex[:8]}"


def _folder(user_id: str, name: str, prompt: str | None, parent_id: str | None = None) -> str:
    folder = Folders.insert_new_folder(user_id, name, parent_id)
    assert folder is not None
    if prompt is not None:
        Folders.update_folder_system_prompt_by_id_and_user_id(folder.id, user_id, prompt)
    return folder.id


def _chat(user_id: str, folder_id: str | None) -> str:
    chat = Chats.insert_new_chat(user_id, ChatForm(chat={"title": "t"}))
    assert chat is not None
    if folder_id:
        Chats.update_chat_folder_id_by_id_and_user_id(chat.id, user_id, folder_id)
    return chat.id


def test_chat_in_a_sub_folder_reads_outer_instructions_first():
    user = _user()
    outer = _folder(user, "HaloWebUI", "Project: HaloWebUI.")
    inner = _folder(user, "Frontend", "Svelte 4 only.", parent_id=outer)
    chat_id = _chat(user, inner)

    assert folder_instructions_for_chat(chat_id, user) == "Project: HaloWebUI.\n\nSvelte 4 only."


def test_instructions_go_before_the_persons_own_system_prompt():
    user = _user()
    chat_id = _chat(user, _folder(user, "Ops", "Servers run Debian."))
    form_data = {
        "messages": [
            {"role": "system", "content": "Answer in Chinese."},
            {"role": "user", "content": "hi"},
        ]
    }

    apply_folder_instructions_to_body(form_data, {"chat_id": chat_id}, user)

    assert form_data["messages"][0] == {
        "role": "system",
        "content": "Servers run Debian.\nAnswer in Chinese.",
    }
    assert len(form_data["messages"]) == 2


def test_nothing_changes_without_instructions():
    user = _user()
    plain = _chat(user, None)
    empty_folder = _chat(user, _folder(user, "Empty", "   "))
    for chat_id in (plain, empty_folder, "local:abc", None):
        form_data = {"messages": [{"role": "user", "content": "hi"}]}
        apply_folder_instructions_to_body(form_data, {"chat_id": chat_id}, user)
        assert form_data["messages"] == [{"role": "user", "content": "hi"}]


def test_another_persons_chat_does_not_read_the_folder():
    owner = _user()
    chat_id = _chat(owner, _folder(owner, "Private", "secret context"))

    assert folder_instructions_for_chat(chat_id, _user()) is None


def test_project_memories_follow_the_instructions():
    user = _user()
    outer = _folder(user, "HaloWebUI", "Project: HaloWebUI.")
    inner = _folder(user, "Frontend", None, parent_id=outer)
    chat_id = _chat(user, inner)
    add_project_memory(outer, user, "Deploys go through deploy.sh.")
    add_project_memory(inner, user, "  Svelte 4,\n no runes.  ")

    assert folder_instructions_for_chat(chat_id, user) == (
        "Project: HaloWebUI.\n\n"
        + MEMORIES_HEADING
        + "\n- Deploys go through deploy.sh.\n- Svelte 4, no runes."
    )


def test_project_memories_keep_the_newest_and_refuse_empty_text():
    user = _user()
    folder_id = _folder(user, "Busy", None)
    for i in range(MAX_PROJECT_MEMORIES + 2):
        add_project_memory(folder_id, user, f"note {i}")
    memories = Folders.get_folder_by_id_and_user_id(folder_id, user).meta["project"]["memories"]
    assert len(memories) == MAX_PROJECT_MEMORIES
    assert memories[0]["content"] == "note 2"
    assert memories[-1]["content"] == f"note {MAX_PROJECT_MEMORIES + 1}"

    import pytest

    with pytest.raises(ValueError):
        add_project_memory(folder_id, user, "   ")
    assert add_project_memory(folder_id, _user(), "not mine") is None


def test_project_knowledge_comes_from_the_folder_chain_nearest_first():
    user = _user()
    outer = _folder(user, "Outer", None)
    inner = _folder(user, "Inner", None, parent_id=outer)
    Folders.update_folder_project_by_id_and_user_id(
        outer, user, {"knowledge": [{"id": "kb-a", "type": "collection"}, {"id": "kb-b", "type": "collection"}]}
    )
    Folders.update_folder_project_by_id_and_user_id(
        inner, user, {"knowledge": [{"id": "kb-b", "type": "collection", "name": "inner b"}]}
    )
    chat_id = _chat(user, inner)

    assert folder_id_for_chat(chat_id, user) == inner
    assert [k["id"] for k in folder_knowledge_for_chat(chat_id, user)] == ["kb-b", "kb-a"]
    assert folder_knowledge_for_chat(chat_id, user)[0]["name"] == "inner b"
    assert folder_knowledge_for_chat(_chat(user, None), user) == []
    assert folder_knowledge_for_chat(chat_id, _user()) == []


def test_project_route_keeps_only_readable_knowledge_and_clean_memories():
    import asyncio
    from types import SimpleNamespace

    import pytest
    from fastapi import HTTPException
    from open_webui.models.knowledge import KnowledgeForm, Knowledges
    from open_webui.routers.folders import FolderProjectForm, update_folder_project_by_id

    user = _user()
    person = SimpleNamespace(id=user, role="user")
    folder_id = _folder(user, "Docs", None)
    mine = Knowledges.insert_new_knowledge(user, KnowledgeForm(name="Mine", description="d"))
    private = Knowledges.insert_new_knowledge(
        _user(), KnowledgeForm(name="Theirs", description="d", access_control={})
    )

    form = FolderProjectForm(
        model="gpt-x",
        knowledge=[{"id": mine.id}, {"id": mine.id}],
        memories=[{"content": " a\n b "}],
    )
    updated = asyncio.run(update_folder_project_by_id(folder_id, form, user=person))
    project = updated.meta["project"]
    assert project["model"] == "gpt-x"
    assert project["knowledge"] == [
        {"id": mine.id, "name": "Mine", "description": "d", "type": "collection"}
    ]
    assert project["memories"][0]["content"] == "a b"
    assert project["memories"][0]["id"]

    with pytest.raises(HTTPException) as refused:
        asyncio.run(
            update_folder_project_by_id(
                folder_id, FolderProjectForm(knowledge=[{"id": private.id}]), user=person
            )
        )
    assert refused.value.status_code == 400

    cleared = asyncio.run(update_folder_project_by_id(folder_id, FolderProjectForm(), user=person))
    assert "project" not in (cleared.meta or {})
