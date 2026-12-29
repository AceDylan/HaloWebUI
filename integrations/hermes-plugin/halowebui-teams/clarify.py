"""「开聊前先问一句」 of a discussion started from Telegram or QQ (``remote.py``), in that chat.

The moderator may ask up to two questions with options that would change the conclusion. Nothing waits
for the answer: what is written after it goes by it, else by the option marked 「常见」. The bridge loop
sends the question once (``tick``); Telegram answers with a button or a reply to the message, QQ with
「答 A」 (「答 1A 2B」 for two), both also in the user's own words. HaloWebUI's
``/api/v1/remote/discuss/{id}/clarify`` takes it, as the page's card does.
"""

from __future__ import annotations

import asyncio
import re
import time
from typing import Any, Optional

from . import card_text, link, notice_receipts
from .common import logger
from .notify import clip, esc

LETTERS = "ABCDEFGH"
PROMPT = "clarify"  # its key among a QQ job's prompts
OPTION_CHARS = 40
_PICK_RE = re.compile(r"(\d)?\s*[.、]?\s*([A-Ha-h])(?![A-Za-z])")


def unanswered(asked: Any) -> list[dict]:
    return [q for q in (asked or {}).get("questions") or [] if q.get("answer") is None]


def _key(questions: list, q: int, o: int) -> str:
    return (str(q + 1) if len(questions) > 1 else "") + LETTERS[o]


def _option(questions: list, q: int, o: int) -> str:
    question = questions[q]
    return (f"{_key(questions, q, o)}. {clip(question['options'][o], OPTION_CHARS)}"
            + ("（常见）" if o == question.get("usual") else ""))


def rows(chat_id: str, questions: list) -> list:
    """A button per option; the ones picked are ticked."""
    return [[(("✅ " if question.get("answer") == o else "") + _option(questions, q, o), f"cb:dq:{chat_id}:{q}.{o}")]
            for q, question in enumerate(questions) for o in range(len(question["options"]))]


def message(job: dict, title: str, questions: list, *, telegram: bool) -> str:
    many = len(questions) > 1
    name = clip(title or job.get("question"), 60)
    lines = [f"🗣 <b>{esc(name)}</b> · 讨论想先问你" if telegram else f"🗣 {name} · 讨论想先问你"]
    for q, question in enumerate(questions):
        text = clip(question["text"], 200)
        lines.append(("❓ " if not many else f"❓ {q + 1}. ") + (esc(text) if telegram else text))
        if not telegram:
            lines += card_text.edge([_option(questions, q, o) for o in range(len(question["options"]))])
    return "\n".join(lines)


def parse(text: str, questions: list) -> dict[str, int]:
    """「A」 / 「1A 2B」 / an option in full → {question id: option}; {} when it is anything else."""
    text = (text or "").strip().rstrip("。.!！ ")
    if len(questions) == 1:
        for o, option in enumerate(questions[0]["options"]):
            if text == option:
                return {questions[0]["id"]: o}
    if not text or _PICK_RE.sub("", text).strip(" ，,；;、和"):
        return {}
    picks: dict[str, int] = {}
    for number, letter in _PICK_RE.findall(text):
        q, o = int(number or 1) - 1, LETTERS.index(letter.upper())
        if (not number and len(questions) > 1) or not 0 <= q < len(questions) or o >= len(questions[q]["options"]):
            return {}
        picks[questions[q]["id"]] = o
    return picks


def _ambiguous(text: str, questions: list) -> bool:
    """Letters that name no option (「A」 with two questions, 「E」 of three): asked again, never a note."""
    return not parse(text, questions) and not _PICK_RE.sub("", (text or "").strip()).strip(" ，,；;、和。.!！")


def answer(owner: str, chat_id: str, asked: dict, text: str) -> tuple[str, Optional[dict]]:
    """Hand the user's words over: (what to tell them, the questions as they are now; None: nothing was handed over)."""
    questions = asked["questions"]
    if _ambiguous(text, questions):
        example = " ".join(_key(questions, q, 0) for q in range(len(questions)))
        return f"⚠️ 没对上选项，请写成「{example}」这样，或直接写你的情况。", None
    picks = parse(text, questions)
    note = "" if picks else (f"{questions[0]['text']} → {text.strip()}" if len(questions) == 1 else text.strip())
    now = link.clarify(owner, chat_id, asked["ask_id"], asked["execution_id"], picks, note[:1000]) or {
        **asked, "questions": [{**q, "answer": picks.get(q["id"], q.get("answer"))} for q in questions]}
    if not picks:
        return "✅ 已转给讨论，后面的发言和结论会考虑到。", now
    said = "；".join(q["options"][picks[q["id"]]] for q in questions if q["id"] in picks)
    left = len(unanswered(now))
    return f"✅ 按「{said}」谈，后面的发言和结论以此为准。" + (f"还有 {left} 题没答。" if left else ""), now


