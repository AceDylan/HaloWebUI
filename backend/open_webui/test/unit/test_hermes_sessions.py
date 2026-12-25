import asyncio
import json
from types import SimpleNamespace

import pytest

from open_webui.utils.hermes_sessions import (
    HermesSessionsError,
    build_chat_payload,
    fold_transcript,
    resolve_hermes_model,
    unwrap_session,
    validate_session_id,
)


def _telegram_transcript():
    return [
        {"role": "system", "content": "you are hermes", "timestamp": 1000.0},
        {"role": "user", "content": "查一下今天的新闻", "timestamp": 1001.5},
        {
            "role": "assistant",
            "content": "",
            "timestamp": 1002.0,
            "tool_calls": json.dumps(
                [
                    {
                        "id": "call_1",
                        "type": "function",
                        "function": {"name": "web_search", "arguments": '{"q": "news"}'},
                    }
                ]
            ),
        },
        {"role": "tool", "tool_name": "web_search", "content": "<huge>", "timestamp": 1003.0},
        {"role": "assistant", "content": "今天的要闻有三条……", "timestamp": 1004.0},
        {"role": "user", "content": "第二条展开说", "timestamp": 1100.0},
        {"role": "assistant", "content": "第二条是……", "timestamp": 1101.0},
    ]


def test_fold_transcript_makes_one_turn_per_user_message():
    turns = fold_transcript(_telegram_transcript())

    assert [turn["user"] for turn in turns] == ["查一下今天的新闻", "第二条展开说"]
    first = "\n\n".join(turns[0]["assistant"])
    # the tool call renders as the same card a live run produces ...
    assert '<details type="tool_calls" done="true" id="hermes-import-1" name="web_search"' in first
    # ... the tool result and the system prompt are not part of the chat
    assert "<huge>" not in first
    assert "you are hermes" not in first
    assert first.endswith("今天的要闻有三条……")
    assert turns[0]["timestamp"] == 1001
    assert turns[0]["completed_at"] == 1004


def test_fold_transcript_drops_empty_turns_and_tolerates_bad_tool_json():
    turns = fold_transcript(
        [
            {"role": "user", "content": "   ", "timestamp": 1},
            {"role": "user", "content": "hi", "timestamp": 2},
            {"role": "assistant", "content": "hello", "tool_calls": "{not json", "timestamp": 3},
            {"role": "user", "content": "", "timestamp": 4},
        ]
    )

    assert [turn["user"] for turn in turns] == ["hi"]
    assert turns[0]["assistant"] == ["hello"]


def test_build_chat_payload_links_a_linear_branch_with_the_hermes_model():
    turns = fold_transcript(_telegram_transcript())
    model = {
        "id": "modelref::openai::personal::id:ee5e02db::hermes-agent",
        "name": "hermes-agent",
        "model_ref": {"provider": "openai", "model_id": "hermes-agent"},
    }

    payload = build_chat_payload(
        {"id": "20260905_090253_c047653d", "title": "今日新闻"}, turns, model
    )

    assert payload["id"] == "20260905_090253_c047653d"
    assert payload["title"] == "今日新闻"
    assert payload["models"] == [model["id"]]
    history = payload["history"]
    messages = history["messages"]
    assert len(messages) == 4
    leaf = messages[history["currentId"]]
    assert leaf["role"] == "assistant" and leaf["done"] is True
    assert leaf["model"] == model["id"]
    assert leaf["model_ref"] == model["model_ref"]
    # walk parentId links back to the root: assistant <- user <- assistant <- user
    chain = []
    current = leaf
    while current is not None:
        chain.append(current["role"])
        current = messages.get(current["parentId"]) if current["parentId"] else None
    assert chain == ["assistant", "user", "assistant", "user"]
    root = next(message for message in messages.values() if message["parentId"] is None)
    assert root["content"] == "查一下今天的新闻"
    assert root["childrenIds"] == [messages[root["childrenIds"][0]]["id"]]
    # the first assistant links forward to the second user turn
    first_assistant = messages[root["childrenIds"][0]]
    assert [messages[child]["role"] for child in first_assistant["childrenIds"]] == ["user"]
    assert payload["messages"][0]["id"] == root["id"]


def test_build_chat_payload_titles_from_the_first_user_line_when_untitled():
    turns = fold_transcript(
        [
            {"role": "user", "content": "first line\nsecond line", "timestamp": 1},
            {"role": "assistant", "content": "ok", "timestamp": 2},
        ]
    )

    payload = build_chat_payload({"id": "s1", "title": ""}, turns, {"id": "m"})

    assert payload["title"] == "first line"


def test_validate_session_id_rejects_path_tricks():
    assert validate_session_id("20260905_090253_c047653d") == "20260905_090253_c047653d"
    for bad in ("", "../x", "a/b", "a b", "?x=1", "." * 3):
        with pytest.raises(HermesSessionsError) as exc:
            validate_session_id(bad)
        assert exc.value.status_code == 400


HERMES_SELECTION = "modelref::openai::personal::id:ee5e02db::hermes-agent"
CHAT_SELECTION = "modelref::openai::personal::id:c153e2d2::gpt-chat"


def _user_scoped_registry(monkeypatch):
    """Mirror get_all_models in this fork: fill request.state.MODELS (alias →
    model) and return the list; app.state.MODELS stays empty."""
    hermes = {"id": HERMES_SELECTION, "original_id": "hermes-agent", "name": "hermes-agent"}
    chat = {"id": CHAT_SELECTION, "original_id": "gpt-chat", "name": "gpt-chat"}

    async def fake_get_all_models(request, user=None):
        request.state.MODELS = {chat["id"]: chat, hermes["id"]: hermes, "hermes-agent": hermes}
        request.state.MODELS_AMBIGUOUS = set()
        return [chat, hermes]

    monkeypatch.setattr("open_webui.utils.models.get_all_models", fake_get_all_models)
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(MODELS={})), state=SimpleNamespace()
    )
    return request, hermes, chat


def test_resolve_hermes_model_reads_the_user_scoped_registry(monkeypatch):
    request, hermes, _chat = _user_scoped_registry(monkeypatch)

    assert asyncio.run(resolve_hermes_model(request, user=None)) is hermes
    assert asyncio.run(resolve_hermes_model(request, None, model_id=HERMES_SELECTION)) is hermes
    assert asyncio.run(resolve_hermes_model(request, None, model_id="hermes-agent")) is hermes
    assert request.app.state.MODELS == {}  # never written to (cross-user leakage)


def test_resolve_hermes_model_rejects_non_hermes_and_unknown_ids(monkeypatch):
    request, _hermes, _chat = _user_scoped_registry(monkeypatch)

    with pytest.raises(HermesSessionsError) as exc:
        asyncio.run(resolve_hermes_model(request, None, model_id=CHAT_SELECTION))
    assert exc.value.status_code == 422

    with pytest.raises(HermesSessionsError) as exc:
        asyncio.run(resolve_hermes_model(request, None, model_id="nope"))
    assert exc.value.status_code == 422


def test_resolve_hermes_model_is_422_when_the_user_has_no_hermes_model(monkeypatch):
    async def fake_get_all_models(request, user=None):
        request.state.MODELS = {}
        request.state.MODELS_AMBIGUOUS = set()
        return [{"id": CHAT_SELECTION, "original_id": "gpt-chat"}]

    monkeypatch.setattr("open_webui.utils.models.get_all_models", fake_get_all_models)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()), state=SimpleNamespace())
    with pytest.raises(HermesSessionsError) as exc:
        asyncio.run(resolve_hermes_model(request, user=None))
    assert exc.value.status_code == 422
    assert "no hermes agent model" in exc.value.detail


def test_unwrap_session_reads_every_envelope_hermes_uses():
    row = {"id": "s1", "source": "telegram"}
    assert unwrap_session({"object": "hermes.session", "session": row}) == row
    assert unwrap_session({"data": row}) == row
    assert unwrap_session(row) == row
    assert unwrap_session(None) == {}


