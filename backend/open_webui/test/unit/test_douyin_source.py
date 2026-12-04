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

    err_fb = {"status": "error", "keywords": ["露营"], "count": 0, "error": "接口已下线", "fallback_web": True}
    assert "接口已下线" in ds.tail(err_fb) and "改用联网搜索" in ds.tail(err_fb)
    assert "接口已下线" in ds.prompt_note(err_fb) and "改用下方网页搜索结果" in ds.prompt_note(err_fb)

    err_plain = {"status": "error", "keywords": ["露营"], "count": 0, "error": "超时"}
    assert ds.tail(err_plain).endswith("（超时）。")


def test_discussion_search_falls_back_to_web_when_douyin_empty(monkeypatch):
    web_calls = []

    async def fake_generate_queries(*a, **kw):
        return {"choices": [{"message": {"content": '{"queries": ["AI Agent 选题"]}'}}]}

    async def fake_douyin_search(request, user, question, queries=None, *, model=None):
        assert model == "m1"  # the moderator's task model plans the Douyin words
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


def test_wants_images_keyword_cleanup_and_item_ref_extraction():
    assert ds.wants_images("咖啡探店 返回图片") is True
    assert ds.wants_images("搜一下极简壁纸") is True
    assert ds.wants_images("看看这条作品的原图") is True
    assert ds.wants_images("咖啡探店 只要文字 不要图片") is False
    assert ds.wants_images("咖啡探店 别发图") is False
    assert ds.wants_images("咖啡探店 只要文字", mode=True) is True
    assert ds.wants_images("咖啡探店 返回图片", mode=False) is False
    assert ds.wants_images("AI Agent 选题分析") is False

    assert ds.keyword_of("咖啡探店 返回图片") == "咖啡探店"
    assert "壁纸" in ds.keyword_of("极简手机壁纸 发几张图片")
    assert "头像" in ds.keyword_of("男生简约头像 返回图片")

    refs = ds.extract_item_refs(
        "看图 https://www.douyin.com/note/7714560114434442929 "
        "https://www.iesdouyin.com/share/video/7629721369059609894/?scene_from=1 "
        "https://v.douyin.com/abc123XYZ/"
    )
    assert refs == [
        "7714560114434442929",
        "7629721369059609894",
        "https://v.douyin.com/abc123XYZ/",
    ]


def test_attach_images_markdown_strip_and_host_normalization():
    import io
    from PIL import Image

    sources = [
        {"n": 1, "title": "抖音｜图文合集", "url": "https://www.iesdouyin.com/share/video/7714560114434442929/?scene_from=1", "excerpt": "ok"},
    ]
    info = {
        "status": "ok",
        "keywords": ["咖啡"],
        "count": 1,
        "images_requested": True,
        "images": [
            {
                "id": "img-1111-aaaa",
                "url": "/api/v1/files/img-1111-aaaa/content",
                "item_id": "7714560114434442929",
                "title": "图文合集",
                "author": "小美",
                "work_url": "https://www.iesdouyin.com/share/video/7714560114434442929/?did=99",
                "image_kind": "image",
                "index": 1,
                "total": 3,
            }
        ],
    }
    ds.attach_images_to_sources(sources, info)
    assert info["images"][0]["source_n"] == 1
    assert len(sources[0]["images"]) == 1

    md = ds.images_markdown(info)
    assert "![图文合集 · 小美（1/3）](/api/v1/files/img-1111-aaaa/content)" in md
    assert ds.images_markdown(info, existing=md) == ""
    assert "/api/v1/files/" not in ds.strip_local_file_images("正文\n\n" + md)
    assert "img-1111-aaaa" in ds.prompt_note(info)

    unavailable = {"status": "ok", "keywords": ["咖啡"], "count": 1, "images_requested": True, "images": []}
    assert "未能下载到可显示的图片" in ds.prompt_note(unavailable)
    assert "未能拉取到可显示的图片" in ds.tail(unavailable)

    assert ds._allowed_image_host("p26-sign.douyinpic.com") is True
    assert ds._allowed_image_host("douyinpic.com.evil.com") is False
    assert ds._allowed_image_host("localhost") is False

    buf = io.BytesIO()
    Image.new("RGB", (4, 4), (10, 200, 100)).save(buf, format="WEBP")
    raw_jpg, ct, ext = ds._normalize_image_bytes(buf.getvalue(), "image/webp")
    assert ct == "image/jpeg" and ext == ".jpg" and raw_jpg[:3] == b"\xff\xd8\xff"
    assert ds._normalize_image_bytes(b"corrupt") is None


