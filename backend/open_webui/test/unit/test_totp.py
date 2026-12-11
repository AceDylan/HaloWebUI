"""Two-step sign-in: RFC 6238 codes, each step accepted once, recovery codes
spent once, and the sign-in form asking for the code only after the password."""

from types import SimpleNamespace

import pytest

from open_webui.utils import login_throttle, totp

RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"  # ASCII "12345678901234567890"


@pytest.fixture(autouse=True)
def _fresh_throttle():
    login_throttle.reset()
    yield
    login_throttle.reset()


def test_codes_match_the_rfc_6238_vectors():
    # RFC 6238 appendix B (SHA-1), last six digits.
    assert totp.code_at(RFC_SECRET, 59 // 30) == "287082"
    assert totp.code_at(RFC_SECRET, 1111111109 // 30) == "081804"
    assert totp.code_at(RFC_SECRET, 1234567890 // 30) == "005924"


def test_a_code_is_accepted_one_step_either_side_and_only_once():
    now = 1_700_000_000.0
    step = totp.current_step(now)
    previous = totp.code_at(RFC_SECRET, step - 1)
    assert totp.matching_step(RFC_SECRET, previous, now=now) == step - 1
    assert totp.matching_step(RFC_SECRET, f" {previous[:3]} {previous[3:]} ", now=now) == step - 1
    assert totp.matching_step(RFC_SECRET, previous, last_step=step - 1, now=now) is None
    assert totp.matching_step(RFC_SECRET, totp.code_at(RFC_SECRET, step - 2), now=now) is None
    assert totp.matching_step(RFC_SECRET, "abcdef", now=now) is None


def test_new_secrets_round_trip_and_the_uri_names_the_account():
    secret = totp.new_secret()
    assert len(secret) == 32
    assert totp.code_at(secret, 1).isdigit()
    uri = totp.provisioning_uri(secret, "me@example.com")
    assert uri.startswith("otpauth://totp/HaloWebUI%3Ame%40example.com?")
    assert f"secret={secret}" in uri and "issuer=HaloWebUI" in uri


def test_recovery_codes_work_once_in_any_case_or_spacing():
    codes = totp.new_recovery_codes()
    assert len(codes) == totp.RECOVERY_CODE_COUNT and len(set(codes)) == len(codes)
    hashes = [totp.hash_recovery_code(c) for c in codes]
    remaining = totp.use_recovery_code(hashes, codes[2].upper().replace("-", " "))
    assert remaining is not None and len(remaining) == len(hashes) - 1
    assert totp.use_recovery_code(remaining, codes[2]) is None
    assert totp.use_recovery_code(hashes, "") is None


def _client(monkeypatch, tmp_path, store):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from open_webui.routers import auths
    from open_webui.utils import session_revocation

    monkeypatch.setattr(session_revocation, "DATA_DIR", tmp_path)
    user = SimpleNamespace(
        id="u1", email="owner@example.com", name="O", role="admin", profile_image_url=""
    )
    monkeypatch.setattr(auths, "WEBUI_AUTH_TRUSTED_EMAIL_HEADER", None)
    monkeypatch.setattr(auths, "WEBUI_AUTH", True)
    monkeypatch.setattr(
        auths.Auths,
        "authenticate_user",
        lambda email, password: user if password == "right" else None,
    )
    monkeypatch.setattr(auths.Auths, "get_totp", lambda _id: store.get("state"))
    monkeypatch.setattr(
        auths.Auths, "set_totp", lambda _id, data: store.__setitem__("state", data) or True
    )
    monkeypatch.setattr(auths, "get_permissions", lambda *_args: {})
    app = FastAPI()
    app.state.config = SimpleNamespace(JWT_EXPIRES_IN="30d", USER_PERMISSIONS={})
    app.include_router(auths.router, prefix="/api/v1/auths")
    app.dependency_overrides[auths.get_verified_user] = lambda: user
    return TestClient(app)


def _signin(client, password="right", code=None):
    body = {"email": "owner@example.com", "password": password}
    if code is not None:
        body["totp_code"] = code
    return client.post("/api/v1/auths/signin", json=body)


def test_turning_it_on_then_signing_in_needs_the_code(monkeypatch, tmp_path):
    store: dict = {}
    client = _client(monkeypatch, tmp_path, store)

    assert client.get("/api/v1/auths/2fa").json() == {"enabled": False, "recovery_codes_left": 0}
    setup = client.post("/api/v1/auths/2fa/setup").json()
    secret = setup["secret"]
    assert setup["otpauth_url"].startswith("otpauth://totp/")
    assert secret not in str(store["state"])  # stored encrypted

    step = totp.current_step()
    wrong = client.post("/api/v1/auths/2fa/enable", json={"password": "right", "code": "000000"})
    assert wrong.status_code == 400 and wrong.json()["detail"] == "TOTP_INVALID"
    bad_password = client.post(
        "/api/v1/auths/2fa/enable", json={"password": "nope", "code": totp.code_at(secret, step)}
    )
    assert bad_password.status_code == 400
    enabled = client.post(
        "/api/v1/auths/2fa/enable", json={"password": "right", "code": totp.code_at(secret, step)}
    )
    assert enabled.status_code == 200
    recovery = enabled.json()["recovery_codes"]
    assert len(recovery) == totp.RECOVERY_CODE_COUNT
    assert client.get("/api/v1/auths/2fa").json()["enabled"] is True

    # Password alone: asked for the code, no token handed out.
    asked = _signin(client)
    assert asked.status_code == 401 and asked.json()["detail"] == "TOTP_REQUIRED"
    assert "token" not in asked.text
    assert _signin(client, password="wrong").status_code == 400
    assert _signin(client, code="000000").json()["detail"] == "TOTP_INVALID"
    # The code used to turn it on cannot be replayed; the next step's code works.
    assert _signin(client, code=totp.code_at(secret, step)).status_code == 401
    ok = _signin(client, code=totp.code_at(secret, step + 1))
    assert ok.status_code == 200 and ok.json()["token"]
    # A recovery code signs in once.
    assert _signin(client, code=recovery[0]).status_code == 200
    assert _signin(client, code=recovery[0]).status_code == 401
    assert client.get("/api/v1/auths/2fa").json()["recovery_codes_left"] == len(recovery) - 1


def test_a_secret_that_no_longer_decrypts_still_asks_and_takes_recovery_codes(
    monkeypatch, tmp_path
):
    codes = totp.new_recovery_codes()
    store = {
        "state": {
            "secret": "not-a-fernet-token",
            "recovery": [totp.hash_recovery_code(c) for c in codes],
        }
    }
    client = _client(monkeypatch, tmp_path, store)
    assert _signin(client).json()["detail"] == "TOTP_REQUIRED"
    assert _signin(client, code="123456").status_code == 401
    assert _signin(client, code=codes[0]).status_code == 200


def test_turning_it_off_needs_the_password_and_a_code(monkeypatch, tmp_path):
    store: dict = {}
    client = _client(monkeypatch, tmp_path, store)
    secret = client.post("/api/v1/auths/2fa/setup").json()["secret"]
    step = totp.current_step()
    client.post(
        "/api/v1/auths/2fa/enable", json={"password": "right", "code": totp.code_at(secret, step)}
    )

    refused = client.post("/api/v1/auths/2fa/disable", json={"password": "right", "code": "000000"})
    assert refused.status_code == 400
    off = client.post(
        "/api/v1/auths/2fa/disable",
        json={"password": "right", "code": totp.code_at(secret, step + 1)},
    )
    assert off.status_code == 200 and store["state"] is None
    assert _signin(client).status_code == 200


def test_the_admin_can_see_and_turn_off_a_members_two_step_sign_in(monkeypatch, tmp_path):
    from open_webui.routers import auths

    store: dict = {"state": {"secret": "enc", "recovery": ["a", "b"]}}
    client = _client(monkeypatch, tmp_path, store)
    monkeypatch.setattr(auths.Users, "get_user_by_id", lambda uid: SimpleNamespace(id=uid) if uid == "m1" else None)
    admin = SimpleNamespace(id="u1", email="owner@example.com", name="O", role="admin")
    client.app.dependency_overrides[auths.get_admin_user] = lambda: admin

    assert client.get("/api/v1/auths/2fa/user/m1").json() == {"enabled": True, "recovery_codes_left": 2}
    assert client.get("/api/v1/auths/2fa/user/nobody").status_code == 404
    assert client.post("/api/v1/auths/2fa/user/m1/reset").json() is True
    assert store["state"] is None
    assert client.get("/api/v1/auths/2fa/user/m1").json()["enabled"] is False
    # turning off what is already off is fine
    assert client.post("/api/v1/auths/2fa/user/m1/reset").json() is True


def test_only_an_admin_reaches_a_members_two_step_sign_in(monkeypatch, tmp_path):
    from fastapi import HTTPException

    from open_webui.routers import auths

    client = _client(monkeypatch, tmp_path, {"state": {"secret": "enc"}})

    def refuse():
        raise HTTPException(401)

    client.app.dependency_overrides[auths.get_admin_user] = refuse
    assert client.get("/api/v1/auths/2fa/user/m1").status_code == 401
    assert client.post("/api/v1/auths/2fa/user/m1/reset").status_code == 401
