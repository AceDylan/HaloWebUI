"""Chat search on SQLite reads a full-text index of each chat's title and
messages. The index must change nothing about the results: every search below
is run the old way too and must return the same chats in the same order.

A write to a chat only marks its index entry stale; search rebuilds stale and
missing entries, and looks at a chat it has not rebuilt yet the old way."""

import importlib.util
import json
import pathlib
import random
import sqlite3
import uuid

import pytest
from sqlalchemy import create_engine, text

from open_webui.internal.db import get_db
from open_webui.models import chat_search_index
from open_webui.models.chats import Chat, ChatForm, Chats
from open_webui.utils import data_management


def _user() -> str:
    # The unit DB persists between runs: fresh ids keep earlier runs' rows out.
    return f"search-index-{uuid.uuid4().hex[:8]}"


def _chat(user_id: str, title: str, payload: dict, *, updated_at: int) -> str:
    chat = Chats.insert_new_chat(user_id, ChatForm(chat={"title": title}))
    with get_db() as db:
        row = db.get(Chat, chat.id)
        row.title = title
        row.chat = payload
        row.updated_at = updated_at
        db.commit()
    return chat.id


def _history(*contents) -> dict:
    return {
        "history": {
            "messages": {
                f"m{i}": {"id": f"m{i}", "role": "user", "content": content}
                for i, content in enumerate(contents)
            }
        }
    }


def _ids(user_id: str, search: str, **kwargs) -> list[str]:
    return [
        chat.id
        for chat in Chats.get_chats_by_user_id_and_search_text(user_id, search, **kwargs)
    ]


def _old_ids(monkeypatch, user_id: str, search: str, **kwargs) -> list[str]:
    with monkeypatch.context() as patch:
        patch.setattr(chat_search_index, "index_ready", lambda db: False)
        return _ids(user_id, search, **kwargs)


def _doc(chat_id: str):
    with get_db() as db:
        return db.execute(
            text("SELECT body, stale FROM chat_search_doc WHERE chat_id = :id"),
            {"id": chat_id},
        ).first()


def test_index_tables_exist_in_the_unit_database():
    with get_db() as db:
        assert chat_search_index.index_ready(db)


PIECES = [
    "Hello World",
    "hello",
    "部署数据库",
    "我家的猫叫小花",
    "ÉCOLE École école",
    "ΣΊΣΥΦΟΣ",
    "a*b?c[d]e",
    "100% sure_thing",
    "line one\nline two",
    "  padded  ",
    "nginx -s reload",
    "Redis 6379",
]

QUERIES = [
    "hello",
    "HELLO wor",
    "world",
    "o w",
    "部署",
    "数据库",
    "猫",
    "小花",
    "猫叫小花x",
    "école",
    "É",
    "σίσ",
    "a*b",
    "*",
    "?c[",
    "[d]",
    "100%",
    "sure_",
    "e two",
    "padded",
    "6379",
    "reload",
    "nothing like this",
    "ld\x1fhe",
    "tag:none",
    "tag:none hello",
]


def _random_payload(rng: random.Random) -> dict:
    def content():
        kind = rng.random()
        if kind < 0.7:
            return " ".join(rng.sample(PIECES, rng.randint(1, 3)))
        if kind < 0.8:
            return [{"type": "text", "text": rng.choice(PIECES)}]
        if kind < 0.9:
            return None
        return rng.randint(0, 9999)

    payload = {}
    if rng.random() < 0.8:
        messages = {f"m{i}": {"id": f"m{i}", "content": content()} for i in range(rng.randint(0, 4))}
        if rng.random() < 0.2:
            messages["no-content"] = {"id": "no-content", "role": "user"}
        payload["history"] = {"messages": messages}
    if rng.random() < 0.3:
        payload["messages"] = [{"content": content()} for _ in range(rng.randint(0, 3))]
    return payload


def test_indexed_search_returns_what_the_old_query_returns(monkeypatch):
    rng = random.Random(20261211)
    user = _user()
    for i in range(60):
        title = rng.choice(PIECES + ["", "Plain title"])
        _chat(user, title, _random_payload(rng), updated_at=1_000 + i)

    for query in QUERIES:
        old = _old_ids(monkeypatch, user, query, include_archived=True)
        assert _ids(user, query, include_archived=True) == old, query

    with get_db() as db:
        fresh = db.execute(
            text(
                "SELECT COUNT(*) FROM chat_search_doc d JOIN chat c ON c.id = d.chat_id "
                "WHERE c.user_id = :user AND d.stale = 0"
            ),
            {"user": user},
        ).scalar()
    assert fresh == 60


