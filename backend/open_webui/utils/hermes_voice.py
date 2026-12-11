"""Authenticated transport to the host voice plugin. Never forward connection details to the UI."""

import asyncio
import time
from types import SimpleNamespace

import aiohttp

from open_webui.env import AIOHTTP_CLIENT_SESSION_SSL
from open_webui.models.users import Users
from open_webui.utils.agent_teams import HermesTarget, TeamsError, hermes_call
from open_webui.utils.hermes_agent import (
    HERMES_AGENT_API_KEY,
    HERMES_AGENT_BASE_URL,
    _normalize_base_url,
)
from open_webui.utils.hermes_sessions import (
    HermesSessionsError,
    _api_root,
    _connection,
    resolve_hermes_model,
)


MAX_AUDIO_BYTES = 25 * 1024 * 1024
_PART_BYTES = 8 * 1024 * 1024
_TIMEOUT = 180
_targets = {}
_CONNECT_ERROR = (
    "连不上 Hermes 语音服务，请稍后重试，或在设置 → 语音与朗读里切换到独立配置"
)


class HermesVoiceError(TeamsError):
    pass


async def _user_target(request, user, owner):
    try:
        model = await resolve_hermes_model(request, user)
        root, headers = _connection(request, user, model, user_only=True)
    except HermesSessionsError:
        return None
    return HermesTarget(root, headers, owner)


async def voice_target(request, user):
    owner = str(user.id)
    now = time.monotonic()
    if owner in _targets and _targets[owner][0] > now:
        return _targets[owner][1]
    target = await _user_target(request, user, owner)
    if target is None and HERMES_AGENT_BASE_URL:
        headers = (
            {"Authorization": f"Bearer {HERMES_AGENT_API_KEY}"}
            if HERMES_AGENT_API_KEY
            else {}
        )
        target = HermesTarget(
            _api_root(_normalize_base_url(HERMES_AGENT_BASE_URL)), headers, owner
        )
    if target is None:
        admin = await asyncio.to_thread(Users.get_first_user)
        if admin and admin.role == "admin" and admin.id != user.id:
            isolated = SimpleNamespace(app=request.app, state=SimpleNamespace())
            target = await _user_target(isolated, admin, owner)
    if target is None:
        raise HermesVoiceError(502, _CONNECT_ERROR)
    for key in [key for key, entry in _targets.items() if entry[0] <= now]:
        del _targets[key]
    _targets[owner] = (time.monotonic() + 60, target)
    return target


def _error(user, status, detail=""):
    if status in {401, 403, 502, 503, 504}:
        _targets.pop(str(user.id), None)
    if status in (404, 501):
        return HermesVoiceError(
            501, "Hermes 网关还没有加载语音接口，请重载 Hermes 网关"
        )
    messages = {
        400: "语音参数无效，请检查配置、音频格式或朗读正文",
        409: "Hermes 的语音配置或上传状态已改变，请重新加载后再试",
        413: "音频超过大小上限（25 MB）",
        504: "Hermes 语音服务响应超时，请稍后重试",
    }
    if status == 400 and detail.startswith("Hermes 里关闭了语音识别"):
        return HermesVoiceError(
            400, "Hermes 里关闭了语音识别，可在设置 → 语音与朗读里打开"
        )
    if status == 502 and detail.startswith(
        ("Hermes 合成语音失败", "Hermes 语音识别失败")
    ):
        return HermesVoiceError(502, "Hermes 语音引擎处理失败，请检查引擎配置")
    return HermesVoiceError(
        status if status in messages else 502, messages.get(status, _CONNECT_ERROR)
    )


async def _config(request, user, method, body=None):
    try:
        async with asyncio.timeout(_TIMEOUT):
            target = await voice_target(request, user)
            return await hermes_call(
                target,
                method,
                "/voice/config",
                json_body=body,
                timeout=_TIMEOUT,
                allow_redirects=False,
            )
    except HermesVoiceError:
        raise
    except TeamsError as exc:
        raise _error(user, exc.remote_status or exc.status_code, exc.detail) from None
    except TimeoutError:
        raise _error(user, 504) from None


async def get_config(request, user):
    return await _config(request, user, "GET")


async def put_config(request, user, body):
    return await _config(request, user, "PUT", body)


async def _post(session, target, user, path, headers, *, binary=False, **kwargs):
    async with session.post(
        target.url(path),
        headers={**target.headers, **headers},
        ssl=AIOHTTP_CLIENT_SESSION_SSL,
        allow_redirects=False,
        **kwargs,
    ) as resp:
        if not 200 <= resp.status < 300:
            try:
                body = await resp.json(content_type=None)
                detail = body["error"]["message"]
            except (ValueError, KeyError, TypeError):
                detail = ""
            raise _error(user, resp.status, detail if isinstance(detail, str) else "")
        if binary:
            if not resp.content_type.startswith("audio/"):
                raise _error(user, 502)
            return (
                await resp.read(),
                resp.content_type,
                resp.headers.get("X-Hermes-TTS-Provider", ""),
            )
        body = await resp.json()
        if not isinstance(body, dict):
            raise _error(user, 502)
        return body


async def _audio_call(request, user, data=None, text=None):
    try:
        async with asyncio.timeout(_TIMEOUT):
            target = await voice_target(request, user)
            async with aiohttp.ClientSession(
                trust_env=True, timeout=aiohttp.ClientTimeout(total=_TIMEOUT)
            ) as session:
                if text is not None:
                    return await _post(
                        session,
                        target,
                        user,
                        "/voice/speech",
                        {},
                        binary=True,
                        json={"text": text},
                    )
                headers = {"Content-Type": "application/octet-stream"}
                for offset in range(0, len(data), _PART_BYTES):
                    stop = min(offset + _PART_BYTES, len(data))
                    if len(data) > _PART_BYTES:
                        headers["Content-Range"] = (
                            f"bytes {offset}-{stop - 1}/{len(data)}"
                        )
                    body = await _post(
                        session,
                        target,
                        user,
                        "/voice/transcribe",
                        headers,
                        data=data[offset:stop],
                    )
                    if stop == len(data):
                        if not isinstance(body.get("text"), str):
                            raise _error(user, 502)
                        return body
                    if not isinstance(body.get("upload_id"), str):
                        raise _error(user, 502)
                    headers["X-Halo-Upload"] = body["upload_id"]
    except TimeoutError:
        raise _error(user, 504) from None
    except (aiohttp.ClientError, ValueError):
        raise _error(user, 502) from None


async def transcribe(request, user, data):
    if not data:
        raise HermesVoiceError(400, "录音为空，请再说一次")
    if len(data) > MAX_AUDIO_BYTES:
        raise HermesVoiceError(413, "音频超过 25 MB")
    return await _audio_call(request, user, data=data)


async def synthesize(request, user, text):
    return await _audio_call(request, user, text=text)
