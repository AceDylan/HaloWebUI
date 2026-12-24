import pathlib
import sys
from types import SimpleNamespace

import pytest


_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.utils import middleware as middleware_module  # noqa: E402
from open_webui.utils.middleware import (  # noqa: E402
    _build_auto_web_search_chat_history,
    _describe_auto_web_search_skip,
    _extract_json_object_from_text,
    _native_web_search_provider_label,
    _normalize_auto_web_search_queries,
    _quick_auto_web_search_decision,
    _resolve_web_search_strategy,
    should_retry_native_web_search_with_halo,
    WEB_SEARCH_MODE_HALO,
    WEB_SEARCH_MODE_NATIVE,
)


def test_quick_auto_web_search_respects_user_opt_out():
    decision = _quick_auto_web_search_decision(
        [{"role": "user", "content": "不要联网，直接根据你知道的解释一下"}]
    )

    assert decision["should_search"] is False
    assert decision["queries"] == []
    assert decision["reason"] == "user_disabled_web_search"


def test_quick_auto_web_search_defers_bare_urls_to_task_model():
    decision = _quick_auto_web_search_decision(
        [{"role": "user", "content": "帮我看看 https://example.com/docs 这个页面"}]
    )

    # 仅包含链接、没有明确联网意图的消息不再被启发式直接判为搜索，
    # 而是交给任务模型根据意图决定。
    assert decision is None


def test_quick_auto_web_search_still_honors_explicit_request_with_url():
    decision = _quick_auto_web_search_decision(
        [{"role": "user", "content": "帮我查一下 https://example.com 最新状态"}]
    )

    assert decision["should_search"] is True
    assert decision["reason"] == "user_requested_current_or_external_info"
    # the whole message makes a poor keyword: the task model writes them
    assert decision["queries"] == []


def test_quick_auto_web_search_leaves_ambiguous_prompts_to_task_model():
    decision = _quick_auto_web_search_decision(
        [{"role": "user", "content": "今天帮我写一段产品说明"}]
    )

    assert decision is None


def test_quick_auto_web_search_does_not_treat_feature_discussion_as_search_request():
    decision = _quick_auto_web_search_decision(
        [{"role": "user", "content": "智能联网这个逻辑现在是怎么设计的"}]
    )

    assert decision is None


def test_normalize_auto_web_search_queries_deduplicates_and_limits():
    queries = _normalize_auto_web_search_queries(
        ["  GPT-5.5 news  ", "gpt-5.5 news", "", "OpenAI releases", "extra"]
    )

    assert queries == ["GPT-5.5 news", "OpenAI releases", "extra"]


def test_extract_json_object_from_text_accepts_wrapped_model_output():
    parsed = _extract_json_object_from_text(
        'Sure:\n{"should_search": true, "queries": ["latest"], "reason": "current"}'
    )

    assert parsed["should_search"] is True
    assert parsed["queries"] == ["latest"]


def test_build_auto_web_search_history_uses_recent_text_messages():
    history = _build_auto_web_search_chat_history(
        [
            {"role": "system", "content": "hidden"},
            {"role": "user", "content": "旧问题"},
            {"role": "assistant", "content": "旧回答"},
            {"role": "user", "content": [{"type": "text", "text": "最新问题"}]},
        ]
    )

    assert 'USER: """最新问题"""' in history
    assert 'ASSISTANT: """旧回答"""' in history


def test_describe_auto_web_search_skip_explains_user_opt_out():
    text = _describe_auto_web_search_skip("user_disabled_web_search")

    assert "本次判断无需联网" in text
    assert "你在消息中要求不要联网" in text


def test_describe_auto_web_search_skip_handles_unknown_reason():
    text = _describe_auto_web_search_skip("task_model_decision")

    # 未知原因不应附加误导性后缀，但仍要清楚说明本次没有联网。
    assert text == "智能联网：本次判断无需联网，已直接用模型已有知识回答。"


def test_native_web_search_provider_label_maps_known_providers():
    assert _native_web_search_provider_label("openai") == "OpenAI"
    assert _native_web_search_provider_label("google") == "Gemini"
    assert _native_web_search_provider_label("gemini") == "Gemini"
    assert _native_web_search_provider_label("") == "模型"
    assert _native_web_search_provider_label(None) == "模型"


def _fake_request(*, halo_enabled=True, native_enabled=True):
    return SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                config=SimpleNamespace(
                    ENABLE_WEB_SEARCH=halo_enabled,
                    ENABLE_NATIVE_WEB_SEARCH=native_enabled,
                )
            )
        ),
        state=SimpleNamespace(connection_user=None),
    )


def test_auto_strategy_prefers_supported_native_web_search(monkeypatch):
    monkeypatch.setattr(
        middleware_module,
        "_resolve_native_web_search_support",
        lambda *args, **kwargs: {
            "status": "supported",
            "supported": True,
            "can_attempt": True,
        },
    )

    strategy = _resolve_web_search_strategy(
        _fake_request(halo_enabled=True, native_enabled=True),
        SimpleNamespace(),
        {"owned_by": "openai", "id": "gpt-5.5"},
        "gpt-5.5",
        {"web_search": True, "web_search_mode": "auto"},
    )

    assert strategy["effective_mode"] == WEB_SEARCH_MODE_NATIVE
    assert strategy["allow_halo_retry"] is True


