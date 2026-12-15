"""Backend and frontend of a /work team side by side (lanes.py): the plan's 「前后端并行：是」 line, or a
review with must-fix items for both sides, gives the second side a worktree of its own; a clean merge
starts no runner, a conflict starts the merging member, and everything else keeps the old order."""

import copy
import os
import subprocess
import threading
from pathlib import Path

import pytest

import halowebui_teams.bridge as bridge
import halowebui_teams.deploy as deploy
import halowebui_teams.lanes as lanes
import halowebui_teams.projects as projects
import halowebui_teams.work_strategy as ws
from test_deploy import repo  # noqa: F401 — the repo fixture
from test_reclaude import _kb
from test_work_dispatch import board  # noqa: F401 — the board fixture


def _git(cwd, *args):
    return subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, check=True).stdout.strip()


def _member(name, runner):
    return {"name": name, "role": name, "executor": runner, "executor_source": "user"}


def _task(key, member, step, deps):
    return {"key": key, "title": f"{step} {key}", "description": "做", "member": member, "depends_on": deps, "step": step}


PLAN = {
    "title": "并行", "workflow": "work", "repo_change": True,
    "members": [_member("planner", "agy"), _member("developer", "codex"), _member("frontend-dev", "offiagy"),
                _member("reviewer", "officlaude")],
    "tasks": [
        _task("T1", "planner", "plan", []),
        _task("T2", "developer", "dev", ["T1"]),
        _task("T3", "frontend-dev", "frontend", ["T2"]),
        _task("T4", "reviewer", "review", ["T3"]),
        _task("T5", "developer", "fix", ["T4"]),
        _task("T6", "frontend-dev", "fix_frontend", ["T5"]),
        _task("T7", "reviewer", "review", ["T5", "T6"]),
    ],
}


@pytest.fixture
def team(pkg, board, repo):  # noqa: F811
    slugs = []

    def make(plan=PLAN):
        plan = {**copy.deepcopy(plan), "project": {"path": str(repo)}}
        b = board(plan)
        slugs.append(b.slug)
        b.fake, b.repo = board.fake, repo
        b.team = lambda: pkg.common.read_team(b.slug)
        b.ws = b.team()["workspace"]
        b.entry = lambda key: next(e for e in b.team()["tasks"].values() if e["key"] == key)
        b.lane = lambda key="T3": lanes.lanes_of(b.team()).get(b.team()["keys"][key]) or {}

        def task(key):
            with pkg.common.board_conn(b.slug) as conn:
                return _kb().get_task(conn, b.team()["keys"][key])

        def finish(key, text="做完了", before=None):
            """The member's run ends well; *before* writes its files in the directory it was started in."""
            with pkg.common.board_conn(b.slug) as conn:
                row = task(key)
                assert row.status == "running", (key, row.status)
                run_id = pkg.reclaude._run_meta(conn, row.current_run_id)["runner_run_id"]
            if before:
                before(Path(cwd(key)))
            root = str(pkg.reclaude.RUNNERS[row.assignee].runs_root)
            b.fake.write(run_id, status="success", _root=root)
            b.fake.result(run_id, text, _root=root)

        def argv(key):
            with pkg.common.board_conn(b.slug) as conn:
                run_id = pkg.reclaude._run_meta(conn, task(key).current_run_id)["runner_run_id"]
            return next(a for a in b.fake.calls if run_id in a)

        def cwd(key):
            args = argv(key)
            return args[args.index("--cwd") + 1]

        def brief(key):
            args = argv(key)
            return Path(args[args.index("--task-file") + 1]).read_text(encoding="utf-8")

        def step():
            b.tick()
            bridge._check_project(b.slug)

        def events(action):
            with pkg.common.board_conn(b.slug) as conn:
                rows = conn.execute("SELECT payload FROM task_events WHERE task_id = '_team' ORDER BY id").fetchall()
            import json

            return [p for p in (json.loads(r[0]) for r in rows) if p.get("action") == action]

        b.task, b.finish, b.cwd, b.brief, b.step, b.events = task, finish, cwd, brief, step, events
        b.status = lambda *keys: [task(k).status for k in keys]
        return b

    yield make
    for slug in slugs:  # a member left running would take the slot of its runner in other tests
        with pkg.common.board_conn(slug) as conn:
            conn.execute("UPDATE tasks SET status = 'archived' WHERE status IN ('running', 'ready')")
            conn.commit()


