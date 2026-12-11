import asyncio
import importlib
import os
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer
from fastapi import FastAPI
from fastapi.testclient import TestClient

from open_webui.routers import audio
from open_webui.utils import hermes_voice as voice
from open_webui.utils.auth import get_current_user


@pytest.fixture
def owner():
    return SimpleNamespace(id="voice-user", role="user")


@pytest.fixture
def client(owner):
    app = FastAPI()
    app.state.config = SimpleNamespace(
        AUDIO_USE_HERMES_CONFIG=True,
        USER_PERMISSIONS={"chat": {"tts": True, "stt": True}},
    )
    app.dependency_overrides[get_current_user] = lambda: owner
    app.include_router(audio.router)
    with TestClient(app) as client:
        yield client


@pytest.fixture(autouse=True)
def clear_targets(monkeypatch):
    monkeypatch.setattr(voice, "_targets", {})


def test_resolution_priority_cache_and_expiry(owner, monkeypatch):
    request = SimpleNamespace(app=object(), state=SimpleNamespace())
    admin = SimpleNamespace(id="voice-admin", role="admin")
    monkeypatch.setattr(voice.Users, "get_first_user", lambda: admin)

    async def resolve(req, user):
        if getattr(user, "missing", False):
            raise voice.HermesSessionsError(422, "missing")
        req.state.MODELS = {user.id: True}
        return {"id": user.id}

    monkeypatch.setattr(voice, "resolve_hermes_model", resolve)
    monkeypatch.setattr(
        voice,
        "_connection",
        lambda req, user, model, *, user_only: ("http://" + user.id, {}),
    )
    monkeypatch.setattr(voice, "HERMES_AGENT_BASE_URL", "http://env/v1")
    assert (
        asyncio.run(voice.voice_target(request, owner)).api_root == "http://voice-user"
    )
    owner.missing = True
    assert (
        asyncio.run(voice.voice_target(request, owner)).api_root == "http://voice-user"
    )
    expires, _ = voice._targets[owner.id]
    assert 59 < expires - voice.time.monotonic() <= 60
    # Expire using only the transport's clock, leaving asyncio's own time untouched.
    monkeypatch.setattr(voice, "time", SimpleNamespace(monotonic=lambda: expires + 1))
    assert asyncio.run(voice.voice_target(request, owner)).api_root == "http://env"
    monkeypatch.setattr(
        voice,
        "hermes_call",
        AsyncMock(side_effect=voice.TeamsError(502, "private", remote_status=401)),
    )
    with pytest.raises(voice.HermesVoiceError) as exc:
        asyncio.run(voice.get_config(request, owner))
    assert exc.value.status_code == 502 and "private" not in exc.value.detail
    monkeypatch.setattr(voice, "HERMES_AGENT_BASE_URL", "")
    target = asyncio.run(voice.voice_target(request, owner))
    assert (
        target.api_root == "http://voice-admin"
        and target.headers["X-Halo-Owner"] == owner.id
    )
    assert request.state.MODELS == {owner.id: True}


def test_binary_transport_and_large_upload(owner, monkeypatch):
    async def run():
        received = []

        async def upload(req):
            assert (
                req.content_type == "application/octet-stream"
                and req.headers["X-Halo-Owner"] == owner.id
            )
            part = await req.read()
            received.append((len(part), req.headers.get("Content-Range")))
            if len(received) == 1:
                return web.json_response({"upload_id": "test-session"}, status=202)
            assert req.headers["X-Halo-Upload"] == "test-session"
            return web.json_response({"text": "答", "no_speech": False})

        async def speech(req):
            assert await req.json() == {"text": "答"}
            return web.Response(
                body=b"test-audio",
                content_type="audio/wav",
                headers={"X-Hermes-TTS-Provider": "mimo"},
            )

        app = web.Application(client_max_size=10_000_000)
        app.router.add_post("/v1/halo-teams/voice/transcribe", upload)
        app.router.add_post("/v1/halo-teams/voice/speech", speech)
        async with TestServer(app) as server:
            target = voice.HermesTarget(str(server.make_url("/")), {}, owner.id)
            monkeypatch.setattr(voice, "voice_target", AsyncMock(return_value=target))
            data = b"x" * (12 * 1024 * 1024)
            result = await voice.transcribe(None, owner, data)
            assert result["text"] == "答"
            assert sum(n for n, _ in received) == len(data) and len(received) == 2
            assert await voice.synthesize(None, owner, "答") == (
                b"test-audio",
                "audio/wav",
                "mimo",
            )

    asyncio.run(run())


