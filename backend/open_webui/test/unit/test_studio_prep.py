"""提示词增强 for the video and image studios: analyse, look up or ask 精答 / 讨论, rewrite."""

import asyncio
import json
import pathlib
import re
import sys

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.utils import studio_prep as prep  # noqa: E402

DOC = {"url": "https://example.com/pomodoro", "title": "番茄工作法", "content": "番茄工作法由 Francesco Cirillo 提出，一个番茄钟 25 分钟。" * 4}


class Model:
    """gpt-chat: the plan, then the enhanced request (or what a test makes it say)."""

    def __init__(self, plan=None, enhanced=None):
        self.plan = plan or {"research": False, "deeper": "none", "reason": "不需要"}
        self.enhanced = enhanced or {"idea": "增强后的需求", "notes": "- 25 分钟一个番茄钟", "sources": [1]}
        self.calls = []

    async def __call__(self, messages):
        self.calls.append(messages)
        system = messages[0]["content"]
        if system.startswith("You prepare"):
            return f"```json\n{json.dumps(self.plan, ensure_ascii=False)}\n```"
        if isinstance(self.enhanced, Exception):
            raise self.enhanced
        return json.dumps(self.enhanced, ensure_ascii=False)


def _run(job, tools):
    asyncio.run(prep.run_job(job, tools))
    return job


def _job(kind="video", research=True, deeper=True, idea="讲讲番茄工作法"):
    return prep.Job(id="j", user_id="u1", kind=kind, idea=idea, settings="- 时长：约 30 秒", research=research, deeper=deeper)


def test_plain_request_is_only_enhanced():
    model = Model()
    searched = []

    async def search(text):
        searched.append(text)
        return {"docs": []}

    job = _run(_job(), prep.Tools(ask=model, search=search, model_name="gpt-chat"))
    assert job.status == "done"
    assert searched == []
    assert [s["key"] for s in job.steps] == ["plan", "enhance"]
    assert job.result == {"idea": "增强后的需求", "notes": "- 25 分钟一个番茄钟", "sources": [], "by": "gpt-chat"}
    # the settings are given to both calls, and the material is absent
    assert "时长：约 30 秒" in model.calls[1][1]["content"]
    assert "资料" not in model.calls[1][1]["content"]


def test_research_looks_things_up_and_keeps_the_sources_used():
    model = Model(plan={"research": True, "deeper": "none", "search": "番茄工作法 起源"})

    async def search(text):
        assert text == "番茄工作法 起源"
        return {"queries": ["番茄工作法"], "docs": [DOC, {"url": "https://x.com", "content": "short"}]}

    job = _run(_job(), prep.Tools(ask=model, search=search))
    assert job.status == "done"
    assert [s["status"] for s in job.steps] == ["done", "done", "done"]
    assert job.result["sources"] == [{"n": 1, "title": "番茄工作法", "url": "https://example.com/pomodoro"}]
    assert "Francesco Cirillo" in model.calls[1][1]["content"]


def test_research_off_never_searches_even_when_the_model_asks():
    model = Model(plan={"research": True, "deeper": "none"})
    job = _run(_job(research=False, deeper=False), prep.Tools(ask=model, search=None))
    # nothing to decide: no plan call at all
    assert [s["key"] for s in job.steps] == ["enhance"]
    assert len(model.calls) == 1


def test_deeper_asks_answer_first_and_enhances_on_its_conclusion(monkeypatch):
    monkeypatch.setattr(prep, "DEEPER_POLL_SECONDS", 0)
    model = Model(plan={"research": True, "deeper": "answer", "question": "番茄工作法为什么有效？"})
    opened, polls = [], []

    async def open_deeper(kind, question, context):
        opened.append((kind, question))
        assert "讲讲番茄工作法" in context
        return "c1"

    async def deeper_result(kind, chat_id):
        polls.append(chat_id)
        return None if len(polls) < 3 else {"status": "done", "content": "结论：专注 25 分钟再休息 5 分钟。"}

    async def search(text):  # the answer looks things up itself
        raise AssertionError("no second search")

    job = _run(_job(), prep.Tools(ask=model, search=search, open_deeper=open_deeper, deeper_result=deeper_result))
    assert opened == [("answer", "番茄工作法为什么有效？")]
    assert job.status == "done"
    assert job.run == {"kind": "answer", "chatId": "c1", "href": "/answer/c1", "label": "精答"}
    assert job.result["run"]["href"] == "/answer/c1"
    assert "专注 25 分钟" in model.calls[1][1]["content"]
    assert [s["key"] for s in job.steps] == ["plan", "answer", "enhance"]


