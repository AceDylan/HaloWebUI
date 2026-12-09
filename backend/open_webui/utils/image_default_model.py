"""默认生图模型: the image model used wherever a picture is made without one being picked.

Chosen in 设置 → 模型 → 生图 and kept per user on the server (``settings.image_default_model``,
a selection id from the image studio's list, so it keeps its connection). Empty = 沿用原来的逻辑
(the first discovered model, gpt-image here; templates keep their own model).

Where it applies (a model picked by hand always wins):

* ``images._image_generations`` — any request without ``model`` / ``model_ref``: the chat
  ``generate_image`` tool, the 图片生成 toggle on a text model, 结论配图 without a template;
* 结论配图 (精答 / 讨论台, ``mode_illustrate.picture_template``) and 视频封面
  (``video_cover.cover_model``): the template's prompt with this model instead of the template's;
* the image studio opens with it selected;
* Hermes (Telegram / QQ / 协作台配图 / 视频关键帧): saved by an admin, it is sent to Hermes as
  ``image_gen.default_engine`` (halowebui-teams plugin ``image_default.py``) — gpt-image,
  google (a Gemini image model) or offiagy; any other model leaves Hermes on gpt-image.
"""

import logging
import time
from typing import Any, Optional

from open_webui.utils.model_identity import parse_selection_id

log = logging.getLogger(__name__)

SETTING_KEY = "image_default_model"
OFFIAGY_MODEL_ID = "offiagy-image"
HERMES_PATH = "/v1/halo-teams/image-default"
HERMES_ENGINE_LABELS = {"gpt-image": "gpt-image", "google": "Google（Gemini 图片）", "offiagy": "offiagy"}


# --- the setting -----------------------------------------------------------------------------


def _settings_dict(user: Any) -> dict:
    settings = getattr(user, "settings", None)
    if settings is None:
        return {}
    if hasattr(settings, "model_dump"):
        settings = settings.model_dump()
    return settings if isinstance(settings, dict) else {}


def configured(user: Any) -> str:
    """The user's default image model (a selection id), or ""."""
    value = _settings_dict(user).get(SETTING_KEY)
    model = value.get("model") if isinstance(value, dict) else None
    return str(model or "").strip()


def current(user: Any) -> str:
    """``configured`` read from the database now: a change applies to the next picture anywhere."""
    from open_webui.models.users import Users

    try:
        fresh = Users.get_user_by_id(user.id)
    except Exception:  # noqa: BLE001 — the request's own copy then
        fresh = None
    return configured(fresh or user)


def for_user_id(user_id: str) -> str:
    """``current`` for code that only has the owner's id (covers, 结论配图)."""
    from open_webui.models.users import Users

    try:
        user = Users.get_user_by_id(user_id) if user_id else None
    except Exception:  # noqa: BLE001
        log.warning("image default model: could not read user %s", user_id, exc_info=True)
        return ""
    return configured(user) if user else ""


def save(user_id: str, model: str) -> None:
    """Store (or with "" clear) the user's default image model."""
    from open_webui.models.users import Users
    from open_webui.utils.auth import invalidate_cached_user

    Users.patch_user_settings_by_id(
        user_id,
        {SETTING_KEY: {"model": model, "updated_at": int(time.time())}},
        replace_paths={(SETTING_KEY,)},
    )
    invalidate_cached_user(user_id)


def with_default(form: Any, user: Any) -> Any:
    """*form* (a GenerateImageForm) with the user's default model when it names none."""
    if str(getattr(form, "model", None) or "").strip() or getattr(form, "model_ref", None):
        return form
    model = current(user)
    return form.model_copy(update={"model": model}) if model else form


# --- what a model is to Hermes -------------------------------------------------------------------


def provider_of(model: str) -> str:
    """openai / gemini / grok / offiagy for a selection id or bare model id ("" unknown)."""
    value = str(model or "").strip()
    if not value:
        return ""
    if value == OFFIAGY_MODEL_ID:
        return "offiagy"
    parsed = parse_selection_id(value)
    if parsed:
        return str((parsed.get("model_ref") or {}).get("provider") or "").lower()
    return ""


def model_id_of(model: str) -> str:
    value = str(model or "").strip()
    parsed = parse_selection_id(value)
    return str(parsed["model_id"]) if parsed else value


def hermes_engine(model: str) -> tuple[str, str]:
    """(engine, google model) Hermes draws with for this HaloWebUI default ("" = 沿用 → gpt-image).

    A Gemini image model becomes google with that model; offiagy stays offiagy; everything else —
    gpt-image itself, or a model Hermes has no route for — is gpt-image."""
    provider = provider_of(model)
    if provider == "offiagy":
        return "offiagy", ""
    if provider == "gemini":
        return "google", model_id_of(model)
    return "gpt-image", ""


