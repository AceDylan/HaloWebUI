import asyncio
import io
import html
import itertools
import json
import logging
from types import SimpleNamespace

import pytest

from open_webui.utils import hermes_agent
from open_webui.utils import middleware


@pytest.fixture(autouse=True)
def _isolated_state(monkeypatch, tmp_path):
    monkeypatch.setattr(hermes_agent, "DATA_DIR", tmp_path)
    monkeypatch.setattr(hermes_agent, "_SHUTTING_DOWN", False)
    monkeypatch.setattr(hermes_agent, "RECOVERY_POLL_DELAYS", (0,))
    monkeypatch.setattr(hermes_agent, "START_RETRY_MIN_DELAY", 0)
    monkeypatch.setattr(hermes_agent, "mark_unread", lambda *_args: None)
    monkeypatch.setattr(
        hermes_agent, "_schedule_completion_webhook", lambda *_args, **_kwargs: None
    )

    hermes_agent._HOST_DATA_DIR_CACHE.clear()
    yield
    hermes_agent._HOST_DATA_DIR_CACHE.clear()


# ------------------------------------------------------------ history replay


def test_follow_up_history_drops_the_visual_card_and_keeps_one_line_per_tool():
    card = "````html\n<div style='padding:8px'>" + "x" * 5000 + "</div>\n````"
    result = html.escape(json.dumps({"status": "success", "duration": 21.4}))
    failed = html.escape(json.dumps({"status": "error", "duration": 0.2}))
    assistant = (
        "我先看看仓库。\n"
        f'<tool_calls name="terminal" input="git status" result="{result}"/>\n'
        f'<tool_calls name="read_file" input="README.md" result="{failed}"/>\n'
        f"结论：一切正常。\n\n{card}"
    )
    payload = hermes_agent._build_run_payload(
        {
            "messages": [
                {"role": "user", "content": "看看仓库"},
                {"role": "assistant", "content": assistant},
                {"role": "user", "content": "继续"},
            ]
        },
        {"chat_id": "chat-1"},
        "hermes-agent",
    )

    replayed = payload["conversation_history"][1]["content"]
    assert "xxxx" not in replayed
    assert hermes_agent.HTML_CARD_PLACEHOLDER in replayed
    assert "[工具调用 ×2]" in replayed
    assert "- terminal: git status（成功，21s）" in replayed
    assert "- read_file: README.md（失败，0.2s）" in replayed
    assert "结论：一切正常。" in replayed
    # The user's own words are never rewritten.
    assert payload["conversation_history"][0]["content"] == "看看仓库"


def test_history_reads_the_command_from_hermes_details_blocks():
    arguments = html.escape(json.dumps({"input": "npm test"}))
    content = (
        f'<details type="tool_calls" done="false" id="h-1" name="terminal" '
        f'arguments="{arguments}">\n<summary>Executing...</summary>\n</details>\n'
        '<details type="reasoning" done="true"><summary>t</summary>secret</details>'
    )
    compact = hermes_agent._compact_assistant_history(content)
    assert "terminal: npm test（未完成）" in compact
    assert "secret" not in compact


def test_long_tool_runs_are_elided_in_the_middle():
    result = html.escape(json.dumps({"status": "success", "duration": 1}))
    content = "\n".join(
        f'<tool_calls name="terminal" input="step {index}" result="{result}"/>'
        for index in range(60)
    )
    compact = hermes_agent._compact_assistant_history(content)
    assert "[工具调用 ×60]" in compact
    assert "step 0（" in compact and "step 59（" in compact
    assert "省略 36 次工具调用" in compact


# ------------------------------------------------------------ run options


