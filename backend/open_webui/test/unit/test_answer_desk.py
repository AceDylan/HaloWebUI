"""精答工作台: the dispatcher's decision, the assistant library it writes, and the API on in-memory
chat and model tables with fake model streams."""

import asyncio
import json
import pathlib
import sys
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.models import chats as chats_mod  # noqa: E402
from open_webui.models import models as models_mod  # noqa: E402
from open_webui.routers import answers as api  # noqa: E402
from open_webui.utils import answer_desk as desk  # noqa: E402
from open_webui.utils import assistant_library as assistant_lib  # noqa: E402
from open_webui.utils import chat as chat_utils  # noqa: E402
from open_webui.utils import models as models_utils  # noqa: E402

USER = SimpleNamespace(id="u1", role="admin")
ORIGINAL_AFTER_DONE = api._after_done
BASES = {
    "conn.gpt-chat": {"id": "conn.gpt-chat", "name": "gpt-chat"},
    "conn.deepseek-chat": {"id": "conn.deepseek-chat", "name": "deepseek-chat"},
    "conn.hermes-agent": {"id": "conn.hermes-agent", "name": "hermes-agent"},
    "conn.gpt-image-2": {"id": "conn.gpt-image-2", "name": "gpt-image-2"},
}

LAWYER_PROMPT = "你是一名合同审查律师。先确认合同类型与用户立场，再逐条找出风险条款，给出修改建议与理由。输出：风险清单表格 + 修改后条款。"


def _assistant(id, name, system="你是一名严谨的专家，回答要具体。" * 3, editable=True, base="conn.gpt-chat", description=""):
    return {"ref": f"model:{id}", "id": id, "name": name, "description": description, "domain": "", "emoji": "", "prompt": system, "base": base, "editable": editable, "owned": True, "hidden": False, "source": "manual", "version": 1, "updatedAt": 1}


BASE_LIST = [{"id": "conn.gpt-chat", "name": "gpt-chat"}, {"id": "conn.deepseek-chat", "name": "deepseek-chat"}]
OPTS = {"default_base": "conn.gpt-chat", "may_create": True, "web_allowed": True}


def _plan(raw, lib, templates=(), **kw):
    return desk.normalize_plan(raw, lib, list(templates), BASE_LIST, **{**OPTS, **kw})


def _is_plan(messages):
    return messages[0]["role"] == "system" and "You staff work in HaloWebUI" in messages[0]["content"]


# ---------------------------------------------------------------------------------------------
# The dispatcher's decision


def test_use_keeps_an_existing_assistant():
    lib = [_assistant("a1", "合同审查")]
    plan = _plan({"action": "use", "assistant_id": "a1", "reason": "合同问题", "web_search": False}, lib)
    assert plan["action"] == "use" and plan["decision"]["target"]["id"] == "a1" and plan["webSearch"] is False
    # the shared shape: one unit keyed "q"
    plan = _plan({"units": [{"key": "q", "action": "use", "ref": "model:a1"}], "web_search": True}, lib)
    assert plan["decision"]["target"]["id"] == "a1" and plan["webSearch"] is True


def test_use_accepts_an_assistant_named_instead_of_its_id():
    lib = [_assistant("a1", "合同审查")]
    plan = _plan({"action": "use", "assistant_id": "合同审查"}, lib)
    assert plan["decision"]["target"]["id"] == "a1"


def test_update_of_an_assistant_the_user_cannot_edit_is_a_one_off_upgrade():
    lib = [_assistant("a1", "合同审查", editable=False)]
    raw = {"action": "update", "assistant_id": "a1", "assistant": {"system_prompt": LAWYER_PROMPT}}
    plan = _plan(raw, lib)
    assert plan["action"] == "temporary" and "没有修改" in plan["note"]
    assert plan["decision"]["spec"]["system"] == LAWYER_PROMPT and plan["decision"]["spec"]["name"] == "合同审查"


def test_update_without_a_new_prompt_becomes_use():
    lib = [_assistant("a1", "合同审查")]
    plan = _plan({"action": "update", "assistant_id": "a1", "assistant": {"system_prompt": "短"}}, lib)
    assert plan["action"] == "use"


def test_create_picks_the_base_by_name_and_reuses_a_same_named_assistant():
    raw = {"action": "create", "assistant": {"name": "合同审查", "emoji": "⚖️", "system_prompt": LAWYER_PROMPT, "base_model": "deepseek-chat"}}
    plan = _plan(raw, [])
    assert plan["action"] == "create" and plan["decision"]["spec"]["base"] == "conn.deepseek-chat" and plan["decision"]["spec"]["emoji"] == "⚖️"
    same = _plan(raw, [_assistant("a1", "合同审查")])
    assert same["action"] == "use" and same["decision"]["target"]["id"] == "a1"
    unknown_base = _plan({**raw, "assistant": {**raw["assistant"], "base_model": "nope"}}, [])
    assert unknown_base["decision"]["spec"]["base"] == "conn.gpt-chat"
    # no right to save: written for this run only
    assert _plan(raw, [], may_create=False)["action"] == "temporary"


def test_a_builtin_template_is_used_as_it_is_and_upgraded_into_a_new_assistant():
    template = {"ref": "builtin:9", "id": "9", "name": "律师", "emoji": "⚖️", "description": "法律", "groups": [], "prompt": "你是律师。" * 10}
    used = _plan({"action": "use", "assistant_id": "builtin:9"}, [], [template])
    assert used["action"] == "template" and used["decision"]["template"]["id"] == "9"
    grown = _plan({"action": "update", "assistant_id": "builtin:9", "assistant": {"system_prompt": LAWYER_PROMPT}}, [], [template])
    assert grown["action"] == "create" and grown["decision"]["spec"]["from"] == "builtin:9" and grown["decision"]["spec"]["name"] == "律师"


def test_a_chosen_assistant_is_kept_whatever_the_dispatcher_says():
    lib = [_assistant("a1", "合同审查"), _assistant("a2", "写作")]
    plan = _plan({"action": "use", "assistant_id": "a2", "web_search": True}, lib, chosen="model:a1")
    assert plan["decision"]["target"]["id"] == "a1" and plan["webSearch"] is True


def test_web_search_only_when_allowed_and_bad_plans_raise():
    lib = [_assistant("a1", "通用")]
    plan = _plan({"action": "use", "assistant_id": "a1", "web_search": True}, lib, web_allowed=False)
    assert plan["webSearch"] is False
    for raw in ({"action": "dance"}, {"action": "use", "assistant_id": "missing"}, {"action": "create", "assistant": {"name": "x"}}):
        with pytest.raises(ValueError):
            _plan(raw, lib)
    with pytest.raises(ValueError):
        desk.parse_json_object("没有 JSON")
    assert desk.parse_json_object('<think>x</think>好的：{"action": "use"}')["action"] == "use"


def test_plan_messages_show_the_library_and_the_limits():
    lib = [_assistant("a1", "合同审查", system="x" * 900)]
    messages = desk.plan_messages("帮我看合同", lib, [], BASE_LIST, default_base="conn.gpt-chat", may_create=False, web_allowed=False)
    assert _is_plan(messages)
    body = messages[1]["content"]
    payload = json.loads(body[: body.index("\n\n")])
    assert payload["units"] == [{"key": "q", "question": "帮我看合同"}]
    entry = payload["library"][0]
    assert entry["ref"] == "model:a1" and entry["system_prompt"].endswith("…") and len(entry["system_prompt"]) == assistant_lib.PROMPT_EXCERPT_CHARS + 1
    assert payload["base_models"] == ["gpt-chat", "deepseek-chat"] and payload["default_base_model"] == "gpt-chat"
    assert "may not save" in body and '"web_search" must be false' in body


def test_library_keeps_hidden_assistants_and_leaves_out_hidden_bases_agents_and_image_models():
    models_map = {
        **BASES,
        "alias-of-gpt": BASES["conn.gpt-chat"],
        "a1": {"id": "a1", "name": "合同审查", "info": {"base_model_id": "conn.gpt-chat", "user_id": "u1", "meta": {"description": "看合同", "hidden": True}, "params": {"system": "s"}}},
        "a2": {"id": "a2", "name": "代理", "info": {"base_model_id": "conn.hermes-agent", "user_id": "u1", "meta": {}, "params": {}}},
        "a3": {"id": "a3", "name": "收起的", "info": {"base_model_id": "conn.gpt-chat", "user_id": "u1", "meta": {"assistant": {"archived": True}}, "params": {}}},
        "a4": {"id": "a4", "name": "别人的私有", "info": {"base_model_id": "conn.gpt-chat", "user_id": "u9", "access_control": {}, "meta": {}, "params": {}}},
        "a5": {"id": "a5", "name": "公开的", "info": {"base_model_id": "conn.gpt-chat", "user_id": "u9", "access_control": None, "meta": {}, "params": {}}},
        "hidden": {"id": "hidden", "name": "h", "info": {"meta": {"hidden": True}}},
        "94dae559.jev-latest": {"id": "94dae559.jev-latest", "name": "jev-latest"},
        "a6": {"id": "a6", "name": "判断助手", "info": {"base_model_id": "94dae559.jev-latest", "user_id": "u1", "meta": {}, "params": {}}},
    }
    assistants, bases = desk.lib.library(models_map, USER)
    assert sorted(a["id"] for a in assistants) == ["a1", "a5"]
    a1 = next(a for a in assistants if a["id"] == "a1")
    assert a1["editable"] is True and a1["hidden"] is True and a1["ref"] == "model:a1"
    assert [b["name"] for b in bases] == ["gpt-chat", "deepseek-chat"]
    other = SimpleNamespace(id="u2", role="user")
    assert all(a["editable"] is False for a in desk.lib.library(models_map, other)[0])


