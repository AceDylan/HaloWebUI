"""Exercise both HTTP create endpoints against isolated SQLite; never call a model or a vault."""
import asyncio
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from open_webui.models import chats
from open_webui.routers import answers, discussions
from open_webui.utils.auth import get_verified_user


@pytest.fixture
def env(monkeypatch):
    db = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    chats.Chat.__table__.create(db)
    sessions = sessionmaker(bind=db)

    @contextmanager
    def get_db():
        with sessions() as ses:
            yield ses

    monkeypatch.setattr(chats, "get_db", get_db)
    monkeypatch.setattr(chats.ChatMessages, "upsert_message", lambda **_: None)

    user = SimpleNamespace(id="owner", role="admin")
    models = {m: {"id": m, "name": m} for m in ("a", "b", "c")}
    starts = []

    async def catalog(request, user):
        return models, set()

    async def prepare(request, user, ref, research):
        return {"model": ref or "a", "name": ref or "a"}, research

    normalize = discussions.room.normalize_setup
    monkeypatch.setattr(discussions, "_models", catalog)
    monkeypatch.setattr(discussions.room, "normalize_setup", lambda *args: normalize(*args, excluded=lambda m: None))
    monkeypatch.setattr(answers, "_prepare", prepare)
    monkeypatch.setattr(answers, "may_inspect", lambda u: True)
    monkeypatch.setattr(discussions.room, "may_inspect", lambda u: True)

    for api in (answers, discussions):
        api._recent.clear()
        monkeypatch.setattr(api, "notes_for", lambda *a: [])
        monkeypatch.setattr(api, "_load_files", lambda ids, u: [
            {"id": fid, "name": fid, "type": "file", "text": "fixture"} for fid in dict.fromkeys(ids)
        ])

        def start(request, u, chat, run, *, history=None, api=api):
            starts.append(chat.id)
            api.LIVE[chat.id] = SimpleNamespace(user_id=u.id, run=run, ask=run)

        monkeypatch.setattr(api, "_start", start)

    app = FastAPI()
    app.include_router(answers.router, prefix="/answers")
    app.include_router(discussions.router, prefix="/discussions")
    app.dependency_overrides[get_verified_user] = lambda: user
    with TestClient(app) as client:
        yield client, starts, user
    for api in (answers, discussions):
        for chat_id in starts:
            api.LIVE.pop(chat_id, None)
        api._recent.clear()
    db.dispose()


BASE = {
    "answers": {"question": "问题", "planner": "a"},
    "discussions": {"question": "问题", "moderator": "c", "seats": [{"model": "a"}, {"model": "b"}], "rounds": 1},
}
CHANGES = {
    "answers": [{"question": "新问题"}, {"planner": "b"}, {"research": False}, {"local_inspect": True},
                {"assistant": "builtin:1"}, {"context": {"text": "另一段背景"}}, {"files": ["a"]}],
    "discussions": [{"question": "新问题"}, {"rounds": 3}, {"research": True}, {"moderator": "a"},
                    {"mode": "review"}, {"local_inspect": True}, {"auto_match": True}, {"smart": True},
                    {"context": {"text": "另一段背景"}}, {"files": ["a"]},
                    {"seats": [{"model": "b"}, {"model": "a"}]},
                    {"seats": [{"model": "a", "duty": "校核"}, {"model": "b"}]},
                    {"seats": [{"model": "a", "role": "反方"}, {"model": "b"}]},
                    {"seats": [{"model": "a", "assist": "auto"}, {"model": "b"}]},
                    {"seats": [{"model": "a", "assist": "pick", "assistant": "builtin:1"}, {"model": "b"}]}],
}


@pytest.mark.parametrize(("kind", "change"), [(k, d) for k, changes in CHANGES.items() for d in changes])
def test_changed_inputs_are_not_the_previous_run(env, kind, change):
    client, starts, _ = env
    base = {**BASE[kind], "client_key": "one"}

    def post(body):
        return client.post(f"/{kind}/", json=body)

    first = post(base)
    assert first.status_code == 200, first.text
    conflict = post({**base, **change})
    assert conflict.status_code == 409
    changed = post({**base, **change, "client_key": "two"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["id"] != first.json()["id"] and len(starts) == 2


@pytest.mark.parametrize("kind", BASE)
def test_effective_duplicate_binds_both_keys_and_preserves_order_and_ownership(env, kind):
    client, starts, user = env

    def post(key, **changes):
        return client.post(f"/{kind}/", json={**BASE[kind], "files": ["a", "b"], "client_key": key, **changes})

    first = post("first").json()
    # Equivalent after resolution, even if sent from another tab and with implicit defaults.
    implicit = {"planner": None} if kind == "answers" else {"seats": [{"model": "a", "assist": "generic"}, {"model": "b"}]}
    alias = post("alias", **implicit)
    assert alias.status_code == 200, alias.text
    assert alias.json()["deduplicated"] and alias.json()["id"] == first["id"] and len(starts) == 1
    assert post("alias", **implicit).json()["id"] == first["id"]
    assert post("alias", **implicit, files=["b", "a"]).status_code == 409
    assert post("third", files=["b", "a"]).json()["id"] != first["id"]
    user.id = "another-owner"
    assert post("first").json()["id"] not in starts[:-1]
    assert len(starts) == 3


@pytest.mark.parametrize("kind", BASE)
def test_real_retry_survives_capacity_and_deleted_run_is_not_reused(env, monkeypatch, kind):
    client, starts, _ = env
    api = answers if kind == "answers" else discussions

    def post(key):
        return client.post(f"/{kind}/", json={**BASE[kind], "client_key": key})

    first = post("k").json()
    with monkeypatch.context() as patch:
        patch.setattr(api, "_check_capacity", lambda user: pytest.fail("a replay is not a new run"))
        # A confirmed key does not depend on model or file availability after launch.
        with patch.context() as no_files:
            no_files.setattr(api, "_load_files", lambda *args: pytest.fail("do not reload on exact key replay"))
            assert post("k").json()["id"] == first["id"]
        assert post("alias").json()["id"] == first["id"]
    chats.Chats.delete_chat_by_id_and_user_id(first["id"], "owner")
    assert post("k").json()["id"] != first["id"]
    assert len(starts) == 2


@pytest.mark.parametrize("kind", BASE)
def test_failed_run_allows_fresh_attempt_but_original_key_stays_bound(env, kind):
    client, starts, _ = env
    api = answers if kind == "answers" else discussions

    def post(key, **change):
        return client.post(f"/{kind}/", json={**BASE[kind], "client_key": key, **change})

    first = post("first").json()["id"]
    api.LIVE.pop(first)
    chats.Chats.set_chat_meta_value_by_id(first, api.META_KEY, {"status": "error"})
    assert post("second").json()["id"] != first
    assert post("first").json()["id"] == first  # not shadowed by newer semantic match
    assert post("first", question="different").status_code == 409
    assert len(starts) == 2


@pytest.mark.parametrize("kind", BASE)
def test_concurrent_double_click_starts_only_one_per_worker(env, kind):
    import asyncio
    import httpx
    client, starts, _ = env

    async def both():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=client.app), base_url="http://test") as api:
            return await asyncio.gather(*[
                api.post(f"/{kind}/", json={**BASE[kind], "client_key": key}) for key in ("tab-a", "tab-b")
            ])

    a, b = asyncio.run(both())
    assert a.status_code == b.status_code == 200
    assert a.json()["id"] == b.json()["id"] and len(starts) == 1


