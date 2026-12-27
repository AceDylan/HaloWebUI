"""How thoroughly a question is searched: tiers, waves, deadlines, evidence, and what the CLI is told."""

import asyncio
import json
import pathlib
import subprocess
import sys
import time
from dataclasses import replace

import pytest

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.retrieval.web import search_plan as plan  # noqa: E402
from open_webui.retrieval.web import smart_search  # noqa: E402
from open_webui.utils.mode_chats import relevant_excerpt, search_terms  # noqa: E402


@pytest.mark.parametrize("question,tier", [
    ("Node.js 最新 LTS 版本是多少", plan.QUICK),
    ("who is the CEO of Nvidia", plan.QUICK),
    ("北京明天天气", plan.QUICK),
    ("今天有哪些 AI 圈的大新闻", plan.DEEP),
    ("小米新闻发布会几点开始", plan.QUICK),
    ("nginx upstream prematurely closed connection 怎么解决", plan.STANDARD),
    ("小米、华为、苹果最新手机各多少钱", plan.STANDARD),
    ("对比 vivo X Fold6 和华为 Mate X7 的价格、配置和售后政策", plan.DEEP),
    ("best laptop for programming", plan.DEEP),
    ("它发布了吗？值得买吗？", plan.DEEP),
])
def test_the_question_picks_the_tier(question, tier):
    assert plan.pick_tier(question) is tier


def test_what_no_page_mentions_is_named():
    pages = ["vivo X Fold6 售价 8999 元起，华为 Mate X7 价格 12999 元，两款的屏幕和电池配置如下"]
    question = "对比 vivo X Fold6 和华为 Mate X7 的价格、配置和售后政策"
    assert plan.missing_phrases(question, pages) == ["售后政策"]
    assert plan.missing_phrases(question, [pages[0] + "售后政策：全国联保"]) == []
    assert plan.missing_phrases(question, []) == []


def _pages(*urls, text="杭州 天气 " * 60):
    return {"docs": [{"content": text, "metadata": {"source": url}} for url in urls], "filenames": list(urls)}


def test_evidence_counts_distinct_pages_with_text():
    judged = plan.judge_results("杭州天气", [_pages("a", "b"), _pages("b"), _pages("c", text="短"), None])
    assert judged.pages == 2 and not judged.is_weak(plan.QUICK)
    assert plan.judge_results("杭州天气", [_pages("a")]).is_weak(plan.QUICK)
    # plenty of pages about something else
    off_topic = plan.judge_results("杭州天气 台风路径", [_pages("a", "b", "c", text="菜谱大全 " * 80)])
    assert off_topic.is_weak(plan.STANDARD)
    # pages in the vector store are counted by address
    assert plan.judge_results("q", [{"collection_names": ["x", "y"], "filenames": ["a", "b"]}]).pages == 2


def _run_waves(queries, tier, results, delays=None):
    asked = []

    async def run_one(number, query):
        asked.append((number, query))
        await asyncio.sleep((delays or {}).get(query, 0))
        return results[query]

    def judge(found):
        assert None not in found  # a keyword left behind has nothing to judge
        return plan.judge_results("杭州天气", found)

    async def go():
        return await plan.run_in_waves(queries, tier, run_one, judge)

    return asyncio.run(go()), asked


def test_more_keywords_are_searched_only_when_the_first_found_too_little():
    enough, asked = _run_waves(["一", "二", "三"], plan.QUICK, {"一": _pages("a", "b")})
    assert asked == [(1, "一")] and len(enough) == 1
    weak, asked = _run_waves(["一", "二", "三"], plan.QUICK, {"一": _pages("a"), "二": _pages("b"), "三": None})
    assert [number for number, _ in asked] == [1, 2, 3]
    assert [query for query, _, _ in weak] == ["一", "二", "三"]


def test_a_slow_keyword_is_left_behind_once_the_evidence_is_in():
    tier = replace(plan.STANDARD, soft_seconds=0.1, hard_seconds=20)
    started = time.monotonic()
    found, _ = _run_waves(["快", "慢"], tier, {"快": _pages("a", "b", "c"), "慢": None}, {"慢": 10})
    assert time.monotonic() - started < 3
    assert found[0][2] == "" and found[1][1:] == (None, plan.CUT_ENOUGH)


def test_nothing_is_waited_for_past_the_hard_deadline():
    tier = replace(plan.STANDARD, soft_seconds=0.1, hard_seconds=0.4)
    started = time.monotonic()
    found, _ = _run_waves(["快", "慢", "没机会"], tier, {"快": _pages("a"), "慢": None}, {"慢": 10})
    assert time.monotonic() - started < 3
    assert [cut for _, _, cut in found] == ["", plan.CUT_TIMEOUT]


