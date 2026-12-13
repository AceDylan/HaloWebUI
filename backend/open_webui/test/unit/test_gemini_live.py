"""实时语音（Gemini Live）：协议拼装、事件拆分、Hermes 交接和 WebSocket 中转。"""

import asyncio
import base64
import json
import socket
import threading
from types import SimpleNamespace

import pytest
from aiohttp import WSMsgType, web
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from open_webui.routers import live
from open_webui.utils import gemini_live as gl


# ---------------------------------------------------------------- 纯函数


def test_setup_has_voice_tools_compression_and_resumption():
    setup = gl.build_setup(model="gemini-4-live", voice="Puck", instruction="hi")["setup"]
    assert setup["model"] == "models/gemini-4-live"
    assert setup["generationConfig"]["responseModalities"] == ["AUDIO"]
    speech = setup["generationConfig"]["speechConfig"]
    assert speech == {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": "Puck"}}}
    declaration = setup["tools"][0]["functionDeclarations"][0]
    assert declaration["name"] == "ask_hermes"
    assert declaration["behavior"] == "NON_BLOCKING"
    assert {"googleSearch": {}} in setup["tools"]
    assert setup["contextWindowCompression"] == {"slidingWindow": {}}
    assert setup["sessionResumption"] == {}
    assert setup["inputAudioTranscription"] == {} and setup["outputAudioTranscription"] == {}


def test_setup_resumes_with_handle_and_language():
    setup = gl.build_setup(
        model="models/x", voice="", instruction="i", language="zh-Hans", handle="h1"
    )["setup"]
    assert setup["model"] == "models/x"
    assert setup["sessionResumption"] == {"handle": "h1"}
    speech = setup["generationConfig"]["speechConfig"]
    assert speech["languageCode"] == "zh-Hans"
    assert speech["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"] == gl.DEFAULT_VOICE


def test_parse_server_message_events():
    audio = base64.b64encode(b"\x01\x02").decode()
    events = gl.parse_server_message(
        {
            "serverContent": {
                "inputTranscription": {"text": "你好"},
                "modelTurn": {"parts": [{"inlineData": {"data": audio}}, {"text": "x"}]},
                "outputTranscription": {"text": "嗨"},
                "interrupted": True,
                "turnComplete": True,
            }
        }
    )
    assert events == [
        ("transcript", "user", "你好"),
        ("audio", b"\x01\x02"),
        ("transcript", "assistant", "嗨"),
        ("interrupted",),
        ("turn_complete",),
    ]
    assert gl.parse_server_message({"setupComplete": {}}) == [("setup_complete",)]
    assert gl.parse_server_message(
        {"toolCall": {"functionCalls": [{"id": "c1", "name": "ask_hermes", "args": {"task": "t"}}]}}
    ) == [("tool_call", "c1", "ask_hermes", {"task": "t"})]
    assert gl.parse_server_message({"toolCallCancellation": {"ids": ["c1"]}}) == [
        ("tool_cancel", ["c1"])
    ]
    assert gl.parse_server_message({"goAway": {"timeLeft": "5s"}}) == [("go_away", "5s")]
    assert gl.parse_server_message(
        {"sessionResumptionUpdate": {"newHandle": "h", "resumable": True}}
    ) == [("handle", "h")]
    # 生成中或调用工具时句柄不可用，不能拿来续接。
    assert gl.parse_server_message(
        {"sessionResumptionUpdate": {"newHandle": "", "resumable": False}}
    ) == []
    assert gl.parse_server_message("garbage") == []
    assert gl.parse_server_message({"toolCall": {"functionCalls": [{"name": "no-id"}]}}) == []


def test_context_messages_keeps_recent_text_within_budget(monkeypatch):
    monkeypatch.setattr(gl, "CONTEXT_MAX_CHARS", 10)
    raw = [
        {"role": "system", "content": "skip"},
        {"role": "user", "content": "aaaaaaaa"},
        {"role": "assistant", "content": [{"type": "text"}]},
        {"role": "assistant", "content": "  bbbbbb  "},
        {"role": "user", "content": "cc"},
    ]
    assert gl.context_messages(raw) == [
        {"role": "user", "content": "a…"},
        {"role": "assistant", "content": "bbbbbb"},
        {"role": "user", "content": "cc"},
    ]
    assert gl.context_messages("nope") == []


def test_system_instruction_carries_context():
    text = gl.system_instruction([{"role": "user", "content": "上次说到哪"}])
    assert text.startswith(gl.PERSONA)
    assert "用户：上次说到哪" in text
    assert gl.system_instruction([]) == gl.PERSONA


def test_hermes_payload_uses_chat_as_session_only_for_saved_chats():
    history = [{"role": "user", "content": "q"}]
    payload = gl.hermes_run_payload("查磁盘", "hermes-agent", history, "chat-1")
    assert payload["session_id"] == "chat-1"
    assert payload["model"] == "hermes-agent"
    assert payload["input"].endswith("查磁盘")
    assert payload["conversation_history"] == history
    assert "session_id" not in gl.hermes_run_payload("t", "m", [], "local")
    assert "session_id" not in gl.hermes_run_payload("t", "m", [], None)


def test_tool_response_and_failure_text():
    ok = gl.tool_response("c1", "done")["toolResponse"]["functionResponses"][0]
    assert ok == {
        "id": "c1",
        "name": "ask_hermes",
        "response": {"result": "done", "scheduling": "WHEN_IDLE"},
    }
    bad = gl.tool_response("c2", "boom", ok=False)["toolResponse"]["functionResponses"][0]
    assert bad["response"]["error"] == "boom"
    assert gl.run_failure_text({"status": "failed", "error": {"message": "disk"}}) == (
        "Hermes 执行失败了：disk"
    )
    assert gl.run_failure_text({"status": "weird"}) == "Hermes 没能完成这个任务"
    assert gl.hermes_task_text({"task": "  做点事 "}) == "做点事"
    assert gl.hermes_task_text({"task": 3}) == ""
    assert gl.spoken_result("") == "Hermes 已完成，但没有返回文字。"


# ---------------------------------------------------------------- WebSocket 中转


class FakeGemini:
    """在独立线程里跑的假 Gemini Live：记下收到的消息，按脚本回话。"""

    def __init__(self, script):
        self.script = script
        self.received: list[list[dict]] = []
        self.headers: list[dict] = []
        self.loop = asyncio.new_event_loop()
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        self.port = sock.getsockname()[1]
        sock.close()
        ready = threading.Event()
        self.thread = threading.Thread(target=self._serve, args=(ready,), daemon=True)
        self.thread.start()
        assert ready.wait(10)

    @property
    def url(self):
        return f"ws://127.0.0.1:{self.port}/live"

    def _serve(self, ready):
        asyncio.set_event_loop(self.loop)
        app = web.Application()
        app.router.add_get("/live", self._handler)
        runner = web.AppRunner(app)
        self.loop.run_until_complete(runner.setup())
        self.loop.run_until_complete(web.TCPSite(runner, "127.0.0.1", self.port).start())
        ready.set()
        self.loop.run_forever()

    async def _handler(self, request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        index = len(self.received)
        messages: list[dict] = []
        self.received.append(messages)
        self.headers.append(dict(request.headers))
        async for message in ws:
            if message.type != WSMsgType.TEXT:
                continue
            data = json.loads(message.data)
            messages.append(data)
            for reply in self.script(index, data, messages):
                if reply == "close":
                    await ws.close(code=1000, message=b"bye")
                    return ws
                await ws.send_bytes(json.dumps(reply).encode())
        return ws

    def stop(self):
        self.loop.call_soon_threadsafe(self.loop.stop)


@pytest.fixture
def admin():
    return SimpleNamespace(id="u-admin", role="admin")


@pytest.fixture
def app(monkeypatch, admin):
    monkeypatch.setattr(live, "_ACTIVE", {})
    monkeypatch.setattr(live, "_user_from_token", lambda token: admin if token == "good" else None)
    monkeypatch.setattr(gl, "GEMINI_LIVE_API_KEY", "test-key")

    async def fake_voice(self):
        return "Kore"

    monkeypatch.setattr(live.LiveSession, "_resolve_voice", fake_voice)
    application = FastAPI()
    application.include_router(live.router, prefix="/api/v1/live")
    return application


def _receive_until(ws, kind, limit=50):
    seen = []
    for _ in range(limit):
        message = ws.receive()
        if message.get("bytes") is not None:
            seen.append(("bytes", message["bytes"]))
            continue
        event = json.loads(message["text"])
        seen.append(event)
        if event.get("type") == kind:
            return event, seen
    raise AssertionError(f"no {kind}: {seen}")


def test_ws_rejects_bad_start_non_admin_and_missing_key(app, monkeypatch):
    with TestClient(app) as client:
        with client.websocket_connect("/api/v1/live/ws") as ws:
            ws.send_json({"type": "start", "token": "bad"})
            assert ws.receive_json()["message"].startswith("登录已失效")
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 4001

        monkeypatch.setattr(
            live, "_user_from_token", lambda token: SimpleNamespace(id="u", role="user")
        )
        with client.websocket_connect("/api/v1/live/ws") as ws:
            ws.send_json({"type": "start", "token": "x"})
            assert "管理员" in ws.receive_json()["message"]

        monkeypatch.setattr(live, "_user_from_token", lambda token: SimpleNamespace(id="a", role="admin"))
        monkeypatch.setattr(gl, "GEMINI_LIVE_API_KEY", "")
        with client.websocket_connect("/api/v1/live/ws") as ws:
            ws.send_json({"type": "start", "token": "x"})
            assert "密钥" in ws.receive_json()["message"]


def test_ws_relays_audio_transcripts_and_hermes_result(app, monkeypatch):
    audio_out = base64.b64encode(b"\x10\x20").decode()

    def script(index, data, messages):
        if "setup" in data:
            yield {"setupComplete": {}}
        elif "realtimeInput" in data and "audio" in data["realtimeInput"]:
            if sum("realtimeInput" in m for m in messages) == 1:
                yield {"serverContent": {"inputTranscription": {"text": "看下磁盘"}}}
                yield {"serverContent": {"modelTurn": {"parts": [{"inlineData": {"data": audio_out}}]}}}
                yield {"serverContent": {"outputTranscription": {"text": "交给 Hermes"}}}
                yield {"serverContent": {"turnComplete": True}}
                yield {"toolCall": {"functionCalls": [{"id": "c1", "name": "ask_hermes", "args": {"task": "查磁盘"}}]}}

    fake = FakeGemini(script)
    monkeypatch.setattr(gl, "GEMINI_LIVE_URL", fake.url)
    calls = []

    async def fake_run(self, task):
        calls.append((task, list(self.history), self.chat_id))
        return "磁盘还剩 40G"

    monkeypatch.setattr(live.LiveSession, "run_hermes", fake_run)
    try:
        with TestClient(app) as client:
            with client.websocket_connect("/api/v1/live/ws") as ws:
                ws.send_json(
                    {
                        "type": "start",
                        "token": "good",
                        "chat_id": "chat-9",
                        "context": [{"role": "user", "content": "之前的问题"}],
                    }
                )
                ready, _ = _receive_until(ws, "ready")
                assert ready["model"] == gl.GEMINI_LIVE_MODEL
                ws.send_bytes(b"\x00\x01" * 800)
                done, seen = _receive_until(ws, "hermes")
                assert done["state"] == "running"
                assert ("bytes", b"\x10\x20") in seen
                assert {"type": "transcript", "role": "user", "text": "看下磁盘"} in seen
                assert {"type": "turn_complete"} in seen
                done, _ = _receive_until(ws, "hermes")
                assert done == {
                    "type": "hermes",
                    "id": "c1",
                    "state": "done",
                    "task": "查磁盘",
                    "output": "磁盘还剩 40G",
                }
                ws.send_json({"type": "stop"})
        setup = fake.received[0][0]["setup"]
        assert "之前的问题" in setup["systemInstruction"]["parts"][0]["text"]
        assert fake.headers[0].get("x-goog-api-key") == "test-key"
        sent_audio = [m for m in fake.received[0] if "realtimeInput" in m]
        assert base64.b64decode(sent_audio[0]["realtimeInput"]["audio"]["data"]) == b"\x00\x01" * 800
        responses = [m["toolResponse"] for m in fake.received[0] if "toolResponse" in m]
        assert responses[0]["functionResponses"][0]["response"]["result"] == "磁盘还剩 40G"
        task, history, chat_id = calls[0]
        assert task == "查磁盘" and chat_id == "chat-9"
        assert history == [
            {"role": "user", "content": "之前的问题"},
            {"role": "user", "content": "看下磁盘"},
            {"role": "assistant", "content": "交给 Hermes"},
        ]
    finally:
        fake.stop()


def test_ws_resumes_with_handle_after_upstream_closes(app, monkeypatch):
    def script(index, data, messages):
        if "setup" in data:
            yield {"setupComplete": {}}
            if index == 0:
                yield {"sessionResumptionUpdate": {"newHandle": "handle-1", "resumable": True}}
                yield {"goAway": {"timeLeft": "1s"}}

    fake = FakeGemini(script)
    monkeypatch.setattr(gl, "GEMINI_LIVE_URL", fake.url)
    try:
        with TestClient(app) as client:
            with client.websocket_connect("/api/v1/live/ws") as ws:
                ws.send_json({"type": "start", "token": "good"})
                _receive_until(ws, "ready")
                _receive_until(ws, "reconnecting")
                _receive_until(ws, "resumed")
                ws.send_json({"type": "stop"})
        assert len(fake.received) == 2
        assert fake.received[1][0]["setup"]["sessionResumption"] == {"handle": "handle-1"}
    finally:
        fake.stop()


def test_ws_gives_up_when_setup_keeps_failing(app, monkeypatch):
    def script(index, data, messages):
        if "setup" in data:
            yield "close"

    fake = FakeGemini(script)
    monkeypatch.setattr(gl, "GEMINI_LIVE_URL", fake.url)
    monkeypatch.setattr(live, "RECONNECT_DELAY_SECONDS", 0)
    try:
        with TestClient(app) as client:
            with client.websocket_connect("/api/v1/live/ws") as ws:
                ws.send_json({"type": "start", "token": "good"})
                end, _ = _receive_until(ws, "end")
                assert "Gemini Live 连不上了" in end["reason"] and "bye" in end["reason"]
        assert len(fake.received) == live.RECONNECT_ATTEMPTS
    finally:
        fake.stop()


# ---------------------------------------------------------------- Hermes 交接


class FakeHermes:
    """假的 Hermes /v1/runs：先卡在命令审批，批准后完成。"""

    def __init__(self):
        self.started: list[dict] = []
        self.approvals: list[dict] = []
        self.loop = asyncio.new_event_loop()
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        self.port = sock.getsockname()[1]
        sock.close()
        ready = threading.Event()
        threading.Thread(target=self._serve, args=(ready,), daemon=True).start()
        assert ready.wait(10)

    def _serve(self, ready):
        asyncio.set_event_loop(self.loop)
        app = web.Application()
        app.router.add_post("/v1/runs", self._start)
        app.router.add_get("/v1/runs/r1", self._status)
        app.router.add_post("/v1/runs/r1/approval", self._approve)
        runner = web.AppRunner(app)
        self.loop.run_until_complete(runner.setup())
        self.loop.run_until_complete(web.TCPSite(runner, "127.0.0.1", self.port).start())
        ready.set()
        self.loop.run_forever()

    async def _start(self, request):
        self.started.append({"body": await request.json(), "auth": request.headers.get("Authorization")})
        return web.json_response({"run_id": "r1"})

    async def _status(self, request):
        if not self.approvals:
            return web.json_response(
                {
                    "run_id": "r1",
                    "status": "waiting_for_approval",
                    "approval": {
                        "request_id": "q1",
                        "command": "rm -rf /tmp/x",
                        "description": "delete temp files",
                        "choices": ["once", "session", "deny"],
                    },
                }
            )
        return web.json_response({"run_id": "r1", "status": "completed", "output": "已清理"})

    async def _approve(self, request):
        self.approvals.append(await request.json())
        return web.json_response({})

    def stop(self):
        self.loop.call_soon_threadsafe(self.loop.stop)


def test_hermes_task_asks_for_approval_and_returns_output(monkeypatch, admin):
    from open_webui.utils import hermes_agent, hermes_sessions

    fake = FakeHermes()
    monkeypatch.setattr(hermes_agent, "RECOVERY_POLL_DELAYS", (0.01,))

    async def fake_model(request, user, model_id=None):
        return {"id": "x.hermes-agent", "original_id": "hermes-agent"}

    monkeypatch.setattr(hermes_sessions, "resolve_hermes_model", fake_model)
    monkeypatch.setattr(
        hermes_sessions,
        "_connection",
        lambda request, user, model, user_only=False: (
            f"http://127.0.0.1:{fake.port}",
            {"Authorization": "Bearer hk"},
        ),
    )
    to_client: list = []
    to_upstream: list = []

    async def run():
        ws = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
        session = live.LiveSession(
            ws, admin, {"chat_id": "chat-3", "context": [{"role": "user", "content": "先前"}]}
        )

        async def capture_client(payload):
            to_client.append(payload)
            if isinstance(payload, dict) and payload.get("type") == "approval":
                session.approvals[payload["ref"]].set_result("session")

        async def capture_upstream(payload, keep=False):
            to_upstream.append(payload)
            return True

        session.to_client = capture_client
        session.to_upstream = capture_upstream
        async with live.aiohttp.ClientSession() as http:
            session.http = http
            return await session.run_hermes("清理临时文件")

    try:
        assert asyncio.run(run()) == "已清理"
    finally:
        fake.stop()
    body = fake.started[0]["body"]
    assert fake.started[0]["auth"] == "Bearer hk"
    assert body["model"] == "hermes-agent" and body["session_id"] == "chat-3"
    assert body["conversation_history"] == [{"role": "user", "content": "先前"}]
    assert fake.approvals == [{"choice": "session", "request_id": "q1"}]
    approval = next(p for p in to_client if p.get("type") == "approval")
    assert approval["command"] == "rm -rf /tmp/x" and approval["choices"] == ["once", "session", "deny"]
    done = next(p for p in to_client if p.get("type") == "approval_done")
    assert done["accepted"] is True and done["choice"] == "session"
    assert "批准" in to_upstream[0]["realtimeInput"]["text"]
