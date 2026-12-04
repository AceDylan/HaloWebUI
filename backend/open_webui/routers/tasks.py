from fastapi import APIRouter, Depends, HTTPException, Response, status, Request
from fastapi.responses import JSONResponse, RedirectResponse

from pydantic import BaseModel
from typing import Optional
import logging
import re

from open_webui.utils.chat import generate_chat_completion
from open_webui.utils.task import (
    title_generation_template,
    query_generation_template,
    image_prompt_generation_template,
    autocomplete_generation_template,
    tags_generation_template,
    emoji_generation_template,
    moa_response_generation_template,
    follow_up_generation_template,
)
from open_webui.utils.auth import get_admin_user, get_verified_user
from open_webui.constants import TASKS

from open_webui.utils.filter import (
    get_sorted_filter_ids,
    process_filter_functions,
)
from open_webui.utils.task import get_task_model_id, is_dedicated_image_generation_model
from open_webui.utils.folder_assignment import folder_assignment_template
from open_webui.utils.model_identity import get_model_selection_id, resolve_model_from_lookup

from open_webui.config import (
    DEFAULT_TITLE_GENERATION_PROMPT_TEMPLATE,
    DEFAULT_TAGS_GENERATION_PROMPT_TEMPLATE,
    DEFAULT_IMAGE_PROMPT_GENERATION_PROMPT_TEMPLATE,
    DEFAULT_QUERY_GENERATION_PROMPT_TEMPLATE,
    DEFAULT_AUTOCOMPLETE_GENERATION_PROMPT_TEMPLATE,
    DEFAULT_EMOJI_GENERATION_PROMPT_TEMPLATE,
    DEFAULT_MOA_GENERATION_PROMPT_TEMPLATE,
    DEFAULT_FOLLOW_UP_GENERATION_PROMPT_TEMPLATE,
    DEFAULT_FOLDER_AUTO_ASSIGNMENT_PROMPT_TEMPLATE,
)
from open_webui.env import SRC_LOG_LEVELS
from open_webui.utils.models import get_all_models


log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])

router = APIRouter()

TASK_CONFIG_FIELDS = (
    "TASK_MODEL",
    "TASK_MODEL_EXTERNAL",
    "TITLE_GENERATION_PROMPT_TEMPLATE",
    "IMAGE_PROMPT_GENERATION_PROMPT_TEMPLATE",
    "ENABLE_AUTOCOMPLETE_GENERATION",
    "AUTOCOMPLETE_GENERATION_INPUT_MAX_LENGTH",
    "TAGS_GENERATION_PROMPT_TEMPLATE",
    "ENABLE_TAGS_GENERATION",
    "ENABLE_TITLE_GENERATION",
    "ENABLE_FOLDER_AUTO_ASSIGNMENT",
    "FOLDER_AUTO_ASSIGNMENT_PROMPT_TEMPLATE",
    "ENABLE_SEARCH_QUERY_GENERATION",
    "ENABLE_RETRIEVAL_QUERY_GENERATION",
    "AUTO_WEB_SEARCH_DECISION_USE_MAIN_MODEL",
    "QUERY_GENERATION_PROMPT_TEMPLATE",
    "TOOLS_FUNCTION_CALLING_PROMPT_TEMPLATE",
    "CODE_INTERPRETER_PROMPT_TEMPLATE",
)

TASK_CONFIG_NULLABLE_FIELDS = {
    "TASK_MODEL",
    "TASK_MODEL_EXTERNAL",
}


def _serialize_task_config(request: Request) -> dict:
    return {
        field: getattr(request.app.state.config, field)
        for field in TASK_CONFIG_FIELDS
    }


async def _get_request_models(request: Request, user) -> dict:
    if getattr(request.state, "direct", False) and hasattr(request.state, "model"):
        model = request.state.model
        return {
            get_model_selection_id(model) or model["id"]: model,
            model["id"]: model,
        }

    models = getattr(request.state, "MODELS", None) or {}
    if not models:
        await get_all_models(request, user=user)
        models = getattr(request.state, "MODELS", None) or {}
    return models


