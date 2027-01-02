"""Hermes integration endpoints.

POST /api/v1/hermes/steer — inject guidance into the hermes run streaming in a
chat (hermes ``POST /v1/runs/{run_id}/steer``). The signed-in user's chat,
assistant message and run IDs must all match the running turn.

GET /api/v1/hermes/runs — the signed-in user's hermes runs executing right now.

POST /api/v1/hermes/runners/{run_id}/stop — stop a background runner (reclaude /
codex / agy) that one of the user's chats launched (hermes
``POST /v1/runners/{runner}/{run_id}/stop``).
GET/POST /api/v1/hermes/runners/{run_id}/side-chat — 旁聊: questions about such a run that it
does not notice, and their answers.

GET/POST/PATCH/DELETE /api/v1/hermes/jobs[/{id}[/pause|resume|run|outputs]] — hermes 定时任务
(cron jobs), admin only: a job runs on the hermes host with its tools.

GET/PUT /api/v1/hermes/routing, POST /api/v1/hermes/routing/rollback|probe — hermes 模型路由
(main model, fallback chain, sub-agents, auxiliary tasks, media) for the 「Hermes 模型」 page,
admin only: hermes validates, keeps the history and writes its config.yaml.
GET/PUT /api/v1/hermes/agy-prefs — the page's 「AGY 优先」: the HTML card's offiagy model, where
team UI tasks start and offiagy's model (admin only).
GET/PUT /api/v1/hermes/runner-settings — the page's 「Runner」 tab: the default model and thinking
effort of officlaude, reclaude, cchclaude, anyclaude, codex, offiagy and agy, kept in each runner's
own configuration on the Hermes host (admin only).

GET /api/v1/hermes/runner-stats?days= — background runner runs with cost / time / turns
(admin only), for the usage page's 后台任务 tab.

GET /api/v1/hermes/quotas[?fresh=true] — official subscription quotas for the sidebar (admin only;
fresh skips the gateway's 60 s cache, used by the manual refresh).

GET /api/v1/hermes/health — the gateway in one word (ok / degraded / down) for the
composer's Hermes chip; any signed-in user, cached ~10 s. GET /api/v1/hermes/status
and /skills — the 「Hermes 模型」 page's head and the schedules' skill picker (admin).

GET /api/v1/hermes/gateway, POST /api/v1/hermes/gateway/platforms/{id}/enable|disable and
POST /api/v1/hermes/gateway/restart — Hermes' own message gateway (Telegram, QQ…) on the
「消息网关」 page (admin): each platform's state, a switch kept in hermes' config.yaml and
applied at once, and a restart like /restart (halowebui-teams plugin ``gateway_ctl.py``).
POST /api/v1/hermes/gateway/estop (like ``hermes pause``/``resume``) and GET …/gateway/errors (the
newest redacted ERROR entries of errors.log) sit on the same section (plugin ``ops.py``); GET
/api/v1/hermes/jobs/{id}/executions is a job's recent runs for the schedules page (admin).

GET /api/v1/hermes/orbit-crew?since= — which models really work, for 星港's 调度塔 (admin): the model
gateway's calls (plugin ``model_calls.py``) beside the answers and features of HaloWebUI itself.

GET /api/v1/hermes/orbit-city — how far the houses of 数字城区 in 星港 have grown (admin): numbers only,
written beside the saves by the host's hub-city sync (utils/orbit_city.py).

POST /api/v1/hermes/orbit-collect?offset= — takes what the till of 星港建设 holds and its 竣工礼包 (admin),
for the card on the Bookmark Hub's home page: {coins, gifts, state}.

GET /api/v1/hermes/sessions — hermes sessions from another surface (Telegram,
QQ, CLI); POST /api/v1/hermes/sessions/{id}/import turns one into a chat whose
id is the hermes session id, so the chat continues that session. PATCH / DELETE
/api/v1/hermes/sessions/{id} rename or delete one in Hermes (admin).

POST /api/v1/hermes/notifications — a background process started by hermes
(for example a ``reclaude-run.sh`` run) reports its completion. With
``mode=display`` the payload carries the report itself (``content``, plus a short
``notice``) and HaloWebUI shows it as the reply, with no model turn. Otherwise
HaloWebUI turns ``prompt`` into a follow-up user turn in the originating chat and
starts a normal hermes run for it, so the report streams into the chat like any
reply. Runners send both, so an older HaloWebUI still works.

Authentication is a shared bearer token (``HERMES_AGENT_NOTIFY_TOKEN``), not a
user session: the caller is a server-side process, and the chat owner is derived
from the chat itself.
"""

import asyncio
import logging
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi import Path as FastAPIPath
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, field_validator, model_validator

from open_webui.env import SRC_LOG_LEVELS
from open_webui.models.users import Users
from open_webui.utils.auth import bearer_security, get_admin_user, get_verified_user
from open_webui.utils.hermes_agent import (
    STEER_TEXT_MAX_CHARS,
    HermesSteerError,
    list_active_runs,
    steer_active_run,
)
from open_webui.utils.work_activity import list_work
from open_webui.utils.hermes_sessions import (
    LIST_LIMIT_DEFAULT,
    LIST_LIMIT_MAX,
    LIST_OFFSET_MAX,
    SEARCH_LIMIT_DEFAULT,
    SEARCH_LIMIT_MAX,
    HermesSessionsError,
    import_session,
    list_model_options,
    list_sessions,
    schedule_imported_session_refresh,
    search_sessions,
    runner_side_chat,
    stop_background_runner,
    validate_session_id,
)
from open_webui.utils import hermes_admin, hermes_jobs, hermes_model_sync, hermes_routing, orbit_city, orbit_state, orbit_today
from open_webui.utils.task_inbox import (
    MAX_ENDED_PAGES,
    DEFAULT_DAYS as INBOX_DEFAULT_DAYS,
    MAX_DAYS as INBOX_MAX_DAYS,
    get_task_inbox,
    remove_inbox_item,
)
from open_webui.utils.hermes_unread import list_unread_chat_ids, mark_read
from open_webui.utils.hermes_runner_progress import (
    TERMINAL_RUNNER_STATUSES,
    clear_runner_progress,
    list_runner_progress,
    record_runner_progress,
)
from open_webui.utils.webhook import post_webhook
from open_webui.utils.hermes_notify import (
    NOTIFICATION_CONTENT_MAX_CHARS,
    NOTIFICATION_PROMPT_MAX_CHARS,
    HermesNotifyError,
    notify_token_configured,
    show_notification_report,
    start_follow_up_turn,
    verify_notify_token,
)

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

