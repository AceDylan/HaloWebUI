"""Stop through the same task and Inbox entry points as a browser. Real task
registration, chat SQLite writes and recovery file; no network or inference."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from open_webui import tasks
from open_webui.models.chats import ChatForm, Chats
from open_webui.models.users import Users
from open_webui.utils import hermes_agent as agent, task_inbox


class Gateway:
    def __init__(self):
        self.stream = asyncio.Event()
        self.resume_poll = asyncio.Event()
        self.stop_code = 202
        self.status = (200, {"status": "running"})
        self.requests = []

    class Response:
        def __init__(self, status, body):
            self.status, self.body = status, body

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            pass

        async def json(self):
            return self.body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass

    def post(self, url, **_):
        self.requests.append(("POST", url))
        if url.endswith("/runs"):
            return self.Response(200, {"run_id": "run-first"})
        assert url.endswith("/runs/run-first/stop")
        if self.stop_code is None:
            raise asyncio.TimeoutError
        return self.Response(self.stop_code, {"accepted": True})

    def get(self, url, **_):
        self.requests.append(("GET", url))
        if url.endswith("/events"):
            async def wait():
                self.stream.set()
                await asyncio.Event().wait()
            resp = self.Response(200, {})
            resp.content = SimpleNamespace(readline=wait)
            return resp
        assert url.endswith("/runs/run-first")
        self.resume_poll.set()
        return self.Response(*self.status)


def install(monkeypatch, tmp_path):
    gateway = Gateway()
    user = SimpleNamespace(id="stop-owner", role="user", settings=None)
    monkeypatch.setattr(agent, "DATA_DIR", tmp_path)
    monkeypatch.setattr(agent, "get_event_emitter", lambda *_: AsyncMock())
    monkeypatch.setattr(agent, "get_event_call", lambda *_: AsyncMock())
    monkeypatch.setattr(agent, "_schedule_completion_webhook", lambda *_: None)
    monkeypatch.setattr(agent, "_api_key_for_base_url", lambda *_: "")
    monkeypatch.setattr(agent, "_resolve_hermes_connection", lambda *_: ("http://fake/v1", "", "hermes-agent"))
    monkeypatch.setattr(agent.aiohttp, "ClientSession", lambda **_: gateway)
    monkeypatch.setattr(Users, "get_user_by_id", lambda uid: user if uid == user.id else None)
    message = {"id": "m", "role": "assistant", "content": "", "done": False}
    chat = Chats.insert_new_chat(user.id, ChatForm(chat={"title": "stop test", "history": {
        "messages": {"m": message}, "currentId": "m"}}))
    return gateway, user, chat.id


async def launch(user, cid):
    return await agent.run_hermes_agent(
        SimpleNamespace(), {"messages": [{"role": "user", "content": "test"}], "model": "hermes-agent"},
        user, {"chat_id": cid, "message_id": "m", "session_id": "s", "features": {}},
        {"id": "hermes-agent"}, [], {})


async def start(user, cid, gateway):
    result = await launch(user, cid)
    await asyncio.wait_for(gateway.stream.wait(), 2)
    return result["task_id"]


async def inbox(user, cid, tid):
    return await task_inbox.remove_inbox_item(None, user, item_id=f"hermes:{cid}", stop_ref=tid, action="stop")


@pytest.mark.parametrize("stop_code,status", [
    (503, (503, {})), (None, (200, {"status": "running"})), (202, (200, {"status": "stopping"})),
    (202, (404, {})), (200, (200, {"run_id": "successor", "status": "cancelled"})),
])
def test_no_false_stop_or_lost_retry_handle(monkeypatch, tmp_path, stop_code, status):
    async def scenario():
        gateway, user, cid = install(monkeypatch, tmp_path)
        tid = await start(user, cid, gateway)
        worker = tasks.get_task(tid)
        gateway.stop_code, gateway.status = stop_code, status
        assert (await inbox(SimpleNamespace(id="someone-else"), cid, tid))["outcome"] == "unconfirmed"
        assert not any(url.endswith("/stop") for _, url in gateway.requests)
        result = await inbox(user, cid, tid)
        assert result["outcome"] == "unconfirmed" and not result["dismissed"] and not result["stopped"]
        assert not worker.done() and tasks.hermes_task_for_message(user.id, cid, "m") == tid
        current = Chats.get_message_by_id_and_message_id(cid, "m")
        assert not current.get("done") and not current.get("stoppedByUser")
        assert agent._load_inflight()[cid]["stop_pending"] is True

        gateway.status = (200, {"run_id": "run-first", "status": "cancelled"})
        assert (await inbox(user, cid, tid))["outcome"] == "stopped"
        await asyncio.wait_for(worker, 2)
        final = Chats.get_message_by_id_and_message_id(cid, "m")
        assert final["done"] and final["stoppedByUser"] and final["hermes_run"]["run_id"] == "run-first"
        assert cid not in agent._load_inflight()
        assert (await inbox(user, cid, tid))["outcome"] == "unconfirmed"
    asyncio.run(scenario())


@pytest.mark.parametrize("status", ["completed", "failed", "interrupted"])
def test_natural_outcome_wins_stop_race(monkeypatch, tmp_path, status):
    async def scenario():
        gateway, user, cid = install(monkeypatch, tmp_path)
        tid = await start(user, cid, gateway)
        worker = tasks.get_task(tid)
        gateway.status = (200, {"status": status, "output": "actual answer", "error": "actual failure"})
        result = await inbox(user, cid, tid)
        assert result["outcome"] == "ended" and not result["stopped"]
        await asyncio.wait_for(worker, 2)
        final = Chats.get_message_by_id_and_message_id(cid, "m")
        assert final["done"] and not final.get("stoppedByUser")
        if status == "completed":
            assert final["content"] == "actual answer"
        else:
            assert final["error"]["content"]
        assert cid not in agent._load_inflight()
    asyncio.run(scenario())


def test_restart_recovers_same_run_without_replaying_uncertain_stop(monkeypatch, tmp_path):
    async def scenario():
        gateway, user, cid = install(monkeypatch, tmp_path)
        tid = await start(user, cid, gateway)
        assert (await tasks.stop_task(tid)) == {"status": False, "outcome": "unconfirmed"}
        worker = tasks.get_task(tid)
        worker.cancel()  # process going away after the unconfirmed request
        with pytest.raises(asyncio.CancelledError):
            await worker
        assert agent._load_inflight()[cid]["run_id"] == "run-first"
        assert not Chats.get_message_by_id_and_message_id(cid, "m").get("stopped")
        before = list(gateway.requests)
        gateway.resume_poll.clear()
        gateway.status = (404, {})
        monkeypatch.setattr(agent, "HERMES_AGENT_RECOVERY_MAX_SECONDS", 0)
        assert agent.resume_inflight_runs(SimpleNamespace(state=SimpleNamespace())) == 1
        await asyncio.wait_for(gateway.resume_poll.wait(), 2)
        new = tasks.hermes_task_for_message(user.id, cid, "m")
        assert new and new != tid and agent._load_inflight()[cid]["stop_pending"]
        assert (await inbox(user, cid, tid))["outcome"] == "unconfirmed"
        assert not any(method == "POST" for method, _ in gateway.requests[len(before):])
        assert (await inbox(user, cid, new))["outcome"] == "unconfirmed"
        recovered = tasks.get_task(new)
        gateway.status = (200, {"status": "cancelled"})
        assert (await tasks.stop_task(new)) == {"status": True, "outcome": "stopped"}
        await asyncio.wait_for(recovered, 2)
        assert Chats.get_message_by_id_and_message_id(cid, "m")["stoppedByUser"]
        assert cid not in agent._load_inflight()
    asyncio.run(scenario())


def test_local_brief_can_stop_before_any_remote_launch(monkeypatch, tmp_path):
    async def scenario():
        gateway, user, cid = install(monkeypatch, tmp_path)
        preparing = asyncio.Event()

        async def local_prep(*_args):
            preparing.set()
            await asyncio.Event().wait()

        monkeypatch.setattr(agent, "_studio_prep_brief", local_prep)
        tid = (await launch(user, cid))["task_id"]
        await asyncio.wait_for(preparing.wait(), 2)
        worker = tasks.get_task(tid)
        assert (await tasks.stop_task(tid))["outcome"] == "stopped"
        await asyncio.wait_for(worker, 2)
        assert not gateway.requests and Chats.get_message_by_id_and_message_id(cid, "m")["stoppedByUser"]
    asyncio.run(scenario())
