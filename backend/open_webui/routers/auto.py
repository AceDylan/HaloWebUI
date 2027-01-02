"""Automatic workbench: one durable request, at most one dispatch attempt."""

import asyncio
import hashlib
import json
import logging
import time
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from open_webui.models.auto_routes import AutoRoutes
from open_webui.models.chats import Chats
from open_webui.models.files import Files
from open_webui.utils.vault_notes import with_goal_notes
from open_webui.utils.local_inspect import may_inspect
from open_webui.utils.auth import get_verified_user
from open_webui.utils.auto_routing import (
    LABELS,
    MODES,
    PATHS,
    classifier_candidates,
    correction_hints,
    heuristic_selection,
    normalize_selection,
    preferred_routing_model,
    selection_messages,
)

router = APIRouter()
log = logging.getLogger(__name__)
_jobs: dict[str, asyncio.Task] = {}

# Per-model short circuit-breaker for auto-routing's 辅助决策模型: if the configured decision model
# fails with consecutive transport/timeout/HTTP errors, bypass waiting 60s for a short window so new
# chats stay snappy while still probing again once the cooldown expires.
_DECISION_COOLDOWN_THRESHOLD = 2
_DECISION_COOLDOWN_SECONDS = 180
_DECISION_FAILURE_WINDOW = 120
_decision_health: dict[str, dict] = {}
# A 辅助决策模型 still silent after this long has the classifier asked alongside it; the first real answer wins.
_DECISION_HEDGE_SECONDS = 15
# Answers the routing can go without (missing → no): a decision that only left these out is still used.
DECISION_OPTIONAL = frozenset({"tools"})


def _is_transport_failure(trace: Optional[dict]) -> bool:
    if not trace or not trace.get("fallback"):
        return False
    reason = str(trace.get("reason") or "")
    # Low-confidence or schema mismatch means the model answered; only transport/timeout/unavailability
    # should trigger cooldown or exclude the model from classifier fallback.
    return any(tok in reason for tok in ("超时", "调用失败", "不可用"))


def _decision_cooldown_active(model_id: str) -> bool:
    state = _decision_health.get(model_id)
    if not state:
        return False
    now = time.monotonic()
    until = float(state.get("cooldown_until") or 0)
    if until > now:
        return True
    if until and until <= now:
        # Cooldown elapsed: allow a half-open probe; keep count at threshold-1 so one more failure re-opens.
        state["cooldown_until"] = 0.0
        state["failures"] = max(0, _DECISION_COOLDOWN_THRESHOLD - 1)
    return False


def _record_decision_outcome(model_id: str, trace: Optional[dict]) -> None:
    if not model_id or not trace:
        return
    if trace.get("used"):
        _decision_health.pop(model_id, None)
        return
    if not _is_transport_failure(trace):
        return
    now = time.monotonic()
    state = _decision_health.get(model_id) or {"failures": 0, "last_at": 0.0, "cooldown_until": 0.0}
    if now - float(state.get("last_at") or 0) > _DECISION_FAILURE_WINDOW:
        state["failures"] = 0
    state["failures"] = int(state["failures"]) + 1
    state["last_at"] = now
    if state["failures"] >= _DECISION_COOLDOWN_THRESHOLD:
        state["cooldown_until"] = now + _DECISION_COOLDOWN_SECONDS
    _decision_health[model_id] = state


def _reset_decision_health() -> None:
    _decision_health.clear()


class RouteBlocked(HTTPException):
    """The request needs real files checked and nothing available can: a blocker, not an answer."""

    def __init__(self, detail):
        super().__init__(409, detail)


class CreateForm(BaseModel):
    question: str = Field(min_length=1, max_length=8000)
    client_key: str = Field(min_length=1, max_length=128)
    files: list[str] = Field(default_factory=list, max_length=4)
    context: str = Field(default="", max_length=12000)
    research: bool = True
    local_inspect: Optional[bool] = None
    preference: Literal["standard", "economy"] = "standard"
    mode: Literal["auto", "hermes", "answer", "discuss", "team"] = "auto"
    auto_start: bool = False


def _own(id, user):
    row = AutoRoutes.get(id, user.id)
    if row is None:
        raise HTTPException(404, "这条分流记录不存在")
    return _settle(row, user)


def _settle(row, user):
    id = row["id"]
    # A crashed process must never silently repeat an uncertain dispatch.
    if row["status"] in ("routing", "dispatching") and row["updated_at"] < time.time() - 600:
        row = AutoRoutes.update(id, user.id, expect=(row["status"],), status="interrupted",
            data={**row["data"], "error": "分流已中断；如已创建任务，请打开原任务查看，勿重复提交"}) or row
    return row


