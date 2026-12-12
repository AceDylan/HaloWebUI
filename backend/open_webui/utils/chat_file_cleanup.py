"""Files a deleted chat leaves behind: its own uploads, generated pictures and their
search vectors, removed with it when nothing else still uses them.

Deleting a chat used to delete only its rows; every file it referenced stayed on disk
(uploads/), in the file table and in the vector store (``file-<id>``) for good.

What is removed is deliberately narrow:

* only ids that appear in the deleted chat(s) and name a file row owned by the same
  account the chat belonged to (never another user's file a chat pointed at);
* never a file whose access_control shares it, or whose vectors live in another
  collection (a knowledge base's);
* never a file whose id still appears anywhere else in the database: another chat
  (archived, shared copies, other accounts' clones), chat messages, knowledge bases,
  notes, folders, the image gallery, channels, settings... Every table is read, so a
  use this module does not know about still keeps the file;
* never a path another file row still points at.

Files of chats deleted before this existed are not touched: nothing records which
chat they came from.

Nothing goes at once. Deleting a chat only marks its unused files (meta
``chat_cleanup_due_at``); a daily sweep removes a marked file once
CHAT_FILE_CLEANUP_GRACE_DAYS (default 30) have passed, after reading the whole database
again. A chat exported, deleted and imported back within that time keeps its
attachments: the sweep finds it uses them and takes the mark off. Backups hold chats,
not files, so removing at once would break them.

The work runs on one background thread, after the chat rows are gone, so the delete
answers at once and the reference scan never sees the deleted chat itself."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any, Iterable, Optional

from sqlalchemy import inspect, text

log = logging.getLogger(__name__)

_UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
# Derived from the chat table (rebuilt from it), or the file table itself.
_SKIP_TABLES = {"alembic_version", "file"}
_SKIP_PREFIXES = ("chat_search_", "sqlite_")
_FETCH = 200

# Files a deleted chat left are kept this long, then removed if still unused.
CHAT_FILE_CLEANUP_GRACE_DAYS = float(os.environ.get("CHAT_FILE_CLEANUP_GRACE_DAYS", "30") or 0)
CHAT_FILE_SWEEP_INTERVAL = float(os.environ.get("CHAT_FILE_SWEEP_INTERVAL", str(24 * 3600)) or 0)
CHAT_FILE_SWEEP_STARTUP_DELAY = 900.0
DUE_KEY = "chat_cleanup_due_at"

_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="chat-file-cleanup")


def ids_in(value: Any) -> set[str]:
    """Every UUID-shaped string in ``value`` (a JSON value, or its text)."""
    if value is None:
        return set()
    if isinstance(value, (bytes, bytearray, memoryview)):
        try:
            value = bytes(value).decode("utf-8", "ignore")
        except Exception:
            return set()
    if not isinstance(value, str):
        try:
            value = json.dumps(value, default=str)
        except Exception:
            value = str(value)
    return set(_UUID_RE.findall(value.lower()))


def candidates_from_chats(chats: Iterable[Any]) -> dict[str, set[str]]:
    """``{owner user_id: ids mentioned in their chats}`` for chat rows about to go."""
    found: dict[str, set[str]] = {}
    for chat in chats:
        owner = str(getattr(chat, "user_id", "") or "")
        if not owner or owner.startswith("shared-"):
            continue  # a shared copy's files belong to the original's owner
        ids = ids_in(getattr(chat, "chat", None)) | ids_in(getattr(chat, "meta", None))
        ids.discard(str(getattr(chat, "id", "") or ""))
        if ids:
            found.setdefault(owner, set()).update(ids)
    return found


def _shared(access_control: Any) -> bool:
    if not access_control:
        return False
    if not isinstance(access_control, dict):
        return True
    for grant in access_control.values():
        if not isinstance(grant, dict):
            return True
        if any(grant.get(key) for key in grant):
            return True
    return False


def _owned_files(db, owners: dict[str, set[str]]) -> dict[str, Any]:
    from open_webui.models.files import File

    files: dict[str, Any] = {}
    for owner, ids in owners.items():
        ids = sorted(ids)
        for start in range(0, len(ids), 500):
            rows = db.query(File).filter(File.id.in_(ids[start : start + 500])).all()
            for row in rows:
                # Not shared, and not a file whose vectors live in a knowledge base's
                # collection.
                if row.user_id != owner or not _eligible(row):
                    continue
                files[row.id] = row
    return files


def _still_referenced(db, ids: set[str]) -> set[str]:
    """The ids in ``ids`` that some row outside the file table still mentions."""
    used: set[str] = set()
    # Another file's record may point at one (a video's cover, a converted copy).
    result = db.execute(text('SELECT id, filename, path, data, meta FROM "file"'))
    while True:
        rows = result.fetchmany(_FETCH)
        if not rows:
            break
        for row in rows:
            hits = (ids_in(row[1]) | ids_in(row[2]) | ids_in(row[3]) | ids_in(row[4])) & ids
            hits.discard(row[0])
            used |= hits
    ids = ids - used
    if not ids:
        return used
    inspector = inspect(db.get_bind())
    for table in inspector.get_table_names():
        if table in _SKIP_TABLES or table.startswith(_SKIP_PREFIXES):
            continue
        columns = [c["name"] for c in inspector.get_columns(table)]
        if not columns:
            continue
        quoted = ", ".join(f'"{name}"' for name in columns)
        result = db.execute(text(f'SELECT {quoted} FROM "{table}"'))
        while True:
            rows = result.fetchmany(_FETCH)
            if not rows:
                break
            for row in rows:
                for value in row:
                    if value is None or isinstance(value, (int, float, bool)):
                        continue
                    hits = ids_in(value) & ids
                    if hits:
                        used |= hits
                        ids = ids - hits
                        if not ids:
                            return used
    return used


def _paths_in_use(db, paths: set[str], leaving: set[str]) -> set[str]:
    from open_webui.models.files import File

    if not paths:
        return set()
    rows = db.query(File.id, File.path).filter(File.path.in_(sorted(paths))).all()
    return {row.path for row in rows if row.id not in leaving}


def _recently_mentioned(db, ids: set[str], since: int) -> set[str]:
    """Chats saved while the scan ran (a clone, a reply) may have picked an id up."""
    from open_webui.models.chats import Chat

    rows = db.query(Chat.chat, Chat.meta).filter(Chat.updated_at >= since).all()
    seen: set[str] = set()
    for row in rows:
        seen |= (ids_in(row.chat) | ids_in(row.meta)) & ids
    return seen


def _eligible(row) -> bool:
    """A file this module may remove at all: not shared, vectors in its own collection."""
    if _shared(row.access_control):
        return False
    collection = (row.meta or {}).get("collection_name")
    return not collection or collection == f"file-{row.id}"


def _set_due(row, due: Optional[float]) -> None:
    meta = dict(row.meta or {})
    if due is None:
        meta.pop(DUE_KEY, None)
    else:
        meta[DUE_KEY] = int(due)
    row.meta = meta


def _remove(files: dict[str, Any], kept_paths: set[str]) -> list[str]:
    from open_webui.models.files import Files
    from open_webui.retrieval.vector.connector import VECTOR_DB_CLIENT
    from open_webui.storage.provider import Storage

    removed = []
    for file_id in sorted(files):
        row = files[file_id]
        collection = f"file-{file_id}"
        try:
            if VECTOR_DB_CLIENT.has_collection(collection_name=collection):
                VECTOR_DB_CLIENT.delete_collection(collection_name=collection)
        except Exception as exc:
            log.warning("chat file cleanup: vectors of %s kept: %s", file_id, exc)
            continue
        if not Files.delete_file_by_id(file_id):
            continue
        if row.path and row.path not in kept_paths:
            try:
                Storage.delete_file(row.path)
            except Exception as exc:
                log.warning("chat file cleanup: stored file of %s kept: %s", file_id, exc)
        removed.append(file_id)
    if removed:
        log.info("chat file cleanup: removed %d file(s) no longer used by any chat", len(removed))
    return removed


def _unused(db, files: dict[str, Any]) -> set[str]:
    started = int(time.time()) - 1
    unused = set(files) - _still_referenced(db, set(files))
    return unused - _recently_mentioned(db, unused, started)


def cleanup(owners: dict[str, set[str]], now: Optional[float] = None) -> list[str]:
    """Mark the files ``owners`` names that nothing uses any more; returns their ids.

    A marked file is only removed by ``sweep`` once CHAT_FILE_CLEANUP_GRACE_DAYS have
    passed and it is still unused then, so a chat brought back from a backup in the
    meantime keeps its attachments. With a grace of 0 they go at once."""
    from open_webui.internal.db import get_db

    if not owners:
        return []
    now = time.time() if now is None else now
    with get_db() as db:
        files = _owned_files(db, owners)
        if not files:
            return []
        unused = _unused(db, files)
        if CHAT_FILE_CLEANUP_GRACE_DAYS > 0:
            due = now + CHAT_FILE_CLEANUP_GRACE_DAYS * 86400
            for file_id in unused:
                _set_due(files[file_id], due)  # a later delete starts the wait again
            db.commit()
            if unused:
                log.info("chat file cleanup: %d file(s) will go in %g days if still unused",
                         len(unused), CHAT_FILE_CLEANUP_GRACE_DAYS)
            return sorted(unused)
        leaving = {i: files[i] for i in unused}
        paths = {row.path for row in leaving.values() if row.path}
        kept_paths = _paths_in_use(db, paths, set(leaving))
    return _remove(leaving, kept_paths)


def sweep(now: Optional[float] = None) -> list[str]:
    """Remove marked files whose wait is over and that are still unused; a file that
    something uses again (a restored chat, a re-upload, a share) loses its mark."""
    from open_webui.internal.db import get_db
    from open_webui.models.files import File
    from sqlalchemy import String, cast

    now = time.time() if now is None else now
    with get_db() as db:
        rows = db.query(File).filter(cast(File.meta, String).like(f"%{DUE_KEY}%")).all()
        due: dict[str, Any] = {}
        for row in rows:
            when = (row.meta or {}).get(DUE_KEY)
            if not isinstance(when, (int, float)):
                continue
            if not _eligible(row):
                _set_due(row, None)
            elif when <= now:
                due[row.id] = row
        db.commit()
        if not due:
            return []
        unused = _unused(db, due)
        for file_id in set(due) - unused:
            _set_due(due[file_id], None)
        db.commit()
        leaving = {i: due[i] for i in unused}
        paths = {row.path for row in leaving.values() if row.path}
        kept_paths = _paths_in_use(db, paths, set(leaving))
    return _remove(leaving, kept_paths)


def _run(owners: dict[str, set[str]]) -> list[str]:
    try:
        return cleanup(owners)
    except Exception:
        log.exception("chat file cleanup failed; the files stay")
        return []


def _run_sweep() -> list[str]:
    try:
        return sweep()
    except Exception:
        log.exception("chat file sweep failed; the files stay")
        return []


async def periodic_chat_file_sweep() -> None:
    """Background loop started from the app lifespan. Runs on the same single thread
    as the marking, so a sweep and a delete never read the database at once."""
    if CHAT_FILE_CLEANUP_GRACE_DAYS <= 0 or CHAT_FILE_SWEEP_INTERVAL <= 0:
        return
    await asyncio.sleep(CHAT_FILE_SWEEP_STARTUP_DELAY)
    while True:
        try:
            await asyncio.wrap_future(_executor.submit(_run_sweep))
        except Exception:
            log.exception("chat file sweep failed")
        await asyncio.sleep(CHAT_FILE_SWEEP_INTERVAL)


_pending: dict[str, set[str]] = {}
_pending_lock = threading.Lock()
_queued: Optional[Future] = None


def _drain() -> list[str]:
    global _queued
    with _pending_lock:
        owners = {owner: set(ids) for owner, ids in _pending.items()}
        _pending.clear()
        _queued = None
    return _run(owners)


def schedule(owners: dict[str, set[str]]) -> Optional[Future]:
    """Run ``cleanup`` after the chat rows are committed, one at a time. Deletes that
    arrive while a run waits join it, so deleting ten chats reads the database once."""
    global _queued
    if not owners:
        return None
    with _pending_lock:
        for owner, ids in owners.items():
            _pending.setdefault(owner, set()).update(ids)
        if _queued is not None:
            return _queued
        try:
            _queued = _executor.submit(_drain)
        except RuntimeError:  # interpreter shutting down
            _pending.clear()
            return None
        return _queued
