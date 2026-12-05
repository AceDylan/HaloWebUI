"""提示词增强 for the video and image studios (utils/studio_prep.py): start a job, read it while
it runs, cancel it. gpt-chat analyses and rewrites; the web search is the discussion room's; a
精答 / 讨论 it needs is opened as one started on its own page (no chat of origin)."""

import logging
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from open_webui.models.chats import Chats
from open_webui.utils import studio_prep as prep
from open_webui.utils import video_script_flow as vsf
from open_webui.utils.auth import get_verified_user

log = logging.getLogger(__name__)
router = APIRouter()


class StartForm(BaseModel):
    kind: Literal["video", "image"]
    idea: str = Field(min_length=1, max_length=prep.IDEA_MAX_CHARS * 2)
    # the decided settings, as the studio words them (做法, 画幅, 时长 …)
    settings: str = Field(default="", max_length=prep.SETTINGS_MAX_CHARS * 2)
    # may it look things up on the web (it decides whether the request needs it)
    research: bool = True
    # video: may it ask 精答 / 讨论 first (it decides whether the request needs it)
    deeper: bool = True
    # video, 视频剧本流程「我来确认」: revise the script in the box (``draft``) as the user asks
    # (``feedback``), keeping the earlier result's notes / sources / run (``previous``)
    draft: str = Field(default="", max_length=prep.DRAFT_MAX_CHARS * 2)
    feedback: str = Field(default="", max_length=prep.FEEDBACK_MAX_CHARS * 2)
    previous: Optional[dict] = None


class FlowForm(BaseModel):
    # "" | "hermes:<model>" | "runner:<name>" | "model:<selection id>" (utils/video_script_flow.py)
    writer: str = Field(default="", max_length=500)
    reviewer: str = Field(default="", max_length=500)
    approval: Literal["auto", "user"] = "auto"


async def prep_model(request: Request, user) -> tuple[str, str]:
    """(id, name) of the user's gpt-chat, else the model 精答 plans with."""
    from open_webui.routers import answers
    from open_webui.utils import assistant_library as lib
    from open_webui.utils.auto_routing import preferred_routing_model

    models, ambiguous = await answers._models(request, user)
    _, bases = lib.library(models, user)
    preferred = preferred_routing_model(bases, models)
    if preferred:
        return preferred, lib.base_name(bases, preferred) or "gpt-chat"
    planner = answers._resolve_planner(None, models, ambiguous, user)
    return planner["model"], planner.get("name") or planner["model"]


def _tools(request: Request, user, model_id: str, model_name: str, kind: str, flow: Optional[dict] = None) -> prep.Tools:
    from open_webui.utils import decision_model as dm
    from open_webui.utils.chat import generate_chat_completion
    from open_webui.utils.discussion_room import iterate_completion

    async def ask(messages: list[dict]) -> str:
        payload = {"model": model_id, "stream": True, "messages": messages, "metadata": {"task": "studio_prep"}}
        text = ""
        async for kind, part in iterate_completion(await generate_chat_completion(request, payload, user)):
            if kind == "content":
                text += part
        return text

    async def search(text: str) -> dict:
        from open_webui.routers import discussions

        return await discussions._search(request, user, model_id, text, [])

    async def open_deeper(kind: str, question: str, context: str) -> str:
        from open_webui.routers import answers, discussions

        opener = answers.open_for_chat if kind == "answer" else discussions.open_for_chat
        return await opener(request, user, question=question, context={"text": context, "title": "视频工作台"}, origin=None)

    async def deeper_result(kind: str, chat_id: str) -> Optional[dict]:
        return run_result(kind, chat_id, user.id)

    async def decide(run):
        return await dm.decide(request, user, "video", run)

    # 视频工作台's choices (web / 精答 / 讨论 first) go to the user's 辅助决策模型 when one is set
    assisted = kind == "video" and bool(dm.current(user))
    flow = flow or {}
    return prep.Tools(ask=ask, search=search, open_deeper=open_deeper, deeper_result=deeper_result, model_name=model_name,
                      decide=decide if assisted else None,
                      writer=vsf.actor(request, user, flow.get("writer") or "", "writer"),
                      reviewer=vsf.actor(request, user, flow.get("reviewer") or "", "reviewer"))


def _flow_brief(flow: Optional[dict], model_name: str) -> Optional[dict]:
    """Who writes / reviews this job and who approves, as the studio shows it."""
    if not flow:
        return None
    return {
        "writer": vsf.parse_ref(flow["writer"])[1] or model_name,
        "reviewer": vsf.parse_ref(flow["reviewer"])[1],
        "approval": flow["approval"],
    }