@pytest.mark.parametrize("kind", BASE)
def test_no_receipt_does_not_guess_at_older_chat(env, kind):
    client, starts, _ = env
    api = answers if kind == "answers" else discussions
    first = client.post(f"/{kind}/", json=BASE[kind]).json()["id"]
    # Existing chats from before this logic do not have a comparable fingerprint.
    api._recent.clear()
    assert client.post(f"/{kind}/", json=BASE[kind]).json()["id"] != first
    assert len(starts) == 2

def test_simultaneous_followups_never_overwrite_history_or_start_two_workers(env, monkeypatch):
    client, starts, user = env
    detail = client.post("/discussions/", json=BASE["discussions"]).json()
    cid, parent = detail["id"], detail["asks"][0]["id"]
    discussions.LIVE.pop(cid)
    starts.clear()
    monkeypatch.setattr(discussions, "_stand_in", lambda *args: [])

    async def scenario():
        # Two requests read a settled thread. One finishes preparing AND its worker finishes
        # before the other's model lookup returns: checking LIVE alone still loses history.
        readiness, release = asyncio.Event(), asyncio.Event()
        async def catalog(*_):
            if not readiness.is_set():
                readiness.set()
                await release.wait()
            return {}, set()
        monkeypatch.setattr(discussions, "_models", catalog)
        def send(question):
            return discussions.ask_again(None, cid, discussions.AskForm(question=question), user)
        slow = asyncio.create_task(send("draft A"))
        await readiness.wait()
        try:
            winner = await send("draft B")
            assert winner["asks"][-1]["question"] == "draft B"
            discussions.LIVE.pop(cid)
        finally:
            release.set()
        with pytest.raises(HTTPException) as rejected:
            await slow
        assert rejected.value.status_code == 409
    asyncio.run(scenario())
    assert starts == [cid]
    detail = client.get(f"/discussions/{cid}").json()
    assert [a["question"] for a in detail["asks"]] == ["问题", "draft B"]
    messages = chats.Chats.get_chat_by_id(cid).chat["history"]["messages"]
    assert len(messages) == 4 and messages[parent]["childrenIds"] == [detail["asks"][-1]["userMessageId"]]
    # A delayed replay from another tab must not act as an intentional new follow-up.
    old = client.post(f"/discussions/{cid}/ask", json={"question": "draft A", "parent_ask_id": parent})
    assert old.status_code == 409 and starts == [cid]


def test_followup_store_failure_does_not_launch_a_worker(env, monkeypatch):
    client, starts, _ = env
    cid = client.post("/discussions/", json=BASE["discussions"]).json()["id"]
    discussions.LIVE.pop(cid)
    starts.clear()
    client.get(f"/discussions/{cid}")
    monkeypatch.setattr(discussions, "_stand_in", lambda *args: [])
    monkeypatch.setattr(chats.Chats, "update_chat_by_id", lambda *args, **kwargs: None)
    assert client.post(f"/discussions/{cid}/ask", json={"question": "draft"}).status_code == 503
    assert not starts and len(client.get(f"/discussions/{cid}").json()["asks"]) == 1


@pytest.mark.parametrize("kind", BASE)
def test_stop_endpoints_refuse_to_confirm_a_missing_worker_handle(env, kind):
    client, starts, _ = env
    cid = client.post(f"/{kind}/", json=BASE[kind]).json()["id"]
    # The fake run registration has state, but no cancellable task handle.
    receipt = client.post(f"/{kind}/{cid}/stop").json()
    assert receipt["running"] is True and not receipt["stopped"] and receipt["stop_state"] == "unconfirmed"
    assert client.delete(f"/{kind}/{cid}").status_code == 409
    assert client.get(f"/{kind}/{cid}").status_code == 200