def test_paging_matches_the_old_query(monkeypatch):
    user = _user()
    for i in range(12):
        _chat(user, f"note {i}", _history("shared words here"), updated_at=1_000 + i)

    for skip in (0, 5, 10):
        assert _ids(user, "shared words", skip=skip, limit=5) == _old_ids(
            monkeypatch, user, "shared words", skip=skip, limit=5
        )


def test_an_edited_chat_is_found_by_its_new_text_only():
    user = _user()
    chat_id = _chat(user, "notes", _history("the old wording"), updated_at=1_000)
    assert _ids(user, "old wording") == [chat_id]
    assert _doc(chat_id).stale == 0

    Chats.update_chat_by_id(chat_id, {"title": "notes", **_history("brand new wording")})
    assert _doc(chat_id).stale == 1

    assert _ids(user, "old wording") == []
    assert _ids(user, "new wording") == [chat_id]
    assert _doc(chat_id).stale == 0


def test_a_renamed_chat_is_found_by_its_new_title():
    user = _user()
    chat_id = _chat(user, "first title", _history("body"), updated_at=1_000)
    assert _ids(user, "first title") == [chat_id]

    Chats.update_chat_title_by_id(chat_id, "second title")

    assert _ids(user, "first title") == []
    assert _ids(user, "second title") == [chat_id]


def test_saving_a_chat_does_not_rebuild_its_entry():
    user = _user()
    chat_id = _chat(user, "streaming", _history("partial"), updated_at=1_000)
    _ids(user, "partial")
    body = _doc(chat_id).body

    for i in range(5):
        Chats.update_chat_by_id(chat_id, {"title": "streaming", **_history("partial" + "x" * i)})

    # Still the text from the last search, only marked stale.
    assert _doc(chat_id) == (body, 1)


def test_a_deleted_chat_leaves_the_index():
    user = _user()
    chat_id = _chat(user, "to delete", _history("gone soon"), updated_at=1_000)
    _ids(user, "gone soon")
    assert _doc(chat_id) is not None

    Chats.delete_chat_by_id(chat_id)

    assert _doc(chat_id) is None
    with get_db() as db:
        hits = db.execute(
            text("SELECT COUNT(*) FROM chat_search_fts WHERE body GLOB '*gone soon*'")
        ).scalar()
    assert hits == 0


def test_chats_not_indexed_yet_are_still_found(monkeypatch):
    user = _user()
    ids = [_chat(user, f"chat {i}", _history("needle in here"), updated_at=1_000 + i) for i in range(6)]
    monkeypatch.setattr(chat_search_index, "REFRESH_BATCH", 2)
    monkeypatch.setattr(chat_search_index, "REFRESH_BUDGET_SECONDS", 0)

    assert _ids(user, "needle") == list(reversed(ids))

    with get_db() as db:
        indexed = db.execute(
            text(
                "SELECT d.chat_id FROM chat_search_doc d JOIN chat c ON c.id = d.chat_id "
                "WHERE c.user_id = :user AND d.stale = 0"
            ),
            {"user": user},
        ).scalars().all()
    # One batch per search, newest chats first.
    assert sorted(indexed) == sorted(ids[-2:])


def test_short_searches_read_the_stored_text():
    user = _user()
    chat_id = _chat(user, "pets", _history("我家的猫叫小花"), updated_at=1_000)
    _chat(user, "other", _history("没有"), updated_at=1_001)

    assert _ids(user, "猫") == [chat_id]
    assert _ids(user, "小花") == [chat_id]


def test_dropped_chat_triggers_come_back_and_mark_everything_stale():
    user = _user()
    chat_id = _chat(user, "trigger test", _history("kept fresh"), updated_at=1_000)
    _ids(user, "kept fresh")
    with get_db() as db:
        db.execute(text("DROP TRIGGER chat_search_chat_au"))
        db.commit()

    with get_db() as db:
        assert chat_search_index.index_ready(db)
        names = set(db.execute(text("SELECT name FROM sqlite_master WHERE type = 'trigger'")).scalars())
    assert "chat_search_chat_au" in names
    assert _doc(chat_id).stale == 1

    Chats.update_chat_by_id(chat_id, {"title": "trigger test", **_history("changed text")})
    assert _ids(user, "kept fresh") == []
    assert _ids(user, "changed text") == [chat_id]