def test_a_keyword_left_behind_does_not_stop_the_next_ones():
    # 2026-12-24: "今天有哪些 AI 圈的大新闻" answered 500 when one of its first keywords was cut.
    tier = replace(plan.STANDARD, soft_seconds=0.1, hard_seconds=20, enough=1)
    found, asked = _run_waves(
        ["快", "慢", "下一个"], tier, {"快": _pages("a"), "慢": None, "下一个": _pages("b")}, {"慢": 10})
    assert [number for number, _ in asked] == [1, 2, 3]
    assert [cut for _, _, cut in found] == ["", plan.CUT_ENOUGH, ""]


# ---------- names no page mentions ----------


@pytest.mark.parametrize("question,names", [
    ("Alpha、Beta 分别支持离线模式吗？", ["Alpha", "Beta"]),
    ("对比 vivo X Fold6 和华为 Mate X7 的价格、配置和售后政策", ["vivo X Fold6", "Mate X7"]),
    ("neon high和xhigh 差距大吗", ["neon high", "xhigh"]),
    ("Claude vs GPT-6.2 哪个好", ["Claude", "GPT-6.2"]),
    ("看 https://github.com/simonw/llm 这个项目", []),
    ("2026 年 12 月有哪些大新闻", []),
    ("nginx upstream prematurely closed connection while reading 怎么解决", []),  # an error message
    ("How do Alpha and Beta differ", []),  # in English every word looks like one
    ("Alpha 和 Beta " + "说明" * 200, []),
])
def test_names_are_what_a_chinese_question_writes_in_latin_letters(question, names):
    assert plan.names_in(question) == names


def test_a_name_counts_as_mentioned_however_it_is_written():
    question = "Node.js、GPT-6.2 和 Mate X7 现在什么情况"
    assert plan.absent_names(question, ["nodejs 很快，GPT 6.2 发布，华为 MateX7 开售"]) == []
    assert plan.absent_names(question, ["nodejs 很快", "华为 Mate X6 开售"]) == ["GPT-6.2", "Mate X7"]
    assert plan.absent_names(question, []) == []


ALPHA_BETA = "Alpha、Beta 分别支持离线模式吗？"


def test_only_a_name_left_out_next_to_a_found_one_is_looked_up():
    alpha = "Alpha 支持离线模式。" * 40
    judged = plan.judge_results(ALPHA_BETA, [_pages("a", "b", "c", "d", text=alpha)])
    assert not judged.is_weak(plan.STANDARD)
    assert (judged.absent, judged.lookup) == (("Beta",), "Beta 支持离线模式")
    neither = plan.judge_results(ALPHA_BETA, [_pages("a", "b", "c", text="菜谱大全 " * 80)])
    assert (neither.absent, neither.lookup) == (("Alpha", "Beta"), "")
    # scraps of Chinese are not worth a search
    scraps = plan.judge_results("Alpha 的售后政策和大新闻", [_pages("a", "b", "c", text=alpha)])
    assert scraps.missing and scraps.lookup == ""


def _run_alpha_beta(beta_text, hard_seconds=20, queries=("Alpha 离线", "Beta 离线", "离线 对比")):
    asked = []

    async def run_one(number, query):
        asked.append((number, query))
        if query.startswith("Beta 支持"):
            return _pages("z", text=beta_text)
        return _pages(query + "1", query + "2", text="Alpha 支持离线模式。" * 40)

    tier = replace(plan.STANDARD, hard_seconds=hard_seconds)
    found = asyncio.run(plan.run_in_waves(
        list(queries), tier, run_one, lambda found: plan.judge_results(ALPHA_BETA, found)))
    return asked, plan.judge_results(ALPHA_BETA, [outcome for _, outcome, _ in found])


def test_the_left_out_name_gets_one_search_of_its_own():
    asked, judged = _run_alpha_beta("Beta 需要联网才能使用。" * 40)
    assert asked == [(1, "Alpha 离线"), (2, "Beta 离线"), (3, "Beta 支持离线模式")]
    assert judged.absent == () and plan.absent_note(judged.absent) == ""


@pytest.mark.parametrize("queries,delays", [
    (["Alpha 离线", "Beta 离线"], {"Beta 离线": 0.4}),  # its own keyword is a little slower
    (["Alpha 离线"], {"Beta 支持离线模式": 0.4}),  # the lookup is
])
def test_enough_pages_do_not_cut_off_the_keyword_for_a_left_out_name(queries, delays):
    # 2026-12-27: "Obsidian 和 Logseq 分别支持离线模式吗" dropped both Logseq searches at the soft deadline.
    async def run_one(number, query):
        await asyncio.sleep(delays.get(query, 0))
        name = query.split()[0]
        return _pages(query + "1", query + "2", query + "3", text=f"{name} 支持离线模式。" * 40)

    tier = replace(plan.STANDARD, soft_seconds=0.1, hard_seconds=20)
    found = asyncio.run(plan.run_in_waves(
        queries, tier, run_one, lambda found: plan.judge_results(ALPHA_BETA, found)))
    assert len(found) == 2 and [cut for _, _, cut in found] == ["", ""]
    assert plan.judge_results(ALPHA_BETA, [outcome for _, outcome, _ in found]).absent == ()


