"""跨项目协作 (utils/team_groups.py, routers/team_groups.py): against a Hermes that only exists here."""

import asyncio
import os
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

_TMP = Path(tempfile.mkdtemp(prefix="halo-team-groups-test-"))
os.environ["DATA_DIR"] = str(_TMP)
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP}/webui.db"
os.environ.setdefault("WEBUI_SECRET_KEY", "team-groups-test-secret")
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
from open_webui.models.agent_team_groups import AgentTeamGroups  # noqa: E402
from open_webui.models.agent_teams import AgentTeams  # noqa: E402
from open_webui.routers import team_groups as router  # noqa: E402
from open_webui.routers import teams as teams_router  # noqa: E402
from open_webui.utils import agent_teams as teams_utils  # noqa: E402
from open_webui.utils import team_groups as groups  # noqa: E402
from open_webui.utils.auth import get_verified_user  # noqa: E402

MEMBER_PLAN = {"title": "", "members": [{"name": "dev", "role": "开发", "executor": "codex", "runner": "codex"}],
               "tasks": [{"key": "T1", "title": "做", "member": "dev", "depends_on": []}], "executors": ["codex"]}


def project(key, *deps, **over):
    return {"key": key, "name": key, "path": f"/p/{key}", "goal": f"改 {key}", "depends_on": list(deps), "skip": False,
            "reason": "", "deploy_profile": {}, **over}


GROUP_PLAN = {"title": "登录改造", "summary": "先接口", "contract": "POST /login 返回 {token}", "acceptance": ["字段一致"],
              "projects": [project("hub"), project("web", "hub"), project("monitor")]}


class Hermes:
    """What Hermes would say: one entry per team, moved by the tests."""

    def __init__(self):
        self.teams, self.calls, self.plan, self.down = {}, [], GROUP_PLAN, False
        self.answer, self.markdown = "都对得上。\n联合验收：通过", "写好了"

    def key(self, team_id):
        return ((AgentTeams.get(team_id, "u1").meta or {}).get("group") or {}).get("key")

    def of(self, key):
        """The latest team of a repository."""
        return [t for i, t in self.teams.items() if self.key(i) == key][-1]

    def finish(self, key, **live):
        self.of(key).update({"phase": "completed", "conclusion": {"status": "ready"}, **live})

    async def call(self, target, method, path, *, json_body=None, params=None, timeout=30):
        self.calls.append((method, path, json_body))
        if self.down:
            raise teams_utils.TeamsError(502, "连不上 Hermes")
        if path == "/groups/plan":
            return {"ok": True, "plan": self.plan}
        if path == "/groups/check":
            return {"ok": True, "plan": json_body["plan"]}
        if path == "/groups/acceptance":
            return {"ok": True, "plan": {**MEMBER_PLAN, "title": "联合验收"}}
        if path == "/notify":
            return {"sent": True}
        if path == "/plan":
            return {"ok": True, "plan": {**MEMBER_PLAN, "title": "工作：在 templates/ 里"}}
        if method == "POST" and path in ("", "/start/inputs-v1"):
            team_id = json_body["team_id"]
            self.teams[team_id] = {"team_id": team_id, "board": f"halo-{team_id[:8]}", "phase": "running", "state": "running",
                                   "workspace": f"/w/{team_id[:4]}", "goal": json_body["goal"], "auto_deploy": json_body["auto_deploy"]}
            return {"board": f"halo-{team_id[:8]}", "team_id": team_id,
                    **({"input_delivery_v1": {"copied": list(range(len(json_body["inputs"]))), "missing": []}} if path else {})}
        team_id, _, action = path.strip("/").partition("/")
        live = self.teams.get(team_id)
        if live is None:
            raise teams_utils.TeamsError(404, "没有这个团队", remote_status=404)
        if method == "GET" and not action:
            return {"team": dict(live), "tasks": live.get("tasks") or [{"id": "t", "status": "running", "sub_status": "running"}]}
        if action == "changes":
            return {"project": {"branch": f"halo/{self.key(team_id)}", "base_sha": "a" * 40}}
        if action == "conclusion":
            return {"markdown": self.markdown, "tasks": [{"result": self.answer if self.key(team_id) == groups.ACCEPTANCE else "ok"}]}
        if action == "changes/deploy":
            live["deploy"] = {"status": "running", "steps": [{"label": "推送", "status": "running"}]}
            return {"deploy": live["deploy"]}
        if action == "changes/rollback":
            live["rollback"] = {"status": "running"}
            return {}
        if action == "control":
            if live["phase"] == "completed":
                raise teams_utils.TeamsError(409, "协作已经完成")
            live["phase"] = {"pause": "paused", "resume": "running", "stop": "stopped", "continue": "running"}[json_body["action"]]
            return {"state": live["phase"], "stop_confirmed": True}
        if action == "adjust":
            live["change"] = {"id": "abcd1234", "status": "ready", "text": json_body["text"]}
            return live["change"]
        if action.startswith("change/"):
            live.update(change=None, phase="running", conclusion={"status": "generating"})
            return {"applied": True}
        raise AssertionError((method, path))

    def released(self):
        return [self.key(p.split("/")[1]) for m, p, _b in self.calls if p.endswith("/changes/deploy")]


