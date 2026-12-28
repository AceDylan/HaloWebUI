"""协作台「再来一次」与定时 (utils/team_repeat.py, the routes in routers/teams.py)."""

import asyncio
import os
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

_TMP = Path(tempfile.mkdtemp(prefix="halo-team-repeat-test-"))
os.environ["DATA_DIR"] = str(_TMP)
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP}/webui.db"
os.environ.setdefault("WEBUI_SECRET_KEY", "team-repeat-test-secret")
os.environ.setdefault("HALO_RUNTIME_MIGRATION_DONE", "true")

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import pytest  # noqa: E402
import sqlalchemy as sa  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import open_webui.config  # noqa: E402,F401  (runs the Alembic migrations)
from open_webui.internal.db import engine  # noqa: E402
from open_webui.models.agent_team_schedules import AgentTeamSchedules, rule_revision  # noqa: E402
from open_webui.models.agent_teams import AgentTeams  # noqa: E402
from open_webui.routers import teams as teams_router  # noqa: E402
from open_webui.utils import agent_teams as teams_utils  # noqa: E402
from open_webui.utils import team_chats  # noqa: E402
from open_webui.utils import team_repeat  # noqa: E402
from open_webui.utils.auth import get_verified_user  # noqa: E402

PLAN = {
    "title": "每周新闻汇总",
    "members": [{"name": "writer", "role": "编辑", "executor": "hermes", "runner": "hermes"}],
    "tasks": [{"key": "T1", "title": "汇总", "member": "writer", "depends_on": []}],
    "executors": ["hermes"],
    "assistants_applied": {"run_ref": "team:old", "members": {}},
}
SHANGHAI = ZoneInfo("Asia/Shanghai")


class _User:
    def __init__(self, id: str):
        self.id = id
        self.name = "Ace"
        self.role = "admin"


@pytest.fixture
def hermes(monkeypatch):
    calls = []

    async def call(target, method, path, *, json_body=None, params=None, timeout=30):
        calls.append((method, path, json_body))
        if method == "POST" and path == "":
            return {"board": f"halo-{json_body['team_id'][:8]}", "created": True, "tasks": {"T1": "t_1"}}
        return {}

    async def target(request, user):
        return teams_utils.HermesTarget("http://hermes", {}, str(user.id))

    async def attach(request, user, team):
        return team

    monkeypatch.setattr(teams_utils, "hermes_call", call)
    monkeypatch.setattr(team_repeat, "hermes_target", target)
    monkeypatch.setattr(team_chats, "attach", attach)
    monkeypatch.setattr(team_repeat, "_background_request", lambda app: SimpleNamespace(app=app))
    monkeypatch.setattr("open_webui.models.users.Users.get_user_by_id", lambda uid: _User(uid))
    return calls


def _client(user_id: str) -> TestClient:
    app = FastAPI()
    app.include_router(teams_router.router, prefix="/api/v1/teams")
    app.dependency_overrides[get_verified_user] = lambda: _User(user_id)
    return TestClient(app)


def _source(user_id="u1", **meta):
    team = AgentTeams.insert(user_id, "汇总本周 AI 新闻", None, "新闻", meta={"lead_model": "gpt-chat", **meta})
    return AgentTeams.update(team.id, user_id, status="running", phase="completed", plan=PLAN, title="每周新闻汇总")


def test_migration_created_the_table():
    assert "agent_team_schedule" in sa.inspect(engine).get_table_names()


def test_repeat_makes_a_new_team_with_the_same_plan(hermes):
    source = _source(project="/root/work/x", progress={"done": 1}, chat_posted={"at": 1})
    resp = _client("u1").post(f"/api/v1/teams/{source.id}/repeat", json={})
    assert resp.status_code == 200
    team = resp.json()
    assert team["id"] != source.id and team["status"] == "plan_ready" and team["goal"] == source.goal
    assert team["repeat_of"] == source.id and team["lead_model"] == "gpt-chat"
    stored = AgentTeams.get(team["id"], "u1")
    assert stored.plan["tasks"] == PLAN["tasks"] and stored.plan["assistants_applied"]["run_ref"] == "team:old"
    assert stored.meta["project"] == "/root/work/x" and "progress" not in stored.meta and "chat_posted" not in stored.meta
    assert not [c for c in hermes if c[1] == "/plan"]  # no new planning


def test_repeat_can_start_at_once(hermes):
    source = _source()
    team = _client("u1").post(f"/api/v1/teams/{source.id}/repeat", json={"auto_start": True}).json()
    assert team["status"] == "running" and team["board"].startswith("halo-")
    sent = next(c for c in hermes if c[1] == "")[2]
    assert sent["team_id"] == team["id"] and sent["goal"] == source.goal


def test_manual_repeat_retry_returns_existing_team_across_clients_and_offline(hermes, monkeypatch):
    source = _source("u-manual-receipt")
    url = f"/api/v1/teams/{source.id}/repeat"
    payload = {"auto_start": True, "operation_id": "intent-one"}
    first = _client(source.user_id).post(url, json=payload).json()
    assert first["status"] == "running"
    # Browser lost the first response, backend request/session is new, and Hermes is now offline.
    with monkeypatch.context() as scoped:
        async def offline(*args): raise AssertionError("recovery must not reconnect or dispatch")
        scoped.setattr(team_repeat, "hermes_target", offline)
        recovered = _client(source.user_id).post(url, json=payload)
        assert recovered.status_code == 200 and recovered.json()["id"] == first["id"]
        assert _client(source.user_id).post(url, json={**payload, "auto_start": False}).status_code == 409
        assert _client("different-owner").post(url, json=payload).status_code == 404
    fresh = _client(source.user_id).post(url, json={**payload, "operation_id": "intent-two"}).json()
    assert fresh["id"] != first["id"] and fresh["status"] == "running"
    assert [call[2]["team_id"] for call in hermes if call[1] == ""] == [first["id"], fresh["id"]]