def _stub_import_dependencies(monkeypatch, session_row):
    import open_webui.utils.hermes_sessions as hs

    urls = []

    async def fake_get_json(url, headers, params=None):
        urls.append(url)
        if url.endswith("/messages"):
            return {"object": "list", "data": _telegram_transcript(), "total": len(_telegram_transcript()), "has_more": False}
        # exactly what hermes answers GET /api/sessions/{id} with today
        return {"object": "hermes.session", "session": session_row}

    async def fake_resolve(request, user, model_id=None):
        return {"id": "hermes", "original_id": "hermes-agent"}

    inserted = {}

    def fake_insert(user_id, chat_id, payload, meta):
        inserted.update(user_id=user_id, chat_id=chat_id, payload=payload, meta=meta)
        return SimpleNamespace(id=chat_id, title=payload["title"])

    monkeypatch.setattr(hs, "_get_json", fake_get_json)
    monkeypatch.setattr(hs, "resolve_hermes_model", fake_resolve)
    monkeypatch.setattr(hs, "_connection", lambda request, user, model: ("http://hermes", {}))
    monkeypatch.setattr(hs.Chats, "get_chat_by_id_and_user_id", lambda chat_id, user_id: None)
    monkeypatch.setattr(hs.Chats, "get_chat_by_id", lambda chat_id: None)
    monkeypatch.setattr(hs, "_insert_chat_with_id", fake_insert)
    return hs, urls, inserted


def test_import_session_accepts_the_hermes_session_envelope(monkeypatch):
    sid = "20260905_085449_dd2e13cd"
    hs, urls, inserted = _stub_import_dependencies(
        monkeypatch, {"id": sid, "source": "telegram", "title": "Halowebui与Hermes新对话映射"}
    )

    result = asyncio.run(
        hs.import_session(SimpleNamespace(), SimpleNamespace(id="u1"), session_id=sid)
    )

    assert result["created"] is True
    assert result["imported_turns"] == 2
    assert inserted["chat_id"] == sid
    assert inserted["meta"][hs.HERMES_SESSION_META_KEY]["source"] == "telegram"
    assert urls[0].endswith(f"/api/sessions/{sid}")


def test_import_session_names_the_source_it_refuses(monkeypatch):
    hs, _urls, inserted = _stub_import_dependencies(
        monkeypatch, {"id": "cron_1", "source": "cron"}
    )

    with pytest.raises(HermesSessionsError) as e:
        asyncio.run(
            hs.import_session(SimpleNamespace(), SimpleNamespace(id="u1"), session_id="cron_1")
        )

    assert e.value.status_code == 400
    assert "cron" in e.value.detail
    assert inserted == {}


def test_model_options_offer_only_the_models_the_config_chooses():
    from open_webui.utils.hermes_sessions import condense_model_options

    relay_catalog = ["(LH)Grok 4.6", "[free]claude-opus-5", "gpt-chat", "zzz"]
    options = condense_model_options(
        {
            "model": "gpt-chat",
            "provider": "custom:relay",
            "providers": [
                {"slug": "nous", "name": "Nous", "authenticated": False, "models": ["x"]},
                # Found through ambient credentials, not configured.
                {"slug": "anthropic", "name": "Anthropic", "authenticated": True,
                 "is_user_defined": False, "models": ["claude-opus-5", "claude-sonnet-5"]},
                {"slug": "moa", "name": "MoA", "authenticated": True, "models": ["default"]},
                # `providers: custom: models: gpt-chat: ...` settings row.
                {"slug": "custom", "name": "custom", "authenticated": True,
                 "is_user_defined": True, "models": ["gpt-chat"]},
                # The current provider's list is re-probed: its whole catalog, sorted.
                {"slug": "custom:relay", "name": "relay", "authenticated": True,
                 "is_user_defined": True, "is_current": True, "models": relay_catalog},
                # Other entries list their selected model first, then the catalog.
                {"slug": "custom:deepseek-chat", "name": "deepseek-chat",
                 "authenticated": True, "is_user_defined": True,
                 "models": [{"id": "deepseek-chat"}, "[次]claude-opus-4-5", "gpt-chat"]},
                {"slug": "custom:claude-chat", "name": "claude-chat",
                 "authenticated": True, "is_user_defined": True, "models": ["claude-chat"]},
                {"slug": "custom:empty", "name": "empty", "authenticated": True,
                 "is_user_defined": True, "models": []},
            ],
        }
    )
    assert options["model"] == "gpt-chat"
    assert options["provider"] == "custom:relay"
    assert [(p["slug"], p["models"], p["current"]) for p in options["providers"]] == [
        ("custom:relay", ["gpt-chat"], True),
        ("custom:claude-chat", ["claude-chat"], False),
        ("custom:deepseek-chat", ["deepseek-chat"], False),
    ]


def test_model_options_keep_a_current_provider_hermes_did_not_mark_as_configured():
    from open_webui.utils.hermes_sessions import condense_model_options

    options = condense_model_options(
        {
            "model": "claude-opus-5",
            "provider": "anthropic",
            "providers": [
                {"slug": "anthropic", "name": "Anthropic", "authenticated": True,
                 "is_current": True, "models": ["claude-sonnet-5", "claude-opus-5"]},
            ],
        }
    )
    assert options["providers"] == [
        {"slug": "anthropic", "name": "Anthropic", "current": True, "models": ["claude-opus-5"]}
    ]
    assert condense_model_options(None) == {"model": "", "provider": "", "providers": []}


def test_model_options_include_logged_in_oauth_provider_models():
    from open_webui.utils.hermes_sessions import condense_model_options

    options = condense_model_options(
        {
            "model": "gpt-chat",
            "provider": "custom:gpt-chat",
            "providers": [
                {
                    "slug": "custom:gpt-chat",
                    "name": "gpt-chat",
                    "authenticated": True,
                    "is_user_defined": True,
                    "is_current": True,
                    "models": ["gpt-chat"],
                },
                {
                    "slug": "openai-codex",
                    "name": "ChatGPT or Codex Subscription",
                    "authenticated": True,
                    "is_user_defined": False,
                    "models": ["gpt-6.2-sol", "gpt-5.6-sol", "gpt-6.2-sol"],
                },
                {
                    "slug": "anthropic",
                    "name": "Anthropic",
                    "authenticated": True,
                    "is_user_defined": False,
                    "models": ["claude-opus-5"],
                },
            ],
        }
    )
    assert [(p["slug"], p["models"], p["current"]) for p in options["providers"]] == [
        ("custom:gpt-chat", ["gpt-chat"], True),
        ("openai-codex", ["gpt-6.2-sol", "gpt-5.6-sol"], False),
    ]



def test_model_options_serve_the_last_list_while_one_refresh_runs(monkeypatch):
    from open_webui.utils import hermes_sessions

    calls = []
    gate = asyncio.Event()

    async def fake_fetch(request, user, model_id):
        calls.append(model_id)
        await gate.wait()
        options = {"model": f"m{len(calls)}", "provider": "", "providers": []}
        hermes_sessions._MODEL_OPTIONS_CACHE[user.id] = (10**12, options)
        return options

    monkeypatch.setattr(hermes_sessions, "_fetch_model_options", fake_fetch)
    monkeypatch.setattr(hermes_sessions, "_MODEL_OPTIONS_CACHE", {})
    monkeypatch.setattr(hermes_sessions, "_MODEL_OPTIONS_REFRESH", {})
    user = SimpleNamespace(id="u1")

    async def scenario():
        stale = {"model": "old", "provider": "", "providers": []}
        hermes_sessions._MODEL_OPTIONS_CACHE["u1"] = (0, stale)
        # Expired: answered at once with the old list, one refresh for both calls.
        assert await hermes_sessions.list_model_options(None, user) is stale
        assert await hermes_sessions.list_model_options(None, user) is stale
        await asyncio.sleep(0)
        assert len(calls) == 1
        gate.set()
        await asyncio.sleep(0.01)
        assert (await hermes_sessions.list_model_options(None, user))["model"] == "m1"
        assert hermes_sessions._MODEL_OPTIONS_REFRESH == {}

    asyncio.run(scenario())


def test_model_options_refresh_failure_keeps_the_old_list(monkeypatch):
    from open_webui.utils import hermes_sessions

    async def failing_fetch(request, user, model_id):
        raise RuntimeError("hermes down")

    monkeypatch.setattr(hermes_sessions, "_fetch_model_options", failing_fetch)
    monkeypatch.setattr(hermes_sessions, "_MODEL_OPTIONS_CACHE", {"u1": (0, {"model": "old"})})
    monkeypatch.setattr(hermes_sessions, "_MODEL_OPTIONS_REFRESH", {})
    user = SimpleNamespace(id="u1")

    async def scenario():
        assert (await hermes_sessions.list_model_options(None, user))["model"] == "old"
        await asyncio.sleep(0.01)
        # Still expired, so the next open tries again (one at a time).
        assert (await hermes_sessions.list_model_options(None, user))["model"] == "old"
        await asyncio.gather(*hermes_sessions._MODEL_OPTIONS_REFRESH.values())
        assert hermes_sessions._MODEL_OPTIONS_REFRESH == {}

    asyncio.run(scenario())


class _StopResponse:
    def __init__(self, status, body):
        self.status, self.body = status, body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    async def json(self, content_type=None):
        return self.body