def test_search_text_the_index_cannot_answer():
    assert chat_search_index.usable_for("hello")
    assert not chat_search_index.usable_for("")
    assert not chat_search_index.usable_for("100%")
    assert not chat_search_index.usable_for("sure_thing")
    assert not chat_search_index.usable_for("a\x1fb")


def test_glob_characters_are_matched_literally():
    assert chat_search_index.glob_literal("a*b?c[d]") == "a[*]b[?]c[[]d]"
    connection = sqlite3.connect(":memory:")
    pattern = f"*{chat_search_index.glob_literal('a*b?c[d]')}*"
    assert connection.execute("SELECT 'xa*b?c[d]y' GLOB ?", (pattern,)).fetchone()[0] == 1
    assert connection.execute("SELECT 'xaZbZcdy' GLOB ?", (pattern,)).fetchone()[0] == 0


def test_backup_merges_leave_the_index_tables_alone():
    connection = sqlite3.connect(":memory:")
    connection.executescript(
        """
        CREATE TABLE chat (id TEXT PRIMARY KEY);
        CREATE TABLE chat_search_doc (id INTEGER PRIMARY KEY, chat_id TEXT, body TEXT, stale INTEGER);
        CREATE VIRTUAL TABLE chat_search_fts USING fts5(body, content='chat_search_doc', content_rowid='id');
        """
    )
    tables = data_management._sqlite_user_tables(connection.cursor())
    assert tables == ["chat"]


def _load_migration():
    path = (
        pathlib.Path(__file__).parents[2]
        / "migrations/versions/da7cf6cf8599_add_chat_search_index.py"
    )
    spec = importlib.util.spec_from_file_location("chat_search_index_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


def test_migration_roundtrip(tmp_path):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    migration = _load_migration()
    engine = create_engine(f"sqlite:///{tmp_path}/migration.db")
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE chat (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, chat JSON, updated_at INTEGER)"
        )
        migration.op = Operations(MigrationContext.configure(connection))
        migration.upgrade()
        names = set(connection.exec_driver_sql("SELECT name FROM sqlite_master").scalars())
        assert {"chat_search_doc", "chat_search_fts", "chat_search_chat_au", "chat_search_chat_ad"} <= names

        connection.exec_driver_sql(
            "INSERT INTO chat VALUES ('c1', 'u', 'Title', ?, 1)",
            (json.dumps(_history("Some Text")),),
        )
        connection.exec_driver_sql(
            f"INSERT INTO chat_search_doc (chat_id, body) SELECT c.id, {chat_search_index.body_sql('c')} FROM chat c"
        )
        body = connection.exec_driver_sql("SELECT body FROM chat_search_doc").scalar()
        assert body == "title\x1fsome text\x1f"
        connection.exec_driver_sql("UPDATE chat SET title = 'New' WHERE id = 'c1'")
        assert connection.exec_driver_sql("SELECT stale FROM chat_search_doc").scalar() == 1

        migration.downgrade()
        names = set(connection.exec_driver_sql("SELECT name FROM sqlite_master").scalars())
        assert not {n for n in names if n.startswith("chat_search")}
        connection.exec_driver_sql("UPDATE chat SET title = 'Again' WHERE id = 'c1'")
    engine.dispose()


def test_migration_skips_postgres_and_missing_fts5(monkeypatch):
    migration = _load_migration()

    class Conn:
        def __init__(self, dialect):
            self.dialect = type("D", (), {"name": dialect})()
            self.statements = []

        def exec_driver_sql(self, statement):
            if "fts5" in statement and self.dialect.name == "sqlite":
                raise sqlite3.OperationalError("no such module: fts5")
            self.statements.append(statement)

    for dialect in ("postgresql", "sqlite"):
        conn = Conn(dialect)
        monkeypatch.setattr(migration, "op", type("Op", (), {"get_bind": staticmethod(lambda: conn)}))
        migration.upgrade()
        assert conn.statements == []


@pytest.mark.parametrize("value", ["not json", None])
def test_unreadable_chat_json_indexes_the_title_only(value):
    connection = sqlite3.connect(":memory:")
    connection.execute("CREATE TABLE chat (id TEXT, title TEXT, chat TEXT)")
    connection.execute("INSERT INTO chat VALUES ('c', 'T', ?)", (value,))
    body = connection.execute(f"SELECT {chat_search_index.body_sql('c')} FROM chat c").fetchone()[0]
    assert body == "t\x1f"
