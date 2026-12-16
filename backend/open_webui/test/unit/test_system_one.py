import asyncio
import json

import pytest

from open_webui.utils import system_one as s1


def run(coro):
    return asyncio.run(coro)


def test_detects_jev_models_and_systemone_connections():
    assert s1.is_system_one_model("jev-latest")
    assert s1.is_system_one_model("JEV-1.14.0")
    assert s1.is_system_one_model("typesafe/jev-preview")
    assert s1.is_system_one_model("gpt-chat", "https://api.example.com/v1/systemone/")
    assert not s1.is_system_one_model("jevons-7b")
    assert not s1.is_system_one_model("gpt-chat", "https://api.example.com/v1")
    assert s1.is_system_one_model("94dae559.jev-latest")
    assert s1.is_system_one_model("modelref::openai::personal::id:94dae559::jev-latest")


def test_jev_entries_are_kept_out_of_workbenches_and_discussions():
    from open_webui.utils.discussion_room import _default_is_excluded

    jev = {"id": "94dae559.jev-latest", "name": "jev-latest"}
    preset = {"id": "judge", "name": "判断助手", "info": {"base_model_id": "94dae559.jev-latest"}}
    assert s1.is_system_one_entry(jev) and s1.is_system_one_entry(preset)
    assert not s1.is_system_one_entry({"id": "conn.gpt-chat", "info": {"base_model_id": "conn.gpt-chat"}})
    assert "Jev" in (_default_is_excluded(jev) or "") and "Jev" in (_default_is_excluded(preset) or "")
    assert _default_is_excluded({"id": "conn.deepseek-chat", "name": "deepseek-chat"}) is None


@pytest.mark.parametrize(
    "url,expected",
    [
        ("https://api.fengshao1227.com/v1/systemone", "https://api.fengshao1227.com/v1/systemone"),
        ("https://api.fengshao1227.com/v1/", "https://api.fengshao1227.com/v1/systemone"),
        ("https://api.example.com/v1/chat/completions", "https://api.example.com/v1/systemone"),
        ("https://api.typesafe.ai", "https://api.typesafe.ai/v1/systemone"),
    ],
)
def test_system_one_url(url, expected):
    assert s1.system_one_url(url) == expected


def test_conversation_splits_last_user_message_from_background():
    ask, background = s1.conversation(
        [
            {"role": "system", "content": "sys"},
            {"role": "user", "content": "工单：我被扣了两次款"},
            {"role": "assistant", "content": "**Jev 判断结果**"},
            {"role": "user", "content": [{"type": "text", "text": "再看看急不急"}]},
        ]
    )
    assert ask == "再看看急不急"
    assert background == "用户：工单：我被扣了两次款\n\n助手：**Jev 判断结果**"


def test_direct_request_json_goes_as_is_and_defaults_state_to_the_chat():
    plan = s1.direct_request('{"questions": {"q": {"type": "noul", "instructions": "Is it urgent?"}}}', "前文", "jev-latest")
    assert plan.body == {"model": "jev-latest", "state": "前文", "questions": {"q": {"type": "noul", "instructions": "Is it urgent?"}}}
    assert s1.direct_request("这条工单该给谁", "", "jev-latest") is None
    assert s1.direct_request('{"state": "x"}', "", "jev-latest") is None


def test_direct_request_takes_the_decisions_input_when_there_is_no_state():
    q = {"q": {"type": "noul", "instructions": "Is it urgent?"}}

    def state(request):
        return s1.direct_request(json.dumps({**request, "questions": q}, ensure_ascii=False), "前文", "gemini-decision").body["state"]

    assert state({"input": "我被扣了两次款"}) == "我被扣了两次款"
    assert state({"input": {"type": "text", "text": "工单 1"}}) == "工单 1"
    assert state({"input": [{"type": "text", "text": "工单 1"}, {"type": "text", "text": "工单 2"}]}) == "工单 1\n\n工单 2"
    assert state({"state": {"ticket": 1}, "input": "ignored"}) == {"ticket": 1}  # state wins
    assert state({"input": ""}) == "前文" and state({"input": []}) == "前文"


@pytest.mark.parametrize(
    "block",
    [
        {"type": "image", "data": "iVBORw0KGgo=", "mime_type": "image/png"},
        {"inline_data": {"mime_type": "image/png", "data": "iVBORw0KGgo="}},
        {"type": "text", "text": 1},
        42,
    ],
)
def test_direct_request_refuses_non_text_input_instead_of_sending_it_as_text(block):
    msg = json.dumps({"input": [{"type": "text", "text": "看图"}, block], "questions": {"q": {"type": "noul", "instructions": "Is it a cat?"}}})
    with pytest.raises(s1.SystemOneError) as err:
        s1.direct_request(msg, "前文", "gemini-decision")
    assert err.value.status == 400 and "暂不支持" in str(err.value) and "iVBOR" not in str(err.value)