def test_dispatch_option_prefixes_the_runner_command():
    payload = hermes_agent._build_run_payload(
        {
            "messages": [{"role": "user", "content": "修复登录页"}],
            "hermes_options": {"dispatch": "reclaude"},
        },
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert payload["input"] == "/reclaude 修复登录页"


def test_cchclaude_dispatch_goes_to_its_own_runner():
    payload = hermes_agent._build_run_payload(
        {
            "messages": [{"role": "user", "content": "修复登录页"}],
            "hermes_options": {"dispatch": "cchclaude"},
        },
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    # hermes' fast dispatch needs both: the runner in the body and the command in the text.
    assert payload["input"] == "/cchclaude 修复登录页"
    assert payload["dispatch"] == {"runner": "cchclaude"}
    typed = hermes_agent._build_run_payload(
        {"messages": [{"role": "user", "content": "/cchclaude 进度"}]}, {"chat_id": "c"}, "hermes-agent"
    )
    assert typed["dispatch"] == {"runner": "cchclaude"}


@pytest.mark.parametrize("runner", ["anyclaude", "officlaude"])
def test_named_claude_dispatch_goes_to_its_own_runner(runner):
    payload = hermes_agent._build_run_payload(
        {
            "messages": [{"role": "user", "content": "修复登录页"}],
            "hermes_options": {"dispatch": runner},
        },
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert payload["input"] == f"/{runner} 修复登录页"
    assert payload["dispatch"] == {"runner": runner}
    typed = hermes_agent._build_run_payload(
        {"messages": [{"role": "user", "content": f"/{runner} 进度"}]}, {"chat_id": "c"}, "hermes-agent"
    )
    assert typed["dispatch"] == {"runner": runner}


def test_a_typed_slash_command_wins_over_the_dispatch_option():
    payload = hermes_agent._build_run_payload(
        {
            "messages": [{"role": "user", "content": "/codex 修复登录页"}],
            "hermes_options": {"dispatch": "reclaude"},
        },
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert payload["input"] == "/codex 修复登录页"


def test_model_option_and_the_chats_thinking_level_reach_hermes():
    payload = hermes_agent._build_run_payload(
        {
            "messages": [{"role": "user", "content": "hi"}],
            # The chat's thinking level, lifted from params by the middleware.
            "reasoning_effort": "HIGH",
            "hermes_options": {
                "model": "claude-opus-5",
                "provider": "anthropic",
                "dispatch": "nonsense",
            },
        },
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert payload["model"] == "claude-opus-5"
    assert payload["provider"] == "anthropic"
    assert payload["model_options"] == {"reasoning_effort": "high"}
    assert payload["input"] == "hi"


def test_thinking_turned_off_in_the_chat_turns_it_off_for_hermes():
    payload = hermes_agent._build_run_payload(
        {"messages": [{"role": "user", "content": "hi"}], "reasoning_effort": "none"},
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert payload["model_options"] == {"reasoning_effort": "none"}


def test_the_hermes_panel_no_longer_sets_the_thinking_level():
    # Composer states saved before the panel lost its 思考强度 row.
    payload = hermes_agent._build_run_payload(
        {
            "messages": [{"role": "user", "content": "hi"}],
            "hermes_options": {"reasoning_effort": "low"},
        },
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert "model_options" not in payload


def test_the_panels_thinking_level_wins_over_the_inherited_one():
    payload = hermes_agent._build_run_payload(
        {
            "messages": [{"role": "user", "content": "hi"}],
            "reasoning_effort": "high",
            "hermes_options": {"effort": "LOW"},
        },
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert payload["model_options"] == {"reasoning_effort": "low"}


def test_an_unknown_panel_level_leaves_the_inherited_one():
    options = hermes_agent._hermes_run_options({"hermes_options": {"effort": "minimal"}})
    assert "effort" not in options
    payload = hermes_agent._build_run_payload(
        {
            "messages": [{"role": "user", "content": "hi"}],
            "reasoning_effort": "medium",
            "hermes_options": {"effort": "turbo"},
        },
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert payload["model_options"] == {"reasoning_effort": "medium"}


def test_without_options_the_gateway_default_model_is_used():
    payload = hermes_agent._build_run_payload(
        {"messages": [{"role": "user", "content": "hi"}], "reasoning_effort": "turbo"},
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert payload["model"] == "hermes-agent"
    assert "provider" not in payload and "model_options" not in payload


def test_attached_documents_are_handed_over_by_host_path(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_AGENT_HOST_DATA_DIR", "/srv/halo-data")
    record = SimpleNamespace(
        path=f"{tmp_path}/uploads/f1_report.pdf", user_id="user-1", filename="report.pdf"
    )
    other = SimpleNamespace(
        path=f"{tmp_path}/uploads/f2_x.pdf", user_id="someone-else", filename="x.pdf"
    )
    import open_webui.models.files as files_module

    monkeypatch.setattr(
        files_module.Files,
        "get_file_by_id",
        lambda file_id: {"f1": record, "f2": other}.get(file_id),
    )
    payload = hermes_agent._build_run_payload(
        {"messages": [{"role": "user", "content": "总结一下"}]},
        {
            "chat_id": "chat-1",
            "files": [
                {"type": "file", "id": "f1", "name": "report.pdf"},
                {"type": "file", "id": "f2", "name": "x.pdf"},
                {
                    "type": "file",
                    "id": "f3",
                    "file": {"meta": {"content_type": "image/png"}},
                },
            ],
        },
        "hermes-agent",
        SimpleNamespace(id="user-1", role="user"),
    )
    assert payload["input"].startswith("总结一下\n\n[附件原文件]")
    assert "- report.pdf: /srv/halo-data/uploads/f1_report.pdf" in payload["input"]
    assert "x.pdf" not in payload["input"]


def test_host_data_dir_can_be_switched_off(monkeypatch):
    monkeypatch.setenv("HERMES_AGENT_HOST_DATA_DIR", "off")
    assert hermes_agent._host_data_dir() is None


# ------------------------------------------------------------ tool settling


def test_unfinished_tools_of_a_failed_run_are_marked_interrupted():
    blocks = [
        {"type": "tool", "id": "h-0", "name": "terminal", "preview": "sleep 99",
         "done": False, "started_at": 100.0},
        {"type": "tool", "id": "h-1", "name": "read_file", "preview": "a",
         "done": True, "duration": 0.5},
    ]
    assert hermes_agent._settle_unfinished_tools(
        blocks, interrupted=True, reason="网关重启"
    ) == 1
    content = hermes_agent._serialize_blocks(blocks)
    assert 'done="false"' not in content
    assert 'started="100.0"' in content
    assert html.escape('"status": "interrupted"') in content
    assert html.escape('"reason": "网关重启"') in content


def test_unfinished_tools_of_a_completed_run_get_no_made_up_status():
    blocks = [{"type": "tool", "id": "h-0", "name": "terminal", "done": False}]
    hermes_agent._settle_unfinished_tools(blocks, interrupted=False)
    content = hermes_agent._serialize_blocks(blocks)
    assert 'done="true"' in content
    assert "status" not in html.unescape(content)


def test_saved_markup_is_settled_after_a_restart():
    content = hermes_agent._serialize_blocks(
        [{"type": "tool", "id": "h-0", "name": "terminal", "preview": "ls", "done": False}]
    )
    settled = hermes_agent._settle_unfinished_tool_markup(content, "重启")
    assert 'done="true"' in settled and "Executing" not in settled
    assert html.escape('"status": "interrupted"') in settled
    # The run completed: its calls ran to the end, only their results are missing.
    completed = hermes_agent._settle_unfinished_tool_markup(content, "重启", interrupted=False)
    assert 'done="true"' in completed and "status" not in html.unescape(completed)
    assert "重启" not in completed


def test_recovered_answer_replaces_its_streamed_start():
    content = '<details type="tool_calls" done="true"></details>\n结论：部'
    merged = hermes_agent._merge_recovered_output(content, "结论：部署完成。")
    assert merged.endswith("结论：部署完成。")
    assert merged.count("结论") == 1
    assert hermes_agent._merge_recovered_output("开头", "全新的回答").endswith("全新的回答")


def test_approval_descriptions_are_shown_in_chinese():
    assert hermes_agent._approval_description_zh("recursive delete") == "递归删除"
    assert (
        hermes_agent._approval_description_zh("git force push (rewrites remote history)")
        == "git 强制推送（改写远程历史）"
    )
    assert hermes_agent._approval_description_zh("brand new thing") == "危险操作：brand new thing"


def test_start_failure_messages_are_in_chinese():
    body = json.dumps({"error": {"message": "Too many concurrent runs (max 4)"}})
    assert "同时运行的任务已达上限" in hermes_agent._describe_start_failure(429, body)
    assert "HTTP 500" in hermes_agent._describe_start_failure(500, "boom")


def test_generated_files_are_stored_and_linked(monkeypatch):
    stored = []

    def fake_store(_request, _user, _metadata, name, data, content_type):
        stored.append((name, data, content_type))
        return "/api/v1/files/new-id/content"

    monkeypatch.setattr(hermes_agent, "_store_generated_file", fake_store)
    text = "报告在这里：[report.pdf](data:application/pdf;base64,SGVsbG8=)\n![image](data:image/png;base64,AAAA)"
    result = hermes_agent._store_data_url_files(None, None, {}, text)
    assert "[report.pdf](/api/v1/files/new-id/content)" in result
    assert "![image](data:image/png;base64,AAAA)" in result
    assert stored == [("report.pdf", b"Hello", "application/pdf")]


# ------------------------------------------------------------ in-flight registry


def test_inflight_registry_round_trip():
    hermes_agent._remember_inflight("chat-1", {"run_id": "run-1"})
    hermes_agent._remember_inflight("chat-2", {"run_id": "run-2"})
    hermes_agent._forget_inflight("chat-1", "other-run")
    assert set(hermes_agent._load_inflight()) == {"chat-1", "chat-2"}
    hermes_agent._forget_inflight("chat-1", "run-1")
    assert set(hermes_agent._load_inflight()) == {"chat-2"}


# ------------------------------------------------------------ live run harness


class _Content:
    def __init__(self, events, error=None):
        self.lines = [f"data: {json.dumps(event)}\n".encode() for event in events]
        self.error = error

    async def readline(self):
        if self.lines:
            return self.lines.pop(0)
        if self.error is not None:
            raise self.error
        return b""


class _Response:
    def __init__(self, *, payload=None, events=None, status=200, headers=None, error=None):
        self.payload = payload if payload is not None else {}
        self.status = status
        self.headers = headers or {}
        self.content = _Content(events or [], error)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    async def json(self):
        return self.payload

    async def text(self):
        return json.dumps(self.payload)


class _Hermes:
    """A scripted hermes: POST answers, an event stream, then status polls."""

    def __init__(self, *, starts=None, events=None, stream_error=None, statuses=None,
                 session_messages=None):
        self.starts = list(starts or [_Response(payload={"run_id": "run-1"})])
        self.events = events or []
        self.stream_error = stream_error
        self.statuses = list(statuses or [])
        self.session_messages = session_messages
        self.posts = []
        self.gets = []

    def session(self, **_kwargs):
        return _Session(self)


class _Session:
    def __init__(self, hermes):
        self.hermes = hermes

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    def post(self, url, **kwargs):
        self.hermes.posts.append((url, kwargs))
        if url.endswith("/runs"):
            start = self.hermes.starts.pop(0)
            if isinstance(start, BaseException):
                raise start
            return start
        return _Response(payload={})

    def get(self, url, **kwargs):
        self.hermes.gets.append(url)
        if url.endswith("/events"):
            return _Response(events=self.hermes.events, error=self.hermes.stream_error)
        if "/api/sessions/" in url:
            return _Response(payload=self.hermes.session_messages or {"data": []})
        status = self.hermes.statuses.pop(0) if self.hermes.statuses else (404, {})
        code, body = status
        return _Response(payload=body, status=code)


def _run(monkeypatch, hermes, content="hi", form_extra=None, saved=True):
    """``saved``: what the chat write answers (a chat when stored, None when not)."""
    emitted, upserts, created = [], [], {}

    async def event_emitter(event):
        emitted.append(event)

    async def background_tasks_handler(*_args, **_kwargs):
        return None

    def create_task(coroutine, id=None, **_kwargs):
        created["coroutine"] = coroutine
        return "task-1", SimpleNamespace()

    monkeypatch.setattr(
        hermes_agent,
        "_resolve_hermes_connection",
        lambda *_args: ("http://hermes.test/v1", "", "hermes-agent"),
    )
    monkeypatch.setattr(
        hermes_agent, "_materialize_run_input_image_refs", lambda payload, **_kwargs: payload
    )
    monkeypatch.setattr(hermes_agent, "get_event_emitter", lambda _metadata: event_emitter)
    monkeypatch.setattr(hermes_agent, "get_event_call", lambda _metadata: object())
    monkeypatch.setattr(hermes_agent, "create_task", create_task)
    monkeypatch.setattr(hermes_agent.aiohttp, "ClientSession", hermes.session)
    monkeypatch.setattr(hermes_agent.Chats, "get_chat_title_by_id", lambda _chat_id: "Chat")

    def upsert(chat_id, message_id, payload, **kwargs):
        upserts.append(payload)
        if callable(saved):
            return saved(payload)
        return SimpleNamespace(id=chat_id) if saved else None

    monkeypatch.setattr(
        hermes_agent.Chats, "upsert_message_to_chat_by_id_and_message_id", upsert
    )
    monkeypatch.setattr(middleware, "background_tasks_handler", background_tasks_handler)
    metadata = {
        "session_id": "session-1",
        "chat_id": "chat-1",
        "message_id": "assistant-1",
        "features": {},
    }
    asyncio.run(
        hermes_agent.run_hermes_agent(
            SimpleNamespace(),
            {
                "model": "hermes-agent",
                "messages": [{"role": "user", "content": content}],
                **(form_extra or {}),
            },
            SimpleNamespace(id="user-1", role="user"),
            metadata,
            {"id": "hermes-agent"},
            [],
            {},
        )
    )
    asyncio.run(created["coroutine"])
    final = [
        event["data"]
        for event in emitted
        if event.get("type") == "chat:completion" and event["data"].get("done")
    ]
    return final[-1] if final else {}, emitted, upserts


def _statuses(emitted):
    return [event["data"] for event in emitted if event.get("type") == "status"]


def test_a_dropped_stream_waits_for_the_run_and_keeps_the_answer(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "tool.started", "tool": "terminal", "preview": "make deploy",
             "timestamp": 1000.0},
        ],
        statuses=[
            (200, {"status": "running"}),
            (200, {"status": "completed", "output": "部署完成。", "usage": {"input_tokens": 3}}),
        ],
    )
    final, emitted, _ = _run(monkeypatch, hermes)

    assert final["content"].endswith("部署完成。")
    assert 'done="false"' not in final["content"]
    assert "error" not in final
    assert final["usage"]["prompt_tokens"] == 3
    descriptions = [status["description"] for status in _statuses(emitted)]
    assert hermes_agent.RECOVERY_MESSAGES["waiting"] in descriptions
    assert hermes.posts[0][1]["headers"]["Idempotency-Key"].startswith("halowebui-assistant-1-")
    # The run is no longer owed to the chat once the reply is closed.
    assert hermes_agent._load_inflight() == {}


def test_a_reply_that_was_not_saved_stays_owed_to_the_next_start(monkeypatch, caplog):
    hermes = _Hermes(events=[{"event": "run.completed", "output": "完成。"}])

    def refused(payload):
        # the run-state write goes through; the reply itself is refused
        return None if payload.get("done") else SimpleNamespace(id="chat-1")

    with caplog.at_level("ERROR", logger=hermes_agent.log.name):
        final, _emitted, upserts = _run(monkeypatch, hermes, saved=refused)

    assert not final and upserts[-1]["done"] is True
    # kept, so resume_inflight_runs picks the run up again after a restart
    assert hermes_agent._load_inflight()["chat-1"]["run_id"] == "run-1"
    assert "NOT saved" in caplog.text and "chat-1" in caplog.text


def test_a_reply_whose_write_raised_stays_owed_to_the_next_start(monkeypatch, caplog):
    hermes = _Hermes(events=[{"event": "run.completed", "output": "完成。"}])

    def broken(payload):
        if payload.get("done"):
            raise RuntimeError("database is locked")
        return SimpleNamespace(id="chat-1")

    with caplog.at_level("ERROR", logger=hermes_agent.log.name):
        _run(monkeypatch, hermes, saved=broken)

    assert hermes_agent._load_inflight()["chat-1"]["run_id"] == "run-1"
    assert "database is locked" in caplog.text


def test_a_saved_reply_is_no_longer_owed(monkeypatch):
    hermes = _Hermes(events=[{"event": "run.completed", "output": "完成。"}])
    _run(monkeypatch, hermes)
    assert hermes_agent._load_inflight() == {}


def test_a_run_logs_its_start_and_its_end_with_the_chat_and_run(monkeypatch):
    lines = []

    class Collect(logging.Handler):
        def emit(self, record):
            lines.append(record.getMessage())

    handler = Collect(level=logging.INFO)
    hermes_agent.log.addHandler(handler)
    previous = hermes_agent.log.level
    hermes_agent.log.setLevel(logging.INFO)
    try:
        hermes = _Hermes(events=[{"event": "run.completed", "output": "完成。",
                                  "usage": {"input_tokens": 12, "output_tokens": 34}}])
        _run(monkeypatch, hermes)
    finally:
        hermes_agent.log.removeHandler(handler)
        hermes_agent.log.setLevel(previous)
    started = [l for l in lines if l.startswith("hermes run started")]
    finished = [l for l in lines if l.startswith("hermes run finished")]
    assert started == ["hermes run started chat=chat-1 run=run-1 model=hermes-agent"]
    assert len(finished) == 1 and "chat=chat-1 run=run-1" in finished[0]
    assert "outcome=completed" in finished[0] and "tokens_in=12 tokens_out=34" in finished[0]


def test_a_connection_error_mid_stream_is_not_the_end_of_the_run(monkeypatch):
    hermes = _Hermes(
        events=[{"event": "message.delta", "delta": "结论：部"}],
        stream_error=hermes_agent.aiohttp.ClientPayloadError("payload not completed"),
        statuses=[(200, {"status": "completed", "output": "结论：部署完成。"})],
    )
    final, _, _ = _run(monkeypatch, hermes)
    assert final["content"] == "结论：部署完成。"


def test_a_gateway_restart_reports_the_run_as_interrupted(monkeypatch):
    hermes = _Hermes(
        events=[{"event": "tool.started", "tool": "terminal", "preview": "sleep 60"}],
        statuses=[(None, None), (200, {"status": "interrupted"})],
    )
    final, _, _ = _run(monkeypatch, hermes)
    assert final["error"]["content"] == hermes_agent.RECOVERY_MESSAGES["interrupted"]
    assert html.escape('"status": "interrupted"') in final["content"]


def test_a_forgotten_run_is_recovered_from_its_session(monkeypatch):
    hermes = _Hermes(
        events=[],
        statuses=[(404, {})],
        session_messages={
            "data": [
                {"role": "assistant", "content": "会话里的最终答复", "timestamp": 4102444800},
                {"role": "user", "content": "hi", "timestamp": 1},
            ]
        },
    )
    final, _, _ = _run(monkeypatch, hermes)
    assert final["content"] == "会话里的最终答复"
    assert "error" not in final


def test_a_forgotten_run_without_an_answer_says_so(monkeypatch):
    hermes = _Hermes(events=[], statuses=[(404, {})])
    final, _, _ = _run(monkeypatch, hermes)
    assert final["error"]["content"] == hermes_agent.RECOVERY_MESSAGES["lost"]


def test_a_busy_gateway_is_retried_before_giving_up(monkeypatch):
    hermes = _Hermes(
        starts=[
            _Response(status=429, payload={"error": {"message": "Too many"}},
                      headers={"Retry-After": "0"}),
            _Response(payload={"run_id": "run-1"}),
        ],
        events=[{"event": "run.completed", "output": "ok"}],
    )
    final, emitted, _ = _run(monkeypatch, hermes)
    assert final["content"] == "ok"
    assert len([url for url, _ in hermes.posts if url.endswith("/runs")]) == 2
    assert any("自动重试" in status["description"] for status in _statuses(emitted))


def test_a_restarting_gateway_is_waited_out(monkeypatch):
    monkeypatch.setattr(hermes_agent, "START_RETRY_MIN_DELAY", 0)
    down = hermes_agent.aiohttp.ClientConnectorError(
        hermes_agent.aiohttp.client_reqrep.ConnectionKey(
            "host.docker.internal", 8642, False, None, None, None, None
        ),
        OSError(111, "Connection refused"),
    )
    hermes = _Hermes(
        starts=[
            _Response(status=503, payload={"error": {"message": "Gateway is draining"}},
                      headers={"Retry-After": "0"}),
            down,
            _Response(payload={"run_id": "run-1"}),
        ],
        events=[{"event": "run.completed", "output": "ok"}],
    )
    final, emitted, _ = _run(monkeypatch, hermes)
    assert final["content"] == "ok"
    starts = [kwargs for url, kwargs in hermes.posts if url.endswith("/runs")]
    assert len(starts) == 3
    # Every re-post carries the same key, so hermes replays instead of starting twice.
    assert len({kwargs["headers"]["Idempotency-Key"] for kwargs in starts}) == 1
    descriptions = [status["description"] for status in _statuses(emitted)]
    assert any("正在重启" in text for text in descriptions)


def test_a_gateway_that_stays_down_is_explained(monkeypatch):
    monkeypatch.setattr(hermes_agent, "START_RETRY_MAX_SECONDS", 0)
    hermes = _Hermes(starts=[_Response(status=503, payload={"error": {"message": "draining"}})])
    final, _, _ = _run(monkeypatch, hermes)
    assert "正在重启" in final["error"]["content"]
    assert "draining" not in final["error"]["content"]


def test_continuing_a_reply_starts_its_own_run():
    # "继续生成" reuses the reply id with another input: a key of the reply id
    # alone made hermes answer 409 (same key, different payload).
    first = hermes_agent._start_idempotency_key("m1", {"input": "问题"})
    assert first == hermes_agent._start_idempotency_key("m1", {"input": "问题"})
    assert first != hermes_agent._start_idempotency_key("m1", {"input": "继续"})
    assert first.startswith("halowebui-m1-")


def test_a_refused_start_is_explained_in_chinese(monkeypatch):
    hermes = _Hermes(starts=[_Response(status=500, payload={"error": {"message": "boom"}})])
    final, _, _ = _run(monkeypatch, hermes)
    assert final["error"]["content"] == "Hermes 启动任务失败（HTTP 500）：boom"


def test_an_approval_seen_only_while_polling_is_still_asked(monkeypatch):
    asked = []
    hermes = _Hermes(
        events=[],
        statuses=[
            (200, {"status": "waiting_for_approval",
                   "approval": {"request_id": "req-1", "command": "rm -rf build",
                                "description": "recursive delete", "choices": ["once", "deny"]}}),
            (200, {"status": "completed", "output": "done"}),
        ],
    )
    monkeypatch.setattr(hermes_agent, "_approval_target_sids", lambda *_args, **_kwargs: [])
    monkeypatch.setattr(hermes_agent, "HERMES_AGENT_APPROVAL_TIMEOUT", 0)
    monkeypatch.setattr(hermes_agent, "APPROVAL_RETRY_DELAY_SECONDS", 0)
    monkeypatch.setattr(hermes_agent, "_schedule_approval_webhook",
                        lambda _r, _u, _m, approval: asked.append(approval))
    # The pre-submit GET verifies the waiting approval that the user actually saw.
    hermes.statuses.insert(1, hermes.statuses[0])
    # 30s minimum timeout in the approval dialog: make time jump.
    clock = itertools.count(1_000_000, 100)
    monkeypatch.setattr(hermes_agent.time, "time", lambda: float(next(clock)))
    final, _, _ = _run(monkeypatch, hermes)
    assert final["content"] == "done"
    assert asked and asked[0]["description"] == "递归删除"
    approval_posts = [kwargs["json"] for url, kwargs in hermes.posts if url.endswith("/approval")]
    assert approval_posts == [{"choice": "deny", "request_id": "req-1"}]


def test_a_shutdown_keeps_the_run_for_the_next_start(monkeypatch):
    class _Hang(_Content):
        async def readline(self):
            if self.lines:
                return self.lines.pop(0)
            hermes_agent.begin_shutdown()
            raise asyncio.CancelledError()

    hermes = _Hermes(events=[{"event": "tool.started", "tool": "terminal", "preview": "x"}])
    original_get = _Session.get

    def get(self, url, **kwargs):
        response = original_get(self, url, **kwargs)
        if url.endswith("/events"):
            response.content = _Hang([{"event": "tool.started", "tool": "terminal"}])
        return response

    monkeypatch.setattr(_Session, "get", get)
    with pytest.raises(asyncio.CancelledError):
        _run(monkeypatch, hermes)
    assert not [url for url, _ in hermes.posts if url.endswith("/stop")]
    assert hermes_agent._load_inflight()["chat-1"]["run_id"] == "run-1"


def test_a_restart_finishes_the_reply_it_left_behind(monkeypatch):
    hermes_agent._remember_inflight(
        "chat-1",
        {"run_id": "run-1", "message_id": "assistant-1", "user_id": "user-1",
         "base_url": "http://hermes.test/v1", "started_at": 1.0},
    )
    saved = hermes_agent._serialize_blocks(
        [{"type": "text", "content": "开始"},
         {"type": "tool", "id": "h-1", "name": "terminal", "preview": "ls", "done": False}]
    )
    hermes = _Hermes(statuses=[(200, {"status": "completed", "output": "全部完成"})])
    emitted, upserts, created = [], [], []

    async def event_emitter(event):
        emitted.append(event)

    import open_webui.models.users as users_module

    monkeypatch.setattr(users_module.Users, "get_user_by_id",
                        lambda _id: SimpleNamespace(id="user-1", role="admin"))
    monkeypatch.setattr(hermes_agent.Chats, "get_message_by_id_and_message_id",
                        lambda *_args: {"content": saved, "done": False})
    monkeypatch.setattr(hermes_agent.Chats, "get_chat_title_by_id", lambda _chat_id: "Chat")
    monkeypatch.setattr(
        hermes_agent.Chats,
        "upsert_message_to_chat_by_id_and_message_id",
        lambda chat_id, message_id, payload, **kwargs: upserts.append(payload) or SimpleNamespace(id=chat_id),
    )
    monkeypatch.setattr(hermes_agent, "get_event_emitter", lambda _metadata: event_emitter)
    monkeypatch.setattr(hermes_agent, "_api_key_for_base_url", lambda *_args: "")
    monkeypatch.setattr(hermes_agent.aiohttp, "ClientSession", hermes.session)
    monkeypatch.setattr(hermes_agent, "create_task",
                        lambda coroutine, id=None, **_kw: created.append((id, coroutine)) or ("t", None))

    seen = []
    original_wait = hermes_agent._await_run_outcome

    async def watching_wait(*args, **kwargs):
        seen.append(dict(hermes_agent._ACTIVE_RUNS.get("chat-1") or {}))
        return await original_wait(*args, **kwargs)

    monkeypatch.setattr(hermes_agent, "_await_run_outcome", watching_wait)

    assert hermes_agent.resume_inflight_runs(SimpleNamespace()) == 1
    chat_id, coroutine = created[0]
    assert chat_id == "chat-1"
    asyncio.run(coroutine)
    # Listed as running (sidebar, steering) while it waited, and no longer after.
    assert seen[0]["user_id"] == "user-1" and callable(seen[0]["steer"])
    assert "chat-1" not in hermes_agent._ACTIVE_RUNS

    final = upserts[-1]
    assert final["done"] is True
    assert final["content"].startswith("开始")
    assert final["content"].endswith("全部完成")
    assert 'done="false"' not in final["content"]
    # Completed: the terminal call is closed as done, not "已中断".
    assert "interrupted" not in html.unescape(final["content"])
    assert final["hermes_run"]["recovered"] is True
    assert hermes_agent._load_inflight() == {}
    assert any(
        event.get("type") == "chat:completion" and event["data"].get("done")
        for event in emitted
    )


def _recover(monkeypatch, record, outcome, saved=None):
    """Run _recover_inflight_run for one saved reply; returns (upserts, background calls)."""
    hermes_agent._remember_inflight("chat-1", record)
    saved = saved or hermes_agent._serialize_blocks(
        [{"type": "tool", "id": "h-1", "name": "terminal", "preview": "ls", "done": False}]
    )
    hermes = _Hermes(statuses=[(200, outcome)])
    upserts, background = [], []

    async def event_emitter(event):
        pass

    async def background_tasks_handler(*args, **_kwargs):
        background.append(args)

    import open_webui.models.users as users_module
    from open_webui.utils import middleware

    monkeypatch.setattr(users_module.Users, "get_user_by_id",
                        lambda _id: SimpleNamespace(id="user-1", role="admin"))
    monkeypatch.setattr(hermes_agent.Chats, "get_message_by_id_and_message_id",
                        lambda *_args: {"content": saved, "done": False})
    monkeypatch.setattr(hermes_agent.Chats, "get_chat_title_by_id", lambda _chat_id: "新对话")
    monkeypatch.setattr(
        hermes_agent.Chats,
        "upsert_message_to_chat_by_id_and_message_id",
        lambda chat_id, message_id, payload, **kwargs: upserts.append(payload) or SimpleNamespace(id=chat_id),
    )
    monkeypatch.setattr(hermes_agent, "get_event_emitter", lambda _metadata: event_emitter)
    monkeypatch.setattr(hermes_agent, "_api_key_for_base_url", lambda *_args: "")
    monkeypatch.setattr(hermes_agent, "_schedule_completion_webhook", lambda *_args: None)
    monkeypatch.setattr(hermes_agent.aiohttp, "ClientSession", hermes.session)
    monkeypatch.setattr(middleware, "background_tasks_handler", background_tasks_handler)
    app = SimpleNamespace(state=SimpleNamespace())
    asyncio.run(hermes_agent._recover_inflight_run(app, "chat-1", record))
    return upserts, background, app


_RECORD = {"run_id": "run-1", "message_id": "assistant-1", "user_id": "user-1",
           "base_url": "http://hermes.test/v1", "started_at": 1.0}


def test_a_reply_picked_up_after_a_restart_still_gets_its_title(monkeypatch):
    # A new chat whose first reply was recovered stayed "新对话" in the sidebar.
    tasks = {"title_generation": True, "tags_generation": True}
    upserts, background, app = _recover(
        monkeypatch, {**_RECORD, "tasks": tasks}, {"status": "completed", "output": "好了"}
    )
    assert upserts[-1]["done"] is True
    assert len(background) == 1
    request, user, metadata, passed_tasks, _emitter = background[0]
    assert passed_tasks == tasks
    assert request.app is app and user.id == "user-1"
    assert metadata["chat_id"] == "chat-1" and metadata["message_id"] == "assistant-1"
    # request.state works like a real request's (title generation caches models there).
    request.state.MODELS = {"m": {}}
    assert request.state.MODELS == {"m": {}}


def test_a_record_without_tasks_skips_the_bookkeeping(monkeypatch):
    _upserts, background, _app = _recover(
        monkeypatch, dict(_RECORD), {"status": "completed", "output": "好了"}
    )
    assert background == []


def test_tools_of_a_recovered_failed_run_still_read_as_interrupted(monkeypatch):
    upserts, _background, _app = _recover(
        monkeypatch, dict(_RECORD), {"status": "failed", "error": {"message": "boom"}}
    )
    content = html.unescape(upserts[-1]["content"])
    assert '"status": "interrupted"' in content


# ------------------------------------------------------------ round 2: dispatch, model, tools


def test_a_path_is_not_a_command():
    payload = hermes_agent._build_run_payload(
        {
            "messages": [{"role": "user", "content": "/root/app/x.txt 里的报错看一下"}],
            "hermes_options": {"dispatch": "reclaude"},
        },
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert payload["input"] == "/reclaude /root/app/x.txt 里的报错看一下"
    assert payload["dispatch"] == {"runner": "reclaude"}


def test_a_typed_runner_command_is_sent_as_dispatch(monkeypatch):
    form = {"messages": [{"role": "user", "content": "/codex 修复登录页"}]}
    payload = hermes_agent._build_run_payload(form, {"chat_id": "chat-1"}, "hermes-agent")
    assert payload["dispatch"] == {"runner": "codex"}
    plain = hermes_agent._build_run_payload(
        {"messages": [{"role": "user", "content": "/model 看看"}]}, {"chat_id": "c"}, "hermes-agent"
    )
    assert "dispatch" not in plain
    monkeypatch.setattr(hermes_agent, "HERMES_AGENT_FAST_DISPATCH", False)
    payload = hermes_agent._build_run_payload(form, {"chat_id": "chat-1"}, "hermes-agent")
    assert "dispatch" not in payload and payload["input"] == "/codex 修复登录页"


def test_a_runner_launch_records_who_answered(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "tool.started", "tool": "terminal", "tool_call_id": "c1",
             "preview": "/root/.hermes/scripts/reclaude-run.sh run --detach --cwd /root --task-file t.md"},
            {"event": "tool.completed", "tool": "terminal", "tool_call_id": "c1", "duration": 3.2},
            {"event": "message.delta", "delta": "reclaude 已启动"},
            {"event": "run.completed", "output": "reclaude 已启动", "model_used": "deepseek-chat",
             "provider_used": "custom", "fallback_from": "gemini-chat"},
        ]
    )
    final, _emitted, _ = _run(
        monkeypatch,
        hermes,
        "修复登录页",
        {"hermes_options": {"dispatch": "reclaude", "model": "gemini-chat"}},
    )
    run = final["hermes_run"]
    assert run["dispatch"] == "reclaude"
    assert run["requested_model"] == "gemini-chat"
    assert run["model"] == "deepseek-chat" and run["fallback_from"] == "gemini-chat"
    started = json.loads(json.dumps(hermes.posts[0][1]["json"]))
    assert started["dispatch"] == {"runner": "reclaude"}


def test_a_fast_dispatch_is_recorded(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "message.delta", "delta": "codex 已启动"},
            {"event": "run.completed", "output": "codex 已启动",
             "dispatch": {"runner": "codex", "run_id": "20260926-1", "fast": True}},
        ]
    )
    final, _emitted, _ = _run(monkeypatch, hermes, "/codex 看看")
    assert final["hermes_run"]["fast_dispatch"] is True
    assert final["hermes_run"]["runner_run_id"] == "20260926-1"
    assert final["hermes_run"]["dispatch"] == "codex"


def test_a_fast_dispatch_receipt_keeps_the_text_without_the_launch_step(monkeypatch):
    # The "终端 已完成" step (the launch command) shows while it runs; the receipt that stays is
    # who has the task, where and its run id.
    hermes = _Hermes(
        events=[
            {"event": "tool.started", "tool": "terminal", "tool_call_id": "f1",
             "preview": "/root/.hermes/scripts/agy-run.sh run --detach --cwd /root --task-file t.md"},
            {"event": "tool.completed", "tool": "terminal", "tool_call_id": "f1", "duration": 2.4},
            {"event": "message.delta", "delta": "已交给 agy 在后台做，做完报告直接发到这个对话。"},
            {"event": "run.completed", "output": "已交给 agy 在后台做，做完报告直接发到这个对话。",
             "dispatch": {"runner": "agy", "run_id": "20261003-1", "fast": True}},
        ]
    )
    final, _emitted, _ = _run(monkeypatch, hermes, "/agy 看看")
    assert final["content"].strip() == "已交给 agy 在后台做，做完报告直接发到这个对话。"
    assert "tool_calls" not in final["content"]


def test_a_progress_answer_is_recorded_as_one(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "message.delta", "delta": "这个对话现在没有后台任务在跑。"},
            {"event": "run.completed", "output": "这个对话现在没有后台任务在跑。",
             "dispatch": {"runner": "reclaude", "fast": True, "progress": True}},
        ]
    )
    final, _emitted, _ = _run(monkeypatch, hermes, "/reclaude 进度")
    run = final["hermes_run"]
    assert run["progress_check"] is True and run["fast_dispatch"] is True
    assert "runner_run_id" not in run


def test_a_server_health_report_is_recorded_as_one(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "message.delta", "delta": "🩺 服务器体检 · 09-28 15:20"},
            {"event": "run.completed", "output": "🩺 服务器体检 · 09-28 15:20",
             "dispatch": {"fast": True, "health": True}},
        ]
    )
    final, _emitted, _ = _run(monkeypatch, hermes, "服务器健康吗")
    run = final["hermes_run"]
    assert run["health_check"] is True and run["fast_dispatch"] is True
    assert "runner_run_id" not in run and "progress_check" not in run


def test_a_follow_up_goes_back_to_its_run_as_typed():
    run_id = "20260927-005655-f2dd355f"
    options = {"dispatch": "reclaude", "continue_run": run_id}
    payload = hermes_agent._build_run_payload(
        {"messages": [{"role": "user", "content": "多久观察一次？"}], "hermes_options": options},
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    # No /reclaude in front: that would be a new task.
    assert payload["input"] == "多久观察一次？"
    assert payload["dispatch"] == {"runner": "reclaude", "continue_run": run_id}
    # A typed command is a new task, whatever the panel said.
    typed = hermes_agent._build_run_payload(
        {"messages": [{"role": "user", "content": "/codex 新任务"}], "hermes_options": options},
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert typed["input"] == "/codex 新任务" and typed["dispatch"] == {"runner": "codex"}
    # Only a run id is passed on; without a dispatch there is nothing to continue.
    for bad in (
        {"dispatch": "reclaude", "continue_run": "../../etc/passwd"},
        {"dispatch": "reclaude", "continue_run": "20260927-005655-f2dd355f; rm -rf /"},
    ):
        assert "continue_run" not in hermes_agent._hermes_run_options({"hermes_options": bad})
    assert hermes_agent._hermes_run_options(
        {"hermes_options": {"continue_run": run_id}}
    ) == {}
    assert hermes_agent._hermes_run_options(
        {"hermes_options": {"dispatch": "codex", "continue_run": f"{run_id}-a1"}}
    ) == {"dispatch": "codex", "continue_run": f"{run_id}-a1"}


def test_a_continued_run_is_recorded(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "message.delta", "delta": "已交回 reclaude 上次的任务继续"},
            {"event": "run.completed", "output": "已交回 reclaude 上次的任务继续",
             "dispatch": {"runner": "reclaude", "run_id": "20260927-1-a1", "fast": True,
                          "continued_from": "20260927-1"}},
        ]
    )
    final, _emitted, _ = _run(
        monkeypatch,
        hermes,
        "多久观察一次？",
        {"hermes_options": {"dispatch": "reclaude", "continue_run": "20260927-005655-f2dd355f"}},
    )
    run = final["hermes_run"]
    assert run["continued_from"] == "20260927-1" and run["runner_run_id"] == "20260927-1-a1"
    assert run["dispatch"] == "reclaude" and run["fast_dispatch"] is True
    started = json.loads(json.dumps(hermes.posts[0][1]["json"]))
    assert started["input"] == "多久观察一次？"
    assert started["dispatch"] == {
        "runner": "reclaude",
        "continue_run": "20260927-005655-f2dd355f",
    }


def test_a_handoff_names_the_run_it_takes_over(monkeypatch):
    run_id = "20261217-204512-d5a34c73"
    options = {"dispatch": "codex", "handoff_run": f"{run_id}-a1"}
    assert hermes_agent._hermes_run_options({"hermes_options": options}) == options
    # continue_run wins; a bad id is dropped
    assert hermes_agent._hermes_run_options(
        {"hermes_options": {**options, "continue_run": run_id}}) == {"dispatch": "codex", "continue_run": run_id}
    assert hermes_agent._hermes_run_options(
        {"hermes_options": {"dispatch": "codex", "handoff_run": "x; rm -rf /"}}) == {"dispatch": "codex"}
    assert hermes_agent._hermes_run_options({"hermes_options": {"handoff_run": run_id}}) == {}
    payload = hermes_agent._build_run_payload(
        {"messages": [{"role": "user", "content": "接手这个视频任务，接着做完。"}], "hermes_options": options},
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert payload["input"] == f"/codex 接手 {run_id}-a1 接手这个视频任务，接着做完。"
    assert payload["dispatch"] == {"runner": "codex"}
    typed = hermes_agent._build_run_payload(
        {"messages": [{"role": "user", "content": "/agy 新任务"}], "hermes_options": options},
        {"chat_id": "chat-1"},
        "hermes-agent",
    )
    assert typed["input"] == "/agy 新任务" and typed["dispatch"] == {"runner": "agy"}


def test_a_run_that_took_over_is_recorded(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "message.delta", "delta": "已换 codex 接手"},
            {"event": "run.completed", "output": "已换 codex 接手",
             "dispatch": {"runner": "codex", "run_id": "20261218-010101-abcdef12", "fast": True,
                          "took_over": "20261217-204512-d5a34c73-a1"}},
        ]
    )
    final, _emitted, _ = _run(
        monkeypatch, hermes, "接手这个视频任务",
        {"hermes_options": {"dispatch": "codex", "handoff_run": "20261217-204512-d5a34c73"}},
    )
    run = final["hermes_run"]
    assert run["took_over"] == "20261217-204512-d5a34c73-a1" and run["runner_run_id"] == "20261218-010101-abcdef12"
    started = json.loads(json.dumps(hermes.posts[0][1]["json"]))
    assert started["input"] == "/codex 接手 20261217-204512-d5a34c73 接手这个视频任务"
    assert hermes_agent._runtime_from_event({"dispatch": {"took_over": "x" * 129}}) == {}
    # a handoff that did not go: nothing launched, the reply says why
    assert hermes_agent._runtime_from_event(
        {"dispatch": {"runner": "codex", "fast": True, "progress": True}}
    ) == {"dispatch": "codex", "fast_dispatch": True, "progress_check": True}


def test_parallel_calls_of_one_tool_close_by_their_call_id(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "tool.started", "tool": "terminal", "tool_call_id": "a", "preview": "sleep 9"},
            {"event": "tool.started", "tool": "terminal", "tool_call_id": "b", "preview": "false"},
            {"event": "tool.completed", "tool": "terminal", "tool_call_id": "b", "duration": 0.1,
             "error": True},
            {"event": "tool.completed", "tool": "terminal", "tool_call_id": "a", "duration": 9.0},
            {"event": "run.completed", "output": "好了"},
        ]
    )
    final, _emitted, _ = _run(monkeypatch, hermes)
    first, second = final["content"].split("</details>")[:2]
    assert "sleep 9" in first and "&quot;success&quot;" in first
    assert "false" in second and "&quot;error&quot;" in second