def test_a_name_still_not_found_is_told_to_the_model_and_not_searched_again():
    asked, judged = _run_alpha_beta("Alpha 新闻 " * 80)
    assert len(asked) == 3
    assert "do not mention: Beta." in plan.absent_note(judged.absent)
    # already asked for in the same words, or no time left
    assert len(_run_alpha_beta("无", queries=("Alpha 离线", "beta 支持离线模式"))[0]) == 2
    assert len(_run_alpha_beta("无", hard_seconds=4)[0]) == 2


# ---------- links ----------


def test_links_of_a_question_are_read_before_anything_is_searched():
    question = "总结 https://example.com/a?b=1。再看 https://example.com/a?b=1 和(https://docs.example.org/x)的区别"
    assert plan.links_in(question) == ["https://example.com/a?b=1", "https://docs.example.org/x"]
    assert plan.with_links(question, ["k"]) == [*plan.links_in(question), "k"]
    # this machine's own pages are nobody's search results
    assert plan.links_in("http://127.0.0.1:3000/x http://localhost/a http://nas.local/b https://user") == []
    assert plan.is_link("https://example.com/a") and not plan.is_link("看 https://example.com/a")
    # an address is not something a page has to mention
    assert plan.key_phrases("总结这个页面 https://example.com/abc") == []

    page = "https://example.com/a"
    _, asked = _run_waves([page, "一", "二"], plan.QUICK, {page: _pages("a"), "一": _pages("b"), "二": None})
    assert [query for _, query in asked] == [page, "一"]  # the link does not use up the keyword


def test_an_address_is_fetched_not_searched(monkeypatch):
    ran = []

    def run(command, args, timeout):
        ran.append(args)
        out = {"ok": True, "content": "intro\n# The title\ntext"} if args[1].endswith("/a") else {"ok": True, "content": ""}
        return subprocess.CompletedProcess(args, 0, json.dumps(out), "")

    monkeypatch.setattr(smart_search, "_run", run)
    monkeypatch.setattr(smart_search, "validate_url", lambda url: True)
    [page] = smart_search.search_smart_search("https://example.com/a", 5)
    assert ran == [["fetch", "https://example.com/a", "--format", "json"]]
    assert (page.link, page.title, page.content) == ("https://example.com/a", "The title", "intro\n# The title\ntext")
    with pytest.raises(RuntimeError, match="empty page"):
        smart_search.search_smart_search("https://example.com/b", 5)

    def private(url):
        raise ValueError("private")

    monkeypatch.setattr(smart_search, "validate_url", private)
    ran.clear()
    with pytest.raises(ValueError):
        smart_search.search_smart_search("https://intranet.example.com/a", 5)
    assert ran == []


# ---------- what the CLI is told ----------


def _cli(monkeypatch, research, *, helptext="--pages --deadline"):
    for memory in (smart_search._research_probe_ok_at, smart_search._research_pages_supported,
                   smart_search._research_deadline_supported):
        memory.clear()
    calls = []

    def fake_run(args, **kwargs):
        calls.append((args[1:], kwargs))
        if args[2] == "--help":
            return subprocess.CompletedProcess(args, 0, helptext, "")
        return subprocess.CompletedProcess(args, 0, json.dumps(research), "")

    monkeypatch.setattr(smart_search.subprocess, "run", fake_run)
    return calls


def _research(pages, attempts=()):
    return {"ok": True, "capability_status": {"docs_search": {"configured": ["exa"]}},
            "provider_attempts": list(attempts), "discovery_sources": [],
            "evidence_items": [{"url": f"https://s{i}.example.com/", "content": "text", "verified": True,
                                "published_date": "2026-12-20T00:00:00Z" if i == 0 else "soon"} for i in range(pages)]}