def test_manual_repeat_concurrent_insert_only_one_claim(hermes):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    source = _source("u-race")
    intended = AgentTeams.repeat_id(source.user_id, source.id, "concurrent-1")
    barrier = Barrier(2)
    def claim():
        barrier.wait(timeout=10)
        row, owner = AgentTeams.claim_repeat(intended, source, {"repeat_of": source.id, "auto_start": True})
        return row.id, owner
    with ThreadPoolExecutor(2) as ex:
        results = list(ex.map(lambda retry: claim(), (1, 2)))
    assert sorted(results) == [(intended, False), (intended, True)]


def test_manual_repeat_unconfirmed_returns_same_starting_receipt(hermes, monkeypatch):
    source = _source("u-uncertain-repeat")
    url = f"/api/v1/teams/{source.id}/repeat"
    starts = []
    async def uncertain(row, *args):
        starts.append(row.id)
        AgentTeams.update(row.id, source.user_id, status="starting")
        raise teams_utils.StartUnconfirmed(502, "没有收到回执")
    monkeypatch.setattr(team_repeat, "start_team", uncertain)
    payload = {"auto_start": True, "operation_id": "lost-receipt"}
    first = _client(source.user_id).post(url, json=payload).json()
    after = _client(source.user_id).post(url, json=payload).json()
    assert first["status"] == after["status"] == "starting"
    assert starts == [first["id"]] == [after["id"]]


@pytest.mark.parametrize("retired, preset, project", [
    ("dev_lite", "fast", {"path": "/root/HaloWebUI"}), ("dev_pipeline", "deep", {"path": "/root/HaloWebUI"}),
    ("dev_pipeline", "deep", None)])
def test_repeating_a_team_of_a_retired_template_plans_it_as_work(hermes, monkeypatch, retired, preset, project):
    planned = []
    monkeypatch.setattr(team_repeat, "start_planning", lambda team, target, access=None: planned.append(team))
    source = _source(project=project, workflow=retired) if project else _source(workflow=retired)
    team = _client("u1").post(f"/api/v1/teams/{source.id}/repeat", json={"auto_start": True}).json()
    stored = AgentTeams.get(team["id"], "u1")
    assert team["status"] == "planning" and not stored.plan  # planned afresh, not the old template
    assert (stored.meta["workflow"], stored.meta["work_preset"]) == ("work", preset) and stored.meta["auto_start"]
    assert [t.id for t in planned] == [team["id"]] and not [c for c in hermes if c[1] == ""]


def test_repeat_needs_a_plan_and_an_owner(hermes):
    planning = AgentTeams.insert("u1", "x", None, "x")
    assert _client("u1").post(f"/api/v1/teams/{planning.id}/repeat", json={}).status_code == 409
    assert _client("u2").post(f"/api/v1/teams/{_source().id}/repeat", json={}).status_code == 404


def test_next_run_at_daily_weekly_monthly():
    def at(*args):
        return datetime(*args, tzinfo=SHANGHAI).timestamp()

    now = at(2026, 10, 10, 23, 30)  # a Saturday
    daily = SimpleNamespace(freq="daily", time="09:00", weekday=None, day=None, tz="Asia/Shanghai")
    assert team_repeat.next_run_at(daily, now) == at(2026, 10, 11, 9, 0)
    assert team_repeat.next_run_at(daily, at(2026, 10, 11, 8, 59)) == at(2026, 10, 11, 9, 0)
    assert team_repeat.next_run_at(daily, at(2026, 10, 11, 9, 0)) == at(2026, 10, 12, 9, 0)
    monday = SimpleNamespace(freq="weekly", time="09:00", weekday=0, day=None, tz="Asia/Shanghai")
    assert team_repeat.next_run_at(monday, now) == at(2026, 10, 12, 9, 0)
    first = SimpleNamespace(freq="monthly", time="07:30", weekday=None, day=1, tz="Asia/Shanghai")
    assert team_repeat.next_run_at(first, now) == at(2026, 11, 1, 7, 30)
    assert team_repeat.describe(monday) == "每周一 09:00" and team_repeat.describe(first) == "每月 1 号 07:30"


def test_schedule_routes_validate_list_and_go_with_the_team(hermes):
    client = _client("u1")
    source = _source()
    bad = client.put(f"/api/v1/teams/{source.id}/schedule", json={"schedule_id": None, "freq": "weekly", "time": "09:00"})
    assert bad.status_code == 400 and "星期" in bad.json()["detail"]
    assert client.put(f"/api/v1/teams/{source.id}/schedule",
                      json={"schedule_id": None, "freq": "daily", "time": "25:00"}).status_code == 400
    ok = client.put(f"/api/v1/teams/{source.id}/schedule",
                    json={"schedule_id": None, "freq": "weekly", "time": "09:00", "weekday": 0, "tz": "Asia/Shanghai"})
    assert ok.status_code == 200
    schedule = ok.json()["schedule"]
    assert schedule["label"] == "每周一 09:00" and schedule["enabled"] and schedule["next_run_at"]
    assert datetime.fromtimestamp(schedule["next_run_at"], SHANGHAI).weekday() == 0
    listed = client.get("/api/v1/teams/schedules").json()["schedules"]
    assert [s["team"]["id"] for s in listed] == [source.id]
    assert _client("u2").get("/api/v1/teams/schedules").json()["schedules"] == []
    paused = client.put(f"/api/v1/teams/{source.id}/schedule",
                        json={"schedule_id": schedule["schedule_id"], "rule_revision": schedule["rule_revision"],
                              "freq": "weekly", "time": "09:00",
                              "weekday": 0, "enabled": False}).json()["schedule"]
    assert paused["enabled"] is False and paused["next_run_at"] is None
    assert client.delete(f"/api/v1/teams/{source.id}").status_code == 200
    assert AgentTeamSchedules.get_for_team(source.id, "u1") is None


