"""Ordinary streamed replies push coalesced snapshots, and end exactly as before."""

import asyncio
import json
import pathlib
import sys
from types import SimpleNamespace

import pytest
from starlette.responses import StreamingResponse

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.utils import middleware  # noqa: E402


def _frame(delta, finish_reason=None, **extra):
    event = {"choices": [{"delta": delta, "finish_reason": finish_reason, "index": 0}], **extra}
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode()


def _run(monkeypatch, frames, *, interval=0.15, pauses=None, realtime_save=False):
    """Stream ``frames`` through process_chat_response; returns (events, upserts)."""
    events, upserts, created = [], [], {}
    pauses = pauses or {}

    async def body():
        for index, frame in enumerate(frames):
            if index in pauses:
                await asyncio.sleep(pauses[index])
            yield frame
        yield b"data: [DONE]\n\n"

    async def fake_event_emitter(event):
        events.append(json.loads(json.dumps(event)))

    async def passthrough_filters(**kwargs):
        return kwargs["form_data"], {}

    def fake_create_task(coroutine, id=None, *, blocks_completion=True, **_kwargs):
        created["coroutine"] = coroutine
        return "task-1", SimpleNamespace()

    monkeypatch.setattr(middleware, "STREAM_SNAPSHOT_INTERVAL_SECONDS", interval)
    monkeypatch.setattr(middleware, "ENABLE_REALTIME_CHAT_SAVE", realtime_save)
    monkeypatch.setattr(middleware, "get_event_emitter", lambda _metadata: fake_event_emitter)
    monkeypatch.setattr(middleware, "get_event_call", lambda _metadata: object())
    monkeypatch.setattr(middleware, "get_sorted_filters", lambda _model: [])
    monkeypatch.setattr(middleware, "process_filter_functions", passthrough_filters)
    monkeypatch.setattr(middleware, "create_task", fake_create_task)
    monkeypatch.setattr(middleware, "set_current_task_blocks_completion", lambda _value: True)
    monkeypatch.setattr(
        middleware.Chats,
        "upsert_message_to_chat_by_id_and_message_id",
        lambda _chat, _message, payload, **_k: upserts.append(json.loads(json.dumps(payload))),
    )
    request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                WEBUI_NAME="Halo WebUI",
                config=SimpleNamespace(
                    ENABLE_CHAT_RESPONSE_BASE64_IMAGE_URL_CONVERSION=False,
                    WEBUI_URL="http://localhost",
                ),
            )
        )
    )
    user = SimpleNamespace(id="user-1", email="u@example.com", name="User", role="user")
    metadata = {"session_id": "s-1", "chat_id": "chat-1", "message_id": "a-1", "features": {}}
    ref = "modelref::openai::personal::id:c153e2d2::glm-chat"
    asyncio.run(
        middleware.process_chat_response(
            request,
            StreamingResponse(body(), media_type="text/event-stream"),
            {"model": ref, "messages": [{"role": "user", "content": "hi"}]},
            user,
            metadata,
            {"id": ref, "name": "glm-chat"},
            [],
            {},
        )
    )
    asyncio.run(created["coroutine"])
    return events, upserts


def _completions(events):
    return [e["data"] for e in events if e.get("type") == "chat:completion"]


def _snapshots(events):
    return [d["content"] for d in _completions(events) if "content" in d and not d.get("done")]


def _long_reply(n=200):
    return (
        [_frame({"reasoning_content": f"思考{i} "}) for i in range(20)]
        + [_frame({"content": f"字{i} "}) for i in range(n)]
        + [_frame({}, finish_reason="stop")]
    )


def test_a_fast_stream_pushes_far_fewer_snapshots_and_ends_the_same(monkeypatch):
    frames = _long_reply()
    unthrottled, unthrottled_saves = _run(monkeypatch, frames, interval=0)
    throttled, throttled_saves = _run(monkeypatch, frames)

    # every delta used to be a push; now the burst is coalesced
    assert len(_snapshots(unthrottled)) >= 200
    assert len(_snapshots(throttled)) < 20
    # the final push and everything saved are exactly what they were
    final = [d for d in _completions(throttled) if d.get("done")][-1]
    before = [d for d in _completions(unthrottled) if d.get("done")][-1]
    assert {k: v for k, v in final.items() if k != "completedAt"} == {
        k: v for k, v in before.items() if k != "completedAt"
    }
    strip = lambda saves: [{k: v for k, v in s.items() if k != "completedAt"} for s in saves]
    assert strip(throttled_saves) == strip(unthrottled_saves)
    # the last snapshot before the final one already holds the whole streamed text
    assert _snapshots(throttled)[-1] == _snapshots(unthrottled)[-1]


