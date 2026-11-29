"""Gateway restart with a durable board and an empty process-local worker registry."""
import copy
import subprocess
import time

import pytest

from halowebui_teams import deploy


@pytest.mark.parametrize("remote_matches,live_matches", [(True, True), (False, False), (True, False)])
def test_resume_observes_remote_ci_and_online_without_replaying(monkeypatch, remote_matches, live_matches):
    sha = "a" * 40
    profile = deploy._normalize_profile({
        "command": f"sh {deploy.HALOWEBUI_DEPLOY_SCRIPT} {{sha}}",
        "wait_ci": True, "ci_workflow": "Docker Image CI", "cleanup": False,
    }, "test")
    entry = {"status": "running", "step": "deploy", "sha": sha, "started_at": 123, "log": "old output",
             "steps": [{"key": k, "status": "done" if k != "deploy" else "running"}
                       for k in ("merge", "push", "ci", "deploy")]}
    board = {"project": {"deploy": entry, "path": "/test", "branch": "team", "base_branch": "main"}}
    monkeypatch.setattr(deploy, "read_team", lambda slug: copy.deepcopy(board))
    monkeypatch.setattr(deploy, "update_team", lambda slug, mutate: (mutate(board), copy.deepcopy(board))[1])
    monkeypatch.setattr(deploy, "profile_for", lambda repo: profile)
    monkeypatch.setattr(deploy, "_append_team_event", lambda *a, **k: None)
    monkeypatch.setattr(deploy, "_notify_finished", lambda *a, **k: None)
    monkeypatch.setattr(deploy, "_github_repo", lambda repo: "example/repo")
    monkeypatch.setattr(deploy, "CI_POLL_INTERVAL", 0)
    monkeypatch.setattr(deploy.vault_archive, "pre_mark", lambda *a, **kw: None)
    def git(repo, *args, **kwargs):
        assert args == ("ls-remote", "--exit-code", "origin", "refs/heads/main")
        return subprocess.CompletedProcess(args, 0, f"{sha if remote_matches else 'b'*40}\trefs/heads/main\n")
    monkeypatch.setattr(deploy.projects, "git", git)
    phases = []
    def gh(args, **kwargs):
        import json
        assert args[0] == "api" and sha in args[1]
        status = "completed" if phases else "in_progress"
        phases.append(status)
        return subprocess.CompletedProcess(args, 0, json.dumps({"workflow_runs": [
            {"head_sha": sha, "name": "Docker Image CI", "status": status, "conclusion": "success"}]}))
    monkeypatch.setattr(deploy, "_run_gh", gh)
    def verify(slug, repo, target, base, branch):
        assert target == sha
        if not live_matches:
            raise deploy.projects.ProjectError(409, "线上镜像待核对")
    monkeypatch.setattr(deploy, "_verify_host", verify)
    monkeypatch.setattr(deploy, "_run_deploy_command", lambda *args: pytest.fail("duplicate deployment"))
    deploy.tick_board("test", board)
    assert entry["status"] == "interrupted"
    deploy.start("test", codex_review=False)
    deadline = time.monotonic() + 3
    while "test" in deploy._inflight and time.monotonic() < deadline:
        time.sleep(.01)
    assert entry["status"] == ("succeeded" if remote_matches and live_matches else "interrupted")
    assert entry["log"] == "old output" and entry["started_at"] == 123
    assert phases == (["in_progress", "completed"] if remote_matches else [])
