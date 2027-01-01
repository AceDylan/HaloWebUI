"""协作台 (agent teams) API: ownership, the plan → approve → running lifecycle, honest failure
states, reconciliation after a restart, and the Hermes proxy (faked here).

Runs against a throwaway SQLite database; the app's Alembic migrations create the schema
(which also exercises the new agent_team revision)."""

import asyncio
import json
import os
import sys
import tempfile
import time
import types
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="halo-agent-teams-test-"))
os.environ["DATA_DIR"] = str(_TMP)
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP}/webui.db"
os.environ.setdefault("WEBUI_SECRET_KEY", "agent-teams-test-secret")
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
from open_webui.models.agent_teams import AgentTeams  # noqa: E402
from open_webui.routers import teams as teams_router  # noqa: E402
from open_webui.utils import agent_teams as teams_utils  # noqa: E402
from open_webui.utils.auth import get_verified_user  # noqa: E402

PLAN = {
    "title": "计算器设计",
    "members": [
        {"name": "spec-writer", "role": "说明", "executor": "hermes"},
        {"name": "reviewer", "role": "评审", "executor": "hermes"},
    ],
    "tasks": [
        {"key": "T1", "title": "写说明", "member": "spec-writer", "depends_on": []},
        {"key": "T2", "title": "评审", "member": "reviewer", "depends_on": ["T1"]},
    ],
    "executors": ["hermes"],
}


class _User:
    def __init__(self, id: str, name: str = "Ace"):
        self.id = id
        self.name = name
        self.role = "admin"


class FakeHermes:
    def __init__(self):
        self.calls = []
        self.responses = {}
        self.fail = {}

    async def call(self, target, method, path, *, json_body=None, params=None, timeout=30):
        self.calls.append((target.headers.get("X-Halo-Owner"), method, path, json_body, params))

        def hit(key):
            m, suffix = key
            return m == method and (path.endswith(suffix) if suffix else path == "")

        for key, err in self.fail.items():
            if hit(key):
                if isinstance(err, Exception):
                    raise err
                raise teams_utils.TeamsError(*err)
        for key, value in self.responses.items():
            if hit(key):
                return value
        if (method, path) == ("POST", "/start/inputs-v1"):
            return {"board": "halo-x", "input_delivery_v1": {"copied": list(range(len(json_body["inputs"]))), "missing": []}}
        if (method, path) == ("POST", ""):  # what the plugin answers once the board is made
            return {"board": "halo-x", "created": True, "tasks": {}}
        return {}


@pytest.fixture
def hermes(monkeypatch):
    # 结论卡片 (utils/mode_card.py) is AGY's: never designed for real here
    from open_webui.utils import mode_card

    async def _no_card(text):
        return {"status": "skipped"}

    monkeypatch.setattr(mode_card, "design", _no_card)
    fake = FakeHermes()

    async def target(request, user):
        return teams_utils.HermesTarget("http://hermes", {"Authorization": "Bearer k"}, str(user.id))

    monkeypatch.setattr(teams_router, "hermes_target", target)
    monkeypatch.setattr(teams_router, "hermes_call", fake.call)
    monkeypatch.setattr(teams_utils, "hermes_call", fake.call)
    planned = []
    monkeypatch.setattr(teams_router, "start_planning", lambda team, target, feedback="", previous=None, access=None:
                        planned.append((team.id, feedback, previous)))
    fake.planned = planned
    return fake


def _client(user_id: str) -> TestClient:
    app = FastAPI()
    app.include_router(teams_router.router, prefix="/api/v1/teams")
    app.dependency_overrides[get_verified_user] = lambda: _User(user_id)
    return TestClient(app)


def _ready_team(client, hermes, user_id="u1"):
    team = client.post("/api/v1/teams/", json={"goal": "设计一个计算器"}).json()
    AgentTeams.update(team["id"], user_id, status="plan_ready", plan=PLAN, title="计算器设计")
    return team["id"]


def test_migration_created_the_table():
    assert "agent_team" in sa.inspect(engine).get_table_names()


def test_create_lists_only_own_teams_and_hides_others(hermes):
    a, b = _client("u1"), _client("u2")
    created = a.post("/api/v1/teams/", json={"goal": "  写一份调研报告  "})
    assert created.status_code == 200
    team = created.json()
    assert team["status"] == "planning" and team["goal"] == "写一份调研报告" and "user_id" not in team
    assert hermes.planned[-1][0] == team["id"]
    assert [t["id"] for t in a.get("/api/v1/teams/").json()["teams"]] == [team["id"]]
    assert b.get("/api/v1/teams/").json()["teams"] == []
    for method, path in (("get", ""), ("post", "/approve"), ("post", "/cancel"), ("get", "/events")):
        resp = getattr(b, method)(f"/api/v1/teams/{team['id']}{path}")
        assert resp.status_code == 404, (method, path)


def test_chat_must_belong_to_the_user(hermes, monkeypatch):
    monkeypatch.setattr(teams_router.Chats, "get_chat_by_id_and_user_id", lambda chat_id, user_id: None)
    resp = _client("u1").post("/api/v1/teams/", json={"goal": "x", "chat_id": "someone-elses-chat"})
    assert resp.status_code == 404


def test_planning_job_records_plan_or_real_error(hermes):
    client = _client("u1")
    team = AgentTeams.get(client.post("/api/v1/teams/", json={"goal": "目标"}).json()["id"], "u1")
    target = teams_utils.HermesTarget("http://hermes", {}, "u1")
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": PLAN}
    asyncio.run(teams_utils._plan_job(team, target, "", None))
    done = AgentTeams.get(team.id, "u1")
    assert done.status == "plan_ready" and done.title == "计算器设计" and done.plan["tasks"][1]["depends_on"] == ["T1"]
    assert hermes.calls[-1][0] == "u1" and hermes.calls[-1][3]["team_id"] == team.id

    team2 = AgentTeams.get(client.post("/api/v1/teams/", json={"goal": "目标2"}).json()["id"], "u1")
    hermes.fail[("POST", "/plan")] = (502, "模型调用失败：401")
    asyncio.run(teams_utils._plan_job(team2, target, "", None))
    failed = AgentTeams.get(team2.id, "u1")
    assert failed.status == "plan_failed" and "401" in failed.error


def test_approve_starts_once_and_failure_is_not_a_fake_running_state(hermes):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    hermes.fail[("POST", "")] = teams_utils.TeamsError(502, "Hermes 上没有协作台插件", uncertain=False)
    resp = client.post(f"/api/v1/teams/{team_id}/approve")
    assert resp.status_code == 502 and "启动失败" in resp.json()["detail"]
    row = AgentTeams.get(team_id, "u1")
    assert row.status == "start_failed" and "没有协作台插件" in row.error
    del hermes.fail[("POST", "")]
    hermes.responses[("POST", "")] = {"board": "halo-abc", "created": True, "tasks": {"T1": "t_1", "T2": "t_2"}}
    resp = client.post(f"/api/v1/teams/{team_id}/approve")
    assert resp.status_code == 200 and resp.json()["status"] == "running" and resp.json()["board"] == "halo-abc"
    body = next(c for c in hermes.calls if c[1] == "POST" and c[2] == "")[3]
    assert body["plan"]["title"] == "计算器设计" and body["team_id"] == team_id
    again = client.post(f"/api/v1/teams/{team_id}/approve")
    assert again.status_code == 409
    assert client.post(f"/api/v1/teams/{team_id}/cancel").status_code == 409


def test_edit_plan_executors_only_before_approval(hermes):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    resp = client.put(f"/api/v1/teams/{team_id}/plan", json={"members": [{"name": "reviewer", "executor": "reclaude"}]})
    assert resp.status_code == 200
    plan = resp.json()["plan"]
    assert [m["executor"] for m in plan["members"]] == ["hermes", "reclaude"] and plan["executors"] == ["hermes", "reclaude"]
    for runner in ("cchclaude", "anyclaude", "officlaude", "codex", "agy"):
        resp = client.put(f"/api/v1/teams/{team_id}/plan", json={"members": [{"name": "reviewer", "executor": runner}]})
        assert resp.status_code == 200 and resp.json()["plan"]["executors"] == sorted(["hermes", runner])
    bad = client.put(f"/api/v1/teams/{team_id}/plan", json={"members": [{"name": "reviewer", "executor": "gpt"}]})
    assert bad.status_code == 422


def test_edit_plan_records_the_users_choice_and_lets_hermes_resolve_the_runner(hermes):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    resolved = {**PLAN, "members": [
        {**PLAN["members"][0]},
        {**PLAN["members"][1], "executor": "codex", "executor_source": "user", "runner": "agy",
         "runner_note": "codex 没有登录"}]}
    hermes.responses[("POST", "/plan/resolve")] = {"ok": True, "plan": resolved}
    resp = client.put(f"/api/v1/teams/{team_id}/plan", json={"members": [{"name": "reviewer", "executor": "codex"}]})
    assert resp.status_code == 200
    sent = next(c for c in hermes.calls if c[2] == "/plan/resolve")[3]["plan"]
    assert sent["members"][1]["executor"] == "codex" and sent["members"][1]["executor_source"] == "user"
    member = resp.json()["plan"]["members"][1]
    assert member["runner"] == "agy" and "没有登录" in member["runner_note"]
    assert resp.json()["plan"]["executors"] == ["agy", "hermes"]
    # "auto" goes back to the kind's recommendation.
    AgentTeams.update(team_id, "u1", plan={**PLAN, "members": [PLAN["members"][0], {**PLAN["members"][1], "recommended": "cchclaude"}]})
    hermes.responses.pop(("POST", "/plan/resolve"))
    resp = client.put(f"/api/v1/teams/{team_id}/plan", json={"members": [{"name": "reviewer", "executor": "codex", "source": "auto"}]})
    member = resp.json()["plan"]["members"][1]
    assert member["executor"] == "cchclaude" and member["executor_source"] == "auto" and member["runner"] == "cchclaude"


def test_edit_plan_changes_a_members_model_without_touching_its_runner(hermes):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    members = [{**PLAN["members"][0], "model": "claude-chat", "model_source": "lead", "model_recommended": "claude-chat"},
               {**PLAN["members"][1], "executor_source": "goal", "model": "gpt-chat", "model_source": "default",
                "model_recommended": "gpt-chat"}]
    AgentTeams.update(team_id, "u1", plan={**PLAN, "members": members})
    resp = client.put(f"/api/v1/teams/{team_id}/plan", json={"members": [{"name": "spec-writer", "model": "deepseek-chat"}]})
    assert resp.status_code == 200, resp.text
    sent = next(c for c in hermes.calls if c[2] == "/plan/resolve")[3]["plan"]["members"]
    assert (sent[0]["model"], sent[0]["model_source"], sent[0]["model_recommended"]) == ("deepseek-chat", "user", "claude-chat")
    assert sent[0]["executor"] == "hermes" and "executor_source" not in PLAN["members"][0]  # runner untouched
    assert sent[1]["executor_source"] == "goal" and sent[1]["model"] == "gpt-chat"
    stored = AgentTeams.get(team_id, "u1").plan["members"][0]
    assert stored["model"] == "deepseek-chat" and stored["model_source"] == "user"
    # back to the lead's recommendation
    resp = client.put(f"/api/v1/teams/{team_id}/plan", json={"members": [{"name": "spec-writer", "model_source": "auto"}]})
    stored = AgentTeams.get(team_id, "u1").plan["members"][0]
    assert (stored["model"], stored["model_source"]) == ("claude-chat", "lead")
    assert client.put(f"/api/v1/teams/{team_id}/plan",
                      json={"members": [{"name": "spec-writer", "model": "x" * 81}]}).status_code == 422


def test_meta_conclusion_and_files_are_proxied_per_owner(hermes, monkeypatch):
    client, other = _client("u1"), _client("u2")
    hermes.responses[("GET", "/meta")] = {"lead_model": {"model": "gpt-chat"}}
    assert client.get("/api/v1/teams/meta").json()["lead_model"]["model"] == "gpt-chat"
    team_id = _ready_team(client, hermes)
    assert client.get(f"/api/v1/teams/{team_id}/conclusion").json()["status"] == "none"  # not started: no call
    AgentTeams.update(team_id, "u1", status="running", board="halo-x")
    hermes.responses[("GET", "/conclusion")] = {"status": "ready", "markdown": "# 结论"}
    assert client.get(f"/api/v1/teams/{team_id}/conclusion").json()["markdown"] == "# 结论"
    assert hermes.calls[-1][:3] == ("u1", "GET", f"/{team_id}/conclusion")
    hermes.responses[("POST", "/conclusion")] = {"status": "generating"}
    assert client.post(f"/api/v1/teams/{team_id}/conclusion").json()["status"] == "generating"
    fetched = []

    async def fake_file(target, path, timeout=60):
        fetched.append((target.headers["X-Halo-Owner"], path))
        return b"\x89PNG", {"Content-Type": "image/png", "Content-Disposition": "inline", "Server": "x"}

    monkeypatch.setattr(teams_router, "hermes_file", fake_file)
    resp = client.get(f"/api/v1/teams/{team_id}/files/shots/home%20page.png")
    assert resp.status_code == 200 and resp.content == b"\x89PNG" and resp.headers["content-type"] == "image/png"
    assert resp.headers["x-content-type-options"] == "nosniff" and "server" not in resp.headers
    assert fetched == [("u1", f"/{team_id}/files/shots/home%20page.png")]
    for path in ("/conclusion", "/files", "/files/a.png"):
        assert other.get(f"/api/v1/teams/{team_id}{path}").status_code == 404


def test_a_team_can_ask_for_another_lead_model(hermes):
    client = _client("u1")
    created = client.post("/api/v1/teams/", json={"goal": "写一份报告", "lead_model": "claude-chat"}).json()
    assert created["lead_model"] == "claude-chat"
    team = AgentTeams.get(created["id"], "u1")
    target = teams_utils.HermesTarget("http://hermes", {}, "u1")
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": PLAN}
    asyncio.run(teams_utils._plan_job(team, target, "", None))
    sent = [c for c in hermes.calls if c[2] == "/plan"][-1][3]
    assert sent["lead_model"] == "claude-chat"
    plain = client.post("/api/v1/teams/", json={"goal": "x"}).json()
    assert plain["lead_model"] is None


def test_replan_sends_feedback_and_previous_plan(hermes):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    resp = client.post(f"/api/v1/teams/{team_id}/replan", json={"feedback": "再加一个测试成员"})
    assert resp.status_code == 200 and resp.json()["status"] == "planning"
    assert hermes.planned[-1] == (team_id, "再加一个测试成员", PLAN)


def test_reconcile_fixes_rows_left_behind_by_a_restart(hermes):
    client = _client("u1")
    team_id = client.post("/api/v1/teams/", json={"goal": "x"}).json()["id"]
    with engine.begin() as conn:
        conn.execute(sa.text("UPDATE agent_team SET updated_at = :t WHERE id = :id"),
                     {"t": int(time.time()) - 3600, "id": team_id})
    data = client.get(f"/api/v1/teams/{team_id}").json()
    assert data["team"]["status"] == "plan_failed" and "中断" in data["team"]["error"]

    team_id = _ready_team(client, hermes)
    AgentTeams.update(team_id, "u1", status="starting")
    hermes.responses[("GET", team_id)] = {"team": {"phase": "running", "board": "halo-x"}, "tasks": []}
    assert client.get(f"/api/v1/teams/{team_id}").json()["team"]["status"] == "starting"
    hermes.responses[("GET", team_id)] = {"team": {"team_id": team_id, "phase": "completed", "board": "halo-x"},
                                          "tasks": [{"id": "t1", "status": "done"}]}
    data = client.get(f"/api/v1/teams/{team_id}").json()
    assert data["team"]["status"] == "running" and data["team"]["phase"] == "completed"
    assert data["team"]["finished_at"] and data["live"]["team"]["board"] == "halo-x"


def test_proxy_routes_pass_owner_and_validate_task_ids(hermes):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    assert client.get(f"/api/v1/teams/{team_id}/events").json()["events"] == []  # not running yet
    hermes.responses[("POST", "")] = {"board": "halo-abc"}
    client.post(f"/api/v1/teams/{team_id}/approve")
    hermes.responses[("GET", "/events")] = {"events": [{"seq": 1}], "next_after": 1}
    out = client.get(f"/api/v1/teams/{team_id}/events", params={"after": 0, "limit": 99999}).json()
    assert out["events"] == [{"seq": 1}]
    assert hermes.calls[-1][4] == {"after": 0, "limit": 2000} and hermes.calls[-1][0] == "u1"
    assert client.get(f"/api/v1/teams/{team_id}/tasks/..%2F..%2Fetc").status_code == 404
    assert client.post(f"/api/v1/teams/{team_id}/tasks/t_bad!/messages", json={"body": "x"}).status_code in (404, 422)
    hermes.responses[("POST", "/messages")] = {"comment_id": 3, "delivery": "queued"}
    msg = client.post(f"/api/v1/teams/{team_id}/tasks/t_1a2b3c4d/messages", json={"body": "加上错误处理"})
    assert msg.status_code == 200 and hermes.calls[-1][3] == {"body": "加上错误处理", "author_name": "Ace"}
    hermes.responses[("POST", "/control")] = {"state": "stopped"}
    assert client.post(f"/api/v1/teams/{team_id}/control", json={"action": "stop"}).status_code == 200
    # Old Hermes plugin: dispatch stopped, no per-worker proof. A legacy GET must not erase this.
    row = AgentTeams.get(team_id, "u1")
    assert row.phase == "attention" and not row.finished_at
    hermes.responses[("GET", f"/{team_id}")] = {"team": {"state": "stopped", "phase": "stopped"}, "tasks": []}
    detail = client.get(f"/api/v1/teams/{team_id}").json()
    assert detail["live"]["team"]["phase"] == "attention"
    assert detail["live"]["team"]["stop_confirmed"] is False
    assert not AgentTeams.get(team_id, "u1").finished_at
    hermes.responses[("POST", "/control")] = {"state": "stopped", "stop_confirmed": True}
    assert client.post(f"/api/v1/teams/{team_id}/control", json={"action": "stop"}).json()["stop_confirmed"]
    row = AgentTeams.get(team_id, "u1")
    assert row.phase == "stopped" and row.finished_at
    assert client.post(f"/api/v1/teams/{team_id}/control", json={"action": "explode"}).status_code == 422
    # 「接着做」: an older plugin says so in words; then the row is at work again
    hermes.fail[("POST", "/control")] = teams_utils.TeamsError(400, "unknown action", remote_status=400)
    old = client.post(f"/api/v1/teams/{team_id}/control", json={"action": "continue"})
    assert old.status_code == 409 and "插件还是旧版" in old.json()["detail"]
    assert AgentTeams.get(team_id, "u1").phase == "stopped"
    hermes.fail.clear()
    hermes.responses[("POST", "/control")] = {"state": "running", "changed": True, "continued": ["T2"], "waiting": []}
    hermes.responses[("GET", f"/{team_id}")] = {"team": {"state": "running", "phase": "running"}, "tasks": []}
    out = client.post(f"/api/v1/teams/{team_id}/control", json={"action": "continue"}).json()
    assert out["continued"] == ["T2"]
    row = AgentTeams.get(team_id, "u1")
    assert row.phase == "running" and row.finished_at is None and not (row.meta or {}).get("settled")
    assert _client("u2").post(f"/api/v1/teams/{team_id}/control", json={"action": "continue"}).status_code == 404