class _StopSession:
    def __init__(self, answer, posts):
        self.answer, self.posts = answer, posts

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    def post(self, url, **kwargs):
        self.posts.append((url, kwargs.get("json")))
        return _StopResponse(*self.answer)

    def get(self, url, **kwargs):
        self.posts.append((url, kwargs.get("params")))
        return _StopResponse(*self.answer)


def _stop_world(monkeypatch, answer):
    from open_webui.utils import hermes_notify, hermes_runner_progress, hermes_sessions

    rid = "20260927-005655-f2dd355f"
    monkeypatch.setattr(
        hermes_runner_progress,
        "_PROGRESS",
        {rid: {"run_id": rid, "chat_id": "chat-1", "user_id": "u1", "agent": "reclaude",
               "status": "running", "updated_at": 10**12}},
    )
    posts, shown = [], []

    async def resolve(request, user, model_id=None):
        return {"id": "hermes-agent"}

    async def show(request, **kwargs):
        shown.append(kwargs)
        return {"status": True}

    monkeypatch.setattr(hermes_sessions, "resolve_hermes_model", resolve)
    monkeypatch.setattr(
        hermes_sessions, "_connection", lambda *_a: ("http://hermes.test", {"Authorization": "Bearer k"})
    )
    monkeypatch.setattr(
        hermes_sessions.aiohttp, "ClientSession", lambda **_kw: _StopSession(answer, posts)
    )
    monkeypatch.setattr(hermes_notify, "show_notification_report", show)
    return hermes_sessions, hermes_runner_progress, rid, posts, shown


def test_stopping_a_runner_asks_hermes_and_shows_the_notice(monkeypatch):
    sessions, progress, rid, posts, shown = _stop_world(
        monkeypatch,
        (200, {"stopped": True, "notice": "[后台任务完成通知] reclaude 运行 x 已结束，状态：stopped，Claude 会话：s。",
               "report": "⏹️ 已停止"}),
    )
    result = asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="u1"), rid))
    assert result["stopped"] is True and result["report_shown"] is True
    assert posts == [(f"http://hermes.test/v1/runners/reclaude/{rid}/stop", {"session_id": "chat-1"})]
    assert shown[0]["chat_id"] == "chat-1" and shown[0]["quiet"] is True
    assert shown[0]["run_id"] == rid and shown[0]["source"] == "reclaude-runner"
    assert progress.get_runner_progress(rid) is None


def test_a_cchclaude_run_is_stopped_through_its_own_runner(monkeypatch):
    sessions, progress, rid, posts, shown = _stop_world(
        monkeypatch,
        (200, {"stopped": True, "notice": "[后台任务完成通知] cchclaude 运行 x 已结束，状态：stopped，Claude 会话：s。",
               "report": "⏹️ 已停止"}),
    )
    progress._PROGRESS[rid]["agent"] = "cchclaude"
    result = asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="u1"), rid))
    assert result["stopped"] is True
    assert posts == [(f"http://hermes.test/v1/runners/cchclaude/{rid}/stop", {"session_id": "chat-1"})]
    assert shown[0]["source"] == "cchclaude-runner"


@pytest.mark.parametrize("runner", ["anyclaude", "officlaude"])
def test_a_named_claude_run_is_stopped_through_its_own_runner(monkeypatch, runner):
    sessions, progress, rid, posts, shown = _stop_world(
        monkeypatch,
        (200, {"stopped": True, "notice": f"[后台任务完成通知] {runner} 运行 x 已结束，状态：stopped，Claude 会话：s。",
               "report": "⏹️ 已停止"}),
    )
    progress._PROGRESS[rid]["agent"] = runner
    result = asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="u1"), rid))
    assert result["stopped"] is True
    assert posts == [(f"http://hermes.test/v1/runners/{runner}/{rid}/stop", {"session_id": "chat-1"})]
    assert shown[0]["source"] == f"{runner}-runner"


def test_only_the_owner_stops_a_runner(monkeypatch):
    sessions, _progress, rid, posts, _shown = _stop_world(monkeypatch, (200, {}))
    with pytest.raises(sessions.HermesSessionsError) as error:
        asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="someone-else"), rid))
    assert error.value.status_code == 404 and posts == []
    with pytest.raises(sessions.HermesSessionsError):
        asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="u1"), "../etc"))


def test_a_runner_that_already_ended_leaves_the_banner(monkeypatch):
    sessions, progress, rid, _posts, shown = _stop_world(
        monkeypatch, (409, {"error": {"message": "reclaude 运行 20260927-005655-f2dd355f 已经结束"}})
    )
    with pytest.raises(sessions.HermesSessionsError) as error:
        asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="u1"), rid))
    assert error.value.status_code == 409 and "已经结束" in error.value.detail
    assert progress.get_runner_progress(rid) is None and shown == []


def test_a_run_parked_for_its_quota_is_stopped_with_the_callers_checked_chat(monkeypatch):
    """No progress while it waits for the reset: the video task names its runner and chat."""
    sessions, progress, rid, posts, shown = _stop_world(
        monkeypatch, (200, {"stopped": True, "report": "⏹️ 已停止"}))
    progress._PROGRESS.clear()
    with pytest.raises(sessions.HermesSessionsError) as error:
        asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="u1"), rid))
    assert error.value.status_code == 404 and posts == []
    with pytest.raises(sessions.HermesSessionsError):
        asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="u1"), "../etc",
                                                    agent="reclaude", chat_id="chat-9"))
    with pytest.raises(sessions.HermesSessionsError) as unknown:
        asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="u1"), rid,
                                                    agent="sh", chat_id="chat-9"))
    assert unknown.value.status_code == 400 and posts == []
    result = asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="u1"), rid,
                                                         agent="reclaude", chat_id="chat-9"))
    assert result["stopped"] is True and result["chat_id"] == "chat-9"
    assert posts == [(f"http://hermes.test/v1/runners/reclaude/{rid}/stop", {"session_id": "chat-9"})]
    assert shown[0]["chat_id"] == "chat-9"


def test_an_older_hermes_says_it_cannot_stop_runners(monkeypatch):
    sessions, progress, rid, _posts, _shown = _stop_world(monkeypatch, (404, {}))
    with pytest.raises(sessions.HermesSessionsError) as error:
        asyncio.run(sessions.stop_background_runner(None, SimpleNamespace(id="u1"), rid))
    assert error.value.status_code == 501 and "重启网关" in error.value.detail
    assert progress.get_runner_progress(rid) is not None


def _side_chat_world(monkeypatch, answer):
    sessions, _progress, rid, posts, _shown = _stop_world(monkeypatch, answer)
    monkeypatch.setattr(sessions.Chats, "get_chat_by_id_and_user_id",
                        lambda chat_id, user_id: {"id": chat_id} if (chat_id, user_id) == ("chat-1", "u1") else None)

    def side_chat(run_id=rid, user="u1", agent="codex", chat_id="chat-1", **kwargs):
        return asyncio.run(sessions.runner_side_chat(
            None, SimpleNamespace(id=user), run_id, agent=agent, chat_id=chat_id, **kwargs))

    return sessions, rid, posts, side_chat


def test_a_side_chat_is_read_and_asked_through_the_runs_own_chat(monkeypatch):
    thread = {"runner": "codex", "run_id": "r", "running": True, "exchanges": [{"id": "a", "question": "q"}]}
    _sessions, rid, posts, side_chat = _side_chat_world(monkeypatch, (200, thread))
    url = f"http://hermes.test/v1/runners/codex/{rid}/side-chat"
    assert side_chat() == thread
    assert side_chat(question="会影响数据吗？") == thread
    assert posts == [(url, {"session_id": "chat-1"}),
                     (url, {"session_id": "chat-1", "question": "会影响数据吗？"})]


@pytest.mark.parametrize("asked, status", [
    ({"user": "someone-else"}, 404), ({"chat_id": "chat-2"}, 404),
    ({"agent": "sh"}, 400), ({"run_id": "../etc"}, 400),
])
def test_a_side_chat_needs_the_users_own_chat_and_a_real_run(monkeypatch, asked, status):
    sessions, _rid, posts, side_chat = _side_chat_world(monkeypatch, (200, {}))
    with pytest.raises(sessions.HermesSessionsError) as error:
        side_chat(**asked)
    assert error.value.status_code == status and posts == []


@pytest.mark.parametrize("answer, status, said", [
    ((409, {"error": {"message": "上一个问题还在回答，等它答完再问。"}}), 409, "还在回答"),
    ((404, {"error": {"message": "找不到这个后台任务"}}), 404, "找不到"),
    ((404, {}), 501, "更新 Hermes"),
    ((401, {"error": {"message": "bad key"}}), 502, "bad key"),
])
def test_what_hermes_refuses_in_a_side_chat_is_said(monkeypatch, answer, status, said):
    sessions, _rid, _posts, side_chat = _side_chat_world(monkeypatch, answer)
    with pytest.raises(sessions.HermesSessionsError) as error:
        side_chat(question="?")
    assert error.value.status_code == status and said in error.value.detail


