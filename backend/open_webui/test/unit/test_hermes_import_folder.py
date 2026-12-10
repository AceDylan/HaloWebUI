"""Importing a Hermes session sorts the chat into one of the person's folders (对话分组)
in the background, on the ordinary chat's rules, and only ever through the external task model.

Imports the task router, so it needs the environment of the other router tests (a writable
DATA_DIR and a throwaway DATABASE_URL, as CI sets them). The chats live in a private SQLite
file under tmp_path.
"""

import asyncio
import logging
import pathlib
import sys
from contextlib import contextmanager
from types import SimpleNamespace

import pytest

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.models import chats as chats_mod  # noqa: E402
from open_webui.models.folders import Folders  # noqa: E402
from open_webui.models.users import Users  # noqa: E402
from open_webui.routers import tasks as tasks_router  # noqa: E402
from open_webui.utils import hermes_sessions as hs  # noqa: E402
from open_webui.utils import team_chats  # noqa: E402
from open_webui.utils.folder_assignment import format_chat_history  # noqa: E402

SID = "20261201_124211_38fd0830"
USER = SimpleNamespace(id="u1", email="u@example.com", name="U", info=None)
HERMES = {"id": "hermes", "name": "hermes-agent", "original_id": "hermes-agent", "owned_by": "openai"}
TASK_MODEL = {"id": "task-model", "name": "task model", "owned_by": "openai"}
OPS = "服务器与 Hermes 运维"
FOLDERS = [
    SimpleNamespace(id="f-ops", user_id="u1", name=OPS, parent_id=None,
                    meta={"description": "服务状态、reclaude、故障排查"}, created_at=1),
    SimpleNamespace(id="f-life", user_id="u1", name="生活与闲聊", parent_id=None, meta=None, created_at=2),
]
TRANSCRIPT = [
    {"role": "user", "content": "hermes gateway 起不来，帮我看看", "timestamp": 100.0},
    {"role": "assistant", "content": "先看 systemctl --user status hermes-gateway", "timestamp": 101.0},
    {"role": "user", "content": "日志里是端口占用", "timestamp": 200.0},
    {"role": "assistant", "content": "换了端口，已恢复。", "timestamp": 201.0},
]


def _request(*, enabled=True, external="task-model", extra_models=None):
    models = {"hermes": HERMES, "task-model": TASK_MODEL, **(extra_models or {})}
    return SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(config=SimpleNamespace(
            ENABLE_FOLDER_AUTO_ASSIGNMENT=enabled, TASK_MODEL="", TASK_MODEL_EXTERNAL=external,
            FOLDER_AUTO_ASSIGNMENT_PROMPT_TEMPLATE="",
        ))),
        state=SimpleNamespace(MODELS=models, MODELS_AMBIGUOUS=set()),
    )


