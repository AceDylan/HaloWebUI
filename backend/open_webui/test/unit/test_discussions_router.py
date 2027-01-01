"""讨论台 API on an in-memory chat table with fake model streams."""

import asyncio
import json
import pathlib
import sys
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.models import chats as chats_mod  # noqa: E402
from open_webui.routers import discussions as api  # noqa: E402
from open_webui.utils import chat as chat_utils  # noqa: E402
from open_webui.utils import discussion_room as room  # noqa: E402

USER = SimpleNamespace(id="u1", role="admin")
OTHER = SimpleNamespace(id="u2", role="admin")
MODELS = {m: {"id": m, "name": m} for m in ("a", "b", "c", "hermes-agent")}
ORIGINAL_AFTER_DONE = api._after_done


class _Stream:
    def __init__(self, text, delay=0.0):
        self.text = text
        self.delay = delay

    @property
    def body_iterator(self):
        async def gen():
            for ch in [self.text[i : i + 3] for i in range(0, len(self.text), 3)]:
                if self.delay:
                    await asyncio.sleep(self.delay)
                yield f'data: {json.dumps({"choices": [{"delta": {"content": ch}}]}, ensure_ascii=False)}\n\n'
            yield "data: [DONE]\n\n"

        return gen()


@pytest.fixture
def env(monkeypatch):
    # 结论卡片 (utils/mode_card.py) is AGY's: never designed for real here
    from open_webui.utils import mode_card

    from open_webui.utils import message_card

    async def _no_card(text, **_kw):
        return {"status": "skipped"}

    monkeypatch.setattr(mode_card, "design", _no_card)
    # 参与者复核 has its own tests (test_discussion_room.py); here the calls are the rounds'
    monkeypatch.setenv("HALO_DISCUSS_SIGNOFF", "0")
    monkeypatch.setenv("HALO_DISCUSS_CLARIFY", "0")
    engine = create_engine("sqlite:///:memory:")
    chats_mod.Chat.__table__.create(engine)
    session = sessionmaker(bind=engine)

    @contextmanager
    def get_db():
        with session() as db:
            yield db

    monkeypatch.setattr(chats_mod, "get_db", get_db)
    monkeypatch.setattr(chats_mod.ChatMessages, "upsert_message", lambda **_kwargs: None)

    calls, events, after = [], [], []
    state = {"delay": 0.0, "fail": set()}

    async def fake_completion(request, payload, user, bypass_filter=False):
        model = payload["model"]
        calls.append((model, payload["messages"]))
        if model in state["fail"]:
            raise RuntimeError(f"{model} is down")
        system = payload["messages"][0]["content"]
        if system.startswith("You moderated"):
            return _Stream("## 结论\n用 Postgres。\n## 共识\n- 要备份", state["delay"])
        return _Stream(f"{model} 的观点", state["delay"])

    monkeypatch.setattr(chat_utils, "generate_chat_completion", fake_completion)

    def emitter(user, chat_id, message_id):
        async def emit(event):
            events.append(event)

        return emit

    monkeypatch.setattr(api, "_emitter", emitter)
    monkeypatch.setattr(message_card, "_emitter", lambda user_id, chat_id, message_id: emitter(None, chat_id, message_id))

    async def fake_after_done(request, user, chat_id, ask):
        after.append((chat_id, ask["id"], ask["status"]))

    monkeypatch.setattr(api, "_after_done", fake_after_done)
    # the excluded-model check needs the real helpers; keep them but make hermes recognisable
    request = SimpleNamespace(
        state=SimpleNamespace(MODELS=MODELS, MODELS_AMBIGUOUS=set()),
        app=SimpleNamespace(state=SimpleNamespace(MODELS=MODELS, config=SimpleNamespace())),
    )
    room.LIVE.clear()
    api._recent.clear()
    yield SimpleNamespace(request=request, calls=calls, events=events, after=after, state=state)
    room.LIVE.clear()
    api._recent.clear()
    engine.dispose()


def _create(env, **overrides):
    research = overrides.pop("research", False)
    form = api.CreateForm(
        research=research,
        question=overrides.pop("question", "如何选数据库？"),
        mode=overrides.pop("mode", "roundtable"),
        seats=[api.SeatForm(model=m) for m in overrides.pop("seats", ["a", "b"])],
        rounds=overrides.pop("rounds", 1),
        moderator=overrides.pop("moderator", "c"),
        context=overrides.pop("context", None),
        client_key=overrides.pop("client_key", None),
        blind=overrides.pop("blind", False),
    )
    return api.create_discussion(env.request, form, USER)


def _target(ask):
    return api.StopForm(ask_id=ask["id"], execution_id=ask["executionId"])


def _stop_shown(detail):
    ask = detail["asks"][-1]
    return api.stop(detail["id"], api.StopForm(ask_id=ask["id"], execution_id=ask["executionId"]), USER)


async def _settle(chat_id):
    live = room.LIVE.get(chat_id)
    if live and live.task:
        await live.task
    await asyncio.sleep(0)


def test_create_runs_to_a_conclusion_and_is_listed(env):
    async def scenario():
        detail = await _create(env)
        chat_id = detail["id"]
        assert detail["running"] is True
        assert detail["title"] == "新讨论"
        assert detail["asks"][0]["status"] == "running"
        assert [s["model"] for s in detail["setup"]["seats"]] == ["a", "b"]
        await _settle(chat_id)
        return chat_id

    chat_id = asyncio.run(scenario())
    detail = asyncio.run(api.get_discussion(chat_id, USER))
    ask = detail["asks"][0]
    assert detail["running"] is False
    assert ask["status"] == "done"
    assert [t["content"] for t in ask["turns"]] == ["a 的观点", "b 的观点"]
    assert ask["conclusion"]["content"].startswith("## 结论\n用 Postgres")

    chat = chats_mod.ChatTable().get_chat_by_id(chat_id)
    message = chat.chat["history"]["messages"][ask["id"]]
    assert message["content"] == ask["conclusion"]["content"]  # what the normal chat view shows
    assert message["done"] is True
    assert chat.meta[room.META_KEY]["status"] == "done"
    assert chat.meta[room.META_KEY]["preview"].startswith("用 Postgres")
    assert chat.meta["title_generation"]["auto_generated"] is True
    assert env.after == [(chat_id, ask["id"], "done")]

    listed = asyncio.run(api.list_discussions(USER))["items"]
    assert [item["id"] for item in listed] == [chat_id]
    assert listed[0]["status"] == "done" and listed[0]["mode"] == "roundtable"
    assert asyncio.run(api.list_discussions(OTHER))["items"] == []
    with pytest.raises(HTTPException) as other:
        asyncio.run(api.get_discussion(chat_id, OTHER))
    assert other.value.status_code == 404


def test_hermes_and_bad_setups_are_refused(env):
    with pytest.raises(HTTPException) as hermes:
        asyncio.run(_create(env, seats=["a", "hermes-agent"]))
    assert hermes.value.status_code == 400 and "Hermes" in hermes.value.detail
    with pytest.raises(HTTPException):
        asyncio.run(_create(env, seats=["a"]))
    with pytest.raises(HTTPException):
        asyncio.run(_create(env, question="   "))
    assert chats_mod.ChatTable().get_chats_with_meta_key_by_user_id("u1", room.META_KEY) == []


def test_follow_up_questions_carry_the_earlier_conclusion(env):
    async def scenario():
        detail = await _create(env)
        await _settle(detail["id"])
        env.calls.clear()
        second = await api.ask_again(env.request, detail["id"], api.AskForm(question="那备份呢？"), USER)
        assert [a["status"] for a in second["asks"]] == ["done", "running"]
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    first_turn_prompt = env.calls[0][1][1]["content"]
    assert "Earlier question: 如何选数据库？" in first_turn_prompt and "用 Postgres" in first_turn_prompt
    detail = asyncio.run(api.get_discussion(chat_id, USER))
    first, second = detail["asks"]
    assert second["question"] == "那备份呢？" and second["status"] == "done"
    messages = chats_mod.ChatTable().get_chat_by_id(chat_id).chat["history"]["messages"]
    assert messages[second["userMessageId"]]["parentId"] == first["id"]
    assert second["userMessageId"] in messages[first["id"]]["childrenIds"]
    assert chats_mod.ChatTable().get_chat_by_id(chat_id).chat["history"]["currentId"] == second["id"]


def test_one_question_at_a_time_and_a_cap_per_user(env):
    env.state["delay"] = 0.02

    async def scenario():
        first = await _create(env)
        with pytest.raises(HTTPException) as busy:
            await api.ask_again(env.request, first["id"], api.AskForm(question="再问"), USER)
        assert busy.value.status_code == 409
        second = await _create(env, question="第二个问题")
        with pytest.raises(HTTPException) as cap:
            await _create(env, question="第三个问题")
        assert cap.value.status_code == 429
        await _stop_shown(first)
        await _stop_shown(second)

    asyncio.run(scenario())


def test_interject_stop_then_conclude_and_continue(env):
    env.state["delay"] = 0.03

    async def scenario():
        detail = await _create(env, rounds=2)
        chat_id = detail["id"]
        live = room.LIVE[chat_id]
        for _ in range(200):  # wait for round 2 to be under way
            if live.ask["round"] == 2:
                break
            await asyncio.sleep(0.01)
        assert live.ask["round"] == 2
        said = await api.interject(chat_id, api.InterjectForm(text="预算只有 100 元", **_target(detail["asks"][-1]).model_dump()), USER)
        assert said["interjections"][0]["text"] == "预算只有 100 元"
        stopped = await _stop_shown(detail)
        assert stopped["stopped"] is True
        assert stopped["asks"][0]["status"] == "stopped"
        with pytest.raises(HTTPException):
            await api.interject(chat_id, api.InterjectForm(text="晚了", **_target(detail["asks"][-1]).model_dump()), USER)
        return chat_id

    chat_id = asyncio.run(scenario())
    env.state["delay"] = 0.0
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert [t["status"] for t in ask["turns"] if t["round"] == 1] == ["done", "done"]
    assert {t["status"] for t in ask["turns"] if t["round"] == 2} == {"stopped"}

    async def conclude():
        await api.conclude_now(env.request, chat_id, _target(ask), USER)
        await _settle(chat_id)

    asyncio.run(conclude())
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert ask["status"] == "done" and ask["conclusion"]["content"].startswith("## 结论")
    moderator_prompt = env.calls[-1][1][1]["content"]
    assert "预算只有 100 元" in moderator_prompt

    async def more():
        await api.continue_discussion(env.request, chat_id, _target(ask), USER)
        await _settle(chat_id)

    asyncio.run(more())
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert ask["status"] == "done"
    # the stopped round 2 is run again in full, then a fresh conclusion
    assert [(t["round"], t["status"]) for t in ask["turns"]] == [(1, "done"), (1, "done"), (2, "done"), (2, "done")]
    assert ask["previousConclusions"]