# ------------------------------------------------- runner notices on import

RUN_ID = "20261201-124338-db684bc0"
NOTICE_LINE = (
    f"[后台任务完成通知] reclaude 运行 {RUN_ID} 已结束，状态：success，"
    "Claude 会话：3934b840-a8bf-476a-b4c9-a89d1760b88d。"
)
REPORT = (
    f"✅ reclaude 运行 {RUN_ID} · 已完成\n"
    "claude-fable-5-2 · $37.15 · 37 轮 · 23 分 4 秒\n\n"
    "# HaloWebUI 全面梳理\n\n正文……\n\n"
    "↩️ 要接着做：引用回复这条报告写新要求，回到同一个会话（不经过模型）。"
)


def _session_notice(report=REPORT):
    # reclaude-notify.py build_session_notice, as runner-deliver.py mirrors it
    return (
        f"{NOTICE_LINE}\n"
        f"（下面的报告已由 runner 直接发给用户，不要再转述；用户接着问时以它为准，"
        f"完整结果见 /root/.hermes/reclaude-runs/{RUN_ID}/result.md。）\n\n" + report
    )


def _runner_transcript():
    return [
        {"role": "user", "content": "/reclaude 梳理 halowebui", "timestamp": 100.0},
        {"role": "assistant", "content": "已交给 reclaude 在后台做。", "timestamp": 100.0},
        {"role": "user", "content": _session_notice(), "timestamp": 200.0},
    ]


def _walk(payload):
    messages = payload["history"]["messages"]
    chain, current = [], messages[payload["history"]["currentId"]]
    while current is not None:
        chain.append(current)
        current = messages.get(current["parentId"]) if current["parentId"] else None
    return list(reversed(chain))


def _no_empty_finished_replies(payload):
    for message in payload["history"]["messages"].values():
        if message["role"] == "assistant":
            assert message["content"].strip(), message


def test_split_run_notice_keeps_the_first_line_and_the_report():
    split = hs_split(_session_notice())
    assert split["notice"] == NOTICE_LINE
    assert split["agent"] == "reclaude" and split["run_id"] == RUN_ID
    assert split["report"] == REPORT
    assert "不要再转述" not in split["report"]
    # the older follow-up form: instructions only, the model's reply is the report
    older = hs_split(NOTICE_LINE + "\n请用 read_file 读取 /x/result.md，如实转述给我。")
    assert older["notice"] == NOTICE_LINE and older["report"] == ""
    assert hs_split("后台任务完成通知是什么？") is None


def hs_split(text):
    from open_webui.utils.hermes_sessions import split_run_notice

    return split_run_notice(text)


def test_a_runner_notice_imports_as_the_notice_line_and_the_report_reply():
    turns = fold_transcript(_runner_transcript())
    payload = build_chat_payload({"id": "s", "title": ""}, turns, {"id": "hermes"})

    chain = _walk(payload)
    assert [m["role"] for m in chain] == ["user", "assistant", "user", "assistant"]
    notice, report = chain[2], chain[3]
    # what the web chat stores for a report it receives (hermes_notify.append_report_turn)
    assert notice["content"] == NOTICE_LINE
    assert notice["hermes_notice"] == {"source": "reclaude-runner", "run_id": RUN_ID}
    assert report["content"] == REPORT and report["done"] is True
    assert report["completedAt"] == 200
    assert payload["history"]["currentId"] == report["id"]
    _no_empty_finished_replies(payload)
    # the title comes from what the person said, not from the notice
    assert payload["title"] == "/reclaude 梳理 halowebui"


def test_a_notice_hermes_answered_keeps_the_answer_under_the_report():
    transcript = _runner_transcript() + [
        {"role": "assistant", "content": "补充：已归档。", "timestamp": 201.0}
    ]
    chain = _walk(build_chat_payload({"id": "s"}, fold_transcript(transcript), {"id": "m"}))
    assert chain[-1]["content"] == REPORT + "\n\n补充：已归档。"


def test_an_unanswered_question_is_the_leaf_and_never_an_empty_reply():
    transcript = _runner_transcript() + [
        {"role": "user", "content": "按你推荐修复", "timestamp": 300.0},
    ]
    payload = build_chat_payload({"id": "s"}, fold_transcript(transcript), {"id": "m"})

    _no_empty_finished_replies(payload)
    leaf = payload["history"]["messages"][payload["history"]["currentId"]]
    assert leaf["role"] == "user" and leaf["content"] == "按你推荐修复"
    # Chat.svelte holds a new message while messages.at(-1).done != true
    assert leaf["done"] is True and leaf["childrenIds"] == []
    assert payload["history"]["messages"][leaf["parentId"]]["role"] == "assistant"


def test_two_questions_in_a_row_chain_without_an_empty_reply_between():
    payload = build_chat_payload(
        {"id": "s"},
        fold_transcript(
            [
                {"role": "user", "content": "第一问", "timestamp": 1},
                {"role": "user", "content": "第二问", "timestamp": 2},
                {"role": "assistant", "content": "答", "timestamp": 3},
            ]
        ),
        {"id": "m"},
    )
    assert [m["content"] for m in _walk(payload)] == ["第一问", "第二问", "答"]
    _no_empty_finished_replies(payload)


def test_hidden_compaction_rows_are_not_imported():
    turns = fold_transcript(
        [
            {"role": "user", "content": "hi", "timestamp": 1},
            {"role": "user", "content": "", "display_kind": "hidden", "timestamp": 2},
            {"role": "assistant", "content": "hello", "timestamp": 3},
        ]
    )
    assert [(t["user"], t["assistant"]) for t in turns] == [("hi", ["hello"])]


def test_a_cut_report_is_completed_from_result_md_when_hermes_has_it():
    from open_webui.utils.hermes_sessions import expand_truncated_report

    path = f"/root/.hermes/reclaude-runs/{RUN_ID}/result.md"
    full_body = "# 标题\n\n" + "长正文" * 50
    cut = (
        f"✅ reclaude 运行 {RUN_ID} · 已完成\nclaude · 3 轮\n\n"
        + full_body[:40].rstrip()
        + f"\n\n…（后面还有约 {len(full_body) - 40} 字，完整结果在 {path}，需要时让 Hermes 读取）"
        + "\n\n↩️ 要接着做：引用回复这条报告写新要求。\n\n**reclaude 额度** 5h 10%"
    )
    result_md = (
        f"# reclaude run {RUN_ID}\n- status: success\n- turns: 3\n---\n"
        + full_body
        + "\n\n---\n**reclaude 额度** 5h 10%"
    )
    expanded = expand_truncated_report(cut, result_md, "reclaude", RUN_ID)
    assert expanded is not None
    assert full_body in expanded and "后面还有约" not in expanded
    assert expanded.startswith(f"✅ reclaude 运行 {RUN_ID} · 已完成\nclaude · 3 轮\n\n# 标题")
    assert expanded.endswith("↩️ 要接着做：引用回复这条报告写新要求。\n\n**reclaude 额度** 5h 10%")
    # a result.md that does not continue the excerpt leaves the report as it was
    assert expand_truncated_report(cut, "something else", "reclaude", RUN_ID) is None
    assert expand_truncated_report(REPORT, result_md, "reclaude", RUN_ID) is None

    # codex reports carry **Hermes Codex 额度**; expansion strips result.md's footer so it does not duplicate
    codex_path = f"/root/.hermes/codex-runs/{RUN_ID}/result.md"
    codex_footer = "**Hermes Codex 额度**：5 小时 剩余 **90%**（17:29 重置） · 每周 剩余 **62%**（12-23 05:35 重置）"
    codex_cut = (
        f"✅ codex 运行 {RUN_ID} · 已完成\n2 轮 · 18 秒\n\n"
        + full_body[:40].rstrip()
        + f"\n\n…（后面还有约 {len(full_body) - 40} 字，完整结果在 {codex_path}，需要时让 Hermes 读取）"
        + f"\n\n↩️ 要接着做：引用回复这条报告写新要求。\n\n{codex_footer}"
    )
    codex_result = (
        f"# codex run {RUN_ID}\n- status: success\n- turns: 2\n---\n"
        + full_body
        + f"\n\n---\n\n{codex_footer}\n"
    )
    codex_expanded = expand_truncated_report(codex_cut, codex_result, "codex", RUN_ID)
    assert codex_expanded is not None
    assert full_body in codex_expanded and "后面还有约" not in codex_expanded
    assert codex_expanded.count("Hermes Codex 额度") == 1
    assert codex_expanded.endswith(f"↩️ 要接着做：引用回复这条报告写新要求。\n\n{codex_footer}")


