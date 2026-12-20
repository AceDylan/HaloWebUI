"""方式 (精答 / 讨论 / 协作) with a model other than Hermes.

The composer's 方式 picker works with every model now: a message sent with ``hermes_options.dispatch``
``answer`` / ``discuss`` / ``team`` to an ordinary model is handed over in main.py's chat completion
before anything runs for a model turn, as Hermes models hand it over in run_hermes_agent. 自动 and
the runners stay Hermes'. The last tests run the real ``chat_completion`` body out of main.py (its
import tree starts the whole app) with the services around it faked.
"""

import ast
import asyncio
import pathlib
from types import SimpleNamespace

import pytest

from open_webui.utils import agent_team_dispatch, hermes_agent, mode_dispatch

USER = SimpleNamespace(id="u-1", role="admin", email="u@example.com", name="U")
META = {"session_id": "sock-1", "chat_id": "chat-1", "message_id": "m-1"}
GPT = {"id": "gpt-chat", "name": "gpt-chat"}


def _form(dispatch, text="租房押金多久退？", model="gpt-chat", **extra):
    return {
        "model": model,
        "messages": [{"role": "user", "content": text}],
        "hermes_options": {"dispatch": dispatch},
        **extra,
    }


@pytest.fixture
def handed(monkeypatch):
    """Fakes for the two hand-overs: records (kind, form_data, metadata, model_id)."""
    calls = []

    async def fake_mode(request, form_data, user, metadata, model_id, kind):
        calls.append((kind, form_data, metadata, model_id))
        return {"status": True, "task_id": f"{kind}-task"}

    async def fake_team(request, form_data, user, metadata, model_id):
        calls.append(("team", form_data, metadata, model_id))
        return {"status": True, "task_id": "team-task"}

    monkeypatch.setattr(mode_dispatch, "run_mode_dispatch", fake_mode)
    monkeypatch.setattr(agent_team_dispatch, "run_team_dispatch", fake_team)
    return calls


@pytest.mark.parametrize("kind", ["answer", "discuss", "team"])
def test_any_model_hands_answer_discuss_and_team_over(handed, kind):
    out = asyncio.run(mode_dispatch.run_chat_mode_dispatch(None, _form(kind), USER, dict(META), GPT))
    assert out == {"status": True, "task_id": f"{kind}-task"}
    assert [(k, m["chat_id"], model_id) for k, _f, m, model_id in handed] == [(kind, "chat-1", "gpt-chat")]


@pytest.mark.parametrize("dispatch", ["auto", "reclaude", "codex", "officlaude", "hermes", "", "nonsense"])
def test_auto_runners_and_anything_else_stay_an_ordinary_turn(handed, dispatch):
    # 自动 may answer with Hermes itself, the runners are Hermes': not for other models
    out = asyncio.run(mode_dispatch.run_chat_mode_dispatch(None, _form(dispatch), USER, dict(META), GPT))
    assert out is None
    assert handed == []
    assert mode_dispatch.chat_mode_for_model(_form(dispatch), GPT) is None


def test_no_hermes_options_is_an_ordinary_turn(handed):
    form = {"model": "gpt-chat", "messages": [{"role": "user", "content": "hi"}]}
    assert asyncio.run(mode_dispatch.run_chat_mode_dispatch(None, form, USER, dict(META), GPT)) is None
    assert mode_dispatch.chat_mode_for_model({**form, "hermes_options": "answer"}, GPT) is None
    assert handed == []


def test_a_message_that_starts_with_a_command_is_not_handed_over(handed):
    for text in ("/model gpt-5", "  /reclaude 修一下登录", [{"type": "text", "text": "/work 做个页面"}]):
        assert asyncio.run(
            mode_dispatch.run_chat_mode_dispatch(None, _form("answer", text), USER, dict(META), GPT)
        ) is None
    assert handed == []
    # a path is not a command
    assert mode_dispatch.chat_mode_for_model(_form("discuss", "/root/app/x.txt 是什么"), GPT) == "discuss"


def test_hermes_models_are_left_to_run_hermes_agent(handed):
    # the chosen model (resolved or as sent, prefixed or not) is Hermes: nothing happens here
    for model, sent in (
        ({"id": "hermes-agent"}, "hermes-agent"),
        ({"id": "relay.hermes-agent", "original_id": "hermes-agent"}, "relay.hermes-agent"),
        (GPT, "hermes-agent"),
    ):
        form = _form("answer", model=sent)
        assert mode_dispatch.chat_mode_for_model(form, model) is None
        assert asyncio.run(mode_dispatch.run_chat_mode_dispatch(None, form, USER, dict(META), model)) is None
    assert handed == []


