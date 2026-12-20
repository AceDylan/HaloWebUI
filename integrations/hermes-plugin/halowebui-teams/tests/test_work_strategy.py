"""The /work strategy engine: seats, per-profile steps, finer steps, review policy, review before
release, the old-config conversion, saving (v2 and the old settings page), rollback, the preview and
the plans it expands to."""

import copy
import itertools
import json
import os
import time

import pytest

from work_legacy_cases import LIVE_WORK

PROJECT = {"path": "/tmp/halo-strategy-project", "name": "HaloWebUI", "branch": "main"}
FULLSTACK = "HaloWebUI 给设置页加一个开关并保存到后端"
BACKEND = "HaloWebUI 纯后端：给接口加缓存"


@pytest.fixture
def ws(pkg):
    import halowebui_teams.work_strategy as ws

    path = pkg.runners.OVERRIDE_FILE
    yield ws
    for p in (path, path.with_name(path.stem + ".work-prev.json")):
        p.unlink(missing_ok=True)
    pkg.runners._override_cache.update(mtime=None, data={})


def _write(pkg, data):
    path = pkg.runners.OVERRIDE_FILE
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.utime(path, (time.time() + 1, time.time() + 1))
    pkg.runners._override_cache.update(mtime=None, data={})


def _plan(pkg, goal=FULLSTACK, preset="", prefs=None):
    import halowebui_teams.workflow as workflow

    return workflow.build_pipeline_plan(goal, workflow="work", project=dict(PROJECT), runner_prefs=prefs or {},
                                        work_preset=preset)


def _v2(ws):
    return ws.external(ws.load())


# --- conversion and defaults ---------------------------------------------------------------------

def test_an_old_config_becomes_one_seat_per_step(pkg, ws):
    _write(pkg, {"work": LIVE_WORK})
    strategy = ws.load()
    seats = {s["id"]: s for s in strategy["seats"]}
    assert list(seats) == ["planner", "plan_reviewer", "backend", "frontend", "reviewer", "auditor"]
    assert seats["plan_reviewer"]["fallback"] == ["anyclaude", "reclaude", "cchclaude"]
    assert seats["auditor"] == {**ws.AUDITOR, "fallback": []}
    for profile in strategy["profiles"].values():
        assert {k: v["seat"] for k, v in profile["steps"].items()} == {
            "plan": "planner", "plan_review": "plan_reviewer", "dev": "backend", "frontend": "frontend",
            "review": "reviewer"}
        assert all(v is None for v in profile["substeps"].values())
        assert profile["review"]["fix_by"] == "reviewer"
        assert profile["audit"]["reviewer"] == {"seat": "auditor"} and "rounds" not in profile["audit"]
    # nothing is written just by reading
    assert json.loads(pkg.runners.OVERRIDE_FILE.read_text())["work"] == LIVE_WORK
    assert pkg.runners.work_config() == pkg.runners._normalize_work_config(LIVE_WORK)


def test_a_preset_step_that_differs_gets_its_own_seat(pkg, ws):
    work = copy.deepcopy(LIVE_WORK)
    work["presets"]["deep"]["steps"]["dev"] = {"runner": "officlaude", "fallback": ["cchclaude"]}
    _write(pkg, {"work": work})
    strategy = ws.load()
    seats = {s["id"]: s for s in strategy["seats"]}
    assert strategy["profiles"]["deep"]["steps"]["dev"] == {"seat": "backend_deep"}
    assert seats["backend_deep"]["label"] == "深度 · 后端席" and seats["backend_deep"]["runner"] == "officlaude"
    assert strategy["profiles"]["fast"]["steps"]["dev"] == {"seat": "backend"}


def test_saving_the_converted_strategy_changes_no_plan(pkg, ws):
    _write(pkg, {"work": LIVE_WORK})
    before = {p: _plan(pkg, preset=p) for p in ("", "deep", "fast")}
    saved = ws.save(_v2(ws))
    data = json.loads(pkg.runners.OVERRIDE_FILE.read_text())
    assert data["work"]["version"] == 2 and saved["source"] == "v2"
    # an older reader of the file still finds every step's runner and backups
    assert data["work"]["steps"]["plan_review"]["runner"] == "officlaude"
    assert data["work"]["steps"]["plan_review"]["fallback"] == ["anyclaude", "reclaude", "cchclaude"]
    for p in ("", "deep", "fast"):
        after = _plan(pkg, preset=p)
        assert (after["members"], after["tasks"], after["summary"]) == (before[p]["members"], before[p]["tasks"],
                                                                       before[p]["summary"])


# --- seats -----------------------------------------------------------------------------------------

