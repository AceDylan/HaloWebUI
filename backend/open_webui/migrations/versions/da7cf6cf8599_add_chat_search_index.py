"""Full-text index for chat search (SQLite only).

chat_search_doc holds, per chat, the text that search looks in: the title and
every message's content, lower-cased, one entry per chat. chat_search_fts is an
FTS5 trigram index over that text, kept in step with chat_search_doc by triggers.

Writing a chat only marks its entry stale (one indexed UPDATE), so a reply that
is saved many times while it streams never re-indexes the whole chat. Search
brings stale and missing entries up to date for the person searching, and looks
at a chat it has not indexed yet the old way (models/chat_search_index.py).

PostgreSQL, and a SQLite build without FTS5 trigrams, get nothing here and keep
searching the old way.
"""
import logging

from alembic import op


revision = "da7cf6cf8599"
down_revision = "a0bd2b1732e1"
branch_labels = None
depends_on = None

log = logging.getLogger(__name__)


def _fts5_trigram_available(conn) -> bool:
    try:
        conn.exec_driver_sql(
            "CREATE VIRTUAL TABLE temp.chat_search_probe USING "
            "fts5(x, tokenize=\"trigram case_sensitive 1\")"
        )
        conn.exec_driver_sql("DROP TABLE temp.chat_search_probe")
        return True
    except Exception as exc:  # no FTS5, or SQLite older than 3.34
        log.warning("Chat search index skipped: FTS5 trigram unavailable (%s)", exc)
        return False


STATEMENTS = (
    """
    CREATE TABLE IF NOT EXISTS chat_search_doc (
        id INTEGER PRIMARY KEY,
        chat_id TEXT NOT NULL UNIQUE,
        body TEXT NOT NULL,
        stale INTEGER NOT NULL DEFAULT 0
    )
    """,
    """
    CREATE VIRTUAL TABLE IF NOT EXISTS chat_search_fts USING fts5(
        body, content='chat_search_doc', content_rowid='id',
        tokenize="trigram case_sensitive 1"
    )
    """,
    """
    CREATE TRIGGER IF NOT EXISTS chat_search_doc_ai AFTER INSERT ON chat_search_doc
    BEGIN
        INSERT INTO chat_search_fts(rowid, body) VALUES (new.id, new.body);
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS chat_search_doc_ad AFTER DELETE ON chat_search_doc
    BEGIN
        INSERT INTO chat_search_fts(chat_search_fts, rowid, body)
        VALUES ('delete', old.id, old.body);
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS chat_search_doc_au AFTER UPDATE OF body ON chat_search_doc
    WHEN old.body IS NOT new.body
    BEGIN
        INSERT INTO chat_search_fts(chat_search_fts, rowid, body)
        VALUES ('delete', old.id, old.body);
        INSERT INTO chat_search_fts(rowid, body) VALUES (new.id, new.body);
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS chat_search_chat_au AFTER UPDATE OF title, chat ON chat
    BEGIN
        UPDATE chat_search_doc SET stale = 1 WHERE chat_id = new.id AND stale = 0;
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS chat_search_chat_ad AFTER DELETE ON chat
    BEGIN
        DELETE FROM chat_search_doc WHERE chat_id = old.id;
    END
    """,
)

DROP_STATEMENTS = (
    "DROP TRIGGER IF EXISTS chat_search_chat_ad",
    "DROP TRIGGER IF EXISTS chat_search_chat_au",
    "DROP TRIGGER IF EXISTS chat_search_doc_au",
    "DROP TRIGGER IF EXISTS chat_search_doc_ad",
    "DROP TRIGGER IF EXISTS chat_search_doc_ai",
    "DROP TABLE IF EXISTS chat_search_fts",
    "DROP TABLE IF EXISTS chat_search_doc",
)


def upgrade():
    conn = op.get_bind()
    if conn.dialect.name != "sqlite" or not _fts5_trigram_available(conn):
        return
    for statement in STATEMENTS:
        conn.exec_driver_sql(statement)


def downgrade():
    conn = op.get_bind()
    if conn.dialect.name != "sqlite":
        return
    for statement in DROP_STATEMENTS:
        conn.exec_driver_sql(statement)