def test_add_to_chat_emits_douyin_image_files_and_embeds_in_citation(monkeypatch):
    events = []

    async def fake_search(request, user, question, queries=None, *, include_images=None, max_images=6, model=None):
        return {
            "status": "ok",
            "keywords": ["咖啡"],
            "docs": [
                {
                    "url": "https://www.iesdouyin.com/share/video/7714560114434442929/?scene_from=1",
                    "title": "抖音｜手冲咖啡",
                    "content": "抖音图文 ｜ 作者：小美\n标题：手冲咖啡",
                }
            ],
            "images_requested": True,
            "images": [
                {
                    "id": "file-aaaa-1111",
                    "url": "/api/v1/files/file-aaaa-1111/content",
                    "content_type": "image/jpeg",
                    "item_id": "7714560114434442929",
                    "title": "手冲咖啡",
                    "author": "小美",
                    "work_url": "https://www.iesdouyin.com/share/video/7714560114434442929/?did=2",
                    "image_kind": "image",
                    "index": 1,
                    "total": 2,
                }
            ],
        }

    async def emit(ev):
        events.append(ev)

    monkeypatch.setattr(ds, "search", fake_search)
    form = asyncio.run(ds.add_to_chat(None, None, {"files": []}, "咖啡探店 返回图片", emit))
    doc_text = form["files"][0]["docs"][0]["content"]
    assert "![手冲咖啡 · 小美（1/2）](/api/v1/files/file-aaaa-1111/content)" in doc_text
    file_events = [e for e in events if e["type"] == "files"]
    assert len(file_events) == 1
    emitted = file_events[0]["data"]["files"][0]
    assert emitted["source"] == "douyin" and emitted["type"] == "image"
    assert emitted["url"] == "/api/v1/files/file-aaaa-1111/content"
    assert "已获取 1 张图片" in events[-1]["data"]["description"]


def test_search_url_only_forwards_item_ids_and_include_images(monkeypatch):
    from open_webui.utils import agent_teams

    seen = {}

    async def fake_target(request, user):
        return agent_teams.HermesTarget("http://hermes", {}, "u1")

    async def fake_call(target, method, path, json_body=None, timeout=None):
        seen["body"] = json_body
        return {
            "status": "ok",
            "evidence_items": [
                {"n": 1, "url": "https://www.douyin.com/video/7714560114434442929", "title": "图文", "content": "内容"}
            ],
            "images": [{"item_id": "7714560114434442929", "url_list": ["https://p26-sign.douyinpic.com/1.jpeg"]}],
        }

    async def fake_store(request, user, candidates, *, max_stored=6):
        return ([{"id": "file-9999-aaaa", "url": "/api/v1/files/file-9999-aaaa/content"}], 0)

    monkeypatch.setattr(agent_teams, "hermes_target", fake_target)
    monkeypatch.setattr(agent_teams, "hermes_call", fake_call)
    monkeypatch.setattr(ds, "_download_and_store_images", fake_store)

    out = asyncio.run(
        ds.search(SimpleNamespace(), SimpleNamespace(id="u1"), "https://www.douyin.com/note/7714560114434442929 返回图片")
    )
    assert seen["body"]["include_images"] is True
    assert seen["body"]["item_ids"] == ["7714560114434442929"]
    assert out["status"] == "ok" and len(out["images"]) == 1


def test_keyword_of_keeps_names_and_topic_words_whole():
    assert ds.keyword_of("我的世界 建筑教程") == "我的世界 建筑教程"
    assert ds.keyword_of("视频剪辑教程推荐") == "视频剪辑教程推荐"
    assert ds.keyword_of("内容创作者怎么起号") == "内容创作者怎么起号"
    assert ds.keyword_of("2025年最火的穿搭") == "穿搭"
    assert ds.keyword_of("抖音上的减脂餐视频") == "减脂餐"
    assert ds.keyword_of("杨幂 演员 简介 新华网") == "杨幂 演员 简介"
    assert "/" not in ds.keyword_of("杨幂是谁？腿很粗吗/看看图片")


def _completion(text):
    return {"choices": [{"message": {"content": text}}]}