def test_seats_can_be_added_renamed_and_removed_unless_in_use(pkg, ws):
    cfg = _v2(ws)
    cfg["seats"].append({"id": "gpt-review", "label": "GPT 审阅", "runner": "codex", "fallback": ["officlaude"],
                         "model": "gpt-6.2-astra", "effort": "xhigh", "on_fail": "fallback"})
    cfg["steps"]["review"] = {"seat": "gpt-review"}
    next(s for s in cfg["seats"] if s["id"] == "planner")["label"] = "AGY 规划"
    out = ws.save(cfg)
    assert out["seat_usage"]["gpt-review"] == ["默认工作流 · 审阅修复"]
    assert next(s for s in out["strategy"]["seats"] if s["id"] == "planner")["label"] == "AGY 规划"
    assert out["strategy"]["steps"]["review"] == {"seat": "gpt-review", "runner": "codex", "fallback": ["officlaude"],
                                                  "model": "gpt-6.2-astra", "effort": "xhigh", "on_fail": "fallback"}
    assert out["config"]["steps"]["review"] == {"runner": "codex", "fallback": ["officlaude"]}

    in_use = copy.deepcopy(out["strategy"])
    in_use["seats"] = [s for s in in_use["seats"] if s["id"] != "gpt-review"]
    with pytest.raises(ValueError, match="席位「GPT 审阅」还在被使用：默认工作流 · 审阅修复"):
        ws.save(in_use)
    free = copy.deepcopy(out["strategy"])
    free["steps"]["review"] = {"seat": "reviewer"}
    free["seats"] = [s for s in free["seats"] if s["id"] != "gpt-review"]
    assert "gpt-review" not in ws.save(free)["seat_usage"]
    # typed models are remembered for runners without a list of their own
    caps = {c["name"]: c for c in ws.public()["runners"]}
    assert {"id": "gpt-6.2-astra", "name": "gpt-6.2-astra", "remembered": True} in caps["codex"]["model"]["choices"]


@pytest.mark.parametrize("mutate, message", [
    (lambda c: c["steps"]["dev"].update(seat="nope"), "默认工作流 · 后端 / 全栈开发：引用的席位「nope」不存在"),
    (lambda c: c["seats"][0].update(model="gemini-x", runner="agy", fallback=[]), "席位「规划席」：agy 不能按次指定模型"),
    (lambda c: c["seats"][4].update(effort="ultra"), "席位「审阅席」：官方 Claude 的思考强度只能是 low / medium / high / xhigh / max"),
    (lambda c: c["seats"][2].update(fallback=["codex"]), "席位「后端席」：备用执行器只能是有效且互不重复"),
    (lambda c: c["presets"]["deep"]["audit"].update(reviewer={"runner": "hermes", "fallback": []}),
     "深度多模型 · 交付前独立审查 · 审查者：Hermes 不能在发布流水线里审查"),
    (lambda c: c["presets"]["fast"]["audit"].update(fixer={"runner": "codex", "fallback": ["hermes"]}),
     "快速精简 · 交付前独立审查 · 修复者：Hermes 不能在发布流水线里修复"),
    (lambda c: c["review"].update(fix_by="fixer", fixer=None), "默认工作流 · 审修策略 · 修复者：选了「指定修复者」"),
    (lambda c: c["review"].update(split="both"), "默认工作流 · 审修策略 · 前后端：只能是"),
    (lambda c: c["seats"][1].update(on_fail="retry"), "席位「规划审阅席」：执行器不可用时只能"),
    (lambda c: c["seats"].append(dict(c["seats"][0])), "席位「规划席」：id 和名称都不能和别的席位重复"),
    (lambda c: c["substeps"].update(design={"runner": "nobody"}), "默认工作流 · 设计稿：执行器「nobody」不受支持"),
    (lambda c: c.pop("presets"), "presets 必须包含"),
    (lambda c: c.update(plan_review="yes"), "默认工作流：规划后审阅开关必须为布尔值"),
])
def test_invalid_saves_say_which_profile_and_step(pkg, ws, mutate, message):
    cfg = _v2(ws)
    mutate(cfg)
    with pytest.raises(ValueError, match=message):
        ws.save(cfg)
    assert not pkg.runners.OVERRIDE_FILE.exists()


# --- old settings page, rollback --------------------------------------------------------------------

def test_an_old_settings_page_save_keeps_the_new_fields(pkg, ws):
    cfg = _v2(ws)
    cfg["seats"][2].update(model="gpt-6.2-astra", effort="high")
    cfg["review"].update(fix_by="author", split="separate")
    cfg["presets"]["deep"]["substeps"]["copy_review"] = {"runner": "cchclaude", "fallback": []}
    saved = ws.save(cfg)
    old_page = copy.deepcopy(saved["config"])  # what the old page sends back: the old shape only
    old_page["dual_plan"] = True
    old_page["steps"]["frontend"] = {"runner": "officlaude", "fallback": ["cchclaude"]}
    out = ws.save(old_page)
    strategy = out["strategy"]
    assert strategy["dual_plan"] is True
    assert strategy["review"] == saved["strategy"]["review"]
    assert strategy["presets"]["deep"]["substeps"]["copy_review"]["runner"] == "cchclaude"
    assert strategy["steps"]["dev"]["seat"] == "backend" and strategy["steps"]["dev"]["model"] == "gpt-6.2-astra"
    assert strategy["steps"]["frontend"] == {"seat": None, "runner": "officlaude", "fallback": ["cchclaude"],
                                             "model": "", "effort": "", "on_fail": "fallback"}
    assert out["config"]["steps"]["frontend"] == {"runner": "officlaude", "fallback": ["cchclaude"]}


