"""hermes completion/approval webhooks go through presence: they name the
requesting tab's session id so a reconnected (unregistered) tab still counts,
the approval keeps a short grace, is pushed anyway once it waited too long while
the run still waits on it, says how long is left when it is sent, and scheduling
errors never break the run."""

import asyncio
from types import SimpleNamespace

import pytest

from open_webui.utils import hermes_agent, presence


def _request():
    return SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                WEBUI_NAME="HaloWebUI",
                config=SimpleNamespace(WEBUI_URL="https://halo.example"),
            )
        )
    )


def _capture(monkeypatch):
    calls = []
    monkeypatch.setattr(
        hermes_agent, "schedule_away_webhook", lambda **kw: calls.append(kw) or "task"
    )
    return calls


def test_completion_webhook_names_the_requesting_tab_and_strips_the_transcript(
    monkeypatch,
):
    calls = _capture(monkeypatch)
    metadata = {"chat_id": "c1", "session_id": "sid-1"}
    content = '<details type="tool_calls" done="true">x</details>\n\n\nThe answer'

    hermes_agent._schedule_completion_webhook(
        _request(), SimpleNamespace(id="u1"), metadata, "Title", content
    )

    (kw,) = calls
    assert kw["user_id"] == "u1"
    assert kw["session_id"] == "sid-1"
    assert kw["name"] == "HaloWebUI"
    assert kw["message"] == "Title - https://halo.example/c/c1\n\nThe answer"
    assert kw["event_data"] == {
        "action": "chat",
        "message": "The answer",
        "title": "Title",
        "url": "https://halo.example/c/c1",
    }
    assert kw.get("grace_seconds") is None  # the default (long) grace


def _capture_approval(monkeypatch):
    calls = []
    monkeypatch.setattr(
        hermes_agent,
        "schedule_approval_webhook",
        lambda **kw: calls.append(kw) or "task",
    )
    monkeypatch.setattr(hermes_agent.Chats, "get_chat_title_by_id", lambda cid: "Chat")
    return calls


@pytest.fixture
def active_runs(monkeypatch):
    runs = {}
    monkeypatch.setattr(hermes_agent, "_ACTIVE_RUNS", runs)
    return runs


def _approval(**overrides):
    approval = {
        "request_id": "req-1",
        "run_id": "run-1",
        "chat_id": "c1",
        "command": "rm -rf /tmp/x",
        "description": "clean",
        "timeout": 240,
        "requested_at": 1000.0,
    }
    approval.update(overrides)
    return approval


def _waiting(runs, request_id="req-1", run_id="run-1"):
    runs["c1"] = {"run_id": run_id, "approval": {"request_id": request_id}}


def test_an_approval_is_pending_while_its_run_waits_on_it(active_runs):
    assert not hermes_agent._approval_pending("c1", "run-1", "req-1")  # no run
    _waiting(active_runs)
    assert hermes_agent._approval_pending("c1", "run-1", "req-1")
    assert not hermes_agent._approval_pending("c1", "run-1", "req-2")  # another one
    assert not hermes_agent._approval_pending("c1", "run-2", "req-1")  # another run
    active_runs["c1"].pop("approval")  # answered / auto-denied / stopped
    assert not hermes_agent._approval_pending("c1", "run-1", "req-1")
    _waiting(active_runs)
    active_runs.pop("c1")  # the run ended
    assert not hermes_agent._approval_pending("c1", "run-1", "req-1")


def test_approval_webhook_keeps_a_short_grace_and_follows_the_run(
    monkeypatch, active_runs
):
    calls = _capture_approval(monkeypatch)
    monkeypatch.setattr(hermes_agent.time, "time", lambda: 1000.0)
    _waiting(active_runs)

    hermes_agent._schedule_approval_webhook(
        _request(), SimpleNamespace(id="u1"), {"chat_id": "c1", "session_id": "sid-1"},
        _approval(),
    )

    (kw,) = calls
    assert kw["session_id"] == "sid-1"
    assert kw["grace_seconds"] == presence.APPROVAL_WEBHOOK_GRACE_SECONDS <= 10
    assert kw["force_after_seconds"] == presence.APPROVAL_WEBHOOK_FORCE_SECONDS == 75
    assert kw["once_key"] == "run-1:req-1"
    assert kw["still_pending"]() is True
    active_runs["c1"].pop("approval")
    assert kw["still_pending"]() is False