def _resolve_task_model_id(request: Request, models: dict, model_id: str) -> str:
    model = resolve_model_from_lookup(
        models,
        getattr(request.state, "MODELS_AMBIGUOUS", set()) or set(),
        model_id,
    )
    if not model:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Model not found",
        )
    return get_model_selection_id(model) or model_id


def _get_ambiguous_model_aliases(request: Request) -> set:
    return getattr(request.state, "MODELS_AMBIGUOUS", set()) or set()


def _external_task_model_guard(
    request: Request, models: dict, model_id: str, task_model_id: str, form_data: dict
):
    """Safety guard for callers (image-only / multi-model discussion) that must
    NOT dispatch a text completion to a dedicated image model. The caller passes
    `require_external_task_model=True` to indicate the originating chat model
    can't serve text — in that case we only proceed if an external task model
    is configured and is itself a text model. Returns a JSONResponse to send
    back instead of running the task, or None when the task may proceed."""
    if not form_data.get("require_external_task_model"):
        return None

    problem = _external_task_model_problem(request, models, model_id, task_model_id)
    if problem:
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"detail": problem, "skipped": True},
        )
    return None


def _external_task_model_problem(
    request: Request, models: dict, model_id: str, task_model_id: str
) -> Optional[str]:
    """Why ``task_model_id`` cannot stand in for the chat model ``model_id``
    (None: it can). A Hermes agent is no task model either: asking it would
    start an agent run."""
    from open_webui.utils.hermes_agent import is_hermes_agent_model

    configured_external = (request.app.state.config.TASK_MODEL_EXTERNAL or "").strip()
    if not configured_external or task_model_id == model_id:
        return "External task model required for this session"
    if is_dedicated_image_generation_model(models.get(task_model_id)):
        return "External task model resolves to an image model"
    if is_hermes_agent_model(models.get(task_model_id) or task_model_id):
        return "External task model resolves to a Hermes agent"
    return None


async def external_task_model_problem(request: Request, user, model_id: str) -> Optional[str]:
    """Why a background task for a chat on ``model_id`` (a Hermes agent, an
    image model) has no external task model to run on; None when it has one.
    Lets a caller skip before recording anything; the endpoints still guard
    the same with ``require_external_task_model``."""
    models = await _get_request_models(request, user)
    try:
        model_id = _resolve_task_model_id(request, models, model_id)
    except HTTPException:
        return f"model {model_id!r} is not available"
    task_model_id = get_task_model_id(
        model_id,
        request.app.state.config.TASK_MODEL,
        request.app.state.config.TASK_MODEL_EXTERNAL,
        models,
        _get_ambiguous_model_aliases(request),
    )
    return _external_task_model_problem(request, models, model_id, task_model_id)


##################################
#
# Task Endpoints
#
##################################


@router.get("/config")
async def get_task_config(request: Request, user=Depends(get_verified_user)):
    return _serialize_task_config(request)


class TaskConfigForm(BaseModel):
    TASK_MODEL: Optional[str] = None
    TASK_MODEL_EXTERNAL: Optional[str] = None
    ENABLE_TITLE_GENERATION: Optional[bool] = None
    TITLE_GENERATION_PROMPT_TEMPLATE: Optional[str] = None
    IMAGE_PROMPT_GENERATION_PROMPT_TEMPLATE: Optional[str] = None
    ENABLE_AUTOCOMPLETE_GENERATION: Optional[bool] = None
    AUTOCOMPLETE_GENERATION_INPUT_MAX_LENGTH: Optional[int] = None
    TAGS_GENERATION_PROMPT_TEMPLATE: Optional[str] = None
    ENABLE_TAGS_GENERATION: Optional[bool] = None
    ENABLE_FOLDER_AUTO_ASSIGNMENT: Optional[bool] = None
    FOLDER_AUTO_ASSIGNMENT_PROMPT_TEMPLATE: Optional[str] = None
    ENABLE_SEARCH_QUERY_GENERATION: Optional[bool] = None
    ENABLE_RETRIEVAL_QUERY_GENERATION: Optional[bool] = None
    AUTO_WEB_SEARCH_DECISION_USE_MAIN_MODEL: Optional[bool] = None
    QUERY_GENERATION_PROMPT_TEMPLATE: Optional[str] = None
    TOOLS_FUNCTION_CALLING_PROMPT_TEMPLATE: Optional[str] = None
    CODE_INTERPRETER_PROMPT_TEMPLATE: Optional[str] = None


