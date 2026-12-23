"""A failed release of a team that ships on its own repairs itself: a CI failure (or a merge conflict, or
a host deploy that failed twice) puts a repair task with the failure on the team's board and reopens
it; a failure the code has nothing to do with is retried once; what only a person can fix, and the
repairs past MAX_REPAIRS, stay with the user. The review gate lets the repair through (CI judges it)."""

import subprocess

import pytest

import halowebui_teams.deploy as deploy
import halowebui_teams.notify as notify
import halowebui_teams.release_repair as rr
from test_reclaude import _kb
from test_review_loop import _complete, _make
from test_work_dispatch import board  # noqa: F401 — the board fixture

SHA = "a" * 40
RUN_ID = 48014494403
CI_ERROR = f"GitHub CI 未通过（failure）：https://github.com/o/r/actions/runs/{RUN_ID}"


@pytest.mark.parametrize(("step", "message", "retried", "kind"), [
    ("ci", CI_ERROR, False, "repair"),
    ("ci", "等待 GitHub CI 超时（超过 30 分钟）", False, "retry"),
    ("ci", "推送后超过 3 分钟仍未发现 aaaa 的 GitHub Actions 运行", True, ""),
    ("merge", "合并冲突，已撤回（CONFLICT）", False, "repair"),
    ("merge", "main 之后有了新提交，不能直接快进；请在你的工作区合并 halo/x", False, "repair"),
    ("merge", "/root/HaloWebUI 里有未提交的改动，先提交或暂存再合并", False, ""),
    ("push", "推送失败：! [rejected] main -> main (fetch first)", False, "retry"),
    ("push", "推送失败：推送前检查没通过：3 处新的代码规范问题", False, "repair"),
    ("push", "推送失败：推送前检查没通过：3 处新的代码规范问题", True, "repair"),
    ("push", "推送失败（改了 .github/workflows，gh 登录也缺 workflow 权限：需在本机执行一次 gh auth refresh …）", False, ""),
    ("deploy", "部署命令失败（exit 2）：health=unhealthy", False, "retry"),
    ("deploy", "部署命令失败（exit 2）：health=unhealthy", True, "repair"),
    ("verify", "线上核实失败（exit 1）", True, "repair"),
    ("review", "交付前独立审查 5 轮仍未通过", False, ""),
    ("cleanup", "工作区有未发布的改动", False, ""),
])
def test_each_failure_gets_its_own_way(step, message, retried, kind):
    assert rr._decide(step, message, retried) == kind


def _failed_team(pkg, board, tmp_path, monkeypatch, *, step="ci", error=CI_ERROR):
    b = _make(pkg, board)
    for key, text in (("T1", "后端写好了"), ("T2", "结论：需要修复"), ("T3", "修好了"), ("T4", "前端修好了"),
                      ("T5", "复审完成。\n\n结论：通过")):
        _complete(b, key, text)
    workspace = tmp_path / "ws"
    workspace.mkdir()
    entry = {"status": "failed", "by": "auto", "step": step, "sha": SHA, "error": error, "ci_run_id": RUN_ID,
             "ci_url": f"https://github.com/o/r/actions/runs/{RUN_ID}", "finished_at": 100, "log": "health=unhealthy",
             "steps": [{"key": step, "label": step, "status": "failed"}]}
    pkg.common.update_team(b.slug, lambda rec: rec.update({
        "state": "completed", "completed_at": 90, "auto_deploy": True, "workspace": str(workspace),
        "conclusion": {"status": "ready", "acceptance": {"status": "ready", "verdict": "met"}},
        "project": {"name": "app", "path": str(tmp_path), "branch": "halo/x", "base_branch": "main", "deploy": entry}}))
    monkeypatch.setattr(deploy, "_github_repo", lambda repo: "o/r")
    calls = []

    def gh(args, **kwargs):
        calls.append(args)
        return subprocess.CompletedProcess(args, 0, "lint\tRun eslint\t2026-12-08T07:55:01.1234567Z error  Unexpected any\n")
    monkeypatch.setattr(deploy, "_run_gh", gh)
    b.gh_calls = calls
    return b


def _team(pkg, b):
    return pkg.common.read_team(b.slug)


