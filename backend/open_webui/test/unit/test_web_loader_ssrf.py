import asyncio
from types import SimpleNamespace

import pytest
from open_webui.retrieval.web import utils
from open_webui.utils.safe_image_fetch import is_public_address


@pytest.fixture(autouse=True)
def local_fetch_off(monkeypatch):
    monkeypatch.setattr(utils, "ENABLE_RAG_LOCAL_WEB_FETCH", False)


def _resolve_to(monkeypatch, table):
    def fake_resolve(hostname):
        addresses = table[hostname]
        return (
            [a for a in addresses if ":" not in a],
            [a for a in addresses if ":" in a],
        )

    monkeypatch.setattr(utils, "resolve_hostname", fake_resolve)


@pytest.mark.parametrize(
    "address",
    ["127.0.0.1", "10.0.0.5", "172.17.0.1", "169.254.169.254", "100.64.0.1",
     "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "0.0.0.0", "not-an-ip"],
)
def test_internal_addresses_are_not_public(address):
    assert is_public_address(address) is False


def test_public_addresses_are_public():
    assert is_public_address("93.184.216.34") is True
    assert is_public_address("2606:2800:220:1:248:1893:25c8:1946") is True


@pytest.mark.parametrize("address", ["::1", "fd00::1", "100.100.1.1"])
def test_validate_url_refuses_internal_ipv6_and_shared_space(monkeypatch, address):
    _resolve_to(monkeypatch, {"evil.example": [address]})
    with pytest.raises(ValueError):
        utils.validate_url("https://evil.example/page")


def test_validate_url_allows_internal_when_local_fetch_is_on(monkeypatch):
    monkeypatch.setattr(utils, "ENABLE_RAG_LOCAL_WEB_FETCH", True)
    _resolve_to(monkeypatch, {"intranet.example": ["10.0.0.5"]})
    assert utils.validate_url("https://intranet.example/") is True


class _Response:
    def __init__(self, status=200, location=None, body="ok"):
        self.status = status
        self.headers = {"Location": location} if location else {}
        self._body = body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    def raise_for_status(self):
        pass

    async def text(self):
        return self._body


def _session(routes, seen):
    class FakeSession:
        def __init__(self, *, trust_env=False, timeout=None):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def get(self, url, **kwargs):
            seen.append((url, kwargs.get("allow_redirects")))
            return routes[url]

    return FakeSession


def test_async_fetch_follows_a_redirect_to_a_public_page(monkeypatch):
    _resolve_to(monkeypatch, {"a.example": ["93.184.216.34"], "b.example": ["93.184.216.35"]})
    seen = []
    routes = {
        "https://a.example/x": _Response(302, "https://b.example/y"),
        "https://b.example/y": _Response(200, body="landed"),
    }
    monkeypatch.setattr(utils.aiohttp, "ClientSession", _session(routes, seen))
    loader = utils.SafeWebBaseLoader(web_paths=["https://a.example/x"])

    assert asyncio.run(loader._fetch("https://a.example/x", cooldown=0)) == "landed"
    assert seen == [("https://a.example/x", False), ("https://b.example/y", False)]


def test_async_fetch_refuses_a_redirect_into_the_host(monkeypatch):
    _resolve_to(monkeypatch, {"a.example": ["93.184.216.34"], "127.0.0.1": ["127.0.0.1"]})
    seen = []
    routes = {"https://a.example/x": _Response(302, "http://127.0.0.1:8642/v1/runs")}
    monkeypatch.setattr(utils.aiohttp, "ClientSession", _session(routes, seen))
    loader = utils.SafeWebBaseLoader(web_paths=["https://a.example/x"])

    with pytest.raises(ValueError):
        asyncio.run(loader._fetch("https://a.example/x", cooldown=0))
    assert seen == [("https://a.example/x", False)]


def test_async_fetch_resolves_relative_redirects_and_caps_hops(monkeypatch):
    _resolve_to(monkeypatch, {"a.example": ["93.184.216.34"]})
    seen = []

    class Loop(dict):
        def __getitem__(self, url):
            return _Response(301, "/again")

    monkeypatch.setattr(utils.aiohttp, "ClientSession", _session(Loop(), seen))
    loader = utils.SafeWebBaseLoader(web_paths=["https://a.example/x"])

    with pytest.raises(ValueError, match="Too many redirects"):
        asyncio.run(loader._fetch("https://a.example/x", cooldown=0))
    assert seen[1][0] == "https://a.example/again"
    assert len(seen) == utils.MAX_WEB_REDIRECTS + 1


def test_sync_session_checks_redirects_before_following(monkeypatch):
    _resolve_to(monkeypatch, {"169.254.169.254": ["169.254.169.254"]})
    loader = utils.SafeWebBaseLoader(web_paths=["https://a.example/x"])
    assert loader._guard_redirect in loader.session.hooks["response"]
    assert loader.session.max_redirects == utils.MAX_WEB_REDIRECTS

    redirect = SimpleNamespace(
        is_redirect=True,
        url="https://a.example/x",
        headers={"Location": "http://169.254.169.254/latest/meta-data"},
    )
    with pytest.raises(ValueError):
        loader._guard_redirect(redirect)

    plain = SimpleNamespace(is_redirect=False, url="https://a.example/x", headers={})
    assert loader._guard_redirect(plain) is plain


def test_redirects_to_other_schemes_are_refused():
    with pytest.raises(ValueError):
        utils.checked_redirect_target("https://a.example/x", "file:///etc/passwd")
