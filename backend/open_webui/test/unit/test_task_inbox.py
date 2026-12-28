"""Unit tests for the unified Task Inbox (attention / running / ended + cross-channel)."""

import asyncio
import time
import uuid
from types import SimpleNamespace

import pytest

from open_webui.models import agent_teams, auto_routes
from open_webui.models.chats import Chats
from open_webui.utils import (
    hermes_agent,
    hermes_jobs,
    hermes_runner_progress,
    hermes_sessions,
    hermes_unread,
    task_inbox,
    video_tasks,
    work_activity,
)


def test_task_inbox_aggregates_buckets_recovery_and_cross_channel(monkeypatch):
    from open_webui import tasks

    monkeypatch.setattr(tasks, "chat_tasks", {"c-live": ["old", "live"]})
    monkeypatch.setattr(tasks, "task_metadata", {key: {"chat_id": "c-live", "kind": "hermes",
                        "owner_id": "u1", "message_id": key + "-message"} for key in ("old", "live")})
    now = time.time()

    monkeypatch.setattr(
        hermes_agent,
        "list_active_runs",
        lambda uid: [
            {
                "chat_id": "c-approval",
                "run_id": "h1",
                "title": "危险命令审批",
                "started_at": now - 40,
                "steers": 0,
                "awaiting_approval": True,
                "approval": {"command": "rm -rf /tmp/x", "since": now - 10},
            },
            {
                "chat_id": "c-live",
                "run_id": "h2",
                "message_id": "live-message",
                "title": "写周报",
                "started_at": now - 20,
                "steers": 1,
                "awaiting_approval": False,
            },
        ],
    )
    monkeypatch.setattr(
        hermes_runner_progress,
        "list_runner_progress",
        lambda uid, now=None: [
            {
                "run_id": "20261121-180000-aaaa1111",
                "chat_id": "c-bg",
                "agent": "offiagy",
                "status": "running",
                "started_at": now - 100,
                "updated_at": now - 5,
                "step": 7,
                "last_activity": "跑单测",
                "model": "Gemini Example (High)",
                "reasoning_effort": "high",
                "model_source": "config",
                "title": "构建前端",
            }
        ],
    )
    monkeypatch.setattr(
        work_activity,
        "list_work",
        lambda uid, skip: [
            {
                "kind": "team", "id": "t-running", "chat_id": "c-team-wait", "title": "另一个执行", "source": "qq",
                "href": "/teams/t-running", "started_at": now - 100, "state": "running",
            },
            {
                "kind": "team", "id": "t-running", "chat_id": "c-team-wait", "title": "同一执行的镜像",
                "href": "/teams/t-running", "started_at": now - 100, "state": "running",
            },
            {
                "kind": "team",
                "id": "t-wait",
                "chat_id": "c-team-wait",
                "title": "审批计划", "source": "telegram",
                "href": "/teams/t-wait",
                "started_at": now - 50,
                "state": "waiting",
                "note": "等你批准",
            }
        ],
    )
    monkeypatch.setattr(hermes_unread, "list_unread_chat_ids", lambda uid, limit=30: ["c-unread"])
    monkeypatch.setattr(
        task_inbox,
        "_chat_summaries",
        lambda ids, uid: {
            "c-unread": {"title": "后台报告好了", "updated_at": now - 300, "unread_at": now - 120, "source": "web"}
        },
    )
    monkeypatch.setattr(
        agent_teams.AgentTeams,
        "list_for_user",
        lambda uid, limit=25: [
            SimpleNamespace(
                id="t-stopped",
                chat_id="c-t-stop",
                title="中断的协作",
                goal="调研",
                status="running",
                phase="stopped",
                error="手动停止",
                created_at=int(now - 500),
                updated_at=int(now - 400),
                finished_at=int(now - 400),
            ),
            SimpleNamespace(
                id="t-plan-fail",
                chat_id=None,
                title="失败的计划",
                goal="重构",
                status="plan_failed",
                phase=None,
                error="超时",
                created_at=int(now - 600),
                updated_at=int(now - 550),
                finished_at=None,
            ),
        ],
    )
    monkeypatch.setattr(
        video_tasks,
        "task_page",
        lambda uid, limit, **kwargs: {"next": None, "items": [
            {
                "chatId": "c-vid-reply",
                "title": "待确认分镜",
                "state": "replied",
                "now": "已回复，待确认",
                "startedAt": int(now - 200),
                "endedAt": int(now - 150),
            },
            # a runner ran out partway: another runner can take it over
            {"chatId": "c-vid-takeover", "title": "做到一半", "state": "failed", "now": "额度不够，没有启动",
             "startedAt": int(now - 300), "endedAt": int(now - 250),
             "takeover": {"reason": "failed", "resume": False, "targets": [{"key": "codex", "label": "codex"}]}},
            {"chatId": "c-vid-prep", "title": "增强失败", "state": "failed", "now": "增强需求失败",
             "startedAt": int(now - 320), "endedAt": int(now - 260), "takeover": None},
        ]},
    )
    monkeypatch.setattr(Chats, "page_chats_with_meta_key", lambda *a, **k: ([], False))
    monkeypatch.setattr(auto_routes.AutoRoutes, "page", lambda *a, **k: [])

    async def fake_list_sessions(req, user, *, source, limit=12, offset=0):
        if source == "telegram":
            return {
                "sessions": [
                    {
                        "id": "tg-yesterday",
                        "source": "telegram",
                        "title": "昨天 Telegram 任务",
                        "preview": "帮我看下 HaloWebUI",
                        "message_count": 4,
                        "last_active": now - 3600,
                        "imported": False,
                    }
                ]
            }
        return {"sessions": []}

    async def fake_runner_stats(req, user, days=7):
        return {
            "days": days,
            "runs": [
                {
                    "run_id": "20261120-210000-bbbb2222",
                    "agent": "offiagy",
                    "status": "question",
                    "origin": "telegram",
                    "project": "HaloWebUI",
                    "title": "TG 问我确认方案",
                    "started_at": now - 7200,
                    "ended_at": now - 7000,
                },
                {
                    "run_id": "20261120-200000-cccc3333",
                    "agent": "reclaude",
                    "status": "ok",
                    "origin": "telegram",
                    "project": "HaloWebUI",
                    "title": "TG 已完成修补",
                    "started_at": now - 9000,
                    "ended_at": now - 8500,
                },
            ],
        }

    monkeypatch.setattr(hermes_sessions, "list_sessions", fake_list_sessions)
    monkeypatch.setattr(hermes_jobs, "runner_stats", fake_runner_stats)

    user = SimpleNamespace(id="u1", role="admin")
    result = asyncio.run(task_inbox.get_task_inbox(SimpleNamespace(), user, days=7))

    att_ids = [i["id"] for i in result["attention"]]
    assert "hermes:c-approval" in att_ids
    assert att_ids.count("team:t-wait") == 1
    assert [r["href"] for r in result["running"] if r["id"] == "team:t-running"] == ["/teams/t-running"]
    assert next(r for r in result["attention"] if r["id"] == "team:t-wait")["source"] == "telegram"
    assert next(r for r in result["running"] if r["id"] == "team:t-running")["source"] == "qqbot"
    assert "video:c-vid-reply" in att_ids
    assert "runner-stat:20261120-210000-bbbb2222" in att_ids

    run_ids = [i["id"] for i in result["running"]]
    assert next(row for row in result["running"] if row["id"] == "hermes:c-live")["stop_ref"] == "live"
    assert next(row for row in result["attention"] if row["id"] == "hermes:c-approval")["stop_ref"] is None
    assert "runner:20261121-180000-aaaa1111" in run_ids
    runner = next(row for row in result["running"] if row["id"] == "runner:20261121-180000-aaaa1111")
    assert runner["model"] == "Gemini Example (High)"
    assert runner["reasoning_effort"] == "high" and runner["model_source"] == "config"

    ended_by_id = {i["id"]: i for i in result["ended"]}
    # Unread item is sorted first in ended
    assert result["ended"][0]["id"] == "unread:c-unread"
    assert result["ended"][0]["unread"] is True
    # a stopped team goes on from what is not done, on its page; one without a plan is started again with its goal
    assert ended_by_id["team:t-stopped"]["recovery"] == "continue"
    assert ended_by_id["team:t-stopped"]["restart_href"] is None and ended_by_id["team:t-stopped"]["href"] == "/teams/t-stopped"
    assert ended_by_id["team:t-plan-fail"]["recovery"] == "restart"
    assert ended_by_id["team:t-plan-fail"]["restart_href"] == "/teams?again=t-plan-fail"
    assert ended_by_id["video:c-vid-takeover"]["recovery"] == "continue"
    assert ended_by_id["video:c-vid-prep"]["recovery"] == "restart"
    # Cross-channel Telegram session & runner run both appear
    assert ended_by_id["session:tg-yesterday"]["source"] == "telegram"
    assert ended_by_id["session:tg-yesterday"]["imported"] is False
    assert ended_by_id["runner-stat:20261120-200000-cccc3333"]["source"] == "telegram"