router = APIRouter()


class HermesNotificationForm(BaseModel):
    chat_id: str = Field(min_length=1, max_length=128)
    # Required for a follow-up turn; a progress report carries none.
    prompt: str = Field(default="", max_length=NOTIFICATION_PROMPT_MAX_CHARS)
    source: Optional[str] = Field(default=None, max_length=64)
    run_id: Optional[str] = Field(default=None, max_length=128)
    mode: Optional[Literal["display", "progress"]] = None
    content: Optional[str] = Field(default=None, max_length=NOTIFICATION_CONTENT_MAX_CHARS)
    notice: Optional[str] = Field(default=None, max_length=4000)
    # mode=progress: where a background runner is.
    agent: Optional[str] = Field(default=None, max_length=32)
    status: Optional[str] = Field(default=None, max_length=32)
    started_at: Optional[float] = None
    step: Optional[int] = Field(default=None, ge=0)
    last_activity: Optional[str] = Field(default=None, max_length=2000)
    # its last steps, checked in record_runner_progress
    beats: Any = None
    model: Optional[str] = Field(default=None, max_length=128)
    reasoning_effort: Optional[str] = Field(default=None, max_length=16)
    model_source: Optional[Literal["runtime", "config"]] = None


@router.post("/notifications")
async def receive_hermes_notification(request: Request, form_data: HermesNotificationForm):
    if not notify_token_configured():
        raise HTTPException(
            status_code=503,
            detail="hermes notifications are disabled: HERMES_AGENT_NOTIFY_TOKEN is not set",
        )
    if not verify_notify_token(request.headers.get("Authorization")):
        raise HTTPException(status_code=401, detail="invalid notification token")

    if form_data.mode == "progress":
        entry = record_runner_progress(
            chat_id=form_data.chat_id,
            run_id=form_data.run_id or "",
            agent=form_data.agent or form_data.source or "",
            status=form_data.status or "running",
            started_at=form_data.started_at,
            step=form_data.step,
            last_activity=form_data.last_activity or "",
            beats=form_data.beats,
            model=form_data.model,
            reasoning_effort=form_data.reasoning_effort,
            model_source=form_data.model_source,
        )
        refreshing = False
        if entry is None and str(form_data.status or "").strip().lower() in TERMINAL_RUNNER_STATUSES:
            # A Telegram / QQ run is over: bring its report into the imported conversation.
            refreshing = schedule_imported_session_refresh(request, form_data.chat_id) is not None
        return {
            "status": True,
            "chat_id": form_data.chat_id,
            "run_id": form_data.run_id,
            "mode": "progress",
            "active": entry is not None,
            "refreshing": refreshing,
        }
    if not form_data.prompt.strip():
        raise HTTPException(status_code=422, detail="prompt is required")

    try:
        if form_data.mode == "display" and (form_data.content or "").strip():
            clear_runner_progress(form_data.run_id)
            result = await show_notification_report(
                request,
                chat_id=form_data.chat_id,
                content=form_data.content,
                notice=form_data.notice or "",
                source=form_data.source or "",
                run_id=form_data.run_id or "",
            )
        else:
            result = await start_follow_up_turn(
                request,
                chat_id=form_data.chat_id,
                prompt=form_data.prompt,
                source=form_data.source or "",
            )
    except HermesNotifyError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    except Exception as e:
        log.exception(f"hermes notification failed for chat {form_data.chat_id}: {e}")
        raise HTTPException(status_code=500, detail="failed to start the follow-up turn")

    return {
        "status": True,
        "chat_id": result["chat_id"],
        "user_message_id": result["user_message_id"],
        "assistant_message_id": result["assistant_message_id"],
        "run_id": form_data.run_id,
        "mode": "display" if form_data.mode == "display" and (form_data.content or "").strip() else "turn",
    }


class HermesSteerForm(BaseModel):
    chat_id: str = Field(min_length=1, max_length=128)
    message_id: str = Field(min_length=1, max_length=128)
    run_id: str = Field(min_length=1, max_length=256)
    text: str = Field(min_length=1, max_length=STEER_TEXT_MAX_CHARS)


@router.post("/steer")
async def steer_hermes_run(form_data: HermesSteerForm, user=Depends(get_verified_user)):
    try:
        return await steer_active_run(
            chat_id=form_data.chat_id,
            user_id=user.id,
            text=form_data.text,
            expected_target=(form_data.message_id, form_data.run_id),
        )
    except HermesSteerError as e:
        detail = {"code": e.code, "message": e.detail} if e.code else e.detail
        raise HTTPException(status_code=e.status_code, detail=detail)


@router.get("/runs")
async def get_active_hermes_runs(request: Request, user=Depends(get_verified_user)):
    """Runs executing now, plus the chats whose run finished and has not been
    opened since — one poll feeds both sidebar indicators."""
    runs = list_active_runs(user.id)
    return {
        "runs": runs,
        "unread": list_unread_chat_ids(user.id),
        # Background runners (reclaude / codex / agy) started from a chat, with how long theirs
        # usually take.
        "background": await hermes_jobs.with_usual(request, user, list_runner_progress(user.id)),
        # Everything else at work: chat replies, 精答, 讨论台, 协作台, 自动分流, 生图.
        "work": list_work(user.id, {run["chat_id"] for run in runs}),
    }


