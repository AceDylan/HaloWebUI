import json
import os
import wave
from pathlib import Path

import pytest
import yaml
from halowebui_teams import voice
from halowebui_teams.teams import TeamError


@pytest.fixture
def home(monkeypatch, tmp_path):
    from gateway import run
    from hermes_cli import config
    from hermes_cli.env_loader import load_hermes_dotenv

    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(run, "_hermes_home", tmp_path)
    monkeypatch.setattr(
        run,
        "load_hermes_dotenv",
        lambda **kw: load_hermes_dotenv(
            hermes_home=tmp_path, load_external_secrets=False
        ),
    )
    for name in (
        "VOICE_TOOLS_OPENAI_KEY",
        "STT_OPENAI_API_KEY",
        "TTS_OPENAI_API_KEY",
        "TTS_GEMINI_API_KEY",
        "STT_GEMINI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GROQ_API_KEY",
    ):
        monkeypatch.delenv(name, raising=False)
    assert config.get_config_path().parent == tmp_path
    path = tmp_path / "config.yaml"
    path.write_text(
        yaml.safe_dump(
            {
                "unrelated": {"abc": 8},
                "stt": {"provider": "openai", "enabled": True, "other": 18},
                "tts": {
                    "provider": "mimo",
                    "gemini": {
                        "api_key": "fixture-value",
                        "base_url": "https://user:pass@test.invalid/v1?private=xx",
                    },
                    "providers": {
                        "mimo": {
                            "type": "command",
                            "command": "fixture-executable",
                            "voice": "茉莉",
                        }
                    },
                },
            },
            allow_unicode=True,
        )
    )
    (tmp_path / ".env").write_text("VOICE_TOOLS_OPENAI_KEY=fixture-shared\n")
    return tmp_path


def test_read_without_install_or_secrets(home, monkeypatch):
    from tools import lazy_deps

    monkeypatch.setattr(
        lazy_deps, "ensure", lambda *a, **kw: pytest.fail("unexpected install")
    )
    view = voice.get_config()
    body = json.dumps(view)
    for secret in (
        "fixture-value",
        "fixture-shared",
        "user:pass",
        "private=xx",
        "fixture-executable",
        '"command":',
    ):
        assert secret not in body
    assert view["tts"]["providers"]["gemini"]["api_key_source"] == "config"
    assert view["tts"]["providers"]["mimo"]["available"]
    assert (
        view["stt"]["providers"]["openai"]["api_key_source"]
        == "env:VOICE_TOOLS_OPENAI_KEY"
    )


def test_shared_config_roundtrip_and_rotation(home):
    from tools import transcription_tools as stt, tts_tool as tts
    from hermes_cli.config import load_env

    view = voice.put_config(
        {
            "revision": voice.get_config()["revision"],
            "stt": {"providers": {"openai": {"base_url": "https://speech.invalid/v1"}}},
        }
    )
    assert stt._resolve_openai_audio_client_config() == (
        "fixture-shared",
        "https://speech.invalid/v1",
    )
    view = voice.put_config(
        {
            "revision": view["revision"],
            "tts": {
                "providers": {
                    "mimo": {"voice": "白桦"},
                    "gemini": {"api_key": "fixture-new"},
                }
            },
            "stt": {"providers": {"openai": {"api_key": "fixture-stt"}}},
        }
    )
    raw = yaml.safe_load((home / "config.yaml").read_text())
    assert raw["unrelated"] == {"abc": 8} and raw["stt"]["other"] == 18
    assert (home / "config.yaml").stat().st_mode & 0o777 == 0o600
    assert raw["stt"]["openai"]["api_key"] == "${env:STT_OPENAI_API_KEY}"
    assert raw["tts"]["gemini"]["api_key"] == "${env:TTS_GEMINI_API_KEY}"
    assert load_env()["VOICE_TOOLS_OPENAI_KEY"] == "fixture-shared"
    assert tts._load_tts_config()["providers"]["mimo"]["voice"] == "白桦"
    assert "fixture-new" not in json.dumps(view) and "fixture-stt" not in str(raw)
    dotenv = home / ".env"
    dotenv.write_text(dotenv.read_text().replace("fixture-new", "fixture-rotated"))
    voice.get_config()
    assert tts._load_tts_config()["gemini"]["api_key"] == "fixture-rotated"


@pytest.mark.parametrize(
    ("patch", "status"),
    [
        ({"tts": {"providers": {"mimo": {"command": "other"}}}}, 400),
        ({"tts": {"providers": {"new": {"model": "new"}}}}, 400),
        ({"stt": {"providers": {"openai": {"base_url": "file:///test"}}}}, 400),
        ({"tts": {"providers": {"mimo": {"type": "command"}}}}, 400),
        ({"stt": {"provider": "groq"}}, 400),
        ({"stt": {"fallback_providers": ["absent"]}}, 400),
        ({"revision": "stale"}, 409),
    ],
)
def test_invalid_patch_changes_neither_file(home, patch, status):
    files = [home / "config.yaml", home / ".env"]
    before = [p.read_bytes() for p in files]
    with pytest.raises(TeamError) as exc:
        voice.put_config(patch)
    assert exc.value.status == status
    assert [p.read_bytes() for p in files] == before