def test_rollback_goes_back_to_the_previous_save_and_forward_again(pkg, ws):
    with pytest.raises(ValueError, match="还没有可以回退"):
        ws.rollback()
    first = _v2(ws)
    first["review"]["fix_by"] = "author"
    ws.save(first)
    second = _v2(ws)
    second["review"]["split"] = "separate"
    ws.save(second)
    assert ws.public()["previous"]["builtin"] is False
    back = ws.rollback()
    assert back["rolled_back"] and back["strategy"]["review"]["split"] == "together" and back["strategy"]["review"]["fix_by"] == "author"
    assert ws.rollback()["strategy"]["review"]["split"] == "separate"
    # saving the built-in values removes the key; rolling back brings the custom one back
    ws.save(ws.external(ws.defaults()))
    assert not pkg.runners.OVERRIDE_FILE.exists()
    assert ws.rollback()["strategy"]["review"]["split"] == "separate"


def test_rounds_are_not_a_setting(pkg, ws):
    """Reviews run until they pass: an old page may still send rounds, they are dropped, not refused."""
    cfg = _v2(ws)
    cfg["review"].update(fix_by="author", rounds=0)
    cfg["presets"]["deep"]["audit"]["rounds"] = 1
    out = ws.save(cfg)
    assert "rounds" not in out["strategy"]["review"] and "rounds" not in out["strategy"]["presets"]["deep"]["audit"]
    assert "review_rounds" not in ws.public()["options"] and "audit_rounds" not in ws.public()["options"]
    built = ws.build(ws.load(), "")
    assert [t["step"] for t in built["tasks"]][-3:] == ["review", "fix", "review"]  # a re-review all the same
    assert built["strategy"]["review"]["rounds"] == ws.MAX_REVIEW_ROUNDS


# --- plans ---------------------------------------------------------------------------------------------

def _strategy_with(ws, **profile):
    strategy = ws.defaults()
    for key, value in profile.items():
        if key in ("review", "audit"):
            strategy["profiles"]["default"][key].update(value)
        else:
            strategy["profiles"]["default"][key] = value
    return strategy


REVIEW_POLICIES = [
    {"fix_by": "reviewer"},
    *({"fix_by": "author", "split": split} for split in ("together", "separate")),
    *({"fix_by": "fixer", "split": split, "fixer": {"seat": "reviewer"}} for split in ("together", "separate")),
]


def test_every_switch_combination_and_review_policy_validates(pkg, ws):
    from halowebui_teams.plan import validate_plan

    seen_max = (0, 0)
    for bits in itertools.product((False, True), repeat=len(ws.FLAGS)):
        for policy in REVIEW_POLICIES:
            strategy = _strategy_with(ws, **dict(zip(ws.FLAGS, bits)), review=policy)
            for n, (backend_only, skip_design) in enumerate(((False, False), (True, True), (False, True))):
                prefs = ({}, {"claude": "cchclaude"}, {"codex": "codex", "agy": "agy"})[(n + sum(bits)) % 3]
                built = ws.build(strategy, "", prefs=prefs, backend_only=backend_only, skip_design=skip_design)
                plan = {"title": "t", "summary": "s", "workflow": "work", "members": built["members"],
                        "tasks": built["tasks"], "project": PROJECT, "strategy": built["strategy"]}
                checked, errors = validate_plan(plan, check_runners=False)
                assert checked is not None, (bits, policy, backend_only, errors)
                assert all(t.get("step") for t in checked["tasks"])
                assert checked["strategy"]["review"]["fix_by"] == policy["fix_by"]
                seen_max = max(seen_max, (len(checked["tasks"]), len(checked["members"])))
    assert seen_max[0] <= 20 and seen_max[1] <= 12


def test_author_fixes_split_with_the_first_round_planned(pkg, ws):
    strategy = _strategy_with(ws, split_dev=True, review={"fix_by": "author", "split": "separate"})
    built = ws.build(strategy, "")
    tail = [(t["title"], t["member"], t["depends_on"]) for t in built["tasks"]][-5:]
    assert [t[0] for t in tail] == [
        "AGY 读改动并写前端", "Claude 审阅并列出问题（不改代码）",
        "Codex 修复审阅问题（后端）·第 1 轮", "AGY 修复审阅问题（前端）·第 1 轮", "Claude 复审修复结果（第 1 轮）"]
    assert [t[1] for t in tail[2:4]] == ["developer", "frontend-dev"]
    review_task = built["tasks"][-4]
    assert "本步只审阅、不改代码" in review_task["description"] and "【前端】" in review_task["description"]
    fix = built["tasks"][-3]
    assert "写一句「无需修复」的回执后直接结束" in fix["description"] and "只负责标「【后端】」" in fix["description"]
    last = built["tasks"][-1]
    assert last["depends_on"] == [t["key"] for t in built["tasks"][-3:-1]]
    # the fixers share one worktree: the frontend one waits for the backend one
    assert built["tasks"][-3]["depends_on"] == [review_task["key"]]
    assert built["tasks"][-2]["depends_on"] == [built["tasks"][-3]["key"]]
    # code-writing steps run the checks CI runs on what they changed; reviews look at them
    assert ws.STATIC_GATE in fix["description"] and ws.STATIC_GATE in built["tasks"][-5]["description"]
    assert "lint / 类型检查" in review_task["description"]
    assert "直到通过" in last["description"] and "本步只审阅、不改代码" in last["description"]
    assert "QUESTION:" in last["description"] and "最后一轮" not in last["description"]
    assert built["strategy"]["final_review"] == last["key"]
    assert ws.REVIEW_VERDICT_RULE in last["description"]
    # every review writes a standalone verdict line: the review loop settles or extends on it
    assert [ws.REVIEW_VERDICT_RULE in task["description"] for task in built["tasks"]][-5:] == [
        False, True, False, False, True]
    assert "提交、推送、部署和清理由后面的发布流水线自动完成" in last["description"]
    assert built["strategy"]["review"]["ship_tail"] in last["description"]
    assert built["strategy"]["review"]["text"] == "原作者修 · 前后端分开修 · 复审到通过为止"
    assert "Claude 审阅" not in built["flow"]  # labels in the flow are runners
    assert "officlaude（不行依次换 cchclaude、anyclaude、reclaude） 审阅 → Codex 修后端、offiagy（不行换 agy） 修前端" \
           " → officlaude（不行依次换 cchclaude、anyclaude、reclaude） 复审（不通过就再修再审，直到通过）" in built["flow"]