@router.post("/config/update")
async def update_task_config(
    request: Request, form_data: TaskConfigForm, user=Depends(get_admin_user)
):
    updates = form_data.model_dump(exclude_unset=True)

    for field, value in updates.items():
        if value is None and field not in TASK_CONFIG_NULLABLE_FIELDS:
            continue

        setattr(request.app.state.config, field, value)

    return _serialize_task_config(request)


@router.post("/title/completions")
async def generate_title(
    request: Request, form_data: dict, user=Depends(get_verified_user)
):
    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data["model"])

    task_model_id = get_task_model_id(
        model_id,
        request.app.state.config.TASK_MODEL,
        request.app.state.config.TASK_MODEL_EXTERNAL,
        models,
        _get_ambiguous_model_aliases(request),
    )

    guard = _external_task_model_guard(request, models, model_id, task_model_id, form_data)
    if guard is not None:
        return guard

    log.debug(
        f"generating chat title using model {task_model_id} for user {user.email} "
    )

    if request.app.state.config.TITLE_GENERATION_PROMPT_TEMPLATE != "":
        template = request.app.state.config.TITLE_GENERATION_PROMPT_TEMPLATE
    else:
        template = DEFAULT_TITLE_GENERATION_PROMPT_TEMPLATE

    messages = form_data["messages"]

    # Remove reasoning details from the messages
    for message in messages:
        message["content"] = re.sub(
            r"<details\s+type=\"reasoning\"[^>]*>.*?<\/details>",
            "",
            message["content"],
            flags=re.S,
        ).strip()

    content = title_generation_template(
        template,
        messages,
        {
            "name": user.name,
            "location": user.info.get("location") if user.info else None,
        },
    )

    payload = {
        "model": task_model_id,
        "messages": [{"role": "user", "content": content}],
        "stream": False,
        **(
            {"max_tokens": 1000}
            if models[task_model_id].get("owned_by") == "ollama"
            else {
                "max_completion_tokens": 1000,
            }
        ),
        "metadata": {
            **(request.state.metadata if hasattr(request.state, "metadata") else {}),
            "task": str(TASKS.TITLE_GENERATION),
            "task_body": form_data,
            "chat_id": form_data.get("chat_id", None),
        },
    }

    try:
        return await generate_chat_completion(request, form_data=payload, user=user)
    except Exception as e:
        log.error("Exception occurred", exc_info=True)
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"detail": "An internal error has occurred."},
        )


