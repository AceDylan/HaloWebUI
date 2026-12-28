"""阶段与预计时间: the stage a team is in, what each running member is doing, and an estimate from
this machine's own history (by executor and task kind), replayed on the dependencies."""

import json

import pytest

STATS = {
    "task": {"hermes": {"n": 40, "median": 150, "p75": 260}, "hermes/research": {"n": 8, "median": 500, "p75": 600},
             "cchclaude": {"n": 5, "median": 60, "p75": 90}},
    "task_all": {"n": 60, "median": 140, "p75": 250},
    "conclusion": {"n": 20, "median": 30, "p75": 45},
    "acceptance": {"n": 6, "median": 5, "p75": 8},
    "plan": {"n": 10, "median": 40, "p75": 70},
}


@pytest.fixture
def progress(monkeypatch):
    import halowebui_teams.progress as progress

    monkeypatch.setattr(progress, "history", lambda force=False: STATS)
    return progress


def _create(pkg, team_id, plan_dict):
    plan, errors = pkg.plan.validate_plan(plan_dict)
    assert not errors
    return pkg.teams.create_team(team_id, plan, owner="u1", goal="做个小工具")


def _kb():
    from hermes_cli import kanban_db

    return kanban_db


def test_the_estimate_replays_the_dependencies_with_the_parallel_cap(progress):
    # T1 ∥ T2 (cap 2) → T3: 150 (both hermes, in parallel) + 150, then the conclusion and the check
    tasks = [{"id": "a", "parents": [], "status": "todo", "executor": "hermes"},
             {"id": "b", "parents": [], "status": "todo", "executor": "hermes"},
             {"id": "c", "parents": ["a", "b"], "status": "todo", "executor": "hermes"}]
    est = progress.estimate(tasks, cap=2)
    assert est["seconds"] == 150 + 150 + 30 + 5
    assert est["high"] >= round(est["seconds"] * 1.35) and "hermes" in est["basis"]
    # one at a time: three tasks in a row
    assert progress.estimate(tasks, cap=1, with_conclusion=False)["seconds"] == 450
    # a research member takes its kind's time; two members of the same runner never run together
    tasks[0]["kind"] = "research"
    assert progress.estimate(tasks, cap=2, with_conclusion=False)["seconds"] == 500 + 150
    runner = [{"id": "x", "parents": [], "status": "todo", "executor": "cchclaude"},
              {"id": "y", "parents": [], "status": "todo", "executor": "cchclaude"}]
    assert progress.estimate(runner, cap=2, with_conclusion=False)["seconds"] == 120
    # a running task counts what is left of it; one past its usual time a little more, flagged
    at = 10_000
    running = [{"id": "a", "parents": [], "status": "running", "executor": "hermes", "current_run": {"started_at": at - 100}}]
    assert progress.estimate(running, at=at, with_conclusion=False)["seconds"] == 50
    late = progress.estimate([{**running[0], "current_run": {"started_at": at - 400}}], at=at, with_conclusion=False)
    assert late["overtime"] is True and late["seconds"] == 45
    # done tasks cost nothing; a quota wait counts until the reset
    waiting = [{"id": "q", "parents": [], "status": "running", "sub_status": "quota_wait", "executor": "cchclaude",
                "current_run": {"started_at": at - 10, "resume_at": at + 600}},
               {"id": "d", "parents": [], "status": "done", "executor": "hermes"}]
    assert progress.estimate(waiting, at=at, with_conclusion=False)["seconds"] == 660


def test_a_plan_comes_with_how_long_it_takes_once_approved(pkg, progress, plan_dict):
    plan, errors = pkg.plan.validate_plan(plan_dict)
    est = progress.estimate_plan(plan)
    assert est["seconds"] == 150 + 150 + 30 + 5 and est["high"] > est["seconds"]
    plan["members"][0]["kind"] = "research"
    assert progress.estimate_plan(plan)["seconds"] == 500 + 150 + 30 + 5
    assert progress.eta_text(30) == "不到 1 分钟" and progress.eta_text(335, 470) == "约 6–8 分钟"
    assert progress.eta_text(600, 610) == "约 10 分钟"


