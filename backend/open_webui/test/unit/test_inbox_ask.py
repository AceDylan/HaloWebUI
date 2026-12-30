import asyncio
from types import SimpleNamespace

import pytest

import open_webui.config  # noqa: F401
from open_webui.utils import hermes_agent, hermes_notify, inbox_ask

RUN = "20261230-101500-abcdef12"
ADMIN = SimpleNamespace(id="u1", role="admin")


@pytest.fixture
def plugin(monkeypatch):
    calls = []
    found = {"platform": "telegram", "runner": "reclaude", "question": "QUESTION:\n1. 哪个？\n- A. 甲", "answered": False,
             "session_id": "chat-1"}

    async def call(_request, _user, method, run_id, action, json=None):
        calls.append((method, run_id, action, json))
        return dict(found) if method == "GET" else {"sent": True, "platform": found["platform"]}

    monkeypatch.setattr(inbox_ask, "_plugin", call)
    monkeypatch.setattr(inbox_ask, "_chat_run", lambda *_a: None)
    monkeypatch.setattr(inbox_ask.Chats, "get_chat_by_id_and_user_id",
                        lambda cid, uid: SimpleNamespace(id=cid, user_id=uid) if (cid, uid) == ("chat-1", "u1") else None)
    inbox_ask._answered.clear()
    return SimpleNamespace(calls=calls, found=found)


def read(item, user=ADMIN):
    return asyncio.run(inbox_ask.read(None, user, item))


def answer(item, user=ADMIN, **kw):
    return asyncio.run(inbox_ask.answer(None, user, item, **kw))


def test_a_telegram_run_is_answered_in_its_chat(plugin):
    asked = read(f"runner-stat:{RUN}")
    assert asked["type"] == "question" and asked["where"] == "Telegram" and asked["runner"] == "reclaude"
    assert answer(f"runner-stat:{RUN}", text=" A ")["sent"]
    assert plugin.calls[-1] == ("POST", RUN, "answer", {"text": "A"})
    plugin.found["answered"] = True
    assert read(f"runner-stat:{RUN}") == {"type": "answered"}


def test_a_page_run_goes_on_in_its_chat_once(plugin, monkeypatch):
    plugin.found["platform"] = "api_server"
    turns = []

    async def turn(_request, **kw):
        turns.append(kw)

    monkeypatch.setattr(hermes_notify, "start_follow_up_turn", turn)
    assert answer(f"runner-stat:{RUN}", text="A")["sent"]
    assert turns[0]["chat_id"] == "chat-1"
    assert turns[0]["hermes_options"] == {"dispatch": "reclaude", "continue_run": RUN}
    assert read(f"runner-stat:{RUN}") == {"type": "answered"}
    with pytest.raises(inbox_ask.AskError) as err:
        answer(f"runner-stat:{RUN}", text="A")
    assert err.value.status_code == 409 and len(turns) == 1


def test_a_busy_chat_can_be_answered_again_later(plugin, monkeypatch):
    plugin.found["platform"] = "api_server"

    async def busy(_request, **_kw):
        raise hermes_notify.HermesNotifyError(409, "busy")

    monkeypatch.setattr(hermes_notify, "start_follow_up_turn", busy)
    with pytest.raises(inbox_ask.AskError):
        answer(f"runner-stat:{RUN}", text="A")
    assert read(f"runner-stat:{RUN}")["type"] == "question"


def test_a_video_task_answers_its_round(plugin, monkeypatch):
    plugin.found["platform"] = "api_server"
    options = {"dispatch": "codex", "continue_run": RUN}
    monkeypatch.setattr(inbox_ask, "_chat_run", lambda chat_id, _user: options if chat_id == "chat-1" else None)
    turns = []

    async def turn(_request, **kw):
        turns.append(kw)

    monkeypatch.setattr(hermes_notify, "start_follow_up_turn", turn)
    assert read("video:chat-1")["type"] == "question"
    assert read("video:other") == {"type": "open"}
    answer("video:chat-1", text="A")
    assert turns[0]["hermes_options"] == options and turns[0]["reply_fields"] == {"video_task": True}


def test_only_admins_reach_background_runs_and_only_their_own_chats(plugin):
    for call in (lambda u: read(f"runner-stat:{RUN}", u), lambda u: answer(f"runner-stat:{RUN}", u, text="A")):
        with pytest.raises(inbox_ask.AskError) as err:
            call(SimpleNamespace(id="u2", role="user"))
        assert err.value.status_code == 403
    assert plugin.calls == []
    plugin.found.update(platform="api_server", session_id="someone-elses")
    with pytest.raises(inbox_ask.AskError) as err:
        read(f"runner-stat:{RUN}")
    assert err.value.status_code == 404


def test_a_command_is_approved_by_its_own_reference(monkeypatch):
    async def go():
        ref = "r1"
        future = asyncio.get_running_loop().create_future()
        monkeypatch.setitem(hermes_agent._ACTIVE_RUNS, "chat-9", {
            "user_id": "u1", "approval": {"approval_ref": ref, "command": "rm x", "choices": ["once", "deny"], "deadline": 9}})
        monkeypatch.setitem(hermes_agent._REMOTE_APPROVAL_ANSWERS, ("u1", "chat-9", ref), future)
        asked = await inbox_ask.read(None, ADMIN, "hermes:chat-9")
        assert asked["type"] == "approval" and asked["command"] == "rm x"
        assert [c["key"] for c in asked["choices"]] == ["once", "deny"]
        assert await inbox_ask.read(None, SimpleNamespace(id="u2", role="user"), "hermes:chat-9") == {"type": "open"}
        for bad in ({"choice": "once", "ref": "old"}, {"choice": "always", "ref": ref}, {"text": "好"}):
            with pytest.raises(inbox_ask.AskError):
                await inbox_ask.answer(None, ADMIN, "hermes:chat-9", **bad)
        assert await inbox_ask.answer(None, ADMIN, "hermes:chat-9", choice="once", ref=ref) == {"sent": True}
        assert await asyncio.wait_for(future, 1) == "once"

    asyncio.run(go())
