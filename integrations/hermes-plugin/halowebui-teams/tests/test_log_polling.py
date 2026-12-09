"""Exercise the collaboration log reader and poller using local runner files, without Hermes."""
import json
import os
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from halowebui_teams import reclaude, runners, teams


RUN = "20261209-010203-12345678"


def track_reads(monkeypatch, path, max_size):
    """Fail on an unbounded read and record its offset; a sparse fixture doesn't hide a full scan."""
    original = Path.open
    reads = []

    class Tracked:
        def __init__(self, handle):
            self.handle = handle

        def __enter__(self):
            return self

        def __exit__(self, *args):
            self.handle.close()

        def __getattr__(self, key):
            return getattr(self.handle, key)

        def bounded(self, method, size):
            assert 0 <= size <= max_size
            pos = self.handle.tell()
            raw = getattr(self.handle, method)(size)
            reads.append((pos, len(raw)))
            return raw

        def read(self, size=-1):
            return self.bounded("read", size)

        def readline(self, size=-1):
            return self.bounded("readline", size)

    def tracked(self, mode="r", *a, **kw):
        handle = original(self, mode, *a, **kw)
        return Tracked(handle) if self == path and "r" in mode else handle

    monkeypatch.setattr(Path, "open", tracked)
    return reads


@pytest.mark.parametrize("size", [0, 10, 16000, 16001, 80 * 1024 * 1024])
def test_runner_detail_bounded_tail(tmp_path, monkeypatch, size):
    path = tmp_path / RUN / "progress.log"
    path.parent.mkdir()
    with path.open("wb") as handle:
        if size:
            handle.seek(size - 10)
            handle.write("中文".encode() + b":ok\xff")
    reads = track_reads(monkeypatch, path, 16000)
    run = reclaude.RUNNERS["codex"]._replace(runs_root=tmp_path)
    monkeypatch.setitem(reclaude.RUNNERS, "codex", run)
    row = SimpleNamespace(id=1, metadata={"runner": "codex", "runner_run_id": RUN}, status="running",
                          outcome="", started_at=1, ended_at=None, summary="", error="")
    task = SimpleNamespace(assignee="codex", title="测试", body="说明", status="running", result="")
    team = {"tasks": {"task": {"executor": "codex"}}}
    monkeypatch.setattr(teams, "_require_team", lambda team_id, owner: ("slug", team))
    monkeypatch.setattr(teams, "board_conn", lambda slug: nullcontext(None))
    monkeypatch.setattr(teams, "kb", lambda: SimpleNamespace(get_task=lambda *_: task, list_runs=lambda *_: [row],
                                                              list_comments=lambda *_: []))
    redact = Mock(side_effect=teams.redact)
    monkeypatch.setattr(teams, "redact", redact)
    assert "log" not in teams.task_detail("team", "task", owner="u", log=False) and not reads
    result = teams.task_detail("team", "task", owner="u", log=True)["log"]
    assert reads == [(max(0, size - 16000), min(size, 16000))]
    assert result["source"] == f"codex {RUN}" and result["truncated"] == (size > 16000)
    if size:
        assert result["text"].endswith("中文:ok�")
    else:
        assert result["text"] == ""
    assert any(call.args[1] == 16000 and call.kwargs == {"one_line": False} for call in redact.call_args_list)
    path.unlink()
    assert teams.task_detail("team", "task", owner="u", log=True)["log"]["text"] == ""


def test_failure_diagnostic_reads_only_last_1500_bytes(tmp_path, monkeypatch):
    path = tmp_path / "stderr.log"
    with path.open("wb") as handle:
        handle.seek(30_000_000)
        handle.write(b"quota exceeded")
    reads = track_reads(monkeypatch, path, 1500)
    assert runners.run_failure_text(runners.BY_NAME["codex"], tmp_path).endswith("quota exceeded")
    assert reads == [(path.stat().st_size - 1500, 1500)]


@pytest.fixture
def bridge(tmp_path, monkeypatch):
    root = tmp_path / RUN
    root.mkdir()
    path = root / "progress.log"
    runner = reclaude.RUNNERS["codex"]._replace(runs_root=tmp_path)
    saved, events = {}, []
    monkeypatch.setattr(reclaude, "append_event", lambda conn, task, kind, event, run_id: events.append(event))

    def tick(*, final=False):
        updates = reclaude._copy_progress(runner, None, "task", 2, saved, RUN, final=final)
        saved.update(updates)
        return updates

    return path, saved, events, tick


