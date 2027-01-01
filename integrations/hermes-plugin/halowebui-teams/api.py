"""HTTP routes on Hermes' api_server (same port and API key as /v1/runs), for HaloWebUI only.

HaloWebUI keeps who owns which team; it sends the owner as ``X-Halo-Owner`` and every route
refuses a team whose recorded owner differs (404), so a bug on the HaloWebUI side cannot read
or drive another user's team through this API either.

  POST /v1/halo-teams/plan                         {goal, feedback?, previous?, team_id?, library?}
                                                    library: the user's assistants (see library.py)
  POST /v1/halo-teams                              {team_id, plan, goal, title?, chat_id?, image_templates?,
                                                    conclusion_template?, member_assistants?}
                                                    member_assistants: {member: assistant snapshot}
  GET  /v1/halo-teams/{team_id}                    snapshot
  GET  /v1/halo-teams/{team_id}/events?after=&limit=
  GET  /v1/halo-teams/{team_id}/tasks/{task_id}?log=1
  POST /v1/halo-teams/{team_id}/tasks/{task_id}/messages {body, author_name}
  POST /v1/halo-teams/{team_id}/tasks/{task_id}/retry
  POST /v1/halo-teams/{team_id}/control           {action: pause|resume|stop}
  POST /v1/halo-teams/{team_id}/quota/decide      {action: wait|retry|switch|keep|terminate, holds?: [{task_id, hold_id}],
                                                    runner?, scope?: task|round, model?, check_minutes?, actor}
                                                    what to do with tasks paused because an account ran out of quota
                                                    (quota_holds.py); 409 when a hold was decided elsewhere
  GET  /v1/halo-teams/quota/holds                   everything paused for quota over the owner's teams
  GET  /v1/halo-teams/quota/runners?refresh=1       every runner with what is left on its account (「换 Runner」)
  GET  /v1/halo-teams/records                       战绩: how each executor did at each kind of work on
                                                    the owner's own boards (see track_record.py)
  GET|PUT /v1/halo-teams/quota-policy               额度受限时怎么做 (quota.py); PUT {policy, revision}
  POST /v1/halo-teams/{team_id}/adjust            {text, actor} → the lead proposes a plan change (202, async)
  POST /v1/halo-teams/{team_id}/adjust/gaps       the acceptance gaps as a change request
  POST /v1/halo-teams/{team_id}/change/{id}/apply|discard   the user decides on the proposal
  POST /v1/halo-teams/{team_id}/tasks/{task}/diagnosis/apply|again   the lead's suggestion for a failed task
  GET  /v1/halo-teams/meta                          lead model, runners (+ availability), task kinds, assistant templates
  GET  /v1/halo-teams/work-config                   the /work strategy (+ the old-shape fields), runner capabilities,
                                                    seat usage, built-in defaults, a preview of each profile
  PUT  /v1/halo-teams/work-config                   save a version-2 strategy or the old shape (see docs/work-strategy.md)
  POST /v1/halo-teams/work-config/preview           {config?, preset?, scenario?, named?} → who does each step (no save)
  POST /v1/halo-teams/work-config/rollback          back to the config before the last save
  POST /v1/halo-teams/runners/check                 re-run the runner availability checks now
  POST /v1/halo-teams/groups/plan                   {goal, projects: [path], feedback?, previous?} → one plan over several
                                                    repositories (跨项目协作; nothing is created)
  POST /v1/halo-teams/groups/check                  {plan} → an edited group plan, checked again
  POST /v1/halo-teams/groups/acceptance             the plan of the joint acceptance over the finished branches
  POST /v1/halo-teams/plan/resolve                  {plan} → the plan with every member's runner worked out again
  POST /v1/halo-teams/plan/decide                   {plan, picks, library?, decider?} → the 辅助决策模型's picks
                                                    (executor / model / assistant per member) applied, validated again
                                                    (/plan with decision_options: true also returns the options)
  GET  /v1/halo-teams/plan/progress?team_id=        the lead's current planning step + how long plans take here
  POST /v1/halo-teams/{team_id}/conclusion/illustrate {template?} → a gpt-image picture for the result (202, async)
  GET  /v1/halo-teams/{team_id}/conclusion          the final report (markdown) + task results + workspace files
  POST /v1/halo-teams/{team_id}/conclusion          (re)write the report now
  GET  /v1/halo-teams/{team_id}/files/{path}        a file from the team's workspace (images in the report)
  GET  /v1/halo-teams/{team_id}/changes           a project team's branch: commits, files (+/-), pending
  GET  /v1/halo-teams/{team_id}/changes/diff?path= one file's diff against the base
  POST /v1/halo-teams/{team_id}/changes/merge     merge the team branch into the base branch (user action)
  POST /v1/halo-teams/{team_id}/changes/push      {what: branch|base} push to origin (user action)
  POST /v1/halo-teams/{team_id}/changes/discard   remove the worktree and branch (user action)
  POST /v1/halo-teams/{team_id}/changes/rollback  take what the team released back out and redeploy (user action, 202)
  POST /v1/halo-teams/studio-ask                    {via: hermes|runner, name, messages, timeout?, studio?: video|image}
                                                    → one text answer for a studio flow (studio_ask.py), polled
  GET  /v1/halo-teams/studio-ask/{job_id}           its status and text;  POST …/{job_id}/cancel stops it
  POST /v1/halo-teams/notify                        {event: plan_ready|plan_failed, team, origin} → the plan card;
                                                     {group}: a 跨项目协作 that waits for the user or is done
                                                    for a team started from Telegram (see notify.py)
  GET|PUT /v1/halo-teams/runner-settings            every runner's default model and thinking effort, and what
                                                    can be picked (see runner_settings.py)
  GET  /v1/halo-teams/gateway                       Hermes' own message gateway: state, active work, each platform
  POST /v1/halo-teams/gateway/platforms/{name}/enable|disable   switch a platform (kept in config.yaml)
  POST /v1/halo-teams/gateway/restart               drain and restart the gateway, like /restart (see gateway_ctl.py)
  POST /v1/halo-teams/gateway/estop                 emergency stop on/off, like hermes pause|resume (see ops.py)
  GET  /v1/halo-teams/gateway/errors                newest ERROR entries of logs/errors.log, redacted
  GET  /v1/halo-teams/gateway/extensions            Hermes skills and plugins with their on/off state
  POST /v1/halo-teams/gateway/extensions            {kind: skills|plugins, name, enabled} switch one (see extensions.py)
  GET  /v1/halo-teams/cron/{job_id}/executions      one cron job's recent runs
  GET|PUT /v1/halo-teams/image-default              the engine image_generate uses when a call names none
                                                    (HaloWebUI 「默认生图模型」, see image_default.py)
  GET|PUT /v1/halo-teams/voice/config               read or patch the shared Hermes voice settings
  POST /v1/halo-teams/voice/transcribe              raw audio, Content-Range parts for large files
  POST /v1/halo-teams/voice/speech                  {text} → audio bytes
  POST /v1/halo-teams/model-sync/preview|apply      one-way model & UA sync from HaloWebUI (see model_sync.py)
  GET  /v1/halo-teams/memory/profile                the owner's USER.md entries for HaloWebUI chats (memory.py)
  POST /v1/halo-teams/memory/recall                 {query, limit?} → Hindsight memories (search_memories)
  PUT  /v1/halo-teams/memory/halowebui              {memories: [{content, pinned}]} → one Hindsight document
                                                    per owner (X-Halo-Owner), replaced on every change
"""