def test_a_finished_call_keeps_what_it_returned(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "tool.started", "tool": "terminal", "tool_call_id": "a", "preview": "ls /srv"},
            {"event": "tool.completed", "tool": "terminal", "tool_call_id": "a", "duration": 0.2,
             "preview": '{"output": "app\\nlogs", "exit_code": 0}'},
            {"event": "tool.started", "tool": "read_file", "tool_call_id": "b", "preview": "a.txt"},
            {"event": "tool.completed", "tool": "read_file", "tool_call_id": "b", "duration": 0.1},
            {"event": "run.completed", "output": "好了"},
        ]
    )
    final, _emitted, _ = _run(monkeypatch, hermes)
    first, second = final["content"].split("</details>")[:2]
    # The call's input stays its input; the result preview goes with the outcome.
    assert html.escape('{"input": "ls /srv"}') in first
    assert html.escape(
        json.dumps({"status": "success", "duration": 0.2,
                    "output": '{"output": "app\\nlogs", "exit_code": 0}'}, ensure_ascii=False)
    ) in first
    # hermes before 975738a413 sends no preview: the outcome is as it was.
    assert html.escape('{"status": "success", "duration": 0.1}') in second


def test_codex_commentary_is_the_live_status_and_not_the_reply(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "message.interim", "text": "先看一下\n配置文件。", "already_streamed": False},
            {"event": "tool.started", "tool": "read_file", "preview": "config.yaml"},
            {"event": "tool.completed", "tool": "read_file", "duration": 0.1},
            # Already on screen via message.delta: not repeated.
            {"event": "message.delta", "delta": "改好了"},
            {"event": "message.interim", "text": "改好了", "already_streamed": True},
            {"event": "message.interim", "text": "   "},
            {"event": "message.interim", "text": "长" * 300},
            {"event": "run.completed", "output": "改好了"},
        ]
    )
    final, emitted, _ = _run(monkeypatch, hermes)
    interim = [s for s in _statuses(emitted) if s["action"] == "hermes_interim"]
    assert [s["description"] for s in interim] == [
        "先看一下 配置文件。",
        "长" * (hermes_agent.INTERIM_STATUS_MAX_CHARS - 1) + "\u2026",
    ]
    assert all(s["done"] is False for s in interim)
    assert "配置文件。" not in final["content"]
    assert final["content"].endswith("改好了")