def test_feature_flag_off_hides_every_route(hermes, monkeypatch):
    monkeypatch.setattr(teams_router, "ENABLE_AGENT_TEAMS", False)
    client = _client("u1")
    assert client.get("/api/v1/teams/").status_code == 404
    assert client.post("/api/v1/teams/", json={"goal": "x"}).status_code == 404


def test_list_reads_running_teams_live_and_carries_progress_and_roster(hermes):
    client = _client("u-list")
    team_id = _ready_team(client, hermes, "u-list")
    hermes.responses[("POST", "")] = {"board": "halo-abc"}
    client.post(f"/api/v1/teams/{team_id}/approve")
    hermes.responses[("GET", team_id)] = {
        "team": {"phase": "running"},
        "tasks": [
            {"id": "t_1", "status": "done", "sub_status": "done"},
            {"id": "t_2", "status": "running", "sub_status": "running"},
        ],
    }
    listed = {t["id"]: t for t in client.get("/api/v1/teams/").json()["teams"]}[team_id]
    assert listed["progress"] == {"done": 1, "running": 1, "attention": 0, "total": 2}
    assert [m["name"] for m in listed["roster"]] == ["spec-writer", "reviewer"]
    assert listed["deletable"] is False and "plan" not in listed

    # Hermes down: the list still loads with the last recorded progress.
    hermes.fail[("GET", team_id)] = teams_utils.TeamsError(502, "Hermes 不可用", uncertain=False)
    listed = {t["id"]: t for t in client.get("/api/v1/teams/").json()["teams"]}[team_id]
    assert listed["progress"]["done"] == 1

    # Finished teams are not asked again once the lead is done with them (result written and checked).
    del hermes.fail[("GET", team_id)]
    hermes.responses[("GET", team_id)] = {"team": {"phase": "completed", "conclusion": {
        "status": "ready", "acceptance": {"status": "ready", "verdict": "met"}}}, "tasks": [
        {"id": "t_1", "status": "done"}, {"id": "t_2", "status": "done"}]}
    client.get("/api/v1/teams/")
    calls = len(hermes.calls)
    listed = {t["id"]: t for t in client.get("/api/v1/teams/").json()["teams"]}[team_id]
    assert listed["phase"] == "completed" and listed["deletable"] is True and len(hermes.calls) == calls


def test_delete_only_when_nothing_runs_and_only_your_own(hermes):
    a, b = _client("u-del"), _client("u2")
    planning = a.post("/api/v1/teams/", json={"goal": "x"}).json()["id"]
    assert a.delete(f"/api/v1/teams/{planning}").status_code == 409

    ready = _ready_team(a, hermes, "u-del")
    assert b.delete(f"/api/v1/teams/{ready}").status_code == 404
    assert a.delete(f"/api/v1/teams/{ready}").json() == {"ok": True, "id": ready}
    assert a.get(f"/api/v1/teams/{ready}").status_code == 404

    running = _ready_team(a, hermes, "u-del")
    hermes.responses[("POST", "")] = {"board": "halo-abc"}
    a.post(f"/api/v1/teams/{running}/approve")
    resp = a.delete(f"/api/v1/teams/{running}")
    assert resp.status_code == 409 and "停止" in resp.json()["detail"]
    AgentTeams.update(running, "u-del", phase="stopped")
    assert a.delete(f"/api/v1/teams/{running}").status_code == 200


# --- Hermes calling back (Telegram) -----------------------------------------------------------------

def _hermes_client(monkeypatch, owners=("u1",)):
    known = {o: _User(o) for o in owners}
    monkeypatch.setattr(teams_router.Users, "get_user_by_id", lambda uid: known.get(uid))
    teams_router._hermes_auth_cache.clear()
    app = FastAPI()
    app.include_router(teams_router.router, prefix="/api/v1/teams")
    return TestClient(app)


def test_hermes_routes_need_the_users_own_hermes_key(hermes, monkeypatch):
    client = _hermes_client(monkeypatch)
    base = "/api/v1/teams/hermes/teams"
    assert client.get(base).status_code == 401
    assert client.get(base, headers={"X-Hermes-Key": "k", "X-Halo-Owner": "nobody"}).status_code == 401
    assert client.get(base, headers={"X-Hermes-Key": "wrong", "X-Halo-Owner": "u1"}).status_code == 401
    ok = client.get(base, headers={"X-Hermes-Key": "k", "X-Halo-Owner": "u1"})
    assert ok.status_code == 200 and isinstance(ok.json()["teams"], list)
    # the browser session is not accepted on these routes, nor the Hermes key on the browser ones
    assert _client("u1").get(base).status_code == 401


def test_telegram_team_can_pick_a_workflow(hermes, monkeypatch):
    client = _hermes_client(monkeypatch)
    h = {"X-Hermes-Key": "k", "X-Halo-Owner": "u1"}
    origin = {"platform": "qqbot", "chat_id": "c1", "user_id": "c1"}
    picked = client.post("/api/v1/teams/hermes/teams", headers=h,
                         json={"goal": "给 HaloWebUI 加个按钮", "origin": origin, "workflow": "dev_pipeline"})
    assert picked.status_code == 200
    # the retired name an older plugin sends: the /work profile that took its place
    picked_meta = AgentTeams.get(picked.json()["id"], "u1").meta
    assert (picked_meta["workflow"], picked_meta["work_preset"]) == ("work", "deep")
    plain = client.post("/api/v1/teams/hermes/teams", headers=h, json={"goal": "分析一下", "origin": origin})
    assert "workflow" not in (AgentTeams.get(plain.json()["id"], "u1").meta or {})
    assert client.post("/api/v1/teams/hermes/teams", headers=h,
                       json={"goal": "x", "origin": origin, "workflow": "bogus"}).status_code == 422
    assert client.post("/api/v1/teams/hermes/teams", headers=h,
                       json={"goal": "x", "origin": origin, "workflow": "dev_lite"}).status_code == 422
    work = client.post("/api/v1/teams/hermes/teams", headers=h,
                       json={"goal": "给 HaloWebUI 加个按钮", "origin": origin, "workflow": "work", "auto_start": True,
                             "runner_prefs": {"claude": "cchclaude", "hermes": "x"}})
    assert work.status_code == 200 and work.json()["workflow"] == "work" and work.json()["auto_start"] is True
    meta = AgentTeams.get(work.json()["id"], "u1").meta
    assert meta["workflow"] == "work" and meta["runner_prefs"] == {"claude": "cchclaude"}


def test_telegram_team_runs_the_same_plan_and_approve_flow(hermes, monkeypatch):
    client = _hermes_client(monkeypatch)
    h = {"X-Hermes-Key": "k", "X-Halo-Owner": "u1"}
    created = client.post("/api/v1/teams/hermes/teams", headers=h,
                          json={"goal": "研究下雨天山上的云", "origin": {"platform": "telegram", "chat_id": "5550001",
                                                                   "user_id": "5550001", "junk": "x"}})
    assert created.status_code == 200
    team = created.json()
    assert team["status"] == "planning" and team["origin"] == "telegram" and hermes.planned[-1][0] == team["id"]
    row = AgentTeams.get(team["id"], "u1")
    assert row.meta["origin"] == {"platform": "telegram", "chat_id": "5550001", "user_id": "5550001"}
    # the owner sees it in the browser list too, marked as started from Telegram
    listed = _client("u1").get("/api/v1/teams/").json()["teams"]
    assert any(t["id"] == team["id"] and t["origin"] == "telegram" for t in listed)
    # plan ready → Hermes gets the plan card for the chat
    target = teams_utils.HermesTarget("http://hermes", {}, "u1")
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": PLAN}
    asyncio.run(teams_utils._plan_job(row, target, "", None))
    notice = next(c for c in hermes.calls if c[2] == "/notify/plan-v2")
    assert notice[3]["event"] == "plan_ready" and notice[3]["team"]["plan"]["title"] == "计算器设计"
    assert notice[3]["origin"]["chat_id"] == "5550001"
    got = client.get(f"/api/v1/teams/hermes/teams/{team['id']}", headers=h).json()
    assert got["status"] == "plan_ready" and got["plan"]["tasks"][0]["key"] == "T1"
    # approve from Telegram: same start, origin handed to Hermes for the team's notices
    hermes.responses[("POST", "")] = {"board": "halo-tg", "created": True, "tasks": {}}
    revision = got["plan_revision"]
    for bad in ({}, {"plan_revision": "outdated"}):
        assert client.post(f"/api/v1/teams/hermes/teams/{team['id']}/approve", headers=h, json=bad).status_code == 409
    assert not any(c[1:3] == ("POST", "") for c in hermes.calls)
    approved = client.post(f"/api/v1/teams/hermes/teams/{team['id']}/approve", headers=h,
                           json={"plan_revision": revision})
    assert approved.status_code == 200 and approved.json()["status"] == "running"
    start = next(c for c in hermes.calls if c[1] == "POST" and c[2] == "")
    assert start[3]["origin"]["platform"] == "telegram"
    assert client.post(f"/api/v1/teams/hermes/teams/{team['id']}/approve", headers=h).status_code == 409
    assert client.post(f"/api/v1/teams/hermes/teams/{team['id']}/cancel", headers=h).status_code == 409


def test_browser_teams_do_not_notify_hermes_about_plans(hermes):
    client = _client("u1")
    team = AgentTeams.get(client.post("/api/v1/teams/", json={"goal": "网页里发起"}).json()["id"], "u1")
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": PLAN}
    asyncio.run(teams_utils._plan_job(team, teams_utils.HermesTarget("http://hermes", {}, "u1"), "", None))
    assert not any(c[2] == "/notify" for c in hermes.calls)


def test_hermes_replan_and_cancel_and_other_owners(hermes, monkeypatch):
    client = _hermes_client(monkeypatch, owners=("u1", "u2"))
    team_id = _ready_team(_client("u1"), hermes)
    other = {"X-Hermes-Key": "k", "X-Halo-Owner": "u2"}
    assert client.get(f"/api/v1/teams/hermes/teams/{team_id}", headers=other).status_code == 404
    h = {"X-Hermes-Key": "k", "X-Halo-Owner": "u1"}
    resp = client.post(f"/api/v1/teams/hermes/teams/{team_id}/replan", headers=h, json={"feedback": "加一个评审"})
    assert resp.status_code == 200 and resp.json()["status"] == "planning"
    assert hermes.planned[-1][1] == "加一个评审"
    AgentTeams.update(team_id, "u1", status="plan_ready")
    assert client.post(f"/api/v1/teams/hermes/teams/{team_id}/cancel", headers=h).json()["status"] == "cancelled"


def test_hermes_stops_a_running_team_for_its_owner(hermes, monkeypatch):
    client = _hermes_client(monkeypatch, owners=("u1", "u2"))
    team_id = _ready_team(_client("u1"), hermes)
    h, url = {"X-Hermes-Key": "k", "X-Halo-Owner": "u1"}, f"/api/v1/teams/hermes/teams/{team_id}/stop"
    assert client.post(url, headers=h).status_code == 409  # still a plan: 「取消」
    AgentTeams.update(team_id, "u1", status="running", phase="running")
    assert client.post(url, headers={**h, "X-Halo-Owner": "u2"}).status_code == 404
    hermes.responses[("POST", "/control")] = {"state": "stopped", "stop_confirmed": False, "unconfirmed_tasks": [{"task_id": "t"}]}
    assert client.post(url, headers=h).json()["stop_confirmed"] is False
    row = AgentTeams.get(team_id, "u1")
    assert row.phase == "attention" and not row.finished_at and row.meta["stop_verification_pending"]
    hermes.responses[("POST", "/control")] = {"state": "stopped", "stop_confirmed": True}
    assert client.post(url, headers=h).json()["stop_confirmed"] is True
    row = AgentTeams.get(team_id, "u1")
    assert row.phase == "stopped" and row.finished_at and not row.meta["stop_verification_pending"]
    assert [c[3]["action"] for c in hermes.calls if c[2].endswith("/control")] == ["stop", "stop"]


def test_events_pass_the_visible_flag(hermes):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    AgentTeams.update(team_id, "u1", status="running", phase="running")
    client.get(f"/api/v1/teams/{team_id}/events?after=3&visible=1")
    client.get(f"/api/v1/teams/{team_id}/events?after=4")
    params = [c[4] for c in hermes.calls if c[2].endswith("/events")]
    assert params[-2] == {"after": 3, "limit": 500, "visible": "1"} and "visible" not in params[-1]


# --- teams on a project ------------------------------------------------------------------------------

def test_project_choice_reaches_the_lead_and_replan_can_change_it(hermes):
    client = _client("u1")
    team = AgentTeams.get(client.post("/api/v1/teams/", json={"goal": "给 HaloWebUI 加接口", "project": "/root/HaloWebUI"})
                          .json()["id"], "u1")
    assert team.meta["project"] == "/root/HaloWebUI"
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": {**PLAN, "project": {"path": "/root/HaloWebUI",
                                                                                     "name": "HaloWebUI"}}}
    asyncio.run(teams_utils._plan_job(team, teams_utils.HermesTarget("http://hermes", {}, "u1"), "", None))
    assert next(c for c in hermes.calls if c[2] == "/plan")[3]["project"] == "/root/HaloWebUI"
    got = client.get(f"/api/v1/teams/{team.id}").json()["team"]
    assert got["project"] == {"name": "HaloWebUI", "path": "/root/HaloWebUI"}
    client.post(f"/api/v1/teams/{team.id}/replan", json={"feedback": "", "project": ""})
    assert AgentTeams.get(team.id, "u1").meta["project"] == "none"


def test_change_routes_are_proxied_only_for_running_teams(hermes):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    assert client.get(f"/api/v1/teams/{team_id}/changes").status_code == 409
    AgentTeams.update(team_id, "u1", status="running", phase="completed")
    hermes.responses[("GET", "/changes")] = {"project": {"branch": "halo/x"}, "files": []}
    assert client.get(f"/api/v1/teams/{team_id}/changes").json()["project"]["branch"] == "halo/x"
    client.get(f"/api/v1/teams/{team_id}/changes/diff", params={"path": "src/a.py"})
    assert hermes.calls[-1][2].endswith("/changes/diff") and hermes.calls[-1][4] == {"path": "src/a.py"}
    assert client.post(f"/api/v1/teams/{team_id}/changes/push", json={"what": "main"}).status_code == 422
    client.post(f"/api/v1/teams/{team_id}/changes/push", json={"what": "branch"})
    assert hermes.calls[-1][2].endswith("/changes/push") and hermes.calls[-1][3] == {"what": "branch"}
    client.post(f"/api/v1/teams/{team_id}/changes/merge")
    assert hermes.calls[-1][2].endswith("/changes/merge")
    assert _client("u2").post(f"/api/v1/teams/{team_id}/changes/merge").status_code == 404


