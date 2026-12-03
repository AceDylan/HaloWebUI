"""Gateway restart with a durable board and an empty process-local worker registry."""
import copy
import json
import subprocess
import time
from unittest.mock import Mock, call

import pytest

from halowebui_teams import deploy

SHA = "a" * 40
NEWER = "c" * 40


def _setup(monkeypatch, entry, *, remote, contains=True, live_matches=True, merged=None):
    """``remote``: origin's head; ``contains``: whether it has SHA; ``merged``: what a replayed merge returns."""
    profile = deploy._normalize_profile({
        "command": f"sh {deploy.HALOWEBUI_DEPLOY_SCRIPT} {{sha}}",
        "wait_ci": True, "ci_workflow": "Docker Image CI", "cleanup": False,
    }, "test")
    board = {"project": {"deploy": entry, "path": "/test", "branch": "team", "base_branch": "main"}}
    calls = {"deploy": 0, "merge": 0, "git": []}
    monkeypatch.setattr(deploy, "read_team", lambda slug: copy.deepcopy(board))
    monkeypatch.setattr(deploy, "update_team", lambda slug, mutate: (mutate(board), copy.deepcopy(board))[1])
    monkeypatch.setattr(deploy, "profile_for", lambda repo: profile)
    monkeypatch.setattr(deploy, "_append_team_event", lambda *a, **k: None)
    monkeypatch.setattr(deploy, "_notify_finished", lambda *a, **k: None)
    monkeypatch.setattr(deploy, "_github_repo", lambda repo: "example/repo")
    monkeypatch.setattr(deploy, "CI_POLL_INTERVAL", 0)
    monkeypatch.setattr(deploy.vault_archive, "pre_mark", lambda *a, **kw: None)

    def git(repo, *args, **kwargs):
        calls["git"].append(args[0])
        if args[0] == "ls-remote":
            assert args == ("ls-remote", "--exit-code", "origin", "refs/heads/main")
            return subprocess.CompletedProcess(args, 0, f"{remote}\trefs/heads/main\n")
        if args[0] in ("cat-file", "fetch"):
            return subprocess.CompletedProcess(args, 0, "")
        assert args[:2] == ("merge-base", "--is-ancestor")
        return subprocess.CompletedProcess(args, 0 if contains else 1, "")
    monkeypatch.setattr(deploy.projects, "git", git)

    def merge_and_push(slug, team, profile, codex_review):
        calls["merge"] += 1
        deploy._update_deploy(slug, lambda d: d.update(sha=merged))
        return merged, []
    monkeypatch.setattr(deploy, "_merge_and_push", merge_and_push)
    phases = []

    def gh(args, **kwargs):
        assert args[0] == "api"
        status = "completed" if phases else "in_progress"
        phases.append(status)
        target = entry.get("sha") or merged
        return subprocess.CompletedProcess(args, 0, json.dumps({"workflow_runs": [
            {"head_sha": target, "name": "Docker Image CI", "status": status, "conclusion": "success"}]}))
    monkeypatch.setattr(deploy, "_run_gh", gh)
    live = {"ok": live_matches}

    def verify(slug, repo, target, base, branch):
        assert target == (entry.get("sha") or merged)
        if not live["ok"]:
            raise deploy.projects.ProjectError(409, "线上镜像待核对")
    monkeypatch.setattr(deploy, "_verify_host", verify)

    def run_deploy(*args):
        calls["deploy"] += 1
        live["ok"] = True
    monkeypatch.setattr(deploy, "_run_deploy_command", run_deploy)
    return board, calls, phases


def _resume(board):
    deploy.tick_board("test", board)
    assert board["project"]["deploy"]["status"] == "interrupted"
    deploy.start("test", codex_review=False)
    deadline = time.monotonic() + 3
    while "test" in deploy._inflight and time.monotonic() < deadline:
        time.sleep(.01)
    return board["project"]["deploy"]


def _steps(pairs):
    return [{"key": k, "status": s} for k, s in pairs]