def tick(key: str, job: dict, state: dict) -> None:
    """The bridge loop: a discussion under way asked something nobody has answered yet — said once."""
    from . import remote

    asked = state.get("clarify")
    if not asked or job.get("clarified") == asked["ask_id"] or not unanswered(asked):
        return
    questions = asked["questions"]
    if job["platform"] == "telegram":
        from . import tg

        text = (message(job, state.get("title"), questions, telegram=True)
                + "\n\n<i>不耽误他们开始：点一个选项就按它谈，不点按「常见」的谈。都不合适就直接回复这条消息。</i>")
        sent = tg.send(job["chat_id"], text, rows(job["id"], questions), thread_id=job.get("thread_id"),
                       delivery_key=f"clarify:{job['id']}:{asked['ask_id']}")
        if sent is None:
            return
        tg.remember_message(job["chat_id"], sent, {"kind": "clarify", "owner": job["owner"], "chat": job["id"], "asked": asked})
        remote.update_job(key, clarified=asked["ask_id"])
        return
    number = notice_receipts.next_number(remote._store_path(), job["platform"], job["chat_id"],
                                         max(remote._chat_numbers(job["platform"], job["chat_id"]), default=0))
    example = " ".join(_key(questions, q, 0) for q in range(len(questions)))
    text = (f"【#{number}】" + message(job, state.get("title"), questions, telegram=False)
            + f"\n\n不耽误他们开始：回「答 {example}」就按它谈，也可以「答 你的情况」；不回按「常见」的谈。"
            + f"同时有几个问题在等时写「答#{number} {example}」。")
    if remote.send(job, text):
        remote.update_job(key, clarified=asked["ask_id"],
                          prompts={PROMPT: {"kind": "ask", "n": number, "at": time.time(), "asked": asked}})


async def answer_qq(source: Any, owner: str, job_key: str, prompt: dict, text: str, event: Any) -> None:
    from . import remote

    if getattr(event, "message_id", None):  # the conclusion then answers this newer message
        remote.update_job(job_key, reply_to=str(event.message_id))
    try:
        told, now = await asyncio.to_thread(answer, owner, job_key.split(":", 1)[1], prompt["asked"], text)
    except link.HaloError as exc:
        await remote._say(source, f"⚠️ {exc.message}", event)
        return
    if now is not None:
        settled = {"acted": "answer"} if not unanswered(now) or not parse(text, prompt["asked"]["questions"]) else {}
        remote.update_job(job_key, prompts={PROMPT: {**prompt, "asked": now, **settled}})
    await remote._say(source, told, event)


async def reply_tg(source: Any, owner: str, entry: dict, message_id: str, text: str, event: Any) -> None:
    from . import tg

    if entry.get("owner") != owner:
        return
    try:
        told, now = await asyncio.to_thread(answer, owner, entry["chat"], entry["asked"], text)
    except link.HaloError as exc:
        await tg._say(source, f"⚠️ {esc(exc.message)}", None, event)
        return
    if now is not None:
        tg.remember_message(source.chat_id, message_id, {**entry, "asked": now})
    await tg._say(source, esc(told), None, event)


async def on_callback(query: Any, owner: str, parts: list[str]) -> None:
    """A tap on an option: it counts at once, another tap changes it while they talk."""
    from . import tg

    message = query.message
    entry = (tg.lookup(message.chat_id, message.message_id) if message is not None else None) or {}
    try:
        q, o = (int(x) for x in parts[3].split("."))
        asked = entry["asked"]
        question = asked["questions"][q]
        option = question["options"][o]
        if entry.get("owner") != owner or entry.get("chat") != parts[2] or min(q, o) < 0:
            raise KeyError
    except (KeyError, IndexError, ValueError):
        await query.answer("按钮已失效")
        return
    buttons: list = []
    try:
        now = await asyncio.to_thread(link.clarify, owner, entry["chat"], asked["ask_id"], asked["execution_id"],
                                      {question["id"]: o}, "")
    except link.HaloError as exc:
        await query.answer(clip(exc.message, 190), show_alert=True)
        if exc.status != 409:
            return  # the buttons stay for another try; after a 409 the discussion is past them
    else:
        question["answer"] = o
        asked = now or asked
        tg.remember_message(message.chat_id, message.message_id, {**entry, "asked": asked})
        await query.answer(f"✅ 按「{clip(option, 60)}」谈")
        buttons = rows(entry["chat"], asked["questions"])
    try:
        await query.edit_message_reply_markup(reply_markup=tg.markup(buttons))
    except Exception as exc:  # noqa: BLE001 — an old or unchanged message
        logger.debug("halowebui-teams: could not edit the Telegram buttons: %s", exc)