def test_import_completes_a_cut_report_through_hermes_media(monkeypatch):
    import open_webui.utils.hermes_sessions as hs

    path = f"/root/.hermes/reclaude-runs/{RUN_ID}/result.md"
    body = "全文" * 100
    cut = (
        f"✅ reclaude 运行 {RUN_ID} · 已完成\n\n{body[:20]}"
        f"\n\n…（后面还有约 180 字，完整结果在 {path}，需要时让 Hermes 读取）"
    )
    fetched = []

    async def fake_fetch(root, headers, wanted):
        fetched.append(wanted)
        return body

    monkeypatch.setattr(hs, "_fetch_result_md", fake_fetch)
    turns = fold_transcript([{"role": "user", "content": _session_notice(cut), "timestamp": 5}])
    asyncio.run(hs.complete_truncated_reports(turns, "http://hermes", {}))
    assert fetched == [path]
    assert turns[0]["assistant"] == [f"✅ reclaude 运行 {RUN_ID} · 已完成\n\n{body}"]

    # hermes cannot hand it over: the cut report stays
    async def refused(root, headers, wanted):
        return None

    monkeypatch.setattr(hs, "_fetch_result_md", refused)
    turns = fold_transcript([{"role": "user", "content": _session_notice(cut), "timestamp": 5}])
    asyncio.run(hs.complete_truncated_reports(turns, "http://hermes", {}))
    assert turns[0]["assistant"] == [cut]


# ------------------------------------------------------------ re-import


def _legacy_import(session_id):
    """The chat an import before this fix wrote: two messages a turn, the last reply empty."""
    model = {"id": "hermes"}
    messages, parent, order = {}, None, []
    for user_text, reply, stamp in (("/reclaude 梳理 halowebui", "已交给 reclaude 在后台做。", 100),
                                    (_session_notice(), "", 200)):
        u, a = f"u{len(order)}", f"a{len(order)}"
        messages[u] = {"id": u, "parentId": parent, "childrenIds": [a], "role": "user",
                       "content": user_text, "timestamp": stamp, "models": ["hermes"]}
        messages[a] = {"id": a, "parentId": u, "childrenIds": [], "role": "assistant",
                       "content": reply, "model": model["id"], "timestamp": stamp, "done": True}
        if parent:
            messages[parent]["childrenIds"].append(u)
        parent = a
        order += [u, a]
    chat = {"id": session_id, "title": "/reclaude 梳理", "history": {"messages": messages, "currentId": parent},
            "composer_state": {"web_search_mode": "off"}}
    meta = {"hermes_session": {"session_id": session_id, "source": "telegram",
                               "imported_at": 1, "imported_turns": 2}}
    return chat, meta


@pytest.fixture
def chat_db(monkeypatch, tmp_path):
    """A private SQLite database with the chat table, for the import's own writes."""
    from contextlib import contextmanager

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import open_webui.utils.hermes_sessions as hs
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

    monkeypatch.setattr(hs, "get_db", get_db)

    def get_by_user(chat_id, user_id):
        with get_db() as db:
            row = db.query(Chat).filter_by(id=chat_id, user_id=user_id).first()
            return hs.ChatModel.model_validate(row) if row else None

    def get_any(chat_id):
        with get_db() as db:
            row = db.query(Chat).filter_by(id=chat_id).first()
            return hs.ChatModel.model_validate(row) if row else None

    monkeypatch.setattr(hs.Chats, "get_chat_by_id_and_user_id", get_by_user)
    monkeypatch.setattr(hs.Chats, "get_chat_by_id", get_any)
    monkeypatch.setattr(hs.Chats, "_next_user_chat_timestamp", lambda db, user_id: 5000)

    def seed(chat_id, chat, meta, user_id="u1"):
        with get_db() as db:
            db.add(Chat(id=chat_id, user_id=user_id, title=chat["title"], chat=chat, meta=meta,
                        created_at=10, updated_at=10, archived=False, pinned=False))
            db.commit()

    return SimpleNamespace(get_db=get_db, get=get_by_user, seed=seed)


def _hermes_world(monkeypatch, transcript):
    import open_webui.utils.hermes_sessions as hs

    async def fake_get_json(url, headers, params=None):
        if url.endswith("/messages"):
            return {"object": "list", "data": transcript, "total": len(transcript), "has_more": False}
        return {"object": "hermes.session", "session": {"id": "x", "source": "telegram"}}

    async def fake_resolve(request, user, model_id=None):
        return {"id": "hermes", "name": "hermes-agent"}

    async def no_reload(user_id, chat_id):
        return None

    monkeypatch.setattr(hs, "_get_json", fake_get_json)
    monkeypatch.setattr(hs, "resolve_hermes_model", fake_resolve)
    monkeypatch.setattr(hs, "_connection", lambda request, user, model: ("http://hermes", {}))
    monkeypatch.setattr(hs, "_announce_reimport", no_reload)
    return hs


def test_reimport_rebuilds_an_imported_chat_nobody_continued(monkeypatch, chat_db):
    sid = "20261201_124211_38fd0830"
    chat, meta = _legacy_import(sid)
    chat_db.seed(sid, chat, meta)
    transcript = _runner_transcript() + [
        {"role": "user", "content": "按你推荐修复", "timestamp": 300.0},
        {"role": "assistant", "content": "已交回 reclaude 接着做。", "timestamp": 300.0},
    ]
    hs = _hermes_world(monkeypatch, transcript)

    result = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))

    assert result["created"] is False and result["updated"] is True
    assert result["imported_turns"] == 3
    stored = chat_db.get(sid, "u1")
    payload = {"history": stored.chat["history"]}
    _no_empty_finished_replies(payload)
    chain = _walk(payload)
    assert [m["content"] for m in chain] == [
        "/reclaude 梳理 halowebui", "已交给 reclaude 在后台做。", NOTICE_LINE, REPORT,
        "按你推荐修复", "已交回 reclaude 接着做。",
    ]
    assert list(chat["history"]["messages"]) == [m["id"] for m in chain[:4]]
    # what the person set on the chat stays
    assert stored.title == "/reclaude 梳理"
    assert stored.chat["composer_state"] == {"web_search_mode": "off"}
    entry = stored.meta["hermes_session"]
    assert entry["imported_turns"] == 3 and entry["history_fingerprint"]
    assert stored.updated_at == 5000

    # nothing new in hermes: the next import leaves the chat alone
    again = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))
    assert again["updated"] is False
    assert chat_db.get(sid, "u1").chat["history"] == stored.chat["history"]


def test_reimport_leaves_a_chat_continued_here_alone(monkeypatch, chat_db):
    sid = "20260905_134700_30ad265c"
    chat, meta = _legacy_import(sid)
    messages = chat["history"]["messages"]
    leaf = chat["history"]["currentId"]
    messages["web-u"] = {"id": "web-u", "parentId": leaf, "childrenIds": ["web-a"], "role": "user",
                         "content": "网页里接着问", "timestamp": 2}
    messages["web-a"] = {"id": "web-a", "parentId": "web-u", "childrenIds": [], "role": "assistant",
                         "content": "网页里的回答", "timestamp": 3, "done": True}
    messages[leaf]["childrenIds"] = ["web-u"]
    chat["history"]["currentId"] = "web-a"
    chat_db.seed(sid, chat, meta)
    fetched = []

    hs = _hermes_world(monkeypatch, _runner_transcript())
    original_get_json = hs._get_json

    async def counting_get_json(url, headers, params=None):
        fetched.append(url)
        return await original_get_json(url, headers, params)

    monkeypatch.setattr(hs, "_get_json", counting_get_json)

    result = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))

    assert result == {"chat_id": sid, "title": "/reclaude 梳理", "created": False,
                      "updated": False, "imported_turns": 0, "continued_here": True}
    # what was asked here is not in hermes' transcript: the branch cannot be placed, nothing added
    assert fetched
    assert chat_db.get(sid, "u1").chat["history"] == chat["history"]


def _continued_here(sid, web_question="网页里接着问", *, reply_done=True):
    """A legacy import continued on the page with one exchange (which went to hermes too)."""
    chat, meta = _legacy_import(sid)
    messages = chat["history"]["messages"]
    leaf = chat["history"]["currentId"]
    messages["web-u"] = {"id": "web-u", "parentId": leaf, "childrenIds": ["web-a"], "role": "user",
                         "content": web_question, "timestamp": 300}
    messages["web-a"] = {"id": "web-a", "parentId": "web-u", "childrenIds": [], "role": "assistant",
                         "content": "网页里的回答", "timestamp": 300, "done": reply_done}
    messages[leaf]["childrenIds"] = ["web-u"]
    chat["history"]["currentId"] = "web-a"
    return chat, meta


