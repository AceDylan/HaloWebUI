"""Import-time smoke test: the hermes router wires every endpoint without a
circular import between routers.hermes, utils.hermes_agent, utils.hermes_sessions
and utils.hermes_notify."""

from open_webui.routers import hermes as hermes_router


def test_hermes_router_exposes_every_endpoint():
    routes = {
        (method, route.path)
        for route in hermes_router.router.routes
        for method in getattr(route, "methods", set())
    }

    assert ("POST", "/notifications") in routes
    assert ("POST", "/steer") in routes
    assert ("GET", "/runs") in routes
    assert ("GET", "/inbox") in routes
    assert ("POST", "/inbox/remove") in routes
    assert ("GET", "/sessions") in routes
    assert ("GET", "/sessions/search") in routes
    assert ("POST", "/sessions/{session_id}/import") in routes
    assert ("POST", "/webhook-test") in routes
    assert ("POST", "/chats/{chat_id}/read") in routes
    assert ("GET", "/quotas") in routes
    assert ("GET", "/voyages") in routes


def test_runner_stats_requires_admin_and_validates_the_window(monkeypatch):
    from types import SimpleNamespace

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.utils.auth import get_current_user

    app = FastAPI()
    app.include_router(hermes_router.router)
    account = SimpleNamespace(id="u1", role="user")
    app.dependency_overrides[get_current_user] = lambda: account
    calls = []

    async def stats(request, user, days):
        calls.append(days)
        return {"days": days, "runs": []}

    monkeypatch.setattr(hermes_router.hermes_jobs, "runner_stats", stats)
    with TestClient(app) as client:
        assert client.get("/runner-stats?days=7").status_code == 401
        assert calls == []
        account.role = "admin"
        assert client.get("/runner-stats?days=7").json() == {"days": 7, "runs": []}
        assert client.get("/runner-stats?days=0").status_code == 422
        assert client.get("/runner-stats?days=91").status_code == 422
        assert calls == [7]


def test_voyages_are_for_the_admin(monkeypatch):
    from types import SimpleNamespace

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.utils.auth import get_current_user

    app = FastAPI()
    app.include_router(hermes_router.router)
    account = SimpleNamespace(id="u1", role="user")
    app.dependency_overrides[get_current_user] = lambda: account

    async def voyages(request, user):
        return {"voyages": [], "running": [], "live": True}

    monkeypatch.setattr(hermes_router.hermes_jobs, "voyages", voyages)
    with TestClient(app) as client:
        assert client.get("/voyages").status_code == 401
        account.role = "admin"
        assert client.get("/voyages").json() == {"voyages": [], "running": [], "live": True}


def test_official_quotas_requires_admin_and_maps_errors(monkeypatch):
    from types import SimpleNamespace

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.utils.auth import get_current_user
    from open_webui.utils.hermes_sessions import HermesSessionsError

    app = FastAPI()
    app.include_router(hermes_router.router, prefix="/api/v1/hermes")
    path = "/api/v1/hermes/quotas"
    headers = {"Authorization": "Bearer test-only"}
    account = SimpleNamespace(id="u1", role="user")
    calls = []
    payload = {"quotas": [], "fetched_at": 101.0, "cache_ttl_seconds": 60}
    error = None

    async def quotas(request, user, fresh=False):
        calls.append((user.role, fresh))
        if error is not None:
            raise error
        return payload

    monkeypatch.setattr(hermes_router.hermes_jobs, "official_quotas", quotas)
    with TestClient(app) as client:
        assert client.get(path).status_code == 401
        app.dependency_overrides[get_current_user] = lambda: account
        assert client.get(path, headers=headers).status_code == 401
        assert calls == []

        account.role = "admin"
        response = client.get(path, headers=headers)
        assert response.status_code == 200
        assert response.json() == payload
        assert calls == [("admin", False)]
        assert client.get(f"{path}?fresh=true", headers=headers).status_code == 200
        assert calls[-1] == ("admin", True)

        for status, detail in [(501, "额度查询暂不支持"), (502, "连不上 Hermes：请求超时")]:
            error = HermesSessionsError(status, detail)
            response = client.get(path, headers=headers)
            assert response.status_code == status
            assert response.json() == {"detail": detail}


