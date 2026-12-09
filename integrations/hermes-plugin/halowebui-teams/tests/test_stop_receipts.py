"""Exercise the plugin's control entry point; substitute only board storage / runner I/O."""
from contextlib import nullcontext
from copy import deepcopy
import sys
from types import ModuleType, SimpleNamespace

import pytest


@pytest.fixture
def board(pkg, monkeypatch):
    teams, runner = pkg.teams, pkg.reclaude
    team = {"state": "running", "tasks": {key: {"executor": "codex"} for key in ["a", "b"]}}
    tasks = {tid: SimpleNamespace(id=tid, assignee="codex", status="running", current_run_id=tid) for tid in team["tasks"]}
    runs = {row: {"runner_run_id": f"r-{row}", "runner_phase": "running"} for row in tasks}
    metas = {f"r-{row}": {"status": "running"} for row in tasks}
    stops, events = [], []
    behavior = {"r-a": "stopped", "r-b": "timeout"}

    def update(_slug, edit):
        edit(team)
        return deepcopy(team)

    def block(_conn, tid):
        tasks[tid].status = "blocked"
        tasks[tid].current_run_id = None
        return True

    def complete(_conn, tid, **kw):
        tasks[tid].result = kw["result"]
        tasks[tid].status = "done"
        tasks[tid].current_run_id = None

    def write(_conn, rid, vals):
        runs[rid].update(vals)
        return runs[rid]

    fake = SimpleNamespace(get_task=lambda _conn, tid: tasks[tid], block_task=block, complete_task=complete,
                           kanban_db_path=lambda board: None)
    monkeypatch.setattr(teams, "kbc", lambda: SimpleNamespace(_dispatch_tick_lock=lambda path: nullcontext(True)))
    monkeypatch.setattr(teams, "_require_team", lambda *args: ("board", deepcopy(team)))
    monkeypatch.setattr(teams, "read_team", lambda slug: deepcopy(team))
    monkeypatch.setattr(teams, "board_conn", lambda slug: nullcontext(None))
    monkeypatch.setattr(teams, "set_board_archived", lambda slug, value: team.update(archived=value))
    monkeypatch.setattr(teams, "update_team", update)
    for mod in (teams, runner):
        monkeypatch.setattr(mod, "kb", lambda: fake)
        monkeypatch.setattr(mod, "append_event", lambda _conn, tid, kind, payload, **kw: events.append((tid, kind, payload)))
    monkeypatch.setattr(runner, "_run_meta", lambda conn, row: runs.get(row, {}))
    monkeypatch.setattr(runner, "_set_run_meta", write)
    monkeypatch.setattr(runner, "_effective_run", lambda rn, rid: (rid, metas.get(rid, {})))
    monkeypatch.setattr(runner, "_final_answer", lambda *a: "already finished")

    async def stop(meta, stopped_by):
        assert team["archived"] and team["state"] == "stopped" and not team["stop_confirmed"]
        rid = meta["run_id"]
        stops.append(rid)
        if behavior[rid] == "refused":
            return "refused"
        if behavior[rid] == "timeout":
            raise TimeoutError
        if behavior[rid] == "stopped":
            metas[rid] = {"status": "stopped"}
        return ""  # queued without a change to meta is NOT a receipt

    gateway = ModuleType("gateway")
    dispatch = ModuleType("gateway.runner_dispatch")
    dispatch.stop_run = stop
    monkeypatch.setitem(sys.modules, "gateway", gateway)
    monkeypatch.setitem(sys.modules, "gateway.runner_dispatch", dispatch)
    return team, tasks, runs, metas, stops, events, behavior