# ---------------------------------------------------------------------------------------------
# The API


class _Stream:
    def __init__(self, text, delay=0.0):
        self.text = text
        self.delay = delay

    @property
    def body_iterator(self):
        async def gen():
            for ch in [self.text[i : i + 4] for i in range(0, len(self.text), 4)]:
                if self.delay:
                    await asyncio.sleep(self.delay)
                yield f'data: {json.dumps({"choices": [{"delta": {"content": ch}}]}, ensure_ascii=False)}\n\n'
            yield "data: [DONE]\n\n"

        return gen()


@pytest.fixture
def env(monkeypatch):
    # 结论卡片 (utils/mode_card.py) is AGY's: never designed for real here
    from open_webui.routers import discussions
    from open_webui.utils import mode_card

    from open_webui.utils import message_card

    async def _no_card(text, **_kw):
        return {"status": "skipped"}

    async def _no_search(*args, **kwargs):
        return {"queries": [], "docs": [], "skipped": True}

    monkeypatch.setattr(mode_card, "design", _no_card)
    monkeypatch.setattr(discussions, "_search", _no_search)
    engine = create_engine("sqlite:///:memory:")
    chats_mod.Chat.__table__.create(engine)
    models_mod.Model.__table__.create(engine)
    session = sessionmaker(bind=engine)

    @contextmanager
    def get_db():
        with session() as db:
            yield db

    monkeypatch.setattr(chats_mod, "get_db", get_db)
    monkeypatch.setattr(models_mod, "get_db", get_db)
    monkeypatch.setattr(chats_mod.ChatMessages, "upsert_message", lambda **_kwargs: None)

    calls, events, after = [], [], []
    state = {"plan": {}, "delay": 0.0, "fail": set(), "plan_fail": False}

    async def fake_completion(request, payload, user, bypass_filter=False):
        model, messages = payload["model"], payload["messages"]
        calls.append((model, messages))
        if _is_plan(messages):
            if state["plan_fail"]:
                return _Stream("我不想给 JSON")
            return _Stream(json.dumps(state["plan"], ensure_ascii=False))
        if model in state["fail"]:
            raise RuntimeError(f"{model} is down")
        return _Stream(f"{model} 的回答：要点一。", state["delay"])

    monkeypatch.setattr(chat_utils, "generate_chat_completion", fake_completion)

    async def fake_all_models(request, user=None):
        models = dict(BASES)
        for row in models_mod.Models.get_all_models():
            if row.base_model_id and row.is_active:
                models[row.id] = {"id": row.id, "name": row.name, "info": row.model_dump()}
        request.state.MODELS, request.state.MODELS_AMBIGUOUS = models, set()
        return list(models.values())

    monkeypatch.setattr(models_utils, "get_all_models", fake_all_models)

    def emitter(user, chat_id, message_id):
        async def emit(event):
            events.append(event)

        return emit

    monkeypatch.setattr(api, "_emitter", emitter)
    monkeypatch.setattr(message_card, "_emitter", lambda user_id, chat_id, message_id: emitter(None, chat_id, message_id))

    async def fake_after_done(request, user, chat_id, run):
        after.append((chat_id, run["status"]))

    monkeypatch.setattr(api, "_after_done", fake_after_done)
    request = SimpleNamespace(
        state=SimpleNamespace(MODELS=None, MODELS_AMBIGUOUS=set()),
        app=SimpleNamespace(state=SimpleNamespace(config=SimpleNamespace(ENABLE_WEB_SEARCH=True, USER_PERMISSIONS={}))),
    )
    desk.LIVE.clear()
    api._recent.clear()
    yield SimpleNamespace(request=request, calls=calls, events=events, after=after, state=state)
    desk.LIVE.clear()
    api._recent.clear()
    engine.dispose()


async def _settle(chat_id):
    live = desk.LIVE.get(chat_id)
    if live and live.task:
        await live.task
    await asyncio.sleep(0)


def _ask(env, question="帮我审一份租房合同", **kw):
    return api.create_answer(env.request, api.CreateForm(question=question, **kw), USER)


CREATE_PLAN = {
    "action": "create",
    "reason": "合同审查需要律师视角",
    "web_search": False,
    "change": "能逐条审查合同风险",
    "assistant": {"name": "合同审查", "emoji": "⚖️", "description": "逐条找合同风险", "system_prompt": LAWYER_PROMPT, "base_model": "deepseek-chat"},
}


def test_a_new_assistant_is_created_and_answers_in_an_ordinary_chat(env):
    env.state["plan"] = CREATE_PLAN

    async def scenario():
        detail = await _ask(env, planner="conn.gpt-chat")
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    rows = [m for m in models_mod.Models.get_all_models() if m.base_model_id]
    assert len(rows) == 1
    row = rows[0]
    assert row.name == "合同审查" and row.base_model_id == "conn.deepseek-chat" and row.params.system == LAWYER_PROMPT
    assert row.access_control == {} and row.meta.tags == [{"name": "精答"}]
    # made by a workbench: hidden from the model menus, version 1, source 精答
    assert row.meta.model_dump()["hidden"] is True
    assert row.meta.model_dump()["assistant"]["version"] == 1 and row.meta.model_dump()["assistant"]["source"] == "answer"
    # the chat keeps the version it started with
    assert chats_mod.ChatTable().get_chat_by_id(chat_id).meta["assistant_pins"][row.id]["version"] == 1
    assert row.meta.profile_image_url.startswith("data:image/svg+xml")
    # the planner was the dispatcher, the new assistant answered (by its id: the app adds its prompt)
    assert env.calls[0][0] == "conn.gpt-chat" and env.calls[1][0] == row.id
    assert env.calls[1][1] == [{"role": "user", "content": "帮我审一份租房合同"}]

    detail = asyncio.run(api.get_answer(chat_id, USER))
    run = detail["run"]
    assert run["status"] == "done" and run["plan"]["action"] == "create" and run["plan"]["reason"] == "合同审查需要律师视角"
    assert run["assistant"]["id"] == row.id and run["assistant"]["action"] == "create" and "before" not in run["assistant"]
    assert run["answer"]["content"] == f"{row.id} 的回答：要点一。"
    chat = chats_mod.ChatTable().get_chat_by_id(chat_id)
    message = chat.chat["history"]["messages"][run["id"]]
    assert message["done"] is True and message["model"] == row.id and message["modelName"] == "合同审查"
    assert chat.chat["models"] == [row.id]
    assert chat.chat["history"]["messages"][run["userMessageId"]]["models"] == [row.id]
    assert chat.meta["answer_desk"]["assistant"]["name"] == "合同审查" and chat.meta["answer_desk"]["status"] == "done"
    assert env.after == [(chat_id, "done")]
    kinds = [e["data"]["kind"] for e in env.events if e["type"] == "answer"]
    assert "delta" in kinds and kinds[-1] == "end"

    listed = asyncio.run(api.list_answers(USER))["items"]
    assert listed[0]["id"] == chat_id and listed[0]["assistant"]["name"] == "合同审查"
    library = asyncio.run(api.list_assistants(env.request, USER))
    assert library["may_create"] is True and library["assistants"][0]["name"] == "合同审查"
    assert library["assistants"][0]["baseName"] == "deepseek-chat" and "prompt" not in library["assistants"][0]


