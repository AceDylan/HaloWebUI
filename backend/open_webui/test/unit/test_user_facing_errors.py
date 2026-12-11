"""Errors shown on 精答 / 讨论 pages read as plain Chinese first, with the upstream text kept."""

import asyncio

from open_webui.utils.discussion_room import _user_error


class Upstream(Exception):
    pass


def test_quota_error_says_what_to_do_and_keeps_the_upstream_text():
    text = _user_error(Upstream("Error code: 429 - insufficient_quota: You exceeded your current quota"))
    assert text.startswith("模型额度用完了")
    assert "insufficient_quota" in text


def test_known_kinds_get_a_chinese_line():
    assert _user_error(Upstream("Incorrect API key provided")).startswith("模型的密钥无效")
    assert _user_error(Upstream("This model's maximum context length is 8192 tokens")).startswith("内容太长")
    assert _user_error(Upstream("Rate limit reached for requests")).startswith("请求太频繁")
    assert _user_error(Upstream("Service Unavailable (503)")).startswith("模型服务暂时繁忙")
    assert _user_error(Upstream("Cannot connect to host api.example.com")).startswith("连不上模型服务")
    assert _user_error(asyncio.TimeoutError()) == "等模型回复超时了，稍后重试"


def test_unknown_errors_pass_through_and_respect_the_limit():
    assert _user_error(Upstream("c refused")) == "c refused"
    assert len(_user_error(Upstream("insufficient_quota " + "x" * 400), 60)) <= 60
