import hashlib
import base64
import json
import logging
import os
import shutil
import uuid
from functools import lru_cache
from pathlib import Path
from typing import Optional
from pydub import AudioSegment
from pydub.silence import split_on_silence

import anyio
import aiohttp
import aiofiles
import requests
import mimetypes

from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Request,
    UploadFile,
    status,
    APIRouter,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel


from open_webui.utils import hermes_voice
from open_webui.utils.access_control import has_permission
from open_webui.utils.speech_text import strip_non_spoken
from open_webui.utils.auth import get_admin_user, get_verified_user
from open_webui.config import (
    WHISPER_MODEL_AUTO_UPDATE,
    WHISPER_MODEL_DIR,
    CACHE_DIR,
)

from open_webui.constants import ERROR_MESSAGES
from open_webui.env import (
    AIOHTTP_CLIENT_SESSION_SSL,
    AIOHTTP_CLIENT_TIMEOUT,
    ENV,
    SRC_LOG_LEVELS,
    DEVICE_TYPE,
    ENABLE_FORWARD_USER_INFO_HEADERS,
    REQUESTS_VERIFY,
)
from open_webui.utils.error_handling import (
    build_error_detail,
    read_aiohttp_error_payload,
    read_requests_error_payload,
)
from open_webui.utils.optional_dependencies import (
    OptionalDependencyError,
    require_module,
)
from open_webui.utils.upstream_timeouts import chat_client_timeout


router = APIRouter()

# Constants
MAX_FILE_SIZE_MB = 25
MAX_FILE_SIZE = MAX_FILE_SIZE_MB * 1024 * 1024  # Convert MB to bytes
AZURE_MAX_FILE_SIZE_MB = 200
AZURE_MAX_FILE_SIZE = AZURE_MAX_FILE_SIZE_MB * 1024 * 1024  # Convert MB to bytes

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["AUDIO"])

SPEECH_CACHE_DIR = CACHE_DIR / "audio" / "speech"
SPEECH_CACHE_DIR.mkdir(parents=True, exist_ok=True)

MIMO_TTS_API_URL = "https://api.xiaomimimo.com/v1/chat/completions"
MIMO_TTS_DEFAULT_MODEL = "mimo-v2.5-tts"
MIMO_TTS_DEFAULT_VOICE = "mimo_default"
MIMO_TTS_MODELS = [
    {"id": "mimo-v2.5-tts", "name": "MiMo-V2.5-TTS"},
    {"id": "mimo-v2-tts", "name": "MiMo-V2-TTS"},
]
MIMO_TTS_MODEL_IDS = {model["id"] for model in MIMO_TTS_MODELS}
MIMO_TTS_VOICES = {
    "mimo_default": "MiMo Default",
    "default_zh": "MiMo V2 Chinese Female",
    "default_en": "MiMo V2 English Female",
    "\u51b0\u7cd6": "Bingtang (Chinese Female)",
    "\u8309\u8389": "Moli (Chinese Female)",
    "\u82cf\u6253": "Soda (Chinese Male)",
    "\u767d\u6866": "Baihua (Chinese Male)",
    "Mia": "Mia (English Female)",
    "Chloe": "Chloe (English Female)",
    "Milo": "Milo (English Male)",
    "Dean": "Dean (English Male)",
}


##########################################
#
# Utility functions
#
##########################################

from pydub import AudioSegment
from pydub.utils import mediainfo


FFMPEG_MISSING_ERROR = (
    "ffmpeg is not installed on the server. "
    "Audio transcription requires ffmpeg. "
    "Please install it: https://ffmpeg.org/download.html"
)


def _has_ffmpeg() -> bool:
    return bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


def _check_ffmpeg():
    """Raise a clear error if ffmpeg/ffprobe are not installed."""
    if not _has_ffmpeg():
        raise Exception(FFMPEG_MISSING_ERROR)


# Browsers record webm (Chrome) or mp4 (Safari) but upload it as "recording.wav".
_AUDIO_MAGIC = (
    (b"RIFF", "wav"),
    (b"OggS", "ogg"),
    (b"\x1a\x45\xdf\xa3", "webm"),
    (b"ID3", "mp3"),
    (b"fLaC", "flac"),
)


