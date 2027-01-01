"""对比 put together again from the gallery: every picture drawn in one keeps which row it belongs to
and where it stood (``compare`` on its item, written as it is filed), so the row can be opened on any
device and after a reload, and picked there when it was not picked yet.

``compare``: {"row", "slot", "model"} and, once the names were shown, ``end`` (won / tie / none /
peek) with ``won`` true or false for a row that was picked blind.
"""

from __future__ import annotations

from typing import Optional

ENDS = ("won", "tie", "none", "peek")
ROWS_MAX = 20
# picks at least two from: one picture alone is no comparison (the others failed or were deleted)
PICTURES_MIN = 2


def _slot(value) -> Optional[int]:
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value < 10 else None


def _end(pictures: list[dict]):
    """How the row ended: the place picked, ``tie`` / ``none`` / ``peek``, ``gone`` when the one picked
    was deleted since, or None while nobody picked."""
    for picture in pictures:
        if picture["won"] is True:
            return picture["slot"]
    said = next((p["end"] for p in pictures if p["end"]), None)
    if said == "won":
        return "gone"
    return said or ("tie" if any(p["won"] is False for p in pictures) else None)


def rows(items: list[tuple[str, dict, int]]) -> list[dict]:
    """The rows among these gallery pictures, newest first."""
    found: dict[str, list[dict]] = {}
    for item_id, data, at in items:
        mark = data.get("compare")
        if not isinstance(mark, dict) or not mark.get("row") or not data.get("url"):
            continue
        row = found.setdefault(str(mark["row"]), [])
        row.append({
            "id": item_id, "url": str(data["url"]), "size": str(data.get("size") or ""),
            "label": str(data.get("model") or ""), "model": str(mark.get("model") or ""),
            "slot": _slot(mark.get("slot")), "won": mark.get("won"),
            "end": mark.get("end") if mark.get("end") in ENDS else None,
            "prompt": str(data.get("prompt") or ""), "at": int(data.get("createdAt") or at * 1000),
        })
    out = []
    for key, pictures in found.items():
        if len(pictures) < PICTURES_MIN:
            continue
        pictures.sort(key=lambda p: (p["slot"] is None, p["slot"] or 0, p["id"]))
        for index, picture in enumerate(pictures):
            if picture["slot"] is None:
                picture["slot"] = index
        out.append({
            "row": key, "at": max(p["at"] for p in pictures), "prompt": pictures[0]["prompt"], "end": _end(pictures),
            "pictures": [{k: p[k] for k in ("id", "url", "size", "label", "model", "slot")} for p in pictures],
        })
    return sorted(out, key=lambda row: -row["at"])[:ROWS_MAX]