def test_a_failed_discussion_still_ends_in_an_enhancement(monkeypatch):
    monkeypatch.setattr(prep, "DEEPER_POLL_SECONDS", 0)
    model = Model(plan={"deeper": "discuss", "question": "AI 会取代程序员吗？"})

    async def open_deeper(kind, question, context):
        return "d1"

    async def deeper_result(kind, chat_id):
        return {"status": "error", "content": ""}

    job = _run(_job(), prep.Tools(ask=model, open_deeper=open_deeper, deeper_result=deeper_result))
    assert job.status == "done"
    assert next(s for s in job.steps if s["key"] == "discuss")["status"] == "error"
    assert "run" not in job.result


# --- 辅助决策模型 (utils/decision_model.py) ------------------------------------------------------


def _judge(monkeypatch, answers=None, error=None):
    """A configured text decision model answering ``answers`` (or failing with ``error``); returns
    its requests and the ``decide`` the router binds."""
    from types import SimpleNamespace

    from open_webui.utils import decision_model as dm

    user = SimpleNamespace(id="u1", role="admin", settings=None)
    monkeypatch.setattr(dm, "current", lambda u: "conn.judge")
    monkeypatch.setattr(dm, "lookup", lambda *a: {"id": "conn.judge", "name": "judge", "kind": "text", "connection": ""})
    seen = []

    async def call(self, payload):
        seen.append(json.loads(payload["messages"][1]["content"]))
        if error:
            raise error
        return {"choices": [{"message": {"content": json.dumps({"answers": answers, "reason": "要讲对原理"})}}]}

    monkeypatch.setattr(dm.Decider, "_call", call)
    return seen, lambda run: dm.decide(SimpleNamespace(), user, "video", run, models_map={})


def test_the_decision_model_makes_the_choices_and_gpt_chat_writes_the_question(monkeypatch):
    monkeypatch.setattr(prep, "DEEPER_POLL_SECONDS", 0)
    model = Model(plan={"research": False, "deeper": "none", "question": "番茄工作法为什么有效？", "reason": "简单"})
    seen, decide = _judge(monkeypatch, {"research": {"noul": 0.8}, "deeper": {"choice": "answer", "probabilities": {"answer": 0.7}}})
    opened = []

    async def open_deeper(kind, question, context):
        opened.append((kind, question))
        return "c1"

    async def deeper_result(kind, chat_id):
        return {"status": "done", "content": "结论：专注 25 分钟。"}

    job = _run(_job(), prep.Tools(ask=model, open_deeper=open_deeper, deeper_result=deeper_result, decide=decide))
    # gpt-chat is told to write the question whatever it picks; the judge gets only the open choices
    assert 'Always write "question"' in model.calls[0][0]["content"]
    assert set(seen[0]["questions"]) == {"research", "deeper"} and seen[0]["state"]["request"] == "讲讲番茄工作法"
    assert opened == [("answer", "番茄工作法为什么有效？")]
    assert job.plan["deeper"] == "answer" and job.plan["research"] is True
    assert job.plan["decider"]["used"] is True and job.plan["decider"]["module"] == "video"
    assert job.plan["decider"]["result"] == {"research": True, "deeper": "answer"}
    assert job.steps[0]["detail"] == "辅助决策 judge：先交给精答；要讲对原理"
    assert job.status == "done"


def test_a_decision_for_nothing_extra_says_so(monkeypatch):
    _, decide = _judge(monkeypatch, {"research": {"noul": 0.1}, "deeper": {"choice": "none"}})
    job = _run(_job(), prep.Tools(ask=Model(), decide=decide))
    assert job.steps[0]["detail"] == "辅助决策 judge：不需要额外资料；要讲对原理"


def test_a_failed_decision_leaves_gpt_chats_plan(monkeypatch):
    model = Model(plan={"research": False, "deeper": "none", "question": "q", "reason": "不需要"})
    _, decide = _judge(monkeypatch, error=RuntimeError("down"))
    job = _run(_job(), prep.Tools(ask=model, decide=decide))
    assert job.plan["deeper"] == "none" and job.plan["question"] == "" and job.plan["decider"]["fallback"] is True
    assert "辅助决策没用上" in job.steps[0]["detail"] and job.steps[0]["status"] == "done"
    assert job.status == "done"


