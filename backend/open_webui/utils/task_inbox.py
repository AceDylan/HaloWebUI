"""Unified Task Inbox across HaloWebUI workbenches and Hermes channels.

Aggregates what is waiting for the user (``attention``), currently running
(``running``), and recently ended (``ended``, last N days) across:
- Hermes live runs & approvals
- Background runners (reclaude / cchclaude / anyclaude / officlaude / codex / agy / offiagy)
- 协作台 (Agent Teams), 精答 (Answer Desk), 讨论台 (Discussion Room), 视频工作台, 自动分流, 生图
- Unread finished Hermes chats
- Recent cross-channel Hermes sessions (Telegram / QQ) and (for admins) cross-channel
  runner runs so a task started yesterday on Telegram is immediately discoverable on web.

Called on demand when opening the Task Inbox (NOT on the 10 s sidebar poll),
and every sub-collector is isolated so a slow or unavailable upstream never
blocks local results.
"""

import asyncio
import logging
import re
import time
from datetime import datetime
from typing import Any, Optional

log = logging.getLogger(__name__)

DEFAULT_DAYS = 7
MAX_DAYS = 30
UPSTREAM_TIMEOUT_SECONDS = 4.0
MAX_ENDED_ITEMS = 40
MAX_ENDED_PAGES = 250
STALE_RUNNER_SECONDS = 6 * 3600
DISMISSED_INFO_KEY = "task_inbox_dismissed"
DISMISSED_MAX_ITEMS = 200
DISMISSED_TTL_SECONDS = (MAX_DAYS + 1) * 86400
PLACEHOLDER_TITLES = {"New Chat", "新对话", "新聊天", "新精答", "新讨论"}
_GENERIC_CONTINUATION_TITLES = {
    "继续",
    "继续吧",
    "继续做",
    "继续执行",
    "好的",
    "好",
    "确认",
    "同意",
    "是",
    "ok",
    "yes",
    "continue",
    "go",
    "go on",
}
_CHAT_KEYED_PREFIXES = {"hermes", "chat", "video", "answer", "discuss", "image"}

_RUNNER_PLATFORM_TO_SOURCE = {
    "telegram": "telegram",
    "qqbot": "qqbot",
    "qq": "qqbot",
    "cli": "cli",
    "api_server": "web",
    "web": "web",
    "": "web",
}


def _epoch(value: Any, fallback: float = 0.0) -> float:
    if value is None or value == "":
        return fallback
    if isinstance(value, (int, float)):
        v = float(value)
        return v / 1000.0 if v > 1e12 else v
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return fallback
        try:
            v = float(s)
            return v / 1000.0 if v > 1e12 else v
        except ValueError:
            pass
        try:
            return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return fallback
    return fallback


def _clip(text: Any, limit: int = 120) -> str:
    cleaned = " ".join(str(text or "").split())
    if not cleaned:
        return ""
    return cleaned[:limit] + ("…" if len(cleaned) > limit else "")


def _normalize_source(raw: Any) -> str:
    key = str(raw or "").strip().lower()
    return _RUNNER_PLATFORM_TO_SOURCE.get(key, "web")


def _remote_source(origin: Any) -> str:
    """The Telegram / QQ chat a 协作 or 自动分流 was started from (``{"platform": ...}``), else web."""
    return _normalize_source(origin.get("platform") if isinstance(origin, dict) else None)


# Runners that stop moving this long read as stuck (Hermes' QUIET_SECONDS, the web banner's rule).
RUNNER_QUIET_SECONDS = 7 * 60
_IMPORTABLE_SOURCES = {"telegram", "qqbot"}


def _runner_session_id(run: dict, source: str) -> Optional[str]:
    """The Telegram / QQ conversation that launched a runner run (Hermes' origin_session_id):
    opening the item imports it as /c/<id>. None for web / CLI / cron launches."""
    from open_webui.utils.hermes_sessions import SESSION_ID_RE

    sid = str(run.get("origin_session_id") or "").strip()
    if source not in _IMPORTABLE_SOURCES or not SESSION_ID_RE.match(sid) or sid.startswith("cron_"):
        return None
    return sid


def _span(seconds: float) -> str:
    minutes = int(max(0.0, seconds) // 60)
    if minutes < 1:
        return "不到 1 分钟"
    if minutes < 60:
        return f"{minutes} 分钟"
    hours, minutes = divmod(minutes, 60)
    return f"{hours} 小时 {minutes} 分" if minutes else f"{hours} 小时"


_RUNNER_MODEL_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_./+()\[\] -]{0,127}")
_RUNNER_EFFORT_VALUES = {"none", "minimal", "low", "medium", "high", "xhigh", "max", "auto"}


def _runner_model_fields(progress: dict) -> dict[str, Optional[str]]:
    raw_model = str(progress.get("model") or "").strip()
    model = raw_model if _RUNNER_MODEL_RE.fullmatch(raw_model) else None
    raw_effort = str(progress.get("reasoning_effort") or "").strip().lower()
    effort = raw_effort if raw_effort in _RUNNER_EFFORT_VALUES else None
    raw_source = str(progress.get("model_source") or "").strip().lower()
    source = raw_source if raw_source in ("runtime", "config") and (model or effort) else None
    return {"model": model, "reasoning_effort": effort, "model_source": source}


def _live_runner(progress: dict, agent: str, project: str, started: float, now: float) -> dict:
    """status_label / summary / activity of a runner run Hermes reports as still going
    (run_stats' ``progress``: running, or parked / queued until the quota resets)."""
    state = str(progress.get("state") or "running")
    until = str(progress.get("until") or "").strip()
    if state == "waiting_quota":
        return {
            "status_label": f"{agent} 额度用完，等待续跑",
            "summary": " · ".join(p for p in (project, f"约 {until} 自动接着跑" if until else "额度恢复后自动接着跑") if p),
            "activity": "",
        }
    if state == "queued":
        return {
            "status_label": f"{agent} 排队等额度",
            "summary": " · ".join(p for p in (project, f"{until} 额度重置后开始" if until else "额度重置后开始") if p),
            "activity": "",
        }
    # Most telling first: on a phone the line is cut at the end, so the project goes last.
    parts = [f"已运行 {_span(now - started)}" if started else ""]
    step = progress.get("step")
    if isinstance(step, (int, float)) and step > 0:
        parts.append(f"第 {int(step)} 步")
    quiet = progress.get("quiet_s")
    if isinstance(quiet, (int, float)) and quiet >= RUNNER_QUIET_SECONDS:
        parts.append(f"⚠️ {_span(quiet)}没有新进度")
    parts.append(project)
    return {
        "status_label": f"{agent}运行中",
        "summary": " · ".join(p for p in parts if p),
        "activity": _clip(progress.get("activity"), 160),
        **_runner_model_fields(progress),
    }


