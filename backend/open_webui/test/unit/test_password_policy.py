"""New passwords need at least eight characters, wherever they are set; old ones keep working."""

from types import SimpleNamespace

import pytest

from open_webui.constants import ERROR_MESSAGES
from open_webui.utils import auth as auth_utils
from open_webui.utils import password_policy
from open_webui.utils.password_policy import password_problem


def test_short_blank_and_overlong_passwords_are_refused():
    assert password_problem("") == "密码至少需要 8 个字符。"
    assert password_problem(None) == "密码至少需要 8 个字符。"
    assert password_problem("1234567") == "密码至少需要 8 个字符。"
    assert password_problem("        ") == "密码至少需要 8 个字符。"
    assert password_problem("a" * 73) == ERROR_MESSAGES.PASSWORD_TOO_LONG
    # 25 Chinese characters are 75 bytes: bcrypt would ignore the end
    assert password_problem("密" * 25) == ERROR_MESSAGES.PASSWORD_TOO_LONG


def test_eight_characters_are_enough_and_a_chinese_character_counts_once():
    assert password_problem("12345678") is None
    assert password_problem("我家的猫叫小花呀") is None
    assert password_problem("a" * 72) is None


def test_the_minimum_can_be_configured(monkeypatch):
    monkeypatch.setenv("PASSWORD_MIN_LENGTH", "12")
    assert password_policy._min_length() == 12
    monkeypatch.setenv("PASSWORD_MIN_LENGTH", "nonsense")
    assert password_policy._min_length() == 8
    monkeypatch.setenv("PASSWORD_MIN_LENGTH", "0")
    assert password_policy._min_length() == 1


def _client(monkeypatch, user):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from open_webui.routers import auths

    app = FastAPI()
    app.state.config = SimpleNamespace(JWT_EXPIRES_IN="-1", USER_PERMISSIONS={})
    app.include_router(auths.router, prefix="/api/v1/auths")
    app.dependency_overrides[auth_utils.get_current_user] = lambda: user
    app.dependency_overrides[auths.get_admin_user] = lambda: user
    monkeypatch.setattr(auths, "get_permissions", lambda *_args: {})
    monkeypatch.setattr(auths, "WEBUI_AUTH_TRUSTED_EMAIL_HEADER", None)
    return TestClient(app), auths


@pytest.fixture
def owner():
    return SimpleNamespace(id="u1", email="a@b.c", name="A", role="admin", profile_image_url="")


def test_changing_to_a_short_password_is_refused_before_anything_changes(monkeypatch, owner):
    client, auths = _client(monkeypatch, owner)
    changed = []
    monkeypatch.setattr(auths.Auths, "authenticate_user", lambda email, password: owner)
    monkeypatch.setattr(
        auths.Auths, "update_user_password_by_id", lambda user_id, hashed: changed.append(1) or True
    )
    token = auth_utils.create_token({"id": "u1"})
    response = client.post(
        "/api/v1/auths/update/password",
        json={"password": "old", "new_password": "short"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "密码至少需要 8 个字符。"
    assert changed == []


def test_an_administrator_cannot_add_a_member_with_a_short_password(monkeypatch, owner):
    client, auths = _client(monkeypatch, owner)
    created = []
    monkeypatch.setattr(auths.Users, "get_user_by_email", lambda email: None)
    monkeypatch.setattr(auths.Auths, "insert_new_auth", lambda *args, **kwargs: created.append(args))
    response = client.post(
        "/api/v1/auths/add",
        json={"name": "Mum", "email": "mum@example.com", "password": "1234", "role": "user"},
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "密码至少需要 8 个字符。"
    assert created == []


def test_an_administrator_cannot_set_a_short_password_for_a_member(monkeypatch, owner):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from open_webui.routers import users

    member = SimpleNamespace(id="u2", email="mum@example.com", role="user")
    changed = []
    monkeypatch.setattr(users.Users, "get_user_by_id", lambda user_id: member)
    monkeypatch.setattr(
        users.Auths, "update_user_password_by_id", lambda user_id, hashed: changed.append(1) or True
    )
    app = FastAPI()
    app.include_router(users.router, prefix="/api/v1/users")
    app.dependency_overrides[users.get_admin_user] = lambda: owner
    response = TestClient(app).post(
        "/api/v1/users/u2/update",
        json={"name": "Mum", "email": "mum@example.com", "profile_image_url": "", "password": "1234"},
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "密码至少需要 8 个字符。"
    assert changed == []
