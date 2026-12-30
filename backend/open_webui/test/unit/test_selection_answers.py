"""「提问 / 解释 / 核实」: the answer is made and stored on the server, whatever becomes of the page."""

import asyncio
import json
import time
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from starlette.responses import StreamingResponse

import open_webui.config  # noqa: F401
from open_webui.routers import selection_answers as router
from open_webui.utils import fact_check as fc
from open_webui.utils import selection_answers as sa
from open_webui.utils.auth import get_verified_user
from open_webui.utils.chat_snapshot import merge_chat_snapshot

TURN = "answer-0001"


def thread(state="streaming", content="", at=1, **extra):
    return {"id": "t1", "sourceMessageId": "m1", "updatedAt": at, "draft": "", "turns": [
        {"id": "q-1", "role": "user", "displayContent": "是什么"},
        {"id": TURN, "role": "assistant", "content": content, "state": state}], **extra}


def held(*items):
    return {"title": "x", "selectionThreads": {"version": 1, "items": list(items)}}


class FakeChats:
    """One chat, saved through the real merge."""

    def __init__(self):
        self.chat = {"title": "x"}

    def get_chat_owner_id(self, id):
        return {"c1": "u1", "c2": "u2"}.get(id)

    def get_chat_by_id_and_user_id(self, id, user_id):
        return SimpleNamespace(chat=json.loads(json.dumps(self.chat))) if (id, user_id) == ("c1", "u1") else None

    def update_chat_by_id(self, id, chat, *, base_chat, **_kw):
        self.chat = merge_chat_snapshot(self.chat, chat, base_chat)
        return True

    @property
    def threads(self):
        return (self.chat.get("selectionThreads") or {}).get("items") or []


@pytest.fixture
def chats(monkeypatch):
    fake = FakeChats()
    monkeypatch.setattr(sa, "Chats", fake)
    monkeypatch.setattr(router, "Chats", fake)
    sa.JOBS.clear()
    yield fake
    sa.JOBS.clear()


@pytest.fixture
def client(chats, monkeypatch):
    app = FastAPI()
    app.state.config = SimpleNamespace(ENABLE_WEB_SEARCH=True, USER_PERMISSIONS={})
    app.include_router(router.router, prefix="/s")
    user = SimpleNamespace(id="u1", role="admin")
    app.dependency_overrides[get_verified_user] = lambda: user
    monkeypatch.setattr(router, "has_permission", lambda *_a: False)
    with TestClient(app) as c:
        c.user, c.config = user, app.state.config
        yield c


def answering(monkeypatch, chunks=("你", "好😀"), gap=0.0, fail=None):
    """``main.chat_completion`` streaming *chunks*; what it was asked is returned."""
    import sys

    seen = {}

    async def chat_completion(request, body, user):
        seen.update(body=body, raw=json.loads(await request.body()), user=user, gone=await request.is_disconnected())
        if fail:
            raise fail

        async def events():
            for chunk in chunks:
                await asyncio.sleep(gap)
                yield "data: " + json.dumps({"choices": [{"delta": {"content": chunk}}]}) + "\n\n"
            yield 'data: {"choices": [], "usage": {"total_tokens": 7}}\n\ndata: [DONE]\n\n'

        return StreamingResponse(events())

    monkeypatch.setitem(sys.modules, "open_webui.main", SimpleNamespace(chat_completion=chat_completion))
    return seen


def ask(client, **over):
    return client.post("/s", json={"id": TURN, "chat_id": "c1", "thread": thread(),
                                   "completion": {"model": "gpt-chat", "messages": [], "chat_id": "c2", "id": "m1"}, **over})


def settle(client, seen=0):
    end = time.time() + 5
    text = ""
    while time.time() < end:
        out = client.get(f"/s/{TURN}", params={"seen": seen}).json()
        text, seen = text + out["text"], out["seen"]
        if out["state"] != "streaming":
            return {**out, "all": text}
    raise AssertionError("still streaming")


def test_the_answer_is_stored_though_no_page_reads_it(client, chats, monkeypatch):
    asked = answering(monkeypatch, gap=0.05)
    assert ask(client).json()["state"] == "streaming"
    assert chats.threads[0]["turns"][1]["state"] == "streaming"  # the question is safe already
    end = time.time() + 5
    while chats.threads[0]["turns"][1]["state"] == "streaming" and time.time() < end:
        time.sleep(0.02)
    assert chats.threads[0]["turns"][1] == {"id": TURN, "role": "assistant", "content": "你好😀", "state": "done",
                                             "model": "gpt-chat", "usage": {"total_tokens": 7}}
    # its own chat only, never a message's reply, and read as the page would have posted it
    assert asked["body"]["chat_id"] == "c1" and "id" not in asked["body"] and asked["body"]["stream"] is True
    assert asked["raw"] == asked["body"] and asked["gone"] is False


def test_a_page_reads_on_from_where_it_was(client, monkeypatch):
    answering(monkeypatch, ("一", "二😀", "三"), gap=0.3)
    ask(client)
    done = settle(client)
    assert done["state"] == "done" and done["all"] == "一二😀三" and done["model"] == "gpt-chat"
    assert client.get(f"/s/{TURN}", params={"seen": 2}).json()["text"] == "😀三"
    assert client.get(f"/s/{TURN}", params={"seen": 99}).json() | {"usage": None} == {
        "id": TURN, "state": "done", "from": 0, "text": "一二😀三", "seen": 4, "error": "", "model": "gpt-chat", "usage": None}