def test_backend_only_goals_fix_together(pkg, ws):
    strategy = _strategy_with(ws, split_dev=True, review={"fix_by": "author", "split": "separate"})
    built = ws.build(strategy, "", backend_only=True, skip_design=True)
    assert [t["title"] for t in built["tasks"]][-3:] == [
        "Claude 审阅并列出问题（不改代码）", "Codex 修复审阅问题（第 1 轮）", "Claude 复审修复结果（第 1 轮）"]
    assert "提交、推送、部署和清理由后面的发布流水线自动完成" in built["tasks"][-1]["description"]
    assert built["strategy"]["review"]["split_effective"] == "together"
    assert built["strategy"]["final_review"] == built["tasks"][-1]["key"]


@pytest.mark.parametrize("split_dev", [False, True])
def test_reviewer_who_fixes_directly_is_the_final_review(ws, split_dev):
    strategy = _strategy_with(ws, split_dev=split_dev)
    built = ws.build(strategy)
    final = built["tasks"][-1]
    assert final["step"] == "review" and final["title"].endswith("审阅并修复问题")
    assert ws.REVIEW_VERDICT_RULE in final["description"]
    assert built["strategy"]["final_review"] == final["key"]
    assert built["strategy"]["read_only"] is False


@pytest.mark.parametrize(("preset", "steps", "roles"), [
    ("", ["plan", "plan_review"], ["分析", "结论核查"]),
    ("deep", ["plan", "plan_review"], ["分析", "结论核查"]),
    ("fast", ["plan"], ["分析"]),
])
def test_read_only_runs_analysis_and_optional_cross_check(ws, preset, steps, roles):
    strategy = ws.defaults()
    strategy["profiles"]["deep"]["plan_review"] = False  # dual_plan alone enables the cross-check
    built = ws.build(strategy, preset, read_only=True, ctx_tail="\n用户附件：report.md")
    tasks, snapshot = built["tasks"], built["strategy"]
    assert [task["step"] for task in tasks] == steps
    assert [member["role"].split(" ", 1)[1] for member in built["members"]] == roles
    assert tasks[0]["title"].endswith("分析并给出结论") and ".halo/analysis.md" in tasks[0]["description"]
    assert tasks[0]["description"].endswith("用户附件：report.md")
    if len(tasks) == 2:
        assert tasks[1]["depends_on"] == [tasks[0]["key"]]
        assert tasks[1]["title"].endswith("核查结论并定稿")
    assert built["codex_review"] is False and snapshot["audit"]["enabled"] is False
    assert snapshot["read_only"] is True and snapshot["final_review"] is None and snapshot["review"] == {}
    assert list(snapshot["roles"]) == steps
    assert built["flow"].endswith("交付结论（不改代码、不提交、不部署）")


def test_a_named_fixer_and_finer_steps_get_members_of_their_own(pkg, ws):
    strategy = ws.defaults()
    strategy["seats"].append({"id": "fix", "label": "修复席", "runner": "cchclaude", "fallback": ["reclaude"],
                              "model": "opus", "effort": "high", "on_fail": "fallback"})
    deep = strategy["profiles"]["deep"]
    deep["substeps"]["plan_alt"] = {"seat": None, "runner": "codex", "fallback": [], "model": "", "effort": "xhigh",
                                    "on_fail": "pause"}
    deep["substeps"]["design_final"] = {"seat": "plan_reviewer"}  # same as its parent: no new member
    deep["review"].update(fix_by="fixer", fixer={"seat": "fix"}, split="together")
    built = ws.build(strategy, "deep")
    members = {m["name"]: m for m in built["members"]}
    assert [m["name"] for m in built["members"]] == ["planner", "alt-planner", "plan-reviewer", "developer",
                                                       "fixer", "frontend-dev", "reviewer"]
    alt = members["alt-planner"]
    assert alt["executor"] == "codex" and alt["fallback_chain"] == ["codex"] and alt["on_fail"] == "pause"
    assert alt["runner_settings"] == {"codex": {"effort": "xhigh"}}
    assert members["fixer"]["runner_settings"] == {"cchclaude": {"model": "opus", "effort": "high"}}
    assert members["fixer"]["fallback_chain"] == ["cchclaude", "reclaude"]
    titles = [t["title"] for t in built["tasks"]]
    assert "Codex 独立出方案" in titles and "Claude 取舍改稿并定接口与派活单" in titles
    assert "cchclaude 修复审阅问题（第 1 轮）" in titles
    roles = built["strategy"]["roles"]
    assert roles["plan_alt"]["source"] == "custom" and roles["design"]["inherits"] == "plan_review"
    assert roles["fix"]["seat"] == "fix"