@pytest.fixture
def world(monkeypatch):
    with engine.begin() as conn:
        for table in ("agent_team", "agent_team_group", "agent_project_set"):
            conn.execute(sa.text(f"DELETE FROM {table}"))
    hermes = Hermes()
    user = SimpleNamespace(id="u1", name="Ace", role="admin")
    monkeypatch.setattr(teams_utils, "hermes_call", hermes.call)
    monkeypatch.setattr(groups, "hermes_call", hermes.call)
    monkeypatch.setattr(router, "hermes_call", hermes.call)
    monkeypatch.setattr(teams_router, "hermes_call", hermes.call)  # 「接着做」 of one team

    async def target(request, who):
        return teams_utils.HermesTarget("http://hermes", {}, str(who.id))

    async def no_library(team, access):
        return None

    for module in (groups, router):
        monkeypatch.setattr(module, "hermes_target", target)
    monkeypatch.setattr(teams_utils, "plan_library", no_library)
    monkeypatch.setattr(teams_utils, "_decision_model_set", lambda access: False)
    monkeypatch.setattr("open_webui.models.users.Users.get_user_by_id", lambda uid: user)
    monkeypatch.setattr("open_webui.utils.team_repeat._background_request", lambda app: SimpleNamespace(app=app))
    # the tests move the group on themselves
    monkeypatch.setattr(router, "kick", lambda *a: None)
    app = FastAPI()
    app.include_router(router.router, prefix="/g")
    app.dependency_overrides[get_verified_user] = lambda: user
    with TestClient(app) as client:
        yield SimpleNamespace(hermes=hermes, client=client, user=user)


async def _tick(n=1):
    for _ in range(n):
        await groups.sweep(SimpleNamespace())
        while pending := [t for t in teams_utils._background if not t.done()]:
            await asyncio.gather(*pending)


def tick(n=1):
    asyncio.run(_tick(n))


