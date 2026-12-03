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
    for task in projected["tasks"]:
        task["description"] = task["description"].replace(REVIEW_VERDICT_RULE, "", 1)
    return projected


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
