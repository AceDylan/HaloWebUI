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
        "response": {"result": "done"},
    }
    bad = gl.tool_response("c2", "boom", ok=False, name="unknown_fn")["toolResponse"]["functionResponses"][0]
    assert bad == {
        "id": "c2",
        "name": "unknown_fn",
        "response": {"error": "boom"},
    }
    assert gl.audio_stream_end_message() == {"realtimeInput": {"audioStreamEnd": True}}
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


def test_ws_clears_bad_handle_and_falls_back_to_history(app, monkeypatch):
    def script(index, data, messages):
        if "setup" not in data:
            return
        if index == 0:
            yield {"setupComplete": {}}
            yield {"sessionResumptionUpdate": {"newHandle": "bad-handle", "resumable": True}}
            yield {"serverContent": {"inputTranscription": {"text": "你好"}}}
            yield {"serverContent": {"outputTranscription": {"text": "在的"}}}
            yield {"serverContent": {"turnComplete": True}}
            yield {"goAway": {"timeLeft": "1s"}}
        elif index == 1:
            # 假装 Google 拒绝坏句柄：未发 setupComplete 就关闭
            yield "close"
        else:
            yield {"setupComplete": {}}

    fake = FakeGemini(script)
    monkeypatch.setattr(gl, "GEMINI_LIVE_URL", fake.url)
    monkeypatch.setattr(live, "RECONNECT_DELAY_SECONDS", 0)
    try:
        with TestClient(app) as client:
            with client.websocket_connect("/api/v1/live/ws") as ws:
                ws.send_json({"type": "start", "token": "good"})
                _receive_until(ws, "ready")
                _receive_until(ws, "resumed")
                ws.send_json({"type": "stop"})
        assert fake.received[1][0]["setup"]["sessionResumption"] == {"handle": "bad-handle"}
        assert fake.received[2][0]["setup"]["sessionResumption"] == {}
        assert "用户：你好" in fake.received[2][0]["setup"]["systemInstruction"]["parts"][0]["text"]
    finally:
        fake.stop()


def test_ws_stops_after_rapid_post_setup_drops(app, monkeypatch):
    def script(index, data, messages):
        if "setup" in data:
            yield {"setupComplete": {}}
            yield "close"

    fake = FakeGemini(script)
    monkeypatch.setattr(gl, "GEMINI_LIVE_URL", fake.url)
    monkeypatch.setattr(live, "RECONNECT_DELAY_SECONDS", 0)
    monkeypatch.setattr(live, "HEALTHY_CONNECT_SECONDS", 10.0)
    try:
        with TestClient(app) as client:
            with client.websocket_connect("/api/v1/live/ws") as ws:
                ws.send_json({"type": "start", "token": "good"})
                end, _ = _receive_until(ws, "end")
                assert "Gemini Live 连不上了" in end["reason"]
        assert len(fake.received) == live.RECONNECT_ATTEMPTS
    finally:
        fake.stop()


def test_ws_forwards_audio_end_and_separates_interrupted_turns(app, monkeypatch):
    def script(index, data, messages):
        if "setup" in data:
            yield {"setupComplete": {}}
        elif "realtimeInput" in data and data["realtimeInput"].get("audioStreamEnd"):
            yield {"serverContent": {"inputTranscription": {"text": "第一句"}}}
            yield {"serverContent": {"outputTranscription": {"text": "回答前半"}}}
            yield {"serverContent": {"inputTranscription": {"text": "打断第二句"}}}
            yield {"serverContent": {"interrupted": True}}
            yield {"serverContent": {"outputTranscription": {"text": "新回答"}}}
            yield {"serverContent": {"turnComplete": True}}

    fake = FakeGemini(script)
    monkeypatch.setattr(gl, "GEMINI_LIVE_URL", fake.url)
    try:
        with TestClient(app) as client:
            with client.websocket_connect("/api/v1/live/ws") as ws:
                ws.send_json({"type": "start", "token": "good"})
                _receive_until(ws, "ready")
                ws.send_json({"type": "audio_end"})
                _receive_until(ws, "turn_complete")
                ws.send_json({"type": "stop"})
        assert any(
            m.get("realtimeInput") == {"audioStreamEnd": True} for m in fake.received[0]
        )
    finally:
        fake.stop()


def test_to_upstream_requeues_backlog_when_send_raises(admin):
    class BrokenWS:
        closed = False

        async def send_str(self, _):
            raise RuntimeError("broken pipe")

    async def run():
        ws = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
        session = live.LiveSession(ws, admin, {})
        session.upstream = BrokenWS()
        session.ready = True
        msg = gl.text_message("需要补发")
        assert await session.to_upstream(msg, keep=True) is False
        assert session.backlog == [msg]

    asyncio.run(run())