@pytest.mark.parametrize(
    ("remote", "expected"), [(404, 501), (413, 413), (502, 502), (504, 504)]
)
def test_transcription_keeps_gateway_status(client, monkeypatch, remote, expected):
    class Reply:
        status = remote

        async def json(self, **kwargs):
            raise ValueError()

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

    monkeypatch.setattr(
        voice,
        "voice_target",
        AsyncMock(return_value=voice.HermesTarget("http://test", {}, "owner")),
    )
    monkeypatch.setattr(voice.aiohttp.ClientSession, "post", lambda *a, **kw: Reply())
    response = client.post(
        "/transcriptions",
        files={"file": ("test.webm", b"bytes", "audio/webm;codecs=opus")},
    )
    assert response.status_code == expected and "detail" in response.json()


@pytest.mark.parametrize("mime", ["audio/webm;codecs=opus", "video/mp4", ""])
def test_transcription_accepts_recording_types(client, monkeypatch, mime):
    transcribe = AsyncMock(
        return_value={"text": "", "no_speech": True, "provider": "gemini"}
    )
    monkeypatch.setattr(voice, "transcribe", transcribe)
    response = client.post(
        "/transcriptions", files={"file": ("voice", b"recording", mime)}
    )
    assert response.status_code == 200 and response.json()["no_speech"]
    assert transcribe.await_args.args[2] == b"recording"


def test_speech_strips_blocks_and_ignores_request_voice(client, monkeypatch):
    synth = AsyncMock(return_value=(b"mp3", "audio/mpeg", "gemini"))
    monkeypatch.setattr(voice, "synthesize", synth)
    assert (
        client.post("/speech", json={"input": "<think>想</think>"}).status_code == 400
    )
    assert client.post("/speech", json={"input": "字" * 4001}).status_code == 400
    response = client.post(
        "/speech",
        json={"input": "<think>想</think>答案", "voice": "other", "model": "other"},
    )
    assert (
        response.content == b"mp3"
        and response.headers["X-Hermes-TTS-Provider"] == "gemini"
    )
    assert synth.await_count == 1 and synth.await_args.args[2:] == ("答案",)


def test_voice_permissions(client):
    client.app.state.config.USER_PERMISSIONS = {"chat": {"stt": False, "tts": False}}
    assert client.post("/speech", json={"input": "答"}).status_code == 403
    assert (
        client.post(
            "/transcriptions", files={"file": ("voice.wav", b"wav", "audio/wav")}
        ).status_code
        == 403
    )
    assert client.get("/hermes-config").status_code == 401
    assert client.put("/hermes-config", json={}).status_code == 401


def test_upload_uses_hermes_with_original_audio(monkeypatch, client, tmp_path, owner):
    from open_webui.routers import files
    from open_webui.models.files import FileModel

    client.app.include_router(files.router, prefix="/files")
    client.app.state.config.USER_PERMISSIONS = {"chat": {"stt": False}}
    records = {}

    def insert(user_id, form):
        records[form.id] = FileModel(
            **form.model_dump(), user_id=user_id, created_at=1, updated_at=1
        )
        return records[form.id]

    def store(stream, name):
        data = stream.read()
        path = tmp_path / name
        path.write_bytes(data)
        return len(data), str(path)

    monkeypatch.setattr(files.Storage, "upload_file", store)
    monkeypatch.setattr(files.Storage, "get_file", lambda path: path)
    monkeypatch.setattr(files.Files, "insert_new_file", insert)
    monkeypatch.setattr(files.Files, "get_file_by_id", records.get)
    content = []
    monkeypatch.setattr(
        files, "process_file", lambda req, form, user: content.append(form.content)
    )
    transcribe = AsyncMock(return_value={"text": "附件", "no_speech": False})
    monkeypatch.setattr(voice, "transcribe", transcribe)
    response = client.post(
        "/files/", files={"file": ("test.flac", b"fLaCdata", "audio/flac")}
    )
    assert response.status_code == 200 and content == ["附件"]
    assert transcribe.await_args.args[1:] == (owner, b"fLaCdata")


