"""Unit tests for the Douyin source across 精答, 讨论台, and chat helpers."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from open_webui.routers import discussions
from open_webui.utils import answer_desk as desk
from open_webui.utils import douyin_source as ds
from open_webui.utils.mode_chats import sources_from_docs


def test_keyword_of_strips_years_and_noise_without_corrupting_nian_words():
    assert ds.keyword_of("最近一个月抖音上关于 AI Agent 的热门视频，整理主题") == "AI Agent"
    assert "年轻人" in ds.keyword_of("2026年抖音年轻人穿搭")
    assert "2026" not in ds.keyword_of("2026年抖音年轻人穿搭")
    assert "新年" in ds.keyword_of("新年礼物推荐")


def test_sources_from_docs_keeps_short_douyin_entries_and_drops_short_web_pages():
    found = {
        "queries": ["AI Agent"],
        "docs": [
            {
                "url": "https://www.douyin.com/search/Ai%20Agent?type=user",
                "title": "抖音｜Ai Agent",
                "content": "抖音账号 ｜ 昵称：Ai Agent ｜ 粉丝：1872\n简介：链路全通\n（搜索词：AI Agent）",
            },
            {
                "url": "https://example.com/tiny",
                "title": "Tiny page",
                "content": "too short web snippet",
            },
        ],
    }
    sources = sources_from_docs(found, 8, 500, question="AI Agent 博主")
    assert [s["url"] for s in sources] == ["https://www.douyin.com/search/Ai%20Agent?type=user"]


def test_tail_and_prompt_note_cover_empty_fallback_and_unnotified_auth():
    empty_fb = {"status": "empty", "keywords": ["冷门词"], "count": 0, "fallback_web": True}
    assert "抖音这次没返回结果" in ds.tail(empty_fb)
    assert "改用联网搜索" in ds.tail(empty_fb)
    assert "抖音这次没返回结果" in ds.prompt_note(empty_fb)
    assert "切勿编造" in ds.prompt_note(empty_fb)

    no_notify = {"status": "auth_required", "keywords": ["露营"], "count": 0}
    assert "已发到" not in ds.tail(no_notify)

    tg_notify = {"status": "auth_required", "keywords": ["露营"], "count": 0, "login": {"where": "telegram"}}
    assert "Telegram" in ds.tail(tg_notify)


def test_discussion_search_falls_back_to_web_when_douyin_empty(monkeypatch):
    web_calls = []

    async def fake_generate_queries(*a, **kw):
        return {"choices": [{"message": {"content": '{"queries": ["AI Agent 选题"]}'}}]}

    async def fake_douyin_search(request, user, question, queries=None):
        return {"status": "empty", "keywords": ["AI Agent 选题"], "docs": []}

    async def fake_run_queries(request, user, queries, timeout_seconds=None):
        web_calls.append(list(queries))
        return (
            [{"url": "https://example.com/a", "title": "Web A", "content": "x" * 120}],
            [],
        )

    from open_webui.routers import tasks as tasks_router

    monkeypatch.setattr(tasks_router, "generate_queries", fake_generate_queries)
    monkeypatch.setattr(ds, "search", fake_douyin_search)
    monkeypatch.setattr(discussions, "_run_queries", fake_run_queries)

    req = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config=SimpleNamespace(ENABLE_WEB_SEARCH=True))))
    user = SimpleNamespace(id="u1", role="admin")
    found = asyncio.run(
        discussions._search(req, user, "m1", "AI Agent 选题", [], web=False, douyin="force", web_fallback=True)
    )
    assert web_calls == [["AI Agent 选题"]]
    assert len(found["docs"]) == 1
    assert found["douyin"]["status"] == "empty"
    assert found["douyin"]["fallback_web"] is True


def test_answer_desk_runs_research_for_forced_douyin_and_notes_empty_result():
    run = desk.new_run(
        question="AI Agent 选题",
        planner={"model": "m1", "name": "M1"},
        user_message_id="u1",
        message_id="m1",
        web_allowed=True,
        douyin="force",
    )
    run["plan"] = {"status": "done", "webSearch": False}
    run["research"] = {
        "status": "empty",
        "queries": [],
        "sources": [],
        "douyin": {"status": "empty", "keywords": ["AI Agent 选题"], "count": 0},
    }
    run["answer"]["content"] = "抖音这次没返回结果。"
    msgs = desk.answer_messages(run)
    assert "抖音这次没返回结果" in msgs[-1]["content"]
    assert "抖音这次没返回结果" in desk.stored_content(run)