def test_judge_reports_non_text_input_without_posting():
    async def never(_):
        raise AssertionError("an image input is neither planned nor posted")

    msg = json.dumps({"input": [{"type": "image", "uri": "https://example.com/a.png"}], "questions": {"q": {"type": "noul", "instructions": "Is it a cat?"}}})
    chunks = run(_collect(s1.stream_body("gemini-decision", lambda: s1.judge([{"role": "user", "content": msg}], "gemini-decision", ask_planner=never, post=never, status=_quiet(), planner_name="gpt-chat"))))
    error = _events(chunks)[0]["error"]
    assert error["code"] == "http_400" and error["message"] == s1.INPUT_NOT_TEXT


PLANNER_REPLY = """```json
{"state": "I was charged twice, refund today.",
 "questions": {
  "Queue!": {"type": "choice", "title": "交给哪个组", "instructions": "Which queue?",
             "criteria": {"billing": "Payments", "account": "Login"}, "labels": {"billing": "账单", "account": "账号"}},
  "urgency": {"type": "score", "title": "多急", "instructions": "How urgent?",
              "criteria": ["Can wait", "This week", "Today"], "labels": ["不急", "本周", "今天"]},
  "refund": {"type": "noul", "title": "要求退款吗", "instructions": "Does the customer ask for a refund?",
             "criteria": "a bare string is not a valid noul criteria"},
  "spam": {"type": "noul", "title": "是广告吗", "instructions": "Is it spam?",
           "criteria": {"true": "Unsolicited promotion", "false": "A real customer message"}},
  "bad": {"type": "choice", "instructions": "One option only", "criteria": {"x": "only"}},
  "worse": {"type": "essay", "instructions": "Write"}
 }}
```"""


def test_plan_keeps_valid_questions_and_strips_display_fields():
    plan = s1.plan_from(PLANNER_REPLY, "jev-latest", "", "ask")
    assert list(plan.body["questions"]) == ["queue", "urgency", "refund", "spam"]
    assert plan.body["questions"]["refund"] == {"type": "noul", "instructions": "Does the customer ask for a refund?"}
    assert plan.body["questions"]["spam"]["criteria"] == {"true": "Unsolicited promotion", "false": "A real customer message"}
    assert plan.body["questions"]["queue"] == {
        "type": "choice",
        "instructions": "Which queue?",
        "criteria": {"billing": "Payments", "account": "Login"},
    }
    assert "labels" not in plan.body["questions"]["urgency"] and "title" not in plan.body["questions"]["refund"]
    assert plan.display["urgency"] == {"title": "多急", "labels": ["不急", "本周", "今天"]}
    assert plan.body["state"] == "I was charged twice, refund today."


def test_plan_ignores_what_follows_the_json():
    plan = s1.plan_from('{"state": "x", "questions": {"q": {"type": "noul", "instructions": "Is it?"}}}\n\n```html\n<div>{card}</div>\n```', "jev-latest", "", "")
    assert list(plan.body["questions"]) == ["q"]


def test_plan_without_questions_says_why_for_the_retry():
    plan = s1.plan_from('{"questions": {"bad": {"type": "choice", "instructions": "x", "criteria": {"a": "only"}}}}', "jev-latest", "", "你好")
    assert plan.body["questions"] == {} and plan.body["state"] == "你好"
    assert plan.problems == ("bad：choice 至少要 2 个选项",)
    assert s1.plan_from("not json", "jev-latest", "", "x").problems == ("回复里没有 JSON 对象",)
    assert s1.plan_from('{"questions": {}}', "jev-latest", "", "x").problems == ("questions 是空的",)


def test_plan_state_question_is_the_users_own_words():
    reply = '{"state": {"question": "对话前文：（无） 这次的消息：1+1是2吗", "material": "x"}, "questions": {"q": {"type": "noul", "instructions": "Is it?"}}}'
    assert s1.plan_from(reply, "jev-latest", "", "1+1是2吗").body["state"] == {"question": "1+1是2吗", "material": "x"}