def test_an_upgrade_keeps_the_old_prompt_and_can_be_undone(env):
    env.state["plan"] = CREATE_PLAN

    async def first():
        detail = await _ask(env)
        await _settle(detail["id"])

    asyncio.run(first())
    row = next(m for m in models_mod.Models.get_all_models() if m.base_model_id)
    upgraded = LAWYER_PROMPT + "\n劳动合同还要核对试用期、竞业限制和社保条款。"
    env.state["plan"] = {"action": "update", "assistant_id": row.id, "reason": "同领域", "change": "会审劳动合同", "assistant": {"system_prompt": upgraded}}

    async def second():
        detail = await _ask(env, question="劳动合同里的竞业限制合理吗？")
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(second())
    row = models_mod.Models.get_model_by_id(row.id)
    assert row.params.system == upgraded
    record = row.meta.model_dump()["assistant"]
    assert record["version"] == 2
    assert record["revisions"][-1]["system"] == LAWYER_PROMPT and record["revisions"][-1]["runRef"] == f"answer:{chat_id}"
    run = asyncio.run(api.get_answer(chat_id, USER))["run"]
    assert run["assistant"]["action"] == "update" and run["assistant"]["system"] == upgraded and "before" not in run["assistant"]

    detail = asyncio.run(api.revert_upgrade(env.request, chat_id, USER))
    assert detail["run"]["assistant"]["reverted"] is True
    row = models_mod.Models.get_model_by_id(row.id)
    record = row.meta.model_dump()["assistant"]
    assert row.params.system == LAWYER_PROMPT and record["version"] == 3 and record["revisions"][-1]["source"] == "undo"
    assert chats_mod.ChatTable().get_chat_by_id(chat_id).meta["assistant_pins"][row.id]["version"] == 3
    with pytest.raises(HTTPException) as again:
        asyncio.run(api.revert_upgrade(env.request, chat_id, USER))
    assert again.value.status_code == 400


def test_an_upgrade_changed_since_is_not_undone(env):
    env.state["plan"] = CREATE_PLAN

    async def first():
        await _settle((await _ask(env))["id"])

    asyncio.run(first())
    row = next(m for m in models_mod.Models.get_all_models() if m.base_model_id)
    env.state["plan"] = {"action": "update", "assistant_id": row.id, "assistant": {"system_prompt": LAWYER_PROMPT + "（加强版）"}}

    async def second():
        detail = await _ask(env, question="第二问")
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(second())
    current = models_mod.Models.get_model_by_id(row.id)
    form = models_mod.ModelForm(**{**current.model_dump(), "params": {"system": "用户自己改过"}})
    models_mod.Models.update_model_by_id(row.id, form)
    with pytest.raises(HTTPException) as changed:
        asyncio.run(api.revert_upgrade(env.request, chat_id, USER))
    assert changed.value.status_code == 409


def test_a_user_who_may_not_keep_assistants_gets_a_one_off_one(env, monkeypatch):
    env.state["plan"] = CREATE_PLAN
    monkeypatch.setattr(api, "_may_write_library", lambda request, user: False)

    async def scenario():
        detail = await _ask(env)
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    assert [m for m in models_mod.Models.get_all_models() if m.base_model_id] == []
    run = asyncio.run(api.get_answer(chat_id, USER))["run"]
    assert run["assistant"]["action"] == "temporary" and run["assistant"]["saved"] is False
    # the base model answers with the assistant's prompt given as the system message
    assert env.calls[-1][0] == "conn.deepseek-chat"
    assert env.calls[-1][1][0] == {"role": "system", "content": LAWYER_PROMPT}
    assert "may not save" in env.calls[0][1][1]["content"]
    chat = chats_mod.ChatTable().get_chat_by_id(chat_id)
    assert chat.chat["models"] == ["conn.gpt-chat"]  # not switched to a model that is not saved


def test_a_failed_dispatch_still_answers_with_the_dispatcher(env):
    env.state["plan_fail"] = True

    async def scenario():
        detail = await _ask(env, planner="conn.gpt-chat")
        await _settle(detail["id"])
        return detail["id"]

    run = asyncio.run(api.get_answer(asyncio.run(scenario()), USER))["run"]
    assert run["status"] == "done" and run["plan"]["status"] == "error" and run["plan"]["action"] == "direct"
    assert run["assistant"]["id"] == "conn.gpt-chat" and run["answer"]["content"].startswith("conn.gpt-chat")


def test_web_research_feeds_numbered_sources_and_the_chat_lists_them(env, monkeypatch):
    from open_webui.routers import discussions

    async def fake_search(request, user, moderator, question, history, **kwargs):
        assert kwargs["budget"] == desk.RESEARCH_BUDGET_SECONDS
        await kwargs["on_progress"]({"queries": ["租房合同 押金 规定"]})
        return {
            "queries": ["租房合同 押金 规定"],
            "docs": [{"url": "https://law.example/a", "title": "押金规定", "content": "押金" * 60}],
            "note": "时间不够，跳过二次补查",
        }

    monkeypatch.setattr(discussions, "_search", fake_search)
    env.state["plan"] = {**CREATE_PLAN, "web_search": True}

    async def scenario():
        detail = await _ask(env)
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    run = asyncio.run(api.get_answer(chat_id, USER))["run"]
    assert run["research"]["status"] == "done" and run["research"]["sources"][0]["n"] == 1
    assert run["research"]["note"] == "时间不够，跳过二次补查"
    assert "[1] 押金规定 — https://law.example/a" in env.calls[-1][1][-1]["content"]
    content = chats_mod.ChatTable().get_chat_by_id(chat_id).chat["history"]["messages"][run["id"]]["content"]
    assert content.endswith("1. [押金规定](https://law.example/a)") and "资料来源" in content

    # research off on the page: the dispatcher is told and its wish ignored
    env.calls.clear()

    async def no_web():
        detail = await _ask(env, question="另一个问题", research=False)
        await _settle(detail["id"])
        return detail["id"]

    run = asyncio.run(api.get_answer(asyncio.run(no_web()), USER))["run"]
    assert run["research"] is None and '"web_search" must be false' in env.calls[0][1][1]["content"]


def test_a_question_nothing_can_be_looked_up_for_is_answered_without_notes(env, monkeypatch):
    from open_webui.routers import discussions

    async def fake_search(request, user, moderator, question, history, **kwargs):
        return {"queries": [], "docs": [], "skipped": True}

    monkeypatch.setattr(discussions, "_search", fake_search)
    env.state["plan"] = {**CREATE_PLAN, "web_search": True}

    async def scenario():
        detail = await _ask(env, question="写一首春天的诗")
        await _settle(detail["id"])
        return detail["id"]

    run = asyncio.run(api.get_answer(asyncio.run(scenario()), USER))["run"]
    assert run["status"] == "done" and run["research"]["status"] == "skipped" and run["research"]["sources"] == []
    assert "Notes gathered from the web" not in env.calls[-1][1][-1]["content"]


def test_an_answer_whose_own_search_fails_is_made_again_without_it(env, monkeypatch):
    from open_webui.routers import discussions
    from open_webui.utils import chat as chat_utils, mode_chats

    mode_chats.NATIVE_SEARCH_FAILED.clear()

    async def fake_search(request, user, moderator, question, history, **kwargs):
        return {"queries": ["q"], "docs": [{"url": "https://a.example", "title": "A", "content": "资料" * 60}]}

    async def every_model_browses(request, user, model_ids):
        return set(model_ids)

    monkeypatch.setattr(discussions, "_search", fake_search)
    monkeypatch.setattr(mode_chats, "native_search_models", every_model_browses)
    plain = chat_utils.generate_chat_completion
    native = []

    async def no_relay_search(request, payload, user, bypass_filter=False):
        native.append(bool(payload.get("native_web_search")))
        if payload.get("native_web_search"):
            raise RuntimeError("Responses API upstream error (503)")
        return await plain(request, payload, user)

    monkeypatch.setattr(chat_utils, "generate_chat_completion", no_relay_search)
    env.state["plan"] = {**CREATE_PLAN, "web_search": True}

    async def scenario():
        detail = await _ask(env)
        await _settle(detail["id"])
        return detail["id"]

    run = asyncio.run(api.get_answer(asyncio.run(scenario()), USER))["run"]
    assert run["status"] == "done" and run["answer"]["status"] == "done"
    assert native[-2:] == [True, False]  # with its own search, then without
    assert run["assistant"]["id"] in mode_chats.NATIVE_SEARCH_FAILED
    assert "search the web yourself" not in env.calls[-1][1][-1]["content"]
    mode_chats.NATIVE_SEARCH_FAILED.clear()


def _live_answer(route, search=None, inspect=None, *, web_allowed=True, on_state=None, persist=None):
    run = desk.new_run(
        question="Postgres 新版有什么变化？", planner={"model": "planner", "name": "调度"},
        user_message_id="u", message_id="answer", web_allowed=web_allowed, local_inspect=inspect is not None,
    )
    states = []

    async def emit(event):
        data = event["data"]
        if data["kind"] == "state":
            states.append(data["run"])
            if on_state:
                await on_state(data["run"])

    async def call_model(model, messages):
        return _Stream("已查阅资料 [1]。")

    live = desk.LiveAnswer(
        chat_id="parallel-answer", user_id="u1", run=run, emit=emit, call_model=call_model,
        route=route, persist=persist or (lambda run: None), search=search, inspect=inspect,
    )
    return live, states