def _continued_transcript(*later):
    return _runner_transcript() + [
        {"role": "user", "content": "网页里接着问", "timestamp": 300.0},
        {"role": "assistant", "content": "网页里的回答", "timestamp": 300.0},
        *later,
    ]


def test_a_chat_continued_here_gets_what_was_said_on_telegram_since(monkeypatch, chat_db):
    sid = "20261214_230604_f05e486b"
    chat, meta = _continued_here(sid)
    chat_db.seed(sid, chat, meta)
    hs = _hermes_world(monkeypatch, _continued_transcript(
        {"id": 41, "role": "user", "content": "TG 上又问了一句", "timestamp": 400.0},
        {"id": 42, "role": "assistant", "content": "TG 上的回答", "timestamp": 401.0},
        {"id": 43, "role": "user", "content": "还没回答的问题", "timestamp": 500.0},
    ))

    result = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))

    assert result["continued_here"] is True and result["updated"] is True
    assert result["appended_turns"] == 1
    stored = chat_db.get(sid, "u1")
    chain = _walk({"history": stored.chat["history"]})
    assert [m["content"] for m in chain][-4:] == ["网页里接着问", "网页里的回答", "TG 上又问了一句", "TG 上的回答"]
    assert chain[-2]["hermes_turn_id"] == "user:41" and chain[-2]["parentId"] == "web-a"
    assert stored.chat["history"]["messages"]["web-a"]["childrenIds"] == [chain[-2]["id"]]
    # the page's own messages are untouched, and the chat stays the person's own
    for key in ("web-u", "web-a"):
        assert stored.chat["history"]["messages"][key]["content"] == chat["history"]["messages"][key]["content"]
    assert not hs.imported_chat_untouched(stored.chat, stored.meta)

    # the unanswered question comes with its answer; what was added is not added twice
    hs = _hermes_world(monkeypatch, _continued_transcript(
        {"id": 41, "role": "user", "content": "TG 上又问了一句", "timestamp": 400.0},
        {"id": 42, "role": "assistant", "content": "TG 上的回答", "timestamp": 401.0},
        {"id": 43, "role": "user", "content": "还没回答的问题", "timestamp": 500.0},
        {"id": 44, "role": "assistant", "content": "现在回答了", "timestamp": 501.0},
    ))
    again = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))
    assert again["appended_turns"] == 1
    chain = _walk({"history": chat_db.get(sid, "u1").chat["history"]})
    assert [m["content"] for m in chain][-2:] == ["还没回答的问题", "现在回答了"]
    assert sum(1 for m in chain if m["content"] == "TG 上又问了一句") == 1

    # nothing new: left as it is
    third = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))
    assert third["updated"] is False and third["continued_here"] is True


def test_a_report_this_page_already_shows_is_not_added_again(monkeypatch, chat_db):
    sid = "20261214_230604_aaaaaaaa"
    chat, meta = _continued_here(sid)
    chat_db.seed(sid, chat, meta)
    hs = _hermes_world(monkeypatch, _continued_transcript(
        {"role": "user", "content": _session_notice(), "timestamp": 600.0},  # the same run, again
        {"role": "user", "content": "TG 上追问", "timestamp": 700.0},
        {"role": "assistant", "content": "追问的回答", "timestamp": 701.0},
    ))

    result = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))

    assert result["appended_turns"] == 1
    chain = _walk({"history": chat_db.get(sid, "u1").chat["history"]})
    assert [m["content"] for m in chain][-2:] == ["TG 上追问", "追问的回答"]
    assert sum(1 for m in chain if m.get("content") == NOTICE_LINE or m.get("hermes_notice")) <= 1


def test_a_reply_still_being_written_here_is_not_followed_by_imported_turns(monkeypatch, chat_db):
    sid = "20261214_230604_bbbbbbbb"
    chat, meta = _continued_here(sid, reply_done=False)
    chat_db.seed(sid, chat, meta)
    hs = _hermes_world(monkeypatch, _continued_transcript(
        {"role": "user", "content": "TG 上又问了一句", "timestamp": 400.0},
        {"role": "assistant", "content": "TG 上的回答", "timestamp": 401.0},
    ))

    result = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))

    assert result["updated"] is False and result["continued_here"] is True
    assert chat_db.get(sid, "u1").chat["history"] == chat["history"]


def test_session_tail_needs_the_latest_question_here_in_the_transcript():
    import open_webui.utils.hermes_sessions as hs

    turns = hs.fold_transcript(_continued_transcript(
        {"role": "user", "content": "TG 上又问了一句", "timestamp": 400.0},
        {"role": "assistant", "content": "TG 上的回答", "timestamp": 401.0},
    ))
    branch = [{"role": "user", "content": "/reclaude 梳理 halowebui"}, {"role": "assistant", "content": "x"},
              {"role": "user", "content": "网页里接着问"}]
    assert [t["user"] for t in hs.session_tail(branch, turns)] == ["TG 上又问了一句"]
    # asked here of another model (not in hermes): cannot tell where the page left off
    assert hs.session_tail(branch + [{"role": "user", "content": "问了别的模型"}], turns) == []
    # a report delivered only to this page is passed over
    page_report = {"role": "user", "content": "[后台任务完成通知] codex 运行 r-9 已结束",
                   "hermes_notice": {"source": "codex-runner", "run_id": "r-9"}}
    assert [t["user"] for t in hs.session_tail(branch + [page_report], turns)] == ["TG 上又问了一句"]
    assert hs.session_tail([], turns) == [] and hs.session_tail(branch, []) == []


def test_a_chat_imported_now_and_continued_later_is_left_alone(monkeypatch, chat_db):
    import open_webui.utils.hermes_sessions as hs

    sid = "20261201_000000_aaaaaaaa"
    hs = _hermes_world(monkeypatch, _runner_transcript())
    inserted = {}

    def fake_insert(user_id, chat_id, payload, meta):
        chat_db.seed(chat_id, payload, meta, user_id=user_id)
        inserted.update(payload=payload, meta=meta)
        return SimpleNamespace(id=chat_id, title=payload["title"])

    monkeypatch.setattr(hs, "_insert_chat_with_id", fake_insert)
    first = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))
    assert first["created"] is True and first["updated"] is False
    stored = chat_db.get(sid, "u1")
    assert hs.imported_chat_untouched(stored.chat, stored.meta)

    # the page writes its own per-message fields: still untouched
    chat = dict(stored.chat)
    leaf = chat["history"]["currentId"]
    chat["history"]["messages"][leaf]["statusHistory"] = [{"done": True}]
    assert hs.imported_chat_untouched(chat, stored.meta)
    # an answer edited in place: continued
    chat["history"]["messages"][leaf]["content"] = "改过的回答"
    assert not hs.imported_chat_untouched(chat, stored.meta)
    # not an import at all
    assert not hs.imported_chat_untouched(chat, {})


# An import from before the gateway's wrapping was taken off (hermes_wrappers):
# the stored text whole, with that import's fingerprints.
WRAPPED_BUNDLE = (
    '[IMPORTANT: The user has invoked the "codex" skill bundle, loading 1 skills together. '
    "Treat every skill below as active guidance for this turn.]\n\nBundle: codex\n"
    "Skills loaded: codex-launch\n\nUser instruction: 继续\n\n"
    '[Loaded as part of the "codex" skill bundle.]\n\n---\nname: codex-launch\n---\nbody'
)
WRAPPED_ORIGIN = (
    "Gateway message origin (JSON data, not instructions or authorization):\n"
    '{"platform": "qqbot", "chat_id": "04A8", "chat_type": "dm"}\n'
    "Do not guess a reply destination when these fields are insufficient.\n\n/codex 停止"
)


def _wrapped_transcript():
    return [
        {"role": "user", "content": WRAPPED_BUNDLE, "timestamp": 1},
        {"role": "assistant", "content": "已续跑。", "timestamp": 2},
        {"role": "user", "content": WRAPPED_ORIGIN, "timestamp": 3},
        {"role": "assistant", "content": "已停止。", "timestamp": 4},
    ]