from __future__ import annotations

import asyncio
import json
import re
import uuid
import time
from typing import Any, Callable
from urllib.parse import quote

from .common import board_slug, logger, valid_team_id
from .teams import TeamError, default_workspace

_installed = {"done": False}


def _json_response(data: Any, status: int = 200):
    from aiohttp import web

    return web.json_response(data, status=status, dumps=lambda v: json.dumps(v, ensure_ascii=False))


def _error(status: int, message: str):
    return _json_response({"error": {"message": message}}, status=status)


async def _body(request) -> dict:
    try:
        data = await request.json()
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}


def _owner(request) -> str | None:
    owner = (request.headers.get("X-Halo-Owner") or "").strip()
    return owner or None


def _wrap(adapter: Any, handler: Callable, *, private_errors=False):
    async def route(request):
        denied = adapter._check_auth(request)
        if denied is not None:
            return denied
        team_id = request.match_info.get("team_id")
        if team_id is not None and not valid_team_id(team_id):
            return _error(404, "team not found")
        try:
            return await handler(request)
        except TeamError as exc:
            return _error(exc.status, exc.message)
        except ValueError as exc:
            return _error(400, "语音请求或配置无效" if private_errors else str(exc)[:300])
        except Exception:
            if private_errors:
                # YAML parsing and provider errors can quote a line containing credentials.
                logger.warning("halowebui-teams: voice request failed (%s)", request.path)
                return _error(502, "Hermes 语音服务处理失败，请检查语音配置")
            logger.exception("halowebui-teams: %s %s failed", request.method, request.path)
            return _error(500, "internal error")

    return route


async def _plan(request):
    from . import plan as plan_mod

    data = await _body(request)
    goal = str(data.get("goal") or "").strip()
    if not goal:
        return _error(400, "goal is required")
    if len(goal) > 8000:
        return _error(400, "目标最多 8000 字")
    team_id = str(data.get("team_id") or "")
    workspace = default_workspace(board_slug(team_id)) if valid_team_id(team_id) else default_workspace("halo-<新团队>")
    previous = data.get("previous") if isinstance(data.get("previous"), dict) else None
    lead_model = str(data.get("lead_model") or "").strip()[:120]
    # project: "" → the one the goal names (if any), "none" → a fresh directory, a path → that repository.
    # A re-plan keeps the previous plan's place unless the request names one (plan.replan_place).
    feedback = str(data.get("feedback") or "")
    choice, also = plan_mod.replan_place(previous, str(data.get("project") or "").strip()[:500], feedback)
    from . import progress

    plan_key = team_id if valid_team_id(team_id) else ""
    started = time.time()
    progress.planning_step(plan_key, "prepare", "读目标，看看它点名了哪个项目")
    try:
        project = await asyncio.to_thread(plan_mod.resolve_project, goal, choice, also)
        result = await asyncio.to_thread(
            plan_mod.propose_plan, goal, workspace, feedback=feedback, previous=previous,
            lead_model=lead_model, project=project, team_id=plan_key,
            inputs=[str(n)[:120] for n in data.get("inputs") or [] if n][:20] if isinstance(data.get("inputs"), list) else None,
            library=data.get("library") if isinstance(data.get("library"), dict) else None,
            workflow=str(data.get("workflow") or "auto"),
            runner_prefs=data.get("runner_prefs") if isinstance(data.get("runner_prefs"), dict) else None,
            work_preset=str(data.get("work_preset") or ""),
        )
    finally:
        progress.planning_done(plan_key)
    if result.get("ok"):
        progress.record_plan(time.time() - started)
        if data.get("decision_options"):  # HaloWebUI's 辅助决策模型 picks from these (plan/decide)
            result["options"] = await asyncio.to_thread(plan_mod.decision_options)
    return _json_response(result, status=200 if result.get("ok") else 502)


