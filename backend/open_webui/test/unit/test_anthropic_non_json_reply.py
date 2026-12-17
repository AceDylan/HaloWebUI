"""A Claude-route reply that is not JSON (an empty body, an HTML error page) used to
raise JSONDecodeError before the status was looked at: no retry with the next API
key, no upstream error, and a 200 like that was no answer either (12-12: two title
generations failed this way)."""

import asyncio
import json
import pathlib
import sys
from contextlib import asynccontextmanager
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import anthropic as anthropic_router  # noqa: E402
from open_webui.utils.api_key_pool import ApiKeyAttempt  # noqa: E402

_HTML = "<html><body><h1>502 Bad Gateway</h1></body></html>"
_MESSAGE = {
    "id": "msg_1",
    "type": "message",
    "role": "assistant",
    "model": "claude-sonnet-4-5",
    "content": [{"type": "text", "text": "标题：测试"}],
    "stop_reason": "end_turn",
    "usage": {"input_tokens": 3, "output_tokens": 4},
}


class _Response:
    """Like aiohttp's: json() raises on a body that is not JSON, returns None on an empty one."""

    def __init__(self, status: int, body: str):
        self.status = status
        self._body = body

    async def json(self, content_type=None):

        return json.loads(self._body) if self._body.strip() else None

    async def text(self, errors="strict"):
        return self._body


class _Session:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False


def _complete(monkeypatch, *replies):
    calls = []
    replies = list(replies)

    @asynccontextmanager
    async def fake_post(session, url, *, json_data, headers, max_redirects=5):
        calls.append(url)
        status, body = replies.pop(0)
        yield _Response(status, body)

    attempts = [
        ApiKeyAttempt(key=f"test-{i}", id=f"k{i}", label=f"Key {i + 1}", index=i, attempt=i + 1, total=2)
        for i in range(2)
    ]
    monkeypatch.setattr(anthropic_router, "_post_preserve_method", fake_post)
    monkeypatch.setattr(anthropic_router.aiohttp, "ClientSession", lambda *a, **k: _Session())
    monkeypatch.setattr(anthropic_router, "get_api_key_attempts", lambda **_k: attempts)
    monkeypatch.setattr(anthropic_router, "Models", SimpleNamespace(get_model_by_id=lambda _id: None))
    monkeypatch.setattr(
        anthropic_router,
        "_resolve_connection_by_model_id",
        lambda *_a, **_k: (0, "https://claude.example/v1", "test-0", {}),
    )

    request = SimpleNamespace(
        state=SimpleNamespace(MODELS={}, connection_user=None),
        app=SimpleNamespace(state=SimpleNamespace(MODELS={}, config=SimpleNamespace())),
        headers={},
    )
    user = SimpleNamespace(id="user-1", role="admin", email="u@example.com", name="U")
    form = {
        "model": "claude-sonnet-4-5",
        "stream": False,
        "messages": [{"role": "user", "content": "起个标题"}],
    }
    result = asyncio.run(
        anthropic_router.generate_chat_completion(request, form, user=user, bypass_filter=True)
    )
    return result, calls


@pytest.mark.parametrize("body", [_HTML, ""])
def test_non_json_error_reply_retries_with_the_next_key(monkeypatch, body):
    result, calls = _complete(monkeypatch, (502, body), (200, json.dumps(_MESSAGE)))

    assert len(calls) == 2
    assert result["choices"][0]["message"]["content"] == "标题：测试"


def test_non_json_error_reply_on_the_last_key_is_the_upstream_error(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        _complete(monkeypatch, (502, _HTML), (503, _HTML))

    assert exc.value.status_code == 503
    assert "Anthropic upstream error (503)" in exc.value.detail
    assert "502 Bad Gateway" in exc.value.detail


@pytest.mark.parametrize("body", [_HTML, ""])
def test_ok_status_with_a_non_json_body_is_a_bad_gateway(monkeypatch, body):
    with pytest.raises(HTTPException) as exc:
        _complete(monkeypatch, (200, body))

    assert exc.value.status_code == 502
    assert "non-JSON reply (status 200)" in exc.value.detail
    assert "claude.example" in exc.value.detail
