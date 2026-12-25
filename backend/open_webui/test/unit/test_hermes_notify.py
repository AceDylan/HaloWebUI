from open_webui.utils import hermes_notify
from open_webui.utils.hermes_notify import (
    RELOAD_EVENT_TYPE,
    append_follow_up_turn,
    build_conversation_messages,
    build_follow_up_form_data,
    find_chat_model,
    verify_notify_token,
)


def _chat():
    return {
        "history": {
            "currentId": "a1",
            "messages": {
                "u1": {
                    "id": "u1",
                    "parentId": None,
                    "childrenIds": ["a1"],
                    "role": "user",
                    "content": "全程由 reclaude 实现：查下 gpt-6 什么时候上线",
                    "timestamp": 1,
                },
                "a1": {
                    "id": "a1",
                    "parentId": "u1",
                    "childrenIds": [],
                    "role": "assistant",
                    "content": (
                        '<details type="tool_calls" done="true" id="hermes-0" name="terminal">'
                        "<summary>Tool Executed</summary></details>\n"
                        "已启动 reclaude，运行 ID：20260904-225602"
                    ),
                    "model": "modelref::openai::personal::id:ee5e02db::hermes-agent",
                    "modelName": "hermes-agent | hermes",
                    "model_ref": {"provider": "openai", "connection_id": "ee5e02db"},
                    "modelIdx": 0,
                    "timestamp": 2,
                    "done": True,
                },
            },
        }
    }


def test_verify_notify_token_requires_matching_bearer(monkeypatch):
    monkeypatch.delenv(hermes_notify.HERMES_AGENT_NOTIFY_TOKEN_ENV, raising=False)
    assert hermes_notify.notify_token_configured() is False
    assert verify_notify_token("Bearer anything") is False

    monkeypatch.setenv(hermes_notify.HERMES_AGENT_NOTIFY_TOKEN_ENV, "s3cret")
    assert hermes_notify.notify_token_configured() is True
    assert verify_notify_token("Bearer s3cret") is True
    assert verify_notify_token("bearer s3cret") is True
    assert verify_notify_token("Bearer other") is False
    assert verify_notify_token("Basic s3cret") is False
    assert verify_notify_token(None) is False


def test_find_chat_model_uses_newest_assistant_on_current_branch():
    info = find_chat_model(_chat())

    assert info["model"] == "modelref::openai::personal::id:ee5e02db::hermes-agent"
    assert info["modelName"] == "hermes-agent | hermes"
    assert info["model_ref"]["connection_id"] == "ee5e02db"
    assert find_chat_model({"history": {"currentId": None, "messages": {}}}) is None


def test_append_follow_up_turn_links_messages_like_the_web_client():
    chat = _chat()
    prompt = "[后台任务完成] 运行 20260904-225602 已结束，请读取 result.md 并汇报。"

    user_id, assistant_id = append_follow_up_turn(chat, prompt, find_chat_model(chat), now=42)

    messages = chat["history"]["messages"]
    assert chat["history"]["currentId"] == assistant_id
    assert messages["a1"]["childrenIds"] == [user_id]
    assert messages[user_id] == {
        "id": user_id,
        "parentId": "a1",
        "childrenIds": [assistant_id],
        "role": "user",
        "content": prompt,
        "timestamp": 42,
    }
    placeholder = messages[assistant_id]
    assert placeholder["parentId"] == user_id
    assert placeholder["role"] == "assistant"
    assert placeholder["content"] == ""
    assert placeholder["done"] is False
    assert placeholder["model"] == "modelref::openai::personal::id:ee5e02db::hermes-agent"
    assert placeholder["modelName"] == "hermes-agent | hermes"
    assert placeholder["model_ref"]["connection_id"] == "ee5e02db"


def test_append_follow_up_turn_on_empty_chat_starts_a_root_branch():
    chat = {"history": {"currentId": None, "messages": {}}}

    user_id, assistant_id = append_follow_up_turn(
        chat, "hello", {"model": "hermes-agent"}, now=1
    )

    assert chat["history"]["messages"][user_id]["parentId"] is None
    assert chat["history"]["messages"][assistant_id]["modelName"] == "hermes-agent"
    assert chat["history"]["currentId"] == assistant_id


def test_build_conversation_messages_drops_tool_details_and_placeholder():
    chat = _chat()
    _, assistant_id = append_follow_up_turn(chat, "follow-up", find_chat_model(chat), now=3)

    messages = build_conversation_messages(chat, assistant_id)

    assert [m["role"] for m in messages] == ["user", "assistant", "user"]
    assert messages[1]["content"] == "已启动 reclaude，运行 ID：20260904-225602"
    assert "<details" not in messages[1]["content"]
    assert messages[-1]["content"] == "follow-up"