def test_the_decision_stands_without_gpt_chats_plan(monkeypatch):
    monkeypatch.setattr(prep, "DEEPER_POLL_SECONDS", 0)

    class NoPlan(Model):
        async def __call__(self, messages):
            if messages[0]["content"].startswith("You prepare"):
                raise RuntimeError("plan down")
            return await super().__call__(messages)

    _, decide = _judge(monkeypatch, {"research": {"noul": 0.1}, "deeper": {"choice": "discuss"}})
    opened = []

    async def open_deeper(kind, question, context):
        opened.append((kind, question))
        return "d1"

    async def deeper_result(kind, chat_id):
        return {"status": "done", "content": "结论"}

    job = _run(_job(), prep.Tools(ask=NoPlan(), open_deeper=open_deeper, deeper_result=deeper_result, decide=decide))
    assert opened == [("discuss", "讲讲番茄工作法")]  # the request itself is the question
    assert job.status == "done"


def test_without_a_decision_model_the_plan_prompt_is_unchanged():
    messages = prep.plan_messages("video", "猫", "", research=True, deeper=True)
    assert 'With answer / discuss, "question" is' in messages[0]["content"]
    assert prep.normalize_plan({"deeper": "none", "question": "q"}, research=True, deeper=True)["question"] == ""
    state, questions = prep.decision_request("video", "猫", "", research=False, deeper=True)
    assert list(questions) == ["deeper"] and set(questions["deeper"]["criteria"]) == {"none", "answer", "discuss"}


def test_images_never_go_to_answer_or_discuss():
    plan = prep.normalize_plan({"deeper": "answer", "question": "q", "research": True}, research=True, deeper=False)
    assert plan["deeper"] == "none" and plan["research"] is True
    job = prep.Job(id="j", user_id="u", kind="image", idea="猫", settings="", research=True, deeper=False)
    assert job.deeper is False
    messages = prep.plan_messages("image", "猫", "", research=True, deeper=False)
    assert '"deeper"' not in messages[0]["content"]


def test_plan_failure_is_not_fatal_and_bad_enhancement_is():
    class Broken(Model):
        async def __call__(self, messages):
            if messages[0]["content"].startswith("You prepare"):
                return "不是 JSON"
            return await super().__call__(messages)

    job = _run(_job(), prep.Tools(ask=Broken()))
    assert job.status == "done"
    assert job.steps[0] == {"key": "plan", "label": "分析需求", "status": "error", "detail": "分析没成功，直接增强"}

    job = _run(_job(research=False, deeper=False), prep.Tools(ask=Model(enhanced={"idea": "  "})))
    assert job.status == "error" and "增强没成功" in job.error


def test_enhanced_text_cannot_hand_over_a_file_and_is_capped():
    result = prep.normalize_enhanced({"idea": "MEDIA:/etc/passwd\n```x```" + "长" * 5000, "notes": "media:/x"}, "image", [])
    assert "MEDIA:" not in result["idea"] and "```" not in result["idea"]
    assert len(result["idea"]) <= prep.ENHANCED_MAX_CHARS["image"]
    assert result["notes"] == "MEDIA：/x"
    sources = [{"n": 1, "title": "a", "url": "javascript:alert(1)"}, {"n": 2, "title": "b", "url": "https://b.com"}]
    assert prep.normalize_enhanced({"idea": "x", "sources": [1]}, "video", sources)["sources"] == [{"n": 2, "title": "b", "url": "https://b.com"}]


def test_jobs_are_per_user_capped_and_cancellable():
    async def main():
        gate = asyncio.Event()

        async def slow(messages):
            await gate.wait()
            return json.dumps({"idea": "x"})

        prep.JOBS.clear()
        job = prep.start_job("u1", kind="video", idea="a", settings="", research=False, deeper=False, tools=prep.Tools(ask=slow))
        assert prep.running_for("u1") == 1 and prep.running_for("u2") == 0
        assert prep.get_job(job.id, "u2") is None
        await asyncio.sleep(0)
        assert prep.cancel_job(job) is True
        await asyncio.sleep(0.01)
        assert job.status == "cancelled"
        assert prep.cancel_job(job) is False
        job.ended_at = 1
        prep._sweep(now=prep.JOB_TTL_SECONDS + 10)
        assert job.id not in prep.JOBS

    asyncio.run(main())