def hermes_has_route(model: str) -> bool:
    """Hermes draws with this very model ("" = 沿用, gpt-image, counts as yes)."""
    if not model:
        return True
    if provider_of(model) in ("gemini", "offiagy"):
        return True
    return model_id_of(model).lower().startswith(("gpt-image", "chatgpt-image"))


def engine_label(model: str) -> str:
    """How the chat tool names the default engine (``generate_image``'s ``engine`` description)."""
    if not model:
        return "gpt-image"
    engine, google_model = hermes_engine(model)
    if engine == "google":
        return f"Google ({google_model})"
    if engine == "offiagy":
        return "offiagy"
    return model_id_of(model)


def engine_param(user: Any, offiagy: bool) -> dict:
    """``generate_image``'s ``engine`` argument, naming the user's default (same contract as Hermes'
    image_generate: the model decides from the user's words, no keyword rules)."""
    engines = ["gpt-image", "google", *(["offiagy"] if offiagy else [])]
    default = engine_label(current(user))
    return {
        "type": "string",
        "enum": engines,
        "description": (
            f"Omit to use the default image model ({default}, chosen in the user's settings). Name an "
            "engine only when the user explicitly asks for this picture to be made with it: "
            "\"google\" = Google / Gemini / nano banana image generation, \"gpt-image\" = GPT Image"
            + (", \"offiagy\" = offiagy / agy" if offiagy else "")
            + ". Mentioning an engine without asking for it, or declining it, keeps the default. "
            "Only gpt-image makes animated GIFs."
        ),
    }


# --- the image studio's list -----------------------------------------------------------------


async def candidates(request, user) -> list[dict]:
    """The models the image studio lists (with offiagy for an admin), as setting options."""
    from open_webui.routers.images import get_models

    models = await get_models(request, context="workspace", user=user)
    out = []
    for model in models or []:
        if not isinstance(model, dict):
            continue
        value = str(model.get("selection_id") or model.get("id") or "").strip()
        if not value:
            continue
        out.append(
            {
                "id": value,
                "name": str(model.get("name") or model.get("id") or value),
                "connection": str(model.get("connection_name") or ""),
                "provider": str(model.get("provider") or provider_of(value) or ""),
            }
        )
    return out


async def engine_model(request, user, engine: str) -> Optional[str]:
    """The studio model behind a ``generate_image`` engine name (None: none listed)."""
    if engine == "offiagy":
        return OFFIAGY_MODEL_ID
    return pick_engine(await candidates(request, user), engine)


def pick_engine(options: list[dict], engine: str) -> Optional[str]:
    """The first of *options* (``candidates``) a gpt-image / google engine draws with.

    For gpt-image that is also what an unset default resolves to (the first OpenAI image model),
    so the setting lists it once, as the default."""
    want = {"gpt-image": "openai", "google": "gemini"}.get(engine)
    if not want:
        return None
    matching = [o for o in options if o["provider"] == want]
    if want == "openai":
        matching = [o for o in matching if "image" in model_id_of(o["id"]).lower()] or matching
    return matching[0]["id"] if matching else None


# --- Hermes ----------------------------------------------------------------------------------


async def hermes_state(request, user) -> dict:
    """What Hermes draws with now: {engine, google_model, engines} or {error}."""
    from open_webui.utils.hermes_routing import _routing_call

    try:
        body = await _routing_call(request, user, "GET", "", base=HERMES_PATH, timeout=8)
    except Exception as exc:  # noqa: BLE001 — shown next to the setting, never fatal
        return {"error": _hermes_error(exc)}
    return {
        "engine": str(body.get("engine") or ""),
        "google_model": str(body.get("google_model") or ""),
        "engines": [str(e) for e in body.get("engines") or [] if isinstance(e, str)],
    }


async def sync_hermes(request, user, model: str) -> dict:
    """Send the default to Hermes; {engine, google_model, engines} or {error}."""
    from open_webui.utils.hermes_routing import _routing_call

    engine, google_model = hermes_engine(model)
    body: dict = {"engine": engine}
    if google_model:
        body["google_model"] = google_model
    try:
        answer = await _routing_call(request, user, "PUT", "", json=body, base=HERMES_PATH, timeout=15)
    except Exception as exc:  # noqa: BLE001
        log.warning("image default model: Hermes sync failed: %s", type(exc).__name__)
        return {"error": _hermes_error(exc)}
    return {
        "engine": str(answer.get("engine") or engine),
        "google_model": str(answer.get("google_model") or google_model),
        "engines": [str(e) for e in answer.get("engines") or [] if isinstance(e, str)],
    }


def _hermes_error(exc: BaseException) -> str:
    detail = getattr(exc, "detail", None) or getattr(exc, "message", None) or str(exc)
    text = " ".join(str(detail or type(exc).__name__).split())
    return text[:200] or "连不上 Hermes"
