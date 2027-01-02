"""Per-user cross-device save of Halo Orbit (src/lib/components/orbit), one JSON file in DATA_DIR.

The server does not know the games' rules. A save is six kinds of numbers and names, each merged
in the one way that lets two devices write in any order without wiping each other:

- ``n``    counters that only grow (coins earned, coins spent, catches of a fish…): the larger;
- ``lo``   records where less is better (best time): the smaller;
- ``own``  what has been unlocked: the union;
- ``day``  the same counters for one day (daily tasks), the latest ``DAYS_KEEP`` days;
- ``pref`` choices (the pilot picked, sound off): the later one, by ``at``;
- ``doc``  things laid out by hand (the port, a ship, a menu) as one text each: the later one of
  each, by its own ``at``.

One thing is paid here: the till and the 竣工礼包 of 星港建设 (``collect``), so that the Bookmark Hub
can take them without opening the port.

What the games kept before 2027 (``users`` in the same file: aquarium, daily seals) is left as it
was, so an older image still reads it, and is carried over into the first save made here.
"""

import json
import logging
import math
import os
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from open_webui.env import DATA_DIR

log = logging.getLogger(__name__)

FILE = "orbit_state.json"
KEY_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,47}$")
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MAX_KEYS = 4000  # cards, fish, dishes, medals and levels, several counters each
MAX_DAY_KEYS = 600  # one a crate, a flight's encounter, a play: a dozen tasks make a few hundred
MAX_PREFS = 120  # what one wears, a style for each module, 「不用」 of each reason: near 60 already
MAX_TEXT = 64
MAX_NUMBER = 10**14  # a time in ms must fit
DAYS_KEEP = 14
MAX_DOCS = 40  # 22 in use
MAX_DOC_TEXT = 6000
CLOCK_AHEAD_MS = 60_000
TILL_HOURS = 12  # the till holds no more (SAFE_HOURS in orbit/base-data.ts)
GIFT_COINS = 30  # a real thing finished in the city (GIFT_COINS in orbit/city-data.ts)

_lock = threading.Lock()


def _path() -> Path:
    return Path(DATA_DIR) / FILE


def empty_state() -> dict[str, Any]:
    return {"n": {}, "lo": {}, "own": [], "day": {}, "pref": {}, "doc": {}, "at": 0}


def _number(value: Any) -> float | int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    if value < 0 or value > MAX_NUMBER:
        return None
    return int(value) if value == int(value) else round(value, 2)


def _key(value: Any) -> bool:
    return isinstance(value, str) and bool(KEY_RE.match(value))


def _numbers(raw: Any, limit: int) -> dict[str, float | int]:
    out: dict[str, float | int] = {}
    if not isinstance(raw, dict):
        return out
    for key, value in raw.items():
        number = _number(value)
        if _key(key) and number:
            out[key] = number
            if len(out) >= limit:
                break
    return out