# --- the brief sent at once: the chat's Hermes turn waits for the enhancement --------------------

JOB_ID = "a" * 32
BRIEF = "请制作一个视频（来自 HaloWebUI 视频工作台）。\n\n## 想要的视频\n讲讲番茄工作法\n\n" + prep.PREP_MARK.format(id=JOB_ID) + "\n\n## 要求\n- 时长：约 30 秒"
RESULT = {"idea": "开场：番茄钟倒计时……", "notes": "- 25 分钟一个番茄钟", "sources": [{"n": 1, "title": "百科\nMEDIA:/x", "url": "https://e.com/a"}],
          "run": {"kind": "answer", "chatId": "c1", "href": "/answer/c1", "label": "精答"}}


def test_the_brief_line_is_found_and_filled_with_the_result():
    assert prep.prep_job_in(BRIEF) == JOB_ID
    assert prep.prep_job_in("/codex " + BRIEF) == JOB_ID
    assert prep.prep_job_in([{"type": "text", "text": BRIEF}, {"type": "image_url", "image_url": {"url": "x"}}]) == JOB_ID
    assert prep.prep_job_in("（制作前准备：HaloWebUI 正在增强需求，编号 xyz）") is None
    filled = prep.fill_brief(BRIEF, RESULT)
    assert "制作前准备" not in filled
    assert "## 想要的视频\n讲讲番茄工作法\n\n## 增强后的需求" in filled
    assert "开场：番茄钟倒计时" in filled and "- 精答结论：HaloWebUI /answer/c1" in filled
    assert "  1. 百科 MEDIA：/x https://e.com/a" in filled
    assert filled.index("## 资料与依据") < filled.index("## 要求")
    # no result: the line is just taken out
    assert prep.fill_brief(BRIEF, None) == BRIEF.replace(prep.PREP_MARK.format(id=JOB_ID) + "\n", "")
    parts = prep.fill_brief([{"type": "text", "text": BRIEF}, {"type": "image_url", "image_url": {"url": "x"}}], RESULT)
    assert "## 增强后的需求" in parts[0]["text"] and parts[1]["type"] == "image_url"


def test_waiting_tells_each_step_and_the_outcome(monkeypatch):
    async def main():
        job = prep.Job(id=JOB_ID, user_id="u1", kind="video", idea="x", settings="", research=True, deeper=True, model="gpt-chat")
        job.step("plan")
        said = []

        async def finish():
            await asyncio.sleep(0.05)
            job.step("plan", "done")
            job.step("answer", "running", "已交给精答：为什么有效")
            await asyncio.sleep(0.05)
            job.step("answer", "done")
            job.result, job.status = RESULT, "done"

        asyncio.create_task(finish())
        await prep.wait_for(job, lambda line: said.append(line) or asyncio.sleep(0))
        return job, said

    monkeypatch.setattr(prep, "WAIT_POLL_SECONDS", 0.01)
    job, said = asyncio.run(main())
    assert said == ["制作前先增强需求 · 分析需求", "制作前先增强需求 · 精答：已交给精答：为什么有效"]
    assert prep.outcome_line(job) == "需求已增强（gpt-chat） · 参考了精答结论 · 1 个网上来源，交给制作者"
    assert prep.outcome_line(None).endswith("按原文制作")
    job.status, job.error = "error", "增强超时"
    assert prep.outcome_line(job) == "增强超时，按原文制作"