def test_a_card_raised_at_a_turn_is_kept_with_it_once(env):
    env.state["delay"] = 0.03

    async def scenario():
        detail = await _create(env, rounds=2)
        chat_id = detail["id"]
        live = room.LIVE[chat_id]
        for _ in range(200):
            if live.ask["turns"]:
                break
            await asyncio.sleep(0.01)
        turn = live.ask["turns"][0]["id"]
        target = _target(detail["asks"][-1]).model_dump()

        def form(**more):
            return api.InterjectForm(**{"text": "没说服我", "turn_id": turn, "card": "doubt", **target, **more})

        await api.interject(chat_id, form(), USER)
        await api.interject(chat_id, form(), USER)  # two devices, a double tap
        await api.interject(chat_id, form(card="source", text="要出处"), USER)
        said = (await api.interject(chat_id, form(card=None, turn_id=None, text="打字说的"), USER))["interjections"]
        assert [(n.get("turnId"), n.get("card"), n["text"]) for n in said] == [
            (turn, "doubt", "没说服我"),
            (turn, "source", "要出处"),
            (None, None, "打字说的"),
        ]
        assert "turnId" not in said[2]  # typed ones are what they always were
        with pytest.raises(HTTPException) as cap:
            await api.interject(chat_id, form(turn_id="r9-s9"), USER)
        assert cap.value.status_code == 400
        with pytest.raises(ValueError):
            form(card="bet")
        for n in range(room.MAX_INTERJECTIONS - 3):
            await api.interject(chat_id, form(card=None, text=f"补充 {n}"), USER)
        with pytest.raises(HTTPException) as cap:
            await api.interject(chat_id, form(turn_id=live.ask["turns"][1]["id"]), USER)
        assert cap.value.status_code == 400  # one allowance for both
        await _stop_shown(detail)
        return chat_id

    chat_id = asyncio.run(scenario())
    kept = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]["interjections"]
    assert kept[0]["card"] == "doubt" and kept[0]["turnId"]


def test_a_blind_pick_is_kept_once_and_the_list_names_no_one_before_it(env):
    async def scenario():
        detail = await _create(env, mode="compare", blind=True)
        await _settle(detail["id"])
        return detail

    detail = asyncio.run(scenario())
    chat_id, ask = detail["id"], detail["asks"][0]
    assert ask["blind"] is True and detail["picks"] == {}

    def row():
        return asyncio.run(api.list_discussions(USER))["items"][0]

    assert row()["covered"] is True and "blind" not in row()

    def pick(what, ask_id=ask["id"]):
        return asyncio.run(api.keep_pick(chat_id, api.PickForm(ask_id=ask_id, pick=what), USER))

    for what, ask_id, status in (("s9", ask["id"], 400), ("s1", "nobody", 404)):
        with pytest.raises(HTTPException) as cap:
            pick(what, ask_id)
        assert cap.value.status_code == status
    first = pick("s1")
    assert first["pick"] == "s1"
    assert pick("s2") == first  # another device, a moment later
    assert asyncio.run(api.get_discussion(chat_id, USER))["picks"] == {ask["id"]: first}
    assert "covered" not in row()


def test_where_one_stands_in_a_debate_is_kept_before_and_after_it(env):
    async def scenario():
        detail = await _create(env, mode="debate")
        early = await api.keep_side(detail["id"], api.SideForm(ask_id=detail["asks"][0]["id"], when="before", side="unsure"), USER)
        await _settle(detail["id"])
        return detail, early

    detail, early = asyncio.run(scenario())
    chat_id, ask_id = detail["id"], detail["asks"][0]["id"]
    assert detail["sides"] == {} and early["before"] == "unsure"

    def side(**form):
        return asyncio.run(api.keep_side(chat_id, api.SideForm(**{"ask_id": ask_id, "when": "after", "side": "con", **form}), USER))

    for form, status in (({"when": "before"}, 409), ({"by": "s9"}, 400), ({"ask_id": "nobody"}, 404)):
        with pytest.raises(HTTPException) as cap:
            side(**form)
        assert cap.value.status_code == status
    assert side()["after"] == "con"
    moved = side(by="s2")
    assert {k: moved[k] for k in ("before", "after", "by")} == {"before": "unsure", "after": "con", "by": "s2"}
    assert asyncio.run(api.get_discussion(chat_id, USER))["sides"] == {ask_id: moved}
    # not moved after all: nobody did it
    assert "by" not in side(side="unsure", by="s2")


def test_one_who_took_no_side_first_is_not_asked_again_and_other_formats_have_none(env):
    async def scenario(mode):
        detail = await _create(env, mode=mode)
        await _settle(detail["id"])
        return detail

    for mode, status in (("debate", 409), ("roundtable", 404)):
        detail = asyncio.run(scenario(mode))
        with pytest.raises(HTTPException) as cap:
            asyncio.run(api.keep_side(detail["id"], api.SideForm(ask_id=detail["asks"][0]["id"], when="after", side="pro"), USER))
        assert cap.value.status_code == status


@pytest.mark.parametrize("extra", [{}, {"mode": "roundtable", "blind": True}, {"mode": "compare"}])
def test_other_discussions_are_never_covered(env, extra):
    async def scenario():
        detail = await _create(env, **extra)
        await _settle(detail["id"])
        return detail

    detail = asyncio.run(scenario())
    assert "blind" not in detail["asks"][0]
    assert "covered" not in asyncio.run(api.list_discussions(USER))["items"][0]
    with pytest.raises(HTTPException) as cap:
        asyncio.run(api.keep_pick(detail["id"], api.PickForm(ask_id=detail["asks"][0]["id"], pick="s1"), USER))
    assert cap.value.status_code == 404


def test_a_question_cut_off_by_a_restart_reads_as_interrupted(env):
    async def scenario():
        detail = await _create(env)
        await _settle(detail["id"])
        return detail

    detail = asyncio.run(scenario())
    chat_id, ask_id = detail["id"], detail["asks"][0]["id"]
    table = chats_mod.ChatTable()
    message = table.get_chat_by_id(chat_id).chat["history"]["messages"][ask_id]
    ask = message[room.MESSAGE_KEY]
    ask["status"] = "running"
    ask["turns"][0]["status"] = "streaming"
    api._persist_ask(chat_id, ask, api._setup_of(table.get_chat_by_id(chat_id)))
    assert table.get_chat_by_id(chat_id).meta[room.META_KEY]["status"] == "running"
    # the list (and the sidebar count) does not take it for a live one
    listed = asyncio.run(api.list_discussions(USER))["items"][0]
    assert listed["status"] == "interrupted" and listed["running"] is False
    again = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert again["status"] == "interrupted"
    assert again["turns"][0]["status"] == "stopped"


def test_delete(env):
    async def scenario():
        detail = await _create(env)
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    assert asyncio.run(api.delete_discussion(chat_id, USER)) == {"ok": True}
    assert chats_mod.ChatTable().get_chat_by_id(chat_id) is None


def test_after_done_titles_and_files_the_discussion(env, monkeypatch):
    from open_webui.routers import tasks as tasks_router
    from open_webui.utils import folder_assignment

    titles, folders, emitted = [], [], []

    async def fake_title(request, form, user):
        titles.append(form)
        return {"choices": [{"message": {"content": '{"title": "数据库选型讨论"}'}}]}

    async def fake_assign(**kwargs):
        folders.append(kwargs)
        return folder_assignment.FolderAssignmentResult("assigned", changed=True, folder_id="f1", folder_name="技术")

    monkeypatch.setattr(tasks_router, "generate_title", fake_title)
    monkeypatch.setattr(folder_assignment, "assign_chat_folder", fake_assign)

    def emitter(user, chat_id, message_id):
        async def emit(event):
            emitted.append(event)

        return emit

    monkeypatch.setattr(api, "_emitter", emitter)
    # the fixture replaced _after_done for the run itself; call the original afterwards
    env.request.app.state.config = SimpleNamespace(ENABLE_TITLE_GENERATION=True, ENABLE_FOLDER_AUTO_ASSIGNMENT=True)

    async def scenario():
        detail = await _create(env)
        await _settle(detail["id"])
        ask = (await api.get_discussion(detail["id"], USER))["asks"][0]
        await ORIGINAL_AFTER_DONE(env.request, USER, detail["id"], ask)
        return detail["id"]

    chat_id = asyncio.run(scenario())
    assert titles and titles[0]["model"] == "c"
    assert titles[0]["messages"][0] == {"role": "user", "content": "如何选数据库？"}
    assert titles[0]["messages"][1]["content"] == "用 Postgres。"
    assert chats_mod.ChatTable().get_chat_by_id(chat_id).title == "数据库选型讨论"
    assert folders and folders[0]["user_message_count"] == 1 and folders[0]["title"] == "数据库选型讨论"
    kinds = [e["type"] for e in emitted]
    assert "chat:title" in kinds
    meta = next(e for e in emitted if e["type"] == "discuss" and e["data"]["kind"] == "meta")
    assert meta["data"]["folderId"] == "f1" and meta["data"]["title"] == "数据库选型讨论"


def test_after_done_falls_back_to_the_question_when_the_title_model_fails(env, monkeypatch):
    from open_webui.routers import tasks as tasks_router

    async def broken_title(request, form, user):
        raise RuntimeError("External task model required for this session")

    monkeypatch.setattr(tasks_router, "generate_title", broken_title)
    env.request.app.state.config = SimpleNamespace(ENABLE_TITLE_GENERATION=True, ENABLE_FOLDER_AUTO_ASSIGNMENT=False)

    async def scenario():
        detail = await _create(env, question="请帮我比较 Postgres 和 MySQL")
        await _settle(detail["id"])
        ask = (await api.get_discussion(detail["id"], USER))["asks"][0]
        await ORIGINAL_AFTER_DONE(env.request, USER, detail["id"], ask)
        return detail["id"]

    chat_id = asyncio.run(scenario())
    title = chats_mod.ChatTable().get_chat_by_id(chat_id).title
    assert title and title != "新讨论" and "Postgres" in title



def test_research_and_retry_through_the_api(env, monkeypatch):
    async def fake_search(request, user, moderator, question, history, **kwargs):
        assert kwargs["budget"] == room.RESEARCH_BUDGET_SECONDS
        await kwargs["on_progress"]({"found": 1})
        return {"queries": ["q1"], "docs": [{"url": "https://x.example", "title": "X", "content": "资料正文" * 40}]}

    monkeypatch.setattr(api, "_search", fake_search)
    env.state["fail"] = {"b"}

    async def scenario():
        detail = await _create(env, research=True)
        assert detail["setup"]["research"] is True
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert ask["research"]["status"] == "done" and ask["research"]["sources"][0]["url"] == "https://x.example"
    assert ask["research"]["found"] == 1
    assert [t["status"] for t in ask["turns"]] == ["done", "error"]
    assert ask["status"] == "done"
    with pytest.raises(HTTPException):
        asyncio.run(api.retry_turn(env.request, chat_id, api.RetryForm(turn="r1-s1"), USER))  # already done

    env.state["fail"] = set()
    env.calls.clear()

    async def retry():
        await api.retry_turn(env.request, chat_id, api.RetryForm(turn="r1-s2"), USER)
        await _settle(chat_id)

    asyncio.run(retry())
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert [t["status"] for t in ask["turns"]] == ["done", "done"]
    assert [model for model, _ in env.calls] == ["b", "c"]  # the seat, then the moderator
    assert "[1] X — https://x.example" in env.calls[0][1][1]["content"]
    assert ask["previousConclusions"]
    listed = asyncio.run(api.list_discussions(USER))["items"]
    assert listed[0]["research"] is True


