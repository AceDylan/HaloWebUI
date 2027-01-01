"""深度研究: the questions it proposes and the user confirms, the rounds and their limits, the paid
search sources, the report's citations, going on after a restart, and that an ordinary 精答 is as it
was. The model and the web search are fakes; the search meter is the real one."""

import asyncio
import json
import pathlib
import sys
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.models import chats as chats_mod  # noqa: E402
from open_webui.retrieval.web import search_plan, smart_search  # noqa: E402
from open_webui.routers import answers as api  # noqa: E402
from open_webui.utils import answer_desk as desk  # noqa: E402
from open_webui.utils import chat as chat_utils  # noqa: E402
from open_webui.utils import deep_research as deep  # noqa: E402

from test_answer_desk import CREATE_PLAN, USER, _Stream, _settle, env  # noqa: E402, F401

QUESTIONS = ["近一年家用储能的价格怎么变？", "主流电芯有什么区别？", "多久能回本？"]


def _kind(messages):
    """Which of the research's calls this is, by what it is told to do."""
    text = messages[0]["content"]
    for kind, words in (
        ("plan", "You plan a web research"),
        ("queries", "You write search-engine keywords"),
        ("dig", "A web research left one point open"),
        ("read", "You read web pages"),
        ("summary", "Write the opening of a research report"),
        ("section", "Write one section of a research report"),
    ):
        if words in text:
            return kind
    return "other"


def _between(text, start, end):
    return text.split(start, 1)[1].split(end, 1)[0]


@pytest.fixture
def lab(env, monkeypatch):  # noqa: F811
    """``env`` with the research's models and search faked. ``script`` steers them."""
    from open_webui.routers import retrieval

    script = SimpleNamespace(
        calls=[], searched=[], scopes=[], gaps=0, pages=3, delay=0.0, search_fails=False, plan_text=None,
        uncited=set(), section_fails=None, hold=None,
    )
    ordinary = chat_utils.generate_chat_completion

    def reply(kind, messages):
        user = messages[-1]["content"]
        if kind == "plan":
            if script.plan_text is not None:
                return script.plan_text
            items = [{"title": f"标题{i}", "question": q} for i, q in enumerate(QUESTIONS, 1)]
            return "```json\n" + json.dumps({"title": "家用储能值不值得装", "questions": items}, ensure_ascii=False) + "\n```"
        if kind == "queries":
            ids = [line.split(":", 1)[0] for line in user.split("Questions:\n", 1)[1].splitlines()]
            return json.dumps({"items": [{"id": i, "title": f"新标题{i}", "queries": [f"{i} 词一", f"-{i} 词二", f"{i} 词三"]} for i in ids]}, ensure_ascii=False)
        if kind == "dig":
            return json.dumps({"queries": ["官方年报", "statistics 2026"]}, ensure_ascii=False)
        if kind == "read":
            question = _between(user, "The question to answer: ", "\n")
            numbers = [int(part.split("]", 1)[0]) for part in user.split("New pages:\n\n", 1)[1].split("\n\n[")[0:] for part in [part.lstrip("[")]]
            asked = user.split("Queries already run:\n", 1)[1].split("\n\nNew pages", 1)[0].count("- ")
            more = asked < script.gaps
            return json.dumps(
                {
                    "findings": [f"{question[:4]}的事实 {n} [{n}]" for n in numbers] + ["没有出处的说法", "编出来的出处 [98]"],
                    "missing": ["2026 年的官方数字"] if more or script.gaps else [],
                    "queries": [f"{question[:4]} 补查 {asked}", f"{question[:4]} 补查 {asked}b"] if more else [],
                },
                ensure_ascii=False,
            )
        if kind == "summary":
            return "值得装，但要看电价。[1]\n\n- 价格在降 [2][99]"
        title = _between(user, "already printed: 「", "」")
        if title in script.uncited:
            return "这一节的内容，没有出处。"
        number = _between(user, "Extracts of the pages:\n\n[", "]")
        return f"## {title}\n\n答案在这里 [{number}]，另见【{number}】。\n\n# 小标题\n\n细节 [77]。\n\n资料来源：\n[1] x"

    async def completion(request, payload, user, bypass_filter=False):
        messages = payload["messages"]
        kind = _kind(messages)
        if kind == "other":
            return await ordinary(request, payload, user)
        script.calls.append((kind, payload["model"], messages))
        if script.section_fails and kind == "section" and script.section_fails in messages[-1]["content"].split("It answers:")[0]:
            raise RuntimeError("invalid api key")
        return _Stream(reply(kind, messages), script.delay)

    monkeypatch.setattr(chat_utils, "generate_chat_completion", completion)

    async def web(request, form, user=None):
        query = form.query
        script.searched.append(query)
        script.scopes.append(search_plan.current_scope())
        if script.hold is not None and len(script.searched) > script.hold[0]:
            await script.hold[1].wait()
        if script.search_fails:
            raise HTTPException(status_code=400, detail="smart-search CLI search failed (research: timeout)")
        return {
            "docs": [
                {"content": f"{query} 第 {i} 页的正文。" * 12, "metadata": {"source": f"https://site{i}.example/{query}", "title": f"{query} {i}", "published": "2026-11-02"}}
                for i in range(script.pages)
            ]
        }

    monkeypatch.setattr(retrieval, "process_web_search", web)
    monkeypatch.setattr(deep, "JSON_RETRY_DELAYS", (0, 0))
    monkeypatch.setattr(deep.LiveDeepResearch, "json_retry_delays", (0, 0))
    script.env, script.request, script.events = env, env.request, env.events
    return script