def test_env_save_readback_and_rollback(home, monkeypatch):
    from hermes_cli import config

    before = (home / "config.yaml").read_bytes()
    save = config.save_env_value
    monkeypatch.setattr(
        config,
        "save_env_value",
        lambda k, v: save(k, v) if k.startswith("STT") else None,
    )
    with pytest.raises(TeamError):
        voice.put_config(
            {
                s: {"providers": {"gemini": {"api_key": "fixture-change"}}}
                for s in ("stt", "tts")
            }
        )
    assert (
        "STT_GEMINI_API_KEY" not in config.load_env()
        and "STT_GEMINI_API_KEY" not in os.environ
    )
    assert (home / "config.yaml").read_bytes() == before


@pytest.mark.parametrize(
    ("result", "expected"),
    [
        ({"success": False, "no_speech": True, "error": "empty transcript"}, ""),
        ({"success": True, "transcript": "🎼你好😊", "provider": "openai"}, "你好"),
        ({"success": False, "error": "fixture-value"}, None),
    ],
)
def test_transcription(home, monkeypatch, result, expected):
    from tools import transcription_tools

    seen = []

    def engine(path, *, source):
        seen.append(Path(path))
        assert source == "halowebui" and seen[-1].suffix == ".webm"
        return result

    monkeypatch.setattr(transcription_tools, "transcribe_audio", engine)
    if expected is None:
        with pytest.raises(TeamError) as exc:
            voice.transcribe(b"\x1aE\xdf\xa3test")
        assert exc.value.status == 502 and "fixture-value" not in str(exc.value)
    else:
        reply = voice.transcribe(b"\x1aE\xdf\xa3test")
        assert reply["text"] == expected and reply["no_speech"] == (not expected)
    assert seen and not seen[0].parent.exists()


@pytest.mark.parametrize("chunks", [1, 2])
def test_speech_conversion_cache_and_temporary_files(home, monkeypatch, chunks):
    from tools import tts_tool

    dirs = []
    fallback = [True]

    def speak(text, *, output_path):
        root = Path(output_path).parent
        dirs.append(root)
        paths = []
        for i in range(chunks):
            path = root / f"{i}.wav"
            with wave.open(str(path), "wb") as wav:
                wav.setparams((1, 2, 16000, 0, "NONE", ""))
                wav.writeframes(b"\0\0" * 1600)
            paths.append(str(path))
        return json.dumps(
            {
                "success": True,
                "file_paths": paths,
                "provider": "edge" if fallback[0] else "mimo",
                "fallback_from": "mimo" if fallback[0] else None,
            }
        )

    monkeypatch.setattr(tts_tool, "text_to_speech_tool", speak)
    content, mime, meta = voice.synthesize("同一段话")
    assert (
        voice.audio_extension(content[:12]) == "mp3"
        and mime == "audio/mpeg"
        and meta["fallback_from"]
    )
    fallback[0] = False
    assert not voice.synthesize("同一段话")[2]["cached"]
    assert voice.synthesize("同一段话")[2] == {
        "provider": "mimo",
        "cached": True,
        "fallback_from": None,
    }
    voice.put_config({"tts": {"providers": {"mimo": {"voice": "苏打"}}}})
    assert not voice.synthesize("同一段话")[2]["cached"]
    (home / ".env").write_text("TTS_GEMINI_API_KEY=fixture-different\n")
    assert not voice.synthesize("同一段话")[2]["cached"]
    assert len(dirs) == 4 and not any(d.exists() for d in dirs)
    assert voice._cache_dir().stat().st_mode & 0o777 == 0o700


def test_legacy_named_command_edits_its_existing_section(home):
    path = home / "config.yaml"
    raw = yaml.safe_load(path.read_text())
    raw["tts"]["legacy"] = raw["tts"].pop("providers")["mimo"]
    raw["tts"]["fallback_provider"] = "legacy, gemini"
    path.write_text(yaml.safe_dump(raw))
    assert voice.get_config()["tts"]["fallback_providers"] == ["legacy", "gemini"]
    voice.put_config(
        {"tts": {"provider": "legacy", "providers": {"legacy": {"voice": "新音色"}}}}
    )
    saved = yaml.safe_load(path.read_text())["tts"]
    assert saved["legacy"]["voice"] == "新音色" and "providers" not in saved


def test_disabled_stt_and_unreadable_audio(home):
    voice.put_config({"stt": {"enabled": False}})
    with pytest.raises(TeamError, match="关闭") as exc:
        voice.transcribe(b"ID3test")
    assert exc.value.status == 400


def test_single_file_keeps_original_media_type_on_encoder_failure(home, monkeypatch):
    from tools import tts_tool

    def speak(text, *, output_path):
        path = Path(output_path).with_suffix(".wav")
        path.write_bytes(b"RIFF....WAVEfixture")
        return json.dumps({"success": True, "file_path": str(path), "provider": "mimo"})

    def fail(*args, **kwargs):
        raise FileNotFoundError()

    monkeypatch.setattr(tts_tool, "text_to_speech_tool", speak)
    monkeypatch.setattr(voice.subprocess, "run", fail)
    audio, mime, _ = voice.synthesize("答")
    assert mime == "audio/wav" and audio.startswith(b"RIFF")
