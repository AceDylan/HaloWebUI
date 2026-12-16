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


def _drive(monkeypatch, body, *, cancel_after=None, release_error=None, outcome=None):
    released, created = [], {}

    async def release():
        released.append(1)
        if release_error is not None:
            raise release_error

    async def emitter(event):
        if outcome is not None:
            data = event.get("data") or {}
            error = data.get("error") if isinstance(data, dict) else None
            if event.get("type") == "task-cancelled":
                outcome.append("stopped")
            elif isinstance(error, dict) and error.get("raw_message"):
                outcome.append("error: " + error["raw_message"])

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


def test_a_stop_stays_a_stop_and_closes_the_body_first(monkeypatch):
    # A failing release is only logged: the stop still reaches the caller, the
    # body generator is closed, the BackgroundTask runs once.
    closed, outcome = [], []

    async def body():
        try:
            yield _frame("hi")
            await asyncio.Event().wait()
        finally:
            closed.append(1)

    released = _drive(monkeypatch, body, cancel_after=0.2,
                      release_error=RuntimeError("late"), outcome=outcome)
    assert (released, closed, outcome) == ([1], [1], ["stopped"])


def test_a_cancellation_while_closing_is_not_swallowed(monkeypatch):
    # The upstream broke, and the stop came while its session was being released:
    # the stop wins (the old helper caught BaseException and reported the error).
    outcome = []

    async def body():
        yield _frame("hi")
        raise ConnectionResetError("upstream went away")

    released = _drive(monkeypatch, body, release_error=asyncio.CancelledError(),
                      outcome=outcome)
    assert (released, outcome) == ([1], ["stopped"])


def test_an_upstream_error_is_not_masked_by_a_failed_release(monkeypatch):
    def run(release_error):
        outcome = []

        async def body():
            yield _frame("hi")
            raise ConnectionResetError("upstream went away")

        released = _drive(monkeypatch, body, release_error=release_error, outcome=outcome)
        return released, outcome

    # The upstream's own error is the one reported, whether or not the release fails.
    assert run(None) == ([1], ["error: upstream went away"])
    assert run(RuntimeError("late")) == ([1], ["error: upstream went away"])


def _tool_response(chunks, closed, released):
    async def body():
        try:
            for chunk in chunks:
                if chunk is None:  # the upstream goes quiet
                    await asyncio.Event().wait()
                yield chunk
        finally:
            closed.append(1)

    async def release():
        released.append(1)

    return StreamingResponse(body(), background=BackgroundTask(release))


def test_function_calling_reply_releases_once_when_read_to_the_end():
    closed, released = [], []
    chunk = json.dumps({"choices": [{"message": {"content": '{"name": "t"}'}}]}).encode()
    response = _tool_response([chunk], closed, released)
    content = asyncio.run(middleware._function_calling_response_content(response))
    assert (content, closed, released) == ('{"name": "t"}', [1], [1])
    assert response.background is None


def test_function_calling_reply_releases_when_parsing_fails():
    import pytest

    closed, released = [], []
    response = _tool_response([b"not json", b"never read"], closed, released)
    with pytest.raises(json.JSONDecodeError):
        asyncio.run(middleware._function_calling_response_content(response))
    assert (closed, released) == ([1], [1])


def test_function_calling_reply_releases_when_cancelled():
    closed, released = [], []
    chunk = json.dumps({"choices": [{"message": {"content": "x"}}]}).encode()
    response = _tool_response([chunk, None], closed, released)

    async def scenario():
        task = asyncio.ensure_future(middleware._function_calling_response_content(response))
        await asyncio.sleep(0.05)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            return "cancelled"
        return "returned"

    assert asyncio.run(scenario()) == "cancelled"
    assert (closed, released) == ([1], [1])


def _pipe_stream(monkeypatch, body, released):
    from open_webui import functions

    async def release():
        released.append(1)

    async def pipe(body):
        return StreamingResponse(body_gen(), background=BackgroundTask(release))

    body_gen = body
    module = SimpleNamespace(pipe=pipe)
    monkeypatch.setattr(functions.Models, "get_model_by_id", lambda _id: None)
    monkeypatch.setattr(functions, "validate_tool_ids_access", lambda *a, **k: None)
    monkeypatch.setattr(functions, "get_tools", lambda *a, **k: {})
    monkeypatch.setattr(functions, "get_function_module_by_id", lambda _r, _id: module)
    user = SimpleNamespace(id="u1", email="u@x", name="U", role="user")
    request = SimpleNamespace(state=SimpleNamespace())

    async def make():
        return await functions.generate_function_chat_completion(
            request, {"model": "pipe", "stream": True, "messages": []}, user, {})

    return asyncio.run(make())


def test_pipe_stream_releases_once_when_forwarded_to_the_end(monkeypatch):
    released = []

    async def body():
        yield "data: a\n\n"
        yield "data: b\n\n"

    response = _pipe_stream(monkeypatch, body, released)

    async def read():
        return [x async for x in response.body_iterator]

    assert asyncio.run(read()) == ["data: a\n\n", "data: b\n\n"]
    assert released == [1]


def test_pipe_stream_releases_when_the_reader_closes_it_early(monkeypatch):
    released, closed = [], []

    async def body():
        try:
            yield "data: a\n\n"
            await asyncio.Event().wait()
        finally:
            closed.append(1)

    response = _pipe_stream(monkeypatch, body, released)

    async def read_one_then_close():
        iterator = response.body_iterator
        first = await iterator.__anext__()
        await iterator.aclose()  # GeneratorExit runs the release and ends cleanly
        return first

    assert asyncio.run(read_one_then_close()) == "data: a\n\n"
    assert (closed, released) == ([1], [1])


def test_pipe_stream_releases_and_reports_an_upstream_error(monkeypatch):
    released = []

    async def body():
        yield "data: a\n\n"
        raise ConnectionResetError("upstream went away")

    response = _pipe_stream(monkeypatch, body, released)

    async def read():
        return [x async for x in response.body_iterator]

    out = asyncio.run(read())
    assert out[0] == "data: a\n\n" and "upstream went away" in out[1]
    assert released == [1]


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