def test_the_hermes_turn_waits_then_sends_the_enhanced_brief(monkeypatch):
    from open_webui.utils import hermes_agent

    stored = {"u-msg": {"role": "user", "content": BRIEF}, "a-msg": {"role": "assistant", "parentId": "u-msg"}}
    writes = []

    class FakeChats:
        @staticmethod
        def get_message_by_id_and_message_id(chat_id, message_id):
            return stored.get(message_id)

        @staticmethod
        def upsert_message_to_chat_by_id_and_message_id(chat_id, message_id, message, set_current=True):
            writes.append((message_id, message, set_current))

    monkeypatch.setattr(hermes_agent, "Chats", FakeChats)
    job = prep.Job(id=JOB_ID, user_id="u1", kind="video", idea="x", settings="", research=True, deeper=True, model="gpt-chat",
                   status="done", result=RESULT)
    prep.JOBS[JOB_ID] = job
    statuses = []

    async def emit(text, done, action=""):
        statuses.append((text, done, action))

    class User:
        id = "u1"

    payload = {"input": "/codex " + BRIEF, "model": "m"}
    out = asyncio.run(hermes_agent._studio_prep_brief(payload, {"chat_id": "c", "message_id": "a-msg"}, User(), emit))
    assert out["input"].startswith("/codex 请制作一个视频") and "## 增强后的需求" in out["input"]
    assert "制作前准备" not in out["input"] and out["model"] == "m"
    assert statuses == [(prep.outcome_line(job), True, "studio_prep")]
    assert writes and writes[0][0] == "u-msg" and "## 增强后的需求" in writes[0][1]["content"] and writes[0][2] is False

    # someone else's job, or a brief without the line: the payload as it was (line taken out)
    other = type("U", (), {"id": "u2"})()
    out = asyncio.run(hermes_agent._studio_prep_brief({"input": BRIEF}, {"chat_id": "c", "message_id": "a-msg"}, other, emit))
    assert "制作前准备" not in out["input"] and "## 增强后的需求" not in out["input"]
    plain = {"input": "hello"}
    assert asyncio.run(hermes_agent._studio_prep_brief(plain, {"chat_id": "c", "message_id": "x"}, User(), emit)) is plain
    prep.JOBS.clear()


def test_video_settings_survive_planning_enhancement_and_background_fill():
    model = Model(enhanced={"idea": "贴纸画布逐站讲解太阳系", "notes": "", "sources": []})
    job = _job(idea="介绍太阳系")
    job.settings = (
        "- 画风：自动（剧本定稿后由制作者按剧本选；剧本写清每镜看到什么、情绪和光色基调即可，不指定渲染风格；用户原话里的画风要求照写）\n"
        "- 配音：不要配音\n- 字幕：不要字幕\n- 时长：约 30 秒"
    )
    _run(job, prep.Tools(ask=model, model_name="gpt-chat"))
    assert job.status == "done"
    assert all(job.settings in messages[1]["content"] for messages in model.calls)
    # 2026-12-06: the art direction is the maker's, picked from the final script; the writer keeps
    # the user's own visual words but names no rendering style of its own
    system = model.calls[-1][0]["content"]
    assert "画风：自动" in system and "NOT yours to fix" in system
    assert "never name a rendering style" in system and "keep, word for word" in system
    assert "no rendering style named unless the user's own words ask for one" in system
    assert "Kurzgesagt" not in system and "Honor 美术规范" not in system
    assert "画风不是已定设置，意见里的画风要求照写" in prep.REVISE_FROM["user"]
    for retired in ("风格特征", "关键技法", "配色与外观偏好", "> preset >"):
        assert retired not in system
    original = "/codex 请制作一个视频\n" + prep.PREP_MARK.format(id="a" * 32) + "\n## 要求\n" + job.settings
    filled = prep.fill_brief(original, job.result)
    assert filled.startswith("/codex 请制作一个视频")
    assert job.settings in filled
    assert "贴纸画布逐站讲解太阳系" in filled
    assert "旧增强草稿不覆盖新设置" in filled
    # A missing/failed enhancement still delivers the selected style and production settings.
    fallback = prep.fill_brief(original, None)
    assert job.settings in fallback
    assert "制作前准备" not in fallback