def ok(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def approved(world, **form):
    made = ok(world.client.post("/g/", json={"goal": "三个仓库一起做登录", "projects": ["/p/hub", "/p/web", "/p/monitor"], **form}))
    assert made["status"] == "planning"
    until(world, made["id"], "plan_ready")
    ok(world.client.post(f"/g/{made['id']}/approve"))
    tick()
    return made["id"]


def until(world, group_id, status):
    for _ in range(100):
        got = ok(world.client.get(f"/g/{group_id}"))
        if got["status"] == status:
            return got
        time.sleep(0.01)
    raise AssertionError(got)


def states(world, group_id):
    got = ok(world.client.get(f"/g/{group_id}"))
    return got["status"], {p["key"]: p["state"] for p in got["projects"]}


def test_what_was_picked_for_the_group_holds_for_each_repository(world):
    approved(world, work_preset="deep", runner_prefs={"Claude": " reclaude ", "other": "x"}, vault_mode="off", lead_model="glm")
    for key in ("hub", "monitor"):
        meta = next(t.meta for t in map(lambda i: AgentTeams.get(i, "u1"), world.hermes.teams) if t.meta["group"]["key"] == key)
        assert (meta["work_preset"], meta["runner_prefs"], meta["vault_mode"], meta["lead_model"]) == ("deep", {"claude": "reclaude"}, "off", "glm")


def test_one_goal_over_three_repositories_from_the_plan_to_the_last_release(world):
    hermes, client = world.hermes, world.client
    gid = approved(world)
    # what waits for nothing starts at once, each as a team of its own that does not release by itself
    assert states(world, gid) == ("running", {"hub": "running", "web": "waiting", "monitor": "running"})
    row = AgentTeams.get(ok(client.get(f"/g/{gid}"))["projects"][0]["team_id"], "u1")
    assert row.meta["group"]["key"] == "hub" and row.meta["project"] == "/p/hub" and row.meta["workflow"] == "work" and row.chat_id is None
    assert hermes.of("hub")["auto_deploy"] is False
    assert "POST /login 返回 {token}" in row.goal and "不要合并、推送或部署" in row.goal
    tick(2)
    assert len(hermes.teams) == 2  # nothing is started twice

    # the one that waits gets what the one before it made
    hermes.finish("hub")
    tick()
    assert states(world, gid)[1] == {"hub": "ready", "web": "running", "monitor": "running"}
    assert "分支 halo/hub" in hermes.of("web")["goal"] and "写好了" in hermes.of("web")["goal"]
    assert "已经做完的上游仓库" not in hermes.of("monitor")["goal"]

    # all done: their branches are checked together, nothing is released before that
    hermes.finish("web")
    hermes.finish("monitor")
    tick()
    assert states(world, gid)[0] == "accepting" and hermes.released() == []
    sent = next(b for _m, p, b in hermes.calls if p == "/groups/acceptance")
    assert [p["key"] for p in sent["projects"]] == ["hub", "web", "monitor"] and sent["projects"][0]["base_sha"] == "a" * 40
    hermes.finish(groups.ACCEPTANCE)
    tick(2)
    got = ok(client.get(f"/g/{gid}"))
    assert got["status"] == "accepted" and got["acceptance"]["verdict"] == "pass" and hermes.released() == []

    # released on a press, one after the other, each after what it depends on
    ok(client.post(f"/g/{gid}/release", json={"action": "start"}))
    tick(3)
    assert hermes.released() == ["hub"] and states(world, gid)[1]["hub"] == "releasing"
    for key, upcoming in (("hub", ["hub", "web"]), ("web", ["hub", "web", "monitor"])):
        hermes.of(key)["deploy"] = {"status": "succeeded", "finished_at": int(time.time()), "sha": "b" * 40}
        tick(2)
        assert hermes.released() == upcoming
    hermes.of("monitor")["deploy"] = {"status": "succeeded"}
    tick()
    assert states(world, gid) == ("done", {"hub": "released", "web": "released", "monitor": "released"})


def test_a_repository_out_of_quota_waits_for_the_user_and_the_others_go_on(world):
    hermes = world.hermes
    gid = approved(world, max_parallel=1)
    assert states(world, gid)[1] == {"hub": "running", "web": "waiting", "monitor": "waiting"}  # room for one
    hermes.of("hub").update(phase="attention", quota_holds=[{"task_id": "t", "id": "h1", "state": "ask", "reason": "codex 5 小时额度已用完", "status": "已暂停，等你决定"}])
    tick()
    # it gives its room to the one that does not depend on it; the one that does keeps waiting
    assert states(world, gid)[1] == {"hub": "quota", "web": "waiting", "monitor": "running"}
    got = ok(world.client.get(f"/g/{gid}"))
    hold = got["projects"][0]["quota_holds"][0]
    assert hold["project"] == "hub" and hold["team_id"] == got["projects"][0]["team_id"] and "等你决定" in got["projects"][0]["note"]
    hermes.finish("monitor")
    tick(2)
    assert states(world, gid)[0] == "running" and hermes.released() == []


def test_what_the_acceptance_found_goes_back_to_the_repository_and_is_checked_again(world):
    hermes, client = world.hermes, world.client
    gid = approved(world)
    for key in ("hub", "monitor", "web"):
        hermes.finish(key)
        tick()
    hermes.answer = "看过了\n- 需要修改：web：登录页还在读旧字段 access_token\n**联合验收：不通过**"
    hermes.finish(groups.ACCEPTANCE)
    tick(2)
    got = ok(client.get(f"/g/{gid}"))
    assert got["status"] == "rejected" and got["acceptance"]["issues"] == {"web": ["登录页还在读旧字段 access_token"]}
    assert client.post(f"/g/{gid}/release", json={"action": "start"}).status_code == 409
    ok(client.post(f"/g/{gid}/acceptance", json={"action": "rework"}))
    tick()
    assert "access_token" in hermes.of("web")["change"]["text"]
    tick()
    assert states(world, gid) == ("running", {"hub": "ready", "web": "running", "monitor": "ready"})
    hermes.finish("web", change=None)
    hermes.answer = "联合验收：通过"
    tick()
    got = ok(client.get(f"/g/{gid}"))
    assert got["status"] == "accepting" and got["acceptance"]["attempt"] == 2
    hermes.finish(groups.ACCEPTANCE)
    tick()
    assert states(world, gid)[0] == "accepted"


def test_a_pass_with_a_reservation_waits_for_the_user_and_releases_nothing(world):
    hermes = world.hermes
    gid = approved(world, auto_release=True)
    for key in ("hub", "monitor", "web"):
        hermes.finish(key)
        tick()
    hermes.answer, hermes.markdown = "联合验收：通过，但需先修复数据丢失问题", "联合验收：通过"  # the summary dropped the 「但」
    hermes.finish(groups.ACCEPTANCE)
    tick(3)
    got = ok(world.client.get(f"/g/{gid}"))
    assert got["status"] == "rejected" and got["acceptance"]["verdict"] == "unclear"
    assert hermes.released() == []


@pytest.mark.parametrize("own, held", [("partial", ["web"]), ("met", [])])
def test_what_a_repository_left_undone_of_its_own_holds_the_automatic_release(world, own, held):
    hermes, client = world.hermes, world.client
    gid = approved(world, auto_release=True)
    for key in ("hub", "monitor", "web"):
        hermes.finish(key, conclusion={"status": "ready", "acceptance": {"status": "ready", "verdict": own if key == "web" else "met"}})
        tick()
    hermes.finish(groups.ACCEPTANCE)
    tick(3)
    got = ok(client.get(f"/g/{gid}"))
    assert got["acceptance"]["verdict"] == "pass" and got["acceptance"]["held"] == held
    if not held:
        assert hermes.released() == ["hub"]
        return
    assert got["status"] == "accepted" and hermes.released() == []
    ok(client.post(f"/g/{gid}/release", json={"action": "start"}))  # the user's word is enough
    tick(2)
    assert hermes.released() == ["hub"]


def test_a_failed_release_stops_the_ones_after_it_and_the_released_ones_can_be_taken_back(world):
    hermes, client = world.hermes, world.client
    gid = approved(world, auto_release=True)
    for key in ("hub", "monitor", "web"):
        hermes.finish(key)
        tick()
    hermes.finish(groups.ACCEPTANCE)
    tick(3)
    assert hermes.released() == ["hub"]  # by itself, as asked for
    hermes.of("hub").update(deploy={"status": "succeeded"}, can_rollback=True)
    tick(2)
    hermes.of("web")["deploy"] = {"status": "failed", "finished_at": int(time.time()) + 5, "error": "CI 没过"}
    tick(2)
    got = ok(client.get(f"/g/{gid}"))
    assert got["status"] == "release_failed" and got["projects"][1]["state"] == "release_failed" and got["projects"][1]["note"] == "CI 没过"
    assert hermes.released() == ["hub", "web"] and got["projects"][2]["state"] == "ready"

    # again from the one that failed
    ok(client.post(f"/g/{gid}/release", json={"action": "retry"}))
    tick()
    assert hermes.released() == ["hub", "web", "web"]
    hermes.of("web").update(deploy={"status": "failed", "finished_at": int(time.time()) + 5, "error": "又没过"}, can_rollback=True)
    tick(2)
    ok(client.post(f"/g/{gid}/rollback", json={}))
    tick(2)
    undone = [hermes.key(p.split("/")[1]) for _m, p, _b in hermes.calls if p.endswith("/changes/rollback")]
    assert undone == ["web"]  # what was released last goes first, one at a time
    hermes.of("web").update(rollback={"status": "succeeded"}, can_rollback=False)
    tick(2)
    hermes.of("hub").update(rollback={"status": "succeeded"}, can_rollback=False)
    tick(2)
    assert states(world, gid) == ("rolled_back", {"hub": "rolled_back", "web": "rolled_back", "monitor": "ready"})
    assert client.post(f"/g/{gid}/rollback", json={}).status_code == 409


def test_pause_and_stop_reach_every_team_and_nothing_new_starts(world):
    hermes, client = world.hermes, world.client
    gid = approved(world)
    got = ok(client.post(f"/g/{gid}/control", json={"action": "pause"}))
    assert got["paused"] and got["label"].startswith("已暂停")
    assert {t["phase"] for t in hermes.teams.values()} == {"paused"}
    hermes.finish("hub")
    tick(2)
    assert len(hermes.teams) == 2
    ok(client.post(f"/g/{gid}/control", json={"action": "resume"}))
    tick()
    assert len(hermes.teams) == 3
    ok(client.post(f"/g/{gid}/control", json={"action": "stop"}))
    tick(2)
    assert hermes.of("web")["phase"] == hermes.of("monitor")["phase"] == "stopped" and hermes.of("hub")["phase"] == "completed"
    assert states(world, gid)[0] == "stopped"
    ok(client.delete(f"/g/{gid}"))
    assert client.get(f"/g/{gid}").status_code == 404 and len(AgentTeams.page_for_user("u1", limit=30)[0]) == 3


def test_a_stopped_group_goes_on_from_where_it_stood(world):
    hermes, client = world.hermes, world.client
    gid = approved(world)
    hermes.finish("hub")
    tick()
    assert ok(client.get(f"/g/{gid}"))["can_continue"] is False
    assert client.post(f"/g/{gid}/control", json={"action": "continue"}).status_code == 409  # it is at work
    ok(client.post(f"/g/{gid}/control", json={"action": "stop"}))
    assert ok(client.get(f"/g/{gid}"))["can_continue"] is True
    # one repository does not go on alone inside a stopped group
    web = AgentTeams.get(ok(client.get(f"/g/{gid}"))["projects"][1]["team_id"], "u1")
    assert "整个跨项目协作已经停下" in groups.why_not_continue(web)
    got = ok(client.post(f"/g/{gid}/control", json={"action": "continue"}))
    assert got["status"] == "running" and got["finished_at"] is None
    tick()
    assert states(world, gid) == ("running", {"hub": "ready", "web": "running", "monitor": "running"})
    assert len(hermes.teams) == 3  # the same teams: nothing is done twice
    row = AgentTeams.get(web.id, "u1")
    assert row.phase == "running" and row.finished_at is None

    # stopped during the joint acceptance: it is checked again, the repositories are not touched
    hermes.finish("web")
    hermes.finish("monitor")
    tick(2)
    assert states(world, gid)[0] == "accepting"
    ok(client.post(f"/g/{gid}/control", json={"action": "stop"}))
    ok(client.post(f"/g/{gid}/control", json={"action": "continue"}))
    tick(2)
    now = ok(client.get(f"/g/{gid}"))
    assert now["status"] == "accepting" and now["acceptance"]["attempt"] == 2
    hermes.finish(groups.ACCEPTANCE)
    tick(2)
    assert states(world, gid)[0] == "accepted"

    # stopped while it waited for the release: it waits for it again
    ok(client.post(f"/g/{gid}/control", json={"action": "stop"}))
    assert ok(client.post(f"/g/{gid}/control", json={"action": "continue"}))["status"] == "accepted"
    assert hermes.released() == []


def test_the_old_try_of_a_repository_that_was_done_again_does_not_go_on(world):
    hermes, client = world.hermes, world.client
    gid = approved(world)
    hermes.of("hub")["phase"] = "stopped"
    first = AgentTeams.get(ok(client.get(f"/g/{gid}"))["projects"][0]["team_id"], "u1")
    assert groups.why_not_continue(first) == ""
    ok(client.post(f"/g/{gid}/projects/hub", json={"action": "retry"}))
    tick()
    assert "已经重做或跳过" in groups.why_not_continue(first)
    assert groups.why_not_continue(first.model_copy(update={"meta": {}})) == ""


def test_a_group_stopped_before_its_plan_was_approved_has_nothing_to_go_on_with(world):
    gid = ok(world.client.post("/g/", json={"goal": "一起做", "projects": ["/p/hub", "/p/web"]}))["id"]
    group = AgentTeamGroups.get(gid, "u1")
    AgentTeamGroups.update(group, status="stopped")  # while the lead was still planning
    assert ok(world.client.get(f"/g/{gid}"))["can_continue"] is False
    assert world.client.post(f"/g/{gid}/control", json={"action": "continue"}).status_code == 409


def test_a_stopped_repository_is_done_again_or_left_out(world):
    hermes, client = world.hermes, world.client
    gid = approved(world)
    assert client.post(f"/g/{gid}/projects/hub", json={"action": "retry"}).status_code == 409  # it is at work
    hermes.of("hub")["phase"] = "stopped"
    first = ok(client.get(f"/g/{gid}"))["projects"][0]["team_id"]
    ok(client.post(f"/g/{gid}/projects/hub", json={"action": "retry"}))
    tick()
    again = ok(client.get(f"/g/{gid}"))["projects"][0]
    assert again["team_id"] != first and again["attempt"] == 2 and again["state"] == "running"
    hermes.of("hub")["phase"] = "stopped"
    ok(client.post(f"/g/{gid}/projects/hub", json={"action": "skip"}))
    tick()
    assert states(world, gid)[1] == {"hub": "skipped", "web": "running", "monitor": "running"}


def test_an_unreachable_hermes_decides_nothing_and_repositories_without_changes_are_not_released(world):
    hermes = world.hermes
    gid = approved(world)
    hermes.finish("hub", project_cleaned=True)
    hermes.finish("monitor", project_cleaned=True)
    tick()
    hermes.down = True
    tick(2)
    hermes.down = False
    assert states(world, gid)[0] == "running"
    hermes.finish("web", project_cleaned=True)
    tick()
    assert states(world, gid)[0] == "done" and hermes.released() == []


def test_the_plan_can_be_edited_replanned_or_cancelled_before_it_starts(world):
    client = world.client
    made = ok(client.post("/g/", json={"goal": "做登录", "projects": ["/p/hub", "/p/web", "/p/monitor"]}))
    got = until(world, made["id"], "plan_ready")
    assert got["title"] == "登录改造" and got["order"] == ["hub", "web", "monitor"]
    form = {"revision": got["revision"], "contract": "新约定", "acceptance": [], "max_parallel": 2, "auto_release": True,
            "projects": [{"key": p["key"], "path": p["path"], "goal": p["goal"], "depends_on": []} for p in got["projects"]]}
    edited = ok(client.put(f"/g/{made['id']}/plan", json=form))
    assert edited["plan"]["contract"] == "新约定" and edited["settings"]["max_parallel"] == 2 and edited["settings"]["auto_release"]
    assert client.put(f"/g/{made['id']}/plan", json=form).status_code == 409  # read before that edit
    ok(client.post(f"/g/{made['id']}/replan", json={"feedback": "先做接口"}))
    until(world, made["id"], "plan_ready")
    sent = [b for _m, p, b in world.hermes.calls if p == "/groups/plan"][-1]
    assert sent["feedback"] == "先做接口" and sent["previous"]["contract"] == "新约定"
    assert ok(client.post(f"/g/{made['id']}/cancel"))["status"] == "cancelled"
    assert client.post(f"/g/{made['id']}/approve").status_code == 409


def test_saved_sets_of_repositories(world):
    client = world.client
    ok(client.put("/g/sets", json={"name": "登录相关", "projects": ["/p/hub", "/p/web", "/p/hub"]}))
    ok(client.put("/g/sets", json={"name": "登录相关", "projects": ["/p/hub", "/p/monitor"]}))
    (only,) = ok(client.get("/g/sets"))["sets"]
    assert only["projects"] == ["/p/hub", "/p/monitor"]
    assert client.put("/g/sets", json={"name": "一个", "projects": ["/p/hub", "/p/hub"]}).status_code == 400
    ok(client.delete(f"/g/sets/{only['id']}"))
    assert ok(client.get("/g/sets"))["sets"] == []


def test_another_user_sees_nothing_of_it(world):
    gid = approved(world)
    world.user.id = "u2"
    try:
        assert ok(world.client.get("/g/"))["groups"] == [] and world.client.get(f"/g/{gid}").status_code == 404
        assert world.client.post(f"/g/{gid}/control", json={"action": "stop"}).status_code == 404
    finally:
        world.user.id = "u1"


@pytest.mark.parametrize("text, result, issues", [
    ("核对完毕\n联合验收：通过", "pass", {}),
    ("之前写过联合验收：不通过，修好后\n\n**联合验收：通过**。", "pass", {}),
    ("> 需要修改：【hub】：缺少 token 字段\n联合验收：通过", "fail", {"hub": ["缺少 token 字段"]}),
    ("1. 需要修改：web：`user_id` 要改名\n联合验收：不通过", "fail", {"web": ["`user_id` 要改名"]}),
    ("1. 需要修改：不存在的仓库：x\n联合验收：不通过", "fail", {}),
    ("我觉得没问题", "unclear", {}),
    # nobody wrote the asked-for line: the reviewer's own words count when they say one thing (the first two are
    # how the first real joint acceptance ended)
    ("全部已完成（含真实 Hub 联动验收）。**结论：通过**，五个仓库改动可协同工作，具备无固定先后顺序的发布条件；报告已写好。", "pass", {}),
    ("- **验收结论**：**通过（可进入跨仓统一合并与 CI 发布流程）**，未发现阻塞合并的冲突", "pass", {}),
    ("验收结果是未通过，字段对不上", "fail", {}),
    ("验收结论：通过\n需要修改：web：缺字段", "fail", {"web": ["缺字段"]}),
    ("结论：通过，但 web 的错误码要先改", "unclear", {}),
    ("验收结论：有条件通过", "unclear", {}),
    ("结论：通过\n复查后结论：不通过", "unclear", {}),
    ("测试结果：通过\n第 2 条结论：通过", "unclear", {}),
    ("结论：通过\n联合验收：不通过", "fail", {}),
    # the asked-for line with a reservation, or taken back after it, must not release anything by itself
    ("联合验收：通过，但需先修复数据丢失问题", "unclear", {}),
    ("**联合验收：通过**（前提是 hub 先发布）", "unclear", {}),
    ("联合验收：通过。但 web 的错误码要先改", "unclear", {}),
    ("联合验收：通过\n但需先修复数据丢失问题", "unclear", {}),
    ("上次联合验收：通过。\n验收结论：不通过", "unclear", {}),
    ("联合验收：通过\n结论：通过，但 web 要先改", "unclear", {}),
    ("上次联合验收：通过，这次联合验收：不通过", "fail", {}),
    ("第一轮结论：不通过，已修好\n联合验收：通过", "pass", {}),
    ("联合验收：通过，五个仓库可以一起发布\n报告已写好", "pass", {}),
])
def test_reading_the_verdict(text, result, issues):
    assert groups.read_verdict([text], ["hub", "web"]) == {"result": result, "issues": issues}


def test_two_writers_only_one_wins(world):
    group = AgentTeamGroups.insert("u1", "x", "x", {})
    assert AgentTeamGroups.update(group, status="running") is not None
    assert AgentTeamGroups.update(group, status="stopped") is None
    assert AgentTeamGroups.get(group.id, "u1").status == "running"


def test_a_repository_released_from_its_own_page_is_not_released_again(world):
    hermes = world.hermes
    gid = approved(world)
    hermes.finish("hub")
    tick()
    hermes.finish("web", deploy={"status": "succeeded", "finished_at": int(time.time()), "sha": "c" * 40})
    hermes.finish("monitor")
    tick()
    assert states(world, gid)[1]["web"] == "released"
    hermes.finish(groups.ACCEPTANCE)
    tick(2)
    ok(world.client.post(f"/g/{gid}/release", json={"action": "start"}))
    tick()
    hermes.of("hub")["deploy"] = {"status": "succeeded", "finished_at": int(time.time()) + 1}
    tick(2)
    assert hermes.released() == ["hub", "monitor"]


@pytest.mark.parametrize("live, item, state", [
    ({"deploy": {"status": "succeeded", "finished_at": 50}}, {"rework": {"status": "done", "done_at": 60}}, "ready"),  # changed since
    ({"deploy": {"status": "succeeded", "finished_at": 50}, "rollback": {"status": "succeeded", "finished_at": 70}}, {}, "ready"),
    ({"deploy": {"status": "succeeded", "finished_at": 90}, "rollback": {"status": "succeeded", "finished_at": 70}}, {}, "released"),
])
def test_an_old_release_does_not_count_for_newer_work(live, item, state):
    team = SimpleNamespace(status="running", phase="completed", error=None)
    snap = {"team": {"phase": "completed", "conclusion": {"status": "ready"}, **live}}
    assert groups.view_of({"key": "a"}, {"team_id": "t", **item}, team, snap, None)["state"] == state


def test_who_checks_can_be_changed_and_stays_for_the_checks_after_it(world):
    hermes, client = world.hermes, world.client
    gid = approved(world)
    for key in ("hub", "monitor", "web"):
        hermes.finish(key)
        tick()

    def asked():
        return [body for _m, path, body in hermes.calls if path == "/groups/acceptance"][-1].get("runner")

    first = ok(client.get(f"/g/{gid}"))["acceptance"]
    assert asked() is None and first["runner"] == ""
    # while it is still checking: the first check is stopped, another one starts
    ok(client.post(f"/g/{gid}/acceptance", json={"action": "again", "runner": "offiagy"}))
    tick()
    now = ok(client.get(f"/g/{gid}"))["acceptance"]
    assert asked() == "offiagy" and now["runner"] == "offiagy" and now["team_id"] != first["team_id"] and now["attempt"] == 2
    assert hermes.teams[first["team_id"]]["phase"] == "stopped"
    ok(client.post(f"/g/{gid}/acceptance", json={"action": "again"}))
    tick()
    assert asked() == "offiagy"
    ok(client.post(f"/g/{gid}/acceptance", json={"action": "again", "runner": ""}))
    tick()
    assert asked() is None


def test_a_repository_keeps_its_name_in_the_lists(world):
    team = SimpleNamespace(meta={"group": {"key": "hub"}}, title="hub · 登录改造")
    alone = SimpleNamespace(meta={}, title="做登录")
    assert teams_utils.team_title(team, {"title": "工作：在 templates/"}) == "hub · 登录改造"
    assert teams_utils.team_title(alone, {"title": "登录改造"}) == "登录改造"
    gid = approved(world)
    row = AgentTeams.get(ok(world.client.get(f"/g/{gid}"))["projects"][0]["team_id"], "u1")
    assert row.title.startswith("hub · ")


def told(world):
    return [body["group"]["status"] for _m, path, body in world.hermes.calls if path == "/notify"]


def test_the_owner_is_told_once_when_it_waits_for_them(world):
    from open_webui.utils import work_activity

    group_id = approved(world)
    assert told(world) == ["plan_ready"]
    assert work_activity._groups("u1") == []  # its repositories are teams of their own there
    world.hermes.finish("hub")
    tick()
    groups._seen.clear()
    world.hermes.finish("web")
    world.hermes.finish("monitor")
    tick()
    world.hermes.finish(groups.ACCEPTANCE)
    tick(4)
    assert AgentTeamGroups.get(group_id, "u1").status == "accepted" and told(world) == ["plan_ready", "accepted"]
    [row] = work_activity._groups("u1")
    assert (row["kind"], row["state"], row["note"], row["href"]) == ("team", "waiting", "验收通过，等你发布", f"/teams/group/{group_id}")
    assert work_activity._groups("u2") == []


def test_nobody_is_told_what_they_are_looking_at(world):
    group = AgentTeamGroups.insert("u1", "目标", "目标", {"projects": ["/p/hub", "/p/web"]})
    groups.mark_seen(group.id)
    asyncio.run(groups.plan_job(group, None))
    assert AgentTeamGroups.get(group.id, "u1").status == "plan_ready" and told(world) == []


def test_a_hermes_that_cannot_tell_does_not_hold_the_group_up(world):
    group = AgentTeamGroups.insert("u1", "目标", "目标", {"projects": ["/p/hub", "/p/web"]})
    call = world.hermes.call

    async def old_plugin(target, method, path, **kwargs):
        if path == "/notify":
            raise teams_utils.TeamsError(502, "连不上 Hermes")
        return await call(target, method, path, **kwargs)

    groups.hermes_call = old_plugin  # put back by the fixture's monkeypatch
    asyncio.run(groups.plan_job(group, None))
    assert AgentTeamGroups.get(group.id, "u1").status == "plan_ready"


def test_what_waits_for_the_user():
    from open_webui.models.agent_team_groups import asks_user

    def at(status, paused=False, **settings):
        return asks_user(SimpleNamespace(status=status, state={"paused": paused}, settings=settings))

    assert at("plan_ready") and at("rejected") and at("release_failed") and at("accepted")
    assert not at("accepted", auto_release=True) and not at("rejected", paused=True)
    assert not at("running") and not at("done")


def stored(title, status, at, user_id="u1", **fields):
    """A group as it was left at *at*."""
    group = AgentTeamGroups.insert(user_id, f"目标 {title}", title, fields.pop("settings", {}))
    with engine.begin() as conn:
        conn.execute(sa.text("UPDATE agent_team_group SET status = :s, updated_at = :at WHERE id = :id"),
                     {"s": status, "at": at, "id": group.id})
    if fields:
        assert AgentTeamGroups.update(AgentTeamGroups.get(group.id, user_id), **fields)
    return group.id


def test_the_list_has_all_that_go_on_and_the_ended_ones_by_the_page(world):
    old = [stored(f"等你 {i}", "plan_ready", 10 + i) for i in range(35)]
    ended = [stored(f"旧的 {i}", ("done", "stopped", "cancelled", "rolled_back")[i % 4], 1000 + i // 2) for i in range(25)]
    stored("别人的", "done", 5000, user_id="u2")
    first = ok(world.client.get("/g/"))
    assert [g["id"] for g in first["groups"][:35]] == old[::-1] and first["total"] == 60
    seen, page = [g["id"] for g in first["groups"][35:]], first
    assert len(seen) == 10
    while page["next"]:
        page = ok(world.client.get("/g/", params={"before": page["next"]}))
        assert page["total"] is None
        seen += [g["id"] for g in page["groups"]]
    assert len(seen) == 25 and set(seen) == set(ended)


def test_the_list_leaves_the_plan_out_and_says_the_same(world):
    gid = approved(world)
    row, whole = ok(world.client.get("/g/"))["groups"][0], groups.public_group(AgentTeamGroups.get(gid, "u1"))
    assert "plan" not in row and "goal" not in row
    assert {k: row[k] for k in ("id", "title", "status", "paused", "label", "error", "updated_at")} == {
        k: whole[k] for k in ("id", "title", "status", "paused", "label", "error", "updated_at")}
    assert [(p["key"], p["name"], p["state"]) for p in row["projects"]] == [(p["key"], p["name"], p["state"]) for p in whole["projects"]]


def test_the_search_looks_in_title_and_goal_whatever_became_of_them(world):
    a, b, _ = stored("统一登录", "running", 1), stored("登录回滚", "done", 2), stored("100% 换肤", "done", 3)
    got = ok(world.client.get("/g/", params={"q": " 登录 "}))
    assert [g["id"] for g in got["groups"]] == [a, b] and got["total"] == 2
    assert ok(world.client.get("/g/", params={"q": "%"}))["total"] == 1
    assert ok(world.client.get("/g/", params={"q": "目标"}))["total"] == 3


def test_what_waits_for_the_user_takes_no_room_in_a_sweep(world):
    for i in range(3):
        stored(f"暂停 {i}", "running", i, state={"items": {}, "paused": True})
        stored(f"等发布 {i}", "accepted", i, settings={"auto_release": False})
    moving = [stored("在做", "running", 100), stored("继续了", "releasing", 101, state={"items": {}, "paused": False}),
              stored("自动发布", "accepted", 102, settings={"auto_release": True}),
              stored("规划中暂停", "planning", 103, state={"items": {}, "paused": True})]
    assert {g.id for g in AgentTeamGroups.working(limit=4)} == set(moving)


# --- files that come with the goal ---------------------------------------------------------------------------

@pytest.fixture
def uploads(monkeypatch):
    rows = {"f1": {"name": "接口.pdf", "path": "/d/f1.pdf"}, "f2": {"name": "图.png", "path": "/d/f2.png"},
            "f3": {"name": "接口.pdf", "path": "/d/f3.pdf"}}
    monkeypatch.setattr(router, "input_files", lambda ids, user: [rows[i] for i in ids if i in rows])


def test_each_repository_gets_the_files_the_plan_gives_it(world, uploads):
    world.hermes.plan = {**world.hermes.plan, "projects": [
        {**p, "files": {"hub": ["接口.pdf"]}.get(p["key"], [])} for p in world.hermes.plan["projects"]]}
    made = ok(world.client.post("/g/", json={"goal": "做登录", "projects": ["/p/hub", "/p/web", "/p/monitor"], "files": ["f1", "f2", "f3"]}))
    until(world, made["id"], "plan_ready")
    group = ok(world.client.get(f"/g/{made['id']}"))
    assert group["files"] == ["接口.pdf", "图.png", "接口 (2).pdf"]
    assert next(b for _m, p, b in world.hermes.calls if p == "/groups/plan")["files"] == group["files"]
    given = {p["key"]: p["files"] for p in group["plan"]["projects"]}
    # the two the lead gave to nobody go to every repository that has work
    assert given["hub"] == group["files"] and given["web"] == ["图.png", "接口 (2).pdf"]

    # the user's own division is taken as it is; a page from before keeps what the plan had
    rows = [{k: p.get(k) for k in ("key", "path", "goal", "depends_on", "skip", "reason", "files")} for p in group["plan"]["projects"]]
    for row in rows:
        row["files"] = ["图.png", "别人的.txt"] if row["key"] != "hub" else []
    saved = ok(world.client.put(f"/g/{made['id']}/plan", json={"revision": group["revision"], "projects": rows}))
    assert {p["key"]: p["files"] for p in saved["plan"]["projects"]}["web"] == ["图.png"]
    for row in rows:
        row.pop("files")
    saved = ok(world.client.put(f"/g/{made['id']}/plan", json={"revision": saved["revision"], "projects": rows}))
    assert {p["key"]: p["files"] for p in saved["plan"]["projects"]}["web"] == ["图.png"]

    ok(world.client.post(f"/g/{made['id']}/approve"))
    tick()
    items = groups.items_of(AgentTeamGroups.get(made["id"], "u1"))
    teams = {k: AgentTeams.get(i["team_id"], "u1") for k, i in items.items() if i.get("team_id")}
    assert not teams_utils.team_inputs(teams["hub"])
    assert [i["path"] for i in teams_utils.team_inputs(teams["monitor"])] == ["/d/f2.png"]
    # its team starts with them, by the entrance that says whether they arrived
    assert teams["monitor"].status == "running"
    assert [b["inputs"] for _m, p, b in world.hermes.calls if p == "/start/inputs-v1"] == [[{"name": "图.png", "path": "/d/f2.png"}]]


def test_a_file_that_is_not_there_is_said_before_anything_starts(world, uploads):
    refused = world.client.post("/g/", json={"goal": "做登录", "projects": ["/p/hub", "/p/web"], "files": ["f1", "gone"]})
    assert refused.status_code == 404 and "附件找不到" in refused.json()["detail"]
    plain = ok(world.client.post("/g/", json={"goal": "做登录", "projects": ["/p/hub", "/p/web"]}))
    assert plain["files"] == []


# --- decided in Telegram -------------------------------------------------------------------------------------

@pytest.fixture
def telegram(world):
    world.client.app.dependency_overrides[router._hermes_caller] = lambda: (world.user, None)
    return lambda group_id, **form: world.client.post(f"/g/hermes/{group_id}/decide", json=form)


def test_a_press_in_telegram_does_what_the_page_does_for_the_round_it_was_about(world, telegram):
    made = ok(world.client.post("/g/", json={"goal": "做登录", "projects": ["/p/hub", "/p/web", "/p/monitor"]}))
    until(world, made["id"], "plan_ready")
    now = ok(world.client.get(f"/g/{made['id']}"))
    old = telegram(made["id"], action="approve", revision=now["revision"] - 1)
    assert old.status_code == 409 and "计划已经变过" in old.json()["detail"]
    assert ok(telegram(made["id"], action="approve", revision=now["revision"]))["status"] == "running"
    assert telegram(made["id"], action="approve", revision=now["revision"]).status_code == 409  # twice

    group = AgentTeamGroups.get(made["id"], "u1")
    group = AgentTeamGroups.update(group, status="rejected", state={**group.state, "acceptance": {"attempt": 2, "verdict": "fail", "issues": {}}})
    assert telegram(made["id"], action="override", attempt=1).status_code == 409
    assert telegram(made["id"], action="rework", attempt=2).status_code == 409  # it did not say which repository
    assert ok(telegram(made["id"], action="override", attempt=2))["status"] == "accepted"
    assert ok(telegram(made["id"], action="release", attempt=2))["status"] == "releasing"


def test_telegram_decides_only_the_owners_groups_and_only_with_hermes_key(world, telegram):
    made = ok(world.client.post("/g/", json={"goal": "做登录", "projects": ["/p/hub", "/p/web"]}))
    world.client.app.dependency_overrides[router._hermes_caller] = lambda: (SimpleNamespace(id="u2", role="user", name="B"), None)
    assert telegram(made["id"], action="cancel").status_code == 404
    world.client.app.dependency_overrides.pop(router._hermes_caller)
    assert telegram(made["id"], action="cancel").status_code == 401