def run_result(kind: str, chat_id: str, user_id: str) -> Optional[dict]:
    """The 精答 / 讨论 in ``chat_id``: None while it runs, else its status and answer / conclusion."""
    from open_webui.utils import answer_desk as desk
    from open_webui.utils import discussion_room as room
    from open_webui.utils.mode_dispatch import report_of

    chat = Chats.get_chat_by_id_and_user_id(chat_id, user_id)
    if chat is None:
        return {"status": "deleted", "content": ""}
    if kind == "answer":
        from open_webui.routers import answers

        if chat.id in desk.LIVE:
            return None
        run = answers._stored_run(chat)
        terminal = desk.TERMINAL_STATUSES
    else:
        from open_webui.routers import discussions

        if chat.id in room.LIVE:
            return None
        asks = discussions._asks_of(chat)
        run = asks[-1] if asks else None
        terminal = room.TERMINAL_STATUSES
    if not isinstance(run, dict):
        return {"status": "error", "content": ""}
    if run.get("status") not in terminal:
        return None
    _, content, _ = report_of(kind, chat_id, run)
    return {"status": run.get("status"), "content": content}


def _own(job_id: str, user) -> prep.Job:
    job = prep.get_job(job_id, user.id)
    if job is None:
        raise HTTPException(404, "这次增强已经不在了")
    return job


async def _flow_state(request: Request, user, flow: Optional[dict] = None) -> dict:
    found = await vsf.candidates(request, user)
    flow = flow or vsf.current(user)
    by_ref = {o["ref"]: o for o in found["options"]}
    return {
        "flow": flow,
        # a stored choice that is gone stays named, so the user sees what is set
        "missing": [flow[r] for r in ("writer", "reviewer") if flow[r] and flow[r] not in by_ref],
        **found,
    }


@router.get("/flow")
async def get_flow(request: Request, options: bool = True, user=Depends(get_verified_user)):
    """视频剧本流程: the user's setting and (``options``) what can be picked (Hermes models, runners,
    HaloWebUI models). The video studio reads the setting alone."""
    if not options:
        return {"flow": vsf.current(user)}
    return await _flow_state(request, user)


@router.post("/flow")
async def set_flow(request: Request, form: FlowForm, user=Depends(get_verified_user)):
    flow = vsf.normalize(form.model_dump())
    if any(form.model_dump()[r].strip() and not flow[r] for r in ("writer", "reviewer")):
        raise HTTPException(400, "选择的执行者格式不对")
    stored = vsf.current(user)
    found = await vsf.candidates(request, user)
    for role in ("writer", "reviewer"):
        # an unchanged choice may stay even when it is gone for now (Hermes down, runner off)
        if flow[role] != stored[role] and not vsf.known(found["options"], flow[role]):
            raise HTTPException(400, "这个执行者现在不能选（不存在、没有权限或 Hermes 连不上）")
    flow = vsf.save(user.id, flow)
    return await _flow_state(request, user, flow)


@router.post("/")
async def start(request: Request, form: StartForm, user=Depends(get_verified_user)):
    if not form.idea.strip():
        raise HTTPException(400, "先写下需求")
    if form.feedback.strip() and not form.draft.strip():
        raise HTTPException(400, "没有要修改的剧本")
    if prep.running_for(user.id) >= prep.MAX_RUNNING_PER_USER:
        raise HTTPException(429, f"已有 {prep.MAX_RUNNING_PER_USER} 个增强在进行，等它们完成再试")
    research = form.research and bool(getattr(request.app.state.config, "ENABLE_WEB_SEARCH", True))
    try:
        model_id, model_name = await prep_model(request, user)
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        log.info("studio prep: no model (%s)", type(exc).__name__)
        raise HTTPException(400, "没有可用来增强的文本模型")
    flow = vsf.current(user) if form.kind == "video" else None
    job = prep.start_job(
        user.id,
        kind=form.kind,
        idea=form.idea,
        settings=form.settings,
        research=research,
        deeper=form.deeper,
        tools=_tools(request, user, model_id, model_name, form.kind, flow),
        draft=form.draft,
        feedback=form.feedback,
        previous=form.previous,
        flow=_flow_brief(flow, model_name),
    )
    return job.public()


@router.get("/{job_id}")
async def get(job_id: str, user=Depends(get_verified_user)):
    return _own(job_id, user).public()


@router.post("/{job_id}/cancel")
async def cancel(job_id: str, user=Depends(get_verified_user)):
    job = _own(job_id, user)
    prep.cancel_job(job)
    return job.public()