def _seed_runner_progress(session_id: str, run_id: str, agent: str, started: float, progress: dict, live: dict) -> None:
    """Show a Telegram / QQ run Hermes reports as going on its conversation's progress bar
    (record_runner_progress ignores a conversation not imported here) — at once, instead of
    at its reporter's next post, and also for runs started before they had one."""
    from open_webui.utils.hermes_runner_progress import record_runner_progress

    step = progress.get("step")
    try:
        record_runner_progress(
            chat_id=session_id,
            run_id=run_id,
            agent=agent,
            status="running",
            started_at=started or None,
            step=int(step) if isinstance(step, (int, float)) and step > 0 else None,
            last_activity=live.get("activity") or live.get("summary") or "",
            model=live.get("model"),
            reasoning_effort=live.get("reasoning_effort"),
            model_source=live.get("model_source"),
        )
    except Exception:
        log.debug("task_inbox: seeding runner progress failed", exc_info=True)


def _chat_summaries(chat_ids: set[str], user_id: str) -> dict[str, dict]:
    """Read id, title, updated_at, meta (never full chat JSON) for a bounded set of chats."""
    if not chat_ids:
        return {}
    from open_webui.internal.db import get_db
    from open_webui.models.chats import Chat

    with get_db() as db:
        rows = (
            db.query(Chat.id, Chat.title, Chat.updated_at, Chat.meta)
            .filter(Chat.user_id == user_id, Chat.id.in_(list(chat_ids)))
            .all()
        )
    out: dict[str, dict] = {}
    for cid, title, updated_at, meta in rows:
        meta_dict = meta if isinstance(meta, dict) else {}
        hermes_session = meta_dict.get("hermes_session")
        source = (
            _normalize_source(hermes_session.get("source"))
            if isinstance(hermes_session, dict)
            else "web"
        )
        out[cid] = {
            "title": title if title and title not in PLACEHOLDER_TITLES else None,
            "updated_at": _epoch(updated_at),
            "unread_at": _epoch(meta_dict.get("hermes_unread_at")),
            "source": source,
        }
    return out


class HistoryWindow:
    """Bound history reads per source as the reader asks for a wider window."""
    def __init__(self, page: int):
        self.page = page
        self.limit = page * MAX_ENDED_ITEMS
        self.more = False

    def sample(self, rows, limit):
        self.more |= len(rows) > limit
        return rows[:limit]

    def pages(self, fetch):
        cursor = None
        read = 0
        while read < self.limit:
            size = min(30, self.limit - read)
            rows, cursor = fetch(cursor, size)
            yield from rows
            if cursor is None:
                return
            # A page can contain rows discarded by its source (e.g. old video metadata).
            read += size
        self.more = True


