"""Multi-model dev pipeline templates (workflow.py) and per-family runner overrides."""

import pytest


def test_dev_pipeline_full_dag_matches_reference_workflow(pkg, availability):
    res = pkg.plan.propose_plan(
        "给协作台增加多模型研发流水线和审批界面",
        "/tmp/ws",
        workflow="dev_pipeline",
    )
    assert res["ok"] is True
    plan = res["plan"]
    assert plan["workflow"] == "dev_pipeline"
    members = {m["name"]: m for m in plan["members"]}
    assert set(members) == {"claude-lead", "agy-advisor", "codex-dev"}
    assert members["claude-lead"]["executor"] == "officlaude"
    assert members["claude-lead"]["executor_source"] == "auto"
    assert members["agy-advisor"]["executor"] == "offiagy"
    assert members["agy-advisor"]["executor_source"] == "auto"
    assert members["codex-dev"]["executor"] == "codex"

    tasks = {t["key"]: t for t in plan["tasks"]}
    assert len(tasks) == 9
    # T2 (Claude) and T3 (AGY) both depend on T1 and run in parallel
    assert tasks["T2"]["depends_on"] == ["T1"] and tasks["T2"]["member"] == "claude-lead"
    assert tasks["T3"]["depends_on"] == ["T1"] and tasks["T3"]["member"] == "agy-advisor"
    # T4 compares both proposals and pauses with QUESTION: for user approval
    assert tasks["T4"]["depends_on"] == ["T2", "T3"] and "QUESTION:" in tasks["T4"]["description"]
    # T5-T7: design draft -> AGY UX/copy review -> revise + backend spec
    assert tasks["T5"]["member"] == "claude-lead" and tasks["T6"]["member"] == "agy-advisor"
    assert tasks["T7"]["depends_on"] == ["T6"]
    # T8: Codex implements backend; T9: Claude reads diff, builds frontend, runs tests
    assert tasks["T8"]["member"] == "codex-dev" and tasks["T9"]["member"] == "claude-lead"


def test_dev_pipeline_skips_design_for_backend_only_goal(pkg, availability):
    res = pkg.plan.propose_plan("纯后端接口优化：新增缓存层与单测", "/tmp/ws", workflow="dev_pipeline")
    assert res["ok"] is True
    tasks = {t["key"]: t for t in res["plan"]["tasks"]}
    assert len(tasks) == 7
    assert tasks["T5"]["member"] == "claude-lead" and tasks["T6"]["member"] == "codex-dev"
    assert tasks["T7"]["member"] == "claude-lead"


def test_dev_lite_pipeline_and_explicit_runner_prefs_never_auto_fallback(pkg, availability):
    availability.down["cchclaude"] = "cchclaude 维护中"
    res = pkg.plan.propose_plan(
        "修一个后端接口并发 bug",
        "/tmp/ws",
        workflow="dev_lite",
        runner_prefs={"claude": "cchclaude"},
    )
    assert res["ok"] is True
    plan = res["plan"]
    assert plan["workflow"] == "dev_lite" and plan["runner_prefs"] == {"claude": "cchclaude"}
    assert len(plan["tasks"]) == 3
    by = {m["name"]: m for m in plan["members"]}
    # User explicitly picked cchclaude -> locked, does NOT auto-fallback to anyclaude
    assert by["claude-lead"]["executor"] == "cchclaude"
    assert by["claude-lead"]["executor_source"] == "user"
    assert by["claude-lead"]["runner"] is None
    assert "维护中" in by["claude-lead"]["runner_note"]
    assert by["codex-dev"]["runner"] == "codex"


def test_dev_pipeline_auto_mode_walks_family_order_when_top_down(pkg, availability):
    availability.down["officlaude"] = "官方 Claude 5 小时额度剩余 0%"
    availability.down["offiagy"] = "offiagy OAuth 过期"
    res = pkg.plan.propose_plan("新增协作统计页面", "/tmp/ws", workflow="dev_pipeline")
    assert res["ok"] is True
    by = {m["name"]: m for m in res["plan"]["members"]}
    assert by["claude-lead"]["executor"] == "officlaude" and by["claude-lead"]["runner"] == "cchclaude"
    assert by["agy-advisor"]["executor"] == "offiagy" and by["agy-advisor"]["runner"] == "agy"
    assert by["codex-dev"]["runner"] == "codex"


PROJECT = {"name": "HaloWebUI", "path": "/root/HaloWebUI", "branch": "main"}
NOTES = ("\n\n笔记库里可能相关的笔记（用户自己的知识库，宿主机只读路径，按需阅读；可能过时，以实际系统为准）：\n"
         "- AICheckIn 修改记录：/root/Documents/Obsidian Vault/项目/AICheckIn.md")
CHANGE_REQUEST_WITH_QUOTED_ANALYSIS = (
    "# HaloWebUI `/work` 工作流评估\n\n"
    "只要结论、不改代码的需求应在规划后结束。仅在任务说明里写「不要改代码」能降低误改风险。\n"
    "本次只做评估，未修改业务代码、未提交或部署。"
    "这是审阅的work可修改的 你再看看是否需要 或者有没有新的需要优化的 帮我修改"
)


@pytest.mark.parametrize("goal", [
    "只读 评估 /work 工作流", "只给结论\n评估登录", "\n  只读：评估X", "只读\n评估X",
    "只评估\t登录", "只分析", "看下登录有没有问题，只给结论", "评估下缓存，不要改代码",
    "分析登录，不要修改业务代码", "评估接口，无需改代码", "看下登录，别改仓库文件",
    "调研缓存策略，不要改代码", "给建议，不要改代码",
    "分析写入性能，不要改代码", "检查调用链，不要改代码", "排查首页加载慢，不要改代码",
    "看下调度器为什么卡住，别改代码",
    "评估 HaloWebUI" + NOTES + "\n\n用户约束：只读任务。只查看和分析",
])
def test_read_only_goal_recognizes_explicit_constraints(goal):
    from halowebui_teams.workflow import read_only_goal

    assert read_only_goal(goal) is True


@pytest.mark.parametrize("goal", [
    "", "修复只读模式下的问题", "只读模式坏了", "修一下登录，不要改代码风格",
    "修复不改代码时的缓存 bug", "深度优化接口",
    "修一下登录" + NOTES + "\n- 旧需求：不要改代码", CHANGE_REQUEST_WITH_QUOTED_ANALYSIS,
    "更新 README 的安装说明，不要改代码", "调一下 nginx 配置，不要改代码",
    "补几个单测，不要改业务代码", "只改文档，不改代码",
    "优化 deploy 脚本，不要修改业务代码", "修复「不要改代码」被忽略的问题",
    "新增一个健康检查接口，不要改业务代码", "增加单测覆盖，不要改业务代码",
    "新建一个测试文件，不要改业务代码", "创建 CI 配置，不要改代码",
    "重命名配置项，不要改业务代码", "替换图标，不要改代码",
    "清理 .halo 目录，不要改代码", "整理 README，不要改代码", "翻译 README，不要改代码",
    "把日志写到文件，不要改代码", "加个调用日志，不要改业务代码",
])
def test_read_only_goal_leaves_change_requests_editable(goal):
    from halowebui_teams.workflow import read_only_goal

    assert read_only_goal(goal) is False