def test_search_builds_one_evidence_pack(env, monkeypatch):
    from open_webui.routers import retrieval, tasks as tasks_router

    searched, followups = [], []

    async def fake_queries(request, form, user):
        assert form["type"] == "web_search" and form["model"] == "c"
        return {"choices": [{"message": {"content": '{"queries": ["postgres 优缺点", "mongodb 优缺点", "第三个", "第四个"]}'}}]}

    async def fake_followup(request, form, user):
        followups.append(form)
        # an already-run query is dropped, the new ones are run
        return {"choices": [{"message": {"content": '{"queries": ["第三个", "postgres 18 发布日期", "x", "y"]}'}}]}

    async def fake_web(request, form, user=None):
        searched.append(form.query)
        if form.query.startswith("mongodb"):
            raise RuntimeError("engine down")
        return {"docs": [{"content": "正文", "metadata": {"source": f"https://{len(searched)}.example", "title": "P"}}]}

    monkeypatch.setattr(tasks_router, "generate_queries", fake_queries)
    monkeypatch.setattr(tasks_router, "generate_followup_queries", fake_followup)
    monkeypatch.setattr(retrieval, "process_web_search", fake_web)
    env.request.app.state.config = SimpleNamespace(ENABLE_WEB_SEARCH=True)
    out = asyncio.run(api._search(env.request, USER, "c", "选数据库", []))
    assert searched[:3] == ["postgres 优缺点", "mongodb 优缺点", "第三个"]  # at most three
    assert searched[3:] == ["postgres 18 发布日期", "x"]  # then at most two for what is missing
    assert out["queries"] == ["postgres 优缺点", "mongodb 优缺点", "第三个", "postgres 18 发布日期", "x"]
    assert [d["url"] for d in out["docs"]] == ["https://1.example", "https://3.example", "https://4.example", "https://5.example"]
    assert followups[0]["question"] == "选数据库" and followups[0]["asked"] == ["postgres 优缺点", "mongodb 优缺点", "第三个"]
    assert "[1] P — https://1.example" in followups[0]["notes"]

    # the follow-up finds nothing missing (or fails): only the first pass
    async def nothing_missing(request, form, user):
        return {"choices": [{"message": {"content": '{"queries": []}'}}]}

    monkeypatch.setattr(tasks_router, "generate_followup_queries", nothing_missing)
    searched.clear()
    asyncio.run(api._search(env.request, USER, "c", "选数据库", []))
    assert searched == ["postgres 优缺点", "mongodb 优缺点", "第三个"]

    # the query writer says a search cannot help: no search at all
    async def no_queries(request, form, user):
        return {"choices": [{"message": {"content": '{"queries": []}'}}]}

    monkeypatch.setattr(tasks_router, "generate_queries", no_queries)
    searched.clear()
    assert asyncio.run(api._search(env.request, USER, "c", "写一首春天的诗", [])) == {"queries": [], "docs": [], "skipped": True}
    assert searched == []

    async def broken_queries(request, form, user):
        raise RuntimeError("no task model")

    async def all_down(request, form, user=None):
        searched.append(form.query)
        raise RuntimeError("engine down")

    monkeypatch.setattr(tasks_router, "generate_queries", broken_queries)
    monkeypatch.setattr(tasks_router, "generate_followup_queries", broken_queries)
    monkeypatch.setattr(retrieval, "process_web_search", all_down)
    searched.clear()
    with pytest.raises(ValueError, match="engine down"):
        asyncio.run(api._search(env.request, USER, "c", "选数据库", []))
    assert searched == ["选数据库"]  # the question itself when no queries could be made
    env.request.app.state.config = SimpleNamespace(ENABLE_WEB_SEARCH=False)
    with pytest.raises(ValueError, match="关闭"):
        asyncio.run(api._search(env.request, USER, "c", "选数据库", []))


def test_how_much_is_searched_follows_the_question(env, monkeypatch):
    """One plain fact stops at one query when its pages answer it; links are read first."""
    from open_webui.routers import retrieval, tasks as tasks_router

    searched, pages, written = [], 2, ["q1", "q2", "q3"]

    async def fake_queries(request, form, user):
        return {"choices": [{"message": {"content": json.dumps({"queries": written})}}]}

    async def fake_followup(request, form, user):
        searched.append("(second look)")
        return {"choices": [{"message": {"content": '{"queries": []}'}}]}

    async def fake_web(request, form, user=None):
        searched.append(form.query)
        return {"docs": [{"content": "杭州今天多云 " * 60, "metadata": {"source": f"https://{form.query[-2:]}{i}.example"}}
                         for i in range(pages)]}

    monkeypatch.setattr(tasks_router, "generate_queries", fake_queries)
    monkeypatch.setattr(tasks_router, "generate_followup_queries", fake_followup)
    monkeypatch.setattr(retrieval, "process_web_search", fake_web)
    env.request.app.state.config = SimpleNamespace(ENABLE_WEB_SEARCH=True)

    def search(question):
        searched.clear()
        return asyncio.run(api._search(env.request, USER, "c", question, []))

    out = search("杭州今天天气")
    assert searched == ["q1"] and out["queries"] == ["q1"] and len(out["docs"]) == 2
    pages = 1  # too little: the rest and the second look after all
    out = search("杭州今天天气")
    assert searched == ["q1", "q2", "q3", "(second look)"] and len(out["docs"]) == 3
    search("对比杭州和苏州")
    assert searched == ["q1", "q2", "q3", "(second look)"]

    written = []  # nothing to look up, except the page the question points at
    out = search("总结 https://example.com/a")
    assert searched[0] == "https://example.com/a" and out["docs"]


def test_lookup_runs_the_seats_queries(env, monkeypatch):
    from open_webui.routers import retrieval

    async def fake_web(request, form, user=None):
        if form.query == "bad":
            raise RuntimeError("engine down")
        return {"docs": [{"content": "正文", "metadata": {"source": "https://l.example", "title": "L"}}]}

    monkeypatch.setattr(retrieval, "process_web_search", fake_web)
    out = asyncio.run(api._lookup(env.request, USER, ["q1", "bad"]))
    assert out == {"queries": ["q1", "bad"], "docs": [{"url": "https://l.example", "title": "L", "content": "正文"}]}
    with pytest.raises(ValueError, match="engine down"):
        asyncio.run(api._lookup(env.request, USER, ["bad"]))


def test_search_followup_timeout_keeps_first_round_docs_and_cancels_hanging_query(env, monkeypatch):
    from open_webui.routers import retrieval, tasks as tasks_router

    cancelled = []

    async def fake_queries(request, form, user):
        return {"choices": [{"message": {"content": '{"queries": ["r1"]}'}}]}

    async def fake_followup(request, form, user):
        return {"choices": [{"message": {"content": '{"queries": ["r2-ok", "r2-hang"]}'}}]}

    async def fake_web(request, form, user=None):
        if form.query == "r2-hang":
            try:
                await asyncio.sleep(60)
            except asyncio.CancelledError:
                cancelled.append(form.query)
                raise
        return {"docs": [{"content": form.query, "metadata": {"source": f"https://{form.query}.example", "title": form.query}}]}

    monkeypatch.setattr(tasks_router, "generate_queries", fake_queries)
    monkeypatch.setattr(tasks_router, "generate_followup_queries", fake_followup)
    monkeypatch.setattr(retrieval, "process_web_search", fake_web)
    monkeypatch.setattr(api, "FOLLOWUP_QUERY_TIMEOUT_SECONDS", 0.05)
    env.request.app.state.config = SimpleNamespace(ENABLE_WEB_SEARCH=True)

    out = asyncio.run(api._search(env.request, USER, "c", "dnf怀旧服", []))
    assert out["queries"] == ["r1", "r2-ok", "r2-hang"]
    assert [d["url"] for d in out["docs"]] == ["https://r1.example", "https://r2-ok.example"]
    assert cancelled == ["r2-hang"]

    # When every query times out, _search raises ValueError naming the timeout.
    async def all_hang(request, form, user=None):
        await asyncio.sleep(60)

    async def no_followup(request, form, user):
        return {"choices": [{"message": {"content": '{"queries": []}'}}]}

    monkeypatch.setattr(tasks_router, "generate_followup_queries", no_followup)
    monkeypatch.setattr(retrieval, "process_web_search", all_hang)
    monkeypatch.setattr(api, "QUERY_TIMEOUT_SECONDS", 0.05)
    with pytest.raises(ValueError, match="超时"):
        asyncio.run(api._search(env.request, USER, "c", "dnf怀旧服", []))


def _query_response(*queries):
    return {"choices": [{"message": {"content": json.dumps({"queries": queries})}}]}


def _web_response(*urls):
    return {"docs": [{"content": "资料正文", "metadata": {"source": url}} for url in urls]}


@pytest.fixture
def budget_search(env, monkeypatch):
    from open_webui.routers import retrieval, tasks as tasks_router

    async def first(request, form, user):
        return _query_response("首轮")

    async def complete(request, form, user):
        return _query_response()

    async def web(request, form, user):
        return _web_response("https://first.example")

    async def search(*, budget=135, write=first, followup=complete, search_web=web, on_progress=None, question="选数据库"):
        monkeypatch.setattr(tasks_router, "generate_queries", write)
        monkeypatch.setattr(tasks_router, "generate_followup_queries", followup)
        monkeypatch.setattr(retrieval, "process_web_search", search_web)
        return await api._search(env.request, USER, "c", question, [], budget=budget, on_progress=on_progress)

    return search


def test_budgeted_search_falls_back_to_question_when_query_writer_times_out(budget_search, monkeypatch):
    async def blocked_writer(request, form, user):
        await asyncio.Event().wait()

    monkeypatch.setattr(api, "QUERY_WRITE_TIMEOUT_SECONDS", 0.02)

    async def scenario():
        loop = asyncio.get_running_loop()
        started = loop.time()
        result = await budget_search(budget=2, write=blocked_writer, question="数据库" * 80)
        assert loop.time() - started < 2
        assert result["queries"] == [("数据库" * 80)[:200]]
        assert result["docs"][0]["url"] == "https://first.example"
        assert "生成搜索词超时，已按原问题搜索" in result["note"]

    asyncio.run(scenario())


def test_budget_exhausted_before_first_search_never_sends_a_query(budget_search, monkeypatch):
    async def blocked_writer(request, form, user):
        await asyncio.Event().wait()

    async def no_search(*args, **kwargs):
        pytest.fail("the query budget has already expired")

    monkeypatch.setattr(api, "_run_queries", no_search)
    for budget in (0, 0.02):
        with pytest.raises(ValueError, match="超时"):
            asyncio.run(budget_search(budget=budget, write=blocked_writer))


@pytest.mark.parametrize("blocked_stage", ["writer", "search"])
def test_budgeted_followup_timeout_keeps_first_batch(budget_search, monkeypatch, blocked_stage):
    cancelled = []

    async def hang():
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.append(blocked_stage)

    async def followup(request, form, user):
        if blocked_stage == "writer":
            await hang()
        return _query_response("第二轮")

    async def web(request, form, user):
        if form.query == "第二轮":
            await hang()
        return _web_response("https://first.example")

    monkeypatch.setattr(api, "FOLLOWUP_MIN_SECONDS", 0)
    monkeypatch.setattr(api, "FOLLOWUP_WRITE_TIMEOUT_SECONDS", 0.02)
    monkeypatch.setattr(api, "FOLLOWUP_QUERY_TIMEOUT_SECONDS", 0.02)

    async def scenario():
        loop = asyncio.get_running_loop()
        started = loop.time()
        result = await budget_search(budget=2, followup=followup, search_web=web)
        assert loop.time() - started < 2
        assert [doc["url"] for doc in result["docs"]] == ["https://first.example"]
        assert "超时" in result["note"]
        assert len(result["note"]) <= 120
        assert cancelled == [blocked_stage]

    asyncio.run(scenario())


def test_budgeted_search_skips_followup_writer_when_time_is_short(budget_search):
    async def no_followup(request, form, user):
        pytest.fail("too little time remains even to write follow-up queries")

    result = asyncio.run(budget_search(budget=10, followup=no_followup))
    assert result["docs"][0]["url"] == "https://first.example"
    assert result["note"] == "时间不够，跳过二次补查"


