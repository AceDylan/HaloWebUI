import asyncio
from contextlib import contextmanager
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from open_webui.models import notes as model
from open_webui.models.users import UserNameResponse
from open_webui.routers import notes as api
from open_webui.socket import main as socket
from open_webui.utils.access_control import Groups


def actor(ident):
    return UserNameResponse(id=ident, role="user", name=ident, profile_image_url="")


@pytest.fixture
def note(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'notes.db'}")
    model.Note.__table__.create(engine)

    @contextmanager
    def db():
        with Session(engine) as session:
            yield session

    monkeypatch.setattr(model, "get_db", db)
    monkeypatch.setattr(Groups, "get_groups_by_member_id", lambda _u: [])
    # The database contains no chat table: the source link can't be resolved, but the note can.
    return asyncio.run(api.create_note(None, model.NoteForm(
        title="Ops", content="Source: /c/deleted-chat\n\nselected lines", access_control={}), actor("alice")))


def test_private_excerpt_is_independent_and_not_readable_by_peers(note):
    assert asyncio.run(api.get_note_by_id(note.id, actor("alice"))).content.endswith("selected lines")
    assert asyncio.run(api.get_notes(None, actor("bob"))) == []
    with pytest.raises(HTTPException) as exc:
        asyncio.run(api.get_note_by_id(note.id, actor("bob")))
    assert exc.value.status_code == 403


def test_room_join_checks_real_note_acl(note, monkeypatch):
    monkeypatch.setattr(socket, "SESSION_POOL", {
        "owner": actor("alice").model_dump(), "peer": actor("bob").model_dump()
    })
    enter, emit = AsyncMock(), AsyncMock()
    monkeypatch.setattr(socket.sio, "enter_room", enter)
    monkeypatch.setattr(socket.sio, "emit", emit)
    monkeypatch.setattr(socket.sio.manager, "get_participants", lambda **k: [])
    asyncio.run(socket.note_join("peer", {"note_id": note.id}))
    enter.assert_not_awaited()
    asyncio.run(socket.note_join("owner", {"note_id": note.id}))
    enter.assert_awaited_once_with("owner", f"note:{note.id}")


def test_updates_notify_without_broadcasting_text_or_title(note, monkeypatch):
    send = AsyncMock()
    monkeypatch.setattr(api.sio, "emit", send)
    saved = asyncio.run(api.update_note_by_id(note.id, model.NoteUpdateForm(title="Private title",
                             content="private new text"), actor("alice")))
    assert saved.access_control == {} and saved.content == "private new text"
    notice = send.await_args.args[1]["data"]
    assert notice == {"type": "content:update", "version": 1}


def test_stale_save_returns_conflict_without_writing_or_notifying(note, monkeypatch):
    emit = AsyncMock()
    monkeypatch.setattr(api.sio, "emit", emit)
    def save(**changes):
        return asyncio.run(api.update_note_by_id(
            note.id, model.NoteUpdateForm(**changes), actor("alice")
        ))

    first = save(title="phone", content="new body", expected_version=0)
    assert first.meta["version"] == 1
    with pytest.raises(HTTPException) as caught:
        save(title="older desktop draft", content="old body", expected_version=0)
    assert (caught.value.status_code, caught.value.detail) == (409, "note_version_conflict")
    assert model.Notes.get_note_by_id(note.id).content == "new body"
    emit.assert_awaited_once()

    # The old editor sends the version inside meta. Metadata-only updates never
    # resend the title, body or ACL; legacy unversioned clients fail closed on v2.
    moved = save(meta={"version": 1, "order": 7})
    assert (moved.title, moved.content, moved.meta["order"], moved.meta["version"]) == (
        "phone", "new body", 7, 2
    )
    with pytest.raises(HTTPException) as caught:
        save(title="stale", content="no version supplied")
    assert caught.value.status_code == 409 and model.Notes.get_note_by_id(note.id) == moved


def test_simultaneous_saves_from_the_same_baseline_have_exactly_one_winner(note, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    original = model.Notes.update_note_by_id
    barrier = Barrier(2)
    def raced(*args, **kwargs):
        # Both requests passed the initial read/ACL/version checks before either SQL write.
        barrier.wait(timeout=5)
        return original(*args, **kwargs)
    monkeypatch.setattr(model.Notes, "update_note_by_id", raced)
    send = AsyncMock()
    monkeypatch.setattr(api.sio, "emit", send)
    def device(text):
        try:
            return asyncio.run(api.update_note_by_id(note.id, model.NoteUpdateForm(
                title="new", content=text, expected_version=0), actor("alice"))).content
        except HTTPException as error:
            assert error.status_code == 409
            return None
    with ThreadPoolExecutor(max_workers=2) as pool:
        answers = list(pool.map(device, ["phone", "laptop"]))
    assert answers.count(None) == 1
    winner = model.Notes.get_note_by_id(note.id)
    assert winner.content in answers and winner.meta["version"] == 1
    send.assert_awaited_once()


def test_search_matches_tail_without_exposing_it_or_inaccessible_rows(note):
    for owner, name, body, acl in [
        ("alice", "A hidden", "x" * 210 + "needle%", {}),
        ("bob", "B own", "x" * 240 + "Needle%", {}),
        ("alice", "C shared", "x" * 240 + "needle%", {"read": {"user_ids": ["bob"]}}),
        ("bob", "D not a match", "needle!", {}),
    ]:
        model.Notes.insert_new_note(owner, model.NoteForm(title=name, content=body, access_control=acl))
    def page(offset):
        return api.search_notes("needle%", offset, 1, "name", actor("bob"))
    first, second = page(0), page(1)
    assert [n.title for n in first.items + second.items] == ["B own", "C shared"]
    assert all(n.content == "x" * 200 and n.data is None for n in first.items + second.items)
    assert first.has_more and not second.has_more and not page(2).items


def test_default_private_and_explicit_legacy_sharing_survive_edits(note, monkeypatch):
    monkeypatch.setattr(api.sio, "emit", AsyncMock())
    owner, peer = actor("alice"), actor("bob")
    private = asyncio.run(api.create_note(None, model.NoteForm(title="new"), owner))
    public = asyncio.run(api.create_note(None, model.NoteForm(title="old", access_control=None), owner))
    assert private.access_control == {}
    saved = asyncio.run(api.update_note_by_id(public.id, model.NoteUpdateForm(content="edited"), owner))
    assert saved.access_control is None
    assert [n.id for n in asyncio.run(api.get_notes(None, peer))] == [public.id]
    asyncio.run(api.update_note_by_id(public.id, model.NoteUpdateForm(access_control={}, expected_version=1), owner))
    assert asyncio.run(api.get_notes(None, peer)) == []
    assert asyncio.run(api.get_note_by_id(public.id, owner)).content == "edited"


def test_collaborator_can_edit_but_not_publish(note, monkeypatch):
    monkeypatch.setattr(api.sio, "emit", AsyncMock())
    peer = actor("bob")
    scope = {"read": {"user_ids": ["bob"]}, "write": {"user_ids": ["bob"]}}
    shared = asyncio.run(api.create_note(None, model.NoteForm(title="team", access_control=scope), actor("alice")))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(api.update_note_by_id(shared.id, model.NoteUpdateForm(access_control=None), peer))
    assert exc.value.status_code == 403
    assert asyncio.run(api.update_note_by_id(shared.id, model.NoteUpdateForm(content="edited"), peer)).access_control == scope