def public(row, user, targets=None):
    data = row["data"]
    mode, target = row.get("mode"), row.get("target_id")
    result = {"id": row["id"], "question": data["input"]["question"], "status": row["status"],
        "mode": mode, "target_id": target, "reason": data.get("reason", ""),
        "error": data.get("error", ""), "created_at": row["created_at"],
        "href": PATHS[mode] + target if mode in PATHS and target else None,
        "auto_start": bool(data.get("auto_start")), "target_status": None,
        "title": data["input"]["question"][:80], "routing_model": data.get("routing_model"),
        "origin_chat_id": (data.get("origin") or {}).get("chatId"), "decision": data.get("decision"),
        "read_only": bool(data.get("read_only")), "local_inspect": bool(data.get("local_inspect")),
        "degraded": data.get("degraded"), "blocked": bool(data.get("blocked")),
        "corrected": data.get("corrected")}
    if targets is not None:
        info = targets.get((mode, target)) if target else None
        if target:
            result.update(info or {"target_status": "deleted"})
        return result
    if target and mode == "team":
        from open_webui.models.agent_teams import AgentTeams
        team = AgentTeams.get(target, user.id)
        result["target_status"] = team.status if team else "deleted"
        if team:
            result["title"] = team.title or result["title"]
        if team and team.phase:
            result["target_status"] = team.phase
    elif target and mode in ("answer", "discuss"):
        chat = Chats.get_chat_by_id_and_user_id(target, user.id)
        key = "answer_desk" if mode == "answer" else "discussion_room"
        if chat:
            result["title"] = chat.title if chat.title != "New Chat" else result["title"]
        result["target_status"] = (chat.meta or {}).get(key, {}).get("status") if chat else "deleted"
    elif target and mode == "hermes":
        chat = Chats.get_chat_by_id_and_user_id(target, user.id)
        if chat:
            result["title"] = chat.title if chat.title != "New Chat" else result["title"]
        result["target_status"] = _hermes_status(chat, data.get("target_message")) if chat else "deleted"
    return result


def _hermes_status(chat, message_id):
    """Where Hermes' reply stands: 正在作答 until it is done, then 已完成 (or 已停止 / 任务出错)."""
    content = getattr(chat, "chat", None) or {}
    message = (((content.get("history") or {}).get("messages") or {}).get(message_id or "")) or {}
    if not message:
        return None
    if message.get("error"):
        return "error"
    if message.get("stopped") or message.get("stoppedByUser"):
        return "stopped"
    return "done" if message.get("done") else "answering"


# What the chat's reply said before a mode was chosen (older replies keep it until their card opens).
_PENDING_REPLY = "已交给自动分流工作台：正在选择处理方式，结果会发回这个对话。"


def _chosen_reply(mode, reason, *, read_only=False, degraded=None, local_inspect=False):
    """The chat reply once a mode is chosen: who handles it and why (what Hermes reads next turn).
    A stand-in for an unavailable mode says so, rather than reading as the right choice."""
    reason = str(reason or "").strip().rstrip("。.")
    suffix = "（只读）" if read_only else ("（含本机只读取证）" if local_inspect else "")
    label = LABELS.get(mode, mode) + suffix
    head = f"🔀 自动分流临时改用{label}" if degraded else f"🔀 自动分流交给了{label}"
    return head + (f"：{reason}" if reason else "") + "。进度在下面的卡片里，结果会发回这个对话。"


def _settle_reply(origin, mode, reason, *, only_if=None, read_only=False, degraded=None, local_inspect=False):
    if not (origin or {}).get("chatId") or not origin.get("messageId") or mode not in LABELS:
        return
    if only_if is not None:
        chat = Chats.get_chat_by_id(origin["chatId"])
        message = (((chat.chat or {}).get("history") or {}).get("messages") or {}).get(origin["messageId"]) if chat else None
        if not message or message.get("content") != only_if:
            return
    Chats.upsert_message_to_chat_by_id_and_message_id(origin["chatId"], origin["messageId"],
        {"content": _chosen_reply(mode, reason, read_only=read_only, degraded=degraded, local_inspect=local_inspect)},
        set_current=False)


def _files(ids, user):
    items = []
    for id in dict.fromkeys(ids):
        file = Files.get_file_by_id(id)
        if file is None or file.user_id != user.id:
            raise HTTPException(404, "有附件不存在或不属于你")
        items.append({"name": file.filename[:200], "type": (file.meta or {}).get("content_type", "")})
    return items


