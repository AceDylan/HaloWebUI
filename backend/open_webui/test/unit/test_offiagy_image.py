"""The offiagy image route: listed for admins when the host script is mounted, run in an
isolated HOME holding only the sign-in token, errors said in words, never a GIF."""
import asyncio
import json
import os
import pathlib
import stat
import sys
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import images as images_router  # noqa: E402
from open_webui.utils import offiagy_image  # noqa: E402
from open_webui.utils.hermes_image_gallery import HermesImageForm, store_image  # noqa: E402

ADMIN = SimpleNamespace(id="u1", role="admin")
MEMBER = SimpleNamespace(id="u2", role="user")
JPEG = b"\xff\xd8\xff\xe0fake-jpeg"

FAKE_SCRIPT = r'''#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
record = {"argv": args, "home": os.environ.get("HOME"),
          "token": open(os.path.join(os.environ["HOME"], ".gemini", "antigravity-cli",
                                     "antigravity-oauth-token")).read(),
          "refs": [open(args[i + 1], "rb").read().hex() for i, a in enumerate(args) if a == "--ref"]}
open(os.environ.get("FAKE_RECORD", "/dev/null"), "a").write(json.dumps(record) + "\n")
mode = open(os.path.join(os.path.dirname(sys.argv[0]), "mode")).read().strip()
if mode == "sleep":  # stands for agy drawing on
    open(os.path.join(os.path.dirname(sys.argv[0]), "pid"), "w").write(str(os.getpid()))
    import time; time.sleep(30)
if mode != "ok":
    print(json.dumps({"ok": False, "error": mode, "detail": "blocked"})); sys.exit(1)
out = args[args.index("--out") + 1] + ".jpg"
os.makedirs(os.path.dirname(out), exist_ok=True)
open(out, "wb").write(bytes.fromhex("ffd8ffe066616b652d6a706567"))
print(json.dumps({"ok": True, "path": out, "mime": "image/jpeg", "width": 1376, "height": 768}))
'''


@pytest.fixture
def host(tmp_path, monkeypatch):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "agy").write_text("#!/bin/sh\n")
    script = bin_dir / "offiagy-image"
    script.write_text(FAKE_SCRIPT.replace("#!/usr/bin/env python3", f"#!{sys.executable}"))
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    (bin_dir / "mode").write_text("ok")
    token = tmp_path / "token"
    token.write_text("secret-token")
    record = tmp_path / "record.jsonl"
    monkeypatch.setenv("HALOWEBUI_AGY_COMMAND", f"{bin_dir / 'agy'} --sandbox -p")
    monkeypatch.setenv("HALOWEBUI_AGY_OAUTH_TOKEN_FILE", str(token))
    monkeypatch.setenv("FAKE_RECORD", str(record))
    # the isolated env keeps only an allowlist; let the fake script find its record file
    monkeypatch.setattr(offiagy_image, "_agy_subprocess_env",
                        lambda home: {"PATH": os.environ.get("PATH", ""), "HOME": home,
                                      "FAKE_RECORD": str(record)})
    return SimpleNamespace(bin=bin_dir, record=record,
                           calls=lambda: [json.loads(l) for l in record.read_text().splitlines()])


def test_available_only_for_admins_with_the_script_and_token(host, monkeypatch):
    assert offiagy_image.available(ADMIN)
    assert not offiagy_image.available(MEMBER)
    monkeypatch.delenv("HALOWEBUI_AGY_OAUTH_TOKEN_FILE")
    assert not offiagy_image.available(ADMIN)


def test_not_available_without_the_mounted_script(host):
    (host.bin / "offiagy-image").unlink()
    assert not offiagy_image.available(ADMIN)


def test_generate_runs_in_an_isolated_home_with_only_the_token(host):
    images = asyncio.run(offiagy_image.generate(
        ADMIN, "一只橘猫", aspect_ratio="16:9", references=[("image/png", b"\x89PNGref")], n=1))
    assert images == [(JPEG.replace(b"fake-jpeg", b"fake-jpeg"), "image/jpeg")]
    call = host.calls()[0]
    assert call["token"] == "secret-token"
    assert call["home"] != os.path.expanduser("~") and not os.path.exists(call["home"])  # cleaned up
    argv = call["argv"]
    assert argv[argv.index("--agy") + 1] == str(host.bin / "agy")
    assert argv[argv.index("--aspect") + 1] == "16:9"
    assert argv[-2:] == ["--", "一只橘猫"]
    assert call["refs"] == [b"\x89PNGref".hex()]


