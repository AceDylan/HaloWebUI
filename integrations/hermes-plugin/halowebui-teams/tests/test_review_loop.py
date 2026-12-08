"""The /work review loop runs until a review passes: a passing review settles the round planned after
it without starting a runner, a review asking for fixes gets the next round of fixes and a re-review
on the board (the release gate follows the newest review), and only after MAX_REVIEW_ROUNDS re-reviews
does the loop stop and leave the decision to the user. A round already started, or another kind of
team, is left alone."""

import halowebui_teams.deploy as deploy
import halowebui_teams.review_loop as review_loop
import halowebui_teams.work_strategy as ws
from test_reclaude import _kb
from test_work_dispatch import board  # noqa: F401 — the board fixture


def _member(name, runner):
    return {"name": name, "role": name, "executor": runner, "executor_source": "user"}


def _task(key, member, step, deps, title=None):
    return {"key": key, "title": title or f"{step} {key}", "description": "做", "member": member, "depends_on": deps,
            "step": step}


MEMBERS = [_member("developer", "codex"), _member("frontend-dev", "offiagy"), _member("reviewer", "officlaude")]
PLAN = {  # what work_strategy plans: the first round only
    "title": "审修轮次",
    "workflow": "work",
    "members": MEMBERS,
    "tasks": [
        _task("T1", "developer", "dev", []),
        _task("T2", "reviewer", "review", ["T1"]),
        _task("T3", "developer", "fix", ["T2"]),
        _task("T4", "frontend-dev", "fix_frontend", ["T2"]),
        _task("T5", "reviewer", "review", ["T3", "T4"]),
    ],
}
REVIEWER_FIXES = {  # 审阅者直接修: one review that fixes
    "title": "审阅者直接修",
    "workflow": "work",
    "members": MEMBERS,
    "tasks": [_task("T1", "developer", "dev", []), _task("T2", "reviewer", "review", ["T1"])],
}


def _complete(b, key, result):
    with b.conn() as conn:
        assert _kb().complete_task(conn, b.tasks[key], result=result, summary=result)


def _status(b, key):
    with b.conn() as conn:
        task = _kb().get_task(conn, _id(b, key))
        return task.status, task.result or ""


def _id(b, key):
    return pkg_common().read_team(b.slug)["keys"][key]


def pkg_common():
    import halowebui_teams.common as common

    return common


def _make(pkg, board, plan=PLAN, final="T5"):
    b = board(plan)
    b.conn = lambda: pkg.common.board_conn(b.slug)
    pkg.common.update_team(b.slug, lambda rec: rec.update(
        {"strategy": {"final_review": final, "review": {"ship_tail": "不要 push（发布流水线来做）。"}}}))
    return b


def test_a_passing_review_settles_the_round_after_it(pkg, board):
    b = _make(pkg, board)
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "审阅完成。\n\n结论：通过")
    board.fake.calls.clear()
    b.tick()
    assert board.fake.calls == []  # no runner started for the skipped round
    for key in ("T3", "T4"):
        status, result = _status(b, key)
        assert status == "done" and result.startswith("无需修复：T2 审阅结论为通过")
    status, result = _status(b, "T5")
    assert status == "done" and result.splitlines()[0] == "结论：通过"
    team = pkg.common.read_team(b.slug)
    assert deploy.final_review_block(b.slug, team) == ""
    assert sorted(t["key"] for t in team["tasks"].values()) == ["T1", "T2", "T3", "T4", "T5"]  # nothing added
    assert "T2 已通过" in pkg.teams._team_text({"action": "review_passed_skip", "review": "T2"})


def test_a_verdict_written_inline_still_settles_the_round(pkg, board):
    b = _make(pkg, board)
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "**结论：通过。** 没有必须修的问题，6 条建议写在 `.halo/review.md`。")
    board.fake.calls.clear()
    b.tick()
    assert board.fake.calls == []
    assert [_status(b, key)[0] for key in ("T3", "T4", "T5")] == ["done", "done", "done"]
    assert deploy.final_review_block(b.slug, pkg.common.read_team(b.slug)) == ""


def test_inline_verdicts_need_a_sentence_boundary():
    assert review_loop._verdict("**结论：通过。** 没有必须修的问题") == "pass"
    assert review_loop._verdict("结论：需要修复，app.py 少校验") == "fix"
    assert review_loop._verdict("结论：通过率还不够，需要再看") == ""
    assert review_loop._verdict("前面写了结论：通过") == ""
    assert review_loop._verdict("结论：通过\n补充说明") == "pass"


def test_inline_verdicts_read_alike_in_the_loop_and_the_release_gate():
    for text, expected in (
        ("T5 审阅完成，**结论：通过**。", "pass"),
        ("T8 第 1 轮复审完成，结论：通过。", "pass"),
        ("第 2 轮复审完成；**结论：需要修复**", "fix"),
        ("第 2 轮复审：结论：需要修复。还剩 1 条", ""),  # mid-sentence: neither side guesses
        ("结论：通过，但测试未跑", ""),  # a hedge is no pass
        ("```text\nT5 审阅完成，结论：通过。\n```", ""),
        ("结论：需要修复\n\nT5 审阅完成，结论：通过。", "fix"),  # a standalone line wins
    ):
        assert review_loop._verdict(text) == expected == deploy.review_verdict(text), text


def test_a_one_sided_review_settles_the_other_sides_fixer(pkg, board):
    b = _make(pkg, board)
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "问题清单：\n1. 【后端】app.py 少校验\n\n结论：需要修复")
    board.fake.calls.clear()
    b.tick()
    status, result = _status(b, "T4")
    assert status == "done" and result.startswith("无需修复：T2 的必修问题里没有前端条目")
    assert _status(b, "T3")[0] == "running" and _status(b, "T5")[0] == "todo"
    assert [c for c in board.fake.calls if "frontend" in str(c)] == []
    assert "没有这一侧" in pkg.teams._team_text({"action": "review_side_skip", "review": "T2"})