def test_resume_legacy_without_replay_and_wait_for_whole_utf8_line(bridge, monkeypatch):
    path, saved, events, tick = bridge
    prev = "旧记录\u202812:00:00 [tool#1] old: old\rlegacy\n".encode()
    saved.update({f"progress_seen:{RUN}": 3, "tool_events": 1})
    new = "12:00:01 [tool#2] shell: 测试".encode()
    path.write_bytes(prev + new[:-1])
    reads = track_reads(monkeypatch, path, reclaude.PROGRESS_LINE_BYTES + 1)
    tick()
    assert events == [] and saved[f"progress_cursor:{RUN}"]["offset"] == len(prev)
    with path.open("ab") as out:
        out.write(new[-1:] + b"\r\n")
    reads.clear()
    tick()
    assert reads[0][0] == len(prev) and [(e["name"], e["preview"]) for e in events] == [("shell", "测试")]
    reads.clear()
    assert tick() == {} and reads == []
    with path.open("ab") as out:
        out.write(b"12:00:02 [tool#3] final")
    assert tick() == {}
    tick(final=True)
    assert [e["name"] for e in events] == ["shell", "final"] and saved["tool_events"] == 3


def test_budget_oversized_record_and_terminal_backlog(bridge, monkeypatch):
    path, saved, events, tick = bridge
    path.write_bytes(b"12:00:00 [tool#1] big: " + b"x" * (reclaude.PROGRESS_POLL_BYTES * 3)
                     + b"\n12:00:00 [tool#2] ok: done\n")
    reads = track_reads(monkeypatch, path, reclaude.PROGRESS_LINE_BYTES + 1)
    tick()
    assert sum(size for _, size in reads) == reclaude.PROGRESS_POLL_BYTES
    assert [e["name"] for e in events] == ["big"] and "x" not in events[0]["preview"]
    reads.clear()
    tick(final=True)
    assert reads[0][0] == reclaude.PROGRESS_POLL_BYTES
    assert [e["name"] for e in events] == ["big", "ok"] and saved[f"progress_seen:{RUN}"] == 2


def test_reset_replaced_or_shrunk_log_and_stop_after_event_limit(bridge, monkeypatch):
    path, saved, events, tick = bridge
    path.write_bytes(b"12:00:00 [tool#1] one: initial longer message\n")
    tick()
    path.write_bytes(b"12:00:00 [tool#1] two\n")
    tick()
    other = path.with_suffix(".new")
    other.write_bytes(b"12:00:00 [tool#1] three: rotated copy\n")
    other.replace(path)
    tick()
    assert [e["name"] for e in events] == ["one", "two", "three"]
    monkeypatch.setattr(reclaude, "MAX_PROGRESS_EVENTS", len(events) + 1)
    with path.open("ab") as handle:
        handle.write(b"12:00:00 [tool#2] four\n12:00:00 [tool#3] over-cap\n")
    tick()
    reads = track_reads(monkeypatch, path, 0)
    assert tick() == {} and reads == [] and events[-1]["name"] == "four"


def test_follow_keeps_live_claim_and_finishes_with_final_log_events(bridge, monkeypatch):
    path, saved, events, _ = bridge
    runner = reclaude.RUNNERS["codex"]._replace(runs_root=path.parent.parent)
    saved.update(runner_run_id=RUN, runner_model_final=True, runner_phase="running")
    task = SimpleNamespace(current_run_id=42, id="task")
    board = Mock()
    monkeypatch.setattr(reclaude, "_run_meta", lambda *_: saved)
    monkeypatch.setattr(reclaude, "_set_run_meta", lambda _, __, patch: (saved.update(patch) or saved))
    monkeypatch.setattr(reclaude, "kb", lambda: board)
    monkeypatch.setattr(reclaude, "_undelivered_notes", lambda *_: [])
    meta = path.with_name("meta.json")
    meta.write_text(json.dumps({"status": "running", "runner_pid": os.getpid()}))
    path.write_bytes(b"12:00:00 [tool#1] first: now\n" + b"boilerplate\n" * 40000 + b"12:01:01 [tool#2] last: done")
    reclaude.follow(runner, "slug", None, {}, task)
    assert [e["name"] for e in events] == ["first"]
    board.heartbeat_claim.assert_called_once()
    board.complete_task.assert_not_called()
    meta.write_text(json.dumps({"status": "success"}))
    path.with_name("result.md").write_text("完成")
    reclaude.follow(runner, "slug", None, {}, task)
    assert [e["name"] for e in events] == ["first", "last"]
    assert board.complete_task.call_args.kwargs["result"] == "完成" and saved["runner_phase"] == "done"
