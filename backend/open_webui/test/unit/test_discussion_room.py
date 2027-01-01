"""讨论台 engine: setup validation, prompts, stream parsing and the parallel runner."""

import asyncio
import json
import pathlib
import sys
from types import SimpleNamespace

import pytest

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.utils import discussion_room as room  # noqa: E402


def _models(*ids):
    return {model_id: {"id": model_id, "name": model_id} for model_id in ids}


def _user(role="admin"):
    return SimpleNamespace(id="u1", role=role)


def _no_exclusion(model):
    return None


def _setup(mode="roundtable", seats=("a", "b"), rounds=None, moderator=None, roles=None):
    raw = {
        "mode": mode,
        "seats": [{"model": seat, "role": (roles or {}).get(index, "")} for index, seat in enumerate(seats)],
        "rounds": rounds,
        "moderator": moderator,
    }
    return room.normalize_setup(raw, _models("a", "b", "c", "hermes", "img"), set(), _user(), _no_exclusion)


# --- setup ------------------------------------------------------------------------------------


def test_setup_needs_two_seats_and_at_most_five():
    with pytest.raises(room.DiscussError) as low:
        _setup(seats=("a",))
    assert low.value.status_code == 400
    with pytest.raises(room.DiscussError):
        _setup(seats=("a", "b", "c", "a", "b", "c"))


def test_a_smart_setup_waits_for_its_moderator_to_seat_the_table():
    setup = room.normalize_setup({"smart": True, "moderator": "c"}, _models("a", "b", "c"), set(), _user(), _no_exclusion)
    assert setup["seats"] == [] and setup["smart"] is True and setup["autoMatch"] is True
    ask = room.new_ask(question="选数据库", setup=setup, user_message_id="u", message_id="m")
    assert ask["planning"] == {"status": "waiting"} and ask["matching"] is None
    with pytest.raises(room.DiscussError):
        room.normalize_setup({"smart": True}, _models("a", "b"), set(), _user(), _no_exclusion)  # no moderator
    # a manual table never plans
    assert room.new_ask(question="q", setup=_setup(), user_message_id="u", message_id="m")["planning"] is None


def test_the_moderators_plan_keeps_known_models_and_sane_numbers():
    pool = [{"id": "conn.gpt-chat", "name": "GPT Chat", "vision": True}, {"id": "conn.deepseek", "name": "DeepSeek", "vision": False}]
    plan = room.plan_from(
        {
            "mode": "debate",
            "rounds": 9,
            "seats": [
                {"model": "conn.gpt-chat", "role": "正方", "duty": "论证收益"},
                {"model": "deepseek", "role": "反方"},
                {"model": "GPT Chat", "role": "正方"},  # the same model and role again
                {"model": "llama-404", "role": "评审"},  # not offered
            ],
            "reason": "二选一",
        },
        pool,
    )
    assert plan["mode"] == "debate" and plan["rounds"] == room.MAX_ROUNDS and plan["reason"] == "二选一"
    assert [(s["model"], s["role"]) for s in plan["seats"]] == [("conn.gpt-chat", "正方"), ("conn.deepseek", "反方")]
    assert room.plan_from({"mode": "nonsense", "seats": plan["seats"]}, pool)["mode"] == "roundtable"
    with pytest.raises(ValueError):
        room.plan_from({"seats": [{"model": "conn.gpt-chat"}]}, pool)


def test_a_plan_with_a_long_id_copied_wrong_still_finds_its_models():
    # 10-10: gpt-chat answered "modelref::deepseek::…" for "modelref::openai::…::deepseek-chat";
    # the seat was dropped and the default table sat instead. The prompt now shows short ids.
    from open_webui.utils import assistant_library as lib

    pool = [
        {"id": "gpt-chat", "name": "gpt-chat", "vision": True, "ref": "modelref::openai::personal::id:13c104eb::gpt-chat"},
        {"id": "deepseek-chat", "name": "deepseek-chat", "vision": True, "ref": "modelref::openai::personal::id:c153e2d2::deepseek-chat"},
    ]
    reply = (
        '{"mode":"compare","rounds":1,"seats":[{"model":"modelref::openai::personal::id:13c104eb::gpt-chat","role":"设定解答"},'
        '{"model":"modelref::deepseek::personal::id:c153e2d2::deepseek-chat","role":"原著核对"}],"reason":"窄问题"}\n\n'
        '````html\n<div class="hv"><style>.a{color:red}</style></div>\n````'
    )
    plan = room.plan_from(lib.parse_json_object(reply), pool)
    assert [s["model"] for s in plan["seats"]] == [pool[0]["ref"], pool[1]["ref"]]
    assert room.plan_from({"seats": [{"model": "gpt-chat"}, {"model": "deepseek-chat"}]}, pool)["seats"][1]["model"] == pool[1]["ref"]
    user = room.build_plan_messages(ask={"question": "q", "files": []}, pool=pool, history=[])[1]["content"]
    assert '"id": "deepseek-chat"' in user and "modelref::" not in user


def test_the_planning_prompt_lists_the_formats_and_the_models():
    setup = room.normalize_setup({"smart": True, "moderator": "c"}, _models("a", "b", "c"), set(), _user(), _no_exclusion)
    ask = room.new_ask(question="选数据库", setup=setup, user_message_id="u", message_id="m", files=[{"id": "f", "name": "x.png", "type": "image"}])
    system, user = (m["content"] for m in room.build_plan_messages(ask=ask, pool=[{"id": "a", "name": "A", "vision": True}], history=[]))
    assert all(key in system for key in room.MODES) and "vision" in system
    assert "选数据库" in user and '"id": "a"' in user and "1 image(s)" in user


def test_setup_rejects_excluded_models_with_their_reason():
    def excluded(model):
        return "Hermes 不参加讨论" if model["id"] == "hermes" else None

    with pytest.raises(room.DiscussError) as err:
        room.normalize_setup({"seats": ["a", "hermes"]}, _models("a", "hermes"), set(), _user(), excluded)
    assert "Hermes" in err.value.detail
    with pytest.raises(room.DiscussError):
        room.normalize_setup(
            {"seats": ["a", "b"], "moderator": "hermes"}, _models("a", "b", "hermes"), set(), _user(), excluded
        )


def test_setup_defaults_and_clamps():
    setup = _setup(rounds=99)
    assert setup["mode"] == "roundtable"
    assert setup["rounds"] == room.MAX_ROUNDS
    assert setup["moderator"] == {"model": "a", "name": "a", "vision": True}  # first seat by default
    assert [seat["id"] for seat in setup["seats"]] == ["s1", "s2"]
    assert _setup(mode="nonsense")["mode"] == "roundtable"
    assert _setup(mode="review", rounds=4)["rounds"] == 2  # answer + review, always


def test_debate_fills_sides_and_duplicate_models_are_told_apart():
    setup = _setup(mode="debate", seats=("a", "a"))
    assert [seat["role"] for seat in setup["seats"]] == ["正方", "反方"]
    assert [seat["label"] for seat in setup["seats"]] == ["a·正方", "a·反方"]
    plain = _setup(seats=("a", "a", "b"))
    assert [seat["label"] for seat in plain["seats"]] == ["a #1", "a #2", "b"]


def test_custom_roles_are_kept_and_trimmed():
    setup = _setup(roles={0: "产品经理" * 20})
    assert setup["seats"][0]["role"] == ("产品经理" * 20)[: room.ROLE_MAX_CHARS]


# --- prompts ----------------------------------------------------------------------------------


def _ask(setup, question="如何选数据库？"):
    return room.new_ask(question=question, setup=setup, user_message_id="u-1", message_id="m-1")


def _done(ask, round_index, seat, content):
    ask["turns"].append({"id": f"r{round_index}-{seat}", "round": round_index, "seat": seat, "status": "done", "content": content})


def test_round_one_is_independent_and_later_rounds_see_the_transcript():
    setup = _setup()
    ask = _ask(setup)
    first = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=1, history=[])
    assert first[0]["role"] == "system" and "Simplified Chinese" in first[0]["content"]
    assert "independent answer" in first[1]["content"]
    assert "Discussion so far" not in first[1]["content"]

    _done(ask, 1, "s1", "用 Postgres")
    _done(ask, 1, "s2", "用 SQLite")
    ask["turns"].append({"id": "r1-x", "round": 1, "seat": "s2", "status": "error", "content": "half"})
    second = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=2, history=[])
    text = second[1]["content"]
    assert "### a\n用 Postgres" in text and "### b\n用 SQLite" in text
    assert "half" not in text  # failed turns are not evidence


def test_review_round_two_is_anonymous():
    setup = _setup(mode="review", seats=("a", "b", "c"))
    ask = _ask(setup)
    for seat, content in (("s1", "答案甲"), ("s2", "答案乙"), ("s3", "答案丙")):
        _done(ask, 1, seat, content)
    text = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][1], round_index=2, history=[])[1]["content"]
    assert "### Your own answer\n答案乙" in text
    assert "### Answer A\n答案甲" in text and "### Answer B\n答案丙" in text
    assert "### a" not in text and "### c" not in text
    assert "score from 1 to 10" in text


@pytest.mark.parametrize("line,scores", [
    ("评分：A 8，B 6", {"s1": 8, "s3": 6}),
    ("**评分：** A：8 分；B：6.5 分", {"s1": 8, "s3": 6.5}),
    ("Scores: A 8/10, B 10/10.", {"s1": 8, "s3": 10}),
    ("打分：A（7），B（9）", {"s1": 7, "s3": 9}),
    ("`评分：A 9，B 7`", {"s1": 9, "s3": 7}),  # in the marks it was shown in
    ("评分：A 8，C 9，B 12", {"s1": 8}),  # no answer C, and nothing is worth 12
])
def test_a_reviews_score_line_is_taken_out_and_kept_by_seat(line, scores):
    letters = room.review_letters([{"id": "s1"}, {"id": "s2"}, {"id": "s3"}], "s2")
    assert letters == {"s1": "A", "s3": "B"}
    body = "A 的论据更全，评分：见最后。\nB 漏了备份。"
    assert room.take_scores(f"{body}\n\n{line}\n", letters) == (body, scores)


def test_a_review_without_scores_is_left_alone():
    letters = {"s1": "A"}
    assert room.take_scores("A 说得对，给 8 分。", letters) == ("A 说得对，给 8 分。", {})
    assert room.take_scores("评分：都不错", letters) == ("评分：都不错", {})
    assert room.take_scores("", letters) == ("", {})