def test_approval_webhook_says_how_long_is_left_when_it_is_sent(
    monkeypatch, active_runs
):
    calls = _capture_approval(monkeypatch)
    now = {"t": 1000.0}
    monkeypatch.setattr(hermes_agent.time, "time", lambda: now["t"])
    _waiting(active_runs)

    hermes_agent._schedule_approval_webhook(
        _request(), SimpleNamespace(id="u1"), {"chat_id": "c1"}, _approval()
    )

    (kw,) = calls
    now["t"] = 1075.4  # pushed as overdue, 75 s in
    message, event_data = kw["compose"]()
    assert "rm -rf /tmp/x" in message
    assert "164 秒内未处理将自动拒绝" in message
    assert event_data["action"] == "approval"
    assert event_data["message"] == message
    assert event_data["url"] == "https://halo.example/c/c1"
    now["t"] = 5000.0
    assert "0 秒内未处理将自动拒绝" in kw["compose"]()[0]


def test_a_short_approval_timeout_pulls_the_forced_push_forward(
    monkeypatch, active_runs
):
    calls = _capture_approval(monkeypatch)
    monkeypatch.setattr(hermes_agent.time, "time", lambda: 1010.0)
    _waiting(active_runs)

    hermes_agent._schedule_approval_webhook(
        _request(), SimpleNamespace(id="u1"), {"chat_id": "c1"},
        _approval(timeout=60, requested_at=1000.0),
    )

    # Half the 60 s timeout, counted from when it was asked (10 s ago).
    assert calls[0]["force_after_seconds"] == pytest.approx(20.0)


def test_an_approval_off_the_registry_is_only_pushed_when_nobody_is_there(
    monkeypatch, active_runs
):
    calls = _capture_approval(monkeypatch)
    now = {"t": 1000.0}
    monkeypatch.setattr(hermes_agent.time, "time", lambda: now["t"])

    hermes_agent._schedule_approval_webhook(
        _request(), SimpleNamespace(id="u1"), {"chat_id": "c1"}, _approval()
    )

    (kw,) = calls
    assert kw["force_after_seconds"] is None
    assert kw["still_pending"]() is True
    now["t"] = 1240.0  # auto-denied by now
    assert kw["still_pending"]() is False


def test_an_unanswered_approval_reaches_the_webhook_once_with_a_tab_on_screen(
    monkeypatch, active_runs
):
    posts = []
    monkeypatch.setattr(hermes_agent.Chats, "get_chat_title_by_id", lambda cid: "Chat")
    monkeypatch.setattr(
        presence.Users, "get_user_webhook_url_by_id", lambda uid: "https://hooks.example/x"
    )
    monkeypatch.setattr(presence, "post_webhook", lambda *a: posts.append(a) or True)
    monkeypatch.setattr(presence, "_PUSHED_ONCE", {})
    monkeypatch.setattr(presence, "POLL_SECONDS", 0.01)
    monkeypatch.setattr(presence, "APPROVAL_WEBHOOK_FORCE_SECONDS", 0.1)
    monkeypatch.setattr(hermes_agent, "APPROVAL_WEBHOOK_FORCE_SECONDS", 0.1)
    # A visible tab the whole time: it never answered.
    monkeypatch.setattr(presence, "get_session_ids_by_user_id", lambda uid: ["s1"])
    monkeypatch.setattr(
        presence, "get_tab_visibility", lambda sid: {"visible": True, "since": 0}
    )
    _waiting(active_runs)

    pending_tasks = set()
    monkeypatch.setattr(presence, "_PENDING", pending_tasks)

    async def scenario():
        now = hermes_agent.time.time()
        for _ in range(2):  # asked twice for the same approval: one push
            hermes_agent._schedule_approval_webhook(
                _request(), SimpleNamespace(id="u1"), {"chat_id": "c1"},
                _approval(requested_at=now),
            )
            await asyncio.gather(*list(pending_tasks))

    asyncio.run(scenario())
    assert len(posts) == 1
    name, url, message, event_data, media = posts[0]
    assert "rm -rf /tmp/x" in message and "秒内未处理将自动拒绝" in message
    assert event_data["action"] == "approval"


def test_webhook_scheduling_errors_never_break_the_run(monkeypatch):
    def boom(**kw):
        raise RuntimeError("db down")

    monkeypatch.setattr(hermes_agent, "schedule_away_webhook", boom)
    monkeypatch.setattr(hermes_agent, "schedule_approval_webhook", boom)
    monkeypatch.setattr(hermes_agent.Chats, "get_chat_title_by_id", lambda cid: "Chat")
    hermes_agent._schedule_completion_webhook(
        _request(), SimpleNamespace(id="u1"), {"chat_id": "c1"}, "T", "body"
    )
    hermes_agent._schedule_approval_webhook(
        _request(), SimpleNamespace(id="u1"), {"chat_id": "c1"}, {"command": "ls"}
    )