@pytest.mark.parametrize("late_stage", ["writer", "progress"])
def test_budgeted_search_checks_time_again_before_second_batch(budget_search, monkeypatch, late_stage):
    async def scenario():
        loop = asyncio.get_running_loop()
        clock = loop.time
        elapsed = 0
        with monkeypatch.context() as patch:
            patch.setattr(loop, "time", lambda: clock() + elapsed)

            async def followup(request, form, user):
                nonlocal elapsed
                if late_stage == "writer":
                    elapsed = 134.5
                return _query_response("第二轮")

            async def report(event):
                nonlocal elapsed
                if late_stage == "progress" and "第二轮" in event.get("queries", []):
                    elapsed = 135

            async def web(request, form, user):
                assert form.query == "首轮"
                return _web_response("https://first.example")

            result = await budget_search(followup=followup, search_web=web, on_progress=report)
        assert result["queries"] == ["首轮"]
        assert result["note"] == "时间不够，跳过二次补查"

    asyncio.run(scenario())


def test_budgeted_search_reports_each_batch_and_tolerates_progress_errors(budget_search):
    seen = []

    async def followup(request, form, user):
        return _query_response("补查", "失败")

    async def web(request, form, user):
        if form.query == "首轮":
            return _web_response("https://a.example", " https://a.example ", " ")
        if form.query == "失败":
            raise RuntimeError("engine down")
        return _web_response("https://a.example", "https://b.example")

    async def report(event):
        seen.append(event)
        raise RuntimeError("socket unavailable")

    result = asyncio.run(budget_search(followup=followup, search_web=web, on_progress=report))
    assert seen == [{"queries": ["首轮"]}, {"found": 1}, {"queries": ["首轮", "补查", "失败"]}, {"found": 2}]
    assert result["note"] == "1 个搜索词失败，已用查到的资料"
    legacy = asyncio.run(budget_search(budget=None, followup=followup, search_web=web))
    assert legacy == {"queries": result["queries"], "docs": result["docs"]}


def test_slow_progress_does_not_discard_documents_when_budget_expires(budget_search):
    async def report(event):
        if "found" in event:
            await asyncio.Event().wait()

    async def scenario():
        result = await asyncio.wait_for(budget_search(budget=0.1, on_progress=report), timeout=2)
        assert result["docs"][0]["url"] == "https://first.example"

    asyncio.run(scenario())


@pytest.mark.parametrize("stage", ["search", "progress"])
def test_search_does_not_swallow_cancellation(budget_search, stage):
    async def web(request, form, user):
        if stage == "search":
            raise asyncio.CancelledError
        return _web_response("https://first.example")

    async def report(event):
        if stage == "progress":
            raise asyncio.CancelledError

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(budget_search(search_web=web, on_progress=report))


@pytest.mark.parametrize("raw", [False, True])
def test_attachments_are_checked_read_and_passed_on(env, monkeypatch, tmp_path, raw):
    from open_webui.models import files as files_mod
    from open_webui.utils import chat_image_refs

    store = {
        "img": SimpleNamespace(id="img", user_id="u1", filename="cat.png", meta={"content_type": "image/png", "name": "cat.png", "size": 10}, data={}),
        "doc": SimpleNamespace(id="doc", user_id="u1", filename="plan.txt", meta={"content_type": "text/plain", "name": "plan.txt"}, data={"content": "预算十万" * 5000}),
        "theirs": SimpleNamespace(id="theirs", user_id="u2", filename="x.txt", meta={}, data={}),
    }
    if raw:
        path = tmp_path / "plan.txt"
        path.write_text(store["doc"].data["content"], encoding="utf-8")
        store["doc"].data = {}
        store["doc"].path = str(path)
    monkeypatch.setattr(files_mod.Files, "get_file_by_id", lambda file_id: store.get(file_id))
    monkeypatch.setattr(chat_image_refs, "materialize_image_url_for_openai", lambda url, **kw: "data:image/png;base64,QUJD")

    member = SimpleNamespace(id="u1", role="user")
    with pytest.raises(HTTPException) as other:
        api._load_files(["theirs"], member)  # someone else's file (an admin may read any file)
    assert other.value.status_code == 404
    with pytest.raises(HTTPException):
        api._load_files(["img", "doc", "a", "b", "c"], USER)

    async def scenario():
        form = api.CreateForm(question="看看这个方案", seats=[api.SeatForm(model="a"), api.SeatForm(model="b")], rounds=1, moderator="c", files=["img", "doc"])
        detail = await api.create_discussion(env.request, form, USER)
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert [(f["id"], f["type"]) for f in ask["files"]] == [("img", "image"), ("doc", "file")]
    assert len(ask["files"][1]["text"]) == room.FILE_TEXT_CHARS
    first = env.calls[0][1][1]["content"]
    assert isinstance(first, list) and first[1]["image_url"]["url"] == "data:image/png;base64,QUJD"
    assert "Attached file «plan.txt»" in first[0]["text"]
    message = chats_mod.ChatTable().get_chat_by_id(chat_id).chat["history"]["messages"][ask["userMessageId"]]
    assert [f["type"] for f in message["files"]] == ["image", "file"]
    assert message["files"][0]["url"] == "/api/v1/files/img/content"


def test_create_keeps_the_conversation_it_was_started_from(env):
    async def scenario():
        detail = await _create(env, context={"text": "用户：去哪玩？", "title": "旅行", "chat_id": "c-1"})
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert ask["context"] == {"text": "用户：去哪玩？", "title": "旅行", "chatId": "c-1"}


def test_one_question_never_becomes_two_discussions(env):
    env.state["delay"] = 0.02

    async def scenario():
        first = await _create(env, client_key="k1")
        # the response was lost and the page sends the same request again
        again = await _create(env, client_key="k1")
        assert again["id"] == first["id"] and again["deduplicated"] is True
        # a second tab or a double tap: a fresh key, the same question and seats
        twin = await _create(env, client_key="k2")
        assert twin["id"] == first["id"] and twin["deduplicated"] is True
        # another question is another discussion
        other = await _create(env, question="另一个问题", client_key="k3")
        assert other["id"] != first["id"] and "deduplicated" not in other
        await _settle(first["id"])
        await _settle(other["id"])
        return first["id"]

    asyncio.run(scenario())
    assert len(chats_mod.ChatTable().get_chats_with_meta_key_by_user_id("u1", room.META_KEY)) == 2


def test_after_a_failure_the_same_question_starts_afresh(env):
    env.state["fail"] = {"a", "b"}

    async def scenario():
        first = await _create(env, client_key="k1")
        await _settle(first["id"])
        env.state["fail"] = set()
        second = await _create(env, client_key="k2")
        await _settle(second["id"])
        return first, second

    first, second = asyncio.run(scenario())
    assert second["id"] != first["id"]


def test_resume_http_requires_both_identifiers_before_any_work(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[api.get_verified_user] = lambda: USER
    monkeypatch.setattr(api, "_own", lambda *args: pytest.fail("invalid body entered the handler"))
    with TestClient(app) as client:
        for body in (None, {}, {"ask_id": "a"}, {"execution_id": "e"}):
            assert client.post("/c/resume", json=body).status_code == 422


def test_resume_picks_a_failed_question_up(env):
    env.state["fail"] = {"c"}

    async def scenario():
        detail = await _create(env)
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert ask["status"] == "done"  # the moderator failed, a seat wrote the conclusion
    assert ask["conclusion"]["standIn"]["for"] == "c"

    env.state["fail"] = {"a", "b", "c"}
    with pytest.raises(HTTPException) as finished:
        asyncio.run(api.resume_discussion(env.request, chat_id, _target(ask), USER))
    assert finished.value.status_code == 400

    async def broken_then_resumed():
        detail = await _create(env, question="全挂了怎么办")
        await _settle(detail["id"])
        failed = (await api.get_discussion(detail["id"], USER))["asks"][0]
        assert failed["status"] == "error" and "第一轮" in failed["error"]
        env.state["fail"] = set()
        # An older question and an older execution of the same question must never start the latest.
        for ask_id, execution_id in ((ask["id"], ask["executionId"]), (failed["id"], "older-attempt")):
            with pytest.raises(HTTPException) as conflict:
                await api.resume_discussion(env.request, detail["id"], api.StopForm(
                    ask_id=ask_id, execution_id=execution_id), USER)
            assert conflict.value.status_code == 409
            assert detail["id"] not in api.LIVE
            assert (await api.get_discussion(detail["id"], USER))["asks"][0] == failed
        await api.resume_discussion(env.request, detail["id"], _target(failed), USER)
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(broken_then_resumed())
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert ask["status"] == "done"
    assert [(t["id"], t["status"]) for t in ask["turns"]] == [("r1-s1", "done"), ("r1-s2", "done")]


# --- 派发方式「讨论」: a chat message becomes a discussion, its conclusion comes back -------------


def _discuss_first(env, **kwargs) -> str:
    async def scenario():
        detail = await _create(env, **kwargs)
        await _settle(detail["id"])
        return detail["id"]

    return asyncio.run(scenario())


def _origin_chat(title="新对话"):
    """A Hermes chat as the page leaves it on send: the message and the reply to fill."""
    messages = {
        "q0": {"id": "q0", "parentId": None, "childrenIds": ["r0"], "role": "user", "content": "我们要做一个记账 App"},
        "r0": {"id": "r0", "parentId": "q0", "childrenIds": ["q1"], "role": "assistant", "content": "好的，先定数据存储。", "model": "hermes-agent", "done": True},
        "q1": {"id": "q1", "parentId": "r0", "childrenIds": ["r1"], "role": "user", "content": "该用 Postgres 还是 SQLite？"},
        "r1": {"id": "r1", "parentId": "q1", "childrenIds": [], "role": "assistant", "content": "", "model": "hermes-agent", "done": False},
    }
    chat = chats_mod.ChatTable().insert_new_chat(
        "u1", chats_mod.ChatForm(chat={"title": title, "models": ["hermes-agent"], "history": {"messages": messages, "currentId": "r1"}})
    )
    return chat.id


def _dispatch_form():
    return {
        "messages": [
            {"role": "system", "content": "你是 Hermes"},
            {"role": "user", "content": "我们要做一个记账 App"},
            {"role": "assistant", "content": "好的，先定数据存储。"},
            {"role": "user", "content": "该用 Postgres 还是 SQLite？"},
        ],
        "hermes_options": {"dispatch": "discuss"},
    }


def _run_dispatch(env, monkeypatch, chat_id, metadata_extra=None):
    from open_webui.utils import mode_dispatch, team_chats

    jobs, emitted = [], []

    async def emitter(event):
        emitted.append(event)

    async def no_folder(*args, **kwargs):
        return None

    from open_webui import tasks

    real_create_task = tasks.create_task

    def create_task(coro, id=None, **kwargs):
        if id != chat_id:  # the discussion's own task runs as usual
            return real_create_task(coro, id=id, **kwargs)
        jobs.append(coro)
        return "task-1", None

    monkeypatch.setattr("open_webui.socket.main.get_event_emitter", lambda metadata, **kwargs: emitter)
    monkeypatch.setattr(tasks, "create_task", create_task)
    monkeypatch.setattr(team_chats, "sort_into_folder", no_folder)
    metadata = {"chat_id": chat_id, "message_id": "r1", **(metadata_extra or {})}

    async def scenario():
        out = await mode_dispatch.run_mode_dispatch(env.request, _dispatch_form(), USER, metadata, "hermes-agent", "discuss")
        assert out == {"status": True, "task_id": "task-1"}
        await jobs[0]
        reply = chats_mod.ChatTable().get_chat_by_id(chat_id).chat["history"]["messages"]["r1"]
        run_chat_id = (reply.get("mode_dispatch") or {}).get("chat_id")
        if run_chat_id:
            await _settle(run_chat_id)
        from open_webui.utils.mode_chats import _metadata_tasks
        if _metadata_tasks:
            await asyncio.gather(*list(_metadata_tasks))
        return reply, run_chat_id

    reply, run_chat_id = asyncio.run(scenario())
    return reply, run_chat_id, emitted


def test_a_chat_message_becomes_a_discussion_its_moderator_sets(env, monkeypatch):
    from open_webui.routers import tasks
    async def title(*args):
        return {"choices": [{"message": {"content": '{"title":"数据库选择建议"}'}}]}
    monkeypatch.setattr(tasks, "generate_title", title)
    # the user's last discussion: b and a in one round of 各自回答, c presiding
    _discuss_first(env, question="上次的问题", seats=["b", "a"], moderator="c")
    origin = _origin_chat()
    reply, run_chat_id, emitted = _run_dispatch(env, monkeypatch, origin)

    assert reply["done"] is True and reply["mode_dispatch"] == {"kind": "discuss", "chat_id": run_chat_id}
    assert "已交给讨论台" in reply["content"] and "error" not in reply
    assert emitted[0]["type"] == "chat:completion" and emitted[0]["data"]["mode_dispatch"]["chat_id"] == run_chat_id
    # the chat is named after its question (no model turn ran to name it)
    assert chats_mod.ChatTable().get_chat_by_id(origin).title == "数据库选择建议"
    # and the sidebar reads its list again: the new name, the 讨论 mark
    assert {"type": "chat:title", "data": "数据库选择建议"} in emitted

    # one conversation in the history, as for a 协作台 team: the chat it was sent from, marked;
    # the discussion's own chat is on the 讨论台 page (and not found by the history's search)
    table = chats_mod.ChatTable()
    assert table.get_chat_by_id(run_chat_id).meta["dispatched_from"] == origin
    assert table.get_chat_by_id(origin).meta["mode_dispatch"] == ["discuss"]
    listed = [c.id for c in table.get_chat_title_id_list_by_user_id(USER.id, include_folders=True)]
    assert origin in listed and run_chat_id not in listed
    found = [c.id for c in table.get_chats_by_user_id_and_search_text(USER.id, "postgres")]
    assert origin in found and run_chat_id not in found
    page = asyncio.run(api.list_discussions(USER))
    assert run_chat_id in [row["id"] for row in page["items"]]

    detail = asyncio.run(api.get_discussion(run_chat_id, USER))
    ask = detail["asks"][0]
    assert ask["question"] == "该用 Postgres 还是 SQLite？" and ask["status"] == "done"
    # who presides carries over; the format and the seats are set for this question
    assert detail["setup"]["smart"] is True and detail["setup"]["moderator"]["model"] == "c"
    assert ask["planning"] and detail["setup"]["research"] is True
    assert ask["origin"] == {"chatId": origin, "messageId": "r1"}
    assert ask["context"]["chatId"] == origin
    assert "用户：我们要做一个记账 App" in ask["context"]["text"] and "Hermes：好的，先定数据存储。" in ask["context"]["text"]
    assert "该用 Postgres" not in ask["context"]["text"]  # the question itself is not background


def test_dispatch_reads_image_from_earlier_user_turn(env, monkeypatch):
    from open_webui.models.files import Files
    from open_webui.utils import chat_image_refs

    image = SimpleNamespace(id="photo", user_id=USER.id, filename="photo.png",
                            meta={"content_type": "image/png"}, data={})
    monkeypatch.setattr(Files, "get_file_by_id", lambda id: image if id == "photo" else None)
    monkeypatch.setattr(chat_image_refs, "materialize_image_url_for_openai",
                        lambda *a, **kw: "data:image/png;base64,QUJD")
    form = _dispatch_form()
    form["messages"][1]["content"] = [
        {"type": "text", "text": "我们要做一个记账 App"},
        {"type": "image_url", "image_url": {"url": "openwebui-file://photo"}},
    ]
    monkeypatch.setattr(sys.modules[__name__], "_dispatch_form", lambda: form)
    _, chat_id, _ = _run_dispatch(env, monkeypatch, _origin_chat())
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][0]
    assert [f["id"] for f in ask["files"]] == ["photo"]
    assert any("data:image/png;base64,QUJD" in str(messages) for _, messages in env.calls)