@router.get("/inbox")
async def get_hermes_task_inbox(
    request: Request,
    days: int = Query(INBOX_DEFAULT_DAYS, ge=1, le=INBOX_MAX_DAYS),
    ended_page: int = Query(1, ge=1, le=MAX_ENDED_PAGES),
    user=Depends(get_verified_user),
):
    """Unified Task Inbox: attention (waiting on user), running, and recently ended tasks
    across web workbenches, background runners, and Telegram/QQ Hermes sessions."""
    return await get_task_inbox(request, user, days=days, ended_page=ended_page)


@router.get("/inbox/ask")
async def read_hermes_task_inbox_question(
    request: Request, id: str = Query(min_length=1, max_length=160), user=Depends(get_verified_user)
):
    """What the task waits for, when it can be settled without opening it (置顶小窗)."""
    from open_webui.utils import inbox_ask

    try:
        return await inbox_ask.read(request, user, id)
    except inbox_ask.AskError as e:
        raise HTTPException(e.status_code, e.detail)


class TaskInboxAnswerForm(BaseModel):
    id: str = Field(min_length=1, max_length=160)
    text: str = Field(default="", max_length=12000)
    choice: str = Field(default="", max_length=32)
    ref: str = Field(default="", max_length=200)


@router.post("/inbox/answer")
async def answer_hermes_task_inbox_question(
    request: Request, form_data: TaskInboxAnswerForm, user=Depends(get_verified_user)
):
    from open_webui.utils import inbox_ask

    try:
        return await inbox_ask.answer(
            request, user, form_data.id, text=form_data.text, choice=form_data.choice, ref=form_data.ref)
    except inbox_ask.AskError as e:
        raise HTTPException(e.status_code, e.detail)


class TaskInboxRemoveForm(BaseModel):
    id: str = Field(min_length=1, max_length=160)
    kind: Optional[str] = Field(default=None, max_length=32)
    chat_id: Optional[str] = Field(default=None, max_length=128)
    run_id: Optional[str] = Field(default=None, max_length=128)


@router.post("/inbox/restore")
def restore_task(form: TaskInboxRemoveForm, user=Depends(get_verified_user)):
    from open_webui.utils.task_inbox import restore_hidden

    if not restore_hidden(user.id, form.id, form.run_id):
        raise HTTPException(409, "恢复未确认，请刷新")
    return True


@router.post("/inbox/remove")
async def remove_hermes_task_inbox_item(
    request: Request,
    form_data: TaskInboxRemoveForm,
    user=Depends(get_verified_user),
):
    """Stop (when owned and live) and dismiss a task from the user's Task Inbox."""
    try:
        result = await remove_inbox_item(
            request,
            user,
            item_id=form_data.id,
            kind=form_data.kind,
            chat_id=form_data.chat_id,
            run_id=form_data.run_id,
        )
        if not result["dismissed"]:
            # Old clients drop the row on any HTTP success.
            raise HTTPException(409, "任务未移出收件箱，请刷新后查看")
        return result
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


class TaskInboxActionForm(BaseModel):
    id: str = Field(min_length=1, max_length=160)
    action: Literal["stop", "hide"]


@router.post("/inbox/action")
async def act_on_hermes_task_inbox_item(request: Request, form_data: TaskInboxActionForm, user=Depends(get_verified_user)):
    # Different path deliberately: an older backend must never treat hide-only as stop-and-remove.
    try:
        return await remove_inbox_item(request, user, item_id=form_data.id, action=form_data.action)
    except ValueError as e:
        raise HTTPException(400, str(e))


class TaskInboxStopForm(BaseModel):
    id: str = Field(min_length=1, max_length=160)
    stop_ref: str = Field(min_length=1, max_length=160)


@router.post("/inbox/stop-instance")
async def stop_hermes_task_inbox_instance(request: Request, form_data: TaskInboxStopForm, user=Depends(get_verified_user)):
    # Distinct endpoint: an older server would ignore stop_ref and stop the chat's latest task.
    try:
        return await remove_inbox_item(request, user, item_id=form_data.id, action="stop", stop_ref=form_data.stop_ref)
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/model-options")
async def get_hermes_model_options(
    request: Request, model_id: Optional[str] = None, user=Depends(get_verified_user)
):
    """The models (by provider) hermes can run a chat with, for the composer's
    per-chat model picker, and the thinking level every hermes model request
    gets (hermes' halowebui-reasoning-sync plugin applies the Message Gateway
    default to all of them, Telegram included)."""
    from open_webui.haloclaw.config import (
        HALOCLAW_DEFAULT_REASONING_EFFORT,
        normalize_default_reasoning_effort,
    )

    try:
        options = await list_model_options(request, user, model_id)
    except HermesSessionsError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    return {
        **options,
        "reasoning_effort": normalize_default_reasoning_effort(
            HALOCLAW_DEFAULT_REASONING_EFFORT.value
        ),
    }


@router.post("/runners/{run_id}/stop")
async def stop_hermes_background_runner(
    request: Request, run_id: str, user=Depends(get_verified_user)
):
    """Stop a background runner (reclaude / codex / agy) one of the user's chats
    launched; the chat then shows a short "已停止" report."""
    try:
        return await stop_background_runner(request, user, run_id)
    except HermesSessionsError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


class RunnerSideChatForm(BaseModel):
    agent: str = Field(min_length=1, max_length=32)
    chat_id: str = Field(min_length=1, max_length=128)
    question: str = Field(min_length=1, max_length=4000)


@router.get("/runners/{run_id}/side-chat")
async def get_hermes_runner_side_chat(
    request: Request,
    run_id: str,
    agent: str = Query(max_length=32),
    chat_id: str = Query(max_length=128),
    user=Depends(get_verified_user),
):
    """What the chat asked about this background run's task so far."""
    try:
        return await runner_side_chat(request, user, run_id, agent=agent, chat_id=chat_id)
    except HermesSessionsError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