def test_fallback_plan_is_one_yes_no_question_on_the_message():
    plan = s1.fallback_plan("1+1 是 2 吗", "用户：前文", "jev-latest")
    assert plan.body["state"] == {"question": "1+1 是 2 吗", "context": "用户：前文"}
    assert list(plan.body["questions"]) == ["answer"] and plan.body["questions"]["answer"]["type"] == "noul"
    assert plan.display["answer"]["title"] == "1+1 是 2 吗"


JEV_RESPONSE = {
    "model": "jev-1.14.0",
    "answers": {
        "queue": {"type": "choice", "choice": "billing", "confidence": 1.0, "probabilities": {"billing": 1.0, "account": 0.0}},
        "urgency": {"type": "score", "score": 1.7, "confidence": 0.55, "probabilities": {"0": 0.1, "1": 0.1, "2": 0.8}},
        "refund": {"type": "noul", "noul": 0.98},
    },
    "usage": {"input_tokens": 357, "output_tokens": 55},
}


def test_render_shows_only_the_conclusions():
    plan = s1.plan_from(PLANNER_REPLY, "jev-latest", "", "ask")
    text = s1.render(plan, JEV_RESPONSE)
    assert text.startswith("### Jev 的判断\n")
    assert "| 交给哪个组 | 账单 · 把握 100% |" in text
    assert "| 多急 | 今天 · 把握 55% |" in text
    assert "| 要求退款吗 | 是（98%） |" in text
    # split votes only where Jev is split; a lone 100% says nothing the table doesn't
    assert "- 多急：今天 80% · 不急 10% · 本周 10%" in text and "- 交给哪个组" not in text
    assert "把握不到 60%" in text
    assert "```" not in text and "`" not in text and '"instructions"' not in text and "tokens" not in text
    assert "<details>" not in text and "<sub>" not in text


def test_render_is_structured_markdown_so_no_escaped_fallback_card():
    from open_webui.utils.html_visual_prompt import append_html_visual_fallback, is_structured_markdown_reply

    text = s1.render(s1.plan_from(PLANNER_REPLY, "jev-latest", "", "ask"), JEV_RESPONSE)
    assert is_structured_markdown_reply(text) and is_structured_markdown_reply(s1.HELP)
    meta = {"server_surface": "halowebui-web"}
    assert "HALOWEBUI_HTML_VISUAL_SAFE_FALLBACK" not in append_html_visual_fallback(text, meta)


def test_render_strips_backticks_and_names_noul_sides():
    plan = s1.Plan(body={"questions": {"q": {"type": "noul", "instructions": "Is `ticket.text` spam?"}}}, display={})
    text = s1.render(plan, {"answers": {"q": {"type": "noul", "noul": 0.1}}})
    assert "| Is ticket.text spam? | 否（90%） |" in text and "`" not in text
    assert "拿不准（是的概率 50%）" in s1.render(plan, {"answers": {"q": {"type": "noul", "noul": 0.5}}})


def test_judge_plans_then_posts_and_reports_status():
    seen = {}
    statuses = []

    async def planner(messages):
        seen["planner"] = messages
        return PLANNER_REPLY

    async def post(body):
        seen["body"] = body
        return JEV_RESPONSE

    async def status(text, done):
        statuses.append((text, done))

    content, usage = run(
        s1.judge(
            [{"role": "user", "content": "工单：我被扣了两次款，今天要退款。交给哪个组？急不急？"}],
            "jev-latest",
            ask_planner=planner,
            post=post,
            status=status,
            planner_name="gpt-chat",
        )
    )
    assert "工单：我被扣了两次款" in seen["planner"][1]["content"]
    assert seen["body"]["model"] == "jev-latest" and len(seen["body"]["questions"]) == 4
    assert usage == {"input_tokens": 357, "output_tokens": 55}
    assert statuses[0] == ("gpt-chat 正在把消息拆成判断题", False)
    assert statuses[-1] == ("Jev 已判断 3 道题", True)
    assert "| 交给哪个组 |" in content


def _quiet(*_):
    async def status(text, done):
        pass

    return status


def test_judge_replans_with_the_reason_then_falls_back_to_a_yes_no_question():
    calls = []

    async def planner(messages):
        calls.append(messages)
        return '{"questions": {}}'

    async def post(body):
        calls.append(body)
        return {"model": "jev-1.14.0", "answers": {"answer": {"type": "noul", "noul": 0.97}}}

    content, _ = run(s1.judge([{"role": "user", "content": "1+1是2吗"}], "jev-latest", ask_planner=planner, post=post, status=_quiet(), planner_name="gpt-chat"))
    assert len(calls) == 3  # two plans, then the fallback goes to Jev
    assert calls[1][-1]["role"] == "user" and "questions 是空的" in calls[1][-1]["content"] and calls[1][-2]["role"] == "assistant"
    assert calls[2]["state"]["question"] == "1+1是2吗"
    assert "| 1+1是2吗 | 是（97%） |" in content


