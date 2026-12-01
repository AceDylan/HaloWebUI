"""Request ids in responses and log lines, readiness, client error reports."""

import asyncio
import importlib
import logging
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from open_webui.utils import log_context


def _app():
    app = FastAPI()
    seen = {}

    @app.get("/x")
    def x():
        seen["prefix"] = log_context.log_context_prefix()
        return {"ok": True}

    app.add_middleware(log_context.RequestIdMiddleware)
    return TestClient(app), seen


def test_every_response_carries_a_request_id_and_its_log_lines_do_too():
    client, seen = _app()
    first = client.get("/x").headers["x-request-id"]
    second = client.get("/x").headers["x-request-id"]
    assert first and second and first != second
    assert seen["prefix"] == f"[req={second}] "
    # a caller's own id is kept when sane, replaced when not
    assert client.get("/x", headers={"X-Request-ID": "trace-12345678"}).headers["x-request-id"] == "trace-12345678"
    assert client.get("/x", headers={"X-Request-ID": "bad id\nx"}).headers["x-request-id"] != "bad id\nx"
    # nothing leaks into the next request's context
    assert log_context.request_id_var.get() is None


def test_chat_and_run_join_the_prefix_and_the_log_format():
    from open_webui.utils import logger as halo_logger

    async def scenario():
        log_context.request_id_var.set("r1")
        log_context.bind_chat("chat-9")
        log_context.bind_run("run-3")
        record = {"extra": {"user": "u"}}
        halo_logger._add_log_context(record)
        return record

    record = asyncio.run(scenario())
    assert record["extra"]["log_ctx"] == "[req=r1 chat=chat-9 run=run-3] "
    fmt = halo_logger.stdout_format(record)
    assert "{extra[log_ctx]}" in fmt
    assert "log_ctx" not in record["extra"]["extra_json"]


@pytest.fixture
def main_module():
    return importlib.import_module("open_webui.main")


def test_readiness_reports_the_database_and_hermes_separately(main_module, monkeypatch):
    monkeypatch.setattr(main_module, "_database_ping", lambda: None)

    async def hermes_down():
        return {"hermes": "error", "hermes_ms": 3000}

    monkeypatch.setattr(main_module, "_hermes_ready", hermes_down)
    response = asyncio.run(main_module.healthcheck_ready())
    assert response.status_code == 200  # Hermes down never fails it
    assert b'"database":"ok"' in response.body and b'"hermes":"error"' in response.body

    def broken():
        raise RuntimeError("database is locked")

    monkeypatch.setattr(main_module, "_database_ping", broken)
    response = asyncio.run(main_module.healthcheck_ready())
    assert response.status_code == 503 and b'"database":"error"' in response.body


def test_liveness_does_not_touch_hermes_or_the_database(main_module):
    assert asyncio.run(main_module.healthcheck()) == {"status": True}


def test_the_hermes_health_url_comes_from_the_gateway_connection(main_module, monkeypatch):
    monkeypatch.delenv("HERMES_HEALTH_URL", raising=False)
    monkeypatch.setattr(main_module.app.state.config, "OPENAI_API_BASE_URLS",
                        ["http://host.docker.internal:8642/v1/chat/completions"], raising=False)
    import open_webui.utils.hermes_agent as hermes_agent

    monkeypatch.setattr(hermes_agent, "HERMES_AGENT_BASE_URL", "")
    assert main_module._hermes_health_url() == "http://host.docker.internal:8642/health"
    monkeypatch.setenv("HERMES_HEALTH_URL", "http://hermes:9/health")
    assert main_module._hermes_health_url() == "http://hermes:9/health"


def _client_error_client(monkeypatch):
    from open_webui.routers import utils as utils_router
    from open_webui.utils.auth import get_verified_user

    monkeypatch.setattr(utils_router, "_client_error_counts", {})
    app = FastAPI()
    app.include_router(utils_router.router, prefix="/api/v1/utils")
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id="u1", role="user")
    return TestClient(app), utils_router


def test_a_client_error_is_one_warning_without_query_strings(monkeypatch):
    client, utils_router = _client_error_client(monkeypatch)
    lines = []

    class Collect(logging.Handler):
        def emit(self, record):
            lines.append(record.getMessage())

    handler = Collect(level=logging.WARNING)
    utils_router.log.addHandler(handler)
    try:
        response = client.post("/api/v1/utils/client-error", json={
            "message": "TypeError: x is undefined",
            "stack": "TypeError: x is undefined\n    at a (app.js:1:2)\n" + "    at b\n" * 40,
            "route": "/c/abc?q=我的私密搜索#frag",
            "version": "0.6.5+ebdf7ba2",
        })
    finally:
        utils_router.log.removeHandler(handler)
    assert response.status_code == 200
    assert len(lines) == 1
    line = lines[0]
    assert "route=/c/abc " in line and "私密" not in line
    assert line.count(" | ") <= utils_router.CLIENT_ERROR_STACK_LINES - 1
    assert "version=0.6.5+ebdf7ba2" in line and "TypeError: x is undefined" in line


def test_client_error_reports_are_rate_limited_and_bounded(monkeypatch):
    client, utils_router = _client_error_client(monkeypatch)
    codes = [client.post("/api/v1/utils/client-error", json={"message": "e"}).status_code
             for _ in range(utils_router.CLIENT_ERROR_LIMIT_PER_MINUTE + 3)]
    assert codes[: utils_router.CLIENT_ERROR_LIMIT_PER_MINUTE] == [200] * utils_router.CLIENT_ERROR_LIMIT_PER_MINUTE
    assert set(codes[utils_router.CLIENT_ERROR_LIMIT_PER_MINUTE:]) == {429}
    assert client.post("/api/v1/utils/client-error", json={"message": "x" * 5000}).status_code == 422
