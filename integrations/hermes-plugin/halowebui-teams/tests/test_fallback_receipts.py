"""A real SQLite board subset, JSON-shaped team receipts; no gateway, process or provider."""
import copy
import sqlite3
import sys
from contextlib import nullcontext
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
    monkeypatch.setattr(reclaude, "_effective_run", lambda *_: (observed, {"status": state, "auto_resume": auto}))
    rn = SimpleNamespace(name="codex", runs_root=tmp_path)
    assert reclaude._stop_runner_run(rn, "a", {}) is result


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