def test_judge_replans_when_jev_rejects_the_request():
    plans = []
    posts = []

    async def planner(messages):
        plans.append(messages)
        return '{"state": {"m": "x"}, "questions": {"q": {"type": "noul", "title": "是吗", "instructions": "Is it?"}}}'

    async def post(body):
        posts.append(body)
        if len(posts) == 1:
            raise s1.SystemOneError("Jev 返回 HTTP 422：criteria invalid", 422)
        return {"answers": {"q": {"type": "noul", "noul": 0.9}}}

    content, _ = run(s1.judge([{"role": "user", "content": "x"}], "jev-latest", ask_planner=planner, post=post, status=_quiet(), planner_name="gpt-chat"))
    assert len(plans) == 2 and "Jev 拒绝了上一版请求：Jev 返回 HTTP 422" in plans[1][-1]["content"]
    assert "| 是吗 | 是（90%） |" in content


def test_judge_does_not_replan_on_an_auth_error():
    async def planner(messages):
        return '{"questions": {"q": {"type": "noul", "instructions": "Is it?"}}}'

    async def post(body):
        raise s1.SystemOneError("Jev 返回 HTTP 401：bad key", 401)

    with pytest.raises(s1.SystemOneError):
        run(s1.judge([{"role": "user", "content": "x"}], "jev-latest", ask_planner=planner, post=post, status=_quiet(), planner_name="gpt-chat"))


def test_judge_without_a_message_explains_jev():
    async def never(_):
        raise AssertionError("nothing to plan or judge")

    content, usage = run(s1.judge([{"role": "user", "content": " "}], "jev-latest", ask_planner=never, post=never, status=_quiet(), planner_name="gpt-chat"))
    assert content == s1.HELP and usage == {} and "`" not in s1.HELP


def test_judge_skips_the_planner_for_a_request_json():
    async def planner(messages):
        raise AssertionError("no planning for a request JSON")

    async def post(body):
        return {"model": "jev-1.14.0", "answers": {"q": {"type": "noul", "noul": 0.1}}}

    async def status(text, done):
        pass

    msg = '{"state": "hi", "questions": {"q": {"type": "noul", "instructions": "Is this spam?"}}}'
    content, _ = run(s1.judge([{"role": "user", "content": msg}], "jev-latest", ask_planner=planner, post=post, status=status, planner_name="gpt-chat"))
    assert "| Is this spam? | 否（90%） |" in content


def _events(chunks):
    return [json.loads(c[len("data: ") :]) for c in chunks if c.startswith("data: {")]


async def _collect(gen):
    return [c async for c in gen]


def test_stream_body_sends_content_usage_and_done():
    async def ok():
        return "表格", {"input_tokens": 10, "output_tokens": 2}

    chunks = run(_collect(s1.stream_body("jev-latest", ok)))
    events = _events(chunks)
    assert events[0]["choices"][0]["delta"]["content"] == "表格"
    assert events[-1]["usage"] == {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12}
    assert chunks[-1] == "data: [DONE]\n\n"


def test_stream_body_turns_a_failure_into_an_error_event():
    async def fail():
        raise s1.SystemOneError("Jev 返回 HTTP 401：bad key", 401)

    events = _events(run(_collect(s1.stream_body("jev-latest", fail))))
    assert events == [{"error": {"message": "Jev 返回 HTTP 401：bad key", "type": "api_error", "code": "http_401"}}]


def test_completion_body_maps_usage():
    body = s1.completion_body("jev-latest", "x", {"input_tokens": 3, "output_tokens": 1})
    assert body["choices"][0]["message"]["content"] == "x"
    assert body["usage"]["total_tokens"] == 4


# --- Gemini Decision (Google's Decisions API) ----------------------------------------------------


@pytest.mark.parametrize(
    "model_id",
    [
        "gemini-decision",
        "gemini-decision-1",
        "GEMINI-DECISION-2",
        "17d19850.gemini-decision-2",
        "models/gemini-decision-2",
        "modelref::gemini::personal::id:17d19850::gemini-decision",
    ],
)
def test_detects_gemini_decision_models(model_id):
    assert s1.is_system_one_model(model_id) and s1.is_gemini_decision_model(model_id)
    assert not s1.is_jev_model(model_id) and s1.adapter_of(model_id) is s1.GEMINI_DECISION


