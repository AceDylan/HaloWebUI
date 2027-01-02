"""常说的话: what one keeps typing, counted on this server only (the prompts page offers to make a
prompt of it). No model reads it and nothing is stored.

Counted are the person's own messages of the last weeks out of chat_message, by their words without
case, spacing and punctuation. The same words at the same second are one message: a copied
or branched chat repeats them. An opening typed before different things (「翻译成英文：…」) counts as well.
"""

import re
import time
import unicodedata
from typing import Iterable, Optional

DAYS = 30
LEAST = 3
SHORTEST = 6
LONGEST = 600
MOST_ROWS = 6000
MOST = 8

_BETWEEN_RE = re.compile(r"[\W_]+", re.UNICODE)
_OPENING_RE = re.compile(r"^([^\n：:]{%d,80})(：|:(?!//)|\n)\s*\S" % SHORTEST)


def same_words(text: str) -> str:
    folded = unicodedata.normalize("NFKC", str(text or "")).casefold()
    return _BETWEEN_RE.sub(" ", folded).strip()


def _typed(text: str) -> bool:
    """Words a person typed: not a pasted tag, a picture or a bare address."""
    return "<details" not in text and "data:image" not in text and not re.fullmatch(r"\s*https?://\S+\s*", text)


def repeated(rows: Iterable[tuple[str, int]], known: Iterable[str] = ()) -> list[dict]:
    """[{text, count, at, opening}] for what was said at least LEAST times, the most often said
    first. `rows` are (content, second), newest first; `known` are the prompts there already."""
    have = [words for words in (same_words(text) for text in known) if words]

    def is_known(words: str) -> bool:
        return any(one.startswith(words) or (len(one) >= SHORTEST and words.startswith(one)) for one in have)

    groups: dict[tuple[bool, str], dict] = {}

    def count(opening: bool, text: str, at: int, rest: str = "") -> None:
        words = same_words(text)
        if len(words) < SHORTEST:
            return
        group = groups.setdefault(
            (opening, words), {"text": text.strip(), "times": set(), "at": at, "rests": set()}
        )
        group["times"].add(at)
        group["at"] = max(group["at"], at)
        group["rests"].add(rest)

    for content, at in rows:
        text = str(content or "")
        if not _typed(text):
            continue
        if len(text) <= LONGEST:
            count(False, text, at)
        head = _OPENING_RE.match(text)
        if head:
            count(True, head.group(1), at, same_words(text[head.end(1) :]))

    found = []
    for (opening, words), group in groups.items():
        if len(group["times"]) < LEAST or is_known(words):
            continue
        # said with one and the same thing behind it, it is that whole sentence
        if opening and len(group["rests"]) < 2:
            continue
        found.append({"text": group["text"], "count": len(group["times"]), "at": group["at"], "opening": opening})
    openings = {same_words(one["text"]): one["count"] for one in found if one["opening"]}
    found = [
        one
        for one in found
        if one["opening"]
        or not any(
            same_words(one["text"]).startswith(head) and count > one["count"] for head, count in openings.items()
        )
    ]
    found.sort(key=lambda one: (-one["count"], -one["at"]))
    return found[:MOST]


def said(user_id: str, known: Iterable[str] = (), now: Optional[int] = None) -> list[dict]:
    from sqlalchemy import func

    from open_webui.internal.db import get_db
    from open_webui.models.chats import ChatMessage

    since = int(now or time.time()) - DAYS * 86400
    with get_db() as db:
        rows = (
            db.query(func.substr(ChatMessage.content, 1, LONGEST + 1), ChatMessage.created_at)
            .filter(
                ChatMessage.user_id == user_id,
                ChatMessage.role == "user",
                ChatMessage.created_at >= since,
                ChatMessage.content.isnot(None),
            )
            .order_by(ChatMessage.created_at.desc())
            .limit(MOST_ROWS)
            .all()
        )
    return repeated([(content, int(at or 0)) for content, at in rows], known)


# 真题擂台: questions one really asked, that two models can be given again
ASKED_DAYS = 180
ASKED_MOST = 400


def asked(user_id: str, seed: int = 0, count: int = 8, now: Optional[int] = None) -> list[dict]:
    """[{text, at}]: first questions of one's own chats that stand on their own: no files with them,
    answered by a model that writes (an agent's orders are no quiz), another handful per `seed`."""
    import random

    from open_webui.internal.db import get_db
    from open_webui.models.chats import ChatMessage
    from open_webui.utils.hermes_agent import is_hermes_agent_model

    since = int(now or time.time()) - ASKED_DAYS * 86400
    with get_db() as db:
        firsts = (
            db.query(ChatMessage.id, ChatMessage.content, ChatMessage.created_at, ChatMessage.meta)
            .filter(
                ChatMessage.user_id == user_id,
                ChatMessage.role == "user",
                ChatMessage.parent_id.is_(None),
                ChatMessage.created_at >= since,
                ChatMessage.content.isnot(None),
            )
            .order_by(ChatMessage.created_at.desc())
            .limit(ASKED_MOST)
            .all()
        )
        models: dict[str, set[str]] = {}
        for parent, model in (
            db.query(ChatMessage.parent_id, ChatMessage.model)
            .filter(
                ChatMessage.user_id == user_id,
                ChatMessage.role == "assistant",
                ChatMessage.parent_id.in_([row.id for row in firsts]),
            )
            .all()
        ):
            models.setdefault(parent, set()).add(model or "")

    found: dict[str, dict] = {}
    for row in firsts:
        text = str(row.content or "").strip()
        answered = models.get(row.id)
        if not answered or any(is_hermes_agent_model(model) for model in answered):
            continue
        if not 8 <= len(text) <= LONGEST or text.startswith("/") or not _typed(text):
            continue
        if isinstance(row.meta, dict) and row.meta.get("files"):
            continue
        found.setdefault(same_words(text), {"text": text, "at": int(row.created_at or 0)})
    pool = list(found.values())
    return random.Random(seed).sample(pool, min(count, len(pool)))