def sniff_audio_extension(file_path) -> Optional[str]:
    """Container of an audio file from its first bytes (None when unknown)."""
    with open(file_path, "rb") as f:
        head = f.read(12)
    for magic, ext in _AUDIO_MAGIC:
        if head.startswith(magic):
            return ext
    if head[4:8] == b"ftyp":
        return "m4a"
    if head[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"):
        return "mp3"
    return None


# SenseVoice wraps the text in audio-event / emotion emoji (🎼 … 😊).
_SENSEVOICE_TAGS = "😊😔😡😰🤢😮🎼👏😀😭🤧😷"


def strip_sensevoice_tags(text: str) -> str:
    return text.strip().strip(_SENSEVOICE_TAGS).strip()


def get_audio_format(file_path):
    """Check if the given file needs to be converted to a different format."""
    if not os.path.isfile(file_path):
        log.error(f"File not found: {file_path}")
        return False

    _check_ffmpeg()
    info = mediainfo(file_path)
    if (
        info.get("codec_name") == "aac"
        and info.get("codec_type") == "audio"
        and info.get("codec_tag_string") == "mp4a"
    ):
        return "mp4"
    elif info.get("format_name") == "ogg":
        return "ogg"
    elif info.get("format_name") == "matroska,webm":
        return "webm"
    return None


def convert_audio_to_wav(file_path, output_path, conversion_type):
    """Convert MP4/OGG audio file to WAV format."""
    _check_ffmpeg()
    audio = AudioSegment.from_file(file_path, format=conversion_type)
    audio.export(output_path, format="wav")
    log.info(f"Converted {file_path} to {output_path}")


def set_faster_whisper_model(model: str, auto_update: bool = False):
    whisper_model = None
    if model:
        faster_whisper = require_module(
            "faster_whisper",
            feature="local Whisper speech-to-text",
            packages=["faster-whisper"],
            install_profiles=["local-audio", "full"],
        )
        WhisperModel = faster_whisper.WhisperModel

        faster_whisper_kwargs = {
            "model_size_or_path": model,
            "device": DEVICE_TYPE if DEVICE_TYPE and DEVICE_TYPE == "cuda" else "cpu",
            "compute_type": "int8",
            "download_root": WHISPER_MODEL_DIR,
            "local_files_only": not auto_update,
        }

        try:
            whisper_model = WhisperModel(**faster_whisper_kwargs)
        except Exception:
            log.warning(
                "WhisperModel initialization failed, attempting download with local_files_only=False"
            )
            faster_whisper_kwargs["local_files_only"] = False
            whisper_model = WhisperModel(**faster_whisper_kwargs)
    return whisper_model


async def _read_audio_aiohttp_error_detail(response=None, error=None, prefix: str | None = None) -> str:
    payload = await read_aiohttp_error_payload(response) if response is not None else None
    return build_error_detail(payload, error, prefix=prefix)


def _read_audio_requests_error_detail(response=None, error=None, prefix: str | None = None) -> str:
    payload = read_requests_error_payload(response)
    return build_error_detail(payload, error, prefix=prefix)


def _resolve_mimo_tts_model(model: str | None) -> str:
    return model if model in MIMO_TTS_MODEL_IDS else MIMO_TTS_DEFAULT_MODEL


def _resolve_mimo_tts_voice(*voices: str | None) -> str:
    for voice in voices:
        if voice in MIMO_TTS_VOICES:
            return voice
    return MIMO_TTS_DEFAULT_VOICE


def _build_mimo_tts_payload(payload: dict, model: str, voice: str) -> dict:
    text = str(payload.get("input") or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="No text provided for speech synthesis")

    selected_model = _resolve_mimo_tts_model(model)
    selected_voice = _resolve_mimo_tts_voice(payload.get("voice"), voice)

    return {
        "model": selected_model,
        "messages": [{"role": "assistant", "content": text}],
        "audio": {
            "format": "wav",
            "voice": selected_voice,
        },
    }


def _extract_mimo_tts_audio_bytes(data: dict) -> bytes:
    choices = data.get("choices") if isinstance(data, dict) else None
    if not isinstance(choices, list) or not choices:
        raise ValueError("MiMo TTS response did not include choices")

    message = choices[0].get("message") if isinstance(choices[0], dict) else None
    audio = message.get("audio") if isinstance(message, dict) else None
    audio_data = audio.get("data") if isinstance(audio, dict) else None

    if not isinstance(audio_data, str) or not audio_data.strip():
        raise ValueError("MiMo TTS response did not include audio data")

    try:
        return base64.b64decode(audio_data)
    except Exception as exc:
        raise ValueError("MiMo TTS response included invalid audio data") from exc


##########################################
#
# Audio API
#
##########################################


class TTSConfigForm(BaseModel):
    OPENAI_API_BASE_URL: str
    OPENAI_API_KEY: str
    API_KEY: str
    ENGINE: str
    MODEL: str
    VOICE: str
    SPLIT_ON: str
    AZURE_SPEECH_REGION: str
    AZURE_SPEECH_OUTPUT_FORMAT: str


class STTConfigForm(BaseModel):
    OPENAI_API_BASE_URL: str
    OPENAI_API_KEY: str
    ENGINE: str
    MODEL: str
    WHISPER_MODEL: str
    DEEPGRAM_API_KEY: str
    AZURE_API_KEY: str
    AZURE_REGION: str
    AZURE_LOCALES: str


def use_hermes_voice(request) -> bool:
    return bool(getattr(request.app.state.config, "AUDIO_USE_HERMES_CONFIG", False))


def public_audio_config(request):
    config = request.app.state.config
    if use_hermes_voice(request):
        return {"use_hermes_config": True, "tts": {"engine": "hermes", "voice": "", "split_on": "punctuation"},
                "stt": {"engine": "hermes"}}
    return {"use_hermes_config": False,
            "tts": {"engine": config.TTS_ENGINE, "voice": config.TTS_VOICE, "split_on": config.TTS_SPLIT_ON},
            "stt": {"engine": config.STT_ENGINE}}


def _require_voice_permission(request, user, permission):
    if user.role != "admin" and not has_permission(user.id, permission, getattr(request.app.state.config, "USER_PERMISSIONS", {})):
        raise HTTPException(403, "没有使用这项语音功能的权限")


@router.get("/hermes-config")
async def get_hermes_config(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_voice.get_config(request, user)
    except hermes_voice.HermesVoiceError as exc:
        raise HTTPException(exc.status_code, exc.detail) from None


@router.put("/hermes-config")
async def put_hermes_config(request: Request, user=Depends(get_admin_user)):
    try:
        body = await request.json()
    except (ValueError, UnicodeError):
        raise HTTPException(400, "语音配置必须是 JSON 对象") from None
    if not isinstance(body, dict):
        raise HTTPException(400, "语音配置必须是 JSON 对象")
    try:
        return await hermes_voice.put_config(request, user, body)
    except hermes_voice.HermesVoiceError as exc:
        raise HTTPException(exc.status_code, exc.detail) from None


class AudioConfigUpdateForm(BaseModel):
    use_hermes_config: Optional[bool] = None
    tts: TTSConfigForm
    stt: STTConfigForm


@router.get("/config")
async def get_audio_config(request: Request, user=Depends(get_admin_user)):
    return {
        "use_hermes_config": use_hermes_voice(request),
        "tts": {
            "OPENAI_API_BASE_URL": request.app.state.config.TTS_OPENAI_API_BASE_URL,
            "OPENAI_API_KEY": request.app.state.config.TTS_OPENAI_API_KEY,
            "API_KEY": request.app.state.config.TTS_API_KEY,
            "ENGINE": request.app.state.config.TTS_ENGINE,
            "MODEL": request.app.state.config.TTS_MODEL,
            "VOICE": request.app.state.config.TTS_VOICE,
            "SPLIT_ON": request.app.state.config.TTS_SPLIT_ON,
            "AZURE_SPEECH_REGION": request.app.state.config.TTS_AZURE_SPEECH_REGION,
            "AZURE_SPEECH_OUTPUT_FORMAT": request.app.state.config.TTS_AZURE_SPEECH_OUTPUT_FORMAT,
        },
        "stt": {
            "OPENAI_API_BASE_URL": request.app.state.config.STT_OPENAI_API_BASE_URL,
            "OPENAI_API_KEY": request.app.state.config.STT_OPENAI_API_KEY,
            "ENGINE": request.app.state.config.STT_ENGINE,
            "MODEL": request.app.state.config.STT_MODEL,
            "WHISPER_MODEL": request.app.state.config.WHISPER_MODEL,
            "DEEPGRAM_API_KEY": request.app.state.config.DEEPGRAM_API_KEY,
            "AZURE_API_KEY": request.app.state.config.AUDIO_STT_AZURE_API_KEY,
            "AZURE_REGION": request.app.state.config.AUDIO_STT_AZURE_REGION,
            "AZURE_LOCALES": request.app.state.config.AUDIO_STT_AZURE_LOCALES,
        },
    }


@router.post("/config/update")
async def update_audio_config(
    request: Request, form_data: AudioConfigUpdateForm, user=Depends(get_admin_user)
):
    request.app.state.config.TTS_OPENAI_API_BASE_URL = form_data.tts.OPENAI_API_BASE_URL
    request.app.state.config.TTS_OPENAI_API_KEY = form_data.tts.OPENAI_API_KEY
    request.app.state.config.TTS_API_KEY = form_data.tts.API_KEY
    request.app.state.config.TTS_ENGINE = form_data.tts.ENGINE
    request.app.state.config.TTS_MODEL = form_data.tts.MODEL
    request.app.state.config.TTS_VOICE = form_data.tts.VOICE
    request.app.state.config.TTS_SPLIT_ON = form_data.tts.SPLIT_ON
    request.app.state.config.TTS_AZURE_SPEECH_REGION = form_data.tts.AZURE_SPEECH_REGION
    request.app.state.config.TTS_AZURE_SPEECH_OUTPUT_FORMAT = (
        form_data.tts.AZURE_SPEECH_OUTPUT_FORMAT
    )

    request.app.state.config.STT_OPENAI_API_BASE_URL = form_data.stt.OPENAI_API_BASE_URL
    request.app.state.config.STT_OPENAI_API_KEY = form_data.stt.OPENAI_API_KEY
    request.app.state.config.STT_ENGINE = form_data.stt.ENGINE
    request.app.state.config.STT_MODEL = form_data.stt.MODEL
    request.app.state.config.WHISPER_MODEL = form_data.stt.WHISPER_MODEL
    request.app.state.config.DEEPGRAM_API_KEY = form_data.stt.DEEPGRAM_API_KEY
    request.app.state.config.AUDIO_STT_AZURE_API_KEY = form_data.stt.AZURE_API_KEY
    request.app.state.config.AUDIO_STT_AZURE_REGION = form_data.stt.AZURE_REGION
    request.app.state.config.AUDIO_STT_AZURE_LOCALES = form_data.stt.AZURE_LOCALES

    if form_data.use_hermes_config is not None:
        request.app.state.config.AUDIO_USE_HERMES_CONFIG = form_data.use_hermes_config
    if not use_hermes_voice(request) and request.app.state.config.STT_ENGINE == "":
        try:
            request.app.state.faster_whisper_model = set_faster_whisper_model(
                form_data.stt.WHISPER_MODEL, WHISPER_MODEL_AUTO_UPDATE
            )
        except OptionalDependencyError as e:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(e),
            )

    return await get_audio_config(request, user)


def load_speech_pipeline(request):
    from transformers import pipeline
    from datasets import load_dataset

    if request.app.state.speech_synthesiser is None:
        request.app.state.speech_synthesiser = pipeline(
            "text-to-speech", "microsoft/speecht5_tts"
        )

    if request.app.state.speech_speaker_embeddings_dataset is None:
        request.app.state.speech_speaker_embeddings_dataset = load_dataset(
            "Matthijs/cmu-arctic-xvectors", split="validation"
        )


@router.post("/speech")
async def speech(request: Request, user=Depends(get_verified_user)):
    _require_voice_permission(request, user, "chat.tts")
    body = await request.body()
    payload = None
    try:
        payload = json.loads(body.decode("utf-8"))
    except Exception as e:
        log.exception(e)
        raise HTTPException(status_code=400, detail="Invalid JSON payload")

    original = payload.get("input") if isinstance(payload, dict) else None
    spoken = strip_non_spoken(original) if isinstance(original, str) else ""
    if not spoken.strip():
        raise HTTPException(400, "没有可朗读的正文")
    if use_hermes_voice(request):
        if len(spoken) > 4000:
            raise HTTPException(400, "每段朗读正文最多 4000 个字符")
        try:
            content, mime, provider = await hermes_voice.synthesize(request, user, spoken)
        except hermes_voice.HermesVoiceError as exc:
            raise HTTPException(exc.status_code, exc.detail) from None
        return Response(content, media_type=mime, headers={"X-Hermes-TTS-Provider": provider})
    if spoken != original:
        payload["input"] = spoken
        body = json.dumps(payload, ensure_ascii=False).encode()

    if request.app.state.config.TTS_ENGINE == "mimo":
        cache_key_parts = [
            body,
            str(request.app.state.config.TTS_ENGINE).encode("utf-8"),
            _resolve_mimo_tts_model(request.app.state.config.TTS_MODEL).encode("utf-8"),
            _resolve_mimo_tts_voice(
                payload.get("voice"), request.app.state.config.TTS_VOICE
            ).encode("utf-8"),
        ]
    else:
        cache_key_parts = [
            body,
            str(request.app.state.config.TTS_ENGINE).encode("utf-8"),
            str(request.app.state.config.TTS_MODEL).encode("utf-8"),
        ]

    name = hashlib.sha256(
        b"".join(cache_key_parts)
    ).hexdigest()

    file_extension = "wav" if request.app.state.config.TTS_ENGINE == "mimo" else "mp3"
    file_path = SPEECH_CACHE_DIR.joinpath(f"{name}.{file_extension}")
    file_body_path = SPEECH_CACHE_DIR.joinpath(f"{name}.json")

    # Check if the file already exists in the cache
    if file_path.is_file():
        # A played clip stays in the cache (utils/audio_cache_sweep.py drops unplayed ones).
        try:
            os.utime(file_path)
        except OSError:
            pass
        if request.app.state.config.TTS_ENGINE == "mimo":
            return FileResponse(file_path, media_type="audio/wav")
        return FileResponse(file_path)

    if request.app.state.config.TTS_ENGINE == "openai":
        payload["model"] = request.app.state.config.TTS_MODEL

        try:
            timeout = chat_client_timeout(False)
            async with aiohttp.ClientSession(
                timeout=timeout, trust_env=True
            ) as session:
                async with session.post(
                    url=f"{request.app.state.config.TTS_OPENAI_API_BASE_URL}/audio/speech",
                    json=payload,
                    headers={
                        "Content-Type": "application/json",
                        "Authorization": f"Bearer {request.app.state.config.TTS_OPENAI_API_KEY}",
                        **(
                            {
                                "X-OpenWebUI-User-Name": user.name,
                                "X-OpenWebUI-User-Id": user.id,
                                "X-OpenWebUI-User-Email": user.email,
                                "X-OpenWebUI-User-Role": user.role,
                            }
                            if ENABLE_FORWARD_USER_INFO_HEADERS
                            else {}
                        ),
                    },
                    ssl=AIOHTTP_CLIENT_SESSION_SSL,
                ) as r:
                    r.raise_for_status()

                    async with aiofiles.open(file_path, "wb") as f:
                        await f.write(await r.read())

                    async with aiofiles.open(file_body_path, "w") as f:
                        await f.write(json.dumps(payload))

            return FileResponse(file_path)

        except Exception as e:
            log.exception(e)
            detail = None

            try:
                if r.status != 200:
                    res = await r.json()

                    if "error" in res:
                        detail = f"External: {res['error'].get('message', '')}"
            except Exception:
                detail = f"External: {e}"

            raise HTTPException(
                status_code=getattr(r, "status", 500) if r else 500,
                detail=await _read_audio_aiohttp_error_detail(r, e),
            )

    elif request.app.state.config.TTS_ENGINE == "mimo":
        r = None
        try:
            if not request.app.state.config.TTS_API_KEY:
                raise HTTPException(
                    status_code=400,
                    detail="MiMo TTS API key is not configured",
                )

            mimo_payload = _build_mimo_tts_payload(
                payload,
                request.app.state.config.TTS_MODEL,
                request.app.state.config.TTS_VOICE,
            )
            timeout = chat_client_timeout(False)
            async with aiohttp.ClientSession(
                timeout=timeout, trust_env=True
            ) as session:
                async with session.post(
                    url=MIMO_TTS_API_URL,
                    json=mimo_payload,
                    headers={
                        "Content-Type": "application/json",
                        "api-key": request.app.state.config.TTS_API_KEY,
                        **(
                            {
                                "X-OpenWebUI-User-Name": user.name,
                                "X-OpenWebUI-User-Id": user.id,
                                "X-OpenWebUI-User-Email": user.email,
                                "X-OpenWebUI-User-Role": user.role,
                            }
                            if ENABLE_FORWARD_USER_INFO_HEADERS
                            else {}
                        ),
                    },
                    ssl=AIOHTTP_CLIENT_SESSION_SSL,
                ) as r:
                    r.raise_for_status()
                    response_data = await r.json(content_type=None)
                    audio_bytes = _extract_mimo_tts_audio_bytes(response_data)

                    async with aiofiles.open(file_path, "wb") as f:
                        await f.write(audio_bytes)

                    async with aiofiles.open(file_body_path, "w") as f:
                        await f.write(json.dumps(mimo_payload))

            return FileResponse(file_path, media_type="audio/wav")

        except Exception as e:
            if isinstance(e, HTTPException):
                raise e

            log.exception(e)
            status_code = getattr(r, "status", 500) if r else 500
            if status_code < 400:
                status_code = 500
            raise HTTPException(
                status_code=status_code,
                detail=await _read_audio_aiohttp_error_detail(r, e, prefix="MiMo TTS"),
            )

    elif request.app.state.config.TTS_ENGINE == "elevenlabs":
        voice_id = payload.get("voice", "")

        if voice_id not in get_available_voices(request):
            raise HTTPException(
                status_code=400,
                detail="Invalid voice id",
            )

        try:
            timeout = chat_client_timeout(False)
            async with aiohttp.ClientSession(
                timeout=timeout, trust_env=True
            ) as session:
                async with session.post(
                    f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}",
                    json={
                        "text": payload["input"],
                        "model_id": request.app.state.config.TTS_MODEL,
                        "voice_settings": {"stability": 0.5, "similarity_boost": 0.5},
                    },
                    headers={
                        "Accept": "audio/mpeg",
                        "Content-Type": "application/json",
                        "xi-api-key": request.app.state.config.TTS_API_KEY,
                    },
                    ssl=AIOHTTP_CLIENT_SESSION_SSL,
                ) as r:
                    r.raise_for_status()

                    async with aiofiles.open(file_path, "wb") as f:
                        await f.write(await r.read())

                    async with aiofiles.open(file_body_path, "w") as f:
                        await f.write(json.dumps(payload))

            return FileResponse(file_path)

        except Exception as e:
            log.exception(e)
            detail = None

            try:
                if r.status != 200:
                    res = await r.json()
                    if "error" in res:
                        detail = f"External: {res['error'].get('message', '')}"
            except Exception:
                detail = f"External: {e}"

            raise HTTPException(
                status_code=getattr(r, "status", 500) if r else 500,
                detail=await _read_audio_aiohttp_error_detail(r, e),
            )

    elif request.app.state.config.TTS_ENGINE == "azure":
        try:
            payload = json.loads(body.decode("utf-8"))
        except Exception as e:
            log.exception(e)
            raise HTTPException(status_code=400, detail="Invalid JSON payload")

        region = request.app.state.config.TTS_AZURE_SPEECH_REGION
        language = request.app.state.config.TTS_VOICE
        locale = "-".join(request.app.state.config.TTS_VOICE.split("-")[:2])
        output_format = request.app.state.config.TTS_AZURE_SPEECH_OUTPUT_FORMAT

        try:
            data = f"""<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="{locale}">
                <voice name="{language}">{payload["input"]}</voice>
            </speak>"""
            timeout = chat_client_timeout(False)
            async with aiohttp.ClientSession(
                timeout=timeout, trust_env=True
            ) as session:
                async with session.post(
                    f"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1",
                    headers={
                        "Ocp-Apim-Subscription-Key": request.app.state.config.TTS_API_KEY,
                        "Content-Type": "application/ssml+xml",
                        "X-Microsoft-OutputFormat": output_format,
                    },
                    data=data,
                    ssl=AIOHTTP_CLIENT_SESSION_SSL,
                ) as r:
                    r.raise_for_status()

                    async with aiofiles.open(file_path, "wb") as f:
                        await f.write(await r.read())

                    async with aiofiles.open(file_body_path, "w") as f:
                        await f.write(json.dumps(payload))

                    return FileResponse(file_path)

        except Exception as e:
            log.exception(e)
            detail = None
            status_code = 500

            try:
                status_code = getattr(r, "status", 500) if r else 500
                if r and r.status != 200:
                    content_type = r.headers.get("Content-Type", "")
                    if "json" in content_type:
                        res = await r.json()
                        if "error" in res:
                            detail = f"Azure TTS: {res['error'].get('message', res['error'])}"
                    else:
                        body_text = await r.text()
                        detail = f"Azure TTS ({r.status}): {body_text[:200]}"
            except Exception:
                detail = f"Azure TTS: {e}"

            raise HTTPException(
                status_code=status_code,
                detail=detail
                or await _read_audio_aiohttp_error_detail(r, e, prefix="Azure TTS"),
            )

    elif request.app.state.config.TTS_ENGINE == "transformers":
        payload = None
        try:
            payload = json.loads(body.decode("utf-8"))
        except Exception as e:
            log.exception(e)
            raise HTTPException(status_code=400, detail="Invalid JSON payload")

        import torch
        import soundfile as sf

        load_speech_pipeline(request)

        embeddings_dataset = request.app.state.speech_speaker_embeddings_dataset

        speaker_index = 6799
        try:
            speaker_index = embeddings_dataset["filename"].index(
                request.app.state.config.TTS_MODEL
            )
        except Exception:
            pass

        speaker_embedding = torch.tensor(
            embeddings_dataset[speaker_index]["xvector"]
        ).unsqueeze(0)

        speech = request.app.state.speech_synthesiser(
            payload["input"],
            forward_params={"speaker_embeddings": speaker_embedding},
        )

        sf.write(file_path, speech["audio"], samplerate=speech["sampling_rate"])

        async with aiofiles.open(file_body_path, "w") as f:
            await f.write(json.dumps(payload))

        return FileResponse(file_path)


