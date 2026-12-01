"""Revoked sign-in sessions: one signed out, or every one of a user's older ones.

A session is the line of tokens one sign-in produces: the token the sign-in
returns and the ones ``GET /api/v1/auths/`` renews it with all carry the same
``sid`` claim (utils/auth.create_token). Two kinds of entry:

- ``sessions``: ``{sid: expires_at}`` — signed out (``/auths/signout``). Kept until
  no token of that session can still be unexpired, then pruned.
- ``users``: ``{user_id: {"before": ts, "keep_sid": sid}}`` — tokens of that user
  issued before ``before`` are void, except the session ``keep_sid`` (the one the
  password was changed from, so that tab stays signed in).

Stored as a small JSON file in DATA_DIR, not in the database: no schema change,
so an older image rolled back onto this data still starts (it ignores the file,
and with it these revocations). Writes are atomic (temp file + rename); every
worker re-reads the file when it changed, at most once a second.
"""

import json
import logging
import os
import threading
import time
from typing import Optional

from open_webui.env import DATA_DIR, SRC_LOG_LEVELS

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

REVOCATIONS_FILE = "auth_session_revocations.json"
# A user rule outlives every token it can void: the longest session lifetime
# anyone would configure. Older rules are dropped.
USER_RULE_RETENTION_SECONDS = 400 * 86400
RELOAD_CHECK_SECONDS = 1.0

_lock = threading.RLock()
_state: dict = {"mtime": None, "checked": 0.0, "data": {"sessions": {}, "users": {}}}


def _path() -> str:
    return os.path.join(str(DATA_DIR), REVOCATIONS_FILE)


def _empty() -> dict:
    return {"sessions": {}, "users": {}}


def _read() -> dict:
    """The current data, re-read when the file changed (another worker wrote it)."""
    now = time.monotonic()
    with _lock:
        if now - _state["checked"] < RELOAD_CHECK_SECONDS:
            return _state["data"]
        _state["checked"] = now
        try:
            mtime = os.stat(_path()).st_mtime_ns
        except OSError:
            mtime = None
        if mtime == _state["mtime"]:
            return _state["data"]
        data = _empty()
        if mtime is not None:
            try:
                with open(_path(), encoding="utf-8") as handle:
                    loaded = json.load(handle)
                if isinstance(loaded, dict):
                    for key in ("sessions", "users"):
                        if isinstance(loaded.get(key), dict):
                            data[key] = loaded[key]
            except (OSError, ValueError) as e:
                # Keep what we had rather than forgetting every revocation.
                log.error("session revocations unreadable (%s); keeping the last copy", e)
                return _state["data"]
        _state["mtime"] = mtime
        _state["data"] = data
        return data


def _write(data: dict) -> None:
    now = int(time.time())
    data["sessions"] = {
        sid: expires_at
        for sid, expires_at in data["sessions"].items()
        if isinstance(expires_at, (int, float)) and expires_at > now
    }
    data["users"] = {
        user_id: rule
        for user_id, rule in data["users"].items()
        if isinstance(rule, dict)
        and isinstance(rule.get("before"), (int, float))
        and rule["before"] > now - USER_RULE_RETENTION_SECONDS
    }
    path = _path()
    temporary = f"{path}.tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False)
    os.replace(temporary, path)
    try:
        _state["mtime"] = os.stat(path).st_mtime_ns
    except OSError:
        _state["mtime"] = None
    _state["data"] = data
    _state["checked"] = time.monotonic()


def _mutable() -> dict:
    _state["checked"] = 0.0  # always look at the file before changing it
    current = _read()
    return {"sessions": dict(current["sessions"]), "users": dict(current["users"])}


def revoke_session(sid: str, expires_at: int) -> None:
    """Void every token of sign-in session ``sid`` until ``expires_at``."""
    if not sid:
        return
    with _lock:
        data = _mutable()
        key = str(sid)
        data["sessions"][key] = max(int(expires_at), int(data["sessions"].get(key) or 0))
        _write(data)


def revoke_user_sessions(user_id: str, *, keep_sid: Optional[str] = None) -> int:
    """Void every token of ``user_id`` issued until now, except session ``keep_sid``.

    Returns the cut-off: tokens with ``iat`` below it are void. It is a second
    ahead of now, because ``iat`` is whole seconds and a token issued earlier in
    this very second must not slip through."""
    before = int(time.time()) + 1
    with _lock:
        data = _mutable()
        rule = {"before": before}
        if keep_sid:
            rule["keep_sid"] = str(keep_sid)
        data["users"][str(user_id)] = rule
        _write(data)
    return before


def is_session_revoked(sid: Optional[str]) -> bool:
    if not sid:
        return False
    expires_at = _read()["sessions"].get(str(sid))
    return isinstance(expires_at, (int, float)) and expires_at > time.time()


def user_rule(user_id: Optional[str]) -> Optional[dict]:
    if not user_id:
        return None
    rule = _read()["users"].get(str(user_id))
    return rule if isinstance(rule, dict) else None