def test_a_named_runner_locks_its_family_and_drops_other_runners_settings(pkg, ws):
    strategy = ws.defaults()
    seats = ws.seats_of(strategy)
    seats["reviewer"].update(model="fable", effort="max")
    seats["backend"].update(model="gpt-6.2-astra")
    built = ws.build(strategy, "", prefs={"claude": "cchclaude", "codex": "codex"})
    members = {m["name"]: m for m in built["members"]}
    assert members["reviewer"]["executor"] == "cchclaude" and "fallback_chain" not in members["reviewer"]
    assert "runner_settings" not in members["reviewer"]  # set for officlaude, not the named cchclaude
    assert members["developer"]["runner_settings"] == {"codex": {"model": "gpt-6.2-astra"}}  # named = same runner
    assert built["strategy"]["roles"]["review"]["locked"] == "cchclaude"


def test_hermes_steps_pin_model_and_effort_on_the_task(pkg, ws):
    from halowebui_teams.plan import task_model

    strategy = ws.defaults()
    ws.seats_of(strategy)["planner"].update(runner="hermes", fallback=[], model="gpt-chat", effort="high")
    member = next(m for m in ws.build(strategy, "")["members"] if m["name"] == "planner")
    assert member["model"] == "gpt-chat" and member["model_source"] == "user"
    cfg = {"model": {"default": "gpt-chat", "provider": "main"}}
    assert task_model(member, cfg) == {"model_override": "gpt-chat", "provider_override": None, "reasoning_effort": "high"}


def test_audit_settings_are_frozen_with_the_plan(pkg, ws):
    cfg = _v2(ws)
    cfg["seats"].append({"id": "claude-audit", "label": "Claude 审查", "runner": "officlaude", "fallback": ["cchclaude"],
                         "model": "opus", "effort": "", "on_fail": "fallback"})
    cfg["presets"]["deep"]["audit"] = {"reviewer": {"seat": "claude-audit"},
                                       "fixer": {"runner": "codex", "fallback": []}, "fixer_frontend": None,
                                       "split": "separate"}
    ws.save(cfg)
    plan = _plan(pkg, preset="deep")
    audit = plan["strategy"]["audit"]
    assert plan["codex_review"] is True and audit["rounds"] == ws.AUDIT_MAX_ROUNDS and audit["split_effective"] == "separate"
    assert audit["reviewer"]["runner"] == "officlaude" and audit["reviewer"]["model"] == "opus"
    assert audit["fixer"]["runner"] == "codex" and audit["fixer_frontend"]["runner"] == "codex"
    assert "交付前独立审查（officlaude·opus，审到通过为止，Codex 修、Codex 修前端）" in plan["summary"]
    assert "执行 officlaude 独立审查" in plan["tasks"][-1]["description"]
    assert ws.external(ws.load())["presets"]["deep"]["audit"]["fixer"]["runner"] == "codex"


# --- preview -------------------------------------------------------------------------------------------

def test_preview_lists_who_does_each_step_and_why_steps_are_skipped(pkg, ws, availability):
    strategy = ws.defaults()
    out = ws.preview(strategy, "deep", availability={})
    steps = {s["step"]: s for s in out["steps"]}
    assert out["command"] == "/work 深度" and out["flow"].endswith("交付前独立审查（Codex，审到通过为止） → 提交推送部署清理")
    assert steps["plan_alt"]["inherits"] == "plan" and steps["plan_alt"]["runner"] == "offiagy"
    assert steps["plan_alt"]["source"] == "inherit" and steps["design"]["inherits_label"] == "规划审阅 / 主控"
    assert steps["dev"]["seat_label"] == "后端席" and steps["dev"]["status"]["state"] == "unknown"
    assert steps["audit"]["runner"] == "codex" and steps["audit_fix"]["auto"] == "claude"
    assert steps["audit_fix"]["fallback"] == ["officlaude", "cchclaude", "anyclaude", "reclaude"]
    assert {s["step"]: s["reason"] for s in out["skipped"]}["fix"] == "审阅者直接修，不另派修复"

    backend = ws.preview(strategy, "deep", scenario="backend", prefs={"claude": "anyclaude"}, availability={})
    skipped = {s["step"]: s["reason"] for s in backend["skipped"]}
    assert skipped["frontend"] == "纯后端需求，跳过前端" and skipped["design"] == "这次不出设计稿（纯后端或不要设计稿）"
    review = next(s for s in backend["steps"] if s["step"] == "review")
    assert review["runner"] == "anyclaude" and review["locked"] and review["fallback"] == []


