import pathlib
import sys


# Ensure `open_webui` is importable when running tests from repo root.
_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import anthropic
from open_webui.utils.payload import normalize_openai_compatible_reasoning_controls


def _profile(model_id: str) -> dict:
    return anthropic._build_anthropic_model_profile(model_id)


def test_resolve_thinking_payload_requires_explicit_opt_in():
    thinking, output_config, budget, enabled = anthropic._resolve_thinking_payload(
        {}, model_profile=_profile("claude-sonnet-4-6")
    )
    assert thinking is None
    assert output_config is None
    assert budget is None
    assert enabled is False

    thinking, output_config, budget, enabled = anthropic._resolve_thinking_payload(
        {"thinking": {"type": "enabled"}}, model_profile=_profile("claude-sonnet-4-6")
    )
    assert thinking == {"type": "adaptive"}
    assert output_config == {"effort": "medium"}
    assert budget is None
    assert enabled is True


def test_mimo_off_is_normalized_before_anthropic_conversion():
    payload = normalize_openai_compatible_reasoning_controls(
        {
            "model": "mimo-v2.5-pro",
            "messages": [],
            "reasoning_effort": "none",
        },
        model_id="mimo-v2.5-pro",
    )

    assert payload["thinking"] == {"type": "disabled"}
    assert "reasoning_effort" not in payload

    thinking, output_config, budget, enabled = anthropic._resolve_thinking_payload(
        payload, model_profile=_profile("mimo-v2.5-pro")
    )
    assert thinking == {"type": "disabled"}
    assert output_config is None
    assert budget is None
    assert enabled is False


def test_mimo_default_removes_reasoning_controls_for_anthropic_conversion():
    payload = normalize_openai_compatible_reasoning_controls(
        {
            "model": "mimo-v2.5-pro",
            "messages": [],
            "reasoning_effort": "default",
        },
        model_id="mimo-v2.5-pro",
    )

    assert "thinking" not in payload
    assert "reasoning_effort" not in payload

    thinking, output_config, budget, enabled = anthropic._resolve_thinking_payload(
        payload, model_profile=_profile("mimo-v2.5-pro")
    )
    assert thinking is None
    assert output_config is None
    assert budget is None
    assert enabled is False


def test_resolve_thinking_payload_uses_effort_for_46_models():
    thinking, output_config, budget, enabled = anthropic._resolve_thinking_payload(
        {"reasoning_effort": "high"}, model_profile=_profile("claude-sonnet-4-6")
    )
    assert thinking == {"type": "adaptive"}
    assert output_config == {"effort": "high"}
    assert budget is None
    assert enabled is True


def test_resolve_thinking_payload_converts_explicit_enabled_for_effort_models():
    thinking, output_config, budget, enabled = anthropic._resolve_thinking_payload(
        {
            "thinking": {"type": "enabled", "budget_tokens": 16384},
            "reasoning_effort": "high",
        },
        model_profile=_profile("claude-sonnet-4-6"),
    )

    assert thinking == {"type": "adaptive"}
    assert output_config == {"effort": "high"}
    assert budget is None
    assert enabled is True


def test_resolve_thinking_payload_uses_budget_for_legacy_models():
    thinking, output_config, budget, enabled = anthropic._resolve_thinking_payload(
        {"reasoning_effort": "minimal"}, model_profile=_profile("claude-3-7-sonnet")
    )
    assert thinking == {"type": "enabled", "budget_tokens": 1024}
    assert output_config is None
    assert budget == 1024
    assert enabled is True


def test_apply_haloclaw_default_reasoning_effort_when_missing(monkeypatch):
    from open_webui.haloclaw.config import (
        HALOCLAW_DEFAULT_MAX_THINKING_TOKENS,
        HALOCLAW_DEFAULT_REASONING_EFFORT,
    )

    monkeypatch.setattr(HALOCLAW_DEFAULT_MAX_THINKING_TOKENS, "value", None)
    monkeypatch.setattr(HALOCLAW_DEFAULT_REASONING_EFFORT, "value", "xhigh")
    payload = anthropic._apply_haloclaw_default_thinking(
        {"model": "claude-opus-4-8", "messages": []},
        model_id="claude-opus-4-8",
        owned_by="anthropic",
    )

    assert payload["reasoning_effort"] == "xhigh"


def test_apply_haloclaw_default_thinking_preserves_explicit_controls(monkeypatch):
    from open_webui.haloclaw.config import HALOCLAW_DEFAULT_REASONING_EFFORT

    monkeypatch.setattr(HALOCLAW_DEFAULT_REASONING_EFFORT, "value", "xhigh")
    payload = {"model": "claude-opus-4-8", "reasoning_effort": "low"}
    assert (
        anthropic._apply_haloclaw_default_thinking(
            payload,
            model_id="claude-opus-4-8",
            owned_by="anthropic",
        )["reasoning_effort"]
        == "low"
    )

    payload = {"model": "claude-opus-4-8", "thinking": {"type": "enabled"}}
    assert anthropic._apply_haloclaw_default_thinking(
        payload,
        model_id="claude-opus-4-8",
        owned_by="anthropic",
    ) == payload


