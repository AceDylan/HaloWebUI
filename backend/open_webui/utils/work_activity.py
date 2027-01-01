"""运行中 beyond Hermes: what else is working for the user right now, one row per piece of work.

Hermes runs and background runners keep their own rows (``list_active_runs`` /
``list_runner_progress``); this also covers Hermes before registration and video tasks between
runner reports, alongside ordinary replies, 精答, 讨论台, 协作台, 自动分流 and the image studio.
Everything here is read from memory or bounded queries: it runs on the sidebar's 10 s poll.

Row: ``{kind, id, title, href, started_at, state}`` — ``state`` is ``running``, or ``waiting``
when the work waits for the user (a team's plan to approve, a member's question).
"""

import logging
import time
from typing import Optional

log = logging.getLogger(__name__)

TEAM_LIMIT = 10
VIDEO_LIMIT = 8  # the video workbench's own list
# the longest a runner may make a video (reclaude-run.sh: anyclaude's --timeout); a task older
# than that whose runner never reported back is not still running
VIDEO_WINDOW_SECONDS = 4 * 3600
TEAM_FINISHING_SECONDS = 600  # routers/teams.py RECENT_FINISH_SECONDS: how long a result may take to settle
# titles a chat has before it is named: the row shows the question instead
PLACEHOLDER_TITLES = {"New Chat", "新对话", "新聊天", "新精答", "新讨论"}
AUTO_STALE_SECONDS = 600  # the receipt's own interruption window (routers/auto.py)


def _titles(chat_ids: set[str]) -> dict[str, str]:
    """Chat titles in one query of the title column (never the chat JSON)."""
    if not chat_ids:
        return {}
    from open_webui.internal.db import get_db
    from open_webui.models.chats import Chat

    with get_db() as db:
        found = db.query(Chat.id, Chat.title).filter(Chat.id.in_(list(chat_ids))).all()
    return {id: title for id, title in found if title and title not in PLACEHOLDER_TITLES}


def _chat_replies(user_id: str, skip: set[str]) -> list[dict]:
    """Chats whose reply is being written now (a picture drawn in the chat counts too)."""
    from open_webui.tasks import task_metadata

    rows: dict[str, dict] = {}
    for task_id, meta in list(task_metadata.items()):
        chat_id = meta.get("chat_id")
        if meta.get("owner_id") != user_id or not chat_id or chat_id == "local" or chat_id in skip:
            continue
        # follow-up work after the reply (titles, tags) does not keep a chat "running"
        if not meta.get("blocks_completion", True) or meta.get("kind") not in (None, "image", "hermes"):
            continue
        started = float(meta.get("started_at") or time.time())
        kind = "image" if meta.get("kind") == "image" else "chat"
        known = rows.get(chat_id)
        if known is None or started < known["started_at"]:
            rows[chat_id] = {"kind": kind, "id": chat_id, "chat_id": chat_id, "href": f"/c/{chat_id}",
                             "stop_ref": task_id,
                             "started_at": started, "state": "running"}
    return list(rows.values())


def _question(text) -> Optional[str]:
    return " ".join(str(text or "").split())[:80] or None


def _desks(user_id: str) -> list[dict]:
    from open_webui.utils import answer_desk, discussion_room
    from open_webui.utils.mode_illustrate import DRAWING

    rows = []
    from open_webui.tasks import tasks

    task_ids = {task: tid for tid, task in tasks.items()}
    paths = {"answer": "/answer/", "discuss": "/discuss/"}
    for kind, live_map in (("answer", answer_desk.LIVE), ("discuss", discussion_room.LIVE)):
        for chat_id, live in list(live_map.items()):
            if getattr(live, "user_id", None) != user_id:
                continue
            run = (live.run if kind == "answer" else live.ask) or {}
            # 补查 of a finished 深度研究: it started now, not with the report
            dig = (run.get("deep") or {}).get("dig") if kind == "answer" and run.get("status") == "done" else None
            started = (dig or run).get("startedAt")
            rows.append({"kind": kind, "id": chat_id, "chat_id": chat_id, "href": paths[kind] + chat_id,
                         "title": _question(run.get("question")), "stop_ref": task_ids.get(getattr(live, "task", None)),
                         "started_at": started / 1000 if started else time.time(), "state": "running",
                         **({"note": "补查中"} if dig else {})})
    # a finished answer / conclusion whose picture is being drawn (asked for) stays here until it is drawn
    shown = {row["id"] for row in rows}
    for chat_id, drawing in list(DRAWING.items()):
        kind = drawing.get("kind")
        if drawing.get("user_id") != user_id or kind not in paths or chat_id in shown:
            continue
        rows.append({"kind": kind, "id": chat_id, "chat_id": chat_id, "href": paths[kind] + chat_id,
                     "title": _question(drawing.get("title")),
                     "started_at": drawing.get("started_at") or time.time(), "state": "running", "note": "配图中"})
    return rows