def test_the_moderator_is_told_who_the_letters_are_and_gets_the_scores_by_name():
    setup = _setup(mode="review", seats=("a", "b", "c"), moderator="c")
    script = {"a": [["A1"], ["A 好。\n\n评分：A 8，B 5"]], "b": [["B1"], ["都行。\n\n评分：A 6，B 7"]], "c": [["C1"], ["没有分数"], ["## 结论\n好"]]}
    live, _, calls, _ = _live(setup, script)
    asyncio.run(live.run())
    second = [t for t in live.ask["turns"] if t["round"] == 2]
    # A is b for the first reviewer and a for the second
    assert [t.get("scores") for t in second] == [{"s2": 8, "s3": 5}, {"s1": 6, "s3": 7}, None]
    assert second[0]["content"] == "A 好。"
    asked = calls[3][1]
    assert "`评分：A 8，B 6`" in asked[1]["content"] and "评分" not in str(calls[0][1])
    told = calls[-1][1][1]["content"]
    assert "- a: A = b, B = c; scores given: b 8, c 5" in told
    assert "- b: A = a, B = c; scores given: a 6, c 7" in told and "- c: A = a, B = b\n" in told + "\n"
    # no other format has letters
    assert "letters" not in room.build_conclusion_messages(setup=_setup(), ask=_ask(_setup()), history=[])[1]["content"]


def test_interjections_reach_later_rounds_and_the_moderator():
    setup = _setup()
    ask = _ask(setup)
    _done(ask, 1, "s1", "x")
    ask["interjections"].append({"text": "预算只有 100 元", "afterRound": 1})
    in_round_one = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=1, history=[])
    in_round_two = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=2, history=[])
    assert "预算只有 100 元" not in in_round_one[1]["content"]
    assert "预算只有 100 元" in in_round_two[1]["content"]
    conclusion = room.build_conclusion_messages(setup=setup, ask=ask, history=[])
    assert "预算只有 100 元" in conclusion[1]["content"]


def test_follow_ups_carry_earlier_conclusions():
    setup = _setup()
    ask = _ask(setup, "那备份呢？")
    messages = room.build_turn_messages(
        setup=setup, ask=ask, seat=setup["seats"][0], round_index=1,
        history=[{"question": "如何选数据库？", "conclusion": "## 结论\n用 Postgres"}],
    )
    assert "Earlier question: 如何选数据库？" in messages[1]["content"]
    assert "用 Postgres" in messages[1]["content"]


def test_conclusion_headings_follow_the_question_language():
    setup = _setup()
    zh = room.build_conclusion_messages(setup=setup, ask=_ask(setup), history=[])[0]["content"]
    assert "## 结论" in zh and "## 分歧" in zh and "## 各方立场" in zh
    en = room.build_conclusion_messages(setup=setup, ask=_ask(setup, "Which database?"), history=[])[0]["content"]
    assert "## Conclusion" in en and "## Disagreements" in en


def test_parse_conclusion_sections_and_answer():
    content = "## 结论\n用 Postgres。\n\n## 共识\n- 要备份\n## 分歧\n- 无"
    sections = room.parse_conclusion_sections(content)
    assert [s["title"] for s in sections] == ["结论", "共识", "分歧"]
    assert room.conclusion_answer(content) == "用 Postgres。"
    assert room.conclusion_answer("没有标题的回答") == "没有标题的回答"


# --- streams ----------------------------------------------------------------------------------


class _Stream:
    def __init__(self, chunks, delay=0.0):
        self.chunks = chunks
        self.delay = delay

    @property
    def body_iterator(self):
        async def gen():
            for chunk in self.chunks:
                if self.delay:
                    await asyncio.sleep(self.delay)
                yield chunk

        return gen()


def _sse(*items):
    out = []
    for item in items:
        if isinstance(item, str):
            out.append(f'data: {json.dumps({"choices": [{"delta": {"content": item}}]}, ensure_ascii=False)}\n\n')
        else:
            out.append(f"data: {json.dumps(item, ensure_ascii=False)}\n\n")
    out.append("data: [DONE]\n\n")
    return out


def _collect(response):
    async def run():
        return [item async for item in room.iterate_completion(response)]

    return asyncio.run(run())