@router.post("/runners/{run_id}/side-chat")
async def ask_hermes_runner_side_chat(
    request: Request, run_id: str, form_data: RunnerSideChatForm, user=Depends(get_verified_user)
):
    """Ask about a background run while it works; the run is not told."""
    try:
        return await runner_side_chat(
            request, user, run_id,
            agent=form_data.agent, chat_id=form_data.chat_id, question=form_data.question,
        )
    except HermesSessionsError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


@router.post("/chats/{chat_id}/read")
async def mark_hermes_chat_read(chat_id: str, user=Depends(get_verified_user)):
    """Opening a chat clears the unread mark its finished hermes run left."""
    if len(chat_id) > 128 or not mark_read(chat_id, user.id):
        raise HTTPException(status_code=404, detail="chat not found")
    return {"status": True}


@router.get("/sessions")
async def list_hermes_sessions(
    request: Request,
    source: str = "telegram",
    limit: int = Query(LIST_LIMIT_DEFAULT, ge=1, le=LIST_LIMIT_MAX),
    offset: int = Query(0, ge=0, le=LIST_OFFSET_MAX),
    model_id: Optional[str] = None,
    user=Depends(get_verified_user),
):
    """One page of hermes sessions for a surface.

    Cursor paging: hermes reports no total, so the answer carries
    ``next_offset``/``has_more`` instead of a page count. ``sessions`` stays
    the list it always was.
    """
    try:
        return await list_sessions(
            request,
            user,
            source=source,
            limit=limit,
            offset=offset,
            model_id=model_id,
        )
    except HermesSessionsError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


class HermesSessionImportForm(BaseModel):
    model_id: Optional[str] = Field(default=None, max_length=256)


@router.get("/sessions/search")
async def search_hermes_sessions(
    request: Request,
    q: str = Query("", max_length=200),
    source: Optional[str] = None,
    limit: int = Query(SEARCH_LIMIT_DEFAULT, ge=1, le=SEARCH_LIMIT_MAX),
    include_imported: bool = False,
    model_id: Optional[str] = None,
    user=Depends(get_verified_user),
):
    """Search recent Telegram / QQ / CLI hermes sessions (unimported by default, for ⌘K)."""
    try:
        return await search_sessions(
            request,
            user,
            query=q,
            limit=limit,
            source=source,
            include_imported=include_imported,
            model_id=model_id,
        )
    except HermesSessionsError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


@router.post("/sessions/{session_id}/import")
async def import_hermes_session(
    request: Request,
    session_id: str,
    form_data: Optional[HermesSessionImportForm] = None,
    user=Depends(get_verified_user),
):
    try:
        validate_session_id(session_id)
        return await import_session(
            request,
            user,
            session_id=session_id,
            model_id=form_data.model_id if form_data else None,
        )
    except HermesSessionsError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    except Exception as e:
        log.exception(f"hermes session import failed for {session_id}: {e}")
        raise HTTPException(status_code=500, detail="failed to import the hermes session")


class HermesSessionRenameForm(BaseModel):
    title: str = Field(min_length=1, max_length=hermes_admin.SESSION_TITLE_MAX)


@router.patch("/sessions/{session_id}")
async def rename_hermes_session(
    request: Request, session_id: str, form_data: HermesSessionRenameForm, user=Depends(get_admin_user)
):
    """Rename a Telegram / QQ / CLI session in Hermes (an imported chat keeps its own title)."""
    if not form_data.title.strip():
        raise HTTPException(status_code=400, detail="名称不能为空")
    try:
        return await hermes_admin.rename_session(request, user, session_id, form_data.title)
    except HermesSessionsError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


@router.delete("/sessions/{session_id}")
async def delete_hermes_session(request: Request, session_id: str, user=Depends(get_admin_user)):
    """Delete a session from Hermes (its messages too). A chat imported from it stays here."""
    try:
        return await hermes_admin.delete_session(request, user, session_id)
    except HermesSessionsError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


WEBHOOK_TEST_URL_MAX_CHARS = 2048


class HermesWebhookTestForm(BaseModel):
    url: Optional[str] = Field(default=None, max_length=WEBHOOK_TEST_URL_MAX_CHARS)


@router.post("/webhook-test")
async def test_notification_webhook(
    request: Request, form_data: HermesWebhookTestForm, user=Depends(get_verified_user)
):
    """Push one test message through the caller's notification webhook (the URL
    in the form, else the saved one), so a Telegram/Slack/generic target can be
    checked from the settings page before the first long run finishes."""
    if not getattr(request.app.state.config, "ENABLE_USER_WEBHOOKS", True):
        raise HTTPException(status_code=403, detail="user webhooks are disabled")
    url = (form_data.url or "").strip() or (Users.get_user_webhook_url_by_id(user.id) or "")
    if not url:
        raise HTTPException(status_code=400, detail="no webhook url")
    if not url.lower().startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="webhook url must start with http(s)://")
    if getattr(user, "role", None) != "admin":
        # Any signed-in user can make the server POST here and learn whether it
        # answered: not to this host's or the private network's own services.
        # An administrator's webhook may well be one of those.
        from open_webui.utils.safe_image_fetch import UnsafeImageUrl, assert_public_url

        try:
            await asyncio.to_thread(assert_public_url, url)
        except UnsafeImageUrl:
            raise HTTPException(
                status_code=400, detail="webhook url must point to a public address"
            )
    name = getattr(request.app.state, "WEBUI_NAME", "HaloWebUI")
    delivered = await asyncio.to_thread(
        post_webhook,
        name,
        url,
        f"✅ {name} webhook test\n\n"
        "任务在没有打开页面时完成，会推送到这里。\n"
        "Task completions will be pushed here while no tab is open.",
        {"action": "test", "message": "webhook test", "title": name, "url": "", "user": user.name},
    )
    return {"status": bool(delivered)}


class HermesJobOptions(BaseModel):
    skills: Optional[list[str]] = Field(default=None, max_length=20)
    repeat: Optional[int] = Field(default=None, ge=1, le=10000)

    @field_validator("skills")
    @classmethod
    def clean_skills(cls, skills):
        if skills is None:
            return None
        names = list(dict.fromkeys(s.strip() for s in skills if s.strip()))
        if any(len(name) > 100 for name in names):
            raise ValueError("技能名称最多 100 个字符")
        return names