def _origin_platform(origin):
    # Only expose the platform label, never private origin chat/user IDs.
    return origin.get("platform") if isinstance(origin, dict) else None


def _quota_note(team) -> Optional[str]:
    """What a team paused for quota waits for (its last read of Hermes: ``meta.progress.quota``)."""
    quota = ((getattr(team, "meta", None) or {}).get("progress") or {}).get("quota") or {}
    if quota.get("ask"):
        return "额度受限，等你决定"
    return "等待额度恢复" if quota.get("waiting") else None


def _teams(user_id: str) -> list[dict]:
    from open_webui.models.agent_teams import AgentTeams

    rows = []
    for team in AgentTeams.list_working_for_user(user_id, TEAM_LIMIT):
        waiting = team.status == "plan_ready" or team.phase == "attention"
        rows.append({"kind": "team", "id": team.id, "chat_id": team.chat_id, "href": f"/teams/{team.id}",
                     "source": _origin_platform((getattr(team, "meta", None) or {}).get("origin")),
                     "title": team.title or None,
                     "started_at": team.approved_at or team.created_at,
                     "state": "waiting" if waiting else "running",
                     "note": "等你批准" if team.status == "plan_ready" else _quota_note(team) or ("需要处理" if waiting else None)})
    # a team whose members are done is not done until its result is written, checked and drawn
    # (``settled``, kept by the team list's reads of Hermes; bounded like the list's own window)
    for team in AgentTeams.list_finishing_for_user(user_id, int(time.time()) - TEAM_FINISHING_SECONDS, TEAM_LIMIT):
        rows.append({"kind": "team", "id": team.id, "chat_id": team.chat_id, "href": f"/teams/{team.id}",
                     "source": _origin_platform((getattr(team, "meta", None) or {}).get("origin")),
                     "title": team.title or None, "started_at": team.approved_at or team.created_at,
                     **({"state": "waiting", "note": f"发布{note}"} if (note := _quota_note(team)) else {"state": "running", "note": "收尾中"})})
    return rows


def _groups(user_id: str) -> list[dict]:
    """跨项目协作 that waits for the user, or works without a team of its own to show for it (their
    repositories are teams: ``_teams`` lists those)."""
    from open_webui.models.agent_team_groups import AgentTeamGroups, asks_user
    from open_webui.utils.team_groups import STATUS_LABEL

    rows = []
    for group in AgentTeamGroups.open_for_user(user_id, TEAM_LIMIT):
        waiting = asks_user(group)
        if not waiting and (group.status not in ("planning", "releasing", "rolling_back") or (group.state or {}).get("paused")):
            continue
        rows.append({"kind": "team", "id": f"group:{group.id}", "chat_id": None, "href": f"/teams/group/{group.id}",
                     "title": group.title or None, "started_at": group.approved_at or group.created_at,
                     "state": "waiting" if waiting else "running", "note": STATUS_LABEL[group.status]})
    return rows


def _routes(user_id: str) -> list[dict]:
    from open_webui.models.auto_routes import AutoRoutes

    rows = []
    for route in AutoRoutes.active_for_user(user_id, since=int(time.time()) - AUTO_STALE_SECONDS):
        question = str(((route.get("data") or {}).get("input") or {}).get("question") or "")
        origin = (route.get("data") or {}).get("origin") or {}
        rows.append({"kind": "auto", "id": route["id"], "chat_id": origin.get("chatId"),
                     "source": _origin_platform((route.get("data") or {}).get("remote")),
                     "href": f"/c/{origin['chatId']}" if origin.get("chatId") else f"/auto?request={route['id']}",
                     "title": " ".join(question.split())[:80] or None,
                     "started_at": route["created_at"], "state": "running"})
    return rows


def _studio(user_id: str) -> list[dict]:
    from open_webui.routers.images import active_image_runs

    return [{"kind": "image", "id": f"studio:{run['id']}", "chat_id": None,
             "href": "/workspace/images?tab=workbench", "title": run.get("prompt") or None,
             "started_at": run.get("started_at") or time.time(), "state": "running"}
            for run in active_image_runs(user_id)]