def test_auto_deploy_and_deploy_routes(hermes):
    client = _client("u1")
    created = client.post("/api/v1/teams/", json={"goal": "给 HaloWebUI 加部署模块", "auto_deploy": True}).json()
    assert created["auto_deploy"] is True
    team_id = created["id"]
    AgentTeams.update(team_id, "u1", status="plan_ready", plan=PLAN, title="部署模块")

    # Toggle before approval updates HaloWebUI meta without calling Hermes
    res = client.post(f"/api/v1/teams/{team_id}/changes/auto-deploy", json={"enabled": False})
    assert res.status_code == 200 and res.json() == {"auto_deploy": False}
    assert AgentTeams.get(team_id, "u1").meta["auto_deploy"] is False

    # Running team proxies both auto-deploy and deploy
    AgentTeams.update(team_id, "u1", status="running", phase="completed")
    res = client.post(f"/api/v1/teams/{team_id}/changes/auto-deploy", json={"enabled": True})
    assert res.status_code == 200 and hermes.calls[-1][2].endswith("/changes/auto-deploy")
    assert hermes.calls[-1][3] == {"enabled": True}

    hermes.responses[("POST", "/changes/deploy")] = {"deploy": {"status": "running", "step": "merge"}}
    dep = client.post(f"/api/v1/teams/{team_id}/changes/deploy", json={"cleanup": False})
    assert dep.status_code == 200 and dep.json()["deploy"]["status"] == "running"
    assert hermes.calls[-1][2].endswith("/changes/deploy") and hermes.calls[-1][3] == {"cleanup": False}
    hermes.responses[("POST", "/changes/rollback")] = {"rollback": {"status": "running", "step": "revert"}}
    back = client.post(f"/api/v1/teams/{team_id}/changes/rollback")
    assert back.status_code == 200 and back.json()["rollback"]["step"] == "revert" and hermes.calls[-1][2].endswith("/changes/rollback")
    assert _client("u2").post(f"/api/v1/teams/{team_id}/changes/rollback").status_code == 404
    assert _client("u2").post(f"/api/v1/teams/{team_id}/changes/deploy", json={}).status_code == 404

    assert teams_utils.result_settled({"conclusion": {"status": "ready"}, "deploy": {"status": "running"}}) is False
    assert teams_utils.result_settled({"conclusion": {"status": "ready"}, "deploy": {"status": "succeeded"}}) is True


def test_lead_routes_are_proxied_and_new_work_reopens_a_finished_team(hermes):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    assert client.post(f"/api/v1/teams/{team_id}/adjust", json={"text": "加个测试"}).status_code == 409  # not running
    AgentTeams.update(team_id, "u1", status="running", phase="completed", finished_at=int(time.time()))
    hermes.responses[("POST", "/adjust")] = {"id": "abcd1234", "status": "thinking"}
    out = client.post(f"/api/v1/teams/{team_id}/adjust", json={"text": "加个测试"}).json()
    assert out["status"] == "thinking" and hermes.calls[-1][3] == {"text": "加个测试", "actor": "Ace"}
    assert client.post(f"/api/v1/teams/{team_id}/adjust", json={"text": ""}).status_code == 422
    client.post(f"/api/v1/teams/{team_id}/adjust/gaps")
    assert hermes.calls[-1][2].endswith("/adjust/gaps")
    assert AgentTeams.get(team_id, "u1").phase == "completed"  # the lead is writing the tasks
    hermes.responses[("POST", "/adjust/gaps")] = {"applied": True, "reopened": True, "added": ["T4"]}
    client.post(f"/api/v1/teams/{team_id}/adjust/gaps")
    assert AgentTeams.get(team_id, "u1").phase == "running"
    AgentTeams.update(team_id, "u1", phase="completed", finished_at=int(time.time()))
    assert client.post(f"/api/v1/teams/{team_id}/change/../apply").status_code == 404
    assert client.post(f"/api/v1/teams/{team_id}/change/abcd1234/explode").status_code == 422
    hermes.responses[("POST", "/change/abcd1234/apply")] = {"applied": True, "reopened": True, "added": ["T4"]}
    assert client.post(f"/api/v1/teams/{team_id}/change/abcd1234/apply").json()["added"] == ["T4"]
    row = AgentTeams.get(team_id, "u1")
    assert row.phase == "running" and row.finished_at is None  # back at work
    client.post(f"/api/v1/teams/{team_id}/change/abcd1234/discard")
    assert hermes.calls[-1][2].endswith("/change/abcd1234/discard")
    client.post(f"/api/v1/teams/{team_id}/tasks/t_1a2b3c4d/diagnosis/apply")
    assert hermes.calls[-1][2].endswith("/tasks/t_1a2b3c4d/diagnosis/apply") and hermes.calls[-1][3] == {"actor": "Ace"}
    assert client.post(f"/api/v1/teams/{team_id}/tasks/t_bad!/diagnosis/apply").status_code == 404
    assert _client("u2").post(f"/api/v1/teams/{team_id}/adjust", json={"text": "x"}).status_code == 404
    # reopened from elsewhere (Telegram): the page reading the live phase clears finished_at too
    AgentTeams.update(team_id, "u1", phase="completed", finished_at=int(time.time()))
    hermes.responses[("GET", team_id)] = {"team": {"phase": "running"}, "tasks": []}
    data = client.get(f"/api/v1/teams/{team_id}").json()
    assert data["team"]["phase"] == "running" and data["team"]["finished_at"] is None


def test_hermes_sync_reads_the_live_phase_after_a_telegram_change(hermes, monkeypatch):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    AgentTeams.update(team_id, "u1", status="running", phase="completed", finished_at=int(time.time()))
    hermes.responses[("GET", team_id)] = {"team": {"phase": "running"}, "tasks": []}
    bare = _hermes_client(monkeypatch)
    assert bare.post(f"/api/v1/teams/hermes/teams/{team_id}/sync",
                     headers={"X-Hermes-Key": "wrong", "X-Halo-Owner": "u1"}).status_code == 401
    out = bare.post(f"/api/v1/teams/hermes/teams/{team_id}/sync", headers={"X-Hermes-Key": "k", "X-Halo-Owner": "u1"})
    assert out.status_code == 200 and out.json()["phase"] == "running"
    assert AgentTeams.get(team_id, "u1").finished_at is None


def test_auto_start_skips_approval_only_when_every_member_can_run(hermes, monkeypatch):
    client = _client("u1")
    created = client.post("/api/v1/teams/", json={"goal": "直接开始的目标", "auto_start": True}).json()
    assert created["auto_start"] is True
    team = AgentTeams.get(created["id"], "u1")
    target = teams_utils.HermesTarget("http://hermes", {}, "u1")
    runnable = {**PLAN, "members": [{**m, "runner": "hermes"} for m in PLAN["members"]]}
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": runnable}
    hermes.responses[("POST", "")] = {"board": "halo-auto", "created": True, "tasks": {}}
    asyncio.run(teams_utils._plan_job(team, target, "", None))
    row = AgentTeams.get(team.id, "u1")
    assert row.status == "running" and row.board == "halo-auto" and row.approved_at
    assert any(c[1] == "POST" and c[2] == "" and c[3]["team_id"] == team.id for c in hermes.calls)

    # a member with no runner available: the plan waits for the user, as without auto-start
    team2 = AgentTeams.get(client.post("/api/v1/teams/", json={"goal": "目标二", "auto_start": True}).json()["id"], "u1")
    down = {**PLAN, "members": [{**PLAN["members"][0], "runner": None}, {**PLAN["members"][1], "runner": "hermes"}]}
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": down}
    asyncio.run(teams_utils._plan_job(team2, target, "", None))
    assert AgentTeams.get(team2.id, "u1").status == "plan_ready"

    # without auto_start nothing starts on its own
    team3 = AgentTeams.get(client.post("/api/v1/teams/", json={"goal": "目标三"}).json()["id"], "u1")
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": runnable}
    asyncio.run(teams_utils._plan_job(team3, target, "", None))
    assert AgentTeams.get(team3.id, "u1").status == "plan_ready"

    # a start that fails is recorded, not a fake running state; Telegram gets the outcome
    team4 = AgentTeams.get(client.post("/api/v1/teams/", json={"goal": "目标四", "auto_start": True}).json()["id"], "u1")
    AgentTeams.update(team4.id, "u1", meta={**(team4.meta or {}), "origin": {"platform": "telegram", "chat_id": "5"}})
    team4 = AgentTeams.get(team4.id, "u1")
    hermes.fail[("POST", "")] = teams_utils.TeamsError(502, "Hermes 不可用", uncertain=False)
    asyncio.run(teams_utils._plan_job(team4, target, "", None))
    row4 = AgentTeams.get(team4.id, "u1")
    assert row4.status == "start_failed" and "启动失败" in row4.error
    notice = [c for c in hermes.calls if c[2] == "/notify"][-1]
    assert notice[3]["event"] == "start_failed"


# --- where the conclusion goes: the chat, a follow-up chat, the knowledge base ------------------------

CONCLUSION = {
    "status": "ready",
    "markdown": "# 结论\n\n见图：\n![走势](charts/a.png)\n\n/root/work/agent-teams/halo-x/charts/b.png\n\n"
                "[外链](https://example.com/x) [报告](report.md#part)\n\n```\n![原样](raw.png)\n```",
    "entry": {"status": "ready", "generated_at": 1700000123, "model": "gpt-chat",
              "acceptance": {"status": "ready", "verdict": "partial", "summary": "少一张图",
                             "gaps": [{"title": "补图", "detail": "缺月度图"}]}},
    "workspace": "/root/work/agent-teams/halo-x",
    "files": [{"path": "charts/a.png"}, {"path": "charts/b.png"}, {"path": "report.md"}],
    "tasks": [],
}


def _finished_team(client, hermes, user_id="u1", chat_id=None):
    team_id = _ready_team(client, hermes, user_id)
    AgentTeams.update(team_id, user_id, status="running", phase="completed", finished_at=int(time.time()),
                      chat_id=chat_id)
    hermes.responses[("GET", "/conclusion")] = CONCLUSION
    hermes.responses[("GET", team_id)] = {"team": {"phase": "completed"}, "tasks": []}
    return team_id


def test_the_result_picture_lands_in_the_image_studio_gallery_once(hermes, monkeypatch):
    from open_webui.models.image_studio import ImageStudioItems
    from open_webui.routers import images as images_router

    fetched, stored = [], []

    async def fake_file(target, path, *, timeout=60):
        fetched.append(path)
        if path.endswith(".prompt.md"):
            return ("# result-1.png 的生图提示词\n\n- 模型：gpt-image\n\n## 提示词\n\n````\n画一张手绘信息图\n内容：计算器\n````\n"
                    .encode()), {"Content-Type": "text/plain; charset=utf-8"}
        return b"\x89PNG fake", {"Content-Type": "image/png"}

    def fake_upload(request, metadata, data, content_type, user):
        stored.append((metadata, data, content_type, user.id))
        return f"/api/v1/files/f{len(stored)}/content"

    monkeypatch.setattr(teams_utils, "hermes_file", fake_file)
    monkeypatch.setattr(images_router, "upload_image", fake_upload)
    client = _client("u1")
    team_id = _finished_team(client, hermes)
    picture = {"status": "ready", "path": "images/result-1.png", "prompt_path": "images/result-1.prompt.md",
               "template": "手绘万能图", "at": 1700000200}
    hermes.responses[("GET", team_id)] = {"team": {"phase": "completed", "conclusion": {"illustration": picture}},
                                          "tasks": []}
    bare = _hermes_client(monkeypatch)
    h = {"X-Hermes-Key": "k", "X-Halo-Owner": "u1"}
    out = bare.post(f"/api/v1/teams/hermes/teams/{team_id}/illustrated", headers=h, json={})
    assert out.status_code == 200 and out.json() == {"added": True, "url": "/api/v1/files/f1/content"}
    assert stored == [({"agent_team": team_id, "path": "images/result-1.png"}, b"\x89PNG fake", "image/png", "u1")]
    (item,) = [i for i in ImageStudioItems.get_items_by_user_id("u1", "gallery") if i.data.get("teamId") == team_id]
    assert item.data["url"] == "/api/v1/files/f1/content" and item.data["createdAt"] == 1700000200000
    assert item.data["prompt"] == "画一张手绘信息图\n内容：计算器" and item.data["model"] == "gpt-image"
    assert not ImageStudioItems.get_items_by_user_id("u1", "history")  # the history is the workbench's own
    # told again (the hand-over to the chat checks too): no second copy
    assert bare.post(f"/api/v1/teams/hermes/teams/{team_id}/illustrated", headers=h, json={}).json()["added"] is False
    assert bare.post(f"/api/v1/teams/hermes/teams/{team_id}/concluded", headers=h, json={}).json()["posted"] is False
    assert len(stored) == 1
    # a new picture for the same team is added next to the first
    hermes.responses[("GET", team_id)]["team"]["conclusion"]["illustration"] = {**picture, "path": "images/result-2.png",
                                                                               "at": 1700000300}
    assert bare.post(f"/api/v1/teams/hermes/teams/{team_id}/illustrated", headers=h, json={}).json()["added"] is True
    assert len([i for i in ImageStudioItems.get_items_by_user_id("u1", "gallery") if i.data.get("teamId") == team_id]) == 2
    # nothing drawn yet / drawing: nothing to add
    hermes.responses[("GET", team_id)]["team"]["conclusion"]["illustration"] = {"status": "generating"}
    assert bare.post(f"/api/v1/teams/hermes/teams/{team_id}/illustrated", headers=h, json={}).json() == {
        "added": False, "reason": "no picture"}


def test_the_chat_lists_each_requirement_with_its_result():
    from open_webui.utils.agent_team_outputs import _acceptance_lines

    shot = {"kind": "screenshot", "text": "手机 390 宽", "path": ".halo/evidence/a.png"}
    text = "\n".join(_acceptance_lines({"acceptance": {
        "status": "ready", "verdict": "partial", "summary": "差一项", "refills": [{"at": 1}],
        "gaps": [{"title": "导出成 PDF", "detail": "只有图片"}],
        "items": [
            {"title": "导出按钮", "result": "pass", "evidence": [shot, {"kind": "test", "text": "12 passed"}, {"kind": "code", "path": "src/a.ts"}]},
            {"title": "导出成 PDF", "result": "fail", "detail": "只有\n图片", "grade": "missing"},
            {"title": "线上能打开", "result": "unverified", "grade": "after_release"}]}}, "t1"))
    assert "负责人验收：部分达成 · 差一项" in text
    assert "✅ **导出按钮** 通过：[手机 390 宽](/api/v1/teams/t1/files/.halo/evidence/a.png)；12 passed；`src/a.ts`" in text
    assert "❌ **导出成 PDF** 失败：只有 图片" in text and "⚪ **线上能打开** 未验证：上线后自动核验" in text
    assert "已自动补做 1 次" in text and all(line.startswith(">") for line in text.splitlines())


def test_the_conclusion_goes_into_the_chat_the_team_came_from(hermes, monkeypatch):
    from open_webui.utils import hermes_notify

    shown = []

    async def show(request, **kwargs):
        shown.append(kwargs)
        return {"status": True, "chat_id": kwargs["chat_id"], "duplicate": len(shown) > 1}

    monkeypatch.setattr(hermes_notify, "show_notification_report", show)
    monkeypatch.setattr(teams_router.Chats, "get_chat_by_id_and_user_id",
                        lambda chat_id, user_id: object() if chat_id == "chat-1" and user_id == "u1" else None)
    from open_webui.utils import agent_team_outputs as outputs

    monkeypatch.setattr(outputs.Chats, "get_chat_by_id_and_user_id",
                        lambda chat_id, user_id: object() if chat_id == "chat-1" and user_id == "u1" else None)
    client = _client("u1")
    team_id = _finished_team(client, hermes, chat_id="chat-1")
    bare = _hermes_client(monkeypatch)
    h = {"X-Hermes-Key": "k", "X-Halo-Owner": "u1"}
    out = bare.post(f"/api/v1/teams/hermes/teams/{team_id}/concluded", headers=h, json={"telegram": True})
    assert out.status_code == 200 and out.json() == {"posted": True, "chat_id": "chat-1", "duplicate": False}
    call = shown[0]
    assert call["chat_id"] == "chat-1" and call["source"] == "team" and call["run_id"] == f"team:{team_id}:1700000123"
    assert call["push"] is False and "design" not in call and call["quiet"] is False  # Telegram already told them
    assert call["max_chars"] >= 60000  # the complete result, not a 20000-char report
    content = call["content"]
    assert f"](/api/v1/teams/{team_id}/files/charts/a.png)" in content
    assert f"![charts/b.png](/api/v1/teams/{team_id}/files/charts/b.png)" in content  # a bare path of a known image
    assert "(https://example.com/x)" in content and f"(/api/v1/teams/{team_id}/files/report.md#part)" in content
    assert "![原样](raw.png)" in content  # code blocks stay as written
    assert "负责人验收：部分达成" in content and "**补图**：缺月度图" in content
    assert f"(/teams/{team_id}/conclusion)" in content
    # the way to the page, its files and its record: one line the chat shows as buttons
    assert content.rstrip().splitlines()[-1] == (
        f"在协作台看：[结果页](/teams/{team_id}/conclusion) · [产出文件](/teams/{team_id}/conclusion#files)"
        f" · [过程记录](/teams/{team_id}/conclusion#process)")
    assert "/root/work/agent-teams/halo-x" in call["notice"] and "计算器设计" in call["notice"]
    team = client.get(f"/api/v1/teams/{team_id}").json()["team"]
    assert team["outputs"]["chat_posted"] == {"generated_at": 1700000123}
    # the same version again: the chat dedups it; without Telegram the away push may go out
    bare.post(f"/api/v1/teams/hermes/teams/{team_id}/concluded", headers=h, json={})
    assert shown[1]["push"] is True
    # a team with no chat, or whose chat is gone: nothing to post
    lone = _finished_team(client, hermes)
    assert bare.post(f"/api/v1/teams/hermes/teams/{lone}/concluded", headers=h, json={}).json()["posted"] is False
    gone = _finished_team(client, hermes, chat_id="deleted-chat")
    assert bare.post(f"/api/v1/teams/hermes/teams/{gone}/concluded", headers=h, json={}).json()["reason"] == "chat gone"
    assert len(shown) == 2
    # not the owner's team: 404; a busy chat: 409 so Hermes tries again later
    other = _hermes_client(monkeypatch, owners=("u1", "u2"))
    assert other.post(f"/api/v1/teams/hermes/teams/{team_id}/concluded",
                      headers={"X-Hermes-Key": "k", "X-Halo-Owner": "u2"}, json={}).status_code == 404

    async def busy(request, **kwargs):
        raise hermes_notify.HermesNotifyError(409, "chat is busy with another run; retry later")

    monkeypatch.setattr(hermes_notify, "show_notification_report", busy)
    assert bare.post(f"/api/v1/teams/hermes/teams/{team_id}/concluded", headers=h, json={}).status_code == 409