def test_live_chat_title_follows_site_rule_and_milestones(monkeypatch, admin):
    from open_webui.models import chats as chats_mod
    from open_webui.routers import tasks as tasks_mod
    from open_webui.utils import models as models_mod
    from open_webui.utils import team_chats

    emitted: list[tuple] = []
    title_calls: list[dict] = []
    stored = SimpleNamespace(
        id="chat-live-1",
        user_id=admin.id,
        title="新对话",
        archived=False,
        folder_id=None,
        meta={},
        chat={
            "models": ["hermes-agent"],
            "history": {
                "currentId": "a1",
                "messages": {
                    "u1": {"id": "u1", "parentId": None, "role": "user", "content": "帮我看下服务器磁盘还有多少空间"},
                    "a1": {"id": "a1", "parentId": "u1", "role": "assistant", "content": "还剩 40G"},
                },
            },
        },
    )

    monkeypatch.setattr(chats_mod.Chats, "get_chat_by_id_and_user_id", lambda cid, uid: stored if cid == stored.id else None)
    monkeypatch.setattr(chats_mod.Chats, "get_chat_title_by_id", lambda cid: stored.title)

    def fake_update_title(cid, title, **kwargs):
        stored.title = title
        stored.meta = {
            **stored.meta,
            chats_mod.TITLE_GENERATION_META_KEY: {
                "auto_generated": kwargs.get("auto_generated"),
                "last_user_message_count": kwargs.get("last_user_message_count"),
                "last_message_id": kwargs.get("source_message_id"),
                "last_status": kwargs.get("generation_status"),
            },
        }
        return stored

    monkeypatch.setattr(chats_mod.Chats, "update_chat_title_by_id", fake_update_title)

    async def fake_get_all_models(request, user=None):
        hermes = {"id": "hermes-agent", "original_id": "hermes-agent", "hermes_agent": True}
        task_m = {"id": "gemini-flash", "original_id": "gemini-flash"}
        request.state.MODELS = {"hermes-agent": hermes, "gemini-flash": task_m}
        request.state.MODELS_AMBIGUOUS = set()
        return [hermes, task_m]

    monkeypatch.setattr(models_mod, "get_all_models", fake_get_all_models)

    async def fake_problem(request, user, model_id):
        return None

    monkeypatch.setattr(tasks_mod, "external_task_model_problem", fake_problem)

    async def fake_generate_title(request, payload, user):
        title_calls.append(payload)
        return {"choices": [{"message": {"content": json.dumps({"title": "💾 服务器磁盘空间查询"}, ensure_ascii=False)}}]}

    monkeypatch.setattr(tasks_mod, "generate_title", fake_generate_title)

    async def fake_emit(uid, cid, kind, data):
        emitted.append((uid, cid, kind, data))

    monkeypatch.setattr(team_chats, "emit_chat_event", fake_emit)

    req = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                config=SimpleNamespace(
                    ENABLE_TITLE_GENERATION=True,
                    ENABLE_FOLDER_AUTO_ASSIGNMENT=False,
                    TASK_MODEL_EXTERNAL="gemini-flash",
                )
            )
        ),
        state=SimpleNamespace(),
    )

    asyncio.run(live._organize_live_chat(req, admin, stored.id, title_auto=True))
    assert stored.title == "💾 服务器磁盘空间查询"
    assert title_calls and title_calls[0].get("require_external_task_model") is True
    assert emitted == [(admin.id, stored.id, "chat:title", "💾 服务器磁盘空间查询")]

    # 第 2 轮不重算，第 3 轮（节点）再刷新；手动改名永不覆盖
    stored.chat["history"]["messages"]["u2"] = {"id": "u2", "parentId": "a1", "role": "user", "content": "内存呢"}
    stored.chat["history"]["messages"]["a2"] = {"id": "a2", "parentId": "u2", "role": "assistant", "content": "剩 2G"}
    stored.chat["history"]["currentId"] = "a2"
    asyncio.run(live._organize_live_chat(req, admin, stored.id, title_auto=True))
    assert len(title_calls) == 1

    stored.chat["history"]["messages"]["u3"] = {"id": "u3", "parentId": "a2", "role": "user", "content": "顺便清理缓存"}
    stored.chat["history"]["messages"]["a3"] = {"id": "a3", "parentId": "u3", "role": "assistant", "content": "已清理"}
    stored.chat["history"]["currentId"] = "a3"
    asyncio.run(live._organize_live_chat(req, admin, stored.id, title_auto=True))
    assert len(title_calls) == 2

    stored.title = "我的自定义标题"
    stored.meta[chats_mod.TITLE_GENERATION_META_KEY]["auto_generated"] = False
    stored.chat["history"]["messages"]["u4"] = {"id": "u4", "parentId": "a3", "role": "user", "content": "第四句"}
    stored.chat["history"]["currentId"] = "u4"
    asyncio.run(live._organize_live_chat(req, admin, stored.id, title_auto=True))
    assert stored.title == "我的自定义标题"
    assert len(title_calls) == 2