def test_toggle_uses_current_rule_and_refuses_cancelled_or_replaced_schedule(hermes):
    client = _client("u1")
    route = f"/api/v1/teams/{_source().id}/schedule"
    old = client.put(route, json={"schedule_id": None, "freq": "daily", "time": "09:00"}).json()["schedule"]
    new = client.put(route, json={"schedule_id": old["schedule_id"], "rule_revision": old["rule_revision"],
                                  "freq": "weekly", "time": "17:30", "weekday": 3,
                                  "tz": "Asia/Tokyo"}).json()["schedule"]
    assert new["schedule_id"] == old["schedule_id"]
    args = {"schedule_id": old["schedule_id"]}
    assert _client("u2").patch(route, json={**args, "enabled": False}).status_code == 404
    assert client.patch(route, json={**args, "enabled": False, "time": "09:00"}).status_code == 422
    paused = client.patch(route, json={**args, "enabled": False}).json()["schedule"]
    assert (paused["time"], paused["weekday"], paused["tz"]) == ("17:30", 3, "Asia/Tokyo")
    assert paused["enabled"] is False and paused["next_run_at"] is None
    resumed = client.patch(route, json={**args, "enabled": True}).json()["schedule"]
    next_at = datetime.fromtimestamp(resumed["next_run_at"], ZoneInfo("Asia/Tokyo"))
    assert (next_at.weekday(), next_at.hour, next_at.minute) == (3, 17, 30)
    assert client.patch(route, json={**args, "enabled": True}).json()["schedule"] == resumed

    assert client.delete(route, params={**args, "rule_revision": resumed["rule_revision"]}).status_code == 200
    assert client.patch(route, json={**args, "enabled": True}).status_code == 409
    assert client.get(route).json()["schedule"] is None
    replacement = client.put(route, json={"schedule_id": None, "freq": "daily", "time": "10:00"}).json()["schedule"]
    assert replacement["schedule_id"] != old["schedule_id"]
    assert client.patch(route, json={**args, "enabled": False}).status_code == 409
    assert client.get(route).json()["schedule"] == replacement


def test_stale_rule_edits_and_cancels_do_not_touch_a_replacement_or_its_receipts(hermes):
    uid = "sched-identity"
    client = _client(uid)
    source = _source(uid)
    route = f"/api/v1/teams/{source.id}/schedule"
    old_rule = {"schedule_id": None, "freq": "daily", "time": "09:00"}
    old = client.put(route, json=old_rule).json()["schedule"]
    seen = {"schedule_id": old["schedule_id"], "rule_revision": old["rule_revision"]}
    assert client.delete(route, params=seen).status_code == 200
    stale_edit = {**old_rule, **seen}
    assert client.put(route, json=stale_edit).status_code == 409
    assert client.get(route).json()["schedule"] is None  # do not resurrect it

    rule = {"schedule_id": None, "freq": "weekly", "weekday": 4, "time": "16:30"}
    replacement = client.put(route, json=rule).json()["schedule"]
    new = replacement["schedule_id"]
    due = replacement["next_run_at"]
    assert new != old["schedule_id"] and AgentTeamSchedules.claim(new, due, due + 60)
    before = client.get(route).json()
    receipts = AgentTeamSchedules.histories(uid)
    assert len(receipts[new]) == 1
    assert client.put(route, json=old_rule).status_code == 409  # stale empty form, not an update
    assert client.put(route, json={"freq": "daily", "time": "07:30"}).status_code == 422
    assert client.put(route, json=stale_edit).status_code == 409
    assert client.delete(route, params=seen).status_code == 409
    assert client.delete(route).status_code == 422  # unqualified deletion is unsafe
    assert _client("other").delete(route, params={"schedule_id": new}).status_code == 404
    assert client.get(route).json() == before and AgentTeamSchedules.histories(uid) == receipts
    assert not AgentTeamSchedules.claim(new, due, due + 60) and hermes == []


def test_two_empty_forms_do_not_replace_each_others_new_rule(hermes):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    uid = "sched-first-create"
    route = f"/api/v1/teams/{_source(uid).id}/schedule"
    both_ready = Barrier(2)

    def submit(at):
        client = _client(uid)
        assert client.get(route).json()["schedule"] is None
        both_ready.wait(timeout=5)
        return client.put(route, json={"schedule_id": None, "freq": "daily", "time": at})

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(submit, ["08:30", "19:45"]))
    assert sorted(r.status_code for r in responses) == [200, 409]
    winner = next(r.json()["schedule"] for r in responses if r.status_code == 200)
    assert _client(uid).get(route).json()["schedule"] == winner and hermes == []


def test_same_schedule_two_timing_edits_have_one_winner_and_a_stale_cancel_cannot_delete_it(hermes):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    uid = "sched-edit-race"
    source, saved = _schedule(uid, 7000)
    route = f"/api/v1/teams/{source.id}/schedule"
    client = _client(uid)
    both_ready = Barrier(2)

    def submit(at):
        device = _client(uid)
        shown = device.get(route).json()["schedule"]
        precondition = {"schedule_id": shown["schedule_id"], "rule_revision": shown["rule_revision"]}
        both_ready.wait(timeout=5)
        return device.put(route, json={**precondition, "freq": "daily", "time": at}), precondition

    assert AgentTeamSchedules.claim(saved.id, 7000, 8000)
    receipts = AgentTeamSchedules.histories(uid)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(submit, ["08:30", "19:45"]))
    assert sorted(response.status_code for response, _ in results) == [200, 409]
    winner = next(response.json()["schedule"] for response, _ in results if response.status_code == 200)
    stale = results[0][1]
    assert client.delete(route, params=stale).status_code == 409
    assert client.get(route).json()["schedule"] == winner and AgentTeamSchedules.histories(uid) == receipts


