"""HaloClaw reads streamed replies itself, so it must run the StreamingResponse's
BackgroundTask (which closes the provider route's aiohttp response and session)."""

import asyncio
import json
import pathlib
import sys

from starlette.background import BackgroundTask
from starlette.responses import StreamingResponse

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.haloclaw.dispatcher import _extract_response_text  # noqa: E402
from open_webui.haloclaw.tool_executor import _extract_message  # noqa: E402


def _chunk(text):
    payload = {"choices": [{"delta": {"content": text}}]}
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode()


def _response(fail_midway, released):
    async def body():
        yield _chunk("你好")
        if fail_midway:
            raise RuntimeError("upstream dropped")
        yield _chunk("世界")
        yield b"data: [DONE]\n\n"

    async def cleanup_response():  # routers/openai.py closes the aiohttp response and session here
        released.append(True)

    return StreamingResponse(
        body(), media_type="text/event-stream", background=BackgroundTask(cleanup_response)
    )


def _run(extract, fail_midway):
    released = []
    response = _response(fail_midway, released)
    try:
        outcome = asyncio.run(extract(response))
    except RuntimeError as e:
        outcome = e
    return outcome, released, response.background


def test_tool_loop_message_releases_the_upstream_stream():
    message, released, background = _run(_extract_message, fail_midway=False)
    assert message["content"] == "你好世界"
    assert released == [True] and background is None

    error, released, background = _run(_extract_message, fail_midway=True)
    assert isinstance(error, RuntimeError)
    assert released == [True] and background is None


def test_dispatcher_reply_text_releases_the_upstream_stream():
    text, released, background = _run(_extract_response_text, fail_midway=False)
    assert text == "你好世界"
    assert released == [True] and background is None

    error, released, background = _run(_extract_response_text, fail_midway=True)
    assert isinstance(error, RuntimeError)
    assert released == [True] and background is None
