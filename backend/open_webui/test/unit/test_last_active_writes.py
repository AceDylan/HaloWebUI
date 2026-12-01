"""A user's last-active time is written at most once a minute."""

from types import SimpleNamespace

from open_webui.utils import auth


def test_one_write_a_minute_per_user(monkeypatch):
    monkeypatch.setattr(auth, "_last_active_written", {})
    assert auth.should_record_last_active("u1", now=1000.0) is True
    assert auth.should_record_last_active("u1", now=1030.0) is False
    assert auth.should_record_last_active("u2", now=1030.0) is True
    assert auth.should_record_last_active("u1", now=1060.5) is True


def test_api_key_requests_write_it_once_a_minute(monkeypatch):
    monkeypatch.setattr(auth, "_last_active_written", {})
    writes = []
    monkeypatch.setattr(auth.Users, "get_user_by_api_key", lambda key: SimpleNamespace(id="u1"))
    monkeypatch.setattr(auth.Users, "update_user_last_active_by_id", lambda user_id: writes.append(user_id))
    for _ in range(20):
        auth.get_current_user_by_api_key("sk-x")
    assert writes == ["u1"]


def test_token_requests_queue_one_write_a_minute(monkeypatch):
    monkeypatch.setattr(auth, "_last_active_written", {})
    monkeypatch.setattr(auth, "decode_token", lambda token: {"id": "u1"})
    monkeypatch.setattr(auth, "_get_cached_user", lambda user_id: SimpleNamespace(id="u1", role="user"))
    monkeypatch.setattr(auth, "maybe_migrate_user_connections", lambda request, user: user)
    queued = []
    tasks = SimpleNamespace(add_task=lambda fn, *args: queued.append(args))
    request = SimpleNamespace(cookies={}, state=SimpleNamespace())
    credentials = SimpleNamespace(credentials="a.b.c")
    for _ in range(30):
        auth.get_current_user(request, tasks, credentials)
    assert queued == [("u1",)]