@pytest.mark.parametrize("model_id", ["gemini-decisionx", "gemini-decisions", "gemini-chat", "gemini-flash", "my-gemini-decision"])
def test_gemini_decision_detection_leaves_other_models_alone(model_id):
    assert not s1.is_gemini_decision_model(model_id) and not s1.is_system_one_model(model_id)


def test_only_jev_takes_the_openai_systemone_hook():
    assert s1.is_jev_model("jev-latest") and s1.is_jev_model("gpt-chat", "https://api.example.com/v1/systemone")
    assert not s1.is_jev_model("gemini-decision-2") and not s1.is_jev_model("gpt-chat")


def test_gemini_decision_entries_are_kept_out_of_workbenches_and_discussions():
    from open_webui.utils.assistant_library import _is_agent_or_image
    from open_webui.utils.discussion_room import _default_is_excluded

    model = {"id": "17d19850.gemini-decision-2", "name": "gemini-decision-2"}
    preset = {"id": "gjudge", "name": "Google 判断", "info": {"base_model_id": "17d19850.gemini-decision"}}
    assert s1.is_system_one_entry(model) and s1.is_system_one_entry(preset)
    assert s1.entry_adapter(preset) is s1.GEMINI_DECISION
    assert _is_agent_or_image(model) and _is_agent_or_image(preset)
    reason = _default_is_excluded(model) or ""
    assert reason.startswith("Gemini Decision 是判断模型") and "Jev" not in reason


@pytest.mark.parametrize(
    "url,expected",
    [
        ("http://host.docker.internal:8081/v1beta", "http://host.docker.internal:8081/v1beta/decisions"),
        ("https://generativelanguage.googleapis.com/v1beta/", "https://generativelanguage.googleapis.com/v1beta/decisions"),
        ("https://relay.example/v1", "https://relay.example/v1/decisions"),
        ("https://relay.example", "https://relay.example/v1beta/decisions"),
        ("https://relay.example/google", "https://relay.example/google/v1beta/decisions"),
        ("https://relay.example/v1beta/decisions", "https://relay.example/v1beta/decisions"),
    ],
)
def test_decisions_url(url, expected):
    assert s1.decisions_url(url) == expected


def test_decisions_request_uses_the_documented_fields():
    plan = s1.plan_from(PLANNER_REPLY, "models/gemini-decision-2", "", "ask")
    body = s1.GEMINI_DECISION.request(plan.body)
    assert set(body) == {"model", "input", "questions"} and body["model"] == "gemini-decision-2"
    assert body["input"] == "I was charged twice, refund today."
    assert body["questions"]["spam"]["criteria"] == {
        "true_description": "Unsolicited promotion",
        "false_description": "A real customer message",
    }
    assert body["questions"]["refund"] == {"type": "noul", "instructions": "Does the customer ask for a refund?"}
    assert body["questions"]["queue"]["criteria"] == {"billing": "Payments", "account": "Login"}
    # the plan itself is untouched (the table still reads it)
    assert plan.body["questions"]["spam"]["criteria"] == {"true": "Unsolicited promotion", "false": "A real customer message"}
    structured = s1.GEMINI_DECISION.request({"model": "gemini-decision", "state": {"question": "1+1是2吗"}, "questions": {}})
    assert structured["input"] == '{"question": "1+1是2吗"}'
    assert s1.GEMINI_DECISION.request({"model": "gemini-decision", "state": "", "questions": {}})["input"].strip()
    assert s1.JEV.request(plan.body) is plan.body


def test_planner_prompt_names_the_model_it_plans_for():
    jev = s1.planner_system(s1.JEV)
    assert jev.startswith("你把用户这次的消息变成 Jev 判断模型（TypeSafe System One）的请求，由 Jev 来回答。")
    assert "关于 Jev：TypeSafe 的 System One 判断模型" in jev and "{name}" not in jev and "{who}" not in jev
    gemini = s1.planner_system(s1.GEMINI_DECISION)
    assert "Jev" not in gemini and "TypeSafe" not in gemini
    assert "关于 Gemini Decision：Google 的判断模型" in gemini and "由 Gemini Decision 来回答" in gemini
    assert '{"state": {"question": "…"}, "questions"' in gemini  # the JSON example survives
    assert s1.planner_messages("你是谁", "", s1.GEMINI_DECISION)[0]["content"] == gemini


