"""Sign-in sessions end, can be signed out, and die with a password change —
while the tokens host scripts sign themselves keep working."""

import base64
import hashlib
import hmac
import json
import time
import uuid
from types import SimpleNamespace

import pytest

from open_webui.utils import auth as auth_utils
from open_webui.utils import session_revocation


@pytest.fixture(autouse=True)
def _revocations(monkeypatch, tmp_path):
    monkeypatch.setattr(session_revocation, "DATA_DIR", tmp_path)
    monkeypatch.setattr(
        session_revocation,
        "_state",
        {"mtime": None, "checked": 0.0, "data": {"sessions": {}, "users": {}}},
    )
    monkeypatch.setattr(session_revocation, "RELOAD_CHECK_SECONDS", 0.0)
    yield tmp_path


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _self_signed(claims: dict) -> str:
    """Exactly how /root/.hermes/scripts/sync-halowebui-user-agents.py signs."""
    header = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = _b64(json.dumps(claims, separators=(",", ":")).encode())
    signing_input = f"{header}.{payload}".encode("ascii")
    secret = auth_utils.SESSION_SECRET.encode()
    signature = hmac.new(secret, signing_input, hashlib.sha256).digest()
    return f"{header}.{payload}.{_b64(signature)}"


def _claims(token):
    import jwt

    return jwt.decode(token, auth_utils.SESSION_SECRET, algorithms=["HS256"])


# ------------------------------------------------------------------ issuing


def test_a_new_session_always_ends_even_when_configured_to_never():
    for configured in (None, auth_utils.timedelta(0)):
        token = auth_utils.create_token({"id": "u1"}, configured)
        claims = _claims(token)
        assert claims["hws"] == 1 and claims["sid"] and claims["jti"]
        assert abs(claims["exp"] - (time.time() + 30 * 86400)) < 5
    seven_days = _claims(auth_utils.create_token({"id": "u1"}, auth_utils.timedelta(days=7)))
    assert abs(seven_days["exp"] - (time.time() + 7 * 86400)) < 5
    assert auth_utils.normalize_jwt_expires_in("-1") == "30d"
    assert auth_utils.normalize_jwt_expires_in("0") == "30d"
    assert auth_utils.normalize_jwt_expires_in("4w") == "4w"


def test_a_renewal_keeps_the_session_id():
    first = _claims(auth_utils.create_token({"id": "u1"}))
    renewed = _claims(auth_utils.create_token({"id": "u1", "sid": first["sid"]}))
    assert renewed["sid"] == first["sid"] and renewed["jti"] != first["jti"]


def test_renewal_starts_past_half_of_the_life():
    now = time.time()
    fresh = {"hws": 1, "iat": now - 10, "exp": now + 30 * 86400}
    old = {"hws": 1, "iat": now - 16 * 86400, "exp": now + 14 * 86400}
    assert auth_utils.session_needs_renewal(fresh, now) is False
    assert auth_utils.session_needs_renewal(old, now) is True
    assert auth_utils.session_needs_renewal({"id": "u1", "iat": now}, now) is True
    assert auth_utils.session_needs_renewal(None, now) is True


# --------------------------------------------------------------- accepting


def test_host_scripts_keep_signing_their_own_tokens():
    now = int(time.time())
    # sync-halowebui-user-agents.py: id, jti, iat — no expiry
    agents = _self_signed({"id": "admin-1", "jti": str(uuid.uuid4()), "iat": now})
    assert auth_utils.decode_token(agents)["id"] == "admin-1"
    # halowebui-model-profiles.py: id, exp (+30 min), iat, jti
    profiles = _self_signed({"id": "admin-1", "exp": now + 1800, "iat": now, "jti": "j"})
    assert auth_utils.decode_token(profiles)["id"] == "admin-1"


def test_sessions_from_before_this_change_stop_working():
    two_hours_ago = int(time.time()) - 7200
    # what the old sign-in issued with JWT_EXPIRES_IN=-1: no expiry, no session marker
    legacy = _self_signed({"id": "u1", "jti": "j", "iat": two_hours_ago})
    assert auth_utils.decode_token(legacy) is None
    legacy_hub = _self_signed({"id": "u1", "hub_exp": two_hours_ago + 43200,
                               "exp": two_hours_ago + 43200, "iat": two_hours_ago, "jti": "j"})
    assert auth_utils.decode_token(legacy_hub) is None
    assert auth_utils.decode_token(_self_signed({"id": "u1"})) is None  # no iat at all
    # a session token without expiry is not one this server issues
    assert auth_utils.decode_token(_self_signed({"id": "u1", "hws": 1, "iat": int(time.time())})) is None
    # while a session signed in right now is fine
    assert auth_utils.decode_token(auth_utils.create_token({"id": "u1"}))["id"] == "u1"


def test_signing_out_ends_every_token_of_that_session_only():
    token = auth_utils.create_token({"id": "u1"})
    claims = _claims(token)
    renewed = auth_utils.create_token({"id": "u1", "sid": claims["sid"]})
    other_device = auth_utils.create_token({"id": "u1"})

    session_revocation.revoke_session(claims["sid"], claims["exp"])

    assert auth_utils.decode_token(token) is None
    assert auth_utils.decode_token(renewed) is None
    assert auth_utils.decode_token(other_device) is not None


