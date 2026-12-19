"""ops.py: the emergency stop, recent errors from errors.log, a cron job's run history."""

import pytest

import halowebui_teams.ops as ops
from halowebui_teams.teams import TeamError


@pytest.fixture
def sentinel(tmp_path, monkeypatch):
    """Only a throwaway ESTOP: never the fleet root's real one."""
    import agent.estop as estop

    path = tmp_path / "ESTOP"
    monkeypatch.setattr(estop, "sentinel_path", lambda: path)
    monkeypatch.setattr(estop, "_candidate_sentinel_paths", lambda: [path])
    return path


def test_estop_engage_and_lift(sentinel):
    assert ops.estop_state() == {"supported": True, "engaged": False, "reason": None, "engaged_at": None}

    state = ops.set_estop(True, "  夜里  别跑  ")
    assert sentinel.exists()
    assert state["engaged"] is True
    assert state["reason"] == "夜里 别跑"
    assert state["engaged_at"]

    # Hermes' own check sees it: cron, Kanban and new TG/QQ turns wait.
    from agent.estop import is_engaged, paused_reply

    assert is_engaged()
    assert "夜里 别跑" in paused_reply()

    assert ops.set_estop(False)["engaged"] is False
    assert not sentinel.exists()


def test_estop_default_reason_and_bad_input(sentinel):
    assert ops.set_estop(True, None)["reason"] == "在 HaloWebUI 暂停"
    assert ops.set_estop(True, "x" * 500)["reason"] == "x" * ops.REASON_MAX
    with pytest.raises(TeamError) as err:
        ops.set_estop("yes")
    assert err.value.status == 400
    assert sentinel.exists()  # a bad request changes nothing


def test_estop_lift_when_not_engaged_is_fine(sentinel):
    assert ops.set_estop(False)["engaged"] is False


LOG = """\
2026-12-19 09:11:14,000 WARNING gateway.run: noisy warning
2026-12-19 09:11:14,926 ERROR hermes_plugins.telegram_platform.adapter: [Telegram] updater.stop() timed out
2026-12-19 09:11:15,001 ERROR hermes_plugins.telegram_platform.adapter: [Telegram] updater.stop() timed out
2026-12-19 10:00:00,100 ERROR [4b292b74-5a74] agent.conversation_loop: provider call failed
Traceback (most recent call last):
  File "x.py", line 1, in <module>
RuntimeError: upstream said api_key=sk-abcdefghijklmnopqrstuvwxyz0123456789 is wrong
2026-12-19 10:05:00,000 INFO gateway.run: back to normal
2026-12-19 11:00:00,000 CRITICAL gateway.run: Fatal telegram adapter error (telegram_network_error)
"""


def test_parse_errors_newest_first_folded_and_redacted():
    entries = ops.parse_errors(LOG.splitlines())
    assert [e["level"] for e in entries] == ["CRITICAL", "ERROR", "ERROR"]
    critical, failed, telegram = entries
    assert critical["message"] == "Fatal telegram adapter error (telegram_network_error)"
    assert critical["detail"] is None

    # The traceback keeps its last line; the key in it is masked.
    assert failed["logger"] == "agent.conversation_loop"
    assert failed["detail"].startswith("RuntimeError: upstream said")
    assert "sk-abcdefghijklmnopqrstuvwxyz0123456789" not in failed["detail"]

    # Two identical lines back to back are one entry, timed at the latest.
    assert telegram["count"] == 2
    assert telegram["at"] == "2026-12-19 09:11:15"
    assert all("WARNING" != e["level"] for e in entries)


def test_parse_errors_limit_and_long_lines():
    lines = [f"2026-12-19 09:00:{i:02d},000 ERROR mod.x: boom {i} " + "y" * 900 for i in range(30)]
    entries = ops.parse_errors(lines, limit=5)
    assert len(entries) == 5
    assert entries[0]["message"].startswith("boom 29")
    assert len(entries[0]["message"]) == ops.ENTRY_MAX


def test_recent_errors_reads_the_tail(tmp_path, monkeypatch):
    log = tmp_path / "errors.log"
    monkeypatch.setattr(ops, "_errors_log", lambda: log)
    assert ops.recent_errors()["entries"] == []  # no file yet

    log.write_text("2026-12-19 08:00:00,000 ERROR old.mod: old one\n" + "z" * 400 + "\n" + LOG)
    monkeypatch.setattr(ops, "ERRORS_TAIL_BYTES", len(LOG) + 50)
    entries = ops.recent_errors()["entries"]
    assert {e["logger"] for e in entries} == {"gateway.run", "agent.conversation_loop", "hermes_plugins.telegram_platform.adapter"}


def test_job_executions(monkeypatch):
    import cron.executions as executions

    calls = {}

    def fake(*, job_id=None, limit=50, before_claimed_at=None):
        calls.update(job_id=job_id, limit=limit)
        return [
            {"id": "e2", "job_id": job_id, "source": "builtin", "status": "failed",
             "claimed_at": "2026-12-19T05:00:37+08:00", "started_at": "2026-12-19T05:00:38+08:00",
             "finished_at": "2026-12-19T05:00:40+08:00", "scheduled_instant": "2026-12-18T21:00:00+00:00",
             "delivery_outcome": "delivered", "error": "Script exited with code 1\nOPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz0123"},
            {"id": "e1", "job_id": job_id, "source": "direct", "status": "weird",
             "claimed_at": "2026-12-18T05:00:00+08:00", "error": None},
        ]

    monkeypatch.setattr(executions, "list_executions", fake)
    rows = ops.job_executions("6a79519d2955")["executions"]
    assert calls == {"job_id": "6a79519d2955", "limit": ops.EXECUTIONS_LIMIT}
    assert rows[0]["status"] == "failed"
    assert rows[0]["delivery"] == "delivered"
    assert rows[0]["scheduled_at"] == "2026-12-18T21:00:00+00:00"
    assert "sk-abcdefghijklmnopqrstuvwxyz0123" not in rows[0]["error"]
    assert rows[1]["status"] == "unknown"
    assert rows[1]["finished_at"] is None and rows[1]["error"] is None
    assert "id" not in rows[0] and "pid" not in rows[0]

    with pytest.raises(TeamError):
        ops.job_executions("../etc")


def test_gateway_snapshot_carries_the_estop(sentinel, monkeypatch):
    import asyncio
    import types

    import halowebui_teams.gateway_ctl as gateway_ctl

    runner = types.SimpleNamespace(adapters={}, _failed_platforms={}, config=None)
    monkeypatch.setattr(gateway_ctl, "_runner", lambda: runner)
    monkeypatch.setattr(gateway_ctl, "_read_raw", lambda: {})
    monkeypatch.setattr(gateway_ctl, "_runtime_errors", lambda: {})
    ops.set_estop(True, "维护")
    body = asyncio.run(gateway_ctl.get())
    assert body["estop"]["engaged"] is True and body["estop"]["reason"] == "维护"
    assert body["gateway"]["state"] == "running"