def test_hermes_still_hands_over_in_its_own_path(handed, monkeypatch):
    # run_hermes_agent's behaviour is unchanged: 精答 / 协作 from a Hermes model go the same way
    monkeypatch.setattr(
        hermes_agent, "_resolve_hermes_connection", lambda *_args: ("http://hermes.test/v1", "", "hermes-agent")
    )
    for kind in ("answer", "team"):
        out = asyncio.run(
            hermes_agent.run_hermes_agent(None, _form(kind, model="hermes-agent"), USER, dict(META),
                                          {"id": "hermes-agent"}, [])
        )
        assert out == {"status": True, "task_id": f"{kind}-task"}
    assert [k for k, *_rest in handed] == ["answer", "team"]


def test_no_chat_message_to_answer_into_is_an_ordinary_turn(handed):
    for missing in ("session_id", "chat_id", "message_id"):
        metadata = {**META, missing: None}
        assert asyncio.run(mode_dispatch.run_chat_mode_dispatch(None, _form("answer"), USER, metadata, GPT)) is None
    assert handed == []


def test_the_run_reads_earlier_replies_without_their_visual_cards(handed):
    card = "```html\n<div>" + "x" * 4000 + "</div>\n```"
    form = _form("discuss")
    form["messages"] = [
        {"role": "user", "content": "先说说方案"},
        {"role": "assistant", "content": "方案是这样的，分三步走，先做调研再做设计最后上线，每一步都要验收。" * 3 + "\n\n" + card},
        {"role": "user", "content": "那讨论一下利弊"},
    ]
    asyncio.run(mode_dispatch.run_chat_mode_dispatch(None, form, USER, dict(META), GPT))
    (_kind, sent, _meta, _model_id), = handed
    assert "x" * 100 not in sent["messages"][1]["content"]
    assert sent["messages"][2]["content"] == "那讨论一下利弊"


# --- main.py's chat_completion -----------------------------------------------------------------------


def _chat_completion(namespace: dict):
    """The real chat_completion out of main.py, its globals taken from ``namespace``."""
    path = pathlib.Path(__file__).resolve().parents[2] / "main.py"
    tree = ast.parse(path.read_text())
    node = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef) and n.name == "chat_completion")
    node.decorator_list = []
    module = ast.Module(body=[node], type_ignores=[])
    exec(compile(module, str(path), "exec"), namespace)
    return namespace["chat_completion"]


def _app(monkeypatch, model):
    """chat_completion with the services around it faked; records what ran."""
    ran = []

    async def body():
        return b"{}"

    async def get_all_models(_request, user=None):
        ran.append("models")

    async def process_chat_payload(request, form_data, user, metadata, model, tasks=None):
        ran.append("process_chat_payload")
        return form_data, metadata, []

    async def chat_completion_handler(request, form_data, user):
        ran.append(("model_turn", form_data.get("model")))
        return {"choices": []}

    async def process_chat_response(request, response, form_data, user, metadata, model, events, tasks):
        ran.append("process_chat_response")
        return {"response": response}

    async def discussion_completion(*_args, **_kwargs):
        ran.append("discussion")
        return {"discussion": True}

    def unexpected(*_args, **_kwargs):
        raise AssertionError("not expected on this path")

    namespace = {
        "Request": object,
        "Depends": lambda dependency: None,
        "get_verified_user": None,
        "get_all_models": get_all_models,
        "resolve_model_from_lookup": lambda _models, _aliases, _model_id: model,
        "Models": SimpleNamespace(get_model_by_id=lambda _id: None),
        "_apply_connection_owner_for_model": lambda *_args: None,
        "BYPASS_MODEL_ACCESS_CONTROL": True,
        "check_model_access": unexpected,
        "get_user_native_tools_config_override": lambda _user: {},
        "get_user_native_tools_config": lambda _request, _user: {},
        "normalize_tool_calling_mode": lambda value: value,
        "TOOL_CALLING_MODE_KEY": "tool_calling_mode",
        "TOOL_CALLING_MODE_NATIVE": "native",
        "TOOL_CALLING_MODE_OFF": "off",
        "run_chat_mode_dispatch": mode_dispatch.run_chat_mode_dispatch,
        "apply_html_visual_prompt_overlay": lambda form_data, _metadata: form_data,
        "process_chat_payload": process_chat_payload,
        "process_chat_response": process_chat_response,
        "is_multi_model_discussion_enabled": lambda discussion: bool(discussion),
        "generate_multi_model_discussion_completion": discussion_completion,
        "get_event_emitter": lambda _metadata: None,
        "is_hermes_agent_model": hermes_agent.is_hermes_agent_model,
        "run_hermes_agent": unexpected,
        "chat_completion_handler": chat_completion_handler,
        # chat_completion first checks the named chat is the caller's own
        "Chats": SimpleNamespace(
            upsert_message_to_chat_by_id_and_message_id=unexpected,
            get_chat_owner_id=lambda _chat_id: USER.id,
        ),
    }
    request = SimpleNamespace(body=body, state=SimpleNamespace(MODELS={}, MODELS_AMBIGUOUS=set()))
    return _chat_completion(namespace), request, ran