def test_a_long_complete_result_goes_into_the_chat_whole(hermes):
    from open_webui.utils import agent_team_outputs as outputs

    client = _client("u1")
    team = AgentTeams.get(_finished_team(client, hermes, chat_id="chat-1"), "u1")
    body = "# 科学戒烟行动指南\n\n" + "完整的一句话。" * 6000  # ~42 000 characters
    content = outputs.chat_content(team, {**CONCLUSION, "markdown": body})
    assert content.count("完整的一句话。") == 6000 and "结果较长" not in content
    assert len(content) <= outputs.CHAT_POST_MAX_CHARS
    huge = outputs.chat_content(team, {**CONCLUSION, "markdown": "长" * 90000})
    assert "结果较长" in huge and len(huge) <= outputs.CHAT_POST_MAX_CHARS
    assert "完整结果" in outputs.notice_text(team, CONCLUSION)


def test_follow_up_opens_a_new_chat_with_the_conclusion_for_a_team_without_one(hermes, monkeypatch):
    from open_webui.models.chats import Chats
    from open_webui.utils import hermes_sessions

    async def model(request, user, model_id=None):
        return {"id": "conn.hermes-agent", "selection_id": "modelref::openai::personal::id:conn::hermes-agent",
                "name": "Hermes", "model_ref": {"provider": "openai", "connection_id": "conn"}}

    monkeypatch.setattr(hermes_sessions, "resolve_hermes_model", model)
    from open_webui.utils import hermes_notify

    monkeypatch.setattr(hermes_notify.Users, "get_user_by_id", lambda uid: _User(uid))
    client = _client("u1")
    team_id = _finished_team(client, hermes)
    out = client.post(f"/api/v1/teams/{team_id}/conclusion/chat")
    assert out.status_code == 200, out.text
    body = out.json()
    assert body["created"] is True and body["posted"] is True
    chat = Chats.get_chat_by_id_and_user_id(body["chat_id"], "u1")
    assert chat is not None and chat.title == "计算器设计"
    history = chat.chat["history"]
    reply = history["messages"][history["currentId"]]
    notice = history["messages"][reply["parentId"]]
    assert notice["role"] == "user" and notice["hermes_notice"] == {"source": "team", "run_id": f"team:{team_id}:1700000123"}
    assert "/root/work/agent-teams/halo-x" in notice["content"]
    assert reply["role"] == "assistant" and reply["done"] is True
    assert reply["model"] == "modelref::openai::personal::id:conn::hermes-agent"
    assert chat.chat["models"] == [reply["model"]] and notice["models"] == [reply["model"]]
    assert reply["model_ref"] == {"provider": "openai", "connection_id": "conn"} and "# 结论" in reply["content"]
    row = AgentTeams.get(team_id, "u1")
    assert row.chat_id == body["chat_id"] and row.meta["chat_posted"]["generated_at"] == 1700000123
    # again: back to the same chat, the conclusion is already there
    again = client.post(f"/api/v1/teams/{team_id}/conclusion/chat").json()
    assert again == {"chat_id": body["chat_id"], "created": False, "posted": False}
    assert len(Chats.get_chat_by_id(body["chat_id"]).chat["history"]["messages"]) == 2
    # no conclusion yet / someone else's team
    hermes.responses[("GET", "/conclusion")] = {"status": "generating", "markdown": "", "entry": {}}
    assert client.post(f"/api/v1/teams/{_finished_team(client, hermes)}/conclusion/chat").status_code == 200
    hermes.responses[("GET", "/conclusion")] = {"status": "none", "markdown": "", "entry": {}}
    fresh = _ready_team(client, hermes)
    AgentTeams.update(fresh, "u1", status="running", phase="completed")
    assert client.post(f"/api/v1/teams/{fresh}/conclusion/chat").status_code == 409
    assert _client("u2").post(f"/api/v1/teams/{team_id}/conclusion/chat").status_code == 404


def test_saving_the_conclusion_to_the_knowledge_base(hermes, monkeypatch):
    from open_webui.models.knowledge import Knowledges
    from open_webui.routers import files as files_router
    from open_webui.routers import knowledge as knowledge_router

    uploads, removed = [], []

    class Stored:
        def __init__(self, id):
            self.id = id

    def upload(request, file, user=None, file_metadata=None, process=True, processing_mode=None):
        uploads.append((file.filename, file.content_type, file.file.read().decode(), file_metadata, process))
        return Stored(f"file-{len(uploads)}")

    def add(request, id, form_data, user=None):
        kb = Knowledges.get_knowledge_by_id(id)
        data = dict(kb.data or {})
        data["file_ids"] = [*(data.get("file_ids") or []), form_data.file_id]
        Knowledges.update_knowledge_data_by_id(id=id, data=data)

    def remove(id, form_data, user=None):
        removed.append(form_data.file_id)
        kb = Knowledges.get_knowledge_by_id(id)
        data = dict(kb.data or {})
        data["file_ids"] = [f for f in data.get("file_ids") or [] if f != form_data.file_id]
        Knowledges.update_knowledge_data_by_id(id=id, data=data)

    monkeypatch.setattr(files_router, "upload_file", upload)
    monkeypatch.setattr(knowledge_router, "add_file_to_knowledge_by_id", add)
    monkeypatch.setattr(knowledge_router, "remove_file_from_knowledge_by_id", remove)
    client = _client("u-kb")
    team_id = _finished_team(client, hermes, "u-kb")
    out = client.post(f"/api/v1/teams/{team_id}/conclusion/knowledge")
    assert out.status_code == 200, out.text
    body = out.json()
    assert body["knowledge_name"] == "协作结论" and body["file_id"] == "file-1" and body["duplicate"] is False
    kb = Knowledges.get_knowledge_by_id(body["knowledge_id"])
    assert kb.user_id == "u-kb" and kb.access_control == {}  # private, not shared
    name, ctype, text, meta, process = uploads[0]
    assert name == "计算器设计 · 结论.md" and ctype == "text/markdown" and meta == {"agent_team": team_id} and not process
    assert text.startswith("# 计算器设计 · 结论") and "设计一个计算器" in text and "# 结论" in text
    assert client.get(f"/api/v1/teams/{team_id}").json()["team"]["outputs"]["knowledge"] == {
        "id": kb.id, "generated_at": 1700000123}
    # the same version again: nothing new
    again = client.post(f"/api/v1/teams/{team_id}/conclusion/knowledge").json()
    assert again["duplicate"] is True and len(uploads) == 1
    # a rewritten conclusion replaces the team's file in the same base
    hermes.responses[("GET", "/conclusion")] = {**CONCLUSION, "entry": {**CONCLUSION["entry"], "generated_at": 1700000999}}
    newer = client.post(f"/api/v1/teams/{team_id}/conclusion/knowledge").json()
    assert newer["knowledge_id"] == kb.id and newer["file_id"] == "file-2" and newer["replaced"] is True
    assert removed == ["file-1"] and Knowledges.get_knowledge_by_id(kb.id).data["file_ids"] == ["file-2"]
    # another team of the same user goes into the same base; from Telegram too (no vault mounted)
    monkeypatch.setattr(teams_router, "vault_dir", lambda: None)
    other = _finished_team(client, hermes, "u-kb")
    bare = _hermes_client(monkeypatch, owners=("u-kb",))
    tg = bare.post(f"/api/v1/teams/hermes/teams/{other}/knowledge", headers={"X-Hermes-Key": "k", "X-Halo-Owner": "u-kb"})
    assert tg.status_code == 200 and tg.json()["knowledge_id"] == kb.id
    assert Knowledges.get_knowledge_by_id(kb.id).data["file_ids"] == ["file-2", "file-3"]


def test_an_admins_telegram_save_goes_into_the_obsidian_vault(hermes, monkeypatch, tmp_path):
    monkeypatch.setattr(teams_router, "vault_dir", lambda: tmp_path)
    hermes.responses[("POST", "/vault-save")] = {"ok": True, "path": "知识库/计算器设计.md", "action": "created"}
    client = _client("u-vault")
    team_id = _finished_team(client, hermes, "u-vault")
    bare = _hermes_client(monkeypatch, owners=("u-vault",))
    out = bare.post(f"/api/v1/teams/hermes/teams/{team_id}/knowledge",
                    headers={"X-Hermes-Key": "k", "X-Halo-Owner": "u-vault"})
    assert out.status_code == 200, out.text
    assert out.json()["vault_path"] == "知识库/计算器设计.md"
    owner, method, path, body, _params = hermes.calls[-1]
    assert (owner, method, path) == ("u-vault", "POST", "/vault-save")
    assert body["source_kind"] == "team" and body["source_id"] == team_id and body["category"] == "knowledge"
    assert body["title"] == "计算器设计" and "# 结论" in body["content"]
    # the web page's key for the same version: one note whichever button was pressed
    assert body["idempotency_key"] == f"team:{team_id}:1700000123:knowledge"
    complete = "甲" * 31999 + "尾"
    hermes.responses[("GET", "/conclusion")] = {**CONCLUSION, "markdown": complete}
    url = f"/api/v1/teams/hermes/teams/{team_id}/knowledge"
    auth = {"X-Hermes-Key": "k", "X-Halo-Owner": "u-vault"}
    assert bare.post(url, headers=auth).status_code == 200
    assert hermes.calls[-1][3]["content"] == complete
    before = sum(path == "/vault-save" for _, _, path, _, _ in hermes.calls)
    hermes.responses[("GET", "/conclusion")] = {**CONCLUSION, "markdown": complete + "！"}
    resp = bare.post(url, headers=auth)
    assert resp.status_code == 422 and "完整 Markdown" in resp.json()["detail"]
    assert sum(path == "/vault-save" for _, _, path, _, _ in hermes.calls) == before

    # An older notice's button, once the lead archived this version: its note, not a second one.
    def archived(at):
        return {**CONCLUSION, "entry": {**CONCLUSION["entry"], "vault_archive": {
            "status": "saved", "action": "create", "path": "项目/计算器.md", "at": at}}}

    hermes.responses[("GET", "/conclusion")] = archived(1700000200)
    out = bare.post(url, headers=auth).json()
    assert out["vault_path"] == "项目/计算器.md" and out["action"] == "deduped"
    assert sum(path == "/vault-save" for _, _, path, _, _ in hermes.calls) == before
    hermes.responses[("GET", "/conclusion")] = archived(1700000100)  # rewritten after the archive
    assert bare.post(url, headers=auth).json()["vault_path"] == "知识库/计算器设计.md"
    assert sum(path == "/vault-save" for _, _, path, _, _ in hermes.calls) == before + 1


# --- stage: where the team is, what happens now, how long it may still take ----------------------

def test_every_stage_says_where_the_team_is_and_how_long_it_may_take(hermes):
    # Its own user: the list refreshes at most LIST_REFRESH_LIMIT teams at work, and in a
    # full run "u1" already has more than that from other tests in the shared database.
    owner = "u-stage-list"
    client = _client(owner)
    team_id = client.post("/api/v1/teams/", json={"goal": "调研三个看板工具"}).json()["id"]

    def listed():
        return next(t for t in client.get("/api/v1/teams/").json()["teams"] if t["id"] == team_id)

    # planning: the lead's current step on Hermes and how long plans take there
    hermes.responses[("GET", "/plan/progress")] = {
        "progress": {"step": "model", "text": "负责人（gpt-chat）在理解目标、挑选成员、拆分带依赖的任务",
                     "model": "gpt-chat", "attempt": 1},
        "typical": {"median": 40, "p75": 70, "basis": "本机最近 12 次"}}
    stage = client.get(f"/api/v1/teams/{team_id}").json()["stage"]
    assert stage["key"] == "planning" and "gpt-chat" in stage["now"] and stage["model"] == "gpt-chat"
    assert 0 < stage["eta"]["seconds"] <= 40 and stage["eta"]["high"] >= stage["eta"]["seconds"]
    assert "本机最近 12 次" in stage["eta"]["basis"]
    assert [s["state"] for s in stage["steps"]] == ["active", "pending", "pending", "pending", "pending"]
    assert [c for c in hermes.calls if c[2] == "/plan/progress"][-1][4] == {"team_id": team_id}
    assert listed()["stage"]["key"] == "planning"
    # Hermes does not answer: the stage still says what is going on, on typical numbers
    hermes.fail[("GET", "/plan/progress")] = (502, "x")
    stage = client.get(f"/api/v1/teams/{team_id}").json()["stage"]
    assert stage["key"] == "planning" and stage["now"] and stage["eta"]["seconds"] > 0
    hermes.fail.clear()

    # plan ready: waiting for you, and how long it takes once approved
    AgentTeams.update(team_id, owner, status="plan_ready",
                      plan={**PLAN, "estimate": {"seconds": 540, "high": 760, "basis": "按本机最近 8 次 hermes 调研任务的用时估算"}})
    stage = client.get(f"/api/v1/teams/{team_id}").json()["stage"]
    assert stage["key"] == "approval" and stage["after_approval"]["seconds"] == 540
    assert [s["state"] for s in stage["steps"]][:2] == ["done", "active"]
    assert listed()["stage"]["after_approval"] == 540 and listed()["stage"]["after_approval_high"] == 760

    # running: Hermes' own stage, stamped with the snapshot's time so the page can count down
    AgentTeams.update(team_id, owner, status="running", phase="running")
    hermes.responses[("GET", team_id)] = {
        "team": {"phase": "running", "stage": {"key": "running", "label": "成员执行中", "now": "#T1 researcher：搜索 · 看板工具",
                                               "eta": {"seconds": 300, "high": 420, "basis": "按…"}}},
        "tasks": [], "generated_at": 1790000000}
    stage = client.get(f"/api/v1/teams/{team_id}").json()["stage"]
    assert stage["key"] == "running" and stage["at"] == 1790000000 and stage["eta"]["seconds"] == 300
    brief = listed()["stage"]
    assert brief["now"].startswith("#T1") and brief["eta"] == 300 and brief["eta_high"] == 420

    # just finished: the list still reads it while the lead writes and checks the result
    hermes.responses[("GET", team_id)] = {
        "team": {"phase": "completed", "conclusion": {"status": "generating"},
                 "stage": {"key": "concluding", "label": "整理完整结果", "now": "负责人在整合",
                           "eta": {"seconds": 30, "high": 50}}},
        "tasks": [], "generated_at": 1790000100}
    AgentTeams.update(team_id, owner, phase="completed", finished_at=int(time.time()))
    assert listed()["stage"]["key"] == "concluding" and listed()["stage"]["key"] == "concluding"
    hermes.responses[("GET", team_id)] = {
        "team": {"phase": "completed", "conclusion": {"status": "ready", "acceptance": {"status": "ready"}},
                 "stage": {"key": "done", "label": "已完成", "now": "完整结果已经整理好"}},
        "tasks": [], "generated_at": 1790000200}
    assert listed()["stage"]["key"] == "done"
    mine = lambda: sum(1 for c in hermes.calls if c[2] == f"/{team_id}")  # noqa: E731
    calls = mine()
    assert "stage" not in listed() and mine() == calls  # settled: not asked again


def test_a_held_release_is_on_the_list_until_it_is_decided(hermes):
    owner = "u-held"
    client = _client(owner)
    team_id = client.post("/api/v1/teams/", json={"goal": "做导出"}).json()["id"]
    AgentTeams.update(team_id, owner, status="running", phase="completed", plan=PLAN, finished_at=int(time.time()))
    release = {"state": "held", "label": "发布被扣下，等你决定", "reason": "导出按钮没做到"}
    live = {"phase": "completed", "conclusion": {"status": "ready", "acceptance": {"status": "ready", "verdict": "partial"}},
            "deploy": {"status": "skipped", "hold": "acceptance"},
            "stage": {"key": "done", "label": release["label"], "now": release["reason"], "release": {**release, "gaps": []}}}
    hermes.responses[("GET", team_id)] = {"team": live, "tasks": [], "generated_at": 1790000200}

    def listed():
        return next(t for t in client.get("/api/v1/teams/").json()["teams"] if t["id"] == team_id)

    row = listed()
    assert row["progress"]["release"] == release and row["stage"]["release"] == "held"
    # settled, but read on: it may be decided from Telegram
    assert listed()["progress"]["release"]["state"] == "held"
    # 「仍然发布」 here: no longer waiting for the user, and read again until it is over
    hermes.responses[("POST", f"{team_id}/changes/deploy")] = {"deploy": {"status": "running"}}
    assert client.post(f"/api/v1/teams/{team_id}/changes/deploy", json={"cleanup": True}).status_code == 200
    team = AgentTeams.get(team_id, owner)
    assert "release" not in team.meta["progress"] and team.meta["settled"] is False
    live.update(deploy={"status": "succeeded"}, stage={"key": "done", "label": "已完成", "now": "完整结果已经整理好"})
    assert "release" not in listed()["progress"]
    # one that repairs itself waits for nobody
    recovering = {"team": {"stage": {"release": {"state": "recovering", "label": "正在自动处理"}}}, "tasks": []}
    assert "release" not in teams_utils.snapshot_progress(recovering)