async def _propose(lab, subject="家用储能值不值得装", **kw):
    detail = await api.create_answer(lab.request, api.CreateForm(question=subject, planner="conn.gpt-chat", deep=True, **kw), USER)
    await _settle(detail["id"])
    return detail["id"]


async def _research(lab, questions=None, **kw):
    chat_id = await _propose(lab, **kw)
    await api.confirm_questions(lab.request, chat_id, api.ConfirmForm(questions=questions or QUESTIONS), USER)
    await _settle(chat_id)
    return chat_id


def _run(chat_id):
    return asyncio.run(api.get_answer(chat_id, USER))["run"]


def _stored(chat_id):
    chat = chats_mod.ChatTable().get_chat_by_id(chat_id)
    message = chat.chat["history"]["messages"][chat.chat["answerDesk"]["messageId"]]
    return message, message["answer_desk"], chat


# --- the questions -------------------------------------------------------------------------------


def test_the_questions_wait_for_the_user_and_nothing_is_searched_before(lab):
    chat_id = asyncio.run(_propose(lab))
    run = _run(chat_id)
    assert run["status"] == "confirming" and [q["text"] for q in run["deep"]["questions"]] == QUESTIONS
    assert [q["title"] for q in run["deep"]["questions"]] == ["标题1", "标题2", "标题3"]
    assert lab.searched == [] and [kind for kind, *_ in lab.calls] == ["plan"]
    # it waits as long as it takes, a restart included: nothing is running and nothing is cut off
    assert desk.LIVE == {} and asyncio.run(api.get_answer(chat_id, USER))["running"] is False
    row = asyncio.run(api.list_answers(USER))["items"][0]
    assert row["status"] == "confirming" and row["deep"]["questions"] == 3
    message, _, _ = _stored(chat_id)
    assert message["done"] is False and message["modelName"] == "深度研究"
    with pytest.raises(HTTPException) as early:
        asyncio.run(api.retry_answer(lab.request, chat_id, USER))
    assert early.value.status_code == 409


def test_edited_questions_are_the_ones_researched(lab):
    async def scenario():
        chat_id = await _propose(lab)
        with pytest.raises(HTTPException) as empty:
            await api.confirm_questions(lab.request, chat_id, api.ConfirmForm(questions=[" ", ""]), USER)
        assert empty.value.status_code == 400
        mine = [QUESTIONS[0], "  我自己\n加的问题  ", QUESTIONS[0]] + [f"多出来的 {i}" for i in range(9)]
        await api.confirm_questions(lab.request, chat_id, api.ConfirmForm(questions=mine), USER)
        with pytest.raises(HTTPException) as twice:
            await api.confirm_questions(lab.request, chat_id, api.ConfirmForm(questions=mine), USER)
        assert twice.value.status_code == 409
        await _settle(chat_id)
        return chat_id

    run = _run(asyncio.run(scenario()))
    texts = [q["text"] for q in run["deep"]["questions"]]
    assert texts[:2] == [QUESTIONS[0], "我自己 加的问题"] and len(texts) == deep.MAX_QUESTIONS
    # a question kept as proposed keeps its heading; a new one gets its own with the queries
    assert run["deep"]["questions"][0]["title"] == "标题1" and run["deep"]["questions"][1]["title"] == "新标题q2"
    assert run["status"] == "done"


def test_a_plan_that_does_not_come_leaves_the_subject_to_edit(lab):
    lab.plan_text = "我不想给 JSON"
    run = _run(asyncio.run(_propose(lab)))
    assert run["status"] == "confirming" and [q["text"] for q in run["deep"]["questions"]] == ["家用储能值不值得装"]
    assert "没能自动拆出" in run["plan"]["note"] and len(lab.calls) == 3


# --- the research and its report -----------------------------------------------------------------


