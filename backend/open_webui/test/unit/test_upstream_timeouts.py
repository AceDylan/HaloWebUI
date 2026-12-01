"""Requests to model providers always time out on a dead connection or a silent
provider, without capping how long a real answer may take."""

import ast
from pathlib import Path

import pytest

from open_webui.utils import upstream_timeouts

BACKEND = Path(upstream_timeouts.__file__).resolve().parents[1]


def test_unset_timeout_limits_connect_and_silence_not_the_answer(monkeypatch):
    monkeypatch.setattr(upstream_timeouts, "AIOHTTP_CLIENT_TIMEOUT", None)

    stream = upstream_timeouts.chat_client_timeout(True)
    assert stream.total is None
    assert stream.connect == 30 and stream.sock_connect == 30
    assert stream.sock_read == 300

    whole = upstream_timeouts.chat_client_timeout(False)
    assert whole.total is None and whole.sock_read == 900

    image = upstream_timeouts.image_httpx_timeout()
    assert image.connect == 30 and image.read == 600 and image.write == 600


def test_an_explicit_timeout_keeps_its_old_meaning(monkeypatch):
    monkeypatch.setattr(upstream_timeouts, "AIOHTTP_CLIENT_TIMEOUT", 120)

    timeout = upstream_timeouts.chat_client_timeout(True)
    assert timeout.total == 120 and timeout.sock_read is None
    image = upstream_timeouts.image_httpx_timeout()
    assert image.read == 120 and image.connect == 120


def test_no_provider_request_is_sent_without_a_timeout():
    # aiohttp: the provider routes take their timeout from upstream_timeouts ...
    for name in ("openai.py", "anthropic.py", "gemini.py", "ollama.py", "audio.py"):
        source = (BACKEND / "routers" / name).read_text(encoding="utf-8")
        assert "ClientTimeout(total=AIOHTTP_CLIENT_TIMEOUT)" not in source, name
    images = (BACKEND / "routers" / "images.py").read_text(encoding="utf-8")
    assert "None if AIOHTTP_CLIENT_TIMEOUT is None" not in images

    # ... and no requests.<verb>() call anywhere goes out without one.
    missing = []
    for path in BACKEND.rglob("*.py"):
        if "test" in path.relative_to(BACKEND).parts[:1] or "/test/" in str(path):
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id == "requests"
                and node.func.attr in {"get", "post", "put", "delete", "patch", "head", "request"}
            ):
                keywords = {keyword.arg for keyword in node.keywords}
                if "timeout" not in keywords and None not in keywords:
                    missing.append(f"{path.relative_to(BACKEND)}:{node.lineno}")
    assert missing == []
