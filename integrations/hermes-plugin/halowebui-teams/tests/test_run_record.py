"""What an attempt says about the work: which ones count as failed (闯关的「回血」)."""
import json
import sqlite3
from contextlib import contextmanager
from types import SimpleNamespace

import pytest


@pytest.mark.parametrize("outcome,meta,failed", [
    ("completed", {}, False),
    (None, {"runner_phase": "running"}, False),
    ("crashed", {}, True),
    ("timed_out", None, True),
    ("gave_up", {}, True),
    ("blocked", {}, False),  # a question to the user
    ("blocked", {"runner_phase": "question"}, False),
    ("review_requested", {}, False),
    ("rate_limited", {}, False),
    ("reclaimed", {"runner_phase": "stopped"}, False),
    ("blocked", {"runner_phase": "quota_hold", "fail_kind": "quota"}, False),
    ("blocked", {"runner_phase": "failed"}, True),  # codex / claude ended with an error of the task
    ("blocked", {"runner_phase": "failed", "fail_kind": "quota"}, False),
    ("blocked", {"runner_phase": "failed", "fail_kind": "auth"}, False),
    ("crashed", {"fail_kind": "missing"}, False),
    ("blocked", {"runner_phase": "failed", "session_lost": True}, False),
])
def test_which_attempts_failed_at_their_work(pkg, outcome, meta, failed):
    assert pkg.teams.run_failed(outcome, meta) is failed


# --- 战绩 (track_record.py) ------------------------------------------------------------------------------

@pytest.fixture
def boards(pkg, monkeypatch):
    """Boards made of plain rows: {slug: (team record, {task id: (fields, attempts)})}."""
    import halowebui_teams.review_loop as review_loop
    import halowebui_teams.track_record as track_record

    made: dict = {}

    @contextmanager
    def conn_of(slug):
        conn = sqlite3.connect(":memory:")
        conn.execute("CREATE TABLE task_runs (id INTEGER PRIMARY KEY, task_id, outcome, started_at, ended_at, metadata)")
        for tid, (_task, runs) in made[slug][1].items():
            for outcome, seconds, meta in runs:
                conn.execute("INSERT INTO task_runs (task_id, outcome, started_at, ended_at, metadata) VALUES (?,?,?,?,?)",
                             (tid, outcome, 1000, 1000 + seconds, json.dumps(meta) if meta else None))
        yield _Conn(conn, slug)
        conn.close()

    class _Conn:
        def __init__(self, conn, slug):
            self.conn, self.slug = conn, slug

        def execute(self, *a):
            return self.conn.execute(*a)

    fake = SimpleNamespace(
        list_tasks=lambda conn, include_archived=True: [
            SimpleNamespace(**{"id": tid, "status": "done", "assignee": "codex", "result": "", "title": tid, "completed_at": 2000, **task})
            for tid, (task, _runs) in made[conn.slug][1].items()],
        list_runs=lambda conn, tid: [])
    for module in (track_record, review_loop):
        monkeypatch.setattr(module, "kb", lambda: fake)
    monkeypatch.setattr(track_record, "board_conn", conn_of)
    monkeypatch.setattr(track_record, "team_boards", lambda: sorted(made))
    monkeypatch.setattr(track_record, "read_team", lambda slug: made[slug][0])
    monkeypatch.setitem(track_record._cache, "rows", None)

    def add(slug, steps, *, owner="u1", members=(), **team):
        """steps: [(step, task fields, attempts)] in plan order."""
        tasks = {f"{slug}-{i}": {"seq": i, "key": f"T{i}", "member": "m", "executor": "codex", "trail": [],
                                 **({"step": step} if step else {}), **fields.pop("entry", {})}
                 for i, (step, fields, _runs) in enumerate(steps, 1)}
        made[slug] = ({"owner": owner, "team_id": f"team-{slug}", "title": f"目标 {slug}", "members": list(members), "tasks": tasks, **team},
                      {f"{slug}-{i}": (fields, runs) for i, (_step, fields, runs) in enumerate(steps, 1)})

    def of(executor, group, owner="u1"):
        found = track_record.records(owner)["records"]
        return next((r for r in found if r["executor"] == executor and r["group"] == group), None)

    return SimpleNamespace(add=add, of=of, module=track_record)


