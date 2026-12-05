"""视频剧本流程: who writes the video studio's script (提示词增强), who reviews it, and who has the
last word — the user's own setting, kept on the server (every device), edited in 设置 → 界面.

    writer    ""  the enhancement model as before (gpt-chat, see routers/studio_prep.prep_model)
              "hermes:<model>"  a model Hermes has configured, called by Hermes
              "runner:<name>"   a runner (officlaude, codex …) run once by Hermes, in a scratch directory
              "model:<id>"      a HaloWebUI text model (a selection id: it keeps its connection)
    reviewer  ""  no review; else the same kinds as the writer. It checks the draft against the
              writing instructions; with issues the writer revises once.
    approval  "auto"  the reviewed script goes straight to the maker (as before)
              "user"  the studio shows the script first: the user asks for changes as often as they
                      like (the writer revises) and 开始制作 is the go-ahead

Hermes models and runners go through the 协作台 plugin's /studio-ask (Hermes runs them; a runner
takes minutes, so it is polled). Anything that fails falls back: a writer to the enhancement model,
a review to the draft as it is — the step says why.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Optional

log = logging.getLogger(__name__)

SETTING_KEY = "video_script_flow"
APPROVALS = ("auto", "user")
KINDS = ("hermes", "runner", "model")
KIND_LABELS = {"hermes": "Hermes 模型", "runner": "runner", "model": "HaloWebUI 模型"}
DEFAULT = {"writer": "", "reviewer": "", "approval": "auto"}

MODEL_TIMEOUT_SECONDS = 240
RUNNER_TIMEOUT_SECONDS = {"writer": 20 * 60, "reviewer": 15 * 60}
POLL_SECONDS = 3


@dataclass
class Actor:
    """One role's executor for a job: ``ask(messages) -> text`` within ``timeout`` seconds."""

    ref: str
    name: str
    ask: Callable[[list[dict]], Awaitable[str]]
    timeout: int


def parse_ref(ref: Any) -> tuple[str, str]:
    """("hermes" | "runner" | "model", name), or ("", "") for the default / none."""
    text = str(ref or "").strip()
    kind, _, name = text.partition(":")
    return (kind, name.strip()) if kind in KINDS and name.strip() else ("", "")


def normalize(raw: Any) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    out = dict(DEFAULT)
    for role in ("writer", "reviewer"):
        kind, name = parse_ref(raw.get(role))
        out[role] = f"{kind}:{name}"[:300] if kind else ""
    out["approval"] = raw.get("approval") if raw.get("approval") in APPROVALS else "auto"
    return out


def _settings_dict(user: Any) -> dict:
    settings = getattr(user, "settings", None)
    if settings is None:
        return {}
    if hasattr(settings, "model_dump"):
        settings = settings.model_dump()
    return settings if isinstance(settings, dict) else {}


def current(user: Any) -> dict:
    """The stored flow read from the database now (a change applies to the next script)."""
    from open_webui.models.users import Users

    try:
        fresh = Users.get_user_by_id(user.id)
    except Exception:  # noqa: BLE001 — the request's own copy then
        fresh = None
    return normalize(_settings_dict(fresh or user).get(SETTING_KEY))


def save(user_id: str, flow: dict) -> dict:
    from open_webui.models.users import Users
    from open_webui.utils.auth import invalidate_cached_user

    flow = normalize(flow)
    Users.patch_user_settings_by_id(
        user_id, {SETTING_KEY: {**flow, "updated_at": int(time.time())}}, replace_paths={(SETTING_KEY,)}
    )
    invalidate_cached_user(user_id)
    return flow


# --- what the user may pick ----------------------------------------------------------------------