def transcribe(request: Request, file_path, language: str = ""):
    log.info(f"transcribe: {file_path}")
    filename = os.path.basename(file_path)
    file_dir = os.path.dirname(file_path)
    id = filename.split(".")[0]

    if request.app.state.config.STT_ENGINE == "":
        if request.app.state.faster_whisper_model is None:
            request.app.state.faster_whisper_model = set_faster_whisper_model(
                request.app.state.config.WHISPER_MODEL
            )

        model = request.app.state.faster_whisper_model
        whisper_kwargs = {
            "beam_size": 5,
            "vad_filter": request.app.state.config.WHISPER_VAD_FILTER,
        }
        if language:
            whisper_kwargs["language"] = language
        segments, info = model.transcribe(file_path, **whisper_kwargs)
        log.info(
            "Detected language '%s' with probability %f"
            % (info.language, info.language_probability)
        )

        transcript = "".join([segment.text for segment in list(segments)])
        data = {"text": transcript.strip()}

        # save the transcript to a json file
        transcript_file = f"{file_dir}/{id}.json"
        with open(transcript_file, "w") as f:
            json.dump(data, f)

        log.debug(data)
        return data
    elif request.app.state.config.STT_ENGINE == "openai":
        upload_name = filename
        if _has_ffmpeg():
            audio_format = get_audio_format(file_path)
            if audio_format:
                os.rename(file_path, file_path.replace(".wav", f".{audio_format}"))
                # Convert unsupported audio file to WAV format
                convert_audio_to_wav(
                    file_path.replace(".wav", f".{audio_format}"),
                    file_path,
                    audio_format,
                )
        else:
            # No ffmpeg in the image: send the recording as it is, named by its real
            # container. OpenAI-compatible endpoints take webm/ogg/mp4/mp3/wav directly.
            ext = sniff_audio_extension(file_path)
            if ext:
                upload_name = f"{id}.{ext}"

        r = None
        try:
            with open(file_path, "rb") as audio_file:
                form_data_fields = {
                    "model": request.app.state.config.STT_MODEL,
                }
                if language:
                    form_data_fields["language"] = language
                r = requests.post(
                    url=f"{request.app.state.config.STT_OPENAI_API_BASE_URL}/audio/transcriptions",
                    headers={
                        "Authorization": f"Bearer {request.app.state.config.STT_OPENAI_API_KEY}"
                    },
                    files={"file": (upload_name, audio_file)},
                    data=form_data_fields,
                    verify=REQUESTS_VERIFY,
                    timeout=(10, 600),
                )

            r.raise_for_status()
            data = r.json()
            if "sensevoice" in (request.app.state.config.STT_MODEL or "").lower():
                data["text"] = strip_sensevoice_tags(str(data.get("text") or ""))

            # save the transcript to a json file
            transcript_file = f"{file_dir}/{id}.json"
            with open(transcript_file, "w") as f:
                json.dump(data, f)

            return data
        except Exception as e:
            log.exception(e)

            detail = None
            if r is not None:
                try:
                    res = r.json()
                    if "error" in res:
                        detail = f"External: {res['error'].get('message', '')}"
                except Exception:
                    detail = f"External: {e}"

            raise Exception(_read_audio_requests_error_detail(r, e))

    elif request.app.state.config.STT_ENGINE == "deepgram":
        try:
            # Determine the MIME type of the file
            mime, _ = mimetypes.guess_type(file_path)
            if not mime:
                mime = "audio/wav"  # fallback to wav if undetectable

            # Read the audio file
            with open(file_path, "rb") as f:
                file_data = f.read()

            # Build headers and parameters
            headers = {
                "Authorization": f"Token {request.app.state.config.DEEPGRAM_API_KEY}",
                "Content-Type": mime,
            }

            # Add model if specified
            params = {}
            if request.app.state.config.STT_MODEL:
                params["model"] = request.app.state.config.STT_MODEL
            if language:
                params["language"] = language

            # Make request to Deepgram API
            r = requests.post(
                "https://api.deepgram.com/v1/listen",
                headers=headers,
                params=params,
                data=file_data,
                verify=REQUESTS_VERIFY,
                timeout=(10, 600),
            )
            r.raise_for_status()
            response_data = r.json()

            # Extract transcript from Deepgram response
            try:
                transcript = response_data["results"]["channels"][0]["alternatives"][
                    0
                ].get("transcript", "")
            except (KeyError, IndexError) as e:
                log.error(f"Malformed response from Deepgram: {str(e)}")
                raise Exception(
                    "Failed to parse Deepgram response - unexpected response format"
                )
            data = {"text": transcript.strip()}

            # Save transcript
            transcript_file = f"{file_dir}/{id}.json"
            with open(transcript_file, "w") as f:
                json.dump(data, f)

            return data

        except Exception as e:
            log.exception(e)
            detail = None
            if r is not None:
                try:
                    res = r.json()
                    if "error" in res:
                        detail = f"External: {res['error'].get('message', '')}"
                except Exception:
                    detail = f"External: {e}"
            raise Exception(_read_audio_requests_error_detail(r, e))

    elif request.app.state.config.STT_ENGINE == "azure":
        # Check file exists and size
        if not os.path.exists(file_path):
            raise HTTPException(status_code=400, detail="Audio file not found")

        # Check file size (Azure has a larger limit of 200MB)
        file_size = os.path.getsize(file_path)
        if file_size > AZURE_MAX_FILE_SIZE:
            raise HTTPException(
                status_code=400,
                detail=f"File size exceeds Azure's limit of {AZURE_MAX_FILE_SIZE_MB}MB",
            )

        api_key = request.app.state.config.AUDIO_STT_AZURE_API_KEY
        region = request.app.state.config.AUDIO_STT_AZURE_REGION
        locales = request.app.state.config.AUDIO_STT_AZURE_LOCALES

        # IF NO LOCALES, USE DEFAULTS
        if len(locales) < 2:
            locales = [
                "en-US",
                "es-ES",
                "es-MX",
                "fr-FR",
                "hi-IN",
                "it-IT",
                "de-DE",
                "en-GB",
                "en-IN",
                "ja-JP",
                "ko-KR",
                "pt-BR",
                "zh-CN",
            ]
            locales = ",".join(locales)

        if not api_key or not region:
            raise HTTPException(
                status_code=400,
                detail="Azure API key and region are required for Azure STT",
            )

        r = None
        try:
            # Prepare the request
            data = {
                "definition": json.dumps(
                    {
                        "locales": locales.split(","),
                        "diarization": {"maxSpeakers": 3, "enabled": True},
                    }
                    if locales
                    else {}
                )
            }
            url = f"https://{region}.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2024-11-15"

            # Use context manager to ensure file is properly closed
            with open(file_path, "rb") as audio_file:
                r = requests.post(
                    url=url,
                    files={"audio": audio_file},
                    data=data,
                    headers={
                        "Ocp-Apim-Subscription-Key": api_key,
                    },
                    verify=REQUESTS_VERIFY,
                    timeout=(10, 600),
                )

            r.raise_for_status()
            response = r.json()

            # Extract transcript from response
            if not response.get("combinedPhrases"):
                raise ValueError("No transcription found in response")

            # Get the full transcript from combinedPhrases
            transcript = response["combinedPhrases"][0].get("text", "").strip()
            if not transcript:
                raise ValueError("Empty transcript in response")

            data = {"text": transcript}

            # Save transcript to json file (consistent with other providers)
            transcript_file = f"{file_dir}/{id}.json"
            with open(transcript_file, "w") as f:
                json.dump(data, f)

            log.debug(data)
            return data

        except (KeyError, IndexError, ValueError) as e:
            log.exception("Error parsing Azure response")
            raise HTTPException(
                status_code=500,
                detail=f"Failed to parse Azure response: {str(e)}",
            )
        except requests.exceptions.RequestException as e:
            log.exception(e)
            detail = None

            try:
                if r is not None and r.status_code != 200:
                    res = r.json()
                    if "error" in res:
                        detail = f"External: {res['error'].get('message', '')}"
            except Exception:
                detail = f"External: {e}"

            raise HTTPException(
                status_code=getattr(r, "status_code", 500) if r else 500,
                detail=_read_audio_requests_error_detail(r, e),
            )