@router.post("/folder/completions")
async def generate_folder_assignment(
    request: Request, form_data: dict, user=Depends(get_verified_user)
):
    """Ask the task model which of the caller-supplied folders fits the chat.

    Same model resolution and image-model guard as title generation. The body
    carries ``folders`` (name + description), the current ``title`` and the
    ``messages``; the answer is ``{"folder": "<exact name>"}`` or
    ``{"folder": null}``. This endpoint only produces a suggestion — the
    background task validates it against the user's real folders before
    moving anything."""
    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data["model"])

    task_model_id = get_task_model_id(
        model_id,
        request.app.state.config.TASK_MODEL,
        request.app.state.config.TASK_MODEL_EXTERNAL,
        models,
        _get_ambiguous_model_aliases(request),
    )

    guard = _external_task_model_guard(request, models, model_id, task_model_id, form_data)
    if guard is not None:
        return guard

    log.debug(
        f"generating folder assignment using model {task_model_id} for user {user.email} "
    )

    if request.app.state.config.FOLDER_AUTO_ASSIGNMENT_PROMPT_TEMPLATE != "":
        template = request.app.state.config.FOLDER_AUTO_ASSIGNMENT_PROMPT_TEMPLATE
    else:
        template = DEFAULT_FOLDER_AUTO_ASSIGNMENT_PROMPT_TEMPLATE

    folders = form_data.get("folders")
    candidates = [
        folder for folder in (folders if isinstance(folders, list) else []) if isinstance(folder, dict)
    ]
    content = folder_assignment_template(
        template,
        candidates,
        form_data.get("title"),
        form_data.get("messages") or [],
    )

    payload = {
        "model": task_model_id,
        "messages": [{"role": "user", "content": content}],
        "stream": False,
        **(
            {"max_tokens": 1000}
            if models[task_model_id].get("owned_by") == "ollama"
            else {
                "max_completion_tokens": 1000,
            }
        ),
        "metadata": {
            **(request.state.metadata if hasattr(request.state, "metadata") else {}),
            "task": str(TASKS.FOLDER_ASSIGNMENT),
            "task_body": form_data,
            "chat_id": form_data.get("chat_id", None),
        },
    }

    try:
        return await generate_chat_completion(request, form_data=payload, user=user)
    except Exception as e:
        log.error("Exception occurred", exc_info=True)
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"detail": "An internal error has occurred."},
        )


@router.post("/tags/completions")
async def generate_chat_tags(
    request: Request, form_data: dict, user=Depends(get_verified_user)
):
    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data["model"])

    task_model_id = get_task_model_id(
        model_id,
        request.app.state.config.TASK_MODEL,
        request.app.state.config.TASK_MODEL_EXTERNAL,
        models,
        _get_ambiguous_model_aliases(request),
    )

    log.debug(
        f"generating chat tags using model {task_model_id} for user {user.email} "
    )

    if request.app.state.config.TAGS_GENERATION_PROMPT_TEMPLATE != "":
        template = request.app.state.config.TAGS_GENERATION_PROMPT_TEMPLATE
    else:
        template = DEFAULT_TAGS_GENERATION_PROMPT_TEMPLATE

    content = tags_generation_template(
        template, form_data["messages"], {"name": user.name}
    )

    payload = {
        "model": task_model_id,
        "messages": [{"role": "user", "content": content}],
        "stream": False,
        "metadata": {
            **(request.state.metadata if hasattr(request.state, "metadata") else {}),
            "task": str(TASKS.TAGS_GENERATION),
            "task_body": form_data,
            "chat_id": form_data.get("chat_id", None),
        },
    }

    try:
        return await generate_chat_completion(request, form_data=payload, user=user)
    except Exception as e:
        log.error(f"Error generating chat completion: {e}")
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={"detail": "An internal error has occurred."},
        )


@router.post("/image_prompt/completions")
async def generate_image_prompt(
    request: Request, form_data: dict, user=Depends(get_verified_user)
):
    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data["model"])

    task_model_id = get_task_model_id(
        model_id,
        request.app.state.config.TASK_MODEL,
        request.app.state.config.TASK_MODEL_EXTERNAL,
        models,
        _get_ambiguous_model_aliases(request),
    )

    log.debug(
        f"generating image prompt using model {task_model_id} for user {user.email} "
    )

    if request.app.state.config.IMAGE_PROMPT_GENERATION_PROMPT_TEMPLATE != "":
        template = request.app.state.config.IMAGE_PROMPT_GENERATION_PROMPT_TEMPLATE
    else:
        template = DEFAULT_IMAGE_PROMPT_GENERATION_PROMPT_TEMPLATE

    content = image_prompt_generation_template(
        template,
        form_data["messages"],
        user={
            "name": user.name,
        },
    )

    payload = {
        "model": task_model_id,
        "messages": [{"role": "user", "content": content}],
        "stream": False,
        "metadata": {
            **(request.state.metadata if hasattr(request.state, "metadata") else {}),
            "task": str(TASKS.IMAGE_PROMPT_GENERATION),
            "task_body": form_data,
            "chat_id": form_data.get("chat_id", None),
        },
    }

    try:
        return await generate_chat_completion(request, form_data=payload, user=user)
    except Exception as e:
        log.error("Exception occurred", exc_info=True)
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"detail": "An internal error has occurred."},
        )