async def _collect_local(
    user_id: str, days: int, now: float, history: HistoryWindow
) -> tuple[list[dict], list[dict], list[dict], set[str]]:
    """Collect attention, running, and ended items from local memory & SQLite DB."""
    from open_webui.tasks import hermes_task_for_message
    from open_webui.utils.hermes_agent import list_active_runs
    from open_webui.utils.hermes_runner_progress import list_runner_progress
    from open_webui.utils.work_activity import list_work

    since = now - days * 86400
    attention: list[dict] = []
    running: list[dict] = []
    ended: list[dict] = []
    seen_chats: set[str] = set()
    seen_keys: set[str] = set()
    active_run_ids: set[str] = set()

    def claim(key: str, chat_id: Optional[str] = None) -> bool:
        if key in seen_keys:
            return False
        if chat_id and chat_id in seen_chats:
            return False
        seen_keys.add(key)
        if chat_id:
            seen_chats.add(chat_id)
        return True

    # 1. Active Hermes turns (approvals → attention; others → running)
    active_hermes = []
    try:
        active_hermes = list_active_runs(user_id)
    except Exception:
        log.debug("task_inbox: list_active_runs failed", exc_info=True)

    hermes_chat_ids = {r["chat_id"] for r in active_hermes if r.get("chat_id")}
    for run in active_hermes:
        cid = run.get("chat_id")
        if not cid or not claim(f"hermes:{cid}", cid):
            continue
        stop_ref = hermes_task_for_message(user_id, cid, run.get("message_id"))
        if run.get("awaiting_approval"):
            approval = run.get("approval") or {}
            attention.append({
                "id": f"hermes:{cid}",
                "bucket": "attention",
                "stop_ref": stop_ref,
                "kind": "hermes",
                "source": "web",
                "title": run.get("title") or "Hermes 任务",
                "status": "waiting",
                "status_label": "等你批准",
                "summary": _clip(approval.get("command") or approval.get("description") or "等待命令审批"),
                "href": f"/c/{cid}",
                "chat_id": cid,
                "timestamp": _epoch(approval.get("since") or run.get("started_at"), now),
            })
        else:
            running.append({
                "id": f"hermes:{cid}",
                "bucket": "running",
                "stop_ref": stop_ref,
                "kind": "hermes",
                "source": "web",
                "title": run.get("title") or "Hermes 任务",
                "status": "running",
                "status_label": "运行中",
                "summary": f"已引导 {run['steers']} 次" if run.get("steers") else "",
                "href": f"/c/{cid}",
                "chat_id": cid,
                "timestamp": _epoch(run.get("started_at"), now),
            })

    # 2. Live background runners
    try:
        for bg in list_runner_progress(user_id, now=now):
            rid = str(bg.get("run_id") or "")
            cid = bg.get("chat_id")
            if rid:
                active_run_ids.add(rid)
            if not claim(f"runner:{rid or cid}", cid):
                continue
            started = _epoch(bg.get("started_at"))
            running.append({
                "id": f"runner:{rid or cid}",
                "bucket": "running",
                "kind": "runner",
                "source": bg.get("source") or "web",
                "title": bg.get("title") or f"{bg.get('agent') or '后台'}任务",
                "status": "running",
                "status_label": f"{bg.get('agent') or '后台'}运行中",
                "summary": " · ".join(
                    p
                    for p in (
                        f"已运行 {_span(now - started)}" if started else "",
                        f"第 {bg['step']} 步" if bg.get("step") else "",
                    )
                    if p
                ),
                "activity": _clip(bg.get("last_activity"), 160),
                "model": bg.get("model"),
                "reasoning_effort": bg.get("reasoning_effort"),
                "model_source": bg.get("model_source"),
                "href": f"/c/{cid}" if cid else None,
                "chat_id": cid,
                "run_id": rid or None,
                "agent": bg.get("agent") or None,
                "timestamp": _epoch(bg.get("started_at") or bg.get("updated_at"), now),
            })
    except Exception:
        log.debug("task_inbox: list_runner_progress failed", exc_info=True)

    # 3. Other live work (精答, 讨论台, 协作台, 自动分流, 生图, 视频, chat)
    try:
        for row in list_work(user_id, hermes_chat_ids):
            kind = row.get("kind") or "chat"
            row_id = str(row.get("id") or "")
            cid = row.get("chat_id")
            # The chat is only a team's origin. Multiple independent /work executions can share it.
            if not claim(f"{kind}:{row_id}", None if kind == "team" else cid):
                continue
            is_waiting = row.get("state") == "waiting"
            bucket = "attention" if is_waiting else "running"
            item = {
                "id": f"{kind}:{row_id}",
                "bucket": bucket,
                "kind": kind,
                "stop_ref": row.get("stop_ref"),
                "source": _normalize_source(row.get("source")),
                "title": row.get("title") or "进行中的任务",
                "status": "waiting" if is_waiting else "running",
                "status_label": row.get("note") or ("等你处理" if is_waiting else "进行中"),
                "summary": "",
                "href": row.get("href"),
                "chat_id": cid,
                "timestamp": _epoch(row.get("started_at"), now),
            }
            (attention if is_waiting else running).append(item)
    except Exception:
        log.debug("task_inbox: list_work failed", exc_info=True)

    await asyncio.to_thread(_collect_history, user_id, since, now, history, claim, attention, ended)
    return attention, running, ended, active_run_ids


def _team_release_waits(team) -> Optional[tuple[str, str]]:
    """(label, what to do) of a finished team whose release waits for the user, from its last read of
    Hermes (``meta.progress``): paused for quota, or held back / failed / interrupted."""
    progress = (team.meta or {}).get("progress") or {}
    if progress.get("quota"):
        return "发布因额度受限暂停", "选择等待恢复、重试、换 Runner 或终止"
    release = progress.get("release")
    if not isinstance(release, dict):
        return None
    todo = {"held": "让团队补上，或者仍然发布", "failed": "重试发布，或让负责人处理",
            "interrupted": "核对并恢复发布"}.get(release.get("state"), "看过后决定要不要发布")
    reason = _clip(release.get("reason") or "", 90)
    return release.get("label") or "发布等你决定", f"{reason}。{todo}" if reason else todo