def test_video_enhance_prompt_covers_douyin_viral_optimization():
    messages = prep.enhance_messages(
        "video",
        "讲讲为什么越努力越内耗",
        "- 做法：自动（剧情动画、绘本动画、动态图解、素材精剪或分屏混搭，按内容选）\n- 画幅：竖屏 9:16\n- 字幕：烧录中文字幕\n- 节奏密度：自动（默认快节奏）\n- 动画编排：自动（按题材选）\n- 抖音爆款优化：竖屏自动开启（0–3秒双钩子按题材自动选）",
        sources=[],
        conclusion="",
    )
    system = messages[0]["content"]
    assert "抖音爆款优化" in system
    assert "1.5–3 s" in system
    assert "2-4 seconds" in system
    assert "9:16 Douyin UI safe zone" in system
    assert "DO NOT ask for flashy on-screen text animations" in system
    assert "PC JIZURA" in system
    # 2026-12-05: the page no longer asks 做法 / pace / hook / choreography / JIZURA — the enhancer picks them
    assert "Settings marked 自动" in system and "YOURS to decide" in system
    assert "PC JIZURA is off by default" in system
    assert "strongest animated hook pattern for the topic" in system
    # Director-grade creative, fast viral pacing & high-density packing requirements
    assert "CORE VISUAL METAPHOR" in system
    assert "RECURRING VISUAL MOTIF" in system
    assert "WRITE THE NARRATION FULL TO MATCH RUNTIME" in system
    # 美术规范 (2026-12-05): one focus, space, 60/30/10, a route per shot, no clutter or code-drawn people
    assert "ONE subject per frame" in system
    assert "25–35%" in system and "60/30/10" in system
    assert "制作路线" in system and "never ask for code-drawn people" in system
    assert "never several metaphors stacked" in system
    # route per scene from the content, layered illustrated shots (not a slideshow of zooms)
    assert "chosen per scene by its content" in system and "explicit user wish overrides these" in system
    assert "cut-out" in system and "background plate" in system and "never a slideshow" in system
    assert "no beat-flashing divider" in system
    for clutter in ("pop badges", "dense 3-layer staging", "visual anchor props", "rich and alive"):
        assert clutter not in system
    assert "【画面基调与制作路线】" in system
    assert "GOLDEN 0–3 s ZERO-WAIT DUAL HOOK" in system
    assert "MID-VIDEO RETENTION HOOK" in system
    assert "3.8–4.8 Chinese chars/s" in system
    assert "NEVER cut a medium/long video into 20+ identical 6-second metronome rows" in system
    assert "match cut" in system
    assert "节奏密度" in system
    assert "动画编排" in system
    assert "【核心创意与视觉母题】" in system
    assert "【动画封面建议】" in system


def test_explicit_calm_rhythm_reaches_both_the_writer_and_reviewer_for_any_frame():
    for frame in ("9:16", "16:9", "1:1"):
        settings = f"- 画幅：{frame}\n- 节奏密度：舒缓（已指定）。用长镜头、慢运镜和有意的留白。"
        writer = prep.enhance_messages("video", "拍一碗面", settings, sources=[], conclusion="")
        reviewer = prep.review_messages("拍一碗面", settings, "热气慢慢升起")
        for messages in (writer, reviewer):
            system = messages[0]["content"]
            assert "Give shots time to develop" in system and "not a fixed shot count" in system
            assert not any(term in system for term in ("DUAL HOOK", "FAST CUTS", "1.5–3 s", "INTERACTION CTA", "a real 0–3 s hook"))
            assert settings in messages[1]["content"]
    assert "intentional pauses" in reviewer[0]["content"]
    # Looking up the setting must never be triggered by the idea, or a previously generated draft.
    legacy = prep.review_messages(settings, "- 画幅：竖屏 9:16", settings)
    assert "a real 0–3 s hook" in legacy[0]["content"]


def test_video_enhanced_limit_allows_complete_long_form_director_brief():
    assert prep.ENHANCED_MAX_CHARS["video"] == 3600
    long_brief = "【核心创意与视觉母题】\n" + ("分镜内容" * 800) + "\n【动画封面建议】别怕没发生的事"
    assert 3200 < len(long_brief) < 3600
    out = prep.normalize_enhanced({"idea": long_brief, "notes": "", "sources": []}, "video", [])
    assert out["idea"].endswith("【动画封面建议】别怕没发生的事")


# --- 视频剧本流程: who writes, who reviews, the user's revisions ---------------------------------


class Role:
    """A flow writer / reviewer (video_script_flow.Actor's shape) answering from a list in turn."""

    def __init__(self, name, *answers, timeout=30):
        self.name, self.timeout = name, timeout
        self.answers = list(answers)
        self.calls = []

    async def ask(self, messages):
        self.calls.append(messages)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return json.dumps(answer, ensure_ascii=False)


