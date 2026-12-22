"""额度受限 = 暂停等用户决定: before a start, during a run, for a native member; the five choices; the
wait for the reset; and that nothing goes on without a decision."""

import json
import os
import time
import uuid
from pathlib import Path

import pytest

from test_reclaude import FakeRunner, _kb


def _at(seconds):
    return time.strftime("%Y-%m-%d %H:%M:%S +0800", time.gmtime(time.time() + 8 * 3600 + seconds))


def _plan(*tasks, **member):
    return {"title": "额度演练", "workflow": member.pop("workflow", "auto"),
            "members": [{"name": "dev", "role": "开发", "executor": "codex", "executor_source": "user", **member},
                        {"name": "other", "role": "资料", "executor": "agy", "executor_source": "user"}],
            "tasks": [{"key": k, "title": f"任务 {k}", "description": f"做 {k}", "member": m, "depends_on": d}
                      for k, m, d in tasks or (("T1", "dev", []), ("T2", "other", ["T1"]))]}


@pytest.fixture
def team(pkg, monkeypatch, availability):
    from halowebui_teams import capacity, quota, quota_holds

    fake = FakeRunner(pkg.reclaude.RUNNERS, default="codex")
    monkeypatch.setitem(pkg.reclaude._launcher, "fn", fake)
    monkeypatch.setattr(pkg.reclaude, "_host_cap", lambda: None)
    monkeypatch.setattr(capacity, "sample", lambda: capacity.Budget(4, 4, "test"))
    monkeypatch.setattr(quota_holds, "_asked", {})
    monkeypatch.setattr(quota, "_usage", {})
    stopped = []
    monkeypatch.setattr(pkg.reclaude, "_stop_runner_run", lambda rn, run_id: stopped.append(run_id) is None)
    mine = []
    monkeypatch.setattr(capacity, "boards", lambda: list(mine))

    def make(plan=None, **create):
        checked, errors = pkg.plan.validate_plan(plan or _plan())
        assert not errors, errors
        team_id = str(uuid.uuid4())
        created = pkg.teams.create_team(team_id, checked, owner="u1", goal="演练", **create)
        slug = pkg.common.board_slug(team_id)
        mine.append(slug)

        class Team:
            tasks = created["tasks"]

            def tick(self):
                pkg.reclaude.tick_board(slug, pkg.common.read_team(slug))
                quota_holds.tick(slug, pkg.common.read_team(slug))

            def task(self, key="T1"):
                with pkg.common.board_conn(slug) as conn:
                    return _kb().get_task(conn, self.tasks[key])

            def snap(self, key="T1"):
                return next(t for t in self.snapshot()["tasks"] if t["key"] == key)

            def snapshot(self):
                return pkg.teams.snapshot(team_id, "u1")

            def hold(self, key="T1"):
                return quota_holds.held(pkg.common.read_team(slug), self.tasks[key])

            def decide(self, action, *keys, **kw):
                holds = [{"task_id": self.tasks[k], "hold_id": self.hold(k)["id"]} for k in keys or ("T1",)]
                return quota_holds.decide(team_id, action, holds, owner="u1", **kw)

            def run(self, index=-1):
                argv = [c for c in fake.calls][index]
                return argv[argv.index("--run-id") + 1] if "--run-id" in argv else None

            def limit(self, run_id, kind="quota_window", after=3600, **meta):
                """The run ended because its account ran out of quota."""
                fake.write(run_id, status="error", failure_kind=kind, ended_at=_at(0), auto_resume_at=_at(after), **meta)

            def events(self, phase):
                return [e for e in pkg.teams.timeline(team_id, "u1")["events"] if e["type"] == "runner" and e["data"]["phase"] == phase]

        out = Team()
        out.team_id, out.slug, out.fake, out.stopped = team_id, slug, fake, stopped
        out.read = lambda: pkg.common.read_team(slug)
        return out

    return make


