import asyncio

import pytest

from open_webui.utils import hermes_agent
from open_webui.utils.hermes_agent import (
    HermesSteerError,
    _serialize_blocks,
    list_active_runs,
    steer_active_run,
)


@pytest.fixture(autouse=True)
def _clean_registry():
    hermes_agent._ACTIVE_RUNS.clear()
    yield
    hermes_agent._ACTIVE_RUNS.clear()


def _register(chat_id="chat-1", user_id="user-1", run_id="run-1", steer=None, message_id="msg-1"):
    calls = []

    async def _default_steer(text):
        calls.append(text)

    hermes_agent._register_run(
        chat_id,
        {
            "user_id": user_id,
            "message_id": message_id,
            "run_id": run_id,
            "started_at": 100.0,
            "steers": 0,
            "steer": steer or _default_steer,
        },
    )
    return calls


def test_steer_forwards_text_to_the_registered_run_and_counts_it():
    calls = _register()

    result = asyncio.run(
        steer_active_run(chat_id="chat-1", user_id="user-1", text="  focus on tests  ")
    )

    assert calls == ["focus on tests"]
    assert result == {
        "status": True,
        "chat_id": "chat-1",
        "run_id": "run-1",
        "accepted": True,
    }
    assert hermes_agent._ACTIVE_RUNS["chat-1"]["steers"] == 1


def test_steer_is_a_404_without_a_run_or_for_another_users_chat():
    with pytest.raises(HermesSteerError) as no_run:
        asyncio.run(steer_active_run(chat_id="chat-1", user_id="user-1", text="x"))
    assert no_run.value.status_code == 404

    _register(user_id="owner")
    with pytest.raises(HermesSteerError) as wrong_user:
        asyncio.run(steer_active_run(chat_id="chat-1", user_id="intruder", text="x"))
    assert wrong_user.value.status_code == 404


def test_steer_rejects_blank_text_before_touching_hermes():
    calls = _register()

    with pytest.raises(HermesSteerError) as blank:
        asyncio.run(steer_active_run(chat_id="chat-1", user_id="user-1", text="   "))

    assert blank.value.status_code == 400
    assert calls == []


def test_page_steer_pins_the_run_and_reply_before_dispatch():
    from types import SimpleNamespace

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.routers import hermes as router

    app = FastAPI()
    app.include_router(router.router, prefix="/api/v1/hermes")
    user = SimpleNamespace(id="user-1")
    app.dependency_overrides[router.get_verified_user] = lambda: user
    path = "/api/v1/hermes/steer"
    old = _register()
    payload = {"chat_id": "chat-1", "message_id": "msg-1", "run_id": "run-1", "text": "guide"}
    # Captured by the old page, processed only after replacement, even if it
    # was a rerun of the exact same assistant reply.
    successor = _register(run_id="run-2")
    with TestClient(app) as client:
        for req in (payload, {**payload, "run_id": "run-2", "message_id": "wrong"}):
            res = client.post(path, json=req)
            assert res.status_code == 409
            assert res.json()["detail"]["code"] == "steer_target_changed"
        for key in ("run_id", "message_id"):
            assert client.post(path, json={k: v for k, v in payload.items() if k != key}).status_code == 422
        user.id = "another-user"
        assert client.post(path, json=payload).status_code == 404
        user.id = "user-1"
        assert old == successor == []
        assert hermes_agent._ACTIVE_RUNS["chat-1"]["steers"] == 0
        res = client.post(path, json={**payload, "run_id": "run-2"})
        assert res.status_code == 200
        assert res.json()["accepted"] is True and res.json()["run_id"] == "run-2"
        assert successor == ["guide"] and old == []


def test_replacement_during_delivery_cannot_change_the_callback_or_receipt():
    async def scenario():
        started, release = asyncio.Event(), asyncio.Event()
        delivered = []

        async def forward(text):
            started.set()
            await release.wait()
            delivered.append(text)

        _register(steer=forward)
        steer = asyncio.create_task(steer_active_run(
            chat_id="chat-1", user_id="user-1", text="guide", expected_target=("msg-1", "run-1"),
        ))
        await started.wait()
        successor = _register(run_id="run-2")
        release.set()
        receipt = await steer
        assert receipt["run_id"] == "run-1" and delivered == ["guide"]
        assert successor == [] and hermes_agent._ACTIVE_RUNS["chat-1"]["steers"] == 0

    asyncio.run(scenario())


def test_unregister_only_removes_the_matching_run():
    _register(run_id="run-old")

    hermes_agent._unregister_run("chat-1", "run-new")
    assert "chat-1" in hermes_agent._ACTIVE_RUNS

    hermes_agent._unregister_run("chat-1", None)
    assert "chat-1" in hermes_agent._ACTIVE_RUNS

    hermes_agent._unregister_run("chat-1", "run-old")
    assert "chat-1" not in hermes_agent._ACTIVE_RUNS


def test_list_active_runs_is_scoped_to_the_user(monkeypatch):
    monkeypatch.setattr(
        hermes_agent.Chats, "get_chat_title_by_id", lambda chat_id: f"title:{chat_id}"
    )
    _register(chat_id="mine", user_id="user-1", run_id="run-a")
    _register(chat_id="theirs", user_id="user-2", run_id="run-b")

    runs = list_active_runs("user-1")

    assert [run["chat_id"] for run in runs] == ["mine"]
    assert runs[0]["title"] == "title:mine"
    assert runs[0]["run_id"] == "run-a"
    assert "steer" not in runs[0]


def test_serialize_blocks_renders_a_steer_as_a_quoted_marker():
    content = _serialize_blocks(
        [
            {"type": "text", "content": "Working on it."},
            {"type": "steer", "content": "skip the docs\nfocus on tests"},
            {"type": "text", "content": "Understood."},
        ]
    )

    assert "> \U0001f9ed skip the docs\n> focus on tests" in content
    assert content.index("Working on it.") < content.index("skip the docs") < content.index(
        "Understood."
    )


def test_undelivered_steers_are_flagged_from_pending_steer_and_rendered():
    from open_webui.utils.hermes_agent import _mark_undelivered_steers

    blocks = [
        {"type": "text", "content": "Working on it."},
        {"type": "steer", "content": "use pytest"},
        {"type": "text", "content": "Done."},
        {"type": "steer", "content": "also lint"},
    ]

    # hermes joins the guidance it never read with newlines on run.completed.
    assert _mark_undelivered_steers(blocks, "also lint") == 1
    assert blocks[1].get("undelivered") is None
    assert blocks[3]["undelivered"] is True

    content = _serialize_blocks(blocks)
    delivered, undelivered = content.split("Done.")
    assert "未送达" not in delivered
    assert "> \U0001f9ed also lint\n> ⚠️ 未送达" in undelivered

    # Nothing pending, nothing flagged; already flagged blocks are not counted twice.
    assert _mark_undelivered_steers(blocks, None) == 0
    assert _mark_undelivered_steers(blocks, "also lint") == 0