def test_the_conclusion_goes_back_into_the_chat_once(env, monkeypatch):
    from open_webui.utils import hermes_notify, mode_dispatch

    plain = _discuss_first(env, question="自己开的讨论", seats=["a", "c"], moderator="c")
    origin = _origin_chat()
    _, run_chat_id, _ = _run_dispatch(env, monkeypatch, origin)
    ask = asyncio.run(api.get_discussion(run_chat_id, USER))["asks"][0]

    notice, content, run_id = mode_dispatch.report_of("discuss", run_chat_id, ask)
    assert notice.startswith("[讨论结论] 「该用 Postgres 还是 SQLite？」：2 个模型圆桌讨论（a、b）")
    assert f"/discuss/{run_chat_id}" in notice
    assert content.startswith("## 结论\n用 Postgres") and run_id == f"discuss:{run_chat_id}:{ask['id']}"

    stand_in_ask = {
        **ask,
        "moderator": {"model": "claude-chat", "name": "claude-chat"},
        "conclusion": {
            **(ask.get("conclusion") or {}),
            "model": "gpt-chat",
            "name": "gpt-chat",
            "standIn": {"for": "claude-chat", "reason": "限流"},
        },
        "localInspect": {"status": "done"},
    }
    stand_in_notice, _, _ = mode_dispatch.report_of("discuss", run_chat_id, stand_in_ask)
    assert "下面是 gpt-chat 整理的结论" in stand_in_notice
    assert "· 替 claude-chat 代写" in stand_in_notice
    assert "· gpt-chat 代写" not in stand_in_notice
    assert "· 已使用本机取证" in stand_in_notice

    posted = []
    busy = {"left": 1}

    async def show(request, **kwargs):
        if busy["left"]:
            busy["left"] -= 1
            raise hermes_notify.HermesNotifyError(409, "chat is busy")
        posted.append(kwargs)
        return {"status": True}

    monkeypatch.setattr(hermes_notify, "show_notification_report", show)
    monkeypatch.setattr(mode_dispatch, "RETRY_SECONDS", 0)

    async def later():
        mode_dispatch.report_back_later(env.request, "discuss", run_chat_id, ask)
        await asyncio.gather(*list(mode_dispatch._background))

    asyncio.run(later())  # busy once, then posted
    assert len(posted) == 1
    sent = posted[0]
    assert sent["chat_id"] == origin and sent["source"] == "discuss" and sent["run_id"] == run_id
    assert sent["notice"] == notice and sent["content"] == content and "design" not in sent

    # 「把结论放进这个对话」 by hand: the route, quietly
    out = asyncio.run(api.report_back(env.request, run_chat_id, USER))
    assert out["chat_id"] == origin and posted[-1]["quiet"] is True
    # a later question of the same discussion, asked on its page: only when the user sends it
    async def follow_up():
        env.request.state.MODELS = MODELS
        await api.ask_again(env.request, run_chat_id, api.AskForm(question="那备份呢？"), USER)
        await _settle(run_chat_id)
        return (await api.get_discussion(run_chat_id, USER))["asks"][-1]

    later_ask = asyncio.run(follow_up())
    assert not later_ask.get("origin")
    asyncio.run(api.report_back(env.request, run_chat_id, USER, api.FinishForm(ask_id=later_ask["id"])))
    assert posted[-1]["chat_id"] == origin and posted[-1]["run_id"] == f"discuss:{run_chat_id}:{later_ask['id']}"
    assert "那备份呢" in posted[-1]["notice"]
    assert asyncio.run(api.get_discussion(run_chat_id, USER))["report"]["run_id"] == later_ask["id"]
    with pytest.raises(HTTPException) as unknown:
        asyncio.run(api.report_back(env.request, run_chat_id, USER, api.FinishForm(ask_id="nope")))
    assert unknown.value.status_code == 404
    # someone else's discussion, or one not dispatched from a chat: refused
    with pytest.raises(HTTPException):
        asyncio.run(api.report_back(env.request, run_chat_id, OTHER))
    with pytest.raises(HTTPException) as not_dispatched:
        asyncio.run(api.report_back(env.request, plain, USER))
    assert not_dispatched.value.status_code == 400


def test_a_finished_or_failed_discussion_is_pushed_to_whoever_left(env, monkeypatch):
    from open_webui.utils import mode_chats, mode_dispatch, presence

    pushes = []

    async def no_title(*args, **kwargs):
        return "选数据库", None

    monkeypatch.setattr(mode_chats, "auto_title_and_folder", no_title)
    monkeypatch.setattr(mode_dispatch, "report_back_later", lambda *a: None)
    monkeypatch.setattr(presence, "schedule_away_webhook", lambda **kw: pushes.append(kw))
    env.request.app.state.WEBUI_NAME = "Halo"
    env.request.app.state.config.WEBUI_URL = "https://halo.example"

    async def ran(question):
        detail = await _create(env, question=question)
        await _settle(detail["id"])
        return detail["id"], (await api.get_discussion(detail["id"], USER))["asks"][0]

    chat_id, ask = asyncio.run(ran("选哪个"))
    asyncio.run(ORIGINAL_AFTER_DONE(env.request, USER, chat_id, ask))
    assert pushes[-1]["message"].startswith(f"讨论好了：选数据库 - https://halo.example/discuss/{chat_id}")
    assert "用 Postgres" in pushes[-1]["message"] and pushes[-1]["message_id"] == ask["id"]
    # asked from Telegram: told there by the plugin, so the push knows to stay away
    api.told_where_asked(chats_mod.Chats.get_chat_by_id(chat_id))
    assert presence.is_answered_elsewhere(ask["id"])
    # sent from a chat: the reply it becomes there is pushed, not a second message
    asyncio.run(ORIGINAL_AFTER_DONE(env.request, USER, chat_id, {**ask, "origin": {"chatId": "c-1"}}))
    assert len(pushes) == 1

    # every seat down: it ends with an error, and that is said too (the chat it came from is where to go on)
    env.state["fail"] = {"a", "b"}
    monkeypatch.setattr(room, "RETRY_DELAYS", (0, 0, 0))
    broken_id, failed = asyncio.run(ran("坏掉的讨论"))
    assert failed["status"] == "error"
    asyncio.run(api._after_failed(env.request, USER, broken_id, {**failed, "origin": {"chatId": "c-1"}}))
    assert pushes[-1]["message"].startswith("讨论没做完：坏掉的讨论 - https://halo.example/c/c-1")
    assert any(e["type"] == "chat:completion" and "没做完" in e["data"]["title"] for e in env.events)