def test_every_statement_of_the_report_points_at_a_page_that_was_read(lab):
    chat_id = asyncio.run(_research(lab))
    message, run, chat = _stored(chat_id)
    assert run["status"] == "done" and run["deep"]["researched"] is True
    # two queries a question (never the third), a leading dash gone, every one counted as this run's
    assert sorted(lab.searched) == sorted(f"q{i} 词{n}" for i in (1, 2, 3) for n in "一二")
    assert {(s.origin, s.tier, s.pages) for s in lab.scopes} == {("answer", "report", deep.SEARCH_PAGES)}
    assert len({s.request for s in lab.scopes}) == 1
    sources = run["research"]["sources"]
    assert [s["n"] for s in sources] == list(range(1, 16)) and sources[0]["published"] == "2026-11-02"
    for question in run["deep"]["questions"]:
        assert len(question["sources"]) == deep.FIRST_SOURCES and question["status"] == "done"
        # what has no source, or one that was never read, is no finding
        assert len(question["findings"]) == 5 and all(deep.cited_numbers(f) <= set(question["sources"]) for f in question["findings"])
    content = run["answer"]["content"]
    assert content.startswith("## 结论\n\n值得装，但要看电价。[1]\n\n- 价格在降 [2]\n\n## 标题1\n\n答案在这里")
    assert [line for line in content.splitlines() if line.startswith("## ")] == ["## 结论", "## 标题1", "## 标题2", "## 标题3"]
    assert "[99]" not in content and "[77]" not in content and "【" not in content and "### 小标题" in content
    assert content.count("资料来源") == 0 and deep.cited_numbers(content) <= {s["n"] for s in sources}
    # the chat keeps the report with the pages it cites, not all it read
    assert message["done"] is True and message["content"].count("https://") == len(deep.cited_numbers(content))
    # and is carried on by the model that wrote it
    assert chat.chat["models"] == ["conn.gpt-chat"] and lab.env.after == [(chat_id, "done")]
    assert chat.meta["answer_desk"]["deep"] == {"questions": 3, "sources": 15, "searches": 6}


def test_the_page_gets_counts_and_short_extracts_not_the_working_papers(lab):
    run = _run(asyncio.run(_research(lab)))
    assert all(isinstance(q["findings"], int) for q in run["deep"]["questions"])
    assert all("content" not in s for s in run["deep"]["sections"])
    assert all(len(s["excerpt"]) <= deep.PAGE_EXCERPT_CHARS for s in run["research"]["sources"])
    states = [e["data"]["run"] for e in lab.events if e["type"] == "answer" and e["data"]["kind"] == "state"]
    assert {"planning", "confirming", "researching", "answering", "done"} <= {s["status"] for s in states}
    # what streams adds up to the report
    text = ""
    for event in lab.events:
        if event["type"] == "answer" and event["data"]["kind"] == "delta":
            assert event["data"]["offset"] <= len(text)
            text = text[: event["data"]["offset"]] + event["data"]["text"]
    assert text == run["answer"]["content"]


def test_gaps_are_searched_again_until_the_rounds_or_the_searches_run_out(lab):
    lab.gaps = 99
    run = _stored(asyncio.run(_research(lab)))[1]
    rounds = run["deep"]["rounds"]
    assert [r["n"] for r in rounds] == [1, 2, 3] and all(r["status"] == "done" for r in rounds)
    assert len(lab.searched) == run["deep"]["spent"]["searches"] <= deep.MAX_SEARCHES
    assert len(run["research"]["sources"]) <= deep.MAX_SOURCES
    # the last round is told that no search follows; what stays open is said in the report
    last = [m for kind, _, m in lab.calls if kind == "read"][-1]
    assert "No further search follows" in last[0]["content"]
    assert "## 还没查清的\n\n- **标题1：** 2026 年的官方数字" in run["answer"]["content"]
    assert all(q["status"] == "thin" for q in run["deep"]["questions"])


def test_six_questions_stay_within_the_searches_and_each_gets_its_share(lab):
    lab.gaps = 99
    run = _stored(asyncio.run(_research(lab, [f"问题{i}是什么" for i in range(6)])))[1]
    assert len(lab.searched) == deep.MAX_SEARCHES
    assert {q["q"] for q in run["deep"]["rounds"][1]["queries"]} == {f"q{i}" for i in range(1, 7)}
    assert len(run["research"]["sources"]) <= deep.MAX_SOURCES


def test_no_new_round_starts_when_the_time_is_up(lab, monkeypatch):
    lab.gaps = 99
    monkeypatch.setattr(deep, "RESEARCH_SECONDS", deep.ROUND_MIN_SECONDS - 1)
    run = _stored(asyncio.run(_research(lab)))[1]
    assert len(run["deep"]["rounds"]) == 1 and run["status"] == "done"
    assert "时间用完了，没有再往下补查" in run["deep"]["notes"]


