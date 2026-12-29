"""The 星核 text language every 协作台 message speaks, on Telegram (HTML) and on QQ (plain text).

One look for all of them — the progress card, the plan, a question, a failure, the result, the
release, the list:

* a HUD eyebrow over a title: ``TEAM #1e2199 · /work 深度`` (Telegram: in ``<code>``; QQ: after ``◈``),
  then ``<lamp> <b>标题</b> · 阶段词``;
* an energy bar of finished tasks (``▰▰▰▱▱▱▱▱▱▱ 3/5``, ten cells);
* a rail of stages (``✓ 计划 ─ ● 执行 ─ ○ 验收``; the release uses the same rail);
* readouts in a fixed order: ``⏱`` time, ``📍`` what is happening now, ``🧭`` the strategy;
* one set of status lamps for tasks, members and teams (``LAMPS``);
* a list of things (tasks, crew, route) in one ``<blockquote>`` on Telegram, behind ``│`` on QQ.

Only layout lives here: callers keep their own escaping, clipping and redaction of what they pass in
(``html=True`` pieces are taken as already-escaped Telegram HTML).
"""

from __future__ import annotations

import html
from typing import Any, Iterable, Optional

# Status lamps (a dashboard's indicator lights): the same dot for a task, a member and a team.
DONE, RUNNING, WAITING, YOURS, QUOTA, TROUBLE, STOPPED = "🟢", "🔵", "🟡", "🟣", "🟠", "🔴", "⚫"
LAMPS = {"done": DONE, "archived": DONE, "running": RUNNING, "review": RUNNING, "queued": WAITING,
         "waiting_deps": WAITING, "waiting_user": YOURS, "quota_wait": QUOTA, "quota_paused": QUOTA, "quota_ask": YOURS, "failed": TROUBLE,
         "blocked": TROUBLE, "triage": TROUBLE, "stopped": STOPPED}
STEP_GLYPHS = {"done": "✓", "active": "●", "running": "●", "pending": "○", "failed": "✗", "skipped": "—"}
RAIL_JOIN = " ─ "
BAR_CELLS = 10
QQ_MARK = "◈"
QQ_EDGE = "│"
EXPAND_OVER = 6  # a Telegram list of more than this many items folds (<blockquote expandable>)

WORKFLOW_WORDS = {"auto": "自由协作", "dev_pipeline": "多模型研发", "dev_lite": "快速研发"}
WORK_PRESET_WORDS = {"": "默认", "default": "默认", "deep": "深度", "fast": "快速"}


def esc(text: Any) -> str:
    return html.escape(str(text or ""), quote=False)


# --- what a team is ---------------------------------------------------------------------------------

def _strategy_preset(source: dict) -> Optional[str]:
    plan = source.get("plan") if isinstance(source.get("plan"), dict) else {}
    for strategy in (source.get("strategy"), source.get("work_strategy"), plan.get("strategy")):
        if isinstance(strategy, dict) and ("preset" in strategy or "command" in strategy):
            return str(strategy.get("preset") or "default")
    return None


def work_mode(preset: Optional[str]) -> str:
    """「/work 深度」 for a /work profile; 「/work」 alone when the profile is not known."""
    word = WORK_PRESET_WORDS.get(str(preset)) if preset is not None else ""
    return f"/work {word}" if word else "/work"


def mode_word(*sources: Optional[dict]) -> str:
    """「/work 深度」「自由协作」「多模型研发」 of a team, from whichever of its records says so (team
    record, HaloWebUI summary, snapshot); "" when none does — never a guess."""
    sources = tuple(s for s in sources if isinstance(s, dict))
    workflow = next((s.get("workflow") for s in sources if s.get("workflow")), None)
    if workflow == "work":
        preset = next((str(s["work_preset"]) for s in sources if s.get("work_preset")), None)
        if preset is None:
            preset = next((p for p in map(_strategy_preset, sources) if p is not None), None)
        return work_mode(preset)
    return WORKFLOW_WORDS.get(str(workflow or ""), "")


