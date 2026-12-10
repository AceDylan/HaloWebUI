"""/api/v1/remote/chat: a Telegram reply to a HaloWebUI push goes on in that chat."""

import asyncio
import pathlib
import sys
import time
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import remote  # noqa: E402
from open_webui.routers import teams as teams_router  # noqa: E402
from open_webui.utils import agent_teams as teams_utils  # noqa: E402
from open_webui.utils import chat_reply, hermes_agent, hermes_notify, presence  # noqa: E402

H = {"X-Hermes-Key": "k", "X-Halo-Owner": "u1"}
CHAT = "0a1b2c3d-0000-4000-8000-000000000001"


def _chat(messages=None, title="改 Hub 组件"):
    return SimpleNamespace(id=CHAT, user_id="u1", title=title,
                           chat={"history": {"messages": messages or {}, "currentId": None}})


@pytest.fixture
def client(monkeypatch):
    async def target(request, user):
        return teams_utils.HermesTarget("http://hermes", {"Authorization": "Bearer k"}, str(user.id))

    monkeypatch.setattr(teams_router, "hermes_target", target)
    monkeypatch.setattr(teams_router.Users, "get_user_by_id", lambda uid: SimpleNamespace(id=uid) if uid == "u1" else None)
    teams_router._hermes_auth_cache.clear()
    remote._keys.clear()
    hermes_agent._ACTIVE_RUNS.clear()
    hermes_agent._REMOTE_APPROVAL_ANSWERS.clear()
    chats = {CHAT: _chat()}
    monkeypatch.setattr(remote.Chats, "get_chat_by_id_and_user_id",
                        lambda chat_id, user_id: chats.get(chat_id) if user_id == "u1" else None)
    monkeypatch.setattr(chat_reply.Chats, "get_chat_by_id_and_user_id",
                        lambda chat_id, user_id: chats.get(chat_id) if user_id == "u1" else None)
    app = FastAPI()
    app.include_router(remote.router, prefix="/api/v1/remote")
    test_client = TestClient(app)
    test_client.chats = chats
    return test_client


def _reply(client, text, key="telegram:1:10", **extra):
    return client.post(f"/api/v1/remote/chat/{CHAT}/reply", json={"text": text, "key": key, **extra}, headers=H)


def test_only_the_owner_reaches_a_chat(client):
    assert client.post(f"/api/v1/remote/chat/{CHAT}/reply", json={"text": "hi", "key": "k"}).status_code == 401
    assert _reply(client, "hi", key="k").status_code != 401
    assert client.post("/api/v1/remote/chat/other/reply", json={"text": "hi", "key": "k2"},
                       headers=H).status_code == 404


def test_a_reply_is_the_chats_next_turn_once_and_its_push_stays_quiet(client, monkeypatch):
    calls = []

    async def follow_up(request, *, chat_id, prompt, source="", answered_elsewhere=False):
        calls.append((chat_id, prompt, source, answered_elsewhere))
        return {"assistant_message_id": "m-answer"}

    monkeypatch.setattr(hermes_notify, "start_follow_up_turn", follow_up)
    first = _reply(client, " 继续，把天气也加上 ")
    assert first.status_code == 200
    assert first.json() == {"kind": "chat", "chat_id": CHAT, "title": "改 Hub 组件", "message_id": "m-answer"}
    again = _reply(client, "继续，把天气也加上")
    assert again.json()["deduplicated"] is True
    assert calls == [(CHAT, "继续，把天气也加上", "telegram", True)]


def test_a_busy_chat_takes_the_reply_into_its_run(client, monkeypatch):
    async def busy(request, **kwargs):
        raise hermes_notify.HermesNotifyError(409, "chat is busy")

    steered = []

    async def steer(*, chat_id, user_id, text):
        steered.append((chat_id, user_id, text))
        return {"accepted": True}

    monkeypatch.setattr(hermes_notify, "start_follow_up_turn", busy)
    monkeypatch.setattr(hermes_agent, "steer_active_run", steer)
    assert _reply(client, "顺便看下日志").json()["kind"] == "steer"
    assert steered == [(CHAT, "u1", "顺便看下日志")]

    async def no_run(**kwargs):
        raise hermes_agent.HermesSteerError(404, "no run")

    monkeypatch.setattr(hermes_agent, "steer_active_run", no_run)
    refused = _reply(client, "再看下", key="telegram:1:11")
    assert refused.status_code == 409 and "还在回答上一条" in refused.json()["detail"]


def _pending_approval(choices=("once", "session", "deny")):
    loop = asyncio.new_event_loop()
    future = loop.create_future()
    hermes_agent._REMOTE_APPROVAL_ANSWERS["u1", CHAT, "this-ref"] = future
    hermes_agent._ACTIVE_RUNS[CHAT] = {
        "user_id": "u1", "run_id": "run-1",
        "approval": {"approval_ref": "this-ref", "request_id": "req-1", "command": "rm -rf build", "description": "删除目录",
                     "since": time.time(), "choices": list(choices), "deadline": time.time() + 120},
    }
    return loop, future