def test_iterate_completion_reads_sse_split_across_chunks():
    raw = "".join(_sse("你好", {"choices": [{"delta": {"reasoning_content": "想"}}]}, "世界", {"usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5}}))
    pieces = [raw[i : i + 7].encode() for i in range(0, len(raw), 7)]
    items = _collect(_Stream(pieces))
    assert ("content", "你好") in items and ("content", "世界") in items
    assert ("reasoning", "想") in items
    assert ("usage", {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5}) in items


def test_iterate_completion_raises_on_an_error_chunk_and_reads_plain_dicts():
    with pytest.raises(ValueError, match="quota"):
        _collect(_Stream(_sse("a", {"error": {"message": "quota exceeded"}})))
    assert _collect({"choices": [{"message": {"content": "整段"}}]}) == [("content", "整段")]
    with pytest.raises(ValueError):
        _collect({"detail": "Model not found"})


def _served_responses_stream(events, consume):
    """A real aiohttp session streaming Responses events from a local server, wrapped the
    way routers/openai.py hands it on: converted to Chat Completions SSE in a
    StreamingResponse whose BackgroundTask closes the aiohttp response and session
    (cleanup_response). Returns what ``consume`` returned, then whether the session and the
    response ended up closed."""
    import aiohttp
    from aiohttp import web
    from aiohttp.test_utils import TestServer
    from starlette.background import BackgroundTask
    from starlette.responses import StreamingResponse

    from open_webui.utils.openai_responses import (
        iter_responses_events,
        responses_events_to_chat_completions_sse,
    )

    async def upstream(request):
        reply = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await reply.prepare(request)
        for event in events:
            await reply.write(f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode())
        await reply.write_eof()
        return reply

    async def run():
        app = web.Application()
        app.router.add_post("/v1/responses", upstream)
        server = TestServer(app)
        await server.start_server()
        session = aiohttp.ClientSession()
        try:
            r = await session.post(server.make_url("/v1/responses"))

            async def cleanup_response():  # routers/openai.py
                r.close()
                await session.close()

            response = StreamingResponse(
                responses_events_to_chat_completions_sse(
                    iter_responses_events(r.content.iter_any(), content_type=r.headers["Content-Type"]),
                    model_id="gpt-chat",
                ),
                media_type="text/event-stream",
                background=BackgroundTask(cleanup_response),
            )
            outcome = await consume(response)
            del response
            for _ in range(5):  # a generator left by a caller is closed by the loop's finalizer
                await asyncio.sleep(0)
            return outcome, session.closed, r.closed
        finally:
            if not session.closed:
                await session.close()
            await server.close()

    return asyncio.run(run())


_RESPONSES_EVENTS = [
    {"type": "response.created", "response": {"id": "r1"}},
    {"type": "response.output_text.delta", "delta": "你好"},
    {"type": "response.output_text.delta", "delta": "世界"},
    {"type": "response.completed", "response": {"id": "r1", "usage": {"input_tokens": 3, "output_tokens": 2, "total_tokens": 5}}},
]


def test_iterate_completion_closes_the_upstream_session_when_the_stream_ends():
    async def read_all(response):
        return [item async for item in room.iterate_completion(response)]

    items, session_closed, response_closed = _served_responses_stream(_RESPONSES_EVENTS, read_all)
    # Same output as before: the text and the usage.
    assert [part for kind, part in items if kind == "content"] == ["你好", "世界"]
    assert any(kind == "usage" for kind, _ in items)
    assert session_closed and response_closed


def test_iterate_completion_closes_the_upstream_session_when_the_caller_stops_early():
    async def first_part(response):
        async for kind, part in room.iterate_completion(response):
            if kind == "content":
                return part

    first, session_closed, response_closed = _served_responses_stream(_RESPONSES_EVENTS, first_part)
    assert first == "你好"
    assert session_closed and response_closed


def test_iterate_completion_closes_the_upstream_session_on_an_error():
    async def read_all(response):
        with pytest.raises(room.UpstreamError, match="quota"):
            async for _ in room.iterate_completion(response):
                pass
        return True

    events = [_RESPONSES_EVENTS[0], {"error": {"message": "quota exceeded"}}]
    done, session_closed, response_closed = _served_responses_stream(events, read_all)
    assert done and session_closed and response_closed


def test_release_upstream_stream_runs_the_background_task_but_keeps_a_cancellation():
    class Body:
        def __init__(self, error):
            self.error = error

        async def aclose(self):
            raise self.error

    async def run(body_error, background_error=None):
        ran = []

        async def background():
            ran.append(True)
            if background_error is not None:
                raise background_error

        response = SimpleNamespace(background=background)
        try:
            await room.release_upstream_stream(response, Body(body_error))
            outcome = "returned"
        except asyncio.CancelledError:
            outcome = "cancelled"
        return outcome, ran, response.background

    # A failed close or release is only logged; the BackgroundTask still ran once.
    assert asyncio.run(run(RuntimeError("boom"), RuntimeError("late"))) == ("returned", [True], None)
    # Cancelled while closing the body: the session is still released, and the
    # cancellation reaches the caller.
    assert asyncio.run(run(asyncio.CancelledError())) == ("cancelled", [True], None)
    assert asyncio.run(run(RuntimeError("boom"), asyncio.CancelledError())) == ("cancelled", [True], None)


def test_strip_think():
    assert room.strip_think("<think>先想想</think>答案") == "答案"
    assert room.strip_think("<think>还在想") == ""


# --- runner -----------------------------------------------------------------------------------


def _live(setup, replies, *, delay=0.0, persist=None, after_done=None, signoff=False, glance=False, clarify=False):
    """replies: model -> list of streams/exceptions, consumed in call order."""
    events, calls, saved = [], [], []
    queues = {model: list(items) for model, items in replies.items()}

    async def emit(event):
        events.append(event)

    async def call_model(model, messages):
        calls.append((model, messages))
        item = queues[model].pop(0)
        if isinstance(item, Exception):
            raise item
        return _Stream(_sse(*item), delay=delay) if isinstance(item, list) else item

    live = room.LiveDiscussion(
        chat_id="c1",
        user_id="u1",
        setup=setup,
        ask=_ask(setup),
        history=[],
        emit=emit,
        call_model=call_model,
        persist=persist or (lambda ask: saved.append(json.loads(json.dumps(ask)))),
        after_done=after_done,
        retry_delays=(0, 0, 0),
        stand_in_delays=(0,),
        signoff=signoff,
        glance=glance,
        clarify=clarify,
    )
    return live, events, calls, saved


def test_a_discussion_runs_rounds_in_parallel_then_concludes():
    setup = _setup(rounds=2, moderator="c")
    done_hook = []

    async def after_done(ask):
        done_hook.append(ask["status"])

    live, events, calls, saved = _live(
        setup,
        {"a": [["A1"], ["A2"]], "b": [["B", "1"], ["B2"]], "c": [["## 结论\n", "好"]]},
        after_done=after_done,
    )
    asyncio.run(live.run())
    ask = live.ask
    assert ask["status"] == "done"
    assert [(t["id"], t["status"], t["content"]) for t in ask["turns"]] == [
        ("r1-s1", "done", "A1"), ("r1-s2", "done", "B1"), ("r2-s1", "done", "A2"), ("r2-s2", "done", "B2"),
    ]
    assert ask["conclusion"]["status"] == "done" and ask["conclusion"]["content"] == "## 结论\n好"
    assert [model for model, _ in calls] == ["a", "b", "a", "b", "c"]
    kinds = [event["data"]["kind"] for event in events]
    assert kinds[0] == "state" and kinds[-1] == "end" and "delta" in kinds and "turn" in kinds
    versions = [event["data"]["v"] for event in events]
    assert versions == sorted(versions)
    assert saved[-1]["status"] == "done"
    assert done_hook == ["done"]
    assert "c1" not in room.LIVE


def test_a_failing_seat_sits_out_and_the_rest_goes_on():
    setup = _setup(rounds=1)  # the moderator is seat a's model: it fails as a seat, then concludes
    live, events, calls, saved = _live(
        setup, {"a": [RuntimeError("model refused"), ["## 结论\n只有 b 的观点"]], "b": [["B1"]]}
    )
    asyncio.run(live.run())
    statuses = {t["id"]: (t["status"], t.get("error")) for t in live.ask["turns"]}
    assert statuses["r1-s1"] == ("error", "model refused")
    assert statuses["r1-s2"] == ("done", None)
    assert live.ask["status"] == "done"


def test_when_every_seat_fails_round_one_the_question_errors():
    setup = _setup(rounds=2)
    live, events, calls, saved = _live(setup, {"a": [RuntimeError("down")], "b": [RuntimeError("down")]})
    asyncio.run(live.run())
    assert live.ask["status"] == "error"
    assert "第一轮" in live.ask["error"]
    assert events[-1]["data"] == {**events[-1]["data"], "kind": "end", "status": "error"}


def test_stopping_marks_running_turns_stopped():
    setup = _setup(rounds=2)
    live, events, calls, saved = _live(setup, {"a": [["x"] * 50], "b": [["y"] * 50]}, delay=0.02)

    async def scenario():
        task = asyncio.create_task(live.run())
        await asyncio.sleep(0.1)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass

    asyncio.run(scenario())
    assert live.ask["status"] == "stopped"
    assert {t["status"] for t in live.ask["turns"]} == {"stopped"}
    assert saved[-1]["status"] == "stopped"


def test_conclude_only_and_continue_from_a_round():
    setup = _setup(rounds=1)
    live, events, calls, saved = _live(setup, {"a": [["## 结论\n总结"]]})
    _done(live.ask, 1, "s1", "x")
    live.conclude_only = True
    asyncio.run(live.run())
    assert [model for model, _ in calls] == ["a"]
    assert live.ask["status"] == "done"

    live2, _, calls2, _ = _live(setup, {"a": [["A2"], ["## 结论\n新"]], "b": [["B2"]]})
    _done(live2.ask, 1, "s1", "x")
    _done(live2.ask, 1, "s2", "y")
    live2.ask["conclusion"] = {"status": "done", "content": "## 结论\n旧", "model": "a", "name": "a"}
    live2.ask["rounds"] = 2
    live2.from_round = 2
    asyncio.run(live2.run())
    assert [t["id"] for t in live2.ask["turns"]] == ["r1-s1", "r1-s2", "r2-s1", "r2-s2"]
    assert live2.ask["previousConclusions"][0]["content"] == "## 结论\n旧"
    assert live2.ask["conclusion"]["content"] == "## 结论\n新"


def test_queue_delta_appends_and_replaces():
    setup = _setup()
    live, *_ = _live(setup, {})
    live.queue_delta("t", 0, "ab")
    live.queue_delta("t", 2, "cd")
    assert live.pending["t"] == {"t": "t", "o": 0, "x": "abcd"}
    live.queue_delta("t", 1, "Z")
    assert live.pending["t"] == {"t": "t", "o": 0, "x": "aZ"}
    live.queue_delta("t", 0, "new")
    assert live.pending["t"] == {"t": "t", "o": 0, "x": "new"}


def test_summary_meta_previews_the_answer():
    setup = _setup()
    ask = _ask(setup)
    ask["conclusion"]["content"] = "## 结论\n**用 Postgres**，因为……\n## 共识\n- x"
    ask["status"] = "done"
    meta = room.summary_meta(setup, [ask])
    assert meta["status"] == "done" and meta["asks"] == 1
    assert meta["preview"].startswith("用 Postgres")
    assert [seat["name"] for seat in meta["seats"]] == ["a", "b"]


def test_sections_drop_the_separators_between_them():
    content = "## 结论\n用 Postgres。\n\n---\n\n## 共识\n- 要备份\n\n***\n## 分歧\n- 无\n---"
    sections = room.parse_conclusion_sections(content)
    assert [s["body"] for s in sections] == ["用 Postgres。", "- 要备份", "- 无"]


def test_previews_are_plain_text_without_stray_spaces():
    setup = _setup()
    ask = _ask(setup)
    ask["conclusion"]["content"] = "## 结论\n对多数人而言，**手机 App 是更好的选择**。\n- 看 [文档](http://x) 和 `代码`"
    meta = room.summary_meta(setup, [ask])
    assert meta["preview"] == "对多数人而言，手机 App 是更好的选择。 看 文档 和 代码"


# --- research & retry --------------------------------------------------------------------------


def test_research_runs_first_and_every_prompt_carries_the_numbered_notes():
    raw = {"mode": "roundtable", "seats": ["a", "b"], "rounds": 1, "research": True}
    setup = room.normalize_setup(raw, _models("a", "b"), set(), _user(), _no_exclusion)
    assert setup["research"] is True
    live, events, calls, saved = _live(setup, {"a": [["A1"], ["## 结论\n见 [1]"]], "b": [["B1"]]})
    assert live.ask["research"]["status"] == "waiting"
    searched = []

    async def search(question, history):
        searched.append(question)
        long = "Postgres 是一个开源关系数据库。" * 10
        return {
            "queries": ["postgres vs mongodb"],
            "docs": [
                {"url": "https://a.example", "title": "A", "content": long},
                {"url": "https://a.example", "title": "A again", "content": long},
                {"url": "https://b.example", "title": "B", "content": "too short"},
                {"url": "https://c.example", "title": "", "content": long},
            ],
        }

    live.search = search
    asyncio.run(live.run())
    research = live.ask["research"]
    assert searched == ["如何选数据库？"]
    assert research["status"] == "done" and research["queries"] == ["postgres vs mongodb"]
    assert [(s["n"], s["url"]) for s in research["sources"]] == [(1, "https://a.example"), (2, "https://c.example")]
    assert research["sources"][1]["title"] == "https://c.example"
    turn_prompt = calls[0][1][1]["content"]
    assert "[1] A — https://a.example" in turn_prompt and "Cite them as [n]" in turn_prompt
    assert "Beyond the research notes you cannot browse" in calls[0][1][0]["content"]
    moderator = calls[-1][1]
    assert "[2]" in moderator[1]["content"] and "Keep the [n] citations" in moderator[0]["content"]
    assert live.ask["status"] == "done"


def test_a_failed_search_does_not_stop_the_discussion():
    setup = room.normalize_setup({"seats": ["a", "b"], "rounds": 1, "research": True}, _models("a", "b"), set(), _user(), _no_exclusion)
    live, events, calls, saved = _live(setup, {"a": [["A1"], ["## 结论\nok"]], "b": [["B1"]]})

    async def search(question, history):
        raise RuntimeError("smart search down")

    live.search = search
    asyncio.run(live.run())
    assert live.ask["research"]["status"] == "error" and "smart search down" in live.ask["research"]["error"]
    assert "Research notes" not in calls[0][1][1]["content"]
    assert live.ask["status"] == "done"


@pytest.mark.parametrize(("smart", "match_fails"), [(False, False), (False, True), (True, False)])
def test_discussion_gathers_evidence_during_planning_and_matching(smart, match_fails):
    async def scenario():
        models = _models("a", "b", "c")
        settings = {"moderator": "c", "rounds": 1, "research": True, "localInspect": True, "autoMatch": True}
        staffed = room.normalize_setup({**settings, "seats": ["a", "b"]}, models, set(), _user(), _no_exclusion)
        setup = room.normalize_setup({**settings, "smart": True}, models, set(), _user(), _no_exclusion) if smart else staffed
        live, events, calls, saved = _live(setup, {"a": [["A1"]], "b": [["B1"]], "c": [["## 结论\n见 [1]"]]})
        search_started = asyncio.Event()
        inspect_started = asyncio.Event()
        match_finished = asyncio.Event()
        emit = live.emit

        async def watch_state(event):
            await emit(event)
            matching = (event["data"].get("ask") or {}).get("matching") or {}
            if matching.get("status") in {"done", "error"}:
                match_finished.set()

        async def plan(ask):
            await search_started.wait()
            await inspect_started.wait()
            assert ask["research"]["status"] == "running" and ask["localInspect"]["status"] == "running"
            return {"setup": staffed, "reason": "数据库评估"}

        async def match(ask):
            await search_started.wait()
            await inspect_started.wait()
            assert ask["research"]["status"] == "running" and ask["localInspect"]["status"] == "running"
            if match_fails:
                raise RuntimeError("matching unavailable")
            return {"duties": {"s1": "成本分析"}}

        async def search(question, history):
            search_started.set()
            await match_finished.wait()
            return {"queries": ["数据库"], "docs": [{"url": "https://db.example", "title": "DB", "content": "数据库资料" * 40}]}

        async def inspect(question, history):
            inspect_started.set()
            await match_finished.wait()
            return {"summary": "本机证据"}

        live.emit, live.plan, live.match, live.search, live.inspect = watch_state, plan, match, search, inspect
        await asyncio.wait_for(live.run(), 2)
        ask = live.ask
        assert ask["status"] == "done" and ask["research"]["status"] == "done" and ask["localInspect"]["status"] == "done"
        assert ask["research"]["startedAt"] <= ask["matching"]["endedAt"]
        assert ask["localInspect"]["startedAt"] <= ask["matching"]["endedAt"]
        assert [turn["seat"] for turn in ask["turns"]] == ["s1", "s2"]
        assert "[1] DB — https://db.example" in calls[0][1][1]["content"]
        if smart:
            assert ask["planning"]["status"] == "done"
            assert ask["research"]["startedAt"] <= ask["planning"]["endedAt"]
            assert ask["localInspect"]["startedAt"] <= ask["planning"]["endedAt"]
        if match_fails:
            assert ask["matching"]["status"] == "error" and "matching unavailable" in ask["matching"]["error"]
        else:
            assert ask["matching"]["status"] == "done" and ask["seats"][0]["duty"] == "成本分析"

    asyncio.run(scenario())


@pytest.mark.parametrize("stop_during", ["matching", "evidence"])
def test_discussion_stop_waits_for_evidence_tasks_before_saving(stop_during):
    async def scenario():
        raw = {"seats": ["a", "b"], "rounds": 1, "research": True, "localInspect": True, "autoMatch": True}
        setup = room.normalize_setup(raw, _models("a", "b"), set(), _user(), _no_exclusion)
        live, events, calls, saved = _live(setup, {})
        searching, inspecting, waiting_to_stop = asyncio.Event(), asyncio.Event(), asyncio.Event()
        finish_cleanup = asyncio.Event()
        cleaning = [asyncio.Event(), asyncio.Event()]
        cleaned, cleaned_at_save = [], []
        save = live.persist

        def persist(ask):
            save(ask)
            if ask["status"] == "stopped":
                cleaned_at_save.append(set(cleaned))

        async def match(ask):
            await searching.wait()
            await inspecting.wait()
            if stop_during == "matching":
                waiting_to_stop.set()
                await asyncio.Event().wait()
            return {}

        async def emit(event):
            matching = (event["data"].get("ask") or {}).get("matching") or {}
            if stop_during == "evidence" and matching.get("status") == "done":
                waiting_to_stop.set()

        async def wait_and_clean(stage):
            try:
                await asyncio.Event().wait()
            finally:
                cleaning[stage].set()
                await finish_cleanup.wait()
                cleaned.append(stage)

        async def search(question, history):
            searching.set()
            await wait_and_clean(0)

        async def inspect(question, history):
            inspecting.set()
            await wait_and_clean(1)

        live.match, live.emit, live.search, live.inspect, live.persist = match, emit, search, inspect, persist
        room.start_live(live)
        await asyncio.wait_for(waiting_to_stop.wait(), 2)
        stop = asyncio.create_task(room.stop_live(live.chat_id))
        try:
            await asyncio.wait_for(asyncio.gather(*(event.wait() for event in cleaning)), 2)
            assert live.ask["endedAt"] is None and live.chat_id in room.LIVE
            stop_again = asyncio.create_task(room.stop_live(live.chat_id))
            completed, _ = await asyncio.wait({stop, stop_again}, timeout=0.02, return_when=asyncio.FIRST_COMPLETED)
            assert not completed
        finally:
            finish_cleanup.set()
        assert await asyncio.wait_for(asyncio.gather(stop, stop_again), 2) == [True, True]
        assert live.chat_id not in room.LIVE and not calls
        assert saved[-1]["status"] == "stopped" and cleaned_at_save == [{0, 1}]
        assert saved[-1]["matching"]["status"] == ("stopped" if stop_during == "matching" else "done")
        assert saved[-1]["research"]["status"] == saved[-1]["localInspect"]["status"] == "stopped"

    asyncio.run(scenario())


def test_discussion_resume_clears_stale_research_and_streams_progress_with_note():
    async def scenario():
        setup = room.normalize_setup({"seats": ["a", "b"], "rounds": 1, "research": True}, _models("a", "b"), set(), _user(), _no_exclusion)
        live, events, calls, saved = _live(setup, {"a": [["A1"], ["## 结论\n见 [1]"]], "b": [["B1"]]})
        live.resume = True
        live.ask["research"].update({"status": "stopped", "queries": ["旧搜索词"], "found": 9, "note": "旧说明", "endedAt": 1})

        async def search(question, history, **kwargs):
            on_progress = kwargs["on_progress"]
            await on_progress({"queries": ["", "数据库"]})
            await on_progress({"found": 2})
            await on_progress({"found": 2})
            return {
                "queries": ["数据库"], "note": " 部分说明 " * 50,
                "docs": [{"url": "https://db.example", "title": "DB", "content": "数据库资料" * 40}],
            }

        live.search = search
        await asyncio.wait_for(live.run(), 2)
        states = [event["data"]["ask"]["research"] for event in events if event["data"]["kind"] == "state"]
        progress = [state for state in states if state["status"] == "running"]
        assert [(state["queries"], state["found"]) for state in progress] == [([], 0), (["数据库"], 0), (["数据库"], 2)]
        assert all(state["note"] is None and state["endedAt"] is None for state in progress)
        assert live.ask["status"] == "done"
        assert saved[-1]["research"]["status"] == "done" and saved[-1]["research"]["found"] == 2
        assert saved[-1]["research"]["note"] == (" 部分说明 " * 50).strip()[:120]

    asyncio.run(scenario())


def test_no_research_unless_asked():
    setup = _setup(rounds=1)
    assert setup["research"] is False
    assert _ask(setup)["research"] is None


def test_retry_runs_one_turn_then_concludes_again():
    setup = _setup(rounds=1)
    live, events, calls, saved = _live(setup, {"b": [["B 重试成功"]], "a": [["## 结论\n新"]]})
    _done(live.ask, 1, "s1", "A1")
    live.ask["turns"].append({"id": "r1-s2", "round": 1, "seat": "s2", "status": "error", "content": "", "error": "429"})
    live.ask["conclusion"] = {"status": "done", "content": "## 结论\n旧", "model": "a", "name": "a"}
    live.retry_turn = "r1-s2"
    asyncio.run(live.run())
    assert [model for model, _ in calls] == ["b", "a"]
    turn = live.ask["turns"][1]
    assert (turn["status"], turn["content"], turn.get("error")) == ("done", "B 重试成功", None)
    assert live.ask["conclusion"]["content"] == "## 结论\n新"
    assert live.ask["previousConclusions"][0]["content"] == "## 结论\n旧"
    assert live.ask["status"] == "done"


# --- self-repair ---------------------------------------------------------------------------------


RATE_LIMIT = "Your requests to gpt-6-astra for gpt-6-astra in eastus2 have exceeded token rate limit."


def test_passing_failures_are_told_apart_from_lasting_ones():
    assert room.transient_reason(ValueError(RATE_LIMIT)) == "限流"
    assert room.transient_reason(room.UpstreamError("slow down", 429)) == "限流"
    assert room.transient_reason(RuntimeError("503 Service Unavailable")) == "上游繁忙"
    assert room.transient_reason(ConnectionResetError("Connection reset by peer")) == "连接中断"
    assert room.transient_reason(ValueError("模型返回了空内容")) == "空回复"
    assert room.transient_reason(RuntimeError("model refused")) is None
    assert room.transient_reason(ValueError("You exceeded your current quota: insufficient_quota")) is None
    assert room.transient_reason(asyncio.TimeoutError()) is None
    assert room.retry_wait(ValueError("Please retry after 30 seconds."), 8) == 31
    assert room.retry_wait(ValueError("Please retry after 600 seconds."), 8) == room.RETRY_MAX_WAIT
    assert room.retry_wait(ValueError(RATE_LIMIT), 20) == 20


def test_a_rate_limited_turn_waits_and_tries_again():
    setup = _setup(rounds=1, moderator="c")
    live, events, calls, saved = _live(
        setup, {"a": [ValueError(RATE_LIMIT), ["A1"]], "b": [["B1"]], "c": [["## 结论\n好"]]}
    )
    asyncio.run(live.run())
    turn = live.ask["turns"][0]
    assert (turn["status"], turn["content"], turn.get("retry")) == ("done", "A1", None)
    assert [model for model, _ in calls].count("a") == 2
    waits = [e["data"]["turn"]["retry"] for e in events if e["data"]["kind"] == "turn" and e["data"]["turn"].get("retry")]
    assert waits and waits[0]["reason"] == "限流" and waits[0]["n"] == 1 and waits[0]["of"] == 3
    assert live.ask["status"] == "done"


def test_a_turn_gives_up_after_its_retries():
    setup = _setup(rounds=1, moderator="c")
    live, events, calls, saved = _live(
        setup, {"a": [ValueError(RATE_LIMIT)] * 4, "b": [["B1"]], "c": [["## 结论\n好"]]}
    )
    asyncio.run(live.run())
    turn = live.ask["turns"][0]
    assert turn["status"] == "error" and "rate limit" in turn["error"] and turn.get("retry") is None
    assert [model for model, _ in calls].count("a") == 4
    assert live.ask["status"] == "done"  # the rest of the table still reaches a conclusion


def test_a_moderator_that_stays_rate_limited_hands_the_conclusion_to_a_seat():
    setup = _setup(rounds=1, moderator="c")
    live, events, calls, saved = _live(
        setup,
        {"a": [["A1"], ["## 结论\n由 a 代写"]], "b": [["B1"]], "c": [ValueError(RATE_LIMIT)] * 4},
    )
    asyncio.run(live.run())
    conclusion = live.ask["conclusion"]
    assert live.ask["status"] == "done"
    assert conclusion["content"] == "## 结论\n由 a 代写"
    assert (conclusion["model"], conclusion["name"]) == ("a", "a")
    assert conclusion["standIn"]["for"] == "c" and conclusion["standIn"]["reason"] == "限流"
    assert [model for model, _ in calls][-5:] == ["c", "c", "c", "c", "a"]
    # the stand-in writes the moderator's conclusion, with the whole transcript
    assert calls[-1][1][0]["content"].startswith("You moderated")


def test_the_conclusion_errors_only_when_every_writer_fails():
    setup = _setup(rounds=1, moderator="c")
    live, events, calls, saved = _live(
        setup,
        {"a": [["A1"], RuntimeError("a refused")], "b": [["B1"], RuntimeError("b refused")], "c": [RuntimeError("c refused")]},
    )
    asyncio.run(live.run())
    assert live.ask["status"] == "error" and live.ask["error"] == "c refused"
    assert live.ask["conclusion"]["status"] == "error"


def test_resume_reruns_the_unfinished_round_then_the_rest():
    setup = _setup(rounds=2, moderator="c")
    live, events, calls, saved = _live(
        setup, {"a": [["A1 again"], ["A2"]], "b": [["B2"]], "c": [["## 结论\n续上了"]]}
    )
    live.ask["turns"] = [
        {"id": "r1-s1", "round": 1, "seat": "s1", "status": "error", "content": "", "error": "rate limit"},
        {"id": "r1-s2", "round": 1, "seat": "s2", "status": "done", "content": "B1"},
    ]
    live.ask["status"] = "running"
    live.resume = True
    asyncio.run(live.run())
    assert [(t["id"], t["status"], t["content"]) for t in live.ask["turns"]] == [
        ("r1-s1", "done", "A1 again"), ("r1-s2", "done", "B1"), ("r2-s1", "done", "A2"), ("r2-s2", "done", "B2"),
    ]
    assert [model for model, _ in calls] == ["a", "a", "b", "c"]
    assert live.ask["status"] == "done" and live.ask["conclusion"]["content"] == "## 结论\n续上了"


def test_resume_after_a_failed_conclusion_only_writes_the_conclusion():
    setup = _setup(rounds=1, moderator="c")
    live, events, calls, saved = _live(setup, {"c": [["## 结论\n补上"]]})
    _done(live.ask, 1, "s1", "A1")
    _done(live.ask, 1, "s2", "B1")
    live.ask["conclusion"] = {"status": "error", "content": "", "model": "c", "name": "c", "error": RATE_LIMIT}
    live.resume = True
    asyncio.run(live.run())
    assert [model for model, _ in calls] == ["c"]
    assert live.ask["status"] == "done"


# --- attachments --------------------------------------------------------------------------------


def test_seats_know_whether_their_model_reads_images():
    models = {
        "a": {"id": "a", "name": "a"},
        "blind": {"id": "blind", "name": "blind", "info": {"meta": {"capabilities": {"vision": False}}}},
    }
    setup = room.normalize_setup({"seats": ["a", "blind"], "moderator": "blind"}, models, set(), _user(), _no_exclusion)
    assert [seat["vision"] for seat in setup["seats"]] == [True, False]
    assert setup["moderator"]["vision"] is False


def test_images_go_to_seeing_seats_in_round_one_and_documents_to_everyone():
    models = {
        "a": {"id": "a", "name": "a"},
        "blind": {"id": "blind", "name": "blind", "info": {"meta": {"capabilities": {"vision": False}}}},
    }
    setup = room.normalize_setup({"seats": ["a", "blind"], "rounds": 2, "moderator": "a"}, models, set(), _user(), _no_exclusion)
    ask = room.new_ask(
        question="哪张图的配色好？",
        setup=setup,
        user_message_id="u",
        message_id="m",
        files=[
            {"id": "f1", "name": "a.png", "type": "image"},
            {"id": "f2", "name": "方案.docx", "type": "file", "text": "预算 10 万"},
        ],
    )
    images = ["data:image/png;base64,AAA"]
    seeing = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=1, history=[], images=images)
    content = seeing[1]["content"]
    assert isinstance(content, list) and content[1] == {"type": "image_url", "image_url": {"url": images[0]}}
    assert "Attached file «方案.docx»:\n预算 10 万" in content[0]["text"]
    assert "included with this message" in content[0]["text"]
    blind = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][1], round_index=1, history=[], images=images)
    assert isinstance(blind[1]["content"], str) and "cannot see" in blind[1]["content"]
    later = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=2, history=[], images=images)
    assert isinstance(later[1]["content"], str) and "shown to everyone in round 1" in later[1]["content"]
    conclusion = room.build_conclusion_messages(setup=setup, ask=ask, history=[], images=images)
    assert isinstance(conclusion[1]["content"], list)