def test_a_limit_during_a_run_pauses_and_asks(pkg, team):
    t = team()
    t.tick()
    run = t.run()
    t.fake.progress(run, ["12:00:01 [tool#1] Bash: pytest tests"])
    with open(os.path.join(t.fake.root, run, "events.jsonl"), "w") as fh:
        fh.write(json.dumps({"type": "item.updated", "item": {"type": "todo_list", "items": [
            {"text": "接口定义", "completed": True}, {"text": "单元测试", "completed": False}]}}) + "\n")
    t.limit(run)
    t.tick()
    snap, hold = t.snap(), t.hold()
    assert (snap["status"], snap["sub_status"]) == ("blocked", "quota_ask")
    assert hold["runner"] == "codex" and hold["session"] == run and abs(hold["reset_at"] - time.time() - 3600) < 90
    assert snap["quota"]["progress"] == {"done": ["接口定义"], "open": ["单元测试"]}
    assert snap["quota"]["reason"].startswith("codex ") and "预计" in snap["quota"]["reason"]
    assert t.snap("T2")["sub_status"] == "waiting_deps"  # what depends on it waits
    assert t.snapshot()["team"]["phase"] == "attention" and len(t.snapshot()["team"]["quota_holds"]) == 1
    for _ in range(5):
        t.tick()
    assert len(t.fake.calls) == 1 and t.hold()["id"] == hold["id"] and len(t.events("quota_hold")) == 1  # nobody retries it
    assert t.fake.envs[0]["CODEX_AUTO_CONTINUE"] == "0"  # and the runner does not park itself


def test_no_quota_before_the_start_pauses_too(pkg, team, availability):
    availability.quota["codex"] = "Codex 5 小时额度已用完，23:30 重置"
    t = team(_plan(executor_source="auto", fallback_chain=["codex", "officlaude"], workflow="work"))
    assert t.read()["members"][0].get("runner", "codex") == "codex"  # the plan did not hand it to the backup
    t.tick()
    assert t.snap()["sub_status"] == "quota_ask" and not t.fake.calls
    assert t.hold()["phase"] == "launch" and not t.hold().get("session")
    assert t.snap()["quota"]["backup"] == ["officlaude"]  # the backup is a suggestion for the picker


def test_a_runner_that_parks_itself_is_stopped_and_the_task_pauses(pkg, team):
    """A script that does not know the switch-off: its own short wait does not go on without the user."""
    t = team()
    t.tick()
    run = t.run()
    t.fake.write(run, status="error", failure_kind="quota_window", auto_resume="scheduled", auto_resume_pid=os.getpid(),
                 auto_resume_at=_at(300), auto_resume_run=f"{run}-a1")
    t.tick()
    t.fake.write(run, auto_resume="cancelled")
    for _ in range(3):
        t.tick()
    assert run in t.stopped and t.snap()["sub_status"] == "quota_ask" and len(t.fake.calls) == 1


def test_wait_goes_on_after_the_reset_in_the_same_conversation(pkg, team, monkeypatch):
    from halowebui_teams import quota_holds

    t = team()
    t.tick()
    run = t.run()
    t.limit(run, after=3 * 3600)  # far beyond the old 20-minute threshold
    t.tick()
    out = t.decide("wait", via="telegram", actor="Ace")
    assert out["results"][0]["ok"] and "自动继续" in out["results"][0]["message"]
    assert t.snap()["sub_status"] == "quota_wait" and t.task().claim_lock is None  # it holds no slot while it waits
    assert t.snapshot()["team"]["phase"] != "attention"
    t.tick()
    assert len(t.fake.calls) == 1
    later = time.time() + 3 * 3600 + 120
    monkeypatch.setattr(quota_holds, "now", lambda: int(later))
    t.tick()
    t.tick()
    answer = t.fake.calls[-1]
    assert answer[1:3] == ["answer", run] and "不要重做已完成的部分" in Path(answer[answer.index("--task-file") + 1]).read_text()
    assert t.snap()["sub_status"] == "running" and t.hold() is None and len(t.fake.calls) == 2