def _plan_file(mark):
    def write(root):
        (root / ".halo").mkdir(exist_ok=True)
        (root / ".halo" / "plan.md").write_text(f"# 规划\n接口：GET /x\n\n{mark}\n", encoding="utf-8")
    return write


def _write(**files):
    def write(root):
        for name, text in files.items():
            path = root / name.replace("__", "/").replace("_md", ".md").replace("_py", ".py").replace("_ts", ".ts")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
    return write


def _planned(team, mark="前后端并行：是", plan=PLAN):
    b = team(plan)
    b.tick()
    b.finish("T1", before=_plan_file(mark))
    b.tick()
    return b


def test_the_line_in_the_plan():
    for text, expected in (
        ("前后端并行：是", ("是", "")), ("**前后端并行：是**。", ("是", "")), ("- `前后端并行: 否（只改后端）`", ("否", "只改后端")),
        ("前后端并行：否\n改了\n前后端并行：是", ("是", "")), ("前后端并行：是否需要待定", ("", "")), ("没写", ("", "")),
        ("这里提到 前后端并行：是", ("", "")),
    ):
        assert lanes.plan_mark(text) == expected, text


def test_side_by_side_development_merges_without_a_runner(pkg, team):
    b = _planned(team)
    assert b.status("T2", "T3", "T4") == ["running", "running", "todo"]
    side = b.cwd("T3")
    assert b.cwd("T2") == b.ws and side == f"{b.ws}--t3" == b.task("T3").workspace_path
    assert _git(side, "rev-parse", "--abbrev-ref", "HEAD") == b.team()["project"]["branch"] + "--t3"
    assert (Path(side) / ".halo" / "plan.md").read_text(encoding="utf-8").startswith("# 规划")  # handed over by copy
    brief = b.brief("T3")
    assert side in brief and b.ws + "\n" not in brief and f"工作目录：{b.ws}——" not in brief and "以这里为准" in brief
    assert "同时开发" in b.brief("T2")
    merge = b.entry("T8")
    assert merge["step"] == "merge" and merge["depends_on"] == ["T2", "T3"] and merge["member"] == "developer"
    assert [e["key"] for _, e in lanes._entries(b.team())] == ["T1", "T2", "T3", "T8", "T4", "T5", "T6", "T7"]
    assert b.entry("T4")["depends_on"] == ["T3", "T8"] and b.entry("T3")["depends_on"] == ["T1"]
    assert b.team()["max_parallel"] == 2

    # the frontend is done first: committed on its own branch, the backend's half-done file is not touched
    _write(app_py="print('half')\n")(Path(b.ws))
    b.finish("T3", "前端好了", before=_write(web__a_ts="export {}\n", **{".halo__frontend-receipt_md": "前端回执"}))
    b.step()
    assert b.status("T2", "T3", "T8", "T4") == ["running", "done", "todo", "todo"]
    assert _git(b.ws, "status", "--porcelain", "app.py").startswith("M")
    assert _git(side, "log", "-1", "--format=%s").startswith("[T3 · frontend-dev]")

    calls = len(b.fake.calls)
    b.finish("T2", "后端好了", before=_write(app_py="print('v2')\n"))
    b.tick()
    assert b.status("T2", "T8", "T4") == ["done", "done", "running"]
    assert [a[0].rsplit("/", 1)[-1] for a in b.fake.calls[calls:]] == ["officlaude-run.sh"]  # only the review started
    assert b.cwd("T4") == b.ws and "同时做的" in b.brief("T4") and "接口契约" in b.brief("T4")
    assert (Path(b.ws) / "web" / "a.ts").exists() and (Path(b.ws) / "app.py").read_text() == "print('v2')\n"
    assert (Path(b.ws) / ".halo" / "frontend-receipt.md").read_text(encoding="utf-8") == "前端回执"
    by_subject = {c["subject"]: c for c in projects.changes(b.team())["commits"]}
    assert {c["task_key"] for c in by_subject.values()} == {"T2", "T3", "T8"}
    assert b.events("parallel_merged")[0]["files"] == 1

    bridge._check_project(b.slug)
    assert b.lane()["status"] == "cleaned" and not os.path.exists(side)
    assert "--t3" not in _git(b.repo, "branch", "--list")
    for action in ("parallel_started", "parallel_merged"):
        assert "T3" in pkg.teams._team_text(b.events(action)[0])