def compress_audio(file_path):
    if os.path.getsize(file_path) > MAX_FILE_SIZE:
        _check_ffmpeg()
        file_dir = os.path.dirname(file_path)
        audio = AudioSegment.from_file(file_path)
        audio = audio.set_frame_rate(16000).set_channels(1)  # Compress audio
        compressed_path = f"{file_dir}/{id}_compressed.opus"
        audio.export(compressed_path, format="opus", bitrate="32k")
        log.debug(f"Compressed audio to {compressed_path}")

        if (
            os.path.getsize(compressed_path) > MAX_FILE_SIZE
        ):  # Still larger than MAX_FILE_SIZE after compression
            raise Exception(ERROR_MESSAGES.FILE_TOO_LARGE(size=f"{MAX_FILE_SIZE_MB}MB"))
        return compressed_path
    else:
        return file_path


def transcribe_hermes_stream(request, user, stream):
    data = stream.read(hermes_voice.MAX_AUDIO_BYTES + 1)
    try:
        return anyio.from_thread.run(hermes_voice.transcribe, request, user, data)
    except hermes_voice.HermesVoiceError as exc:
        raise HTTPException(exc.status_code, exc.detail) from None


@router.post("/transcriptions")
def transcription(
    request: Request,
    file: UploadFile = File(...),
    language: str = Form(""),
    user=Depends(get_verified_user),
):
    _require_voice_permission(request, user, "chat.stt")
    mime = (file.content_type or "").split(";", 1)[0].strip().lower()
    if use_hermes_voice(request):
        if mime and not (mime.startswith("audio/") or mime in {"video/webm", "video/mp4", "application/octet-stream"}):
            raise HTTPException(400, "不支持这种录音格式")
        return transcribe_hermes_stream(request, user, file.file)
    log.info(f"file.content_type: {file.content_type}")

    supported_filetypes = ("audio/mpeg", "audio/wav", "audio/ogg", "audio/x-m4a")

    if not mime.startswith(supported_filetypes):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ERROR_MESSAGES.FILE_NOT_SUPPORTED,
        )

    try:
        ext = file.filename.split(".")[-1]
        id = uuid.uuid4()

        filename = f"{id}.{ext}"
        contents = file.file.read()

        file_dir = f"{CACHE_DIR}/audio/transcriptions"
        os.makedirs(file_dir, exist_ok=True)
        file_path = f"{file_dir}/{filename}"

        with open(file_path, "wb") as f:
            f.write(contents)

        try:
            try:
                file_path = compress_audio(file_path)
            except Exception as e:
                log.exception(e)

                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=ERROR_MESSAGES.DEFAULT(e),
                )

            data = transcribe(request, file_path, language=language)
            file_path = file_path.split("/")[-1]
            return {**data, "filename": file_path}
        except Exception as e:
            log.exception(e)

            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=ERROR_MESSAGES.DEFAULT(e),
            )

    except Exception as e:
        log.exception(e)

        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ERROR_MESSAGES.DEFAULT(e),
        )