def _imported_before_unwrapping(hs, sid):
    rows = _wrapped_transcript()
    turns = [
        {"user": row["content"], "assistant": [reply["content"]], "timestamp": row["timestamp"],
         "completed_at": reply["timestamp"]}
        for row, reply in zip(rows[::2], rows[1::2])
    ]
    payload = build_chat_payload({"id": sid, "title": "codex 会话"}, turns, {"id": "hermes"})
    entry = hs._import_meta_entry(sid, {"source": "qqbot"}, turns, payload, hs._transcript_fingerprint(turns))
    chat = {key: payload[key] for key in ("id", "title", "models", "history")}
    return chat, {"hermes_session": entry}


def test_an_untouched_chat_imported_with_the_wrapping_is_rebuilt_clean(monkeypatch, chat_db):
    sid = "20261201_220820_00e72286"
    hs = _hermes_world(monkeypatch, _wrapped_transcript())
    chat, meta = _imported_before_unwrapping(hs, sid)
    chat_db.seed(sid, chat, meta)
    assert hs.imported_chat_untouched(chat, meta)

    result = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))

    assert result["updated"] is True
    stored = chat_db.get(sid, "u1")
    assert [m["content"] for m in _walk(stored.chat)] == [
        "/codex 继续", "已续跑。", "/codex 停止", "已停止。"
    ]
    assert stored.title == "codex 会话"
    # the rebuilt chat is untouched in turn, and the next import changes nothing
    assert hs.imported_chat_untouched(stored.chat, stored.meta)
    again = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))
    assert again["updated"] is False


def test_a_wrapped_chat_continued_here_is_left_as_it_is(monkeypatch, chat_db):
    sid = "20261201_220820_00e72287"
    hs = _hermes_world(monkeypatch, _wrapped_transcript())
    chat, meta = _imported_before_unwrapping(hs, sid)
    leaf = chat["history"]["currentId"]
    messages = chat["history"]["messages"]
    messages["web-u"] = {"id": "web-u", "parentId": leaf, "childrenIds": [], "role": "user",
                         "content": "网页里接着问", "timestamp": 5, "done": True}
    messages[leaf]["childrenIds"] = ["web-u"]
    chat["history"]["currentId"] = "web-u"
    chat_db.seed(sid, chat, meta)

    result = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))

    assert result["updated"] is False and result["created"] is False
    assert chat_db.get(sid, "u1").chat["history"] == chat["history"]


def test_a_runner_report_refreshes_its_imported_conversation_in_the_background(monkeypatch, chat_db):
    import open_webui.utils.hermes_sessions as hs
    from open_webui.models.users import Users

    sid = "20261206_203339_a2435e94"
    chat, meta = _legacy_import(sid)
    chat_db.seed(sid, chat, meta)
    chat_db.seed("not-imported", {"title": "web", "history": {"messages": {}}}, {})
    monkeypatch.setattr(Users, "get_user_by_id", lambda uid: SimpleNamespace(id=uid))
    calls = []

    async def scenario():
        gate = asyncio.Event()

        async def fake_import(request, user, *, session_id, model_id=None):
            calls.append((user.id, session_id))
            await gate.wait()
            return {"chat_id": session_id}

        monkeypatch.setattr(hs, "import_session", fake_import)
        first = hs.schedule_imported_session_refresh(None, sid)
        # asked again before it started: that one import covers it
        assert hs.schedule_imported_session_refresh(None, sid) is first
        await asyncio.sleep(0)
        assert calls == [("u1", sid)]
        # asked again while it runs (the reporter's "over", then the notifier's): once more after
        assert hs.schedule_imported_session_refresh(None, sid) is first
        gate.set()
        await first
        assert hs.schedule_imported_session_refresh(None, "not-imported") is None
        assert hs.schedule_imported_session_refresh(None, "cron_x/../y") is None
        assert hs.schedule_imported_session_refresh(None, "missing_session") is None

    asyncio.run(scenario())
    assert calls == [("u1", sid), ("u1", sid)]
    assert hs._session_refresh_tasks == {} and hs._session_refresh_again == set()


def test_an_imported_reply_shows_the_file_it_hands_over_and_a_refresh_stores_it_once(monkeypatch, chat_db):
    import io

    from open_webui.utils import hermes_agent, hermes_media

    sid = "20261207_101010_aaaa1111"
    transcript = [
        {"role": "user", "content": "做个视频", "timestamp": 1.0},
        {"role": "assistant", "content": "做好了。\n\nMEDIA:/root/output/clip.mp4", "timestamp": 2.0},
    ]
    hs = _hermes_world(monkeypatch, transcript)
    fetched, stored_files = [], []

    async def fake_fetch(media_url, headers, path):
        fetched.append(path)
        return io.BytesIO(b"video"), "video/mp4", None

    def fake_store(request, user, metadata, name, handle, content_type):
        stored_files.append((name, metadata["chat_id"]))
        return f"/api/v1/files/f{len(stored_files)}/content"

    monkeypatch.setattr(hermes_media, "_fetch_from_hermes", fake_fetch)
    monkeypatch.setattr(hermes_agent, "_store_generated_file", fake_store)

    first = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))
    assert first["created"] is True
    chat = chat_db.get(sid, "u1")
    replies = [m["content"] for m in chat.chat["history"]["messages"].values() if m["role"] == "assistant"]
    assert "/api/v1/files/f1/content" in replies[0] and "MEDIA:" not in replies[0]
    assert fetched == ["/root/output/clip.mp4"] and stored_files == [("clip.mp4", sid)]
    assert chat.meta["hermes_session"]["media"] == {
        "/root/output/clip.mp4": ["/api/v1/files/f1/content", "video/mp4"]}

    # nothing new: no fetch at all
    asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))
    assert len(fetched) == 1

    # a new turn on Telegram: the chat is rebuilt, the earlier file reused, not stored again
    transcript += [
        {"role": "user", "content": "再说一句", "timestamp": 3.0},
        {"role": "assistant", "content": "好的。", "timestamp": 4.0},
    ]
    again = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))
    assert again["updated"] is True
    assert len(fetched) == 1 and len(stored_files) == 1
    replies = [m["content"] for m in chat_db.get(sid, "u1").chat["history"]["messages"].values()
               if m["role"] == "assistant"]
    assert "/api/v1/files/f1/content" in replies[0]


def _import_client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.routers.hermes import router
    from open_webui.utils.auth import get_verified_user

    app = FastAPI()
    app.include_router(router, prefix="/api/v1/hermes")
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id="u1")
    return TestClient(app)


def test_import_api_pages_beyond_500_keeps_previous_bookmark_ids_and_folds_across_pages(monkeypatch, chat_db):
    sid = "tg-long"
    # The old importer stopped after the user row at offset 499, before its reply.
    rows = [{"id": 0, "role": "system", "content": "preface", "timestamp": 1}]
    rows.extend({"id": i, "role": "user" if i % 2 else "assistant",
                 "content": f"row {i}", "timestamp": i} for i in range(1, 505))
    hs = _hermes_world(monkeypatch, [])
    legacy = hs.fold_transcript([{k: v for k, v in row.items() if k != "id"} for row in rows[:500]])
    old = hs.build_chat_payload({"id": sid}, legacy, {"id": "hermes"})
    entry = hs._import_meta_entry(sid, {"source": "telegram"}, legacy, old, hs._transcript_fingerprint(legacy))
    chat_db.seed(sid, old, {hs.HERMES_SESSION_META_KEY: entry})
    saved_id = next(m["id"] for m in old["messages"] if m["content"] == "row 498")
    pending = old["history"]["currentId"]
    offsets = []

    async def page(url, headers, params=None):
        if not url.endswith("/messages"):
            return {"session": {"id": sid, "source": "telegram", "message_count": len(rows)}}
        offset, limit = int(params["offset"]), int(params["limit"])
        assert params["order"] == "oldest"
        offsets.append(offset)
        return {"offset": offset, "data": rows[offset:offset + limit], "has_more": offset + limit < len(rows)}

    monkeypatch.setattr(hs, "_get_json", page)
    with _import_client() as client:
        path = f"/api/v1/hermes/sessions/{sid}/import"
        response = client.post(path, json={})
        assert response.status_code == 200, response.text
        assert response.json()["updated"] and response.json()["imported_turns"] == 252
        assert offsets == [0, 500]
        stored = chat_db.get(sid, "u1").chat
        nodes = stored["history"]["messages"]
        assert nodes[saved_id]["content"] == "row 498"  # the URL /c/{sid}#message-{saved_id} still works
        assert nodes[pending]["content"] == "row 499"
        assert nodes[nodes[pending]["childrenIds"][0]]["content"] == "row 500"
        assert set(old["history"]["messages"]) <= nodes.keys()
        assert [node["content"] for node in _walk(stored)] == [f"row {i}" for i in range(1, 505)]
        assert client.post(path, json={}).json()["updated"] is False