def test_a_section_without_sources_is_asked_for_again_then_marked(lab):
    lab.uncited = {"标题2"}
    run = _stored(asyncio.run(_research(lab)))[1]
    section = next(s for s in run["deep"]["sections"] if s["title"] == "标题2")
    assert section["content"].endswith("> 这一节没能标出处，请当作参考。")
    asked = [m for kind, _, m in lab.calls if kind == "section" and "「标题2」" in m[0]["content"].splitlines()[0]]
    assert len(asked) == 2 and "had no source numbers" in asked[1][0]["content"]


def test_when_every_search_fails_it_says_so_and_can_go_on(lab):
    lab.search_fails = True
    chat_id = asyncio.run(_research(lab))
    run = _run(chat_id)
    assert run["status"] == "error" and "没查到可用的资料" in run["error"] and run["research"]["status"] == "error"
    assert not any(kind in ("read", "section") for kind, *_ in lab.calls)
    lab.search_fails = False
    lab.calls.clear()

    async def again():
        await api.retry_answer(lab.request, chat_id, USER)
        await _settle(chat_id)

    asyncio.run(again())
    assert _run(chat_id)["status"] == "done"
    # the same queries, searched again: not planned again
    assert [kind for kind, *_ in lab.calls if kind in ("plan", "queries")] == []


def test_the_assistant_the_user_picked_writes_the_report(lab):
    async def scenario():
        lab.env.state["plan"] = CREATE_PLAN
        first = await api.create_answer(lab.request, api.CreateForm(question="帮我审合同"), USER)
        await _settle(first["id"])
        lawyer = first["run"] and (await api.get_answer(first["id"], USER))["run"]["assistant"]["id"]
        return lawyer, await _research(lab, assistant=f"model:{lawyer}")

    lawyer, chat_id = asyncio.run(scenario())
    run = _run(chat_id)
    assert run["assistant"]["id"] == lawyer and run["assistant"]["name"] == "合同审查"
    writers = {model for kind, model, _ in lab.calls if kind in ("summary", "section")}
    readers = {model for kind, model, _ in lab.calls if kind in ("plan", "queries", "read")}
    assert writers == {lawyer} and readers == {"conn.gpt-chat"}


# --- limits on starting --------------------------------------------------------------------------


def test_one_at_a_time_and_not_without_web_search(lab):
    async def scenario():
        gate = asyncio.Event()
        lab.hold = (0, gate)
        first = await _propose(lab)
        second = await _propose(lab, subject="另一个主题")
        await api.confirm_questions(lab.request, first, api.ConfirmForm(questions=QUESTIONS), USER)
        for act in (
            lambda: api.confirm_questions(lab.request, second, api.ConfirmForm(questions=QUESTIONS), USER),
            lambda: api.create_answer(lab.request, api.CreateForm(question="第三个", deep=True), USER),
        ):
            with pytest.raises(HTTPException) as busy:
                await act()
            assert busy.value.status_code == 429
        # an ordinary question is not held up by it
        lab.env.state["plan"] = CREATE_PLAN
        plain = await api.create_answer(lab.request, api.CreateForm(question="普通问题"), USER)
        await _settle(plain["id"])
        assert _stored(plain["id"])[1]["status"] == "done" and "deep" not in _stored(plain["id"])[1]
        gate.set()
        await _settle(first)
        lab.request.app.state.config.ENABLE_WEB_SEARCH = False
        with pytest.raises(HTTPException) as off:
            await api.confirm_questions(lab.request, second, api.ConfirmForm(questions=QUESTIONS), USER)
        assert off.value.status_code == 400
        return first

    assert _run(asyncio.run(scenario()))["status"] == "done"


# --- going on ------------------------------------------------------------------------------------


def _restarted(lab, monkeypatch):
    """What the startup hook finds: the owner's account, and a request to work with."""
    from open_webui.models import users as users_mod
    from open_webui.utils import hermes_agent, user_connections

    seen = []
    monkeypatch.setattr(users_mod.Users, "get_user_by_id", lambda user_id: USER)
    monkeypatch.setattr(hermes_agent, "_background_request", lambda app: lab.request)
    monkeypatch.setattr(user_connections, "maybe_migrate_user_connections", lambda request, user: seen.append(user) or user)
    return seen


def _cut_off(chat_id):
    """The server goes away: the task is gone, only what was saved is left."""
    live = desk.LIVE.pop(chat_id)
    live.persist = lambda run: None
    live.after_done = None
    live.task.cancel()
    return live