@pytest.mark.parametrize("mark,reason", [("前后端并行：否（只改后端）", "只改后端"), ("没有写判断", None)])
def test_without_a_yes_the_old_order_stays(team, mark, reason):
    b = _planned(team, mark)
    assert b.status("T2", "T3") == ["running", "todo"] and "T8" not in b.team()["keys"]
    assert [e.get("reason") for e in b.events("parallel_declined")] == ([reason] if reason else [])
    b.finish("T2", before=_write(app_py="print('v2')\n"))
    b.step()
    assert b.status("T3") == ["running"] and b.cwd("T3") == b.ws


def test_one_runner_for_both_sides_or_one_slot_stays_in_order(pkg, team, monkeypatch):
    plan = copy.deepcopy(PLAN)
    plan["members"][2]["executor"] = "codex"
    monkeypatch.setattr(pkg.reclaude, "MAX_CONCURRENT", 1)
    b = _planned(team, plan=plan)
    assert b.status("T2", "T3") == ["running", "todo"] and "执行器" in b.events("parallel_declined")[0]["reason"]
    monkeypatch.setattr(pkg.reclaude, "_host_cap", lambda: 1)
    monkeypatch.setattr(pkg.reclaude.capacity, "inventory", lambda: ({}, 0, 0))  # other tests' boards
    b = _planned(team)
    assert b.status("T3") == ["todo"] and "一个成员" in b.events("parallel_declined")[0]["reason"]


def _both_write_app(team):
    b = _planned(team)
    b.finish("T3", before=_write(app_py="print('front')\n"))
    b.finish("T2", before=_write(app_py="print('back')\n"))
    b.tick()
    return b


def test_a_conflict_starts_the_merging_member_and_the_review_waits_for_it(pkg, team):
    b = _both_write_app(team)
    assert b.status("T8", "T4") == ["running", "todo"] and b.cwd("T8") == b.ws
    assert "app.py" in b.brief("T8") and "git merge --no-ff" in b.brief("T8") and f"{b.ws}--t3" in b.brief("T8")
    assert _git(b.ws, "status", "--porcelain", "app.py") == "" and (Path(b.ws) / "app.py").read_text() == "print('back')\n"
    assert b.events("parallel_conflict")[0]["conflicts"] == ["app.py"]
    assert "app.py" in pkg.teams._team_text(b.events("parallel_conflict")[0])

    def resolve(root):
        subprocess.run(["git", "-C", str(root), "merge", "--no-ff", b.lane()["branch"]], capture_output=True)
        (root / "app.py").write_text("print('both')\n")
        _git(root, "add", "app.py")  # resolved, the commit is left to the board

    b.finish("T8", "合好了", before=resolve)
    b.step()
    assert b.status("T8", "T4") == ["done", "running"] and b.lane()["status"] == "cleaned"
    assert (Path(b.ws) / "app.py").read_text() == "print('both')\n"
    assert _git(b.ws, "log", "--merges", "--format=%s").startswith("[T8 · developer]")