def test_answer_reuses_prefetch_and_reports_progress_before_and_after_dispatch():
    async def scenario():
        prefetched = asyncio.Event()
        researching = asyncio.Event()
        finish_inspect = asyncio.Event()
        searched = []

        async def route(run):
            await prefetched.wait()
            assert run["status"] == "routing" and run["research"] is None
            return {"webSearch": True}, {"id": "writer"}

        async def search(question, *, on_progress):
            searched.append(question)
            await on_progress({"queries": ["首轮"], "found": 1})
            prefetched.set()
            await researching.wait()
            await on_progress({"queries": ["首轮", "补查"]})
            await on_progress({"found": 2})
            await on_progress({"found": 2})  # identical updates need no second state
            return {
                "queries": ["首轮", "补查"], "note": "部分未查完",
                "docs": [{"url": "https://db.example", "title": "数据库", "content": "资料内容" * 40}],
            }

        async def inspect(question, background):
            await finish_inspect.wait()
            return {"summary": "本机证据"}

        async def on_state(run):
            if run["status"] == "researching":
                researching.set()
            if run["status"] == "inspecting":
                finish_inspect.set()

        live, states = _live_answer(route, search, inspect, on_state=on_state)
        await asyncio.wait_for(live.run_all(), 2)
        run = live.run
        research = run["research"]
        assert searched == [run["question"]]
        assert research["startedAt"] <= run["plan"]["endedAt"]
        assert all(state["research"] is None for state in states if state["status"] == "routing")
        progress = [state["research"] for state in states if (state["research"] or {}).get("status") == "running"]
        assert [(step["queries"], step["found"]) for step in progress] == [
            (["首轮"], 1), (["首轮", "补查"], 1), (["首轮", "补查"], 2),
        ]
        assert any(state["status"] == "inspecting" and state["research"]["status"] == "done" for state in states)
        assert run["status"] == "done" and run["localInspect"]["status"] == "done"
        assert research["status"] == "done" and research["note"] == "部分未查完"
        assert research["sources"][0]["url"] == "https://db.example"

    asyncio.run(scenario())


@pytest.mark.parametrize("failed_early", [False, True])
def test_answer_discards_prefetch_when_dispatch_does_not_request_web(failed_early):
    async def scenario():
        searching = asyncio.Event()
        cancelled = asyncio.Event()

        async def route(run):
            await searching.wait()
            return {"webSearch": False}, {"id": "writer"}

        async def search(question):  # old one-argument callback
            searching.set()
            if failed_early:
                raise ValueError("预取失败")
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                cancelled.set()
                raise

        live, states = _live_answer(route, search)
        await asyncio.wait_for(live.run_all(), 2)
        assert live.run["status"] == "done"
        assert all(state["research"] is None for state in states)
        assert cancelled.is_set() == (not failed_early)

    asyncio.run(scenario())


def test_answer_inspects_during_dispatch_then_reports_inspecting_without_web():
    async def scenario():
        started = asyncio.Event()
        finish = asyncio.Event()

        async def route(run):
            await started.wait()
            assert run["status"] == "routing" and run["localInspect"]["status"] == "running"
            return {"webSearch": False}, {"id": "writer"}

        async def inspect(question, background):
            started.set()
            await finish.wait()
            return {"summary": "本机证据"}

        async def on_state(run):
            if run["status"] == "inspecting":
                finish.set()

        live, states = _live_answer(route, inspect=inspect, web_allowed=False, on_state=on_state)
        await asyncio.wait_for(live.run_all(), 2)
        assert live.run["status"] == "done"
        assert live.run["localInspect"]["startedAt"] <= live.run["plan"]["endedAt"]
        assert any(state["status"] == "inspecting" and state["plan"]["status"] == "done" for state in states)

    asyncio.run(scenario())


def test_answer_stop_during_dispatch_joins_prefetch_and_inspection_before_saving():
    async def scenario():
        stages = ("route", "search", "inspect")
        started = {stage: asyncio.Event() for stage in stages}
        cleaning = {stage: asyncio.Event() for stage in stages}
        cleaned, snapshots = [], []
        finish = asyncio.Event()

        async def block(stage):
            started[stage].set()
            try:
                await asyncio.Event().wait()
            finally:
                cleaning[stage].set()
                if stage != "route":
                    await finish.wait()
                cleaned.append(stage)

        async def route(run):
            await block("route")

        async def search(question, **kwargs):
            await block("search")

        async def inspect(question, background):
            await block("inspect")

        def persist(run):
            snapshots.append((run["status"], tuple(cleaned)))

        live, states = _live_answer(route, search, inspect, persist=persist)
        desk.start_live(live)
        await asyncio.wait_for(asyncio.gather(*(event.wait() for event in started.values())), 2)
        stop = asyncio.create_task(desk.stop_live(live.chat_id))
        try:
            await asyncio.wait_for(asyncio.gather(*(event.wait() for event in cleaning.values())), 2)
            assert live.run["endedAt"] is None and live.chat_id in desk.LIVE
            stop_again = asyncio.create_task(desk.stop_live(live.chat_id))
            completed, _ = await asyncio.wait({stop, stop_again}, timeout=0.02, return_when=asyncio.FIRST_COMPLETED)
            assert not completed
        finally:
            finish.set()
        assert await asyncio.wait_for(asyncio.gather(stop, stop_again), 2) == [True, True]
        assert live.run["status"] == "stopped" and live.run["localInspect"]["status"] == "stopped"
        assert live.run["research"] is None and live.chat_id not in desk.LIVE
        status, settled = snapshots[-1]
        assert status == "stopped" and set(settled) == set(stages)

    asyncio.run(scenario())


def test_answer_stop_while_publishing_first_research_state_joins_transferred_prefetch():
    async def scenario():
        searching = asyncio.Event()
        publishing = asyncio.Event()
        stopped = asyncio.Event()

        async def route(run):
            await searching.wait()
            return {"webSearch": True}, {"id": "writer"}

        async def search(question):
            searching.set()
            try:
                await asyncio.Event().wait()
            finally:
                stopped.set()

        async def on_state(run):
            if (run["research"] or {}).get("status") == "running":
                publishing.set()
                await asyncio.Event().wait()

        live, _ = _live_answer(route, search, on_state=on_state)
        desk.start_live(live)
        await asyncio.wait_for(publishing.wait(), 2)
        assert await asyncio.wait_for(desk.stop_live(live.chat_id), 2)
        assert stopped.is_set() and live.chat_id not in desk.LIVE
        assert live.run["status"] == "stopped" and live.run["research"]["status"] == "stopped"

    asyncio.run(scenario())


def test_answer_messages_offer_the_models_own_search():
    run = {"question": "PG 18 什么时候发布", "assistant": {"saved": True}, "research": {"sources": [{"n": 1, "url": "https://a", "title": "A", "excerpt": "e"}]}}
    assert "search the web yourself" not in desk.answer_messages(run)[-1]["content"]
    assert "the notes miss something" in desk.answer_messages(run, browse=True)[-1]["content"]


def test_stop_then_retry_answers_again_with_the_same_assistant(env):
    env.state["plan"] = CREATE_PLAN
    env.state["delay"] = 0.05

    async def scenario():
        detail = await _ask(env)
        for _ in range(100):
            await asyncio.sleep(0.02)
            if (desk.LIVE[detail["id"]].run["answer"]["content"]):
                break
        stopped = await api.stop_answer(detail["id"], api.StopForm(execution_id=detail["run"]["executionId"]), USER)
        assert stopped["run"]["status"] == "stopped" and stopped["run"]["answer"]["status"] == "stopped"
        env.state["delay"] = 0.0
        planner_calls = sum(1 for _, m in env.calls if _is_plan(m))
        retry = await api.retry_answer(env.request, detail["id"], USER)
        assert retry["run"]["id"] == detail["run"]["id"]
        assert retry["run"]["executionId"] != detail["run"]["executionId"]
        with pytest.raises(HTTPException) as stale:
            await api.stop_answer(detail["id"], api.StopForm(execution_id=detail["run"]["executionId"]), USER)
        assert stale.value.status_code == 409
        await _settle(detail["id"])
        assert sum(1 for _, m in env.calls if _is_plan(m)) == planner_calls  # not dispatched again
        return detail["id"]

    chat_id = asyncio.run(scenario())
    run = asyncio.run(api.get_answer(chat_id, USER))["run"]
    assert run["status"] == "done" and run["answer"]["status"] == "done"
    assert len([m for m in models_mod.Models.get_all_models() if m.base_model_id]) == 1
    with pytest.raises(HTTPException):
        asyncio.run(api.retry_answer(env.request, chat_id, USER))