def test_work_builds_a_read_only_project_plan():
    from halowebui_teams.workflow import build_pipeline_plan

    plan = build_pipeline_plan("评估 HaloWebUI" + NOTES + "\n用户约束：只读任务", workflow="work", project=PROJECT)
    assert plan["repo_change"] is False and plan["codex_review"] is False
    assert [task["step"] for task in plan["tasks"]] == ["plan", "plan_review"]
    assert plan["strategy"]["read_only"] is True and plan["strategy"]["review"] == {}
    assert plan["strategy"]["final_review"] is None
    assert "交付结论（不改代码、不提交、不部署）" in plan["summary"]


@pytest.mark.parametrize("goal", [
    CHANGE_REQUEST_WITH_QUOTED_ANALYSIS,
    "只改文档，不改代码",
    "新增一个健康检查接口，不要改业务代码",
])
def test_work_keeps_change_requests_editable(goal):
    from halowebui_teams.workflow import build_pipeline_plan

    plan = build_pipeline_plan(goal, workflow="work", project=PROJECT, feedback="只读 评估登录")
    assert plan["repo_change"] is True and plan["strategy"]["read_only"] is False
    assert any(task["step"] == "dev" for task in plan["tasks"])


@pytest.fixture
def lead(pkg, monkeypatch):
    """The lead's answer to a free-form goal (``lead.answer``) and what it was asked."""
    import json

    class Lead:
        answer: dict = {}
        prompts: list = []

        def says(self, repo_change=None, **member):
            self.answer = {
                "title": "任务", "summary": "分工",
                "members": [{"name": "dev", "role": "开发", "kind": "code", **member}],
                "tasks": [{"key": "T1", "title": "做", "description": "做", "member": "dev", "depends_on": []}],
                **({} if repo_change is None else {"repo_change": repo_change})}

    fake = Lead()
    fake.prompts = []

    def call(messages, **kw):
        fake.prompts.append(messages)
        return json.dumps(fake.answer), "", {"model": "gpt-chat", "requested": kw.get("preferred") or ""}

    monkeypatch.setattr(pkg.plan, "call_model", call)
    return fake


def _plan(pkg, goal, **kw):
    res = pkg.plan.propose_plan(goal, "/tmp/ws", project=kw.pop("project", PROJECT), **kw)
    assert res["ok"] is True, res
    return res["plan"]


def test_repo_change_is_promoted_whatever_the_notes_say(pkg, availability, lead):
    import halowebui_teams.workflow as wf

    lead.says(repo_change=True)
    plan = _plan(pkg, "修一下 HaloWebUI 下拉框错位" + NOTES)
    assert (plan["workflow"], plan["work_preset"], plan["promoted_from"], plan["repo_change"]) == (
        "work", "fast", "auto", True
    )
    assert plan["codex_review"] is False
    assert wf.skips_codex_review("work", plan) is True
    assert [m["name"] for m in plan["members"]] == ["planner", "developer", "reviewer"]
    assert len(plan["tasks"]) == 3
    assert "自动切入工作流（/work · 快速精简）" in plan["summary"]
    assert plan["lead_model"]["model"] == "gpt-chat"  # the model that judged it, not a placeholder


def test_a_big_change_takes_the_standard_steps_with_its_plan_reviewed(pkg, availability, lead):
    import halowebui_teams.workflow as wf

    lead.says(repo_change=True)
    lead.answer.update(size="big", size_reason="要改数据库和前后端。")
    plan = _plan(pkg, "给 HaloWebUI 加家庭共享相册")
    assert (plan["workflow"], plan.get("work_preset") or "", plan["promoted_from"]) == ("work", "", "auto")
    # the plan is reviewed by another company's model before anyone writes code
    review = next(t for t in plan["tasks"] if t.get("step") == "plan_review")
    by = {m["name"]: m["executor"] for m in plan["members"]}
    planner = next(t for t in plan["tasks"] if t.get("step") == "plan")
    assert wf.runners.family_of(by[review["member"]]) != wf.runners.family_of(by[planner["member"]])
    assert "是大活（要改数据库和前后端）" in plan["summary"]
    assert "size" not in plan and "size_reason" not in plan
    # judged small, or not judged: as before
    for size in ("small", "", None, "巨大"):
        lead.answer["size"] = size
        assert _plan(pkg, "修一下 HaloWebUI 下拉框错位")["work_preset"] == "fast"
    # the lead is told how to judge it
    assert '"big"' in lead.prompts[0][0]["content"] and "拿不准写 \"small\"" in lead.prompts[0][0]["content"]


def test_analysis_of_a_project_is_not_promoted_and_ships_nothing(pkg, availability, lead):
    lead.says(repo_change=False)
    plan = _plan(pkg, "hub书签服务的UI还有优化空间吗 给个策略")
    assert "workflow" not in plan and "work_preset" not in plan and "promoted_from" not in plan
    assert plan["repo_change"] is False
    # an explicit read-only goal wins over the lead
    lead.says(repo_change=True)
    plan = _plan(pkg, "看下 HaloWebUI 自动分流\n\n用户约束：只读任务。只查看和分析")
    assert "workflow" not in plan and "work_preset" not in plan and plan["repo_change"] is False
    text = pkg.teams._workspace_text({"workspace": "/w", "repo_change": False,
                                      "project": {"name": "a", "path": "/a", "branch": "halo/x"}})
    assert "不要改动仓库里的任何文件" in text


def test_lead_that_does_not_say_is_read_from_its_members(pkg, availability, lead):
    lead.says()
    promoted = _plan(pkg, "给 HaloWebUI 加按钮")
    assert (promoted["workflow"], promoted["work_preset"], promoted["promoted_from"]) == ("work", "fast", "auto")
    lead.says(kind="research")
    assert _plan(pkg, "评估 HaloWebUI")["repo_change"] is False
    # without a project there is nothing to change
    lead.says(repo_change=True)
    plan = _plan(pkg, "写个脚本", project=None)
    assert "workflow" not in plan and "work_preset" not in plan and "repo_change" not in plan