def test_a_merge_that_is_not_done_fails_instead_of_losing_the_frontend(team):
    b = _both_write_app(team)
    b.finish("T8", "我觉得合好了")  # nothing was merged
    b.tick()
    assert b.status("T8", "T4") == ["blocked", "todo"] and b.lane()["status"] == "active"
    with pytest.raises(projects.ProjectError) as err:  # nor can the half be shipped by hand
        projects.merge(b.slug, b.team())
    assert "app.py" in err.value.message and "--t3" in err.value.message
    assert _git(b.ws, "status", "--porcelain", "app.py") == ""


def test_a_merge_left_with_conflicts_is_not_committed(team):
    b = _both_write_app(team)
    b.finish("T8", "差不多了", before=lambda root: subprocess.run(
        ["git", "-C", str(root), "merge", "--no-ff", b.lane()["branch"]], capture_output=True))
    b.tick()
    assert b.status("T8") == ["blocked"]
    assert "<<<<<<<" not in _git(b.ws, "show", "HEAD:app.py")


def test_the_frontend_takes_the_teams_worktree_when_the_backend_was_faster(pkg, team, monkeypatch):
    monkeypatch.setattr(pkg.reclaude, "_host_cap", lambda: 2)
    monkeypatch.setattr(pkg.reclaude.capacity, "inventory", lambda: ({}, 1 if not full else 2, 0))
    full = []
    b = team()
    b.tick()
    b.finish("T1", before=_plan_file("前后端并行：是"))
    launch = pkg.reclaude.launch

    def one(*args, **kwargs):  # another team takes the second slot as soon as the backend starts
        full.append(1)
        return launch(*args, **kwargs)

    monkeypatch.setattr(pkg.reclaude, "launch", one)
    b.tick()
    assert b.status("T2", "T3") == ["running", "ready"] and b.lane()["status"] == "open"
    b.finish("T2", before=_write(app_py="print('v2')\n"))
    full.clear()
    b.step()
    assert b.status("T3") == ["running"] and b.cwd("T3") == b.ws and b.lane()["status"] == "skipped"
    b.finish("T3", before=_write(web__a_ts="x\n"))
    full.clear()
    b.tick()
    assert b.status("T8", "T4") == ["done", "running"] and b.task("T8").result.startswith("无需合并")


def test_no_worktree_means_the_old_order(team, monkeypatch):
    def broken(*_a):
        raise projects.ProjectError(409, "磁盘满了")

    monkeypatch.setattr(lanes, "_create", broken)
    b = _planned(team)
    assert b.status("T2", "T3") == ["running", "todo"] and b.lane()["status"] == "skipped"
    b.finish("T2", before=_write(app_py="print('v2')\n"))
    b.step()
    assert b.status("T3") == ["running"] and b.cwd("T3") == b.ws
    b.finish("T3")
    b.tick()
    assert b.status("T8", "T4") == ["done", "running"]


def test_a_frontend_that_falls_back_to_hermes_starts_in_its_own_worktree(team, availability):
    plan = copy.deepcopy(PLAN)
    plan["members"][2].update(executor_source="auto", fallback_chain=["offiagy", "hermes"])
    b = team(plan)
    b.tick()
    b.finish("T1", before=_plan_file("前后端并行：是"))
    availability.down["offiagy"] = "维护中"
    b.tick()
    row = b.task("T3")
    assert row.assignee == "default" and row.status == "ready" and row.workspace_path == f"{b.ws}--t3"
    assert os.path.isfile(os.path.join(row.workspace_path, ".git"))