OK = [("completed", 600, {})]


def test_first_pass_is_the_first_review_after_the_step(boards):
    boards.add("a", [("dev", {}, OK), ("review", {"assignee": "reclaude", "result": "结论：通过"}, OK)])
    boards.add("b", [("dev", {}, [("completed", 1800, {})]), ("review", {"assignee": "reclaude", "result": "结论：需要修复\n1. 少了测试"}, OK),
                     ("fix", {}, OK), ("review", {"assignee": "reclaude", "result": "结论：通过"}, OK)])
    boards.add("c", [("dev", {}, OK)])  # nobody reviewed it
    dev = boards.of("codex", "step:dev")
    assert (dev["runs"], dev["judged"], dev["first_pass"], dev["median"]) == (3, 2, 1, 600)
    assert {i["team_id"]: i["passed"] for i in dev["items"]} == {"team-a": True, "team-b": False, "team-c": None}
    assert boards.of("codex", "step:fix")["first_pass"] == 1
    assert boards.of("reclaude", "step:review")["judged"] == 0


def test_a_review_with_items_for_one_side_lets_the_other_through(boards):
    boards.add("a", [("dev", {}, OK), ("frontend", {"assignee": "agy"}, OK),
                     ("review", {"assignee": "reclaude", "result": "结论：需要修复\n- 【前端】按钮点不到"}, OK),
                     ("fix", {"result": "无需修复：T3 的必修问题里没有后端条目，这一步没有启动执行器，自动跳过。"}, [("completed", 0, {})])])
    assert boards.of("codex", "step:dev")["first_pass"] == 1
    assert boards.of("agy", "step:frontend")["first_pass"] == 0
    assert boards.of("codex", "step:fix") is None  # settled without a runner


def test_questions_and_quota_are_not_failures_and_a_hand_over_stays_with_who_failed(boards):
    boards.add("a", [(None, {}, [("blocked", 60, {"runner_phase": "question"}), ("blocked", 5, {"runner_phase": "failed", "fail_kind": "quota"}),
                                 *OK])], members=[{"name": "m", "kind": "code"}])
    boards.add("b", [(None, {"entry": {"trail": [{"from": "offiagy", "to": "codex"}]}},
                     [("blocked", 30, {"runner_phase": "failed", "runner": "offiagy"}), *OK])], members=[{"name": "m", "kind": "code"}])
    code = boards.of("codex", "kind:code")
    assert (code["runs"], code["clean"], code["judged"]) == (2, 2, 0)
    other = boards.of("offiagy", "kind:code")
    assert (other["runs"], other["clean"], other["median"]) == (1, 0, None) and other["items"][0]["done"] is False


def test_only_the_owners_boards_and_what_is_over(boards):
    members = [{"name": "m", "kind": "code"}]
    boards.add("a", [(None, {}, OK)], members=members, owner="someone")
    boards.add("b", [(None, {"status": "running"}, [("crashed", 60, {}), (None, 0, {})])], members=members)
    boards.add("c", [(None, {}, OK)], members=members, effort="quick")
    assert boards.module.records("u1")["records"] == [] == boards.module.records(None)["records"]
    assert boards.of("codex", "kind:code", "someone")["runs"] == 1


def test_the_scan_is_kept_for_a_while_and_a_broken_board_hides_nothing(boards, monkeypatch):
    members = [{"name": "m", "kind": "code"}]
    for i in range(25):
        boards.add(f"t{i:02}", [(None, {"completed_at": i + 1}, OK)], members=members)
    boards.add("zz", [(None, {}, OK)], members=members)
    real = boards.module.board_conn
    monkeypatch.setattr(boards.module, "board_conn", lambda slug: (_ for _ in ()).throw(OSError()) if slug == "zz" else real(slug))
    code = boards.of("codex", "kind:code")
    assert code["runs"] == boards.module.RECENT and code["items"][0]["team_id"] == "team-t24"
    monkeypatch.setattr(boards.module, "team_boards", lambda: 1 / 0)
    assert boards.of("codex", "kind:code")["runs"] == boards.module.RECENT