def test_collaborations_keep_their_public_origin_through_finish(monkeypatch):
    row = dict(id="telegram-team", title="题目", chat_id="web-origin", status="plan_ready", phase=None,
               created_at=1, approved_at=None, meta={"origin": {"platform": "telegram", "chat_id": "not-public"}})
    monkeypatch.setattr(agent_teams.AgentTeams, "list_working_for_user",
                        lambda *_: [SimpleNamespace(**row)])
    monkeypatch.setattr(agent_teams.AgentTeams, "list_finishing_for_user", lambda *_: [])
    assert work_activity._teams("u1")[0]["source"] == "telegram"
    row.update(status="running", phase="attention", meta={"origin": {"platform": "qqbot", "chat_id": "not-public"}})
    assert work_activity._teams("u1")[0]["source"] == "qqbot"
    row.update(phase="completed")
    monkeypatch.setattr(agent_teams.AgentTeams, "list_working_for_user", lambda *_: [])
    monkeypatch.setattr(agent_teams.AgentTeams, "list_finishing_for_user", lambda *_: [SimpleNamespace(**row)])
    finishing, = work_activity._teams("u1")
    assert finishing["source"] == "qqbot" and "not-public" not in str(finishing)


def test_task_inbox_degrades_gracefully_when_hermes_fails(monkeypatch):
    monkeypatch.setattr(hermes_agent, "list_active_runs", lambda uid: [])
    monkeypatch.setattr(hermes_runner_progress, "list_runner_progress", lambda uid, now=None: [])
    monkeypatch.setattr(work_activity, "list_work", lambda uid, skip: [])
    monkeypatch.setattr(hermes_unread, "list_unread_chat_ids", lambda uid, limit=30: [])
    monkeypatch.setattr(agent_teams.AgentTeams, "list_for_user", lambda uid, limit=25: [])
    monkeypatch.setattr(video_tasks, "task_page", lambda *a, **kw: {"items": [], "next": None})
    monkeypatch.setattr(Chats, "page_chats_with_meta_key", lambda *a, **k: ([], False))
    monkeypatch.setattr(auto_routes.AutoRoutes, "page", lambda *a, **k: [])

    async def boom(*a, **k):
        raise RuntimeError("hermes offline")

    monkeypatch.setattr(hermes_sessions, "list_sessions", boom)
    monkeypatch.setattr(hermes_jobs, "runner_stats", boom)

    result = asyncio.run(task_inbox.get_task_inbox(SimpleNamespace(), SimpleNamespace(id="u1", role="user")))
    assert result["counts"] == {"attention": 0, "running": 0, "ended": 0}
    assert result["source_status"] == {
        "telegram": "unavailable", "qqbot": "unavailable", "runner": "not_applicable"
    }


