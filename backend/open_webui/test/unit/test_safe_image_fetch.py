"""Images fetched from a URL a model or a provider chose: never with the person's
session token, provider keys only to the provider, never from internal addresses."""

import inspect
from types import SimpleNamespace

import pytest

from open_webui.utils import safe_image_fetch
from open_webui.utils.safe_image_fetch import UnsafeImageUrl, fetch_image


class _Response:
    def __init__(self, status=200, headers=None, body=b"\x89PNG..."):
        self.status = status
        self.headers = headers if headers is not None else {"Content-Type": "image/png"}
        self.body = body

    def read(self, amount, decode_content=True):
        return self.body[:amount]

    def release_conn(self):
        pass


@pytest.fixture
def network(monkeypatch):
    """Fake DNS and HTTP: records every request (address, headers) made."""
    dns = {"img.example.com": "93.184.216.34", "cdn.example.net": "151.101.1.1",
           "rebind.example.com": "10.0.0.7", "provider.internal": "172.18.0.9"}
    pages = {}
    sent = []

    def getaddrinfo(host, port, type=None):
        if host not in dns:
            raise safe_image_fetch.socket.gaierror("unknown")
        return [(2, 1, 6, "", (dns[host], port))]

    class _Pool:
        def __init__(self, address, port=None, **kwargs):
            self.address = address
            self.kwargs = kwargs

        def urlopen(self, method, target, headers=None, **kwargs):
            sent.append({"address": self.address, "host": headers.get("Host"), "headers": headers,
                         "target": target, "tls_host": self.kwargs.get("server_hostname")})
            return pages.get((headers.get("Host"), target), _Response(404, {}))

        def close(self):
            pass

    monkeypatch.setattr(safe_image_fetch.socket, "getaddrinfo", getaddrinfo)
    monkeypatch.setattr(safe_image_fetch.urllib3, "HTTPSConnectionPool", _Pool)
    monkeypatch.setattr(safe_image_fetch.urllib3, "HTTPConnectionPool", _Pool)
    return SimpleNamespace(dns=dns, pages=pages, sent=sent)


def test_an_outside_image_is_fetched_without_credentials(network):
    network.pages[("img.example.com", "/a.png?x=1")] = _Response()
    data, mime = fetch_image("https://img.example.com/a.png?x=1",
                             headers={"Authorization": "Bearer provider-key"},
                             trusted_origins=["https://api.provider.example/v1"])
    assert (data, mime) == (b"\x89PNG...", "image/png")
    request = network.sent[0]
    assert "Authorization" not in request["headers"]
    # connected to the address that was checked, TLS still verified for the name
    assert request["address"] == "93.184.216.34" and request["tls_host"] == "img.example.com"


def test_the_provider_key_goes_only_to_the_providers_own_origin(network):
    network.dns["api.provider.example"] = "8.8.4.4"
    network.pages[("api.provider.example", "/files/1.png")] = _Response()
    fetch_image("https://api.provider.example/files/1.png",
                headers={"Authorization": "Bearer provider-key"},
                trusted_origins=["https://api.provider.example/v1"])
    assert network.sent[0]["headers"]["Authorization"] == "Bearer provider-key"


@pytest.mark.parametrize("url", [
    "http://rebind.example.com/x.png",   # a name that resolves inside
    "http://127.0.0.1:3000/api/v1/files/x/content",
    "http://[::1]/x.png",
    "http://169.254.169.254/latest/meta-data",
    "file:///etc/passwd",
])
def test_internal_and_non_http_addresses_are_refused(network, url):
    network.dns.update({"127.0.0.1": "127.0.0.1", "::1": "::1", "169.254.169.254": "169.254.169.254"})
    with pytest.raises(UnsafeImageUrl):
        fetch_image(url)
    assert network.sent == []


def test_an_admin_configured_internal_origin_is_allowed(network):
    network.pages[("provider.internal:8188", "/view?filename=a.png")] = _Response()
    fetch_image("http://provider.internal:8188/view?filename=a.png",
                headers={"Authorization": "Bearer comfy"},
                trusted_origins=["http://provider.internal:8188"])
    assert network.sent[0]["headers"]["Authorization"] == "Bearer comfy"


def test_redirects_are_checked_hop_by_hop_and_drop_credentials(network):
    network.dns["api.provider.example"] = "8.8.4.4"
    network.pages[("api.provider.example", "/r")] = _Response(302, {"Location": "https://cdn.example.net/i.png"})
    network.pages[("cdn.example.net", "/i.png")] = _Response()
    fetch_image("https://api.provider.example/r", headers={"Authorization": "Bearer k"},
                trusted_origins=["https://api.provider.example"])
    assert network.sent[0]["headers"].get("Authorization") == "Bearer k"
    assert "Authorization" not in network.sent[1]["headers"]

    network.sent.clear()
    network.pages[("img.example.com", "/r")] = _Response(302, {"Location": "http://rebind.example.com/x"})
    with pytest.raises(UnsafeImageUrl):
        fetch_image("https://img.example.com/r")
    assert len(network.sent) == 1


def test_big_or_non_image_bodies_are_refused(network, monkeypatch):
    monkeypatch.setattr(safe_image_fetch, "MAX_IMAGE_BYTES", 10)
    network.pages[("img.example.com", "/big.png")] = _Response(body=b"x" * 11)
    network.pages[("img.example.com", "/page")] = _Response(headers={"Content-Type": "text/html"})
    with pytest.raises(UnsafeImageUrl):
        fetch_image("https://img.example.com/big.png")
    with pytest.raises(UnsafeImageUrl):
        fetch_image("https://img.example.com/page")


def test_load_url_image_data_answers_none_for_a_refused_url(network):
    from open_webui.routers.images import load_url_image_data

    assert load_url_image_data("http://rebind.example.com/x.png") is None


def test_an_edit_input_from_outside_carries_no_session_token(monkeypatch):
    from open_webui.routers import images

    calls = []
    monkeypatch.setattr(images, "resolve_chat_image_url_to_bytes", lambda *a, **k: None)
    monkeypatch.setattr(images, "load_url_image_data",
                        lambda url, headers=None, allowed_base_urls=None:
                        calls.append((url, headers, allowed_base_urls)) or (b"img", "image/png"))
    request = SimpleNamespace(state=SimpleNamespace(token=SimpleNamespace(credentials="session-jwt")),
                              base_url="https://attacker-chosen-host/")
    assert images._resolve_image_edit_input(request, SimpleNamespace(id="u", role="user"),
                                            "https://img.example.com/a.png") == ("image/png", b"img")
    assert calls == [("https://img.example.com/a.png", None, None)]


def test_the_edit_tool_never_sends_the_session_token():
    from open_webui.utils import builtin_tools

    source = inspect.getsource(builtin_tools)
    start = source.index("async def edit_image(")
    body = source[start:source.index('if engine == "gemini"', start)]
    assert "credentials" not in body and "Authorization" not in body
    assert "resolve_chat_image_url_to_bytes" in body
    assert "allowed_base_urls=[base_url]" in body