def _collect_history(user_id, since, now, history, claim, attention, ended):
    """Only database-backed records run off the event loop; live run registries stay on it."""
    from open_webui.utils.hermes_unread import list_unread_chat_ids

    # 4. Unread finished Hermes chats (go to top of ended, with unread=True)
    try:
        unread_limit = 30 if history.page == 1 else history.limit
        unread_ids = history.sample(list_unread_chat_ids(user_id, limit=unread_limit + 1), unread_limit)
        unread_meta = _chat_summaries(set(unread_ids), user_id)
        for cid in unread_ids:
            if not claim(f"unread:{cid}", cid):
                continue
            info = unread_meta.get(cid, {})
            ts = info.get("unread_at") or info.get("updated_at") or now
            ended.append({
                "id": f"unread:{cid}",
                "bucket": "ended",
                "kind": "hermes",
                "source": info.get("source") or "web",
                "title": info.get("title") or "已完成的对话",
                "status": "unread",
                "status_label": "未读 · 已完成",
                "summary": "后台运行已完成，尚未打开查看",
                "href": f"/c/{cid}",
                "chat_id": cid,
                "timestamp": ts,
                "unread": True,
            })
    except Exception:
        log.debug("task_inbox: unread chats failed", exc_info=True)

    # 5. Recent 协作台 teams (ended / done within window)
    try:
        from open_webui.models.agent_teams import AgentTeams, bucket_of

        def team_page(before, size):
            rows, more = AgentTeams.page_for_user(user_id, limit=size, before=before)
            last = rows[-1] if rows and more else None
            return rows, (last.updated_at, last.id) if last and last.updated_at >= since else None

        teams = (history.sample([team for team in AgentTeams.list_for_user(user_id, limit=26)
                                 if team.updated_at >= since], 25) if history.page == 1
                 else history.pages(team_page))
        for team in teams:
            ts = _epoch(team.finished_at or team.updated_at or team.created_at)
            if ts < since:
                continue
            b = bucket_of(team.status, team.phase)
            if b in ("active", "review"):
                continue  # already handled in live work
            if not claim(f"team:{team.id}"):
                continue
            state = (team.phase or "running") if team.status == "running" else (team.status or "")
            if b == "done":
                status, label, recovery = "done", "已完成", None
                summary = "完整结果已整理好"
                waits = _team_release_waits(team)
                if waits:  # done, but its release waits for a decision
                    attention.append({
                        "id": f"team:{team.id}", "bucket": "attention", "kind": "team",
                        "source": _remote_source((team.meta or {}).get("origin")),
                        "title": team.title or _clip(team.goal, 48) or "协作任务", "status": "waiting",
                        "status_label": waits[0], "summary": waits[1],
                        "href": f"/teams/{team.id}", "chat_id": team.chat_id, "timestamp": ts,
                    })
                    continue
            elif state == "stopped":
                status, label, recovery = "stopped", "已停止", "continue"
                summary = _clip(team.error or "做完的部分还在；打开后可以接着做，或重新发起")
            elif state in ("plan_failed", "start_failed"):
                status, label, recovery = "failed", "启动失败" if state == "start_failed" else "计划失败", "restart"
                summary = _clip(team.error or "可重新发起计划")
            else:
                status, label, recovery = "stopped", "已取消", "restart"
                summary = _clip(team.error or "")
            ended.append({
                "id": f"team:{team.id}",
                "bucket": "ended",
                "kind": "team",
                "source": _remote_source((getattr(team, "meta", None) or {}).get("origin")),
                "title": team.title or _clip(team.goal, 48) or "协作任务",
                "status": status,
                "status_label": label,
                "summary": summary,
                "href": f"/teams/{team.id}",
                "chat_id": team.chat_id,
                "timestamp": ts,
                "recovery": recovery,
                # 协作台's composer with this team's goal in it
                "restart_href": f"/teams?again={team.id}" if recovery == "restart" else None,
            })
    except Exception:
        log.debug("task_inbox: agent_teams failed", exc_info=True)

    # 6. Recent 视频任务 (replied → attention; done / failed / stopped → ended)
    try:
        from open_webui.utils.video_tasks import task_page

        def video_page(before, size):
            result = task_page(user_id, size, before=before, since=int(since))
            return result["items"], result["next"]

        if history.page == 1:
            tasks, next_video = video_page(None, 15)
            history.more |= next_video is not None
        else:
            tasks = history.pages(video_page)
        for task in tasks:
            cid = task.get("chatId")
            state = task.get("state")
            if state in ("running", "background"):
                continue
            if not claim(f"video:{cid}", cid):
                continue
            ts = _epoch(task.get("endedAt") or task.get("startedAt"), now)
            if state == "replied":
                attention.append({
                    "id": f"video:{cid}",
                    "bucket": "attention",
                    "kind": "video",
                    "source": "web",
                    "title": task.get("title") or "视频任务",
                    "status": "waiting",
                    "status_label": {"sample": "等你看小样", "question": "等你回复"}.get(
                        task.get("waiting") or "", "已回复 · 待确认"),
                    "summary": _clip(task.get("now") or "已回复但尚未出成片，可能需要确认"),
                    "href": f"/c/{cid}",
                    "chat_id": cid,
                    "timestamp": ts,
                    "recovery": "continue",
                })
            else:
                is_done = state == "done"
                status = "done" if is_done else ("stopped" if state == "stopped" else "failed")
                label = "成片已就绪" if is_done else ("已停止" if state == "stopped" else "制作失败")
                # a failed one that can go on (继续, or another runner takes it over) is not lost
                recovery = None if is_done else (
                    "continue" if state == "stopped" or task.get("takeover") else "restart")
                ended.append({
                    "id": f"video:{cid}",
                    "bucket": "ended",
                    "kind": "video",
                    "source": "web",
                    "title": task.get("title") or "视频任务",
                    "status": status,
                    "status_label": label,
                    "summary": _clip(task.get("now") or task.get("error") or ""),
                    "href": f"/workspace/videos?task={cid}" if is_done else f"/c/{cid}",
                    "chat_id": cid,
                    "timestamp": ts,
                    "recovery": recovery,
                })
    except Exception:
        log.debug("task_inbox: video_tasks failed", exc_info=True)

    # 7. Recent 精答 & 讨论台
    try:
        from open_webui.models.chats import Chats

        for meta_key, kind, path_prefix, default_title in (
            ("answer_desk", "answer", "/answer/", "精答"),
            ("discussion_room", "discuss", "/discuss/", "讨论"),
        ):
            def mode_page(before, size):
                rows, more = Chats.page_chats_with_meta_key(user_id, meta_key, limit=size, before=before)
                last = rows[-1] if rows and more else None
                return rows, (last["updated_at"], last["id"]) if last and last["updated_at"] >= since else None

            if history.page == 1:
                rows, more = Chats.page_chats_with_meta_key(user_id, meta_key, limit=12)
                history.more |= bool(more and rows and rows[-1]["updated_at"] >= since)
            else:
                rows = history.pages(mode_page)
            for row in rows:
                cid = row["id"]
                ts = _epoch(row.get("updated_at") or row.get("created_at"))
                if ts < since:
                    continue
                if not claim(f"{kind}:{cid}", cid):
                    continue
                meta_val = (row.get("meta") or {}).get(meta_key) or {}
                raw_status = str(meta_val.get("status") or "done").lower()
                if raw_status == "confirming":
                    # 深度研究: nothing runs until its questions are confirmed
                    attention.append({
                        "id": f"{kind}:{cid}",
                        "bucket": "attention",
                        "kind": kind,
                        "source": "web",
                        "title": _clip(meta_val.get("question"), 48) or default_title,
                        "status": "waiting",
                        "status_label": "等你确认小问题",
                        "summary": "深度研究：确认要查的小问题后开始",
                        "href": f"{path_prefix}{cid}",
                        "chat_id": cid,
                        "timestamp": ts,
                    })
                    continue
                if raw_status in ("routing", "planning", "researching", "answering", "running", "concluding"):
                    # Not in live map → interrupted by restart
                    status, label, recovery = "failed", "已中断", "continue"
                elif raw_status == "done":
                    status, label, recovery = "done", "已完成", None
                elif raw_status == "stopped":
                    status, label, recovery = "stopped", "已停止", "continue"
                else:
                    status, label, recovery = "failed", "未完成", "continue"
                title = row.get("title")
                if not title or title in PLACEHOLDER_TITLES:
                    title = _clip(meta_val.get("question"), 48) or default_title
                assistant = meta_val.get("assistant")
                if isinstance(assistant, dict):
                    assistant_text = " ".join(
                        p
                        for p in (
                            str(assistant.get("emoji") or "").strip(),
                            str(assistant.get("name") or "").strip(),
                        )
                        if p
                    )
                else:
                    assistant_text = str(assistant or "").strip()
                ended.append({
                    "id": f"{kind}:{cid}",
                    "bucket": "ended",
                    "kind": kind,
                    "source": "web",
                    "title": title,
                    "status": status,
                    "status_label": label,
                    "summary": _clip(assistant_text or meta_val.get("preview") or ""),
                    "href": f"{path_prefix}{cid}",
                    "chat_id": cid,
                    "timestamp": ts,
                    "recovery": recovery,
                })
    except Exception:
        log.debug("task_inbox: answer/discuss failed", exc_info=True)

    # 8. Recent failed/interrupted 自动分流
    try:
        from open_webui.models.auto_routes import AutoRoutes

        route_limit = 10 if history.page == 1 else history.limit
        routes = AutoRoutes.page(user_id, limit=route_limit + 1, since_updated=int(since),
                                 statuses=("error", "interrupted", "cancelled"))
        for route in history.sample(routes, route_limit):
            ts = _epoch(route.get("updated_at") or route.get("created_at"))
            if ts < since:
                continue
            rstatus = str(route.get("status") or "")
            rid = route["id"]
            if not claim(f"auto:{rid}"):
                continue
            data = route.get("data") or {}
            question = _clip((data.get("input") or {}).get("question"), 60)
            origin = data.get("origin") or {}
            origin_cid = origin.get("chatId")
            ended.append({
                "id": f"auto:{rid}",
                "bucket": "ended",
                "kind": "auto",
                "source": _remote_source(data.get("remote")),
                "title": question or "自动分流",
                "status": "failed" if rstatus != "cancelled" else "stopped",
                "status_label": "已取消" if rstatus == "cancelled" else "分流失败",
                "summary": _clip(data.get("error") or ""),
                "href": f"/c/{origin_cid}" if origin_cid else f"/auto?request={rid}",
                "chat_id": origin_cid,
                "timestamp": ts,
                "recovery": "restart",
            })
    except Exception:
        log.debug("task_inbox: auto_routes failed", exc_info=True)