def test_build_follow_up_form_data_matches_web_client_shape():
    form_data = build_follow_up_form_data(
        model_id="hermes-agent",
        messages=[{"role": "user", "content": "x"}],
        chat_id="chat-1",
        assistant_message_id="msg-1",
    )

    assert form_data["model"] == "hermes-agent"
    assert form_data["chat_id"] == "chat-1"
    assert form_data["id"] == "msg-1"
    assert form_data["stream"] is True
    assert form_data["session_id"].startswith("hermes-notify:")
    assert form_data["features"]["html_visual_surface"] == "halowebui-web"
    assert form_data["background_tasks"] == {
        "title_generation": False,
        "tags_generation": False,
        "follow_up_generation": False,
    }
    assert RELOAD_EVENT_TYPE == "chat:reload"


def test_append_report_turn_is_a_finished_reply():
    chat = _chat()
    model_info = find_chat_model(chat)
    user_id, assistant_id = hermes_notify.append_report_turn(
        chat, "[后台任务完成通知] reclaude 运行 r1 已结束", "✅ 报告正文", model_info, now=10
    )
    messages = chat["history"]["messages"]
    assert chat["history"]["currentId"] == assistant_id
    assert messages[user_id]["parentId"] == "a1"
    assert messages[user_id]["content"] == "[后台任务完成通知] reclaude 运行 r1 已结束"
    assert messages[assistant_id]["content"] == "✅ 报告正文"
    assert messages[assistant_id]["done"] is True
    assert messages[assistant_id]["completedAt"] == 10
    assert messages[assistant_id]["model"] == messages["a1"]["model"]
    # Shown as a system line, not as something the person said.
    assert messages[user_id]["hermes_notice"] == {"source": "runner"}


def test_report_notice_keeps_its_runner_and_run_id():
    chat = _chat()
    user_id, _ = hermes_notify.append_report_turn(
        chat, "[后台任务完成通知] codex 运行 r2 已结束", "✅", find_chat_model(chat),
        source="codex-runner", run_id="r2",
    )
    assert chat["history"]["messages"][user_id]["hermes_notice"] == {
        "source": "codex-runner",
        "run_id": "r2",
    }


def _patch_report_stack(monkeypatch, *, busy=False):
    import asyncio
    from types import SimpleNamespace

    from open_webui.utils import hermes_agent, hermes_unread, html_visual_prompt

    calls = {"saved": [], "events": [], "unread": [], "webhook": [], "designed": []}
    chat_row = SimpleNamespace(id="chat-1", user_id="user-1", chat=_chat())
    monkeypatch.setattr(hermes_notify.Chats, "get_chat_by_id", lambda _id: chat_row)
    monkeypatch.setattr(hermes_notify.Chats, "get_chat_title_by_id", lambda _id: "标题")
    monkeypatch.setattr(
        hermes_notify.Chats,
        "update_chat_by_id",
        lambda chat_id, chat, **_kw: calls["saved"].append(chat) or chat_row,
    )
    monkeypatch.setattr(
        hermes_notify.Users, "get_user_by_id", lambda _id: SimpleNamespace(id="user-1")
    )
    # Only blocking tasks count: a finished reply's post-processing must not hold a notice.
    monkeypatch.setattr(
        hermes_notify,
        "list_task_ids_by_chat_id",
        lambda _id, blocks_completion_only=False: (
            ["task"] if busy or not blocks_completion_only else []
        ),
    )

    async def emitter(event):
        calls["events"].append(event)

    monkeypatch.setattr(hermes_notify, "get_event_emitter", lambda _meta, update_db=True: emitter)
    monkeypatch.setattr(hermes_unread, "mark_unread", lambda chat_id, user_id: calls["unread"].append(chat_id))
    monkeypatch.setattr(
        hermes_agent,
        "_schedule_completion_webhook",
        lambda request, user, metadata, title, content: calls["webhook"].append((title, content)),
    )

    async def fake_design(content, metadata):
        calls["designed"].append(metadata)
        return content

    monkeypatch.setattr(html_visual_prompt, "design_html_visual_artifact_with_agy", fake_design)
    monkeypatch.setattr(html_visual_prompt, "append_html_visual_fallback", lambda content, _m: content)

    async def forbidden(*_args, **_kwargs):
        raise AssertionError("display mode must not start a model turn")

    monkeypatch.setattr(hermes_notify, "start_follow_up_turn", forbidden)
    return calls, asyncio