def get_available_models(request: Request) -> list[dict]:
    available_models = []
    if request.app.state.config.TTS_ENGINE == "openai":
        # Use custom endpoint if not using the official OpenAI API URL
        if not request.app.state.config.TTS_OPENAI_API_BASE_URL.startswith(
            "https://api.openai.com"
        ):
            try:
                response = requests.get(
                    f"{request.app.state.config.TTS_OPENAI_API_BASE_URL}/audio/models",
                    verify=REQUESTS_VERIFY,
                    timeout=(10, 600),
                )
                response.raise_for_status()
                data = response.json()
                available_models = data.get("models", [])
            except Exception as e:
                log.error(f"Error fetching models from custom endpoint: {str(e)}")
                available_models = [{"id": "tts-1"}, {"id": "tts-1-hd"}]
        else:
            available_models = [{"id": "tts-1"}, {"id": "tts-1-hd"}]
    elif request.app.state.config.TTS_ENGINE == "elevenlabs":
        try:
            response = requests.get(
                "https://api.elevenlabs.io/v1/models",
                headers={
                    "xi-api-key": request.app.state.config.TTS_API_KEY,
                    "Content-Type": "application/json",
                },
                timeout=5,
                verify=REQUESTS_VERIFY,
            )
            response.raise_for_status()
            models = response.json()

            available_models = [
                {"name": model["name"], "id": model["model_id"]} for model in models
            ]
        except requests.RequestException as e:
            log.error(f"Error fetching voices: {str(e)}")
    elif request.app.state.config.TTS_ENGINE == "mimo":
        available_models = MIMO_TTS_MODELS
    return available_models