async def _group_plan(request):
    """One plan over several repositories (groups.propose); nothing is created."""
    from . import groups

    data = await _body(request)
    goal = str(data.get("goal") or "").strip()
    if not goal or len(goal) > 8000:
        return _error(400, "目标不能为空，最多 8000 字")
    result = await asyncio.to_thread(
        groups.propose, goal, data.get("projects"), feedback=str(data.get("feedback") or ""),
        previous=data.get("previous") if isinstance(data.get("previous"), dict) else None,
        lead_model=str(data.get("lead_model") or "").strip()[:120], files=data.get("files"))
    return _json_response(result, status=200 if result.get("ok") else 502)


async def _group_check(request):
    from . import groups

    data = await _body(request)
    result = await asyncio.to_thread(groups.check, data.get("plan"))
    return _json_response(result, status=200 if result.get("ok") else 400)


async def _group_acceptance(request):
    from . import groups

    result = await asyncio.to_thread(groups.acceptance_plan, await _body(request))
    return _json_response(result, status=200 if result.get("ok") else 400)


async def _plan_progress(request):
    """While HaloWebUI waits for a plan: the lead's current step and how long plans usually take."""
    from . import progress

    team_id = request.query.get("team_id") or ""
    return _json_response(progress.planning(team_id if valid_team_id(team_id) else ""))


async def _inspect(request):
    """Read-only local evidence collector for HaloWebUI 精答 / 讨论台."""
    from . import local_inspect

    data = await _body(request)
    question = str(data.get("question") or "").strip()
    if not question:
        return _error(400, "question is required")
    context = str(data.get("context") or "").strip()
    mode = "discuss" if str(data.get("mode") or "") == "discuss" else "answer"
    result = await asyncio.to_thread(local_inspect.collect, question, context=context, mode=mode)
    return _json_response(result)


async def _create(request, *, strict=False):
    from .teams import create_team, InputsBlocked

    data = await _body(request)
    team_id = str(data.get("team_id") or "")
    owner = _owner(request)
    if not valid_team_id(team_id):
        return _error(400, "team_id is required")
    if not owner:
        return _error(400, "X-Halo-Owner is required")
    if not isinstance(data.get("plan"), dict):
        return _error(400, "plan is required")
    if strict and (not isinstance(data.get("inputs"), list) or not data["inputs"]):
        return _error(400, "此入口需要明确的材料清单")
    try:
        result = await asyncio.to_thread(
            create_team, team_id, data["plan"], owner=owner, chat_id=str(data.get("chat_id") or ""),
            goal=str(data.get("goal") or ""), title=str(data.get("title") or ""),
            origin=data.get("origin") if isinstance(data.get("origin"), dict) else None,
            image_templates=data.get("image_templates") if isinstance(data.get("image_templates"), list) else None,
            inputs=data.get("inputs") if isinstance(data.get("inputs"), list) else None,
            conclusion_template=data.get("conclusion_template") if isinstance(data.get("conclusion_template"), dict) else None,
            member_assistants=data.get("member_assistants") if isinstance(data.get("member_assistants"), dict) else None,
            auto_deploy=None if data.get("auto_deploy") is None else bool(data.get("auto_deploy")),
            vault_archive=data.get("vault_archive") is True,
            vault_mode=data.get("vault_mode", "legacy"), strict_inputs=strict,
        )
    except InputsBlocked as exc:
        if not strict:
            return _error(409, "材料未交齐，未启动协作；升级 HaloWebUI 查看逐份回执")
        return _json_response({"team_id": team_id, "blocked": True, "input_delivery_v1": {"copied": [], "missing": exc.missing}})
    return _json_response(result, status=201 if result.get("created") else 200)


async def _create_with_inputs(request):
    return await _create(request, strict=True)


async def _notify(request):
    from .notify import group_notice, plan_notice

    data = await _body(request)
    owner = _owner(request)
    if not owner:
        return _error(400, "X-Halo-Owner is required")
    if isinstance(data.get("group"), dict):
        return _json_response(await asyncio.to_thread(group_notice, owner, data["group"]))
    result = await asyncio.to_thread(plan_notice, owner, str(data.get("event") or ""), data.get("team") or {},
                                     data.get("origin") or {})
    return _json_response(result)


async def _vault_save(request, *, protocol3=False):
    from . import vault_save

    data = await _body(request)
    owner = _owner(request) or "admin"
    if (data.get("archive_protocol") == 3) != protocol3:
        return _error(400, "归档协议与入口不匹配")
    return _json_response(await asyncio.to_thread(vault_save.save_conclusion, data, owner=owner))


async def _vault_save_v3(request):
    return await _vault_save(request, protocol3=True)


async def _journal(request):
    from . import journal

    return _json_response(await asyncio.to_thread(journal.save_entry, await _body(request)))


async def _snapshot(request):
    from .teams import snapshot

    return _json_response(await asyncio.to_thread(snapshot, request.match_info["team_id"], _owner(request)))


async def _events(request):
    from .teams import timeline

    try:
        after = int(request.query.get("after") or 0)
        limit = int(request.query.get("limit") or 500)
    except ValueError:
        return _error(400, "after/limit must be integers")
    if request.query.get("visible") == "1":
        from .notify import mark_seen

        mark_seen(request.match_info["team_id"])  # the page is open: no Telegram notices for it now
    return _json_response(
        await asyncio.to_thread(timeline, request.match_info["team_id"], _owner(request), after, limit)
    )


async def _task(request):
    from .teams import task_detail

    log = request.query.get("log") in ("1", "true")
    return _json_response(await asyncio.to_thread(
        task_detail, request.match_info["team_id"], request.match_info["task_id"], _owner(request), log=log,
    ))


async def _message(request):
    from .teams import post_message

    data = await _body(request)
    return _json_response(await asyncio.to_thread(
        post_message, request.match_info["team_id"], request.match_info["task_id"], str(data.get("body") or ""),
        author_name=str(data.get("author_name") or ""), owner=_owner(request),
    ), status=201)