def test_a_plan_that_draws_takes_the_users_own_image_templates_along(hermes):
    from open_webui.models.image_studio import ImageStudioItemForm, ImageStudioItems

    ImageStudioItems.upsert_items("u-img", [
        ImageStudioItemForm(id="halo_hand_v1_auto_style", kind="template", data={
            "name": "手绘万能图 · 自动选画风与画幅", "tags": ["图解"],
            "config": {"prompt": "请把下面的内容画成一张手绘信息图。\n\n内容：", "aspectRatio": "3:2", "size": "1536x1024"}}),
        ImageStudioItemForm(id="no-prompt", kind="template", data={"name": "空模板", "config": {}}),
        ImageStudioItemForm(id="g1", kind="gallery", data={"name": "一张旧图", "config": {"prompt": "x"}}),
    ])
    ImageStudioItems.upsert_items("u-other", [ImageStudioItemForm(id="theirs", kind="template", data={
        "name": "别人的模板", "config": {"prompt": "y"}})])
    client = _client("u-img")
    drawing = {**PLAN, "members": [*PLAN["members"], {"name": "illustrator", "role": "插画师", "kind": "image",
                                                    "executor": "hermes"}]}
    hermes.responses[("POST", "")] = {"board": "halo-img", "created": True, "tasks": {}}
    team_id = client.post("/api/v1/teams/", json={"goal": "画一张图解"}).json()["id"]
    AgentTeams.update(team_id, "u-img", status="plan_ready", plan=drawing, title="图解")
    assert client.post(f"/api/v1/teams/{team_id}/approve").status_code == 200
    body = [c for c in hermes.calls if c[1] == "POST" and c[2] == ""][-1][3]
    assert [t["name"] for t in body["image_templates"]] == ["手绘万能图 · 自动选画风与画幅"]
    assert body["image_templates"][0]["prompt"].endswith("内容：") and body["image_templates"][0]["aspect"] == "3:2"
    # a plan that does not draw sends none
    plain = client.post("/api/v1/teams/", json={"goal": "写个说明"}).json()["id"]
    AgentTeams.update(plain, "u-img", status="plan_ready", plan=PLAN, title="说明")
    assert client.post(f"/api/v1/teams/{plain}/approve").status_code == 200
    body = [c for c in hermes.calls if c[1] == "POST" and c[2] == ""][-1][3]
    assert "image_templates" not in body
    # every team takes the template its result is drawn in on its own once written: 「手绘万能图」
    assert body["conclusion_template"]["id"] == "halo_hand_v1_auto_style"
    assert body["conclusion_template"]["prompt"].endswith("内容：") and body["conclusion_template"]["aspect"] == "3:2"


def test_the_result_picture_template_is_found_by_name_and_left_out_without_one(hermes):
    from open_webui.models.image_studio import ImageStudioItemForm, ImageStudioItems

    ImageStudioItems.upsert_items("u-pic", [
        ImageStudioItemForm(id="把结论生成图片", kind="template", data={
            "name": "把结论生成图片", "config": {"prompt": "结论图。\n\n内容：", "aspectRatio": "1:1"}}),
        ImageStudioItemForm(id="copy-1", kind="template", data={
            "name": "手绘万能图（我的副本）", "config": {"prompt": "手绘。\n\n内容：", "aspectRatio": "3:2"}}),
    ])
    hermes.responses[("POST", "")] = {"board": "halo-pic", "created": True, "tasks": {}}
    for user, expected in (("u-pic", "手绘万能图（我的副本）"), ("u-none", None)):
        client = _client(user)
        team_id = client.post("/api/v1/teams/", json={"goal": "写个说明"}).json()["id"]
        AgentTeams.update(team_id, user, status="plan_ready", plan=PLAN, title="说明")
        assert client.post(f"/api/v1/teams/{team_id}/approve").status_code == 200
        body = [c for c in hermes.calls if c[1] == "POST" and c[2] == ""][-1][3]
        assert (body.get("conclusion_template") or {}).get("name") == expected


def test_the_result_can_be_drawn_in_one_of_the_users_image_templates(hermes):
    from open_webui.models.image_studio import ImageStudioItemForm, ImageStudioItems

    ImageStudioItems.upsert_items("u-draw", [ImageStudioItemForm(id="halo_daily_v2_knowledge_card", kind="template", data={
        "name": "知识卡片 · 小红书封面", "tags": ["社交媒体"],
        "config": {"prompt": "做成一张竖版知识卡片。\n\n内容：", "aspectRatio": "2:3", "size": "1024x1536"}})])
    client = _client("u-draw")
    hermes.responses[("GET", "/meta")] = {"lead": {"model": "gpt-chat"}}
    meta = client.get("/api/v1/teams/meta").json()
    assert meta["image_templates"] == [{"id": "halo_daily_v2_knowledge_card", "name": "知识卡片 · 小红书封面",
                                        "tags": ["社交媒体"], "aspect": "2:3"}]  # names only, no prompts
    team_id = _ready_team(client, hermes, "u-draw")
    AgentTeams.update(team_id, "u-draw", status="running", phase="completed")
    hermes.responses[("POST", "/conclusion/illustrate")] = {"status": "generating", "template": "知识卡片 · 小红书封面"}
    out = client.post(f"/api/v1/teams/{team_id}/conclusion/illustrate", json={"template_id": "halo_daily_v2_knowledge_card"})
    assert out.status_code == 200 and out.json()["status"] == "generating"
    call = [c for c in hermes.calls if c[2] == f"/{team_id}/conclusion/illustrate"][-1]
    assert call[3]["template"]["prompt"].endswith("内容：") and call[3]["template"]["aspect"] == "2:3"
    # no template: Hermes' own hand-drawn infographic; someone else's / unknown template: 404
    client.post(f"/api/v1/teams/{team_id}/conclusion/illustrate", json={})
    assert [c for c in hermes.calls if c[2] == f"/{team_id}/conclusion/illustrate"][-1][3] == {}
    assert client.post(f"/api/v1/teams/{team_id}/conclusion/illustrate", json={"template_id": "theirs"}).status_code == 404


# --- 派发方式「协作台」: a chat message becomes a team ------------------------------------------------

def test_a_chat_message_becomes_a_team_with_what_was_said_before(hermes, monkeypatch):
    from open_webui.utils import agent_team_dispatch as dispatch

    messages = [
        {"role": "system", "content": "你是助手"},
        {"role": "user", "content": "我在考虑戒烟"},
        {"role": "assistant", "content": [{"type": "text", "text": "可以先定一个戒烟日。"}]},
        {"role": "user", "content": "帮我做一份完整的戒烟计划，配一张激励海报"},
    ]
    goal, ask = dispatch.goal_from(messages)
    assert ask == "帮我做一份完整的戒烟计划，配一张激励海报"
    assert goal.startswith(ask) and "用户：我在考虑戒烟" in goal and "Hermes：可以先定一个戒烟日。" in goal
    assert goal.index("我在考虑戒烟") < goal.index("可以先定一个戒烟日")  # oldest first
    long = [{"role": "user", "content": "旧" * 5000}, {"role": "user", "content": "新问题"}]
    assert len(dispatch.goal_from(long)[0]) < 1400  # one earlier turn is cut, not the whole goal
    assert dispatch.goal_from([{"role": "assistant", "content": "x"}]) == ("", "")

    emitted, saved, titles, planned = [], [], {"chat-9": "新对话"}, []
    from open_webui.utils import mode_chats
    metadata_jobs = []
    monkeypatch.setattr(mode_chats, "schedule_chat_metadata", lambda *args, **kwargs: metadata_jobs.append((args, kwargs)))
    jobs = []

    async def emitter(event):
        emitted.append(event)

    monkeypatch.setattr("open_webui.socket.main.get_event_emitter", lambda metadata: emitter)
    monkeypatch.setattr("open_webui.tasks.create_task", lambda coro, id=None, owner_id=None, **kw: (jobs.append(coro) or "task-1", None))
    monkeypatch.setattr(dispatch, "start_planning", lambda team, target, access=None: planned.append(team))
    monkeypatch.setattr(dispatch, "hermes_target", teams_router.hermes_target)
    monkeypatch.setattr(dispatch.Chats, "upsert_message_to_chat_by_id_and_message_id",
                        lambda chat_id, message_id, fields: saved.append((chat_id, message_id, fields)))
    monkeypatch.setattr(dispatch.Chats, "get_chat_title_by_id", lambda chat_id: titles.get(chat_id))
    monkeypatch.setattr(dispatch.Chats, "update_chat_title_by_id",
                        lambda chat_id, title: titles.__setitem__(chat_id, title))
    monkeypatch.setattr(dispatch, "attachments", lambda metadata, user: [{"name": "体检报告.pdf", "path": "/data/uploads/a.pdf"}])
    user = _User("u-chat")
    out = asyncio.run(dispatch.run_team_dispatch(None, {"messages": messages, "hermes_options": {"dispatch": "team", "delivery": "manual"}}, user,
                                                 {"chat_id": "chat-9", "message_id": "m-2"}, "hermes-agent"))
    assert out == {"status": True, "task_id": "task-1"}
    asyncio.run(jobs[0])
    team = planned[0]
    assert team.chat_id == "chat-9" and team.goal.startswith("帮我做一份完整的戒烟计划")
    assert team.meta["auto_start"] is True and team.meta["inputs"] == [{"name": "体检报告.pdf", "path": "/data/uploads/a.pdf"}]
    assert team.meta["delivery_policy"] == "manual" and team.meta["auto_deploy"] is False
    chat_id, message_id, fields = saved[0]
    assert (chat_id, message_id) == ("chat-9", "m-2") and fields["done"] is True
    assert fields["team_dispatch"] == {"team_id": team.id} and "已交给协作台" in fields["content"]
    assert "附带的 1 个文件" in fields["content"]
    assert metadata_jobs[0][1]["messages"] == [{"role": "user", "content": ask}]
    assert metadata_jobs[0][1]["user_message_count"] == 2
    event = emitted[0]
    assert event["type"] == "chat:completion" and event["data"]["team_dispatch"] == {"team_id": team.id}
    assert event["data"]["title"] == "新对话"  # smart naming runs independently after dispatch
    # the sidebar reads its list again: the chat's new name and its 协作 mark
    assert emitted[1] == {"type": "chat:title", "data": "新对话"}

    # no Hermes connection: the reply says so, no team
    async def no_target(request, user):
        raise teams_utils.TeamsError(403, "你的账号没有可用的 Hermes 连接，不能使用协作台")

    monkeypatch.setattr(dispatch, "hermes_target", no_target)
    saved.clear()
    jobs.clear()
    asyncio.run(dispatch.run_team_dispatch(None, {"messages": messages}, user,
                                           {"chat_id": "chat-9", "message_id": "m-3"}, "hermes-agent"))
    asyncio.run(jobs[0])
    fields = saved[0][2]
    assert "team_dispatch" not in fields and "没有可用的 Hermes 连接" in fields["content"] and fields["error"]


def test_the_composer_says_what_becomes_of_the_changes():
    from open_webui.utils import agent_team_dispatch as dispatch
    from open_webui.utils import team_chats

    def picked(value):
        return dispatch.picked_delivery({"hermes_options": {"dispatch": "team", "delivery": value}})

    assert [picked(v) for v in ("auto", "manual", "analysis", "push", None)] == ["auto", "manual", "analysis", "", ""]
    assert dispatch.picked_delivery({}) == "" and dispatch.picked_delivery(None) == ""

    def meta(goal, delivery):
        out = {}
        teams_utils.set_delivery_policy(out, goal)
        if "delivery_policy" not in out:
            teams_utils.set_delivery_policy(out, "", delivery)
        return out

    assert meta("修一下登录页", "auto") == {"delivery_policy": "auto"}  # released as before
    assert meta("修一下登录页", "manual") == {"delivery_policy": "manual", "auto_deploy": False}
    assert meta("【仅分析】登录页", "auto")["delivery_policy"] == "analysis"  # typed in front of it: that wins
    # the card says so
    team = types.SimpleNamespace(title="登录页", meta={"auto_start": True, "delivery_policy": "manual"})
    assert "等你发布" in team_chats.card_text(team)
    team.meta["delivery_policy"] = "auto"
    assert "等你发布" not in team_chats.card_text(team)


def test_files_given_with_the_goal_reach_the_lead_and_the_team(hermes, monkeypatch):
    from open_webui.env import DATA_DIR
    from open_webui.models.files import FileForm, Files
    from open_webui.utils import hermes_agent

    monkeypatch.setenv("HERMES_AGENT_HOST_DATA_DIR", "/srv/halowebui/data")
    hermes_agent._HOST_DATA_DIR_CACHE.clear()
    data_dir = str(DATA_DIR).rstrip("/")
    Files.insert_new_file("u-files", FileForm(id="f-pdf", filename="体检报告.pdf", path=f"{data_dir}/uploads/f-pdf_体检报告.pdf",
                                              meta={"content_type": "application/pdf"}))
    Files.insert_new_file("u-files", FileForm(id="f-img", filename="舌苔.png", path=f"{data_dir}/uploads/f-img_舌苔.png",
                                              meta={"content_type": "image/png"}))
    Files.insert_new_file("u-other", FileForm(id="f-theirs", filename="x.txt", path=f"{data_dir}/uploads/x.txt"))
    client = _client("u-files")
    # a file that is not there is refused (404), nothing is created (another user's file is refused the
    # same way for non-admins, see _attachment_host_paths)
    before = len(AgentTeams.list_for_user("u-files"))
    assert client.post("/api/v1/teams/", json={"goal": "看看", "files": ["f-missing"]}).status_code == 404
    assert len(AgentTeams.list_for_user("u-files")) == before
    team = client.post("/api/v1/teams/", json={"goal": "根据体检报告和照片给饮食建议", "files": ["f-pdf", "f-img"]}).json()
    assert team["inputs"] == ["体检报告.pdf", "舌苔.png"]  # images too
    row = AgentTeams.get(team["id"], "u-files")
    assert row.meta["inputs"] == [{"name": "体检报告.pdf", "path": "/srv/halowebui/data/uploads/f-pdf_体检报告.pdf"},
                                  {"name": "舌苔.png", "path": "/srv/halowebui/data/uploads/f-img_舌苔.png"}]
    # the lead plans knowing their names; the start hands Hermes the files to copy
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": PLAN}
    asyncio.run(teams_utils._plan_job(row, teams_utils.HermesTarget("http://h", {}, "u-files"), "", None))
    plan_call = [c for c in hermes.calls if c[2] == "/plan"][-1]
    assert plan_call[3]["inputs"] == ["体检报告.pdf", "舌苔.png"]
    assert client.post(f"/api/v1/teams/{team['id']}/approve").status_code == 200
    body = [c for c in hermes.calls if c[1] == "POST" and c[2] == "/start/inputs-v1"][-1][3]
    assert [i["name"] for i in body["inputs"]] == ["体检报告.pdf", "舌苔.png"]
    hermes_agent._HOST_DATA_DIR_CACHE.clear()


def test_a_big_workspace_file_comes_through_whole():
    """A conclusion's picture (megabytes) used to arrive as its first chunk only: a broken image."""
    from aiohttp import web

    body = bytes(range(256)) * (3 * 4096)  # 3 MB

    async def serve_file(request):
        resp = web.StreamResponse(headers={"Content-Type": "image/png"})
        await resp.prepare(request)
        for i in range(0, len(body), 50_000):  # in pieces, like a real network
            await resp.write(body[i:i + 50_000])
            await asyncio.sleep(0)
        await resp.write_eof()
        return resp

    async def run():
        app = web.Application()
        app.router.add_get("/v1/halo-teams/team-1/files/images/big.png", serve_file)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        try:
            target = teams_utils.HermesTarget(f"http://127.0.0.1:{port}", {}, "u1")
            return await teams_utils.hermes_file(target, "/team-1/files/images/big.png")
        finally:
            await runner.cleanup()

    data, headers = asyncio.run(run())
    assert len(data) == len(body) and data == body and headers["Content-Type"] == "image/png"


# --- 助手库: the lead records assistant decisions, approval writes them once -----------------------

ASSISTANT_PROMPT = "你是一位资深的数据可视化分析师。先澄清目标和读者，再选图表类型、核对数据口径，最后自查数字和单位。" * 3
UPGRADED_PROMPT = ASSISTANT_PROMPT + "新增：每张图都写明数据来源和统计口径，数字和单位逐一核对。"
NEW_PROMPT = "你是报告撰稿人。先列提纲，再按结论先行写成报告，引用数据注明来源，最后通读自查错别字和逻辑。" * 2


def _library_row(model_id, name, prompt, user_id="u1", version=1):
    from open_webui.models.models import ModelForm, ModelMeta, ModelParams, Models

    Models.delete_model_by_id(model_id)
    return Models.insert_new_model(
        ModelForm(id=model_id, base_model_id="gpt-4o", name=name,
                  meta=ModelMeta(description=f"{name}的说明", assistant={"source": "manual", "domain": "数据", "version": version}),
                  params=ModelParams(system=prompt), access_control={}, is_active=True),
        user_id,
    )


class FakeAccess:
    """The user's library as AssistantAccess would read it, straight from the model table."""

    def __init__(self, user_id="u1", may_write=True, ids=("asst-viz",)):
        self.user = _User(user_id)
        self.writable = may_write
        self.ids = list(ids)
        self.loads = 0

    def may_write(self):
        return self.writable

    async def library(self):
        from open_webui.models.models import Models
        from open_webui.utils import assistant_library as lib

        self.loads += 1
        assistants = []
        for model_id in self.ids:
            row = Models.get_model_by_id(model_id)
            if row is None or not row.is_active or lib.lib_meta(row.meta)["archived"]:
                continue
            assistants.append(lib.model_entry({"id": row.id, "name": row.name, "info": row.model_dump()}, self.user))
        bases = [{"id": "gpt-4o", "name": "gpt-4o"}]
        return {"assistants": assistants, "bases": bases, "default_base": "gpt-4o", "may_write": self.writable}