def test_an_error_is_reported_and_a_restart_reads_as_interrupted(env):
    env.state["plan"] = CREATE_PLAN

    async def failing():
        original = chat_utils.generate_chat_completion

        async def broken(request, payload, user, bypass_filter=False):
            if _is_plan(payload["messages"]):
                return await original(request, payload, user)
            raise RuntimeError("invalid api key")

        chat_utils.generate_chat_completion = broken
        try:
            detail = await _ask(env)
            await _settle(detail["id"])
        finally:
            chat_utils.generate_chat_completion = original
        return detail["id"]

    chat_id = asyncio.run(failing())
    run = asyncio.run(api.get_answer(chat_id, USER))["run"]
    assert run["status"] == "error" and "invalid api key" in run["error"] and run["answer"]["status"] == "error"
    assert env.after == []

    # a run marked going with no live task: cut off by a restart
    chat = chats_mod.ChatTable().get_chat_by_id(chat_id)
    message_id = chat.chat["answerDesk"]["messageId"]
    stored = dict(chat.chat["history"]["messages"][message_id]["answer_desk"])
    stored["status"] = "answering"
    stored["answer"] = {**stored["answer"], "status": "streaming", "startedAt": 1}
    chats_mod.Chats.upsert_message_to_chat_by_id_and_message_id(chat_id, message_id, {"answer_desk": stored})
    chats_mod.Chats.set_chat_meta_value_by_id(chat_id, "answer_desk", {"status": "answering"})
    assert asyncio.run(api.list_answers(USER))["items"][0]["status"] == "interrupted"
    run = asyncio.run(api.get_answer(chat_id, USER))["run"]
    assert run["status"] == "interrupted" and run["answer"]["status"] == "stopped"


def test_the_same_question_is_one_run_and_capacity_is_limited(env, monkeypatch):
    env.state["plan"] = CREATE_PLAN
    env.state["delay"] = 0.05

    async def scenario():
        first = await _ask(env, client_key="k1")
        again = await _ask(env, client_key="k1")
        assert again["id"] == first["id"] and again["deduplicated"] is True
        double_tap = await _ask(env)
        assert double_tap["id"] == first["id"]
        monkeypatch.setattr(desk, "MAX_RUNNING_PER_USER", 1)
        with pytest.raises(HTTPException) as busy:
            await _ask(env, question="别的问题")
        assert busy.value.status_code == 429
        await api.delete_answer(first["id"], USER)
        assert chats_mod.ChatTable().get_chat_by_id(first["id"]) is None

    asyncio.run(scenario())
    with pytest.raises(HTTPException):
        asyncio.run(_ask(env, question="  "))


def test_a_question_from_a_chat_brings_the_conversation_as_background(env):
    env.state["plan"] = CREATE_PLAN

    async def scenario():
        context = {"text": "用户：我在北京租房\n助手：好的", "title": "租房", "chat_id": "c-1"}
        detail = await _ask(env, question="押金多久退？", context=context)
        await _settle(detail["id"])
        return detail["id"]

    run = asyncio.run(api.get_answer(asyncio.run(scenario()), USER))["run"]
    assert run["context"] == {"text": "用户：我在北京租房\n助手：好的", "title": "租房", "chatId": "c-1"}
    plan_payload = env.calls[0][1][1]["content"]
    assert '"background": "用户：我在北京租房' in plan_payload
    asked = env.calls[-1][1][-1]["content"]
    assert asked.startswith("Background: the user's earlier conversation「租房」") and asked.endswith("Question: 押金多久退？")


# --- 派发方式「精答」: a chat message becomes a run, its answer comes back ------------------------


@pytest.mark.parametrize("raw", [False, True])
def test_a_chat_message_becomes_a_run_and_its_answer_comes_back(env, monkeypatch, attachments, tmp_path, raw):
    from open_webui import tasks
    from open_webui.utils import hermes_notify, mode_dispatch, team_chats

    env.state["plan"] = CREATE_PLAN
    if raw:
        path = tmp_path / "contract.txt"
        path.write_text("押金七日内退还", encoding="utf-8")
        attachments["doc"].data = {}
        attachments["doc"].path = str(path)
    messages = {
        "q0": {"id": "q0", "parentId": None, "childrenIds": ["r0"], "role": "user", "content": "我在北京租房"},
        "r0": {"id": "r0", "parentId": "q0", "childrenIds": ["q1"], "role": "assistant", "content": "好的", "model": "hermes-agent", "done": True},
        "q1": {"id": "q1", "parentId": "r0", "childrenIds": ["r1"], "role": "user", "content": "押金多久退？"},
        "r1": {"id": "r1", "parentId": "q1", "childrenIds": [], "role": "assistant", "content": "", "model": "hermes-agent", "done": False},
    }
    origin = chats_mod.ChatTable().insert_new_chat(
        "u1", chats_mod.ChatForm(chat={"title": "租房", "models": ["hermes-agent"], "history": {"messages": messages, "currentId": "r1"}})
    ).id
    jobs, emitted = [], []
    real_create_task = tasks.create_task

    def create_task(coro, id=None, **kwargs):
        if id != origin:  # the run's own task runs as usual
            return real_create_task(coro, id=id, **kwargs)
        jobs.append(coro)
        return "task-1", None

    async def emitter(event):
        emitted.append(event)

    async def no_folder(*args, **kwargs):
        return None

    monkeypatch.setattr("open_webui.socket.main.get_event_emitter", lambda metadata: emitter)
    monkeypatch.setattr(tasks, "create_task", create_task)
    monkeypatch.setattr(team_chats, "sort_into_folder", no_folder)
    form = {
        "messages": [
            {"role": "user", "content": [{"type": "text", "text": "我在北京租房"},
                {"type": "image_url", "image_url": {"url": "openwebui-file://image"}}]},
            {"role": "assistant", "content": "好的"},
            {"role": "user", "content": [{"type": "text", "text": "押金多久退？"}]},
        ]
    }

    async def scenario():
        metadata = {"chat_id": origin, "message_id": "r1", "session_id": "sid-1", "files": [{"id": "doc", "type": "file"}]}
        await mode_dispatch.run_mode_dispatch(env.request, form, USER, metadata, "hermes-agent", "answer")
        await jobs[0]
        reply = chats_mod.ChatTable().get_chat_by_id(origin).chat["history"]["messages"]["r1"]
        await _settle(reply["mode_dispatch"]["chat_id"])
        return reply

    reply = asyncio.run(scenario())
    run_chat_id = reply["mode_dispatch"]["chat_id"]
    assert reply["done"] is True and reply["mode_dispatch"]["kind"] == "answer" and "已交给精答" in reply["content"]
    assert chats_mod.ChatTable().get_chat_by_id(origin).title == "租房"  # a named chat keeps its name
    run = asyncio.run(api.get_answer(run_chat_id, USER))["run"]
    assert run["question"] == "押金多久退？" and run["status"] == "done"
    assert [f["id"] for f in run["files"]] == ["doc", "image"]
    assert all("押金七日内退还" in str(messages[-1]["content"]) for _, messages in env.calls)
    assert all(messages[-1]["content"][1]["image_url"]["url"].startswith("data:image/png") for _, messages in env.calls)
    assert "文件会一起交给助手" in reply["content"]
    assert run["origin"] == {"chatId": origin, "messageId": "r1"}
    assert run["context"] == {"text": "用户：我在北京租房\n\nHermes：好的", "title": "租房", "chatId": origin}
    assert env.after == [(run_chat_id, "done")]
    # one conversation in the history, as for a 协作台 team: the chat it was sent from, marked 精答
    # (the sidebar is told to read its list again); the run's own chat is on the 精答 page
    assert emitted[1] == {"type": "chat:title", "data": "租房"}
    table = chats_mod.ChatTable()
    assert table.get_chat_by_id(run_chat_id).meta["dispatched_from"] == origin
    assert table.get_chat_by_id(origin).meta["mode_dispatch"] == ["answer"]
    listed = [c.id for c in table.get_chat_title_id_list_by_user_id("u1", include_folders=True)]
    assert origin in listed and run_chat_id not in listed
    assert run_chat_id in [row["id"] for row in asyncio.run(api.list_answers(USER))["items"]]

    posted = []

    async def show(request, **kwargs):
        posted.append(kwargs)
        return {"status": True}

    monkeypatch.setattr(hermes_notify, "show_notification_report", show)
    out = asyncio.run(api.report_back(env.request, run_chat_id, USER))
    assert out == {"chat_id": origin, "posted": True, "duplicate": False}
    sent = posted[0]
    assert sent["chat_id"] == origin and sent["source"] == "answer" and sent["quiet"] is True
    # the tab it was sent from counts as someone looking: no away push while it is open
    assert sent["session_id"] == "sid-1" and run_chat_id not in mode_dispatch._sessions
    assert sent["notice"].startswith("[精答结果] 「押金多久退？」由「⚖️合同审查」回答，下面是它的回答。")
    assert sent["run_id"] == f"answer:{run_chat_id}:{run['id']}"
    assert sent["content"].endswith("的回答：要点一。")

    # a run asked on its own page has nowhere to go back to
    own = asyncio.run(_ask(env, question="另一个问题"))
    asyncio.run(_settle(own["id"]))
    with pytest.raises(HTTPException) as refused:
        asyncio.run(api.report_back(env.request, own["id"], USER))
    assert refused.value.status_code == 400