def test_a_seat_that_rejects_images_speaks_again_without_them():
    setup = room.normalize_setup({"seats": ["a", "b"], "rounds": 1, "moderator": "a"}, _models("a", "b"), set(), _user(), _no_exclusion)
    events, calls = [], []

    async def emit(event):
        events.append(event)

    async def call_model(model, messages):
        calls.append((model, messages))
        if isinstance(messages[1]["content"], list) and model == "b":
            raise RuntimeError("Unsupported content type: image_url")
        reply = "## 结论\n好" if messages[0]["content"].startswith("You moderated") else f"{model} 看了"
        return {"choices": [{"message": {"content": reply}}]}

    live = room.LiveDiscussion(
        chat_id="c-img", user_id="u1", setup=setup,
        ask=room.new_ask(question="图里是什么？", setup=setup, user_message_id="u", message_id="m", files=[{"id": "f", "name": "x.png", "type": "image"}]),
        history=[], emit=emit, call_model=call_model, persist=lambda ask: None, images=["data:image/png;base64,AA"],
    )
    asyncio.run(live.run())
    turns = {t["seat"]: t for t in live.ask["turns"]}
    assert turns["s1"]["status"] == "done" and not turns["s1"].get("imagesDropped")
    assert turns["s2"]["status"] == "done" and turns["s2"]["imagesDropped"] is True
    b_calls = [m for model, m in calls if model == "b"]
    assert isinstance(b_calls[0][1]["content"], list) and isinstance(b_calls[1][1]["content"], str)
    assert "cannot see" in b_calls[1][1]["content"]
    assert live.ask["status"] == "done"


