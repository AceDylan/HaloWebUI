"""A real SQLite board subset, JSON-shaped team receipts; no gateway, process or provider."""
import copy
import json
import os
import sqlite3
import sys
from contextlib import closing, nullcontext
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from halowebui_teams import fallback, reclaude, teams


@pytest.fixture
def board(monkeypatch):
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.executescript("""
        CREATE TABLE tasks(id TEXT PRIMARY KEY, status TEXT, assignee TEXT, claim_lock TEXT, current_run_id INTEGER,
                           max_runtime_seconds INTEGER, block_kind TEXT, block_recurrences INTEGER, priority, created_at);
        INSERT INTO tasks VALUES('t', 'blocked', 'codex', NULL, NULL, 10, 'outage', 1, 0, 0);
    """)
    data = {"state": "running", "workflow": "work", "tasks": {"t": {"chosen": "codex", "executor": "codex",
            "chosen_by": "auto", "chain": ["codex", "hermes"]}}}
    read = lambda _: copy.deepcopy(data)

    def save(_, fn):
        fn(data)
        return copy.deepcopy(data)

    def task(conn, tid):
        return SimpleNamespace(**dict(conn.execute("SELECT * FROM tasks WHERE id=?", (tid,)).fetchone()))

    def assign(conn, tid, assignee):
        return conn.execute("UPDATE tasks SET assignee=? WHERE id=?", (assignee, tid)).rowcount == 1

    def unblock(conn, tid):
        return conn.execute("UPDATE tasks SET status='ready' WHERE id=? AND status='blocked'", (tid,)).rowcount == 1

    api = SimpleNamespace(get_task=task, assign_task=Mock(side_effect=assign), unblock_task=Mock(side_effect=unblock),
                          latest_run=Mock(return_value=SimpleNamespace(id=9)))
    events = Mock()
    monkeypatch.setattr(fallback, "read_team", read)
    monkeypatch.setattr(fallback, "update_team", save)
    monkeypatch.setattr(fallback, "append_event", events)
    monkeypatch.setattr(fallback, "kb", lambda: api)
    monkeypatch.setattr(fallback, "kbc", lambda: SimpleNamespace(write_txn=lambda *_a, **_kw: db))
    monkeypatch.setattr(fallback, "board_conn", lambda _: nullcontext(db))
    monkeypatch.setattr(fallback.runners, "select_after", lambda *_a, **_kw: {"executor": "hermes", "skipped": []})
    yield SimpleNamespace(db=db, entry=data["tasks"]["t"], data=data, api=api, events=events, assign=assign, unblock=unblock)
    db.close()


def switch(b):
    return fallback.reroute("board", b.db, "t", "codex", "unavailable", phase="launch")


@pytest.mark.parametrize("failure", ["raised", "false", "lost-ack", "unblock-noop", "unblock-raised"])
def test_unconfirmed_handoff_replays_once(board, failure):
    b = board
    if failure == "lost-ack":
        def lost(*args):
            b.assign(*args)
            raise TimeoutError
        b.api.assign_task.side_effect = lost
    elif failure == "false":
        b.api.assign_task.side_effect = lambda *_: False
    elif failure == "raised":
        b.api.assign_task.side_effect = OSError
    else:
        b.api.unblock_task.side_effect = OSError if failure == "unblock-raised" else lambda *_: False
    assert switch(b) is None
    assert b.entry["executor"] == "codex" and not b.entry.get("trail") and b.entry.get("pending_fallback")
    b.events.assert_not_called()
    b.api.assign_task.side_effect = b.assign
    b.api.unblock_task.side_effect = b.unblock
    snapshot = copy.deepcopy(b.data)
    assert not fallback.reconcile_pending("board", snapshot)
    assert b.api.get_task(b.db, "t").status == "ready" and b.api.get_task(b.db, "t").assignee == "default"
    assert b.entry["executor"] == "hermes" and len(b.entry["trail"]) == 1 and "pending_fallback" not in b.entry
    assert b.api.assign_task.call_count == (2 if failure in ("raised", "false") else 1)
    fallback.reconcile_pending("board", snapshot)
    b.events.assert_called_once()