def test_live_chat_title_falls_back_when_task_model_unavailable(monkeypatch, admin):
    from open_webui.models import chats as chats_mod
    from open_webui.utils import models as models_mod
    from open_webui.utils import team_chats

    stored = SimpleNamespace(
        id="chat-live-fb",
        user_id=admin.id,
        title="新对话",
        archived=False,
        folder_id=None,
        meta={},
        chat={
            "models": [""],
            "history": {
                "currentId": "u1",
                "messages": {
                    "u1": {"id": "u1", "parentId": None, "role": "user", "content": "帮我检查一下明天上海天气怎么样"},
                },
            },
        },
    )
    monkeypatch.setattr(chats_mod.Chats, "get_chat_by_id_and_user_id", lambda cid, uid: stored)
    monkeypatch.setattr(chats_mod.Chats, "get_chat_title_by_id", lambda cid: stored.title)

    def fake_update_title(cid, title, **kwargs):
        stored.title = title
        return stored

    monkeypatch.setattr(chats_mod.Chats, "update_chat_title_by_id", fake_update_title)

    async def fake_get_all_models(request, user=None):
        request.state.MODELS = {}
        request.state.MODELS_AMBIGUOUS = set()
        return []

    monkeypatch.setattr(models_mod, "get_all_models", fake_get_all_models)

    async def fake_emit(*_args):
        return None

    monkeypatch.setattr(team_chats, "emit_chat_event", fake_emit)

    req = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                config=SimpleNamespace(
                    ENABLE_TITLE_GENERATION=True,
                    ENABLE_FOLDER_AUTO_ASSIGNMENT=False,
                    TASK_MODEL_EXTERNAL="",
                )
            )
        ),
        state=SimpleNamespace(),
    )
    asyncio.run(live._organize_live_chat(req, admin, stored.id, title_auto=True))
    assert stored.title != "新对话"
    assert "明天上海天气" in stored.title


def test_busy_counts_includes_active_live_sessions(monkeypatch, admin):
    from open_webui.utils import work_activity

    monkeypatch.setattr(live, "_ACTIVE", {admin.id: SimpleNamespace()})
    counts = work_activity.busy_counts()
    assert counts["live"] == 1 and counts["busy"] >= 1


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


# ---------------------------------------------------------------- 断线重连与挂断后的 Hermes 任务


def test_ws_resume_reattaches_to_the_same_call(app, monkeypatch):
    def script(index, data, messages):
        if "setup" in data:
            yield {"setupComplete": {}}
        elif "realtimeInput" in data and data["realtimeInput"].get("audioStreamEnd"):
            yield {"serverContent": {"outputTranscription": {"text": "接着说"}}}
            yield {"serverContent": {"turnComplete": True}}

    fake = FakeGemini(script)
    monkeypatch.setattr(gl, "GEMINI_LIVE_URL", fake.url)
    try:
        with TestClient(app) as client:
            with client.websocket_connect("/api/v1/live/ws") as first:
                first.send_json({"type": "start", "token": "good", "chat_id": "c1"})
                ready, _ = _receive_until(first, "ready")
                assert ready["resume_id"]
                with client.websocket_connect("/api/v1/live/ws") as second:
                    second.send_json(
                        {"type": "start", "token": "good", "resume": ready["resume_id"], "chat_id": "c2"}
                    )
                    _receive_until(second, "resumed")
                    assert live._ACTIVE["u-admin"].chat_id == "c2"
                    second.send_json({"type": "ping"})
                    _receive_until(second, "pong")
                    second.send_json({"type": "audio_end"})
                    _receive_until(second, "turn_complete")
                    second.send_json({"type": "stop"})
        # 接回的是同一通电话：Google 那边只连过一次。
        assert len(fake.received) == 1
    finally:
        fake.stop()


def test_ws_resume_with_unknown_id_says_the_call_is_over(app):
    with TestClient(app) as client:
        with client.websocket_connect("/api/v1/live/ws") as ws:
            ws.send_json({"type": "start", "token": "good", "resume": "nope"})
            assert "已经结束" in ws.receive_json()["message"]
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 4410