def test_a_failed_ci_puts_a_repair_task_on_the_board_and_ships_after_it(pkg, board, tmp_path, monkeypatch):
    b = _failed_team(pkg, board, tmp_path, monkeypatch)
    rr.plan(b.slug, "ci", CI_ERROR)
    dep = _team(pkg, b)["project"]["deploy"]
    assert dep["auto_recover"]["action"] == "repair" and dep["auto_recover"]["member"] == "developer"
    assert "Unexpected any" in dep["auto_recover"]["text"] and "2026-12-08T" not in dep["auto_recover"]["text"]
    assert b.gh_calls == [["run", "view", str(RUN_ID), "-R", "o/r", "--log-failed"]]
    text, buttons = notify.deploy_message(_team(pkg, b))
    assert "正在自动处理" in text and "developer" in text and buttons and "cb:dp:" not in str(buttons)

    assert rr.tick(b.slug, _team(pkg, b)) is True
    team = _team(pkg, b)
    assert team["state"] == "running" and team["round"] == 1 and team["release_recovery"]["repairs"] == 1
    assert not team["archived"] and (team.get("conclusion") or {}).get("status") in (None, "outdated")
    repair = next(e for e in team["tasks"].values() if e.get("step") == rr.STEP)
    assert repair["key"] == "T6" and repair["member"] == "developer" and repair["depends_on"] == ["T5"]
    with pkg.common.board_conn(b.slug) as conn:
        task = _kb().get_task(conn, team["keys"]["T6"])
    assert "修复 CI 失败（发布自动修复·第 1 次）" in task.title and "Unexpected any" in task.body
    assert f"gh run rerun {RUN_ID} --failed -R o/r" in task.body and "不要放宽 lint" in task.body
    dep = team["project"]["deploy"]
    assert dep["auto_recover"]["status"] == "started" and "T6" in dep["note"]
    assert rr.tick(b.slug, team) is False  # once

    # The review gate lets the repair through once it is done (CI judges it), not before.
    assert "自动修复任务没有完成" in deploy.final_review_block(b.slug, team)
    b.tasks["T6"] = team["keys"]["T6"]
    _complete(b, "T6", "修好了 12 处 any")
    assert deploy.final_review_block(b.slug, _team(pkg, b)) == ""


def test_repairs_stop_at_the_cap_and_the_user_decides(pkg, board, tmp_path, monkeypatch):
    b = _failed_team(pkg, board, tmp_path, monkeypatch)
    pkg.common.update_team(b.slug, lambda rec: rec.update(release_recovery={"repairs": rr.MAX_REPAIRS}))
    rr.plan(b.slug, "ci", CI_ERROR)
    team = _team(pkg, b)
    dep = team["project"]["deploy"]
    assert "auto_recover" not in dep and f"已自动修复 {rr.MAX_REPAIRS} 次" in dep["note"]
    assert rr.tick(b.slug, team) is False
    text, buttons = notify.deploy_message(team)
    assert "推送部署失败" in text and "cb:dp:" in str(buttons)


def test_a_failure_outside_the_code_is_retried_once(pkg, board, tmp_path, monkeypatch):
    error = "等待 GitHub CI 超时（超过 30 分钟）"
    b = _failed_team(pkg, board, tmp_path, monkeypatch, error=error)
    rr.plan(b.slug, "ci", error)
    dep = _team(pkg, b)["project"]["deploy"]
    assert dep["auto_recover"]["action"] == "retry" and "自动重试一次" in dep["note"]
    started = []
    monkeypatch.setattr(deploy, "start", lambda slug, **kw: started.append(kw) or {})
    assert rr.tick(b.slug, _team(pkg, b)) is False  # not before RETRY_DELAY
    monkeypatch.setattr(rr, "now", lambda: dep["auto_recover"]["due"] + 1)
    assert rr.tick(b.slug, _team(pkg, b)) is True and started == [{"by": "auto", "expect_round": 0, "requested_by": "auto"}]
    # the same failure again (start() clears the record): a person decides
    pkg.common.update_team(b.slug, lambda rec: rec["project"]["deploy"].pop("auto_recover"))
    rr.plan(b.slug, "ci", error)
    assert "auto_recover" not in _team(pkg, b)["project"]["deploy"]


def test_a_host_deploy_failing_twice_is_repaired_with_its_output(pkg, board, tmp_path, monkeypatch):
    error = "部署命令失败（exit 2）：health=unhealthy"
    b = _failed_team(pkg, board, tmp_path, monkeypatch, step="deploy", error=error)
    pkg.common.update_team(b.slug, lambda rec: rec.update(release_recovery={"retried": [f"{SHA[:12]}:deploy"]}))
    rr.plan(b.slug, "deploy", error)
    recover = _team(pkg, b)["project"]["deploy"]["auto_recover"]
    assert recover["action"] == "repair" and "health=unhealthy" in recover["text"] and b.gh_calls == []
    assert "修复上线失败" in recover["title"]