@pytest.mark.parametrize("replaced", ["claimed", "new-attempt", "foreign", "terminal"])
def test_pending_does_not_reassign_another_attempt(board, replaced):
    b = board
    b.api.assign_task.side_effect = OSError
    assert switch(b) is None
    b.api.assign_task.reset_mock()
    if replaced == "new-attempt":
        b.api.latest_run.return_value = SimpleNamespace(id=10)
    else:
        field, value = {"claimed": ("claim_lock", "elsewhere"), "foreign": ("assignee", "other"),
                        "terminal": ("status", "done")}[replaced]
        b.db.execute(f"UPDATE tasks SET {field}=?", (value,))
    assert fallback.reconcile_pending("board", b.data) == {"t"}
    b.api.assign_task.assert_not_called()
    b.api.unblock_task.assert_not_called()
    b.events.assert_not_called()


def test_retry_with_failed_manual_switch_cannot_start_wrong_runner(board, monkeypatch):
    b = board
    b.api.assign_task.side_effect = lambda *_: False
    monkeypatch.setattr(teams, "_require_team", lambda *_: ("board", b.data))
    monkeypatch.setattr(teams, "kb", lambda: b.api)
    monkeypatch.setattr(teams, "board_conn", lambda _: nullcontext(b.db))
    monkeypatch.setattr(teams, "append_event", b.events)
    monkeypatch.setattr(teams, "nudge_dispatch", Mock())
    with pytest.raises(teams.TeamError, match="未确认"):
        teams.retry("board", "t", owner="owner", actor="owner", executor="hermes")
    b.api.unblock_task.assert_not_called()
    teams.nudge_dispatch.assert_not_called()
    assert b.entry["chosen"] == "codex" and b.entry["chosen_by"] == "auto"
    b.api.assign_task.side_effect = b.assign
    assert teams.retry("board", "t", owner="owner", actor="owner", executor="hermes")["retried"]
    assert b.entry["chosen"] == b.entry["executor"] == "hermes" and b.entry["chosen_by"] == "user"
    assert b.api.unblock_task.call_count == 1


@pytest.mark.parametrize("observed,state,auto,ack,result", [
    ("a", "stopped", None, None, True), ("a", "error", "scheduled", None, False),
    ("b", "stopped", None, None, False), ("a", "success", None, None, False),
    ("a", "stopped", None, "not acknowledged", False),
])
def test_waiting_resume_must_be_confirmed_stopped(monkeypatch, tmp_path, observed, state, auto, ack, result):
    gateway = ModuleType("gateway.runner_dispatch")
    gateway.stop_run = AsyncMock(return_value=ack)
    monkeypatch.setitem(sys.modules, "gateway.runner_dispatch", gateway)
    monkeypatch.setattr(reclaude, "_effective_run", Mock(side_effect=[
        ("a", {"status": "error", "auto_resume": "scheduled"}), (observed, {"status": state, "auto_resume": auto})]))
    rn = SimpleNamespace(name="codex", runs_root=tmp_path)
    assert reclaude._stop_runner_run(rn, "a") is result


def test_unsure_handoff_holds_ready_task_at_dispatch(board, monkeypatch):
    from halowebui_teams import review_loop

    b = board
    b.db.execute("UPDATE tasks SET status='ready'")
    b.api.assign_task.side_effect = lambda *_: False
    assert switch(b) is None
    monkeypatch.setattr(reclaude, "board_conn", lambda _: nullcontext(b.db))
    monkeypatch.setattr(reclaude, "read_team", lambda _: b.data)
    monkeypatch.setattr(reclaude, "launch", Mock())
    monkeypatch.setattr(review_loop, "tick_board", lambda *_: None)
    monkeypatch.setattr(fallback, "reroute_native_work", lambda *_: None)
    reclaude._tick_board("board", b.data)
    reclaude.launch.assert_not_called()