def test_planning_says_each_step_and_records_how_long_it_took(pkg, progress, monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    seen = []
    replies = iter(["不是 JSON", json.dumps({
        "title": "小工具", "members": [{"name": "dev", "role": "开发", "kind": "writing"}],
        "tasks": [{"key": "T1", "title": "写", "description": "写 a.md", "member": "dev"}]})])

    def fake(messages, timeout=150, preferred=None, on_route=None, **kw):
        on_route({"model": "gpt-chat", "provider": "custom"}, [])
        on_route({"model": "deepseek-chat", "provider": "deepseek"}, ["gpt-chat：TimeoutError"])
        seen.append(dict(progress.planning("team-plan-1")["progress"]))
        return next(replies), "", {"model": "deepseek-chat"}

    monkeypatch.setattr(pkg.plan, "call_model", fake)
    out = pkg.plan.propose_plan("写个文档", "/tmp/ws", team_id="team-plan-1")
    assert out["ok"] and out["attempts"] == 2
    assert "负责人（deepseek-chat）在理解目标" in seen[0]["text"] and "gpt-chat 没有响应" in seen[0]["text"]
    assert seen[0]["attempt"] == 1 and seen[1]["attempt"] == 2 and "不是 JSON" in seen[1]["text"]
    assert out["plan"]["estimate"]["seconds"] > 0
    assert progress.planning("team-plan-1")["progress"]["step"] == "check"  # until the API call ends
    progress.planning_done("team-plan-1")
    assert progress.planning("team-plan-1") == {"progress": None, "typical": {"median": 40, "p75": 70,
                                                                              "basis": "本机最近 10 次"}}
    progress.record_plan(33.3)
    progress.record_plan(41)
    assert json.loads((tmp_path / "halo-teams" / "plan-times.json").read_text()) == [41.0, 33.3]


def test_a_running_team_says_what_each_member_is_doing(pkg, progress, team_id, plan_dict):
    created = _create(pkg, team_id, plan_dict)
    slug = pkg.common.board_slug(team_id)
    kb = _kb()
    with pkg.common.board_conn(slug) as conn:
        t1 = created["tasks"]["T1"]
        assert kb.claim_task(conn, t1, claimer="test") is not None
        pkg.common.append_event(conn, t1, "halo_tool", {"name": "web_search", "preview": "看板工具 对比", "ok": True})
        ws = pkg.common.read_team(slug)["workspace"]
        t2 = created["tasks"]["T2"]
        assert kb.claim_task(conn, t2, claimer="test") is not None
        pkg.common.append_event(conn, t2, "halo_tool", {"name": "read_file", "preview": f"{ws}/inputs/开销.csv", "ok": True})
    snap = pkg.teams.snapshot(team_id, "u1")
    stage = snap["team"]["stage"]
    assert stage["key"] == "running" and stage["label"] == "成员执行中"
    assert stage["now"].startswith("#T1 backend-dev：搜索 · 看板工具 对比")
    line = stage["running"][0]
    assert line["key"] == "T1" and line["text"] == "搜索 · 看板工具 对比" and line["typical"] == 150
    assert stage["eta"]["seconds"] > 0 and stage["done"] == 0 and stage["total"] == 3
    assert [s["state"] for s in stage["steps"]] == ["done", "done", "active", "pending", "pending"]
    assert progress.brief(stage)["now"].startswith("#T1")
    assert stage["running"][1]["text"] == "读文件 · inputs/开销.csv"  # relative to the workspace
    with pkg.common.board_conn(slug) as conn:  # running tasks count against the host-wide cap of later tests
        kb.complete_task(conn, t1, result="好了", summary="好了")
        kb.complete_task(conn, t2, result="好了", summary="好了")


def test_a_finished_team_goes_through_writing_and_checking_the_result(pkg, progress, team_id, plan_dict, monkeypatch):
    import halowebui_teams.conclusion as conclusion

    created = _create(pkg, team_id, plan_dict)
    slug = pkg.common.board_slug(team_id)
    monkeypatch.setattr(conclusion, "start", lambda slug, by="auto", force=False: conclusion._set(
        slug, status="generating", started_at=pkg.common.now(), model="gpt-chat"))
    kb = _kb()
    with pkg.common.board_conn(slug) as conn:
        for key in ("T1", "T2", "T3"):
            tid = created["tasks"][key]
            assert kb.claim_task(conn, tid, claimer="test") is not None
            kb.complete_task(conn, tid, result="好了", summary="好了")
    stage = pkg.teams.snapshot(team_id, "u1")["team"]["stage"]
    assert stage["key"] == "concluding" and "gpt-chat" in stage["now"] and "3 个任务" in stage["now"]
    assert 0 < stage["eta"]["seconds"] <= 30 + 5
    conclusion._set(slug, status="ready", generated_at=pkg.common.now(),
                    acceptance={"status": "checking", "started_at": pkg.common.now()})
    stage = pkg.teams.snapshot(team_id, "u1")["team"]["stage"]
    assert stage["key"] == "checking" and stage["eta"]["seconds"] <= 5
    conclusion._set(slug, acceptance={"status": "ready", "verdict": "met", "at": pkg.common.now()})
    stage = pkg.teams.snapshot(team_id, "u1")["team"]["stage"]
    assert stage["key"] == "done" and "eta" not in stage and all(s["state"] == "done" for s in stage["steps"])


def test_history_is_this_machines_own_by_executor_and_kind(pkg, team_id, plan_dict, monkeypatch):
    import halowebui_teams.progress as progress

    plan_dict["members"][0]["kind"] = "research"
    created = _create(pkg, team_id, plan_dict)
    slug = pkg.common.board_slug(team_id)
    kb = _kb()
    with pkg.common.board_conn(slug) as conn:
        for key in ("T1", "T2", "T3"):
            tid = created["tasks"][key]
            assert kb.claim_task(conn, tid, claimer="test") is not None
            kb.complete_task(conn, tid, result="好了", summary="好了")
        conn.execute("UPDATE task_runs SET started_at = ended_at - 120")
        conn.commit()
    monkeypatch.setattr(progress, "MIN_SAMPLES", 1)
    monkeypatch.setattr(progress, "team_boards", lambda: [slug])
    stats = progress.history(force=True)
    assert stats["task"]["hermes"]["n"] == 3 and stats["task"]["hermes"]["median"] == 120
    assert stats["task"]["hermes/research"]["n"] == 1
    assert progress.typical("task", "hermes", stats, "research")["basis"] == "本机最近 1 次 hermes 调研任务"
    assert progress.typical("task", "agy", stats)["basis"].startswith("本机最近 3 次成员任务")


HELD = {"state": "completed", "completed_at": 100, "auto_deploy": True,
        "project": {"name": "myapp", "deploy": {
            "status": "skipped", "by": "auto", "hold": "acceptance", "started_at": 160,
            "error": "验收未通过：1 项要求没有做到（导出按钮）。已暂停自动推送部署，等你决定：可以让团队补上，或在「变更」里手动一键推送部署"}},
        "conclusion": {"status": "ready", "acceptance": {"status": "ready", "verdict": "partial", "items": [
            {"title": "导出按钮", "result": "fail", "grade": "missing", "detail": "只有图片导出"},
            {"title": "手机排版", "result": "unverified", "grade": "unverified"},
            {"title": "列表", "result": "pass"}, {"title": "文案", "result": "fail", "grade": "minor"}]}}}


def _with(team, deploy=None, **over):
    return {**team, **over, "project": {**team["project"], **(over.get("project") or {}),
                                        "deploy": {**team["project"]["deploy"], **(deploy or {})}}}


def test_a_held_or_failed_release_is_never_a_plain_done(progress):
    stage = progress.stage("s", HELD, [], "completed")
    assert stage["key"] == "done" and stage["label"] == "发布被扣下，等你决定"  # terminal for every reader, but said
    release = stage["release"]
    assert release["state"] == "held" and stage["now"] == release["reason"] == "验收未通过：1 项要求没有做到（导出按钮）"
    assert [(g["title"], g["result"]) for g in release["gaps"]] == [("导出按钮", "fail"), ("手机排版", "unverified")]

    def state(**kw):
        return (progress.release_open(_with(HELD, **kw)) or {}).get("state")

    assert state(deploy={"hold": None, "error": "部署入口不存在"}) == "skipped"
    assert state(deploy={"status": "failed", "error": "CI 失败"}) == "failed"
    assert state(deploy={"status": "failed", "auto_recover": {"status": "pending"}}) == "recovering"
    assert state(deploy={"status": "interrupted"}) == "interrupted"
    # nothing left to decide: it went out, is going out, was ended by the user, or belongs to an older round
    assert state(deploy={"status": "succeeded"}) is None and state(deploy={"status": "running"}) is None
    assert state(deploy={"status": "interrupted", "ended_by_user": True}) is None
    assert state(completed_at=500) is None
    # the user turned the automatic release off, merged by hand, or threw the branch away
    assert state(auto_deploy=False) is None and state(project={"merged_at": 200}) is None
    assert state(project={"discarded_at": 200}) is None
    assert progress.stage("s", _with(HELD, deploy={"status": "succeeded"}), [], "completed")["label"] == "已完成"


def test_telegram_card_and_notice_say_what_the_release_waits_for(progress, monkeypatch):
    import halowebui_teams.chat_progress as chat
    import halowebui_teams.notify as notify

    snap = {"team": {"team_id": "a" * 8, "title": "导出", "phase": "completed", "stage": progress.stage("s", HELD, [], "completed"),
                     "deploy": HELD["project"]["deploy"]}, "tasks": []}
    text, _buttons = chat.render_telegram(chat.view_from_snapshot(snap, HELD), finalized=True)
    assert "· 发布被扣下，等你决定" in text and "已完成" not in text and "🚀 发布被扣下" in text
    assert text.count("验收未通过") == 1  # why, said once
    assert not chat.is_active(chat.view_from_snapshot(snap, HELD))
    team = {**HELD, "team_id": "a" * 8, "title": "导出"}
    text, buttons = notify.done_message(team, snap, "结论")
    assert text.split("\n")[1] == "🟣 <b>导出</b> · 做完了，发布被扣下，等你决定"
    assert ("🚀 仍然发布", f"cb:da:{'a' * 8}") in buttons[0]
    shipped = _with(team, deploy={"status": "succeeded", "sha": "b" * 40})
    assert notify.done_message(shipped, snap, "结论")[0].split("\n")[1] == "🟢 <b>导出</b> · 完成"