def test_runtime_updates_do_not_invalidate_an_edit_but_a_pause_does(hermes):
    uid = "sched-runtime"
    source, saved = _schedule(uid, 7000)
    route = f"/api/v1/teams/{source.id}/schedule"
    client = _client(uid)
    before = client.get(route).json()["schedule"]
    edit = {"schedule_id": saved.id, "rule_revision": before["rule_revision"], "freq": "daily", "time": "11:25"}
    assert AgentTeamSchedules.claim(saved.id, 7000, 8000)
    AgentTeamSchedules.finish(saved.id, 7000, 8000, "skipped", "another run", last_run_at=7000)
    assert client.get(route).json()["schedule"]["rule_revision"] == before["rule_revision"]
    fresh = client.put(route, json=edit).json()["schedule"]
    assert (fresh["time"], fresh["last_run_at"], fresh["last_error"]) == ("11:25", 7000, "another run")
    paused = client.patch(route, json={"schedule_id": saved.id, "enabled": False}).json()["schedule"]
    assert paused["rule_revision"] != fresh["rule_revision"]
    assert client.put(route, json={**edit, "rule_revision": fresh["rule_revision"]}).status_code == 409
    assert client.put(route, json={"schedule_id": saved.id, "freq": "daily", "time": "07:15"}).status_code == 409
    assert client.delete(route, params={"schedule_id": saved.id}).status_code == 409
    assert client.get(route).json()["schedule"] == paused
    receipt, = AgentTeamSchedules.histories(uid)[saved.id]
    assert receipt["outcome"] == "skipped" and receipt["detail"] == "another run"


def test_resume_recalculates_when_another_device_changes_the_rule_before_update(hermes, monkeypatch):
    client = _client("u1")
    source = _source()
    route = f"/api/v1/teams/{source.id}/schedule"
    paused = client.put(route, json={"schedule_id": None, "freq": "daily", "time": "09:00",
                                     "enabled": False}).json()["schedule"]
    calculate = team_repeat.next_run_at
    attempted = []

    def concurrent_edit(snapshot, after):
        if not attempted:
            AgentTeamSchedules.save_rule("u1", source.id, paused["schedule_id"], expected_revision=paused["rule_revision"],
                                         freq="weekly", time="14:10", day=None,
                                         weekday=2, tz="Asia/Shanghai", enabled=False, next_run_at=None)
        attempted.append(snapshot.time)
        return calculate(snapshot, after)

    monkeypatch.setattr(team_repeat, "next_run_at", concurrent_edit)
    result = client.patch(route, json={"schedule_id": paused["schedule_id"], "enabled": True})
    assert result.status_code == 200
    schedule = result.json()["schedule"]
    next_at = datetime.fromtimestamp(schedule["next_run_at"], SHANGHAI)
    assert attempted == ["09:00", "14:10"]
    assert schedule["time"] == "14:10" and (next_at.weekday(), next_at.hour, next_at.minute) == (2, 14, 10)


def test_a_due_schedule_starts_one_run_and_skips_while_it_is_at_work(hermes):
    source = _source()
    schedule = AgentTeamSchedules.save_rule("u1", source.id, None, freq="daily", time="09:00", weekday=None, day=None,
                                         tz="Asia/Shanghai", enabled=True, next_run_at=1000)
    started = asyncio.run(team_repeat.run_due_schedules(app=None, now=2000))
    assert started == 1
    after = AgentTeamSchedules.get_for_team(source.id, "u1")
    assert after.next_run_at > 2000 and after.last_run_at == 2000 and after.last_error is None
    run = AgentTeams.get(after.last_team_id, "u1")
    assert run.status == "running" and run.meta["schedule_id"] == schedule.id and run.meta["repeat_of"] == source.id
    # nothing more is due
    assert asyncio.run(team_repeat.run_due_schedules(app=None, now=2001)) == 0
    # the next occurrence comes while that run is still at work: skipped, not piled up
    AgentTeamSchedules.record(schedule.id, next_run_at=3000)
    assert asyncio.run(team_repeat.run_due_schedules(app=None, now=3001)) == 0
    skipped = AgentTeamSchedules.get_for_team(source.id, "u1")
    assert "跳过" in skipped.last_error and skipped.last_team_id == run.id and skipped.next_run_at > 3001
    # once it finished, the next occurrence runs again
    AgentTeams.update(run.id, "u1", phase="completed")
    AgentTeamSchedules.record(schedule.id, next_run_at=4000)
    assert asyncio.run(team_repeat.run_due_schedules(app=None, now=4001)) == 1


def test_a_schedule_whose_team_is_gone_turns_itself_off(hermes):
    source = _source()
    AgentTeamSchedules.save_rule("u1", source.id, None, freq="daily", time="09:00", weekday=None, day=None,
                              tz="Asia/Shanghai", enabled=True, next_run_at=1000)
    AgentTeams.delete(source.id, "u1")
    assert asyncio.run(team_repeat.run_due_schedules(app=None, now=2000)) == 0
    left = AgentTeamSchedules.get_for_team(source.id, "u1")
    assert left.enabled is False and "已删除" in left.last_error


def test_a_repeat_chat_says_it_reuses_the_plan():
    team = AgentTeams.insert("u1", "目标", None, "每周新闻汇总", meta={"repeat_of": "x", "schedule_id": "s", "auto_start": True})
    assert team_chats.card_text(team) == (
        "🤝 协作台「每周新闻汇总」定时：用上次的目标和成员，直接开始。"
        "进度在下面的卡片里实时更新，做完后完整结果会发回这个对话。")
    again = AgentTeams.insert("u1", "目标", None, "新闻", meta={"repeat_of": "x"})
    assert "再来一次" in team_chats.card_text(again) and "等你批准后开始" in team_chats.card_text(again)
    fresh = AgentTeams.insert("u1", "目标", None, "新闻")
    assert "负责人在制定计划" in team_chats.card_text(fresh)


def _schedule(uid, due):
    source = _source(uid)
    schedule = AgentTeamSchedules.save_rule(uid, source.id, None, freq="daily", time="09:00", weekday=None,
                                         day=None, tz="Asia/Shanghai", enabled=True, next_run_at=due)
    return source, schedule