def test_what_the_participants_object_to_goes_under_the_reply_that_is_out(env, monkeypatch):
    from open_webui.utils import hermes_notify, message_card, mode_dispatch

    origin = _origin_chat()
    _, run_chat_id, _ = _run_dispatch(env, monkeypatch, origin)
    ask = asyncio.run(api.get_discussion(run_chat_id, USER))["asks"][0]
    told, section = [], "## 参与者复核\n- **a**：漏了备份"
    written = ask["conclusion"]["content"].rstrip()

    async def tell(user_id, chat_id, message_id, entry, content=None):
        told.append((chat_id, message_id, content))

    monkeypatch.setattr(message_card, "tell", tell)

    def deliver(text):
        chat = chats_mod.Chats.get_chat_by_id(origin)
        payload = json.loads(json.dumps(chat.chat))
        _, reply = hermes_notify.append_report_turn(payload, "通知", text, {"model": "m"}, source="discuss",
                                                    run_id=f"discuss:{run_chat_id}:{ask['id']}")
        chats_mod.Chats.update_chat_by_id(origin, payload, update_title=False)
        return reply

    def reply_text(message_id):
        return chats_mod.Chats.get_chat_by_id(origin).chat["history"]["messages"][message_id]["content"]

    def amend():
        return asyncio.run(mode_dispatch.amend_report("discuss", run_chat_id, ask, written, section))

    assert amend() is False  # nothing is out yet: it goes with the conclusion
    message_id = deliver(f"{written}\n\n来源：[1] https://example.org")
    current = chats_mod.Chats.get_chat_by_id(origin).chat["history"]["currentId"]
    assert amend() is True
    # right under what they checked, before the sources; the chat stays where it was
    assert reply_text(message_id) == f"{written}\n\n{section}\n\n来源：[1] https://example.org"
    assert chats_mod.Chats.get_chat_by_id(origin).chat["history"]["currentId"] == current
    assert told == [(origin, message_id, reply_text(message_id))]
    assert amend() is False and len(told) == 1  # once

    # edited by the user meanwhile: their text stays, the check goes to the end
    chats_mod.Chats.upsert_message_to_chat_by_id_and_message_id(origin, message_id, {"content": "我改过的结论"})
    assert amend() is True and reply_text(message_id) == f"我改过的结论\n\n{section}"
    # the whole way: the report is still on its way when the check ends
    order = []

    async def slow_report(*args, **kwargs):
        await asyncio.sleep(0.02)
        order.append("report")

    async def amended(*args):
        order.append("check")

    monkeypatch.setattr(mode_dispatch, "report_back", slow_report)
    monkeypatch.setattr(mode_dispatch, "amend_report", amended)

    async def both():
        mode_dispatch.report_back_later(env.request, "discuss", run_chat_id, ask)
        mode_dispatch.amend_report_later("discuss", run_chat_id, ask, written, section)
        await asyncio.gather(*list(mode_dispatch._background))

    asyncio.run(both())
    assert order == ["report", "check"] and not mode_dispatch._delivering


def test_after_done_sends_a_dispatched_conclusion_back(env, monkeypatch):
    from open_webui.utils import mode_chats, mode_dispatch

    sent = []

    async def no_title(*args, **kwargs):
        return "标题", None

    monkeypatch.setattr(mode_chats, "auto_title_and_folder", no_title)
    monkeypatch.setattr(mode_dispatch, "report_back_later", lambda request, kind, chat_id, run: sent.append((kind, chat_id, run["id"])))
    from open_webui.utils import mode_illustrate

    async def after_done(ask):
        # the report back goes out with the text (pictures and cards are made on request)
        await ORIGINAL_AFTER_DONE(env.request, USER, detail["id"], ask)
        await mode_illustrate.settle()

    detail = asyncio.run(_create(env))
    asyncio.run(_settle(detail["id"]))
    ask = asyncio.run(api.get_discussion(detail["id"], USER))["asks"][0]
    asyncio.run(after_done(ask))
    assert sent == []  # started on its page: nothing to send back
    assert any(e["type"] == "chat:completion" for e in env.events)
    env.events.clear()
    asyncio.run(after_done({**ask, "origin": {"chatId": "c-1", "messageId": "m"}}))
    assert sent == [("discuss", detail["id"], ask["id"])]
    assert not any(e["type"] == "chat:completion" for e in env.events)


def test_a_dispatched_discussion_without_a_last_table_is_set_by_its_moderator():
    from open_webui.utils import assistant_library as lib

    models = {m: {"id": m, "name": m} for m in ("gpt-chat", "gpt-mini", "claude-chat", "deepseek-chat", "hermes-agent")}
    original = chats_mod.Chats.get_chats_with_meta_key_by_user_id
    chats_mod.Chats.get_chats_with_meta_key_by_user_id = lambda *a, **k: []
    try:
        setup = api.dispatch_setup(USER, models, set())
    finally:
        chats_mod.Chats.get_chats_with_meta_key_by_user_id = original
    assert setup["smart"] is True and setup["seats"] == [] and setup["autoMatch"] is True
    assert setup["moderator"]["model"] == "gpt-chat" and setup["research"] is True
    # the default table (when the moderator's plan is unusable): one model per family first
    assert [b["id"] for b in api._diverse(lib.library(models, USER)[1], 3)] == ["gpt-chat", "claude-chat", "deepseek-chat"]


def test_a_dispatched_discussion_carries_over_only_who_presides(env):
    _discuss_first(env, question="上次的问题", mode="debate", seats=["b", "a"], moderator="c", rounds=3)

    def table(models=MODELS, **extra):
        return api.dispatch_setup(USER, models, set(), **extra)

    setup = table()
    assert setup["smart"] is True and setup["seats"] == [] and setup["moderator"]["model"] == "c"
    assert table(research=False)["research"] is False  # web search is off for everyone
    # that moderator is gone: the usual lead
    assert table({m: MODELS[m] for m in ("a", "b")})["moderator"]["model"] == "a"
    # nobody chose who merges a 挑毛病
    asyncio.run(api.critique(env.request, api.CritiqueForm(chat_id=_answered_chat(), message_id="r1"), USER))
    assert table()["moderator"]["model"] == "c"


def test_moderator_receives_new_models_profiles_and_selects_their_real_refs(env):
    aliases = ["grok-chat", "glm-chat", "kimi-chat"]
    models = {}
    for alias in aliases:
        ref = f"modelref::openai::personal::id:test::{alias}"
        models[ref] = {"id": ref, "selection_id": ref, "name": alias, "info": {"meta": {
            "description": f"{alias} 的资料说明",
            "capabilities": {"vision": False},
            "discussion_profile": {"version": f"{alias}-tested-version", "strengths": ["中文摘要"],
                                   "limitations": ["联网未验证"], "vision": True},
            "private_value": "must-not-leak"}}}
    # the moderator's own model is not a candidate
    moderator = "modelref::openai::personal::id:test::gpt-chat"
    models[moderator] = {"id": moderator, "selection_id": moderator, "name": "gpt-chat", "info": {"meta": {}}}
    env.request.state.MODELS = models

    async def call_model(moderator, messages):
        candidates = json.loads(messages[1]["content"].split("Available models:\n")[1])
        assert [m["id"] for m in candidates] == aliases
        for candidate in candidates:
            assert "version" not in candidate["profile"]  # what an upstream reports is not read
            assert candidate["profile"]["description"] == f"{candidate['id']} 的资料说明"
            assert candidate["profile"]["strengths"] == ["中文摘要"]
            assert candidate["vision"] is False
        assert "must-not-leak" not in str(messages) and "modelref::" not in messages[1]["content"]
        return _Stream(json.dumps({"mode": "roundtable", "rounds": 2,
            "seats": [{"model": alias, "role": "评审"} for alias in aliases], "reason": "不同家族独立复核"}))

    result = asyncio.run(api._plan(env.request, USER, {
        "question": "请评审中文方案", "moderator": {"model": moderator}, "files": []
    }, call_model, []))
    assert result["error"] is None
    assert [s["model"] for s in result["setup"]["seats"]] == [m for m in models if m != moderator]


def test_the_moderator_does_not_seat_its_own_model_unless_too_few_others(env):
    def models_of(*aliases):
        out = {}
        for alias in aliases:
            ref = f"modelref::openai::personal::id:test::{alias}"
            out[ref] = {"id": ref, "selection_id": ref, "name": alias, "info": {"meta": {}}}
        return out

    seen = []

    async def call_model(moderator, messages):
        candidates = json.loads(messages[1]["content"].split("Available models:\n")[1])
        seen.append([m["id"] for m in candidates])
        return _Stream(json.dumps({"mode": "roundtable", "rounds": 2,
            "seats": [{"model": m["id"]} for m in candidates], "reason": "r"}))

    for aliases in (("gpt-chat", "claude-chat", "deepseek-chat"), ("gpt-chat", "claude-chat")):
        models = models_of(*aliases)
        env.request.state.MODELS = models
        result = asyncio.run(api._plan(env.request, USER, {
            "question": "选数据库", "moderator": {"model": next(iter(models))}, "files": []
        }, call_model, []))
        assert result["error"] is None
    assert seen == [["claude-chat", "deepseek-chat"], ["gpt-chat", "claude-chat"]]


def test_the_list_comes_a_page_at_a_time_with_search_and_the_live_filter(env):
    ids = [_discuss_first(env, question=q) for q in ("选数据库", "选框架", "选云厂商", "选编辑器", "选显示器")]

    first = asyncio.run(api.list_discussions(USER, limit=2))
    assert first["total"] == 5 and first["next"] and first["live"] == 0
    second = asyncio.run(api.list_discussions(USER, limit=2, before=first["next"]))
    third = asyncio.run(api.list_discussions(USER, limit=2, before=second["next"]))
    assert third["next"] is None and second["total"] is None
    paged = [d["id"] for d in first["items"] + second["items"] + third["items"]]
    assert sorted(paged) == sorted(ids) and len(set(paged)) == 5

    # the question is in the chat's summary as \uXXXX escapes: found either way
    found = asyncio.run(api.list_discussions(USER, q="云厂商"))
    assert [d["id"] for d in found["items"]] == [ids[2]] and found["total"] == 1
    assert asyncio.run(api.list_discussions(USER, q="100%_"))["items"] == []

    env.state["delay"] = 0.05

    async def live_one():
        detail = await _create(env, question="正在讨论的问题")
        live = await api.list_discussions(USER, status="live")
        ended = await api.list_discussions(USER, status="ended")
        await _stop_shown(detail)
        return detail["id"], live, ended

    live_id, live, ended = asyncio.run(live_one())
    assert [d["id"] for d in live["items"]] == [live_id] and live["live"] == 1
    assert live_id not in [d["id"] for d in ended["items"]] and ended["total"] == 5


def _fake_drawing(monkeypatch, *, fail=False):
    """结论配图 without a model or gpt-image: what was condensed, drawn and put in the gallery."""
    from open_webui.utils import image_studio_record, mode_illustrate

    seen = {"condense": [], "draw": [], "gallery": []}

    async def condense(request, user, model_id, text, metadata):
        seen["condense"].append((model_id, text, metadata["task"]))
        return "标题：选数据库\n要点：\n- 用 Postgres"

    async def draw(request, user, template, content):
        seen["draw"].append((template, content))
        if fail:
            raise mode_illustrate.IllustrateError("生图没有返回图片")
        return {"url": "/api/v1/files/pic-1/content", "model": "gpt-image", "template": template["name"], "prompt": template["prompt"] + content, "size": "1536x1024"}

    monkeypatch.setattr(mode_illustrate, "may_illustrate", lambda request, user: True)
    monkeypatch.setattr(mode_illustrate, "picture_template", lambda user_id: {"name": "手绘万能图", "prompt": "画：", "model": "m", "size": "1536x1024", "aspect": "3:2"})
    monkeypatch.setattr(mode_illustrate, "condense", condense)
    monkeypatch.setattr(mode_illustrate, "draw", draw)
    monkeypatch.setattr(image_studio_record, "record_chat_images_in_studio", lambda user_id, **kw: seen["gallery"].append((user_id, kw)))
    return seen