def test_the_first_token_and_each_new_block_go_out_at_once(monkeypatch):
    events, _ = _run(monkeypatch, _long_reply(5))
    snaps = _snapshots(events)
    assert "思考0" in snaps[0]  # the very first delta was pushed, not held back
    # the first answer token (a new text block after the thinking) was not held back either
    first_answer = next(s for s in snaps if "字0" in s)
    assert "字1" not in first_answer


def test_a_pause_in_the_stream_still_shows_what_arrived(monkeypatch):
    frames = [_frame({"content": "甲"}), _frame({"content": "乙"}), _frame({"content": "丙"}),
              _frame({}, finish_reason="stop")]
    # 乙 arrives right after 甲 (coalesced); then the model is silent for half a second
    events, _ = _run(monkeypatch, frames, pauses={2: 0.5})
    snaps = _snapshots(events)
    # 乙 was pushed by the timer while waiting, before 丙 arrived
    assert any("乙" in s and "丙" not in s for s in snaps)


def test_a_tool_call_flushes_the_waiting_text_first(monkeypatch):
    tool_delta = {"tool_calls": [{"index": 0, "id": "c1", "type": "function",
                                  "function": {"name": "search_web", "arguments": "{}"}}]}
    frames = [_frame({"content": "先查一下。"}), _frame({"content": "马上。"}),
              _frame(tool_delta), _frame({}, finish_reason="tool_calls")]
    events, _ = _run(monkeypatch, frames)
    completions = _completions(events)
    tool_index = next(i for i, d in enumerate(completions) if "choices" in d
                      and d["choices"][0]["delta"].get("tool_calls"))
    assert any("马上。" in d.get("content", "") for d in completions[:tool_index])


def test_realtime_save_still_stores_the_latest_text(monkeypatch):
    frames = [_frame({"content": f"{i}"}) for i in range(50)] + [_frame({}, finish_reason="stop")]
    _events, saves = _run(monkeypatch, frames, realtime_save=True)
    streamed = [s["content"] for s in saves if set(s) == {"content"}]
    assert streamed and len(streamed) < 50
    assert streamed[-1].endswith("49")


def test_finished_tool_batches_are_rendered_once():
    calls = []
    original = middleware._tool_calls_display_with_results

    def counting(tool_calls, results):
        calls.append(1)
        return original(tool_calls, results)

    block = {
        "type": "tool_calls",
        "content": [{"id": "c1", "function": {"name": "search_web", "arguments": '{"q": "x"}'}}],
        "results": [{"tool_call_id": "c1", "content": "<结果>" * 1000}],
    }
    cache = {}
    middleware._tool_calls_display_with_results = counting
    try:
        first = middleware._cached_tool_calls_display(block, cache)
        for _ in range(50):
            assert middleware._cached_tool_calls_display(block, cache) == first
        assert len(calls) == 1
        # a block whose results change is rendered again
        block["results"] = block["results"] + [{"tool_call_id": "c2", "content": "y"}]
        middleware._cached_tool_calls_display(block, cache)
        assert len(calls) == 2
    finally:
        middleware._tool_calls_display_with_results = original
    assert first == original(block["content"], block["results"][:1])
    assert 'done="true"' in first and "&lt;\\u7ed3" in first


def test_the_throttle_never_sends_an_older_snapshot_after_a_newer_one():
    sent = []
    state = {"text": ""}

    async def emit(payload):
        await asyncio.sleep(0)  # yield inside the send, as a socket emit does
        sent.append(payload["content"])

    async def scenario():
        throttle = middleware.StreamSnapshotThrottle(
            emit=emit, build=lambda: {"content": state["text"]}, save=lambda _c: None,
            interval=0.02,
        )
        for i in range(60):
            state["text"] += str(i % 10)
            await throttle.send({}, snapshot=True, throttle=True, key=1)
            await asyncio.sleep(0.001)
        await throttle.close()

    asyncio.run(scenario())
    assert sent[-1] == state["text"]
    assert all(len(a) <= len(b) for a, b in zip(sent, sent[1:]))