def test_two_sweep_workers_record_and_start_only_one_actual_team(hermes):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    source, schedule = _schedule("sched-concurrent", 7000)
    barrier = Barrier(2)

    def worker():
        barrier.wait(timeout=5)
        return asyncio.run(team_repeat.run_schedule(None, schedule, 7100))

    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: worker(), range(2)))
    actual, = [team for team in results if team]
    assert len([c for c in hermes if c[0:2] == ("POST", "")]) == 1
    client = _client(schedule.user_id)
    listed = client.get("/api/v1/teams/schedules").json()["schedules"]
    assert listed[0]["occurrences"] == [{"due_at": 7000, "outcome": "started", "detail": None, "team_id": actual.id}]
    assert _client("sched-other").get("/api/v1/teams/schedules").json()["schedules"] == []
    again = AgentTeamSchedules.get_for_team(source.id, schedule.user_id)
    assert asyncio.run(team_repeat.run_schedule(None, again, again.next_run_at)) is None
    second = client.get("/api/v1/teams/schedules").json()["schedules"][0]["occurrences"]
    assert [(v["outcome"], v["team_id"]) for v in second] == [("skipped", None), ("started", actual.id)]


@pytest.mark.parametrize("phase", ["completed", "stopped"])
def test_unattended_schedule_refreshes_terminal_previous_run_before_skipping(hermes, monkeypatch, phase):
    source, first = _schedule("sched-no-browser", 1000)
    previous = asyncio.run(team_repeat.run_schedule(None, first, 1000))
    schedule = AgentTeamSchedules.get_for_team(source.id, first.user_id)
    assert previous.phase == "running"
    real_call = teams_utils.hermes_call
    reads = []

    async def call(target, method, path, **kwargs):
        if method == "GET":
            reads.append((target.headers["X-Halo-Owner"], path))
            return {"team": {"team_id": previous.id, "phase": phase, "state": phase, "stop_confirmed": True}}
        return await real_call(target, method, path, **kwargs)

    monkeypatch.setattr(teams_utils, "hermes_call", call)
    current = asyncio.run(team_repeat.run_schedule(None, schedule, schedule.next_run_at))
    assert current and current.id != previous.id
    assert reads == [(schedule.user_id, f"/{previous.id}")]
    assert AgentTeams.get(previous.id, schedule.user_id).phase == phase
    assert asyncio.run(team_repeat.run_schedule(None, schedule, schedule.next_run_at)) is None
    assert len([c for c in hermes if c[:2] == ("POST", "")]) == 2
    assert [(o["outcome"], o["team_id"]) for o in AgentTeamSchedules.histories(schedule.user_id)[schedule.id]] == [
        ("started", current.id), ("started", previous.id)]


@pytest.mark.parametrize(("reply", "detail"), [
    ({"state": "running", "phase": "running"}, "还没结束"),
    ({"state": "paused", "phase": "paused"}, "还没结束"),
    ({"state": "stopped", "phase": "stopped"}, "还没结束"),  # unconfirmed legacy stop response
    (None, "未能确认"),
    ({}, "未能确认"),
    ("timeout", "未能确认"),
])
def test_previous_run_still_busy_or_unverified_never_starts_another(hermes, monkeypatch, reply, detail):
    source, first = _schedule("sched-check-previous", 1000)
    previous = asyncio.run(team_repeat.run_schedule(None, first, 1000))
    schedule = AgentTeamSchedules.get_for_team(source.id, first.user_id)
    if isinstance(reply, dict) and reply.get("state") == "stopped":
        AgentTeams.update(previous.id, first.user_id, meta_patch={"stop_verification_pending": True})
    reads = []

    async def call(target, method, path, **kwargs):
        reads.append((method, path))
        if reply is None:
            raise teams_utils.TeamsError(502, "connection unavailable")
        if reply == "timeout":
            await asyncio.sleep(5)
        return {"team": {"team_id": previous.id, **reply}}

    monkeypatch.setattr(teams_utils, "hermes_call", call)
    monkeypatch.setattr(team_repeat, "PREVIOUS_CHECK_SECONDS", 0.05 if reply == "timeout" else 4)
    assert asyncio.run(team_repeat.run_schedule(None, schedule, schedule.next_run_at)) is None
    assert reads == [("GET", f"/{previous.id}")]
    latest = AgentTeamSchedules.histories(schedule.user_id)[schedule.id][0]
    assert latest["outcome"] == "skipped" and latest["team_id"] is None and detail in latest["detail"]
    assert AgentTeamSchedules.get_for_team(source.id, first.user_id).last_team_id == previous.id


def test_previous_plan_still_waiting_for_approval_needs_no_hermes_read(hermes):
    source, schedule = _schedule("sched-approval", 1200)
    waiting = AgentTeams.insert(schedule.user_id, "等待批准", None, "等待批准")
    AgentTeams.update(waiting.id, schedule.user_id, status="plan_ready", plan=PLAN)
    AgentTeamSchedules.record(schedule.id, last_team_id=waiting.id)
    schedule = AgentTeamSchedules.get_for_team(source.id, schedule.user_id)
    assert asyncio.run(team_repeat.run_schedule(None, schedule, 1210)) is None
    receipt, = AgentTeamSchedules.histories(schedule.user_id)[schedule.id]
    assert receipt["outcome"] == "skipped" and receipt["team_id"] is None and "等批准" in receipt["detail"]
    assert not hermes


def test_claim_persists_unconfirmed_across_restart_and_is_not_replayed(hermes):
    _, schedule = _schedule("sched-aborted", 8000)
    assert AgentTeamSchedules.claim(schedule.id, 8000, 9000)
    assert not AgentTeamSchedules.claim(schedule.id, 8000, 9000)
    assert asyncio.run(team_repeat.run_schedule(None, schedule, 8100)) is None
    assert AgentTeamSchedules.histories(schedule.user_id)[schedule.id] == [
        {"due_at": 8000, "outcome": "unknown", "detail": None, "team_id": None}]
    assert hermes == []
    # A schedule edited to a previously claimed due time still advances without dispatch.
    AgentTeamSchedules.record(schedule.id, next_run_at=8000)
    assert asyncio.run(team_repeat.run_schedule(None, schedule, 8100)) is None
    assert len(AgentTeamSchedules.histories(schedule.user_id)[schedule.id]) == 1 and hermes == []