def test_a_reply_answers_the_approval_its_run_waits_on(client, monkeypatch):
    async def must_not_run(request, **kwargs):
        raise AssertionError("an approval answer is not a new turn")

    monkeypatch.setattr(hermes_notify, "start_follow_up_turn", must_not_run)
    loop, future = _pending_approval()
    try:
        unclear = _reply(client, "这是啥命令", key="telegram:1:20")
        assert unclear.status_code == 409
        assert "「允许」或「拒绝」" in unclear.json()["detail"] and "「本对话允许」" in unclear.json()["detail"]
        assert not future.done()
        # 「总是允许」 is not offered here: not widened
        assert _reply(client, "总是允许", key="telegram:1:21").status_code == 409
        assert _reply(client, "允许！", key="k-old", approval=True, approval_ref="old-ref").status_code == 409
        assert _reply(client, "允许！", key="k-no-ref", approval=True).status_code == 409
        assert _reply(client, "允许！", key="k-unquoted").status_code == 409
        assert not future.done()
        answered = _reply(client, "允许！", key="telegram:1:22", approval=True, approval_ref="this-ref").json()
        assert answered["kind"] == "approval" and answered["choice"] == "once" and answered["command"] == "rm -rf build"
        loop.run_until_complete(asyncio.sleep(0))
        assert future.result() == "once"
    finally:
        loop.close()


def test_an_ended_approval_is_said_so_not_turned_into_a_message(client, monkeypatch):
    async def follow_up(request, **kwargs):
        return {"assistant_message_id": "m2"}

    monkeypatch.setattr(hermes_notify, "start_follow_up_turn", follow_up)
    ended = _reply(client, "允许", approval=True)
    assert ended.status_code == 409 and "已经结束" in ended.json()["detail"]
    # other words after an ended approval: the chat goes on
    assert _reply(client, "那换个办法做", key="telegram:1:30", approval=True).json()["kind"] == "chat"


def test_approval_words():
    assert chat_reply.approval_word(" 允许。") == "once"
    assert chat_reply.approval_word("OK") == "once"
    assert chat_reply.approval_word("拒绝") == "deny"
    assert chat_reply.approval_word("本对话允许") == "session"
    assert chat_reply.approval_word("允许它删掉吗") is None


def test_the_answer_is_read_back_as_the_push_reads(client, monkeypatch):
    monkeypatch.setattr("open_webui.utils.hermes_media.push_media", lambda content, user_id: [
        {"id": "f1", "path": "/x/a.png", "name": "a.png", "content_type": "image/png"}])
    client.chats[CHAT] = _chat({
        "m1": {"id": "m1", "done": False, "content": "写到一半"},
        "m2": {"id": "m2", "done": True,
               "content": '<details type="tool_calls">x</details>做好了\n\n![图](/api/v1/files/f1/content)'},
        "m3": {"id": "m3", "done": True, "content": "", "error": {"content": "模型限流"}},
    })
    url = f"/api/v1/remote/chat/{CHAT}/reply"
    assert client.get(f"{url}/m1", headers=H).json()["status"] == "running"
    done = client.get(f"{url}/m2", headers=H).json()
    assert done["status"] == "done" and done["text"].startswith("做好了") and "details" not in done["text"]
    assert done["media"] == [{"id": "f1", "name": "a.png", "content_type": "image/png"}]
    assert done["title"] == "改 Hub 组件"
    failed = client.get(f"{url}/m3", headers=H).json()
    assert failed["status"] == "failed" and failed["error"] == "模型限流"
    assert client.get(f"{url}/nope", headers=H).json()["status"] == "gone"


def test_answered_elsewhere_quiets_only_that_reply():
    presence.answered_elsewhere("m-tg")
    assert presence.is_answered_elsewhere("m-tg")
    assert not presence.is_answered_elsewhere("m-other")
    assert not presence.is_answered_elsewhere(None)
    assert presence.schedule_away_webhook(user_id="u1", session_id=None, name="Halo", message="x",
                                          event_data={}, message_id="m-tg") is None


def test_remote_approval_answer_wins_over_the_dialog():
    """The run's wait: whichever answers first, the page or Telegram."""

    async def scenario():
        hermes_agent._REMOTE_APPROVAL_ANSWERS.clear()
        hermes_agent._ACTIVE_RUNS.clear()
        future = asyncio.get_running_loop().create_future()
        hermes_agent._REMOTE_APPROVAL_ANSWERS["u", "c", "r"] = future
        hermes_agent._ACTIVE_RUNS["c"] = {"user_id": "u", "approval": {"approval_ref": "r", "request_id": "r", "choices": ["once", "deny"]}}
        assert hermes_agent.pending_approval("c", "other") is None
        assert hermes_agent.answer_approval("c", "u", "always", "r") is None  # not offered
        assert hermes_agent.answer_approval("c", "u", "deny", "r") is not None
        assert await asyncio.wait_for(future, 1) == "deny"
        assert hermes_agent.pending_approval("c", "u") is None  # answered: not again

    asyncio.run(scenario())
