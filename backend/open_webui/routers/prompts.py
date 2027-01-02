import re
import uuid
from typing import Optional

from open_webui.models.prompts import (
    PromptForm,
    PromptMetaForm,
    PromptListResponse,
    PromptModel,
    Prompts,
)
from open_webui.constants import ERROR_MESSAGES
from fastapi import APIRouter, Depends, HTTPException, Query, status, Request
from open_webui.utils.auth import get_verified_user
from open_webui.utils.access_control import (
    access_control_changed,
    can_read_resource,
    can_write_resource,
    ensure_requested_access_control_allowed,
    ensure_resource_acl_change_allowed,
    has_permission,
    normalize_access_control,
)
from open_webui.utils.prompt_migration import (
    hydrate_prompts_for_user,
    migrate_user_legacy_templates,
    validate_and_normalize_prompt_data,
)

router = APIRouter()


def _prompt_response(prompt, user):
    if not prompt:
        raise HTTPException(400, ERROR_MESSAGES.DEFAULT())
    return hydrate_prompts_for_user([prompt], user)[0]


def _check_workspace_permission(request, user, acl):
    if user.role == "admin" or acl == normalize_access_control({}) or acl == {}:
        return
    if not has_permission(user.id, "workspace.prompts", request.app.state.config.USER_PERMISSIONS):
        raise HTTPException(401, ERROR_MESSAGES.UNAUTHORIZED)


def _check_command(command):
    if not re.fullmatch(r"[a-zA-Z0-9-]+", command):
        raise HTTPException(400, "命令只能包含英文字母、数字和连字符")
    if Prompts.get_prompt_by_command(command):
        raise HTTPException(400, ERROR_MESSAGES.COMMAND_TAKEN)


def _new_command():
    while True:
        command = "tpl-" + uuid.uuid4().hex[:8]
        if not Prompts.get_prompt_by_command(command):
            return command


############################
# GetPrompts (unpaginated, legacy)
############################


@router.get("/", response_model=list[PromptModel])
async def get_prompts(user=Depends(get_verified_user)):
    migrate_user_legacy_templates(user.id)
    if user.role == "admin":
        prompts = Prompts.get_prompts()
    else:
        prompts = Prompts.get_prompts_by_user_id(user.id, "read")
    return hydrate_prompts_for_user(prompts, user)


############################
# GetPromptList (paginated)
############################


@router.get("/list", response_model=PromptListResponse)
async def get_prompt_list(
    page: int = Query(1, ge=1),
    limit: int = Query(30, ge=1, le=100),
    order_by: str = Query("updated_at"),
    user=Depends(get_verified_user),
):
    migrate_user_legacy_templates(user.id)
    if user.role == "admin":
        result = Prompts.get_prompts_paginated(
            page=page, limit=limit, order_by=order_by
        )
    else:
        # For non-admin, still use access-filtered list then paginate in-memory
        all_prompts = Prompts.get_prompts_by_user_id(user.id, "write")
        total = len(all_prompts)
        start = (page - 1) * limit
        items = all_prompts[start : start + limit]
        result = PromptListResponse(items=items, total=total)
    result.items = hydrate_prompts_for_user(result.items, user)
    return result


############################
# What the person keeps typing (utils/prompt_said.py)
############################


@router.get("/said")
def get_repeated_questions(user=Depends(get_verified_user)):
    """Only the person's own messages, an admin's too, counted here; no model is asked."""
    from open_webui.utils.prompt_said import said

    known = [
        prompt.content
        for prompt in Prompts.get_prompts_by_user_id(user.id, "read")
        if prompt.is_active
    ]
    return {"items": said(user.id, known)}


@router.get("/asked")
def get_past_questions(seed: int = Query(0, ge=0), user=Depends(get_verified_user)):
    """真题擂台: a handful of the person's own first questions, to ask two models again."""
    from open_webui.utils.prompt_said import asked

    return {"items": asked(user.id, seed)}


############################
# CreateNewPrompt
############################


@router.post("/create", response_model=Optional[PromptModel])
async def create_new_prompt(
    request: Request, form_data: PromptForm, user=Depends(get_verified_user)
):
    # Persist what we checked: malformed ID lists must not become wildcard grants.
    if form_data.access_control:
        form_data.access_control = normalize_access_control(form_data.access_control)
    _check_workspace_permission(request, user, form_data.access_control)
    ensure_requested_access_control_allowed(
        request,
        user,
        form_data.access_control,
        public_permission_key="sharing.public_prompts",
    )

    if form_data.command:
        _check_command(form_data.command)
    else:
        form_data.command = _new_command()
    form_data.data = validate_and_normalize_prompt_data(user, form_data.data)
    return _prompt_response(Prompts.insert_new_prompt(user.id, form_data), user)


############################
# GetPromptById
############################