def test_a_finished_conclusion_gets_its_picture_in_the_chat_and_the_gallery(env, monkeypatch):
    from open_webui.utils import mode_chats, mode_dispatch, mode_illustrate

    async def no_title(*args, **kwargs):
        return "标题", None

    sent = []
    monkeypatch.setattr(mode_chats, "auto_title_and_folder", no_title)
    monkeypatch.setattr(mode_dispatch, "report_back_later", lambda request, kind, chat_id, run: sent.append(room.stored_content(run)))
    seen = _fake_drawing(monkeypatch)
    detail = {"id": _discuss_first(env)}
    ask = asyncio.run(api.get_discussion(detail["id"], USER))["asks"][0]
    assert ask["status"] == "done"
    assert "illustration" not in ask

    async def after_done():
        await ORIGINAL_AFTER_DONE(env.request, USER, detail["id"], {**ask, "origin": {"chatId": "c-1", "messageId": "m"}})
        await mode_illustrate.settle()

    # done with its text alone: no picture on its own, and the report back goes out at once
    asyncio.run(after_done())
    assert seen["condense"] == [] and sent == ["## 结论\n用 Postgres。\n## 共识\n- 要备份"]

    async def draw():
        out = await api.make_picture(env.request, detail["id"], api.FinishForm(ask_id=ask["id"]), USER)
        await mode_illustrate.settle()
        return out

    env.events.clear()
    started = asyncio.run(draw())["ask"]
    assert started["illustration"]["status"] == "generating"
    assert seen["condense"] == [("c", "## 结论\n用 Postgres。\n## 共识\n- 要备份", "discussion_room_illustration")]
    assert seen["draw"][0][0]["name"] == "手绘万能图"
    user_id, kw = seen["gallery"][0]
    assert user_id == "u1" and kw["chat_id"] == detail["id"] and kw["message_id"] == ask["id"]
    assert kw["images"] == [{"url": "/api/v1/files/pic-1/content"}] and kw["options"]["model"] == "gpt-image"

    stored = asyncio.run(api.get_discussion(detail["id"], USER))["asks"][0]
    assert stored["illustration"]["status"] == "ready" and stored["illustration"]["url"] == "/api/v1/files/pic-1/content"
    assert stored["conclusion"]["content"].startswith("## 结论")  # the room's own text stays as written
    message = chats_mod.ChatTable().get_chat_by_id(detail["id"]).chat["history"]["messages"][ask["id"]]
    assert message["content"].startswith("![配图](/api/v1/files/pic-1/content)\n\n## 结论")
    # the page saw it being drawn, then the picture
    states = [e["data"]["ask"]["illustration"]["status"] for e in env.events if e["type"] == "discuss" and e["data"]["kind"] == "state"]
    assert states[0] == "generating" and states[-1] == "ready"
    # the chat view gets the new content too
    assert {"type": "chat:completion", "data": {"content": message["content"]}} in env.events


def test_a_picture_that_fails_leaves_the_conclusion_as_it_was(env, monkeypatch):
    from open_webui.utils import mode_chats, mode_illustrate

    async def no_title(*args, **kwargs):
        return "标题", None

    monkeypatch.setattr(mode_chats, "auto_title_and_folder", no_title)
    seen = _fake_drawing(monkeypatch, fail=True)
    detail = {"id": _discuss_first(env)}
    ask = asyncio.run(api.get_discussion(detail["id"], USER))["asks"][0]
    assert ask["status"] == "done"

    async def draw():
        await api.make_picture(env.request, detail["id"], None, USER)  # the last question
        await mode_illustrate.settle()

    asyncio.run(draw())
    stored = asyncio.run(api.get_discussion(detail["id"], USER))["asks"][0]
    assert stored["illustration"]["status"] == "failed" and "生图没有返回图片" in stored["illustration"]["error"]
    assert seen["gallery"] == []
    message = chats_mod.ChatTable().get_chat_by_id(detail["id"]).chat["history"]["messages"][ask["id"]]
    assert message["content"].startswith("## 结论")


def test_no_picture_when_image_generation_is_not_allowed(env, monkeypatch):
    from open_webui.utils import mode_chats, mode_illustrate

    async def no_title(*args, **kwargs):
        return "标题", None

    monkeypatch.setattr(mode_chats, "auto_title_and_folder", no_title)
    seen = _fake_drawing(monkeypatch)
    monkeypatch.setattr(mode_illustrate, "may_illustrate", lambda request, user: False)
    detail = {"id": _discuss_first(env)}
    ask = asyncio.run(api.get_discussion(detail["id"], USER))["asks"][0]
    assert ask["status"] == "done"

    with pytest.raises(HTTPException) as refused:
        asyncio.run(api.make_picture(env.request, detail["id"], None, USER))
    assert refused.value.status_code == 403
    assert seen["condense"] == [] and "illustration" not in asyncio.run(api.get_discussion(detail["id"], USER))["asks"][0]


def test_a_conclusion_gets_its_card_when_asked_for(env, monkeypatch):
    from open_webui.utils import mode_card

    html = '<section class="hv"><h1 class="hv-title">选库</h1></section>'
    designed = []

    async def design(text, **kw):
        designed.append((text, kw.get("allow_brief")))
        return {"status": "ready", "html": html}

    monkeypatch.setattr(mode_card, "design", design)
    detail = {"id": _discuss_first(env)}
    ask = asyncio.run(api.get_discussion(detail["id"], USER))["asks"][0]

    async def make():
        out = await api.make_card(detail["id"], api.FinishForm(ask_id=ask["id"]), USER)
        await mode_card.settle()
        return out

    env.events.clear()
    assert asyncio.run(make())["card"]["status"] == "designing"
    assert designed == [("## 结论\n用 Postgres。\n## 共识\n- 要备份", True)]
    stored = asyncio.run(api.get_discussion(detail["id"], USER))["asks"][0]
    assert stored["card"]["status"] == "ready"
    message = chats_mod.ChatTable().get_chat_by_id(detail["id"]).chat["history"]["messages"][ask["id"]]
    assert message["content"].endswith(f"````html\n{html}\n````")
    assert [e["data"]["status"] for e in env.events if e["type"] == "chat:message:html_card"] == ["designing", "ready"]
    with pytest.raises(HTTPException) as missing:
        asyncio.run(api.make_card(detail["id"], api.FinishForm(ask_id="nope"), USER))
    assert missing.value.status_code == 404


def test_a_seat_whose_model_is_gone_is_taken_by_the_moderators_model(env):
    async def scenario():
        detail = await _create(env)
        await _settle(detail["id"])
        env.request.state.MODELS = {k: v for k, v in MODELS.items() if k != "b"}
        env.calls.clear()
        await api.ask_again(env.request, detail["id"], api.AskForm(question="那备份呢？"), USER)
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    ask = asyncio.run(api.get_discussion(chat_id, USER))["asks"][-1]
    assert ask["status"] == "done"
    assert [s["model"] for s in ask["seats"]] == ["a", "c"] and ask["seats"][1]["label"] == "c（代 b）"
    assert ask["swaps"] == ["b 已不可用，由主持人的模型 c 代席"]
    assert "b" not in {model for model, _ in env.calls}
    # the table keeps the change: the next question needs no new swap
    stored = chats_mod.ChatTable().get_chat_by_id(chat_id).chat[room.CHAT_KEY]
    assert [s["model"] for s in stored["seats"]] == ["a", "c"]


def test_a_gone_moderator_gives_way_to_the_default_one(env):
    async def scenario():
        detail = await _create(env)
        await _settle(detail["id"])
        env.request.state.MODELS = {k: v for k, v in MODELS.items() if k != "c"}
        await api.ask_again(env.request, detail["id"], api.AskForm(question="那备份呢？"), USER)
        await _settle(detail["id"])
        return detail["id"]

    ask = asyncio.run(api.get_discussion(asyncio.run(scenario()), USER))["asks"][-1]
    assert ask["status"] == "done" and ask["moderator"]["model"] == "a"
    assert ask["swaps"] == ["主持人 c 已不可用，由 a 接替"]


def test_redoing_a_turn_puts_the_moderators_model_in_a_gone_seat(env):
    env.state["fail"] = {"b"}

    async def scenario():
        detail = await _create(env)
        await _settle(detail["id"])
        ask = (await api.get_discussion(detail["id"], USER))["asks"][-1]
        failed = next(turn for turn in ask["turns"] if turn["status"] == "error")
        env.state["fail"] = set()
        env.request.state.MODELS = {k: v for k, v in MODELS.items() if k != "b"}
        env.calls.clear()
        await api.retry_turn(env.request, detail["id"], api.RetryForm(turn=failed["id"]), USER)
        await _settle(detail["id"])
        return detail["id"]

    ask = asyncio.run(api.get_discussion(asyncio.run(scenario()), USER))["asks"][-1]
    assert [s["model"] for s in ask["seats"]] == ["a", "c"] and ask["swaps"] == ["b 已不可用，由主持人的模型 c 代席"]
    assert "b" not in {model for model, _ in env.calls}
    assert all(turn["status"] == "done" for turn in ask["turns"])


def test_memories_go_to_the_table_only_while_the_users_switch_is_on(env, monkeypatch):
    from open_webui.models.chats import without_memories
    from open_webui.utils import memory_index

    monkeypatch.setattr(memory_index, "memories_for_discussion",
                        lambda request, user, question: [{"id": "m1", "text": "预算紧", "pinned": True}] if memory_index.memory_on(user) else [])
    profile = AsyncMock(return_value=["手机是折叠屏"])
    monkeypatch.setattr("open_webui.utils.hermes_memory.profile_entries", profile)
    on = SimpleNamespace(**{**vars(USER), "settings": SimpleNamespace(ui={"memory": True})})

    async def asked(user, **form):
        detail = await api.create_discussion(env.request, api.CreateForm(
            question=f"买哪个？{form}{user.settings.ui}", research=False, seats=[api.SeatForm(model="a"), api.SeatForm(model="b")], moderator="c", rounds=1, **form), user)
        await _settle(detail["id"])
        return (await api.get_discussion(detail["id"], user))["asks"][0], detail["id"]

    ask, chat_id = asyncio.run(asked(on))
    assert [(m["text"], m.get("source")) for m in ask["memories"]] == [("手机是折叠屏", "profile"), ("预算紧", None)]
    # the participants and the conclusion read the 画像 too
    assert sum("- 手机是折叠屏" in str(messages[-1]["content"]) for _, messages in env.calls) >= 3
    # a shared link does not carry them
    shared = without_memories(chats_mod.Chats.get_chat_by_id(chat_id).chat)
    assert not any(m.get("discussion_room", {}).get("memories") for m in shared["history"]["messages"].values())
    profile.reset_mock()
    assert asyncio.run(asked(on, memory=False))[0]["memories"] == []
    off = SimpleNamespace(**{**vars(USER), "settings": SimpleNamespace(ui={})})
    assert asyncio.run(asked(off))[0]["memories"] == []
    profile.assert_not_awaited()


def test_a_question_before_the_start_is_answered_with_one_tap(env):
    env.state["delay"] = 0.03

    async def scenario():
        detail = await _create(env, rounds=2)
        chat_id = detail["id"]
        live = room.LIVE[chat_id]
        live.ask["clarify"] = {"status": "done", "questions": [
            {"id": "q1", "text": "预算？", "options": ["低", "高"], "usual": 0, "answer": None}]}
        target = _target(detail["asks"][-1]).model_dump()

        def tap(question="q1", option=1, user=USER, **over):
            return api.answer_question(chat_id, api.ClarifyForm(question=question, option=option, **{**target, **over}), user)

        out = await tap()
        assert out["clarify"]["questions"][0]["answer"] == 1
        for bad, code in ((tap(option=5), 400), (tap(question="q9"), 400), (tap(execution_id="old"), 409)):
            with pytest.raises(HTTPException) as refused:
                await bad
            assert refused.value.status_code == code
        with pytest.raises(HTTPException) as other:  # nobody else's discussion
            await tap(user=SimpleNamespace(id="someone", role="user", name="x"))
        assert other.value.status_code == 404
        await _settle(chat_id)
        with pytest.raises(HTTPException) as late:
            await tap()
        assert late.value.status_code == 409
        stored = (await api.get_discussion(chat_id, USER))["asks"][0]
        assert stored["clarify"]["questions"][0]["answer"] == 1

    asyncio.run(scenario())