def test_task_inbox_excludes_superseded_question_chains_stale_running_and_formats_answer_summary(monkeypatch):
    now = time.time()

    monkeypatch.setattr(hermes_agent, "list_active_runs", lambda uid: [])
    monkeypatch.setattr(hermes_runner_progress, "list_runner_progress", lambda uid, now=None: [])
    monkeypatch.setattr(work_activity, "list_work", lambda uid, skip: [])
    monkeypatch.setattr(hermes_unread, "list_unread_chat_ids", lambda uid, limit=30: [])
    monkeypatch.setattr(agent_teams.AgentTeams, "list_for_user", lambda uid, limit=25: [])
    monkeypatch.setattr(video_tasks, "task_page", lambda *a, **kw: {"items": [], "next": None})
    monkeypatch.setattr(auto_routes.AutoRoutes, "page", lambda *a, **k: [])
    monkeypatch.setattr(task_inbox, "_load_dismissed", lambda uid, now: {})

    def fake_meta_pages(user_id, meta_key, limit=12):
        if meta_key == "answer_desk":
            return (
                [
                    {
                        "id": "ans-1",
                        "title": "多模型讨论机制",
                        "updated_at": int(now - 60),
                        "meta": {
                            "answer_desk": {
                                "status": "done",
                                "assistant": {"id": "a1", "name": "AI模型专家", "emoji": "🔍", "action": "use"},
                            }
                        },
                    },
                    # a 深度研究 whose questions nobody confirmed yet, and one a restart cut off
                    {
                        "id": "deep-1",
                        "title": "家用储能",
                        "updated_at": int(now - 90),
                        "meta": {"answer_desk": {"status": "confirming", "question": "家用储能值不值得装", "deep": {"questions": 5}}},
                    },
                    {
                        "id": "deep-2",
                        "title": "城市露营",
                        "updated_at": int(now - 95),
                        "meta": {"answer_desk": {"status": "planning", "question": "城市露营", "deep": {"questions": 0}}},
                    },
                ],
                False,
            )
        return [], False

    monkeypatch.setattr(Chats, "page_chats_with_meta_key", fake_meta_pages)

    async def fake_list_sessions(req, user, *, source, limit=12, offset=0):
        return {"sessions": []}

    async def fake_runner_stats(req, user, days=7):
        return {
            "days": days,
            "runs": [
                # Real-world chain: question -> answered -> stopped -> final success
                {
                    "run_id": "20261121-132628-a4a5d7ff",
                    "agent": "officlaude",
                    "status": "question",
                    "origin": "telegram",
                    "parent_run": "",
                    "title": "新增 offiagy 官方登录",
                    "started_at": now - 7200,
                    "ended_at": now - 7000,
                },
                {
                    "run_id": "20261121-132628-a4a5d7ff-a1",
                    "agent": "officlaude",
                    "status": "success",
                    "origin": "telegram",
                    "parent_run": "20261121-132628-a4a5d7ff",
                    "title": "继续",
                    "started_at": now - 6800,
                    "ended_at": now - 6000,
                },
                # Unanswered question (leaf) must still stay in attention
                {
                    "run_id": "20261121-190000-deadbeef",
                    "agent": "offiagy",
                    "status": "question",
                    "origin": "telegram",
                    "parent_run": "",
                    "title": "确认是否覆盖配置",
                    "started_at": now - 600,
                    "ended_at": now - 500,
                },
                # Stale running (> 6h old, no active progress) must NOT stay in running
                {
                    "run_id": "20261120-010000-11112222",
                    "agent": "codex",
                    "status": "running",
                    "origin": "telegram",
                    "parent_run": "",
                    "title": "崩溃遗留的旧任务",
                    "started_at": now - (task_inbox.STALE_RUNNER_SECONDS + 600),
                    "ended_at": None,
                },
            ],
        }

    monkeypatch.setattr(hermes_sessions, "list_sessions", fake_list_sessions)
    monkeypatch.setattr(hermes_jobs, "runner_stats", fake_runner_stats)

    result = asyncio.run(task_inbox.get_task_inbox(SimpleNamespace(), SimpleNamespace(id="u1", role="admin"), days=7))

    # Superseded question is gone from attention; only the leaf unanswered question remains,
    # and the 深度研究 that waits for its questions to be confirmed
    assert {i["id"] for i in result["attention"]} == {"answer:deep-1", "runner-stat:20261121-190000-deadbeef"}
    assert {i["id"]: i["status_label"] for i in result["attention"]}["answer:deep-1"] == "等你确认小问题"
    # Stale running is gone from running
    assert result["running"] == []

    ended_by_id = {i["id"]: i for i in result["ended"]}
    # Chain head succeeded and inherited parent's real title instead of bare "继续"
    assert "runner-stat:20261121-132628-a4a5d7ff" not in ended_by_id
    assert ended_by_id["runner-stat:20261121-132628-a4a5d7ff-a1"]["title"] == "新增 offiagy 官方登录"
    assert ended_by_id["runner-stat:20261121-132628-a4a5d7ff-a1"]["status"] == "done"
    # Stale running moved to ended as interrupted
    assert ended_by_id["runner-stat:20261120-010000-11112222"]["status_label"] == "已中断"
    # Answer assistant dict formatted cleanly
    assert ended_by_id["answer:ans-1"]["summary"] == "🔍 AI模型专家"
    assert "answer:deep-1" not in ended_by_id and ended_by_id["answer:deep-2"]["status_label"] == "已中断"


def test_web_question_follows_its_chat_not_the_stale_runner_status(monkeypatch):
    """A question asked in a HaloWebUI chat is the chat's: once the chat is deleted, or its own
    item (a finished video task) already speaks for it, the runner's last "question" is not 等我处理."""
    now = time.time()

    monkeypatch.setattr(hermes_agent, "list_active_runs", lambda uid: [])
    monkeypatch.setattr(hermes_runner_progress, "list_runner_progress", lambda uid, now=None: [])
    monkeypatch.setattr(work_activity, "list_work", lambda uid, skip: [])
    monkeypatch.setattr(hermes_unread, "list_unread_chat_ids", lambda uid, limit=30: [])
    monkeypatch.setattr(agent_teams.AgentTeams, "list_for_user", lambda uid, limit=25: [])
    monkeypatch.setattr(video_tasks, "task_page", lambda *a, **kw: {"next": None, "items": [
        {"chatId": "c-video-done", "title": "成片", "state": "done", "now": "成片已就绪",
         "startedAt": int(now - 900), "endedAt": int(now - 800)},
    ]})
    monkeypatch.setattr(Chats, "page_chats_with_meta_key", lambda *a, **k: ([], False))
    monkeypatch.setattr(auto_routes.AutoRoutes, "page", lambda *a, **k: [])
    monkeypatch.setattr(task_inbox, "_load_dismissed", lambda uid, now: {})
    asked: list = []

    def existing(ids, uid):
        asked.append(sorted(ids))
        return {i for i in ids if i in {"c-live", "c-video-done"}}

    monkeypatch.setattr(Chats, "get_existing_chat_ids_by_user_id", existing)

    async def fake_list_sessions(req, user, *, source, limit=12, offset=0):
        return {"sessions": []}

    def question(rid, origin, chat):
        return {"run_id": rid, "agent": "offiagy", "status": "question", "origin": origin,
                "origin_session_id": chat, "title": rid, "started_at": now - 700, "ended_at": now - 600}

    async def fake_runner_stats(req, user, days=7):
        return {"days": days, "runs": [
            question("deleted", "api_server", "c-deleted"),
            question("video", "api_server", "c-video-done"),
            question("live", "api_server", "c-live"),
            question("tg", "telegram", "tg-session"),
        ]}

    monkeypatch.setattr(hermes_sessions, "list_sessions", fake_list_sessions)
    monkeypatch.setattr(hermes_jobs, "runner_stats", fake_runner_stats)

    result = asyncio.run(task_inbox.get_task_inbox(SimpleNamespace(), SimpleNamespace(id="u1", role="admin"), days=7))

    # The web question opens its chat; the Telegram one is imported from its session.
    assert {i["id"]: i["href"] for i in result["attention"]} == {"runner-stat:live": "/c/c-live", "runner-stat:tg": None}
    assert [i["id"] for i in result["ended"]] == ["video:c-video-done"]
    # the chat the video item already shows is not looked up again
    assert asked == [["c-deleted", "c-live"]]


