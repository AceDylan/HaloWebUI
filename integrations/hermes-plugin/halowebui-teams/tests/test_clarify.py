"""「开聊前先问一句」 of a discussion started from Telegram / QQ: asked in that chat, answered there (clarify.py)."""

import asyncio
import copy
from types import SimpleNamespace

import pytest

from halowebui_teams import clarify, tg
from test_remote import OWNER, QQ_USER, TG_USER, _dispatch, _event, remote  # noqa: F401 — the fixture

ONE = {"ask_id": "a1", "execution_id": "e1", "questions": [
    {"id": "q1", "text": "预算多少？", "options": ["1000 以内", "1000–3000", "3000 以上"], "usual": 1, "answer": None}]}
TWO = {**ONE, "questions": [*ONE["questions"],
                            {"id": "q2", "text": "谁用？", "options": ["自己", "父母"], "usual": 0, "answer": None}]}


def _discuss(remote, platform, user, asked, monkeypatch):  # noqa: F811
    """A discussion under way in *user*'s chat that asks *asked*; returns what HaloWebUI was told."""
    told, now = [], copy.deepcopy(asked)
    remote.remote.put_job({"kind": "discuss", "id": "chat-d", "platform": platform, "chat_id": user, "owner": OWNER,
                           "at": __import__("time").time(), "question": "买哪台"})
    monkeypatch.setattr(remote.link, "remote_state", lambda *a: {"status": "running", "title": "买哪台扫地机", "clarify": now})

    def answer(owner, chat_id, ask_id, execution_id, picks, text):
        told.append((owner, chat_id, ask_id, execution_id, picks, text))
        for q in now["questions"]:
            q["answer"] = picks.get(q["id"], q["answer"])
        return copy.deepcopy(now)

    monkeypatch.setattr(remote.link, "clarify", answer)
    return told


@pytest.mark.parametrize("text, asked, picks", [
    ("A", ONE, {"q1": 0}), ("b。", ONE, {"q1": 1}), ("1000 以内", ONE, {"q1": 0}), ("1C", ONE, {"q1": 2}),
    ("1A 2B", TWO, {"q1": 0, "q2": 1}), ("2b", TWO, {"q2": 1}), ("1A，2B", TWO, {"q1": 0, "q2": 1}),
    ("A", TWO, {}), ("E", ONE, {}), ("预算 800", ONE, {}), ("AB 都行", ONE, {}), ("", ONE, {}),
])
def test_letters_and_options_in_full_are_picks(text, asked, picks):
    assert clarify.parse(text, asked["questions"]) == picks


def test_qq_asks_once_and_takes_a_letter(remote, monkeypatch):  # noqa: F811
    told = _discuss(remote, "qqbot", QQ_USER, ONE, monkeypatch)
    remote.remote.tick()
    remote.remote.tick()
    assert len(remote.sent) == 1
    text = remote.sent[0]["text"]
    assert text.startswith("【#1000】🗣 买哪台扫地机 · 讨论想先问你") and "│ B. 1000–3000（常见）" in text
    assert "回「答 A」就按它谈" in text and "<b>" not in text
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "答 A"))["action"] == "skip"
    assert told == [(OWNER, "chat-d", "a1", "e1", {"q1": 0}, "")]
    assert "按「1000 以内」谈" in remote.sent[-1]["text"]
    assert remote.remote.jobs()["discuss:chat-d"]["reply_to"] == "77"  # the conclusion answers this message
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "答 B", "78")) is None  # settled: Hermes' again


def test_qq_two_questions_are_answered_by_number_or_in_words(remote, monkeypatch):  # noqa: F811
    told = _discuss(remote, "qqbot", QQ_USER, TWO, monkeypatch)
    remote.remote.tick()
    assert "回「答 1A 2A」" in remote.sent[-1]["text"] and "│ 2B. 父母" in remote.sent[-1]["text"]
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "答 A"))
    assert not told and "没对上选项" in remote.sent[-1]["text"]
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "答 2B", "78"))
    assert told[-1][4] == {"q2": 1} and "还有 1 题没答" in remote.sent[-1]["text"]
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "答#1000 预算看质量，贵点也行", "79"))
    assert told[-1][4:] == ({}, "预算看质量，贵点也行") and "已转给讨论" in remote.sent[-1]["text"]


def test_too_late_an_answer_is_said_so(remote, monkeypatch):  # noqa: F811
    _discuss(remote, "qqbot", QQ_USER, ONE, monkeypatch)
    remote.remote.tick()

    def late(*_a):
        raise remote.link.HaloError(409, "主持人正在总结；结束后可以追问")

    monkeypatch.setattr(remote.link, "clarify", late)
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "答 A"))
    assert "主持人正在总结" in remote.sent[-1]["text"]