def test_a_password_change_ends_the_other_sessions_but_not_its_own(monkeypatch):
    now = int(time.time())

    def signed_in_earlier(user_id, sid):
        return _self_signed({"id": user_id, "hws": 1, "sid": sid, "jti": sid,
                             "iat": now - 100, "exp": now + 86400})

    here, elsewhere = signed_in_earlier("u1", "s-here"), signed_in_earlier("u1", "s-there")
    someone_else = signed_in_earlier("u2", "s-other")

    # the change happened a minute ago
    with monkeypatch.context() as patched:
        patched.setattr(session_revocation.time, "time", lambda: now - 60)
        session_revocation.revoke_user_sessions("u1", keep_sid="s-here")

    assert auth_utils.decode_token(here) is not None
    assert auth_utils.decode_token(elsewhere) is None
    assert auth_utils.decode_token(someone_else) is not None
    # signing in again afterwards works
    assert auth_utils.decode_token(auth_utils.create_token({"id": "u1"})) is not None


def test_revocations_survive_a_restart_and_reach_other_workers(_revocations):
    claims = _claims(auth_utils.create_token({"id": "u1"}))
    session_revocation.revoke_session(claims["sid"], claims["exp"])
    stored = json.loads((_revocations / session_revocation.REVOCATIONS_FILE).read_text())
    assert claims["sid"] in stored["sessions"]
    # a fresh process (empty memory) reads it back
    session_revocation._state.update({"mtime": None, "checked": 0.0,
                                      "data": {"sessions": {}, "users": {}}})
    assert session_revocation.is_session_revoked(claims["sid"]) is True


def test_expired_revocations_are_pruned(_revocations):
    session_revocation.revoke_session("gone", int(time.time()) - 10)
    session_revocation.revoke_session("kept", int(time.time()) + 100)
    stored = json.loads((_revocations / session_revocation.REVOCATIONS_FILE).read_text())
    assert set(stored["sessions"]) == {"kept"}


# ---------------------------------------------------------------- endpoints


def _auth_app(monkeypatch, user):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from open_webui.routers import auths

    app = FastAPI()
    app.state.config = SimpleNamespace(JWT_EXPIRES_IN="-1", USER_PERMISSIONS={})
    app.include_router(auths.router, prefix="/api/v1/auths")
    app.dependency_overrides[auth_utils.get_current_user] = lambda: user
    monkeypatch.setattr(auths, "get_permissions", lambda *_args: {})
    return TestClient(app), auths


def test_the_session_check_renews_only_past_half_of_the_life(monkeypatch):
    user = SimpleNamespace(id="u1", email="a@b.c", name="A", role="admin", profile_image_url="")
    client, _auths = _auth_app(monkeypatch, user)

    token = auth_utils.create_token({"id": "u1"})
    same = client.get("/api/v1/auths/", headers={"Authorization": f"Bearer {token}"}).json()
    assert same["token"] == token
    assert same["expires_at"] == _claims(token)["exp"]

    now = int(time.time())
    halfway, _ = auth_utils.create_session_token({"id": "u1", "sid": "s-1"})
    claims = _claims(halfway)
    aged = _self_signed({**claims, "iat": now - 20 * 86400, "exp": now + 10 * 86400})
    renewed = client.get("/api/v1/auths/", headers={"Authorization": f"Bearer {aged}"}).json()
    assert renewed["token"] != aged
    assert _claims(renewed["token"])["sid"] == "s-1"
    assert abs(renewed["expires_at"] - (now + 30 * 86400)) < 5

    # a host script's token or an API key gets a session of its own
    script = _self_signed({"id": "u1", "jti": "j", "iat": now})
    fresh = client.get("/api/v1/auths/", headers={"Authorization": f"Bearer {script}"}).json()
    assert _claims(fresh["token"])["hws"] == 1


def test_a_hub_session_keeps_its_short_expiry(monkeypatch):
    user = SimpleNamespace(id="u1", email="a@b.c", name="A", role="admin", profile_image_url="")
    client, _auths = _auth_app(monkeypatch, user)
    hub_end = int(time.time()) + 3600
    token, _ = auth_utils.create_session_token({"id": "u1", "hub_exp": hub_end}, expires_at=hub_end)
    body = client.get("/api/v1/auths/", headers={"Authorization": f"Bearer {token}"}).json()
    assert body["token"] == token and body["expires_at"] == hub_end


def test_signing_out_revokes_the_cookie_session(monkeypatch):
    user = SimpleNamespace(id="u1", email="a@b.c", name="A", role="admin", profile_image_url="")
    client, _auths = _auth_app(monkeypatch, user)
    token = auth_utils.create_token({"id": "u1"})
    client.cookies.set("token", token)
    response = client.get("/api/v1/auths/signout")
    assert response.status_code == 200
    assert auth_utils.decode_token(token) is None


def test_changing_the_password_keeps_this_session_and_ends_the_rest(monkeypatch):
    user = SimpleNamespace(id="u1", email="a@b.c", name="A", role="admin", profile_image_url="")
    client, auths = _auth_app(monkeypatch, user)
    monkeypatch.setattr(auths, "WEBUI_AUTH_TRUSTED_EMAIL_HEADER", None)
    monkeypatch.setattr(auths.Auths, "authenticate_user", lambda email, password: user)
    monkeypatch.setattr(auths.Auths, "update_user_password_by_id", lambda user_id, hashed: True)
    monkeypatch.setattr(auths, "get_password_hash", lambda password: "hashed")

    here = auth_utils.create_token({"id": "u1"})
    elsewhere = auth_utils.create_token({"id": "u1"})
    response = client.post(
        "/api/v1/auths/update/password",
        json={"password": "old", "new_password": "new-password"},
        headers={"Authorization": f"Bearer {here}"},
    )
    assert response.status_code == 200 and response.json() is True
    assert auth_utils.decode_token(here) is not None
    assert auth_utils.decode_token(elsewhere) is None