def test_preview_warns_about_same_model_review_and_dead_ends(pkg, ws):
    strategy = ws.defaults()
    seats = ws.seats_of(strategy)
    seats["reviewer"].update(runner="codex", fallback=[])
    seats["planner"].update(on_fail="pause")
    strategy["profiles"]["default"]["audit"]["reviewer"] = {"seat": None, "runner": "cchclaude", "fallback": [],
                                                            "model": "", "effort": "", "on_fail": "fallback"}
    strategy["profiles"]["default"]["codex_review"] = True
    avail = {"codex": {"available": True}, "offiagy": {"available": False, "state": "account", "reason": "未登录"}}
    warnings = ws.preview(strategy, "", availability=avail)["warnings"]
    assert "后端 / 全栈开发和审阅修复最终都由 codex 来做，审阅不够独立" in warnings
    assert "规划 / 方案顾问：offiagy 现在不可用（未登录），这一步设为暂停问你" in warnings
    assert any(w.startswith("交付前独立审查由 cchclaude 做：没有只读沙箱") for w in warnings)
    assert not any(w.startswith("前端开发：") for w in warnings)  # it has a backup (agy)


def test_preview_request_checks_a_draft_without_saving(pkg, ws):
    draft = _v2(ws)
    draft["review"]["fix_by"] = "author"
    out = ws.preview_request({"config": draft, "preset": "default", "scenario": "nodesign", "named": "cchclaude"})
    assert out["ok"] and out["named"] == {"claude": "cchclaude"} and "修复" in out["flow"]
    draft["steps"]["dev"] = {"seat": "missing"}
    assert ws.preview_request({"config": draft})["error"].startswith("默认工作流 · 后端 / 全栈开发：引用的席位")
    assert not pkg.runners.OVERRIDE_FILE.exists()


def test_public_payload_keeps_the_old_fields_and_adds_the_strategy(pkg, ws):
    out = ws.public(availability={})
    assert out["config"] == pkg.runners.DEFAULT_WORK_CONFIG and out["defaults"] == pkg.runners.DEFAULT_WORK_CONFIG
    assert out["source"] == "builtin" and out["previous"] is None and out["version"] == 2
    assert out["strategy"] == out["strategy_defaults"]
    caps = {c["name"]: c for c in out["runners"]}
    assert caps["codex"]["model"]["via"] == "flag" and caps["codex"]["audit"]["mode"] == "sandbox"
    assert caps["cchclaude"]["effort"]["choices"] == ["low", "medium", "high", "xhigh", "max"]
    assert caps["agy"]["model"]["per_run"] is False and caps["hermes"]["audit"]["can"] is False
    assert [m["key"] for m in out["substeps_meta"]] == list(ws.SUBSTEPS)
    assert set(out["preview"]) == {"default", "deep", "fast"}


def _old_help(flow, deep, fast):
    """tg._format_work_usage before the strategy engine (frozen here; only the project sentence follows
    /work's fresh directory for a goal that names no project)."""
    from halowebui_teams.notify import esc

    return (f"<b>工作流 /work</b>\n/work 需求 —— 当前默认流程：{esc(flow)}。\n"
            f"/work 深度 需求 —— 当前深度流程：{esc(deep)}。\n"
            f"/work 快速 需求 —— 当前快速流程：{esc(fast)}。\n"
            "需求里写上项目名就在那个项目里做（例如「/work HaloWebUI 给设置页加个开关」）；"
            "没认出项目就在新目录里做：负责人自己拆任务，不提交、不部署，做完清理临时文件。\n"
            "在 HaloWebUI 设置 → Hermes 模型 中可分别自定义默认 / 深度 / 快速三档的模块开关、前后端执行器与兜底顺序。\n"
            "/work cchclaude 需求 —— 单次指定首选属于 Claude 家族的环节；指定后不可用时暂停等你换。\n"
            "/work 进度 —— 查看工作流进度。")


def test_an_old_config_gets_the_same_help_as_before(pkg, ws):
    import halowebui_teams.tg as tg

    _write(pkg, {"work": LIVE_WORK})
    old_flows = {  # what the old work_flow said for this file
        "": "offiagy（不行换 agy） 出规划 → officlaude（不行依次换 anyclaude、reclaude、cchclaude） 审阅规划 → "
            "Codex 写后端 → offiagy（不行换 agy） 写前端 → officlaude（不行依次换 anyclaude、reclaude、cchclaude） 审阅修复 → "
            "提交推送部署清理",
        "fast": "offiagy（不行换 agy） 出规划 → Codex 写后端 → offiagy（不行换 agy） 写前端 → "
                "officlaude（不行依次换 anyclaude、reclaude、cchclaude） 审阅修复 → 提交推送部署清理",
    }
    pr = "officlaude（不行依次换 anyclaude、reclaude、cchclaude）"
    old_flows["deep"] = (f"{pr} 摸底 → {pr} & offiagy（不行换 agy） 双方案 → {pr} 对比合成并拍板 → "
                         f"{pr} 出设计稿 → offiagy（不行换 agy） 审交互 → {pr} 定稿 → Codex 写后端 → "
                         f"offiagy（不行换 agy） 写前端 → {pr} 审阅修复 → Codex 2 轮审查 → 提交推送部署清理")
    text = ws.legacy_wording(tg.work_usage())
    read_only_line = "/work 只读 需求 —— 只要结论：分析（开了规划审阅就再核查定稿）后直接交付，不改代码、不提交、不部署（「只读」与档位、执行器名可任意顺序，如 /work 只读 快速 需求）。\n"
    assert text.count(read_only_line) == 1
    assert text.replace(read_only_line, "", 1) == _old_help(old_flows[""], old_flows["deep"], old_flows["fast"])


