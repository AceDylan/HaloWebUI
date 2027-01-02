"""How far the houses of 星港's 数字城区 have grown, as the host counted it.

The suggestions that were really finished live with Hermes on the host; a timer there adds them up and
leaves the sums here (``orbit_city.json`` in DATA_DIR). Only known houses and plain numbers are passed
on, whatever the file holds.
"""

import json
import logging
from pathlib import Path

from open_webui.env import DATA_DIR

log = logging.getLogger(__name__)

FILE = "orbit_city.json"
HOUSES = ("tower", "lab", "power", "library", "plaza", "studio", "port", "radar")
WIDTH = 5  # done, repairs, latest (Unix seconds), done in the last 7 days, waiting
MOST = 10**11


def _row(raw) -> list[int] | None:
    if not isinstance(raw, list):
        return None
    row = [v if type(v) is int and 0 <= v <= MOST else 0 for v in raw[:WIDTH]]
    return row + [0] * (WIDTH - len(row))


def read() -> dict[str, list[int]] | None:
    """{house: [done, repairs, latest, week, waiting]}; None when nothing was ever counted."""
    try:
        raw = json.loads((Path(DATA_DIR) / FILE).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        log.warning("orbit city unreadable")
        return None
    if not isinstance(raw, dict):
        return None
    return {house: row for house in HOUSES if (row := _row(raw.get(house)))}