def test_a_model_fallback_is_said_while_the_run_goes(monkeypatch):
    hermes = _Hermes(
        events=[
            {"event": "run.model_fallback", "from_model": "gemini-chat", "to_model": "deepseek-chat",
             "to_provider": "custom"},
            {"event": "run.completed", "output": "答复"},
        ]
    )
    final, emitted, _ = _run(monkeypatch, hermes)
    assert "gemini-chat 不可用，已改用 deepseek-chat" in [
        status["description"] for status in _statuses(emitted)
    ]
    assert final["hermes_run"]["fallback_from"] == "gemini-chat"
    assert final["hermes_run"]["model"] == "deepseek-chat"


def test_streamed_text_is_coalesced_but_complete(monkeypatch):
    monkeypatch.setattr(hermes_agent, "HERMES_AGENT_STREAM_EMIT_INTERVAL", 60.0)
    deltas = [{"event": "message.delta", "delta": f"{index} "} for index in range(50)]
    hermes = _Hermes(events=[*deltas, {"event": "run.completed", "output": ""}])
    final, emitted, _ = _run(monkeypatch, hermes)
    content_updates = [
        event for event in emitted
        if event.get("type") == "chat:completion" and set(event["data"]) == {"content"}
    ]
    # The first delta goes out at once, the other 49 wait for the next interval,
    # which the end of the run closes: the final reply carries all of them.
    assert len(content_updates) == 1
    assert final["content"] == " ".join(str(index) for index in range(50))


