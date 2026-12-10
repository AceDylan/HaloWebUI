"""Folder backup, preview and deletion against synthetic in-memory SQLite data only."""
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from open_webui.models import folders as mod
from open_webui.models.bookmarks import MessageBookmark
from open_webui.models.chats import Chat, ChatMessage
from open_webui.models.folders import Folder, Folders, FolderScopeChanged


@pytest.fixture
def sessions(monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    for model in (Folder, Chat, ChatMessage, MessageBookmark):
        model.__table__.create(engine)
    make = sessionmaker(bind=engine)

    @contextmanager
    def local_db():
        with make() as db:
            yield db

    monkeypatch.setattr(mod, "get_db", local_db)
    with make.begin() as db:
        for fid, pid, user in [
            ("root", None, "me"), ("child", "root", "me"), ("leaf", "child", "me"),
            ("other", None, "me"), ("foreign", "root", "other"), ("beyond", "foreign", "me"),
        ]:
            db.add(Folder(id=fid, parent_id=pid, user_id=user, name=fid, created_at=1, updated_at=2))
        for cid, fid, owner, archived, pinned, meta in [
            ("normal", "root", "me", False, False, {}),
            ("pin", "leaf", "me", False, True, {}),
            ("arch", "child", "me", True, False, {}),
            ("both", "child", "me", True, True, {}),
            ("dispatch", "root", "me", False, False, {"dispatched_from": "normal"}),
            ("keep", "other", "me", False, False, {}),
            ("foreign-chat", "root", "other", False, True, {}),
            ("unreachable", "beyond", "me", False, True, {}),
        ]:
            db.add(Chat(id=cid, folder_id=fid, user_id=owner, title=cid, pinned=pinned, archived=archived,
                        meta=meta, chat={"title": cid, "history": {"messages": {"m": {"role": "user", "content": cid}}}},
                        created_at=1, updated_at=2))
            db.add(ChatMessage(id=cid + "-m", chat_id=cid, user_id=owner, role="user", created_at=1, updated_at=2))
            db.add(MessageBookmark(id=cid + "-b", chat_id=cid, user_id=owner, message_id="m", created_at=1))
    yield make
    engine.dispose()


def test_export_and_delete_cover_exactly_the_user_reviewed_chats(sessions):
    p = Folders.get_delete_preview("root", "me")
    assert (p.chats, p.subfolders, p.nested_chats, p.visible, p.hidden, p.archived, p.pinned) == (5, 2, 3, 1, 4, 2, 2)
    result = Folders.export_subtree_chats("root", "me", p.revision)
    assert (result["version"], result["format"], result["scope"]) == (1, "halowebui.chat-backup", "folder")
    rows = {c["restore"]["source_id"]: c for c in result["chats"]}
    assert set(rows) == {"normal", "pin", "arch", "both", "dispatch"}
    assert rows["both"]["restore"]["archived"] and rows["both"]["pinned"]
    assert rows["both"]["restore"]["bookmarks"][0]["message_id"] == "m"
    assert Folders.delete_folder_by_id_and_user_id("root", "me", expected_revision=p.revision)
    with sessions() as db:
        assert {r.id for r in db.query(Folder)} == {"other", "foreign", "beyond"}
        for model, attr in [(Chat, "id"), (ChatMessage, "chat_id"), (MessageBookmark, "chat_id")]:
            assert {getattr(r, attr) for r in db.query(model)} == {"keep", "foreign-chat", "unreachable"}


def test_equal_count_swap_and_changed_visibility_invalidate_preview(sessions):
    p = Folders.get_delete_preview("root", "me")
    with sessions.begin() as db:
        db.get(Chat, "normal").folder_id = "other"
        db.get(Chat, "keep").folder_id = "root"
    p2 = Folders.get_delete_preview("root", "me")
    assert p2.chats == p.chats and p2.revision != p.revision
    with pytest.raises(FolderScopeChanged):
        Folders.export_subtree_chats("root", "me", p.revision)
    with pytest.raises(FolderScopeChanged):
        Folders.delete_folder_by_id_and_user_id("root", "me", expected_revision=p.revision)
    with sessions.begin() as db:
        db.get(Chat, "keep").pinned = True
    with pytest.raises(FolderScopeChanged):
        Folders.delete_folder_by_id_and_user_id("root", "me", expected_revision=p2.revision)
    with sessions() as db:
        assert db.get(Chat, "keep") and db.get(Folder, "root")


def test_missing_and_other_owners_and_cycles(sessions):
    for fid, owner in [("foreign", "me"), ("root", "other"), ("missing", "me")]:
        assert Folders.get_delete_preview(fid, owner) is None
        assert Folders.export_subtree_chats(fid, owner) is None
        assert not Folders.delete_folder_by_id_and_user_id(fid, owner, expected_revision="wrong")
    with sessions.begin() as db:
        db.get(Folder, "root").parent_id = "leaf"
    assert Folders.get_delete_preview("root", "me").chats == 5


def test_partial_failure_rolls_back_all_chat_and_folder_deletes(sessions):
    with sessions.begin() as db:
        db.execute(text("CREATE TRIGGER incomplete BEFORE DELETE ON folder "
                        "BEGIN SELECT RAISE(ABORT, 'fixture failure'); END"))
    rev = Folders.get_delete_preview("root", "me").revision
    from sqlalchemy.exc import IntegrityError
    with pytest.raises(IntegrityError):
        Folders.delete_folder_by_id_and_user_id("root", "me", expected_revision=rev)
    with sessions() as db:
        for model, key in [(Chat, "both"), (Folder, "root"), (ChatMessage, "both-m"), (MessageBookmark, "both-b")]:
            assert db.get(model, key)
    assert Folders.get_delete_preview("root", "me").revision == rev


def test_read_only_preview_export_and_guarded_permission(sessions, monkeypatch):
    from open_webui.routers import folders as r
    user = SimpleNamespace(id="me", role="user")
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config=SimpleNamespace(USER_PERMISSIONS={}))))
    p = r.get_folder_delete_preview("root", user)
    proof = r.FolderDeleteConfirmation(expected_revision=p.revision)
    monkeypatch.setattr(r, "has_permission", lambda *args: False)
    with pytest.raises(HTTPException) as denied:
        r.delete_reviewed_folder(request, "root", proof, user)
    assert denied.value.status_code == 403
    with sessions.begin() as db:
        db.get(Folder, "leaf").parent_id = "other"
    monkeypatch.setattr(r, "has_permission", lambda *args: True)
    for fn in (lambda: r.export_folder_chats("root", proof.expected_revision, user),
               lambda: r.delete_reviewed_folder(request, "root", proof, user)):
        with pytest.raises(HTTPException) as stale:
            fn()
        assert stale.value.status_code == 409
    assert r.get_folder_delete_preview("root", user).chats == 4