def test_both_fixers_run_when_the_review_has_items_for_both(pkg, team):
    b = _planned(team, "前后端并行：否")
    for key, name in (("T2", "app_py"), ("T3", "web__a_ts")):
        b.finish(key, before=_write(**{name: "v2\n"}))
        b.step()
    b.finish("T4", "1. 【后端】app.py 少校验\n2. 【前端】a.ts 没处理空值\n\n结论：需要修复")
    b.tick()
    assert b.status("T5", "T6", "T7") == ["running", "running", "todo"]
    side = b.cwd("T6")
    assert side == f"{b.ws}--t6" and (Path(side) / "web" / "a.ts").read_text() == "v2\n"  # starts from the finished work
    assert "只修标【前端】" in b.brief("T6")
    b.finish("T6", before=_write(web__a_ts="v3\n"))
    b.finish("T5", before=_write(app_py="v3\n"))
    b.step()
    assert b.status("T8", "T7") == ["done", "running"] and (Path(b.ws) / "web" / "a.ts").read_text() == "v3\n"
    # another failing review: the next round is planned, and runs side by side again — with the model
    # its step is set to, although the round was added in this very tick
    pkg.common.update_team(b.slug, lambda rec: next(
        m for m in rec["members"] if m["name"] == "developer").update(runner_settings={"codex": {"model": "gpt-6.2-astra"}}))
    b.finish("T7", "1. 【后端】a\n2. 【前端】b\n\n结论：需要修复")
    b.step()
    assert b.entry("T9")["step"] == "fix" and b.entry("T10")["step"] == "fix_frontend"
    assert b.status("T9", "T10", "T11") == ["running", "running", "todo"] and b.cwd("T10") == f"{b.ws}--t10"
    codex = [a for a in b.fake.calls if a[0].endswith("codex-run.sh")][-1]
    assert codex[codex.index("--model") + 1] == "gpt-6.2-astra"
    assert b.entry("T12")["step"] == "merge" and b.team()["tasks"] and b.entry("T11")["depends_on"] == ["T9", "T10", "T12"]
    b.finish("T10")
    b.finish("T9")
    b.step()
    b.finish("T11", "结论：通过")
    b.step()
    assert set(b.status(*b.team()["keys"])) == {"done"}
    assert not [p for p in Path(b.ws).parent.iterdir() if p.name.startswith(Path(b.ws).name + "--")]


def test_one_sided_findings_start_one_fixer(team):
    b = _planned(team, "前后端并行：否")
    b.finish("T2")
    b.step()
    b.finish("T3")
    b.step()
    b.finish("T4", "1. 【后端】a\n\n结论：需要修复")
    b.tick()
    assert b.status("T5", "T6") == ["running", "todo"]
    calls = len(b.fake.calls)
    b.finish("T5")
    b.step()
    assert b.status("T6", "T7") == ["done", "running"] and len(b.fake.calls) == calls + 1  # T6 needed no runner
    assert "T8" not in b.team()["keys"]


DEEP = {
    **PLAN,
    "members": [*PLAN["members"], _member("designer", "cchclaude")],
    "tasks": [
        _task("T1", "planner", "plan_merge", []),
        _task("T2", "designer", "design", ["T1"]),
        _task("T3", "planner", "copy_review", ["T2"]),
        _task("T4", "designer", "design_final", ["T3"]),
        _task("T5", "developer", "dev", ["T4"]),
        _task("T6", "frontend-dev", "frontend", ["T5"]),
        _task("T7", "reviewer", "review", ["T6"]),
    ],
}


def test_the_backend_starts_with_the_design(team):
    b = _planned(team, plan=DEEP)
    assert b.status("T2", "T5", "T6") == ["running", "running", "todo"] and b.cwd("T2") == b.cwd("T5") == b.ws
    assert "不用等它" in b.brief("T5") and b.entry("T6")["depends_on"] == ["T4"]
    _write(app_py="print('half')\n")(Path(b.ws))
    b.finish("T2", before=_write(**{".halo__design_md": "设计"}))
    b.step()
    assert _git(b.ws, "status", "--porcelain", "app.py").startswith("M")  # not committed as the designer's
    assert b.team()["tasks"] and b.team()["keys"]["T2"] in b.team()["committed"]
    b.finish("T3")
    b.step()
    assert "已经按" in b.brief("T4")
    b.finish("T4", before=_write(**{".halo__design-final_md": "定稿"}))
    b.step()
    side = b.cwd("T6")
    assert side == f"{b.ws}--t6" and (Path(side) / ".halo" / "design-final.md").read_text(encoding="utf-8") == "定稿"
    assert not (Path(side) / "app.py").read_text().startswith("print('half')")
    b.finish("T5", before=_write(app_py="print('v2')\n"))
    b.step()
    b.finish("T6", before=_write(web__a_ts="x\n"))
    b.step()
    assert b.status("T8", "T7") == ["done", "running"] and b.lane("T6")["status"] == "cleaned"


