"""Gateway-local receipts; no note text, credentials or Bot API payloads are stored."""
import hashlib
import json
import sqlite3
import time
from contextlib import contextmanager

# A send whose answer never came may or may not have arrived. Not repeated right away, but a notice
# that stays unsent also holds back every later one of its team: after this long it goes again (at
# worst the part in doubt shows twice).
RESEND_AFTER = 180


@contextmanager
def _db(store):
    path = store.with_name(store.name + ".receipts.sqlite")
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=5)
    try:
        db.execute("CREATE TABLE IF NOT EXISTS delivery (key TEXT PRIMARY KEY, ids TEXT NOT NULL, "
                   "prefix TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS number (key TEXT PRIMARY KEY, n INTEGER NOT NULL)")
        db.execute("BEGIN IMMEDIATE")
        yield db
        db.commit()
    finally:
        db.close()


def next_number(store, platform, chat_id, observed=0):
    key = json.dumps([platform, str(chat_id)])
    with _db(store) as db:
        old = db.execute("SELECT n FROM number WHERE key=?", (key,)).fetchone()
        # The old parser only accepted 1–999. Never recycle a pre-upgrade card after migration.
        n = max(999, old[0] if old else 0, observed) + 1
        db.execute("INSERT OR REPLACE INTO number VALUES (?,?)", (key, n))
    return n


def delivery_key(owner, team_id, chat_id, thread_id, event):
    return json.dumps([owner, team_id, str(chat_id), str(thread_id or ""), event])


def _prefix(chunks):
    return hashlib.sha256(json.dumps(chunks, ensure_ascii=False).encode()).hexdigest()


def reserve(store, key, chunks):
    """What to do with a notice now: ``send`` the part after ``ids``, ``done``, or ``uncertain`` (a part
    is in flight or its answer was lost: wait ``RESEND_AFTER`` before sending it again)."""
    at = int(time.time())
    with _db(store) as db:
        row = db.execute("SELECT ids, prefix, state, at FROM delivery WHERE key=?", (key,)).fetchone()
        ids, prefix, state = (json.loads(row[0]), row[1], row[2]) if row else ([], _prefix([]), "ready")
        if state == "done":
            return "done", ids
        if state == "sending" and 0 <= at - row[3] < RESEND_AFTER:
            return "uncertain", ids
        if len(ids) >= len(chunks) or prefix != _prefix(chunks[:len(ids)]):
            ids, prefix = [], _prefix([])  # reworded since its first parts went out: whole again
        db.execute("INSERT OR REPLACE INTO delivery VALUES (?,?,?,?,?)", (key, json.dumps(ids), prefix, "sending", at))
        return "send", ids


def record(store, key, ids, chunks, state):
    with _db(store) as db:
        db.execute("UPDATE delivery SET ids=?, prefix=?, state=? WHERE key=? AND state='sending'",
                   (json.dumps(ids), _prefix(chunks[:len(ids)]), state, key))