def test_untagged_or_two_sided_fix_lists_keep_both_fixers(pkg, board):
    for text in ("1. app.py 少校验\n结论：需要修复", "1. 【后端】a\n2. 【前端】b\n结论：需要修复"):
        b = _make(pkg, board)
        _complete(b, "T1", "后端写好了")
        _complete(b, "T2", text)
        b.tick()
        assert _status(b, "T4")[0] != "done" and _status(b, "T3")[0] != "done", text


def test_a_re_review_asking_for_fixes_gets_the_next_round(pkg, board):
    b = _make(pkg, board)
    for key, result in (("T1", "后端写好了"), ("T2", "结论：需要修复"), ("T3", "修好了"), ("T4", "无需修复")):
        _complete(b, key, result)
    _complete(b, "T5", "第 1 轮复审\n结论：需要修复\n1. app.py 还少校验")
    # the board looks finished, but the loop is not: the team is not marked completed
    snap = pkg.teams.snapshot(b.team_id, "u1")
    assert not pkg.common.read_team(b.slug).get("completed_at") and snap["team"]["state"] == "running"
    board.fake.calls.clear()
    b.tick()
    team = pkg.common.read_team(b.slug)
    added = sorted((e for e in team["tasks"].values() if e["seq"] > 5), key=lambda e: e["seq"])
    assert [(e["key"], e["member"], e["step"], e["depends_on"]) for e in added] == [
        ("T6", "developer", "fix", ["T5"]), ("T7", "frontend-dev", "fix_frontend", ["T6"]),
        ("T8", "reviewer", "review", ["T6", "T7"])]
    assert team["strategy"]["final_review"] == "T8"
    with b.conn() as conn:
        titles = {e["key"]: _kb().get_task(conn, tid).title for tid, e in team["tasks"].items() if e["seq"] > 5}
        body = _kb().get_task(conn, team["keys"]["T8"]).body
    assert titles == {"T6": "T6 Codex 修复审阅问题（后端）·第 2 轮", "T7": "T7 AGY 修复审阅问题（前端）·第 2 轮",
                      "T8": "T8 Claude 复审修复结果（第 2 轮）"}
    assert "复审第 2 轮" in body and "不要 push（发布流水线来做）。" in body and ws.REVIEW_VERDICT_RULE in body
    # the backend fixer starts in the same tick; the frontend one waits for it (one worktree)
    assert _status(b, "T6")[0] == "running" and _status(b, "T7")[0] == "todo"
    assert _status(b, "T8")[0] == "todo"
    assert "第 2 轮修复与复审" in pkg.teams._team_text({"action": "review_round_added", "review": "T5", "round": 2,
                                                       "added": ["T6", "T7", "T8"]})
    b.tick()  # nothing more while the round runs
    assert len(pkg.common.read_team(b.slug)["tasks"]) == 8


def test_the_reviewer_who_fixes_goes_again_until_it_passes(pkg, board):
    b = _make(pkg, board, REVIEWER_FIXES, final="T2")
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "修了两处，测试还有一条没过\n结论：需要修复")
    b.tick()
    team = pkg.common.read_team(b.slug)
    entry = next(e for e in team["tasks"].values() if e["key"] == "T3")
    assert (entry["member"], entry["step"], entry["depends_on"]) == ("reviewer", "review", ["T2"])
    assert team["strategy"]["final_review"] == "T3"
    with b.conn() as conn:
        task = _kb().get_task(conn, team["keys"]["T3"])
    assert task.title == "T3 Claude 审阅并修复问题（第 2 轮）" and "上一轮（T2）的结论是「需要修复」" in task.body


def test_the_loop_stops_after_its_cap_and_nothing_ships(pkg, board, monkeypatch):
    monkeypatch.setattr(ws, "MAX_REVIEW_ROUNDS", 1)
    b = _make(pkg, board)
    for key, result in (("T1", "后端写好了"), ("T2", "结论：需要修复"), ("T3", "修好了"), ("T4", "无需修复"),
                        ("T5", "结论：需要修复")):
        _complete(b, key, result)
    assert review_loop.tick_board(b.slug, pkg.common.read_team(b.slug)) == []
    assert not review_loop.round_due(b.slug, pkg.common.read_team(b.slug))
    pkg.teams.snapshot(b.team_id, "u1")
    team = pkg.common.read_team(b.slug)
    assert team.get("completed_at") and "需要修复" in deploy.final_review_block(b.slug, team)


def test_a_round_that_already_started_keeps_the_loop(pkg, board):
    b = _make(pkg, board)
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "结论：通过")
    with b.conn() as conn:  # a fixer claimed by another dispatcher before the loop looked
        conn.execute("UPDATE tasks SET status = 'running', claim_lock = 'elsewhere' WHERE id = ?", (b.tasks["T3"],))
        conn.commit()
    assert review_loop.tick_board(b.slug, pkg.common.read_team(b.slug)) == []
    assert _status(b, "T4")[0] == "ready" and _status(b, "T5")[0] == "todo"


def test_other_teams_are_left_alone(pkg, board):
    b = _make(pkg, board)
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "结论：通过")
    team = pkg.common.read_team(b.slug)
    assert review_loop.tick_board(b.slug, {**team, "workflow": "auto"}) == []
    assert review_loop.tick_board(b.slug, {**team, "state": "paused"}) == []
    assert _status(b, "T3")[0] == "ready"
