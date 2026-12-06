"""A chat's own 思考强度 lives in chat.meta, is written only by the chat's owner, and is what
the reasoning-sync plugin gets back for that chat's session id."""

from fastapi import FastAPI
from fastapi.testclient import TestClient

from open_webui.haloclaw import router as haloclaw_router
from open_webui.models.chats import ChatForm, Chats
from open_webui.utils.hermes_chat_effort import EFFORT_KEY, chat_effort, remember_chat_effort


def _chat(user_id, title="hermes chat"):
    chat = Chats.insert_new_chat(user_id, ChatForm(chat={"title": title}))
    assert chat is not None
    return chat


def _effort(client, **params):
    response = client.get("/api/v1/haloclaw/runtime/reasoning-effort", params=params)
    assert response.status_code == 200
    return response.json()["reasoning_effort"]


def test_remember_and_forget_keep_other_meta_and_updated_at():
    chat = _chat("effort-user-1")
    before = Chats.get_chat_by_id(chat.id)

    assert remember_chat_effort(chat.id, "effort-user-1", "low")
    assert chat_effort(chat.id) == "low"
    after = Chats.get_chat_by_id(chat.id)
    assert after.meta[EFFORT_KEY] == "low"
    assert after.updated_at == before.updated_at

    assert remember_chat_effort(chat.id, "effort-user-1", None)
    assert chat_effort(chat.id) is None
    assert EFFORT_KEY not in Chats.get_chat_by_id(chat.id).meta
    assert remember_chat_effort(chat.id, "effort-user-1", None)  # forgetting twice is fine


def test_only_the_owner_writes_and_unknown_levels_are_not_kept():
    chat = _chat("effort-user-2")

    assert not remember_chat_effort(chat.id, "someone-else", "max")
    assert chat_effort(chat.id) is None

    assert remember_chat_effort(chat.id, "effort-user-2", "turbo")
    assert chat_effort(chat.id) is None


def test_other_sessions_have_no_chat_level():
    assert chat_effort(None) is None
    assert chat_effort("") is None
    assert chat_effort("20261206_152316_e04f31dc") is None  # a Telegram session
    assert chat_effort("x" * 500) is None


def test_runtime_endpoint_answers_the_chats_level_else_the_default(monkeypatch):
    monkeypatch.setattr(haloclaw_router.HALOCLAW_DEFAULT_REASONING_EFFORT, "value", "high")
    app = FastAPI()
    app.include_router(haloclaw_router.router, prefix="/api/v1/haloclaw")
    client = TestClient(app)
    chat = _chat("effort-user-3")

    assert _effort(client) == "high"
    assert _effort(client, session_id=chat.id) == "high"

    remember_chat_effort(chat.id, "effort-user-3", "medium")
    assert _effort(client, session_id=chat.id) == "medium"
    assert _effort(client, session_id="20261206_152316_e04f31dc") == "high"
    assert _effort(client) == "high"