def test_a_team_that_moved_on_drops_the_plan(pkg, board, tmp_path, monkeypatch):
    b = _failed_team(pkg, board, tmp_path, monkeypatch)
    rr.plan(b.slug, "ci", CI_ERROR)
    pkg.common.update_team(b.slug, lambda rec: rec.update(round=3))  # the user changed the plan meanwhile
    assert rr.tick(b.slug, _team(pkg, b)) is False
    team = _team(pkg, b)
    assert team["project"]["deploy"]["auto_recover"]["status"] == "dropped" and team["state"] == "completed"
    assert not any(e.get("step") == rr.STEP for e in team["tasks"].values())


def test_teams_without_auto_deploy_are_left_alone(pkg, board, tmp_path, monkeypatch):
    b = _failed_team(pkg, board, tmp_path, monkeypatch)
    pkg.common.update_team(b.slug, lambda rec: rec.update(auto_deploy=False))
    rr.plan(b.slug, "ci", CI_ERROR)
    assert "auto_recover" not in _team(pkg, b)["project"]["deploy"]


def test_a_person_shipping_resets_the_counts(pkg, board, tmp_path, monkeypatch):
    b = _failed_team(pkg, board, tmp_path, monkeypatch)
    pkg.common.update_team(b.slug, lambda rec: rec.update(release_recovery={"repairs": 3}))
    pkg.common.update_team(b.slug, rr.reset)
    assert "release_recovery" not in _team(pkg, b)


def test_the_release_pipeline_plans_on_failure_and_the_bridge_carries_it_out(pkg, board, tmp_path, monkeypatch):
    b = _failed_team(pkg, board, tmp_path, monkeypatch)
    pkg.common.update_team(b.slug, lambda rec: rec["project"]["deploy"].update(status="running"))
    monkeypatch.setattr(deploy.vault_archive, "pre_mark", lambda *a, **kw: None)
    deploy._fail_ship(b.slug, 50, CI_ERROR, "auto")
    dep = _team(pkg, b)["project"]["deploy"]
    assert dep["status"] == "failed" and dep["auto_recover"]["action"] == "repair"
    assert deploy.tick_board(b.slug, _team(pkg, b)) is True
    assert _team(pkg, b)["state"] == "running"
    with pkg.common.board_conn(b.slug) as conn:
        payloads = [row[0] for row in conn.execute("SELECT payload FROM task_events WHERE task_id = '_team'")]
    assert any('"deploy_failed"' in p for p in payloads) and any('"deploy_auto_repair"' in p for p in payloads)


def test_a_merge_repair_says_which_way_to_merge():
    team = {"project": {"base_branch": "main", "path": "/r"}}
    title, text = rr._task("merge", "合并冲突，已撤回（CONFLICT）", {"base_branch": "main"}, team, "", 1)
    assert "git merge main" in text and "把 main 合进团队分支" in text
    assert "不要合并主分支" not in text  # it is the task: no rule against it in the same text
    _title, ci = rr._task("ci", CI_ERROR, {"base_branch": "main", "ci_run_id": RUN_ID}, team, "", 1)
    assert "不要合并主分支" in ci


def test_the_snapshot_carries_the_automatic_handling():
    team = {"project": {"deploy": {"status": "failed", "auto_recover": {"status": "pending", "kind": "retry"}}}}
    assert deploy.public_state(team)["auto_recover"] == {"status": "pending", "kind": "retry"}


def test_a_release_that_only_queued_too_long_requeues_even_when_a_person_started_it(pkg, board, tmp_path, monkeypatch):
    """2026-12-16: the wait for a host slot has its own limit; at it the release queues again with the
    choices it was started with, apart from the retry / repair counts, then a person after MAX_REQUEUES."""
    from halowebui_teams import capacity

    error = f"{capacity.WAIT_TIMEOUT}（排队超过 180 分钟），已暂停合并，稍后自动重新排队"
    b = _failed_team(pkg, board, tmp_path, monkeypatch, step="review", error=error)
    pkg.common.update_team(b.slug, lambda rec: rec.update(auto_deploy=False))
    pkg.common.update_team(b.slug, lambda rec: rec["project"]["deploy"].update(cleanup=False, codex_review=True, by="user"))
    started = []
    monkeypatch.setattr(deploy, "start", lambda slug, **kw: started.append(kw) or {})
    for attempt in range(1, rr.MAX_REQUEUES + 1):
        pkg.common.update_team(b.slug, lambda rec: rec["project"]["deploy"].pop("auto_recover", None))
        rr.plan(b.slug, "review", error)
        recover = _team(pkg, b)["project"]["deploy"]["auto_recover"]
        assert recover["requeue"] and f"第 {attempt}/{rr.MAX_REQUEUES} 次" in _team(pkg, b)["project"]["deploy"]["note"]
        monkeypatch.setattr(rr, "now", lambda: recover["due"] + 1)
        assert rr.tick(b.slug, _team(pkg, b)) is True
    assert started[-1] == {"by": "auto", "cleanup": False, "codex_review": True, "requested_by": "user",
                           "expect_round": 0}
    team = _team(pkg, b)
    assert team["release_recovery"].get("retried") is None and not team["release_recovery"].get("repairs")
    pkg.common.update_team(b.slug, lambda rec: rec["project"]["deploy"].pop("auto_recover", None))
    rr.plan(b.slug, "review", error)
    dep = _team(pkg, b)["project"]["deploy"]
    assert "auto_recover" not in dep and "需要你看一下" in dep["note"]