LIB_PLAN = {
    "title": "季度报告",
    "members": [
        {"name": "analyst", "role": "数据分析", "executor": "hermes",
         "assistant": {"ref": "model:asst-viz", "id": "asst-viz", "name": "图表分析师", "action": "update",
                       "proposal": "model:asst-viz", "version": 1, "reason": "做图表的老手"}},
        {"name": "charter", "role": "作图", "executor": "hermes",
         "assistant": {"ref": "model:asst-viz", "id": "asst-viz", "name": "图表分析师", "action": "update",
                       "proposal": "model:asst-viz", "version": 1}},
        {"name": "writer", "role": "撰写", "executor": "hermes",
         "assistant": {"ref": "", "id": "", "name": "报告撰稿人", "emoji": "📝", "action": "create", "proposal": "new:A1"}},
        {"name": "reviewer", "role": "评审", "executor": "hermes",
         "assistant": {"id": "18", "name": "测试工程师", "emoji": "🧪", "kind": "code"}},  # a plan from before the library
    ],
    "tasks": [
        {"key": "T1", "title": "分析", "member": "analyst", "depends_on": []},
        {"key": "T2", "title": "作图", "member": "charter", "depends_on": ["T1"]},
        {"key": "T3", "title": "撰写", "member": "writer", "depends_on": ["T2"]},
        {"key": "T4", "title": "评审", "member": "reviewer", "depends_on": ["T3"]},
    ],
    "assistant_proposals": [
        {"key": "model:asst-viz", "action": "update", "ref": "model:asst-viz", "name": "图表分析师",
         "system_prompt": UPGRADED_PROMPT, "change": "会注明数据口径", "version": 1},
        {"key": "new:A1", "action": "create", "name": "报告撰稿人", "emoji": "📝", "domain": "写作",
         "description": "把分析写成报告", "system_prompt": NEW_PROMPT, "change": ""},
    ],
    "assistant_library": {"may_write": True},
    "executors": ["hermes"],
}


@pytest.fixture
def library_writes(monkeypatch):
    """Every write the assistant library makes, counted (the real ones still happen)."""
    from open_webui.utils import assistant_library as lib

    calls = []
    real_create, real_upgrade = lib.create_assistant, lib.upgrade_assistant

    def create(user, spec, **kw):
        calls.append(("create", spec["name"], kw.get("run_ref")))
        return real_create(user, spec, **kw)

    def upgrade(user, model_id, spec, **kw):
        calls.append(("update", model_id, kw.get("run_ref")))
        return real_upgrade(user, model_id, spec, **kw)

    monkeypatch.setattr(lib, "create_assistant", create)
    monkeypatch.setattr(lib, "upgrade_assistant", upgrade)
    return calls


def test_the_plan_request_carries_the_users_library_and_preferred_assistant(hermes):
    _library_row("asst-viz", "图表分析师", ASSISTANT_PROMPT + "x" * 400)
    client = _client("u1")
    created = client.post("/api/v1/teams/", json={"goal": "做一份季度数据图表报告",
                                                  "assistants": ["model:asst-viz", "bogus", "builtin:590"]}).json()
    assert created["preferred_assistants"] == ["model:asst-viz", "builtin:590"]
    team = AgentTeams.get(created["id"], "u1")
    target = teams_utils.HermesTarget("http://hermes", {}, "u1")
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": PLAN}
    asyncio.run(teams_utils._plan_job(team, target, "", None, FakeAccess()))
    body = next(c for c in hermes.calls if c[2] == "/plan")[3]
    library = body["library"]
    assert library["may_write"] is True and library["max_create"] == 2 and library["max_update"] == 2
    entry = next(a for a in library["assistants"] if a["ref"] == "model:asst-viz")
    assert entry["name"] == "图表分析师" and entry["editable"] is True and entry["version"] == 1
    assert entry["domain"] == "数据" and len(entry["prompt"]) <= 301 and entry["prompt"].endswith("…")
    assert "system" not in entry and "base" not in entry
    assert library["preferred"] == ["model:asst-viz", "builtin:590"]
    assert any(t["ref"] == "builtin:590" for t in library["templates"])
    # a library that cannot be read leaves it out; the plan still goes ahead
    class Broken(FakeAccess):
        async def library(self):
            raise RuntimeError("no models")

    hermes.calls.clear()
    team2 = AgentTeams.get(client.post("/api/v1/teams/", json={"goal": "另一个"}).json()["id"], "u1")
    asyncio.run(teams_utils._plan_job(team2, target, "", None, Broken()))
    assert "library" not in next(c for c in hermes.calls if c[2] == "/plan")[3]
    assert AgentTeams.get(team2.id, "u1").status == "plan_ready"


def test_drafts_replans_and_cancels_write_nothing(hermes, library_writes):
    _library_row("asst-viz", "图表分析师", ASSISTANT_PROMPT)
    client = _client("u1")
    team = AgentTeams.get(client.post("/api/v1/teams/", json={"goal": "季度报告"}).json()["id"], "u1")
    target = teams_utils.HermesTarget("http://hermes", {}, "u1")
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": LIB_PLAN}
    asyncio.run(teams_utils._plan_job(team, target, "", None, FakeAccess()))
    row = AgentTeams.get(team.id, "u1")
    assert row.status == "plan_ready" and row.plan["assistant_proposals"][0]["system_prompt"] == UPGRADED_PROMPT
    shown = client.get(f"/api/v1/teams/{team.id}").json()["team"]["plan"]
    assert shown["members"][0]["assistant"]["action"] == "update" and shown["assistant_proposals"][1]["name"] == "报告撰稿人"
    assert client.post(f"/api/v1/teams/{team.id}/replan", json={"feedback": "换个人"}).status_code == 200
    AgentTeams.update(team.id, "u1", status="plan_ready", plan=LIB_PLAN)
    assert client.post(f"/api/v1/teams/{team.id}/cancel").status_code == 200
    assert client.delete(f"/api/v1/teams/{team.id}").status_code == 200
    assert library_writes == []
    from open_webui.models.models import Models
    assert Models.get_model_by_id("asst-viz").params.model_dump()["system"] == ASSISTANT_PROMPT


def test_approval_writes_once_and_a_retried_start_reuses_it(hermes, library_writes, monkeypatch):
    from open_webui.models.models import Models
    from open_webui.utils import assistant_library as lib

    _library_row("asst-viz", "图表分析师", ASSISTANT_PROMPT)
    access = FakeAccess()
    monkeypatch.setattr(teams_router, "AssistantAccess", lambda request, user: access)
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    AgentTeams.update(team_id, "u1", plan=LIB_PLAN)
    hermes.fail[("POST", "")] = teams_utils.TeamsError(502, "Hermes 不可用", uncertain=False)
    assert client.post(f"/api/v1/teams/{team_id}/approve").status_code == 502
    row = AgentTeams.get(team_id, "u1")
    assert row.status == "start_failed"
    applied = row.plan["assistants_applied"]
    assert applied["run_ref"] == f"team:{team_id}"
    members = applied["members"]
    # one upgrade shared by two members (one new version), one new assistant, the old template plan
    assert [c[0] for c in library_writes] == ["update", "create"]
    assert all(c[2] == f"team:{team_id}" for c in library_writes)
    assert members["analyst"]["action"] == members["charter"]["action"] == "update"
    assert members["analyst"]["version"] == 2 and members["analyst"]["system"] == UPGRADED_PROMPT
    assert members["analyst"]["before"]["system"] == ASSISTANT_PROMPT
    assert members["writer"]["action"] == "create" and members["writer"]["saved"] is True
    new_row = Models.get_model_by_id(members["writer"]["id"])
    assert new_row.meta.model_dump()["hidden"] is True and lib.lib_meta(new_row.meta)["source"] == "team"
    assert members["reviewer"]["action"] == "template" and members["reviewer"]["ref"] == "builtin:18"
    assert lib.lib_meta(Models.get_model_by_id("asst-viz").meta)["version"] == 2

    # approve again after the failed start: the same choices, nothing written again
    del hermes.fail[("POST", "")]
    hermes.responses[("POST", "")] = {"board": "halo-lib", "created": True, "tasks": {}}
    resp = client.post(f"/api/v1/teams/{team_id}/approve")
    assert resp.status_code == 200 and resp.json()["status"] == "running"
    assert len(library_writes) == 2
    assert lib.lib_meta(Models.get_model_by_id("asst-viz").meta)["version"] == 2
    body = [c for c in hermes.calls if c[1] == "POST" and c[2] == ""][-1][3]
    snaps = body["member_assistants"]
    assert snaps["analyst"]["system"] == UPGRADED_PROMPT and snaps["analyst"]["version"] == 2
    assert snaps["charter"]["id"] == "asst-viz" and snaps["writer"]["system"] == NEW_PROMPT
    assert snaps["reviewer"]["action"] == "template" and len(snaps["reviewer"]["system"]) > 20
    assert "assistants_applied" not in body["plan"] and "before" not in snaps["analyst"]
    # the page sees the choices; the prompt only of the upgrade (to undo it), never the old one
    shown = resp.json()["plan"]["assistants_applied"]["members"]
    assert shown["analyst"]["system"] == UPGRADED_PROMPT and "before" not in shown["analyst"]
    assert "system" not in shown["writer"] and shown["writer"]["hasSystem"] is True

    # 「撤销升级」: the library undoes it, the team records it
    assert client.post(f"/api/v1/teams/{team_id}/assistants/reverted", json={"id": "asst-viz"}).status_code == 409
    lib.undo_run(_User("u1"), "asst-viz", f"team:{team_id}", after_system=UPGRADED_PROMPT)
    resp = client.post(f"/api/v1/teams/{team_id}/assistants/reverted", json={"id": "asst-viz"})
    assert resp.status_code == 200
    shown = resp.json()["plan"]["assistants_applied"]["members"]
    assert shown["analyst"]["reverted"] is True and shown["charter"]["reverted"] is True
    assert Models.get_model_by_id("asst-viz").params.model_dump()["system"] == ASSISTANT_PROMPT
    assert _client("u2").post(f"/api/v1/teams/{team_id}/assistants/reverted", json={"id": "asst-viz"}).status_code == 404


def test_an_assistant_gone_by_approval_leaves_the_plain_role(hermes, library_writes, monkeypatch):
    from open_webui.models.models import Models

    Models.delete_model_by_id("asst-viz")
    monkeypatch.setattr(teams_router, "AssistantAccess", lambda request, user: FakeAccess())
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    plan = json.loads(json.dumps(LIB_PLAN))
    plan["members"][1]["assistant"] = {"ref": "model:asst-viz", "id": "asst-viz", "name": "图表分析师", "action": "use"}
    AgentTeams.update(team_id, "u1", plan=plan)
    hermes.responses[("POST", "")] = {"board": "halo-gone", "created": True, "tasks": {}}
    resp = client.post(f"/api/v1/teams/{team_id}/approve")
    assert resp.status_code == 200, resp.text
    members = resp.json()["plan"]["assistants_applied"]["members"]
    for name, role in (("analyst", "数据分析"), ("charter", "作图")):
        assert members[name]["action"] == "generic" and "不在助手库" in members[name]["note"] and role in members[name]["note"]
    assert [c[0] for c in library_writes] == ["create"]  # the upgrade had nothing left to upgrade
    snaps = [c for c in hermes.calls if c[1] == "POST" and c[2] == ""][-1][3]["member_assistants"]
    assert snaps["analyst"] == {"action": "generic", "note": members["analyst"]["note"]}


def test_an_assistant_edited_after_planning_is_not_overwritten(hermes, library_writes, monkeypatch):
    from open_webui.models.models import Models
    from open_webui.utils import assistant_library as lib

    _library_row("asst-viz", "图表分析师", "用户后来手动改过的设定" * 10, version=2)  # the plan read version 1
    monkeypatch.setattr(teams_router, "AssistantAccess", lambda request, user: FakeAccess())
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    AgentTeams.update(team_id, "u1", plan=LIB_PLAN)
    hermes.responses[("POST", "")] = {"board": "halo-cas", "created": True, "tasks": {}}
    members = client.post(f"/api/v1/teams/{team_id}/approve").json()["plan"]["assistants_applied"]["members"]
    assert members["analyst"]["action"] == "temporary" and "刚被改过" in members["analyst"]["note"]
    assert Models.get_model_by_id("asst-viz").params.model_dump()["system"].startswith("用户后来手动改过")
    assert lib.lib_meta(Models.get_model_by_id("asst-viz").meta)["version"] == 2


def test_without_the_right_to_save_everything_is_for_this_run_only(hermes, library_writes, monkeypatch):
    _library_row("asst-viz", "图表分析师", ASSISTANT_PROMPT)
    monkeypatch.setattr(teams_router, "AssistantAccess", lambda request, user: FakeAccess(may_write=False))
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    AgentTeams.update(team_id, "u1", plan=LIB_PLAN)
    hermes.responses[("POST", "")] = {"board": "halo-ro", "created": True, "tasks": {}}
    members = client.post(f"/api/v1/teams/{team_id}/approve").json()["plan"]["assistants_applied"]["members"]
    assert {members[n]["action"] for n in ("analyst", "charter", "writer")} == {"temporary"}
    assert library_writes == []
    snaps = [c for c in hermes.calls if c[1] == "POST" and c[2] == ""][-1][3]["member_assistants"]
    assert snaps["analyst"]["system"] == UPGRADED_PROMPT and snaps["writer"]["system"] == NEW_PROMPT


def test_edit_plan_keeps_the_assistant_decisions(hermes):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    applied = {"run_ref": f"team:{team_id}", "at": 1, "members": {}}
    AgentTeams.update(team_id, "u1", status="start_failed", plan={**LIB_PLAN, "assistants_applied": applied})
    # an older Hermes echoes the plan without the assistant fields
    echoed = {**PLAN, "members": [{k: v for k, v in m.items() if k != "assistant"} for m in LIB_PLAN["members"]],
              "tasks": LIB_PLAN["tasks"]}
    hermes.responses[("POST", "/plan/resolve")] = {"ok": True, "plan": echoed}
    resp = client.put(f"/api/v1/teams/{team_id}/plan", json={"members": [{"name": "writer", "executor": "codex"}]})
    assert resp.status_code == 200
    sent = next(c for c in hermes.calls if c[2] == "/plan/resolve")[3]["plan"]
    assert "assistants_applied" not in sent
    stored = AgentTeams.get(team_id, "u1").plan
    assert stored["assistants_applied"] == applied and stored["assistant_proposals"] == LIB_PLAN["assistant_proposals"]
    assert stored["members"][0]["assistant"]["proposal"] == "model:asst-viz"


def test_the_results_card_goes_into_its_posted_reply_and_onto_the_result_page(hermes, monkeypatch):
    """结论卡片 on request (「生成 HTML 卡片」): put into the posted reply before the line the page
    shows as buttons, kept for this version (the result page shows it)."""
    import asyncio

    from open_webui.models.chats import Chats
    from open_webui.socket import main as socket_main
    from open_webui.utils import agent_team_outputs as outputs
    from open_webui.utils import hermes_notify, hermes_sessions, message_card, mode_card

    html = '<section class="hv"><h1 class="hv-title">计算器</h1></section>'
    designed, emitted = [], []

    async def design(text, **kw):
        designed.append((text, kw.get("allow_brief")))
        return {"status": "ready", "html": html}

    async def model(request, user, model_id=None):
        return {"id": "conn.hermes-agent", "selection_id": "conn.hermes-agent", "name": "Hermes"}

    def emitter(metadata, update_db=True):
        async def emit(event):
            emitted.append((metadata["message_id"], event))
        return emit

    monkeypatch.setattr(mode_card, "design", design)
    monkeypatch.setattr(hermes_sessions, "resolve_hermes_model", model)
    monkeypatch.setattr(hermes_notify.Users, "get_user_by_id", lambda uid: _User(uid))
    monkeypatch.setattr(socket_main, "get_event_emitter", emitter)
    monkeypatch.setattr(message_card, "get_event_emitter", emitter)
    client = _client("u1")
    team_id = _finished_team(client, hermes)
    chat_id = client.post(f"/api/v1/teams/{team_id}/conclusion/chat").json()["chat_id"]
    history = Chats.get_chat_by_id(chat_id).chat["history"]
    reply_id = history["currentId"]
    # nothing designs a card on its own
    assert "````" not in history["messages"][reply_id]["content"] and designed == []

    response = client.post(f"/api/v1/teams/{team_id}/conclusion/card")
    assert response.status_code == 200, response.text
    started = response.json()["card"]
    assert started["status"] == "designing" and started["generated_at"] == 1700000123
    asyncio.run(mode_card.settle())
    # designed from the report and the lead's acceptance, not the link line
    assert len(designed) == 1 and designed[0][1] is True
    assert "负责人验收" in designed[0][0] and "在协作台看" not in designed[0][0]
    content = Chats.get_chat_by_id(chat_id).chat["history"]["messages"][reply_id]["content"]
    fence = f"````html\n{html}\n````"
    assert fence in content and content.index(fence) < content.index("负责人验收")
    assert content.rstrip().splitlines()[-1].startswith("在协作台看：")
    assert (reply_id, {"type": "chat:completion", "data": {"content": content}}) in emitted
    assert [e["data"]["status"] for m, e in emitted if e["type"] == message_card.EVENT and m == reply_id] == [
        "designing", "ready"]
    card = AgentTeams.get(team_id, "u1").meta[outputs.CARD_META_KEY]
    assert card["status"] == "ready" and card["generated_at"] == 1700000123
    assert client.get(f"/api/v1/teams/{team_id}/conclusion").json()["card"]["html"] == html
    # asked from the reply in the chat: the same card flow
    from open_webui.routers import teams as teams_router
    from open_webui.utils import agent_teams as agent_teams_utils

    monkeypatch.setattr(agent_teams_utils, "hermes_target", teams_router.hermes_target)
    out = asyncio.run(message_card.start_card(None, _User("u1"), chat_id, reply_id))
    asyncio.run(mode_card.settle())
    assert out["status"] == "designing" and len(designed) == 2