class HermesJobForm(HermesJobOptions):
    name: str = Field(min_length=1, max_length=200)
    schedule: str = Field(min_length=1, max_length=200)
    prompt: str = Field(default="", max_length=5000)
    deliver: str = Field(default="local", max_length=200)


class HermesJobUpdateForm(HermesJobOptions):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    schedule: Optional[str] = Field(default=None, min_length=1, max_length=200)
    prompt: Optional[str] = Field(default=None, max_length=5000)
    deliver: Optional[str] = Field(default=None, max_length=200)


def _job_error(e: HermesSessionsError):
    return HTTPException(status_code=e.status_code, detail=e.detail)


@router.get("/health")
async def hermes_health(request: Request, user=Depends(get_verified_user)):
    """``{"state": "ok" | "degraded" | "down"}`` for the composer's Hermes chip: no
    detail, cached for a few seconds per user, the probe times out within 3 s."""
    return {"state": await hermes_admin.health_state(request, user)}


@router.get("/status")
async def hermes_status(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_admin.get_status(request, user)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.get("/gateway")
async def get_hermes_gateway(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_admin.get_gateway(request, user)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.post("/gateway/platforms/{platform_id}/{action}")
async def switch_hermes_gateway_platform(
    request: Request,
    platform_id: str = FastAPIPath(pattern=r"^[a-z][a-z0-9_]{0,31}$"),
    action: Literal["enable", "disable"] = FastAPIPath(),
    user=Depends(get_admin_user),
):
    try:
        return await hermes_admin.switch_gateway_platform(
            request, user, platform_id, action == "enable"
        )
    except HermesSessionsError as e:
        raise _job_error(e)


@router.post("/gateway/restart")
async def restart_hermes_gateway(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_admin.restart_gateway(request, user)
    except HermesSessionsError as e:
        raise _job_error(e)


class HermesEstopForm(BaseModel):
    engaged: StrictBool
    reason: Optional[str] = Field(default=None, max_length=hermes_admin.ESTOP_REASON_MAX)


@router.post("/gateway/estop")
async def set_hermes_estop(request: Request, form_data: HermesEstopForm, user=Depends(get_admin_user)):
    """Like ``hermes pause`` / ``resume``: cron, Kanban dispatch and new Telegram/QQ turns wait
    while it is on; running work and the web's own Hermes chats go on."""
    try:
        return await hermes_admin.set_estop(request, user, form_data.engaged, form_data.reason)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.get("/gateway/errors")
async def hermes_recent_errors(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_admin.recent_errors(request, user)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.get("/gateway/extensions")
async def get_hermes_extensions(request: Request, user=Depends(get_admin_user)):
    """Hermes skills and plugins with their on/off state (「消息网关」 settings section)."""
    try:
        return await hermes_admin.get_extensions(request, user)
    except HermesSessionsError as e:
        raise _job_error(e)


class HermesExtensionForm(BaseModel):
    kind: Literal["skills", "plugins"]
    name: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.:/-]*$")
    enabled: StrictBool


@router.post("/gateway/extensions")
async def switch_hermes_extension(
    request: Request, form_data: HermesExtensionForm, user=Depends(get_admin_user)
):
    """A skill takes effect on the next turn; a plugin when the gateway restarts."""
    try:
        return await hermes_admin.switch_extension(
            request, user, form_data.kind, form_data.name, form_data.enabled
        )
    except HermesSessionsError as e:
        raise _job_error(e)


@router.get("/skills")
async def hermes_skills(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_admin.list_skills(request, user)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.get("/jobs")
async def list_hermes_jobs(request: Request, user=Depends(get_admin_user)):
    try:
        return {"jobs": await hermes_jobs.list_jobs(request, user)}
    except HermesSessionsError as e:
        raise _job_error(e)


@router.post("/jobs")
async def create_hermes_job(request: Request, form_data: HermesJobForm, user=Depends(get_admin_user)):
    fields = form_data.model_dump(exclude_none=True)
    if not fields.get("skills"):
        fields.pop("skills", None)
    fields["name"] = fields["name"].strip()
    fields["schedule"] = fields["schedule"].strip()
    try:
        return {"job": await hermes_jobs.create_job(request, user, fields)}
    except HermesSessionsError as e:
        raise _job_error(e)


@router.patch("/jobs/{job_id}")
async def update_hermes_job(
    request: Request, job_id: str, form_data: HermesJobUpdateForm, user=Depends(get_admin_user)
):
    fields = form_data.model_dump(exclude_none=True)
    if "repeat" in form_data.model_fields_set:
        fields["repeat"] = form_data.repeat  # explicit null clears the limit
    if not fields:
        raise HTTPException(status_code=400, detail="nothing to change")
    try:
        return {"job": await hermes_jobs.update_job(request, user, job_id, fields)}
    except HermesSessionsError as e:
        raise _job_error(e)


@router.delete("/jobs/{job_id}")
async def delete_hermes_job(request: Request, job_id: str, user=Depends(get_admin_user)):
    try:
        await hermes_jobs.delete_job(request, user, job_id)
    except HermesSessionsError as e:
        raise _job_error(e)
    return {"status": True}


class ResendJob(BaseModel):
    name: str = Field(max_length=100)
    last_run_at: str = Field(max_length=100)
    deliver: str = Field(max_length=200)


@router.post("/jobs/{job_id}/outputs/resend")
async def resend_output(request: Request, job_id: str, form: ResendJob, user=Depends(get_admin_user)):
    import hashlib
    from open_webui.utils.agent_teams import hermes_call, hermes_target, TeamsError

    try:
        latest = await hermes_jobs.job_outputs(request, user, job_id, 1)
        if not latest or latest[0].get("name") != form.name or latest[0].get("truncated"):
            raise HTTPException(409, "结果已变更或预览不完整，请刷新核对")
        digest = hashlib.sha256(latest[0]["content"].encode()).hexdigest()
        return await hermes_call(await hermes_target(request, user), "POST", "/job-redelivery",
                                 json_body={**form.model_dump(), "job": job_id, "digest": digest},
                                 allow_redirects=False)
    except TeamsError as exc:
        raise HTTPException(exc.status_code, exc.detail)
    except HermesSessionsError as exc:
        raise _job_error(exc)


@router.post("/jobs/{job_id}/{action}")
async def hermes_job_action(
    request: Request,
    job_id: str,
    action: Literal["pause", "resume", "run"],
    user=Depends(get_admin_user),
):
    try:
        return {"job": await hermes_jobs.job_action(request, user, job_id, action)}
    except HermesSessionsError as e:
        raise _job_error(e)


@router.get("/jobs/{job_id}/outputs")
async def hermes_job_outputs(
    request: Request,
    job_id: str,
    limit: int = Query(3, ge=1, le=hermes_jobs.OUTPUTS_LIMIT_MAX),
    user=Depends(get_admin_user),
):
    try:
        return {"outputs": await hermes_jobs.job_outputs(request, user, job_id, limit)}
    except HermesSessionsError as e:
        raise _job_error(e)


@router.get("/jobs/{job_id}/executions")
async def hermes_job_executions(request: Request, job_id: str, user=Depends(get_admin_user)):
    try:
        return {"executions": await hermes_jobs.list_executions(request, user, job_id)}
    except HermesSessionsError as e:
        raise _job_error(e)


@router.get("/runner-stats")
async def hermes_runner_stats(
    request: Request,
    days: int = Query(30, ge=1, le=hermes_jobs.RUNNER_STATS_MAX_DAYS),
    user=Depends(get_admin_user),
):
    """Background runner runs of the last ``days`` days: cost, time, turns, project."""
    try:
        return await hermes_jobs.runner_stats(request, user, days)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.get("/voyages")
async def hermes_voyages(request: Request, user=Depends(get_admin_user)):
    """星际舰队的航程：存在服务器上，每台设备看到的一样，Hermes 清掉旧任务后也还在。"""
    return await hermes_jobs.voyages(request, user)


class OrbitStateForm(BaseModel):
    model_config = ConfigDict(extra="ignore")
    n: Optional[dict] = None
    lo: Optional[dict] = None
    own: Optional[list] = None
    day: Optional[dict] = None
    pref: Optional[dict] = None
    doc: Optional[dict] = None
    at: Optional[float] = None


@router.get("/orbit-state")
async def get_orbit_state(user=Depends(get_verified_user)):
    """星港各个游戏的跨设备存档。"""
    return {"state": await asyncio.to_thread(orbit_state.get_user_state, user.id)}


@router.put("/orbit-state")
async def put_orbit_state(form_data: OrbitStateForm, user=Depends(get_verified_user)):
    """合并保存当前用户的星港存档：只增不减，两台设备先后写都不会互相覆盖。"""
    payload = form_data.model_dump(exclude_none=True)
    return {"state": await asyncio.to_thread(orbit_state.update_user_state, user.id, payload)}


@router.get("/orbit-today")
async def get_orbit_today(since: int = Query(ge=0), user=Depends(get_verified_user)):
    """今日三件事里的真功能各做了几次：从生图、对话、精答、讨论、后台任务已有的记录里数，不另外记。"""
    found = await asyncio.to_thread(orbit_today.counts, user.id, since, voyages=user.role == "admin")
    return {"counts": found}


@router.get("/orbit-totals")
async def get_orbit_totals(offset: int = Query(default=0, ge=-840, le=840), user=Depends(get_verified_user)):
    """成就墙的累计次数：对话、图片、文件、精答、讨论、协作、视频、自动分流和各模型的回答，只数已有记录。offset 是本地时区比 UTC 快的分钟数。"""
    return {"totals": await asyncio.to_thread(orbit_today.totals, user.id, offset)}


@router.get("/orbit-crew")
async def get_orbit_crew(request: Request, since: int = Query(ge=0), user=Depends(get_admin_user)):
    """星港「调度塔」：各模型真实干了多少活。calls 是模型网关的调用（经 Hermes 插件读，读不到时为 null，
    原因写在 offline），halo 是 HaloWebUI 里的回答数和各功能用了谁。since 是本地零点的 Unix 秒。"""
    calls, offline = None, None
    try:
        calls = await hermes_admin.model_calls(request, user, since)
    except HermesSessionsError as e:
        offline = e.detail[:200]
    return {"calls": calls, "offline": offline, "halo": await asyncio.to_thread(orbit_today.crew, user.id, since)}


@router.get("/orbit-city")
async def get_orbit_city(user=Depends(get_admin_user)):
    """星港「数字城区」八栋楼的真实进度：每栋 [完成, 其中修复, 最近一次, 近 7 天, 待处理]。没同步过时为 null。"""
    return {"city": await asyncio.to_thread(orbit_city.read)}


@router.post("/orbit-collect")
async def collect_orbit_till(offset: int = Query(default=0, ge=-840, le=840), user=Depends(get_admin_user)):
    """收下星港建设攒的星币和竣工礼包，不用打开星港（Hub 首页的数字城市卡片用）。offset 是本地时区比 UTC 快的分钟数。"""

    def take():
        return orbit_state.collect(user.id, orbit_city.read(), offset)

    return await asyncio.to_thread(take)


def _require_quota_credentials(
    request: Request, auth_token: Optional[HTTPAuthorizationCredentials] = Depends(bearer_security)
):
    # The quotas API returns 401 for missing credentials; the shared auth dependency returns 403.
    if auth_token is None and request.cookies.get("token") is None:
        raise HTTPException(status_code=401, detail="Not authenticated")


@router.get("/quotas", dependencies=[Depends(_require_quota_credentials)])
async def hermes_official_quotas(request: Request, fresh: bool = False, user=Depends(get_admin_user)):
    try:
        return await hermes_jobs.official_quotas(request, user, fresh=fresh)
    except HermesSessionsError as e:
        raise _job_error(e)


class HermesRoutingForm(BaseModel):
    routing: dict
    revision: Optional[str] = Field(default=None, max_length=128)


class HermesRoutingRollbackForm(BaseModel):
    id: str = Field(min_length=1, max_length=64, pattern=r"^[0-9A-Za-z_-]+$")
    revision: Optional[str] = Field(default=None, max_length=128)


class HermesRoutingProbeForm(BaseModel):
    model: str = Field(min_length=1, max_length=128)


@router.get("/routing")
async def get_hermes_routing(
    request: Request, refresh: bool = False, user=Depends(get_admin_user)
):
    try:
        return await hermes_routing.get_routing(request, user, refresh=refresh)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.put("/routing")
async def save_hermes_routing(
    request: Request, form_data: HermesRoutingForm, user=Depends(get_admin_user)
):
    try:
        return await hermes_routing.save_routing(
            request, user, form_data.routing, form_data.revision
        )
    except HermesSessionsError as e:
        raise _job_error(e)


@router.post("/routing/rollback")
async def rollback_hermes_routing(
    request: Request, form_data: HermesRoutingRollbackForm, user=Depends(get_admin_user)
):
    try:
        return await hermes_routing.rollback_routing(
            request, user, form_data.id, form_data.revision
        )
    except HermesSessionsError as e:
        raise _job_error(e)


@router.post("/routing/probe")
async def probe_hermes_routing_model(
    request: Request, form_data: HermesRoutingProbeForm, user=Depends(get_admin_user)
):
    try:
        return await hermes_routing.probe_model(request, user, form_data.model)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.get("/model-sync")
async def get_hermes_model_sync_status(
    request: Request, retry: bool = False, user=Depends(get_admin_user)
):
    recovered = await hermes_model_sync.maybe_retry_pending_sync(request, user) if retry else None
    state = hermes_model_sync.get_sync_state()
    if recovered:
        state = {**state, "auto_recovered": True}
    return state


class ModelVersionForm(BaseModel):
    action: str = Field(max_length=16)
    alias: Optional[str] = Field(default=None, max_length=32)
    target: Optional[str] = Field(default=None, max_length=128)
    version: Optional[int] = None
    revision: Optional[int] = None
    route: Optional[str] = Field(default=None, max_length=32)
    route_version: Optional[int] = None
    priority: Optional[int] = Field(default=None, ge=-999, le=999, strict=True)
    expected_priority: Optional[int] = Field(default=None, ge=-999, le=999, strict=True)


@router.post("/routing/versions")
async def manage_model_versions(request: Request, form: ModelVersionForm, user=Depends(get_admin_user)):
    try:
        return await hermes_routing._routing_call(
            request, user, "POST", "/versions", json=form.model_dump(exclude_none=True),
            base=hermes_model_sync.TEAMS_MODEL_SYNC_PATH, timeout=150,
        )
    except HermesSessionsError as e:
        raise _job_error(e)


@router.post("/model-sync/preview")
async def preview_hermes_model_sync(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_model_sync.preview_sync(request, user)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.post("/model-sync/apply")
async def apply_hermes_model_sync(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_model_sync.apply_sync(request, user, source="halowebui-sync")
    except HermesSessionsError as e:
        raise _job_error(e)


class HermesAgyPrefsForm(BaseModel):
    card_model: Optional[str] = Field(default=None, max_length=128)
    ui_runner: Optional[str] = Field(default=None, max_length=32)
    offiagy_model: Optional[str] = Field(default=None, max_length=128)


@router.get("/agy-prefs")
async def get_hermes_agy_prefs(
    request: Request, refresh: bool = False, user=Depends(get_admin_user)
):
    return await hermes_routing.get_agy_prefs(request, user, refresh=refresh)


@router.put("/agy-prefs")
async def save_hermes_agy_prefs(
    request: Request, form_data: HermesAgyPrefsForm, user=Depends(get_admin_user)
):
    try:
        return await hermes_routing.save_agy_prefs(
            request, user, form_data.model_dump(exclude_unset=True)
        )
    except HermesSessionsError as e:
        raise _job_error(e)


class HermesRunnerChangeForm(BaseModel):
    """One runner's new default; ``was`` is what the page showed (Hermes answers 409 when it changed since)."""

    model: str = Field(default="", max_length=128)
    effort: str = Field(default="", max_length=16)
    long_context: Optional[StrictBool] = None
    follow: Optional[StrictBool] = None
    was: Optional[dict[str, str | bool]] = Field(default=None, max_length=4)


class HermesRunnerSettingsForm(BaseModel):
    changes: dict[
        Literal["officlaude", "reclaude", "cchclaude", "anyclaude", "codex", "offiagy", "agy"],
        HermesRunnerChangeForm,
    ] = Field(min_length=1)


@router.get("/runner-settings")
async def get_hermes_runner_settings(
    request: Request, refresh: bool = False, user=Depends(get_admin_user)
):
    try:
        return await hermes_routing.get_runner_settings(request, user, refresh=refresh)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.put("/runner-settings")
async def save_hermes_runner_settings(
    request: Request, form_data: HermesRunnerSettingsForm, user=Depends(get_admin_user)
):
    try:
        return await hermes_routing.save_runner_settings(
            request, user, form_data.model_dump(exclude_none=True)["changes"]
        )
    except HermesSessionsError as e:
        raise _job_error(e)


class HermesWorkStepForm(BaseModel):
    """One /work step's executor: a seat (``seat``) or a custom runner. Hermes validates the values
    (and says which profile and step is wrong, in Chinese); this only checks shapes and sizes."""

    seat: Optional[str] = Field(default=None, max_length=32)
    runner: Optional[str] = Field(default=None, max_length=32)
    fallback: list[str] = Field(default_factory=list, max_length=8)
    model: Optional[str] = Field(default=None, max_length=128)
    effort: Optional[str] = Field(default=None, max_length=16)
    on_fail: Optional[Literal["fallback", "pause"]] = None

    @model_validator(mode="after")
    def _seat_or_runner(self):
        if not (self.seat or (self.runner or "").strip()):
            raise ValueError("pick a seat or a runner")
        return self


class HermesWorkSeatForm(BaseModel):
    id: str = Field(min_length=1, max_length=32)
    label: str = Field(min_length=1, max_length=40)
    runner: str = Field(min_length=1, max_length=32)
    fallback: list[str] = Field(default_factory=list, max_length=8)
    model: str = Field(default="", max_length=128)
    effort: str = Field(default="", max_length=16)
    on_fail: Literal["fallback", "pause"] = "fallback"


class HermesWorkReviewForm(BaseModel):
    fix_by: str = Field(default="reviewer", max_length=16)
    split: str = Field(default="together", max_length=16)
    rounds: StrictInt = 1
    fixer: Optional[HermesWorkStepForm] = None
    fixer_frontend: Optional[HermesWorkStepForm] = None


class HermesWorkAuditForm(BaseModel):
    reviewer: Optional[HermesWorkStepForm] = None
    rounds: StrictInt = 2
    fixer: Optional[HermesWorkStepForm] = None
    fixer_frontend: Optional[HermesWorkStepForm] = None
    split: str = Field(default="together", max_length=16)


WorkSubstep = Literal["plan_alt", "plan_merge", "design", "copy_review", "design_final"]


class HermesWorkProfileForm(BaseModel):
    plan_review: StrictBool = False
    dual_plan: StrictBool = False
    plan_approval: StrictBool = False
    ui_review: StrictBool = False
    split_dev: StrictBool = False
    codex_review: StrictBool = False
    steps: dict[Literal["plan", "plan_review", "dev", "frontend", "review"], HermesWorkStepForm]
    # version 2 (see docs/work-strategy.md); an older page sends none of these and Hermes keeps them
    substeps: Optional[dict[WorkSubstep, Optional[HermesWorkStepForm]]] = None
    review: Optional[HermesWorkReviewForm] = None
    audit: Optional[HermesWorkAuditForm] = None


class HermesWorkConfigForm(HermesWorkProfileForm):
    version: Optional[Literal[2]] = None
    seats: Optional[list[HermesWorkSeatForm]] = Field(default=None, max_length=24)
    presets: Optional[dict[Literal["deep", "fast"], HermesWorkProfileForm]] = None


class HermesWorkPreviewForm(BaseModel):
    """What a draft (or the saved config) does for one profile and kind of goal; nothing is saved."""

    config: Optional[HermesWorkConfigForm] = None
    preset: Optional[Literal["default", "deep", "fast"]] = None
    scenario: Optional[Literal["fullstack", "backend", "nodesign"]] = None
    named: Optional[str] = Field(default=None, max_length=32)


@router.get("/work-config")
async def get_hermes_work_config(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_routing.get_work_config(request, user)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.put("/work-config")
async def save_hermes_work_config(
    request: Request, form_data: HermesWorkConfigForm, user=Depends(get_admin_user)
):
    try:
        return await hermes_routing.save_work_config(
            request, user, form_data.model_dump(exclude_none=True)
        )
    except HermesSessionsError as e:
        raise _job_error(e)


class HermesCheckedWorkForm(BaseModel):
    revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    config: HermesWorkConfigForm


@router.put("/work-config/checked")
async def save_checked_work_config(request: Request, form: HermesCheckedWorkForm, user=Depends(get_admin_user)):
    try:
        return await hermes_routing.save_checked_work_config(request, user, form.model_dump(exclude_none=True))
    except HermesSessionsError as e:
        raise _job_error(e)


@router.post("/work-config/preview")
async def preview_hermes_work_config(
    request: Request, form_data: HermesWorkPreviewForm, user=Depends(get_admin_user)
):
    try:
        return await hermes_routing.preview_work_config(
            request, user, form_data.model_dump(exclude_none=True)
        )
    except HermesSessionsError as e:
        raise _job_error(e)


class HermesWorkHistoryForm(BaseModel):
    action: Literal["preview", "restore", "mark"]
    id: str = Field(pattern=r"^[0-9a-f]{64}$")
    revision: str = Field(pattern=r"^[0-9a-f]{64}$")


@router.post("/work-config/history")
async def hermes_work_config_history(request: Request, form_data: HermesWorkHistoryForm, user=Depends(get_admin_user)):
    try:
        return await hermes_routing.work_config_history(request, user, form_data.model_dump())
    except HermesSessionsError as e:
        raise _job_error(e)


class HermesQuotaPolicy(BaseModel):
    """额度受限时怎么处理 (the plugin's quota.py checks the values); absent keys stay as saved."""

    model_config = ConfigDict(extra="forbid")

    exhausted: Optional[Literal["pause", "auto"]] = None
    model_exhausted: Optional[Literal["pause", "auto"]] = None
    switch_model: Optional[bool] = None
    switch_runner: Optional[bool] = None
    resume: Optional[Literal["choice", "auto"]] = None
    handoff: Optional[bool] = None
    recheck_minutes: Optional[Literal[10, 30, 60, 180]] = None


class HermesQuotaPolicyForm(BaseModel):
    policy: HermesQuotaPolicy
    revision: Optional[str] = Field(default=None, max_length=64)


@router.get("/quota-policy")
async def get_hermes_quota_policy(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_routing.get_quota_policy(request, user)
    except HermesSessionsError as e:
        raise _job_error(e)


@router.put("/quota-policy")
async def save_hermes_quota_policy(request: Request, form: HermesQuotaPolicyForm, user=Depends(get_admin_user)):
    try:
        return await hermes_routing.save_quota_policy(request, user, form.model_dump(exclude_none=True))
    except HermesSessionsError as e:
        raise _job_error(e)


@router.post("/work-config/rollback")
async def rollback_hermes_work_config(request: Request, user=Depends(get_admin_user)):
    try:
        return await hermes_routing.rollback_work_config(request, user)
    except HermesSessionsError as e:
        raise _job_error(e)