def test_asking_twice_starts_one(client, monkeypatch):
    answering(monkeypatch, gap=0.1)
    ask(client)
    job = sa.JOBS[TURN]
    assert ask(client).status_code == 200 and sa.JOBS[TURN] is job
    client.user.id = "u2"
    assert ask(client, chat_id="c2").status_code == 400  # someone else's
    assert client.get(f"/s/{TURN}").status_code == 404
    client.delete(f"/s/{TURN}")
    assert TURN in sa.JOBS


def test_a_failure_says_why_and_keeps_the_part(client, chats, monkeypatch):
    answering(monkeypatch, fail=HTTPException(503, "上游暂时不可用"))
    ask(client)
    assert settle(client)["error"] == "上游暂时不可用"
    assert chats.threads[0]["turns"][1]["state"] == "error" and chats.threads[0]["turns"][1]["error"] == "上游暂时不可用"
    sa.JOBS.clear()
    answering(monkeypatch, chunks=())
    ask(client)
    assert settle(client)["error"] == sa.EMPTY


def test_a_deleted_thread_stops_and_stays_deleted(client, chats, monkeypatch):
    answering(monkeypatch, gap=0.2)
    ask(client)
    chats.chat = held()
    client.delete(f"/s/{TURN}")
    time.sleep(0.6)
    assert chats.threads == [] and client.get(f"/s/{TURN}").status_code == 404


def test_what_it_refuses(client, monkeypatch):
    answering(monkeypatch)
    assert ask(client, chat_id="c2").status_code == 404
    assert ask(client, completion=None).status_code == 400
    assert ask(client, thread={"id": "t1", "turns": [{"id": "other-turn"}]}).status_code == 400
    assert ask(client, thread={"id": "t1", "turns": []}).status_code == 400
    assert not sa.JOBS
    for n in range(sa.MAX_RUNNING):
        sa.JOBS[str(n)] = sa.Job(id=str(n), user_id="u1", chat_id="", thread_id="t")
    assert ask(client).status_code == 429
    assert sa.running() == sa.MAX_RUNNING


def test_a_temporary_chat_is_not_stored(client, chats, monkeypatch):
    asked = answering(monkeypatch)
    ask(client, chat_id="")
    assert settle(client)["state"] == "done"
    assert chats.threads == [] and asked["body"]["chat_id"] is None


def test_verify_with_the_model_picked(client, chats, monkeypatch):
    async def tools(_request, _user, model):
        replies = [{"checkable": True, "claim": "高", "search": "高"},
                   {"verdict": "true", "summary": "对", "points": [{"text": "对", "sources": [1]}]}]

        async def reply(_messages):
            return json.dumps(replies.pop(0))

        async def search(_question):
            return {"sources": [{"title": "a", "url": "https://a.example", "excerpt": "高"}]}

        return fc.Tools(ask=reply, search=search), model or "gpt-chat"

    monkeypatch.setattr(router, "_verify_tools", tools)
    body = {"completion": None, "verify": {"quote": "它高", "model": "gemini-chat"}}
    ask(client, **body)
    done = settle(client)
    assert "✅ 属实" in done["all"] and done["model"] == "gemini-chat"
    assert chats.threads[0]["turns"][1]["model"] == "gemini-chat"
    sa.JOBS.clear()
    client.config.ENABLE_WEB_SEARCH = False
    assert ask(client, **body).status_code == 400
    client.config.ENABLE_WEB_SEARCH = True
    client.user.role = "user"
    assert ask(client, **body).status_code == 403
    client.user.role = "admin"
    sa.JOBS["x"] = sa.Job(id="x", user_id="u1", chat_id="", thread_id="t", verify=True)
    assert ask(client, **body).status_code == 429


# --- the page's own save, against what the server wrote --------------------------------------------

def merged(current, incoming, base):
    return merge_chat_snapshot(current, incoming, base)["selectionThreads"]["items"]


def test_two_saves_at_once_keep_the_finished_answer():
    # 2026-12-30: the last save, based on the one before the last, was dropped for the part before it
    done, part, before = held(thread("done", "完整回答", 3)), held(thread(content="半句", at=2)), held(thread())
    assert merged(part, done, before)[0]["turns"][1]["content"] == "完整回答"
    # and a page that is behind does not put the part back, but its other changes count
    out = merged(done, held(thread(content="半句", at=9, pinned=True)), before)[0]
    assert out["turns"][1]["content"] == "完整回答" and out["pinned"] is True


def test_threads_are_merged_one_by_one():
    other = {"id": "t2", "turns": []}
    assert [t["id"] for t in merged(held(thread(), other), held(thread(at=5)), held(thread()))] == ["t1", "t2"]
    assert merged(held(thread("done", "好", 3)), held(), held(thread())) == []  # deleted here
    assert merged(held(), held(thread(at=5)), held(thread())) == []  # deleted there
    assert merged({"title": "x"}, held(other), {"title": "x"}) == [other]


def test_turns_are_merged_one_by_one():
    more = thread("done", "好", 5)
    more["turns"].append({"id": "q-2", "role": "user"})
    mine = thread("done", "好", 6, draft="想问")
    out = merged(held(more), held(mine), held(thread()))[0]
    assert [t["id"] for t in out["turns"]] == ["q-1", TURN, "q-2"] and out["draft"] == "想问"
    asked_again = {**thread("done", "好", 7), "turns": [{"id": "q-1", "role": "user"}, {"id": "a-2", "role": "assistant"}]}
    assert [t["id"] for t in merged(held({**thread("done", "好", 5), "pinned": True}), held(asked_again), held(thread("done", "好", 4)))[0]["turns"]] == ["q-1", "a-2"]