def _resolve_runner_title(run: dict, runs_by_id: dict[str, dict]) -> str:
    """Walk parent_run upwards when a resumed run's prompt is a bare continuation like '继续'."""
    cur: Optional[dict] = run
    visited: set[str] = set()
    first_raw = str(run.get("title") or "").strip()
    for _ in range(16):
        if cur is None:
            break
        rid = str(cur.get("run_id") or "").strip()
        if rid in visited:
            break
        if rid:
            visited.add(rid)
        raw = str(cur.get("title") or "").strip()
        normalized = raw.lower().strip("。.!！,， ")
        if raw and normalized not in _GENERIC_CONTINUATION_TITLES:
            return _clip(raw, 64)
        parent_id = str(cur.get("parent_run") or "").strip()
        cur = runs_by_id.get(parent_id) if parent_id else None
    agent = str(run.get("agent") or "runner")
    return _clip(first_raw or run.get("project") or f"{agent} 任务", 64)


def _load_dismissed(user_id: str, now: float) -> dict[str, float]:
    """Read this user's dismissed inbox item timestamps from ``user.info``."""
    try:
        from open_webui.models.users import Users

        user = Users.get_user_by_id(user_id)
        info = user.info if user and isinstance(user.info, dict) else {}
        raw = info.get(DISMISSED_INFO_KEY)
        if not isinstance(raw, dict):
            return {}
        cutoff = now - DISMISSED_TTL_SECONDS
        out: dict[str, float] = {}
        for k, v in raw.items():
            ts = _epoch(v, 0.0)
            if isinstance(k, str) and k and ts >= cutoff:
                out[k] = ts
        return out
    except Exception:
        log.debug("task_inbox: _load_dismissed failed", exc_info=True)
        return {}


def _save_dismissed(user_id: str, keys: list[str], now: float) -> bool:
    """Persist dismissed item IDs into ``user.info`` (pruned & bounded)."""
    clean_keys = [str(k).strip() for k in keys if str(k or "").strip()]
    if not clean_keys:
        return False
    try:
        from open_webui.models.users import Users

        current = _load_dismissed(user_id, now)
        for k in clean_keys:
            current[k] = now
        if len(current) > DISMISSED_MAX_ITEMS:
            newest = sorted(current.items(), key=lambda kv: kv[1], reverse=True)[:DISMISSED_MAX_ITEMS]
            current = dict(newest)
        return Users.patch_user_info_by_id(user_id, {DISMISSED_INFO_KEY: current}) is not None
    except Exception:
        log.debug("task_inbox: _save_dismissed failed", exc_info=True)
        return False


def restore_hidden(user_id: str, item_id: str, run_id: Optional[str]) -> bool:
    from open_webui.models.users import Users

    current = _load_dismissed(user_id, time.time())
    current.pop(item_id, None)
    if run_id:
        current.pop("runner:" + run_id, None)
        current.pop("runner-stat:" + run_id, None)
    return Users.patch_user_info_by_id(user_id, {DISMISSED_INFO_KEY: current}) is not None


def _is_dismissed(item: dict, dismissed: dict[str, float]) -> bool:
    if not dismissed:
        return False
    item_id = str(item.get("id") or "")
    candidates = [item_id]
    run_id = str(item.get("run_id") or "").strip()
    if run_id:
        candidates.extend([f"runner:{run_id}", f"runner-stat:{run_id}"])
    dismissed_at = 0.0
    matched_key = ""
    for key in candidates:
        if key in dismissed and dismissed[key] > dismissed_at:
            dismissed_at = dismissed[key]
            matched_key = key
    if not matched_key:
        return False
    prefix = matched_key.partition(":")[0]
    if prefix in _CHAT_KEYED_PREFIXES:
        item_ts = _epoch(item.get("timestamp"), 0.0)
        return item_ts <= dismissed_at + 2.0
    return True