def test_compare_is_one_independent_round_and_the_moderator_compares():
    setup = _setup(mode="compare", rounds=3)
    assert setup["rounds"] == 1
    ask = room.new_ask(question="Q", setup=setup, user_message_id="u", message_id="m")
    assert ask["rounds"] == 1
    turn = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=1, history=[])
    assert "will not see them" in turn[1]["content"]
    conclusion = room.build_conclusion_messages(setup=setup, ask=ask, history=[])
    assert "how the answers differ" in conclusion[0]["content"]


def test_a_discussion_started_from_a_chat_carries_it_as_background():
    assert room.clean_context(None) is None
    assert room.clean_context({"text": "   "}) is None
    context = room.clean_context({"text": "用户：去哪玩？\n助手：杭州", "title": "旅行", "chat_id": "../etc"})
    assert context == {"text": "用户：去哪玩？\n助手：杭州", "title": "旅行", "chatId": None}
    assert room.clean_context({"text": "x" * 20000, "chat_id": "c-1"})["chatId"] == "c-1"
    assert len(room.clean_context({"text": "x" * 20000})["text"]) == room.CONTEXT_MAX_CHARS

    setup = _setup()
    ask = room.new_ask(question="预算够吗？", setup=setup, user_message_id="u", message_id="m", context=context)
    turn = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=1, history=[])[1]["content"]
    assert "earlier conversation «旅行»" in turn and "助手：杭州" in turn
    assert turn.index("Background") < turn.index("User question")
    conclusion = room.build_conclusion_messages(setup=setup, ask=ask, history=[])[1]["content"]
    assert "助手：杭州" in conclusion
    # without one, nothing is added
    plain = room.new_ask(question="预算够吗？", setup=setup, user_message_id="u", message_id="m")
    assert "Background" not in room.build_turn_messages(setup=setup, ask=plain, seat=setup["seats"][0], round_index=1, history=[])[1]["content"]


def test_take_lookup_only_reads_a_last_line():
    assert room.take_lookup("观点一\n\n补查：postgres 18 发布日期") == ("观点一", "postgres 18 发布日期")
    assert room.take_lookup("Point\n**Lookup:** `pg 18 release date`") == ("Point", "pg 18 release date")
    assert room.take_lookup("我们需要补查：这个说法") == ("我们需要补查：这个说法", None)  # not its own line
    assert room.take_lookup("补查：只有这一行") == ("补查：只有这一行", None)  # nothing would be left
    assert room.take_lookup("补查：开头\n后面还有话") == ("补查：开头\n后面还有话", None)  # not the last line
    assert room.take_lookup("观点\n补查：--budget deep") == ("观点", "budget deep")  # never a CLI option


def _research_setup(rounds=2):
    raw = {"mode": "roundtable", "seats": ["a", "b"], "rounds": rounds, "research": True, "moderator": "c"}
    return room.normalize_setup(raw, _models("a", "b", "c"), set(), _user(), _no_exclusion)


def _one_page_search(url="https://a.example"):
    async def search(question, history):
        return {"queries": ["postgres"], "docs": [{"url": url, "title": "A", "content": "Postgres 是一个开源关系数据库。" * 10}]}

    return search


def test_a_seat_asks_one_lookup_and_the_notes_grow_before_the_next_round():
    setup = _research_setup(rounds=3)
    live, events, calls, saved = _live(
        setup,
        {
            "a": [["A1\n\n补查：postgres 18 发布日期"], ["A2\n补查：再查一次"], ["A3"]],
            "b": [["B1\n补查：postgres 18 发布日期"], ["B2"], ["B3"]],
            "c": [["## 结论\n见 [2]"]],
        },
    )
    live.search = _one_page_search()
    looked = []

    async def lookup(queries):
        looked.append(list(queries))
        return {"queries": queries, "docs": [
            {"url": "https://a.example", "title": "A dup", "content": "x" * 200},  # already a note
            {"url": "https://pg.example", "title": "PG 18", "content": "PostgreSQL 18 发布于 2025 年 9 月。" * 6},
        ]}

    live.lookup = lookup
    asyncio.run(live.run())
    ask = live.ask
    turns = {t["id"]: t for t in ask["turns"]}
    # both seats were offered the 补查 in round 1; both asked the same thing: searched once
    assert "补查: <search keywords>" in calls[0][1][0]["content"] and "补查: <search keywords>" in calls[1][1][0]["content"]
    assert looked == [["postgres 18 发布日期"]]
    assert turns["r1-s1"]["content"] == "A1" and turns["r1-s1"]["lookup"] == {"query": "postgres 18 发布日期", "status": "done", "added": 1}
    assert turns["r1-s2"]["lookup"]["status"] == "done"
    # seat a already used its 补查: not offered again, its second request is dropped (and taken off the text)
    round2_a = next(m for model, m in calls[2:] if model == "a")
    assert "<search keywords>" not in round2_a[0]["content"]
    assert turns["r2-s1"]["content"] == "A2" and "lookup" not in turns["r2-s1"]
    # the new page joins the notes as [2] for round 2 and the conclusion
    research = ask["research"]
    assert [(s["n"], s["url"]) for s in research["sources"]] == [(1, "https://a.example"), (2, "https://pg.example")]
    assert research["lookups"][0]["round"] == 1 and research["lookups"][0]["added"] == 1
    assert "[2] PG 18 — https://pg.example" in round2_a[1]["content"]
    assert "[2] PG 18" in calls[-1][1][1]["content"]
    # the last round offers no 补查
    round3 = [m for model, m in calls if model in {"a", "b"}][-2:]
    assert all("<search keywords>" not in m[0]["content"] for m in round3)
    assert ask["status"] == "done"