def test_a_hermes_frontend_never_starts_beside_the_backend(team):
    for plan in (PLAN, DEEP):
        plan = copy.deepcopy(plan)
        next(m for m in plan["members"] if m["name"] == "frontend-dev")["executor"] = "hermes"
        b = _planned(team, plan=plan)
        assert not [e for e in b.team()["tasks"].values() if e["step"] == "merge"]


def test_a_lane_written_to_after_its_merge_is_kept_and_holds_nothing_up(pkg, team):
    b = _planned(team)
    side = Path(b.cwd("T3"))
    b.finish("T3", before=_write(web__a_ts="x\n"))
    b.finish("T2")
    b.tick()
    _write(web__late_ts="y\n")(side)
    bridge._check_project(b.slug)
    assert b.lane()["status"] == "kept" and (side / "web" / "late.ts").exists()


def test_discarding_the_team_removes_its_lanes(team):
    b = _planned(team)
    side = b.cwd("T3")
    _write(web__a_ts="x\n")(Path(side))
    with pytest.raises(projects.ProjectError) as err:
        projects.merge(b.slug, b.team())
    assert "T3 还在独立工作区" in err.value.message
    projects.discard(b.slug, b.team())
    assert not os.path.exists(side) and _git(b.repo, "branch", "--list", "halo/*") == ""
    assert b.lane()["status"] == "discarded"


def test_a_cancelled_merge_still_brings_the_lane_in(pkg, team):
    b = _planned(team)
    with pkg.common.board_conn(b.slug) as conn:
        _kb().archive_task(conn, b.team()["keys"]["T8"])
    b.finish("T3", before=_write(web__a_ts="x\n"))
    b.finish("T2")
    b.tick()
    assert (Path(b.ws) / "web" / "a.ts").exists() and b.lane()["status"] == "merged"


def test_commits_and_merges_take_turns():
    entered = []

    def other():
        with lanes.git_lock("halo-x"):
            entered.append(1)

    with lanes.git_lock("halo-x"), lanes.git_lock("halo-x"):  # the merge commits first, in the same thread
        thread = threading.Thread(target=other)
        thread.start()
        thread.join(0.1)
        assert entered == []
    thread.join(2)
    assert entered == [1]


def test_the_planner_is_asked_only_when_there_is_a_pair():
    strategy = ws.defaults() if hasattr(ws, "defaults") else None
    strategy = strategy or ws.load()
    for preset, backend_only, asked in (("", False, True), ("", True, False), ("fast", False, None), ("deep", False, True)):
        built = ws.build(strategy, preset, backend_only=backend_only)
        steps = {t["step"] for t in built["tasks"]}
        texts = "".join(t["description"] for t in built["tasks"])
        assert (lanes.PARALLEL_RULE in texts) == ({"dev", "frontend"} <= steps)
        if asked is not None:
            assert (lanes.PARALLEL_RULE in texts) == asked


def test_a_review_passed_before_anything_shipped_is_still_the_gate(team):
    b = _planned(team, "前后端并行：是")
    b.finish("T3", before=_write(web__a_ts="x\n"))
    b.finish("T2", before=_write(app_py="print('v2')\n"))
    b.step()
    b.finish("T4", "结论：通过")
    b.step()
    assert set(b.status(*b.team()["keys"])) == {"done"}
    rec = {**b.team(), "strategy": {"final_review": "T7"}}
    assert deploy.final_review_block(b.slug, rec) == ""