@router.post("/queries/completions")
async def generate_queries(
    request: Request, form_data: dict, user=Depends(get_verified_user)
):
    if form_data.get("skip_text_enhancements") and form_data.get("type") != "retrieval":
        return {
            "detail": "Query generation skipped for image session.",
            "skipped": True,
        }

    type = form_data.get("type")
    if type == "web_search":
        if not request.app.state.config.ENABLE_SEARCH_QUERY_GENERATION:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Search query generation is disabled",
            )
    elif type == "retrieval":
        if not request.app.state.config.ENABLE_RETRIEVAL_QUERY_GENERATION:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Query generation is disabled",
            )

    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data["model"])

    task_model_id = get_task_model_id(
        model_id,
        request.app.state.config.TASK_MODEL,
        request.app.state.config.TASK_MODEL_EXTERNAL,
        models,
        _get_ambiguous_model_aliases(request),
    )

    log.debug(
        f"generating {type} queries using model {task_model_id} for user {user.email}"
    )

    if (request.app.state.config.QUERY_GENERATION_PROMPT_TEMPLATE).strip() != "":
        template = request.app.state.config.QUERY_GENERATION_PROMPT_TEMPLATE
    else:
        template = DEFAULT_QUERY_GENERATION_PROMPT_TEMPLATE

    content = query_generation_template(
        template, form_data["messages"], {"name": user.name}
    )

    payload = {
        "model": task_model_id,
        "messages": [{"role": "user", "content": content}],
        "stream": False,
        "metadata": {
            **(request.state.metadata if hasattr(request.state, "metadata") else {}),
            "task": str(TASKS.QUERY_GENERATION),
            "task_body": form_data,
            "chat_id": form_data.get("chat_id", None),
        },
    }

    try:
        return await generate_chat_completion(request, form_data=payload, user=user)
    except Exception as e:
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"detail": str(e)},
        )


FOLLOWUP_QUERY_PROMPT = """### Task:
Notes were gathered from the web to answer the question below. Find the key facts the question needs that the notes do not cover, or cover only with outdated, vague or conflicting information, and write search queries for those gaps only.

### Guidelines:
- Respond **EXCLUSIVELY** with a JSON object, no other text.
- At most 2 queries; each one targets one specific missing fact (a name, number, date, the latest status, an official source).
- Never repeat or merely reorder a query that was already run.
- Write queries as search-engine keywords in the language the subject is best documented in.
- For time-sensitive facts, anchor the query to the actual date. Today's date is: {date}.
- If the notes already cover what the question needs, return: { "queries": [] }.

### Output:
{ "queries": ["query1"] }

### Question:
{question}

### Queries already run:
{asked}

### Notes:
{notes}
"""


async def generate_followup_queries(request: Request, form_data: dict, user) -> dict:
    """Search queries for what the web notes gathered for a question still miss (讨论台 / 精答
    look a second time). ``form_data``: model (the chat model whose task model writes them),
    question, asked (queries already run), notes (the notes as text). Not an endpoint."""
    import datetime

    values = {
        "date": datetime.date.today().isoformat(),
        "question": str(form_data.get("question") or "")[:2000],
        "asked": "\n".join(f"- {q}" for q in form_data.get("asked") or []) or "(none)",
        "notes": str(form_data.get("notes") or "")[:12000],
    }
    # one pass, so text in the notes that looks like a placeholder stays as it is
    content = re.sub(r"\{(date|question|asked|notes)\}", lambda m: values[m.group(1)], FOLLOWUP_QUERY_PROMPT)
    return await _query_task_completion(request, user, form_data, content)


