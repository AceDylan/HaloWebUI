"""挑毛病: models of other companies look for what is wrong and what is missing in something that is
already written — a chat's answer (a 讨论台 question of its own, one round) or a team's plan (协作台
批准页). They never write it again, and 「没有问题」 is an answer.

Who looks and what counts as a problem live here, so both places judge by the same rules.
"""

from __future__ import annotations

import re
from typing import Any

from open_webui.utils.discussion_profiles import family_of, planning_profile

TARGET_MAX_CHARS = 24000
MAX_ITEMS = 5

# What every reviewer is told, whatever is being checked.
RULES = (
    "Your only job is to find what is WRONG and what is MISSING in it. Do not write your own version of it, do not "
    "summarize it, do not praise it.\n"
    "- Report a problem only when acting on it would change the result for the user: a wrong fact, a wrong number, a "
    "step that fails, a contradiction, a condition or risk that was left out, a part of the question nobody answered.\n"
    "- Leave out wording, style, tone, length, taste, and extras that would merely be nice to have.\n"
    "- Saying there is no real problem is a perfectly good result. Never invent one to have something to say.\n"
    "- When you are not sure it is wrong, say what would have to be checked instead of claiming it is wrong.\n"
    f"- At most {MAX_ITEMS} problems, the most consequential first."
)

# a reply's own records (thinking, tool calls), never a fold the answer itself uses
_RECORDS = re.compile(r"<details\b(?=[^>]*\btype=)[^>]*>.*?</details>|<think>.*?</think>", re.S | re.I)


def plain_target(content: Any) -> str:
    """What the user reads of a reply: without its thinking, tool records and visual card."""
    from open_webui.utils.html_visual_prompt import html_cards_as_text

    text = html_cards_as_text(_RECORDS.sub("", content if isinstance(content, str) else ""))
    return re.sub(r"\n{3,}", "\n\n", text).strip()[:TARGET_MAX_CHARS]


def usable(models_map: dict, ambiguous: set, user: Any) -> list[dict]:
    """The text models this user may ask, in their own order: ``[{"id", "name", "profile"}]``."""
    from open_webui.utils import assistant_library as lib
    from open_webui.utils import discussion_room as room
    from open_webui.utils.model_identity import resolve_model_from_lookup

    out = []
    for base in lib.library(models_map, user)[1]:
        try:
            seat = room.resolve_seat_model(base["id"], models_map, ambiguous, user)
        except room.DiscussError:
            continue
        model = resolve_model_from_lookup(models_map, ambiguous, base["id"]) or {}
        out.append({"id": seat["model"], "name": seat["name"], "profile": planning_profile(model)})
    return out


def reviewers(bases: list[dict], *, written_by: str = "", writer_id: str = "", count: int = 2) -> list[dict]:
    """``count`` models to look, each of another family, none of the family that wrote it (while
    there are enough others). ``bases``: ``[{"id", "name", "profile"?}]`` in the user's own order."""

    def family(base: dict) -> str:
        return family_of(f"{base.get('name') or ''} {base.get('id') or ''}", (base.get("profile") or {}).get("family") or "")

    author = family_of(written_by) if written_by else ""

    def own(base: dict) -> bool:
        return bool(writer_id and base.get("id") == writer_id) or bool(author and family(base) == author)

    ranked = sorted(bases, key=own)  # stable: the user's order within each half
    picked: list[dict] = []
    seen: set[str] = set()
    for base in ranked:
        if len(picked) < count and family(base) not in seen:
            picked.append(base)
            seen.add(family(base))
    for base in ranked:  # not enough families: another model of one that is in
        if len(picked) >= count:
            break
        if base not in picked:
            picked.append(base)
    return picked
