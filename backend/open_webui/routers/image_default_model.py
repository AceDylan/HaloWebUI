"""默认生图模型 API: /api/v1/image-default-model — the user's own setting (utils/image_default_model.py).

GET  → {model, name, available, candidates, hermes}   ?brief=1 → {model} only (the image studio)
POST {model}       → the same state; for an admin also sent to Hermes (``hermes`` says how it went)
POST /hermes-sync  → send the stored value to Hermes again (admin)
"""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from open_webui.utils import image_default_model as idm
from open_webui.utils.auth import get_admin_user, get_verified_user

router = APIRouter()


class SetForm(BaseModel):
    # a selection id from the candidates; "" / null = 沿用原来的逻辑
    model: Optional[str] = Field(default=None, max_length=500)


async def _state(request: Request, user, hermes: Optional[dict] = None) -> dict:
    options = await idm.candidates(request, user)
    model = idm.current(user)
    current = next((c for c in options if c["id"] == model), None)
    engine, google_model = idm.hermes_engine(model)
    state = {
        "model": model or None,
        "name": current["name"] if current else None,
        # set, but the model is gone or no longer allowed: pictures then fail until it is changed
        "available": bool(current) if model else None,
        "candidates": options,
        # the model an unset default draws with: listed once, as 默认, not again as its own entry
        "default_id": idm.pick_engine(options, "gpt-image"),
        # what Hermes should draw with for this setting
        "hermes_wanted": {
            "engine": engine,
            "google_model": google_model,
            # false: Hermes has no route for this model and stays on gpt-image
            "same_model": idm.hermes_has_route(model),
        },
    }
    if getattr(user, "role", "") == "admin":
        state["hermes"] = hermes if hermes is not None else await idm.hermes_state(request, user)
    return state


@router.get("/")
async def get_image_default_model(request: Request, brief: bool = False, user=Depends(get_verified_user)):
    if brief:
        return {"model": idm.current(user) or None}
    return await _state(request, user)


@router.post("/")
async def set_image_default_model(request: Request, form: SetForm, user=Depends(get_verified_user)):
    model = (form.model or "").strip()
    if model and not any(c["id"] == model for c in await idm.candidates(request, user)):
        raise HTTPException(status_code=400, detail="这个模型不能用作默认生图模型（不存在、没有权限或不能画图）")
    idm.save(user.id, model)
    hermes = None
    if getattr(user, "role", "") == "admin":
        hermes = await idm.sync_hermes(request, user, model)
        # the engine's connection / key follow the chosen model (utils/hermes_model_sync.py)
        from open_webui.utils.hermes_model_sync import schedule_auto_sync

        schedule_auto_sync(request, user, reason="image_default_updated")
    return await _state(request, user, hermes)


@router.post("/hermes-sync")
async def sync_image_default_model(request: Request, user=Depends(get_admin_user)):
    return await _state(request, user, await idm.sync_hermes(request, user, idm.current(user)))