def test_notification_display_mode_shows_the_report_and_prompt_mode_starts_a_turn(monkeypatch):
    import asyncio
    from types import SimpleNamespace

    from open_webui.routers import hermes as hermes_router

    called = []

    async def show(request, **kwargs):
        called.append(("display", kwargs))
        return {"chat_id": kwargs["chat_id"], "user_message_id": "u", "assistant_message_id": "a"}

    async def turn(request, **kwargs):
        called.append(("turn", kwargs))
        return {"chat_id": kwargs["chat_id"], "user_message_id": "u", "assistant_message_id": "a"}

    monkeypatch.setattr(hermes_router, "notify_token_configured", lambda: True)
    monkeypatch.setattr(hermes_router, "verify_notify_token", lambda _auth: True)
    monkeypatch.setattr(hermes_router, "show_notification_report", show)
    monkeypatch.setattr(hermes_router, "start_follow_up_turn", turn)
    request = SimpleNamespace(headers={"Authorization": "Bearer t"})

    form = hermes_router.HermesNotificationForm(
        chat_id="c1", prompt="读取 result.md", mode="display", content="✅ 报告", notice="[后台任务完成通知] x"
    )
    result = asyncio.run(hermes_router.receive_hermes_notification(request, form))
    assert result["mode"] == "display"
    assert called[-1] == (
        "display",
        {"chat_id": "c1", "content": "✅ 报告", "notice": "[后台任务完成通知] x", "source": "", "run_id": ""},
    )

    form = hermes_router.HermesNotificationForm(chat_id="c1", prompt="读取 result.md")
    result = asyncio.run(hermes_router.receive_hermes_notification(request, form))
    assert result["mode"] == "turn"
    assert called[-1][0] == "turn"


def test_progress_reports_show_as_background_runs_until_the_report(monkeypatch):
    import asyncio
    from types import SimpleNamespace

    from open_webui.routers import hermes as hermes_router
    from open_webui.utils import hermes_runner_progress as progress

    monkeypatch.setattr(progress, "_PROGRESS", {})
    monkeypatch.setattr(
        progress.Chats, "get_chat_by_id", lambda chat_id: SimpleNamespace(user_id="u1")
    )
    monkeypatch.setattr(progress.Chats, "get_chat_title_by_id", lambda chat_id: "标题")
    monkeypatch.setattr(hermes_router, "notify_token_configured", lambda: True)
    monkeypatch.setattr(hermes_router, "verify_notify_token", lambda _auth: True)

    async def show(request, **kwargs):
        return {"chat_id": kwargs["chat_id"], "user_message_id": "u", "assistant_message_id": "a"}

    monkeypatch.setattr(hermes_router, "show_notification_report", show)
    request = SimpleNamespace(headers={"Authorization": "Bearer t"})

    form = hermes_router.HermesNotificationForm(
        chat_id="c1", run_id="r1", mode="progress", agent="reclaude",
        started_at=1000.0, step=198, last_activity="Bash: npm   test",
        model="claude-example", reasoning_effort="xhigh", model_source="runtime",
        beats=[{"n": 198, "k": "test", "w": "npm test"}],
    )
    result = asyncio.run(hermes_router.receive_hermes_notification(request, form))
    assert result == {"status": True, "chat_id": "c1", "run_id": "r1", "mode": "progress", "active": True,
                      "refreshing": False}
    runs = progress.list_runner_progress("u1")
    assert runs[0]["agent"] == "reclaude" and runs[0]["step"] == 198
    assert runs[0]["last_activity"] == "Bash: npm test"
    assert runs[0]["beats"] == [{"n": 198, "k": "test", "w": "npm test"}]
    assert runs[0]["model"] == "claude-example" and runs[0]["reasoning_effort"] == "xhigh"
    progress.record_runner_progress(chat_id="c1", run_id="r1", step=199)
    assert progress.list_runner_progress("u1")[0]["reasoning_effort"] == "xhigh"
    progress.record_runner_progress(chat_id="c1", run_id="r1", model="new-model")
    assert progress.list_runner_progress("u1")[0]["reasoning_effort"] is None
    assert progress.list_runner_progress("someone-else") == []

    # A Telegram / QQ run is over (its reporter / notifier): progress gone, conversation refreshed.
    refreshed = []
    monkeypatch.setattr(hermes_router, "schedule_imported_session_refresh",
                        lambda req, chat_id: refreshed.append(chat_id) or object())
    form = hermes_router.HermesNotificationForm(chat_id="c1", run_id="r1", mode="progress", status="finished")
    result = asyncio.run(hermes_router.receive_hermes_notification(request, form))
    assert result["active"] is False and result["refreshing"] is True and refreshed == ["c1"]
    assert progress.list_runner_progress("u1") == []
    progress.record_runner_progress(chat_id="c1", run_id="r1", agent="reclaude", started_at=1000.0)

    # The final report clears it.
    form = hermes_router.HermesNotificationForm(
        chat_id="c1", run_id="r1", prompt="x", mode="display", content="✅"
    )
    asyncio.run(hermes_router.receive_hermes_notification(request, form))
    assert progress.list_runner_progress("u1") == []