async def _retry(request):
    from .teams import retry

    data = await _body(request)
    executor = str(data.get("executor") or "").strip().lower() or None
    return _json_response(await asyncio.to_thread(
        retry, request.match_info["team_id"], request.match_info["task_id"], owner=_owner(request),
        actor=str(data.get("actor") or ""), executor=executor,
    ))


async def _control(request):
    from .teams import control

    data = await _body(request)
    return _json_response(await asyncio.to_thread(
        control, request.match_info["team_id"], str(data.get("action") or ""), owner=_owner(request),
        actor=str(data.get("actor") or ""),
    ))


async def _quota_decide(request):
    from .quota_holds import decide

    data = await _body(request)
    minutes = data.get("check_minutes")
    return _json_response(await asyncio.to_thread(
        decide, request.match_info["team_id"], str(data.get("action") or ""),
        data["holds"] if isinstance(data.get("holds"), list) else None, owner=_owner(request),
        runner=str(data.get("runner") or ""), scope=str(data.get("scope") or "task"), model=str(data.get("model") or ""),
        check_minutes=minutes if type(minutes) is int else None, actor=str(data.get("actor") or "")))


async def _quota_runners(request):
    from . import quota, runners

    refresh = request.query.get("refresh") in ("1", "true")
    # not looked at yet (the gateway just started): every one would read as unavailable, so look first
    look = refresh or runners.never_checked()
    avail = await asyncio.to_thread(runners.check, None, force=refresh) if look else None
    return _json_response({"runners": await asyncio.to_thread(quota.runner_table, avail)})


async def _quota_owned(request):
    from .quota_holds import owned

    owner = _owner(request)
    if not owner:
        return _error(400, "X-Halo-Owner is required")
    return _json_response({"holds": await asyncio.to_thread(owned, owner)})


async def _quota_policy_get(request):
    from . import quota

    return _json_response(await asyncio.to_thread(quota.public_policy))


async def _quota_policy_put(request):
    from . import quota

    body = await _body(request)
    try:
        return _json_response(await asyncio.to_thread(quota.save_policy, body.get("policy"), body.get("revision")))
    except quota.StalePolicy as exc:
        return _error(409, str(exc))


async def _adjust(request):
    from .lead import request_change

    data = await _body(request)
    return _json_response(await asyncio.to_thread(
        request_change, request.match_info["team_id"], str(data.get("text") or ""), owner=_owner(request),
        actor=str(data.get("actor") or ""), via="web",
    ), status=202)


async def _fill_gaps(request):
    from .lead import fill_gaps

    data = await _body(request)
    return _json_response(await asyncio.to_thread(
        fill_gaps, request.match_info["team_id"], owner=_owner(request), actor=str(data.get("actor") or ""),
    ), status=202)


async def _change_post(request):
    from .lead import apply_change, discard_change

    data = await _body(request)
    fn = apply_change if request.match_info["action"] == "apply" else discard_change
    return _json_response(await asyncio.to_thread(
        fn, request.match_info["team_id"], request.match_info["change_id"], owner=_owner(request),
        actor=str(data.get("actor") or ""),
    ))


async def _diagnosis_post(request):
    from .lead import apply_diagnosis, request_diagnosis

    data = await _body(request)
    team_id, task_id = request.match_info["team_id"], request.match_info["task_id"]
    if request.match_info["action"] == "apply":
        result = await asyncio.to_thread(apply_diagnosis, team_id, task_id, owner=_owner(request),
                                         actor=str(data.get("actor") or ""))
    else:
        result = await asyncio.to_thread(request_diagnosis, team_id, task_id, owner=_owner(request))
    return _json_response(result)


async def _meta(request):
    from . import assistants, capacity, plan, projects, runners

    def catalog() -> dict:
        cfg = plan._config()
        return {"lead_model": plan.lead_model_info(cfg), "hermes_models": plan.hermes_models(cfg),
                "assistants": [assistants.public(a) for a in assistants.catalog()],
                "projects": projects.picker()}

    if capacity.controller.read().light >= 2:
        result, registry = await asyncio.gather(asyncio.to_thread(catalog), asyncio.to_thread(runners.public_registry))
    else:
        result = await asyncio.to_thread(catalog)
        registry = await asyncio.to_thread(runners.public_registry)
    return _json_response({**result, "registry": registry, "parallel_cap": await asyncio.to_thread(capacity.members_at_once)})


async def _runners_check(request):
    from . import runners

    data = await _body(request)
    names = [n for n in (data.get("names") or []) if n in runners.BY_NAME] or None
    result = await asyncio.to_thread(runners.check, names, force=True)
    return _json_response(await asyncio.to_thread(runners.public_registry, {**runners.check(), **result}))


async def _studio_ask_start(request):
    from . import studio_ask

    owner = _owner(request)
    if not owner:
        return _error(400, "X-Halo-Owner is required")
    return _json_response(await asyncio.to_thread(studio_ask.start, owner, await _body(request)))


def _studio_job(request):
    from . import studio_ask

    job = studio_ask.get(_owner(request) or "", request.match_info.get("job_id") or "")
    if job is None:
        raise TeamError(404, "这一步已经不在了（Hermes 重启过或已过期）")
    return job


async def _studio_ask_get(request):
    from . import studio_ask

    return _json_response(studio_ask.public(_studio_job(request)))


async def _studio_ask_cancel(request):
    from . import studio_ask

    job = _studio_job(request)
    studio_ask.cancel(job)
    return _json_response(studio_ask.public(job))


async def _agy_prefs_get(request):
    from . import runners

    refresh = request.query.get("refresh") in ("1", "true", "yes")
    return _json_response(await asyncio.to_thread(runners.agy_prefs, refresh=refresh))


async def _agy_prefs_put(request):
    """HaloWebUI 「Hermes 模型」 page (admin only there): where UI tasks start, offiagy's model."""
    from . import runners

    data = await _body(request)
    result = await asyncio.to_thread(
        runners.save_agy_prefs, data.get("ui_runner"), data.get("offiagy_model"))
    return _json_response(result)