async def _query_task_completion(request: Request, user, form_data: dict, content: str) -> dict:
    """One query-writing prompt through the task model of ``form_data["model"]``."""
    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data["model"])
    task_model_id = get_task_model_id(
        model_id,
        request.app.state.config.TASK_MODEL,
        request.app.state.config.TASK_MODEL_EXTERNAL,
        models,
        _get_ambiguous_model_aliases(request),
    )
    payload = {
        "model": task_model_id,
        "messages": [{"role": "user", "content": content}],
        "stream": False,
        "metadata": {
            **(request.state.metadata if hasattr(request.state, "metadata") else {}),
            "task": str(TASKS.QUERY_GENERATION),
            "chat_id": form_data.get("chat_id", None),
        },
    }
    return await generate_chat_completion(request, form_data=payload, user=user)


DOUYIN_KEYWORD_PROMPT = """### Task:
Plan a search inside Douyin (抖音)'s own search box for the question below. Douyin matches short topic words against the titles and hashtags of its videos and image posts, so write what creators would put in a title or a #tag, not a web search query.

### Guidelines:
- Respond **EXCLUSIVELY** with a JSON object, no other text.
- 1 to 3 keywords, each 2 to 12 characters: the subject (a person, place, product, game, show) plus at most one angle, e.g. 「上海情侣约会」「上海小众景点」「杨幂红毯」. Each keyword takes a different angle; never just reorder words.
- Keep names and titles whole (「我的世界」「视频剪辑」 stay as they are). Write in Chinese unless the subject is best known by a foreign name.
- Leave out words that only suit web search engines or describe the answer: site names (新华网, 百度百科, 知乎), 官网, 新闻, 简介, 资料, 信息, dates like 「12月」, and 抖音, 视频, 图片, 帮我, 整理, 分析.
- "sort": "likes" when the user wants the hottest / most popular / 爆款 / 最火; "newest" when they want the latest posts or what is happening now; otherwise "relevance".
- "days": 7 when only the last few days count (这几天, 本周); 180 when the user says recent (最近, 近期, 今年); otherwise 0. Today's date is: {date}.
- The web search queries below may name who or what the question refers to; use them only for that.

### Output:
{ "keywords": ["keyword1"], "sort": "relevance", "days": 0 }

### Question:
{question}

### Web search queries:
{queries}
"""


async def generate_douyin_keywords(request: Request, form_data: dict, user) -> dict:
    """Douyin search words (and sort / days) for a question — 抖音来源, utils/douyin_source.py.
    ``form_data``: model (the chat model whose task model writes them), question, queries (the
    web search's, for context). Not an endpoint."""
    import datetime

    values = {
        "date": datetime.date.today().isoformat(),
        "question": str(form_data.get("question") or "")[:2000],
        "queries": "\n".join(f"- {q}" for q in form_data.get("queries") or []) or "(none)",
    }
    content = re.sub(r"\{(date|question|queries)\}", lambda m: values[m.group(1)], DOUYIN_KEYWORD_PROMPT)
    return await _query_task_completion(request, user, form_data, content)


@router.post("/auto/completions")
async def generate_autocompletion(
    request: Request, form_data: dict, user=Depends(get_verified_user)
):
    if form_data.get("skip_text_enhancements"):
        return {
            "detail": "Autocompletion skipped for image session.",
            "skipped": True,
        }

    if not request.app.state.config.ENABLE_AUTOCOMPLETE_GENERATION:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Autocompletion generation is disabled",
        )

    type = form_data.get("type")
    prompt = form_data.get("prompt")
    messages = form_data.get("messages")

    if request.app.state.config.AUTOCOMPLETE_GENERATION_INPUT_MAX_LENGTH > 0:
        if (
            len(prompt)
            > request.app.state.config.AUTOCOMPLETE_GENERATION_INPUT_MAX_LENGTH
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Input prompt exceeds maximum length of {request.app.state.config.AUTOCOMPLETE_GENERATION_INPUT_MAX_LENGTH}",
            )

    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data["model"])

    task_model_id = get_task_model_id(
        model_id,
        request.app.state.config.TASK_MODEL,
        request.app.state.config.TASK_MODEL_EXTERNAL,
        models,
        _get_ambiguous_model_aliases(request),
    )

    log.debug(
        f"generating autocompletion using model {task_model_id} for user {user.email}"
    )

    if (request.app.state.config.AUTOCOMPLETE_GENERATION_PROMPT_TEMPLATE).strip() != "":
        template = request.app.state.config.AUTOCOMPLETE_GENERATION_PROMPT_TEMPLATE
    else:
        template = DEFAULT_AUTOCOMPLETE_GENERATION_PROMPT_TEMPLATE

    content = autocomplete_generation_template(
        template, prompt, messages, type, {"name": user.name}
    )

    payload = {
        "model": task_model_id,
        "messages": [{"role": "user", "content": content}],
        "stream": False,
        "metadata": {
            **(request.state.metadata if hasattr(request.state, "metadata") else {}),
            "task": str(TASKS.AUTOCOMPLETE_GENERATION),
            "task_body": form_data,
            "chat_id": form_data.get("chat_id", None),
        },
    }

    try:
        return await generate_chat_completion(request, form_data=payload, user=user)
    except Exception as e:
        log.error(f"Error generating chat completion: {e}")
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={"detail": "An internal error has occurred."},
        )