def test_is_anyrouter_url():
    assert anthropic._is_anyrouter_url("https://anyrouter.top/v1") is True
    assert anthropic._is_anyrouter_url("https://api.anthropic.com/v1") is False


def test_needs_cc_format_for_anyrouter_premium_models():
    assert anthropic._needs_cc_format("claude-opus-4-6", "https://anyrouter.top/v1") is True
    assert anthropic._needs_cc_format("claude-sonnet-4-6", "https://anyrouter.top/v1") is True
    assert anthropic._needs_cc_format("claude-haiku-4-5", "https://anyrouter.top/v1") is False
    assert anthropic._needs_cc_format("claude-opus-4-6", "https://api.anthropic.com/v1") is False


def test_needs_cc_format_for_generic_proxy_premium_models():
    assert anthropic._needs_cc_format("claude-opus-4-8", "https://relay.example.com/v1") is True
    assert anthropic._needs_cc_format("claude-sonnet-4-6", "https://relay.example.com/v1") is True
    assert anthropic._needs_cc_format("claude-haiku-4-5", "https://relay.example.com/v1") is False
    assert anthropic._needs_cc_format("claude-opus-4-8", "https://api.anthropic.com/v1") is False


def test_needs_cc_format_for_claude_chat_proxy_alias():
    assert anthropic._needs_cc_format("claude-chat", "https://relay.example.com/v1") is True
    assert anthropic._needs_cc_format("claude-chat", "https://api.anthropic.com/v1") is False


def test_claude_chat_alias_enables_1m_context_beta():
    betas = anthropic._context_window_betas_for_model("claude-chat")
    headers = anthropic._build_anthropic_headers(
        "test-key",
        {"anthropic_beta": "files-api-2025-04-14"},
        extra_beta=betas,
    )

    assert headers["anthropic-beta"].split(",") == [
        "files-api-2025-04-14",
        "context-1m-2025-08-07",
    ]
    assert anthropic._context_window_betas_for_model("claude-opus-4-6") == []


def test_resolve_proxy_model_alias_keeps_anyrouter_opus_short_alias():
    assert (
        anthropic._resolve_proxy_model_alias(
            "claude-opus-4-6", "https://anyrouter.top/v1"
        )
        == "claude-opus-4-6"
    )


def test_resolve_proxy_model_alias_keeps_other_proxies_unchanged():
    assert (
        anthropic._resolve_proxy_model_alias(
            "claude-opus-4-6", "https://proxy.example.com/v1"
        )
        == "claude-opus-4-6"
    )


def test_apply_cc_format_preserves_display_mode():
    headers = {}
    payload = {
        "model": "claude-opus-4-6",
        "messages": [{"role": "user", "content": [{"type": "text", "text": "hello"}]}],
        "thinking": {"type": "enabled", "display": "summarized", "budget_tokens": 2048},
        "metadata": {"user_id": "tester"},
    }

    url = anthropic._apply_cc_format(headers, payload, "https://anyrouter.top/v1/messages")

    assert payload["thinking"] == {"type": "adaptive", "display": "summarized"}
    assert payload["max_tokens"] == 32000
    assert url.endswith("?beta=true")
    assert headers["x-app"] == "cli"
    assert headers["User-Agent"].startswith("claude-cli/")


def test_apply_cc_format_sets_claude_code_session_header():
    """anyrouter answers 429 "Service Unavailable" for premium models unless the
    request carries a non-empty X-Claude-Code-Session-Id (verified 2026-10-29
    against the live upstream through the host's model gateway)."""

    def run():
        headers = {}
        payload = {
            "model": "claude-chat",
            "messages": [{"role": "user", "content": "hello"}],
            "metadata": {"user_id": "tester"},
        }
        anthropic._apply_cc_format(
            headers, payload, "https://relay.example.com/v1/messages"
        )
        return headers, payload

    headers, payload = run()

    session_id = headers["X-Claude-Code-Session-Id"]
    assert session_id
    # The CLI sends the same session id in the header and in metadata.user_id.
    assert payload["metadata"]["user_id"].endswith(f"_session_{session_id}")
    # A fresh session per request, like the CLI's own print-mode sessions.
    assert run()[0]["X-Claude-Code-Session-Id"] != session_id


def test_apply_cc_format_moves_reasoning_effort_to_output_config():
    headers = {}
    payload = {
        "model": "claude-chat",
        "messages": [{"role": "user", "content": [{"type": "text", "text": "hello"}]}],
        "thinking": {"type": "enabled", "budget_tokens": 16384},
        "reasoning_effort": "high",
        "effort": "high",
        "metadata": {"user_id": "tester"},
    }

    anthropic._apply_cc_format(headers, payload, "https://relay.example.com/v1/messages")

    assert payload["thinking"] == {"type": "adaptive"}
    assert payload["output_config"] == {"effort": "high"}
    assert "reasoning_effort" not in payload
    assert "effort" not in payload