@pytest.mark.parametrize(("status", "outcome"), [(504, "unknown"), (409, "failed")])
def test_dispatch_receipt_links_real_team_on_refusal_or_lost_response(hermes, monkeypatch, status, outcome):
    _, schedule = _schedule(f"sched-error-{status}", 9000)
    async def fail(target, method, path, **kwargs):
        raise teams_utils.TeamsError(status, "fake upstream response")
    monkeypatch.setattr(teams_utils, "hermes_call", fail)
    asyncio.run(team_repeat.run_schedule(None, schedule, 9100))
    receipt, = AgentTeamSchedules.histories(schedule.user_id)[schedule.id]
    assert receipt["outcome"] == outcome and receipt["team_id"]
    assert AgentTeams.get(receipt["team_id"], schedule.user_id).meta["repeat_of"] == schedule.team_id
    assert asyncio.run(team_repeat.run_schedule(None, schedule, 9100)) is None
    AgentTeams.delete(receipt["team_id"], schedule.user_id)
    assert AgentTeamSchedules.histories(schedule.user_id)[schedule.id][0]["team_id"] is None


def test_occurrence_history_bounded_and_removed_with_schedule(hermes):
    from open_webui.models.agent_team_schedules import OCCURRENCE_LIMIT, TeamScheduleOccurrence
    from open_webui.internal.db import get_db

    source, schedule = _schedule("sched-retention", 1)
    for due in range(1, OCCURRENCE_LIMIT + 6):
        assert AgentTeamSchedules.claim(schedule.id, due, due + 1)
    rows = AgentTeamSchedules.histories(schedule.user_id)[schedule.id]
    assert len(rows) == OCCURRENCE_LIMIT and rows[-1]["due_at"] == 6
    assert _client(schedule.user_id).delete(f"/api/v1/teams/{source.id}/schedule",
                                            params={"schedule_id": schedule.id, "rule_revision": rule_revision(schedule)}).status_code == 200
    with get_db() as db:
        assert not db.query(TeamScheduleOccurrence).filter_by(schedule_id=schedule.id).count()


def test_claim_rolls_back_next_time_if_receipt_cannot_be_written(hermes):
    from open_webui.models.agent_team_schedules import TeamScheduleOccurrence

    source, schedule = _schedule("sched-rollback", 5000)
    def reject_insert(mapper, connection, target):
        raise RuntimeError("simulated receipt failure")
    sa.event.listen(TeamScheduleOccurrence, "before_insert", reject_insert)
    try:
        with pytest.raises(RuntimeError, match="simulated receipt"):
            AgentTeamSchedules.claim(schedule.id, 5000, 6000)
    finally:
        sa.event.remove(TeamScheduleOccurrence, "before_insert", reject_insert)
    assert AgentTeamSchedules.get_for_team(source.id, schedule.user_id).next_run_at == 5000
    assert not AgentTeamSchedules.histories(schedule.user_id)


def test_late_old_receipt_never_replaces_the_newer_summary(hermes):
    source, schedule = _schedule("sched-late", 1000)
    assert AgentTeamSchedules.claim(schedule.id, 1000, 2000)
    assert AgentTeamSchedules.claim(schedule.id, 2000, 3000)
    for due, run in [(2000, "latest"), (1000, "late")]:
        assert AgentTeamSchedules.link_run(schedule.id, due, due + 1000, run) is (due == 2000)
        AgentTeamSchedules.finish(schedule.id, due, due + 1000, "started", last_run_at=due, last_team_id=run)
    saved = AgentTeamSchedules.get_for_team(source.id, schedule.user_id)
    assert (saved.last_run_at, saved.last_team_id) == (2000, "latest")


@pytest.mark.parametrize("enabled", [False, True, None])
def test_project_repeat_inherits_explicit_deploy_switch_manual_and_scheduled(hermes, monkeypatch, enabled):
    uid = f"repeat-deploy-{enabled}"
    project = {"path": "/fixture/project"}
    src = _source(uid, workflow="work", project=project, progress={"done": 7})
    src = AgentTeams.update(src.id, uid, plan={**src.plan, "project": project, "repo_change": True})
    client = _client(uid)
    route = f"/api/v1/teams/{src.id}"
    monkeypatch.setattr(teams_router, "hermes_target", team_repeat.hermes_target)
    monkeypatch.setattr(teams_router, "hermes_call", teams_utils.hermes_call)
    if enabled is not None:
        assert client.post(route + "/changes/auto-deploy", json={"enabled": enabled}).json() == {"auto_deploy": enabled}
    manual = client.post(route + "/repeat", json={"auto_start": True}).json()
    schedule = client.put(route + "/schedule", json={"schedule_id": None, "freq": "daily", "time": "09:00"}).json()["schedule"]
    current = AgentTeamSchedules.get_for_team(src.id, uid)
    scheduled = asyncio.run(team_repeat.run_schedule(None, current, schedule["next_run_at"]))
    expected = enabled is not False  # absent on a project with repo_change=true still inherits the plan default
    assert [(c[2]["team_id"], c[2]["auto_deploy"]) for c in hermes if c[:2] == ("POST", "")] == [
        (manual["id"], expected), (scheduled.id, expected)]
    for team_id in (manual["id"], scheduled.id):
        meta = AgentTeams.get(team_id, uid).meta
        assert "progress" not in meta and meta.get("auto_deploy") is enabled
        assert ("auto_deploy" in meta) == (enabled is not None)