async def select(request, user, form, file_info, *, remote=False):
    from open_webui.routers import answers
    from open_webui.utils import assistant_library as lib
    from open_webui.utils.agent_teams import ENABLE_AGENT_TEAMS, TeamsError, hermes_target
    from open_webui.utils.chat import generate_chat_completion
    from open_webui.utils.answer_desk import iterate_completion, parse_json_object

    models, ambiguous = await answers._models(request, user)
    _, bases = lib.library(models, user)
    preferred = preferred_routing_model(bases, models)
    planner = answers._resolve_planner(preferred, models, ambiguous, user)
    from open_webui.utils.task import get_task_model_id
    task_model = get_task_model_id(planner["model"], "",
        getattr(request.app.state.config, "TASK_MODEL_EXTERNAL", ""), models, ambiguous)
    teams_available = bool(ENABLE_AGENT_TEAMS)
    discussion_available = len(bases) >= 2
    # Hermes takes it in a chat it answers (its own, or one made for it). Not from Telegram / QQ:
    # there a plain message already is Hermes, /auto asks for one of the workbenches.
    from open_webui.utils.hermes_agent import is_hermes_agent_model
    has_hermes_model = any(is_hermes_agent_model(m) for m in models.values() if isinstance(m, dict))
    hermes_available = not remote and has_hermes_model
    local_inspect_available = (
        may_inspect(user)
        and has_hermes_model
        and form.local_inspect is not False
    )
    corrections = []
    if form.mode == "auto":
        try:
            corrections = correction_hints(
                await asyncio.to_thread(AutoRoutes.corrected, user.id, 12),
                [m for m, there in (("hermes", hermes_available), ("answer", True),
                                    ("discuss", discussion_available), ("team", teams_available)) if there])
        except Exception:  # it only chooses a little worse without them
            log.debug("auto: could not read the corrections", exc_info=True)
    trace = None
    failed_models = set()
    used_classifier_model = None
    raw = None
    classified = False  # the classifier was already asked (it is never asked twice)

    async def run_classifier(exclude):
        """``(raw, model)`` from the first classifier candidate that answers; ``(None, None)`` when none does."""
        candidates = classifier_candidates(
            bases, models,
            preferred=preferred,
            task_model=task_model,
            planner_model=planner["model"],
            exclude=exclude,
            limit=2,
        )
        messages = selection_messages(
            form.question, form.context, file_info,
            teams_available=teams_available, hermes_available=hermes_available,
            local_inspect_available=local_inspect_available, corrections=corrections,
        )
        for idx, candidate in enumerate(candidates):
            async def classify(model_id=candidate):
                payload = {"model": model_id, "stream": True, "messages": messages,
                           "metadata": {"task": "auto_routing"}, "max_tokens": 400}
                text = ""
                async for kind, part in iterate_completion(await generate_chat_completion(request, payload, user)):
                    if kind == "content":
                        text += part
                        if len(text) > 6000:
                            raise ValueError("route response too long")
                parsed = parse_json_object(text)
                if not isinstance(parsed, dict) or parsed.get("mode") not in MODES:
                    raise ValueError("invalid route")
                return parsed
            try:
                return await asyncio.wait_for(classify(), timeout=20 if idx == 0 else 15), candidate
            except Exception:
                log.info("automatic selection candidate %s unavailable; trying next fallback", candidate)
        return None, None

    if form.mode != "auto":
        # choosing 协作 is permission to use tools; 「只分析」 in the question still keeps it read-only
        raw = {"mode": form.mode, "reason": "你指定了处理方式", "execution_requested": form.mode == "team",
               "needs_tools": form.mode == "team" or (form.local_inspect is True and form.mode in ("answer", "discuss"))}
    else:
        # 辅助决策模型 first (when the user set one); its failure leaves the classifier below
        from open_webui.utils import decision_model as dm
        from open_webui.utils.auto_routing import decision_request, selection_from_answers

        configured_decision = dm.current(user)
        decision_name = str((models.get(configured_decision) or {}).get("name") or configured_decision)
        if configured_decision and _decision_cooldown_active(configured_decision):
            failed_models.add(configured_decision)
            trace = dm.trace_of(
                "auto", configured_decision, decision_name, "",
                fallback=True, reason="辅助决策模型近期连续超时或不可用，暂时跳过并由分类模型判断",
            )
            log.info("[DECISION] module=auto model=%s fallback=1 reason=cooldown", decision_name)
        else:
            async def assisted(decider):
                state, questions = decision_request(form.question, form.context, file_info,
                    teams_available=teams_available, discussion_available=discussion_available,
                    hermes_available=hermes_available, local_inspect_available=local_inspect_available,
                    corrections=corrections)
                answers_map, reason = await decider.judge(state, questions, optional=DECISION_OPTIONAL)
                picked = selection_from_answers(answers_map, reason, decider.name)
                return picked, {"mode": picked["mode"], "execution_requested": picked["execution_requested"],
                                "confidence": answers_map["mode"].get("confidence")}

            decision_job = asyncio.create_task(
                dm.decide(request, user, "auto", assisted, models_map=models, ambiguous=ambiguous))
            classifier_job = None
            try:
                done, _ = await asyncio.wait({decision_job}, timeout=_DECISION_HEDGE_SECONDS)
                if not done and configured_decision:
                    # Still thinking: ask the classifier too and take the first real answer, so a slow
                    # 辅助决策模型 costs this many seconds instead of its whole timeout.
                    classifier_job = asyncio.create_task(run_classifier(failed_models | {configured_decision}))
                    classified = True
                    done, _ = await asyncio.wait({decision_job, classifier_job}, return_when=asyncio.FIRST_COMPLETED)
                    if decision_job not in done and classifier_job.result()[0] is not None:
                        decision_job.cancel()
                        raw, used_classifier_model = classifier_job.result()
                        trace = dm.trace_of(
                            "auto", configured_decision, decision_name, "", fallback=True,
                            reason=f"辅助决策 {_DECISION_HEDGE_SECONDS} 秒内没给出结果，先用分类模型的判断",
                        )
                        log.info("[DECISION] module=auto model=%s fallback=1 reason=hedged", decision_name)
                if trace is None:
                    raw, trace = await decision_job
                    if configured_decision and trace:
                        _record_decision_outcome(configured_decision, trace)
                        if _is_transport_failure(trace):
                            failed_models.add(configured_decision)
                    if raw is None and classifier_job is not None:
                        raw, used_classifier_model = await classifier_job
            finally:
                for job in (decision_job, classifier_job):
                    if job is not None and not job.done():
                        job.cancel()

    if form.mode == "auto" and raw is None:
        if not classified:
            raw, used_classifier_model = await run_classifier(failed_models)
        if raw is None:
            log.info("automatic selection unavailable; using heuristic fallback")
            raw = heuristic_selection(
                form.question, form.context, file_info,
                teams_available=teams_available,
                discussion_available=discussion_available,
                hermes_available=hermes_available,
                local_inspect_available=local_inspect_available,
            )
    # Only probe Hermes availability when the selection could actually land on 协作台 or local_inspect.
    needs_hermes_probe = isinstance(raw, dict) and (
        (teams_available and (
            raw.get("mode") == "team"
            or (raw.get("mode") in ("answer", "discuss") and raw.get("needs_tools") is True and not hermes_available)
            or (raw.get("mode") == "hermes" and not hermes_available
                and (raw.get("needs_tools") is True or raw.get("execution_requested") is True))
        ))
        or (local_inspect_available and raw.get("mode") in ("answer", "discuss")
            and (raw.get("needs_tools") is True or form.local_inspect is True))
    )
    if needs_hermes_probe:
        try:
            await hermes_target(request, user)
        except TeamsError:
            teams_available = False
            local_inspect_available = False
    try:
        decision = normalize_selection(raw, question=form.question, context=form.context,
            teams_available=teams_available, discussion_available=discussion_available,
            hermes_available=hermes_available, local_inspect_available=local_inspect_available)
        if raw.get("degraded") == "auto":
            decision["degraded"] = "auto"
    except ValueError:
        fallback_raw = heuristic_selection(
            form.question, form.context, file_info,
            teams_available=teams_available,
            discussion_available=discussion_available,
            hermes_available=hermes_available,
            local_inspect_available=local_inspect_available,
        )
        decision = normalize_selection(fallback_raw, question=form.question, context=form.context,
            teams_available=teams_available, discussion_available=discussion_available,
            hermes_available=hermes_available, local_inspect_available=local_inspect_available)
        decision["degraded"] = "auto"
    if form.local_inspect is True and local_inspect_available and decision.get("mode") in ("answer", "discuss"):
        decision["local_inspect"] = True
    elif form.local_inspect is False:
        decision.pop("local_inspect", None)
    if decision.get("blocked"):
        raise RouteBlocked(decision["reason"])
    # An explicit manual choice should explain an unavailable capability rather than change mode.
    if form.mode != "auto" and decision["mode"] != form.mode:
        raise HTTPException(400, decision["reason"] + ("；你的账号没有可用的 Hermes，可改选精答" if form.mode == "hermes"
                                                       else "；可改选精答"))
    decision["routing_model"] = used_classifier_model if (form.mode == "auto" and decision.get("degraded") != "auto") else None
    if trace:
        if trace["used"]:
            decision["routing_model"] = trace["model"]
            trace["result"] = {**trace.get("result", {}), "final_mode": decision["mode"]}
        decision["decision"] = trace
    return decision, models, ambiguous, bases, planner


