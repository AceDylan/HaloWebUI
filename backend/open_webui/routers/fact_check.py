"""「核实」 on a sentence selected in an answer (utils/fact_check.py)."""

import logging

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from open_webui.utils import fact_check
from open_webui.utils.access_control import has_permission
from open_webui.utils.auth import get_verified_user

log = logging.getLogger(__name__)
router = APIRouter()

_running: set[str] = set()


class FactCheckForm(BaseModel):
    quote: str = Field(min_length=1, max_length=fact_check.QUOTE_MAX_CHARS)
    context: str = Field(default="", max_length=fact_check.CONTEXT_MAX_CHARS)
    question: str = Field(default="", max_length=fact_check.QUESTION_MAX_CHARS)


async def _tools(request: Request, user) -> fact_check.Tools:
    from open_webui.routers.studio_prep import prep_model
    from open_webui.utils.agent_web_search import search_for_agent
    from open_webui.utils.chat import generate_chat_completion
    from open_webui.utils.discussion_room import iterate_completion

    model_id, _name = await prep_model(request, user)

    async def ask(messages: list[dict]) -> str:
        payload = {"model": model_id, "stream": True, "messages": messages, "metadata": {"task": "fact_check"}}
        text = ""
        async for kind, part in iterate_completion(await generate_chat_completion(request, payload, user)):
            if kind == "content":
                text += part
        return text

    return fact_check.Tools(ask=ask, search=lambda question: search_for_agent(request, user, question))


@router.post("")
async def check(request: Request, form: FactCheckForm, user=Depends(get_verified_user)):
    config = request.app.state.config
    if not getattr(config, "ENABLE_WEB_SEARCH", False):
        raise HTTPException(400, "联网搜索没有开启，没法核实")
    if user.role != "admin" and not has_permission(user.id, "features.web_search", config.USER_PERMISSIONS):
        raise HTTPException(403, "你没有使用联网搜索的权限")
    if user.id in _running:
        raise HTTPException(429, "上一条还在核实，等它完成再试")
    _running.add(user.id)
    try:
        return await fact_check.check(await _tools(request, user), form.quote, form.context, form.question)
    except fact_check.FactCheckError as e:
        raise HTTPException(502, str(e))
    except HTTPException:
        raise
    except Exception:
        log.exception("fact check failed")
        raise HTTPException(502, "这次没有核实成，请稍后再试")
    finally:
        _running.discard(user.id)
