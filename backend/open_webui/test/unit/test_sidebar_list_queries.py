"""The sidebar's folder and pinned lists come from one light query each."""

import asyncio
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from open_webui.models import chats as chats_mod


@pytest.fixture
def db(monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    chats_mod.Chat.__table__.create(engine)
    statements = []
    event.listen(engine, "before_cursor_execute",
                 lambda conn, cursor, statement, *a: statements.append(statement))
    session = sessionmaker(bind=engine)

    @contextmanager
    def get_db():
        with session() as s:
            yield s

    monkeypatch.setattr(chats_mod, "get_db", get_db)
    rows = [
        # id, folder, updated, pinned, archived, meta
        ("a1", "f-a", 30, False, False, {}),
        ("a2", "f-a", 50, False, False, {}),
        ("a3", "f-a", 40, True, False, {}),          # pinned: listed under Pinned instead
        ("a4", "f-a", 60, False, True, {}),          # archived
        ("a5", "f-a", 70, False, False, {"dispatched_from": "x"}),  # a 精答 run's own chat
        ("b1", "f-b", 10, False, False, {}),
        ("p1", None, 80, True, False, {}),
        ("o1", "f-a", 90, False, False, {}),          # someone else's
    ]
    with get_db() as s:
        for chat_id, folder, updated, pinned, archived, meta in rows:
            s.add(chats_mod.Chat(
                id=chat_id, user_id="u2" if chat_id == "o1" else "u1", title=f"T {chat_id}",
                chat={"title": f"T {chat_id}", "history": {"messages": {"m": {"content": "x" * 5000}}}},
                meta=meta, folder_id=folder, pinned=pinned, archived=archived,
                assistant_id="asst-1" if chat_id == "a1" else None,
                created_at=1, updated_at=updated,
            ))
        s.commit()
    statements.clear()
    yield SimpleNamespace(table=chats_mod.ChatTable(), statements=statements)
    engine.dispose()


def test_every_folder_list_in_one_query_without_the_chat_json(db):
    lists = db.table.get_folder_chat_lists_by_user_id(["f-a", "f-b", "f-empty"], "u1")
    assert [c.id for c in lists["f-a"]] == ["a2", "a1"]
    assert [c.id for c in lists["f-b"]] == ["b1"] and lists["f-empty"] == []
    assert lists["f-a"][1].assistant_id == "asst-1" and lists["f-a"][0].title == "T a2"
    selects = [s for s in db.statements if s.lstrip().upper().startswith("SELECT")]
    assert len(selects) == 1
    assert "chat.chat" not in selects[0] and "chat.meta," not in selects[0]
    # the same chats the per-folder query finds
    for folder in ("f-a", "f-b"):
        full = db.table.get_chats_by_folder_id_and_user_id(folder, "u1")
        assert [c.id for c in full] == [c.id for c in lists[folder]]


def test_the_pinned_list_has_no_history(db):
    pinned = db.table.get_pinned_chat_list_by_user_id("u1")
    assert [c.id for c in pinned] == ["p1", "a3"]
    dumped = pinned[0].model_dump()
    assert "chat" not in dumped and "meta" not in dumped
    assert {"id", "title", "updated_at", "folder_id", "assistant_id", "kind"} <= set(dumped)
    selects = [s for s in db.statements if s.lstrip().upper().startswith("SELECT")]
    assert len(selects) == 1 and "chat.chat" not in selects[0]


def test_the_routes_answer_what_the_sidebar_reads(db, monkeypatch):
    from open_webui.routers import chats as chats_router
    from open_webui.routers import folders as folders_router

    monkeypatch.setattr(folders_router, "chat_kinds", lambda user_id, ids: {"a2": "answer"})
    monkeypatch.setattr(folders_router, "chat_origins", lambda user_id, ids: {"a1": "telegram"})
    monkeypatch.setattr(chats_router, "with_kinds", lambda user_id, items: items)
    monkeypatch.setattr(folders_router.Folders, "get_folders_by_user_id", lambda user_id: [
        SimpleNamespace(id="f-a", model_dump=lambda: {"id": "f-a", "name": "A"}),
        SimpleNamespace(id="f-b", model_dump=lambda: {"id": "f-b", "name": "B"}),
    ])
    user = SimpleNamespace(id="u1", role="user")
    folders = asyncio.run(folders_router.get_folders(user=user))
    assert folders[0]["items"]["chats"] == [
        {"title": "T a2", "id": "a2", "folder_id": "f-a", "assistant_id": None, "kind": "answer", "origin": None},
        {"title": "T a1", "id": "a1", "folder_id": "f-a", "assistant_id": "asst-1", "kind": None,
         "origin": "telegram"},
    ]
    pinned = asyncio.run(chats_router.get_user_pinned_chats(user=user))
    assert [c.id for c in pinned] == ["p1", "a3"] and pinned[1].folder_id == "f-a"
