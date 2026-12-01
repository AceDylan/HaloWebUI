"""Second round of hardening: skill imports, webhook tests, /cache, raw files, webhooks."""

import asyncio
import hashlib
import importlib
import io
import json
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from open_webui.utils import safe_image_fetch, skill_importer


@pytest.fixture
def private_dns(monkeypatch):
    def getaddrinfo(host, port, type=None):
        return [(2, 1, 6, "", ("10.0.0.5", port))]

    monkeypatch.setattr(safe_image_fetch.socket, "getaddrinfo", getaddrinfo)


def test_a_skill_url_on_the_private_network_is_not_fetched(private_dns):
    with pytest.raises(skill_importer.SkillImportError) as e:
        asyncio.run(skill_importer.import_skill_from_url("http://admin.internal/SKILL.md"))
    assert "non-public" in str(e.value)
    with pytest.raises(skill_importer.SkillImportError):
        asyncio.run(skill_importer.import_skill_from_url("http://127.0.0.1:3000/api/config"))


def test_skill_downloads_are_capped(monkeypatch):
    seen = {}

    def fake_fetch(url, *, max_bytes, **_k):
        seen[url] = max_bytes
        return b"---\nname: x\ndescription: y\n---\nbody", "text/markdown"

    monkeypatch.setattr(safe_image_fetch, "fetch_url", fake_fetch)
    payload = asyncio.run(skill_importer.import_skill_from_url("https://example.com/s/SKILL.md"))
    assert payload.content and seen["https://example.com/s/SKILL.md"] == skill_importer.SKILL_MARKDOWN_MAX_BYTES
    asyncio.run(skill_importer._fetch_bytes("https://codeload.github.com/o/r/zip/refs/heads/main"))
    assert seen["https://codeload.github.com/o/r/zip/refs/heads/main"] == skill_importer.SKILL_ARCHIVE_MAX_BYTES


def _zip(files: dict, compression=zipfile.ZIP_DEFLATED) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression) as z:
        for name, data in files.items():
            z.writestr(name, data)
    return buffer.getvalue()


def _parse(buffer):
    return skill_importer.parse_skill_zip(buffer, fallback_name="s", source="zip", source_url=None,
                                          synthetic_identifier="zip:x")


SKILL = "---\nname: demo\ndescription: d\n---\nhello"


def test_a_normal_skill_archive_still_imports():
    payload = _parse(_zip({"demo/SKILL.md": SKILL, "demo/run.py": "print(1)"}))
    assert payload.package_files_map["run.py"] == b"print(1)"


def test_a_zip_bomb_stops_before_it_inflates(monkeypatch):
    monkeypatch.setattr(skill_importer, "SKILL_SOURCE_MAX_BYTES", 50_000)
    # declared sizes already over the limit
    with pytest.raises(skill_importer.SkillImportError):
        _parse(_zip({"SKILL.md": SKILL, "big.bin": b"\0" * 200_000}))
    # a member that inflates past what is left, read in chunks
    budget = [1000]
    with zipfile.ZipFile(io.BytesIO(_zip({"a.bin": b"\0" * 100_000}))) as z:
        with pytest.raises(skill_importer.SkillImportError):
            skill_importer._read_member(z, z.infolist()[0], budget)


def test_too_many_entries_are_refused(monkeypatch):
    monkeypatch.setattr(skill_importer, "SKILL_ARCHIVE_MAX_ENTRIES", 10)
    files = {"SKILL.md": SKILL, **{f"f{i}.txt": "x" for i in range(20)}}
    with pytest.raises(skill_importer.SkillImportError):
        _parse(_zip(files))


def _webhook_client(monkeypatch, role):
    from open_webui.routers import hermes as hermes_router
    from open_webui.utils.auth import get_verified_user

    posted = []
    monkeypatch.setattr(hermes_router, "post_webhook", lambda name, url, *a, **k: posted.append(url) or True)
    app = FastAPI()
    app.state.config = SimpleNamespace(ENABLE_USER_WEBHOOKS=True)
    app.state.WEBUI_NAME = "Halo"
    app.include_router(hermes_router.router, prefix="/api/v1/hermes")
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id="u", role=role, name="U")
    return TestClient(app), posted


def test_a_user_cannot_point_the_webhook_test_at_the_private_network(monkeypatch, private_dns):
    client, posted = _webhook_client(monkeypatch, "user")
    response = client.post("/api/v1/hermes/webhook-test", json={"url": "http://router.lan/hook"})
    assert response.status_code == 400 and posted == []


def test_an_administrator_may_test_an_internal_webhook(monkeypatch, private_dns):
    client, posted = _webhook_client(monkeypatch, "admin")
    response = client.post("/api/v1/hermes/webhook-test", json={"url": "http://router.lan/hook"})
    assert response.status_code == 200 and posted == ["http://router.lan/hook"]