def test_a_retired_workflow_is_work_deep_with_its_runners_retry_switch_and_codex_review(hermes):
    client = _client("u1")
    resp = client.post("/api/v1/teams/", json={
        "goal": "开发多模型协作页面",
        "workflow": "dev_pipeline",
        "runner_prefs": {"claude": "cchclaude", "agy": "agy"},
        "auto_deploy": True,
    })
    assert resp.status_code == 200, resp.text
    created = resp.json()
    assert (created["workflow"], created["work_preset"]) == ("work", "deep")
    assert created["runner_prefs"] == {"claude": "cchclaude", "agy": "agy"}
    assert created["auto_deploy"] is True

    team = AgentTeams.get(created["id"], "u1")
    target = teams_utils.HermesTarget("http://hermes", {}, "u1")
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": {**PLAN, "workflow": "work"}}
    asyncio.run(teams_utils._plan_job(team, target, "", None))
    plan_call = next(c for c in hermes.calls if c[2] == "/plan")[3]
    assert (plan_call["workflow"], plan_call["work_preset"]) == ("work", "deep")
    assert plan_call["runner_prefs"] == {"claude": "cchclaude", "agy": "agy"}

    # Retry with explicit executor switch + deploy with codex_review toggle
    AgentTeams.update(created["id"], "u1", status="running", board="halo-dev1")
    hermes.responses[("POST", "/retry")] = {"retried": True, "executor": "anyclaude"}
    r_resp = client.post(f"/api/v1/teams/{created['id']}/tasks/t_1234abcd/retry", json={"executor": "anyclaude"})
    assert r_resp.status_code == 200 and r_resp.json()["executor"] == "anyclaude"
    retry_call = next(c for c in hermes.calls if c[2].endswith("/retry"))[3]
    assert retry_call["executor"] == "anyclaude"

    hermes.responses[("POST", "/changes/deploy")] = {"deploy": {"status": "running", "codex_review": True}}
    d_resp = client.post(f"/api/v1/teams/{created['id']}/changes/deploy",
                         json={"cleanup": True, "codex_review": True})
    assert d_resp.status_code == 200
    dep_call = next(c for c in hermes.calls if c[2].endswith("/changes/deploy"))[3]
    assert dep_call == {"cleanup": True, "codex_review": True}


def test_a_work_goal_without_a_project_reads_as_free_form_in_a_fresh_directory(hermes):
    from open_webui.utils import team_chats

    client = _client("u1")
    created = client.post("/api/v1/teams/", json={"goal": "写个周报脚本", "workflow": "work", "work_preset": "fast",
                                                   "auto_start": True}).json()
    assert created["workflow"] == "work" and created["work_preset"] == "fast" and created["fresh_from"] is None
    team = AgentTeams.get(created["id"], "u1")
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": {
        **PLAN, "members": [{**m, "runner": "hermes"} for m in PLAN["members"]], "fresh_from": "work"}}
    hermes.responses[("POST", "")] = {"board": "b-fresh", "created": True, "tasks": {}}
    asyncio.run(teams_utils._plan_job(team, teams_utils.HermesTarget("http://hermes", {}, "u1"), "", None))
    refreshed = AgentTeams.get(created["id"], "u1")
    pub = teams_utils.public_team(refreshed)
    assert refreshed.status == "running"  # 「计划好直接开始」 whatever the plan's kind
    assert (pub["workflow"], pub["work_preset"], pub["fresh_from"]) == ("auto", None, "work")
    assert pub["work_strategy"] is None and pub["auto_deploy"] is False and pub["project"] is None
    assert refreshed.meta["workflow"] == "work"  # a re-plan still asks for /work (a project may be named then)

    # the chat card's words, written before planning: where it will be done is said honestly
    t_open = AgentTeams.insert("u1", "目标", None, "a", meta={"workflow": "work"})
    assert "没认出项目就改在新目录里做" in team_chats.card_text(t_open)
    t_named = AgentTeams.insert("u1", "目标", None, "b", meta={"workflow": "work", "project": "/r/x"})
    assert "新目录" not in team_chats.card_text(t_named) and "提交推送部署清理" in team_chats.card_text(t_named)
    t_none = AgentTeams.insert("u1", "目标", None, "c", meta={"workflow": "work", "project": "none"})
    assert "在新目录里做" in team_chats.card_text(t_none) and "提交推送" not in team_chats.card_text(t_none)


def test_promoted_from_and_result_settled_auto_deploy_grace_window(hermes, monkeypatch):
    import time as _time

    client = _client("u1")
    created = client.post("/api/v1/teams/", json={"goal": "给 HaloWebUI 修复页面样式"}).json()
    team = AgentTeams.get(created["id"], "u1")
    target = teams_utils.HermesTarget("http://hermes", {}, "u1")
    hermes.responses[("POST", "/plan")] = {
        "ok": True,
        "plan": {
            **PLAN,
            "members": [{**m, "runner": "hermes"} for m in PLAN["members"]],
            "workflow": "work",
            "work_preset": "fast",
            "promoted_from": "auto",
            "codex_review": False,
            "repo_change": True,
            "project": {"name": "HaloWebUI", "path": "/root/HaloWebUI"},
        },
    }
    asyncio.run(teams_utils._plan_job(team, target, "", None))
    refreshed = AgentTeams.get(created["id"], "u1")
    pub = teams_utils.public_team(refreshed)
    # Auto-promotion into /work fast must NOT auto-start a team created without auto_start (even when runnable)
    assert refreshed.status == "plan_ready"
    assert not any(c[1] == "POST" and c[2] == "" for c in hermes.calls)
    assert pub["auto_start"] is False
    assert pub["workflow"] == "work"
    assert pub["work_preset"] == "fast"
    assert pub["promoted_from"] == "auto"
    assert pub["auto_deploy"] is True
    # When auto_start WAS explicitly requested, an auto-promoted /work fast plan still auto-starts
    created_auto = client.post("/api/v1/teams/", json={"goal": "给 HaloWebUI 修复页面样式", "auto_start": True}).json()
    team_auto = AgentTeams.get(created_auto["id"], "u1")
    hermes.responses[("POST", "")] = {"board": "b-promo-auto", "created": True, "tasks": {}}
    asyncio.run(teams_utils._plan_job(team_auto, target, "", None))
    assert AgentTeams.get(created_auto["id"], "u1").status == "running"

    # Replanning a promoted plan to a fresh directory passes project="none" to Hermes /plan
    hermes.calls.clear()
    replan_resp = client.post(f"/api/v1/teams/{created['id']}/replan", json={"feedback": "", "project": "none"})
    assert replan_resp.status_code == 200
    replanned_row = AgentTeams.get(created["id"], "u1")
    assert (replanned_row.meta or {}).get("project") == "none"
    asyncio.run(teams_utils._plan_job(replanned_row, target, "", refreshed.plan))
    plan_call = next(c[3] for c in hermes.calls if c[1] == "POST" and c[2] == "/plan")
    assert plan_call["project"] == "none" and plan_call["previous"]["promoted_from"] == "auto"

    # Creation APIs reject legacy dev_lite for new teams
    assert client.post("/api/v1/teams/", json={"goal": "修 bug", "workflow": "dev_lite"}).status_code == 422
    hclient = _hermes_client(monkeypatch)
    assert hclient.post("/api/v1/teams/hermes/teams",
                        headers={"X-Hermes-Key": "k", "X-Halo-Owner": "u1"},
                        json={"goal": "修 bug", "workflow": "dev_lite"}).status_code == 422

    # Editing a /work plan member to manual and restoring auto preserves default_chain
    edit_team = client.post("/api/v1/teams/", json={"goal": "改按钮"}).json()
    AgentTeams.update(edit_team["id"], "u1", status="plan_ready", plan={
        **PLAN,
        "workflow": "work",
        "work_preset": "fast",
        "members": [{
            **PLAN["members"][0],
            "executor": "reclaude",
            "executor_source": "auto",
            "recommended": "reclaude",
            "fallback_chain": ["reclaude", "hermes"],
            "default_chain": ["reclaude", "hermes"],
        }],
        "tasks": [PLAN["tasks"][0]],
    })
    hermes.fail[("POST", "/plan/resolve")] = (502, "offline")
    man = client.put(f"/api/v1/teams/{edit_team['id']}/plan",
                     json={"members": [{"name": PLAN["members"][0]["name"], "executor": "codex", "source": "user"}]})
    assert man.status_code == 200
    m0 = man.json()["plan"]["members"][0]
    assert m0["executor"] == "codex" and "fallback_chain" not in m0 and m0["default_chain"] == ["reclaude", "hermes"]
    auto = client.put(f"/api/v1/teams/{edit_team['id']}/plan",
                      json={"members": [{"name": PLAN["members"][0]["name"], "executor": "codex", "source": "auto"}]})
    assert auto.status_code == 200
    m1 = auto.json()["plan"]["members"][0]
    assert m1["executor"] == "reclaude" and m1["fallback_chain"] == ["reclaude", "hermes"]

    # Legacy /work plan without default_chain still backfills default_chain before popping fallback_chain
    legacy_edit = client.post("/api/v1/teams/", json={"goal": "历史链恢复"}).json()
    AgentTeams.update(legacy_edit["id"], "u1", status="plan_ready", plan={
        **PLAN,
        "workflow": "work",
        "members": [{
            **PLAN["members"][0],
            "executor": "reclaude",
            "executor_source": "auto",
            "recommended": "reclaude",
            "fallback_chain": ["reclaude", "hermes"],
        }],
        "tasks": [PLAN["tasks"][0]],
    })
    l_man = client.put(f"/api/v1/teams/{legacy_edit['id']}/plan",
                       json={"members": [{"name": PLAN["members"][0]["name"], "executor": "codex", "source": "user"}]})
    assert l_man.status_code == 200 and l_man.json()["plan"]["members"][0]["default_chain"] == ["reclaude", "hermes"]
    l_auto = client.put(f"/api/v1/teams/{legacy_edit['id']}/plan",
                        json={"members": [{"name": PLAN["members"][0]["name"], "executor": "codex", "source": "auto"}]})
    assert l_auto.status_code == 200
    assert l_auto.json()["plan"]["members"][0]["executor"] == "reclaude"
    assert l_auto.json()["plan"]["members"][0]["fallback_chain"] == ["reclaude", "hermes"]
    # a template's division of work is not the decision model's to change; an analysis ships nothing
    assert teams_utils.ships_itself({**refreshed.plan, "repo_change": False}) is False
    assert teams_utils.ships_itself({**refreshed.plan, "repo_change": True}) is True
    assert teams_utils.ships_itself({"members": []}) is False
    # the user's 自动部署 switch, once set, wins over "a project team ships itself"
    project_plan = {"project": {"path": "/r"}}
    assert teams_utils.auto_deploys(project_plan, {}) is True
    assert teams_utils.auto_deploys(project_plan, {"auto_deploy": False}) is False
    assert teams_utils.auto_deploys({"members": []}, {"auto_deploy": True}) is True
    assert teams_utils.auto_deploys({"members": []}, None) is False

    # result_settled stays False during the 45s grace window after acceptance ready when auto_deploy is on
    now = _time.time()
    live_grace = {
        "phase": "completed",
        "auto_deploy": True,
        "project_cleaned": False,
        "deploy": None,
        "conclusion": {
            "status": "ready",
            "acceptance": {"status": "ready", "verdict": "met", "at": now - 5},
        },
    }
    assert teams_utils.result_settled(live_grace) is False
    # Once past the 45s window (or project_cleaned), it settles
    live_grace["conclusion"]["acceptance"]["at"] = now - 60
    assert teams_utils.result_settled(live_grace) is True
    live_grace["conclusion"]["acceptance"]["at"] = now - 5
    live_grace["project_cleaned"] = True
    assert teams_utils.result_settled(live_grace) is True
    # a failed release Hermes is retrying or repairing on its own is not settled yet
    failed = {**live_grace, "deploy": {"status": "failed", "auto_recover": {"status": "started"}}}
    assert teams_utils.result_settled(failed) is False
    failed["deploy"]["auto_recover"]["status"] = "dropped"
    assert teams_utils.result_settled(failed) is True





@pytest.mark.parametrize("refresh_first", [True, False])
def test_refresh_and_auto_deploy_keep_independent_fields(hermes, refresh_first):
    client = _client("u1")
    team_id = _ready_team(client, hermes)
    stale = AgentTeams.update(team_id, "u1", status="running")
    hermes.responses[("GET", team_id)] = {"team": {"phase": "completed", "conclusion": {"status": "ready"}},
                                          "tasks": [{"id": "t1", "status": "done"}], "counts": {"done": 1}}
    def refresh():
        asyncio.run(teams_utils.reconcile(stale, teams_utils.HermesTarget("http://local", {}, "u1")))

    def toggle():
        assert client.post(f"/api/v1/teams/{team_id}/changes/auto-deploy", json={"enabled": True}).status_code == 200

    for write in ((refresh, toggle) if refresh_first else (toggle, refresh)):
        write()
    meta = AgentTeams.get(team_id, "u1").meta
    assert meta["auto_deploy"] is True and meta["progress"]["done"] == 1


def test_public_team_carries_the_work_strategy_brief():
    from open_webui.utils.agent_teams import work_strategy_brief

    assert work_strategy_brief(None) is None
    brief = work_strategy_brief({
        "preset": "deep", "preset_label": "深度多模型", "flow": "A → B",
        "review": {"fix_by": "author", "fix_by_label": "原作者修", "split_effective": "separate", "rounds": 1,
                   "text": "原作者修 · 前后端分开修 · 复审 1 轮", "extra": 1},
        "audit": {"enabled": True, "rounds": 2, "text": "交付前独立审查（Codex，最多 2 轮）",
                  "reviewer": {"runner": "codex", "executor": "codex", "model": "gpt-6.2-astra"}},
    })
    assert brief == {
        "preset": "deep", "preset_label": "深度多模型", "flow": "A → B",
        "review": {"fix_by": "author", "fix_by_label": "原作者修", "split_effective": "separate", "rounds": 1,
                   "text": "原作者修 · 前后端分开修 · 复审 1 轮"},
        "audit": {"enabled": True, "rounds": 2, "text": "交付前独立审查（Codex，最多 2 轮）", "reviewer": "codex",
                  "model": "gpt-6.2-astra"},
    }


@pytest.mark.parametrize("mode", ["timeout", "partial", "wrong_ack"])
def test_original_board_receipt_survives_a_manual_lost_start(hermes, monkeypatch, mode):
    uid = f"manual-lost-ack-{mode}"
    client = _client(uid)
    tid = _ready_team(client, hermes, uid)
    base = f"/api/v1/teams/{tid}"
    if mode == "timeout":
        hermes.fail[("POST", "")] = (504, "lost response")
    else:
        hermes.responses[("POST", "")] = {} if mode == "partial" else {"board": "wrong", "team_id": "other"}
    resp = client.post(base + "/approve")
    assert resp.status_code >= 500 and "待核实" in resp.json()["detail"]
    assert AgentTeams.get(tid, uid).status == "starting"
    hermes.fail[("GET", tid)] = (404, "not seen")
    assert client.get(base).json()["team"]["status"] == "starting"  # the POST may still be on its way
    with engine.begin() as conn:
        conn.execute(sa.text("UPDATE agent_team SET updated_at = 1 WHERE id = :id"), {"id": tid})
    hermes.fail[("GET", tid)] = (502, "Hermes 不可用")
    assert client.get(base).json()["team"]["status"] == "starting"
    del hermes.fail[("GET", tid)]
    live = {"team_id": tid, "board": "original", "phase": "running"}
    for body in ({"team": live, "tasks": []}, {"team": {**live, "team_id": "other"}, "tasks": [{"id": "x"}]},
                 {"team": {"board": "lacks-id", "phase": "completed"}, "tasks": [{"id": "x"}]}):
        hermes.responses[("GET", tid)] = body
        assert client.get(base).json()["team"]["status"] == "starting"
    assert client.delete(base).status_code == 409
    assert client.post(base + "/cancel").status_code == 409
    assert client.post(base + "/approve").status_code == 409
    assert client.post(base + "/repeat", json={"auto_start": True}).status_code == 409
    assert len([c for c in hermes.calls if c[1:3] == ("POST", "")]) == 1
    hermes.responses[("GET", tid)] = {"team": live, "tasks": [{"id": "t"}]}
    row = client.get(base).json()["team"]
    assert row["status"] == "running" and row["board"] == "original"
    assert not [c for c in hermes.calls if c[0] != uid]


@pytest.mark.parametrize("missing", [404, 425])
def test_a_start_hermes_never_got_can_be_approved_again_under_the_same_id(hermes, missing):
    """The gateway was restarting when the plan was approved: not a dead end."""
    uid = f"manual-start-never-arrived-{missing}"
    client = _client(uid)
    tid = _ready_team(client, hermes, uid)
    base = f"/api/v1/teams/{tid}"
    hermes.fail[("POST", "")] = (502, "Hermes 网关正在重启")
    assert client.post(base + "/approve").status_code == 502
    hermes.fail = {("GET", tid): (missing, "team not found")}
    assert client.get(base).json()["team"]["status"] == "starting"
    with engine.begin() as conn:
        conn.execute(sa.text("UPDATE agent_team SET updated_at = 1 WHERE id = :id"), {"id": tid})
    team = client.get(base).json()["team"]
    assert team["status"] == "start_failed" and "重新批准" in team["error"]
    hermes.fail.clear()
    assert client.post(base + "/approve").json()["status"] == "running"
    assert [c[3]["team_id"] for c in hermes.calls if c[1:3] == ("POST", "")] == [tid, tid]


