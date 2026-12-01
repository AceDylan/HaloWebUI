"""A deployment that stops the service mid-reply keeps what was written and says so;
pressing stop still reads as stopped by the person."""

import asyncio
import json
import pathlib
import sys
from types import SimpleNamespace

from starlette.responses import StreamingResponse

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui import tasks as tasks_mod  # noqa: E402
from open_webui.utils import hermes_agent, middleware  # noqa: E402


def _frame(delta):
    event = {"choices": [{"delta": delta, "finish_reason": None, "index": 0}]}
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode()


def _interrupt(monkeypatch, *, shutting_down):
    events, upserts, created = [], [], {}

    async def body():
        yield _frame({"content": "第一段已经写好了。"})
        await asyncio.Event().wait()  # the model is still thinking when it stops
        yield b"data: [DONE]\n\n"

    async def fake_event_emitter(event):
        events.append(event)

    async def passthrough_filters(**kwargs):
        return kwargs["form_data"], {}

    def fake_create_task(coroutine, id=None, **kwargs):
        created.update(coroutine=coroutine, kwargs=kwargs)
        return "task-1", SimpleNamespace()

    monkeypatch.setattr(hermes_agent, "_SHUTTING_DOWN", False)
    monkeypatch.setattr(middleware, "get_event_emitter", lambda _m: fake_event_emitter)
    monkeypatch.setattr(middleware, "get_event_call", lambda _m: object())
    monkeypatch.setattr(middleware, "get_sorted_filters", lambda _m: [])
    monkeypatch.setattr(middleware, "process_filter_functions", passthrough_filters)
    monkeypatch.setattr(middleware, "create_task", fake_create_task)
    monkeypatch.setattr(middleware, "set_current_task_blocks_completion", lambda _v: True)
    monkeypatch.setattr(middleware.Chats, "upsert_message_to_chat_by_id_and_message_id",
                        lambda _c, _m, payload, **_k: upserts.append(payload))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        WEBUI_NAME="Halo", config=SimpleNamespace(
            ENABLE_CHAT_RESPONSE_BASE64_IMAGE_URL_CONVERSION=False, WEBUI_URL="http://x"))))
    user = SimpleNamespace(id="u1", email="u@x", name="U", role="user")
    metadata = {"session_id": "s", "chat_id": "c1", "message_id": "a1", "features": {}}
    asyncio.run(middleware.process_chat_response(
        request, StreamingResponse(body(), media_type="text/event-stream"),
        {"model": "m", "messages": [{"role": "user", "content": "hi"}]},
        user, metadata, {"id": "m", "name": "m"}, [], {},
    ))
    assert created["kwargs"].get("stop_on_shutdown") is True

    async def scenario():
        task = asyncio.ensure_future(created["coroutine"])
        await asyncio.sleep(0.3)
        if shutting_down:
            hermes_agent.begin_shutdown()
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass

    asyncio.run(scenario())
    return events, upserts


def test_a_restart_keeps_the_text_and_says_it_was_cut_off(monkeypatch):
    events, upserts = _interrupt(monkeypatch, shutting_down=True)
    final = upserts[-1]
    assert final["done"] is True and "第一段已经写好了。" in final["content"]
    assert final["error"]["content"] == middleware.SHUTDOWN_INTERRUPTED_NOTICE
    assert "stoppedByUser" not in final and "stopped" not in final
    assert not [e for e in events if e.get("type") == "task-cancelled"]
    assert [e for e in events if e.get("type") == "chat:completion"
            and e["data"].get("error", {}).get("content") == middleware.SHUTDOWN_INTERRUPTED_NOTICE]


def test_pressing_stop_is_still_stopped_by_the_person(monkeypatch):
    events, upserts = _interrupt(monkeypatch, shutting_down=False)
    final = upserts[-1]
    assert final["stoppedByUser"] is True and final["stopped"] is True
    assert "error" not in final
    assert [e for e in events if e.get("type") == "task-cancelled"]


def test_shutdown_stops_only_the_tasks_that_asked_for_it():
    async def scenario():
        async def forever():
            await asyncio.Event().wait()

        _id1, reply = tasks_mod.create_task(forever(), id="c1", stop_on_shutdown=True)
        _id2, other = tasks_mod.create_task(forever(), id="c2", kind="hermes")
        stopped = await tasks_mod.stop_tasks_for_shutdown(timeout=1)
        assert stopped == 1 and reply.cancelled() and not other.done()
        other.cancel()

    asyncio.run(scenario())


def test_uvicorn_gets_a_graceful_shutdown_limit_under_the_stop_grace_period():
    script = (_BACKEND_DIR / "start.sh").read_text(encoding="utf-8")
    assert '--timeout-graceful-shutdown "$GRACEFUL_SHUTDOWN_SECONDS"' in script
    assert 'GRACEFUL_SHUTDOWN_SECONDS="${UVICORN_TIMEOUT_GRACEFUL_SHUTDOWN:-15}"' in script