async def dispatch(request, user, row, form, decision, models, ambiguous, bases, planner):
    from open_webui.routers import answers, discussions, teams
    from open_webui.utils import discussion_room as room
    from open_webui.utils.agent_teams import AssistantAccess, GOAL_MAX_CHARS, default_title, hermes_target, input_files

    mode = decision["mode"]
    origin = row["data"].get("origin")
    context = {"text": form.context} if form.context else None
    read_only = bool(decision.get("read_only"))
    data = {**row["data"], **decision,
            "auto_start": bool(form.auto_start and (decision["execution_requested"] or read_only))}
    claimed = AutoRoutes.update(row["id"], user.id, expect=("routing",), status="dispatching", mode=mode, data=data)
    if not claimed:  # cancelled while the model was selecting
        return

    def bind(target_id):
        AutoRoutes.update(row["id"], user.id, target_id=target_id)

    if mode == "hermes":
        from open_webui.utils import hermes_route
        if origin:
            bind(origin["chatId"])
            data["target_message"] = origin["messageId"]
            AutoRoutes.update(row["id"], user.id, data=data)
            # From the chat's own message (utils/auto_dispatch.py) its reply simply goes on as Hermes'
            # answer; a retry from the card has nobody waiting, so Hermes is started on that reply here.
            if not row["data"].get("chat_turn"):
                await hermes_route.answer_in_chat(request, user, origin["chatId"], origin["messageId"], row["id"])
        else:
            chat_id, message_id = await hermes_route.open_chat(request, user, form, row["id"], on_created=bind)
            AutoRoutes.update(row["id"], user.id, data={**data, "target_message": message_id})
    elif mode == "team":
        teams._enabled()
        target = await hermes_target(request, user)
        inputs = input_files(form.files, user)
        if len(inputs) < len(set(form.files)):
            raise HTTPException(400, "协作台无法读取部分附件，请重新上传或改用精答")
        goal = form.question
        if form.context:
            goal += "\n\n对话背景（供参考，遵守用户当前要求）：\n" + form.context
        if read_only:  # "用户约束：只读任务" is also what the Hermes plugin looks for (workflow.py READONLY_MARK)
            goal += ("\n\n用户约束：只读任务。只查看和分析（读文件、查 git 记录、核对配置），不要创建、修改或删除"
                     "任何文件，不要提交、推送、部署，也不要运行会改变状态的命令；需要改动时写进结论里的建议。")
        if not form.research:
            goal += "\n\n用户约束：不要联网检索，只使用提供的资料和工作区。"
        if len(goal) > GOAL_MAX_CHARS:
            raise HTTPException(400, "协作目标与背景合计过长，请精简到 8000 字以内后重试")
        goal = with_goal_notes(goal, user, form.question, GOAL_MAX_CHARS)
        if origin:
            # A chat dispatch already owns its reply; attach() would insert a second card.
            from open_webui.models.agent_teams import AgentTeams
            from open_webui.utils.agent_teams import start_planning
            team = AgentTeams.insert(user.id, goal, origin["chatId"], default_title(form.question),
                meta={"auto_start": data["auto_start"], "from_chat": True, "inputs": inputs})
            bind(team.id)
            start_planning(team, target, access=AssistantAccess(request, user))
        else:
            await teams._start(request, user, goal, target, title=default_title(form.question), inputs=inputs,
                auto_start=data["auto_start"], origin=row["data"].get("remote"),
                access=AssistantAccess(request, user), on_created=bind)
    else:
        loaded = await asyncio.to_thread(discussions._load_files, form.files, user)
        notes = await asyncio.to_thread(discussions.notes_for, user, form.question)
        web = form.research and bool(getattr(request.app.state.config, "ENABLE_WEB_SEARCH", True))
        use_local_inspect = bool(decision.get("local_inspect")) and may_inspect(user)
        if mode == "answer":
            answers._check_capacity(user)
            answers._open(request, user, question=form.question, notes=notes, planner=planner, web_allowed=web,
                local_inspect=use_local_inspect, context=context, origin=origin, files=loaded, on_created=bind)
        else:
            discussions._check_capacity(user)
            chosen = discussions._diverse(bases, 2 if form.preference == "economy" else 3)
            setup = room.normalize_setup({"mode": "compare", "rounds": 1,
                "seats": [{"model": b["id"]} for b in chosen], "moderator": planner["model"],
                "research": web, "localInspect": use_local_inspect, "autoMatch": True}, models, ambiguous, user)
            opened = discussions._open(request, user, question=form.question, notes=notes, setup=setup, files=loaded,
                context=context, origin=origin, on_created=bind)
            if row["data"].get("remote"):
                discussions.told_where_asked(opened)
        if origin:
            from open_webui.utils.mode_dispatch import mark_chat
            mark_chat(origin["chatId"], mode)
    AutoRoutes.update(row["id"], user.id, status="dispatched")
    if origin:
        Chats.set_chat_meta_value_by_id(origin["chatId"], "auto_route", {"id": row["id"], "mode": mode})
        try:  # Hermes' reply is its own answer, not a note about where it went
            if mode != "hermes":
                _settle_reply(origin, mode, decision.get("reason"), read_only=read_only,
                              degraded=decision.get("degraded"),
                              local_inspect=bool(decision.get("local_inspect")))
        except Exception:  # the card shows the choice either way
            log.debug("auto: could not update the chat reply", exc_info=True)
        from open_webui.utils.team_chats import emit_chat_event
        await emit_chat_event(user.id, origin["chatId"], "chat:title", Chats.get_chat_title_by_id(origin["chatId"]))


