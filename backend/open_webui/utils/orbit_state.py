"""Per-user cross-device state for Halo Orbit (src/lib/components/orbit).

Stores aquarium catches, fishing pity/zone/sonar counters, fleet bridge themes/badges,
and gallery treasure daily seals/streak/best records in one JSON file under DATA_DIR
(next to runner_voyages.json) so PC and mobile browsers stay in sync.
"""

import json
import logging
import math
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

from open_webui.env import DATA_DIR

log = logging.getLogger(__name__)

FILE = "orbit_state.json"
SPECIES_IDS = frozenset(
    {
        "bluefin",
        "sunbream",
        "cometshrimp",
        "puffer",
        "nebulasquid",
        "moonwhale",
        "miniufo",
        "astrofox",
        "jelly",
        "seahorse",
        "manta",
        "bottle",
    }
)
FISHING_ZONES = frozenset({"all", "shallow", "nebula", "abyss"})
FLEET_THEMES = frozenset({"ion", "amber", "emerald", "aurora"})
FLEET_BADGES = frozenset({"voyager", "starseeker", "admiral"})
TREASURE_MODES = ("0", "1", "2", "3")
TREASURE_DAYS_KEEP = 14
MAX_MISS_STREAK = 50
MAX_SONAR = 100_000
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

_lock = threading.Lock()


def _path() -> Path:
    return Path(DATA_DIR) / FILE


def empty_state() -> dict[str, Any]:
    return {
        "tank": {},
        "fishing": {
            "missStreak": 0,
            "zone": "all",
            "sonarBought": 0,
            "sonarUsed": 0,
            "sonarOn": False,
        },
        "fleet": {
            "theme": "ion",
            "themes": ["ion"],
            "badge": "",
            "badges": [],
        },
        "treasure": {
            "days": {},
            "streak": {"last": "", "count": 0},
            "best": {},
            "clears": 0,
        },
        "updated_at": 0,
    }


def _int(value: Any, low: int = 0, high: int = 10**9) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return low
    if not math.isfinite(value):
        return low
    return max(low, min(high, int(value)))


def _float(value: Any, low: float = 0.0, high: float = 10_000.0) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return low
    if not math.isfinite(value):
        return low
    return round(max(low, min(high, float(value))), 1)


def _day(value: Any) -> str:
    return value if isinstance(value, str) and DAY_RE.match(value) else ""


