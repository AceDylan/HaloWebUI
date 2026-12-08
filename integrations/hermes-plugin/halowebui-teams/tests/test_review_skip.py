"""A /work review that passed settles the fix / re-review rounds planned after it: they complete at
once without starting a runner, and the review gate before shipping still reads a passing verdict.
A review that asks for fixes, or a round that already started, leaves the loop alone."""

import halowebui_teams.deploy as deploy
import halowebui_teams.review_skip as review_skip
from test_reclaude import _kb
from test_work_dispatch import board  # noqa: F401 — the board fixture


def _member(name, runner):
    return {"name": name, "role": name, "executor": runner, "executor_source": "user"}


def _task(key, member, step, deps):
    return {"key": key, "title": f"{step} {key}", "description": "做", "member": member, "depends_on": deps, "step": step}


PLAN = {
    "title": "审修轮次",
    "workflow": "work",
    "members": [_member("developer", "codex"), _member("frontend-dev", "offiagy"), _member("reviewer", "officlaude")],
    "tasks": [
        _task("T1", "developer", "dev", []),
        _task("T2", "reviewer", "review", ["T1"]),
        _task("T3", "developer", "fix", ["T2"]),
        _task("T4", "frontend-dev", "fix_frontend", ["T2"]),
        _task("T5", "reviewer", "review", ["T3", "T4"]),
        _task("T6", "developer", "fix", ["T5"]),
        _task("T7", "reviewer", "review", ["T6"]),
    ],
}


def _complete(b, key, result):
    with b.conn() as conn:
        assert _kb().complete_task(conn, b.tasks[key], result=result, summary=result)


def _status(b, key):
    with b.conn() as conn:
        task = _kb().get_task(conn, b.tasks[key])
        return task.status, task.result or ""


def _make(pkg, board, monkeypatch):
    b = board(PLAN)
    b.conn = lambda: pkg.common.board_conn(b.slug)
    pkg.common.update_team(b.slug, lambda rec: rec.update({"strategy": {"final_review": "T7"}}))
    return b


def test_a_passing_review_settles_every_round_after_it(pkg, board, monkeypatch):
    b = _make(pkg, board, monkeypatch)
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "审阅完成。\n\n结论：通过")
    board.fake.calls.clear()
    b.tick()
    assert board.fake.calls == []  # no runner started for the skipped rounds
    for key in ("T3", "T4", "T6"):
        status, result = _status(b, key)
        assert status == "done" and result.startswith("无需修复：T2 审阅结论为通过")
    for key in ("T5", "T7"):
        status, result = _status(b, key)
        assert status == "done" and result.splitlines()[0] == "结论：通过"
    team = pkg.common.read_team(b.slug)
    assert deploy.final_review_block(b.slug, team) == ""
    assert "T2 已通过" in pkg.teams._team_text({"action": "review_passed_skip", "review": "T2"})


def test_a_passing_re_review_settles_only_the_rounds_left(pkg, board, monkeypatch):
    b = _make(pkg, board, monkeypatch)
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "结论：需要修复")
    _complete(b, "T3", "修好了")
    _complete(b, "T4", "无需修复")
    _complete(b, "T5", "复审完成\n结论：通过")
    b.tick()
    assert _status(b, "T6")[1].startswith("无需修复：T5")
    status, result = _status(b, "T7")
    assert status == "done" and "T5 审阅结论已是通过" in result


def test_a_review_asking_for_fixes_lets_the_fixers_run(pkg, board, monkeypatch):
    b = _make(pkg, board, monkeypatch)
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "结论：需要修复\n1. app.py 少了校验")
    board.fake.calls.clear()
    b.tick()
    assert _status(b, "T3")[0] == "running" and _status(b, "T4")[0] == "running"
    assert _status(b, "T5")[0] == "todo"


def test_a_round_that_already_started_keeps_the_loop(pkg, board, monkeypatch):
    b = _make(pkg, board, monkeypatch)
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "结论：通过")
    with b.conn() as conn:  # a fixer claimed by another dispatcher before the skip looked
        conn.execute("UPDATE tasks SET status = 'running', claim_lock = 'elsewhere' WHERE id = ?", (b.tasks["T3"],))
        conn.commit()
    assert review_skip.tick_board(b.slug, pkg.common.read_team(b.slug)) == []
    assert _status(b, "T4")[0] == "ready" and _status(b, "T5")[0] == "todo"


def test_other_teams_are_left_alone(pkg, board, monkeypatch):
    b = _make(pkg, board, monkeypatch)
    _complete(b, "T1", "后端写好了")
    _complete(b, "T2", "结论：通过")
    team = pkg.common.read_team(b.slug)
    assert review_skip.tick_board(b.slug, {**team, "workflow": "auto"}) == []
    assert review_skip.tick_board(b.slug, {**team, "state": "paused"}) == []
    assert _status(b, "T3")[0] == "ready"