def test_answered_on_the_page_is_not_asked_here(remote, monkeypatch):  # noqa: F811
    answered = {**ONE, "questions": [{**ONE["questions"][0], "answer": 2}]}
    _discuss(remote, "qqbot", QQ_USER, answered, monkeypatch)
    remote.remote.tick()
    assert not remote.sent


class Query:
    def __init__(self, data):
        self.data, self.answers, self.markups = data, [], []
        self.from_user = SimpleNamespace(id=TG_USER, first_name="me")
        self.message = SimpleNamespace(chat_id=TG_USER, message_id=9, reply_markup=None)

    async def answer(self, text="", show_alert=False):
        self.answers.append(text)

    async def edit_message_reply_markup(self, reply_markup=None):
        self.markups.append(reply_markup)


@pytest.fixture
def telegram(remote, monkeypatch, tmp_path):  # noqa: F811
    sent = []
    monkeypatch.setenv("HALO_TEAMS_TG_STORE", str(tmp_path / "tg.json"))
    monkeypatch.setattr(tg, "send", lambda chat, text, buttons=None, **kw: sent.append((text, buttons, kw)) or 9)
    monkeypatch.setattr(tg, "markup", lambda buttons: buttons)
    monkeypatch.setattr(tg, "ready", lambda: True)
    return sent


def test_telegram_asks_with_buttons_and_a_tap_counts_at_once(remote, telegram, monkeypatch):  # noqa: F811
    told = _discuss(remote, "telegram", TG_USER, TWO, monkeypatch)
    remote.remote.tick()
    remote.remote.tick()
    [(text, buttons, kw)] = telegram
    assert "❓ 1. 预算多少？" in text and "❓ 2. 谁用？" in text and kw["delivery_key"] == "clarify:chat-d:a1"
    assert [row[0][0] for row in buttons] == ["1A. 1000 以内", "1B. 1000–3000（常见）", "1C. 3000 以上", "2A. 自己（常见）", "2B. 父母"]
    assert buttons[4][0][1] == "cb:dq:chat-d:1.1"
    query = Query("ht:dq:chat-d:1.1")
    asyncio.run(tg._handle_callback(query))
    assert told == [(OWNER, "chat-d", "a1", "e1", {"q2": 1}, "")] and query.answers == ["✅ 按「父母」谈"]
    assert query.markups[0][4][0][0] == "✅ 2B. 父母" and query.markups[0][0][0][0] == "1A. 1000 以内"
    query = Query("ht:dq:chat-d:0.0")  # the other question: both stay ticked
    asyncio.run(tg._handle_callback(query))
    assert [row[0][0][:1] for row in query.markups[0]] == ["✅", "1", "1", "2", "✅"]
    query = Query("ht:dq:other-chat:0.0")
    asyncio.run(tg._handle_callback(query))
    assert query.answers == ["按钮已失效"] and len(told) == 2


def test_telegram_buttons_go_once_the_discussion_is_past_them(remote, telegram, monkeypatch):  # noqa: F811
    _discuss(remote, "telegram", TG_USER, ONE, monkeypatch)
    remote.remote.tick()
    for status, markups in ((502, []), (409, [[]])):
        def fail(*_a, status=status):
            raise remote.link.HaloError(status, "讨论已经结束；可以直接追问")

        monkeypatch.setattr(remote.link, "clarify", fail)
        query = Query("ht:dq:chat-d:0.0")
        asyncio.run(tg._handle_callback(query))
        assert query.answers == ["讨论已经结束；可以直接追问"] and query.markups == markups


def test_a_reply_to_the_telegram_question_is_the_answer(remote, telegram, monkeypatch):  # noqa: F811
    told, said = _discuss(remote, "telegram", TG_USER, ONE, monkeypatch), []

    async def say(source, text, buttons=None, event=None):
        said.append(text)

    monkeypatch.setattr(tg, "_say", say)
    remote.remote.tick()

    async def go(text):
        event = _event("telegram", TG_USER, text)
        event.reply_to_message_id = 9
        result = tg._dispatch(event)
        while tg._tasks:
            await asyncio.gather(*list(tg._tasks))
        return result

    assert asyncio.run(go("C"))["action"] == "skip"
    asyncio.run(go("最多 800"))
    assert [t[4:] for t in told] == [({"q1": 2}, ""), ({}, "预算多少？ → 最多 800")]
    assert "按「3000 以上」谈" in said[0] and "已转给讨论" in said[1]