async def _collect_upstream_hermes(
    request, user, days: int, since: float, now: float, active_run_ids: set[str], seen_chat_ids: set[str],
    history: HistoryWindow,
) -> tuple[list[dict], list[dict], list[dict], dict[str, str]]:
    """Fetch cross-channel Telegram/QQ sessions and (for admins) runner runs from Hermes.

    Return health independently: a failed source does not turn a partial result into a known zero.
    """
    from open_webui.utils import hermes_jobs
    from open_webui.utils.hermes_sessions import HermesNotConfigured, list_sessions

    attention: list[dict] = []
    running: list[dict] = []
    ended: list[dict] = []

    async def bounded(fetch, key: str) -> tuple[list[dict], str]:
        # Independent deadlines: preserve usable sources. Never echo upstream
        # messages, which may include URLs, channel IDs or authentication details.
        if fetch is None:
            return [], "not_applicable"
        try:
            response = await asyncio.wait_for(fetch, timeout=UPSTREAM_TIMEOUT_SECONDS)
            rows = response.get(key) if isinstance(response, dict) else None
            if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
                return [], "unavailable"
            return rows, "ok"
        except HermesNotConfigured:
            return [], "not_configured"
        except Exception:
            return [], "unavailable"

    async def session_window(source):
        rows = []
        offset = 0
        budget = 12 if history.page == 1 else history.limit
        # Stop early enough to keep what was read: past the deadline `bounded` drops the source.
        stop_at = time.monotonic() + UPSTREAM_TIMEOUT_SECONDS / 2
        while True:
            size = min(100, max(12, budget - len(rows)))
            page = await list_sessions(request, user, source=source, limit=size, offset=offset)
            batch = page["sessions"]
            rows.extend(batch)
            # Newest first, so one row older than the window ends it. Pinned sessions are the
            # exception: hermes puts them on the first page whatever their age.
            if not page.get("has_more") or any(
                not r.get("pinned") and 0 < _epoch(r.get("last_active") or r.get("started_at")) < since
                for r in batch
            ):
                break
            next_offset = page["next_offset"]
            if next_offset <= offset:
                raise ValueError("Invalid session cursor")
            offset = next_offset
            if history.page == 1 or len(rows) >= budget or time.monotonic() > stop_at:
                history.more = True
                break
        return {"sessions": rows}

    tg, qq, runners = await asyncio.gather(
        bounded(session_window("telegram"), "sessions"),
        bounded(session_window("qqbot"), "sessions"),
        bounded(hermes_jobs.runner_stats(request, user, days=days)
                if getattr(user, "role", None) == "admin" else None, "runs"),
    )
    tg_sessions, qq_sessions, runner_runs = tg[0], qq[0], runners[0]
    health = {"telegram": tg[1], "qqbot": qq[1], "runner": runners[1]}

    # Build parent_run chain index across ALL returned runner_runs before filtering:
    # if a run (e.g. status="question") already has a child run with parent_run == rid,
    # the user already answered / continued it and only the latest run in the chain represents it.
    runs_by_id: dict[str, dict] = {}
    superseded_ids: set[str] = set()
    for r in runner_runs:
        rid = str(r.get("run_id") or "").strip()
        if rid:
            runs_by_id[rid] = r
        parent = str(r.get("parent_run") or "").strip()
        if parent:
            superseded_ids.add(parent)

    # A question from a HaloWebUI chat (origin_session_id is that chat's id) belongs to the chat:
    # the chat's own item (video task …) already says whether it still waits, and a deleted chat
    # means the task was dropped. Only a live chat nobody else shows keeps the question here.
    asked_chats = {
        str(r.get("origin_session_id") or "").strip()
        for r in runner_runs
        if str(r.get("origin") or "").strip().lower() == "api_server"
        and str(r.get("status") or "").lower() == "question"
    } - {""} - seen_chat_ids
    live_chats = set()
    if asked_chats:
        from open_webui.models.chats import Chats

        live_chats = await asyncio.to_thread(Chats.get_existing_chat_ids_by_user_id, list(asked_chats), user.id)

    # Cross-channel runner runs (Telegram / QQ / CLI / web questions)
    for r in runner_runs:
        rid = str(r.get("run_id") or "").strip()
        if not rid or rid in active_run_ids or rid in superseded_ids:
            continue
        source = _normalize_source(r.get("origin"))
        status = str(r.get("status") or "").lower()
        started = _epoch(r.get("started_at"))
        has_ended = r.get("ended_at") not in (None, "")
        ended_at = _epoch(r.get("ended_at"), started)
        if max(started, ended_at) < since:
            continue
        agent = str(r.get("agent") or "runner")
        title = _resolve_runner_title(r, runs_by_id)
        project = str(r.get("project") or "").strip()
        session_id = _runner_session_id(r, source)
        progress = r.get("progress") if isinstance(r.get("progress"), dict) else None
        # A Hermes that reports progress says None for a "running" run whose runner is gone,
        # so only older ones need the 6-hour guess below.
        reports_liveness = "progress" in r

        if status == "question":
            asked_in = str(r.get("origin_session_id") or "").strip()
            from_chat = bool(asked_in) and str(r.get("origin") or "").strip().lower() == "api_server"
            if from_chat and asked_in not in live_chats:
                continue
            attention.append({
                "id": f"runner-stat:{rid}",
                "bucket": "attention",
                "kind": "runner",
                "source": source,
                "title": title,
                "status": "question",
                "status_label": "等你回答",
                "summary": " · ".join(p for p in (agent, project, "任务在等你决定") if p),
                "href": f"/c/{asked_in}" if from_chat else None,
                "session_id": session_id,
                "run_id": rid,
                "agent": agent,
                "timestamp": ended_at or started,
                "recovery": "continue",
            })
        elif progress is not None or (
            status == "running"
            and not has_ended
            and not reports_liveness
            and (not started or now - started <= STALE_RUNNER_SECONDS)
        ):
            live = (
                _live_runner(progress, agent, project, started, now)
                if progress is not None
                else {
                    "status_label": f"{agent}运行中",
                    "summary": " · ".join(p for p in (project, f"{r['turns']} 轮" if r.get("turns") else "") if p),
                    "activity": "",
                }
            )
            if session_id and progress is not None:
                _seed_runner_progress(session_id, rid, agent, started, progress, live)
            running.append({
                "id": f"runner-stat:{rid}",
                "bucket": "running",
                "kind": "runner",
                "source": source,
                "title": title,
                "status": "running",
                **live,
                "href": None,
                "session_id": session_id,
                "run_id": rid,
                "agent": agent,
                "timestamp": started,
            })
        elif source != "web":
            # Show recent non-web runner results (e.g. Telegram/QQ/CLI runs) so user can find them on web
            ok = status in ("ok", "success", "completed", "done")
            stopped = status in ("stopped", "cancelled")
            stale_running = status == "running"
            ended.append({
                "id": f"runner-stat:{rid}",
                "bucket": "ended",
                "kind": "runner",
                "source": source,
                "title": title,
                "status": "done" if ok else ("stopped" if stopped else "failed"),
                "status_label": (
                    "已完成"
                    if ok
                    else ("已停止" if stopped else ("已中断" if stale_running else "执行失败"))
                ),
                "summary": " · ".join(
                    p
                    for p in (
                        agent,
                        project,
                        str(r.get("failure_kind") or "").strip() if not ok and not stopped else "",
                    )
                    if p
                ),
                "href": None,
                "session_id": session_id,
                "run_id": rid,
                "agent": agent,
                "timestamp": ended_at or started,
                "recovery": None if ok else ("continue" if (stopped or stale_running) else "restart"),
            })

    for item in (*running, *attention, *ended):
        run = runs_by_id.get(item.get("run_id"))
        if run:
            for field in ("cost_usd", "duration_s", "cost_estimated", "cost_partial"):
                if isinstance(run.get(field), (float, int)):
                    item[field] = run[field]

    # Recent Telegram / QQ sessions (clickable to import & open directly in web!)
    for session in (*tg_sessions, *qq_sessions):
        sid = str(session.get("id") or "")
        if not sid or sid in seen_chat_ids:
            continue
        ts = _epoch(session.get("last_active") or session.get("started_at"))
        if ts < since:
            continue
        src = _normalize_source(session.get("source"))
        imported = bool(session.get("imported"))
        title = _clip(session.get("title") or session.get("preview") or sid, 64)
        preview = _clip(session.get("preview"), 90) if session.get("title") else ""
        msg_count = int(session.get("message_count") or 0)
        summary_parts = [f"{msg_count} 条消息" if msg_count else "", preview]
        ended.append({
            "id": f"session:{sid}",
            "bucket": "ended",
            "kind": "session",
            "source": src,
            "title": title,
            "status": "done",
            "status_label": "已导入" if imported else "点开导入",
            "summary": " · ".join(p for p in summary_parts if p),
            "href": f"/c/{sid}" if imported else None,
            "chat_id": sid if imported else None,
            "session_id": sid,
            "imported": imported,
            "timestamp": ts,
        })

    return attention, running, ended, health


