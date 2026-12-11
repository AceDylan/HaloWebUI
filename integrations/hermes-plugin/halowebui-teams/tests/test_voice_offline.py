"""Voice transport and cache regressions also run in CI without Hermes installed."""

import asyncio
import os
from types import SimpleNamespace

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from halowebui_teams import api, voice
from halowebui_teams.teams import TeamError


@pytest.mark.parametrize(
    ("data", "ext"),
    [
        (b"ID3", "mp3"),
        (b"\xff\xfb", "mp3"),
        (b"\xff\xf1", "aac"),
        (b"1234ftyp", "m4a"),
        (b"fLaC", "flac"),
        (b"RIFFxxxxWAVE", "wav"),
        (b"OggS", "ogg"),
        (b"\x1aE\xdf\xa3", "webm"),
    ],
)
def test_sniff(data, ext):
    assert voice.audio_extension(data) == ext


def test_unknown_format():
    with pytest.raises(TeamError) as exc:
        voice.audio_extension(b"RIFF....WEBP")
    assert exc.value.status == 400


@pytest.mark.parametrize("size,count", [(5, 40), (20 * 1024 * 1024, 3)])
def test_cache_retains_newest_within_both_limits(tmp_path, size, count):
    for i in range(count):
        path = tmp_path / f"{i}.audio"
        with path.open("wb") as stream:
            stream.truncate(size)
        os.utime(path, (i, i))
    voice._trim_cache(tmp_path)
    files = list(tmp_path.glob("*.audio"))
    assert len(files) == min(32, 50 * 1024 * 1024 // size, count)
    assert (tmp_path / f"{count - 1}.audio").exists()


def test_transcription_parts_enforce_request_and_file_limits(monkeypatch):
    def transcribe(data):
        return {"text": str(len(data)), "no_speech": False}

    monkeypatch.setattr(voice, "transcribe", transcribe)

    async def run():
        app = web.Application(client_max_size=10_000_000)
        adapter = SimpleNamespace(
            _check_auth=lambda req: (
                None
                if req.headers.get("Authorization") == "test"
                else web.Response(status=401)
            )
        )
        api._install_voice(app.router, "", adapter)
        part = b"0" * (6 * 1024 * 1024)
        async with TestClient(TestServer(app)) as client:
            url = "/voice/transcribe"
            for path, method in [
                (url, "post"),
                ("/voice/config", "get"),
                ("/voice/config", "put"),
                ("/voice/speech", "post"),
            ]:
                assert (await client.request(method, path)).status == 401
            headers = {
                "Authorization": "test",
                "X-Halo-Owner": "alice",
                "Content-Range": f"bytes 0-{len(part) - 1}/{2 * len(part)}",
            }
            first = await client.post(url, headers=headers, data=part)
            assert first.status == 202
            headers["X-Halo-Upload"] = (await first.json())["upload_id"]
            headers["Content-Range"] = (
                f"bytes {len(part)}-{2 * len(part) - 1}/{2 * len(part)}"
            )
            assert (
                await client.post(
                    url, headers={**headers, "X-Halo-Owner": "bob"}, data=part
                )
            ).status == 409
            final = await client.post(url, headers=headers, data=part)
            assert final.status == 200 and (await final.json())["text"] == str(
                2 * len(part)
            )
            assert (await client.post(url, headers=headers, data=part)).status == 409
            headers["Content-Range"] = f"bytes 0-0/{voice.MAX_AUDIO_BYTES + 1}"
            assert (await client.post(url, headers=headers, data=b"x")).status == 413

    asyncio.run(run())