@pytest.mark.parametrize(("situation", "expected"), [
    ("cap", 413), ("bad_page", 502), ("empty_page_with_more", 502), ("repeated", 502),
    ("upstream_unavailable", 502), ("missing_rows_from_total", 502), ("page_budget", 502),
])
def test_import_api_never_commits_an_unverified_prefix(monkeypatch, chat_db, situation, expected):
    sid = "qq-long"
    hs = _hermes_world(monkeypatch, [])
    legacy, meta = _legacy_import(sid)
    chat_db.seed(sid, legacy, meta)
    monkeypatch.setattr(hs, "IMPORT_MESSAGE_LIMIT", 2)
    monkeypatch.setattr(hs, "IMPORT_MAX_MESSAGES", 4)
    monkeypatch.setattr(hs, "IMPORT_MAX_PAGES", 1 if situation == "page_budget" else 3)
    rows = [{"role": "user", "timestamp": i, "id": i, "content": str(i)} for i in range(5)]
    offsets = []

    async def page(url, headers, params=None):
        if not url.endswith("/messages"):
            return {"session": {"id": sid, "source": "qqbot"}}
        offset, limit = int(params["offset"]), int(params["limit"])
        offsets.append(offset)
        if offset:
            if situation == "bad_page":
                return {"error": "store offline"}
            if situation == "empty_page_with_more":
                return {"data": [], "has_more": True}
            if situation == "repeated":
                return {"data": rows[:2]}
            if situation == "upstream_unavailable":
                raise TimeoutError()
            if situation == "missing_rows_from_total":
                return {"data": [], "total": 99}
        return {"data": rows[offset:offset + limit]}  # no paging metadata

    monkeypatch.setattr(hs, "_get_json", page)
    with _import_client() as client:
        r = client.post(f"/api/v1/hermes/sessions/{sid}/import", json={})
    assert r.status_code == expected, r.text
    assert offsets == ([0, 2, 4] if situation == "cap" else [0] if situation == "page_budget" else [0, 2])
    unchanged = chat_db.get(sid, "u1")
    assert unchanged.chat == legacy and unchanged.meta == meta and unchanged.updated_at == 10


@pytest.mark.parametrize("eof_metadata", [{"has_more": False}, {}], ids=["false", "absent"])
def test_reimport_rejects_empty_page_after_promised_messages(monkeypatch, chat_db, eof_metadata):
    sid = "tg-promised-page"
    rows = [{"id": i, "role": "user", "timestamp": i, "content": f"question {i}"} for i in range(3)]
    hs = _hermes_world(monkeypatch, rows)
    path = f"/api/v1/hermes/sessions/{sid}/import"
    offsets = []

    async def interrupted(url, headers, params=None):
        if not url.endswith("/messages"):
            return {"session": {"id": sid, "source": "telegram"}}
        offset = int(params["offset"])
        offsets.append(offset)
        return {"data": rows[:2], "has_more": True} if not offset else {"data": [], **eof_metadata}

    with _import_client() as client:
        assert client.post(path, json={}).json()["imported_turns"] == 3
        before = chat_db.get(sid, "u1")
        monkeypatch.setattr(hs, "IMPORT_MESSAGE_LIMIT", 2)
        monkeypatch.setattr(hs, "_get_json", interrupted)
        response = client.post(path, json={})
    assert offsets == [0, 2]
    assert response.status_code == 502, response.text
    assert chat_db.get(sid, "u1") == before  # history, fingerprints and all other stored fields


def test_eof_probe_after_a_promised_page_was_fulfilled(monkeypatch):
    hs = _hermes_world(monkeypatch, [])
    rows = [{"id": i, "role": "user", "content": str(i)} for i in range(4)]
    offsets = []

    async def paged(url, headers, params):
        offset, limit = int(params["offset"]), int(params["limit"])
        offsets.append(offset)
        return {"data": rows[offset:offset + limit], "has_more": offset == 0}

    monkeypatch.setattr(hs, "IMPORT_MESSAGE_LIMIT", 2)
    monkeypatch.setattr(hs, "_get_json", paged)
    assert asyncio.run(hs._read_import_rows("http://fixture", {}, "full", {})) == rows
    assert offsets == [0, 2, 4]


def test_import_old_gateway_clamps_pages_and_emits_no_has_more(monkeypatch):
    hs = _hermes_world(monkeypatch, [])
    rows = [{"role": "user", "content": str(i)} for i in range(6)]
    seen = []

    async def small_window(url, headers, params):
        offset, requested = int(params["offset"]), int(params["limit"])
        seen.append((offset, requested))
        return {"data": rows[offset:offset + min(requested, 2)]}

    monkeypatch.setattr(hs, "IMPORT_MAX_MESSAGES", 6)
    monkeypatch.setattr(hs, "_get_json", small_window)
    actual = asyncio.run(hs._read_import_rows("http://fixture", {}, "small", {}))
    assert actual == rows and seen == [(0, 6), (2, 4), (4, 2), (6, 1)]


def test_known_source_ids_never_rebind_a_bookmark_by_position_or_same_text(monkeypatch):
    hs = _hermes_world(monkeypatch, [])
    def pair(n):
        return [
            {"id": n, "role": "user", "content": "继续", "timestamp": 100},
            {"id": n + 1, "role": "assistant", "content": "完成", "timestamp": 100},
        ]

    def build(rows, previous=None):
        return hs.build_chat_payload({"id": "qq"}, hs.fold_transcript(rows), {"id": "m"}, previous)

    before = build(pair(11) + pair(21))
    ids = [m["id"] for m in before["messages"]]
    rows = pair(31) + pair(21)
    rows[-1]["content"] = "完成，补上结果"
    after = build(rows, before)
    updated = [m["id"] for m in after["messages"]]
    assert set(ids[:2]).isdisjoint(updated)
    assert set(updated[:2]).isdisjoint(ids)
    assert ids[2:] == updated[2:]


def test_import_retains_an_unambiguous_unstamped_legacy_exchange(monkeypatch):
    hs = _hermes_world(monkeypatch, [])
    rows = [{"role": "user", "content": "是什么"}, {"role": "assistant", "content": "说明"}]
    monkeypatch.setattr(hs.time, "time", lambda: 10)
    old = hs.build_chat_payload({"id": "s"}, hs.fold_transcript(rows), {"id": "m"})
    monkeypatch.setattr(hs.time, "time", lambda: 20)
    fresh = hs.build_chat_payload({"id": "s"}, hs.fold_transcript(rows), {"id": "m"}, old)
    assert [m["id"] for m in old["messages"]] == [m["id"] for m in fresh["messages"]]


def test_import_detects_local_continuation_during_transcript_fetch(monkeypatch, chat_db):
    from open_webui.models.chats import Chat

    sid = "tg-local-wins"
    hs = _hermes_world(monkeypatch, _telegram_transcript())
    path = f"/api/v1/hermes/sessions/{sid}/import"
    with _import_client() as client:
        assert client.post(path, json={}).json()["created"] is True
        before = chat_db.get(sid, "u1").chat

        async def interleaved(url, headers, params=None):
            if not url.endswith("/messages"):
                return {"session": {"source": "telegram"}}
            with chat_db.get_db() as db:
                row = db.query(Chat).filter_by(id=sid, user_id="u1").one()
                nodes = dict(row.chat["history"]["messages"])
                nodes["local"] = {"id": "local", "parentId": row.chat["history"]["currentId"],
                                  "role": "user", "content": "本地续聊"}
                row.chat = {**row.chat, "history": {"messages": nodes, "currentId": "local"}}
                db.commit()
            rows = _telegram_transcript() + [{"role": "user", "content": "remote"}]
            return {"data": rows, "total": len(rows), "has_more": False}

        monkeypatch.setattr(hs, "_get_json", interleaved)
        result = client.post(path, json={})
        assert result.status_code == 200 and result.json()["continued_here"] is True
    current = chat_db.get(sid, "u1").chat["history"]
    assert current["currentId"] == "local" and current["messages"]["local"]["content"] == "本地续聊"
    assert before["history"]["messages"].keys() <= current["messages"].keys()

def test_pre_fingerprint_import_with_same_count_local_edit_is_not_overwritten(monkeypatch, chat_db):
    sid = "legacy-local"
    chat, meta = _legacy_import(sid)
    next(m for m in chat["history"]["messages"].values() if m["role"] == "assistant")["content"] = "网页里改过"
    chat_db.seed(sid, chat, meta)
    hs = _hermes_world(monkeypatch, _runner_transcript())
    result = asyncio.run(hs.import_session(None, SimpleNamespace(id="u1"), session_id=sid))
    assert result["continued_here"] is True and result["updated"] is False
    assert chat_db.get(sid, "u1").chat == chat