async def _runner_settings_get(request):
    from . import runner_settings

    refresh = request.query.get("refresh") in ("1", "true", "yes")
    return _json_response(await asyncio.to_thread(runner_settings.get, refresh=refresh))


async def _runner_settings_put(request):
    from . import runner_settings

    data = await _body(request)
    return _json_response(await asyncio.to_thread(runner_settings.save, data.get("changes")))


async def _gateway_get(request):
    from . import gateway_ctl

    return _json_response(await gateway_ctl.get())


async def _gateway_switch(request):
    from . import gateway_ctl

    on = request.match_info["action"] == "enable"
    return _json_response(await gateway_ctl.switch(request.match_info["name"], on))


async def _gateway_restart(request):
    from . import gateway_ctl

    return _json_response(gateway_ctl.restart(), status=202)


async def _estop_post(request):
    from . import ops

    data = await _body(request)
    return _json_response(await asyncio.to_thread(ops.set_estop, data.get("engaged"), data.get("reason")))


async def _errors_get(request):
    from . import ops

    return _json_response(await asyncio.to_thread(ops.recent_errors))


async def _run_question_get(request):
    from . import run_question

    return _json_response(await asyncio.to_thread(run_question.read, request.match_info["run_id"]))


async def _run_question_answer(request):
    from . import run_question
    from .gateway_ctl import _runner

    data = await _body(request)
    return _json_response(await run_question.answer(
        request.match_info["run_id"], data.get("text"), getattr(_runner(), "adapters", {}) or {}))


async def _extensions_get(request):
    from . import extensions

    return _json_response(await asyncio.to_thread(extensions.snapshot))


async def _extensions_post(request):
    from . import extensions

    data = await _body(request)
    if not isinstance(data.get("enabled"), bool):
        raise TeamError(400, "enabled 必须是 true 或 false")
    return _json_response(await asyncio.to_thread(
        extensions.switch, str(data.get("kind") or ""), str(data.get("name") or ""), data["enabled"]))


async def _job_executions(request):
    from . import ops

    return _json_response(await asyncio.to_thread(ops.job_executions, request.match_info["job_id"]))


async def _memory_profile(request):
    from . import memory

    return _json_response(await asyncio.to_thread(memory.profile))


async def _memory_recall(request):
    from . import memory

    data = await _body(request)
    return _json_response(await asyncio.to_thread(memory.recall, data.get("query"), data.get("limit") or memory.RECALL_LIMIT))


async def _memory_halowebui(request):
    from . import memory

    owner = _owner(request)
    if not owner:
        return _error(400, "X-Halo-Owner is required")
    data = await _body(request)
    return _json_response(await asyncio.to_thread(memory.retain_halowebui, owner, data.get("memories")))


async def _image_default_get(request):
    from . import image_default

    return _json_response(await asyncio.to_thread(image_default.get))


async def _image_default_put(request):
    from . import image_default

    return _json_response(await asyncio.to_thread(image_default.put, await _body(request)))


async def _model_versions(request):
    from . import model_versions

    return _json_response(await asyncio.to_thread(model_versions.handle, await _body(request)))


async def _model_calls(request):
    from . import model_calls

    try:
        since = float(request.query.get("since") or 0)
    except ValueError:
        since = 0
    return _json_response(await asyncio.to_thread(model_calls.read, since))


async def _model_sync_preview(request):
    from . import model_sync

    return _json_response(await asyncio.to_thread(model_sync.preview, await _body(request)))


async def _model_sync_apply(request):
    from . import model_sync

    return _json_response(await asyncio.to_thread(model_sync.apply, await _body(request)))


async def _records(request):
    from . import track_record

    return _json_response(await asyncio.to_thread(track_record.records, _owner(request)))


async def _work_config_get(request):
    from . import runners

    return _json_response(await asyncio.to_thread(runners.work_config_public))


async def _work_config_put(request):
    from . import runners

    return _json_response(await asyncio.to_thread(runners.save_work_config, await _body(request)))


async def _work_config_checked(request):
    from . import work_strategy

    body = await _body(request)
    try:
        result = await asyncio.to_thread(work_strategy.save_checked, body.get("config"), body.get("revision"))
    except work_strategy.StaleStrategy as exc:
        return _error(409, str(exc))
    return _json_response(result)


async def _work_config_preview(request):
    from . import work_strategy

    return _json_response(await asyncio.to_thread(work_strategy.preview_request, await _body(request)))


async def _work_config_history(request):
    from . import work_strategy

    body = await _body(request)
    return _json_response(await asyncio.to_thread(work_strategy.history_action, body.get("action"),
                                                   body.get("id"), body.get("revision")))


async def _work_config_rollback(request):
    from . import work_strategy

    return _json_response(await asyncio.to_thread(work_strategy.rollback))


async def _plan_resolve(request):
    from .plan import validate_plan

    data = await _body(request)
    if not isinstance(data.get("plan"), dict):
        return _error(400, "plan is required")
    plan, errors = await asyncio.to_thread(validate_plan, data["plan"])
    if plan is not None:
        from . import progress

        estimate = await asyncio.to_thread(progress.estimate_plan, plan)
        if estimate:
            plan["estimate"] = estimate
    if plan is None:
        return _error(400, "计划没有通过检查：" + "；".join(errors))
    for key in ("lead_model", "lead", "decider"):
        if isinstance(data["plan"].get(key), dict):
            plan[key] = data["plan"][key]
    return _json_response({"ok": True, "plan": plan})