def test_gemini_decision_judge_names_itself():
    statuses = []

    async def planner(messages):
        assert "Gemini Decision" in messages[0]["content"]
        return PLANNER_REPLY

    async def post(body):
        return {"answers": JEV_RESPONSE["answers"], "usage": {"input_tokens": 100, "output_tokens": 0}}

    async def status(text, done):
        statuses.append((text, done))

    content, usage = run(s1.judge([{"role": "user", "content": "工单"}], "gemini-decision-2", ask_planner=planner, post=post,
                                  status=status, planner_name="gpt-chat", adapter=s1.GEMINI_DECISION))
    assert content.startswith("### Gemini Decision 的判断\n") and "Jev" not in content
    assert statuses[1] == ("Gemini Decision 正在判断 4 道题", False) and statuses[-1] == ("Gemini Decision 已判断 3 道题", True)
    help_text = s1.help_text(s1.GEMINI_DECISION)
    assert help_text.startswith("### Gemini Decision 能做什么") and "Jev" not in help_text


def test_a_safety_block_is_not_replanned():
    plans = []

    async def planner(messages):
        plans.append(messages)
        return '{"state": "x", "questions": {"q": {"type": "noul", "instructions": "Is it?"}}}'

    async def post(body):
        raise s1.SystemOneError("Gemini Decision 拒绝判断这段内容", 400, blocked=True)

    with pytest.raises(s1.SystemOneError) as exc:
        run(s1.judge([{"role": "user", "content": "x"}], "gemini-decision", ask_planner=planner, post=post, status=_quiet(),
                     planner_name="gpt-chat", adapter=s1.GEMINI_DECISION))
    assert exc.value.blocked and len(plans) == 1


# --- post_system_one / the Gemini router hook against a local fake upstream ---------------------

GEMINI_ANSWERS = {
    "answer": {"type": "noul", "noul": 0.99, "confidence": 0.99},
}


def _fake_upstream(handler):
    """A local aiohttp server whose POST /v1beta/decisions is ``handler``; yields its base URL."""
    from aiohttp import web
    from aiohttp.test_utils import TestServer

    app = web.Application()
    app.router.add_post("/v1beta/decisions", handler)
    app.router.add_post("/v1/systemone", handler)
    return TestServer(app)


def test_post_system_one_sends_the_decisions_body_and_reads_its_usage():
    from aiohttp import web

    seen = {}

    async def handler(req):
        seen["path"], seen["headers"], seen["body"] = req.path, dict(req.headers), await req.json()
        return web.json_response({"answers": GEMINI_ANSWERS, "usage": {"total_input_tokens": 100, "total_output_tokens": 0, "total_tokens": 100}})

    async def go():
        async with _fake_upstream(handler) as server:
            url = s1.decisions_url(str(server.make_url("/v1beta")))
            body = {"model": "gemini-decision-2", "state": {"question": "q"}, "questions": {"answer": {"type": "noul", "instructions": "Yes?"}}}
            return await s1.post_system_one(url, {"x-goog-api-key": "test-key"}, body, adapter=s1.GEMINI_DECISION)

    out = run(go())
    assert seen["path"] == "/v1beta/decisions" and seen["headers"]["x-goog-api-key"] == "test-key"
    assert seen["body"] == {"model": "gemini-decision-2", "input": '{"question": "q"}', "questions": {"answer": {"type": "noul", "instructions": "Yes?"}}}
    assert out["answers"] == GEMINI_ANSWERS and out["usage"] == {"input_tokens": 100, "output_tokens": 0}
    assert s1.completion_body("gemini-decision-2", "x", out["usage"])["usage"] == {"prompt_tokens": 100, "completion_tokens": 0, "total_tokens": 100}


@pytest.mark.parametrize("code", ["safety", "prohibited_content", "blocklist", "image_safety", "content_blocked"])
def test_post_system_one_explains_a_safety_block(code):
    from aiohttp import web

    async def handler(req):
        return web.json_response({"error": {"code": code, "message": "blocked by policy"}}, status=400)

    async def go():
        async with _fake_upstream(handler) as server:
            await s1.post_system_one(str(server.make_url("/v1beta/decisions")), {}, {"model": "gemini-decision", "state": "x", "questions": {}},
                                     adapter=s1.GEMINI_DECISION)

    with pytest.raises(s1.SystemOneError) as exc:
        run(go())
    assert exc.value.blocked and exc.value.status == 400
    assert str(exc.value).startswith("Gemini Decision 拒绝判断这段内容：触发了 Google 的安全拦截") and code in str(exc.value)