def test_remove_inbox_item_stops_local_work_and_persists_dismissal(monkeypatch):
    now = time.time()
    stored_info: dict = {}

    class FakeUsers:
        @staticmethod
        def get_user_by_id(uid):
            return SimpleNamespace(id=uid, info=dict(stored_info))

        @staticmethod
        def patch_user_info_by_id(uid, patch):
            stored_info.update(patch)
            return SimpleNamespace(id=uid, info=dict(stored_info))

    from open_webui.models import users as users_mod

    monkeypatch.setattr(users_mod, "Users", FakeUsers)

    stopped_runners = []
    cleared_runners = []

    monkeypatch.setattr(
        hermes_runner_progress,
        "get_runner_progress",
        lambda rid: {"run_id": rid, "user_id": "u1", "chat_id": "c-bg", "agent": "offiagy"}
        if rid == "20261121-180000-aaaa1111"
        else None,
    )

    async def fake_stop_bg(req, user, rid):
        stopped_runners.append(rid)
        return {"stopped": True}

    monkeypatch.setattr(hermes_sessions, "stop_background_runner", fake_stop_bg)
    monkeypatch.setattr(hermes_runner_progress, "clear_runner_progress", lambda rid: cleared_runners.append(rid))

    user = SimpleNamespace(id="u1", role="admin", name="Ace")
    res_web = asyncio.run(
        task_inbox.remove_inbox_item(
            SimpleNamespace(),
            user,
            item_id="runner:20261121-180000-aaaa1111",
            kind="runner",
            chat_id="c-bg",
            run_id="20261121-180000-aaaa1111",
        )
    )
    assert res_web["stopped"] is True
    assert res_web["dismissed"] is True
    assert res_web["cross_channel"] is False
    assert stopped_runners == ["20261121-180000-aaaa1111"]
    assert cleared_runners == ["20261121-180000-aaaa1111"]

    # Cross-channel runner-stat cannot be killed locally -> dismissed cleanly with cross_channel=True
    res_tg = asyncio.run(
        task_inbox.remove_inbox_item(
            SimpleNamespace(),
            user,
            item_id="runner-stat:20261121-195302-40ec49c5",
            kind="runner",
            run_id="20261121-195302-40ec49c5",
        )
    )
    assert res_tg["stopped"] is False
    assert res_tg["dismissed"] is True
    assert res_tg["cross_channel"] is True

    # Dismissed items are filtered out on subsequent get_task_inbox
    monkeypatch.setattr(hermes_agent, "list_active_runs", lambda uid: [])
    monkeypatch.setattr(hermes_runner_progress, "list_runner_progress", lambda uid, now=None: [])
    monkeypatch.setattr(work_activity, "list_work", lambda uid, skip: [])
    monkeypatch.setattr(hermes_unread, "list_unread_chat_ids", lambda uid, limit=30: [])
    monkeypatch.setattr(agent_teams.AgentTeams, "list_for_user", lambda uid, limit=25: [])
    monkeypatch.setattr(video_tasks, "task_page", lambda *a, **kw: {"items": [], "next": None})
    monkeypatch.setattr(Chats, "page_chats_with_meta_key", lambda *a, **k: ([], False))
    monkeypatch.setattr(auto_routes.AutoRoutes, "page", lambda *a, **k: [])

    async def empty_sessions(*a, **k):
        return {"sessions": []}

    async def tg_running_stats(*a, **k):
        return {
            "days": 7,
            "runs": [
                {
                    "run_id": "20261121-195302-40ec49c5",
                    "agent": "offiagy",
                    "status": "running",
                    "origin": "telegram",
                    "parent_run": "",
                    "title": "不想继续的任务",
                    "started_at": now - 60,
                    "ended_at": None,
                }
            ],
        }

    monkeypatch.setattr(hermes_sessions, "list_sessions", empty_sessions)
    monkeypatch.setattr(hermes_jobs, "runner_stats", tg_running_stats)

    inbox = asyncio.run(task_inbox.get_task_inbox(SimpleNamespace(), user, days=7))
    assert inbox["running"] == []
    assert inbox["counts"]["running"] == 0

    # Chat-keyed dismissal hides the old turn, but allows a newer turn in the same chat to appear
    dismissed_map = {"hermes:c-reuse": now - 10}
    assert task_inbox._is_dismissed({"id": "hermes:c-reuse", "timestamp": now - 30}, dismissed_map) is True
    assert task_inbox._is_dismissed({"id": "hermes:c-reuse", "timestamp": now + 60}, dismissed_map) is False


def test_task_inbox_cross_channel_runner_opens_its_session_and_shows_live_progress(monkeypatch):
    now = time.time()

    monkeypatch.setattr(hermes_agent, "list_active_runs", lambda uid: [])
    monkeypatch.setattr(hermes_runner_progress, "list_runner_progress", lambda uid, now=None: [])
    monkeypatch.setattr(work_activity, "list_work", lambda uid, skip: [])
    monkeypatch.setattr(hermes_unread, "list_unread_chat_ids", lambda uid, limit=30: [])
    monkeypatch.setattr(agent_teams.AgentTeams, "list_for_user", lambda uid, limit=25: [])
    monkeypatch.setattr(video_tasks, "task_page", lambda *a, **kw: {"items": [], "next": None})
    monkeypatch.setattr(auto_routes.AutoRoutes, "page", lambda *a, **k: [])
    monkeypatch.setattr(Chats, "page_chats_with_meta_key", lambda *a, **k: ([], False))
    monkeypatch.setattr(task_inbox, "_load_dismissed", lambda uid, now: {})

    async def fake_list_sessions(req, user, *, source, limit=12, offset=0):
        return {"sessions": []}

    def run(rid, **fields):
        return {"run_id": rid, "agent": "officlaude", "origin": "telegram", "parent_run": "",
                "title": f"任务 {rid}", "started_at": now - 900, "ended_at": None, "project": "HaloWebUI",
                "origin_session_id": "20261206_203339_a2435e94", **fields}

    async def fake_runner_stats(req, user, days=7):
        return {"days": days, "runs": [
            run("r-live", status="running", progress={
                "state": "running", "step": 42, "activity": "正在改收件箱", "quiet_s": 30}),
            run("r-stuck", status="running", progress={
                "state": "running", "step": 7, "activity": "", "quiet_s": 900}),
            run("r-parked", status="error", ended_at=now - 60, progress={
                "state": "waiting_quota", "until": "23:30"}),
            # Hermes reports progress None: the runner is gone though meta still says running
            run("r-dead", status="running", progress=None),
            run("r-done", status="success", ended_at=now - 30, progress=None),
            run("r-cron", status="success", ended_at=now - 30, progress=None,
                origin_session_id="cron_abc_20261206_101500"),
            run("r-web", status="success", ended_at=now - 30, progress=None, origin="api_server"),
        ]}

    monkeypatch.setattr(hermes_sessions, "list_sessions", fake_list_sessions)
    monkeypatch.setattr(hermes_jobs, "runner_stats", fake_runner_stats)
    seeded = []
    monkeypatch.setattr(hermes_runner_progress, "record_runner_progress", lambda **kw: seeded.append(kw))

    result = asyncio.run(task_inbox.get_task_inbox(SimpleNamespace(), SimpleNamespace(id="u1", role="admin"), days=7))
    # The imported conversation's progress bar gets the live runs at once
    by_run = {kw["run_id"]: kw for kw in seeded}
    assert set(by_run) == {"r-live", "r-stuck", "r-parked"}
    assert by_run["r-live"]["chat_id"] == "20261206_203339_a2435e94"
    assert by_run["r-live"]["step"] == 42 and by_run["r-live"]["last_activity"] == "正在改收件箱"
    running = {i["run_id"]: i for i in result["running"]}
    ended = {i["run_id"]: i for i in result["ended"]}

    assert set(running) == {"r-live", "r-stuck", "r-parked"}
    live = running["r-live"]
    assert live["session_id"] == "20261206_203339_a2435e94" and live["href"] is None
    assert live["status_label"] == "officlaude运行中"
    assert live["summary"] == "已运行 15 分钟 · 第 42 步 · HaloWebUI"
    assert live["activity"] == "正在改收件箱"
    assert "⚠️ 15 分钟没有新进度" in running["r-stuck"]["summary"]
    assert running["r-parked"]["status_label"] == "officlaude 额度用完，等待续跑"
    assert "约 23:30 自动接着跑" in running["r-parked"]["summary"]

    assert ended["r-dead"]["status_label"] == "已中断"
    assert ended["r-done"]["session_id"] == "20261206_203339_a2435e94"
    assert ended["r-cron"]["session_id"] is None
    assert "r-web" not in ended


