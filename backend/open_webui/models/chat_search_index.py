"""Full-text index for chat search on SQLite (tables: migration da7cf6cf8599).

chat_search_doc keeps, per chat, the text that search looks in: the lower-cased
title and the lower-cased content of every message, joined by a separator that
no search text contains. chat_search_fts is an FTS5 trigram index over it.

A write to a chat only marks its entry stale (a trigger), so saving a streaming
reply many times costs nothing here. Before a search, the searcher's stale and
missing entries are rebuilt in small batches, newest chats first, within a short
time budget. A chat whose entry is not fresh yet is searched the old way, so the
results never depend on how far the index has got.

The text kept for a chat is the very text the old query compares, so a match on
a fresh entry is exactly a match of the old query:

* old: ``LOWER(title) LIKE '%s%'`` or ``LOWER(content) LIKE '%s%'`` for some
  message, with ``s`` lower-cased in Python. ``s`` then holds no ASCII capital,
  LIKE folds ASCII case only, and LOWER folds ASCII only, so either side holds
  exactly when ``s`` is a substring of the lower-cased title or content.
* new: ``body GLOB '*s*'`` with ``s``'s GLOB characters escaped. GLOB is an exact
  substring test, and ``s`` never spans two parts because it never holds the
  separator.

Search text with LIKE wildcards (``%`` or ``_``) means something else to LIKE, so
it, and anything holding the separator, is searched the old way throughout.
"""

from __future__ import annotations

import logging
import time
from typing import Optional

from sqlalchemy import and_, or_, text

from open_webui.env import SRC_LOG_LEVELS

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])

SEPARATOR = "\x1f"
# An FTS5 trigram index can only narrow a search of three characters or more;
# a shorter one reads the stored text directly, which is still far cheaper than
# taking every chat's JSON apart.
MIN_INDEXED_LENGTH = 3
REFRESH_BATCH = 25
REFRESH_BUDGET_SECONDS = 0.5

_CHAT_TRIGGERS = {
    "chat_search_chat_au": """
        CREATE TRIGGER IF NOT EXISTS chat_search_chat_au AFTER UPDATE OF title, chat ON chat
        BEGIN
            UPDATE chat_search_doc SET stale = 1 WHERE chat_id = new.id AND stale = 0;
        END
    """,
    "chat_search_chat_ad": """
        CREATE TRIGGER IF NOT EXISTS chat_search_chat_ad AFTER DELETE ON chat
        BEGIN
            DELETE FROM chat_search_doc WHERE chat_id = old.id;
        END
    """,
}
_INDEX_OBJECTS = {
    "chat_search_doc",
    "chat_search_fts",
    "chat_search_doc_ai",
    "chat_search_doc_ad",
    "chat_search_doc_au",
}


def _messages_text(alias: str, path: str) -> str:
    return (
        "COALESCE((SELECT group_concat(LOWER(COALESCE(CASE WHEN m.type = 'object' "
        "THEN json_extract(m.value, '$.content') END, '')), char(31)) "
        f"FROM json_each({alias}.chat, '{path}') AS m), '')"
    )


def body_sql(alias: str = "c") -> str:
    """SQL for the text indexed for one chat row named ``alias``."""
    return (
        f"LOWER(COALESCE({alias}.title, '')) || char(31) || "
        f"CASE WHEN json_valid({alias}.chat) THEN "
        f"{_messages_text(alias, '$.history.messages')} || char(31) || "
        f"{_messages_text(alias, '$.messages')} ELSE '' END"
    )


def glob_literal(value: str) -> str:
    """``value`` matched literally inside a GLOB pattern."""
    return "".join(f"[{ch}]" if ch in "*?[" else ch for ch in value)


def usable_for(search_text: str) -> bool:
    """Whether ``search_text`` (already lower-cased) can be answered from the index."""
    return bool(search_text) and not any(ch in search_text for ch in ("%", "_", SEPARATOR))


def index_ready(db) -> bool:
    """Whether the index tables exist, restoring the triggers on ``chat`` if a
    rebuild of that table (an Alembic batch migration) dropped them.

    Without those triggers a chat could change while its entry still read as
    fresh, so their return marks every entry stale."""
    if db.bind.dialect.name != "sqlite":
        return False
    try:
        names = {
            row[0]
            for row in db.execute(
                text(
                    "SELECT name FROM sqlite_master WHERE name LIKE 'chat\\_search\\_%' ESCAPE '\\'"
                )
            )
        }
        if not _INDEX_OBJECTS <= names:
            return False
        missing = [name for name in _CHAT_TRIGGERS if name not in names]
        if missing:
            log.warning("Chat search index: restoring dropped triggers %s", missing)
            for name in missing:
                db.execute(text(_CHAT_TRIGGERS[name]))
            db.execute(text("UPDATE chat_search_doc SET stale = 1"))
            db.commit()
        return True
    except Exception as exc:
        db.rollback()
        log.warning("Chat search index unavailable: %s", exc)
        return False


def refresh_for_user(db, user_id: str, budget_seconds: Optional[float] = None) -> int:
    """Bring this person's stale or missing entries up to date, newest chats first,
    until none are left or the time budget is spent. Returns how many were written.

    A chat left over is still found, the old way, so stopping early only costs speed."""
    statement = text(
        f"""
        INSERT INTO chat_search_doc (chat_id, body, stale)
        SELECT c.id, {body_sql("c")}, 0
        FROM chat AS c
        WHERE c.user_id = :user_id
          AND NOT EXISTS (
              SELECT 1 FROM chat_search_doc AS d WHERE d.chat_id = c.id AND d.stale = 0
          )
        ORDER BY c.updated_at DESC
        LIMIT :batch
        ON CONFLICT (chat_id) DO UPDATE SET body = excluded.body, stale = 0
        """
    )
    written = 0
    if budget_seconds is None:
        budget_seconds = REFRESH_BUDGET_SECONDS
    deadline = time.monotonic() + budget_seconds
    while True:
        try:
            count = db.execute(statement, {"user_id": user_id, "batch": REFRESH_BATCH}).rowcount
            db.commit()
        except Exception as exc:
            db.rollback()
            log.warning("Chat search index refresh stopped: %s", exc)
            break
        written += max(count or 0, 0)
        if not count or count < REFRESH_BATCH or time.monotonic() >= deadline:
            break
    return written


def match_clause(search_text: str, old_match):
    """WHERE clause for a search of ``search_text`` on the table ``chat``.

    A chat with a fresh entry matches on that entry; any other chat on
    ``old_match``, the old query's own test."""
    pattern = f"*{glob_literal(search_text)}*"
    if len(search_text) >= MIN_INDEXED_LENGTH:
        indexed = text(
            """
            chat.id IN (
                SELECT d.chat_id FROM chat_search_doc AS d
                WHERE d.stale = 0
                  AND d.id IN (SELECT rowid FROM chat_search_fts WHERE body GLOB :search_glob)
                  AND d.body GLOB :search_glob
            )
            """
        )
    else:
        indexed = text(
            """
            EXISTS (
                SELECT 1 FROM chat_search_doc AS d
                WHERE d.chat_id = chat.id AND d.stale = 0 AND d.body GLOB :search_glob
            )
            """
        )
    not_indexed = text(
        """
        NOT EXISTS (
            SELECT 1 FROM chat_search_doc AS d WHERE d.chat_id = chat.id AND d.stale = 0
        )
        """
    )
    return or_(
        indexed.bindparams(search_glob=pattern),
        and_(not_indexed, old_match),
    )