async def candidates(request, user) -> dict:
    """{"options": [{ref, name, group, available, reason?}], "hermes_error": str} — HaloWebUI text
    models always; Hermes models and runners when Hermes answers."""
    from open_webui.utils import decision_model as dm
    from open_webui.utils.models import get_all_models

    options: list[dict] = []
    hermes_error = ""
    try:
        from open_webui.utils.agent_teams import hermes_call, hermes_target

        target = await hermes_target(request, user)
        meta = await hermes_call(target, "GET", "/meta", timeout=40)
        meta = meta if isinstance(meta, dict) else {}
        for m in meta.get("hermes_models") or []:
            name = str(m.get("model") or "").strip()
            if name:
                options.append({"ref": f"hermes:{name}", "name": name + ("（Hermes 默认）" if m.get("default") else ""),
                                "group": "hermes", "available": True})
        for r in (meta.get("registry") or {}).get("runners") or []:
            if r.get("native") or not r.get("name"):
                continue
            options.append({"ref": f"runner:{r['name']}", "name": f"{r.get('label') or r['name']}（{r.get('engine') or 'runner'}）",
                            "group": "runner", "available": r.get("available") is not False,
                            **({"reason": str(r.get("reason") or "")[:120]} if r.get("available") is False else {})})
    except Exception as exc:  # noqa: BLE001 — HaloWebUI models still offered
        hermes_error = str(getattr(exc, "message", "") or exc)[:200] or "连不上 Hermes"
    await get_all_models(request, user=user)
    for c in dm.candidates(getattr(request.state, "MODELS", None) or {}, user):
        if c["kind"] == "text":
            name = c["name"] + (f" · {c['connection']}" if c["connection"] else "")
            options.append({"ref": f"model:{c['id']}", "name": name, "group": "model", "available": True})
    return {"options": options, "hermes_error": hermes_error}


def known(options: list[dict], ref: str) -> bool:
    return not ref or any(o["ref"] == ref for o in options)


# --- the executors -------------------------------------------------------------------------------


def _model_ask(request, user, model_id: str) -> Callable[[list[dict]], Awaitable[str]]:
    async def ask(messages: list[dict]) -> str:
        from open_webui.utils.chat import generate_chat_completion
        from open_webui.utils.discussion_room import iterate_completion

        payload = {"model": model_id, "stream": True, "messages": messages, "metadata": {"task": "studio_prep"}}
        text = ""
        async for kind, part in iterate_completion(await generate_chat_completion(request, payload, user)):
            if kind == "content":
                text += part
        return text

    return ask


def _hermes_ask(request, user, via: str, name: str, timeout: int) -> Callable[[list[dict]], Awaitable[str]]:
    async def ask(messages: list[dict]) -> str:
        from open_webui.utils.agent_teams import TeamsError, hermes_call, hermes_target

        target = await hermes_target(request, user)
        try:
            job = await hermes_call(target, "POST", "/studio-ask",
                                    json_body={"via": via, "name": name, "messages": messages, "timeout": timeout}, timeout=60)
        except TeamsError as exc:
            raise RuntimeError(exc.message) from exc
        job_id = str((job or {}).get("id") or "")
        try:
            while True:
                await asyncio.sleep(POLL_SECONDS)
                try:
                    job = await hermes_call(target, "GET", f"/studio-ask/{job_id}", timeout=30)
                except TeamsError as exc:
                    if exc.status == 404:
                        raise RuntimeError(exc.message) from exc
                    continue  # Hermes busy for a moment: ask again
                if job.get("status") == "done":
                    return str(job.get("text") or "")
                if job.get("status") != "running":
                    raise RuntimeError(str(job.get("error") or job.get("status") or "没有结果"))
        except asyncio.CancelledError:
            try:
                await hermes_call(target, "POST", f"/studio-ask/{job_id}/cancel", timeout=15)
            except Exception:  # noqa: BLE001
                pass
            raise

    return ask


def actor(request, user, ref: str, role: str) -> Optional[Actor]:
    """The executor ``ref`` names for ``role`` ("writer" | "reviewer"), or None for the default."""
    kind, name = parse_ref(ref)
    if not kind:
        return None
    label = name
    if kind == "model":
        return Actor(ref, label, _model_ask(request, user, name), MODEL_TIMEOUT_SECONDS)
    timeout = RUNNER_TIMEOUT_SECONDS[role] if kind == "runner" else MODEL_TIMEOUT_SECONDS
    via = "runner" if kind == "runner" else "hermes"
    # the plugin's own bound, plus room for starting and polling
    return Actor(ref, label, _hermes_ask(request, user, via, name, timeout), timeout + 180)

