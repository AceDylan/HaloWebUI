import importlib.util
import json
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace

import pytest


_PLUGIN_PATH = (
    Path(__file__).resolve().parents[4]
    / "integrations"
    / "hermes-plugin"
    / "halowebui-reasoning-sync"
    / "__init__.py"
)
_SPEC = importlib.util.spec_from_file_location(
    "halowebui_reasoning_sync_plugin", _PLUGIN_PATH
)
assert _SPEC is not None and _SPEC.loader is not None
plugin = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(plugin)


class _Response:
    status = 200

    def __init__(self, payload):
        self._body = json.dumps(payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return False

    def read(self, _limit):
        return self._body


def test_codex_responses_replaces_nested_effort_without_changing_messages(monkeypatch):
    monkeypatch.setattr(
        plugin,
        "urlopen",
        lambda url, timeout: _Response({"reasoning_effort": "xhigh"}),
    )
    messages = [{"role": "user", "content": "Keep this exact text"}]
    request = {
        "input": messages,
        "reasoning": {"effort": "low", "summary": "auto"},
    }

    result = plugin.sync_reasoning_effort(request=request, api_mode="codex_responses")

    assert result["request"]["reasoning"] == {
        "effort": "xhigh",
        "summary": "auto",
    }
    assert result["request"]["input"] is messages
    assert request["reasoning"]["effort"] == "low"
    assert messages == [{"role": "user", "content": "Keep this exact text"}]


def test_chat_completions_replaces_top_level_reasoning_effort(monkeypatch):
    monkeypatch.setattr(
        plugin,
        "urlopen",
        lambda url, timeout: _Response({"reasoning_effort": "medium"}),
    )
    messages = [{"role": "system", "content": "Keep this too"}]
    request = {"messages": messages, "reasoning_effort": "high"}

    result = plugin.sync_reasoning_effort(request=request, api_mode="chat_completions")

    assert result["request"]["reasoning_effort"] == "medium"
    assert result["request"]["messages"] is messages
    assert request["reasoning_effort"] == "high"


@pytest.mark.parametrize("api_mode", ["anthropic_messages", "bedrock_converse"])
def test_unsupported_api_modes_do_not_mutate_or_fetch(monkeypatch, api_mode):
    endpoint_calls = []

    def unexpected_urlopen(url, timeout):
        endpoint_calls.append((url, timeout))
        return _Response({"reasoning_effort": "max"})

    monkeypatch.setattr(plugin, "urlopen", unexpected_urlopen)
    request = {
        "messages": [{"role": "user", "content": "Keep provider payload exact"}],
        "reasoning_effort": "provider-owned",
    }
    original_request = deepcopy(request)

    result = plugin.sync_reasoning_effort(request=request, api_mode=api_mode)

    assert result is None
    assert request == original_request
    assert endpoint_calls == []


@pytest.mark.parametrize(
    "base_url",
    [
        "https://relay.example:23001/v1beta",
        "https://relay.example:23001/v1beta/models",
        "https://generativelanguage.googleapis.com/v1beta",
    ],
)
def test_native_gemini_endpoints_are_left_to_the_run_guard(monkeypatch, base_url):
    # llm_request results replace each other, so a request returned here could
    # undo halowebui-run-guard's rewrite; the native client ignores the field.
    endpoint_calls = []
    monkeypatch.setattr(
        plugin,
        "urlopen",
        lambda url, timeout: (
            endpoint_calls.append(url) or _Response({"reasoning_effort": "max"})
        ),
    )

    result = plugin.sync_reasoning_effort(
        request={"messages": []}, api_mode="chat_completions", base_url=base_url
    )

    assert result is None
    assert endpoint_calls == []


def test_openai_compatible_gemini_path_is_still_synced(monkeypatch):
    monkeypatch.setattr(
        plugin, "urlopen", lambda url, timeout: _Response({"reasoning_effort": "low"})
    )

    result = plugin.sync_reasoning_effort(
        request={"messages": []},
        api_mode="chat_completions",
        base_url="https://generativelanguage.googleapis.com/v1beta/openai",
    )

    assert result["request"]["reasoning_effort"] == "low"


def test_every_llm_request_fetches_current_value(monkeypatch):
    responses = iter(
        [
            _Response({"reasoning_effort": "low"}),
            _Response({"reasoning_effort": "max"}),
        ]
    )
    calls = []

    def fake_urlopen(url, timeout):
        calls.append((url, timeout))
        return next(responses)

    monkeypatch.setattr(plugin, "urlopen", fake_urlopen)

    first = plugin.sync_reasoning_effort(request={}, api_mode="chat_completions")
    second = plugin.sync_reasoning_effort(request={}, api_mode="chat_completions")

    assert first["request"]["reasoning_effort"] == "low"
    assert second["request"]["reasoning_effort"] == "max"
    assert calls == [
        (plugin.DEFAULT_SYNC_URL, plugin.REQUEST_TIMEOUT_SECONDS),
        (plugin.DEFAULT_SYNC_URL, plugin.REQUEST_TIMEOUT_SECONDS),
    ]


def test_invalid_value_and_connection_failure_fail_open(monkeypatch):
    monkeypatch.setattr(
        plugin,
        "urlopen",
        lambda url, timeout: _Response({"reasoning_effort": "ultra"}),
    )
    assert plugin.sync_reasoning_effort(request={}, api_mode="chat_completions") is None

    def unavailable(url, timeout):
        raise OSError("endpoint unavailable")

    monkeypatch.setattr(plugin, "urlopen", unavailable)
    assert plugin.sync_reasoning_effort(request={}, api_mode="chat_completions") is None


def test_registers_llm_request_middleware():
    registrations = []
    context = SimpleNamespace(
        register_middleware=lambda kind, callback: registrations.append(
            (kind, callback)
        )
    )

    plugin.register(context)

    assert registrations == [("llm_request", plugin.sync_reasoning_effort)]


def test_a_changed_effort_is_logged_an_unchanged_one_quietly(monkeypatch, caplog):
    caplog.set_level("DEBUG", logger=plugin.logger.name)
    monkeypatch.setattr(
        plugin, "urlopen", lambda url, timeout: _Response({"reasoning_effort": "medium"})
    )
    plugin.sync_reasoning_effort(
        request={"model": "gpt-chat", "reasoning_effort": "high"}, api_mode="chat_completions"
    )
    assert caplog.records[-1].levelname == "INFO"
    assert "reasoning effort high -> medium (chat_completions, model gpt-chat)" in (
        caplog.records[-1].getMessage()
    )
    plugin.sync_reasoning_effort(
        request={"reasoning": {"effort": "medium"}}, api_mode="codex_responses"
    )
    assert caplog.records[-1].levelname == "DEBUG"


def test_an_unreachable_halowebui_is_logged_once_per_window(monkeypatch, caplog):
    caplog.set_level("DEBUG", logger=plugin.logger.name)
    monkeypatch.setattr(plugin, "_last_failure_log", 0.0)

    def unavailable(url, timeout):
        raise OSError("down")

    monkeypatch.setattr(plugin, "urlopen", unavailable)
    for _ in range(3):
        assert plugin.sync_reasoning_effort(request={}, api_mode="chat_completions") is None
    warnings = [r for r in caplog.records if r.levelname == "WARNING"]
    assert len(warnings) == 1
    assert "OSError" in warnings[0].getMessage()


def test_official_codex_clamps_unsupported_efforts(monkeypatch):
    monkeypatch.setattr(
        plugin, "urlopen", lambda url, timeout: _Response({"reasoning_effort": "none"})
    )
    astra = plugin.sync_reasoning_effort(
        request={"model": "gpt-6-astra", "reasoning": {"effort": "high"}},
        api_mode="codex_responses",
        base_url="https://chatgpt.com/backend-api/codex",
    )
    assert astra["request"]["reasoning"]["effort"] == "low"

    monkeypatch.setattr(
        plugin, "urlopen", lambda url, timeout: _Response({"reasoning_effort": "max"})
    )
    legacy = plugin.sync_reasoning_effort(
        request={"model": "gpt-6.2-sol", "reasoning": {"effort": "medium"}},
        api_mode="codex_responses",
        base_url="https://chatgpt.com/backend-api/codex",
    )
    assert legacy["request"]["reasoning"]["effort"] == "xhigh"

    # Relay / custom codex_responses endpoints keep the requested effort verbatim.
    relay = plugin.sync_reasoning_effort(
        request={"model": "gpt-chat", "reasoning": {"effort": "medium"}},
        api_mode="codex_responses",
        base_url="http://172.17.0.1:8081/v1",
    )
    assert relay["request"]["reasoning"]["effort"] == "max"


def test_the_session_id_travels_so_a_web_chat_gets_its_own_level(monkeypatch):
    urls = []

    def fake_urlopen(url, timeout):
        urls.append(url)
        return _Response({"reasoning_effort": "low"})

    monkeypatch.setattr(plugin, "urlopen", fake_urlopen)
    monkeypatch.delenv("HALOWEBUI_REASONING_SYNC_URL", raising=False)

    result = plugin.sync_reasoning_effort(
        request={"messages": [], "reasoning_effort": "high"},
        api_mode="chat_completions",
        session_id="0b6c 1/&x",
    )
    plugin.sync_reasoning_effort(
        request={"messages": []}, api_mode="chat_completions", session_id=""
    )
    plugin.sync_reasoning_effort(
        request={"messages": []}, api_mode="chat_completions", session_id="x" * 500
    )

    assert result["request"]["reasoning_effort"] == "low"
    assert urls == [
        plugin.DEFAULT_SYNC_URL + "?session_id=0b6c+1%2F%26x",
        plugin.DEFAULT_SYNC_URL,
        plugin.DEFAULT_SYNC_URL,
    ]


def test_a_configured_url_with_a_query_gets_the_session_id_appended(monkeypatch):
    urls = []
    monkeypatch.setattr(
        plugin, "urlopen", lambda url, timeout: urls.append(url) or _Response({"reasoning_effort": "low"})
    )
    monkeypatch.setenv("HALOWEBUI_REASONING_SYNC_URL", "http://127.0.0.1:3000/effort?v=1")

    plugin.sync_reasoning_effort(
        request={"messages": []}, api_mode="chat_completions", session_id="chat-1"
    )

    assert urls == ["http://127.0.0.1:3000/effort?v=1&session_id=chat-1"]