@pytest.mark.parametrize("initial", ["new", "legacy-failed", "legacy-cancelled", "legacy-cancel-click"])
def test_accepted_post_with_lost_ack_blocks_new_ids_until_original_board_finishes(hermes, monkeypatch, initial):
    uid = f"sched-lost-ack-{initial}"
    src, schedule = _schedule(uid, 1000)
    posted, reads = [], []
    board = {}

    async def transport(target, method, path, *, json_body=None, **kwargs):
        assert target.headers["X-Halo-Owner"] == uid
        if (method, path) == ("POST", ""):
            posted.append(json_body["team_id"])
            if len(posted) == 1:
                raise teams_utils.TeamsError(504, "board POST acknowledgement timed out")
            return {"board": "new-board", "tasks": {"T1": "t1"}}
        assert (method, path) == ("GET", f"/{posted[0]}")
        reads.append(path)
        return {"team": {"team_id": posted[0], "board": "original-board", **board}, "tasks": [{"id": "T1"}]}

    monkeypatch.setattr(teams_utils, "hermes_call", transport)
    assert not asyncio.run(team_repeat.run_schedule(None, schedule, 1000))
    first, = posted
    assert AgentTeams.get(first, uid).status == "starting"
    client = _client(uid)
    if initial != "new":
        AgentTeams.update(first, uid, status="start_failed", error="启动失败：旧版本遗留记录")
    if initial == "legacy-cancelled":
        # Persisted by a previous version's local-only cancel, not an upstream stop.
        AgentTeams.update(first, uid, status="cancelled")
    elif initial == "legacy-cancel-click":
        assert client.post(f"/api/v1/teams/{first}/cancel").status_code == 409
        assert AgentTeams.get(first, uid).status == "starting" and not reads
    def receipts():
        return client.get("/api/v1/teams/schedules").json()["schedules"][0]["occurrences"]
    def next_tick():
        saved = AgentTeamSchedules.get_for_team(src.id, uid)
        return asyncio.run(team_repeat.run_schedule(None, saved, saved.next_run_at))
    assert [(r["outcome"], r["team_id"]) for r in receipts()] == [("unknown", first)]
    board.update(state="running", phase="running")
    assert next_tick() is None
    assert AgentTeams.get(first, uid).status == "running" and AgentTeams.get(first, uid).board == "original-board"
    assert [(r["outcome"], r["team_id"]) for r in receipts()] == [("skipped", None), ("started", first)]
    # Even an old lost-POST callback arriving *after* reconciliation cannot demote it.
    AgentTeamSchedules.finish(schedule.id, 1000, team_repeat.next_run_at(schedule, 1000), "unknown", "late")
    assert receipts()[-1]["outcome"] == "started"
    board.update(state="paused", phase="paused")
    assert next_tick() is None
    assert posted == [first] and reads == [f"/{first}"] * 2
    board.update(state="stopped", phase="stopped")  # an old plugin may assert this before its workers exit
    assert next_tick() is None and posted == [first]
    board.update(state="completed", phase="completed")
    new = next_tick()
    assert new and new.id != first and posted == [first, new.id] and reads == [f"/{first}"] * 4
    assert receipts()[0]["team_id"] == new.id


@pytest.mark.parametrize("reply", ["offline", "absent", "partial", "malformed", "different-id"])
@pytest.mark.parametrize("legacy_cancelled", [False, True])
def test_unverified_original_board_stays_pending_across_due_ticks_even_when_stale(hermes, monkeypatch, reply, legacy_cancelled):
    uid = f"sched-unverified-{reply}-{legacy_cancelled}"
    src, schedule = _schedule(uid, 1000)
    writes, reads = [], []

    async def transport(target, method, path, *, json_body=None, **kwargs):
        assert target.headers["X-Halo-Owner"] == uid
        if method == "POST":
            writes.append(json_body["team_id"])
            raise teams_utils.TeamsError(502, "connection lost")
        reads.append(path)
        if reply in ("absent", "offline"):
            raise teams_utils.TeamsError(404 if reply == "absent" else 502, "failed to find original board")
        team = {"board": "board", "team_id": "other" if reply == "different-id" else writes[0], "phase": "completed"}
        return {"team": "bad" if reply == "malformed" else team, "tasks": [] if reply == "partial" else [{"id": "t"}]}

    monkeypatch.setattr(teams_utils, "hermes_call", transport)
    assert not asyncio.run(team_repeat.run_schedule(None, schedule, 1000))
    original, = writes
    if legacy_cancelled:
        AgentTeams.update(original, uid, status="cancelled")
    with engine.begin() as conn:
        conn.execute(sa.text("UPDATE agent_team SET updated_at = 1 WHERE id = :team"), {"team": original})
    for _ in range(2):
        current = AgentTeamSchedules.get_for_team(src.id, uid)
        assert asyncio.run(team_repeat.run_schedule(None, current, current.next_run_at)) is None
    assert reads == [f"/{original}"] * 2 and writes == [original]
    assert AgentTeams.get(original, uid).status == "starting"
    assert [(r["outcome"], r["team_id"]) for r in AgentTeamSchedules.histories(uid)[schedule.id]] == [
        ("skipped", None), ("skipped", None), ("unknown", original)]


@pytest.mark.parametrize("failure", ["refusal", "preflight", "not-connected"])
def test_definite_start_failure_does_not_hold_next_occurrence(hermes, monkeypatch, failure):
    uid = f"sched-definite-{failure}"
    src, schedule = _schedule(uid, 1000)
    posted, checked = [], []
    async def transport(target, method, path, *, json_body=None, **kwargs):
        assert (method, path) == ("POST", "")
        posted.append(json_body["team_id"])
        if len(posted) == 1 and failure != "preflight":
            if failure == "refusal":
                raise teams_utils.TeamsError(409, "plan rejected")
            raise teams_utils.TeamsError(502, "could not connect", uncertain=False)
        return {"board": "started"}
    def templates(*args, **kwargs):
        checked.append(True)
        if len(checked) == 1 and failure == "preflight":
            raise teams_utils.TeamsError(502, "pre-dispatch lookup failed")
        return []
    monkeypatch.setattr(teams_utils, "hermes_call", transport)
    monkeypatch.setattr(teams_utils, "image_templates", templates)
    asyncio.run(team_repeat.run_schedule(None, schedule, 1000))
    current = AgentTeamSchedules.get_for_team(src.id, uid)
    first = AgentTeams.get(current.last_team_id, uid)
    assert first.status == "start_failed" and AgentTeamSchedules.histories(uid)[schedule.id][0]["outcome"] == "failed"
    if failure == "refusal":  # cancelling a definite rejection still doesn't require a board lookup
        response = _client(uid).post(f"/api/v1/teams/{first.id}/cancel")
        assert response.status_code == 200 and response.json()["status"] == "cancelled"
    new = asyncio.run(team_repeat.run_schedule(None, current, current.next_run_at))
    assert new and new.id != first.id and new.status == "running"
    assert posted == ([new.id] if failure == "preflight" else [first.id, new.id])