def test_runs_sent_from_a_chat_before_the_mark_leave_the_history_once(env):
    from open_webui.utils import mode_dispatch

    table = chats_mod.ChatTable()

    def chat(meta=None, messages=None):
        payload = {"title": "t", "history": {"messages": messages or {}, "currentId": None}}
        return table.insert_new_chat("u1", chats_mod.ChatForm(chat=payload), meta=meta).id

    origin = chat()
    talk = chat()
    answer = chat({"answer_desk": {"v": 1}}, {"a": {"id": "a", "answer_desk": {"origin": {"chatId": origin, "messageId": "r1"}}}})
    room = chat({"discussion_room": {"v": 1}}, {"b": {"id": "b", "discussion_room": {"origin": {"chatId": talk, "messageId": "r2"}}}})
    own = chat({"answer_desk": {"v": 1}}, {"c": {"id": "c", "answer_desk": {"question": "q"}}})
    orphan = chat({"answer_desk": {"v": 1}}, {"d": {"id": "d", "answer_desk": {"origin": {"chatId": "gone", "messageId": "r"}}}})
    mode_dispatch._backfilled.discard("u1")

    assert mode_dispatch.backfill("u1") == 2
    assert mode_dispatch.backfill("u1") == 0  # once per user and process
    assert table.get_chat_by_id(answer).meta["dispatched_from"] == origin
    assert table.get_chat_by_id(room).meta["dispatched_from"] == talk
    assert table.get_chat_by_id(origin).meta["mode_dispatch"] == ["answer"]
    assert table.get_chat_by_id(talk).meta["mode_dispatch"] == ["discuss"]
    # a run asked on its page, or whose chat is gone, stays in the history
    listed = {c.id for c in table.get_chat_title_id_list_by_user_id("u1", include_folders=True)}
    assert listed == {origin, talk, own, orphan}
    mode_dispatch.mark_chat(origin, "discuss")
    mode_dispatch.mark_chat(origin, "discuss")
    assert table.get_chat_by_id(origin).meta["mode_dispatch"] == ["answer", "discuss"]
    mode_dispatch._backfilled.discard("u1")


def test_a_dispatch_without_words_or_in_a_temporary_chat_says_why(env, monkeypatch):
    from open_webui import tasks
    from open_webui.utils import mode_dispatch

    jobs, saved = [], []
    monkeypatch.setattr("open_webui.socket.main.get_event_emitter", lambda metadata: (lambda event: asyncio.sleep(0)))
    monkeypatch.setattr(tasks, "create_task", lambda coro, id=None, **kw: (jobs.append(coro) or "t", None))
    monkeypatch.setattr(mode_dispatch.Chats, "upsert_message_to_chat_by_id_and_message_id",
                        lambda chat_id, message_id, fields: saved.append(fields))

    async def go(chat_id, form, files=None):
        meta = {"chat_id": chat_id, "message_id": "m", **({"files": files} if files else {})}
        await mode_dispatch.run_mode_dispatch(env.request, form, USER, meta, "hermes-agent", "answer")
        await jobs[-1]
        return saved[-1]

    pictures = [{"type": "image", "url": "/api/v1/files/f-1/content"}]
    only_files = asyncio.run(go("c-1", {"messages": [{"role": "user", "content": ""}]}, pictures))
    assert only_files["content"] == "没能交给精答：精答要一个写出来的问题，光有附件不够" and only_files["error"]
    assert "mode_dispatch" not in only_files
    temporary = asyncio.run(go("local", {"messages": [{"role": "user", "content": "问题"}]}))
    assert "临时对话" in temporary["content"]
    assert mode_dispatch.message_file_ids({"files": [*pictures, {"type": "file", "id": "f-2"}, {"type": "file", "file": {"id": "f-2"}}]}) == ["f-1", "f-2"]


def test_the_list_comes_a_page_at_a_time_and_searches_the_whole_history(env):
    env.state["plan"] = CREATE_PLAN

    async def scenario():
        out = []
        for q in ("押金多久退", "合同怎么签", "房租能不能涨"):
            detail = await _ask(env, question=q)
            await _settle(detail["id"])
            out.append(detail["id"])
        return out

    ids = asyncio.run(scenario())
    first = asyncio.run(api.list_answers(USER, limit=2))
    rest = asyncio.run(api.list_answers(USER, limit=2, before=first["next"]))
    assert first["total"] == 3 and rest["next"] is None
    # a refresh of the first page while a run goes does not count the history again
    assert asyncio.run(api.list_answers(USER, limit=2, count=False))["total"] is None
    assert sorted(d["id"] for d in first["items"] + rest["items"]) == sorted(ids)
    found = asyncio.run(api.list_answers(USER, q="房租"))
    assert [d["id"] for d in found["items"]] == [ids[2]]
    assert asyncio.run(api.list_answers(USER, status="live"))["items"] == []


def _picture_stubs(monkeypatch, drawn, gallery, url="/api/v1/files/pic-2/content"):
    from open_webui.utils import image_studio_record, mode_chats, mode_illustrate

    async def no_title(*args, **kwargs):
        return "标题", None

    async def condense(request, user, model_id, text, metadata):
        drawn.append((model_id, text, metadata["task"]))
        return "标题：合同"

    async def draw(request, user, template, content):
        return {"url": url, "model": "gpt-image", "template": "手绘万能图", "prompt": "画：" + content, "size": "1536x1024"}

    monkeypatch.setattr(mode_chats, "auto_title_and_folder", no_title)
    monkeypatch.setattr(mode_illustrate, "may_illustrate", lambda request, user: True)
    monkeypatch.setattr(mode_illustrate, "picture_template", lambda user_id: None)
    monkeypatch.setattr(mode_illustrate, "condense", condense)
    monkeypatch.setattr(mode_illustrate, "draw", draw)
    monkeypatch.setattr(image_studio_record, "record_chat_images_in_studio", lambda user_id, **kw: gallery.append(kw))


def test_a_finished_answer_is_done_with_its_text_alone(env, monkeypatch):
    """No picture and no card on their own: the "reply ready" notice and the report back go out with
    the text as soon as it is named."""
    from open_webui.utils import mode_card, mode_dispatch, mode_illustrate

    drawn, gallery, sent, designed = [], [], [], []
    _picture_stubs(monkeypatch, drawn, gallery)

    async def design(text, **_kw):
        designed.append(text)
        return {"status": "ready", "html": "<section class='hv'></section>"}

    monkeypatch.setattr(mode_card, "design", design)
    monkeypatch.setattr(mode_dispatch, "report_back_later", lambda request, kind, chat_id, run: sent.append(desk.stored_content(run)))
    env.state["plan"] = {"action": "direct", "reason": "直接答", "web_search": False}

    async def scenario(origin):
        detail = await _ask(env, planner="conn.gpt-chat")
        await _settle(detail["id"])
        run = desk.public_run((await api.get_answer(detail["id"], USER))["run"])
        await ORIGINAL_AFTER_DONE(env.request, USER, detail["id"], {**run, **({"origin": origin} if origin else {})})
        await mode_illustrate.settle()
        await mode_card.settle()
        return detail["id"], run

    chat_id, run = asyncio.run(scenario(None))
    assert drawn == [] and designed == [] and gallery == []
    assert mode_illustrate.DRAWING == {}
    done = [e for e in env.events if e["type"] == "chat:completion"]
    assert done[-1]["data"] == {"done": True, "title": "标题", "content": run["answer"]["content"][:400], "answer_desk": True}
    stored = asyncio.run(api.get_answer(chat_id, USER))["run"]
    assert not stored.get("illustration") and not stored.get("card")
    asyncio.run(scenario({"chatId": "c-1", "messageId": "m"}))
    assert sent and sent[-1] == run["answer"]["content"]


def test_what_was_said_of_the_sources_is_kept_for_the_other_devices(env):
    async def scenario():
        created = await _ask(env)
        await _settle(created["id"])
        return created["id"]

    chat_id = asyncio.run(scenario())
    detail = lambda: asyncio.run(api.get_answer(chat_id, USER))  # noqa: E731
    assert detail()["check"] is None

    def say(key, *verdicts):
        return asyncio.run(api.keep_check(chat_id, api.CheckForm(key=key, verdicts=list(verdicts)), USER))

    assert say("m:1", "yes")["verdicts"] == ["yes"]
    assert say("m:1", "yes", "no")["verdicts"] == ["yes", "no"]
    # a device that is behind does not take it back; another writing of the answer starts anew
    assert say("m:1", "no")["verdicts"] == ["yes", "no"] == detail()["check"]["verdicts"]
    assert say("m:2", "unsure")["verdicts"] == ["unsure"] == detail()["check"]["verdicts"]
    with pytest.raises(HTTPException):
        asyncio.run(api.keep_check(chat_id, api.CheckForm(key="m:2", verdicts=["yes"]), SimpleNamespace(id="someone", role="user")))