@router.post("/emoji/completions")
async def generate_emoji(
    request: Request, form_data: dict, user=Depends(get_verified_user)
):
    if form_data.get("skip_text_enhancements"):
        return {
            "detail": "Emoji generation skipped for image session.",
            "skipped": True,
        }

    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data["model"])

    task_model_id = get_task_model_id(
        model_id,
        request.app.state.config.TASK_MODEL,
        request.app.state.config.TASK_MODEL_EXTERNAL,
        models,
        _get_ambiguous_model_aliases(request),
    )

    log.debug(f"generating emoji using model {task_model_id} for user {user.email} ")

    template = DEFAULT_EMOJI_GENERATION_PROMPT_TEMPLATE

    content = emoji_generation_template(
        template,
        form_data["prompt"],
        {
            "name": user.name,
            "location": user.info.get("location") if user.info else None,
        },
    )

    payload = {
        "model": task_model_id,
        "messages": [{"role": "user", "content": content}],
        "stream": False,
        **(
            {"max_tokens": 4}
            if models[task_model_id].get("owned_by") == "ollama"
            else {
                "max_completion_tokens": 4,
            }
        ),
        "chat_id": form_data.get("chat_id", None),
        "metadata": {
            **(request.state.metadata if hasattr(request.state, "metadata") else {}),
            "task": str(TASKS.EMOJI_GENERATION),
            "task_body": form_data,
        },
    }

    try:
        return await generate_chat_completion(request, form_data=payload, user=user)
    except Exception as e:
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"detail": str(e)},
        )


@router.post("/follow_ups/completions")
async def generate_follow_ups(
    request: Request, form_data: dict, user=Depends(get_verified_user)
):
    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data["model"])

    task_model_id = get_task_model_id(
        model_id,
        request.app.state.config.TASK_MODEL,
        request.app.state.config.TASK_MODEL_EXTERNAL,
        models,
        _get_ambiguous_model_aliases(request),
    )

    log.debug(
        f"generating follow-ups using model {task_model_id} for user {user.email}"
    )

    template = DEFAULT_FOLLOW_UP_GENERATION_PROMPT_TEMPLATE

    content = follow_up_generation_template(
        template, form_data["messages"], {"name": user.name}
    )

    payload = {
        "model": task_model_id,
        "messages": [{"role": "user", "content": content}],
        "stream": False,
        **(
            {"max_tokens": 256}
            if models[task_model_id].get("owned_by") == "ollama"
            else {"max_completion_tokens": 256}
        ),
        "metadata": {
            **(request.state.metadata if hasattr(request.state, "metadata") else {}),
            "task": str(TASKS.FOLLOW_UP_GENERATION),
            "task_body": form_data,
            "chat_id": form_data.get("chat_id", None),
        },
    }

    try:
        return await generate_chat_completion(request, form_data=payload, user=user)
    except Exception as e:
        log.error(f"Error generating follow-ups: {e}")
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"detail": str(e)},
        )

