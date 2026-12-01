"""A streamed upstream reply's session is closed however the stream ends."""

import asyncio
import json
import pathlib
import sys
from types import SimpleNamespace

from starlette.background import BackgroundTask
from starlette.responses import StreamingResponse

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.utils import hermes_agent, middleware  # noqa: E402


def _frame(text):
    event = {"choices": [{"delta": {"content": text}, "finish_reason": None, "index": 0}]}
    return f"data: {json.dumps(event)}\n\n".encode()


def _drive(monkeypatch, body, *, cancel_after=None):
    released, created = [], {}

    async def release():
        released.append(1)

    async def emitter(_event):
        return None

    async def passthrough(**kwargs):
        return kwargs["form_data"], {}

    def fake_create_task(coroutine, id=None, **_k):
        created["coroutine"] = coroutine
        return "t", SimpleNamespace()

    monkeypatch.setattr(hermes_agent, "_SHUTTING_DOWN", False)
    monkeypatch.setattr(middleware, "get_event_emitter", lambda _m: emitter)
    monkeypatch.setattr(middleware, "get_event_call", lambda _m: object())
    monkeypatch.setattr(middleware, "get_sorted_filters", lambda _m: [])
    monkeypatch.setattr(middleware, "process_filter_functions", passthrough)
    monkeypatch.setattr(middleware, "create_task", fake_create_task)
    monkeypatch.setattr(middleware, "set_current_task_blocks_completion", lambda _v: True)
    monkeypatch.setattr(middleware.Chats, "upsert_message_to_chat_by_id_and_message_id", lambda *a, **k: None)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        WEBUI_NAME="Halo", config=SimpleNamespace(
            ENABLE_CHAT_RESPONSE_BASE64_IMAGE_URL_CONVERSION=False, WEBUI_URL="http://x"))))
    user = SimpleNamespace(id="u1", email="u@x", name="U", role="user")
    metadata = {"session_id": "s", "chat_id": "c1", "message_id": "a1", "features": {}}
    response = StreamingResponse(body(), media_type="text/event-stream",
                                 background=BackgroundTask(release))
    asyncio.run(middleware.process_chat_response(
        request, response, {"model": "m", "messages": [{"role": "user", "content": "hi"}]},
        user, metadata, {"id": "m", "name": "m"}, [], {}))

    async def scenario():
        task = asyncio.ensure_future(created["coroutine"])
        if cancel_after is not None:
            await asyncio.sleep(cancel_after)
            task.cancel()
        try:
            await task
        except BaseException:
            pass

    asyncio.run(scenario())
    return released


def test_released_once_when_the_stream_ends(monkeypatch):
    async def body():
        yield _frame("hi")
        yield b"data: [DONE]\n\n"

    assert _drive(monkeypatch, body) == [1]


def test_released_when_the_person_stops_it(monkeypatch):
    async def body():
        yield _frame("hi")
        await asyncio.Event().wait()

    assert _drive(monkeypatch, body, cancel_after=0.2) == [1]


def test_released_when_the_upstream_breaks(monkeypatch):
    async def body():
        yield _frame("hi")
        raise ConnectionResetError("upstream went away")

    assert _drive(monkeypatch, body) == [1]


def test_ollama_closes_its_session_when_the_request_fails(monkeypatch):
    from open_webui.routers import ollama

    closed = []

    class FakeSession:
        def __init__(self, **_k):
            pass

        async def post(self, *a, **k):
            raise ConnectionRefusedError("ollama is down")

        async def close(self):
            closed.append(1)

    monkeypatch.setattr(ollama.aiohttp, "ClientSession", FakeSession)
    try:
        asyncio.run(ollama.send_post_request("http://ollama:11434/api/chat", "{}", stream=True))
    except Exception as e:
        assert getattr(e, "status_code", None) == 500
    assert closed == [1]