@router.get("/id/{prompt_id}", response_model=Optional[PromptModel])
async def get_prompt_by_id(prompt_id: str, user=Depends(get_verified_user)):
    prompt = Prompts.get_prompt_by_id(prompt_id)
    if not prompt:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if can_read_resource(user, prompt):
        return _prompt_response(prompt, user)

    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
    )


############################
# UpdatePromptById
############################


@router.post("/id/{prompt_id}/update", response_model=Optional[PromptModel])
async def update_prompt_by_id(
    request: Request,
    prompt_id: str,
    form_data: PromptForm,
    user=Depends(get_verified_user),
):
    return _update_prompt(request, user, Prompts.get_prompt_by_id(prompt_id), form_data)


def _update_prompt(request, user, prompt, form_data):
    if not prompt:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if not can_write_resource(user, prompt):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )

    if "access_control" not in form_data.model_fields_set:
        form_data.access_control = prompt.access_control
    elif form_data.access_control:
        form_data.access_control = normalize_access_control(form_data.access_control)

    if access_control_changed(prompt.access_control, form_data.access_control):
        _check_workspace_permission(request, user, form_data.access_control)
    ensure_resource_acl_change_allowed(
        request,
        user,
        prompt,
        form_data.access_control,
        public_permission_key="sharing.public_prompts",
    )

    if form_data.command and form_data.command != prompt.command:
        _check_command(form_data.command)
    form_data.data = validate_and_normalize_prompt_data(user, form_data.data, prompt)
    return _prompt_response(Prompts.update_prompt_by_id(prompt.id, form_data), user)


############################
# UpdatePromptMetaById
############################


@router.post("/id/{prompt_id}/meta", response_model=Optional[PromptModel])
async def update_prompt_meta_by_id(
    prompt_id: str,
    form_data: PromptMetaForm,
    user=Depends(get_verified_user),
):
    prompt = Prompts.get_prompt_by_id(prompt_id)
    if not prompt:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if not can_write_resource(user, prompt):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )

    result = Prompts.update_prompt_meta_by_id(prompt_id, form_data)
    return _prompt_response(result, user)


############################
# One use of a prompt, for 「多久没用」
############################


@router.post("/id/{prompt_id}/used", response_model=bool)
async def mark_prompt_used_by_id(prompt_id: str, user=Depends(get_verified_user)):
    prompt = Prompts.get_prompt_by_id(prompt_id)
    if not prompt or not can_read_resource(user, prompt):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )
    return Prompts.mark_used(prompt_id)


############################
# TogglePromptById
############################


@router.post("/id/{prompt_id}/toggle", response_model=Optional[PromptModel])
async def toggle_prompt_by_id(
    prompt_id: str,
    user=Depends(get_verified_user),
):
    prompt = Prompts.get_prompt_by_id(prompt_id)
    if not prompt:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if not can_write_resource(user, prompt):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )

    result = Prompts.toggle_prompt_by_id(prompt_id, not prompt.is_active)
    return _prompt_response(result, user)


############################
# DeletePromptById
############################


@router.delete("/id/{prompt_id}/delete", response_model=bool)
async def delete_prompt_by_id(prompt_id: str, user=Depends(get_verified_user)):
    prompt = Prompts.get_prompt_by_id(prompt_id)
    if not prompt:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if not can_write_resource(user, prompt):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )

    return Prompts.delete_prompt_by_id(prompt_id)


############################
# Legacy command-based endpoints (backward compatibility)
############################


@router.get("/command/{command}", response_model=Optional[PromptModel])
async def get_prompt_by_command(command: str, user=Depends(get_verified_user)):
    prompt = Prompts.get_prompt_by_command(command)

    if prompt:
        if can_read_resource(user, prompt):
            return _prompt_response(prompt, user)
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=ERROR_MESSAGES.NOT_FOUND,
    )


@router.post("/command/{command}/update", response_model=Optional[PromptModel])
async def update_prompt_by_command(
    request: Request,
    command: str,
    form_data: PromptForm,
    user=Depends(get_verified_user),
):
    return _update_prompt(request, user, Prompts.get_prompt_by_command(command), form_data)


@router.post("/command/{command}/toggle", response_model=Optional[PromptModel])
async def toggle_prompt_by_command(
    command: str,
    user=Depends(get_verified_user),
):
    prompt = Prompts.get_prompt_by_command(command)
    if not prompt:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if not can_write_resource(user, prompt):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )

    result = Prompts.toggle_prompt_by_id(prompt.id, not prompt.is_active)
    return _prompt_response(result, user)


@router.delete("/command/{command}/delete", response_model=bool)
async def delete_prompt_by_command(command: str, user=Depends(get_verified_user)):
    prompt = Prompts.get_prompt_by_command(command)
    if not prompt:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ERROR_MESSAGES.NOT_FOUND,
        )

    if not can_write_resource(user, prompt):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )

    return Prompts.delete_prompt_by_command(command)