def test_a_wait_whose_account_is_still_empty_waits_on(pkg, team, availability, monkeypatch):
    from halowebui_teams import quota_holds

    t = team()
    t.tick()
    t.limit(t.run(), after=600)
    t.tick()
    t.decide("wait")
    availability.quota["codex"] = "Codex 5 小时额度已用完"
    clock = [int(time.time()) + 700]
    monkeypatch.setattr(quota_holds, "now", lambda: clock[0])
    t.tick()
    hold = t.hold()
    assert hold["state"] == "waiting" and hold["note"] == "额度还没恢复" and hold["next_check"] > clock[0]
    clock[0] = hold["next_check"] + 1
    availability.quota.clear()
    t.tick()
    t.tick()
    assert t.fake.calls[-1][1] == "answer" and t.hold() is None


def test_a_wait_survives_a_restart_and_a_second_limit_needs_no_new_decision(pkg, team, monkeypatch):
    from halowebui_teams import quota_holds

    t = team()
    t.tick()
    t.limit(t.run(), after=600)
    t.tick()
    t.decide("wait", check_minutes=60)
    on_disk = json.loads(json.dumps(t.read()["quota_holds"]))  # all of it is in the team's record
    assert next(iter(on_disk.values()))["state"] == "waiting"
    monkeypatch.setattr(quota_holds, "now", lambda: int(time.time()) + 700)
    t.tick()
    t.tick()
    second = f"{t.fake.calls[0][t.fake.calls[0].index('--run-id') + 1]}-a1"
    assert t.snap()["sub_status"] == "running"
    t.limit(second, after=1200)
    t.tick()
    hold = t.hold()
    assert hold["state"] == "waiting" and hold["rounds"] == 1 and hold["check_minutes"] == 60  # still what they picked


def test_keep_paused_never_goes_on_by_itself(pkg, team, monkeypatch):
    from halowebui_teams import quota_holds

    t = team()
    t.tick()
    t.limit(t.run(), after=60)
    t.tick()
    t.decide("keep")
    monkeypatch.setattr(quota_holds, "now", lambda: int(time.time()) + 30 * 86400)
    for _ in range(4):
        t.tick()
    assert t.snap()["sub_status"] == "quota_paused" and len(t.fake.calls) == 1
    t.decide("wait")  # and it can be changed later
    assert t.snap()["sub_status"] == "quota_wait"


def test_retry_uses_the_same_runner_even_when_another_is_first_choice(pkg, team, availability):
    t = team()
    t.tick()
    run = t.run()
    t.limit(run)
    t.tick()
    availability.quota["codex"] = "Codex 5 小时额度已用完"  # what the check says does not matter: they said now
    t.decide("retry")
    t.tick()
    assert t.fake.calls[-1][1:3] == ["answer", run] and t.fake.calls[-1][0].endswith("codex-run.sh")
    assert t.read()["tasks"][t.tasks["T1"]]["executor"] == "codex"


def test_another_runner_takes_over_with_a_handover(pkg, team):
    t = team()
    t.tick()
    run = t.run()
    t.fake.progress(run, ["12:00:01 [tool#1] Bash: pytest tests/test_api.py"])
    t.limit(run)
    t.tick()
    pkg.teams.post_message(t.team_id, t.tasks["T1"], "端口改用 9090", author_name="Ace", owner="u1")
    out = t.decide("switch", runner="officlaude", actor="Ace")
    assert out["results"][0]["ok"] and "officlaude" in out["results"][0]["message"]
    t.tick()
    argv = t.fake.calls[-1]
    assert argv[0].endswith("officlaude-run.sh") and argv[1] == "run"
    text = Path(argv[argv.index("--task-file") + 1]).read_text()
    entry = t.read()["tasks"][t.tasks["T1"]]
    note = Path(t.read()["workspace"], entry["handoff"]["path"]).read_text()
    assert entry["handoff"]["path"] in text and "先" in text
    assert "端口改用 9090" in note and "pytest tests/test_api.py" in note and "codex" in note and "officlaude" in note
    assert entry["executor"] == "officlaude" and t.read()["tasks"][t.tasks["T2"]]["executor"] == "agy"  # only this one