def eyebrow(team_id: Any, mode: str = "") -> str:
    """``TEAM #1e2199 · /work 深度`` (plain text)."""
    ident = str(team_id or "").strip()
    return " · ".join(p for p in (f"TEAM #{ident[:6]}" if ident else "TEAM", mode) if p)


def head(team_id: Any, mode: str, title: str, tail: str = "", *, lamp: str = "", telegram: bool = True,
         html_tail: bool = False) -> list[str]:
    """The two header lines: the eyebrow, then ``<lamp> <b>title</b> · tail``. *title* and *tail* are
    plain text (escaped here for Telegram), unless ``html_tail``: *tail* is ready HTML."""
    brow = eyebrow(team_id, mode)
    if telegram:
        name = f"<b>{esc(title)}</b>"
        tail = tail if html_tail else esc(tail)
        return [f"<code>{esc(brow)}</code>", " ".join(filter(None, (lamp, name))) + (f" · {tail}" if tail else "")]
    return [f"{QQ_MARK} {brow}", " ".join(filter(None, (lamp, title))) + (f" · {tail}" if tail else "")]


# --- gauges -----------------------------------------------------------------------------------------

def release_lamp(held: Optional[dict]) -> str:
    """The lamp of a finished team's notice: green only when no release is open (progress.release_open)."""
    if not held:
        return DONE
    return {"failed": TROUBLE, "recovering": RUNNING}.get(held.get("state"), YOURS)


def bar(done: Any, total: Any, cells: int = BAR_CELLS) -> str:
    """``▰▰▰▰▰▰▱▱▱▱`` for done/total, rounded half up; one finished task lights at least one cell and
    only a finished board lights them all. "" when there is nothing to count."""
    try:
        total, done = max(0, int(total or 0)), int(done or 0)
    except (TypeError, ValueError):
        return ""
    if not total:
        return ""
    done = min(max(0, done), total)
    lit = (done * cells * 2 + total) // (2 * total)
    if done and not lit:
        lit = 1
    if done < total:
        lit = min(lit, cells - 1)
    return "▰" * lit + "▱" * (cells - lit)


def energy(done: Any, total: Any, *, telegram: bool = True) -> str:
    """``▰▰▰▱▱▱▱▱▱▱ 3/10`` (Telegram: the cells in ``<code>`` so they line up); "" without a total."""
    cells = bar(done, total)
    if not cells:
        return ""
    count = f"{min(max(0, int(done or 0)), int(total))}/{int(total)}"
    return f"<code>{cells}</code> {count}" if telegram else f"{cells} {count}"


def rail(steps: Iterable[tuple[str, Any]]) -> str:
    """``✓ 计划 ─ ● 执行 ─ ○ 验收`` from (label, state) pairs (labels as given: escape them first)."""
    return RAIL_JOIN.join(f"{STEP_GLYPHS.get(state, '○')} {label}" for label, state in steps)


# --- lists ------------------------------------------------------------------------------------------

def blockquote(lines: Iterable[str], *, expandable: bool = False) -> str:
    """Telegram: lines (ready HTML) in one quote; "" when there are none."""
    body = "\n".join(lines).strip("\n")
    if not body:
        return ""
    return f"<blockquote{' expandable' if expandable else ''}>{body}</blockquote>"


def quote_text(text: str, *, fold_over: int = 1200, fold_lines: int = 16) -> str:
    """Telegram: a long free text (ready HTML) in a quote that folds when it is long."""
    text = str(text or "").strip("\n")
    return blockquote([text], expandable=len(text) > fold_over or text.count("\n") >= fold_lines)


def edge(lines: Iterable[str]) -> list[str]:
    """QQ: lines behind the ``│`` edge (blank lines keep the edge)."""
    return [f"{QQ_EDGE} {line}" if line.strip() else QQ_EDGE for line in lines]


def framed(title: str, lines: Iterable[str]) -> list[str]:
    """QQ: ``┌ title`` · ``│ …`` · ``└`` around a list."""
    return [f"┌ {title}".rstrip(), *edge(lines), "└"]