def test_claimed_destination_never_restarted_on_recovery(board):
    b = board
    b.api.assign_task.side_effect = OSError
    assert switch(b) is None
    b.db.execute("UPDATE tasks SET assignee='default', claim_lock='native', status='running'")
    b.api.latest_run.return_value = SimpleNamespace(id=10)
    b.api.assign_task.reset_mock()
    assert not fallback.reconcile_pending("board", b.data)
    b.api.assign_task.assert_not_called()
    b.api.unblock_task.assert_not_called()
    assert b.entry["executor"] == "hermes" and len(b.entry["trail"]) == 1


@pytest.fixture
def quota_board(tmp_path, monkeypatch, quota_auto):
    """Fresh board and run-file reads each tick, real stop/follow/reroute; no live runner or Kanban."""
    from halowebui_teams import common, review_loop

    run = "20261209-120000-11111111"
    roots = tmp_path / "runs"
    for name in ("reclaude", "codex"):
        monkeypatch.setitem(reclaude.RUNNERS, name, reclaude.RUNNERS[name]._replace(runs_root=roots / name))

    def meta(status="error", run_id=run, **kwargs):
        path = roots / "reclaude" / run_id / "meta.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"status": status, **kwargs}))
        return path

    def connect():
        conn = sqlite3.connect(tmp_path / "db", isolation_level=None)
        conn.row_factory = sqlite3.Row
        return closing(conn)

    with connect() as c:
        c.executescript("""
            CREATE TABLE tasks(id PRIMARY KEY, status, assignee, claim_lock, current_run_id, priority, created_at,
                               max_runtime_seconds, block_kind, block_recurrences);
            CREATE TABLE task_runs(id INTEGER PRIMARY KEY, task_id, metadata);
            CREATE TABLE task_comments(id, task_id, author, body, created_at);
            CREATE TABLE events(payload);
            INSERT INTO tasks VALUES('t','running','reclaude','halowebui-teams-reclaude',9,1,1,NULL,NULL,0);
        """)
        c.execute("INSERT INTO task_runs VALUES(9, 't', ?)", (json.dumps({"runner_run_id": run,
                                                                        "runner_model_final": True}),))
    (tmp_path / "board.json").write_text(json.dumps({common.META_KEY: {"state": "running", "workflow": "work",
            "tasks": {"t": {"executor": "reclaude", "chosen": "reclaude", "chosen_by": "auto",
                            "chain": ["reclaude", "codex"]}}}}))

    def task(c, tid):
        return SimpleNamespace(**dict(c.execute("SELECT * FROM tasks WHERE id=?", (tid,)).fetchone()))

    def latest(c, tid):
        return SimpleNamespace(id=c.execute("SELECT MAX(id) FROM task_runs WHERE task_id=?", (tid,)).fetchone()[0])

    def block(c, tid, **kw):
        attempt = task(c, tid).current_run_id
        c.execute("UPDATE task_runs SET metadata=NULL WHERE id=?", (attempt,))
        return c.execute("UPDATE tasks SET status='blocked', claim_lock=NULL,current_run_id=NULL WHERE id=?", (tid,))

    def complete(c, tid, **kw):
        c.execute("UPDATE tasks SET status='done', claim_lock=NULL,current_run_id=NULL WHERE id=?", (tid,))

    def event(c, tid, kind, data, run_id=None):
        c.execute("INSERT INTO events VALUES(?)", (json.dumps(data),))

    api = SimpleNamespace(board_metadata_path=lambda _: tmp_path / "board.json", get_task=task, latest_run=latest,
          heartbeat_claim=Mock(), block_task=Mock(side_effect=block), complete_task=Mock(side_effect=complete),
          assign_task=lambda c,t,a: c.execute("UPDATE tasks SET assignee=? WHERE id=?", (a,t)),
          unblock_task=lambda c,t: c.execute("UPDATE tasks SET status='ready' WHERE id=?", (t,)),
          list_runs=lambda c,t: [latest(c,t)], _append_event=event,
          claim_task=lambda c,t,**_kw: t)  # the fake launch() below writes the claimed row
    monkeypatch.setattr(common, "kb", lambda: api)
    for mod in (reclaude, fallback):
        monkeypatch.setattr(mod, "kb", lambda: api)
        monkeypatch.setattr(mod, "board_conn", lambda _: connect())
    for mod in (reclaude, common, fallback):
        monkeypatch.setattr(mod, "kbc", lambda: SimpleNamespace(write_txn=lambda *_a, **_kw: nullcontext()))
    monkeypatch.setattr(review_loop, "tick_board", lambda *_: None)
    monkeypatch.setattr(reclaude, "_host_cap", lambda: None)
    monkeypatch.setattr(reclaude.capacity, "limits", lambda: (2, {}))
    monkeypatch.setattr(reclaude.capacity, "write_probe", lambda *_a, **_kw: True)  # no hermes_cli in CI
    monkeypatch.setattr(reclaude, "_wait_too_long", lambda _: True)
    monkeypatch.setattr(fallback.runners, "mark_down", Mock())
    def launch(rn, slug, c, team, tid, **kw):
        c.execute("INSERT INTO task_runs VALUES(10,'t',?)", (json.dumps({"runner_run_id": "20261209-120000-22222222",
              "launched_at": reclaude.now(), "runner_model_final": True}),))
        c.execute("UPDATE tasks SET status='running',claim_lock=?,current_run_id=10 WHERE id=?",
                  (reclaude.CLAIMER,tid))
    launches = Mock(side_effect=launch)
    monkeypatch.setattr(reclaude, "launch", launches)
    get_team = lambda: common.read_team("board")
    tick = lambda: reclaude.tick_board("board", get_team())
    def get():
        with connect() as c:
            return task(c, "t"), reclaude._run_meta(c,9), [json.loads(r[0]) for r in c.execute("SELECT * FROM events")]
    # First stop acknowledgement does NOT establish that the timer/worker has stopped.
    meta(auto_resume="scheduled", auto_resume_at="later", auto_resume_pid=os.getpid())
    async def acknowledge(payload, stopped_by):
        intent = get_team()["tasks"]["t"]["quota_stop"]
        assert (intent["task_id"], intent["attempt"], intent["runner"], intent["run_id"]) == (
            "t", 9, "reclaude", payload["run_id"])
        meta(status="running", runner_pid=os.getpid())  # in-flight readback
        return None
    gateway = ModuleType("gateway.runner_dispatch")
    gateway.stop_run = AsyncMock(side_effect=acknowledge)
    monkeypatch.setitem(sys.modules, "gateway.runner_dispatch", gateway)
    return SimpleNamespace(tick=tick, get=get, meta=meta, run=run, launches=launches, stop=gateway.stop_run,
                           team=get_team, connect=connect, api=api)