def test_a_restart_in_the_middle_of_a_round_goes_on_without_searching_again(lab, monkeypatch):
    async def scenario():
        gate = asyncio.Event()
        chat_id = await _propose(lab)
        lab.hold = (4, gate)  # two questions' searches come back, the third's do not
        await api.confirm_questions(lab.request, chat_id, api.ConfirmForm(questions=QUESTIONS), USER)
        for _ in range(300):
            await asyncio.sleep(0.01)
            stored = _stored(chat_id)[1]
            if stored["deep"]["rounds"] and len(stored["deep"]["rounds"][-1].get("read") or []) == 2:
                break
        live = _cut_off(chat_id)
        await asyncio.gather(live.task, return_exceptions=True)
        stored = _stored(chat_id)[1]
        assert stored["status"] == "researching" and len(stored["research"]["sources"]) == 10
        lab.hold = None
        before = list(lab.searched)
        lab.calls.clear()

        # with the owner's connections as a signed-in request sees them
        seen = _restarted(lab, monkeypatch)
        assert await api.resume_deep_research(None, delay=0) == 1 and seen == [USER]
        await _settle(chat_id)
        # nothing is left to pick up
        assert await api.resume_deep_research(None, delay=0) == 0
        return chat_id, before

    chat_id, before = asyncio.run(scenario())
    run = _stored(chat_id)[1]
    assert run["status"] == "done" and run["deep"]["resumed"] == 1
    assert sorted(lab.searched[len(before):]) == ["q3 词一", "q3 词二"]
    kinds = [kind for kind, *_ in lab.calls]
    assert "plan" not in kinds and "queries" not in kinds and kinds.count("read") == 1
    assert len(run["research"]["sources"]) == 15 and len({s["n"] for s in run["research"]["sources"]}) == 15


def test_a_restart_reads_as_interrupted_until_it_goes_on_and_only_so_often(lab, monkeypatch):
    _restarted(lab, monkeypatch)

    async def scenario():
        gate = asyncio.Event()
        lab.hold = (0, gate)
        chat_id = await _propose(lab)
        await api.confirm_questions(lab.request, chat_id, api.ConfirmForm(questions=QUESTIONS), USER)
        for turn in range(deep.MAX_AUTO_RESUMES + 1):
            await asyncio.sleep(0.05)
            await asyncio.gather(_cut_off(chat_id).task, return_exceptions=True)
            run = (await api.get_answer(chat_id, USER))["run"]
            assert run["status"] == "interrupted" and run["research"]["status"] == "stopped"
            resumed = await api.resume_deep_research(None, delay=0)
            assert resumed == (1 if turn < deep.MAX_AUTO_RESUMES else 0)
        # then the user decides, and that starts the count again
        gate.set()
        await api.retry_answer(lab.request, chat_id, USER)
        await _settle(chat_id)
        return chat_id

    run = _stored(asyncio.run(scenario()))[1]
    assert run["status"] == "done" and run["deep"]["resumed"] == 0


def test_an_orderly_shutdown_is_not_the_user_pressing_stop(lab, monkeypatch):
    from open_webui.utils import hermes_agent

    _restarted(lab, monkeypatch)

    async def scenario():
        gate = asyncio.Event()
        lab.hold = (0, gate)
        chat_id = await _propose(lab)
        await api.confirm_questions(lab.request, chat_id, api.ConfirmForm(questions=QUESTIONS), USER)
        await asyncio.sleep(0.05)
        with monkeypatch.context() as leaving:
            leaving.setattr(hermes_agent, "_SHUTTING_DOWN", True)
            live = desk.LIVE[chat_id]
            live.task.cancel()
            await asyncio.gather(live.task, return_exceptions=True)
        assert _stored(chat_id)[1]["status"] == "interrupted"
        gate.set()
        assert await api.resume_deep_research(None, delay=0) == 1
        await _settle(chat_id)
        return chat_id

    assert _stored(asyncio.run(scenario()))[1]["status"] == "done"