def test_progress_entries_expire_and_end_on_a_terminal_status(monkeypatch):
    from types import SimpleNamespace

    from open_webui.utils import hermes_runner_progress as progress

    monkeypatch.setattr(progress, "_PROGRESS", {})
    monkeypatch.setattr(
        progress.Chats, "get_chat_by_id", lambda chat_id: SimpleNamespace(user_id="u1")
    )
    monkeypatch.setattr(progress.Chats, "get_chat_title_by_id", lambda chat_id: "标题")
    progress.record_runner_progress(chat_id="c1", run_id="r1", now=0)
    assert progress.list_runner_progress("u1", now=60)
    assert progress.list_runner_progress("u1", now=progress.PROGRESS_STALE_SECONDS + 1) == []
    progress.record_runner_progress(chat_id="c1", run_id="r2", now=0)
    progress.record_runner_progress(chat_id="c1", run_id="r2", status="failed", now=1)
    assert progress.list_runner_progress("u1", now=2) == []


def test_progress_carries_the_last_steps_one_by_one(monkeypatch):
    from types import SimpleNamespace

    from open_webui.utils import hermes_runner_progress as progress

    monkeypatch.setattr(progress, "_PROGRESS", {})
    monkeypatch.setattr(progress.Chats, "get_chat_by_id", lambda chat_id: SimpleNamespace(user_id="u1"))
    monkeypatch.setattr(progress.Chats, "get_chat_title_by_id", lambda chat_id: "标题")
    # in order, once each, and nothing that is no step
    beats = [{"n": 3, "k": "forge", "w": "Battle.svelte\n"}, {"n": 2, "k": "test", "f": 1}, {"n": 2, "k": "what"},
             {"n": 0, "k": "web"}, {"n": True, "k": "web"}, "x", {"k": "ship"}]
    assert progress.clean_beats(beats) == [
        {"n": 2, "k": "other"}, {"n": 3, "k": "forge", "w": "Battle.svelte"}]
    assert progress.clean_beats([{"n": 2, "k": "test", "w": "y" * 99, "f": 1}]) == [
        {"n": 2, "k": "test", "w": "y" * 40, "f": True}]
    assert len(progress.clean_beats([{"n": n, "k": "web"} for n in range(1, 40)])) == progress.BEATS_MAX
    for nothing in (None, {}, "beats", [], [{"n": "3"}], [{"n": 3.5}]):
        assert progress.clean_beats(nothing) is None

    form = {"chat_id": "c1", "run_id": "r1"}
    assert progress.record_runner_progress(**form, step=3)["beats"] == []
    assert progress.record_runner_progress(**form, step=3, beats=[{"n": 3, "k": "web"}])["beats"] == [{"n": 3, "k": "web"}]
    # a report without them (an older reporter) keeps the last ones
    assert progress.record_runner_progress(**form, step=4)["beats"] == [{"n": 3, "k": "web"}]
    assert progress.list_runner_progress("u1")[0]["beats"] == [{"n": 3, "k": "web"}]


def test_a_follow_up_turn_still_needs_a_prompt(monkeypatch):
    import asyncio
    from types import SimpleNamespace

    import pytest
    from fastapi import HTTPException

    from open_webui.routers import hermes as hermes_router

    monkeypatch.setattr(hermes_router, "notify_token_configured", lambda: True)
    monkeypatch.setattr(hermes_router, "verify_notify_token", lambda _auth: True)
    form = hermes_router.HermesNotificationForm(chat_id="c1")
    with pytest.raises(HTTPException) as error:
        asyncio.run(
            hermes_router.receive_hermes_notification(
                SimpleNamespace(headers={"Authorization": "Bearer t"}), form
            )
        )
    assert error.value.status_code == 422