def _request_form(dispatch, **extra):
    return {
        **_form(dispatch, **extra),
        "chat_id": "chat-1",
        "id": "m-1",
        "session_id": "sock-1",
        "files": [],
        "features": {"web_search": True, "image_generation": True},
    }


@pytest.mark.parametrize("kind", ["answer", "discuss", "team"])
def test_chat_completion_hands_over_before_any_model_turn(handed, monkeypatch, kind):
    chat_completion, request, ran = _app(monkeypatch, GPT)
    out = asyncio.run(chat_completion(request, _request_form(kind), USER))
    assert out == {"status": True, "task_id": f"{kind}-task"}
    # no web search / knowledge / image step (process_chat_payload), no model turn
    assert ran == ["models"]
    (_kind, form, metadata, model_id), = handed
    assert (metadata["chat_id"], metadata["message_id"], metadata["session_id"]) == ("chat-1", "m-1", "sock-1")
    assert model_id == "gpt-chat"


def test_chat_completion_with_a_discussion_too_follows_the_mode(handed, monkeypatch):
    chat_completion, request, ran = _app(monkeypatch, GPT)
    form = _request_form("discuss", discussion={"enabled": True, "models": ["gpt-chat", "claude-chat"]})
    out = asyncio.run(chat_completion(request, form, USER))
    assert out == {"status": True, "task_id": "discuss-task"}
    assert "discussion" not in ran and ran == ["models"]


@pytest.mark.parametrize("dispatch", ["auto", "codex", ""])
def test_chat_completion_answers_auto_and_runners_as_an_ordinary_turn(handed, monkeypatch, dispatch):
    chat_completion, request, ran = _app(monkeypatch, GPT)
    out = asyncio.run(chat_completion(request, _request_form(dispatch), USER))
    assert out == {"response": {"choices": []}}
    assert ran == ["models", "process_chat_payload", ("model_turn", "gpt-chat"), "process_chat_response"]
    assert handed == []


def test_chat_completion_answers_a_command_as_typed(handed, monkeypatch):
    chat_completion, request, ran = _app(monkeypatch, GPT)
    out = asyncio.run(chat_completion(request, _request_form("answer", text="/model 换一个"), USER))
    assert out == {"response": {"choices": []}}
    assert ("model_turn", "gpt-chat") in ran
    assert handed == []


def test_chat_completion_leaves_hermes_to_its_own_path(handed, monkeypatch):
    hermes = {"id": "hermes-agent"}
    chat_completion, request, ran = _app(monkeypatch, hermes)
    calls = []

    async def run_hermes_agent(request, form_data, user, metadata, model, events, tasks):
        calls.append(form_data["hermes_options"])
        return {"status": True, "task_id": "hermes-task"}

    chat_completion.__globals__["run_hermes_agent"] = run_hermes_agent
    out = asyncio.run(chat_completion(request, _request_form("answer", model="hermes-agent"), USER))
    assert out == {"status": True, "task_id": "hermes-task"}
    # as before: the payload is processed, then run_hermes_agent decides (it hands 精答 over itself)
    assert ran == ["models", "process_chat_payload"]
    assert calls == [{"dispatch": "answer"}]
    assert handed == []


# --- "/work [深度|快速] <需求>" in a Hermes chat ----------------------------------------------------

@pytest.mark.parametrize(
    "text, expected",
    [
        ("/work 修一下登录页", ("", "修一下登录页", {})),
        ("  /WORK 快速 修一下登录页", ("fast", "修一下登录页", {})),
        ("/work 深度：重构存储层", ("deep", "重构存储层", {})),
        ("/work deep 重构存储层", ("deep", "重构存储层", {})),
        ("/work 快速 只读 看看接口慢在哪", ("fast", "只读 看看接口慢在哪", {})),
        # 「只读」 in any order with the preset and runner names, handed on as the goal's leading word
        ("/work 只读 快速 看看接口慢在哪", ("fast", "只读 看看接口慢在哪", {})),
        ("/work codex 只读：看看接口慢在哪", ("", "只读 看看接口慢在哪", {"codex": "codex"})),
        ("/work 只读模式坏了", ("", "只读模式坏了", {})),
        ("/work 快速 只读", ("fast", "", {})),
        ("/work 深度优化接口", ("", "深度优化接口", {})),  # a preset word needs a separator
        ("/work 快速", ("fast", "", {})),
        ("/work", ("", "", {})),
        # runner names, in any order with the preset word, as Telegram reads them
        ("/work cchclaude 快速 修一下登录页", ("fast", "修一下登录页", {"claude": "cchclaude"})),
        ("/work 深度 codex offiagy 重构存储层", ("deep", "重构存储层", {"codex": "codex", "agy": "offiagy"})),
        ("/work codex cchclaude reclaude 修", ("", "reclaude 修", {"codex": "codex", "claude": "cchclaude"})),
        ("/work codexx 修", ("", "codexx 修", {})),
        ("/work Codex：修", ("", "修", {"codex": "codex"})),
    ],
)
def test_work_command_reads_the_preset_like_telegram(text, expected):
    assert agent_team_dispatch.work_command(text) == expected