def test_post_system_one_keeps_other_400s_replannable():
    from aiohttp import web

    async def handler(req):
        return web.json_response({"error": {"code": 400, "message": "questions.q.criteria: need 2 options", "status": "INVALID_ARGUMENT"}}, status=400)

    async def go():
        async with _fake_upstream(handler) as server:
            await s1.post_system_one(str(server.make_url("/v1beta/decisions")), {}, {"model": "gemini-decision", "state": "x", "questions": {}},
                                     adapter=s1.GEMINI_DECISION)

    with pytest.raises(s1.SystemOneError) as exc:
        run(go())
    assert not exc.value.blocked and exc.value.status == 400
    assert str(exc.value) == "Gemini Decision 返回 HTTP 400：questions.q.criteria: need 2 options"


def _gemini_request():
    from types import SimpleNamespace

    config = SimpleNamespace(USER_AGENT_CLAUDE="", USER_AGENT_GPT="", USER_AGENT_GEMINI="halo-test-ua")
    return SimpleNamespace(state=SimpleNamespace(MODELS={}), app=SimpleNamespace(state=SimpleNamespace(config=config, MODELS={})))


def _admin():
    from types import SimpleNamespace

    return SimpleNamespace(id="admin-1", role="admin", email="a@example.com", name="admin", settings=None)


def _patch_gemini_connection(monkeypatch, base_url):
    from open_webui.routers import gemini as gemini_router

    cfg = {"prefix_id": "17d19850", "model_ids": ["gemini-decision-2"]}
    monkeypatch.setattr(gemini_router.Models, "get_model_by_id", lambda _id: None)
    monkeypatch.setattr(gemini_router, "_get_gemini_user_config", lambda _user: ([base_url], ["test-key"], {"0": cfg}))
    monkeypatch.setattr(
        gemini_router,
        "_resolve_gemini_connection_by_model_id",
        lambda *a, **k: (0, base_url, "test-key", {**cfg, "_resolved_prefix_id": "17d19850"}),
    )
    return gemini_router


def _patch_planner(monkeypatch, reply=PLANNER_REPLY, calls=None):
    from open_webui.routers import studio_prep
    from open_webui.utils import chat

    async def prep_model(request, user):
        return "gpt-chat", "gpt-chat"

    async def generate(request, payload, user):
        if calls is not None:
            calls.append(payload)
        return {"choices": [{"message": {"content": reply}}]}

    monkeypatch.setattr(studio_prep, "prep_model", prep_model)
    monkeypatch.setattr(chat, "generate_chat_completion", generate)


def test_gemini_router_hook_streams_the_judgment(monkeypatch):
    from aiohttp import web

    seen = []
    calls = []

    async def handler(req):
        seen.append({"query": dict(req.query), "headers": dict(req.headers), "body": await req.json()})
        if "x-goog-api-key" in req.headers:  # this relay only takes ?key=
            return web.json_response({"error": {"code": 401, "message": "API key not valid"}}, status=401)
        return web.json_response({"answers": JEV_RESPONSE["answers"], "usage": {"total_input_tokens": 357, "total_output_tokens": 0, "total_tokens": 357}})

    async def go():
        async with _fake_upstream(handler) as server:
            router = _patch_gemini_connection(monkeypatch, str(server.make_url("/v1beta")))
            _patch_planner(monkeypatch, calls=calls)
            response = await router.generate_chat_completion(
                _gemini_request(),
                {"model": "17d19850.gemini-decision-2", "stream": True, "messages": [{"role": "user", "content": "工单：扣了两次款"}],
                 "metadata": {}},
                user=_admin(),
            )
            return await _collect(response.body_iterator)

    events = _events(run(go()))
    assert len(seen) == 2  # header form refused with 401, then the ?key= form
    assert seen[0]["headers"]["x-goog-api-key"] == "test-key" and "key" not in seen[0]["query"]
    assert seen[1]["query"] == {"key": "test-key"} and "x-goog-api-key" not in seen[1]["headers"]
    assert seen[1]["headers"]["User-Agent"] == "halo-test-ua"
    body = seen[1]["body"]
    assert body["model"] == "gemini-decision-2" and body["input"] == "I was charged twice, refund today."
    assert body["questions"]["spam"]["criteria"] == {"true_description": "Unsolicited promotion", "false_description": "A real customer message"}
    assert calls[0]["model"] == "gpt-chat" and calls[0]["metadata"] == {"task": "jev_plan"}
    assert "Gemini Decision" in calls[0]["messages"][0]["content"]
    content = events[0]["choices"][0]["delta"]["content"]
    assert content.startswith("### Gemini Decision 的判断\n") and "| 交给哪个组 | 账单 · 把握 100% |" in content
    assert events[-1]["usage"] == {"prompt_tokens": 357, "completion_tokens": 0, "total_tokens": 357}