def test_runners_named_in_the_goal_survive_promotion(pkg, availability, lead, monkeypatch):
    # Named runner matching its /work fast role carries into the promoted plan
    lead.says(repo_change=True, executor="codex")
    plan = _plan(pkg, "用 codex 修复 HaloWebUI 登录 bug")
    by = {m["name"]: m["executor"] for m in plan["members"]}
    assert (plan["workflow"], plan["work_preset"]) == ("work", "fast")
    assert by == {"planner": "offiagy", "developer": "codex", "reviewer": "officlaude"}

    lead.says(repo_change=True, name="reviewer", role="审阅", executor="reclaude")
    lead.answer["tasks"][0]["member"] = "reviewer"
    plan = _plan(pkg, "用 reclaude 审阅修复 HaloWebUI 改动")
    by = {m["name"]: m["executor"] for m in plan["members"]}
    assert (plan["workflow"], plan["work_preset"]) == ("work", "fast")
    assert by["reviewer"] == "reclaude"

    lead.says(repo_change=True, name="planner", role="规划", kind="research", executor="agy")
    lead.answer["tasks"][0]["member"] = "planner"
    plan = _plan(pkg, "用 agy 规划 HaloWebUI 首页改造")
    by = {m["name"]: m["executor"] for m in plan["members"]}
    assert (plan["workflow"], plan["work_preset"]) == ("work", "fast")
    assert by["planner"] == "agy"

    # Named runner for coding whose family does NOT match /work fast dev step: lead's own plan stays
    # (prevents misassigning "用 agy 修改首页" to read-only planning while codex edits code)
    lead.says(repo_change=True, executor="agy")
    plan = _plan(pkg, "用 agy 改 HaloWebUI 首页")
    assert "workflow" not in plan and plan["members"][0]["executor"] == "agy" and plan["repo_change"] is True

    lead.says(repo_change=True, executor="reclaude")
    plan = _plan(pkg, "用 reclaude 修复 HaloWebUI 登录 bug")
    assert "workflow" not in plan and plan["members"][0]["executor"] == "reclaude" and plan["repo_change"] is True

    # When /work fast dev step IS configured to Claude family, naming reclaude for dev does promote
    cfg = pkg.runners.work_config()
    cfg["presets"]["fast"]["steps"]["dev"] = {"runner": "officlaude", "fallback": ["cchclaude"]}
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)
    lead.says(repo_change=True, executor="reclaude")
    plan = _plan(pkg, "用 reclaude 修复 HaloWebUI 登录 bug")
    by = {m["name"]: m["executor"] for m in plan["members"]}
    assert (plan["workflow"], plan["work_preset"]) == ("work", "fast")
    assert by["developer"] == "reclaude"

    # Compound role "前端开发与测试" with split_dev=True (frontend=offiagy, review=officlaude):
    # reclaude must NOT be misrouted to review while offiagy takes frontend development.
    cfg_split = pkg.runners.work_config()
    cfg_split["presets"]["fast"]["split_dev"] = True
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg_split)
    lead.says(repo_change=True, name="fe-dev", role="前端开发与测试", kind="ui", executor="reclaude")
    lead.answer["tasks"][0]["member"] = "fe-dev"
    plan = _plan(pkg, "用 reclaude 做前端开发与测试")
    assert "workflow" not in plan and plan["members"][0]["executor"] == "reclaude"

    # Plan-review-only member when plan_review is disabled (even if ui_review is enabled) must NOT be mapped
    cfg_ui_only = pkg.runners.work_config()
    cfg_ui_only["presets"]["fast"]["plan_review"] = False
    cfg_ui_only["presets"]["fast"]["dual_plan"] = False
    cfg_ui_only["presets"]["fast"]["ui_review"] = True
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg_ui_only)
    lead.says(repo_change=True, name="plan-audit", role="规划审查", focus="只审查实施规划", kind="code", executor="reclaude")
    lead.answer["tasks"][0]["member"] = "plan-audit"
    plan = _plan(pkg, "用 reclaude 只审查实施规划")
    assert "workflow" not in plan and plan["members"][0]["executor"] == "reclaude"

    # "code-reviewer" / "代码审查" must classify as review (not dev), so naming codex for review keeps lead's plan
    lead.says(repo_change=True, name="code-reviewer", role="代码审查", kind="code", executor="codex")
    lead.answer["tasks"][0]["member"] = "code-reviewer"
    plan = _plan(pkg, "用 codex 做代码审查并修复问题")
    assert "workflow" not in plan and plan["members"][0]["executor"] == "codex"

    # Unsupported runner (hermes) or two different runners in the same family keep lead's own plan
    lead.says(repo_change=True, executor="hermes")
    plan = _plan(pkg, "用 hermes 改 HaloWebUI 首页")
    assert "workflow" not in plan and plan["members"][0]["executor"] == "hermes" and plan["repo_change"] is True

    lead.says(repo_change=True)
    lead.answer["members"].append({"name": "dev2", "role": "后端", "kind": "code", "executor": "cchclaude"})
    lead.answer["members"][0]["executor"] = "reclaude"
    lead.answer["tasks"].append({"key": "T2", "title": "后端", "description": "做", "member": "dev2", "depends_on": []})
    plan = _plan(pkg, "用 reclaude 改前端，cchclaude 写后端")
    assert "workflow" not in plan and [m["executor"] for m in plan["members"]] == ["reclaude", "cchclaude"]


