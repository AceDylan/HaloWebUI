"""Password guessing is throttled per client IP and per account, and the client
IP comes from X-Forwarded-For only when a trusted proxy sent it."""

import re
from pathlib import Path
from types import SimpleNamespace

import pytest

from open_webui.utils import login_throttle

BACKEND_DIR = Path(login_throttle.__file__).resolve().parents[2]


@pytest.fixture(autouse=True)
def _fresh():
    login_throttle.reset()
    yield
    login_throttle.reset()


def test_ten_failures_lock_the_key_for_fifteen_minutes():
    keys = login_throttle.throttle_keys("203.0.113.7", "Owner@Example.com")
    assert keys == ["ip:203.0.113.7", "account:owner@example.com"]
    now = 1_000_000.0
    for attempt in range(9):
        assert login_throttle.record_failure(keys, now + attempt) is None
        assert login_throttle.retry_after(keys, now + attempt) is None
    assert login_throttle.record_failure(keys, now + 9) == 900
    assert 899 <= login_throttle.retry_after(keys, now + 10) <= 900
    # either key alone is locked
    assert login_throttle.retry_after(["ip:203.0.113.7"], now + 10)
    assert login_throttle.retry_after(["account:owner@example.com"], now + 10)
    assert login_throttle.retry_after(keys, now + 9 + 901) is None


def test_failures_outside_the_window_do_not_add_up():
    keys = ["ip:198.51.100.1"]
    now = 2_000_000.0
    for attempt in range(9):
        login_throttle.record_failure(keys, now + attempt)
    # five minutes later the old ones have aged out
    assert login_throttle.record_failure(keys, now + 400) is None
    assert login_throttle.retry_after(keys, now + 400) is None


def test_a_successful_sign_in_clears_the_count():
    keys = ["account:a@b.c"]
    for _ in range(9):
        login_throttle.record_failure(keys)
    login_throttle.record_success(keys)
    assert login_throttle.record_failure(keys) is None


def test_the_table_stays_bounded(monkeypatch):
    monkeypatch.setattr(login_throttle, "LOGIN_THROTTLE_MAX_KEYS", 50)
    for index in range(500):
        login_throttle.record_failure([f"ip:10.0.{index // 250}.{index % 250}"])
    assert len(login_throttle._entries) <= 50


def _signin_client(monkeypatch, valid_password="right"):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from open_webui.routers import auths

    user = SimpleNamespace(id="u1", email="owner@example.com", name="O", role="admin",
                           profile_image_url="")
    monkeypatch.setattr(auths, "WEBUI_AUTH_TRUSTED_EMAIL_HEADER", None)
    monkeypatch.setattr(auths, "WEBUI_AUTH", True)
    monkeypatch.setattr(
        auths.Auths, "authenticate_user",
        lambda email, password: user if password == valid_password else None,
    )
    monkeypatch.setattr(auths, "get_permissions", lambda *_args: {})
    app = FastAPI()
    app.state.config = SimpleNamespace(JWT_EXPIRES_IN="30d", USER_PERMISSIONS={})
    app.include_router(auths.router, prefix="/api/v1/auths")
    return TestClient(app)


def _signin(client, password, email="owner@example.com"):
    return client.post("/api/v1/auths/signin", json={"email": email, "password": password})


def test_signin_answers_429_with_retry_after_once_locked(monkeypatch, tmp_path):
    from open_webui.utils import session_revocation

    monkeypatch.setattr(session_revocation, "DATA_DIR", tmp_path)
    client = _signin_client(monkeypatch)
    assert _signin(client, "right").status_code == 200
    for _ in range(10):
        assert _signin(client, "wrong").status_code == 400
    locked = _signin(client, "right")
    assert locked.status_code == 429
    assert 0 < int(locked.headers["retry-after"]) <= 900
    assert "token" not in locked.text
    # another account from the same address is locked too (per-IP key)
    assert _signin(client, "right", email="other@example.com").status_code == 429


def test_start_script_no_longer_trusts_every_forwarded_header():
    script = (BACKEND_DIR / "start.sh").read_text(encoding="utf-8")
    assert "--forwarded-allow-ips '*'" not in script
    default = re.search(r'FORWARDED_ALLOW_IPS="\$\{FORWARDED_ALLOW_IPS:-([^}]+)\}"', script).group(1)

    from uvicorn.middleware.proxy_headers import _TrustedHosts

    trusted = _TrustedHosts(default)
    # Nginx on the host reaches the container through the docker bridge.
    assert "172.18.0.1" in trusted and "127.0.0.1" in trusted
    assert "203.0.113.9" not in trusted
    # Nginx appends the address it saw: a forged entry on the left is skipped.
    assert trusted.get_trusted_client_host("6.6.6.6, 203.0.113.9") == "203.0.113.9"