def test_a_release_queued_out_after_a_new_round_never_ships_that_round(pkg, board, tmp_path, monkeypatch):
    """Codex audit P0-1: the requeue belongs to the round the release was started for; the newer
    round ships through its own completion and acceptance, and is not marked as attempted."""
    from halowebui_teams import capacity

    error = f"{capacity.WAIT_TIMEOUT}（排队超过 180 分钟），已暂停合并，将自动重新排队"
    b = _failed_team(pkg, board, tmp_path, monkeypatch, step="review", error=error)
    pkg.common.update_team(b.slug, lambda rec: (rec["project"]["deploy"].update(round=0), rec.update(round=1)))
    rr.plan(b.slug, "review", error)
    dep = _team(pkg, b)["project"]["deploy"]
    assert "auto_recover" not in dep and "新一轮" in dep["note"]
    monkeypatch.setattr(deploy, "_attempt_key", lambda team: "1:head")
    deploy._mark_attempt(b.slug)
    assert "auto_key" not in _team(pkg, b)["project"]["deploy"]
    pkg.common.update_team(b.slug, lambda rec: rec["project"]["deploy"].update(round=1))
    deploy._mark_attempt(b.slug)
    assert _team(pkg, b)["project"]["deploy"]["auto_key"] == "1:head"



def test_an_automatic_release_stops_requeueing_once_auto_deploy_is_off(pkg, board, tmp_path, monkeypatch):
    """Codex audit P0-C: only a release a person asked for keeps queueing with auto_deploy off."""
    from halowebui_teams import capacity

    error = f"{capacity.WAIT_TIMEOUT}（排队超过 180 分钟），已暂停合并，将自动重新排队"
    b = _failed_team(pkg, board, tmp_path, monkeypatch, step="review", error=error)
    rr.plan(b.slug, "review", error)
    recover = _team(pkg, b)["project"]["deploy"]["auto_recover"]
    assert recover["requested_by"] == "auto"
    pkg.common.update_team(b.slug, lambda rec: rec.update(auto_deploy=False))
    started = []
    monkeypatch.setattr(deploy, "start", lambda slug, **kw: started.append(kw) or {})
    monkeypatch.setattr(rr, "now", lambda: recover["due"] + 1)
    assert rr.tick(b.slug, _team(pkg, b)) is False and not started


def test_a_retry_after_the_team_reopened_does_not_start(pkg, board, tmp_path, monkeypatch):
    """Codex audit P0-B: start() re-checks the round the retry was planned for."""
    b = _failed_team(pkg, board, tmp_path, monkeypatch)
    pkg.common.update_team(b.slug, lambda rec: rec.update(round=2))
    with pytest.raises(deploy.projects.ProjectError) as err:
        deploy.start(b.slug, by="auto", expect_round=1)
    assert "新一轮" in err.value.message


def test_an_interrupted_release_of_an_older_round_is_closed_not_stuck(pkg, board, tmp_path, monkeypatch):
    b = _failed_team(pkg, board, tmp_path, monkeypatch)
    pkg.common.update_team(b.slug, lambda rec: (rec["project"]["deploy"].update(status="running", round=0),
                                                rec.update(round=1)))
    started = []
    monkeypatch.setattr(deploy, "start", lambda slug, **kw: started.append(kw) or {})
    assert deploy.tick_board(b.slug, _team(pkg, b)) is False and not started
    assert _team(pkg, b)["project"]["deploy"]["status"] == "failed"