def test_show_notification_report_saves_announces_and_starts_no_turn(monkeypatch):
    calls, asyncio = _patch_report_stack(monkeypatch)

    async def run():
        result = await hermes_notify.show_notification_report(
            object(), chat_id="chat-1", content="✅ 报告", notice="[后台任务完成通知] x", source="reclaude-runner"
        )
        await asyncio.sleep(0)
        return result

    result = asyncio.run(run())
    saved = calls["saved"][-1]["history"]
    assert saved["messages"][result["assistant_message_id"]]["content"] == "✅ 报告"
    assert saved["messages"][result["user_message_id"]]["content"] == "[后台任务完成通知] x"
    assert calls["events"][0]["type"] == RELOAD_EVENT_TYPE
    assert calls["unread"] == ["chat-1"]
    assert calls["webhook"] == [("标题", "✅ 报告")]
    # no card on its own: it is made on request (「生成 HTML 卡片」, utils/message_card.py)
    assert calls["designed"] == []


def test_discussion_push_confirms_delivery_after_the_reply_is_saved(monkeypatch):
    calls, asyncio = _patch_report_stack(monkeypatch)
    result = asyncio.run(hermes_notify.show_notification_report(
        object(), chat_id="chat-1", content="选择方案 B", source="discuss", run_id="discuss:room:ask"
    ))
    reply = calls["saved"][-1]["history"]["messages"][result["assistant_message_id"]]
    assert reply["content"] == "选择方案 B"
    assert calls["webhook"] == [("标题", "讨论结论已送达原对话\n\n选择方案 B")]


def test_show_notification_report_shows_a_run_once(monkeypatch):
    from types import SimpleNamespace

    calls, asyncio = _patch_report_stack(monkeypatch)

    async def run():
        first = await hermes_notify.show_notification_report(
            object(), chat_id="chat-1", content="✅ 报告", source="reclaude-runner", run_id="r-1"
        )
        return first

    first = asyncio.run(run())
    # The chat now holds the report; the notifier re-posts it after a timeout.
    saved = calls["saved"][-1]
    monkeypatch.setattr(
        hermes_notify.Chats,
        "get_chat_by_id",
        lambda _id: SimpleNamespace(id="chat-1", user_id="user-1", chat=saved),
    )
    again = asyncio.run(
        hermes_notify.show_notification_report(
            object(), chat_id="chat-1", content="✅ 报告", source="reclaude-runner", run_id="r-1"
        )
    )
    assert again["duplicate"] is True
    assert (again["user_message_id"], again["assistant_message_id"]) == (
        first["user_message_id"],
        first["assistant_message_id"],
    )
    assert len(calls["saved"]) == 1


def test_a_quiet_report_neither_marks_unread_nor_pushes(monkeypatch):
    calls, asyncio = _patch_report_stack(monkeypatch)
    result = asyncio.run(
        hermes_notify.show_notification_report(
            object(), chat_id="chat-1", content="⏹️ 已停止", notice="[后台任务完成通知] x",
            source="reclaude-runner", run_id="r-9", quiet=True,
        )
    )
    saved = calls["saved"][-1]["history"]
    assert saved["messages"][result["assistant_message_id"]]["content"] == "⏹️ 已停止"
    assert calls["events"][0]["type"] == RELOAD_EVENT_TYPE
    assert calls["unread"] == [] and calls["webhook"] == [] and calls["designed"] == []


def test_show_notification_report_respects_a_busy_chat(monkeypatch):
    import pytest

    calls, asyncio = _patch_report_stack(monkeypatch, busy=True)
    with pytest.raises(hermes_notify.HermesNotifyError) as error:
        asyncio.run(hermes_notify.show_notification_report(object(), chat_id="chat-1", content="x"))
    assert error.value.status_code == 409
    assert calls["saved"] == []


def test_the_away_push_of_a_question_report_leads_with_the_question():
    report = "\n".join([
        "❓ reclaude 运行 20260928-102915-46faac75 · 等你决定",
        "claude-opus-5-5[1m] · Claude 会话 3dd46f60 · $0.22 · 1 轮 · 0m03s",
        "",
        "我先查了三处配置，" + "细节很长。" * 400,
        "",
        "QUESTION: 选 A（保留旧接口）还是 B（直接迁移）？",
        "",
        "---",
        "",
        "**Obsidian 归档（runner 按回执核验）**",
        "- 追加 x.md",
        "",
        "↩️ 直接回复你的决定，Hermes 会在同一个会话里续跑。",
        "",
        "**reclaude 额度**：剩余 **$74.10** / $80.00",
    ])
    push = hermes_notify.report_push_text(report)
    assert push.startswith("❓ reclaude 运行 20260928-102915-46faac75 · 等你决定\n\n")
    assert "claude-opus" not in push  # the details line only took room
    assert "QUESTION: 选 A（保留旧接口）还是 B（直接迁移）？" in push
    # what it found comes under the question, whole: no need to open the page to decide
    assert push.index("QUESTION:") < push.index("我先查了三处配置") and "细节很长。" * 400 in push
    assert "Obsidian" not in push and "额度" not in push
    assert "直接回复你的决定" not in push and push.endswith(hermes_notify.PUSH_REPLY_HINT)