async def _run(request, user, row, form, file_info):
    try:
        # up to 60s for the 辅助决策模型 (the classifiers, 20s + 15s, join it after 15s), then heuristic
        selection = await asyncio.wait_for(select(request, user, form, file_info,
                                                  remote=bool(row["data"].get("remote"))), timeout=110)
        await asyncio.wait_for(dispatch(request, user, row, form, *selection), timeout=180)
    except Exception as exc:
        # Never persist provider messages, credentials, or raw model output in a receipt.
        message = exc.detail if isinstance(exc, HTTPException) else "未能完成派发，请查看原任务或调整后重试"
        current = AutoRoutes.get(row["id"], user.id)
        if current and current["status"] != "cancelled":
            AutoRoutes.update(row["id"], user.id, status="error", data={**current["data"], "error": str(message)[:300],
                "blocked": isinstance(exc, RouteBlocked)})
            origin = current["data"].get("origin") or {}
            if isinstance(exc, RouteBlocked) and origin.get("chatId") and origin.get("messageId"):
                # what Hermes reads next turn: nothing was checked, not an answer from memory
                try:
                    Chats.upsert_message_to_chat_by_id_and_message_id(origin["chatId"], origin["messageId"],
                        {"content": f"⛔ 自动分流没有派发：{exc.detail}。"}, set_current=False)
                except Exception:
                    log.debug("auto: could not update the chat reply", exc_info=True)
        log.info("auto dispatch failed (%s)", type(exc).__name__)


