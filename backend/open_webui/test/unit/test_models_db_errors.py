"""A model lookup tells "not there" (None, quietly) from "the database failed"
(None or False as before, and the failure in the log with the ids)."""

import logging
from contextlib import contextmanager

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from open_webui.models import chats as chats_mod
from open_webui.models import users as users_mod


@pytest.fixture
def chat_table(monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    chats_mod.Chat.__table__.create(engine)
    session = sessionmaker(bind=engine)

    @contextmanager
    def get_db():
        with session() as db:
            yield db

    monkeypatch.setattr(chats_mod, "get_db", get_db)
    monkeypatch.setattr(chats_mod.ChatMessages, "upsert_message", lambda **_kwargs: None)
    with get_db() as db:
        db.add(chats_mod.Chat(id="c1", user_id="u1", title="t", created_at=1, updated_at=1,
                              chat={"title": "t", "history": {"messages": {}, "currentId": None}}))
        db.commit()
    yield chats_mod.ChatTable()
    engine.dispose()


@pytest.fixture
def broken_db(monkeypatch):
    @contextmanager
    def get_db():
        raise RuntimeError("database is locked")
        yield  # pragma: no cover

    monkeypatch.setattr(chats_mod, "get_db", get_db)
    monkeypatch.setattr(users_mod, "get_db", get_db)


def _errors(caplog):
    return [r for r in caplog.records if r.levelno >= logging.ERROR]


def test_a_missing_chat_is_none_without_an_error(chat_table, caplog):
    with caplog.at_level(logging.DEBUG):
        assert chat_table.get_chat_by_id("nope") is None
        assert chat_table.get_chat_by_id_and_user_id("c1", "someone-else") is None
        assert chat_table.update_chat_by_id("nope", {"title": "x"}) is None
        assert chat_table.toggle_chat_pinned_by_id("nope") is None
        assert chat_table.delete_all_tags_by_id_and_user_id("nope", "u1") is False
    assert _errors(caplog) == []
    assert chat_table.get_chat_by_id("c1").id == "c1"


def test_a_failed_chat_write_is_logged_with_the_chat_id(chat_table, broken_db, caplog):
    with caplog.at_level(logging.ERROR):
        assert chat_table.update_chat_by_id("c1", {"title": "x"}) is None
        assert chat_table.get_chat_by_id("c1") is None
        assert chat_table.delete_chat_by_id("c1") is False
    messages = [r.getMessage() for r in _errors(caplog)]
    assert any("update_chat_by_id failed (id=c1)" in m for m in messages)
    assert any("get_chat_by_id failed (id=c1)" in m for m in messages)
    assert any("delete_chat_by_id failed (id=c1)" in m for m in messages)
    assert all(r.exc_info for r in _errors(caplog))  # the traceback is kept


def test_a_missing_user_is_quiet_and_a_failed_lookup_is_not(monkeypatch, caplog):
    engine = create_engine("sqlite:///:memory:")
    users_mod.User.__table__.create(engine)
    session = sessionmaker(bind=engine)

    @contextmanager
    def get_db():
        with session() as db:
            yield db

    monkeypatch.setattr(users_mod, "get_db", get_db)
    table = users_mod.UsersTable()
    with caplog.at_level(logging.DEBUG):
        assert table.get_user_by_id("nope") is None
        assert table.get_user_by_email("nobody@example.com") is None
        assert table.get_user_by_api_key("sk-nope") is None
        assert table.update_user_role_by_id("nope", "admin") is None
        assert table.get_user_webhook_url_by_id("nope") is None
    assert _errors(caplog) == []

    @contextmanager
    def broken():
        raise RuntimeError("disk I/O error")
        yield  # pragma: no cover

    monkeypatch.setattr(users_mod, "get_db", broken)
    with caplog.at_level(logging.ERROR):
        assert table.get_user_by_id("u9") is None
    assert any("get_user_by_id failed (id=u9)" in r.getMessage() for r in _errors(caplog))


def test_sqlite_waits_for_a_busy_writer_instead_of_failing_at_once():
    from open_webui.internal import db as db_mod

    assert db_mod.SQLITE_BUSY_TIMEOUT_SECONDS == 15
    if "sqlite" not in str(db_mod.engine.url):
        pytest.skip("not a SQLite database")
    with db_mod.engine.connect() as conn:
        assert conn.exec_driver_sql("PRAGMA busy_timeout").scalar() == 15000
