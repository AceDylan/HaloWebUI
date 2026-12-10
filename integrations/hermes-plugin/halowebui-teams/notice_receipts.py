"""Gateway-local receipts; no note text, credentials or Bot API payloads are stored."""
import hashlib
import json
import sqlite3
import time
from contextlib import contextmanager

# A send whose answer never came may or may not have arrived. It is not repeated right away and never
# holds back other notices, but a question or a result that was lost must not stay lost: after this
# long it goes out once more (at worst it shows twice). A second lost answer is final.
RESEND_AFTER = 180
UNANSWERED = ("sending", "resending")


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


def _held(state, at):
    return state == "resending" or (state == "sending" and time.time() - at < RESEND_AFTER)


def state_for(store, key):
    """Inspect a single receipt without claiming or retrying its outbound message."""
    with _db(store) as db:
        row = db.execute("SELECT state FROM delivery WHERE key=?", (key,)).fetchone()
        return row[0] if row else None


def held(store, key):
    """Whether ``reserve`` would answer ``uncertain`` now."""
    with _db(store) as db:
        row = db.execute("SELECT state, at FROM delivery WHERE key=?", (key,)).fetchone()
        return bool(row) and _held(*row)


def completion_deployment(store, key, *, pin=False, include=None):
    """Which deployment (if any) the first Telegram completion attempt carries.

    Pin the association before transport: its response, or the process itself, can be lost.
    A pre-upgrade in-flight/accepted receipt cannot promise to carry a new deployment.
    """
    with _db(store) as db:
        db.execute("CREATE TABLE IF NOT EXISTS completion_deploy (key TEXT PRIMARY KEY, event TEXT)")
        row = db.execute("SELECT event FROM completion_deploy WHERE key=?", (key,)).fetchone()
        if row is not None:
            return "pinned", row[0]
        legacy = db.execute("SELECT state FROM delivery WHERE key=?", (key,)).fetchone()
        if legacy and legacy[0] in (*UNANSWERED, "done"):
            return "legacy", None
        if pin:
            db.execute("INSERT INTO completion_deploy VALUES (?,?)", (key, include))
            return "pinned", include
        return "new", None


def reserve(store, key, chunks):
    """What to do with a notice now: ``send`` the part after ``ids``, ``done``, or ``uncertain`` (a part
    is in flight or its answer was lost: repeated once, ``RESEND_AFTER`` later)."""
    at = int(time.time())
    with _db(store) as db:
        row = db.execute("SELECT ids, prefix, state, at FROM delivery WHERE key=?", (key,)).fetchone()
        ids, prefix, state = (json.loads(row[0]), row[1], row[2]) if row else ([], _prefix([]), "ready")
        if state == "done":
            return "done", ids
        if row and _held(state, row[3]):
            return "uncertain", ids
        claim = "resending" if state == "sending" else "sending"
        if len(ids) >= len(chunks) or prefix != _prefix(chunks[:len(ids)]):
            ids, prefix = [], _prefix([])  # reworded since its first parts went out: whole again
        db.execute("INSERT OR REPLACE INTO delivery VALUES (?,?,?,?,?)", (key, json.dumps(ids), prefix, claim, at))
        return "send", ids


def record(store, key, ids, chunks, state):
    with _db(store) as db:
        db.execute("UPDATE delivery SET ids=?, prefix=?, state=? WHERE key=? AND state IN ('sending', 'resending')",
                   (json.dumps(ids), _prefix(chunks[:len(ids)]), state, key))