@pytest.fixture
def main_app(monkeypatch, tmp_path):
    main = importlib.import_module("open_webui.main")
    monkeypatch.setattr(main, "CACHE_DIR", str(tmp_path))
    (tmp_path / "audio").mkdir()
    (tmp_path / "audio" / "rec.webm").write_bytes(b"voice")
    (tmp_path / "image").mkdir()
    (tmp_path / "image" / "x.svg").write_text("<svg><script>alert(1)</script></svg>")
    return main


def test_cache_needs_a_signed_in_user(main_app):
    from open_webui.utils.auth import get_verified_user

    client = TestClient(main_app.app)
    assert client.get("/cache/audio/rec.webm").status_code in (401, 403)
    main_app.app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id="u", role="user")
    try:
        ok = client.get("/cache/audio/rec.webm")
        assert ok.status_code == 200 and ok.content == b"voice"
        svg = client.get("/cache/image/x.svg")
        assert svg.headers["content-disposition"].startswith("attachment")
        assert svg.headers["x-content-type-options"] == "nosniff"
        # (a literal "/cache/../.." is normalised away by the client before it is sent)
        assert client.get("/cache/%2e%2e/%2e%2e/etc/passwd").status_code == 404
        for escape in ("../../etc/passwd", "audio/../../x", "/etc/passwd"):
            with pytest.raises(HTTPException) as e:
                asyncio.run(main_app.serve_cache_file(escape, user=SimpleNamespace(id="u")))
            assert e.value.status_code == 404
    finally:
        main_app.app.dependency_overrides.pop(get_verified_user, None)


def test_active_content_is_downloaded_not_opened():
    from open_webui.utils.safe_download import download_headers

    assert download_headers("a.html", "text/html").get("Content-Disposition").startswith("attachment")
    assert download_headers("a.svg", "image/svg+xml")["Content-Disposition"].startswith("attachment")
    assert download_headers("a.png", "image/png")["Content-Disposition"].startswith("inline")
    assert "%22" in download_headers('x".png', "image/png")["Content-Disposition"]


def test_wecom_signature_is_checked_in_constant_time():
    from open_webui.haloclaw import crypto

    good = hashlib.sha1("".join(sorted(["tok", "1", "n", "enc"])).encode()).hexdigest()
    assert crypto.wechat_work_check_signature("tok", "1", "n", "enc", good)
    assert not crypto.wechat_work_check_signature("tok", "1", "n", "enc", good[:-1] + "0")
    assert not crypto.wechat_work_check_signature("tok", "1", "n", "enc", None)


def _feishu(monkeypatch, config):
    from open_webui.haloclaw import router as haloclaw_router

    monkeypatch.setattr(haloclaw_router.Gateways, "get_by_id",
                        lambda gid: SimpleNamespace(platform="feishu", config=config))
    monkeypatch.setattr("open_webui.haloclaw.lifecycle.get_adapter", lambda gid: None, raising=False)
    app = FastAPI()
    app.include_router(haloclaw_router.router, prefix="/api/v1/haloclaw")
    return TestClient(app)


def test_feishu_without_anything_to_verify_with_is_refused(monkeypatch):
    client = _feishu(monkeypatch, {})
    r = client.post("/api/v1/haloclaw/webhook/feishu/g1", json={"type": "url_verification", "challenge": "c"})
    assert r.status_code == 403


def test_feishu_tokens_and_signatures(monkeypatch):
    from open_webui.haloclaw.crypto import feishu_check_signature

    client = _feishu(monkeypatch, {"verification_token": "vt"})
    bad = client.post("/api/v1/haloclaw/webhook/feishu/g1",
                      json={"type": "url_verification", "token": "nope", "challenge": "c"})
    assert bad.status_code == 403
    good = client.post("/api/v1/haloclaw/webhook/feishu/g1",
                       json={"type": "url_verification", "token": "vt", "challenge": "c"})
    assert good.json() == {"challenge": "c"}

    client = _feishu(monkeypatch, {"encrypt_key": "ek"})
    plain = client.post("/api/v1/haloclaw/webhook/feishu/g1", json={"header": {}, "event": {}})
    assert plain.status_code == 403  # an encrypt key is set: events must come encrypted
    body = json.dumps({"encrypt": "xxx"}).encode()
    forged = client.post("/api/v1/haloclaw/webhook/feishu/g1", content=body, headers={
        "Content-Type": "application/json", "X-Lark-Request-Timestamp": "1",
        "X-Lark-Request-Nonce": "n", "X-Lark-Signature": "0" * 64})
    assert forged.status_code == 403
    signature = hashlib.sha256(b"1nek" + body).hexdigest()
    assert feishu_check_signature("1", "n", "ek", body, signature)
