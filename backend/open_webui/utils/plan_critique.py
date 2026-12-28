"""「挑一遍」 on 协作台's approval page: one or two models of other companies than the lead's look at the
goal and at the lead's own division of work, and list what is missing, which step is not needed and
what to change. The user ticks what they agree with; the lead plans again with exactly that.

Only for a plan the lead made itself (a /work template is fixed) with more than two tasks, and only
when it is asked for. Who looks and what counts as a problem: utils/critique.py, as in 讨论台.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from typing import Any, Optional

from open_webui.models.agent_teams import AgentTeamModel, AgentTeams
from open_webui.utils import critique
from open_webui.utils.agent_teams import TeamsError

log = logging.getLogger(__name__)

META_KEY = "plan_critique"
MIN_TASKS = 3
REVIEWERS = 2
TIMEOUT_SECONDS = 120
STALE_SECONDS = TIMEOUT_SECONDS + 60  # the server stopped while they looked
MAX_ITEMS = 6
TEXT_MAX = 160
KINDS = ("missing", "extra", "change")
OPEN = ("plan_ready", "start_failed")

_background: set = set()

RULES = (
    "You review a plan that a lead made for a team of AI agents, before the user approves it. The goal is the user's; "
    "the plan is what is being checked.\n"
    + critique.RULES
    + "\nFor this plan that means: something the goal asks for that no task covers (missing); a task the result would be "
    "just as good without (extra); a task that would go wrong or be done twice as it is written, a wrong order, a "
    "dependency that is not there (change).\n"
    "- The team is meant to stay small: a missing check or another reviewer is only a problem when a mistake there would "
    "really cost the user something.\n"
    "- Who runs a task (its model or tool) is not your business.\n"
    f"Answer with one JSON object and nothing else, in the language of the goal, every text at most {TEXT_MAX // 2} "
    "characters, plain words, no task keys invented:\n"
    '{"items": [{"kind": "missing|extra|change", "task": "T2 or empty", "problem": "what is wrong with the plan", '
    '"fix": "what the lead should do instead"}]}\n'
    'Nothing worth changing: {"items": []}'
)


def offered(plan: Any) -> bool:
    """Whether there is something to look at: the lead's own plan, of more than two tasks."""
    if not isinstance(plan, dict) or plan.get("workflow") not in (None, "", "auto") or plan.get("effort") == "quick":
        return False
    return len(plan.get("tasks") or []) >= MIN_TASKS