def test_a_picture_is_drawn_when_asked_for(env, monkeypatch):
    from open_webui.utils import mode_illustrate, work_activity

    drawn, gallery = [], []
    _picture_stubs(monkeypatch, drawn, gallery)
    rows = []
    original_condense = mode_illustrate.condense

    async def condense(*args):
        rows.append([row["note"] for row in work_activity._desks(USER.id)])
        return await original_condense(*args)

    monkeypatch.setattr(mode_illustrate, "condense", condense)
    env.state["plan"] = {"action": "direct", "reason": "直接答", "web_search": False}

    async def scenario():
        detail = await _ask(env, planner="conn.gpt-chat")
        await _settle(detail["id"])
        started = await api.make_picture(env.request, detail["id"], USER)
        again = await api.make_picture(env.request, detail["id"], USER)  # one at a time
        await mode_illustrate.settle()
        return detail["id"], started["run"], again["run"]

    chat_id, started, again = asyncio.run(scenario())
    run = asyncio.run(api.get_answer(chat_id, USER))["run"]
    assert started["illustration"]["status"] == "generating" and again["illustration"]["status"] == "generating"
    assert drawn == [("conn.gpt-chat", run["answer"]["content"], "answer_desk_illustration")]
    # 运行中 shows the answer while its picture is drawn
    assert rows == [["配图中"]] and mode_illustrate.DRAWING == {}
    assert gallery[0]["chat_id"] == chat_id and gallery[0]["message_id"] == run["id"]
    assert run["illustration"]["status"] == "ready"
    message = chats_mod.ChatTable().get_chat_by_id(chat_id).chat["history"]["messages"][run["id"]]
    assert message["content"] == f"![配图](/api/v1/files/pic-2/content)\n\n{run['answer']['content']}"
    states = [e["data"]["run"]["illustration"]["status"] for e in env.events
              if e["type"] == "answer" and e["data"]["kind"] == "state" and "illustration" in e["data"]["run"]]
    assert states[0] == "generating" and states[-1] == "ready"
    # the chat view gets the new content too
    assert {"type": "chat:completion", "data": {"content": message["content"]}} in env.events

    async def again_with_a_wish():
        started = await api.make_picture(env.request, chat_id, USER, api.PictureForm(wish="字少一点"))
        await mode_illustrate.settle()
        return started["run"]["illustration"]

    started = asyncio.run(again_with_a_wish())
    assert started["wish"] == "字少一点" and started["before"]["url"] == run["illustration"]["url"]
    assert len(gallery) == 2 and drawn[1][1].endswith("字少一点")
    after = asyncio.run(api.get_answer(chat_id, USER))["run"]["illustration"]
    assert after["status"] == "ready" and "before" not in after


def test_a_picture_needs_a_finished_answer_and_image_generation(env, monkeypatch):
    from open_webui.utils import mode_illustrate

    env.state["plan"] = {"action": "direct", "reason": "直接答", "web_search": False}
    monkeypatch.setattr(mode_illustrate, "may_illustrate", lambda request, user: False)

    async def scenario():
        detail = await _ask(env)
        await _settle(detail["id"])
        return detail["id"]

    chat_id = asyncio.run(scenario())
    with pytest.raises(HTTPException) as exc:
        asyncio.run(api.make_picture(env.request, chat_id, USER))
    assert exc.value.status_code == 403
    with pytest.raises(HTTPException) as exc:
        asyncio.run(api.make_picture(env.request, "no-such-chat", USER))
    assert exc.value.status_code == 404


@pytest.fixture
def attachments(monkeypatch):
    from open_webui.models.files import Files
    from open_webui.utils import chat_image_refs

    files = {
        'doc': SimpleNamespace(id='doc', user_id=USER.id, filename='contract.txt', meta={'content_type': 'text/plain'}, data={'content': '押金七日内退还'}),
        'image': SimpleNamespace(id='image', user_id=USER.id, filename='photo.png', meta={'content_type': 'image/png'}, data={}),
        'other': SimpleNamespace(id='other', user_id='someone-else', filename='private.txt', meta={}, data={}),
    }
    monkeypatch.setattr(Files, 'get_file_by_id', lambda id: files.get(id))
    monkeypatch.setattr(chat_image_refs, 'materialize_image_url_for_openai', lambda *a, **kw: 'data:image/png;base64,dGVzdA==')
    return files


def test_attachments_reach_dispatcher_answer_chat_and_retry(env, attachments, monkeypatch):
    monkeypatch.setattr(api, "_may_write_library", lambda *_: False)
    env.state['plan'] = CREATE_PLAN
    env.state['fail'] = {'conn.deepseek-chat'}

    async def scenario():
        first = await _ask(env, files=['doc', 'image'])
        await _settle(first['id'])
        assert (await api.get_answer(first['id'], USER))['run']['status'] == 'error'
        env.state['fail'].clear()
        await api.retry_answer(env.request, first['id'], USER)
        await _settle(first['id'])
        return first['id']

    chat_id = asyncio.run(scenario())
    assert len(env.calls) >= 3
    for _, messages in env.calls:
        content = messages[-1]['content']
        assert isinstance(content, list)
        assert '押金七日内退还' in content[0]['text']
        assert content[1] == {'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,dGVzdA=='}}
    detail = asyncio.run(api.get_answer(chat_id, USER))
    assert detail['run']['status'] == 'done'
    assert [f['id'] for f in detail['run']['files']] == ['doc', 'image']
    assert all('text' not in f for f in detail['run']['files'])
    chat = chats_mod.Chats.get_chat_by_id(chat_id).chat
    question = chat['history']['messages'][detail['run']['userMessageId']]
    assert [f['type'] for f in question['files']] == ['file', 'image']
    assert question['files'][1]['url'] == '/api/v1/files/image/content'
    assert 'data:image' not in json.dumps(chat)


def test_different_attachments_do_not_deduplicate_but_identical_ones_do(env, attachments):
    async def scenario():
        first = await _ask(env, files=['doc'])
        await _settle(first['id'])
        same = await _ask(env, files=['doc', 'doc'])
        second = await _ask(env, files=['image'])
        await _settle(second['id'])
        return first, same, second

    first, same, second = asyncio.run(scenario())
    assert first['id'] == same['id'] and same['deduplicated']
    assert second['id'] != first['id']


def test_unavailable_or_private_attachments_refused_before_start(env, attachments):
    user = SimpleNamespace(id=USER.id, role='user')
    for ids in (['missing'], ['other']):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(api.create_answer(env.request, api.CreateForm(question='查看附件', files=ids), user))
        assert exc.value.status_code == 404
    assert not env.calls


def test_chat_dispatch_keeps_files(env, attachments):
    async def scenario():
        chat_id = await api.open_for_chat(env.request, USER, question='查看附件', context=None, origin={'chatId': 'origin', 'messageId': 'reply'}, files=['doc', 'image'])
        await _settle(chat_id)
        return await api.get_answer(chat_id, USER)

    detail = asyncio.run(scenario())
    assert [f['id'] for f in detail['run']['files']] == ['doc', 'image']
    assert detail['run']['origin']['chatId'] == 'origin'


def test_text_only_model_gets_document_and_explicit_image_limitation(env, attachments, monkeypatch):
    monkeypatch.setitem(BASES['conn.deepseek-chat'], 'info', {'meta': {'capabilities': {'vision': False}}})
    env.state['plan'] = CREATE_PLAN

    async def scenario():
        first = await _ask(env, files=['doc', 'image'])
        await _settle(first['id'])

    asyncio.run(scenario())
    content = env.calls[-1][1][-1]['content']
    assert isinstance(content, str)
    assert '押金七日内退还' in content and '0 are included' in content


def test_a_card_is_designed_when_asked_for(env, monkeypatch):
    """结论卡片 on request: the chat keeps text then card, even for a short answer; the chat view is
    told where it stands; a report back afterwards carries it."""
    from open_webui.utils import mode_card, mode_dispatch

    html = '<section class="hv"><h1 class="hv-title">合同</h1></section>'
    designed = []

    async def design(text, **kw):
        designed.append((text, kw.get("allow_brief")))
        return {"status": "ready", "html": html}

    sent = []
    monkeypatch.setattr(mode_card, "design", design)
    monkeypatch.setattr(mode_dispatch, "report_back_later", lambda request, kind, chat_id, run: sent.append(mode_dispatch.report_of(kind, chat_id, run)[1]))
    env.state["plan"] = {"action": "direct", "reason": "直接答", "web_search": False}

    async def scenario():
        detail = await _ask(env)
        await _settle(detail["id"])
        started = await api.make_card(detail["id"], USER)
        await mode_card.settle()
        return detail["id"], started["card"]

    chat_id, started = asyncio.run(scenario())
    run = asyncio.run(api.get_answer(chat_id, USER))["run"]
    fence = f"````html\n{html}\n````"
    assert started["status"] == "designing"
    assert designed == [(run["answer"]["content"], True)]
    assert run["card"]["status"] == "ready"
    message = chats_mod.ChatTable().get_chat_by_id(chat_id).chat["history"]["messages"][run["id"]]
    assert message["content"] == f"{run['answer']['content']}\n\n{fence}"
    cards = [e["data"]["status"] for e in env.events if e["type"] == "chat:message:html_card"]
    assert cards == ["designing", "ready"]
    assert {"type": "chat:completion", "data": {"content": message["content"]}} in env.events
    # the report back of a dispatched answer carries it
    asyncio.run(ORIGINAL_AFTER_DONE(env.request, USER, chat_id, {**desk.public_run(run), "origin": {"chatId": "c-1", "messageId": "m"}}))
    assert sent and sent[-1].endswith(fence)