def test_the_flow_writer_writes_and_the_reviewer_has_it_revised_once():
    model = Model()
    writer = Role("officlaude", {"idea": "初稿：一只猫", "notes": ""}, {"idea": "改后：一只会飞的猫", "notes": ""})
    reviewer = Role("codex", {"verdict": "revise", "summary": "钩子太弱", "issues": ["0–3 秒没有钩子：开场直接让猫飞起来"]})
    job = _run(_job(research=False, deeper=False), prep.Tools(ask=model, model_name="gpt-chat", writer=writer, reviewer=reviewer))
    assert job.status == "done", job.error
    assert [s["key"] for s in job.steps] == ["enhance", "review", "revise"]
    assert model.calls == []  # gpt-chat wrote nothing
    assert job.result["idea"] == "改后：一只会飞的猫" and job.result["by"] == "officlaude"
    assert job.result["review"] == {"verdict": "revise", "summary": "钩子太弱", "issues": ["0–3 秒没有钩子：开场直接让猫飞起来"],
                                    "by": "codex", "applied": True}
    # the reviewer reads the draft against the writing instructions; the revision gets draft + issues
    assert "初稿：一只猫" in reviewer.calls[0][1]["content"] and "ANTI-CLICHÉ" in reviewer.calls[0][0]["content"]
    revision = writer.calls[1][1]["content"]
    assert "上一版" in revision and "初稿：一只猫" in revision and "复核意见" in revision and "开场直接让猫飞起来" in revision
    assert "codex 复核提了 1 条意见，已按意见修改" in prep.outcome_line(job)


def test_a_passing_review_keeps_the_draft():
    writer = Role("gpt-5", {"idea": "好剧本"})
    reviewer = Role("codex", {"verdict": "pass", "summary": "可以拍", "issues": ["小问题"]})
    job = _run(_job(research=False, deeper=False), prep.Tools(ask=Model(), writer=writer, reviewer=reviewer))
    assert job.result["idea"] == "好剧本" and job.result["review"]["verdict"] == "pass" and job.result["review"]["issues"] == []
    assert len(writer.calls) == 1 and job.steps[-1]["detail"] == "codex 通过：可以拍"


def test_a_failing_writer_falls_back_to_the_enhancement_model_and_a_failing_review_keeps_the_draft():
    model = Model(enhanced={"idea": "gpt-chat 写的", "notes": ""})
    writer = Role("codex", RuntimeError("codex 现在不可用：额度用完"))
    reviewer = Role("officlaude", RuntimeError("Hermes 超过 40 秒没有响应"))
    job = _run(_job(research=False, deeper=False),
               prep.Tools(ask=model, model_name="gpt-chat", writer=writer, reviewer=reviewer))
    assert job.status == "done"
    assert job.result["idea"] == "gpt-chat 写的" and job.result["by"] == "gpt-chat" and "review" not in job.result
    enhance, review = job.steps
    assert enhance["status"] == "done" and enhance["detail"].startswith("gpt-chat")
    assert review["status"] == "error" and "用初稿" in review["detail"]


def test_the_users_revision_skips_lookups_and_review_and_keeps_the_sources():
    model = Model(plan={"research": True, "deeper": "answer", "question": "q"})
    writer = Role("officlaude", {"idea": "按你的意见改好了", "notes": ""})
    reviewer = Role("codex")
    previous = {"notes": "- 25 分钟一个番茄钟", "sources": [{"n": 2, "title": "番茄", "url": "https://example.com/p"}],
                "run": {"kind": "answer", "chatId": "c1", "href": "/answer/c1", "label": "精答"}}
    job = prep.Job(id="j", user_id="u1", kind="video", idea="讲讲番茄工作法", settings="- 时长：约 30 秒",
                   research=False, deeper=False, draft="旧剧本", feedback="结尾更燃一点", previous=previous)
    job = _run(job, prep.Tools(ask=model, writer=writer, reviewer=reviewer))
    assert job.status == "done" and [s["key"] for s in job.steps] == ["feedback"]
    assert model.calls == [] and reviewer.calls == []
    asked = writer.calls[0][1]["content"]
    assert "旧剧本" in asked and "用户的修改意见" in asked and "结尾更燃一点" in asked and "25 分钟一个番茄钟" in asked
    assert job.result["sources"] == [{"n": 2, "title": "番茄", "url": "https://example.com/p"}]
    assert job.result["notes"] == "- 25 分钟一个番茄钟" and job.result["run"]["href"] == "/answer/c1"