def test_a_file_hermes_attaches_is_linked_in_the_live_reply(monkeypatch):
    stored = []

    def store(request, user, metadata, name, data, content_type):
        stored.append((name, data, content_type))
        return "/api/v1/files/f1/content"

    monkeypatch.setattr(hermes_agent, "_store_generated_file", store)
    hermes = _Hermes(
        events=[
            {"event": "message.delta", "delta": "报告在这里：MEDIA:/root/out/report.pdf"},
            {"event": "run.completed",
             "output": "报告在这里：[report.pdf](data:application/pdf;base64,JVBERi0=)"},
        ],
    )
    final, _, _ = _run(monkeypatch, hermes)
    assert stored == [("report.pdf", b"%PDF-", "application/pdf")]
    assert final["content"].endswith("报告在这里：[report.pdf](/api/v1/files/f1/content)")
    assert "MEDIA:" not in final["content"]


def test_known_run_failures_read_as_what_to_do():
    describe = hermes_agent._describe_run_failure
    timed_out = describe("Non-streaming API call timed out after 90s with no response (threshold: 90s)")
    assert timed_out.startswith("模型 90 秒没有响应") and "原始信息：Non-streaming" in timed_out
    assert describe("Codex stream produced no SSE events for 60s after first byte").startswith("模型 60 秒没有响应")
    assert describe("Context length exceeded (684,459 tokens). Cannot compress further.").startswith("对话太长")
    assert describe("HTTP 503: Service Unavailable").startswith("模型服务暂时不可用")
    assert describe("RateLimitError: 429 Too Many Requests").startswith("上游模型限流")
    # Anything else is shown as hermes wrote it.
    assert describe("tool crashed: boom") == "tool crashed: boom"
    assert describe(None) == "Hermes 任务失败"