def test_a_research_waits_for_its_own_model_after_a_restart(lab, monkeypatch):
    from open_webui.utils import models as models_utils

    _restarted(lab, monkeypatch)
    everything = models_utils.get_all_models
    looks = []

    async def slow_connections(request, user=None):
        looks.append(1)
        found = await everything(request, user=user)
        if len(looks) == 1:
            request.state.MODELS = {k: v for k, v in request.state.MODELS.items() if k != "conn.gpt-chat"}
        return found

    async def scenario():
        gate = asyncio.Event()
        lab.hold = (0, gate)
        chat_id = await _propose(lab)
        await api.confirm_questions(lab.request, chat_id, api.ConfirmForm(questions=QUESTIONS), USER)
        await asyncio.sleep(0.05)
        await asyncio.gather(_cut_off(chat_id).task, return_exceptions=True)
        gate.set()
        monkeypatch.setattr(models_utils, "get_all_models", slow_connections)
        lab.request.state.MODELS = None
        real_sleep = asyncio.sleep

        async def pause(seconds, *args):
            if seconds == 45:
                assert desk.LIVE == {}  # not handed to the other model meanwhile
                lab.request.state.MODELS = None
            await real_sleep(0 if seconds == 45 else seconds, *args)

        monkeypatch.setattr(api.asyncio, "sleep", pause)
        assert await api.resume_deep_research(None, delay=0) == 1
        await _settle(chat_id)
        return chat_id

    run = _stored(asyncio.run(scenario()))[1]
    assert run["status"] == "done" and run["planner"]["model"] == "conn.gpt-chat" and len(looks) == 2


def test_a_failed_section_keeps_the_ones_before_it_and_a_stopped_run_is_left_alone(lab, monkeypatch):
    lab.section_fails = "标题2"
    chat_id = asyncio.run(_research(lab))
    run = _stored(chat_id)[1]
    assert run["status"] == "error" and run["answer"]["content"].rstrip().endswith("细节。")
    assert [s["status"] for s in run["deep"]["sections"]] == ["done", "done", "waiting", "waiting"]
    lab.section_fails = None
    lab.calls.clear()
    lab.searched.clear()

    async def again():
        await api.retry_answer(lab.request, chat_id, USER)
        await _settle(chat_id)

    asyncio.run(again())
    assert [kind for kind, *_ in lab.calls] == ["section", "section"] and lab.searched == []
    assert [line for line in _run(chat_id)["answer"]["content"].splitlines() if line.startswith("## ")][-1] == "## 标题3"

    async def stopped():
        gate = asyncio.Event()
        lab.hold = (0, gate)
        other = await _propose(lab, subject="停掉的主题")
        detail = await api.confirm_questions(lab.request, other, api.ConfirmForm(questions=QUESTIONS), USER)
        await asyncio.sleep(0.05)
        receipt = await api.stop_answer(other, api.StopForm(execution_id=detail["run"]["executionId"]), USER)
        assert receipt["stopped"] is True and receipt["run"]["status"] == "stopped"
        assert await api.resume_deep_research(None, delay=0) == 0

    asyncio.run(stopped())


# --- the history ---------------------------------------------------------------------------------


def test_the_kept_excerpts_are_read_apart_from_the_run(lab):
    chat_id = asyncio.run(_research(lab))
    sent = {str(s["n"]): s["excerpt"] for s in _run(chat_id)["research"]["sources"]}
    kept = asyncio.run(api.source_excerpts(chat_id, USER))["excerpts"]
    assert kept.keys() == sent.keys()
    assert all(kept[n].startswith(sent[n]) for n in sent)
    assert all(len(text) <= deep.PAGE_EXCERPT_CHARS for text in sent.values())
    assert max(len(text) for text in kept.values()) > 0
    with pytest.raises(HTTPException) as cap:
        asyncio.run(api.source_excerpts(chat_id, SimpleNamespace(id="someone-else", role="user")))
    assert cap.value.status_code == 404


def test_the_history_can_show_deep_research_alone(lab):
    async def scenario():
        lab.env.state["plan"] = CREATE_PLAN
        # words that look like the record's own do not count as one
        plain = await api.create_answer(lab.request, api.CreateForm(question='这段 JSON 是什么 {"deep": {"a": 1}}'), USER)
        await _settle(plain["id"])
        return await _research(lab)

    chat_id = asyncio.run(scenario())
    everything = asyncio.run(api.list_answers(USER))
    assert everything["total"] == 2 and len(everything["items"]) == 2
    only = asyncio.run(api.list_answers(USER, deep=True))
    assert only["total"] == 1 and [row["id"] for row in only["items"]] == [chat_id]
    assert asyncio.run(api.list_answers(USER, deep=True, q="没有这个词"))["items"] == []


# --- the paid search sources ---------------------------------------------------------------------


def test_baidu_is_asked_only_within_what_is_left_of_its_free_calls():
    def usage(used):
        return {"providers": {"baidu": {"free_allowance": {"period": "day", "allowance": 50, "used_here": used}}}}

    assert deep.paid_limits(usage(0), {})["baidu"] == deep.PAID_LIMITS["baidu"] == 10
    assert deep.paid_limits(usage(35), {})["baidu"] == 5
    # its own calls are in the ledger already: 3 made, 4 left before the reserve
    assert deep.paid_limits(usage(36), {"baidu": 3})["baidu"] == 7
    assert deep.paid_limits(usage(40), {"baidu": 3})["baidu"] == 3
    assert deep.paid_limits(usage(64), {})["baidu"] == 0
    # nothing known of today's calls: none
    assert deep.paid_limits(None, {})["baidu"] == 0 and deep.paid_limits({"providers": {}}, {"baidu": 2})["baidu"] == 2