def test_quota_stop_survives_ticks_then_starts_one_backup(quota_board):
    b = quota_board
    b.tick()
    b.tick()
    b.meta(status="stopped", auto_resume_pid=os.getpid())
    b.tick()
    b.meta(status="stopped", runner_pid=os.getpid())
    b.tick()
    b.meta().write_text("{")
    b.tick()
    assert b.get()[0].current_run_id == 9
    b.launches.assert_not_called()
    assert not b.team()["tasks"]["t"].get("trail")
    b.meta(status="stopped")
    b.tick()
    b.tick()
    task, run, events = b.get()
    assert (task.status, task.assignee, task.current_run_id) == ("running", "codex", 10)
    assert (run["runner_phase"], run["fail_kind"]) == ("failed", "quota")
    assert [e["phase"] for e in events if e.get("fail_kind") == "quota"] == ["failed", "fallback"]
    assert len(b.team()["tasks"]["t"]["trail"]) == 1 and "quota_stop" not in b.team()["tasks"]["t"]
    b.launches.assert_called_once()
    b.stop.assert_awaited_once()


@pytest.mark.parametrize("outcome,expected", [("success", "done"), ("question", "running"), ("error", "blocked"),
                                                ("child", "running"), ("new-attempt", "running")])
def test_pending_stop_does_not_override_real_outcome_or_target_other_run(quota_board, outcome, expected):
    b = quota_board
    b.tick()
    if outcome == "child":
        child = b.run + "-a1"
        b.meta(auto_resume="started", auto_resume_run=child)
        b.meta(status="running", run_id=child, runner_pid=os.getpid())
    elif outcome == "new-attempt":
        with b.connect() as c:
            c.execute("UPDATE tasks SET current_run_id=10")
            c.execute("INSERT INTO task_runs VALUES(10,'t',?)", (json.dumps({"runner_run_id": b.run + "-a2",
                                                                            "runner_model_final": True}),))
        b.meta(status="running", run_id=b.run + "-a2", runner_pid=os.getpid())
    else:
        b.meta(status=outcome).with_name("result.md").write_text("QUESTION: clarify?" if outcome == "question" else "result")
    b.tick()
    task, run, events = b.get()
    assert (task.assignee, task.status) == ("reclaude", expected)
    assert not any(e.get("fail_kind") == "quota" for e in events) and "fail_kind" not in run
    assert "quota_stop" not in b.team()["tasks"]["t"]
    if outcome == "success":
        assert b.api.complete_task.call_args.kwargs["result"] == "result"
    b.stop.assert_awaited_once()
    b.launches.assert_not_called()