def test_public_app_config_switch(monkeypatch):
    main = importlib.import_module("open_webui.main")
    monkeypatch.setattr(
        main, "_get_config_user", lambda req: SimpleNamespace(role="user", id="test")
    )
    monkeypatch.setattr(main, "_get_user_tool_calling_mode", lambda *a: "default")
    req = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                config=SimpleNamespace(
                    AUDIO_USE_HERMES_CONFIG=True,
                    TTS_ENGINE="mimo",
                    TTS_VOICE="Mia",
                    TTS_SPLIT_ON="none",
                    STT_ENGINE="openai",
                )
            )
        )
    )
    assert asyncio.run(main.get_app_config(req))["audio"] == {
        "use_hermes_config": True,
        "stt": {"engine": "hermes"},
        "tts": {"engine": "hermes", "voice": "", "split_on": "punctuation"},
    }
    req.app.state.config.AUDIO_USE_HERMES_CONFIG = False
    assert asyncio.run(main.get_app_config(req))["audio"] == {
        "use_hermes_config": False,
        "stt": {"engine": "openai"},
        "tts": {"engine": "mimo", "voice": "Mia", "split_on": "none"},
    }


def test_env_false_disables_default(tmp_path):
    subprocess.run(
        [
            sys.executable,
            "-c",
            "from open_webui.config import AUDIO_USE_HERMES_CONFIG as cfg; assert cfg.value is False",
        ],
        env={
            **os.environ,
            "DATA_DIR": str(tmp_path),
            "DATABASE_URL": f"sqlite:///{tmp_path}/test.db",
            "AUDIO_USE_HERMES_CONFIG": "false",
        },
        check=True,
        capture_output=True,
    )


def test_administrator_reads_and_patches_shared_settings(client, owner, monkeypatch):
    owner.role = "admin"
    view = {"stt": {}, "tts": {}, "revision": "first"}
    call = AsyncMock(return_value=view)
    monkeypatch.setattr(
        voice,
        "voice_target",
        AsyncMock(return_value=voice.HermesTarget("http://test", {}, owner.id)),
    )
    monkeypatch.setattr(voice, "hermes_call", call)
    malformed = client.put("/hermes-config", json=["fixture-private-value"])
    assert malformed.status_code == 400 and "fixture-private-value" not in malformed.text
    assert client.get("/hermes-config").json() == view
    body = {"revision": "first", "stt": {"language": "zh"}}
    assert client.put("/hermes-config", json=body).json() == view
    assert call.await_args.kwargs["json_body"] == body
    call.side_effect = voice.TeamsError(
        409, "private-upstream-diagnostic", remote_status=409
    )
    response = client.put("/hermes-config", json=body)
    assert (
        response.status_code == 409
        and "private-upstream-diagnostic" not in response.text
    )


def test_config_remains_available_when_plugin_is_offline(client, owner, monkeypatch):
    owner.role = "admin"
    monkeypatch.setattr(
        voice,
        "voice_target",
        AsyncMock(side_effect=voice.HermesVoiceError(502, "离线")),
    )
    settings = client.app.state.config
    # Populate the independent engine fields through the same form used by existing clients.
    update = {
        "tts": {k: "" for k in audio.TTSConfigForm.model_fields},
        "stt": {k: "" for k in audio.STTConfigForm.model_fields},
    }

    def no_whisper(*args):
        pytest.fail("must not initialize independent STT in Hermes mode")

    monkeypatch.setattr(audio, "set_faster_whisper_model", no_whisper)
    assert (
        client.post("/config/update", json=update).json()["use_hermes_config"] is True
    )
    assert client.get("/config").json()["use_hermes_config"] is True
    assert client.get("/hermes-config").status_code == 502
    update["stt"]["ENGINE"] = "openai"
    assert (
        client.post(
            "/config/update", json={**update, "use_hermes_config": False}
        ).json()["use_hermes_config"]
        is False
    )
    assert settings.AUDIO_USE_HERMES_CONFIG is False