@pytest.fixture
def world(monkeypatch, tmp_path):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from open_webui.models.chats import Chat

    engine = create_engine(f"sqlite:///{tmp_path / 'chats.db'}")
    Chat.__table__.create(engine)
    Session = sessionmaker(bind=engine, expire_on_commit=False)

    @contextmanager
    def get_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    def get_by_user(chat_id, user_id):
        with get_db() as db:
            row = db.query(Chat).filter_by(id=chat_id, user_id=user_id).first()
            return chats_mod.ChatModel.model_validate(row) if row else None

    def get_any(chat_id):
        with get_db() as db:
            row = db.query(Chat).filter_by(id=chat_id).first()
            return chats_mod.ChatModel.model_validate(row) if row else None

    monkeypatch.setattr(hs, "get_db", get_db)
    monkeypatch.setattr(chats_mod, "get_db", get_db)
    monkeypatch.setattr(chats_mod.Chats, "get_chat_by_id_and_user_id", get_by_user)
    monkeypatch.setattr(chats_mod.Chats, "get_chat_by_id", get_any)
    monkeypatch.setattr(chats_mod.Chats, "_next_user_chat_timestamp", lambda db, user_id: 5000)

    state = SimpleNamespace(transcript=list(TRANSCRIPT), folders=list(FOLDERS), calls=[], prompts=[],
                            answer=f'{{"folder": "{OPS}"}}', gate=None, error=None, events=[])

    async def fake_get_json(url, headers, params=None):
        if url.endswith("/messages"):
            return {"object": "list", "data": state.transcript, "total": len(state.transcript), "has_more": False}
        return {"object": "hermes.session", "session": {"id": SID, "source": "telegram", "title": "网关排障"}}

    async def fake_resolve(request, user, model_id=None):
        return HERMES

    async def no_reload(user_id, chat_id):
        return None

    monkeypatch.setattr(hs, "_get_json", fake_get_json)
    monkeypatch.setattr(hs, "resolve_hermes_model", fake_resolve)
    monkeypatch.setattr(hs, "_connection", lambda request, user, model: ("http://hermes", {}))
    monkeypatch.setattr(hs, "_announce_reimport", no_reload)
    monkeypatch.setattr(hs, "_import_folder_tasks", {})

    async def completion(request, form_data, user):
        state.calls.append(form_data["model"])
        state.prompts.append(form_data["messages"][0]["content"])
        if state.gate is not None:
            await state.gate.wait()
        if state.error is not None:
            raise state.error
        return {"choices": [{"message": {"content": state.answer}}]}

    monkeypatch.setattr(tasks_router, "generate_chat_completion", completion)
    monkeypatch.setattr(Folders, "get_folders_by_user_id",
                        lambda user_id: [f for f in state.folders if f.user_id == user_id])
    monkeypatch.setattr(Folders, "get_folder_by_id_and_user_id", lambda folder_id, user_id: next(
        (f for f in state.folders if f.id == folder_id and f.user_id == user_id), None))

    def never(*_args, **_kwargs):
        raise AssertionError("an import must not create folders or set up the presets")

    monkeypatch.setattr(Folders, "insert_new_folder", never)
    monkeypatch.setattr(Users, "patch_user_info_by_id", never)

    async def emit(user_id, chat_id, kind, data=None):
        state.events.append((chat_id, kind, data))

    monkeypatch.setattr(team_chats, "emit_chat_event", emit)

    def update(**fields):
        with get_db() as db:
            row = db.query(Chat).filter_by(id=SID).first()
            for key, value in fields.items():
                setattr(row, key, value)
            db.commit()

    state.stored = lambda: get_by_user(SID, "u1")
    state.update = update
    return state


def _import(request=None):
    """Import SID, then wait for the background folder task. (result, task or None)"""
    async def go():
        result = await hs.import_session(request or _request(), USER, session_id=SID)
        task = hs._import_folder_tasks.get(SID)
        if task is not None:
            await task
            await asyncio.sleep(0)
        return result, task

    return asyncio.run(go())


def _first_import_without_folders(world):
    """An import from before this feature: no marker, outside every folder."""
    result, task = _import(_request(enabled=False))
    assert result["created"] is True and task is None
    assert "folder_assignment" not in (world.stored().meta or {})


def test_a_new_import_answers_at_once_and_is_sorted_in_the_background(world):
    async def go():
        world.gate = asyncio.Event()
        result = await hs.import_session(_request(), USER, session_id=SID)
        task = hs._import_folder_tasks[SID]
        for _ in range(200):
            if world.calls:
                break
            await asyncio.sleep(0)
        # the import has answered while the task model is still thinking
        assert world.calls == ["task-model"] and not task.done()
        assert world.stored().folder_id is None
        world.gate.set()
        await task
        return result

    result = asyncio.run(go())

    assert result["created"] is True and result["chat_id"] == SID
    chat = world.stored()
    assert chat.folder_id == "f-ops"
    assignment = chat.meta["folder_assignment"]
    assert assignment["source"] == "auto" and assignment["last_status"] == "assigned"
    assert assignment["evaluations"] == 1 and assignment["successful_evaluations"] == 1
    assert assignment["last_user_message_count"] == 2
    assert assignment["last_message_id"] == chat.chat["history"]["currentId"]
    assert chat.meta["hermes_session"]["source"] == "telegram"
    # the sidebar is told (it reloads chats and folders on chat:title)
    assert world.events == [(SID, "chat:title", "网关排障")]
    # never the Hermes model: that would be an agent run
    assert "hermes" not in world.calls
    assert "hermes gateway 起不来" in world.prompts[0] and OPS in world.prompts[0]