def test_the_away_push_of_a_plain_report_drops_the_reply_hint_and_quota():
    report = "✅ reclaude 运行 r · 已完成\nx · 3m\n\n都改好了。\n\n↩️ 回复「继续」，可以在同一个会话里接着跑。\n\n**reclaude 额度**：剩余 $1"
    assert hermes_notify.report_push_text(report) == "✅ reclaude 运行 r · 已完成\n\n都改好了。"


def test_a_longer_report_needs_an_in_process_caller_that_allows_it(monkeypatch):
    import pytest

    calls, asyncio = _patch_report_stack(monkeypatch)
    long = "✅ " + "完整结果" * 6000  # 24 002 characters
    with pytest.raises(hermes_notify.HermesNotifyError) as error:
        asyncio.run(hermes_notify.show_notification_report(object(), chat_id="chat-1", content=long))
    assert error.value.status_code == 422 and calls["saved"] == []
    result = asyncio.run(hermes_notify.show_notification_report(object(), chat_id="chat-1", content=long,
                                                               max_chars=64000))
    assert calls["saved"][-1]["history"]["messages"][result["assistant_message_id"]]["content"] == long


def test_split_report_header_keeps_the_runner_lines_out_of_the_card():
    report = "✅ agy 运行 20261003-141945-01dcc758 · 已完成\nAGY conversation e8721069 · 1 轮\n\n本机负载如下：\n- ok"
    assert hermes_notify.split_report_header(report) == (
        "✅ agy 运行 20261003-141945-01dcc758 · 已完成\nAGY conversation e8721069 · 1 轮",
        "本机负载如下：\n- ok",
    )
    # No details line; and content without a runner header is left whole.
    assert hermes_notify.split_report_header("⏹️ reclaude 运行 r1 · 已停止\n\n## 做到哪了") == (
        "⏹️ reclaude 运行 r1 · 已停止",
        "## 做到哪了",
    )
    assert hermes_notify.split_report_header("✅ 报告") == ("", "✅ 报告")
    official = "✅ 官方 Claude 运行 official-run · 已完成\nClaude 会话 s · 3 轮\n\n正文"
    assert hermes_notify.split_report_header(official) == (
        "✅ 官方 Claude 运行 official-run · 已完成\nClaude 会话 s · 3 轮", "正文")


def test_the_away_push_drops_every_runners_quota_footer():
    for runner, footer in (("官方 Claude", "官方 Claude"), ("offiagy", "offiagy"), ("codex", "Hermes Codex")):
        report = f"✅ {runner} 运行 r · 已完成\nx · 3m\n\n都改好了。\n\n**{footer} 额度**：剩余 61%"
        assert hermes_notify.report_push_text(report) == f"✅ {runner} 运行 r · 已完成\n\n都改好了。"


def _answered_twice():
    """One question answered twice on the page: a run in each version, the second on show."""
    chat = _chat()
    messages = chat["history"]["messages"]
    messages["a1"]["hermes_run"] = {"runner_run_id": "r-a1"}
    messages["u1"]["childrenIds"].append("a2")
    messages["a2"] = {
        **messages["a1"],
        "id": "a2",
        "childrenIds": [],
        "timestamp": 3,
        "hermes_run": {"runner_run_id": "r-a2"},
    }
    chat["history"]["currentId"] = "a2"
    return chat


def _report(chat, run_id):
    return hermes_notify.append_report_turn(chat, "通知", "✅", find_chat_model(chat), run_id=run_id)


def test_a_report_goes_to_the_answer_version_its_run_was_started_in():
    chat = _answered_twice()
    messages = chat["history"]["messages"]
    notice, report = _report(chat, "r-a1")
    assert messages[notice]["parentId"] == "a1"
    assert messages["a1"]["childrenIds"] == [notice]
    assert chat["history"]["currentId"] == report
    # The other version's own report, and the next round of the first (which has no message).
    second, _ = _report(chat, "r-a2")
    assert messages[second]["parentId"] == "a2"
    third, _ = _report(chat, "r-a1-a1")
    assert messages[third]["parentId"] == report


def test_a_report_follows_the_conversation_that_went_on_after_its_run():
    chat = _answered_twice()
    messages = chat["history"]["messages"]
    chat["history"]["currentId"] = "a1"
    _, later = append_follow_up_turn(chat, "顺便问一句", find_chat_model(chat))
    notice, _ = _report(chat, "r-a1")
    assert messages[notice]["parentId"] == later
    # Not started in this chat: where the reader is, as before.
    chat["history"]["currentId"] = "a2"
    other, _ = _report(chat, "elsewhere-a1")
    assert messages[other]["parentId"] == "a2"