def test_a_failed_run_is_explained(monkeypatch):
    hermes = _Hermes(events=[{"event": "run.failed", "error": "Non-streaming API call timed out after 90s"}])
    final, _, _ = _run(monkeypatch, hermes)
    assert final["error"]["content"].startswith("模型 90 秒没有响应")


def test_a_dispatched_message_hands_its_pictures_over_by_host_path(monkeypatch, tmp_path):
    # 2026-10-01: a /anyclaude message with a screenshot was multimodal, hermes' fast dispatch
    # skipped it and a model turn took 135 s to start the run. Runners read pictures from disk.
    monkeypatch.setenv("HERMES_AGENT_HOST_DATA_DIR", "/srv/halo-data")
    record = SimpleNamespace(
        path=f"{tmp_path}/uploads/i1_image.png", user_id="user-1", filename="image.png",
        meta={"name": "截图.png"},
    )
    import open_webui.models.files as files_module

    monkeypatch.setattr(files_module.Files, "get_file_by_id", lambda file_id: {"i1": record}.get(file_id))
    message = {
        "role": "user",
        "content": [
            {"type": "text", "text": "看看这个图里的编排界面"},
            {"type": "image_url", "image_url": {"url": "openwebui-file://i1"}},
        ],
    }
    user = SimpleNamespace(id="user-1", role="user")

    def build(options):
        return hermes_agent._build_run_payload(
            {"messages": [message], "hermes_options": options}, {"chat_id": "chat-1"}, "hermes-agent", user
        )

    payload = build({"dispatch": "anyclaude"})
    assert isinstance(payload["input"], str)
    assert payload["input"].startswith("/anyclaude 看看这个图里的编排界面\n\n[附件原文件] 消息里附带的图片在本机")
    assert "- 截图.png: /srv/halo-data/uploads/i1_image.png" in payload["input"]
    assert payload["dispatch"]["runner"] == "anyclaude"
    # Hermes itself (no dispatch) still sees the picture, and is told where the file is
    # (the video studio's reference pictures are material to cut, not only to look at).
    direct = build({})["input"]
    assert isinstance(direct, list)
    parts = direct[-1]["content"]
    assert [part["type"] for part in parts] == ["text", "image_url", "text"]
    assert parts[-1]["text"].startswith("[附件原图] 消息里的图片在本机的路径")
    assert "- 截图.png: /srv/halo-data/uploads/i1_image.png" in parts[-1]["text"]
    # A picture that is not a HaloWebUI file (a pasted data URL) keeps the multimodal input.
    message["content"][1]["image_url"]["url"] = "data:image/png;base64,AAAA"
    assert isinstance(build({"dispatch": "anyclaude"})["input"], list)