def test_the_scope_reaches_the_cli(monkeypatch):
    calls = _cli(monkeypatch, _research(5))
    with plan.search_scope("hermes", tier="quick", pages=2, seconds=10) as scope:
        found = smart_search.search_smart_search("q", 5)
    args, kwargs = calls[1]
    assert len(found) == 2 and args[args.index("--pages") + 1] == "2"
    assert 7 < float(args[args.index("--deadline") + 1]) < 9 and kwargs["timeout"] <= 10
    assert {k: v for k, v in kwargs["env"].items() if k.startswith("SMART_SEARCH_") and k != "SMART_SEARCH_CLI"} == {
        "SMART_SEARCH_ORIGIN": "hermes", "SMART_SEARCH_REQUEST": scope.request, "SMART_SEARCH_TIER": "quick"}
    assert [r.published for r in found] == ["2026-12-20", None]


def test_the_admins_page_count_is_never_exceeded_and_an_old_cli_gets_no_deadline(monkeypatch):
    calls = _cli(monkeypatch, _research(3), helptext="--pages")
    with plan.search_scope("chat", pages=4):
        smart_search.search_smart_search("q", 3)
    args, kwargs = calls[1]
    assert args[args.index("--pages") + 1] == "3" and "--deadline" not in args and kwargs["timeout"] == 90


def test_no_search_starts_once_the_time_is_gone(monkeypatch):
    calls = _cli(monkeypatch, _research(3))
    with plan.search_scope("chat", seconds=0.5):
        with pytest.raises(RuntimeError, match="timeout"):
            smart_search.search_smart_search("q", 3)
    assert calls == []


def test_exa_is_not_asked_again_when_research_already_did(monkeypatch):
    calls = _cli(monkeypatch, _research(1, [{"provider": "exa", "status": "ok"}]))
    assert len(smart_search.search_smart_search("q", 5)) == 1
    assert [args[0] for args, _ in calls] == ["research", "research"]
    calls = _cli(monkeypatch, _research(1))
    smart_search.search_smart_search("q", 5)
    assert calls[-1][0][0] == "exa-search"


def test_a_second_look_belongs_to_the_same_question():
    with plan.search_scope("answer") as outer:
        with plan.search_scope("answer", seconds=5) as inner:
            assert inner.request == outer.request
    assert plan.current_scope() is None


# ---------- excerpts ----------


def test_an_excerpt_for_a_model_keeps_code_and_tables_in_lines():
    page = "\n".join(["导航 登录 注册"] * 80 + ["proxy_read_timeout 300s;", "proxy_buffering off;"] + ["页脚 版权"] * 80)
    excerpt = relevant_excerpt(page, search_terms("proxy_read_timeout"), 400, keep_lines=True)
    assert "proxy_read_timeout 300s;\nproxy_buffering off;" in excerpt
    assert len(excerpt) <= 402
    short = "a: 1\nb: 2"
    assert relevant_excerpt(short, {}, 400, keep_lines=True) == short
    assert relevant_excerpt(short, {}, 400) == "a: 1 b: 2"


def test_the_models_own_search_tool_gets_the_page_text_already_read(monkeypatch):
    from types import SimpleNamespace

    from open_webui.retrieval.web.main import SearchResult
    from open_webui.utils import builtin_tools

    seen = []

    def search(request, engine, query):
        seen.append((plan.current_scope().origin, plan.current_scope().tier))
        return [SearchResult(link="https://a.example", title="A", snippet="s", content="杭州天气 多云\n" + "菜谱 " * 3000),
                SearchResult(link="https://b.example", title="B", snippet="s")]

    monkeypatch.setattr(builtin_tools, "_search_web", search)
    monkeypatch.setattr(builtin_tools, "get_user_native_tools_config", lambda *a: {"ENABLE_WEB_SEARCH_TOOL": True})
    config = SimpleNamespace(ENABLE_WEB_SEARCH=True, WEB_SEARCH_RESULT_COUNT=5, WEB_SEARCH_ENGINE="smart_search",
                             USER_PERMISSIONS={})
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config=config)))
    tools = builtin_tools.get_builtin_tools(request, SimpleNamespace(id="u", role="admin"), {"features": {}})
    first, second = json.loads(asyncio.run(tools["search_web"]["callable"]("杭州天气")))
    assert seen == [("chat", "quick")]
    assert "多云" in first["page"] and len(first["page"]) < 2500 and "content" not in first
    assert "page" not in second


@pytest.mark.parametrize("url", [
    "https://zh.wikipedia.org/wiki/折叠屏手机",
    "https://example.org/post?id=中文标题&lang=zh#章节",
    "https://en.wikipedia.org/wiki/Java_(programming_language)",
    "https://example.org/词条（含括号）",
    "https://example.org/文档_(甲(乙))?q=测试(a)&lang=zh_",
])
def test_direct_links_preserve_the_page_inside_prose_and_markdown(url):
    assert plan.is_link(url)
    assert plan.links_in(f"读一下（{url}）。") == [url]
    assert plan.with_links(f"[原文]({url})的摘要", [url, "摘要"]) == [url, "摘要"]
