"""Chat writes and generated-image storage run off the event loop, without losing
each other's changes."""

import asyncio
import threading
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from open_webui.models import chats as chats_mod


@pytest.fixture
def table(monkeypatch, tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'chats.db'}", connect_args={"check_same_thread": False, "timeout": 30}
    )
    chats_mod.Chat.__table__.create(engine)
    session = sessionmaker(bind=engine)

    @contextmanager
    def get_db():
        with session() as s:
            yield s

    monkeypatch.setattr(chats_mod, "get_db", get_db)
    monkeypatch.setattr(chats_mod.ChatMessages, "upsert_message", lambda **_k: None)
    with get_db() as s:
        s.add(chats_mod.Chat(
            id="c1", user_id="u1", title="t", created_at=1, updated_at=1,
            chat={"title": "t", "history": {"currentId": "m1", "messages": {
                "m1": {"id": "m1", "role": "assistant", "content": ""}}}},
        ))
        s.commit()
    yield chats_mod.ChatTable()
    engine.dispose()


def test_concurrent_writers_of_one_chat_lose_nothing(table):
    """Two threads rewriting the same chat: every field each one set survives."""

    def writer(prefix):
        for i in range(15):
            table.upsert_message_to_chat_by_id_and_message_id("c1", "m1", {f"{prefix}{i}": i})
            table.add_message_status_to_chat_by_id_and_message_id("c1", "m1", {"by": prefix, "i": i})

    threads = [threading.Thread(target=writer, args=(p,)) for p in ("a", "b", "c")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    message = table.get_message_by_id_and_message_id("c1", "m1")
    for prefix in ("a", "b", "c"):
        for i in range(15):
            assert message[f"{prefix}{i}"] == i
    assert len(message["statusHistory"]) == 45


def test_the_chat_lock_is_reentrant_and_per_chat():
    with chats_mod.chat_write_lock("x"):
        with chats_mod.chat_write_lock("x"):
            pass
    got = []
    with chats_mod.chat_write_lock("x"):
        t = threading.Thread(target=lambda: chats_mod.chat_write_lock("y").__enter__() or got.append(1))
        t.start()
        t.join(timeout=2)
    assert got == [1]  # another chat is not held up


def test_socket_events_are_stored_on_the_chat_write_pool_before_they_go_out(monkeypatch):
    from open_webui.socket import main as socket_main

    order, threads = [], []

    def add_status(chat_id, message_id, status):
        threads.append(threading.current_thread().name)
        order.append(("stored", status["description"]))

    async def fake_emit(*_a, **_k):
        order.append(("sent", None))

    monkeypatch.setattr(socket_main.Chats, "add_message_status_to_chat_by_id_and_message_id", add_status)
    monkeypatch.setattr(socket_main.sio, "emit", fake_emit)
    monkeypatch.setattr(socket_main, "USER_POOL", {"u1": ["sid-1"]})
    emitter = socket_main.get_event_emitter({"user_id": "u1", "chat_id": "c1", "message_id": "m1"})
    asyncio.run(emitter({"type": "status", "data": {"description": "搜索中"}}))
    assert order == [("stored", "搜索中"), ("sent", None)]
    assert threads and threads[0].startswith("chat-db")


def test_events_that_store_nothing_do_not_touch_the_database(monkeypatch):
    from open_webui.socket import main as socket_main

    called = []
    monkeypatch.setattr(socket_main, "run_chat_db", lambda *a, **k: called.append(a))
    monkeypatch.setattr(socket_main.sio, "emit", lambda *a, **k: asyncio.sleep(0))
    monkeypatch.setattr(socket_main, "USER_POOL", {})
    emitter = socket_main.get_event_emitter({"user_id": "u1", "chat_id": "c1", "message_id": "m1"})
    asyncio.run(emitter({"type": "chat:completion", "data": {"content": "x"}}))
    assert called == []


def test_generated_images_are_stored_off_the_event_loop(monkeypatch):
    from open_webui.routers import images

    seen = {}

    def fake_upload(request, meta, data, content_type, user):
        seen["thread"] = threading.current_thread()
        return "/api/v1/files/f1/content"

    monkeypatch.setattr(images, "upload_image", fake_upload)

    async def scenario():
        seen["loop_thread"] = threading.current_thread()
        return await images.upload_image_async(None, {}, b"png", "image/png", SimpleNamespace(id="u"))

    assert asyncio.run(scenario()) == "/api/v1/files/f1/content"
    assert seen["thread"] is not seen["loop_thread"]