def test_a_video_hermes_inlines_plays_in_the_reply(monkeypatch):
    monkeypatch.setattr(
        hermes_agent, "_store_generated_file", lambda *a: "/api/v1/files/v1/content"
    )
    result = hermes_agent._store_data_url_files(
        None, None, {}, "[clip.mp4](data:video/mp4;base64,AAAA)"
    )
    assert '<div><video src="/api/v1/files/v1/content"' in result
    assert "[clip.mp4](/api/v1/files/v1/content)" in result


def test_a_tag_over_the_inline_cap_is_fetched_from_hermes(monkeypatch):
    stored = []

    def store(request, user, metadata, name, data, content_type):
        stored.append((name, data.read(), content_type))
        return "/api/v1/files/big/content"

    async def fetch(media_url, headers, path):
        assert media_url == "http://hermes:8642/v1/media"
        assert headers.get("Authorization") == "Bearer k"
        return io.BytesIO(b"movie"), "video/mp4", None

    monkeypatch.setattr(hermes_agent, "_store_generated_file", store)
    monkeypatch.setattr("open_webui.utils.hermes_media._fetch_from_hermes", fetch)
    result = asyncio.run(
        hermes_agent._store_media_tags(
            None, None, {}, "做好了 MEDIA:/root/out/长征.mp4", "http://hermes:8642/v1",
            {"Authorization": "Bearer k"},
        )
    )
    assert stored == [("长征.mp4", b"movie", "video/mp4")]
    assert '<video src="/api/v1/files/big/content"' in result and "MEDIA:" not in result