def test_replanning_a_promoted_plan_follows_the_feedback(pkg, availability, lead, monkeypatch):
    cfg = pkg.runners.work_config()
    cfg["presets"]["fast"]["plan_review"] = True
    cfg["presets"]["fast"]["plan_approval"] = True
    cfg["presets"]["fast"]["steps"]["dev"] = {"runner": "codex", "fallback": ["officlaude"]}
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)

    lead.says(repo_change=True)
    first = _plan(pkg, "修复 HaloWebUI 下拉框")
    assert (first["workflow"], first["work_preset"], first["promoted_from"]) == ("work", "fast", "auto")
    assert [t["member"] for t in first["tasks"]] == ["planner", "plan-reviewer", "developer", "reviewer"]
    assert "拍板闸门" in first["tasks"][1]["description"]

    # Requirement feedback preserves configured /work fast stages, approval gate, and fallback chains
    lead.says(repo_change=True)
    refined = _plan(pkg, "修复 HaloWebUI 下拉框", feedback="补充验收条件：兼容移动端", previous=first)
    assert (refined["workflow"], refined["work_preset"], refined["promoted_from"]) == ("work", "fast", "auto")
    assert [t["member"] for t in refined["tasks"]] == ["planner", "plan-reviewer", "developer", "reviewer"]
    assert "拍板闸门" in refined["tasks"][1]["description"]
    assert "补充验收条件：兼容移动端" in refined["tasks"][0]["description"]
    assert {m["name"]: m["fallback_chain"] for m in refined["members"]}["developer"] == ["codex", "officlaude"]
    assert "planner" in lead.prompts[-1][-1]["content"]  # the lead saw the plan it adjusts

    # Whether to leave /work is the lead's call from the feedback (no keyword list): it is asked, with
    # the fallback of keeping the previous plan's way
    ask = lead.prompts[-1][-1]["content"]
    assert '"stay_free"' in ask and "就是这个工作流模板" in ask and "拿不准就写 false" in ask
    lead.says(repo_change=True)
    lead.answer["stay_free"] = False  # 「不需要工作流里的设计稿」 trims /work, it does not leave it
    trimmed = _plan(pkg, "修复 HaloWebUI 下拉框", feedback="不需要工作流里的设计稿", previous=first)
    assert (trimmed["workflow"], trimmed["work_preset"], trimmed["promoted_from"]) == ("work", "fast", "auto")
    assert "stay_free" not in trimmed

    # The user wants its own division of work: the lead's plan, kept on later rounds
    lead.says(repo_change=True)
    lead.answer["members"].append({"name": "qa", "role": "测试", "kind": "code"})
    lead.answer["tasks"].append({"key": "T2", "title": "测试", "description": "测", "member": "qa", "depends_on": ["T1"]})
    lead.answer["stay_free"] = True
    custom = _plan(pkg, "修复 HaloWebUI 下拉框", feedback="加一个测试成员", previous=first)
    assert [m["name"] for m in custom["members"]] == ["dev", "qa"]
    assert "workflow" not in custom and "work_preset" not in custom and "promoted_from" not in custom
    assert "codex_review" not in custom and custom["repo_change"] is True and custom["stay_free"] is True
    lead.says(repo_change=True)  # says nothing about it: stays as it was
    still_free = _plan(pkg, "修复 HaloWebUI 下拉框", feedback="顺便补一条单测", previous=custom)
    assert "workflow" not in still_free and still_free["stay_free"] is True
    assert "按用户要求用了你自己的分工" in lead.prompts[-1][-1]["content"] and "拿不准就写 true" in lead.prompts[-1][-1]["content"]
    lead.says(repo_change=True)
    lead.answer["stay_free"] = False
    rejoined = _plan(pkg, "修复 HaloWebUI 下拉框", feedback="还是改走 /work 快速", previous=still_free)
    assert (rejoined["workflow"], rejoined["work_preset"], rejoined["promoted_from"]) == ("work", "fast", "auto")
    assert "stay_free" not in rejoined
    # a fresh plan (no feedback) is not asked, and a stay_free the lead writes on its own is ignored
    lead.says(repo_change=True)
    lead.answer["stay_free"] = True
    fresh = _plan(pkg, "修复 HaloWebUI 下拉框")
    assert fresh["workflow"] == "work" and '"stay_free"' not in lead.prompts[-1][-1]["content"]

    # Two long feedback rounds still keep the latest round inside T1 description (not truncated away)
    lead.says(repo_change=True)
    long1 = _plan(pkg, "改 HaloWebUI 设置页", feedback="第一轮补充：" + "甲" * 950, previous=first)
    long2 = _plan(pkg, "改 HaloWebUI 设置页", feedback="第二轮关键验收：MUST_KEEP_LATEST", previous=long1)
    assert "MUST_KEEP_LATEST" in long2["tasks"][0]["description"]

    # Consecutive replans preserve earlier constraints (e.g. backend-only)
    cfg_split = pkg.runners.work_config()
    cfg_split["presets"]["fast"]["split_dev"] = True
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg_split)
    lead.says(repo_change=True)
    be_only = _plan(pkg, "改 HaloWebUI 设置页", feedback="纯后端，不改前端", previous=first)
    assert (be_only["workflow"], be_only["work_preset"]) == ("work", "fast")
    assert all(m["name"] != "frontend-dev" for m in be_only["members"])
    be_round2 = _plan(pkg, "改 HaloWebUI 设置页", feedback="顺便补一条单测", previous=be_only)
    assert all(m["name"] != "frontend-dev" for m in be_round2["members"])
    assert "纯后端，不改前端" in be_round2["tasks"][0]["description"]
    assert "顺便补一条单测" in be_round2["tasks"][0]["description"]

    # Switching a promoted plan to a fresh directory ("改在新目录重做计划") is free-form again (not a /work goal)
    no_proj = _plan(pkg, "修复 HaloWebUI 下拉框", previous=first, project=None)
    assert "workflow" not in no_proj and "work_preset" not in no_proj and "project" not in no_proj
    assert "fresh_from" not in no_proj

    # Per-family choice made when the team was started is kept across replan
    lead.says(repo_change=True)
    first_pref = _plan(pkg, "修复 HaloWebUI 下拉框", runner_prefs={"claude": "cchclaude"})
    lead.answer["stay_free"] = True
    again_pref = _plan(pkg, "修复 HaloWebUI 下拉框", feedback="加一个测试成员", previous=first_pref, runner_prefs={})
    assert again_pref["runner_prefs"] == {"claude": "cchclaude"} and again_pref["members"][0]["executor"] == "cchclaude"


def test_work_edit_plan_restore_auto_keeps_custom_fast_chain(pkg, availability, lead, monkeypatch):
    cfg = pkg.runners.work_config()
    cfg["presets"]["fast"]["steps"]["dev"] = {"runner": "reclaude", "fallback": ["hermes"]}
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)

    lead.says(repo_change=True)
    plan = _plan(pkg, "修改 HaloWebUI 按钮")
    dev = next(m for m in plan["members"] if m["name"] == "developer")
    assert dev["executor"] == "reclaude" and dev["fallback_chain"] == ["reclaude", "hermes"]
    assert dev["default_chain"] == ["reclaude", "hermes"]

    # Manual override locks executor and removes fallback_chain, but retains default_chain + recommended
    edited = {**plan, "members": [
        {**m, "executor": "codex", "executor_source": "user"} if m["name"] == "developer" else m
        for m in plan["members"]
    ]}
    manual, errors = pkg.plan.validate_plan(edited)
    assert not errors
    dev_manual = next(m for m in manual["members"] if m["name"] == "developer")
    assert dev_manual["executor"] == "codex" and dev_manual["executor_source"] == "user"
    assert "fallback_chain" not in dev_manual
    assert dev_manual["default_chain"] == ["reclaude", "hermes"] and dev_manual["recommended"] == "reclaude"

    # Restoring auto brings back the custom /work fast chain instead of falling back to kind default (codex)
    restored_raw = {**manual, "members": [
        {**m, "executor_source": "auto"} if m["name"] == "developer" else m
        for m in manual["members"]
    ]}
    restored, errors = pkg.plan.validate_plan(restored_raw)
    assert not errors
    dev_restored = next(m for m in restored["members"] if m["name"] == "developer")
    assert dev_restored["executor"] == "reclaude" and dev_restored["executor_source"] == "auto"
    assert dev_restored["fallback_chain"] == ["reclaude", "hermes"]

    # Legacy /work plan with only fallback_chain (no default_chain) also backfills default_chain on manual edit
    legacy_raw = {**plan, "members": [
        {k: v for k, v in m.items() if k != "default_chain"} for m in plan["members"]
    ]}
    legacy_manual, errors = pkg.plan.validate_plan({**legacy_raw, "members": [
        {**m, "executor": "codex", "executor_source": "user"} if m["name"] == "developer" else m
        for m in legacy_raw["members"]
    ]})
    assert not errors
    lm_dev = next(m for m in legacy_manual["members"] if m["name"] == "developer")
    assert lm_dev["default_chain"] == ["reclaude", "hermes"] and lm_dev["recommended"] == "reclaude"
    legacy_auto, errors = pkg.plan.validate_plan({**legacy_manual, "members": [
        {**m, "executor_source": "auto"} if m["name"] == "developer" else m
        for m in legacy_manual["members"]
    ]})
    assert not errors
    la_dev = next(m for m in legacy_auto["members"] if m["name"] == "developer")
    assert la_dev["executor"] == "reclaude" and la_dev["fallback_chain"] == ["reclaude", "hermes"]