def test_stale_execution_cannot_interject_conclude_or_add_a_round(env):
    async def scenario():
        first = await _create(env)
        chat_id = first["id"]
        old = _target(first["asks"][0])
        await _settle(chat_id)
        new = await api.continue_discussion(env.request, chat_id, old, USER)
        assert new["asks"][0]["executionId"] != old.execution_id
        with pytest.raises(HTTPException) as stale:
            await api.interject(chat_id, api.InterjectForm(text="旧草稿", **old.model_dump()), USER)
        assert stale.value.status_code == 409
        await _settle(chat_id)
        before = (await api.get_discussion(chat_id, USER))["asks"][0]
        assert before["interjections"] == []
        for action in (api.conclude_now, api.continue_discussion):
            with pytest.raises(HTTPException) as stale:
                await action(env.request, chat_id, old, USER)
            assert stale.value.status_code == 409 and chat_id not in room.LIVE
        assert (await api.get_discussion(chat_id, USER))["asks"][0] == before

    asyncio.run(scenario())


@pytest.mark.parametrize("change_execution", [False, True])
def test_late_card_does_not_replace_new_conclusion_or_new_card_request(env, monkeypatch, change_execution):
    from open_webui.utils import mode_card

    async def scenario():
        started, release = asyncio.Event(), asyncio.Event()
        n = 0

        async def design(text, **kwargs):
            nonlocal n
            n += 1
            current = n
            if current == 1:
                started.set()
                await release.wait()
            return {"status": "ready", "html": f"<b>version-{current}</b>"}

        monkeypatch.setattr(mode_card, "design", design)
        detail = await _create(env)
        chat_id = detail["id"]
        await _settle(chat_id)
        target = _target((await api.get_discussion(chat_id, USER))["asks"][0])
        first = api.start_card(USER, chat_id, target.ask_id)
        await asyncio.wait_for(started.wait(), 2)
        if change_execution:
            await api.continue_discussion(env.request, chat_id, target, USER)
            await _settle(chat_id)
        else:
            # A stuck designer is considered expired and the user requests another card.
            monkeypatch.setattr(mode_card, "busy", lambda entry: False)
        second = api.start_card(USER, chat_id, target.ask_id)
        assert second["requestId"] != first["requestId"]
        release.set()
        await mode_card.settle()
        saved = (await api.get_discussion(chat_id, USER))["asks"][0]["card"]
        assert saved["requestId"] == second["requestId"] and saved["html"] == "<b>version-2</b>"
        assert not any("version-1" in str(event) for event in env.events)

    asyncio.run(scenario())


def test_picture_finishing_after_new_execution_is_not_filed_or_attached(env, monkeypatch):
    from open_webui.utils import mode_illustrate

    async def scenario():
        seen = _fake_drawing(monkeypatch)
        draw = mode_illustrate.draw
        started, release = asyncio.Event(), asyncio.Event()

        async def slow_draw(*args):
            started.set()
            await release.wait()
            return await draw(*args)

        monkeypatch.setattr(mode_illustrate, "draw", slow_draw)
        chat_id = (await _create(env))["id"]
        await _settle(chat_id)
        target = _target((await api.get_discussion(chat_id, USER))["asks"][0])
        api.start_picture(env.request, USER, chat_id, target.ask_id)
        await asyncio.wait_for(started.wait(), 2)
        await api.continue_discussion(env.request, chat_id, target, USER)
        await _settle(chat_id)
        release.set()
        await mode_illustrate.settle()
        assert seen["draw"] and not seen["gallery"]
        assert not (await api.get_discussion(chat_id, USER))["asks"][0].get("illustration")

    asyncio.run(scenario())


def test_slow_vault_lookup_rechecks_parent_before_followup(env, monkeypatch):
    import threading

    async def scenario():
        chat_id = (await _create(env))["id"]
        await _settle(chat_id)
        loop = asyncio.get_running_loop()
        old_parent = (await api.get_discussion(chat_id, USER))["asks"][-1]["id"]
        entered, release = asyncio.Event(), threading.Event()

        def read_notes(user, text):
            assert threading.current_thread() is not threading.main_thread()
            if text == "较慢的草稿":
                loop.call_soon_threadsafe(entered.set)
                assert release.wait(5)
            return []

        monkeypatch.setattr(api, "notes_for", read_notes)
        def follow(q):
            return api.ask_again(env.request, chat_id, api.AskForm(question=q, parent_ask_id=old_parent), USER)
        blocked = asyncio.create_task(follow("较慢的草稿"))
        try:
            await asyncio.wait_for(entered.wait(), 2)
            await follow("另一台的追问")
            await _settle(chat_id)
        finally:
            release.set()
        with pytest.raises(HTTPException) as stale:
            await blocked
        assert stale.value.status_code == 409
        assert [a["question"] for a in (await api.get_discussion(chat_id, USER))["asks"]][1:] == ["另一台的追问"]

    asyncio.run(scenario())


def _answered_chat(**reply):
    chat_id = _origin_chat("选数据库")
    chats_mod.ChatTable().upsert_message_to_chat_by_id_and_message_id(
        chat_id, "r1", {"content": "用 SQLite，它支持多写。", "model": "a", "modelName": "a", "done": True, **reply}
    )
    return chat_id


def test_critique_checks_a_reply_with_two_other_models_and_reports_back(env, monkeypatch):
    chat_id = _answered_chat()

    async def scenario():
        out = await api.critique(env.request, api.CritiqueForm(chat_id=chat_id, message_id="r1"), USER)
        again = await api.critique(env.request, api.CritiqueForm(chat_id=chat_id, message_id="r1"), USER)
        assert again == {"chat_id": out["chat_id"], "deduplicated": True}
        await _settle(out["chat_id"])
        return out["chat_id"]

    run_id = asyncio.run(scenario())
    ask = asyncio.run(api.get_discussion(run_id, USER))["asks"][0]
    assert ask["status"] == "done" and ask["mode"] == "critique" and ask["rounds"] == 1
    assert ask["critique"] == {"text": "用 SQLite，它支持多写。", "model": "a", "messageId": "r1"}
    # the question as asked, the conversation before it as background, the way back
    assert ask["question"] == "该用 Postgres 还是 SQLite？" and "记账 App" in ask["context"]["text"]
    assert ask["origin"] == {"chatId": chat_id, "messageId": "r1"}
    # three calls: two reviewers and the moderator that merges; no 参与者复核
    assert len(env.calls) == 3 and ask.get("signoff") is None
    assert "用 SQLite，它支持多写。" in str(env.calls[0][1])
    table = chats_mod.ChatTable()
    reply = table.get_chat_by_id(chat_id).chat["history"]["messages"]["r1"]
    assert reply["critique"] == {"chat_id": run_id} and reply["content"] == "用 SQLite，它支持多写。"
    assert table.get_chat_by_id(run_id).meta["dispatched_from"] == chat_id
    assert table.get_chat_by_id(run_id).meta["discussion_room"]["mode"] == "critique"
    # one look only
    with pytest.raises(HTTPException) as more:
        asyncio.run(api.continue_discussion(env.request, run_id, _target(ask), USER))
    assert more.value.status_code == 400 and "只看一遍" in more.value.detail

    from open_webui.utils import mode_dispatch

    notice, content, _ = mode_dispatch.report_of("discuss", run_id, ask)
    assert "挑毛病" in notice and "a 那条回答的错误和遗漏" in notice and content


def test_critique_only_reads_the_users_own_finished_replies(env):
    chat_id = _answered_chat()
    writing = _answered_chat(done=False)

    def ask(chat, message, user=USER):
        with pytest.raises(HTTPException) as refused:
            asyncio.run(api.critique(env.request, api.CritiqueForm(chat_id=chat, message_id=message), user))
        return refused.value.status_code

    assert ask(chat_id, "r1", OTHER) == 404  # somebody else's chat
    assert ask(chat_id, "q1") == 404  # not a reply
    assert ask(chat_id, "nope") == 404
    assert ask(writing, "r1") == 409
    assert env.calls == []


def test_a_follow_up_under_a_critique_has_the_checked_reply_at_hand(env):
    chat_id = _answered_chat()

    async def scenario():
        run_id = (await api.critique(env.request, api.CritiqueForm(chat_id=chat_id, message_id="r1"), USER))["chat_id"]
        await _settle(run_id)
        env.calls.clear()
        await api.ask_again(env.request, run_id, api.AskForm(question="那该怎么改？"), USER)
        await _settle(run_id)
        return run_id

    ask = asyncio.run(api.get_discussion(asyncio.run(scenario()), USER))["asks"][-1]
    assert ask["mode"] == "compare" and not ask.get("critique")
    assert "用 SQLite，它支持多写。" in str(env.calls[0][1])


def test_a_discussion_looks_things_up_unless_told_not_to(env):
    form = {"question": "买哪个？", "seats": [api.SeatForm(model="a"), api.SeatForm(model="b")], "rounds": 1, "moderator": "c"}
    assert api.CreateForm(**form).research is True

    def research_of(**extra):
        async def scenario():
            detail = await api.create_discussion(env.request, api.CreateForm(**{**form, **extra}), USER)
            await _settle(detail["id"])
            return detail["asks"][0].get("research")

        return asyncio.run(scenario())

    # the admin turned web search off: nothing is looked up, and nothing reads as failed
    env.request.app.state.config = SimpleNamespace(ENABLE_WEB_SEARCH=False)
    assert research_of() is None
    env.request.app.state.config = SimpleNamespace(ENABLE_WEB_SEARCH=True)
    assert research_of(research=False) is None


def test_a_choice_settled_weeks_ago_is_asked_about_once(env, monkeypatch):
    from open_webui.utils import discussion_outcomes as outcomes

    now = int(__import__("time").time())
    chats = chats_mod.Chats

    def aged(chat_id, days, **meta):
        """As if it had been over for this long."""
        with chats_mod.get_db() as db:
            row = db.get(chats_mod.Chat, chat_id)
            row.updated_at = now - days * 86400
            row.meta = {**row.meta, "discussion_room": {**row.meta["discussion_room"], "updatedAt": (now - days * 86400) * 1000, **meta}}
            db.commit()

    def asked():
        return asyncio.run(api.look_back(USER))["item"]

    choice = _discuss_first(env, question="用 Postgres 还是 SQLite？", seats=["a", "c"], moderator="c")
    plain = _discuss_first(env, question="讲讲事务隔离级别", seats=["a", "c"], moderator="c")
    assert asked() is None  # too early to know
    aged(plain, 20)
    assert asked() is None  # nothing was chosen there
    aged(choice, 200)
    assert asked() is None  # too long ago
    aged(choice, 20, status="error")
    assert asked() is None
    aged(choice, 20, status="done")
    item = asked()
    assert item["id"] == choice and item["question"].startswith("用 Postgres") and item["preview"]
    assert asyncio.run(api.look_back(SimpleNamespace(id="u2", role="user")))["item"] is None

    # one tap keeps it, and the list stays in its order
    before = chats.get_chat_by_id(choice).updated_at
    asyncio.run(api.note_outcome(choice, api.OutcomeForm(ask_id=item["ask_id"], value="good"), USER))
    assert asked() is None and chats.get_chat_by_id(choice).updated_at == before
    detail = asyncio.run(api.get_discussion(choice, USER))
    assert detail["outcomes"][item["ask_id"]]["value"] == "good"
    # 还没定: asked again a month later
    told = {item["ask_id"]: {"value": "later", "at": (now - 10 * 86400) * 1000}}
    chats.set_chat_meta_value_by_id(choice, outcomes.KEY, told)
    assert asked() is None
    aged(choice, 50)
    chats.set_chat_meta_value_by_id(choice, outcomes.KEY, {item["ask_id"]: {"value": "later", "at": (now - 31 * 86400) * 1000}})
    assert asked()["id"] == choice
    with pytest.raises(HTTPException) as refused:
        asyncio.run(api.note_outcome(choice, api.OutcomeForm(ask_id="nope", value="good"), USER))
    assert refused.value.status_code == 404