def test_importing_the_same_session_again_neither_evaluates_nor_moves_it(world):
    _import()
    before = world.stored()

    result, task = _import()

    assert result["created"] is False and result["updated"] is False
    assert world.calls == ["task-model"]  # still the one from the first import
    after = world.stored()
    assert after.folder_id == "f-ops" and after.meta == before.meta


def test_an_import_from_before_this_feature_is_sorted_on_the_next_import(world):
    _first_import_without_folders(world)

    result, task = _import()

    assert result["created"] is False and result["updated"] is False and task is not None
    assert world.calls == ["task-model"]
    assert world.stored().folder_id == "f-ops"
    assert world.stored().meta["folder_assignment"]["source"] == "auto"


def test_a_chat_continued_here_is_sorted_once_on_the_next_import(world):
    _first_import_without_folders(world)
    chat = dict(world.stored().chat)
    history = chat["history"]
    leaf = history["currentId"]
    history["messages"][leaf]["childrenIds"] = ["web-u"]
    history["messages"]["web-u"] = {"id": "web-u", "parentId": leaf, "childrenIds": ["web-a"], "role": "user",
                                    "content": "网页里接着问端口的事", "timestamp": 300}
    history["messages"]["web-a"] = {"id": "web-a", "parentId": "web-u", "childrenIds": [], "role": "assistant",
                                    "content": "已经改好了", "timestamp": 301, "done": True}
    history["currentId"] = "web-a"
    world.update(chat=chat)

    result, _task = _import()

    assert result["updated"] is False and result["imported_turns"] == 0  # continued: not refreshed
    assignment = world.stored().meta["folder_assignment"]
    assert world.stored().folder_id == "f-ops"
    assert assignment["last_user_message_count"] == 3 and assignment["last_message_id"] == "web-a"
    _import()
    assert world.calls == ["task-model"]


def _marker(status, successes, folder_id=None):
    return {"source": "auto", "evaluations": 1, "successful_evaluations": successes, "last_status": status,
            "last_user_message_count": 2, "last_message_id": "old", "folder_id": folder_id}


@pytest.mark.parametrize("placement", ["manual_in", "manual_out", "legacy_folder", "auto_in", "no_match", "archived"])
def test_reimport_leaves_placed_evaluated_and_archived_chats_alone(world, placement):
    _first_import_without_folders(world)
    meta = dict(world.stored().meta)
    if placement == "manual_in":
        chats_mod.Chats.update_chat_folder_id_by_id_and_user_id(SID, "u1", "f-life")
    elif placement == "manual_out":
        chats_mod.Chats.update_chat_folder_id_by_id_and_user_id(SID, "u1", "f-life")
        chats_mod.Chats.update_chat_folder_id_by_id_and_user_id(SID, "u1", None)
    elif placement == "legacy_folder":
        world.update(folder_id="f-life")
    elif placement == "auto_in":
        world.update(folder_id="f-life", meta={**meta, "folder_assignment": _marker("assigned", 1, "f-life")})
    elif placement == "no_match":
        world.update(meta={**meta, "folder_assignment": _marker("no_match", 1)})
    else:
        world.update(archived=True)
    before = world.stored()

    result, _task = _import()

    assert result["chat_id"] == SID
    assert world.calls == []
    after = world.stored()
    assert after.folder_id == before.folder_id and after.meta == before.meta


def test_a_failed_attempt_leaves_the_import_alone_and_is_tried_again_on_the_next_import(world):
    world.error = RuntimeError("task model down")

    result, _task = _import()

    assert result["created"] is True and result["imported_turns"] == 2
    chat = world.stored()
    assert chat.folder_id is None
    assignment = chat.meta["folder_assignment"]
    assert assignment["successful_evaluations"] == 0 and assignment["last_status"] == "empty"

    world.error = None
    _import()
    assert world.calls == ["task-model", "task-model"]
    assert world.stored().folder_id == "f-ops"