def test_auto_promotion_respects_custom_work_fast_preset_config(pkg, availability, lead, monkeypatch):
    import halowebui_teams.workflow as wf

    cfg = pkg.runners.work_config()
    cfg["presets"]["fast"]["plan_review"] = True
    cfg["presets"]["fast"]["codex_review"] = True
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)

    lead.says(repo_change=True)
    plan = _plan(pkg, "修改 HaloWebUI 权限逻辑")
    assert (plan["workflow"], plan["work_preset"], plan["promoted_from"]) == ("work", "fast", "auto")
    assert plan["codex_review"] is True
    assert wf.skips_codex_review("work", plan) is False
    assert [t["member"] for t in plan["tasks"]] == ["planner", "plan-reviewer", "developer", "reviewer"]


def test_chosen_template_keeps_the_chosen_lead_model(pkg, availability):
    plan = pkg.plan.propose_plan("改接口", "/tmp/ws", workflow="dev_lite", lead_model="claude-chat")["plan"]
    assert plan["lead_model"]["requested"] == "claude-chat"
    plan = pkg.plan.propose_plan("改接口", "/tmp/ws", workflow="dev_lite")["plan"]
    assert not plan["lead_model"].get("model")


def test_a_note_does_not_pick_the_project(pkg, monkeypatch):
    import halowebui_teams.projects as projects

    monkeypatch.setattr(projects, "candidates", lambda: [{"path": "/root/AICheckIn", "name": "AICheckIn", "aliases": []}])
    monkeypatch.setattr(projects, "describe", lambda path: {"path": path, "name": "AICheckIn"})
    assert pkg.plan.resolve_project("写一份周报" + NOTES, "") is None
    assert pkg.plan.resolve_project("改 AICheckIn 侧栏" + NOTES, "")["path"] == "/root/AICheckIn"


