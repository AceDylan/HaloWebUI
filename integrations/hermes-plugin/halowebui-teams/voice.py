"""Run web voice requests in the same profile and provider chain as the Hermes gateway."""

import hashlib
import json
import os
import re
import subprocess
import tempfile
import threading
from pathlib import Path

from . import gateway_ctl
from .common import redact
from .teams import TeamError
from .voice_config import get_config, put_config, refresh_env  # noqa: F401


MAX_AUDIO_BYTES = 25 * 1024 * 1024
_CACHE_LOCK = threading.Lock()
_MEDIA = {
    "mp3": "audio/mpeg",
    "m4a": "audio/mp4",
    "ogg": "audio/ogg",
    "wav": "audio/wav",
    "flac": "audio/flac",
    "aac": "audio/aac",
    "webm": "audio/webm",
}


def audio_extension(head):
    if head.startswith(b"RIFF") and head[8:12] == b"WAVE":
        return "wav"
    for magic, ext in (
        (b"OggS", "ogg"),
        (b"ID3", "mp3"),
        (b"fLaC", "flac"),
        (b"\x1aE\xdf\xa3", "webm"),
    ):
        if head.startswith(magic):
            return ext
    if head[4:8] == b"ftyp":
        return "m4a"
    if len(head) >= 2 and head[0] == 255:
        if head[1] & 0xF6 == 0xF0:
            return "aac"
        if head[1] & 0xE0 == 0xE0 and head[1] & 6:
            return "mp3"
    raise TeamError(400, "不能识别这个音频格式")


def transcribe(data):
    from tools.transcription_tools import is_stt_enabled, transcribe_audio

    with gateway_ctl.config_lock():
        refresh_env()
        if not is_stt_enabled():
            raise TeamError(400, "Hermes 里关闭了语音识别，可在设置 → 语音与朗读里打开")
    if not data:
        raise TeamError(400, "录音为空，请再说一次")
    if len(data) > MAX_AUDIO_BYTES:
        raise TeamError(413, "音频超过 25 MB")
    ext = audio_extension(data[:12])
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / ("input." + ext)
        path.write_bytes(data)
        try:
            result = transcribe_audio(str(path), source="halowebui")
        except Exception:
            raise TeamError(
                502, redact("Hermes 语音识别失败，请检查引擎配置")
            ) from None
    no_speech = bool(result.get("no_speech"))
    if not no_speech and not result.get("success"):
        # Provider diagnostics may contain raw commands, credentials or signed URLs.
        raise TeamError(502, redact("Hermes 语音识别失败，请检查引擎配置"))
    text = (
        ""
        if no_speech
        else (result.get("transcript") or "")
        .strip()
        .strip("😊😔😡😰🤢😮🎼👏😀😭🤧😷")
        .strip()
    )
    return {
        "text": text,
        "no_speech": not text,
        "provider": result.get("provider"),
        "fallback_from": result.get("fallback_from"),
    }


def _cache_dir():
    from hermes_constants import get_hermes_dir

    directory = Path(get_hermes_dir("cache/audio", "audio_cache")) / "halo_web_tts"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.stat().st_mode & 0o777 != 0o700:
        directory.chmod(0o700)
    return directory


def _without_secrets(value):
    if isinstance(value, dict):
        return {
            k: _without_secrets(v)
            for k, v in value.items()
            if not re.search("key|token|password|secret", k, re.I)
        }
    if isinstance(value, list):
        return [_without_secrets(v) for v in value]
    return value


def _cache_key(text):
    from hermes_cli.config import get_env_path

    # Configuration file generations invalidate audio on key rotation without including
    # credential material in the digest. Keep the effective voice settings in the key too.
    stamps = []
    for path in (get_env_path(), gateway_ctl._config_path()):
        try:
            stamps.append(path.stat().st_mtime_ns)
        except FileNotFoundError:
            stamps.append(None)
    settings = _without_secrets(gateway_ctl._read_raw().get("tts") or {})
    return hashlib.sha256(
        json.dumps([settings, stamps, text], sort_keys=True).encode()
    ).hexdigest()


def _trim_cache(directory):
    entries = sorted(
        (
            (p.stat().st_mtime_ns, p.stat().st_size, p)
            for p in directory.glob("*.audio")
        ),
        reverse=True,
    )
    size = 0
    for index, (_, length, path) in enumerate(entries):
        size += length
        if index >= 32 or size > 50 * 1024 * 1024:
            path.unlink(missing_ok=True)


def _pack(paths, tmp):
    with paths[0].open("rb") as stream:
        try:
            ext = audio_extension(stream.read(12))
        except TeamError:
            ext = None  # ffmpeg also understands other Hermes command-provider formats.
    if len(paths) == 1 and ext == "mp3":
        return paths[0].read_bytes(), "audio/mpeg"
    output = tmp / "web-output.mp3"
    args = ["ffmpeg", "-nostdin", "-loglevel", "error", "-y"]
    for path in paths:
        args.extend(["-i", str(path)])
    if len(paths) > 1:
        inputs = "".join(f"[{i}:a:0]" for i in range(len(paths)))
        args.extend(
            [
                "-filter_complex",
                f"{inputs}concat=n={len(paths)}:v=0:a=1[a]",
                "-map",
                "[a]",
            ]
        )
    args.extend(["-ac", "1", "-b:a", "64k", str(output)])
    try:
        subprocess.run(
            args,
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=120,
        )
        return output.read_bytes(), "audio/mpeg"
    except (OSError, subprocess.SubprocessError):
        if len(paths) == 1 and ext in _MEDIA:
            return paths[0].read_bytes(), _MEDIA[ext]
        raise TeamError(502, "Hermes 合并语音分段失败") from None


def synthesize(text):
    from tools.tts_tool import text_to_speech_tool

    with gateway_ctl.config_lock():
        refresh_env()
        if not isinstance(text, str) or not text.strip() or len(text) > 4000:
            raise TeamError(400, "朗读正文须为 1 至 4000 个字符")
        key = _cache_key(text)
    directory = _cache_dir()
    cached = directory / (key + ".audio")
    with _CACHE_LOCK:
        if cached.is_file():
            with cached.open("rb") as stream:
                mime, provider = json.loads(stream.readline(1024))
                return (
                    stream.read(),
                    mime,
                    {"provider": provider, "fallback_from": None, "cached": True},
                )
    try:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            result = json.loads(
                text_to_speech_tool(text, output_path=str(root / "speech.mp3"))
            )
            if not result.get("success"):
                raise ValueError("provider")
            paths = [
                Path(p).resolve()
                for p in result.get("file_paths") or [result["file_path"]]
            ]
            if any(not p.is_relative_to(root) or not p.is_file() for p in paths):
                raise ValueError("output")
            audio, mime = _pack(paths, root)
    except Exception:
        raise TeamError(502, redact("Hermes 合成语音失败，请检查引擎配置")) from None
    provider = result.get("provider") or ""
    fallback = result.get("fallback_from")
    if not fallback:
        with _CACHE_LOCK:
            with tempfile.NamedTemporaryFile(dir=directory, delete=False) as stream:
                try:
                    stream.write(json.dumps([mime, provider]).encode() + b"\n")
                    stream.write(audio)
                    stream.close()
                    os.replace(stream.name, cached)
                finally:
                    Path(stream.name).unlink(missing_ok=True)
            _trim_cache(directory)
    return (
        audio,
        mime,
        {"provider": provider, "fallback_from": fallback, "cached": False},
    )