def _clean_tank(raw: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for sp_id, row in raw.items():
        if sp_id not in SPECIES_IDS or not isinstance(row, dict):
            continue
        count = _int(row.get("count"), 0, 1_000_000)
        if count <= 0:
            continue
        best_cm = _float(row.get("bestCm"), 0.1, 10_000.0)
        first_at = _int(row.get("firstAt"), 0, 10**11)
        out[sp_id] = {"count": count, "bestCm": best_cm, "firstAt": first_at}
    return out


def _clean_fishing(raw: Any) -> dict[str, Any]:
    d = raw if isinstance(raw, dict) else {}
    zone = d.get("zone") if d.get("zone") in FISHING_ZONES else "all"
    bought = _int(d.get("sonarBought"), 0, MAX_SONAR)
    used = _int(d.get("sonarUsed"), 0, bought)
    sonar_on = bool(d.get("sonarOn")) and (bought > used)
    return {
        "missStreak": _int(d.get("missStreak"), 0, MAX_MISS_STREAK),
        "zone": zone,
        "sonarBought": bought,
        "sonarUsed": used,
        "sonarOn": sonar_on,
    }


def _clean_fleet(raw: Any) -> dict[str, Any]:
    d = raw if isinstance(raw, dict) else {}
    raw_themes = d.get("themes") if isinstance(d.get("themes"), list) else []
    themes = sorted({"ion"} | {t for t in raw_themes if isinstance(t, str) and t in FLEET_THEMES})
    theme = d.get("theme") if isinstance(d.get("theme"), str) and d.get("theme") in themes else "ion"

    raw_badges = d.get("badges") if isinstance(d.get("badges"), list) else []
    badges = sorted({b for b in raw_badges if isinstance(b, str) and b in FLEET_BADGES})
    badge = d.get("badge") if isinstance(d.get("badge"), str) and d.get("badge") in badges else ""
    return {
        "theme": theme,
        "themes": themes,
        "badge": badge,
        "badges": badges,
    }


def _clean_treasure(raw: Any) -> dict[str, Any]:
    d = raw if isinstance(raw, dict) else {}
    days: dict[str, list[int]] = {}
    raw_days = d.get("days")
    if isinstance(raw_days, dict):
        for key, vals in raw_days.items():
            day = _day(key)
            if not day or not isinstance(vals, list):
                continue
            modes = sorted(
                {
                    int(m)
                    for m in vals
                    if not isinstance(m, bool) and isinstance(m, (int, float)) and int(m) in (0, 1, 2, 3)
                }
            )
            if modes:
                days[day] = modes
    if len(days) > TREASURE_DAYS_KEEP:
        keep = sorted(days.keys())[-TREASURE_DAYS_KEEP:]
        days = {k: days[k] for k in keep}

    raw_streak = d.get("streak") if isinstance(d.get("streak"), dict) else {}
    last = _day(raw_streak.get("last"))
    count = _int(raw_streak.get("count"), 0, 100_000) if last else 0

    best: dict[str, dict[str, int]] = {}
    raw_best = d.get("best")
    if isinstance(raw_best, dict):
        for mode in TREASURE_MODES:
            rec = raw_best.get(mode)
            if not isinstance(rec, dict):
                continue
            moves = _int(rec.get("moves"), 0, 100_000)
            if moves <= 0:
                continue
            seconds = _int(rec.get("seconds"), 0, 86_400)
            best[mode] = {"moves": moves, "seconds": seconds}

    full_days = sum(1 for modes in days.values() if len(modes) >= 4)
    clears = max(_int(d.get("clears"), 0, 100_000), full_days)
    return {
        "days": days,
        "streak": {"last": last, "count": count},
        "best": best,
        "clears": clears,
    }


def normalize(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return empty_state()
    return {
        "tank": _clean_tank(raw.get("tank")),
        "fishing": _clean_fishing(raw.get("fishing")),
        "fleet": _clean_fleet(raw.get("fleet")),
        "treasure": _clean_treasure(raw.get("treasure")),
        "updated_at": _int(raw.get("updated_at"), 0, 10**11),
    }


def _better_record(a: dict[str, int], b: dict[str, int]) -> dict[str, int]:
    if (b["moves"], b["seconds"]) < (a["moves"], a["seconds"]):
        return b
    return a


def merge_state(existing_raw: Any, patch_raw: Any, now: int | None = None) -> dict[str, Any]:
    """Monotonically merge *patch_raw* into *existing_raw* so two devices never wipe each other."""
    base = normalize(existing_raw)
    patch = patch_raw if isinstance(patch_raw, dict) else {}

    # 1. Tank: max count/bestCm, earliest positive firstAt per species.
    tank = dict(base["tank"])
    if "tank" in patch:
        inc_tank = _clean_tank(patch.get("tank"))
        for sp_id, row in inc_tank.items():
            prev = tank.get(sp_id)
            if not prev:
                tank[sp_id] = row
            else:
                times = [t for t in (prev["firstAt"], row["firstAt"]) if t > 0]
                tank[sp_id] = {
                    "count": max(prev["count"], row["count"]),
                    "bestCm": max(prev["bestCm"], row["bestCm"]),
                    "firstAt": min(times) if times else 0,
                }

    # 2. Fishing: monotonic sonar counters; explicit patch updates zone/missStreak/sonarOn.
    fishing = dict(base["fishing"])
    if isinstance(patch.get("fishing"), dict):
        raw_f = patch["fishing"]
        inc_f = _clean_fishing(raw_f)
        bought = max(fishing["sonarBought"], inc_f["sonarBought"])
        used = min(bought, max(fishing["sonarUsed"], inc_f["sonarUsed"]))
        zone = inc_f["zone"] if "zone" in raw_f else fishing["zone"]
        miss_streak = inc_f["missStreak"] if "missStreak" in raw_f else fishing["missStreak"]
        sonar_on = (bool(raw_f.get("sonarOn")) if "sonarOn" in raw_f else fishing["sonarOn"]) and (bought > used)
        fishing = {
            "missStreak": miss_streak,
            "zone": zone,
            "sonarBought": bought,
            "sonarUsed": used,
            "sonarOn": sonar_on,
        }

    # 3. Fleet: union unlocked themes & badges; explicit patch updates active selection.
    fleet = dict(base["fleet"])
    if isinstance(patch.get("fleet"), dict):
        raw_fl = patch["fleet"]
        inc_fl = _clean_fleet(raw_fl)
        themes = sorted(set(fleet["themes"]) | set(inc_fl["themes"]) | {"ion"})
        badges = sorted(set(fleet["badges"]) | set(inc_fl["badges"]))
        theme = raw_fl.get("theme") if "theme" in raw_fl and raw_fl.get("theme") in themes else fleet["theme"]
        if theme not in themes:
            theme = "ion"
        if "badge" in raw_fl and (raw_fl.get("badge") == "" or raw_fl.get("badge") in badges):
            badge = str(raw_fl.get("badge") or "")
        else:
            badge = fleet["badge"] if fleet["badge"] in badges else ""
        fleet = {"theme": theme, "themes": themes, "badge": badge, "badges": badges}

    # 4. Treasure: union daily seals, keep latest/higher streak, keep best records & clears.
    treasure = {
        "days": {k: list(v) for k, v in base["treasure"]["days"].items()},
        "streak": dict(base["treasure"]["streak"]),
        "best": {k: dict(v) for k, v in base["treasure"]["best"].items()},
        "clears": base["treasure"]["clears"],
    }
    if isinstance(patch.get("treasure"), dict):
        inc_tr = _clean_treasure(patch["treasure"])
        for day, modes in inc_tr["days"].items():
            treasure["days"][day] = sorted(set(treasure["days"].get(day, [])) | set(modes))
        if len(treasure["days"]) > TREASURE_DAYS_KEEP:
            keep = sorted(treasure["days"].keys())[-TREASURE_DAYS_KEEP:]
            treasure["days"] = {k: treasure["days"][k] for k in keep}

        s_old, s_new = treasure["streak"], inc_tr["streak"]
        if s_new["last"] > s_old["last"]:
            treasure["streak"] = s_new
        elif s_new["last"] == s_old["last"] and s_new["last"]:
            treasure["streak"] = {"last": s_new["last"], "count": max(s_old["count"], s_new["count"])}

        for mode, rec in inc_tr["best"].items():
            prev_rec = treasure["best"].get(mode)
            treasure["best"][mode] = _better_record(prev_rec, rec) if prev_rec else rec

        full_days = sum(1 for modes in treasure["days"].values() if len(modes) >= 4)
        treasure["clears"] = max(treasure["clears"], inc_tr["clears"], full_days)

    return {
        "tank": tank,
        "fishing": fishing,
        "fleet": fleet,
        "treasure": treasure,
        "updated_at": int(time.time()) if now is None else int(now),
    }


def _load() -> dict[str, Any]:
    path = _path()
    try:
        book = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(book, dict) and isinstance(book.get("users"), dict):
            return book
    except FileNotFoundError:
        return {"users": {}}
    except (ValueError, KeyError, TypeError):
        pass
    aside = f"{path}.bad-{int(time.time())}"
    try:
        os.replace(path, aside)
    except OSError:
        pass
    log.error("orbit state unreadable, kept as %s; starting fresh", aside)
    return {"users": {}}


def _save(book: dict[str, Any]) -> None:
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = f"{path}.tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(book, handle, ensure_ascii=False, separators=(",", ":"))
    os.replace(temporary, path)


def get_user_state(user_id: str) -> dict[str, Any]:
    uid = str(user_id or "").strip()
    if not uid:
        return empty_state()
    with _lock:
        book = _load()
        return normalize(book["users"].get(uid))


def update_user_state(user_id: str, patch: dict[str, Any]) -> dict[str, Any]:
    uid = str(user_id or "").strip()
    if not uid:
        return empty_state()
    with _lock:
        book = _load()
        merged = merge_state(book["users"].get(uid), patch)
        book["users"][uid] = merged
        _save(book)
        return merged