def test_delete_checks_the_same_state_in_the_write(hermes, monkeypatch):
    uid = "delete-racing-approve"
    client = _client(uid)
    tid = _ready_team(client, hermes, uid)
    real_delete = AgentTeams.delete

    def after_approve(team_id, user_id, **kw):
        AgentTeams.update(tid, uid, status="starting")
        return real_delete(team_id, user_id, **kw)

    monkeypatch.setattr(AgentTeams, "delete", after_approve)
    assert client.delete(f"/api/v1/teams/{tid}").status_code == 409
    assert AgentTeams.get(tid, uid).status == "starting"


def test_replayed_work_dispatch_claims_one_team_and_keeps_missing_inputs_from_launch(hermes, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from open_webui.utils import agent_team_dispatch as dispatch, mode_chats
    from open_webui import tasks

    uid = "work-replay"
    messages = [{"role": "user", "content": "/work 做一张清单"}]
    metadata = {"chat_id": "chat-replay", "message_id": "reply-1"}
    target = teams_utils.HermesTarget("http://offline", {}, uid)
    received, planned, registered, saved, meta_jobs = [], [], [], {}, []
    barrier = Barrier(2)

    async def target_together(*args):
        if len(registered) <= 2:
            barrier.wait(timeout=3)
        return target

    async def emitter(event):
        received.append(event)
    monkeypatch.setattr("open_webui.socket.main.get_event_emitter", lambda _: emitter)
    monkeypatch.setattr(tasks, "create_task", lambda coro, **kw: (registered.append(coro) or "task", None))
    monkeypatch.setattr(dispatch, "hermes_target", target_together)
    monkeypatch.setattr(dispatch, "start_planning", lambda team, *a, **kw: planned.append(team.id))
    monkeypatch.setattr(dispatch, "with_goal_notes", lambda goal, *args: goal)
    monkeypatch.setattr(dispatch.Chats, "get_message_by_id_and_message_id", lambda cid, mid: saved.get((cid, mid)))
    monkeypatch.setattr(dispatch.Chats, "upsert_message_to_chat_by_id_and_message_id",
                        lambda cid, mid, fields: saved.setdefault((cid, mid), {}).update(fields))
    monkeypatch.setattr(dispatch.Chats, "get_chat_title_by_id", lambda _: None)
    monkeypatch.setattr(mode_chats, "schedule_chat_metadata", lambda *a, **kw: meta_jobs.append(True))

    def register(meta):
        asyncio.run(dispatch.run_team_dispatch(None, {"messages": messages}, _User(uid), meta,
                                               "hermes-agent", work=("", "做一张清单", {})))
    register(metadata)
    register(metadata)
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(asyncio.run, registered[:2]))
    tid, = planned
    assert len(AgentTeams.list_for_user(uid, "chat-replay")) == len(meta_jobs) == 1
    assert [e["data"]["team_dispatch"]["team_id"] for e in received] == [tid, tid]
    # Even if the file or gateway later disappears, successful retries return the same team.
    register({**metadata, "files": [{"id": "missing"}]})
    asyncio.run(registered[-1])
    assert received[-1]["data"]["team_dispatch"]["team_id"] == tid and planned == [tid]
    assert AgentTeams.delete(tid, uid)
    register(metadata)
    asyncio.run(registered[-1])
    assert "已经删除" in received[-1]["data"]["error"]["content"] and planned == [tid]
    # New reply is an explicit new operation; missing current input must leave the ask intact.
    another = {**metadata, "message_id": "reply-2"}
    register({**another, "files": [{"id": "missing"}]})
    asyncio.run(registered[-1])
    assert "附件" in received[-1]["data"]["error"]["content"] and planned == [tid]
    assert messages == [{"role": "user", "content": "/work 做一张清单"}]
    register(another)
    asyncio.run(registered[-1])
    assert len(planned) == 2 and planned[-1] != tid
    assert AgentTeams.dispatch_id("other-owner", metadata["chat_id"], metadata["message_id"]) != tid


def test_replay_of_pre_upgrade_work_card_reuses_its_original_team(hermes, monkeypatch):
    from open_webui import tasks
    from open_webui.utils import agent_team_dispatch as dispatch

    uid = "legacy-chat-work"
    chat_id = "legacy-chat-work-replay"
    team = AgentTeams.insert(uid, "original goal", chat_id, "old card")
    collected, delivered = [], []
    async def emitter(event):
        delivered.append(event["data"])
    monkeypatch.setattr("open_webui.socket.main.get_event_emitter", lambda _: emitter)
    monkeypatch.setattr(tasks, "create_task", lambda coro, **kw: (collected.append(coro) or "local", None))
    monkeypatch.setattr(dispatch.Chats, "get_message_by_id_and_message_id",
                        lambda *_: {"team_dispatch": {"team_id": team.id}})
    monkeypatch.setattr(dispatch.Chats, "upsert_message_to_chat_by_id_and_message_id", lambda *_: None)
    monkeypatch.setattr(dispatch.Chats, "get_chat_title_by_id", lambda *_: None)
    monkeypatch.setattr(dispatch, "start_planning", lambda *a, **kw: pytest.fail("old card created a new run"))
    asyncio.run(dispatch.run_team_dispatch(None, {"messages": [{"role": "user", "content": "/work goal"}]},
                                           _User(uid), {"chat_id": chat_id, "message_id": "old-reply"},
                                           "hermes-agent", work=("", "goal", {})))
    asyncio.run(collected[0])
    assert delivered[0]["team_dispatch"]["team_id"] == team.id
    assert len(AgentTeams.list_for_user(uid, chat_id)) == 1


def test_only_current_telegram_plan_receipt_clears_pending_without_replanning(hermes):
    target = teams_utils.HermesTarget("http://hermes", {}, "u1")
    row = AgentTeams.insert("u1", "plan", None, "topic", meta={"origin": {"platform": "telegram", "chat_id": "555"}})
    hermes.responses[("POST", "/plan")] = {"ok": True, "plan": PLAN}
    asyncio.run(teams_utils._plan_job(row, target, "", None))
    first = AgentTeams.get(row.id, row.user_id)
    assert any(t.id == row.id for t in AgentTeams.pending_telegram_plans(limit=100))
    next_plan = AgentTeams.update(row.id, row.user_id, meta_patch=teams_utils.telegram_plan_marker(first, PLAN))
    endpoint = ("POST", "/notify/plan-v2")
    before = len(hermes.calls)
    asyncio.run(teams_utils._tell_origin(first, target))
    assert len(hermes.calls) == before  # outdated queued plan never sent
    for receipt in ({"sent": False}, {"sent": True, "revision": first.meta["tg_plan_revision"]}):
        hermes.responses[endpoint] = receipt
        asyncio.run(teams_utils._tell_origin(next_plan, target))
        assert AgentTeams.get(row.id, row.user_id).meta["tg_plan_pending"] is True
    hermes.responses[endpoint] = {"sent": True, "revision": next_plan.meta["tg_plan_revision"]}
    asyncio.run(teams_utils._tell_origin(next_plan, target))
    assert row.id not in [t.id for t in AgentTeams.pending_telegram_plans(limit=100)]
    assert AgentTeams.get(row.id, row.user_id).status == "plan_ready"
    assert [c[2] for c in hermes.calls].count("/plan") == 1 and "" not in [c[2] for c in hermes.calls]


def test_material_delivery_blocks_repair_without_dispatch_and_preserves_good(hermes, monkeypatch):
    a = _client("receipts")
    t = _ready_team(a, hermes, "receipts")
    path = f"/api/v1/teams/{t}"
    inputs = [{"name": "ok.txt", "path": "/fake/one"}, {"name": "ok.txt", "path": "/fake/two"},
              {"name": "private/gone.txt", "path": "/fake/three"}]
    AgentTeams.update(t, "receipts", meta_patch={"inputs": inputs})
    endpoint = ("POST", "/start/inputs-v1")
    hermes.responses[endpoint] = {"blocked": True, "input_delivery_v1": {"copied": [], "missing": [
        {"slot": 1, "reason": "missing"}, {"slot": 2, "reason": "size"}]}}
    denied = a.post(path + "/approve")
    assert denied.status_code == 409
    assert not any(call[1:3] == ("POST", "") for call in hermes.calls)
    stored = AgentTeams.get(t, "receipts")
    receipt = teams_utils.public_team(stored)["input_receipt"]
    assert stored.status == "start_failed" and receipt["received"] == 0 and receipt["expected"] == 3
    assert [x["name"] for x in receipt["missing"]] == ["ok.txt", "gone.txt"]
    assert "/fake" not in denied.text and "private/" not in denied.text
    key = receipt["key"]
    assert _client("other").post(path + "/inputs/repair", json={"key": key, "replacements": {"1": None, "2": None}}).status_code == 404
    assert a.post(path + "/inputs/repair", json={"key": key, "replacements": {"0": None, "2": None}}).status_code == 400
    monkeypatch.setattr(teams_router, "input_files", lambda ids, user: [{"name": "new.txt", "path": "/mock/new"}] if ids == ["mine"] else [])
    assert a.post(path + "/inputs/repair", json={"key": key, "replacements": {"1": "not-mine", "2": None}}).status_code == 404
    n = len(hermes.calls)
    decision = {"key": key, "replacements": {"1": "mine", "2": None}}
    result = a.post(path + "/inputs/repair", json=decision)
    assert result.status_code == 200 and result.json()["status"] == "plan_ready"
    assert result.json()["inputs"] == ["ok.txt", "new.txt"] and len(hermes.calls) == n
    assert a.post(path + "/inputs/repair", json=decision).status_code == 409
    hermes.responses[endpoint] = {"board": "halo-x", "input_delivery_v1": {"copied": [0, 1], "missing": []}}
    confirmed = a.post(path + "/approve").json()
    assert confirmed["status"] == "running" and confirmed["input_receipt"]["received"] == 2


def test_attachment_protocol_no_fallback_to_old_or_malformed_start(hermes):
    user = "old-plugin"; a = _client(user)
    t = _ready_team(a, hermes, user)
    AgentTeams.update(t, user, meta_patch={"inputs": [{"name":"f", "path":"/mock/f"}]})
    endpoint = ("POST", "/start/inputs-v1")
    hermes.fail[endpoint] = teams_utils.TeamsError(502, "method unavailable", uncertain=False, remote_status=405)
    fail = a.post(f"/api/v1/teams/{t}/approve")
    assert fail.status_code == 409 and "升级" in fail.text
    del hermes.fail[endpoint]
    hermes.responses[endpoint] = {"board":"exists", "input_delivery_v1":{"copied":[False], "missing":[]}}
    fail = a.post(f"/api/v1/teams/{t}/approve")
    assert AgentTeams.get(t, user).status == "starting"
    assert not any(call[1:3] == ("POST", "") for call in hermes.calls)


def test_pending_plans_bound_parallel_owners_keep_order_and_isolate_failures(monkeypatch):
    from types import SimpleNamespace
    from open_webui.utils import team_repeat

    targets, seen = [], []
    active = peak = 0

    async def target(request, user):
        targets.append(user.id)
        return user.id

    async def notify(team, owner):
        nonlocal active, peak
        assert owner == team.user_id
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0)
        active -= 1
        seen.append(team.id)
        if team.id == 1:
            raise RuntimeError("failed delivery")

    monkeypatch.setattr(team_repeat, "_background_request", lambda app: None)
    monkeypatch.setattr(teams_utils.Users, "get_user_by_id", lambda owner: _User(owner))
    monkeypatch.setattr(teams_utils, "hermes_target", target)
    monkeypatch.setattr(teams_utils, "_tell_origin", notify)
    batch = [SimpleNamespace(id=i, user_id=owner) for i, owner in enumerate("abbaca")]
    asyncio.run(teams_utils._deliver_pending_plans(None, batch))
    assert peak == 2 and sorted(targets) == ["a", "b", "c"]
    assert sorted(seen) == list(range(6))
    assert seen.index(0) < seen.index(3) < seen.index(5)
    assert seen.index(1) < seen.index(2)


# --- 额度受限 (the plugin's quota_holds) -----------------------------------------------------------------

def _paused_team(client, hermes, user_id):
    team_id = _ready_team(client, hermes, user_id)
    hermes.responses[("POST", "")] = {"board": "halo-abc"}
    client.post(f"/api/v1/teams/{team_id}/approve")
    hermes.responses[("GET", team_id)] = {
        "team": {"phase": "attention", "quota_holds": [{"task_id": "t_2", "id": "h1", "state": "ask"}]},
        "tasks": [{"id": "t_1", "status": "done", "sub_status": "done"},
                  {"id": "t_2", "status": "blocked", "sub_status": "quota_ask"},
                  {"id": "t_3", "status": "todo", "sub_status": "waiting_deps"}],
    }
    return team_id


def test_a_quota_decision_goes_to_hermes_and_the_list_follows(hermes):
    client = _client("u-quota")
    team_id = _paused_team(client, hermes, "u-quota")
    listed = {t["id"]: t for t in client.get("/api/v1/teams/").json()["teams"]}[team_id]
    assert listed["progress"] == {"done": 1, "running": 0, "attention": 1, "total": 3, "quota": {"ask": 1, "waiting": 0}}

    hermes.responses[("POST", "/quota/decide")] = {"results": [{"task_id": "t_2", "ok": True, "message": "等额度恢复"}], "holds": []}
    hermes.responses[("GET", team_id)]["tasks"][1]["sub_status"] = "quota_wait"
    hermes.responses[("GET", team_id)]["team"]["phase"] = "running"
    body = {"action": "wait", "holds": [{"task_id": "t_2", "hold_id": "h1"}], "check_minutes": 30}
    done = client.post(f"/api/v1/teams/{team_id}/quota/decide", json=body)
    assert done.status_code == 200 and done.json()["results"][0]["ok"]
    sent = next(c for c in hermes.calls if c[2].endswith("/quota/decide"))
    assert sent[0] == "u-quota" and sent[3] == {**body, "scope": "task", "actor": "Ace"}
    assert AgentTeams.get(team_id, "u-quota").meta["progress"]["quota"] == {"ask": 0, "waiting": 1}  # at once

    # somebody else's team, an unknown choice, and a change of runner without a runner
    assert _client("u2").post(f"/api/v1/teams/{team_id}/quota/decide", json=body).status_code == 404
    assert client.post(f"/api/v1/teams/{team_id}/quota/decide", json={"action": "dance"}).status_code == 422
    assert client.post(f"/api/v1/teams/{team_id}/quota/decide", json={"action": "switch"}).status_code == 400
    assert client.post(f"/api/v1/teams/{team_id}/quota/decide", json={"action": "switch", "runner": "rm -rf"}).status_code == 422

    # decided elsewhere meanwhile: Hermes' own words come through
    hermes.fail[("POST", "/quota/decide")] = teams_utils.TeamsError(409, "已经处理过了：在Telegram选了「立即重试」", uncertain=False)
    late = client.post(f"/api/v1/teams/{team_id}/quota/decide", json=body)
    assert late.status_code == 409 and "Telegram" in late.json()["detail"]



def test_the_track_record_is_the_users_own_and_absent_with_an_old_plugin(hermes):
    client = _client("u-record")
    mine = _paused_team(client, hermes, "u-record")
    row = {"executor": "codex", "group": "step:dev", "runs": 2, "items": [{"team_id": mine, "key": "T1"}, {"team_id": "deleted", "key": "T1"}]}
    hermes.responses[("GET", "/records")] = {"records": [row], "min": 8, "recent": 20}
    body = client.get("/api/v1/teams/records").json()
    assert (body["min"], body["recent"], [i["open"] for i in body["records"][0]["items"]]) == (8, 20, [True, False])
    assert next(c for c in hermes.calls if c[2] == "/records")[0] == "u-record"  # Hermes counts this user's teams only
    hermes.fail[("GET", "/records")] = teams_utils.TeamsError(404, "team not found", uncertain=False)
    assert client.get("/api/v1/teams/records").json() == {"records": None}


def test_what_one_account_stopped_is_listed_over_the_users_teams_only(hermes):
    client = _client("u-holds")
    mine = _paused_team(client, hermes, "u-holds")
    hermes.responses[("GET", "/quota/holds")] = {"holds": [{"team_id": mine, "id": "h1", "group": "codex"},
                                                          {"team_id": "somebody-elses", "id": "h2", "group": "codex"}]}
    assert [h["id"] for h in client.get("/api/v1/teams/quota/holds").json()["holds"]] == ["h1"]
    hermes.fail[("GET", "/quota/holds")] = teams_utils.TeamsError(404, "not found", uncertain=False)
    assert client.get("/api/v1/teams/quota/holds").json() == {"holds": []}  # a plugin from before this
    hermes.responses[("GET", "/quota/runners")] = {"runners": [{"name": "codex", "light": "red"}]}
    assert client.get("/api/v1/teams/quota/runners?refresh=true").json()["runners"][0]["light"] == "red"
    assert hermes.calls[-1][4] == {"refresh": "1"}


def test_a_release_paused_for_quota_keeps_the_team_in_the_list():
    live = {"conclusion": {"status": "ready", "acceptance": {"status": "ready", "verdict": "met"}}, "deploy": {"status": "interrupted"}}
    assert teams_utils.result_settled(live)
    live["deploy"]["quota_hold"] = "h9"
    assert not teams_utils.result_settled(live)
    snap = {"team": {"quota_holds": [{"task_id": "release", "state": "ask"}]}, "tasks": [{"id": "t", "status": "done"}]}
    assert teams_utils.snapshot_progress(snap)["quota"] == {"ask": 1, "waiting": 0}