@pytest.mark.parametrize("why", ["timeout", "refused", "ack_only", "missing_meta"])
def test_partial_stop_keeps_exact_run_retries_only_unsettled(pkg, board, why):
    team, tasks, runs, metas, stops, events, behavior = board
    behavior["r-b"] = why
    if why == "missing_meta":
        metas.pop("r-b")
    result = pkg.teams.control("teamA", "stop", owner="u1")
    assert result["dispatch_stopped"] and not result["stop_confirmed"]
    assert result["stopped_tasks"] == ["a"]
    assert result["unconfirmed_tasks"] == [{"runner": "codex", "task_id": "b", "runner_run_id": "r-b"}]
    assert pkg.teams.team_phase(team, []) == "attention"
    assert tasks["b"].status == "running" and runs["b"]["runner_phase"] == "running"
    assert not any(tid == "b" and (kind == "halo_task_stopped" or msg.get("phase") == "stopped")
                   for tid, kind, msg in events)
    behavior["r-b"] = "stopped"
    metas["r-b"] = {"status": "running"}
    result = pkg.teams.control("teamA", "stop", owner="u1")
    assert result["stop_confirmed"] and result["unconfirmed_tasks"] == []
    assert result["stopped_tasks"] == ["a", "b"] and stops.count("r-a") == 1
    assert pkg.teams.team_phase(team, []) == "stopped"
    assert pkg.teams.control("teamA", "stop", owner="u1") == {**result, "changed": False}


def test_naturally_finished_run_is_not_stamped_stopped(pkg, board):
    _, tasks, runs, metas, stops, events, _ = board
    metas["r-b"] = {"status": "success"}
    result = pkg.teams.control("teamA", "stop", owner="u1")
    assert result["stop_confirmed"] and result["terminal_tasks"] == ["b"]
    assert result["stopped_tasks"] == ["a"] and stops == ["r-a"]
    assert tasks["b"].status == "done" and tasks["b"].result == "already finished"
    assert runs["b"]["runner_phase"] == "done"
    assert not any(tid == "b" and kind == "halo_task_stopped" for tid, kind, _ in events)

@pytest.mark.parametrize("completed_board", [True, False])
def test_stale_stop_preserves_natural_completion(pkg, board, completed_board):
    team, tasks, *_ = board
    if completed_board:
        team["state"] = "completed"
    else:
        for task in tasks.values():
            task.status = "done"
    with pytest.raises(pkg.teams.TeamError, match="已完成"):
        pkg.teams.control("teamA", "stop", owner="u1")
    assert "stop_confirmed" not in team and "stopped_at" not in team


def test_inflight_native_dispatch_leaves_a_retryable_barrier(pkg, board, monkeypatch):
    team, _, _, _, calls, _, behavior = board
    held = [False]
    monkeypatch.setattr(pkg.teams, "kbc", lambda: SimpleNamespace(_dispatch_tick_lock=lambda path: nullcontext(held[0])))
    assert not pkg.teams.control("teamA", "stop", owner="u1")["stop_confirmed"]
    assert team["state"] == "stopped" and team["archived"] and not calls
    held[0] = True
    behavior["r-b"] = "stopped"
    assert pkg.teams.control("teamA", "stop", owner="u1")["stop_confirmed"]


@pytest.mark.parametrize("report_matches,still_alive,expected", [(False, False, False), (True, True, False), (True, False, True)])
def test_native_lease_release_is_not_a_process_receipt(pkg, board, monkeypatch, report_matches, still_alive, expected):
    _, tasks, runs, _, _, _, _ = board
    task = tasks["b"]
    task.assignee, task.worker_pid = "default", 12345
    task.claim_lock = "native"
    def reclaim(_conn, tid, reason):
        task.status = "ready"
        task.claim_lock = task.current_run_id = None
        runs["b"]["termination_attempted"] = report_matches
        return True
    monkeypatch.setattr(pkg.teams.kb(), "reclaim_task", reclaim, raising=False)
    monkeypatch.setattr(pkg.reclaude, "_pid_alive", lambda pid: still_alive)
    # Real task_executor resolves a native assignee to Hermes (explicitly mirror member metadata).
    board[0]["tasks"]["b"]["executor"] = "hermes"
    result = pkg.teams.control("teamA", "stop", owner="u1")
    assert result["stop_confirmed"] is expected
    assert (task.status == "blocked") is expected