async def _stop_inbox_work(request, user, prefix: str, target: str, stop_ref: Optional[str]) -> str:
    """Return stopped only on affirmative evidence; neither hiding nor lack of a handle is proof."""
    # A chat id is a navigation/dismissal key, never an execution identity.
    if prefix == "image" and target.startswith("studio:"):
        return "unsupported"  # no cancellable local chat task
    if prefix in _CHAT_KEYED_PREFIXES and not stop_ref:
        return "unconfirmed"
    if prefix in ("runner", "runner-stat"):
        from open_webui.utils.hermes_runner_progress import get_runner_progress, clear_runner_progress
        from open_webui.utils.hermes_sessions import stop_background_runner

        entry = get_runner_progress(target)
        if not entry or entry.get("user_id") != user.id:
            return "unsupported" if prefix == "runner-stat" else "unconfirmed"
        receipt = await stop_background_runner(request, user, target)
        if receipt.get("stopped") is True:
            clear_runner_progress(target)
            return "stopped"
        return "unconfirmed"

    if prefix == "team":
        from open_webui.models.agent_teams import AgentTeams, bucket_of
        from open_webui.utils.agent_teams import hermes_call, hermes_target

        team = AgentTeams.get(target, user.id)
        if not team:
            return "unconfirmed"
        if bucket_of(team.status, team.phase) in ("done", "ended"):
            return "ended"
        if team.status in ("planning", "plan_ready"):
            updated = AgentTeams.update(target, user.id, expect_status=("planning", "plan_ready"), status="cancelled")
            return "stopped" if updated else "unconfirmed"
        if team.status != "running":
            # A board still being created cannot yet acknowledge a stop.
            return "unconfirmed"
        result = await hermes_call(await hermes_target(request, user), "POST", f"/{target}/control",
                                   json_body={"action": "stop", "actor": getattr(user, "name", "") or ""})
        if not isinstance(result, dict) or result.get("state") != "stopped" or result.get("stop_confirmed") is not True:
            return "unconfirmed"  # old plugins acknowledge only that dispatch stopped
        latest = AgentTeams.get(target, user.id)
        if latest and bucket_of(latest.status, latest.phase) == "done":
            return "ended"  # completion won
        AgentTeams.update(target, user.id, expect_status=("running",), phase="stopped",
                          finished_at=team.finished_at or int(time.time()))
        return "stopped"

    if prefix == "video":
        from open_webui.utils import video_tasks

        task = video_tasks.get_task(user.id, target)
        if not task:
            return "unconfirmed"
        if task.get("state") in ("done", "replied", "failed", "stopped"):
            return "ended"
        result = await video_tasks.stop(request, user, target, expected_ref=stop_ref)
        state = result.get("state")
        return "stopped" if state == "stopped" else "ended" if state in ("done", "replied", "failed") else "unconfirmed"

    if prefix in ("answer", "discuss"):
        from open_webui.models.chats import Chats
        from open_webui.utils import answer_desk, discussion_room
        from open_webui.utils.mode_illustrate import DRAWING
        from open_webui.tasks import get_task

        chat = Chats.get_chat_by_id_and_user_id(target, user.id)
        if not chat:
            return "unconfirmed"
        module, key = (answer_desk, "answer_desk") if prefix == "answer" else (discussion_room, "discussion_room")
        live = module.LIVE.get(target)

        if live and (live.user_id != user.id or not live.task or get_task(stop_ref) is not live.task):
            return "unconfirmed"
        acknowledged = bool(live and await module.stop_live(target))
        # A drawing marker is not a task handle. Removing it would only mask a running job.
        drawing = DRAWING.get(target) or {}
        if drawing.get("user_id") == user.id and drawing.get("kind") == prefix:
            return "unconfirmed"
        if live:
            if not acknowledged or not live.task or not live.task.done():
                return "unconfirmed"
            status = (live.run if prefix == "answer" else live.ask).get("status")
            if live.task.cancelled() or status == "stopped":
                return "stopped"
        else:
            status = ((chat.meta or {}).get(key) or {}).get("status")
        return "ended" if status in ("done", "error", "stopped") else "unconfirmed"

    if prefix == "auto":
        from open_webui.models.auto_routes import AutoRoutes

        if AutoRoutes.update(target, user.id, expect=("routing",), status="cancelled"):
            return "stopped"
        row = AutoRoutes.get(target, user.id)
        return "ended" if row and row.get("status") in ("dispatched", "error", "interrupted", "cancelled") else "unconfirmed"

    if prefix in ("hermes", "chat", "image"):
        from open_webui.tasks import task_metadata, stop_task

        meta = task_metadata.get(stop_ref) or {}
        kinds = {"chat": (None, "hermes"), "hermes": ("hermes",), "image": ("image",)}
        if (meta.get("chat_id") != target or meta.get("owner_id") != user.id
                or meta.get("kind") not in kinds[prefix] or not meta.get("blocks_completion", True)):
            return "unconfirmed"
        receipt = await stop_task(stop_ref)
        if receipt.get("outcome") == "ended":
            return "ended"
        return "stopped" if receipt.get("status") is True else "unconfirmed"
    return "unsupported"