def test_create_team_defaults_auto_deploy_for_project_and_exposes_promoted_from(pkg, availability, tmp_path, lead):
    import subprocess

    repo = tmp_path / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-b", "main"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True, capture_output=True)
    (repo / "README.md").write_text("hi\n")
    subprocess.run(["git", "add", "README.md"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)

    proj = {"name": "repo", "path": str(repo), "branch": "main"}
    lead.says(repo_change=True)
    plan = pkg.plan.propose_plan(
        "修改 repo 页面样式",
        str(tmp_path / "ws"),
        project=proj,
        workflow="auto",
    )["plan"]
    out = pkg.teams.create_team(
        "team-promo-1",
        plan,
        owner="u1",
        goal="修改 repo 页面样式",
        title="修改样式",
    )
    snap = pkg.teams.snapshot("team-promo-1")
    assert snap["team"]["auto_deploy"] is True
    assert snap["team"]["workflow"] == "work"
    assert snap["team"]["work_preset"] == "fast"
    assert snap["team"]["promoted_from"] == "auto"
    assert snap["team"]["codex_review"] is False
    raw_team = pkg.teams.read_team(out["board"])
    import halowebui_teams.projects as projects
    import halowebui_teams.workflow as wf

    assert wf.skips_codex_review(raw_team["workflow"], raw_team) is True
    # Team changes view must report effective codex_review=False for /work fast (not raw repo default True)
    assert projects.changes(raw_team)["deploy_profile"]["codex_review"] is False
    ws_text = pkg.teams._workspace_text(raw_team)
    assert "不要自行调用外部 Codex / AGY / CCG" in ws_text
    assert "不要 git push" in ws_text
    assert "不要自行调用外部 Codex / AGY / CCG" in pkg.teams._workspace_text({"workspace": "/tmp/ws"})

    lead.says(repo_change=False)
    plan = _plan(pkg, "分析 repo", project=proj)
    pkg.teams.create_team("team-analysis-1", plan, owner="u1", goal="分析 repo")
    assert pkg.teams.snapshot("team-analysis-1")["team"]["auto_deploy"] is False


def test_work_workflow_plans_with_agy_builds_with_codex_reviews_with_claude(pkg, availability):
    proj = {"name": "repo", "path": "/tmp/repo", "branch": "main"}
    res = pkg.plan.propose_plan("给设置页加个开关", "/tmp/ws", workflow="work", project=proj)
    assert res["ok"] is True
    plan = res["plan"]
    assert plan["workflow"] == "work" and plan["repo_change"] is True
    assert plan["title"].startswith("工作：")
    assert plan["codex_review"] is False
    by = {m["name"]: m for m in plan["members"]}
    assert by["planner"]["executor"] == "offiagy" and by["planner"]["executor_source"] == "auto"
    assert by["plan-reviewer"]["executor"] == "officlaude" and by["plan-reviewer"]["executor_source"] == "auto"
    assert by["developer"]["executor"] == "codex"
    assert by["frontend-dev"]["executor"] == "offiagy" and by["frontend-dev"]["executor_source"] == "auto"
    assert by["reviewer"]["executor"] == "officlaude" and by["reviewer"]["executor_source"] == "auto"
    tasks = {t["key"]: t for t in plan["tasks"]}
    assert [tasks[k]["member"] for k in ("T1", "T2", "T3", "T4", "T5")] == [
        "planner", "plan-reviewer", "developer", "frontend-dev", "reviewer"
    ]
    assert tasks["T2"]["depends_on"] == ["T1"] and tasks["T3"]["depends_on"] == ["T2"]
    assert tasks["T4"]["depends_on"] == ["T3"] and tasks["T5"]["depends_on"] == ["T4"]
    assert ".halo/plan.md" in tasks["T3"]["description"]
    assert ".halo/frontend-receipt.md" in tasks["T4"]["description"]
    assert "直接修改代码" in tasks["T5"]["description"]
    import halowebui_teams.workflow as wf

    assert wf.skips_codex_review("work") and wf.skips_codex_review("work", plan)
    assert not wf.skips_codex_review("dev_lite")

    # Backend-only goal skips frontend-dev while keeping split backend + review.
    backend = pkg.plan.propose_plan("纯后端接口优化", "/tmp/ws", workflow="work", project=proj)["plan"]
    assert [t["member"] for t in backend["tasks"]] == ["planner", "plan-reviewer", "developer", "reviewer"]
    assert all(m["name"] != "frontend-dev" for m in backend["members"])


def test_work_workflow_falls_back_in_family_unless_a_runner_is_named(pkg, availability):
    proj = {"name": "repo", "path": "/tmp/repo", "branch": "main"}
    availability.down["officlaude"] = "额度用完"
    availability.down["offiagy"] = "没登录"
    plan = pkg.plan.propose_plan("修个 bug", "/tmp/ws", workflow="work", project=proj)["plan"]
    by = {m["name"]: m for m in plan["members"]}
    assert by["reviewer"]["executor"] == "officlaude" and by["reviewer"]["runner"] == "cchclaude"
    assert by["planner"]["executor"] == "offiagy" and by["planner"]["runner"] == "agy"

    availability.down["cchclaude"] = "维护中"
    plan = pkg.plan.propose_plan("修个 bug", "/tmp/ws", workflow="work", project=proj,
                                 runner_prefs={"claude": "cchclaude"})["plan"]
    by = {m["name"]: m for m in plan["members"]}
    assert plan["runner_prefs"] == {"claude": "cchclaude"}
    assert by["reviewer"]["executor"] == "cchclaude" and by["reviewer"]["executor_source"] == "user"
    assert by["reviewer"].get("runner") != "anyclaude"  # named: never walks on to the next Claude


def test_work_without_a_project_is_planned_free_form_in_a_fresh_directory(pkg, availability, lead):
    lead.says()
    # what the lead's text says about where and how never counts
    lead.answer.update(workflow="work", fresh_from="dev", promoted_from="auto", work_preset="deep")
    res = pkg.plan.propose_plan("写个周报脚本", "/tmp/ws", workflow="work", work_preset="fast",
                                runner_prefs={"claude": "cchclaude"})
    assert res["ok"] is True, res
    plan = res["plan"]
    assert plan["fresh_from"] == "work" and lead.prompts  # the lead divided the work: no /work template
    for key in ("workflow", "work_preset", "promoted_from", "project", "strategy", "repo_change", "codex_review"):
        assert key not in plan, key
    assert plan["runner_prefs"] == {"claude": "cchclaude"} and [t["member"] for t in plan["tasks"]] == ["dev"]
    # a free-form goal is never marked, whatever the lead says
    lead.answer["fresh_from"] = "work"
    assert "fresh_from" not in pkg.plan.propose_plan("写个周报", "/tmp/ws")["plan"]
    # approval validates the plan again: the mark stays only on a free-form plan without a project
    assert pkg.plan.validate_plan(plan)[0]["fresh_from"] == "work"
    assert "fresh_from" not in pkg.plan.validate_plan({**plan, "fresh_from": "dev"})[0]
    assert "fresh_from" not in pkg.plan.validate_plan({**plan, "project": {"path": "/r/x", "name": "x"}})[0]
    assert "fresh_from" not in pkg.plan.validate_plan({**plan, "workflow": "dev_pipeline"})[0]


def test_work_with_a_project_is_the_work_pipeline_as_before(pkg, availability, lead):
    plan = _plan(pkg, "给 HaloWebUI 设置页加个开关", workflow="work", work_preset="fast")
    assert (plan["workflow"], plan["work_preset"], plan["project"]["path"]) == ("work", "fast", "/root/HaloWebUI")
    assert "fresh_from" not in plan and not lead.prompts  # the template, no lead


def _git_repo(path):
    import subprocess

    path.mkdir()
    subprocess.run(["git", "init", "-q", "-b", "main", str(path)], check=True)
    subprocess.run(["git", "-C", str(path), "-c", "user.email=me@example.com", "-c", "user.name=Me",
                    "commit", "-q", "--allow-empty", "-m", "init"], check=True)
    return path


def test_a_fresh_work_plan_moves_into_the_project_its_feedback_names(pkg, availability, lead, tmp_path, monkeypatch):
    import os

    repo = _git_repo(tmp_path / "HaloWebUI")
    monkeypatch.setenv("HERMES_DISPATCH_PROJECTS", f"HaloWebUI={repo}")
    goal, place, propose = "给设置页加个开关", pkg.plan.replan_place, pkg.plan.propose_plan
    lead.says()
    assert place(None, "", "在 HaloWebUI 里做") == ("", "")  # a first plan: the goal alone
    first = propose(goal, "/tmp/ws", workflow="work", project=pkg.plan.resolve_project(goal, ""))["plan"]
    assert first["fresh_from"] == "work"

    # 「/team 重做 在 HaloWebUI 里做」: the feedback names the project → the /work pipeline there
    feedback = "在 HaloWebUI 里做"
    choice, also = place(first, "", feedback)
    assert (choice, also) == ("", feedback)
    project = pkg.plan.resolve_project(goal, choice, also)
    assert project["path"] == os.path.realpath(repo) and project["auto"] is True
    moved = propose(goal, "/tmp/ws", workflow="work", feedback=feedback, previous=first, project=project)["plan"]
    assert moved["workflow"] == "work" and "fresh_from" not in moved
    assert moved["project"]["path"] == os.path.realpath(repo)

    # feedback that names none: still a fresh directory, still a /work goal (even asked for as auto)
    choice, also = place(first, "", "再细一点")
    assert pkg.plan.resolve_project(goal, choice, also) is None
    again = propose(goal, "/tmp/ws", feedback="再细一点", previous=first, project=None)["plan"]
    assert again["fresh_from"] == "work" and "workflow" not in again

    # 新目录 picked on the page, or a project: never matched again
    assert place(first, "none", feedback) == ("none", "")
    assert place(first, str(repo), "") == (str(repo), "")
    # any other plan keeps its place; its feedback is not read for a project
    assert place(moved, "", "在 AICheckIn 里做") == (moved["project"]["path"], "")
    free = propose(goal, "/tmp/ws")["plan"]
    assert "fresh_from" not in free and place(free, "", feedback) == ("none", "")


def test_work_plan_review_is_a_dependency_and_cli_prefs_lock_by_primary_family(pkg, availability, monkeypatch):
    from halowebui_teams import workflow

    cfg = pkg.runners.work_config()
    cfg["plan_review"] = True
    cfg["split_dev"] = False
    cfg["steps"]["plan"] = {"runner": "agy", "fallback": ["officlaude"]}
    cfg["steps"]["dev"] = {"runner": "codex", "fallback": ["officlaude"]}
    cfg["steps"]["review"] = {"runner": "cchclaude", "fallback": []}
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)
    availability.down.update(agy="网关不可用", codex="维护中", cchclaude="额度不足", reclaude="账号不可用")
    raw = workflow.build_pipeline_plan("修个 bug", workflow="work")
    plan, errors = pkg.plan.validate_plan(raw)
    assert not errors
    assert plan["layers"] == [["T1"], ["T2"], ["T3"], ["T4"]]
    assert [task["member"] for task in plan["tasks"]] == ["planner", "plan-reviewer", "developer", "reviewer"]
    assert all(word in plan["tasks"][1]["description"] for word in (".halo/plan.md", ".halo/plan-review.md", "QUESTION:"))
    assert ".halo/plan-review.md" in plan["tasks"][2]["description"]
    assert "officlaude" in plan["summary"] and "审阅规划" in plan["summary"]
    by = {m["name"]: m for m in plan["members"]}
    assert by["planner"]["executor"] == by["planner"]["recommended"] == "agy"
    assert by["planner"]["runner"] == by["developer"]["runner"] == "officlaude"
    assert by["reviewer"]["runner"] is None
    assert by["reviewer"]["fallback_chain"] == ["cchclaude"]

    preview, _ = pkg.plan.validate_plan(raw, check_runners=False)
    assert preview["members"][0]["executor"] == preview["members"][0]["recommended"] == "agy"
    locked = workflow.build_pipeline_plan("修个 bug", workflow="work", runner_prefs={"claude": "reclaude"})
    plan, errors = pkg.plan.validate_plan(locked)
    assert not errors
    for m in plan["members"]:
        if m["name"] in ("plan-reviewer", "reviewer"):
            assert m["executor"] == "reclaude" and m["executor_source"] == "user"
            assert m["runner"] is None and "fallback_chain" not in m
        else:
            assert m["runner"] == "officlaude" and m["executor_source"] == "auto"