def test_text_events_wait_for_the_client_and_are_replayed_on_attach(admin):
    class FakeClient:
        def __init__(self):
            self.sent = []
            self.closed = False

        async def send_json(self, payload):
            self.sent.append(payload)

        async def send_bytes(self, payload):
            self.sent.append(payload)

        async def close(self):
            self.closed = True

    async def run():
        old = FakeClient()
        old.app = SimpleNamespace(state=SimpleNamespace())
        session = live.LiveSession(old, admin, {"chat_id": "c1"})
        session.client_attached = False
        line = {"type": "transcript", "role": "assistant", "text": "你好"}
        await session.to_client(b"\x00\x01")
        await session.to_client(line)
        await session.to_client({"type": "pong"})
        assert old.sent == [] and session.client_backlog == [line]

        new = FakeClient()
        holder = asyncio.create_task(session.attach(new, {"chat_id": "c9"}))
        for _ in range(5):
            await asyncio.sleep(0)
        assert new.sent == [{"type": "reconnecting"}, line]
        assert old.closed and session.chat_id == "c9" and session.client_attached
        assert not holder.done()
        session._release_holder()
        await holder

    asyncio.run(run())


def test_hangup_hands_unfinished_hermes_runs_to_the_background(monkeypatch, admin):
    calls = []

    async def fake_follow(app, user, chat_id, base_url, headers, run_id, task):
        calls.append((chat_id, run_id, task, base_url))

    monkeypatch.setattr(live, "follow_detached_run", fake_follow)

    async def run():
        ws = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
        saved = live.LiveSession(ws, admin, {"chat_id": "chat-5"})
        saved.open_runs = {"r7": {"base_url": "http://h/v1", "headers": {}, "task": "查日志"}}
        saved._detach_open_runs()
        await asyncio.gather(*list(live._DETACHED))
        # 临时对话写不回去：只留在 Hermes 里，不起后台任务。
        temporary = live.LiveSession(ws, admin, {"chat_id": "local"})
        temporary.open_runs = {"r8": {"base_url": "http://h/v1", "headers": {}, "task": "x"}}
        temporary._detach_open_runs()
        assert temporary.open_runs == {} and not live._DETACHED

    asyncio.run(run())
    assert calls == [("chat-5", "r7", "查日志", "http://h/v1")]


def test_detached_run_denies_pending_command_and_reports_into_chat(monkeypatch, admin):
    from open_webui.utils import hermes_agent, hermes_notify

    fake = FakeHermes()
    monkeypatch.setattr(hermes_agent, "RECOVERY_POLL_DELAYS", (0.01,))
    reports = []

    async def fake_report(request, **kwargs):
        reports.append(kwargs)
        return {"status": True}

    monkeypatch.setattr(hermes_notify, "show_notification_report", fake_report)
    try:
        asyncio.run(
            live.follow_detached_run(
                SimpleNamespace(state=SimpleNamespace()),
                admin,
                "chat-3",
                f"http://127.0.0.1:{fake.port}/v1",
                {"Authorization": "Bearer hk"},
                "r1",
                "清理临时文件",
            )
        )
    finally:
        fake.stop()
    assert fake.approvals == [{"choice": "deny", "request_id": "q1"}]
    report = reports[0]
    assert report["chat_id"] == "chat-3" and report["run_id"] == "r1" and report["source"] == "live"
    assert report["content"].startswith("**交给 Hermes：**清理临时文件")
    assert "已清理" in report["content"] and "自动拒绝" in report["content"]


def test_detached_report_retries_while_the_chat_is_busy(monkeypatch, admin):
    from open_webui.utils import hermes_agent, hermes_notify

    async def fake_outcome(*args, **kwargs):
        return {"status": "completed", "output": "好了"}

    attempts = []

    async def busy_then_ok(request, **kwargs):
        attempts.append(kwargs["chat_id"])
        if len(attempts) < 3:
            raise hermes_notify.HermesNotifyError(409, "busy")
        return {"status": True}

    monkeypatch.setattr(hermes_agent, "_await_run_outcome", fake_outcome)
    monkeypatch.setattr(hermes_notify, "show_notification_report", busy_then_ok)
    monkeypatch.setattr(live, "DETACHED_POST_RETRY_SECONDS", 0)
    asyncio.run(live.follow_detached_run(None, admin, "chat-1", "http://h/v1", {}, "r2", "t"))
    assert attempts == ["chat-1", "chat-1", "chat-1"]