def test_a_refreshed_import_with_new_turns_may_correct_an_automatic_folder(world):
    _import()
    world.answer = '{"folder": "生活与闲聊"}'
    world.transcript = TRANSCRIPT + [
        {"role": "user", "content": "顺便推荐个周末去处", "timestamp": 300.0},
        {"role": "assistant", "content": "去爬山吧。", "timestamp": 301.0},
    ]

    result, _task = _import()

    assert result["updated"] is True
    assert world.stored().folder_id == "f-life"
    assert world.stored().meta["folder_assignment"]["successful_evaluations"] == 2


@pytest.mark.parametrize("case", ["off", "no_folders", "no_external", "external_is_hermes", "external_is_the_chat_model"])
def test_skips_leave_no_trace(world, case):
    request = _request()
    if case == "off":
        request = _request(enabled=False)
    elif case == "no_folders":
        world.folders = []
    elif case == "no_external":
        request = _request(external="")
    elif case == "external_is_hermes":
        request = _request(external="hermes-2", extra_models={
            "hermes-2": {"id": "hermes-2", "name": "hermes 2", "original_id": "hermes-agent", "owned_by": "openai"}})
    else:
        request = _request(external="hermes")

    result, task = _import(request)

    assert result["created"] is True
    assert (task is None) == (case == "off")
    assert world.calls == []
    chat = world.stored()
    assert chat.folder_id is None and "folder_assignment" not in chat.meta


def test_an_unexpected_failure_is_logged_and_the_import_stands(world, monkeypatch, caplog):
    def broken(user_id):
        raise RuntimeError("folders unavailable")

    monkeypatch.setattr(Folders, "get_folders_by_user_id", broken)

    with caplog.at_level(logging.ERROR, logger=hs.log.name):
        result, task = _import()

    assert result["created"] is True and task is not None and task.exception() is None
    assert any("folder assignment failed" in record.getMessage() for record in caplog.records)
    assert world.calls == [] and world.stored().folder_id is None


def test_the_external_task_model_guard_refuses_a_hermes_agent():
    request = _request(external="hermes-2", extra_models={
        "hermes-2": {"id": "hermes-2", "name": "hermes 2", "original_id": "hermes-agent", "owned_by": "openai"}})
    problem = asyncio.run(tasks_router.external_task_model_problem(request, USER, "hermes"))
    assert problem == "External task model resolves to a Hermes agent"
    assert asyncio.run(tasks_router.external_task_model_problem(_request(), USER, "hermes")) is None
    assert asyncio.run(tasks_router.external_task_model_problem(_request(), USER, "gone")) is not None


def test_folder_inputs_keep_the_opening_question_and_cut_long_reports():
    report = "排版细节。" * 4000 + "\n结论：hermes gateway 的端口冲突已修复。\n" + "附录。" * 4000
    tool = '<details type="tool_calls" done="true" id="t1" name="terminal">\n<summary>Tool Executed</summary>\n</details>'
    turns = [{"user": "hermes gateway 起不来，帮我看看", "assistant": [tool, "先看日志"], "timestamp": 1, "completed_at": 2}]
    for index in range(8):
        turns.append({"user": f"第 {index} 个追问", "assistant": [f"回答 {index}"], "timestamp": 3, "completed_at": 4})
    turns.append({"user": "[后台任务完成通知] reclaude 运行 r1 已结束", "assistant": [report], "timestamp": 5,
                  "completed_at": 5, "notice": {"source": "reclaude-runner", "run_id": "r1"}})
    chat = hs.build_chat_payload({"id": "s", "title": "t"}, turns, {"id": "hermes"})

    messages, count, leaf = hs.folder_inputs(chat)

    assert count == 10 and leaf == chat["history"]["currentId"]
    assert len(messages) == 8
    assert messages[0] == {"role": "user", "content": "hermes gateway 起不来，帮我看看"}
    assert messages[1] == {"role": "assistant", "content": "先看日志"}  # the tool card is not text
    assert all(len(m["content"]) <= hs.FOLDER_EXCERPT_CHARS[m["role"]] + 2 for m in messages)
    assert "端口冲突已修复" in messages[-1]["content"]  # the part of the report about the questions
    history = format_chat_history(messages)
    assert history.startswith("USER: hermes gateway 起不来") and len(history) <= 3000
    assert hs.folder_inputs({}) == ([], 0, None)