def test_model_options_say_which_thinking_level_every_hermes_request_gets(monkeypatch):
    import asyncio

    from open_webui.haloclaw import config as haloclaw_config
    from open_webui.routers import hermes as hermes_router

    async def options(request, user, model_id=None):
        return {"model": "gpt-chat", "provider": "custom", "providers": []}

    monkeypatch.setattr(hermes_router, "list_model_options", options)
    monkeypatch.setattr(haloclaw_config.HALOCLAW_DEFAULT_REASONING_EFFORT, "value", "high")
    result = asyncio.run(hermes_router.get_hermes_model_options(None, None, user=object()))
    assert result == {
        "model": "gpt-chat",
        "provider": "custom",
        "providers": [],
        "reasoning_effort": "high",
    }


def test_diagnostic_endpoints_require_admin(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.utils.auth import get_current_user

    app = FastAPI()
    app.include_router(hermes_router.router)
    account = SimpleNamespace(id="u", role="user")
    cases = [("GET", "/status", "get_status"), ("GET", "/skills", "list_skills")]
    with TestClient(app) as client:
        for method, path, fn in cases:
            upstream = AsyncMock(return_value={"result": fn})
            monkeypatch.setattr(hermes_router.hermes_admin, fn, upstream)
            app.dependency_overrides.clear()
            assert client.request(method, path).status_code in (401, 403)
            app.dependency_overrides[get_current_user] = lambda: account
            account.role = "user"
            assert client.request(method, path).status_code in (401, 403)
            upstream.assert_not_awaited()
            account.role = "admin"
            assert client.request(method, path).json() == {"result": fn}
            upstream.assert_awaited_once()
        # the capability tab's endpoints were removed
        app.dependency_overrides[get_current_user] = lambda: account
        assert client.get("/toolsets").status_code in (404, 405)
        assert client.post("/runners/check").status_code in (404, 405)


def test_job_skill_validation_and_explicit_repeat_updates(monkeypatch):
    from unittest.mock import AsyncMock
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.utils.auth import get_admin_user

    app = FastAPI()
    app.include_router(hermes_router.router)
    app.dependency_overrides[get_admin_user] = lambda: object()
    create, update = AsyncMock(return_value={}), AsyncMock(return_value={})
    monkeypatch.setattr(hermes_router.hermes_jobs, "create_job", create)
    monkeypatch.setattr(hermes_router.hermes_jobs, "update_job", update)
    with TestClient(app) as client:
        fields = {"name": "job", "schedule": "every 1h", "skills": [" one ", "", "two", "one"], "repeat": 5}
        assert client.post("/jobs", json=fields).status_code == 200
        assert create.call_args.args[-1]["skills"] == ["one", "two"]
        assert create.call_args.args[-1]["repeat"] == 5
        for data, expected in [({"skills": [" two ", "two"], "repeat": 3}, {"skills": ["two"], "repeat": 3}),
                               ({"skills": [], "repeat": None}, {"skills": [], "repeat": None}),
                               ({"name": "job"}, {"name": "job"})]:
            assert client.patch("/jobs/aaaaaaaaaaaa", json=data).status_code == 200
            assert update.call_args.args[-1] == expected
        for invalid in ({"skills": ["x"] * 21}, {"skills": ["x" * 101]}, {"repeat": 0}, {"repeat": 10001}):
            assert client.patch("/jobs/aaaaaaaaaaaa", json=invalid).status_code == 422
            assert client.post("/jobs", json={**fields, **invalid}).status_code == 422


def test_health_is_one_word_for_any_signed_in_user(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.utils.auth import get_verified_user

    app = FastAPI()
    app.include_router(hermes_router.router)
    probe = AsyncMock(return_value="down")
    monkeypatch.setattr(hermes_router.hermes_admin, "health_state", probe)
    with TestClient(app) as client:
        assert client.get("/health").status_code in (401, 403)
        probe.assert_not_awaited()
        app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id="u", role="user")
        response = client.get("/health")
        assert response.status_code == 200
        assert response.json() == {"state": "down"}