def test_work_board_uses_the_saved_chain_for_launch_runtime_and_retry(pkg, team_id, availability, monkeypatch):
    from halowebui_teams import workflow

    cfg = pkg.runners.work_config()
    chain = ["codex", "officlaude", "agy"]
    cfg["steps"]["plan"] = {"runner": chain[0], "fallback": chain[1:]}
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)
    raw = workflow.build_pipeline_plan("修个 bug", workflow="work")
    created = pkg.teams.create_team(team_id, raw, owner="u1")
    slug, tid = created["board"], created["tasks"]["T1"]
    assert pkg.common.read_team(slug)["tasks"][tid]["chain"] == chain
    assert pkg.common.read_team(slug)["tasks"][created["tasks"]["T2"]]["depends_on"] == ["T1"]
    # A configuration change cannot change a team that's already running.
    cfg["steps"]["plan"]["fallback"] = []
    availability.down["codex"] = "维护中"
    pkg.reclaude.tick_board(slug, pkg.common.read_team(slug))
    with pkg.common.board_conn(slug) as conn:
        assert pkg.common.kb().get_task(conn, tid).assignee == "officlaude"
        assert pkg.fallback.reroute(slug, conn, tid, "officlaude", "网络错误", phase="runtime") == "agy"
        assert pkg.common.kb().get_task(conn, tid).assignee == "agy"
        availability.down.clear()
        assert pkg.fallback.reselect_for_retry(slug, conn, tid) == "codex"
        assert pkg.fallback.reselect_for_retry(slug, conn, tid, executor="cchclaude") == "cchclaude"
        entry = pkg.common.read_team(slug)["tasks"][tid]
        assert entry["chosen_by"] == "user" and "chain" not in entry
        assert pkg.fallback.reroute(slug, conn, tid, "cchclaude", "不可用", phase="launch") is None
        assert pkg.common.kb().get_task(conn, tid).status == "blocked"


def test_work_empty_fallback_pauses_without_choosing_the_next_family_runner(pkg, team_id, availability, monkeypatch):
    from halowebui_teams import workflow

    cfg = pkg.runners.work_config()
    cfg["steps"]["plan"]["fallback"] = []
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)
    availability.down["offiagy"] = "未登录"
    created = pkg.teams.create_team(team_id, workflow.build_pipeline_plan("修个 bug", workflow="work"), owner="u1")
    slug, tid = created["board"], created["tasks"]["T1"]
    pkg.reclaude.tick_board(slug, pkg.common.read_team(slug))
    with pkg.common.board_conn(slug) as conn:
        task = pkg.common.kb().get_task(conn, tid)
        assert task.status == "blocked" and task.assignee == "offiagy"
    entry = pkg.common.read_team(slug)["tasks"][tid]
    assert entry["chain"] == ["offiagy"]
    assert "执行链 offiagy" in entry["trail"][-1]["reason"]


def test_work_unavailable_native_runner_with_no_fallback_is_never_ready(pkg, team_id, availability, monkeypatch):
    from halowebui_teams import workflow

    cfg = pkg.runners.work_config()
    cfg["steps"]["plan"] = {"runner": "hermes", "fallback": []}
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)
    availability.down["hermes"] = "已停用"
    created = pkg.teams.create_team(team_id, workflow.build_pipeline_plan("修个 bug", workflow="work"), owner="u1")
    slug, tid = created["board"], created["tasks"]["T1"]
    with pkg.common.board_conn(slug) as conn:
        assert pkg.common.kb().get_task(conn, tid).status == "blocked"
        assert pkg.common.kb().claim_task(conn, tid) is None
    assert "已停用" in pkg.common.read_team(slug)["tasks"][tid]["trail"][-1]["reason"]


def test_work_native_outage_routes_to_fallback_and_generic_questions_still_block(pkg, team_id, monkeypatch):
    from halowebui_teams import workflow

    cfg = pkg.runners.work_config()
    cfg["steps"]["plan"] = {"runner": "hermes", "fallback": ["codex"]}
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)
    created = pkg.teams.create_team(team_id, workflow.build_pipeline_plan("修个 bug", workflow="work"), owner="u1")
    slug, tid, dev = created["board"], created["tasks"]["T1"], created["tasks"]["T2"]
    kb = pkg.common.kb()
    with pkg.common.board_conn(slug) as conn:
        assert kb.claim_task(conn, tid)
        assert kb.block_task(conn, tid, reason="需要确认 API 的范围", kind="needs_input")
    pkg.fallback.reroute_native_work(slug, pkg.common.read_team(slug))
    with pkg.common.board_conn(slug) as conn:
        assert kb.get_task(conn, tid).status == "blocked"
        assert kb.get_task(conn, dev).status == "todo"
        assert kb.unblock_task(conn, tid)
        conn.execute("UPDATE tasks SET last_failure_error = ? WHERE id = ?",
                     ("401 Unauthorized", tid))
        conn.commit()
    pkg.fallback.reroute_native_work(slug, pkg.common.read_team(slug))
    with pkg.common.board_conn(slug) as conn:
        assert kb.get_task(conn, tid).assignee == "codex"
        assert kb.get_task(conn, dev).status == "todo"
    assert pkg.common.read_team(slug)["tasks"][tid]["trail"][-1]["fail_kind"] == "auth"