def test_a_round_long_swap_moves_the_tasks_still_to_come(pkg, team):
    t = team(_plan(("T1", "dev", []), ("T2", "dev", ["T1"]), ("T3", "other", ["T2"])))
    t.tick()
    t.limit(t.run())
    t.tick()
    out = t.decide("switch", runner="reclaude", scope="round")
    assert "1 个任务也改了" in out["results"][0]["message"]
    entries = t.read()["tasks"]
    assert [entries[t.tasks[k]]["executor"] for k in ("T1", "T2", "T3")] == ["reclaude", "reclaude", "agy"]


def test_a_backup_that_cannot_work_is_refused_and_the_task_stays(pkg, team, availability):
    t = team()
    t.tick()
    t.limit(t.run())
    t.tick()
    availability.down["officlaude"] = "登录失效"
    with pytest.raises(pkg.teams.TeamError) as err:
        t.decide("switch", runner="officlaude")
    assert err.value.status == 409 and "登录失效" in err.value.message and t.snap()["sub_status"] == "quota_ask"


def test_terminate_keeps_the_work_and_starts_nothing(pkg, team):
    t = team()
    t.tick()
    t.limit(t.run())
    t.tick()
    kept = Path(t.read()["workspace"]) / "half.txt"
    kept.write_text("half done")
    t.decide("terminate")
    for _ in range(3):
        t.tick()
    assert t.snap()["sub_status"] == "stopped" and kept.read_text() == "half done"
    assert t.snap("T2")["status"] == "todo" and len(t.fake.calls) == 1
    pkg.teams.retry(t.team_id, t.tasks["T1"], owner="u1")  # it can be taken up again
    t.tick()
    assert len(t.fake.calls) == 2


def test_the_second_entrance_starts_nothing_twice(pkg, team):
    t = team()
    t.tick()
    t.limit(t.run())
    t.tick()
    stale = [{"task_id": t.tasks["T1"], "hold_id": t.hold()["id"]}]
    t.decide("retry", via="telegram")
    from halowebui_teams import quota_holds

    with pytest.raises(pkg.teams.TeamError) as err:
        quota_holds.decide(t.team_id, "switch", stale, owner="u1", runner="officlaude")
    assert err.value.status == 409 and "Telegram" in err.value.message and "立即重试" in err.value.message
    t.tick()
    t.tick()
    assert len(t.fake.calls) == 2 and t.read()["tasks"][t.tasks["T1"]]["executor"] == "codex"


def test_several_tasks_of_one_account_are_decided_at_once(pkg, team, availability):
    availability.quota["codex"] = "Codex 每周额度已用完"
    t = team(_plan(("T1", "dev", []), ("T2", "dev", []), ("T3", "other", [])))
    t.tick()
    assert [t.snap(k)["sub_status"] for k in ("T1", "T2")] == ["quota_ask", "quota_ask"]
    assert t.snap("T3")["sub_status"] == "running"  # another project / runner goes on
    from halowebui_teams import quota_holds

    out = quota_holds.decide(t.team_id, "wait", None, owner="u1")
    assert len(out["results"]) == 2 and all(r["ok"] for r in out["results"])
    assert [t.snap(k)["sub_status"] for k in ("T1", "T2")] == ["quota_wait", "quota_wait"]


def test_an_ordinary_retry_is_the_retry_of_the_hold(pkg, team):
    t = team()
    t.tick()
    run = t.run()
    t.limit(run)
    t.tick()
    pkg.teams.retry(t.team_id, t.tasks["T1"], owner="u1")
    t.tick()
    assert t.hold() is None and t.fake.calls[-1][1:3] == ["answer", run]


def test_a_model_limit_does_not_change_the_model(pkg, team):
    t = team(_plan(executor="reclaude", executor_source="user"))
    t.tick()
    argv, env = t.fake.calls[0], t.fake.envs[0]
    assert env["RECLAUDE_QUOTA_WAIT_MAX"] == "0"
    run, root = argv[argv.index("--run-id") + 1], str(pkg.reclaude.RUNNERS["reclaude"].runs_root)
    t.fake.write(run, _root=root, status="error", failure_kind="model_limit", ended_at=_at(0))
    t.tick()
    assert t.hold()["window"] == "model" and t.snap()["sub_status"] == "quota_ask"


