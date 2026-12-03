"""The /work plans the old config format (no ``version``) produced before the strategy engine:
cases, the projection onto the fields the old code wrote, and digests. ``test_work_legacy.py``
checks today's code against ``fixtures/work_legacy_plans.json`` (written by the code before the
change), so an old ``halo-teams-runners.json`` keeps planning exactly the same teams."""

import copy
import hashlib
import itertools
import json

FLAGS = ("plan_review", "dual_plan", "plan_approval", "ui_review", "split_dev", "codex_review")

# ~/.hermes/halo-teams-runners.json on the host when the strategy engine was written (work key only).
LIVE_WORK = {
    "plan_review": True, "dual_plan": False, "plan_approval": False, "ui_review": False,
    "split_dev": True, "codex_review": False,
    "steps": {
        "plan": {"runner": "offiagy", "fallback": ["agy"]},
        "plan_review": {"runner": "officlaude", "fallback": ["anyclaude", "reclaude", "cchclaude"]},
        "dev": {"runner": "codex", "fallback": []},
        "frontend": {"runner": "offiagy", "fallback": ["agy"]},
        "review": {"runner": "officlaude", "fallback": ["anyclaude", "reclaude", "cchclaude"]},
    },
    "presets": {
        "deep": {
            "plan_review": True, "dual_plan": True, "plan_approval": True, "ui_review": True,
            "split_dev": True, "codex_review": True,
            "steps": {
                "plan": {"runner": "offiagy", "fallback": ["agy"]},
                "plan_review": {"runner": "officlaude", "fallback": ["anyclaude", "reclaude", "cchclaude"]},
                "dev": {"runner": "codex", "fallback": []},
                "frontend": {"runner": "offiagy", "fallback": ["agy"]},
                "review": {"runner": "officlaude", "fallback": ["anyclaude", "reclaude", "cchclaude"]},
            },
        },
        "fast": {
            "plan_review": False, "dual_plan": False, "plan_approval": False, "ui_review": False,
            "split_dev": True, "codex_review": False,
            "steps": {
                "plan": {"runner": "offiagy", "fallback": ["agy"]},
                "plan_review": {"runner": "officlaude", "fallback": ["anyclaude", "reclaude", "cchclaude"]},
                "dev": {"runner": "codex", "fallback": []},
                "frontend": {"runner": "offiagy", "fallback": ["agy"]},
                "review": {"runner": "officlaude", "fallback": ["anyclaude", "reclaude", "cchclaude"]},
            },
        },
    },
}

# Every runner somewhere, cross-family fallbacks, presets that differ from the default profile.
MIXED_WORK = {
    "plan_review": True, "dual_plan": True, "plan_approval": False, "ui_review": True,
    "split_dev": True, "codex_review": True,
    "steps": {
        "plan": {"runner": "officlaude", "fallback": ["codex"]},
        "plan_review": {"runner": "cchclaude", "fallback": []},
        "dev": {"runner": "hermes", "fallback": []},
        "frontend": {"runner": "agy", "fallback": ["offiagy", "reclaude"]},
        "review": {"runner": "codex", "fallback": ["anyclaude"]},
    },
    "presets": {
        "deep": {
            "plan_review": False, "dual_plan": True, "plan_approval": True, "ui_review": False,
            "split_dev": True, "codex_review": False,
            "steps": {
                "plan": {"runner": "agy", "fallback": []},
                "plan_review": {"runner": "reclaude", "fallback": ["officlaude"]},
                "dev": {"runner": "codex", "fallback": ["hermes"]},
                "frontend": {"runner": "offiagy", "fallback": []},
                "review": {"runner": "anyclaude", "fallback": []},
            },
        },
    },
}

CONFIGS = {"default": None, "live": LIVE_WORK, "mixed": MIXED_WORK}
GOALS = {
    "fullstack": "HaloWebUI 给设置页加一个开关并保存到后端",
    "backend": "HaloWebUI 纯后端：给接口加缓存",
    "nodesign": "HaloWebUI 给设置页加开关，不需要设计稿",
}
PREFS = {"none": {}, "cch": {"claude": "cchclaude"}, "agy+codex": {"agy": "agy", "codex": "codex"}}
PROJECT = {"path": "/tmp/halo-legacy-project", "name": "HaloWebUI", "branch": "main"}

PLAN_KEYS = ("title", "workflow", "runner_prefs", "lead", "lead_model", "promoted_from", "work_preset",
             "codex_review", "project", "repo_change")
MEMBER_KEYS = ("name", "role", "kind", "focus", "assistant", "executor", "executor_source", "default_chain",
               "fallback_chain")
TASK_KEYS = ("key", "title", "member", "depends_on", "description")
# The one wording the strategy engine changed on purpose (the user asked for it by name).
OLD_AUDIT_WORDS = "Codex 2 轮审查"


def preset_cases():
    for (cfg_name, preset, goal_name, prefs_name) in itertools.product(
            CONFIGS, ("", "deep", "fast"), GOALS, PREFS):
        yield f"{cfg_name}|{preset or 'default'}|{goal_name}|{prefs_name}", CONFIGS[cfg_name], preset, \
            GOALS[goal_name], PREFS[prefs_name]


def combo_cases():
    """All 64 switch combinations on the live default profile."""
    for bits in itertools.product((False, True), repeat=len(FLAGS)):
        work = copy.deepcopy(LIVE_WORK)
        work.update(dict(zip(FLAGS, bits)))
        name = "".join("1" if b else "0" for b in bits)
        for goal_name in GOALS:
            for prefs_name in ("none", "cch"):
                yield f"combo|{name}|{goal_name}|{prefs_name}", work, "", GOALS[goal_name], PREFS[prefs_name]


def all_cases():
    yield from preset_cases()
    yield from combo_cases()


def project_plan(plan: dict) -> dict:
    out = {k: plan[k] for k in PLAN_KEYS if k in plan}
    out["members"] = [{k: m[k] for k in MEMBER_KEYS if k in m} for m in plan.get("members") or []]
    out["tasks"] = [{k: t[k] for k in TASK_KEYS if k in t} for t in plan.get("tasks") or []]
    return out


def digest(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:20]


def build(pkg_runners, workflow_mod, work, preset, goal, prefs):
    """The plan of one case with *work* as the saved config (None = no file)."""
    path = pkg_runners.OVERRIDE_FILE
    if work is None:
        path.unlink(missing_ok=True)
    else:
        path.write_text(json.dumps({"work": work}, ensure_ascii=False), encoding="utf-8")
    pkg_runners._override_cache.update(mtime=None, data={})
    return workflow_mod.build_pipeline_plan(goal, workflow="work", project=dict(PROJECT), runner_prefs=prefs,
                                            work_preset=preset)
