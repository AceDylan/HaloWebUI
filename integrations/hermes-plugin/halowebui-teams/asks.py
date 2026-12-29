"""A member's question as choices to tap in Telegram.

A member that needs a decision stops with a ``QUESTION:`` block, like a runner on its own. It is read
by the same rules as a single runner's report (Hermes ``gateway/runner_questions.py``; the web's
``src/lib/utils/run-questions.ts``), so both places show the same options and send the same words.
A question whose options cannot be read — or any Hermes without that module — is answered by typing,
as before.
"""

from __future__ import annotations

import re
from typing import Any, Optional

from .notify import clip

MAX_BUTTONS = 12
LABEL_CHARS = 40
ON, OFF = {False: "●", True: "☑"}, {False: "○", True: "☐"}


def _rules() -> Optional[Any]:
    try:
        from gateway import runner_questions
    except Exception:  # noqa: BLE001 — an older Hermes: typed answers
        return None
    return runner_questions


_INLINE_RE = re.compile(r"(?:^|(?<=[\s；;，,、。？?：:]))([A-H])[.．、:：)）]\s*")


def spread(text: str) -> str:
    """One question written in a line, 「写哪个？A. 春天 B. 冬天（推荐）。选好再写」, with its options on lines
    of their own; anything else as it is. Same as run-questions.ts ``spreadOptions``: change both."""
    marks = list(_INLINE_RE.finditer(text))
    if len(marks) < 2 or "".join(m[1] for m in marks) != "ABCDEFGH"[:len(marks)] or not text[:marks[0].start()].strip():
        return text
    said = [text[m.end():after.start() if after else len(text)] for m, after in zip(marks, [*marks[1:], None])]
    said[-1] = re.split(r"[。\n]", said[-1], maxsplit=1)[0]
    options = [re.sub(r"[\s；;，,、。]+$", "", words) for words in said]
    if not all(0 < len(words) <= LABEL_CHARS for words in options):
        return text
    return "\n".join([text[:marks[0].start()].strip(), *(f"- {m[1]}. {words}" for m, words in zip(marks, options))])


def questions(text: Any) -> list[dict]:
    """What *text* asks, when every question in it can be answered with a tap; else []."""
    rules = _rules()
    text = str(text or "").strip()
    if rules is None or not text:
        return []
    try:
        found = rules.parse(text if "QUESTION" in text else f"QUESTION:\n{text}")
        if all(len(q.get("options") or []) < 2 for q in found):
            found = rules.parse("QUESTION:\n" + spread(re.sub(r"^\s*QUESTION\s*[:：]", "", text).strip())) or found
    except Exception:  # noqa: BLE001 — a question nobody can read is typed, never lost
        return []
    options = [len(q.get("options") or []) for q in found]
    return found if options and all(options) and sum(options) <= MAX_BUTTONS else []


def one_tap(asked: list[dict]) -> bool:
    """One question with one answer: tapping an option sends it."""
    return len(asked) == 1 and not asked[0]["multi"]


def _label(asked: list[dict], question: dict, option: dict) -> str:
    key = str(option.get("key") or "")
    if len(asked) > 1 and key and not key[:1].isdigit():
        key = f"{question['n']}{key}"
    words = f"{key}. {option['title']}" if key else option["title"]
    return clip(words, LABEL_CHARS) + ("（推荐）" if option.get("on") else "")


def rows(team_id: str, asked: list[dict], picks: Optional[list[list[int]]] = None) -> list[list[tuple[str, str]]]:
    """A button per option; with something left to tick, 「就这样回答」 under them."""
    direct = one_tap(asked)
    if picks is None:
        picks = [[i for i, option in enumerate(q["options"]) if option.get("on")] for q in asked]
    out = []
    for q, question in enumerate(asked):
        for o, option in enumerate(question["options"]):
            mark = "" if direct else f"{(ON if o in picks[q] else OFF)[bool(question['multi'])]} "
            out.append([(mark + _label(asked, question, option), f"cb:an:{team_id}:{q}.{o}")])
    if not direct:
        out.append([("✅ 就这样回答", f"cb:an:{team_id}:go")])
    return out


def picked(buttons: list[list[tuple[str, str]]], asked: list[dict]) -> list[list[int]]:
    """What is ticked on the message now (the buttons carry it)."""
    out: list[list[int]] = [[] for _ in asked]
    for row in buttons:
        for label, spec in row:
            where = spec.rsplit(":", 1)[-1].split(".")
            if spec.startswith("cb:an:") and len(where) == 2 and label[:1] in ON.values():
                q, o = int(where[0]), int(where[1])
                if q < len(asked) and o < len(asked[q]["options"]):
                    out[q].append(o)
    return out


def toggled(picks: list[list[int]], asked: list[dict], q: int, o: int) -> list[list[int]]:
    picks = [list(chosen) for chosen in picks]
    if not asked[q]["multi"]:
        picks[q] = [o]
    elif o in picks[q]:
        picks[q].remove(o)
    else:
        picks[q] = sorted([*picks[q], o])
    return picks


def answer(asked: list[dict], picks: list[list[int]]) -> str:
    """The words the member gets: the same as from the web's card."""
    return _rules().answer_text(asked, picks)


def said(asked: list[dict], picks: list[list[int]]) -> str:
    """What was chosen, in a line, for the message it was asked on."""
    return "；".join("、".join(clip(asked[q]["options"][o]["title"], LABEL_CHARS) for o in chosen)
                    for q, chosen in enumerate(picks))