def test_a_failed_lookup_leaves_the_discussion_going():
    setup = _research_setup(rounds=2)
    live, events, calls, saved = _live(setup, {"a": [["A1\n补查：x"], ["A2"]], "b": [["B1"], ["B2"]], "c": [["## 结论\nok"]]})
    live.search = _one_page_search()

    async def lookup(queries):
        raise RuntimeError("engine down")

    live.lookup = lookup
    asyncio.run(live.run())
    assert live.ask["research"]["lookups"][0]["status"] == "error" and "engine down" in live.ask["research"]["lookups"][0]["error"]
    assert len(live.ask["research"]["sources"]) == 1 and live.ask["status"] == "done"


def test_a_skipped_search_tells_the_seats_they_cannot_browse():
    setup = _research_setup(rounds=1)
    live, events, calls, saved = _live(setup, {"a": [["A1"]], "b": [["B1"]], "c": [["## 结论\nok"]]})

    async def search(question, history):
        return {"queries": [], "docs": [], "skipped": True}

    live.search = search
    asyncio.run(live.run())
    assert live.ask["research"]["status"] == "skipped"
    assert "You cannot browse the web" in calls[0][1][0]["content"]


def test_seats_whose_model_searches_itself_are_offered_it():
    setup = _research_setup(rounds=1)
    live, events, calls, saved = _live(setup, {"a": [["A1"]], "b": [["B1"]], "c": [["## 结论\nok"]]})
    live.search = _one_page_search()
    plain = live.call_model
    browsed = []

    async def call_model(model, messages, browse=False):
        browsed.append((model, browse))
        return await plain(model, messages)

    async def browsers(ask):
        return {"a"}

    live.call_model = call_model
    live.browsers = browsers
    asyncio.run(live.run())
    assert sorted(browsed) == [("a", True), ("b", False), ("c", False)]  # never the conclusion
    by_model = {model: m for model, m in calls}
    assert "You can search the web yourself" in by_model["a"][0]["content"]
    assert "Beyond the research notes you cannot browse" in by_model["b"][0]["content"]

    # no research for the question: nobody searches
    plain_setup = _setup(rounds=1, moderator="c")
    live, events, calls, saved = _live(plain_setup, {"a": [["A1"]], "b": [["B1"]], "c": [["## 结论\nok"]]})
    asked = []

    async def browsers_never(ask):
        asked.append(ask)
        return {"a"}

    live.browsers = browsers_never
    asyncio.run(live.run())
    assert asked == [] and live.browse == set()


def test_a_failed_native_search_is_remembered_across_restarts(tmp_path, monkeypatch):
    from open_webui.utils import mode_chats

    path = tmp_path / "cache" / "native_search_failed.json"
    monkeypatch.setattr(mode_chats, "_native_failed_path", lambda: path)
    monkeypatch.setattr(mode_chats, "NATIVE_SEARCH_FAILED", {})
    monkeypatch.setattr(mode_chats, "_native_failed_loaded", False)
    mode_chats.native_search_failed("relay.some-model")
    assert path.exists()
    # a new process: nothing in memory until the file is read
    monkeypatch.setattr(mode_chats, "NATIVE_SEARCH_FAILED", {})
    monkeypatch.setattr(mode_chats, "_native_failed_loaded", False)
    mode_chats._load_native_failed()
    assert "relay.some-model" in mode_chats.NATIVE_SEARCH_FAILED


def test_a_seat_whose_own_search_fails_speaks_again_without_it():
    from open_webui.utils import mode_chats

    mode_chats.NATIVE_SEARCH_FAILED.clear()
    setup = _research_setup(rounds=2)
    live, events, calls, saved = _live(setup, {"a": [["A1"], ["A2"]], "b": [["B1"], ["B2"]], "c": [["## 结论\nok"]]})
    live.search = _one_page_search()
    plain = live.call_model
    browsed = []

    async def call_model(model, messages, browse=False):
        browsed.append((model, browse))
        if browse:
            raise RuntimeError("Responses API upstream error (503)")
        return await plain(model, messages)

    async def browsers(ask):
        return {"a"}

    live.call_model = call_model
    live.browsers = browsers
    asyncio.run(live.run())
    turns = {t["id"]: t for t in live.ask["turns"]}
    assert turns["r1-s1"]["status"] == "done" and turns["r1-s1"]["content"] == "A1"
    # tried once with it, then without, and not offered again in round 2
    assert [b for m, b in browsed if m == "a"] == [True, False, False]
    assert "a" in mode_chats.NATIVE_SEARCH_FAILED and live.browse == set()
    assert live.ask["status"] == "done"
    mode_chats.NATIVE_SEARCH_FAILED.clear()


# --- 立场 / adaptive rounds / 参与者复核 ----------------------------------------------------------


def test_take_stance_reads_the_last_stance_line():
    assert room.take_stance("观点……\n立场：同意 — 用 Postgres") == {"kind": "agree", "text": "用 Postgres"}
    assert room.take_stance("**立场：有保留** —— 备份要另说")["kind"] == "partial"
    assert room.take_stance("立场: 不同意，SQLite 足够")["kind"] == "disagree"
    assert room.take_stance("立场：反对\n补查：x")["kind"] == "disagree"
    assert room.take_stance("Stance: partly agree - backups")["kind"] == "partial"
    assert room.take_stance("Stance: disagree")["kind"] == "disagree"
    assert room.take_stance("先说立场：同意\n后来\n立场：反对 — 改主意了")["kind"] == "disagree"
    assert room.take_stance("我同意 b 的看法") is None
    assert room.take_stance("## 各方立场：同意") is None


def test_only_later_roundtable_rounds_ask_for_a_stance():
    setup = _setup(rounds=3)
    ask = _ask(setup)
    _done(ask, 1, "s1", "x")
    _done(ask, 1, "s2", "y")
    first = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=1, history=[])
    second = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=2, history=[])
    assert "立场：同意 / 有保留 / 反对" not in first[0]["content"]
    assert "立场：同意 / 有保留 / 反对" in second[0]["content"] and "do not agree just to end" in second[0]["content"]
    debate = _setup(mode="debate", rounds=3)
    later = room.build_turn_messages(setup=debate, ask=_ask(debate), seat=debate["seats"][0], round_index=2, history=[])
    assert "立场：同意" not in later[0]["content"]


def test_a_roundtable_ends_early_when_everyone_agrees():
    setup = _setup(rounds=3, moderator="c")
    live, events, calls, saved = _live(
        setup,
        {
            "a": [["A1"], ["A2\n立场：同意 — 用 Postgres"]],
            "b": [["B1"], ["B2\n**立场：同意**"]],
            "c": [["## 结论\n用 Postgres"]],
        },
    )
    asyncio.run(live.run())
    ask = live.ask
    assert ask["status"] == "done"
    assert [t["id"] for t in ask["turns"]] == ["r1-s1", "r1-s2", "r2-s1", "r2-s2"]
    assert ask["adapt"] == {"kind": "early", "round": 2, "planned": 3} and ask["rounds"] == 2
    assert ask["turns"][2]["stance"] == {"kind": "agree", "text": "用 Postgres"}
    assert "stance" not in ask["turns"][0]
    # the moderator hears where everyone stands, in their own words
    conclusion_prompt = calls[-1][1]
    assert "Final stances:" in conclusion_prompt[1]["content"] and "同意 — 用 Postgres" in conclusion_prompt[1]["content"]
    assert "positions must agree with them" in conclusion_prompt[0]["content"]


def test_a_roundtable_that_agrees_at_once_is_concluded_without_a_second_round():
    setup = _setup(rounds=2, moderator="c")
    look = '```json\n{"agree": true, "why": "都选 Postgres，差别只在备份方式", "points": ["不该出现"]}\n```'
    live, events, calls, saved = _live(
        setup, {"a": [["A1"]], "b": [["B1"]], "c": [[look], ["## 结论\n用 Postgres"]]}, glance=True
    )
    asyncio.run(live.run())
    ask = live.ask
    assert ask["status"] == "done" and [t["id"] for t in ask["turns"]] == ["r1-s1", "r1-s2"]
    assert ask["adapt"] == {"kind": "agreed", "round": 1, "planned": 2, "reason": "都选 Postgres，差别只在备份方式"}
    assert ask["rounds"] == 1 and ask["glance"]["points"] == []
    assert [model for model, _ in calls] == ["a", "b", "c", "c"]
    assert "A1" in calls[2][1][1]["content"] and "B1" in calls[2][1][1]["content"]


def test_a_raised_card_gets_the_round_it_was_promised_even_when_everyone_agrees():
    setup = _setup(rounds=3, moderator="c")
    script = {
        "a": [["A1"], ["A2\n立场：同意"], ["A3\n立场：同意"]],
        "b": [["B1"], ["B2\n立场：同意"], ["B3\n立场：同意"]],
        "c": [["## 结论\n好"]],
    }
    note = {"text": "对 a 第 2 轮的发言：没说服我", "afterRound": 2, "at": 1}
    for raised, rounds in (({}, 2), ({"turnId": "r2-a", "card": "doubt"}, 3)):
        live, _, calls, _ = _live(setup, script)
        live.ask["interjections"] = [{**note, **raised}]
        asyncio.run(live.run())
        assert live.ask["round"] == rounds, raised
        # the next round has it, and the moderator in any case
        assert ("没说服我" in str(calls[4])) and "没说服我" in str(calls[-1])


SEATS = [
    {"id": "s1", "model": "m1", "name": "gpt-5", "label": "gpt-5", "role": ""},
    {"id": "s2", "model": "m2", "name": "gpt-5.5", "label": "gpt-5.5", "role": "架构师"},
    {"id": "s3", "model": "m3", "name": "claude", "label": "claude·怀疑派", "role": "怀疑派"},
]


@pytest.mark.parametrize("line,best", [
    ("最佳：gpt-5", "s1"),
    ("**最佳：** gpt-5.5（架构师）", "s2"),
    ("最佳: GPT-5.5，因为它给了数字", "s2"),
    ("> 最佳：「claude·怀疑派」。", "s3"),
    ("Best: claude", "s3"),
    ("最佳：分不出", "tie"),
    ("Best: tie", "tie"),
    ("「最佳：gpt-5.5（架构师）」", "s2"),  # in the quotes it was shown in
    ("`最佳：分不出`", "tie"),
    ("最佳：那个说得最全的", None),
    ("最佳：gpt-5.5 和 claude", "s2"),  # the longer name of two
])
def test_the_best_line_is_taken_out_and_read(line, best):
    body = "## 结论\n用 Postgres。最佳：不是这里\n\n## 下一步\n- 备份"
    assert room.take_best(f"{body}\n\n{line}\n", SEATS) == (body, best)