@router.get("/models")
async def get_models(request: Request, user=Depends(get_verified_user)):
    return {"models": get_available_models(request)}


def get_available_voices(request) -> dict:
    """Returns {voice_id: voice_name} dict"""
    available_voices = {}
    if request.app.state.config.TTS_ENGINE == "openai":
        # Use custom endpoint if not using the official OpenAI API URL
        if not request.app.state.config.TTS_OPENAI_API_BASE_URL.startswith(
            "https://api.openai.com"
        ):
            try:
                response = requests.get(
                    f"{request.app.state.config.TTS_OPENAI_API_BASE_URL}/audio/voices",
                    verify=REQUESTS_VERIFY,
                    timeout=(10, 600),
                )
                response.raise_for_status()
                data = response.json()
                voices_list = data.get("voices", [])
                available_voices = {voice["id"]: voice["name"] for voice in voices_list}
            except Exception as e:
                log.error(f"Error fetching voices from custom endpoint: {str(e)}")
                available_voices = {
                    "alloy": "alloy",
                    "echo": "echo",
                    "fable": "fable",
                    "onyx": "onyx",
                    "nova": "nova",
                    "shimmer": "shimmer",
                }
        else:
            available_voices = {
                "alloy": "alloy",
                "echo": "echo",
                "fable": "fable",
                "onyx": "onyx",
                "nova": "nova",
                "shimmer": "shimmer",
            }
    elif request.app.state.config.TTS_ENGINE == "elevenlabs":
        try:
            available_voices = get_elevenlabs_voices(
                api_key=request.app.state.config.TTS_API_KEY
            )
        except Exception:
            # Avoided @lru_cache with exception
            pass
    elif request.app.state.config.TTS_ENGINE == "azure":
        try:
            region = request.app.state.config.TTS_AZURE_SPEECH_REGION
            url = f"https://{region}.tts.speech.microsoft.com/cognitiveservices/voices/list"
            headers = {
                "Ocp-Apim-Subscription-Key": request.app.state.config.TTS_API_KEY
            }

            response = requests.get(
                url,
                headers=headers,
                verify=REQUESTS_VERIFY,
                timeout=(10, 600),
            )
            response.raise_for_status()
            voices = response.json()

            for voice in voices:
                available_voices[voice["ShortName"]] = (
                    f"{voice['DisplayName']} ({voice['ShortName']})"
                )
        except requests.RequestException as e:
            log.error(f"Error fetching voices: {str(e)}")
    elif request.app.state.config.TTS_ENGINE == "mimo":
        available_voices = MIMO_TTS_VOICES

    return available_voices