def test_help_shows_the_review_policy_and_fits_one_telegram_message(pkg, ws):
    strategy = ws.defaults()
    for profile in strategy["profiles"].values():
        profile.update({flag: True for flag in ws.FLAGS})
        profile["review"].update(fix_by="author", split="separate")
    text = ws.help_text(strategy)
    assert len(text) <= 4096
    assert text.count("交付前独立审查（Codex，审到通过为止）") == 3 and "复审（不通过就再修再审，直到通过）" in text
    assert "/work 深度 需求 —— 当前深度流程：" in text and "设置 → Hermes 模型" in text
    for seat in strategy["seats"]:
        seat["fallback"] = ["cchclaude", "anyclaude", "reclaude"] if seat["runner"] == "officlaude" else seat["fallback"]
        seat["model"] = "a-very-long-model-name-" * 2 if seat["runner"] in ("codex",) else ""
    squeezed = ws.help_text(strategy)
    assert len(squeezed) <= 4096


def test_run_args_give_one_run_its_own_model_and_effort(pkg, tmp_path):
    r = pkg.runners
    assert r.run_args("codex", "gpt-6.2-astra", "xhigh").command(["codex-run.sh", "run"]) == [
        "codex-run.sh", "run", "--model", "gpt-6.2-astra", "--reasoning-effort", "xhigh"]
    for name in ("officlaude", "cchclaude", "anyclaude", "reclaude"):
        assert r.run_args(name, "opus", "max").passthrough == ["--model", "opus", "--effort", "max"]
    claude = r.run_args("cchclaude", "opus", "high")
    assert claude.command(["x", "run", "--no-vault-archive"]) == ["x", "run", "--no-vault-archive", "--", "--model",
                                                                  "opus", "--effort", "high"]
    offi = r.run_args("offiagy", "gemini-4-neon", "", scratch=tmp_path, tag="r1")
    assert offi.argv == [] and offi.passthrough == []
    assert json.loads(open(offi.env["HALO_TEAMS_RUNNERS_FILE"]).read()) == {"offiagy_model": "gemini-4-neon"}
    assert r.run_args("agy", "x", "high").command(["agy-run.sh"]) == ["agy-run.sh"]  # cannot: left out
    assert r.run_args("hermes", "gpt-chat", "high").command(["-"]) == ["-"]  # Kanban task fields instead
    assert r.settings_error("agy", "x", "") .startswith("agy 不能按次指定模型")
    assert r.settings_error("codex", "", "max") == "codex 的思考强度只能是 minimal / low / medium / high / xhigh"
    assert r.settings_error("codex", "bad model", "") .startswith("模型「bad model」不是合法的模型 ID")


def test_work_config_routes(pkg, ws, monkeypatch):
    import asyncio

    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    import halowebui_teams.api as api

    monkeypatch.setitem(api._installed, "done", True)  # no bridge

    class Adapter:
        def _check_auth(self, request):
            return None

    base = "/v1/halo-teams/work-config"

    async def run():
        app = web.Application()
        api.install(app, Adapter())
        async with TestClient(TestServer(app)) as client:
            got = await client.get(base)
            body = await got.json()
            assert got.status == 200 and body["version"] == 2 and body["source"] == "builtin"
            first = body["history"]["current"]
            draft = body["strategy"]
            draft["review"].update(fix_by="author", split="separate")
            saved = await client.put(base, json=draft)
            assert saved.status == 200 and (await saved.json())["strategy"]["review"]["fix_by"] == "author"
            current = (await saved.json())["history"]["current"]
            cmd = {"action": "preview", "revision": current, "id": first}
            historic = await client.post(base + "/history", json=cmd)
            assert historic.status == 200 and (await historic.json())["strategy"]["review"]["fix_by"] != "author"
            stale = await client.post(base + "/history", json={**cmd, "action": "restore", "revision": first})
            assert stale.status == 400
            preview = await (await client.post(base + "/preview", json={"preset": "default", "scenario": "backend"})).json()
            assert preview["ok"] and preview["scenario"] == "backend" and "修复" in preview["flow"]
            bad = dict(draft, steps={**draft["steps"], "dev": {"seat": "ghost"}})
            refused = await (await client.post(base + "/preview", json={"config": bad})).json()
            assert refused == {"ok": False, "error": "默认工作流 · 后端 / 全栈开发：引用的席位「ghost」不存在"}
            failed = await client.put(base, json=bad)
            assert failed.status == 400 and "引用的席位「ghost」不存在" in (await failed.json())["error"]["message"]
            # an older settings page: the old shape only, no 500, new fields kept
            old = await client.put(base, json=body["config"])
            assert old.status == 200 and (await old.json())["strategy"]["review"]["fix_by"] == "author"
            back = await client.post(base + "/rollback", json={})
            assert back.status == 200 and (await back.json())["rolled_back"] is True

    asyncio.run(run())


