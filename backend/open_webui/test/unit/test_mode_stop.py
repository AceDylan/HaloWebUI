"""No inference or networking. Exercise the local workers' acknowledgements and saved detail."""
import asyncio
from types import SimpleNamespace

import pytest

from open_webui.utils import mode_stop


@pytest.mark.parametrize("state_key", ["run", "ask"])
@pytest.mark.parametrize("final", ["stopped", "done", "error"])
def test_accepted_is_not_terminal_and_completion_can_win(monkeypatch, state_key, final):
    monkeypatch.setattr(mode_stop, "WAIT_SECONDS", 0.001)

    async def scenario():
        ready, release = asyncio.Event(), asyncio.Event()
        state = {"status": "running"}
        live = SimpleNamespace(chat_id="thread", **{state_key: state})
        registry = {"thread": live}

        async def work():
            ready.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                await release.wait()
                state["status"] = final
                registry.pop("thread")

        live.task = asyncio.create_task(work())
        await ready.wait()
        for _ in range(2):
            outcome = await mode_stop.request_stop(registry, "thread", state_key)
            receipt = mode_stop.receipt(outcome, {"running": True}, state["status"], had_worker=True)
            assert receipt["stop_state"] == "accepted" and receipt["stopped"] is False
        assert live.task.cancelling() == 1 and not live.task.done()
        release.set()
        await live.task
        ended = mode_stop.receipt("unconfirmed", {"running": False}, state["status"], had_worker=False)
        assert ended["stop_state"] == ("stopped" if final == "stopped" else "ended")
    asyncio.run(scenario())


def test_absent_handle_and_inconsistent_snapshots_do_not_confirm():
    assert asyncio.run(mode_stop.request_stop({}, "missing", "ask")) == "unconfirmed"
    for outcome, running, status, had_worker in [
        ("unconfirmed", False, "interrupted", False), ("stopped", True, "stopped", True),
        ("stopped", False, "interrupted", True), ("accepted", False, "stopped", True)
    ]:
        assert not mode_stop.receipt(outcome, {"running": running}, status, had_worker=had_worker)["stopped"]


@pytest.mark.parametrize("key", ["run", "ask"])
def test_cancel_before_first_tick_is_reaped_and_persisted(key):
    async def scenario():
        never_called = []
        async def worker():
            never_called.append(True)
        state = {"status": "running"}
        saved = []
        live = SimpleNamespace(chat_id="c", task=asyncio.create_task(worker()), save=lambda: saved.append(dict(state)), **{key: state})
        registry = {"c": live}
        assert await mode_stop.request_stop(registry, "c", key) == "stopped"
        assert not registry and not never_called and saved[0]["status"] == "stopped" and saved[0]["endedAt"]
    asyncio.run(scenario())
