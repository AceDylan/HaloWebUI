"""「后来怎么样」: a few weeks after a discussion settled a choice, 讨论台 asks once, on its own page, how it
turned out; one tap keeps the answer beside the conclusion. Nothing is pushed and no model is ranked by it.

Kept in the chat's meta (``KEY``: question id → ``{"value", "at"}``), so noting it moves nothing in the list.
"""

from __future__ import annotations

import re
import time
from typing import Any, Optional

KEY = "discussion_outcomes"
VALUES = ("good", "bad", "no", "later", "skip")
AFTER = 14 * 86400          # it takes a while to know
UNTIL = 120 * 86400         # and after a season nobody remembers
AGAIN = 30 * 86400          # 「还没定」: asked once more this much later
LOOK = 60                   # discussions of that time that are looked at

# a question that settles something: it can turn out well or badly
CHOICE = re.compile(
    r"还是|哪个|哪种|哪家|哪款|哪台|哪一|选什么|怎么选|选哪|选型|要不要|该不该|值不值|值得|该用|该选|应该用|换成|有没有必要|"
    r"\bvs\.?(?:\b|\s)|\bor\b|\bshould (?:i|we)\b|\bwhich\b", re.I)


def due(meta: Any, updated_at: int, summary: Any, now: Optional[int] = None) -> bool:
    """Whether this discussion is asked about: its last conclusion is a few weeks old, settled a choice,
    and has no answer yet (or 「还没定」, a month ago)."""
    now = now or int(time.time())
    if not isinstance(summary, dict) or not AFTER <= now - int(updated_at or 0) <= UNTIL:
        return False
    if summary.get("status") != "done" or summary.get("mode") == "critique" or not summary.get("preview"):
        return False
    if not CHOICE.search(str(summary.get("question") or "")):
        return False
    told = [v for v in ((meta or {}).get(KEY) or {}).values() if isinstance(v, dict)]
    last = max(told, key=lambda v: v.get("at") or 0, default=None)
    if last is None or (last.get("at") or 0) < (summary.get("updatedAt") or 0):
        return True  # nothing yet, or something new was settled since
    return last.get("value") == "later" and now - (last.get("at") or 0) / 1000 >= AGAIN