@lru_cache
def get_elevenlabs_voices(api_key: str) -> dict:
    """
    Note, set the following in your .env file to use Elevenlabs:
    AUDIO_TTS_ENGINE=elevenlabs
    AUDIO_TTS_API_KEY=sk_...  # Your Elevenlabs API key
    AUDIO_TTS_VOICE=EXAVITQu4vr4xnSDxMaL  # From https://api.elevenlabs.io/v1/voices
    AUDIO_TTS_MODEL=eleven_multilingual_v2
    """

    try:
        # TODO: Add retries
        response = requests.get(
            "https://api.elevenlabs.io/v1/voices",
            headers={
                "xi-api-key": api_key,
                "Content-Type": "application/json",
            },
            verify=REQUESTS_VERIFY,
            timeout=(10, 600),
        )
        response.raise_for_status()
        voices_data = response.json()

        voices = {}
        for voice in voices_data.get("voices", []):
            voices[voice["voice_id"]] = voice["name"]
    except requests.RequestException as e:
        # Avoid @lru_cache with exception
        log.error(f"Error fetching voices: {str(e)}")
        raise RuntimeError(f"Error fetching voices: {str(e)}")

    return voices


@router.get("/voices")
async def get_voices(request: Request, user=Depends(get_verified_user)):
    return {
        "voices": [
            {"id": k, "name": v} for k, v in get_available_voices(request).items()
        ]
    }