def mark(plan: dict) -> str:
    """This plan's own division of work: a look belongs to it (not to who runs what)."""
    tasks = [[t.get(k) for k in ("key", "title", "description", "member", "depends_on")]
             for t in plan.get("tasks") or [] if isinstance(t, dict)]
    return hashlib.sha256(json.dumps(tasks, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:16]


def public(meta: dict, plan: Any) -> Optional[dict]:
    """The look at the plan on screen (an older plan's is gone with it)."""
    entry = meta.get(META_KEY)
    if not isinstance(entry, dict) or not offered(plan) or entry.get("mark") != mark(plan):
        return None
    if entry.get("status") == "running" and time.time() - (entry.get("started_at") or 0) > STALE_SECONDS:
        entry = {**entry, "status": "failed", "error": "中断了，可以再试一次"}
    return {k: entry.get(k) for k in ("status", "started_at", "reviewers", "items", "error")}


def messages(goal: str, plan: dict) -> list[dict]:
    members = {m.get("name"): m for m in plan.get("members") or [] if isinstance(m, dict)}
    lines = []
    for task in plan.get("tasks") or []:
        who = members.get(task.get("member")) or {}
        after = "、".join(str(d) for d in task.get("depends_on") or [])
        lines.append(f"[{task.get('key')}] {task.get('title')}（{who.get('role') or task.get('member') or ''}"
                     f"{'；等 ' + after if after else ''}）\n{str(task.get('description') or '').strip()[:1200]}")
    project = plan.get("project") if isinstance(plan.get("project"), dict) else None
    where = f"在代码仓库「{project.get('name')}」里做" if project else "在一个新的工作目录里做"
    text = (f"<goal>\n{goal.strip()[:8000]}\n</goal>\n\n<plan>\n{str(plan.get('summary') or '').strip()[:1500]}\n{where}\n\n"
            + "\n\n".join(lines)[: critique.TARGET_MAX_CHARS] + "\n</plan>")
    return [{"role": "system", "content": RULES}, {"role": "user", "content": text}]


def items_from(raw: Any, plan: dict, by: str) -> list[dict]:
    """One model's findings, as the page shows them."""
    keys = {str(t.get("key")) for t in plan.get("tasks") or []}
    out = []
    for item in raw.get("items") if isinstance(raw, dict) and isinstance(raw.get("items"), list) else []:
        if not isinstance(item, dict):
            continue
        problem, fix = (" ".join(str(item.get(k) or "").split())[:TEXT_MAX] for k in ("problem", "fix"))
        if not problem:
            continue
        task = str(item.get("task") or "").strip().lstrip("#")
        out.append({"kind": item.get("kind") if item.get("kind") in KINDS else "change",
                    "task": task if task in keys else "", "problem": problem, "fix": fix, "by": [by]})
    return out[: critique.MAX_ITEMS]


def merge(found: list[list[dict]]) -> list[dict]:
    """Both lists, the most consequential of each first. The same remark on the same task (extra, or
    the same words) counts once and names both."""
    out: list[dict] = []
    for index in range(max((len(items) for items in found), default=0)):
        for items in found:
            if index >= len(items):
                continue
            item = items[index]
            same = next((o for o in out if o["kind"] == item["kind"] and o["task"] == item["task"]
                         and (o["problem"] == item["problem"] or (item["kind"] == "extra" and item["task"]))), None)
            if same is None:
                out.append(dict(item))
            else:
                same["by"] = [*same["by"], *(name for name in item["by"] if name not in same["by"])]
    return [{**item, "id": str(i)} for i, item in enumerate(out[:MAX_ITEMS], 1)]


async def _ask(request, user, base: dict, prompt: list[dict], plan: dict) -> list[dict]:
    from open_webui.utils.assistant_library import parse_json_object
    from open_webui.utils.chat import generate_chat_completion
    from open_webui.utils.discussion_room import iterate_completion

    async def answer() -> str:
        text = ""
        response = await generate_chat_completion(
            request, {"model": base["id"], "messages": prompt, "stream": True, "metadata": {"task": "plan_critique"}}, user)
        async for kind, part in iterate_completion(response):
            if kind == "content":
                text += part
        return text

    return items_from(parse_json_object(await asyncio.wait_for(answer(), TIMEOUT_SECONDS)), plan, base["name"])


async def _look(request, user, team: AgentTeamModel, plan: dict, bases: list[dict], entry: dict) -> None:
    prompt = messages(team.goal, plan)
    results = await asyncio.gather(*(_ask(request, user, base, prompt, plan) for base in bases), return_exceptions=True)
    found = [r for r in results if isinstance(r, list)]
    for base, result in zip(bases, results):
        if not isinstance(result, list):
            log.info("plan critique: %s gave nothing usable for %s (%s)", base["id"], team.id, type(result).__name__)
    if found:
        entry = {**entry, "status": "done", "items": merge(found),
                 "reviewers": [b["name"] for b, r in zip(bases, results) if isinstance(r, list)]}
    else:
        entry = {**entry, "status": "failed", "error": "挑错的模型都没有给出结果，可以再试一次"}
    AgentTeams.update(team.id, team.user_id, expect_status=OPEN, meta_patch={META_KEY: entry})


async def start(request, user, team: AgentTeamModel) -> AgentTeamModel:
    """Two models start looking at the plan that waits for approval; the page reads what they find."""
    from open_webui.utils.models import get_all_models

    plan = team.plan
    if team.status not in OPEN or not isinstance(plan, dict):
        raise TeamsError(409, "只有等你批准的计划可以挑")
    if not offered(plan):
        raise TeamsError(400, "这份计划没什么可挑的：固定流程的计划和两个任务以内的小活不用挑")
    current = public(team.meta or {}, plan)
    if current and current["status"] == "running":
        return team
    await get_all_models(request, user=user)
    models_map = getattr(request.state, "MODELS", None) or {}
    ambiguous = getattr(request.state, "MODELS_AMBIGUOUS", set()) or set()
    lead = plan.get("lead_model") if isinstance(plan.get("lead_model"), dict) else {}
    bases = critique.reviewers(critique.usable(models_map, ambiguous, user),
                               written_by=str(lead.get("model") or ""), count=REVIEWERS)
    if not bases:
        raise TeamsError(400, "没有可以用来挑错的文本模型")
    entry = {"mark": mark(plan), "status": "running", "started_at": int(time.time()),
             "reviewers": [b["name"] for b in bases], "items": []}
    updated = AgentTeams.update(team.id, team.user_id, expect_status=OPEN, meta_patch={META_KEY: entry})
    if updated is None:
        raise TeamsError(409, "计划状态已变化，请刷新")
    task = asyncio.create_task(_look(request, user, updated, plan, bases, entry))
    _background.add(task)
    task.add_done_callback(_background.discard)
    return updated
