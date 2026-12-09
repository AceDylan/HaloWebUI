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
    saved = asyncio.run(api.update_note_by_id(note.id, model.NoteForm(title="Private title",
                             content="private new text"), actor("alice")))
    assert saved.access_control == {} and saved.content == "private new text"
    notice = send.await_args.args[1]["data"]
    assert notice == {"type": "content:update", "version": 1}
