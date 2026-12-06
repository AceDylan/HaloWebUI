"""The second image route: pictures from the Google account sign-in (offiagy).

gpt-image stays the default everywhere. This route is taken only when someone picks
「offiagy」 in the image studio, or asks a chat model for it (generate_image
engine="offiagy"). The host script `offiagy-image` (Hermes local/host/offiagy-image,
mounted next to agy) does the work for Hermes and HaloWebUI alike: one call of agy's
built-in image tool with the prompt passed verbatim. Here it runs in an isolated HOME
holding only the OAuth token, like the AGY card pass.
"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import signal
import tempfile
from dataclasses import dataclass

from fastapi import HTTPException

from open_webui.utils.html_visual_prompt import (
    HTML_VISUAL_AGY_OAUTH_TOKEN_FILE_ENV,
    _AgyOAuthTokenStagingError,
    _agy_command_argv,
    _agy_subprocess_env,
    _stage_agy_oauth_token,
)

MODEL_ID = "offiagy-image"
MODEL_NAME = "offiagy（Gemini 图片）"
SCRIPT_NAME = "offiagy-image"
# The script gives up after 300 s; this covers its start-up and the copy back.
TIMEOUT_SECONDS = 330.0
STOP_GRACE_SECONDS = 5.0
MAX_IMAGES = 4
GIF_UNSUPPORTED_DETAIL = "offiagy 不出动图，要动图请换用 gpt-image。"
# The same contract as Hermes image_generate's `engine`: the model decides, no keyword rules.
ENGINE_PARAM = {
    "type": "string",
    "enum": ["gpt-image", "offiagy"],
    "description": (
        "Omit for the default image model (gpt-image). Set \"offiagy\" only when the user "
        "explicitly asks for this picture to be made with offiagy / agy / Google (Gemini) "
        "image generation. Mentioning offiagy without asking for it, or declining it, keeps "
        "the default. offiagy makes still images only."
    ),
}

_ERRORS = {
    "auth": (503, "offiagy 的 Google 账号登录已失效，请在服务器上重新登录 offiagy 后再试，或改用 gpt-image。"),
    "quota": (429, "offiagy 的 Gemini 额度已用完，等额度重置后再试，或改用 gpt-image。"),
    "busy": (429, "上一张 offiagy 图片还在生成，请稍后再试。"),
    "timeout": (504, "offiagy 超过 5 分钟没有出图，请稍后再试，或改用 gpt-image。"),
}

_lock = asyncio.Lock()


@dataclass(frozen=True)
class _Command:
    script: str
    agy: str


def _command() -> _Command | None:
    """The mounted script next to the agy binary, when the sign-in token is configured."""
    if not os.environ.get(HTML_VISUAL_AGY_OAUTH_TOKEN_FILE_ENV, "").strip():
        return None
    argv = _agy_command_argv()
    agy = argv[0] if argv else ""
    if not os.path.isabs(agy):
        return None
    script = os.path.join(os.path.dirname(agy), SCRIPT_NAME)
    if not (os.path.isfile(script) and os.access(script, os.X_OK)):
        return None
    return _Command(script=script, agy=agy)


def available(user) -> bool:
    # It spends the owner's own Google account quota: administrators only.
    return getattr(user, "role", "") == "admin" and _command() is not None


def is_selected(*values: object) -> bool:
    return any(str(value or "").strip() == MODEL_ID for value in values)


def model_entry() -> dict:
    """An image-studio model entry shaped like routers/images.py's own."""
    return {
        "id": MODEL_ID,
        "model_id": MODEL_ID,
        "original_id": MODEL_ID,
        "name": MODEL_NAME,
        "selection_id": MODEL_ID,
        "selection_key": MODEL_ID,
        "model_ref": {},
        "legacy_ids": [MODEL_ID],
        "provider": "offiagy",
        "generation_mode": "offiagy",
        "detection_method": "builtin",
        "supports_background": False,
        "supports_batch": False,
        "supports_quality": False,
        "size_mode": "exact",
        "supports_image_size": False,
        "supports_resolution": False,
        "supported_image_routes": [],
        "default_image_route": "",
        "reference_image_default_route": "",
        "text_output_supported": False,
        "source": None,
        "connection_index": None,
        "connection_name": None,
        "connection_icon": None,
    }