@router.post("/moa/completions")
async def generate_moa_response(
    request: Request, form_data: dict, user=Depends(get_verified_user)
):

    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data["model"])

    template = DEFAULT_MOA_GENERATION_PROMPT_TEMPLATE

    content = moa_response_generation_template(
        template,
        form_data["prompt"],
        form_data["responses"],
    )

    payload = {
        "model": model_id,
        "messages": [{"role": "user", "content": content}],
        "stream": form_data.get("stream", False),
        "metadata": {
            **(request.state.metadata if hasattr(request.state, "metadata") else {}),
            "chat_id": form_data.get("chat_id", None),
            "task": str(TASKS.MOA_RESPONSE_GENERATION),
            "task_body": form_data,
        },
    }

    try:
        return await generate_chat_completion(request, form_data=payload, user=user)
    except Exception as e:
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"detail": str(e)},
        )


class ChatHandoffForm(BaseModel):
    chat_id: str
    # The model on screen (selection id); it writes the summary.
    model: str
    # Its context window as the composer counts it, to decide how much fits.
    context_tokens: Optional[int] = None


@router.post("/handoff")
async def create_chat_handoff(
    request: Request, form_data: ChatHandoffForm, user=Depends(get_verified_user)
):
    """总结后在新对话继续 (utils/chat_handoff.py): summarize the branch on
    screen with the chat's model and open a new chat that starts from it."""
    from open_webui.models.chats import ChatImportForm, Chats
    from open_webui.utils.chat_handoff import (
        branch_messages,
        build_handoff_chat,
        build_transcript,
        handoff_request_messages,
    )
    from open_webui.utils.folder_assignment import parse_completion_text
    from open_webui.utils.hermes_agent import is_hermes_agent_model

    chat = Chats.get_chat_by_id_and_user_id(form_data.chat_id, user.id)
    if not chat or not isinstance(chat.chat, dict):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat not found")

    transcript, omitted = build_transcript(
        branch_messages(chat.chat), form_data.context_tokens
    )
    if not transcript.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="这段对话还没有可以总结的内容"
        )

    models = await _get_request_models(request, user)
    model_id = _resolve_task_model_id(request, models, form_data.model)
    # An agent run or an image model cannot write the summary; the task model can.
    if is_hermes_agent_model(models.get(model_id) or model_id) or is_dedicated_image_generation_model(
        models.get(model_id)
    ):
        model_id = get_task_model_id(
            model_id,
            request.app.state.config.TASK_MODEL,
            request.app.state.config.TASK_MODEL_EXTERNAL,
            models,
            _get_ambiguous_model_aliases(request),
        )
        if is_hermes_agent_model(models.get(model_id) or model_id) or is_dedicated_image_generation_model(
            models.get(model_id)
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="当前模型不能写摘要，请在管理设置里配置一个文本任务模型",
            )

    payload = {
        "model": model_id,
        "messages": handoff_request_messages(transcript, omitted),
        "stream": False,
        "metadata": {
            "task": str(TASKS.CHAT_HANDOFF),
            "chat_id": chat.id,
        },
    }
    try:
        res = await generate_chat_completion(request, form_data=payload, user=user)
    except Exception as e:
        log.warning(f"chat handoff summary failed for chat {chat.id}: {e}")
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="写摘要失败，请稍后再试")

    summary = parse_completion_text(res if isinstance(res, dict) else None)
    if not summary:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="模型没有返回摘要")

    meta = chat.meta if isinstance(chat.meta, dict) else {}
    new_chat = Chats.import_chat(
        user.id,
        ChatImportForm(
            chat=build_handoff_chat(chat.chat, chat.id, summary, model_id),
            meta={"tags": list(meta.get("tags") or [])},
            pinned=False,
            folder_id=chat.folder_id,
            assistant_id=chat.assistant_id,
        ),
    )
    if not new_chat:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="新对话没有建成")

    return {
        "id": new_chat.id,
        "title": new_chat.title,
        "folder_id": new_chat.folder_id,
        "assistant_id": new_chat.assistant_id,
        "created_at": new_chat.created_at,
        "updated_at": new_chat.updated_at,
        "omitted": omitted,
    }