def _without_deepseek(monkeypatch):
    """deepseek-chat is gone upstream: the app drops it and the assistants built on it."""

    async def fake_all_models(request, user=None):
        models = {k: v for k, v in BASES.items() if k != "conn.deepseek-chat"}
        for row in models_mod.Models.get_all_models():
            if row.base_model_id and row.is_active and row.base_model_id in models:
                models[row.id] = {"id": row.id, "name": row.name, "info": row.model_dump()}
        request.state.MODELS, request.state.MODELS_AMBIGUOUS = models, set()
        return list(models.values())

    monkeypatch.setattr(models_utils, "get_all_models", fake_all_models)


def test_a_chosen_assistant_whose_model_is_gone_is_answered_by_the_dispatchers_model(env, monkeypatch):
    env.state["plan"] = CREATE_PLAN

    async def first():
        detail = await _ask(env, planner="conn.gpt-chat")
        await _settle(detail["id"])

    asyncio.run(first())
    row = next(m for m in models_mod.Models.get_all_models() if m.base_model_id)
    assert row.base_model_id == "conn.deepseek-chat"
    _without_deepseek(monkeypatch)
    env.request.state.MODELS = None
    env.calls.clear()
    env.state["plan"] = {"action": "use", "ref": "model:nothing", "web_search": False}

    async def second():
        detail = await _ask(env, question="再审一份", planner="conn.gpt-chat", assistant=f"model:{row.id}")
        await _settle(detail["id"])
        return detail["id"]

    run = asyncio.run(api.get_answer(asyncio.run(second()), USER))["run"]
    assert run["status"] == "done", run.get("error")
    answering = [(model, messages) for model, messages in env.calls if not _is_plan(messages)]
    assert answering[0][0] == "conn.gpt-chat" and answering[0][1][0] == {"role": "system", "content": LAWYER_PROMPT}
    assert "已不可用" in run["plan"]["note"] and "gpt-chat" in run["plan"]["note"]
    # this run only: the library still has the assistant on its own model
    assert models_mod.Models.get_model_by_id(row.id).base_model_id == "conn.deepseek-chat"


def test_a_retry_after_the_assistants_model_is_gone_goes_to_the_dispatchers_model(env, monkeypatch):
    env.state["plan"] = CREATE_PLAN
    env.state["delay"] = 0.05

    async def scenario():
        detail = await _ask(env, planner="conn.gpt-chat")
        for _ in range(100):
            await asyncio.sleep(0.02)
            if desk.LIVE[detail["id"]].run["answer"]["content"]:
                break
        await api.stop_answer(detail["id"], api.StopForm(execution_id=detail["run"]["executionId"]), USER)
        env.state["delay"] = 0.0
        # the assistant's model goes away before the retry
        _without_deepseek(monkeypatch)
        env.request.state.MODELS = None
        env.calls.clear()
        await api.retry_answer(env.request, detail["id"], USER)
        await _settle(detail["id"])
        return detail["id"]

    run = asyncio.run(api.get_answer(asyncio.run(scenario()), USER))["run"]
    assert run["status"] == "done", run.get("error")
    assert [model for model, _ in env.calls] == ["conn.gpt-chat"]  # not dispatched again; the dispatcher's model answers
    assert env.calls[0][1][0] == {"role": "system", "content": LAWYER_PROMPT}
    assert run["assistant"]["saved"] is False and "已不可用" in run["plan"]["note"]


def test_slow_vault_lookup_does_not_block_loop_or_admit_duplicate(env, monkeypatch):
    import threading

    async def scenario():
        loop = asyncio.get_running_loop()
        entered, release = asyncio.Event(), threading.Event()
        calls = 0
        lock = threading.Lock()

        def read_notes(user, question):
            nonlocal calls
            assert threading.current_thread() is not threading.main_thread()
            with lock:
                calls += 1
                if calls == 2:
                    loop.call_soon_threadsafe(entered.set)
            assert release.wait(5)
            return []

        monkeypatch.setattr(api, "notes_for", read_notes)
        creates = [asyncio.create_task(_ask(env, client_key="shared")) for _ in range(2)]
        try:
            await asyncio.wait_for(entered.wait(), 2)
        finally:
            release.set()
        one, two = await asyncio.gather(*creates)
        assert one["id"] == two["id"] and bool(one.get("deduplicated")) != bool(two.get("deduplicated"))
        await _settle(one["id"])

    asyncio.run(scenario())


# --- the user's 画像 and saved memories (LiveAnswer._recall) -----------------------------------------


def test_the_answering_assistant_knows_the_user_while_memory_is_on(env, monkeypatch):
    from open_webui.models.chats import without_memories
    from open_webui.utils import hermes_memory, memory_index

    async def profile(request, user):
        return ["手机是折叠屏"]

    monkeypatch.setattr(hermes_memory, "profile_entries", profile)
    monkeypatch.setattr(memory_index, "memories_for_discussion", lambda request, user, question: [{"id": "m1", "text": "预算紧", "pinned": True}])
    env.state["plan"] = CREATE_PLAN

    async def asked(ui, **form):
        user = SimpleNamespace(**{**vars(USER), "settings": {"ui": ui}})
        env.calls.clear()
        detail = await api.create_answer(env.request, api.CreateForm(question=f"买哪个手机？{ui}{form}", **form), user)
        await _settle(detail["id"])
        return detail["id"], (await api.get_answer(detail["id"], user))["run"]

    chat_id, run = asyncio.run(asked({"memory": True}))
    assert run["status"] == "done" and [m["text"] for m in run["memories"]] == ["手机是折叠屏", "预算紧"]
    # the assistant that answers reads them; the dispatcher, which writes reusable assistants, does not
    plans = [m for _, m in env.calls if _is_plan(m)]
    answers = [m for _, m in env.calls if not _is_plan(m)]
    assert plans and not any("折叠屏" in json.dumps(m, ensure_ascii=False) for m in plans)
    assert answers and "- 手机是折叠屏\n- 预算紧" in answers[-1][-1]["content"]
    # neither the chat's text nor a shared link carries them
    chat = chats_mod.Chats.get_chat_by_id(chat_id).chat
    assert "折叠屏" not in "".join(m.get("content") or "" for m in chat["history"]["messages"].values())
    assert "折叠屏" in json.dumps(chat, ensure_ascii=False)
    assert "折叠屏" not in json.dumps(without_memories(chat), ensure_ascii=False)

    for ui, form in (({"memory": True}, {"memory": False}), ({}, {})):
        _, run = asyncio.run(asked(ui, **form))
        assert run["status"] == "done" and run["memories"] == []
        assert not any("折叠屏" in json.dumps(m, ensure_ascii=False) for _, m in env.calls)


def test_an_answer_does_not_wait_long_for_memories(monkeypatch):
    monkeypatch.setattr(desk, "RECALL_TIMEOUT_SECONDS", 0.01)

    async def route(run):
        return {"action": "use", "webSearch": False}, {"id": "a", "name": "A", "saved": True, "action": "use"}

    async def scenario():
        live, _ = _live_answer(route)
        live.recall = lambda question: asyncio.sleep(5)
        await asyncio.wait_for(live.run_all(), 3)
        return live.run

    run = asyncio.run(scenario())
    assert run["status"] == "done" and run["memories"] == []


def test_answer_research_forwards_live_candidates_during_progress():
    async def scenario():
        async def route(run):
            return {"webSearch": True}, {"id": "writer"}

        async def search(question, *, on_progress):
            await on_progress(
                {
                    "queries": ["HaloWebUI"],
                    "found": 1,
                    "candidates": [
                        {"url": "https://docs.example/a", "title": "文档 A", "snippet": "摘录 A"},
                        {"url": "", "title": "空链接应跳过"},
                    ],
                }
            )
            return {
                "queries": ["HaloWebUI"],
                "docs": [{"url": "https://docs.example/a", "title": "文档 A", "content": "正文" * 20}],
            }

        live, states = _live_answer(route, search)
        await asyncio.wait_for(live.run_all(), 2)
        running_candidates = [
            state["research"].get("candidates")
            for state in states
            if (state["research"] or {}).get("status") == "running" and state["research"].get("candidates")
        ]
        assert running_candidates == [[{"url": "https://docs.example/a", "title": "文档 A", "snippet": "摘录 A"}]]

    asyncio.run(scenario())