def test_work_deep_preset_combines_multi_model_stages_with_work_chains(pkg, availability, monkeypatch):
    from halowebui_teams import workflow

    cfg = pkg.runners.work_config()
    deep = cfg["presets"]["deep"]
    deep["steps"]["plan"] = {"runner": "offiagy", "fallback": ["agy"]}
    deep["steps"]["plan_review"] = {"runner": "officlaude", "fallback": ["anyclaude", "reclaude"]}
    deep["steps"]["dev"] = {"runner": "codex", "fallback": []}
    deep["steps"]["frontend"] = {"runner": "offiagy", "fallback": ["agy"]}
    deep["steps"]["review"] = {"runner": "officlaude", "fallback": ["anyclaude", "reclaude"]}
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)

    proj = {"name": "HaloWebUI", "path": "/tmp/repo", "branch": "main"}
    res = pkg.plan.propose_plan("给协作台加多模型工作流界面", "/tmp/ws", workflow="work", project=proj, work_preset="deep")
    assert res["ok"] is True
    plan = res["plan"]
    assert plan["workflow"] == "work"
    assert plan["work_preset"] == "deep"
    assert plan["codex_review"] is True
    assert workflow.skips_codex_review("work", plan) is False

    tasks = {t["key"]: t for t in plan["tasks"]}
    assert len(tasks) == 10
    assert tasks["T2"]["depends_on"] == ["T1"] and tasks["T3"]["depends_on"] == ["T1"]
    assert tasks["T2"]["member"] == "plan-reviewer" and tasks["T3"]["member"] == "planner"
    assert tasks["T4"]["depends_on"] == ["T2", "T3"] and "拍板闸门" in tasks["T4"]["description"]
    assert tasks["T5"]["member"] == "plan-reviewer" and tasks["T6"]["member"] == "planner"
    assert tasks["T8"]["member"] == "developer" and tasks["T9"]["member"] == "frontend-dev"
    assert tasks["T10"]["member"] == "reviewer" and tasks["T10"]["depends_on"] == ["T9"]
    by = {m["name"]: m for m in plan["members"]}
    assert by["plan-reviewer"]["fallback_chain"] == ["officlaude", "anyclaude", "reclaude"]
    assert by["frontend-dev"]["fallback_chain"] == ["offiagy", "agy"]
    assert by["reviewer"]["fallback_chain"] == ["officlaude", "anyclaude", "reclaude"]

    # Backend-only goal skips UI design review AND frontend-dev (7 tasks instead of 10).
    backend = pkg.plan.propose_plan("纯后端接口优化", "/tmp/ws", workflow="work", project=proj, work_preset="deep")["plan"]
    assert len(backend["tasks"]) == 7
    assert backend["codex_review"] is True
    assert all(m["name"] != "frontend-dev" for m in backend["members"])


def test_work_presets_are_independently_configurable_without_hardcoding(pkg, availability, monkeypatch):
    from halowebui_teams import workflow

    cfg = pkg.runners.work_config()
    cfg["steps"]["frontend"] = {"runner": "officlaude", "fallback": ["cchclaude"]}
    cfg["presets"]["deep"]["codex_review"] = False
    cfg["presets"]["deep"]["ui_review"] = False
    cfg["presets"]["deep"]["steps"]["plan"] = {"runner": "codex", "fallback": []}
    cfg["presets"]["deep"]["steps"]["frontend"] = {"runner": "agy", "fallback": []}
    cfg["presets"]["fast"]["plan_review"] = True
    cfg["presets"]["fast"]["steps"]["plan"] = {"runner": "hermes", "fallback": []}
    cfg["presets"]["fast"]["steps"]["dev"] = {"runner": "offiagy", "fallback": ["agy"]}
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)

    proj = {"name": "HaloWebUI", "path": "/tmp/repo", "branch": "main"}
    default_plan = pkg.plan.propose_plan("改设置页", "/tmp/ws", workflow="work", project=proj)["plan"]
    deep_plan = pkg.plan.propose_plan("改设置页", "/tmp/ws", workflow="work", project=proj, work_preset="deep")["plan"]
    fast_plan = pkg.plan.propose_plan("改文案", "/tmp/ws", workflow="work", project=proj, work_preset="fast")["plan"]

    assert {m["name"]: m["executor"] for m in default_plan["members"]}["frontend-dev"] == "officlaude"
    assert deep_plan["codex_review"] is False
    deep_by = {m["name"]: m["executor"] for m in deep_plan["members"]}
    assert deep_by["planner"] == "codex" and deep_by["frontend-dev"] == "agy"
    assert [t["member"] for t in fast_plan["tasks"]] == ["planner", "plan-reviewer", "developer", "reviewer"]
    fast_by = {m["name"]: m["executor"] for m in fast_plan["members"]}
    assert fast_by["planner"] == "hermes" and fast_by["developer"] == "offiagy"


def test_work_fast_preset_overrides_enabled_modules_and_skips_codex_review(pkg, availability, monkeypatch):
    from halowebui_teams import workflow

    cfg = pkg.runners.work_config()
    cfg.update(plan_review=True, dual_plan=True, plan_approval=True, ui_review=True, split_dev=True, codex_review=True)
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)

    proj = {"name": "HaloWebUI", "path": "/tmp/repo", "branch": "main"}
    plan = pkg.plan.propose_plan("改个按钮文案", "/tmp/ws", workflow="work", project=proj, work_preset="fast")["plan"]
    assert plan["work_preset"] == "fast"
    assert plan["codex_review"] is False
    assert workflow.skips_codex_review("work", plan) is True
    assert [t["member"] for t in plan["tasks"]] == ["planner", "developer", "reviewer"]


def test_work_modular_flags_persisted_onto_team_board_for_deploy_review(pkg, team_id, availability, monkeypatch):
    from halowebui_teams import workflow

    cfg = pkg.runners.work_config()
    cfg.update(plan_review=True, plan_approval=True, split_dev=True, codex_review=True)
    monkeypatch.setattr(pkg.runners, "work_config", lambda: cfg)

    raw = workflow.build_pipeline_plan("新增后端接口", workflow="work")
    plan, errors = pkg.plan.validate_plan(raw)
    assert not errors
    assert plan["codex_review"] is True
    assert "拍板闸门" in plan["tasks"][1]["description"]
    created = pkg.teams.create_team(team_id, plan, owner="u1")
    team_rec = pkg.common.read_team(created["board"])
    assert team_rec["codex_review"] is True
    assert workflow.skips_codex_review(team_rec["workflow"], team_rec) is False


def test_effective_work_config_missing_preset_uses_default_switches_and_top_level_runners(pkg):
    import halowebui_teams.workflow as wf
    steps = {k: {"runner": "officlaude", "fallback": []} for k in pkg.runners.WORK_STEPS}
    cfg = {"plan_review": False, "dual_plan": False, "plan_approval": False, "ui_review": False,
           "split_dev": False, "codex_review": False, "steps": steps}
    for preset in ("deep", "fast"):
        eff = wf.effective_work_config(cfg, preset)
        expected = pkg.runners.DEFAULT_WORK_PRESETS[preset]
        assert {k: v for k, v in eff.items() if k != "steps"} == {k: v for k, v in expected.items() if k != "steps"}
        assert eff["steps"] is steps
    assert wf.effective_work_config(cfg, "")["split_dev"] is False


@pytest.mark.parametrize("goal,expected", [
    ("分析写入性能，不要改代码", False),  # a natural read-only goal is never promoted, whatever the lead said
    ("只读 看下登录", False),
    ("修一下登录", True),
])
def test_wants_repo_change_honors_natural_read_only_goals(goal, expected):
    from halowebui_teams.workflow import wants_repo_change

    assert wants_repo_change({"repo_change": True}, goal) is expected

