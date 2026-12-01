"""The site-wide security headers no longer replace a response's own policy."""

from fastapi import FastAPI
from fastapi.responses import PlainTextResponse
from fastapi.testclient import TestClient

from open_webui.routers.files import HTML_PREVIEW_CONTENT_SECURITY_POLICY
from open_webui.utils import hub_embed, security_headers

HUB = "https://hub.example.com:5526"


def _app(monkeypatch, own_headers):
    monkeypatch.setenv(hub_embed.HUB_URL_ENV, HUB)
    app = FastAPI()
    app.add_middleware(security_headers.SecurityHeadersMiddleware)

    @app.get("/own")
    def own():
        return PlainTextResponse("x", headers=own_headers)

    @app.get("/plain")
    def plain():
        return PlainTextResponse("x")

    return TestClient(app)


def test_a_preview_keeps_its_strict_policy_and_can_still_be_framed_in_the_hub(monkeypatch):
    client = _app(monkeypatch, {"Content-Security-Policy": HTML_PREVIEW_CONTENT_SECURITY_POLICY,
                                "X-Frame-Options": "SAMEORIGIN"})
    policy = client.get("/own").headers["content-security-policy"]
    for directive in ("default-src 'none'", "connect-src 'none'", "script-src 'unsafe-inline' blob:",
                      "form-action 'none'", "sandbox allow-scripts"):
        assert directive in policy, directive
    assert f"frame-ancestors 'self' {HUB}" in policy
    assert policy.count("frame-ancestors") == 1
    # its own X-Frame-Options stays (browsers apply frame-ancestors over it)
    assert client.get("/own").headers["x-frame-options"] == "SAMEORIGIN"


def test_a_response_without_a_policy_gets_the_site_wide_one(monkeypatch):
    client = _app(monkeypatch, {})
    assert client.get("/plain").headers["content-security-policy"] == f"frame-ancestors 'self' {HUB}"


def test_merging_keeps_none_and_adds_missing_directives():
    merged = security_headers.merge_content_security_policy(
        "default-src 'none'; frame-ancestors 'none'", f"frame-ancestors 'self' {HUB}; img-src data:"
    )
    assert merged == "default-src 'none'; frame-ancestors 'none'; img-src data:"
    assert security_headers.merge_content_security_policy(
        "script-src 'self'", f"frame-ancestors 'self' {HUB}"
    ) == f"script-src 'self'; frame-ancestors 'self' {HUB}"


def test_other_headers_the_response_set_are_kept(monkeypatch):
    monkeypatch.setenv("CACHE_CONTROL", "no-store")
    monkeypatch.setenv("REFERRER_POLICY", "strict-origin")
    client = _app(monkeypatch, {"Cache-Control": "max-age=60", "Referrer-Policy": "no-referrer"})
    own = client.get("/own").headers
    assert own["cache-control"] == "max-age=60" and own["referrer-policy"] == "no-referrer"
    plain = client.get("/plain").headers
    assert plain["cache-control"] == "no-store" and plain["referrer-policy"] == "strict-origin"


def test_the_html_preview_runs_its_scripts_in_an_opaque_origin():
    assert "sandbox allow-scripts" in HTML_PREVIEW_CONTENT_SECURITY_POLICY
    assert "allow-same-origin" not in HTML_PREVIEW_CONTENT_SECURITY_POLICY