def test_network_trouble_keeps_the_old_handling(pkg, team):
    t = team(_plan(executor_source="auto", fallback_chain=["codex", "officlaude"], workflow="work"))
    t.tick()
    t.fake.write(t.run(), status="error", failure_kind="upstream_failed", ended_at=_at(0))
    for _ in range(3):
        t.tick()
    assert t.hold() is None and t.read()["tasks"][t.tasks["T1"]]["executor"] == "officlaude"


def test_automatic_handling_can_be_turned_back_on(pkg, team, quota_auto):
    t = team(_plan(executor_source="auto", fallback_chain=["codex", "officlaude"], workflow="work"))
    t.tick()
    assert "CODEX_AUTO_CONTINUE" not in t.fake.envs[0]
    t.limit(t.run(), after=3 * 3600)
    for _ in range(3):
        t.tick()
    assert t.hold() is None and t.read()["tasks"][t.tasks["T1"]]["executor"] == "officlaude"


def test_a_native_member_pauses_as_well(pkg, team):
    t = team(_plan(("T1", "dev", []), executor="hermes", executor_source="user"))
    kb = _kb()
    with pkg.common.board_conn(t.slug) as conn:
        kb.claim_task(conn, t.tasks["T1"], claimer="w")
        conn.execute("UPDATE task_runs SET status = 'rate_limited', outcome = 'rate_limited', ended_at = strftime('%s','now') WHERE task_id = ?",
                     (t.tasks["T1"],))
        conn.execute("UPDATE tasks SET status = 'ready', claim_lock = NULL, claim_expires = NULL, current_run_id = NULL, "
                     "last_failure_error = '429 quota exceeded, resets in 2 hours' WHERE id = ?", (t.tasks["T1"],))
        conn.commit()
    t.tick()
    assert t.snap()["sub_status"] == "quota_ask" and t.task().status == "blocked"
    t.decide("retry")
    assert t.task().status == "ready"


def test_stopping_the_team_ends_the_question(pkg, team):
    t = team()
    t.tick()
    t.limit(t.run())
    t.tick()
    pkg.teams.control(t.team_id, "stop", owner="u1")
    assert t.snap()["sub_status"] == "stopped" and not t.snapshot()["team"].get("quota_holds")


def test_deciding_over_http(pkg, team, monkeypatch):
    pytest.importorskip("aiohttp")
    import asyncio

    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    import halowebui_teams.api as api

    monkeypatch.setitem(api._installed, "done", True)  # no bridge
    t = team()
    t.tick()
    t.limit(t.run())
    t.tick()

    class Adapter:
        def _check_auth(self, request):
            return None

    async def run():
        app = web.Application()
        api.install(app, Adapter())
        async with TestClient(TestServer(app)) as client:
            url, mine = f"/v1/halo-teams/{t.team_id}/quota/decide", {"X-Halo-Owner": "u1"}
            choice = {"action": "wait", "holds": [{"task_id": t.tasks["T1"], "hold_id": t.hold()["id"]}], "check_minutes": 60, "actor": "Ace"}
            stranger = await client.post(url, json=choice, headers={"X-Halo-Owner": "u2"})
            assert stranger.status == 404 and t.hold()["state"] == "ask"
            done = await client.post(url, json=choice, headers=mine)
            body = await done.json()
            assert done.status == 200 and body["results"][0]["ok"] and body["holds"][0]["state"] == "waiting"
            assert t.hold()["check_minutes"] == 60 and t.hold()["decided_by"] == "Ace"
            refused = await client.post(url, json={**choice, "action": "dance"}, headers=mine)
            assert refused.status == 400
            old = await client.post(url, json={**choice, "action": "retry", "holds": [{"task_id": t.tasks["T1"], "hold_id": "gone"}]}, headers=mine)
            assert old.status == 409 and "已经" in (await old.json())["error"]["message"]

    asyncio.run(run())