def test_unknown_deleted_legacy_run_uses_original_owned_board_not_a_new_id(hermes, monkeypatch):
    uid = "legacy-removed-start"
    source, first = _schedule(uid, 1000)
    posts, reads = [], []
    phase = "running"
    async def transport(target, method, path, *, json_body=None, **kwargs):
        assert target.headers["X-Halo-Owner"] == uid
        if method == "POST":
            posts.append(json_body["team_id"])
            if len(posts) == 1:
                raise teams_utils.TeamsError(504, "ack lost")
            return {"board": "new-board"}
        reads.append(path)
        return {"team": {"team_id": posts[0], "phase": phase, "board": "original"}, "tasks": [{"id": "t1"}]}
    monkeypatch.setattr(teams_utils, "hermes_call", transport)
    assert asyncio.run(team_repeat.run_schedule(None, first, 1000)) is None
    original, = posts
    AgentTeams.delete(original, uid)  # old version accepted deletion of a local 'start_failed'
    def tick():
        current = AgentTeamSchedules.get_for_team(source.id, uid)
        return asyncio.run(team_repeat.run_schedule(None, current, current.next_run_at))
    assert tick() is None and posts == [original]
    phase = "completed"
    new = tick()
    assert new and posts == [original, new.id] and reads == [f"/{original}"] * 2


def test_rule_change_before_link_prevents_untracked_dispatch(hermes, monkeypatch):
    uid = "sched-late-link"
    src, schedule = _schedule(uid, 1000)
    real_link = AgentTeamSchedules.link_run
    def pause_before_link(rule_id, due, following, team_id):
        current = AgentTeamSchedules.get_for_team(src.id, uid)
        assert AgentTeamSchedules.compare_set_enabled(current, False, None)
        return real_link(rule_id, due, following, team_id)
    monkeypatch.setattr(AgentTeamSchedules, "link_run", pause_before_link)
    assert asyncio.run(team_repeat.run_schedule(None, schedule, 1000)) is None
    assert not hermes
    current = AgentTeamSchedules.get_for_team(src.id, uid)
    assert not current.enabled and current.last_team_id is None
    receipt, = AgentTeamSchedules.histories(uid)[schedule.id]
    assert receipt["team_id"] is None and receipt["outcome"] == "failed"


@pytest.mark.parametrize("prior_state,old,expect_new", [
    ("planning", True, True), ("planning", False, False),
    ("plan_ready", True, False), ("starting", True, False),
])
def test_due_after_interrupted_local_planning_needs_no_visit(hermes, prior_state, old, expect_new):
    uid = f"rescue-{prior_state}-{old}"
    src, schedule = _schedule(uid, 3000)
    next_at = team_repeat.next_run_at(schedule, 3000)
    assert AgentTeamSchedules.claim(schedule.id, 3000, next_at)
    previous = AgentTeams.insert(uid, src.goal, None, "old", meta={"schedule_id": schedule.id})
    assert AgentTeamSchedules.link_run(schedule.id, 3000, next_at, previous.id)
    AgentTeams.update(previous.id, uid, status=prior_state)
    if old:
        with engine.begin() as conn:
            conn.execute(sa.text("UPDATE agent_team SET updated_at = 1 WHERE id = :id"), {"id": previous.id})
    current = AgentTeamSchedules.get_for_team(src.id, uid)
    new = asyncio.run(team_repeat.run_schedule(None, current, next_at))
    assert bool(new) == expect_new
    if expect_new:
        assert AgentTeams.get(previous.id, uid).status == "plan_failed"
        assert [c[2]["team_id"] for c in hermes if c[:2] == ("POST", "")] == [new.id]
    else:
        assert not [c for c in hermes if c[:2] == ("POST", "")]


def test_manual_and_scheduled_repeat_stop_on_missing_inputs_not_started(hermes, monkeypatch):
    user_id = "material-owner"
    items = [{"name": "brief.md", "path": "/example/missing"}]
    source = _source(user_id, inputs=items)
    calls = []
    async def unreachable_file(target, method, path, **kwargs):
        calls.append((method, path))
        assert (method, path) == ("POST", "/start/inputs-v1")
        return {"blocked": True, "input_delivery_v1": {"copied": [], "missing": [{"slot": 0, "reason": "missing"}]}}
    monkeypatch.setattr(teams_utils, "hermes_call", unreachable_file)
    user = _User(user_id)
    run = asyncio.run(team_repeat.repeat_team(None, user, source, auto_start=True, operation_id="fresh-material-run"))
    assert run.status == "start_failed" and run.meta["input_receipt"]["missing"][0]["name"] == "brief.md"
    same = asyncio.run(team_repeat.repeat_team(None, user, source, auto_start=True, operation_id="fresh-material-run"))
    assert same.id == run.id and len(calls) == 1
    schedule = AgentTeamSchedules.save_rule(user_id, source.id, None, freq="daily", time="09:00", weekday=None, day=None,
                                           tz="Asia/Shanghai", enabled=True, next_run_at=1000)
    scheduled = asyncio.run(team_repeat.run_schedule(None, schedule, now=1001))
    assert scheduled and scheduled.status == "start_failed" and scheduled.id != run.id
    assert scheduled.meta["input_receipt"]["expected"] == 1
    record = AgentTeamSchedules.get_for_team(source.id, user_id)
    assert record.last_team_id == scheduled.id and "brief.md" in record.last_error and len(calls) == 2
    assert AgentTeams.get(source.id, user_id).meta["inputs"] == items