@pytest.mark.parametrize("remote,live_matches,deploys", [
    (SHA, True, 0),     # interrupted after the switch: only observed
    (NEWER, True, 0),   # origin moved on after our push: containing the commit is enough
    (SHA, False, 1),    # killed mid-switch: deploy.sh (safe to repeat) runs again
])
def test_resume_after_push_observes_and_repeats_only_the_host_deploy(monkeypatch, remote, live_matches, deploys):
    entry = {"status": "running", "step": "deploy", "sha": SHA, "started_at": 123, "log": "old output",
             "steps": _steps([("merge", "done"), ("push", "done"), ("ci", "done"), ("deploy", "running")])}
    board, calls, phases = _setup(monkeypatch, entry, remote=remote, live_matches=live_matches)
    dep = _resume(board)
    assert dep["status"] == "succeeded" and dep["started_at"] == 123 and dep["log"] == "old output"
    assert calls["merge"] == 0 and calls["deploy"] == deploys
    assert phases == ["in_progress", "completed"]
    assert ("merge-base" in calls["git"]) == (remote != SHA)


def test_restart_during_review_merges_again_instead_of_sticking(monkeypatch):
    entry = {"status": "running", "step": "review", "started_at": 123,
             "steps": _steps([("review", "running"), ("merge", "pending"), ("push", "pending"),
                              ("ci", "pending"), ("deploy", "pending")])}
    board, calls, _ = _setup(monkeypatch, entry, remote=SHA, merged=SHA)
    dep = _resume(board)
    assert dep["status"] == "succeeded" and dep["sha"] == SHA
    assert calls["merge"] == 1 and calls["deploy"] == 1


def test_unrecoverable_resume_fails_so_retry_can_start_over(monkeypatch):
    # origin no longer has the commit (rewritten): stop, but as an ordinary failure, not a dead end
    entry = {"status": "running", "step": "ci", "sha": SHA, "started_at": 123,
             "steps": _steps([("merge", "done"), ("push", "done"), ("ci", "running"), ("deploy", "pending")])}
    board, calls, phases = _setup(monkeypatch, entry, remote=NEWER, contains=False, merged=SHA)
    dep = _resume(board)
    assert dep["status"] == "failed" and "不包含" in dep["error"]
    assert calls["deploy"] == 0 and phases == []


def test_rejected_workflow_push_preserves_failure_before_ci(monkeypatch):
    profile = deploy._normalize_profile({
        "wait_ci": True, "command": "test-deploy", "verify_command": "test-verify", "cleanup": True,
    }, "test")
    entry = {"status": "running", "steps": deploy._initial_steps(profile, True)}
    board = {"project": {"deploy": entry, "path": "/test", "branch": "team", "base_branch": "main",
                         "merged_at": 1, "merged_sha": SHA}}
    monkeypatch.setattr(deploy, "read_team", lambda _: board)
    monkeypatch.setattr(deploy, "update_team", lambda _, mutate: (mutate(board), board)[1])
    monkeypatch.setattr(deploy.vault_archive, "pre_mark", lambda *a, **kw: None)
    monkeypatch.setattr(deploy, "_notify_finished", Mock())
    event = Mock()
    monkeypatch.setattr(deploy, "_append_team_event", event)
    monkeypatch.setattr(deploy.projects, "changes", lambda _: {"merged": True})
    monkeypatch.setattr(deploy.projects, "changed_paths", lambda _: [".github/workflows/docker-image.yml"])
    rejection = ("[remote rejected] (refusing to allow an OAuth App to create or update "
                 "workflow `.github/workflows/docker-image.yml` without `workflow` scope)")
    git = Mock(side_effect=[subprocess.CompletedProcess([], 0, stdout="origin\n"),
                            subprocess.CompletedProcess([], 1, stderr=rejection)])
    monkeypatch.setattr(deploy.projects, "git", git)
    after_push = Mock()
    for name in ("_wait_for_ci", "_run_deploy_command", "_run_verify_command"):
        monkeypatch.setattr(deploy, name, after_push)
    monkeypatch.setattr(deploy.projects, "discard", after_push)

    deploy._run_ship("test", profile, "auto", cleanup=True)

    assert git.call_args_list == [call("/test", "remote", timeout=10),
                                  call("/test", "push", "origin", f"{SHA}:refs/heads/main",
                                       timeout=deploy.projects.PUSH_TIMEOUT)]
    assert (entry["status"], entry["step"], entry["sha"]) == ("failed", "push", SHA)
    assert rejection in entry["error"]
    assert [(s["key"], s["status"]) for s in entry["steps"]] == [
        ("merge", "done"), ("push", "failed"), ("ci", "pending"),
        ("deploy", "pending"), ("verify", "pending"), ("cleanup", "pending"),
    ]
    assert event.call_args.args == ("test", "deploy_failed")
    after_push.assert_not_called()