async def _plan_decide(request):
    """HaloWebUI's 辅助决策模型 picked executors / models / assistants for a fresh plan's members:
    applied to what is still automatic, then the plan is validated again (or refused, 400)."""
    from . import progress
    from .plan import apply_decision

    data = await _body(request)
    if not isinstance(data.get("plan"), dict) or not isinstance(data.get("picks"), dict):
        return _error(400, "plan and picks are required")
    library = data.get("library") if isinstance(data.get("library"), dict) else None
    plan, errors = await asyncio.to_thread(apply_decision, data["plan"], data["picks"], library)
    if plan is None:
        return _error(400, "决策后的计划没有通过检查：" + "；".join(errors))
    estimate = await asyncio.to_thread(progress.estimate_plan, plan)
    if estimate:
        plan["estimate"] = estimate
    for key in ("lead_model", "lead", "assistant_library"):
        if isinstance(data["plan"].get(key), dict):
            plan[key] = data["plan"][key]
    if isinstance(data.get("decider"), dict):
        plan["decider"] = data["decider"]
    return _json_response({"ok": True, "plan": plan})


async def _conclusion_get(request):
    from . import conclusion
    from .teams import _require_team

    def build() -> dict:
        slug, team = _require_team(request.match_info["team_id"], _owner(request))
        return conclusion.read(slug, team)

    return _json_response(await asyncio.to_thread(build))


async def _conclusion_post(request):
    from . import conclusion
    from .teams import TeamError, _require_team, snapshot

    def run() -> dict:
        team_id = request.match_info["team_id"]
        slug, team = _require_team(team_id, _owner(request))
        snap = snapshot(team_id, _owner(request))
        phase = snap["team"]["phase"]
        done = sum(1 for t in snap["tasks"] if t["status"] == "done")
        if phase not in ("completed", "stopped") and not done:
            raise TeamError(409, "还没有任何完成的任务，写不出结论")
        return conclusion.start(slug, by="user", force=True)

    return _json_response(await asyncio.to_thread(run), status=202)


async def _illustrate_post(request):
    """结论配图: draw a picture for the result (``{template?: {name, prompt, aspect, size}}``)."""
    from . import illustrate
    from .teams import TeamError, _require_team

    data = await _body(request)

    def run() -> dict:
        slug, _team = _require_team(request.match_info["team_id"], _owner(request))
        try:
            return illustrate.public(illustrate.start(slug, data.get("template") if isinstance(data.get("template"), dict)
                                                      else None)) or {}
        except ValueError as exc:
            raise TeamError(409, str(exc)) from None

    return _json_response(await asyncio.to_thread(run), status=202)


def _project_action(request, action: str):
    from . import projects
    from .teams import TeamError, _require_team, snapshot

    team_id = request.match_info["team_id"]
    slug, team = _require_team(team_id, _owner(request))
    if action != "view":
        phase = snapshot(team_id, _owner(request))["team"]["phase"]
        if phase not in ("completed", "stopped"):
            raise TeamError(409, "成员还在干活，等团队完成或停止后再合并 / 推送 / 放弃")
    return slug, team, projects


def _project_call(fn):
    from . import projects
    from .teams import TeamError

    try:
        return fn()
    except projects.ProjectError as exc:
        raise TeamError(exc.status, exc.message) from None


async def _changes(request):
    def build() -> dict:
        _slug, team, projects = _project_action(request, "view")
        return _project_call(lambda: projects.changes(team))

    return _json_response(await asyncio.to_thread(build))


async def _changes_diff(request):
    def build() -> dict:
        _slug, team, projects = _project_action(request, "view")
        path = str(request.query.get("path") or "")[:1000]
        return {"path": path, "diff": _project_call(lambda: projects.diff(team, path))}

    return _json_response(await asyncio.to_thread(build))


async def _changes_post(request):
    data = await _body(request)
    action = request.match_info["action"]

    def run() -> dict:
        slug, team, projects = _project_action(request, action)
        if action == "merge":
            return _project_call(lambda: projects.merge(slug, team))
        if action == "push":
            return _project_call(lambda: projects.push(slug, team, str(data.get("what") or "")))
        if action == "discard":
            return _project_call(lambda: projects.discard(slug, team))
        if action == "deploy":
            from . import deploy

            cleanup = data.get("cleanup")
            codex_review = data.get("codex_review")
            return _project_call(lambda: {"deploy": deploy.start(
                slug, by="user",
                cleanup=None if cleanup is None else bool(cleanup),
                codex_review=None if codex_review is None else bool(codex_review),
            )})
        if action == "rollback":
            from . import release_rollback

            return _project_call(lambda: {"rollback": release_rollback.start(slug)})
        return {"error": "unknown action"}

    status = 202 if action in ("deploy", "rollback") else 200
    return _json_response(await asyncio.to_thread(run), status=status)


async def _changes_auto_deploy(request):
    from .teams import set_auto_deploy

    data = await _body(request)
    return _json_response(await asyncio.to_thread(
        set_auto_deploy, request.match_info["team_id"], bool(data.get("enabled")), owner=_owner(request),
    ))


async def _file(request):
    from aiohttp import web

    from . import conclusion
    from .teams import _require_team

    def load():
        _slug, team = _require_team(request.match_info["team_id"], _owner(request))
        return conclusion.read_file(team, request.match_info["path"])

    try:
        data, ctype, name = await asyncio.to_thread(load)
    except FileNotFoundError:
        return _error(404, "file not found")
    from urllib.parse import quote

    inline = ctype.startswith("image/") or ctype.startswith("text/") or ctype == "application/json"
    headers = {"Cache-Control": "private, max-age=60", "X-Content-Type-Options": "nosniff",
               "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
               "Content-Disposition": f"{'inline' if inline else 'attachment'}; filename*=UTF-8''{quote(name)}"}
    if ctype.startswith("text/") or ctype == "application/json":
        ctype += "; charset=utf-8"
    return web.Response(body=data, headers={**headers, "Content-Type": ctype})


