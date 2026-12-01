"""Per-request / per-reply ids carried into every log line.

Each HTTP request gets an id (the caller's ``X-Request-ID`` when it is a sane token,
else a new one), answered back in the ``X-Request-ID`` response header. The chat a
request or a reply works on and the Hermes run behind it are bound as they become
known. All three live in context variables, so a background task started from the
request (a streamed reply) keeps them, and utils/logger.py writes them as
``[req=… chat=… run=…]`` in front of every message.
"""

import re
import uuid
from contextvars import ContextVar
from typing import Optional

request_id_var: ContextVar[Optional[str]] = ContextVar("halo_request_id", default=None)
chat_id_var: ContextVar[Optional[str]] = ContextVar("halo_chat_id", default=None)
run_id_var: ContextVar[Optional[str]] = ContextVar("halo_run_id", default=None)

REQUEST_ID_HEADER = "X-Request-ID"
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{8,64}$")


def new_request_id(incoming: Optional[str] = None) -> str:
    """The caller's id when it is a sane token, else a fresh one."""
    if incoming and _REQUEST_ID_RE.match(incoming):
        return incoming
    return uuid.uuid4().hex[:16]


def bind_chat(chat_id: Optional[str]) -> None:
    if chat_id:
        chat_id_var.set(str(chat_id)[:64])


def bind_run(run_id: Optional[str]) -> None:
    if run_id:
        run_id_var.set(str(run_id)[:64])


def log_context_prefix() -> str:
    """``"[req=… chat=… run=…] "`` with what is known, ``""`` without anything."""
    parts = [
        f"{name}={value}"
        for name, value in (
            ("req", request_id_var.get()),
            ("chat", chat_id_var.get()),
            ("run", run_id_var.get()),
        )
        if value
    ]
    return f"[{' '.join(parts)}] " if parts else ""


class RequestIdMiddleware:
    """Pure ASGI (streamed responses pass through untouched): sets the request id for
    the request and returns it in ``X-Request-ID``."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        incoming = None
        for name, value in scope.get("headers") or []:
            if name == b"x-request-id":
                incoming = value.decode("latin-1", "replace").strip()
                break
        request_id = new_request_id(incoming)
        token = request_id_var.set(request_id)
        chat_token = chat_id_var.set(None)
        run_token = run_id_var.set(None)

        async def send_with_id(message):
            if message.get("type") == "http.response.start":
                headers = [
                    (k, v) for k, v in message.get("headers", []) if k.lower() != b"x-request-id"
                ]
                headers.append((b"x-request-id", request_id.encode("latin-1")))
                message = {**message, "headers": headers}
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        finally:
            request_id_var.reset(token)
            chat_id_var.reset(chat_token)
            run_id_var.reset(run_token)