@pytest.mark.parametrize("crash", ["before-route", "after-route", "without-backup"])
def test_recover_after_closed_quota_attempt(quota_board, monkeypatch, crash):
    b = quota_board
    if crash == "without-backup":
        monkeypatch.setattr(fallback.runners, "select_after", lambda *_a, **_kw: {
            "executor": None, "skipped": [], "chain": ["reclaude", "codex"]})
    b.tick()
    b.meta(status="stopped")
    reroute = fallback.reroute
    def interrupt(*args, **kw):
        if crash != "before-route":
            reroute(*args, **kw)
        raise SystemExit("gateway restart")
    with monkeypatch.context() as m:
        m.setattr(fallback, "reroute", interrupt)
        with pytest.raises(SystemExit):
            b.tick()
    assert b.team()["tasks"]["t"]["quota_stop"]["confirmed"]
    b.tick()
    b.tick()
    task, run, events = b.get()
    assert len(b.team()["tasks"]["t"]["trail"]) == 1 and "quota_stop" not in b.team()["tasks"]["t"]
    assert sum(e.get("phase") == "failed" for e in events) == 1
    assert run["fail_kind"] == "quota"
    if crash == "without-backup":
        assert task.status == "blocked" and task.assignee == "reclaude"
        b.launches.assert_not_called()
    else:
        assert task.status == "running" and task.assignee == "codex"
        b.launches.assert_called_once()
    b.stop.assert_awaited_once()


@pytest.mark.parametrize("live,status", [("a", "running"), ("a-a1", "error"), ("a", "success")])
def test_timer_changed_before_stop_is_not_signalled(monkeypatch, tmp_path, live, status):
    gateway = ModuleType("gateway.runner_dispatch")
    gateway.stop_run = AsyncMock()
    monkeypatch.setitem(sys.modules, "gateway.runner_dispatch", gateway)
    monkeypatch.setattr(reclaude, "_effective_run", lambda *_: (live, {"status": status, "auto_resume": "scheduled"}))
    assert not reclaude._stop_runner_run(SimpleNamespace(name="reclaude", runs_root=tmp_path), "a")
    gateway.stop_run.assert_not_awaited()


def test_unacknowledged_block_keeps_same_quota_receipt_without_a_second_stop(quota_board):
    b = quota_board
    b.tick()
    block = b.api.block_task.side_effect
    b.api.block_task.side_effect = lambda *_a, **_kw: False
    b.meta(status="stopped")
    b.tick()
    assert b.team()["tasks"]["t"]["quota_stop"]["confirmed"] and not b.get()[2]
    b.launches.assert_not_called()
    b.api.block_task.side_effect = block
    b.tick()
    b.launches.assert_called_once()
    b.stop.assert_awaited_once()