def test_a_conclusion_without_the_best_line_is_left_alone():
    body = "## 结论\n最佳：gpt-5 在中间提到\n\n## 下一步\n- 备份"
    assert room.take_best(body, SEATS) == (body, None)
    assert room.take_best("", SEATS) == ("", None)


def test_only_a_blind_question_asks_the_moderator_for_the_best_answer():
    script = {"a": [["A1"]], "b": [["B1"]], "c": [["## 结论\n好\n\n最佳：b"]]}
    setup = _setup(mode="compare", rounds=1, moderator="c")
    live, _, calls, _ = _live(setup, script)
    asyncio.run(live.run())
    # as it always was: nothing asked for, nothing taken out
    assert "最佳" not in str(calls[-1]) and live.ask["conclusion"]["content"].endswith("最佳：b") and "best" not in live.ask["conclusion"]
    live, _, calls, _ = _live(setup, script)
    live.ask["blind"] = True
    asyncio.run(live.run())
    assert "`最佳：名字`" in calls[-1][1][1]["content"]
    assert live.ask["conclusion"]["content"] == "## 结论\n好" and live.ask["conclusion"]["best"] == "s2"


@pytest.mark.parametrize("line,winner", [
    ("胜方：正方", "pro"),
    ("**胜方：** 反方，因为它给了数字。", "con"),
    ("Winner: tie", "tie"),
    ("胜方：分不出", "tie"),
    ("「胜方：反方」", "con"),
    ("**`胜方：正方`**", "pro"),
    ("胜方：正方和反方各有道理", None),
])
def test_the_winner_line_of_a_debate_is_taken_out_and_read(line, winner):
    body = "## 结论\n看规模。胜方：不是这里\n\n## 下一步\n- 试一周"
    assert room.take_winner(f"{body}\n\n{line}\n") == (body, winner)
    assert room.take_winner(body) == (body, None)


def test_only_a_debate_with_two_sides_is_asked_who_won():
    script = {"a": [["A1"]], "b": [["B1"]], "c": [["## 结论\n看规模\n\n胜方：反方"]]}
    live, _, calls, _ = _live(_setup(mode="debate", rounds=1, moderator="c"), script)
    asyncio.run(live.run())
    assert "`胜方：正方`" in calls[-1][1][1]["content"]
    assert live.ask["conclusion"]["content"] == "## 结论\n看规模" and live.ask["conclusion"]["winner"] == "con"
    renamed = _setup(mode="debate", rounds=1, moderator="c", roles={0: "保守派", 1: "激进派"})
    for setup in (renamed, _setup(rounds=1, moderator="c")):
        live, _, calls, _ = _live(setup, script)
        asyncio.run(live.run())
        assert "胜方" not in str(calls[-1]) and "winner" not in live.ask["conclusion"]


def test_a_second_round_is_about_the_points_the_moderator_found_open():
    setup = _setup(rounds=2, moderator="c")
    look = '{"agree": false, "why": "规模估计不同", "points": ["a 说要上集群，b 说单机够用", "备份谁来做", "三", "四"]}'
    live, _, calls, _ = _live(
        setup, {"a": [["A1"], ["A2"]], "b": [["B1"], ["B2"]], "c": [[look], ["## 结论\n好"]]}, glance=True
    )
    asyncio.run(live.run())
    ask = live.ask
    assert [t["round"] for t in ask["turns"]] == [1, 1, 2, 2] and not ask.get("adapt")
    assert ask["glance"]["points"] == ["a 说要上集群，b 说单机够用", "备份谁来做", "三"]
    second = calls[3][1][1]["content"]
    assert "Discuss only these" in second and "1. a 说要上集群，b 说单机够用" in second


def test_the_look_at_round_one_never_holds_a_discussion_up():
    setup = _setup(rounds=2, moderator="c")
    script = {"a": [["A1"], ["A2"]], "b": [["B1"], ["B2"]]}
    # it could not be read: the rounds go on as planned
    live, _, _, _ = _live(setup, {**script, "c": [["看起来差不多"], ["## 结论\n好"]]}, glance=True)
    asyncio.run(live.run())
    assert live.ask["status"] == "done" and len(live.ask["turns"]) == 4 and live.ask["glance"]["status"] == "error"
    assert "Discuss only these" not in str(room.build_turn_messages(setup=setup, ask=live.ask, seat=setup["seats"][0], round_index=2, history=[]))
    # the user said something during round 1: the next round has it to answer, no look
    live, _, calls, _ = _live(setup, {**script, "c": [["## 结论\n好"]]}, glance=True)
    live.ask["interjections"] = [{"text": "预算只有 5000", "afterRound": 1}]
    asyncio.run(live.run())
    assert [model for model, _ in calls] == ["a", "b", "a", "b", "c"] and not live.ask.get("glance")
    # one planned round, or a format of its own: nothing to look for
    for other in (_setup(rounds=1, moderator="c"), _setup(mode="brainstorm", rounds=2, moderator="c")):
        live, _, calls, _ = _live(other, {**script, "c": [["## 结论\n好"]]}, glance=True)
        asyncio.run(live.run())
        assert not live.ask.get("glance")


def test_one_more_round_when_the_last_one_still_has_an_objection_but_only_once():
    setup = _setup(rounds=2, moderator="c")
    live, events, calls, saved = _live(
        setup,
        {
            "a": [["A1"], ["A2\n立场：反对 — 规模估错了"], ["A3\n立场：反对 — 还是不行"]],
            "b": [["B1"], ["B2\n立场：有保留"], ["B3\n立场：同意"]],
            "c": [["## 结论\n两说"]],
        },
    )
    asyncio.run(live.run())
    ask = live.ask
    assert ask["status"] == "done"
    assert [t["round"] for t in ask["turns"]] == [1, 1, 2, 2, 3, 3]
    assert ask["adapt"] == {"kind": "extra", "round": 3, "planned": 2} and ask["rounds"] == 3
    assert [model for model, _ in calls] == ["a", "b", "a", "b", "a", "b", "c"]


def test_no_early_end_while_a_seat_failed_or_gave_no_stance_and_none_when_asked_for_one_round():
    setup = _setup(rounds=3, moderator="c")
    live, _, calls, _ = _live(
        setup,
        {"a": [["A1"], ["A2\n立场：同意"], ["A3"]], "b": [["B1"], ["B2 没写立场"], ["B3"]], "c": [["## 结论\n好"]]},
    )
    asyncio.run(live.run())
    assert len(live.ask["turns"]) == 6 and not live.ask.get("adapt")

    live2, _, _, _ = _live(setup, {"a": [["A2\n立场：反对"]], "b": [["B2\n立场：反对"]], "c": [["## 结论\n好"]]})
    _done(live2.ask, 1, "s1", "x")
    _done(live2.ask, 1, "s2", "y")
    live2.ask["rounds"] = 2
    live2.from_round = 2
    live2.adapt_rounds = False  # 「再讨论一轮」: exactly the one round asked for
    asyncio.run(live2.run())
    assert [t["round"] for t in live2.ask["turns"]] == [1, 1, 2, 2] and not live2.ask.get("adapt")


def test_take_signoff():
    assert room.take_signoff("确认") == ("ok", "")
    assert room.take_signoff("Confirmed") == ("ok", "")
    assert room.take_signoff("异议：我说的是 SQLite 适合单机，不是不适合") == ("objection", "我说的是 SQLite 适合单机，不是不适合")
    assert room.take_signoff("**Objection:** the price is wrong") == ("objection", "the price is wrong")
    assert room.take_signoff("异议：无") == ("ok", "")
    assert room.take_signoff("<think>想想</think>确认，无异议。") == ("ok", "")
    assert room.take_signoff("我觉得还行吧")[0] == "unclear"


def test_every_seat_checks_the_conclusion_and_objections_go_under_it():
    setup = _setup(rounds=1, moderator="c")
    live, events, calls, saved = _live(
        setup,
        {
            "a": [["A1"], ["异议：我推荐的是 Postgres 15，不是 MySQL", {"usage": {"total_tokens": 7}}]],
            "b": [["B1"], ["确认"]],
            "c": [["## 结论\n用 MySQL\n## 各方立场\n- **a** — MySQL"]],
        },
        signoff=True,
    )
    asyncio.run(live.run())
    ask = live.ask
    assert ask["status"] == "done"
    assert [model for model, _ in calls] == ["a", "b", "c", "a", "b"]
    check = calls[3][1]
    assert "Check it for two things only" in check[0]["content"] and '"a"' in check[0]["content"]
    assert "Your last turn:\nA1" in check[1]["content"] and "用 MySQL" in check[1]["content"]
    signoff = ask["signoff"]
    assert signoff["status"] == "done"
    assert [(i["seat"], i["status"]) for i in signoff["items"]] == [("s1", "objection"), ("s2", "ok")]
    assert ask["conclusion"]["content"].endswith("## 参与者复核\n- **a**：我推荐的是 Postgres 15，不是 MySQL")
    assert ask["usage"]["total_tokens"] >= 7
    # what the chat keeps carries the objection too
    assert "参与者复核" in saved[-1]["conclusion"]["content"]
    assert [s["title"] for s in room.parse_conclusion_sections(ask["conclusion"]["content"])][-1] == "参与者复核"


def test_a_failing_check_is_left_out_and_nothing_is_added_when_all_confirm():
    setup = _setup(rounds=1, moderator="c")
    live, _, _, _ = _live(
        setup, {"a": [["A1"], RuntimeError("down")], "b": [["B1"], ["确认"]], "c": [["## 结论\n好"]]}, signoff=True
    )
    asyncio.run(live.run())
    assert live.ask["status"] == "done"
    assert live.ask["conclusion"]["content"] == "## 结论\n好"
    assert [(i["status"]) for i in live.ask["signoff"]["items"]] == ["error", "ok"]


def test_a_stand_in_does_not_check_what_it_wrote():
    setup = _setup(rounds=1, moderator="c")
    live, _, calls, _ = _live(
        setup,
        {"a": [["A1"], ["## 结论\n代写"]], "b": [["B1"], ["确认"]], "c": [RuntimeError("model refused")]},
        signoff=True,
    )
    asyncio.run(live.run())
    assert live.ask["conclusion"]["standIn"] and live.ask["conclusion"]["model"] == "a"
    assert [i["seat"] for i in live.ask["signoff"]["items"]] == ["s2"]