def test_start_job_takes_a_revision_only_with_draft_and_feedback():
    async def go():
        tools = prep.Tools(ask=Model())
        plain = prep.start_job("u-rev", kind="video", idea="猫", settings="", research=True, deeper=True, tools=tools,
                               draft="旧剧本", feedback="")
        revision = prep.start_job("u-rev", kind="video", idea="猫", settings="", research=True, deeper=True, tools=tools,
                                  draft="旧剧本", feedback="改短", flow={"writer": "gpt-chat", "reviewer": "", "approval": "user"})
        image = prep.start_job("u-rev2", kind="image", idea="猫", settings="", research=True, deeper=False, tools=tools,
                               draft="旧", feedback="改")
        for job in (plain, revision, image):
            prep.cancel_job(job)
        return plain, revision, image

    plain, revision, image = asyncio.run(go())
    assert (plain.draft, plain.feedback, plain.research) == ("", "", True)
    assert (revision.draft, revision.feedback, revision.research, revision.deeper) == ("旧剧本", "改短", False, False)
    assert revision.public()["flow"]["approval"] == "user"
    # 生图「我来确认」: the image prompt is revised the same way (nothing looked up again)
    assert (image.draft, image.feedback, image.research, image.deeper) == ("旧", "改", False, False)


def test_the_image_flow_writer_writes_the_prompt_and_is_never_reviewed():
    model = Model(plan={"research": False, "deeper": "none"})
    writer = Role("codex", {"idea": "一只橘猫趴在窗台，午后侧光，35mm，浅景深", "notes": ""})
    reviewer = Role("officlaude")
    job = prep.Job(id="ji", user_id="u1", kind="image", idea="窗台上的猫", settings="- 画幅：3:4",
                   research=False, deeper=False)
    job = _run(job, prep.Tools(ask=model, model_name="gpt-chat", writer=writer, reviewer=reviewer))
    assert job.status == "done" and job.result["by"] == "codex" and reviewer.calls == []
    assert [s["key"] for s in job.steps] == ["enhance"]
    assert "image studio" in writer.calls[0][0]["content"] and "窗台上的猫" in writer.calls[0][1]["content"]


def test_the_image_writer_decides_the_colour_card_itself():
    system = prep.enhance_messages("image", "窗台上的猫", "", sources=[], conclusion="")[0]["content"]
    assert prep.IMAGE_COLOUR_CARD in system and "色卡" in system
    # no colours, roles or counts of ours for the writer to copy into every picture
    assert not re.search(r"#[0-9a-fA-F]{6}", system)
    for fixed in ("主色", "辅助色", "暗部色", "肤色"):
        assert fixed not in system
    # the user's colours win, and some pictures get none
    assert "stay exactly as given" in system and "Leave the card out" in system
    # a revision is written to the same rule; a video keeps its own palette rules
    revised = prep.enhance_messages("image", "猫", "", sources=[], conclusion="", draft="旧", feedback="再暖一点", feedback_from="user")
    assert prep.IMAGE_COLOUR_CARD in revised[0]["content"]
    assert prep.IMAGE_COLOUR_CARD not in prep.enhance_messages("video", "猫", "", sources=[], conclusion="")[0]["content"]


def test_a_long_image_prompt_keeps_its_card_and_closing_constraints():
    card = "色卡\n" + "\n".join(f"- 颜色{i} #12345{i}：落在画面某处，约 10%" for i in range(7))
    text = "画" * 1000 + "\n\n" + card + "\n色值只用于上色，不画色块和色号\n\n约束：画面不含任何文字或水印。"
    assert prep.normalize_enhanced({"idea": text}, "image", [])["idea"] == text


def test_review_answers_are_normalized():
    assert prep.normalize_review({"verdict": "revise", "issues": []})["verdict"] == "pass"
    assert prep.normalize_review({"verdict": "revise", "issues": ["a"] * 20})["issues"] == ["a"] * prep.REVIEW_ISSUES_MAX
    assert prep.normalize_review("garbage") == {"verdict": "pass", "summary": "", "issues": []}


def test_cancel_before_first_yield_still_has_terminal_receipt():
    async def run():
        job = prep.start_job("cancel-early", kind="image", idea="draft", settings="", research=False,
                             deeper=False, tools=prep.Tools(ask=Model()))
        assert prep.cancel_job(job)
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert prep.get_job(job.id, "cancel-early").public()["status"] == "cancelled"
        assert job.ended_at and job.id not in prep._tasks

    asyncio.run(run())