def test_auto_strategy_routes_hermes_to_smart_search(monkeypatch):
    monkeypatch.setattr(
        middleware_module,
        "_resolve_native_web_search_support",
        lambda *args, **kwargs: {"supported": True, "can_attempt": True},
    )
    request = _fake_request(halo_enabled=True, native_enabled=True)
    request.app.state.config.WEB_SEARCH_ENGINE = "smart_search"

    strategy = _resolve_web_search_strategy(
        request,
        SimpleNamespace(),
        {"owned_by": "openai", "id": "hermes-agent"},
        "hermes-agent",
        {"web_search": True, "web_search_mode": "auto"},
    )

    assert strategy["effective_mode"] == WEB_SEARCH_MODE_HALO
    assert strategy["allow_halo_retry"] is False


def test_auto_strategy_keeps_unverified_models_on_halo(monkeypatch):
    monkeypatch.setattr(
        middleware_module,
        "_resolve_native_web_search_support",
        lambda *args, **kwargs: {
            "status": "unknown",
            "supported": False,
            "can_attempt": True,
        },
    )

    strategy = _resolve_web_search_strategy(
        _fake_request(halo_enabled=True, native_enabled=True),
        SimpleNamespace(),
        {"owned_by": "openai", "id": "future-model"},
        "future-model",
        {"web_search": True, "web_search_mode": "auto"},
    )

    assert strategy["effective_mode"] == WEB_SEARCH_MODE_HALO
    assert strategy["allow_halo_retry"] is False


@pytest.mark.parametrize("allow_retry, expected", [(True, True), (False, False)])
def test_native_web_search_halo_retry_is_single_use(allow_retry, expected):
    assert (
        should_retry_native_web_search_with_halo(
            {"allow_native_web_search_halo_fallback": allow_retry},
            "unsupported tool_choice for web_search",
        )
        is expected
    )


def test_quick_auto_web_search_skips_small_talk_without_a_model_call():
    for text in ["你好", "你能做什么 你更擅长什么呢？", "谢谢！", "你是谁呀", "介绍一下你自己", "Hello"]:
        decision = _quick_auto_web_search_decision([{"role": "user", "content": text}])
        assert decision == {"should_search": False, "queries": [], "reason": "small_talk", "source": "heuristic"}, text
    for text in ["你好，今天武夷山天气怎么样", "你能做什么样的旅游攻略，帮我规划杭州", "谢谢，再帮我看看旭旭宝宝开播没"]:
        assert _quick_auto_web_search_decision([{"role": "user", "content": text}]) is None, text


def _decision_request():
    return SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                config=SimpleNamespace(
                    ENABLE_SEARCH_QUERY_GENERATION=True,
                    AUTO_WEB_SEARCH_DECISION_USE_MAIN_MODEL=False,
                )
            )
        ),
        state=SimpleNamespace(metadata={}),
    )


@pytest.mark.asyncio
async def test_the_chat_hears_about_a_model_decision_before_it_is_asked(monkeypatch):
    order = []

    async def fake_completion(request, form_data, user):
        order.append("model")
        return {"choices": [{"message": {"content": '{"should_search": true, "queries": ["杭州 天气"]}'}}]}

    async def deciding():
        order.append("status")

    monkeypatch.setattr(middleware_module, "generate_chat_completion", fake_completion)
    form = {"model": "m", "messages": [{"role": "user", "content": "帮我看看杭州这周末适合出去玩吗"}]}

    decision = await middleware_module._resolve_auto_web_search_decision(
        _decision_request(), form, None, "task", on_model_decision=deciding
    )

    assert order == ["status", "model"]
    assert decision["should_search"] is True


@pytest.mark.asyncio
async def test_quick_decisions_and_failing_statuses_do_not_announce_or_change_anything(monkeypatch):
    calls = []

    async def fake_completion(request, form_data, user):
        calls.append("model")
        return {"choices": [{"message": {"content": '{"should_search": false}'}}]}

    async def broken_status():
        calls.append("status")
        raise RuntimeError("socket closed")

    monkeypatch.setattr(middleware_module, "generate_chat_completion", fake_completion)

    quick = await middleware_module._resolve_auto_web_search_decision(
        _decision_request(), {"model": "m", "messages": [{"role": "user", "content": "你好"}]},
        None, "task", on_model_decision=broken_status,
    )
    assert quick["source"] == "heuristic" and calls == []

    asked = await middleware_module._resolve_auto_web_search_decision(
        _decision_request(),
        {"model": "m", "messages": [{"role": "user", "content": "帮我看看杭州这周末适合出去玩吗"}]},
        None, "task", on_model_decision=broken_status,
    )
    assert calls == ["status", "model"]
    assert asked["source"] == "task_model" and asked["reason"] != "decision_failed"