@pytest.mark.parametrize("dual_plan", [False, True])
@pytest.mark.parametrize("review", [{"fix_by": "reviewer"}, {"fix_by": "author", "split": "together"}])
@pytest.mark.parametrize("split_dev", [False, True])
def test_planning_scopes_first_and_every_review_checks_scope_and_failure_paths(ws, dual_plan, review, split_dev):
    strategy = _strategy_with(ws, dual_plan=dual_plan, split_dev=split_dev, review=review)
    built = ws.build(strategy, "")
    scoped = [t for t in built["tasks"] if ws.SCOPING_RULE in t["description"]]
    # exactly the first planning step reads the product-spec skill; later steps follow the plan
    assert len(scoped) == 1 and scoped[0] is built["tasks"][0]
    assert ws.PRODUCT_SPEC in scoped[0]["description"] and "QUESTION:" in scoped[0]["description"]
    reviews = [t for t in built["tasks"] if "逐条对照验收标准审阅" in t["description"]]
    assert reviews and all(ws.REVIEW_SCOPE in t["description"] for t in reviews)
    assert all("TG / QQ 机器人" in t["description"] for t in reviews)
    plan_texts = "".join(t["description"] for t in built["tasks"][:4])
    assert "至少一条失败或边界路径" in plan_texts and "只写用户没要求的延伸项" in plan_texts


def test_history_restore_a_after_b_c_stays_bounded_and_pinned(pkg, ws):
    # Other runner settings and unknown fields are never included in a historic snapshot.
    _write(pkg, {"other_runner_auth": "private-sentinel", "work": {**LIVE_WORK, "api_key": "unknown-sentinel"}})
    a = ws.public()
    key_a = a["history"]["current"]
    planned = _plan(pkg)
    frozen = copy.deepcopy(planned["strategy"])
    ws.history_action("mark", key_a, key_a)
    cfg = copy.deepcopy(a["strategy"])
    for n in range(13):
        cfg["seats"][0]["label"] = f"规划 {n}"
        saved = ws.save(cfg)
    h = saved["history"]
    assert len(h["versions"]) == 10 and h["stable"] == key_a
    assert any(v["id"] == key_a for v in h["versions"])
    assert "strategy" not in h["versions"][0] and "work" not in h["versions"][0]
    assert "sentinel" not in ws._previous_path().read_text()
    assert ws.history_action("preview", key_a, h["current"])["strategy"] == a["strategy"]
    with pytest.raises(ws.StrategyError, match="已变化"):
        ws.history_action("restore", key_a, key_a)
    with pytest.raises(ws.StrategyError, match="不存在"):
        ws.history_action("restore", "0"*64, h["current"])
    after = ws.history_action("restore", key_a, h["current"])
    assert after["history"]["current"] == key_a and after["strategy"] == a["strategy"]
    assert planned["strategy"] == frozen and "private-sentinel" in pkg.runners.OVERRIDE_FILE.read_text()


def test_history_migrates_previous_sidecar_without_changing_current(pkg, ws):
    ws._previous_path().write_text(json.dumps({"saved_at": 123, "work": LIVE_WORK}))
    got = ws.public()
    row, = got["history"]["versions"]
    assert row["saved_at"] == 123 and not row["builtin"]
    assert ws.history_action("mark", row["id"], got["history"]["current"])["strategy"] == got["strategy"]
    assert ws.rollback()["source"] == "legacy"


def test_conditional_http_save_conflicts_without_losing_other_edits_or_history(pkg, ws):
    import asyncio
    from types import SimpleNamespace
    from halowebui_teams import api

    initial = ws.public()
    rev = initial["save_revision"]
    assert rev == initial["history"]["current"]
    a, b = (copy.deepcopy(initial["strategy"]) for _ in range(2))
    a["review"]["fix_by"] = "author"
    b["dual_plan"] = not a["dual_plan"]

    async def put(config, revision):
        async def body():
            return {"config": config, "revision": revision}
        return await api._work_config_checked(SimpleNamespace(json=body))

    assert asyncio.run(put(a, rev)).status == 200
    history_before = ws._previous_path().read_bytes()
    conflict = asyncio.run(put(b, rev))
    assert conflict.status == 409 and "未保存" in conflict.text
    assert ws._previous_path().read_bytes() == history_before
    current = ws.public()
    assert current["strategy"]["review"]["fix_by"] == "author"
    assert current["strategy"]["dual_plan"] == a["dual_plan"]
    merged = copy.deepcopy(current["strategy"])
    merged["dual_plan"] = b["dual_plan"]
    res = asyncio.run(put(merged, current["save_revision"]))
    assert res.status == 200
    assert json.loads(res.text)["strategy"]["review"]["fix_by"] == "author"


def test_racing_checked_saves_from_same_revision_have_only_one_winner(pkg, ws):
    from concurrent.futures import ThreadPoolExecutor
    import threading

    first = ws.public()
    gate = threading.Barrier(2)

    def try_save(flag):
        cfg = copy.deepcopy(first["strategy"])
        cfg[flag] = not cfg[flag]
        gate.wait(timeout=5)
        try:
            ws.save_checked(cfg, first["save_revision"])
            return "saved"
        except ws.StaleStrategy:
            return "stale"

    with ThreadPoolExecutor(max_workers=2) as executor:
        assert sorted(executor.map(try_save, ["plan_review", "codex_review"])) == ["saved", "stale"]