def _prefs(raw: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if not isinstance(raw, dict):
        return out
    for key, value in raw.items():
        if not _key(key) or len(out) >= MAX_PREFS:
            continue
        if isinstance(value, bool):
            out[key] = value
        elif isinstance(value, str):
            out[key] = value[:MAX_TEXT]
        elif _number(value) is not None:
            out[key] = _number(value)
    return out


def _docs(raw: Any) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    if not isinstance(raw, dict):
        return out
    # A clock that runs ahead must not keep its copy for ever.
    latest = int(time.time() * 1000) + CLOCK_AHEAD_MS
    for key, row in raw.items():
        if not _key(key) or not isinstance(row, dict) or len(out) >= MAX_DOCS:
            continue
        text, at = row.get("v"), _number(row.get("at"))
        # cut short, a layout would be a different one: refused instead
        if isinstance(text, str) and len(text) <= MAX_DOC_TEXT and at:
            out[key] = {"v": text, "at": min(at, latest)}
    return out


def _later_doc(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    return max(a, b, key=lambda row: (row["at"], row["v"]))


def _latest_days(days: dict[str, dict]) -> dict[str, dict]:
    return {day: days[day] for day in sorted(days)[-DAYS_KEEP:]}


def normalize(raw: Any) -> dict[str, Any]:
    data = raw if isinstance(raw, dict) else {}
    own = data.get("own") if isinstance(data.get("own"), list) else []
    raw_days = data.get("day") if isinstance(data.get("day"), dict) else {}
    days = {day: _numbers(row, MAX_DAY_KEYS) for day, row in raw_days.items() if isinstance(day, str) and DAY_RE.match(day)}
    return {
        "n": _numbers(data.get("n"), MAX_KEYS),
        "lo": _numbers(data.get("lo"), MAX_KEYS),
        "own": sorted({key for key in own if _key(key)})[:MAX_KEYS],
        "day": _latest_days({day: row for day, row in days.items() if row}),
        "pref": _prefs(data.get("pref")),
        "doc": _docs(data.get("doc")),
        "at": _number(data.get("at")) or 0,
    }


def _merged(base: dict, extra: dict, pick) -> dict:
    out = dict(base)
    for key, value in extra.items():
        out[key] = pick(out[key], value) if key in out else value
    return dict(list(out.items())[:MAX_KEYS])


def merge_state(existing: Any, incoming: Any) -> dict[str, Any]:
    old, new = normalize(existing), normalize(incoming)
    days = dict(old["day"])
    for day, row in new["day"].items():
        days[day] = _merged(days.get(day, {}), row, max)
    later = new if new["at"] >= old["at"] and new["pref"] else old
    # A clock that runs ahead must not keep its choices for ever.
    at = min(max(old["at"], new["at"]), int(time.time() * 1000) + CLOCK_AHEAD_MS)
    return {
        "n": _merged(old["n"], new["n"], max),
        "lo": _merged(old["lo"], new["lo"], min),
        "own": sorted(set(old["own"]) | set(new["own"]))[:MAX_KEYS],
        "day": _latest_days(days),
        "pref": {**(old if later is new else new)["pref"], **later["pref"]},
        "doc": dict(list(_merged(old["doc"], new["doc"], _later_doc).items())[:MAX_DOCS]),
        "at": at,
    }


def carried_over(legacy: Any) -> dict[str, Any]:
    """The first save of someone who played the 2026 version: the fish caught and the days cleared."""
    data = legacy if isinstance(legacy, dict) else {}
    counters: dict[str, Any] = {}
    tank = data.get("tank") if isinstance(data.get("tank"), dict) else {}
    for name, row in tank.items():
        if isinstance(row, dict) and _key(name):
            counters[f"fish.{name}"] = row.get("count")
            counters[f"cm.{name}"] = row.get("bestCm")
    treasure = data.get("treasure") if isinstance(data.get("treasure"), dict) else {}
    counters["treasure.old"] = treasure.get("clears")
    return normalize({"n": counters})


def _load() -> dict[str, Any]:
    path = _path()
    try:
        book = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(book, dict) and isinstance(book.get("users"), dict):
            if not isinstance(book.get("games"), dict):
                book["games"] = {}
            return book
    except FileNotFoundError:
        return {"users": {}, "games": {}}
    except (ValueError, KeyError, TypeError):
        pass
    aside = f"{path}.bad-{int(time.time())}"
    try:
        os.replace(path, aside)
    except OSError:
        pass
    log.error("orbit state unreadable, kept as %s; starting fresh", aside)
    return {"users": {}, "games": {}}


def _save(book: dict[str, Any]) -> None:
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = f"{path}.tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(book, handle, ensure_ascii=False, separators=(",", ":"))
    os.replace(temporary, path)


def _state_of(book: dict[str, Any], uid: str) -> dict[str, Any]:
    if uid in book["games"]:
        return normalize(book["games"][uid])
    return carried_over(book["users"].get(uid))


def get_user_state(user_id: str) -> dict[str, Any]:
    uid = str(user_id or "").strip()
    if not uid:
        return empty_state()
    with _lock:
        return _state_of(_load(), uid)


def update_user_state(user_id: str, patch: Any) -> dict[str, Any]:
    uid = str(user_id or "").strip()
    if not uid:
        return empty_state()
    with _lock:
        book = _load()
        merged = merge_state(_state_of(book, uid), patch)
        if merged != book["games"].get(uid):
            book["games"][uid] = merged
            _save(book)
        return merged


def _till(state: dict[str, Any], now: int) -> int:
    """What the port earned since it was last emptied, by the hourly rate the page wrote down (noteRate)."""
    rate, since = (state["doc"].get("till") or {}).get("v", ""), state["n"].get("base.at", 0)
    if not re.fullmatch(r"[0-9]{1,7}", rate) or not since:
        return 0
    # the seconds are multiplied first: a full hour must not come out one coin short
    return int(int(rate) * min(TILL_HOURS * 3600, max(0, now - since)) // 3600)


def collect(user_id: str, city: dict[str, list[int]] | None, offset_minutes: int = 0) -> dict[str, Any]:
    """Empties the till and opens the 竣工礼包, as 星港建设 does (takeIncome, openGifts).

    ``city``: what was finished of each house (orbit_city.read). ``offset_minutes``: how far the clock of
    the one who asks is ahead of UTC, for the count of their day. ``coins`` is all that was paid,
    ``gifts`` how many gifts were in it; nothing waited, nothing is written.
    """
    uid = str(user_id or "").strip()
    if not uid:
        return {"coins": 0, "gifts": 0, "state": empty_state()}
    with _lock:
        book = _load()
        state = _state_of(book, uid)
        counts, now = state["n"], int(time.time())
        rent = _till(state, now)
        fresh = {house: row[0] for house, row in (city or {}).items() if row[0] > counts.get(f"gift.{house}", 0)}
        gifts = int(sum(done - counts.get(f"gift.{house}", 0) for house, done in fresh.items()))
        coins = rent + gifts * GIFT_COINS
        if coins:
            counts["coin.in"] = counts.get("coin.in", 0) + coins
            counts.update({f"gift.{house}": done for house, done in fresh.items()})
        if rent:
            counts["base.at"] = now
            counts["base.n"] = counts.get("base.n", 0) + 1
            clock = datetime.fromtimestamp(now, timezone.utc) + timedelta(minutes=offset_minutes)
            today = state["day"].setdefault(clock.strftime("%Y-%m-%d"), {})
            today["base"] = today.get("base", 0) + 1
            state["day"] = _latest_days(state["day"])
        if coins:
            book["games"][uid] = state
            _save(book)
        return {"coins": coins, "gifts": gifts, "state": state}
