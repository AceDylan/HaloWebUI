"""Password guessing throttle for the sign-in endpoints.

Failed sign-ins are counted per client IP and per account (the email tried). A key
with LOGIN_FAILURE_LIMIT failures inside LOGIN_FAILURE_WINDOW_SECONDS is locked
for LOGIN_LOCK_SECONDS: every attempt on it is answered 429 with Retry-After,
without checking the password. A successful sign-in clears its keys.

In process memory, which is exact with one uvicorn worker (the default,
``UVICORN_WORKERS=1``); with N workers an attacker gets N times the attempts.
The client IP is ``request.client.host``, which uvicorn's proxy-header handling
sets from X-Forwarded-For only for connections from a trusted proxy
(``FORWARDED_ALLOW_IPS``, backend/start.sh). Bounded: at most
LOGIN_THROTTLE_MAX_KEYS keys, idle ones are dropped first.
"""

import os
import threading
import time
from collections import deque
from typing import Iterable, Optional


def _int_env(name: str, default: int) -> int:
    try:
        value = int(os.environ.get(name, "") or default)
    except ValueError:
        return default
    return value if value > 0 else default


LOGIN_FAILURE_WINDOW_SECONDS = _int_env("LOGIN_FAILURE_WINDOW_SECONDS", 300)
LOGIN_FAILURE_LIMIT = _int_env("LOGIN_FAILURE_LIMIT", 10)
LOGIN_LOCK_SECONDS = _int_env("LOGIN_LOCK_SECONDS", 900)
LOGIN_THROTTLE_MAX_KEYS = 10000

_lock = threading.Lock()
# key -> {"failures": deque[timestamps], "locked_until": float, "seen": float}
_entries: dict[str, dict] = {}


def throttle_keys(client_ip: Optional[str], account: Optional[str]) -> list[str]:
    keys = []
    if client_ip:
        keys.append(f"ip:{client_ip}")
    if account:
        keys.append(f"account:{account.strip().lower()}")
    return keys


def _prune(now: float) -> None:
    stale = [
        key
        for key, entry in _entries.items()
        if entry["locked_until"] <= now
        and (not entry["failures"] or entry["failures"][-1] <= now - LOGIN_FAILURE_WINDOW_SECONDS)
    ]
    for key in stale:
        del _entries[key]
    if len(_entries) >= LOGIN_THROTTLE_MAX_KEYS:
        # Still full of live keys: drop the least recently seen unlocked ones.
        for key, _entry in sorted(
            ((k, e) for k, e in _entries.items() if e["locked_until"] <= now),
            key=lambda item: item[1]["seen"],
        )[: len(_entries) - LOGIN_THROTTLE_MAX_KEYS + 1]:
            del _entries[key]


def retry_after(keys: Iterable[str], now: Optional[float] = None) -> Optional[int]:
    """Seconds until these keys may try again; None when they may now."""
    now = time.time() if now is None else now
    wait = 0.0
    with _lock:
        for key in keys:
            entry = _entries.get(key)
            if entry and entry["locked_until"] > now:
                wait = max(wait, entry["locked_until"] - now)
    return int(wait) + 1 if wait > 0 else None


def record_failure(keys: Iterable[str], now: Optional[float] = None) -> Optional[int]:
    """Count a failed sign-in; the lock (seconds) when this one set it off."""
    now = time.time() if now is None else now
    locked = None
    with _lock:
        if len(_entries) >= LOGIN_THROTTLE_MAX_KEYS:
            _prune(now)
        for key in keys:
            entry = _entries.setdefault(
                key, {"failures": deque(), "locked_until": 0.0, "seen": now}
            )
            entry["seen"] = now
            failures = entry["failures"]
            while failures and failures[0] <= now - LOGIN_FAILURE_WINDOW_SECONDS:
                failures.popleft()
            failures.append(now)
            if len(failures) >= LOGIN_FAILURE_LIMIT:
                entry["locked_until"] = now + LOGIN_LOCK_SECONDS
                failures.clear()
                locked = LOGIN_LOCK_SECONDS
    return locked


def record_success(keys: Iterable[str]) -> None:
    with _lock:
        for key in keys:
            _entries.pop(key, None)


def reset() -> None:
    with _lock:
        _entries.clear()
