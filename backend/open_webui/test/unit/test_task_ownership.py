import asyncio
from types import SimpleNamespace

from open_webui import tasks as task_registry


def test_a_task_belongs_to_the_user_it_was_started_for(monkeypatch):
    from open_webui.models import chats

    monkeypatch.setattr(
        chats.Chats,
        "get_chat_by_id",
        lambda chat_id: SimpleNamespace(user_id="owner") if chat_id == "chat-1" else None,
    )

    async def scenario():
        async def idle():
            await asyncio.sleep(10)

        recorded, _ = task_registry.create_task(idle(), id="local", owner_id="alice")
        by_chat, _ = task_registry.create_task(idle(), id="chat-1")
        unknown, _ = task_registry.create_task(idle(), id="local")
        try:
            assert task_registry.task_owner_id(recorded) == "alice"
            # Created without one: the chat's owner.
            assert task_registry.task_owner_id(by_chat) == "owner"
            # A temporary chat's id says nothing about who started it.
            assert task_registry.task_owner_id(unknown) is None
        finally:
            for task_id in (recorded, by_chat, unknown):
                await task_registry.stop_task(task_id)

    asyncio.run(scenario())


def test_a_task_that_saves_and_returns_on_cancel_counts_as_stopped():
    """A streamed reply keeps what it wrote and returns; the chat page and 任务收件箱 only
    believe a stop whose status is True."""
    ended = []

    async def streamed_reply():
        try:
            await asyncio.sleep(10)
        except asyncio.CancelledError:
            await asyncio.sleep(0)  # saves the partial reply
            ended.append("saved")

    async def fails_while_stopping():
        try:
            await asyncio.sleep(10)
        finally:
            raise RuntimeError("cleanup failed")

    async def scenario():
        for work in (streamed_reply, fails_while_stopping, lambda: asyncio.sleep(10)):
            task_id, task = task_registry.create_task(work(), id="chat-stop")
            await asyncio.sleep(0)
            receipt = await task_registry.stop_task(task_id)
            assert receipt["status"] is True and task.done()
            assert task_registry.get_task(task_id) is None
        await asyncio.sleep(0)
        assert task_registry.list_task_ids_by_chat_id("chat-stop") == []

    asyncio.run(scenario())
    assert ended == ["saved"]
