import asyncio

import aiohttp
import pytest
from open_webui.retrieval import runtime
from open_webui.retrieval.web import utils


def test_firecrawl_loader_without_the_package_downloads_pages_itself(monkeypatch):
    monkeypatch.setattr(utils, "_firecrawl_package_available", lambda: False)

    loader = utils.get_web_loader(["https://example.com/a"], loader_engine="firecrawl")

    assert isinstance(loader, utils.SafeWebBaseLoader)


def test_firecrawl_is_reported_unavailable_without_the_package(monkeypatch):
    monkeypatch.setattr(
        runtime, "_module_available", lambda name: name != "firecrawl"
    )

    assert runtime.get_runtime_capabilities()["firecrawl_available"] is False


def test_safe_web_loader_sets_short_timeout_and_skips_retries_on_timeout(monkeypatch):
    seen_timeouts = []
    attempts = []

    class FakeSession:
        def __init__(self, *, trust_env=False, timeout=None):
            seen_timeouts.append(timeout)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def get(self, url, **kwargs):
            attempts.append(url)
            raise aiohttp.ConnectionTimeoutError(f"Connection timeout to host {url}")

    monkeypatch.setattr(utils.aiohttp, "ClientSession", FakeSession)
    loader = utils.SafeWebBaseLoader(web_paths=["https://dead.example/a"])

    with pytest.raises(aiohttp.ConnectionTimeoutError):
        asyncio.run(loader._fetch("https://dead.example/a", cooldown=0))

    assert seen_timeouts == [utils.SAFE_WEB_FETCH_TIMEOUT]
    assert seen_timeouts[0].total == 15
    assert seen_timeouts[0].sock_connect == 5
    assert seen_timeouts[0].sock_read == 10
    assert attempts == ["https://dead.example/a"]


def test_safe_web_loader_retries_transient_connection_error_once(monkeypatch):
    attempts = []

    class FakeResponse:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def raise_for_status(self):
            pass

        async def text(self):
            return "ok"

    class FakeSession:
        def __init__(self, *, trust_env=False, timeout=None):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def get(self, url, **kwargs):
            attempts.append(url)
            if len(attempts) == 1:
                raise aiohttp.ClientConnectionError("connection reset")
            return FakeResponse()

    monkeypatch.setattr(utils.aiohttp, "ClientSession", FakeSession)
    loader = utils.SafeWebBaseLoader(web_paths=["https://flaky.example/a"])

    assert asyncio.run(loader._fetch("https://flaky.example/a", cooldown=0)) == "ok"
    assert len(attempts) == 2


def test_safe_web_loader_fetch_all_cancels_child_tasks_on_timeout():
    started = []
    cancelled = []

    loader = utils.SafeWebBaseLoader(
        web_paths=["https://a.example", "https://b.example", "https://c.example"],
        requests_per_second=2,
    )

    async def slow_fetch(url):
        started.append(url)
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            cancelled.append(url)
            raise

    loader._fetch = slow_fetch

    async def run():
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(
                loader.fetch_all(loader.web_paths), timeout=0.05
            )
        # No lingering tasks left in the loop after wait_for returns.
        current = asyncio.current_task()
        assert [t for t in asyncio.all_tasks() if t is not current and not t.done()] == []

    asyncio.run(run())
    assert len(started) == 2
    assert set(cancelled) == set(started)