def test_gemini_router_hook_non_stream_and_a_safety_block(monkeypatch):
    from aiohttp import web
    from fastapi import HTTPException

    posts = []

    async def handler(req):
        posts.append(await req.json())
        return web.json_response({"error": {"code": "safety", "message": "blocked"}}, status=400)

    async def go():
        async with _fake_upstream(handler) as server:
            router = _patch_gemini_connection(monkeypatch, str(server.make_url("/v1beta")))
            _patch_planner(monkeypatch)
            await router.generate_chat_completion(
                _gemini_request(),
                {"model": "17d19850.gemini-decision-2", "stream": False, "messages": [{"role": "user", "content": "x"}]},
                user=_admin(),
            )

    with pytest.raises(HTTPException) as exc:
        run(go())
    assert exc.value.status_code == 400 and "安全拦截（safety）" in exc.value.detail
    assert len(posts) == 1  # neither re-planned nor retried with ?key=


def test_gemini_router_hook_gives_chat_tasks_to_the_text_model(monkeypatch):
    calls = []

    async def go():
        router = _patch_gemini_connection(monkeypatch, "http://127.0.0.1:9/v1beta")  # never contacted
        _patch_planner(monkeypatch, reply="标题", calls=calls)
        return await router.generate_chat_completion(
            _gemini_request(),
            {"model": "17d19850.gemini-decision-2", "stream": False, "messages": [{"role": "user", "content": "x"}],
             "metadata": {"task": "title_generation"}},
            user=_admin(),
        )

    out = run(go())
    assert out["choices"][0]["message"]["content"] == "标题"
    assert calls[0]["model"] == "gpt-chat" and calls[0]["metadata"] == {"task": "title_generation"}


def test_gemini_router_hook_answers_a_decision_request_natively(monkeypatch):
    from aiohttp import web

    seen = []

    async def handler(req):
        seen.append(await req.json())
        return web.json_response({"answers": GEMINI_ANSWERS, "usage": {"total_input_tokens": 9, "total_output_tokens": 0, "total_tokens": 9}})

    async def go():
        async with _fake_upstream(handler) as server:
            router = _patch_gemini_connection(monkeypatch, str(server.make_url("/v1beta")))
            _patch_planner(monkeypatch, calls=[])

            async def no_planner(*a):
                raise AssertionError("a decision must not draft questions")

            from open_webui.routers import studio_prep

            monkeypatch.setattr(studio_prep, "prep_model", no_planner)
            native = {"state": {"mode": "x"}, "questions": {"answer": {"type": "noul", "instructions": "?"}}}
            return await router.generate_chat_completion(
                _gemini_request(),
                {"model": "17d19850.gemini-decision-2", "stream": False, "messages": [{"role": "user", "content": "decision"}],
                 "metadata": {"task": "decision", s1.DECISION_REQUEST_KEY: native}},
                user=_admin(),
            )

    out = run(go())
    assert seen == [{"model": "gemini-decision-2", "input": '{"mode": "x"}', "questions": {"answer": {"type": "noul", "instructions": "?"}}}]
    assert out == {"object": "systemone.response", "model": "gemini-decision-2", "answers": GEMINI_ANSWERS,
                   "usage": {"input_tokens": 9, "output_tokens": 0}}


def test_gemini_decision_on_an_openai_connection_says_to_move_it(monkeypatch):
    from fastapi import HTTPException

    from open_webui.routers import openai as openai_router

    monkeypatch.setattr(openai_router.Models, "get_model_by_id", lambda _id: None)
    monkeypatch.setattr(openai_router, "_get_openai_user_config", lambda _user: (["https://relay.example/v1"], ["k"], {}))
    monkeypatch.setattr(openai_router, "_resolve_openai_connection_by_model_id", lambda *a, **k: (0, "https://relay.example/v1", "k", {}))

    with pytest.raises(HTTPException) as exc:
        run(openai_router.generate_chat_completion(
            _gemini_request(), {"model": "gemini-decision-2", "messages": [{"role": "user", "content": "你是谁"}]}, user=_admin()
        ))
    assert exc.value.status_code == 400 and exc.value.detail == s1.OPENAI_CONNECTION_HINT
    assert "Gemini 类型" in exc.value.detail