def _video_note(task: dict) -> str:
    pause = task.get("pause")
    if task["state"] == "background" and isinstance(pause, dict):
        shown = str(pause.get("resumeAt") or "")
        return f"等额度重置，约 {shown} 自动接着做" if shown else "等额度重置后自动接着做"
    if task["state"] == "background":
        return "后台制作中"
    return "增强需求中" if task["prep"] == "running" else "制作中"


def _video_studio(user_id: str) -> list[dict]:
    """Video tasks as the workbench reads them: the brief waiting for its 提示词增强, and a runner
    between progress reports (a restart forgets the reports until the next one comes)."""
    from open_webui.utils.video_tasks import list_tasks, inbox_stop_ref

    return [{"kind": "video", "id": task["chatId"], "chat_id": task["chatId"],
             "href": f"/c/{task['chatId']}", "title": task["title"],
             "stop_ref": inbox_stop_ref(task, user_id),
             "started_at": task["startedAt"], "state": "running",
             "note": _video_note(task)}
            for task in list_tasks(user_id, limit=VIDEO_LIMIT, since=int(time.time()) - VIDEO_WINDOW_SECONDS)
            if task["state"] in ("running", "background")]


def list_work(user_id: str, hermes_chat_ids: set[str]) -> list[dict]:
    """Everything above, oldest first. ``hermes_chat_ids``: chats the Hermes rows already show."""
    rows: list[dict] = []
    for part in (_desks, _teams, _groups, _routes, _studio, _video_studio):
        try:
            rows.extend(part(user_id))
        except Exception:
            log.debug("运行中: %s unavailable", part.__name__, exc_info=True)
    # a chat that handed its message on shows the work it handed on, not itself
    skip = set(hermes_chat_ids) | {row["chat_id"] for row in rows if row.get("chat_id")}
    try:
        rows.extend(_chat_replies(user_id, skip))
    except Exception:
        log.debug("运行中: chat replies unavailable", exc_info=True)
    # chats are known by their title (精答 / 讨论 by their question until they have one)
    try:
        titles = _titles({row["id"] for row in rows if row["kind"] in ("chat", "image", "answer", "discuss")
                          and row.get("chat_id") == row["id"]})
    except Exception:
        titles = {}
    for row in rows:
        row["title"] = titles.get(row["id"]) or row.get("title")
    rows.sort(key=lambda row: row.get("started_at") or 0)
    return rows


def busy_counts() -> dict:
    """Work in this process that a restart would cut short, for everyone: ordinary replies and
    pictures drawn in a chat, 精答, 讨论台, their pictures, image-studio generations, 链接要点 and the
    questions asked on a selection.
    scripts/deploy.sh waits for these to reach zero before it switches releases (GET
    /health/busy). Hermes runs are left out: they carry on in Hermes and are picked up again
    after a restart (hermes_agent.resume_inflight_runs). Each part is counted on its own, so
    one that cannot be read leaves the others."""
    counts = {"replies": 0, "answers": 0, "discussions": 0, "drawings": 0, "studio": 0, "live": 0, "digests": 0,
              "selections": 0}

    def part(name, read):
        try:
            counts[name] = int(read())
        except Exception as e:
            log.debug("busy count %s unavailable: %s", name, e)

    def replies():
        from open_webui.tasks import task_metadata, tasks

        return sum(
            1
            for task_id, meta in list(task_metadata.items())
            if meta.get("blocks_completion", True)
            and meta.get("kind") in (None, "image")
            and task_id in tasks
            and not tasks[task_id].done()
        )

    def desks(kind):
        from open_webui.utils import answer_desk, discussion_room

        return len((answer_desk if kind == "answer" else discussion_room).LIVE)

    def drawings():
        from open_webui.utils.mode_illustrate import DRAWING

        return len(DRAWING)

    def studio():
        from open_webui.routers.images import _image_runs

        return sum(1 for _, run in list(_image_runs.values()) if not run.done())

    def live_calls():
        from open_webui.routers.live import active_session_count

        return active_session_count()

    def digests():
        from open_webui.utils import link_digest

        return link_digest.running()

    def selections():
        from open_webui.utils import selection_answers

        return selection_answers.running()

    part("replies", replies)
    part("answers", lambda: desks("answer"))
    part("discussions", lambda: desks("discuss"))
    part("drawings", drawings)
    part("studio", studio)
    part("live", live_calls)
    part("digests", digests)
    part("selections", selections)
    return {"busy": sum(counts.values()), **counts}