def test_resume_during_the_check_keeps_the_conclusion():
    setup = _setup(rounds=1, moderator="c")
    live, _, calls, _ = _live(setup, {"a": [["确认"]], "b": [["异议：漏了备份"]]}, signoff=True)
    _done(live.ask, 1, "s1", "x")
    _done(live.ask, 1, "s2", "y")
    live.ask["conclusion"].update({"status": "done", "content": "## 结论\n好", "model": "c", "name": "c"})
    live.ask["signoff"] = {"status": "stopped", "items": []}
    live.ask["status"] = "stopped"
    live.resume = True
    asyncio.run(live.run())
    assert [model for model, _ in calls] == ["a", "b"]
    assert live.ask["previousConclusions"] == []
    assert live.ask["conclusion"]["content"] == "## 结论\n好\n\n## 参与者复核\n- **b**：漏了备份"
    assert live.ask["status"] == "done"


def test_resume_during_the_check_hands_the_conclusion_over_again_and_the_objections_follow():
    # the process died after handedOver was saved: nobody knows whether the report arrived
    setup = _setup(rounds=1, moderator="c")
    order = []

    async def after_done(ask):
        order.append(("out", ask["conclusion"]["content"]))

    async def after_signoff(ask, written, section):
        order.append(("more", written, section))

    live, _, _, _ = _live(
        setup, {"a": [["确认"]], "b": [["异议：漏了备份"]]}, signoff=True, after_done=after_done, delay=0.01
    )
    live.after_signoff = after_signoff
    _done(live.ask, 1, "s1", "x")
    _done(live.ask, 1, "s2", "y")
    live.ask["conclusion"].update({"status": "done", "content": "## 结论\n好", "model": "c", "name": "c"})
    live.ask.update({"signoff": {"status": "running", "items": []}, "handedOver": True, "status": "stopped"})
    live.resume = True
    asyncio.run(live.run())
    assert order == [("out", "## 结论\n好"), ("more", "## 结论\n好", "## 参与者复核\n- **b**：漏了备份")]


def test_the_check_is_on_unless_turned_off(monkeypatch):
    monkeypatch.delenv(room.SIGNOFF_ENV, raising=False)
    assert room.signoff_enabled() is True
    monkeypatch.setenv(room.SIGNOFF_ENV, "0")
    assert room.signoff_enabled() is False


def test_every_seat_and_the_moderator_read_the_related_notes():
    setup = _setup()
    notes = [{"n": 1, "path": "项目/数据库.md", "title": "数据库", "excerpt": "我们用 Postgres 16。"}]
    ask = room.new_ask(question="如何选数据库？", setup=setup, user_message_id="u", message_id="m", notes=notes)
    turn = room.build_turn_messages(setup=setup, ask=ask, seat=setup["seats"][0], round_index=1, history=[])[1]["content"]
    assert "《数据库》" in turn and "我们用 Postgres 16。" in turn
    conclusion = room.build_conclusion_messages(setup=setup, ask=ask, history=[])[1]["content"]
    assert "我们用 Postgres 16。" in conclusion
    assert "knowledge base" not in room.build_turn_messages(setup=setup, ask=_ask(setup), seat=setup["seats"][0], round_index=1, history=[])[1]["content"]


# --- 开聊前先问一句 (LiveDiscussion._run_clarify) ----------------------------------------------------

BUDGET = {"q": "预算大概多少？", "options": ["1000 以内", "1000-3000", "3000 以上"], "usual": 1}


def test_the_questions_before_the_start_are_few_and_have_options():
    asked = room.clarify_from({"ask": [BUDGET, {"q": "没有选项"}, {"q": "只有一个", "options": ["是", "是"]},
                                       {"q": "给谁用？", "options": ["自己", "老人"], "usual": 9}, BUDGET]})
    assert [(q["id"], q["text"], q["usual"]) for q in asked] == [("q1", "预算大概多少？", 1), ("q2", "给谁用？", 0)]
    for nothing in ({"ask": []}, {}, [], None, {"ask": "x"}):
        assert room.clarify_from(nothing) == []


def test_an_answer_reaches_the_turns_after_it_and_an_open_question_is_assumed():
    setup = _setup(rounds=2, moderator="c")
    asked = json.dumps({"ask": [BUDGET, {"q": "给谁用？", "options": ["自己", "老人"], "usual": 0}]}, ensure_ascii=False)
    live, events, calls, _ = _live(
        setup, {"a": [["A1"], ["A2"]], "b": [["B1"], ["B2"]], "c": [[asked], ["## 结论\n买 X"]]}, clarify=True
    )

    async def after_round(index):
        assert room.answer_clarify(live.ask, "q1", 2) and not room.answer_clarify(live.ask, "q1", 7)

    live._after_round = after_round
    asyncio.run(live.run())
    assert live.ask["status"] == "done" and live.ask["clarify"]["questions"][0]["answer"] == 2
    turns = [m[-1]["content"] for model, m in calls if model == "a"]
    assert "预算大概多少？ → 3000 以上" not in turns[0] and "预算大概多少？ → 3000 以上" in turns[1]
    assert "给谁用？ → assume: 自己 (could also be: 老人)" in turns[1]
    system, user = (part["content"] for part in calls[-1][1])
    assert "按这样的情况说的" in system and "3000 以上" in user and "assume: 自己" in user
    assert any((e["data"].get("ask") or {}).get("clarify", {}).get("questions") for e in events if e["data"]["kind"] == "state")


def test_nothing_waits_for_the_questions():
    """No question, a broken answer, a slow moderator: the discussion goes on as it did."""
    setup = _setup(rounds=1, moderator="c")
    for reply in (['{"ask": []}'], ["看不懂"], RuntimeError("down")):
        live, _, calls, _ = _live(setup, {"a": [["A1"]], "b": [["B1"]], "c": [reply, ["## 结论\n好"]]}, clarify=True)
        asyncio.run(live.run())
        assert live.ask["status"] == "done" and room.clarify_questions(live.ask) == []
        assert "按这样的情况说的" not in calls[-1][1][0]["content"]

    live, _, _, _ = _live(setup, {"a": [["A1"]], "b": [["B1"]], "c": [["## 结论\n好"]]}, clarify=True)
    first, real = [], live.call_model

    async def slow(model, messages):
        if model == "c" and not first:
            first.append(1)
            await asyncio.sleep(30)
        return await real(model, messages)

    live.call_model = slow
    asyncio.run(asyncio.wait_for(live.run(), 5))
    assert live.ask["status"] == "done" and live.ask["clarify"]["status"] == "skipped"


def test_a_critique_asks_nothing_first():
    ask = room.new_ask(question="看看", setup=_setup(), user_message_id="u", message_id="m",
                       critique={"text": "回答", "model": "x", "messageId": "r"})
    assert "clarify" not in ask


# --- the user's saved memories (LiveDiscussion._run_recall) ------------------------------------------


def test_saved_memories_reach_everyone_at_the_table_and_nothing_waits_long_for_them(monkeypatch):
    setup = _setup(rounds=1, moderator="c")
    live, _, calls, saved = _live(setup, {"a": [["A1"]], "b": [["B1"]], "c": [['{"ask": []}'], ["## 结论\n好"]]}, clarify=True)

    async def recall(question):
        await asyncio.sleep(0.02)
        assert question == live.ask["question"]
        return [{"id": "m1", "text": "不吃辣", "pinned": True}]

    live.recall = recall
    asyncio.run(live.run())
    assert live.ask["memories"][0]["text"] == "不吃辣" and saved[-1]["memories"]
    # the participants, the moderator's question before the start and the conclusion
    assert len(calls) == 4 and all("- 不吃辣" in messages[-1]["content"] for _, messages in calls)

    monkeypatch.setattr(room, "RECALL_TIMEOUT_SECONDS", 0.01)
    live, _, calls, _ = _live(setup, {"a": [["A1"]], "b": [["B1"]], "c": [["## 结论\n好"]]})
    live.recall = lambda question: asyncio.sleep(5)
    asyncio.run(asyncio.wait_for(live.run(), 3))
    assert live.ask["status"] == "done" and live.ask["memories"] == []
    assert not any("What is known about the user" in messages[-1]["content"] for _, messages in calls)


def test_a_failure_has_its_own_hook_and_a_stop_has_none():
    ended = []

    async def hook(ask):
        ended.append(ask["status"])

    setup = _setup(rounds=1, moderator="c")
    live, _, _, _ = _live(setup, {"a": [ValueError("bad")] * 9, "b": [ValueError("bad")] * 9, "c": []}, after_done=hook)
    live.after_failed = hook
    asyncio.run(live.run())
    assert ended == ["error"]

    async def stopped():
        live, _, _, _ = _live(setup, {"a": [["A"]], "b": [["B"]], "c": [["## 结论\n好"]]}, delay=0.05, after_done=hook)
        live.after_failed = hook
        task = asyncio.create_task(live.run())
        await asyncio.sleep(0.02)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert live.ask["status"] == "stopped"

    asyncio.run(stopped())
    assert ended == ["error"]


def test_the_conclusion_is_handed_over_before_the_check_and_the_objections_follow():
    setup = _setup(rounds=1, moderator="c")
    order = []

    async def after_done(ask):
        order.append(("out", ask["conclusion"]["content"], (ask.get("signoff") or {}).get("status")))

    async def after_signoff(ask, written, section):
        order.append(("more", written, section))

    live, _, _, _ = _live(
        setup, {"a": [["A1"], ["异议：漏了备份"]], "b": [["B1"], ["确认"]], "c": [["## 结论\n用 Postgres"]]},
        signoff=True, after_done=after_done, delay=0.01,
    )
    live.after_signoff = after_signoff
    asyncio.run(live.run())
    assert order[0] == ("out", "## 结论\n用 Postgres", "running")
    assert order[1] == ("more", "## 结论\n用 Postgres", "## 参与者复核\n- **a**：漏了备份") and len(order) == 2
    assert live.ask["status"] == "done" and live.ask["conclusion"]["content"].endswith("漏了备份")

    # everybody agrees: handed over once, nothing to add
    order.clear()
    live, _, _, _ = _live(setup, {"a": [["A1"], ["确认"]], "b": [["B1"], ["确认"]], "c": [["## 结论\n好"]]},
                          signoff=True, after_done=after_done)
    live.after_signoff = after_signoff
    asyncio.run(live.run())
    assert [kind for kind, *_ in order] == ["out"]
