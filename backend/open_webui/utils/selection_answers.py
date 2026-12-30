"""The answers of 「提问 / 解释 / 核实」 on a selection (routers/selection_answers.py).

An answer is made here, not by the page that asked: a dropped connection, a reload or another chat
opened meanwhile does not stop it. The question is written into the chat's ``selectionThreads`` when
it starts and the answer when it ends; meanwhile, and for an hour after, a page reads it from memory,
from wherever it had got to.
"""

import asyncio
import json
import logging
import time
from copy import deepcopy
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Optional

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool

from open_webui.models.chats import Chats

log = logging.getLogger(__name__)

KEEP_SECONDS = 3600
WAIT_SECONDS = 20  # one read waits this long for something new
PACE_SECONDS = 0.2
MAX_RUNNING = 6  # per user
ERROR_MAX_CHARS = 400
EMPTY = "模型没有返回内容，请再试一次"


@dataclass(eq=False)
class Job:
    id: str  # the assistant turn's id
    user_id: str
    chat_id: str  # "" for a temporary chat: nothing is stored
    thread_id: str
    verify: bool = False
    content: str = ""
    state: str = "streaming"  # streaming | done | error, as the turn's
    error: str = ""
    model: str = ""
    usage: Optional[dict] = None
    ended_at: float = 0
    task: Optional[asyncio.Task] = None


JOBS: dict[str, Job] = {}


def running(user_id: Optional[str] = None, *, verify: Optional[bool] = None) -> int:
    return sum(1 for job in JOBS.values() if job.state == "streaming" and user_id in (None, job.user_id)
               and verify in (None, job.verify))


def find(id: str, user_id: str) -> Optional[Job]:
    job = JOBS.get(id)
    return job if job and job.user_id == user_id else None


def snapshot(job: Job, seen: int = 0) -> dict:
    """What came after ``seen`` characters (counted here: a page counts emoji differently)."""
    seen = seen if 0 <= seen <= len(job.content) else 0
    return {"id": job.id, "state": job.state, "from": seen, "text": job.content[seen:], "seen": len(job.content),
            "error": job.error, "model": job.model, "usage": job.usage}


async def wait(job: Job, seen: int) -> dict:
    deadline = time.monotonic() + WAIT_SECONDS
    while job.state == "streaming" and len(job.content) == seen and time.monotonic() < deadline:
        await asyncio.sleep(PACE_SECONDS)
    return snapshot(job, seen)


def start(job: Job, work: Callable[[Job], Awaitable[None]]) -> Job:
    now = time.time()
    for id, old in list(JOBS.items()):
        if old.ended_at and now - old.ended_at > KEEP_SECONDS:
            JOBS.pop(id, None)
    JOBS[job.id] = job
    job.task = asyncio.create_task(_run(job, work))
    return job


def cancel(job: Job) -> None:
    """Its thread was deleted: stop it, nothing is written."""
    JOBS.pop(job.id, None)
    if job.task:
        job.task.cancel()


async def _run(job: Job, work: Callable[[Job], Awaitable[None]]) -> None:
    state, error = "done", ""
    try:
        await work(job)
        if not job.content.strip():
            state, error = "error", EMPTY
    except Exception as e:
        log.info("selection answer %s failed: %s", job.id, e, exc_info=not isinstance(e, HTTPException))
        detail = getattr(e, "detail", None) or str(e) or type(e).__name__
        state = "error"
        error = (detail if isinstance(detail, str) else json.dumps(detail, ensure_ascii=False))[:ERROR_MAX_CHARS]
    if job.chat_id:
        try:
            await run_in_threadpool(_save_answer, job, state, error)
        except Exception:
            log.exception("selection answer %s was not saved", job.id)
    job.error, job.ended_at, job.state = error, time.time(), state


# --- the chat it belongs to ------------------------------------------------------------------------

def _update(chat_id: str, user_id: str, change: Callable[[list], Optional[list]]) -> bool:
    chat = Chats.get_chat_by_id_and_user_id(chat_id, user_id)
    if chat is None:
        return False
    before = chat.chat or {}
    held = before.get("selectionThreads")
    items = change(deepcopy((held or {}).get("items") or []) if isinstance(held, dict) else [])
    if items is None:
        return False
    after = {**before, "selectionThreads": {"version": 1, "items": items}}
    return Chats.update_chat_by_id(chat_id, after, update_title=False, base_chat=before, touch=False) is not None


def save_question(job: Job, thread: dict) -> bool:
    """The thread as the page shows it now, its last turn waiting for the answer."""
    return _update(job.chat_id, job.user_id,
                   lambda items: [*(t for t in items if not isinstance(t, dict) or t.get("id") != job.thread_id), thread])


def _save_answer(job: Job, state: str, error: str) -> bool:
    def change(items: list) -> Optional[list]:
        for thread in items:
            if not isinstance(thread, dict) or thread.get("id") != job.thread_id:
                continue
            for turn in thread.get("turns") or []:
                if isinstance(turn, dict) and turn.get("id") == job.id:
                    turn.update(content=job.content, state=state)
                    turn.update({k: v for k, v in (("error", error), ("model", job.model), ("usage", job.usage)) if v})
                    thread["updatedAt"] = int(time.time() * 1000)
                    return items
        return None  # deleted meanwhile

    return _update(job.chat_id, job.user_id, change)


# --- the two kinds of answer -----------------------------------------------------------------------

def _request_with(request: Request, body: dict) -> Request:
    """``request`` as if the page had posted ``body``, with a state of its own."""
    raw = json.dumps(body).encode()
    sent = False

    async def receive() -> dict:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": raw, "more_body": False}
        return await asyncio.Event().wait()  # nobody to disconnect

    return Request({**request.scope, "state": dict(request.scope.get("state") or {})}, receive)


def completion(request: Request, user: Any, body: dict) -> Callable[[Job], Awaitable[None]]:
    """An ordinary chat turn (the chat's knowledge, tools and web search as the page sends them)."""
    # never the reply of a message in the chat
    body = {**{k: v for k, v in body.items() if k not in ("id", "background_tasks")}, "stream": True}

    async def work(job: Job) -> None:
        from open_webui.main import chat_completion
        from open_webui.utils.discussion_room import iterate_completion

        inner = _request_with(request, body)
        response = await chat_completion(inner, deepcopy(body), user)
        async for kind, part in iterate_completion(response, images=True):
            if kind == "content":
                job.content += part
            elif kind == "image":
                job.content += f"\n![Generated Image]({part})\n"
            elif kind == "usage":
                job.usage = part

    return work


def verification(tools: Any, quote: str, context: str, question: str) -> Callable[[Job], Awaitable[None]]:
    from open_webui.utils import fact_check

    async def work(job: Job) -> None:
        job.content = (await fact_check.check(tools, quote, context, question))["content"]

    return work