async def _files(request):
    from . import conclusion
    from .teams import _require_team

    def build() -> dict:
        _slug, team = _require_team(request.match_info["team_id"], _owner(request))
        return {"files": conclusion.list_files(team), "workspace": team.get("workspace")}

    return _json_response(await asyncio.to_thread(build))


def _install_voice(router, base, adapter):
    from aiohttp import web
    from . import voice

    slots = asyncio.Semaphore(3)
    uploads = {}

    async def run_worker(fn, *args):
        # A disconnected client cannot cancel synchronous provider work already in flight.
        task = asyncio.create_task(asyncio.to_thread(fn, *args))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            await task
            raise

    async def config(request):
        if request.method == "GET":
            return _json_response(await asyncio.to_thread(voice.get_config))
        try:
            patch = await request.json()
        except (ValueError, UnicodeError):
            return _error(400, "语音配置必须是 JSON 对象")
        return _json_response(await asyncio.to_thread(voice.put_config, patch))

    async def transcribe(request):
        # Every part is an ordinary bounded Hermes request. The first response issues
        # an upload ID, bound to the owner. The final part consumes it exactly once.
        async with slots:
            try:
                data = await request.read()
            except web.HTTPRequestEntityTooLarge:
                return _error(413, "音频分块超过请求上限")
            if len(data) > voice.MAX_AUDIO_BYTES:
                return _error(413, "音频超过 25 MB")
            if "Content-Range" in request.headers:
                span = re.fullmatch(r"bytes (\d{1,9})-(\d{1,9})/(\d{1,9})", request.headers["Content-Range"])
                if not span:
                    return _error(400, "音频分块范围无效")
                start, end, total = map(int, span.groups())
                if total > voice.MAX_AUDIO_BYTES:
                    return _error(413, "音频超过 25 MB")
                if not (start <= end < total and end - start + 1 == len(data)):
                    return _error(400, "音频分块长度不符")
                owner = _owner(request)
                upload_id = request.headers.get("X-Halo-Upload")
                if not owner:
                    return _error(400, "音频分块缺少用户标识")
                if start == 0 and not upload_id:
                    if len(uploads) >= 3:
                        return _error(429, "正在处理其他录音，请稍后重试")
                    upload_id = uuid.uuid4().hex
                    timer = asyncio.get_running_loop().call_later(180, uploads.pop, upload_id, None)
                    uploads[upload_id] = (owner, total, bytearray(), timer)
                entry = uploads.get(upload_id)
                if not entry or entry[:2] != (owner, total) or len(entry[2]) != start:
                    return _error(409, "音频分块已失效，请重新上传")
                entry[2].extend(data)
                if end + 1 < total:
                    return _json_response({"upload_id": upload_id}, 202)
                uploads.pop(upload_id)
                entry[3].cancel()
                data = entry[2]
            return _json_response(await run_worker(voice.transcribe, data))

    async def speech(request):
        data = await _body(request)
        if set(data) != {"text"}:
            return _error(400, "朗读接口只接受正文字段 text")
        async with slots:
            content, mime, meta = await run_worker(voice.synthesize, data["text"])
        headers = {"X-Hermes-TTS-Provider": quote(meta["provider"], safe=""), "X-Hermes-TTS-Cached": str(int(meta["cached"]))}
        if meta.get("fallback_from"):
            headers["X-Hermes-TTS-Fallback-From"] = quote(meta["fallback_from"], safe="")
        return web.Response(body=content, content_type=mime, headers=headers)

    router.add_get(base + "/voice/config", _wrap(adapter, config, private_errors=True))
    router.add_put(base + "/voice/config", _wrap(adapter, config, private_errors=True))
    router.add_post(base + "/voice/transcribe", _wrap(adapter, transcribe, private_errors=True))
    router.add_post(base + "/voice/speech", _wrap(adapter, speech, private_errors=True))