def test_plan_keywords_reads_the_model_plan_and_falls_back(monkeypatch):
    from open_webui.routers import tasks as tasks_router

    seen = {}

    async def fake_plan(request, form_data, user):
        seen.update(form_data)
        return _completion(
            '```json\n{"keywords": ["上海情侣约会", "上海情侣约会", "-上海小众景点", "x"], "sort": "likes", "days": 180}\n```'
        )

    monkeypatch.setattr(tasks_router, "generate_douyin_keywords", fake_plan)
    req, user = SimpleNamespace(), SimpleNamespace(id="u1")
    plan = asyncio.run(ds.plan_keywords(req, user, "m1", "最近上海最火的情侣约会地", ["上海 情侣 约会 新闻"]))
    assert plan == {"keywords": ["上海情侣约会", "上海小众景点"], "sort": "likes", "days": 180}
    assert seen["model"] == "m1" and seen["queries"] == ["上海 情侣 约会 新闻"]

    async def odd_plan(request, form_data, user):
        return _completion('{"keywords": ["上海约会"], "sort": "hot", "days": 30}')

    monkeypatch.setattr(tasks_router, "generate_douyin_keywords", odd_plan)
    plan = asyncio.run(ds.plan_keywords(req, user, "m1", "上海约会", []))
    assert plan == {"keywords": ["上海约会"], "sort": "relevance", "days": 0}

    async def broken_plan(request, form_data, user):
        raise RuntimeError("task model down")

    monkeypatch.setattr(tasks_router, "generate_douyin_keywords", broken_plan)
    plan = asyncio.run(ds.plan_keywords(req, user, "m1", "抖音上最火的减脂餐做法", []))
    assert plan == {"keywords": ["减脂餐做法"], "sort": "relevance", "days": 0}

    async def empty_plan(request, form_data, user):
        return _completion('{"keywords": []}')

    monkeypatch.setattr(tasks_router, "generate_douyin_keywords", empty_plan)
    assert asyncio.run(ds.plan_keywords(req, user, "m1", "咖啡探店", []))["keywords"] == ["咖啡探店"]
    # no model: the regex words, no model call
    assert asyncio.run(ds.plan_keywords(req, user, None, "咖啡探店", []))["keywords"] == ["咖啡探店"]


def test_search_forwards_planned_sort_and_days_and_notes_ugc(monkeypatch):
    from open_webui.utils import agent_teams

    seen = {}

    async def fake_target(request, user):
        return agent_teams.HermesTarget("http://hermes", {}, "u1")

    async def fake_call(target, method, path, json_body=None, timeout=None):
        seen["body"] = json_body
        return {"status": "ok", "evidence_items": [{"n": 1, "url": "https://www.douyin.com/video/1", "title": "t", "content": "c"}]}

    async def fake_plan(request, user, model, question, queries=None):
        return {"keywords": ["杨幂红毯"], "sort": "newest", "days": 7}

    monkeypatch.setattr(agent_teams, "hermes_target", fake_target)
    monkeypatch.setattr(agent_teams, "hermes_call", fake_call)
    monkeypatch.setattr(ds, "plan_keywords", fake_plan)
    out = asyncio.run(ds.search(SimpleNamespace(), SimpleNamespace(id="u1"), "杨幂这几天的红毯", ["杨幂 红毯"], model="m1"))
    assert seen["body"]["keywords"] == ["杨幂红毯"]
    assert seen["body"]["sort"] == "newest" and seen["body"]["days"] == 7
    kept = ds.summary(out)
    assert kept["sort"] == "newest" and kept["days"] == 7
    assert "抖音上有说法称" in ds.prompt_note(kept)

    async def default_plan(request, user, model, question, queries=None):
        return {"keywords": ["杨幂"], "sort": "relevance", "days": 0}

    monkeypatch.setattr(ds, "plan_keywords", default_plan)
    out = asyncio.run(ds.search(SimpleNamespace(), SimpleNamespace(id="u1"), "杨幂", None))
    assert "sort" not in seen["body"] and "days" not in seen["body"]
    assert "sort" not in ds.summary(out)


def test_search_falls_back_to_first_errors_entry_when_singular_error_absent(monkeypatch):
    from open_webui.utils import agent_teams

    async def fake_target(request, user):
        return agent_teams.HermesTarget("http://hermes", {}, "u1")

    async def fake_call(target, method, path, json_body=None, timeout=None):
        return {"status": "error", "errors": ["kw/video: err_no=28001056 该能力API已下线"]}

    monkeypatch.setattr(agent_teams, "hermes_target", fake_target)
    monkeypatch.setattr(agent_teams, "hermes_call", fake_call)
    out = asyncio.run(ds.search(SimpleNamespace(), SimpleNamespace(id="u1"), "vibecoding", None))
    assert out["status"] == "error" and "28001056" in out["error"]