def test_n_pictures_are_made_one_after_another(host):
    images = asyncio.run(offiagy_image.generate(ADMIN, "猫", n=3))
    assert len(images) == 3 and len(host.calls()) == 3


@pytest.mark.parametrize("mode,status,words", [
    ("quota", 429, "额度已用完"), ("auth", 503, "重新登录"), ("timeout", 504, "5 分钟"),
    ("no_image", 502, "没有生成图片：blocked"),
])
def test_failures_are_said_in_words(host, mode, status, words):
    (host.bin / "mode").write_text(mode)
    with pytest.raises(HTTPException) as caught:
        asyncio.run(offiagy_image.generate(ADMIN, "猫"))
    assert caught.value.status_code == status and words in caught.value.detail


def test_members_cannot_spend_the_owner_quota(host):
    with pytest.raises(HTTPException) as caught:
        asyncio.run(offiagy_image.generate(MEMBER, "猫"))
    assert caught.value.status_code == 403


def test_router_refuses_gif_and_passes_frame_and_stores_result(host, monkeypatch):
    stored = []

    async def fake_result(request, metadata, data, mime_type, user, usage):
        stored.append((metadata, data, mime_type))
        return {"url": "/api/v1/files/x/content", "size": "1376x768"}

    monkeypatch.setattr(images_router, "_openai_image_result_async", fake_result)
    form = images_router.GenerateImageForm(prompt="猫", model="offiagy-image", output_format="gif")
    with pytest.raises(HTTPException) as caught:
        asyncio.run(images_router._generate_via_offiagy(
            None, ADMIN, form, reference_image_urls=[], effective_size=None))
    assert caught.value.status_code == 400 and "动图" in caught.value.detail
    assert not host.record.exists()

    form = images_router.GenerateImageForm(prompt="猫", model="offiagy-image", aspect_ratio="9:16")
    out = asyncio.run(images_router._generate_via_offiagy(
        None, ADMIN, form, reference_image_urls=[], effective_size=None))
    assert out == [{"url": "/api/v1/files/x/content", "size": "1376x768"}]
    assert stored[0][0] == {"model": "offiagy-image", "prompt": "猫"} and stored[0][2] == "image/jpeg"
    argv = host.calls()[0]["argv"]
    assert argv[argv.index("--aspect") + 1] == "9:16"


def test_model_entry_is_selected_by_its_own_id():
    entry = offiagy_image.model_entry()
    assert entry["selection_id"] == "offiagy-image" and entry["provider"] == "offiagy"
    assert offiagy_image.is_selected("offiagy-image") and not offiagy_image.is_selected("gpt-image")


def test_hermes_gallery_accepts_offiagy_results(monkeypatch):
    form = HermesImageForm(event_id="a" * 64, model="offiagy-image", created_at_ms=1, image_base64="eA==")
    # gets past the model gate and fails on the (deliberately bad) image bytes instead
    with pytest.raises(HTTPException) as caught:
        monkeypatch.setattr("open_webui.utils.hermes_image_gallery.Files.get_file_by_id", lambda _id: None)
        store_image(form, "u1")
    assert caught.value.status_code == 422 and "Invalid" in caught.value.detail
    with pytest.raises(HTTPException) as caught:
        store_image(form.model_copy(update={"model": "flux"}), "u1")
    assert "Only GPT Image, Google (Gemini) or offiagy" in caught.value.detail


def test_a_cancelled_request_stops_the_script(host):
    import time

    (host.bin / "mode").write_text("sleep")

    async def cancelled():
        task = asyncio.ensure_future(offiagy_image.generate(ADMIN, "一只橘猫"))
        for _ in range(100):
            await asyncio.sleep(0.05)
            if (host.bin / "pid").exists():
                break
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    started = time.monotonic()
    asyncio.run(cancelled())
    pid = int((host.bin / "pid").read_text())
    assert time.monotonic() - started < offiagy_image.STOP_GRACE_SECONDS + 5
    try:
        state = pathlib.Path(f"/proc/{pid}/status").read_text()
    except OSError:
        state = ""
    assert "State:\tZ" in state or not state  # SIGTERM ended it (no SIGKILL wait needed)
