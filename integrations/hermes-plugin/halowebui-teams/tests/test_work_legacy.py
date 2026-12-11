"""An old ``halo-teams-runners.json`` (no ``version``) plans exactly the teams it planned before the
/work strategy engine: same members, runners, fallback chains, tasks, titles and task texts for
every preset, every switch combination, every kind of goal and named runner.

``fixtures/work_legacy_plans.json`` was written by the code before the change
(``HALO_TEAMS_WRITE_LEGACY_FIXTURE=1`` on that commit). The comparison restores the old audit
wording and removes the new final review verdict instruction."""

import json
import os
from pathlib import Path

import pytest

from work_legacy_cases import OLD_AUDIT_WORDS, all_cases, build, digest, project_plan

FIXTURE = Path(__file__).parent / "fixtures" / "work_legacy_plans.json"


def _old_wording(summary: str) -> str:
    try:
        from halowebui_teams.work_strategy import legacy_wording
    except ImportError:  # the code before the strategy engine
        return summary
    return legacy_wording(summary)


def _old_task_wording(plan: dict) -> dict:
    projected = project_plan(plan)
    try:
        from halowebui_teams.work_strategy import REVIEW_VERDICT_RULE
    except ImportError:
        return projected
    by_key = {task["key"]: task for task in plan.get("tasks") or []}
    for task in projected["tasks"]:
        task["description"] = _old_scoping_wording(task["description"].replace(REVIEW_VERDICT_RULE, "", 1))
        # Split fixers run one after the other since 2026-12-08 (one worktree): the frontend fixer
        # used to depend on the review the backend fixer depends on.
        deps = task.get("depends_on") or []
        if (task.get("depends_on") is not None and len(deps) == 1 and "fix_frontend" in str(by_key[task["key"]].get("step"))
                and by_key.get(deps[0], {}).get("step") == "fix"):
            task["depends_on"] = list(by_key[deps[0]].get("depends_on") or [])
        task["member"] = _OLD_MEMBER_NAMES.get(task.get("member"), task.get("member"))
    for member in projected["members"]:
        member["name"] = _OLD_MEMBER_NAMES.get(member.get("name"), member.get("name"))
    return projected


# Members are named for their job since 2026-12-08 (the old names carried the runner of the old default).
_OLD_MEMBER_NAMES = {"planner": "agy-planner", "developer": "codex-dev", "reviewer": "claude-review"}


# The product-spec scoping rewrote the planning and review texts on purpose (2026-12-04); undo that
# wording so the comparison still covers everything else the old configs planned.
_SCOPING_REWORDS = [
    ("写入 `.halo/plan.md`。规划包含：① 需求类型与理解（已核实的事实和假设分开写）、本期不做的范围（只写用户没要求的延伸项）；",
     "写入 `.halo/plan.md`：① 需求理解与不做的范围；"),
    ("② 实现方案与关键取舍（确有取舍时才比较方案），失败后怎么继续；", "② 实现方案与关键取舍；"),
    ("⑤ 验收标准（正常路径 + 至少一条失败或边界路径）；", "⑤ 验收标准；"),
    ("把需求类型、已核实的事实与推测 / 待确认（分开写）、涉及模块路径、约束与待决策问题写入 `.halo/context.md`，",
     "把关键事实、涉及模块路径、约束与待决策问题写入 `.halo/context.md`，"),
    ("前后端边界、失败与边界路径、风险", "前后端边界、风险"),
    ("验收标准（正常路径 + 至少一条失败或边界路径）与轻量测试命令；④ 本期不做（只写用户没要求的延伸项）。",
     "验收标准与轻量测试命令。"),
    ("核查需求覆盖（有没有擅自裁掉用户点名的功能）、文件路径、接口契约、失败与边界路径是否写进验收标准、测试命令。",
     "核查需求覆盖、文件路径、接口契约、边界风险与测试命令。"),
]


def _old_scoping_wording(text: str) -> str:
    try:
        from halowebui_teams.work_strategy import REVIEW_SCOPE, SCOPING_RULE
    except ImportError:
        return text
    text = text.replace(SCOPING_RULE, "").replace(REVIEW_SCOPE, "")
    # the planner says whether backend and frontend may run side by side since 2026-12-12 (lanes.py)
    from halowebui_teams.lanes import PARALLEL_CHECK, PARALLEL_RULE

    text = text.replace("\n" + PARALLEL_RULE, "").replace(PARALLEL_CHECK, "")
    try:  # the static checks (lint / types) every code-writing task runs since 2026-12-08
        from halowebui_teams.work_strategy import STATIC_GATE
    except ImportError:
        STATIC_GATE = None
    if STATIC_GATE:
        text = (text.replace("3) " + STATIC_GATE + "\n4) ", "3) ")
                .replace("定向测试。" + STATIC_GATE + "把修了什么", "定向测试；把修了什么").replace(STATIC_GATE, ""))
    for new, old in _SCOPING_REWORDS:
        text = text.replace(new, old)
    return text


@pytest.fixture
def wf():
    import halowebui_teams.runners as runners
    import halowebui_teams.workflow as workflow

    yield runners, workflow
    runners.OVERRIDE_FILE.unlink(missing_ok=True)
    runners._override_cache.update(mtime=None, data={})


def test_old_config_files_plan_the_same_teams(wf):
    runners, workflow = wf
    cases = list(all_cases())
    if os.environ.get("HALO_TEAMS_WRITE_LEGACY_FIXTURE") == "1":
        out = {}
        for name, work, preset, goal, prefs in cases:
            plan = build(runners, workflow, work, preset, goal, prefs)
            out[name] = {"plan": digest(project_plan(plan)), "summary": digest(plan["summary"])}
            if name.endswith("|fullstack|none") and not name.startswith("combo"):
                out[name]["summary_text"] = plan["summary"]
        FIXTURE.parent.mkdir(exist_ok=True)
        FIXTURE.write_text(json.dumps(out, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")
        pytest.skip("fixture written")
    frozen = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert len(frozen) == len(cases)
    plan_diff, summary_diff = [], []
    for name, work, preset, goal, prefs in cases:
        plan = build(runners, workflow, work, preset, goal, prefs)
        if digest(_old_task_wording(plan)) != frozen[name]["plan"]:
            plan_diff.append(name)
        if digest(_old_wording(plan["summary"])) != frozen[name]["summary"]:
            summary_diff.append((name, plan["summary"], frozen[name].get("summary_text")))
    assert not plan_diff, f"{len(plan_diff)} plans changed, e.g. {plan_diff[:5]}"
    assert not summary_diff, summary_diff[:3]


def test_the_old_audit_wording_is_known():
    assert OLD_AUDIT_WORDS == "Codex 2 轮审查"