@pytest.mark.parametrize("text", ["/workspace 看看", "work 快速 x", "/work 进度", "/work 快速 状态 3", "/work help", "/work codex 进度", "/codex x", None])
def test_work_command_leaves_anything_else(text):
    assert agent_team_dispatch.work_command(text) is None


def test_hermes_hands_a_work_command_to_the_team_whatever_the_dispatch(monkeypatch):
    calls = []

    async def fake_team(request, form_data, user, metadata, model_id, work=None):
        calls.append(work)
        return {"status": True, "task_id": "team-task"}

    monkeypatch.setattr(agent_team_dispatch, "run_team_dispatch", fake_team)
    monkeypatch.setattr(
        hermes_agent, "_resolve_hermes_connection", lambda *_args: ("http://hermes.test/v1", "", "hermes-agent")
    )
    for dispatch in ("", "officlaude", "answer"):
        out = asyncio.run(
            hermes_agent.run_hermes_agent(None, _form(dispatch, "/work 深度 重构存储层", model="hermes-agent"),
                                          USER, dict(META), {"id": "hermes-agent"}, [])
        )
        assert out == {"status": True, "task_id": "team-task"}
    assert calls == [("deep", "重构存储层", {})] * 3


def test_a_work_team_gets_the_workflow_and_the_goal_without_the_command(monkeypatch):
    inserted = []

    class FakeTeams:
        @staticmethod
        def dispatch_id(*args):
            return "team-1"

        @staticmethod
        def get(*args):
            return None

        @staticmethod
        def claim_dispatch(user_id, chat_id, reply_id, goal, title, meta):
            inserted.append((goal, title, meta))
            return SimpleNamespace(id="team-1"), True

    async def fake_target(request, user):
        return object()

    ran = []

    def create_task(coro, **_kw):
        ran.append(coro)
        return "task-1", None

    import open_webui.socket.main as socket_main
    import open_webui.tasks as tasks

    async def emitter(_event):
        return None

    monkeypatch.setattr(agent_team_dispatch, "ENABLE_AGENT_TEAMS", True)
    monkeypatch.setattr(agent_team_dispatch, "AgentTeams", FakeTeams)
    monkeypatch.setattr(agent_team_dispatch, "hermes_target", fake_target)
    monkeypatch.setattr(agent_team_dispatch, "start_planning", lambda *a, **k: None)
    monkeypatch.setattr(agent_team_dispatch, "with_goal_notes", lambda goal, *_a: goal)
    monkeypatch.setattr(agent_team_dispatch, "card_text", lambda team: "card")
    monkeypatch.setattr(agent_team_dispatch, "conversation_file_ids", lambda *_a: [])
    monkeypatch.setattr(agent_team_dispatch.Chats, "upsert_message_to_chat_by_id_and_message_id", lambda *a: None)
    monkeypatch.setattr(agent_team_dispatch.Chats, "get_chat_title_by_id", lambda *a: None)
    monkeypatch.setattr(socket_main, "get_event_emitter", lambda _m: emitter)
    monkeypatch.setattr(tasks, "create_task", create_task)
    import open_webui.utils.mode_chats as mode_chats

    monkeypatch.setattr(mode_chats, "schedule_chat_metadata", lambda *a, **k: None)
    import open_webui.utils.hermes_agent as ha

    monkeypatch.setattr(ha, "is_temporary_chat_id", lambda _c: False)

    async def run():
        form = _form("", "/work cchclaude 快速 修一下登录页", model="hermes-agent")
        await agent_team_dispatch.run_team_dispatch(None, form, USER, dict(META), "hermes-agent",
                                                    work=("fast", "修一下登录页", {"claude": "cchclaude"}))
        await ran[0]

    asyncio.run(run())
    goal, title, meta = inserted[0]
    assert goal == "修一下登录页" and "/work" not in title
    assert meta == {"auto_start": True, "from_chat": True, "workflow": "work", "work_preset": "fast",
                    "runner_prefs": {"claude": "cchclaude"}}