async def remove_inbox_item(
    request, user, *, item_id: str, kind: Optional[str] = None, chat_id: Optional[str] = None,
    run_id: Optional[str] = None, action: str = "legacy", stop_ref: Optional[str] = None,
) -> dict:
    """Stop and hide are independent. The legacy combined operation fails closed on uncertainty."""
    item_id = str(item_id or "").strip()
    prefix, sep, target = item_id.partition(":")
    if not sep or not prefix or not target or action not in ("stop", "hide", "legacy"):
        raise ValueError("invalid task inbox action")
    # Only the canonical row id selects work. A stale auxiliary id must never retarget a stop.
    keys = [item_id]
    if prefix in ("runner", "runner-stat"):
        keys.extend((f"runner:{target}", f"runner-stat:{target}"))
    elif prefix == "hermes":
        keys.append(f"chat:{target}")
    outcome = "not_requested"
    if action != "hide":
        try:
            outcome = await _stop_inbox_work(request, user, prefix, target, stop_ref)
        except Exception:
            log.debug("task_inbox: stop not confirmed for %s", item_id, exc_info=True)
            outcome = "unconfirmed"
    hide = action == "hide" or (action == "legacy" and outcome in ("stopped", "ended", "unsupported"))
    dismissed = hide and _save_dismissed(user.id, list(dict.fromkeys(keys)), time.time())
    return {"status": bool(dismissed) if hide else outcome in ("stopped", "ended"),
            "id": item_id, "outcome": outcome, "stopped": outcome == "stopped",
            "stop_failed": outcome == "unconfirmed", "dismissed": bool(dismissed),
            "cross_channel": prefix == "runner-stat" and outcome == "unsupported"}


async def get_task_inbox(request, user, days: int = DEFAULT_DAYS, ended_page: int = 1) -> dict:
    """Return the user's unified Task Inbox grouped into attention / running / ended."""
    days = max(1, min(int(days), MAX_DAYS))
    now = time.time()
    since = now - days * 86400

    history = HistoryWindow(ended_page)
    attention, running, ended, active_run_ids = await _collect_local(user.id, days, now, history)
    seen_chat_ids = {
        item["chat_id"]
        for item in (*attention, *running, *ended)
        if item.get("chat_id")
    }

    up_att, up_run, up_end, source_status = await _collect_upstream_hermes(
        request, user, days, since, now, active_run_ids, seen_chat_ids, history
    )
    attention.extend(up_att)
    running.extend(up_run)
    ended.extend(up_end)

    dismissed = _load_dismissed(user.id, now)
    hidden = [item for item in (*attention, *running, *ended) if _is_dismissed(item, dismissed)]
    if dismissed:
        attention = [item for item in attention if not _is_dismissed(item, dismissed)]
        running = [item for item in running if not _is_dismissed(item, dismissed)]
        ended = [item for item in ended if not _is_dismissed(item, dismissed)]

    # Sort: attention & running newest first; ended has unread first, then newest first
    attention.sort(key=lambda item: item.get("timestamp") or 0, reverse=True)
    running.sort(key=lambda item: item.get("timestamp") or 0, reverse=True)
    ended.sort(
        key=lambda item: (1 if item.get("unread") else 0, item.get("timestamp") or 0, item["id"]),
        reverse=True,
    )
    has_more = history.more or len(ended) > history.limit
    ended = ended[:history.limit]

    return {
        "days": days,
        "hidden": hidden[:DISMISSED_MAX_ITEMS],
        "has_more_ended": has_more and ended_page < MAX_ENDED_PAGES,
        "ended_window_full": has_more and ended_page >= MAX_ENDED_PAGES,
        "source_status": source_status,
        "attention": attention,
        "running": running,
        "ended": ended,
        "counts": {
            "attention": len(attention),
            "running": len(running),
            "ended": len(ended),
        },
    }