def test_searches_side_by_side_cannot_overrun_a_limit():
    meter = search_plan.SearchMeter({"baidu": 2}, {"baidu": 1})
    first, second = meter.hold(), meter.hold()
    assert first == (frozenset({"baidu"}), frozenset()) and second == (frozenset(), frozenset({"baidu"}))
    meter.settle(first[0], {"zhihu": 1})  # it did not ask Baidu after all
    third = meter.hold()
    assert third[0] == {"baidu"}
    meter.settle(third[0], {"baidu": 1})
    assert meter.hold()[1] == {"baidu"} and meter.used == {"baidu": 2, "zhihu": 1}
    meter.limit("baidu", 5)
    assert meter.hold()[0] == {"baidu"}


def test_a_round_looks_up_what_baidu_has_left_before_it_searches(lab, monkeypatch):
    lab.request.app.state.config.WEB_SEARCH_ENGINE = "smart_search"
    asked = []

    def usage(live=False):
        asked.append(len(lab.searched))
        return {"providers": {"baidu": {"free_allowance": {"allowance": 50, "used_here": 38}}}}

    monkeypatch.setattr(smart_search, "smart_search_usage", usage)
    asyncio.run(_research(lab))
    assert asked == [0] and {s.meter for s in lab.scopes} == {lab.scopes[0].meter}
    assert lab.scopes[0].meter.hold()[0] >= {"baidu"}
    meter = lab.scopes[0].meter
    meter.settle(frozenset({"baidu"}), {"baidu": 2})
    assert "baidu" in meter.hold()[1]


# --- small parts ---------------------------------------------------------------------------------


def test_tidy_section_leaves_code_and_links_alone():
    text = deep.tidy_section("价格 [3, 4]［5］ 见 [2](https://a.example)，`a[9]`\n\n```py\nb[8] = 1\n```\n", "价格", {3, 5})
    assert text == "价格 [3][5] 见 [2](https://a.example)，`a[9]`\n\n```py\nb[8] = 1\n```"


def test_the_questions_take_turns_when_there_are_too_many_queries():
    queries = [deep._query(q, f"{q}{i}") for q in ("q1", "q2", "q3") for i in range(3)]
    assert [q["text"] for q in deep._fair(queries, 4)] == ["q10", "q11", "q20", "q30"]


def test_an_ordinary_answer_carries_nothing_of_it():
    run = desk.new_run(question="问", planner={"model": "m", "name": "m"}, user_message_id="u", message_id="a", web_allowed=True)
    assert "deep" not in run and "deep" not in desk.summary_meta(run)
    run["research"] = {"status": "done", "sources": [{"n": 1, "title": "t", "url": "https://a.example", "excerpt": "x"}]}
    run["answer"]["content"] = "没有引用"
    assert "https://a.example" in desk.stored_content(run)


# ---------------------------------------------------------------------------------------------
# 补查


async def _dig(lab, chat_id, question="q2"):
    """One question looked into again; the run as the page gets it afterwards."""
    started = await api.dig_question(lab.request, chat_id, api.DigForm(question=question), USER)
    assert started["running"] and started["run"]["status"] == "done" and started["run"]["deep"]["dig"]["status"] == "running"
    await _settle(chat_id)
    return (await api.get_answer(chat_id, USER))["run"]


def _sections(text):
    return dict(part.split("\n\n", 1) for part in f"\n{text}".split("\n## ")[1:])


def test_digging_rewrites_one_question_and_leaves_the_rest_to_the_letter(lab):
    async def run():
        lab.gaps = 99  # every question still misses something when the report is written
        chat_id = await _research(lab)
        before = (await api.get_answer(chat_id, USER))["run"]
        sources = len(before["research"]["sources"])
        lab.gaps, lab.calls, asked = 0, [], len(lab.searched)
        after = await _dig(lab, chat_id)
        return before, after, sources, lab.searched[asked:]

    before, after, sources, searched = asyncio.run(run())
    assert [q["status"] for q in before["deep"]["questions"]] == ["thin"] * 3
    dig, deep_run = after["deep"]["dig"], after["deep"]
    assert dig["status"] == "done" and dig["cleared"] and dig["added"] == 4 == dig["found"]
    assert [q["status"] for q in deep_run["questions"]] == ["thin", "done", "thin"]
    # at most 4 searches and 8 pages, and no page is numbered anew
    assert 1 <= len(searched) <= deep.DIG_SEARCHES and len(after["research"]["sources"]) <= sources + deep.DIG_SOURCES
    assert after["research"]["sources"][:sources] == before["research"]["sources"]
    # only that section, the conclusion and what is still open were written
    assert [kind for kind, _, _ in lab.calls if kind in ("section", "summary")] == ["section", "summary"]
    old, new = _sections(before["answer"]["content"]), _sections(after["answer"]["content"])
    assert list(new) == list(old)
    for title in ("标题1", "标题3"):
        assert new[title] == old[title]
    assert "补查于" in new["标题2"] and "标题2" in old["还没查清的"] and "标题2" not in new["还没查清的"]
    assert after["answer"]["endedAt"] >= before["answer"]["endedAt"] and after["status"] == "done"


