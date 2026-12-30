"""「提问 / 解释 / 核实」 on words selected in an answer (utils/selection_answers.py): start one, read
it from where the page had got to, drop it when its thread is deleted."""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from open_webui.models.chats import Chats
from open_webui.utils import fact_check
from open_webui.utils import selection_answers as answers
from open_webui.utils.access_control import has_permission
from open_webui.utils.auth import get_verified_user

router = APIRouter()


class VerifyForm(BaseModel):
    quote: str = Field(min_length=1, max_length=fact_check.QUOTE_MAX_CHARS)
    context: str = Field(default="", max_length=fact_check.CONTEXT_MAX_CHARS)
    question: str = Field(default="", max_length=fact_check.QUESTION_MAX_CHARS)
    model: str = Field(default="", max_length=500)  # "" = the user's gpt-chat


class StartForm(BaseModel):
    id: str = Field(min_length=8, max_length=100)  # the turn being answered: asking twice starts one
    chat_id: str = Field(default="", max_length=100)  # "" for a temporary chat
    thread: dict
    completion: Optional[dict] = None  # the body of /api/chat/completions, or
    verify: Optional[VerifyForm] = None


async def _verify_tools(request: Request, user, model: str) -> tuple[fact_check.Tools, str]:
    from open_webui.routers import answers as desk
    from open_webui.routers.studio_prep import prep_model
    from open_webui.utils.agent_web_search import search_for_agent
    from open_webui.utils.chat import generate_chat_completion
    from open_webui.utils.discussion_room import iterate_completion

    if model:
        models, ambiguous = await desk._models(request, user)
        model_id = desk._resolve_planner(model, models, ambiguous, user)["model"]
    else:
        model_id, _name = await prep_model(request, user)

    async def ask(messages: list[dict]) -> str:
        payload = {"model": model_id, "stream": True, "messages": messages, "metadata": {"task": "fact_check"}}
        text = ""
        async for kind, part in iterate_completion(await generate_chat_completion(request, payload, user)):
            if kind == "content":
                text += part
        return text

    return fact_check.Tools(ask=ask, search=lambda question: search_for_agent(request, user, question)), model_id


def _may_verify(request: Request, user) -> None:
    config = request.app.state.config
    if not getattr(config, "ENABLE_WEB_SEARCH", False):
        raise HTTPException(400, "联网搜索没有开启，没法核实")
    if user.role != "admin" and not has_permission(user.id, "features.web_search", config.USER_PERMISSIONS):
        raise HTTPException(403, "你没有使用联网搜索的权限")
    if answers.running(user.id, verify=True):
        raise HTTPException(429, "上一条还在核实，等它完成再试")


@router.post("")
async def start(request: Request, form: StartForm, user=Depends(get_verified_user)):
    known = answers.find(form.id, user.id)
    if known:  # the page did not hear that it had started
        return answers.snapshot(known)
    turns = form.thread.get("turns")
    if (form.id in answers.JOBS or (form.completion is None) == (form.verify is None) or not form.thread.get("id")
            or not isinstance(turns, list) or not turns or not isinstance(turns[-1], dict) or turns[-1].get("id") != form.id):
        raise HTTPException(400, "这个问题不完整，请重新选一次")
    if form.chat_id and await run_in_threadpool(Chats.get_chat_owner_id, form.chat_id) != user.id:
        raise HTTPException(404, "对话不存在")
    if answers.running(user.id) >= answers.MAX_RUNNING:
        raise HTTPException(429, "同时在回答的问题太多，等一个完成再问")

    job = answers.Job(id=form.id, user_id=user.id, chat_id=form.chat_id, thread_id=str(form.thread["id"]),
                      verify=form.verify is not None)
    if form.verify:
        _may_verify(request, user)
        tools, job.model = await _verify_tools(request, user, form.verify.model)
        work = answers.verification(tools, form.verify.quote, form.verify.context, form.verify.question)
    else:
        job.model = str(form.completion.get("model") or "")
        # whose chat it is was checked above: no other may be named inside
        body = {**form.completion, "chat_id": form.chat_id or None}
        work = answers.completion(request, user, body)
    if form.chat_id:
        await run_in_threadpool(answers.save_question, job, form.thread)
    known = answers.find(form.id, user.id)  # the same request again, meanwhile
    return answers.snapshot(known or answers.start(job, work))


@router.get("/{id}")
async def read(id: str, seen: int = 0, user=Depends(get_verified_user)):
    """What came after ``seen``; waits a while when there is nothing new."""
    job = answers.find(id, user.id)
    if job is None:
        raise HTTPException(404, "这个回答已经不在了")
    return await answers.wait(job, seen)


@router.delete("/{id}")
async def drop(id: str, user=Depends(get_verified_user)):
    job = answers.find(id, user.id)
    if job:
        answers.cancel(job)
    return {"ok": True}