def test_a_slow_runner_scan_does_not_blank_the_telegram_list(monkeypatch):
    now = time.time()
    monkeypatch.setattr(hermes_agent, "list_active_runs", lambda uid: [])
    monkeypatch.setattr(hermes_runner_progress, "list_runner_progress", lambda uid, now=None: [])
    monkeypatch.setattr(work_activity, "list_work", lambda uid, skip: [])
    monkeypatch.setattr(hermes_unread, "list_unread_chat_ids", lambda uid, limit=30: [])
    monkeypatch.setattr(agent_teams.AgentTeams, "list_for_user", lambda uid, limit=25: [])
    monkeypatch.setattr(video_tasks, "task_page", lambda *a, **kw: {"items": [], "next": None})
    monkeypatch.setattr(Chats, "page_chats_with_meta_key", lambda *a, **k: ([], False))
    monkeypatch.setattr(auto_routes.AutoRoutes, "page", lambda *a, **k: [])
    monkeypatch.setattr(task_inbox, "_load_dismissed", lambda uid, now: {})
    monkeypatch.setattr(task_inbox, "UPSTREAM_TIMEOUT_SECONDS", 0.2)

    async def fake_list_sessions(req, user, *, source, limit=12, offset=0):
        if source != "telegram":
            return {"sessions": []}
        return {"sessions": [{"id": "tg-1", "source": "telegram", "title": "TG 任务", "preview": "",
                              "message_count": 2, "last_active": now - 60, "imported": False}]}

    async def slow_runner_stats(req, user, days=7):
        await asyncio.sleep(2)
        return {"runs": []}

    monkeypatch.setattr(hermes_sessions, "list_sessions", fake_list_sessions)
    monkeypatch.setattr(hermes_jobs, "runner_stats", slow_runner_stats)

    started = time.monotonic()
    result = asyncio.run(task_inbox.get_task_inbox(SimpleNamespace(), SimpleNamespace(id="u1", role="admin")))
    assert time.monotonic() - started < 1.5
    assert "session:tg-1" in [i["id"] for i in result["ended"]]


def test_a_runner_that_could_not_be_stopped_is_not_reported_stopped(monkeypatch):
    stored_info: dict = {}

    class FakeUsers:
        @staticmethod
        def get_user_by_id(uid):
            return SimpleNamespace(id=uid, info=dict(stored_info))

        @staticmethod
        def patch_user_info_by_id(uid, patch):
            stored_info.update(patch)
            return SimpleNamespace(id=uid, info=dict(stored_info))

    from open_webui.models import users as users_mod

    monkeypatch.setattr(users_mod, "Users", FakeUsers)
    monkeypatch.setattr(hermes_runner_progress, "get_runner_progress",
                        lambda rid: {"run_id": rid, "user_id": "u1", "chat_id": "c-bg", "agent": "offiagy"})

    async def failing_stop(req, user, rid):
        raise RuntimeError("hermes unreachable")

    cleared = []
    monkeypatch.setattr(hermes_sessions, "stop_background_runner", failing_stop)
    monkeypatch.setattr(hermes_runner_progress, "clear_runner_progress", lambda rid: cleared.append(rid))
    res = asyncio.run(task_inbox.remove_inbox_item(
        SimpleNamespace(), SimpleNamespace(id="u1", role="admin", name="Ace"),
        item_id="runner:20261207-120000-dddd4444", kind="runner", chat_id="c-bg",
        run_id="20261207-120000-dddd4444"))
    assert res["stopped"] is False
    assert res["stop_failed"] is True
    assert cleared == []  # its progress (the chat banner) stays


def test_a_team_or_route_started_from_telegram_is_labelled_telegram():
    assert task_inbox._remote_source({"platform": "telegram", "chat_id": "1"}) == "telegram"
    assert task_inbox._remote_source({"platform": "qqbot"}) == "qqbot"
    assert task_inbox._remote_source(None) == "web"
    assert task_inbox._remote_source({}) == "web"


def test_inbox_http_keeps_healthy_sources_and_recovers(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.routers import hermes
    from open_webui.utils.auth import get_verified_user

    app = FastAPI()
    app.include_router(hermes.router, prefix="/api/v1/hermes")
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id="inbox-test", role="admin")
    async def empty_local(*args):
        return [], [], [], set()

    monkeypatch.setattr(task_inbox, "_collect_local", empty_local)
    monkeypatch.setattr(task_inbox, "_load_dismissed", lambda *args: {})
    monkeypatch.setattr(task_inbox, "UPSTREAM_TIMEOUT_SECONDS", 0.05)
    status = "timeout"

    async def sessions(*args, source, **kwargs):
        if source == "telegram":
            if status == "timeout":
                await asyncio.sleep(5)
            if status == "malformed":
                return {}
            if status == "not_configured":
                raise hermes_sessions.HermesNotConfigured(422, "not configured")
        elif status == "timeout":
            return {"sessions": [{"id": "qq-task", "source": "qqbot", "last_active": time.time()}]}
        return {"sessions": []}

    async def runners(*args, **kwargs):
        if status == "timeout":
            raise RuntimeError("upstream-internal-debug-detail")
        return {"runs": []}

    monkeypatch.setattr(hermes_sessions, "list_sessions", sessions)
    monkeypatch.setattr(hermes_jobs, "runner_stats", runners)
    with TestClient(app) as client:
        url = "/api/v1/hermes/inbox?days=7"
        response = client.get(url)
        assert response.status_code == 200
        assert "upstream-internal-debug-detail" not in response.text
        body = response.json()
        assert body["source_status"] == {"telegram": "unavailable", "qqbot": "ok", "runner": "unavailable"}
        assert [item["id"] for item in body["ended"]] == ["session:qq-task"]
        assert body["counts"] == {"attention": 0, "running": 0, "ended": 1}
        status = "not_configured"
        assert client.get(url).json()["source_status"]["telegram"] == "not_configured"
        status = "malformed"
        assert client.get(url).json()["source_status"]["telegram"] == "unavailable"
        status = "ok"
        recovered = client.get(url).json()
        assert recovered["source_status"] == dict.fromkeys(("telegram", "qqbot", "runner"), "ok")
        assert recovered["counts"] == {"attention": 0, "running": 0, "ended": 0}