def test_a_dig_that_finds_nothing_or_fails_changes_nothing(lab):
    async def run():
        lab.gaps = 99
        chat_id = await _research(lab)
        before = (await api.get_answer(chat_id, USER))["run"]
        lab.pages = 0
        empty = await _dig(lab, chat_id)
        lab.pages, lab.search_fails = 3, True
        failed = await _dig(lab, chat_id)
        return before, empty, failed

    before, empty, failed = asyncio.run(run())
    assert empty["deep"]["dig"]["added"] == 0
    for after, status in ((empty, "done"), (failed, "error")):
        assert after["deep"]["dig"]["status"] == status and after["status"] == "done"
        assert after["answer"] == before["answer"] and after["research"] == before["research"]
        assert [q["missing"] for q in after["deep"]["questions"]] == [q["missing"] for q in before["deep"]["questions"]]
        assert after["deep"]["spent"]["searches"] > before["deep"]["spent"]["searches"]
    assert empty["deep"]["questions"][1]["digs"] == 1 == failed["deep"]["questions"][1]["digs"]  # a failed one is not counted
    assert "没搜成" in failed["deep"]["dig"]["error"]


def test_stopping_a_dig_keeps_the_report(lab):
    async def run():
        lab.gaps = 99
        chat_id = await _research(lab)
        before = (await api.get_answer(chat_id, USER))["run"]
        lab.hold = (len(lab.searched), asyncio.Event())
        started = await api.dig_question(lab.request, chat_id, api.DigForm(question="q1"), USER)
        for _ in range(20):
            await asyncio.sleep(0)
        receipt = await api.stop_answer(chat_id, api.StopForm(execution_id=started["run"]["executionId"]), USER)
        return before, receipt

    before, receipt = asyncio.run(run())
    assert receipt["stopped"] and not receipt["running"]
    after = receipt["run"]
    assert after["status"] == "done" and after["deep"]["dig"]["status"] == "stopped" and after["answer"] == before["answer"]


def test_who_may_dig(lab):
    async def run():
        chat_id = await _research(lab)
        refused = []

        async def refuse(question="q2"):
            with pytest.raises(HTTPException) as caught:
                await api.dig_question(lab.request, chat_id, api.DigForm(question=question), USER)
            refused.append(caught.value.status_code)

        await refuse()  # nothing is missing
        await refuse("q9")
        lab.gaps, lab.hold = 99, None
        second = await _research(lab, subject="热泵值不值得装")
        stored = api._stored_run(api._own(second, USER))
        for question in stored["deep"]["questions"]:
            question["digs"] = deep.MAX_DIGS
        api._persist(second, stored)
        chat_id = second
        await refuse()  # as often as it may
        for question in stored["deep"]["questions"]:
            question["digs"] = 0
        stored["deep"]["sections"] = stored["deep"]["sections"][:2]
        api._persist(second, stored)
        await refuse()  # the rest of the report would be lost
        return refused

    assert asyncio.run(run()) == [400, 400, 400, 400]


def test_a_dig_cut_off_by_a_restart_is_shown_as_stopped(lab):
    async def run():
        lab.gaps = 99
        chat_id = await _research(lab)
        stored = api._stored_run(api._own(chat_id, USER))
        deep.begin_dig(stored, "q1")
        api._persist(chat_id, stored)
        return await api.get_answer(chat_id, USER)

    detail = asyncio.run(run())
    assert not detail["running"] and detail["run"]["status"] == "done" and detail["run"]["deep"]["dig"]["status"] == "stopped"


def test_the_card_of_the_old_text_goes_with_it(lab):
    async def run():
        lab.gaps = 99
        chat_id = await _research(lab)
        stored = api._stored_run(api._own(chat_id, USER))
        stored["card"] = {"status": "done", "html": "<p>旧的</p>"}
        api._persist(chat_id, stored)
        return await _dig(lab, chat_id)

    after = asyncio.run(run())
    assert after["card"] is None and after["deep"]["digs"][-1]["card"] is True
