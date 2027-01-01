"""The time-coded notes on a library video (时间码批注) and which of the changes asked for last time
were checked on it, kept on the video's own row (``data.notes``) so every device sees the same
ones and they go when the video goes.

Devices write in any order and may have been offline: a note is merged by its id, the later edit
(``t``, ms) wins, and a deleted one leaves its id in ``gone`` so an older copy cannot bring it back.
src/lib/utils/video-notes-sync.ts merges the same way.
"""

from __future__ import annotations

import math
import time
from typing import Any, Optional

FIELD = "notes"
ROWS_MAX = 200
GONE_MAX = 300
CHECKED_MAX = 200
TEXT_MAX = 1000
ID_MAX = 80
DAY_SECONDS = 86400
CLOCK_AHEAD_MS = 60_000


def _number(value: Any, top: float) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return value if 0 <= value <= top else None


def _stamp(value: Any) -> int:
    """A clock that runs ahead must not win for ever."""
    return min(int(_number(value, 10**14) or 0), int(time.time() * 1000) + CLOCK_AHEAD_MS)


def _id(value: Any) -> bool:
    return isinstance(value, str) and 0 < len(value) <= ID_MAX


def normalize(raw: Any) -> dict:
    data = raw if isinstance(raw, dict) else {}
    rows: dict[str, dict] = {}
    for row in data.get("rows") if isinstance(data.get("rows"), list) else []:
        if not isinstance(row, dict) or not _id(row.get("id")) or not isinstance(row.get("text"), str):
            continue
        at = _number(row.get("at"), DAY_SECONDS)
        if at is not None:
            rows[row["id"]] = {"id": row["id"], "at": round(float(at), 1), "text": row["text"][:TEXT_MAX], "t": _stamp(row.get("t"))}
    gone = data.get("gone") if isinstance(data.get("gone"), dict) else {}
    checked = data.get("checked") if isinstance(data.get("checked"), dict) else {}
    return {
        "rows": list(rows.values()),
        "gone": {key: _stamp(at) for key, at in gone.items() if _id(key)},
        "checked": {
            key: {"ok": row["ok"], "t": _stamp(row.get("t"))}
            for key, row in checked.items()
            if _id(key) and isinstance(row, dict) and isinstance(row.get("ok"), bool)
        },
    }


def _latest(rows: dict, keep: int, stamp) -> dict:
    return dict(sorted(rows.items(), key=lambda item: (stamp(item[1]), item[0]))[-keep:])


def merge(a: Any, b: Any) -> dict:
    a, b = normalize(a), normalize(b)
    gone = dict(a["gone"])
    for key, at in b["gone"].items():
        gone[key] = max(at, gone.get(key, 0))
    rows = {row["id"]: row for row in a["rows"]}
    for row in b["rows"]:
        kept = rows.get(row["id"])
        if kept is None or (row["t"], row["text"], row["at"]) > (kept["t"], kept["text"], kept["at"]):
            rows[row["id"]] = row
    rows = {key: row for key, row in rows.items() if gone.get(key, -1) < row["t"]}
    checked = dict(a["checked"])
    for key, row in b["checked"].items():
        if key not in checked or (row["t"], row["ok"]) > (checked[key]["t"], checked[key]["ok"]):
            checked[key] = row
    return {
        "rows": sorted(_latest(rows, ROWS_MAX, lambda row: row["t"]).values(), key=lambda row: (row["at"], row["id"])),
        "gone": _latest({key: at for key, at in gone.items() if key not in rows}, GONE_MAX, lambda at: at),
        "checked": _latest(checked, CHECKED_MAX, lambda row: row["t"]),
    }


def count(data: Any) -> int:
    """How many notes a video has, for the library's list."""
    notes = (data or {}).get(FIELD)
    rows = notes.get("rows") if isinstance(notes, dict) else None
    return len(rows) if isinstance(rows, list) else 0


def notes_of(user_id: str, item_id: str) -> Optional[dict]:
    """None when the video is not (or no longer) in the library."""
    from open_webui.utils.video_library import _get_video

    row = _get_video(user_id, item_id)
    return None if row is None else normalize((row.data or {}).get(FIELD))


def add_notes(user_id: str, item_id: str, patch: Any) -> Optional[dict]:
    """What a device has, merged into what is kept; the whole as it stands now."""
    from open_webui.models.image_studio import ImageStudioItems
    from open_webui.utils.video_library import ROW_LOCK

    with ROW_LOCK:
        now = notes_of(user_id, item_id)
        if now is None:
            return None
        merged = merge(now, patch)
        if merged != now and not ImageStudioItems.set_video_notes(user_id, item_id, merged):
            return None
        return merged