def test_inbox_stop_and_hide_http(monkeypatch):
    """An unavailable/partial Hermes can never dismiss a live team, even for old clients."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.routers import hermes
    from open_webui.utils import agent_teams as service
    from open_webui.utils.auth import get_verified_user

    app = FastAPI()
    app.include_router(hermes.router)
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id="owner", name="local")
    team = SimpleNamespace(id="team1", user_id="owner", phase="running", status="running", finished_at=None)
    response = {"state": "stopped"}  # dispatch-only legacy plugin receipt
    fail = False
    calls, updates, hidden = [], [], []

    def get(tid, uid):
        return team if (tid, uid) == ("team1", "owner") else None

    def update(tid, uid, **fields):
        updates.append(fields)
        for f in ("phase", "status"):
            if f in fields:
                setattr(team, f, fields[f])
        return team

    async def target(*args):
        return object()

    async def control(cfg, method, path, **kwargs):
        calls.append(path)
        if fail:
            raise TimeoutError()
        return response

    monkeypatch.setattr(service, "hermes_call", control)
    monkeypatch.setattr(service, "hermes_target", target)
    monkeypatch.setattr(agent_teams.AgentTeams, "get", get)
    monkeypatch.setattr(agent_teams.AgentTeams, "update", update)
    monkeypatch.setattr(task_inbox, "_save_dismissed", lambda u, keys, now: hidden.append(keys) or True)
    with TestClient(app) as client:
        def act(action, id="team:team1"):
            return client.post("/inbox/action", json={"id": id, "action": action}).json()

        for fail, response in [
            (True, {}), (False, {"state": "stopped"}),
            (False, {"state": "stopped", "stop_confirmed": False, "unconfirmed_tasks": [{"task_id": "x"}]}),
        ]:
            result = act("stop")
            assert result["outcome"] == "unconfirmed" and not result["stopped"] and not result["dismissed"]
            assert client.post("/inbox/remove", json={"id": "team:team1"}).status_code == 409
        assert not hidden and not updates
        request_count = len(calls)
        assert act("stop", "team:unowned")["outcome"] == "unconfirmed"
        assert act("hide")["dismissed"]
        assert hidden == [["team:team1"]] and len(calls) == request_count and not updates
        response = {"state": "stopped", "stop_confirmed": True}
        assert act("stop")["outcome"] == "stopped"
        assert updates[-1]["phase"] == "stopped" and len(hidden) == 1
        team.phase = "completed"
        assert act("stop")["outcome"] == "ended"
        assert len(calls) == request_count + 1
        team.status, team.phase = "plan_ready", None
        assert act("stop")["outcome"] == "stopped"
        assert updates[-1]["status"] == "cancelled" and len(calls) == request_count + 1


@pytest.mark.parametrize("kind", ["chat", "image", "hermes"])
def test_inbox_card_only_stops_its_own_reply(monkeypatch, kind):
    from open_webui import tasks

    owner = SimpleNamespace(id="owner")
    monkeypatch.setattr(task_inbox, "_save_dismissed", lambda *args: pytest.fail("stop must not hide"))

    async def check():
        def start(message):
            return tasks.create_task(asyncio.Event().wait(), id="chat-c", owner_id=owner.id,
                                     message_id=message, kind=None if kind == "chat" else kind)

        def card(message):
            if kind == "hermes":
                return tasks.hermes_task_for_message(owner.id, "chat-c", message)
            return work_activity._chat_replies(owner.id, set())[0]["stop_ref"]

        async def stop(ref, uid=owner.id, chat="chat-c", prefix=kind):
            return await task_inbox.remove_inbox_item(None, SimpleNamespace(id=uid), item_id=f"{prefix}:{chat}",
                                                     action="stop", stop_ref=ref)

        old_id, old_task = start("first")
        old_ref = card("first")
        assert old_ref == old_id and (await stop(old_ref))["stopped"] and old_task.cancelled()
        new_id, new_task = start("next")
        assert card("next") == new_id != old_ref
        for args in [(old_ref,), (None,), (new_id, "not-owner"), (new_id, owner.id, "not-this-chat"),
                     (new_id, owner.id, "chat-c", "image" if kind != "image" else "chat")]:
            res = await stop(*args)
            assert res["outcome"] == "unconfirmed" and not res["dismissed"]
            assert not new_task.done()
        assert (await stop(new_id))["stopped"] and new_task.cancelled()

    asyncio.run(check())


@pytest.mark.parametrize("kind", ["answer", "discuss"])
def test_desk_ref_bound_to_live_task_not_chat(monkeypatch, kind):
    from unittest.mock import AsyncMock

    from open_webui import tasks
    from open_webui.utils import answer_desk, discussion_room

    module = answer_desk if kind == "answer" else discussion_room
    monkeypatch.setattr(Chats, "get_chat_by_id_and_user_id", lambda *args: SimpleNamespace(meta={}))
    monkeypatch.setattr(module, "LIVE", {})

    async def check():
        saved = []

        def start(run_id):
            state = {"id": run_id, "status": "answering" if kind == "answer" else "running"}
            common = dict(chat_id="c", user_id="u", emit=AsyncMock(), call_model=AsyncMock(),
                          persist=lambda data: saved.append((data["id"], data["status"])))
            # Exercise actual registration and cancellation bookkeeping, without starting inference.
            if kind == "answer":
                live = answer_desk.LiveAnswer(run=state, route=AsyncMock(), **common)
                monkeypatch.setattr(live, "run_all", asyncio.Event().wait)
            else:
                live = discussion_room.LiveDiscussion(ask=state, setup={}, history=[], **common)
                monkeypatch.setattr(live, "run", asyncio.Event().wait)
            module.start_live(live)
            row = next(item for item in work_activity._desks("u") if item["id"] == "c" and item["kind"] == kind)
            ref = row["stop_ref"]
            assert tasks.get_task(ref) is live.task
            return ref, live

        async def stop(ref):
            return await task_inbox.remove_inbox_item(None, SimpleNamespace(id="u"), item_id=f"{kind}:c",
                                                      action="stop", stop_ref=ref)

        old_ref, old_live = start("first")
        assert (await stop(old_ref))["stopped"] and old_live.task.cancelled()

        ref, live = start("next")
        assert ref != old_ref
        assert (await stop(old_ref))["outcome"] == "unconfirmed"
        assert module.LIVE["c"] is live and not live.task.done()
        assert saved == [("first", "stopped")]
        assert (await stop(ref))["stopped"] and live.task.cancelled()
        assert "c" not in module.LIVE
        assert saved == [("first", "stopped"), ("next", "stopped")]

    asyncio.run(check())


def test_video_stop_checks_message_and_exact_task_not_all_chat_tasks(monkeypatch):
    from open_webui import tasks

    user = SimpleNamespace(id="u")
    task = {"state": "running", "messageId": "video", "chatId": "c"}
    monkeypatch.setattr(video_tasks, "get_task", lambda *args: task)
    monkeypatch.setattr(Chats, "get_chat_by_id_and_user_id", lambda *args: SimpleNamespace(meta={"video_task": {"messageId": "video"}}))
    def mark_stopped(*args):
        task["state"] = "stopped"
    monkeypatch.setattr(Chats, "set_chat_meta_value_by_id", mark_stopped)

    async def check():
        other, newer = tasks.create_task(asyncio.Event().wait(), id="c", owner_id="u", kind="hermes", message_id="new")
        vid, video = tasks.create_task(asyncio.Event().wait(), id="c", owner_id="u", kind="hermes", message_id="video")
        assert video_tasks.inbox_stop_ref(task, "u") == vid != other
        async def stop(ref):
            return await task_inbox.remove_inbox_item(None, user, item_id="video:c", action="stop", stop_ref=ref)
        assert (await stop(other))["outcome"] == "unconfirmed"
        assert not newer.done() and not video.done()
        assert (await stop(vid))["stopped"] and video.cancelled() and not newer.done()
        await tasks.stop_task(other)
    asyncio.run(check())


def test_video_stop_does_not_follow_new_runner_or_hide_handoff(monkeypatch):
    user = SimpleNamespace(id="u")
    task = {"state": "background", "runner": {"runId": "first"}, "messageId": "v", "chatId": "c"}
    monkeypatch.setattr(video_tasks, "get_task", lambda *args: task.copy())
    monkeypatch.setattr(Chats, "set_chat_meta_value_by_id", lambda *args: pytest.fail("new runner must stay visible"))
    calls = []
    async def stop_runner(req, usr, rid):
        calls.append(rid)
        task["runner"] = {"runId": "next"}
        return {"stopped": True}

    monkeypatch.setattr(hermes_sessions, "stop_background_runner", stop_runner)
    async def check():
        ref = video_tasks.inbox_stop_ref(task, user.id)
        for _ in range(2):
            res = await task_inbox.remove_inbox_item(None, user, item_id="video:c", action="stop", stop_ref=ref)
            assert res["outcome"] == "unconfirmed" and not res["dismissed"]
        assert calls == ["first"]

    asyncio.run(check())


def test_scoped_stop_transport_and_legacy_compatibility(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from open_webui.routers import hermes
    from open_webui.utils.auth import get_verified_user
    from open_webui import tasks

    app = FastAPI()
    app.include_router(hermes.router)
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id="u")
    monkeypatch.setattr(tasks, "task_metadata", {"live": {"chat_id": "c", "owner_id": "u", "kind": None}})
    calls = []
    async def stop(tid):
        calls.append(tid)
        return {"status": True}
    monkeypatch.setattr(tasks, "stop_task", stop)
    monkeypatch.setattr(task_inbox, "_save_dismissed", lambda *args: True)
    with TestClient(app) as client:
        row = {"id": "chat:c"}
        assert client.post("/inbox/remove", json=row).status_code == 409
        assert client.post("/inbox/action", json={**row, "action": "stop"}).json()["outcome"] == "unconfirmed"
        assert client.post("/inbox/action", json={**row, "action": "hide"}).json()["dismissed"]
        assert client.post("/inbox/stop-instance", json=row).status_code == 422
        assert client.post("/inbox/stop-instance", json={**row, "stop_ref": "stale"}).json()["outcome"] == "unconfirmed"
        assert not calls
        assert client.post("/inbox/stop-instance", json={**row, "stop_ref": "live"}).json()["stopped"]
        assert calls == ["live"]


def test_inbox_does_not_confuse_completed_video_or_detached_drawing_with_stop(monkeypatch):
    from open_webui.utils.mode_illustrate import DRAWING

    user = SimpleNamespace(id="u")
    monkeypatch.setattr(video_tasks, "get_task", lambda *a: {"state": "running"})

    async def completed(*a, **kw):
        return {"state": "done"}

    monkeypatch.setattr(video_tasks, "stop", completed)
    res = asyncio.run(task_inbox.remove_inbox_item(None, user, item_id="video:v", action="stop", stop_ref="stage"))
    assert res["outcome"] == "ended" and not res["stopped"] and not res["dismissed"]
    monkeypatch.setattr(Chats, "get_chat_by_id_and_user_id", lambda *a: SimpleNamespace(meta={}))
    marker = {"kind": "answer", "user_id": "u"}
    monkeypatch.setitem(DRAWING, "c", marker)
    res = asyncio.run(task_inbox.remove_inbox_item(None, user, item_id="answer:c", action="stop"))
    assert res["outcome"] == "unconfirmed" and DRAWING["c"] is marker


def test_ended_window_reads_past_a_single_sources_first_page(monkeypatch):
    from open_webui.models.chats import Chats
    user = SimpleNamespace(id="window-test", role="user")
    stamp = int(time.time())
    records = [{"id": f"entry-{i}", "updated_at": stamp - i, "meta": {"answer_desk": {"status": "done"}}}
               for i in range(85)]

    def page(owner, key, *, limit, before=None):
        if key != "answer_desk":
            return [], False
        offset = stamp - before[0] + 1 if before else 0
        return records[offset:offset + limit], offset + limit < len(records)

    async def offline(*args):
        return [], [], [], {}
    monkeypatch.setattr(task_inbox, "_collect_upstream_hermes", offline)
    monkeypatch.setattr(Chats, "page_chats_with_meta_key", page)
    first = asyncio.run(task_inbox.get_task_inbox(None, user))
    second = asyncio.run(task_inbox.get_task_inbox(None, user, ended_page=2))
    last = asyncio.run(task_inbox.get_task_inbox(None, user, ended_page=3))
    assert len(first["ended"]) == 12 and first["has_more_ended"]
    assert len(second["ended"]) == 80 and second["has_more_ended"]
    assert len(last["ended"]) == 85 and not last["has_more_ended"]
    assert [r["chat_id"] for r in last["ended"]] == [r["id"] for r in records]
    monkeypatch.setattr(task_inbox, "MAX_ENDED_PAGES", 2)
    bounded = asyncio.run(task_inbox.get_task_inbox(None, user, ended_page=2))
    assert bounded["ended_window_full"] and not bounded["has_more_ended"]


def test_older_records_are_offered_only_when_the_window_really_holds_more(monkeypatch):
    """A long history outside the window must not leave a button that loads nothing."""
    from open_webui.models.chats import Chats
    from open_webui.utils import hermes_sessions

    user = SimpleNamespace(id="window-edge", role="user")
    stamp = int(time.time())
    old = stamp - 20 * 86400
    chats = [{"id": f"a{i}", "updated_at": stamp - i if i < 10 else old - i, "meta": {"answer_desk": {"status": "done"}}}
             for i in range(60)]
    sessions = [{"id": f"s{i}", "title": f"s{i}", "last_active": stamp - i if i < 20 else old - i} for i in range(300)]
    calls = []

    def page(owner, key, *, limit, before=None):
        if key != "answer_desk":
            return [], False
        start = next((i + 1 for i, r in enumerate(chats) if before and r["id"] == before[1]), 0)
        return chats[start:start + limit], start + limit < len(chats)

    async def list_sessions(request, user, *, source, limit, offset):
        if source != "telegram":
            return {"sessions": [], "has_more": False, "next_offset": limit}
        calls.append((limit, offset))
        rows = sessions[offset:offset + limit]
        if not offset:
            rows = rows + [{"id": "pin", "title": "pin", "last_active": old, "pinned": True}]
        return {"sessions": rows, "has_more": True, "next_offset": offset + limit}

    monkeypatch.setattr(Chats, "page_chats_with_meta_key", page)
    monkeypatch.setattr(hermes_sessions, "list_sessions", list_sessions)

    first = asyncio.run(task_inbox.get_task_inbox(None, user))
    assert calls == [(12, 0)] and first["has_more_ended"]  # 12 of the 20 recent sessions so far
    second = asyncio.run(task_inbox.get_task_inbox(None, user, ended_page=2))
    assert not second["has_more_ended"]
    ids = {row["chat_id"] for row in second["ended"]} | {row["id"].partition(":")[2] for row in second["ended"]}
    assert {f"a{i}" for i in range(10)} <= ids and {f"s{i}" for i in range(20)} <= ids
    assert "a10" not in ids and "s20" not in ids

    sessions[12:] = [{**row, "last_active": old - i} for i, row in enumerate(sessions[12:])]
    sessions[11]["last_active"] = old
    assert not asyncio.run(task_inbox.get_task_inbox(None, user))["has_more_ended"]


def test_a_failed_route_is_not_crowded_out_by_the_ones_that_went_through():
    import open_webui.config  # noqa: F401  (creates the tables)
    from open_webui.models.auto_routes import AutoRoutes

    owner = uuid.uuid4().hex
    for i in range(12):
        row, _ = AutoRoutes.create(owner, f"k{i}", "f", {"input": {"question": f"q{i}"}})
        assert AutoRoutes.update(row["id"], owner, status="error" if i == 0 else "dispatched")
    found = AutoRoutes.page(owner, limit=11, statuses=("error", "interrupted", "cancelled"))
    assert [row["data"]["input"]["question"] for row in found] == ["q0"]


def test_cross_channel_running_runner_carries_model_and_effort_and_seeds_progress(monkeypatch):
    from open_webui.utils import hermes_jobs, hermes_runner_progress, hermes_sessions

    now = time.time()
    seeded = []

    async def fake_list_sessions(request, user, *, source, limit, offset):
        return {"sessions": [], "has_more": False, "next_offset": limit}

    async def fake_runner_stats(request, user, days=7):
        return {
            "runs": [
                {
                    "run_id": "20261219-181000-tgcodex1",
                    "agent": "codex",
                    "status": "running",
                    "origin": "telegram",
                    "origin_session_id": "20261219_181000_tgsess1",
                    "project": "HaloWebUI",
                    "title": "TG 发起的 Codex 任务",
                    "started_at": now - 90,
                    "progress": {
                        "state": "running",
                        "step": 5,
                        "activity": "正在跑测试",
                        "quiet_s": 4,
                        "model": "gpt-6.3-astra",
                        "reasoning_effort": "high",
                        "model_source": "runtime",
                    },
                },
                {
                    "run_id": "20261219-181100-qqagy111",
                    "agent": "offiagy",
                    "status": "running",
                    "origin": "qqbot",
                    "origin_session_id": "20261219_181100_qqsess1",
                    "project": "HaloWebUI",
                    "title": "QQ 发起的 offiagy 任务",
                    "started_at": now - 40,
                    "progress": {
                        "state": "running",
                        "step": 2,
                        "activity": "查配置",
                        "quiet_s": 2,
                        "model": "gemini-4-neon",
                        "reasoning_effort": "xhigh",
                        "model_source": "config",
                    },
                },
                {
                    "run_id": "20261219-181200-tgqueue1",
                    "agent": "reclaude",
                    "status": "running",
                    "origin": "telegram",
                    "origin_session_id": "20261219_181200_tgsess2",
                    "project": "HaloWebUI",
                    "title": "排队等额度",
                    "started_at": now - 20,
                    "progress": {"state": "queued", "until": "20:00"},
                },
            ]
        }

    def fake_record(**kwargs):
        seeded.append(kwargs)
        return None

    monkeypatch.setattr(hermes_sessions, "list_sessions", fake_list_sessions)
    monkeypatch.setattr(hermes_jobs, "runner_stats", fake_runner_stats)
    monkeypatch.setattr(hermes_runner_progress, "record_runner_progress", fake_record)

    user = SimpleNamespace(id="admin-cross-model", role="admin")
    result = asyncio.run(task_inbox.get_task_inbox(SimpleNamespace(), user, days=7))
    by_id = {row["id"]: row for row in result["running"]}

    tg = by_id["runner-stat:20261219-181000-tgcodex1"]
    assert tg["source"] == "telegram"
    assert tg["model"] == "gpt-6.3-astra"
    assert tg["reasoning_effort"] == "high"
    assert tg["model_source"] == "runtime"

    qq = by_id["runner-stat:20261219-181100-qqagy111"]
    assert qq["source"] == "qqbot"
    assert qq["model"] == "gemini-4-neon"
    assert qq["reasoning_effort"] == "xhigh"
    assert qq["model_source"] == "config"

    queued = by_id["runner-stat:20261219-181200-tgqueue1"]
    assert "model" not in queued

    seeded_by_run = {row["run_id"]: row for row in seeded}
    assert seeded_by_run["20261219-181000-tgcodex1"]["model"] == "gpt-6.3-astra"
    assert seeded_by_run["20261219-181000-tgcodex1"]["reasoning_effort"] == "high"
    assert seeded_by_run["20261219-181100-qqagy111"]["model_source"] == "config"


def _team_row(**kw):
    return SimpleNamespace(**{"id": "t1", "title": "导出功能", "goal": "做导出", "status": "running", "phase": "completed",
                              "error": None, "chat_id": "c1", "created_at": 1, "updated_at": time.time(),
                              "finished_at": time.time(), "meta": {}, **kw})


def _team_history(monkeypatch, *teams):
    """What the history part of the inbox makes of these finished teams: (attention, ended)."""
    monkeypatch.setattr(hermes_unread, "list_unread_chat_ids", lambda uid, limit=30: [])
    monkeypatch.setattr(agent_teams.AgentTeams, "list_for_user", lambda uid, limit=25: list(teams))
    monkeypatch.setattr(video_tasks, "task_page", lambda *a, **kw: {"items": [], "next": None})
    monkeypatch.setattr(auto_routes.AutoRoutes, "page", lambda *a, **k: [])
    monkeypatch.setattr(Chats, "page_chats_with_meta_key", lambda *a, **k: ([], False))
    attention, ended = [], []
    history = SimpleNamespace(page=1, limit=25, more=False, sample=lambda rows, limit: rows[:limit])
    task_inbox._collect_history("u1", time.time() - 86400, time.time(), history, lambda *_: True, attention, ended)
    return attention, ended


@pytest.mark.parametrize(("state", "label", "todo"), [
    ("held", "发布被扣下，等你决定", "让团队补上"), ("failed", "发布没成功，等你处理", "重试发布"),
    ("interrupted", "发布中断了，等你处理", "恢复发布")])
def test_a_finished_team_whose_release_waits_is_the_users_to_decide(monkeypatch, state, label, todo):
    held = _team_row(meta={"progress": {"done": 2, "total": 2, "release": {"state": state, "label": label, "reason": "导出按钮没做到"}}})
    attention, ended = _team_history(monkeypatch, held, _team_row(id="t2", meta={"progress": {"done": 2, "total": 2}}))
    assert [(i["id"], i["bucket"], i["status_label"]) for i in attention] == [("team:t1", "attention", label)]
    assert "导出按钮没做到" in attention[0]["summary"] and todo in attention[0]["summary"]
    assert [(i["id"], i["status_label"]) for i in ended] == [("team:t2", "已完成")]