def _http_error(kind: str, detail: str) -> HTTPException:
    if kind in _ERRORS:
        status, message = _ERRORS[kind]
        return HTTPException(status_code=status, detail=message)
    reason = f"：{detail}" if detail else ""
    return HTTPException(status_code=502, detail=f"offiagy 没有生成图片{reason}")


_SUFFIX = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}


async def _stop(process: asyncio.subprocess.Process) -> None:
    """A cancelled request or a timeout must not leave agy drawing on: SIGTERM lets the script stop
    agy and clean up (agy also dies with the script), SIGKILL when it does not end in time."""
    try:
        os.killpg(process.pid, signal.SIGTERM)
        await asyncio.wait_for(process.wait(), STOP_GRACE_SECONDS)
        return
    except ProcessLookupError:
        pass
    except asyncio.TimeoutError:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    await process.wait()


async def _run_once(
    command: _Command, prompt: str, aspect_ratio: str | None, references: list[tuple[str, bytes]]
) -> tuple[bytes, str]:
    workdir = tempfile.mkdtemp(prefix="halowebui-offiagy-image-")
    process: asyncio.subprocess.Process | None = None
    try:
        _stage_agy_oauth_token(workdir)
        argv = [command.script, "--agy", command.agy, "--out", os.path.join(workdir, "out", "image")]
        if aspect_ratio:
            argv += ["--aspect", aspect_ratio]
        for index, (mime_type, data) in enumerate(references, start=1):
            path = os.path.join(workdir, f"reference-{index}{_SUFFIX.get(mime_type, '.png')}")
            with open(path, "wb") as handle:
                handle.write(data)
            argv += ["--ref", path]
        argv += ["--", prompt]
        process = await asyncio.create_subprocess_exec(
            *argv,
            cwd=workdir,
            env=_agy_subprocess_env(workdir),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
        try:
            stdout, _stderr = await asyncio.wait_for(process.communicate(), TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            raise _http_error("timeout", "") from None
        lines = stdout.decode("utf-8", "replace").strip().splitlines()
        try:
            result = json.loads(lines[-1]) if lines else {}
        except ValueError:
            result = {}
        if not isinstance(result, dict) or not result.get("ok"):
            kind = str((result or {}).get("error") or "failed")
            raise _http_error(kind, str((result or {}).get("detail") or "")[:200])
        path = str(result.get("path") or "")
        if not path.startswith(workdir + os.sep):
            raise _http_error("failed", "unexpected output path")
        with open(path, "rb") as handle:
            return handle.read(), str(result.get("mime") or "image/png")
    except _AgyOAuthTokenStagingError:
        raise _http_error("auth", "") from None
    finally:
        if process is not None and process.returncode is None:
            await _stop(process)
        await asyncio.to_thread(shutil.rmtree, workdir, True)


async def generate(
    user,
    prompt: str,
    *,
    aspect_ratio: str | None = None,
    references: list[tuple[str, bytes]] | None = None,
    n: int = 1,
) -> list[tuple[bytes, str]]:
    """`n` pictures (one at a time), each as (bytes, mime type). Raises HTTPException."""
    if getattr(user, "role", "") != "admin":
        raise HTTPException(status_code=403, detail="offiagy 生图只对管理员开放。")
    command = _command()
    if command is None:
        raise HTTPException(status_code=503, detail="服务器上没有可用的 offiagy（Google 账号登录），请改用 gpt-image。")
    images: list[tuple[bytes, str]] = []
    for _ in range(max(1, min(int(n or 1), MAX_IMAGES))):
        try:
            async with _lock:
                images.append(await _run_once(command, prompt, aspect_ratio, list(references or [])))
        except HTTPException:
            if not images:
                raise
            break  # keep the pictures already made
    return images