async def start(request, user, form, origin=None, remote=None, chat_turn=False):
    """``origin``: the HaloWebUI chat the question was asked in. ``remote``: the Telegram / QQ chat
    it came from (``/auto`` there) — a team it goes to carries it, so the plan is sent back there
    to approve. ``chat_turn``: the chat's reply waits for the choice (utils/auto_dispatch.py) and
    goes on as Hermes' answer when Hermes is chosen."""
    form = form.model_copy(update={"question": form.question.strip()})
    if not form.question:
        raise HTTPException(400, "请写下问题或任务")
    if origin and not Chats.get_chat_by_id_and_user_id(origin["chatId"], user.id):
        raise HTTPException(404, "来源对话不存在")
    payload = form.model_dump(exclude={"client_key"})
    fingerprint = hashlib.sha256(json.dumps({"input": payload, "origin": origin}, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    # Existing keys remain usable even when capacity is full.
    existing = AutoRoutes.by_key(user.id, form.client_key)
    if existing:
        if existing["fingerprint"] != fingerprint:
            raise HTTPException(409, "这次提交的内容已改变，请重新开始")
        return public(_own(existing["id"], user), user)
    file_info = _files(form.files, user)
    if AutoRoutes.count_active(user.id) >= 3:
        raise HTTPException(429, "已有 3 个问题正在分流，请稍后再试")
    data = {"input": payload, "origin": origin, **({"remote": remote} if remote else {}),
            **({"chat_turn": True} if chat_turn and origin else {})}
    row, created = AutoRoutes.create(user.id, form.client_key, fingerprint, data)
    if row["fingerprint"] != fingerprint:
        raise HTTPException(409, "这次提交的内容已改变，请重新开始")
    if created:
        task = asyncio.create_task(_run(request, user, row, form, file_info))
        _jobs[row["id"]] = task
        task.add_done_callback(lambda _: _jobs.pop(row["id"], None))
    return public(_own(row["id"], user), user)


async def routed(id, user, timeout=300):
    """The request once its mode is chosen and dispatched (or it failed): waits for this process'
    job, never cancelling it when the waiter itself is stopped."""
    job = _jobs.get(id)
    if job is not None:
        await asyncio.wait({job}, timeout=timeout)
    return _own(id, user)


@router.post("/")
async def create(request: Request, form: CreateForm, user=Depends(get_verified_user)):
    return await start(request, user, form)


def _target_summaries(rows, user):
    # Read only list metadata, never whole chat transcripts, in two bounded queries.
    from open_webui.internal.db import get_db
    from open_webui.models.chats import Chat
    from open_webui.models.agent_teams import AgentTeam
    ids = [r["target_id"] for r in rows if r.get("target_id")]
    result = {}
    if not ids:
        return result
    with get_db() as db:
        for id, title, meta in db.query(Chat.id, Chat.title, Chat.meta).filter(Chat.user_id == user.id, Chat.id.in_(ids)):
            for mode, key in (("answer", "answer_desk"), ("discuss", "discussion_room"), ("hermes", None)):
                # a Hermes reply's state is in the transcript, not read for a list: 已派发
                info = {"target_status": (meta or {}).get(key, {}).get("status") if key else None}
                if title and title != "New Chat":
                    info["title"] = title
                result[(mode, id)] = info
        for id, title, status, phase in db.query(AgentTeam.id, AgentTeam.title, AgentTeam.status, AgentTeam.phase).filter(
                AgentTeam.user_id == user.id, AgentTeam.id.in_(ids)):
            result[("team", id)] = {"title": title, "target_status": phase or status}
    return result


@router.get("/")
async def history(offset: int = Query(0, ge=0), limit: int = Query(30, ge=1, le=50),
                  before: Optional[str] = None, q: str = Query("", max_length=200),
                  mode: Optional[Literal["hermes", "answer", "discuss", "team"]] = None,
                  user=Depends(get_verified_user)):
    cursor = None
    if before:
        try:
            stamp, id = before.split(":", 1)
            cursor = (int(stamp), id)
            if not id:
                raise ValueError()
        except ValueError:
            raise HTTPException(400, "历史游标无效，请刷新后重试")
    rows = AutoRoutes.page(user.id, offset, limit + 1, before=cursor, query=q, mode=mode)
    page = [_settle(row, user) for row in rows[:limit]]
    targets = _target_summaries(page, user)
    items = [public(row, user, targets) for row in page]
    for item in items:
        item["question"] = item["question"][:300]
    return {"items": items, "more": len(rows) > limit,
            "next": f"{page[-1]['created_at']}:{page[-1]['id']}" if len(rows) > limit and page else None}


@router.get("/corrections")
async def corrections(user=Depends(get_verified_user)):
    """What the choice has learned from this user: each request that was moved, newest first."""
    rows = await asyncio.to_thread(AutoRoutes.corrected, user.id)
    return {"items": [{"id": row["id"], "question": row["data"]["input"]["question"][:200], "mode": row["mode"],
                       "right": row["data"]["corrected"]["mode"], "at": row["data"]["corrected"].get("at") or row["created_at"]}
                      for row in rows]}


@router.get("/target/{mode}/{target_id}")
async def target_route(mode: Literal["answer", "discuss", "team"], target_id: str, user=Depends(get_verified_user)):
    row = AutoRoutes.for_target(user.id, mode, target_id)
    return public(_own(row["id"], user), user) if row else None


@router.get("/{id}")
async def detail(id: str, user=Depends(get_verified_user), request: Request = None):
    row = _own(id, user)
    # Repair older chat dispatches on opening their card; never scan all chat histories.
    origin = row["data"].get("origin") or {}
    if row["status"] == "dispatched" and origin.get("chatId"):
        try:  # an older reply still saying "正在选择处理方式"
            _settle_reply(origin, row.get("mode"), row["data"].get("reason"), only_if=_PENDING_REPLY,
                          read_only=bool(row["data"].get("read_only")), degraded=row["data"].get("degraded"))
        except Exception:
            log.debug("auto: could not settle an older reply", exc_info=True)
    if request and origin.get("chatId"):
        chat = Chats.get_chat_by_id_and_user_id(origin["chatId"], user.id)
        if chat and not (chat.meta or {}).get("auto_route"):
            Chats.set_chat_meta_value_by_id(chat.id, "auto_route", {"id": row["id"], "mode": row.get("mode")})
            from open_webui.utils.mode_chats import schedule_chat_metadata
            history = (chat.chat or {}).get("history") or {}
            messages = list((history.get("messages") or {}).values())
            count = sum(1 for m in messages if m.get("role") == "user" and not m.get("hermes_notice"))
            schedule_chat_metadata(request, user, chat.id, model_id=((chat.chat or {}).get("models") or ["hermes-agent"])[0],
                messages=[{"role": "user", "content": row["data"]["input"]["question"]}],
                message_id=origin.get("messageId"), user_message_count=max(1, count))
    return public(row, user)


class RetryForm(BaseModel):
    mode: Literal["auto", "hermes", "answer", "discuss", "team"] = "auto"


RETRYABLE = ("error", "interrupted", "cancelled")


@router.post("/{id}/retry")
async def retry(request: Request, id: str, form: RetryForm, user=Depends(get_verified_user)):
    """Route a failed, interrupted or cancelled request again (optionally in a chosen mode), from
    the card where it failed: same input and chat of origin, a new receipt. Two presses of the
    same retry share one receipt (the key is derived from this one)."""
    row = _own(id, user)
    if row["status"] not in RETRYABLE:
        raise HTTPException(409, "这次分流没有失败，不需要重试")
    data = row["data"]
    previous = AutoRoutes.get(data["retried_as"], user.id) if data.get("retried_as") else None
    if previous and previous["status"] not in RETRYABLE:
        return public(_own(previous["id"], user), user)  # retried already: that one is under way
    attempt = int(data.get("retries") or 0) + 1
    inputs = {**data["input"], "mode": form.mode, "client_key": f"retry:{id}:{attempt}"}
    created = await start(request, user, CreateForm(**inputs), origin=data.get("origin"))
    AutoRoutes.update(id, user.id, data={**data, "retries": attempt, "retried_as": created["id"]})
    origin = data.get("origin") or {}
    if origin.get("chatId") and origin.get("messageId"):
        # the chat's card follows the new receipt (also after a reload)
        Chats.upsert_message_to_chat_by_id_and_message_id(origin["chatId"], origin["messageId"],
            {"auto_route": {"id": created["id"]}}, set_current=False)
    return created


class CorrectForm(BaseModel):
    mode: Literal["hermes", "answer", "discuss", "team"]


@router.post("/{id}/correct")
async def correct(request: Request, id: str, form: CorrectForm, user=Depends(get_verified_user)):
    """It went to the wrong one: remembered for the next choices, and given to the right one at once.

    That is a request of its own, not one in the chat it came from: what was answered there stays as
    it is, and so does a task already under way. Pressing twice gives the same one back."""
    row = _own(id, user)
    if row["status"] != "dispatched":
        raise HTTPException(409, "还没派出去，等它派完再换")
    if row["mode"] == form.mode:
        raise HTTPException(400, "这次本来就是交给它的")
    inputs = {**row["data"]["input"], "mode": form.mode, "client_key": f"correct:{id}:{form.mode}", "auto_start": False}
    created = await start(request, user, CreateForm(**inputs))
    AutoRoutes.set_corrected(id, user.id, {"mode": form.mode, "at": int(time.time()), "as": created["id"]})
    return created


@router.delete("/{id}/correct")
async def forget_correction(id: str, user=Depends(get_verified_user)):
    """Forgotten: the next choices no longer see it. What was given to the other one goes on."""
    _own(id, user)
    AutoRoutes.set_corrected(id, user.id, None)
    return {"ok": True}


@router.post("/{id}/cancel")
async def cancel(id: str, user=Depends(get_verified_user)):
    _own(id, user)
    row = AutoRoutes.update(id, user.id, expect=("routing",), status="cancelled")
    if row is None:
        raise HTTPException(409, "已经开始派发，请打开目标工作台停止任务")
    return public(row, user)