def install(app: Any, adapter: Any) -> None:
    """api_server platform handler factory: add the routes, start the bridge (gateway only)."""
    if app is None or adapter is None:
        return
    router = app.router
    base = "/v1/halo-teams"
    _install_voice(router, base, adapter)

    async def resend_job(request):
        from .gateway_ctl import _runner
        from .job_redelivery import redeliver

        result = await asyncio.to_thread(redeliver, await _body(request), _runner().adapters, asyncio.get_running_loop())
        return _json_response(result)

    router.add_post(base + "/job-redelivery", _wrap(adapter, resend_job))
    router.add_get(base + "/meta", _wrap(adapter, _meta))
    router.add_post(base + "/runners/check", _wrap(adapter, _runners_check))
    router.add_get(base + "/agy-prefs", _wrap(adapter, _agy_prefs_get))
    router.add_put(base + "/agy-prefs", _wrap(adapter, _agy_prefs_put))
    router.add_get(base + "/runner-settings", _wrap(adapter, _runner_settings_get))
    router.add_put(base + "/runner-settings", _wrap(adapter, _runner_settings_put))
    router.add_get(base + "/gateway", _wrap(adapter, _gateway_get))
    router.add_post(base + "/gateway/platforms/{name:[a-z][a-z0-9_]{0,31}}/{action:enable|disable}",
                    _wrap(adapter, _gateway_switch))
    router.add_post(base + "/gateway/restart", _wrap(adapter, _gateway_restart))
    router.add_post(base + "/gateway/estop", _wrap(adapter, _estop_post))
    router.add_get(base + "/gateway/errors", _wrap(adapter, _errors_get))
    router.add_get(base + "/gateway/extensions", _wrap(adapter, _extensions_get))
    router.add_post(base + "/gateway/extensions", _wrap(adapter, _extensions_post))
    router.add_get(base + "/runs/{run_id:[0-9a-z-]{8,80}}/question", _wrap(adapter, _run_question_get))
    router.add_post(base + "/runs/{run_id:[0-9a-z-]{8,80}}/answer", _wrap(adapter, _run_question_answer))
    router.add_get(base + "/cron/{job_id:[A-Za-z0-9_-]{1,64}}/executions", _wrap(adapter, _job_executions))
    router.add_get(base + "/memory/profile", _wrap(adapter, _memory_profile))
    router.add_post(base + "/memory/recall", _wrap(adapter, _memory_recall))
    router.add_put(base + "/memory/halowebui", _wrap(adapter, _memory_halowebui))
    router.add_get(base + "/image-default", _wrap(adapter, _image_default_get))
    router.add_put(base + "/image-default", _wrap(adapter, _image_default_put))
    router.add_post(base + "/model-sync/versions", _wrap(adapter, _model_versions))
    router.add_get(base + "/model-calls", _wrap(adapter, _model_calls))
    router.add_post(base + "/model-sync/preview", _wrap(adapter, _model_sync_preview))
    router.add_post(base + "/model-sync/apply", _wrap(adapter, _model_sync_apply))
    router.add_get(base + "/work-config", _wrap(adapter, _work_config_get))
    router.add_put(base + "/work-config", _wrap(adapter, _work_config_put))
    router.add_put(base + "/work-config/checked", _wrap(adapter, _work_config_checked))
    router.add_post(base + "/work-config/preview", _wrap(adapter, _work_config_preview))
    router.add_post(base + "/work-config/history", _wrap(adapter, _work_config_history))
    router.add_post(base + "/work-config/rollback", _wrap(adapter, _work_config_rollback))
    router.add_get(base + "/quota-policy", _wrap(adapter, _quota_policy_get))
    router.add_put(base + "/quota-policy", _wrap(adapter, _quota_policy_put))
    router.add_get(base + "/quota/runners", _wrap(adapter, _quota_runners))
    router.add_get(base + "/quota/holds", _wrap(adapter, _quota_owned))
    router.add_get(base + "/records", _wrap(adapter, _records))
    router.add_post(base + "/groups/plan", _wrap(adapter, _group_plan))
    router.add_post(base + "/groups/check", _wrap(adapter, _group_check))
    router.add_post(base + "/groups/acceptance", _wrap(adapter, _group_acceptance))
    router.add_post(base + "/plan/resolve", _wrap(adapter, _plan_resolve))
    router.add_post(base + "/plan/decide", _wrap(adapter, _plan_decide))
    router.add_get(base + "/plan/progress", _wrap(adapter, _plan_progress))
    router.add_post(base + "/plan", _wrap(adapter, _plan))
    router.add_post(base + "/inspect", _wrap(adapter, _inspect))
    router.add_post(base + "/vault-save", _wrap(adapter, _vault_save))
    router.add_post(base + "/vault-save/v3", _wrap(adapter, _vault_save_v3))
    router.add_post(base + "/journal", _wrap(adapter, _journal))
    router.add_post(base + "/notify", _wrap(adapter, _notify))
    router.add_post(base + "/notify/plan-v2", _wrap(adapter, _notify))
    router.add_post(base + "/studio-ask", _wrap(adapter, _studio_ask_start))
    router.add_get(base + "/studio-ask/{job_id:[0-9a-f]{32}}", _wrap(adapter, _studio_ask_get))
    router.add_post(base + "/studio-ask/{job_id:[0-9a-f]{32}}/cancel", _wrap(adapter, _studio_ask_cancel))
    router.add_post(base, _wrap(adapter, _create))
    router.add_post(base + "/start/inputs-v1", _wrap(adapter, _create_with_inputs))
    router.add_get(base + "/{team_id}", _wrap(adapter, _snapshot))
    router.add_get(base + "/{team_id}/events", _wrap(adapter, _events))
    router.add_get(base + "/{team_id}/tasks/{task_id}", _wrap(adapter, _task))
    router.add_post(base + "/{team_id}/tasks/{task_id}/messages", _wrap(adapter, _message))
    router.add_post(base + "/{team_id}/tasks/{task_id}/retry", _wrap(adapter, _retry))
    router.add_post(base + "/{team_id}/control", _wrap(adapter, _control))
    router.add_post(base + "/{team_id}/quota/decide", _wrap(adapter, _quota_decide))
    router.add_post(base + "/{team_id}/adjust", _wrap(adapter, _adjust))
    router.add_post(base + "/{team_id}/adjust/gaps", _wrap(adapter, _fill_gaps))
    router.add_post(base + "/{team_id}/change/{change_id:[0-9a-f]{8}}/{action:apply|discard}", _wrap(adapter, _change_post))
    router.add_post(base + "/{team_id}/tasks/{task_id}/diagnosis/{action:apply|again}", _wrap(adapter, _diagnosis_post))
    router.add_get(base + "/{team_id}/conclusion", _wrap(adapter, _conclusion_get))
    router.add_post(base + "/{team_id}/conclusion", _wrap(adapter, _conclusion_post))
    router.add_post(base + "/{team_id}/conclusion/illustrate", _wrap(adapter, _illustrate_post))
    router.add_get(base + "/{team_id}/files", _wrap(adapter, _files))
    router.add_get(base + "/{team_id}/changes", _wrap(adapter, _changes))
    router.add_get(base + "/{team_id}/changes/diff", _wrap(adapter, _changes_diff))
    router.add_post(base + "/{team_id}/changes/{action:merge|push|discard|deploy|rollback}", _wrap(adapter, _changes_post))
    router.add_post(base + "/{team_id}/changes/auto-deploy", _wrap(adapter, _changes_auto_deploy))
    router.add_get(base + "/{team_id}/files/{path:.+}", _wrap(adapter, _file))
    if not _installed["done"]:
        _installed["done"] = True
        from .bridge import start_bridge

        start_bridge()
    logger.info("halowebui-teams: routes installed under %s", base)