def test_an_interrupted_older_release_is_closed_whoever_started_it(pkg, board, tmp_path, monkeypatch):
    """Review 20261216-055322-f7e0e568 F1: already interrupted, started by a person, team still in its
    new round: closed once, never a release started meanwhile."""
    b = _failed_team(pkg, board, tmp_path, monkeypatch)
    pkg.common.update_team(b.slug, lambda rec: (rec["project"]["deploy"].update(status="interrupted", round=0, by="user"),
                                                rec.update(round=1, state="running")))
    assert deploy.tick_board(b.slug, _team(pkg, b)) is False
    assert _team(pkg, b)["project"]["deploy"]["status"] == "failed"
    pkg.common.update_team(b.slug, lambda rec: rec["project"]["deploy"].update(status="running", round=1))
    assert deploy._superseded(b.slug, {"round": 0}, _team(pkg, b)) is False  # the new release stays
    assert _team(pkg, b)["project"]["deploy"]["status"] == "running"


# --- Codex audit 20261216-085500-reaudit7 -------------------------------------------------------------

def test_a_requeued_automatic_release_needs_its_acceptance_again(pkg, board, tmp_path, monkeypatch):
    """P0-2 path A: the conclusion was written again and the lead judged the same round unmet while
    the release waited to re-queue: it does not start."""
    from halowebui_teams import capacity

    error = f"{capacity.WAIT_TIMEOUT}（排队超过 180 分钟），已暂停合并，将自动重新排队"
    b = _failed_team(pkg, board, tmp_path, monkeypatch, step="review", error=error)
    rr.plan(b.slug, "review", error)
    recover = _team(pkg, b)["project"]["deploy"]["auto_recover"]
    pkg.common.update_team(b.slug, lambda rec: rec["conclusion"]["acceptance"].update(verdict="unmet"))
    started = []
    monkeypatch.setattr(deploy, "start", lambda slug, **kw: started.append(kw) or {})
    monkeypatch.setattr(rr, "now", lambda: recover["due"] + 1)
    assert rr.tick(b.slug, _team(pkg, b)) is False and not started
    dep = _team(pkg, b)["project"]["deploy"]
    assert dep["auto_recover"]["status"] == "dropped" and "验收未通过" in dep["note"]


def test_a_person_requeued_release_keeps_their_call(pkg, board, tmp_path, monkeypatch):
    from halowebui_teams import capacity

    error = f"{capacity.WAIT_TIMEOUT}（排队超过 180 分钟），已暂停合并，将自动重新排队"
    b = _failed_team(pkg, board, tmp_path, monkeypatch, step="review", error=error)
    pkg.common.update_team(b.slug, lambda rec: rec["project"]["deploy"].update(by="user"))
    rr.plan(b.slug, "review", error)
    recover = _team(pkg, b)["project"]["deploy"]["auto_recover"]
    pkg.common.update_team(b.slug, lambda rec: rec["conclusion"]["acceptance"].update(verdict="unmet"))
    started = []
    monkeypatch.setattr(deploy, "start", lambda slug, **kw: started.append(kw) or {})
    monkeypatch.setattr(rr, "now", lambda: recover["due"] + 1)
    assert rr.tick(b.slug, _team(pkg, b)) is True and started[0]["requested_by"] == "user"


def test_requeues_count_again_in_a_new_round(pkg, board, tmp_path, monkeypatch):
    """The re-queue count belongs to the round: a newer round's release starts its own."""
    from halowebui_teams import capacity

    error = f"{capacity.WAIT_TIMEOUT}（排队超过 180 分钟），已暂停合并，将自动重新排队"
    b = _failed_team(pkg, board, tmp_path, monkeypatch, step="review", error=error)
    pkg.common.update_team(b.slug, lambda rec: (
        rec.update(round=1, release_recovery={"requeues": rr.MAX_REQUEUES, "requeues_round": 0}),
        rec["project"]["deploy"].update(round=1)))
    rr.plan(b.slug, "review", error)
    team = _team(pkg, b)
    assert team["project"]["deploy"]["auto_recover"]["requeue"]
    assert f"第 1/{rr.MAX_REQUEUES} 次" in team["project"]["deploy"]["note"]
    assert team["release_recovery"]["requeues"] == 1 and team["release_recovery"]["requeues_round"] == 1


def test_an_orphaned_release_is_not_resumed_into_a_newer_round(pkg, board, tmp_path, monkeypatch):
    """The automatic recovery of an orphaned release checks the round again under the release lock."""
    b = _failed_team(pkg, board, tmp_path, monkeypatch)
    pkg.common.update_team(b.slug, lambda rec: (rec["project"]["deploy"].update(status="interrupted", round=0),
                                                rec.update(round=1)))
    with pytest.raises(deploy.projects.ProjectError) as err:
        deploy.start(b.slug, by="auto")
    assert err.value.status == 409 and "新一轮" in err.value.message and b.slug not in deploy._inflight
    assert _team(pkg, b)["project"]["deploy"]["status"] == "interrupted"
