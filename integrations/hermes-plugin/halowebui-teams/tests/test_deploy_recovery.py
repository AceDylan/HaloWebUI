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
RUN_ID = 47123928776


def _setup(monkeypatch, tmp_path, entry, *, remote, contains=True, live_matches=True, merged=None):
    """``remote``: origin's head; ``contains``: whether it has SHA; ``merged``: what a replayed merge returns."""
    target = entry.get("sha") or merged
    script = tmp_path / "deploy.sh"
    script.write_text("""#!/bin/sh
printf '%s %s\\n' "$HALO_DEPLOY_CI_RUN_ID" "$*" >> host-calls
if [ "$1" = --verify ]; then
    test "$(cat live)" = "$2"
else
    printf '%s\\n' "$1" > live
fi
""")
    (tmp_path / "live").write_text(target if live_matches else NEWER)
    monkeypatch.setattr(deploy, "HALOWEBUI_DEPLOY_SCRIPT", str(script))
    profile = deploy._normalize_profile({
        "command": f"sh {deploy.HALOWEBUI_DEPLOY_SCRIPT} {{sha}}",
        "verify_command": "true",
        "wait_ci": True, "ci_workflow": "Docker Image CI", "cleanup": False,
    }, "test")
    board = {"project": {"deploy": entry, "path": str(tmp_path), "branch": "team", "base_branch": "main"}}
    calls = {"merge": 0, "git": []}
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
        return subprocess.CompletedProcess(args, 0, json.dumps({"workflow_runs": [
            {"id": RUN_ID, "head_sha": target, "name": "Docker Image CI", "status": status,
             "conclusion": "success" if status == "completed" else None}]}))
    monkeypatch.setattr(deploy, "_run_gh", gh)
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
def test_resume_after_push_observes_and_repeats_only_the_host_deploy(monkeypatch, tmp_path, remote, live_matches, deploys):
    entry = {"status": "running", "step": "deploy", "sha": SHA, "started_at": 123, "log": "old output",
             "steps": _steps([("merge", "done"), ("push", "done"), ("ci", "done"), ("deploy", "running")])}
    board, calls, phases = _setup(monkeypatch, tmp_path, entry, remote=remote, live_matches=live_matches)
    dep = _resume(board)
    assert dep["status"] == "succeeded" and dep["started_at"] == 123 and dep["log"] == "old output"
    assert calls["merge"] == 0 and dep["ci_run_id"] == RUN_ID
    assert (tmp_path / "host-calls").read_text().splitlines() == [
        f"{RUN_ID} --verify {SHA}", *([f"{RUN_ID} {SHA}"] if deploys else []), f"{RUN_ID} --verify {SHA}",
    ]
    assert phases == ["in_progress", "completed"]
    assert ("merge-base" in calls["git"]) == (remote != SHA)


def test_restart_during_review_merges_again_instead_of_sticking(monkeypatch, tmp_path):
    entry = {"status": "running", "step": "review", "started_at": 123,
             "steps": _steps([("review", "running"), ("merge", "pending"), ("push", "pending"),
                              ("ci", "pending"), ("deploy", "pending")])}
    board, calls, _ = _setup(monkeypatch, tmp_path, entry, remote=SHA, merged=SHA)
    dep = _resume(board)
    assert dep["status"] == "succeeded" and dep["sha"] == SHA
    assert calls["merge"] == 1
    assert (tmp_path / "host-calls").read_text().splitlines() == [f"{RUN_ID} {SHA}", f"{RUN_ID} --verify {SHA}"]


def test_unrecoverable_resume_fails_so_retry_can_start_over(monkeypatch, tmp_path):
    # origin no longer has the commit (rewritten): stop, but as an ordinary failure, not a dead end
    entry = {"status": "running", "step": "ci", "sha": SHA, "started_at": 123,
             "steps": _steps([("merge", "done"), ("push", "done"), ("ci", "running"), ("deploy", "pending")])}
    board, _, phases = _setup(monkeypatch, tmp_path, entry, remote=NEWER, contains=False, merged=SHA)
    dep = _resume(board)
    assert dep["status"] == "failed" and "不包含" in dep["error"]
    assert not (tmp_path / "host-calls").exists() and phases == []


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
                            subprocess.CompletedProcess([], 1, stderr=rejection),
                            subprocess.CompletedProcess([], 1, stderr=rejection)])
    monkeypatch.setattr(deploy.projects, "git", git)
    after_push = Mock()
    for name in ("_wait_for_ci", "_run_deploy_command", "_run_verify_command"):
        monkeypatch.setattr(deploy, name, after_push)
    monkeypatch.setattr(deploy.projects, "discard", after_push)

    deploy._run_ship("test", profile, "auto", cleanup=True)

    push = ("push", "origin", f"{SHA}:refs/heads/main")
    assert git.call_args_list == [call("/test", "remote", timeout=10),
                                  call("/test", *push, timeout=deploy.projects.PUSH_TIMEOUT),
                                  call("/test", *deploy.projects.GH_CREDENTIAL, *push,
                                       timeout=deploy.projects.PUSH_TIMEOUT)]
    assert (entry["status"], entry["step"], entry["sha"]) == ("failed", "push", SHA)
    assert rejection in entry["error"] and "gh auth refresh -h github.com -s workflow" in entry["error"]
    assert [(s["key"], s["status"]) for s in entry["steps"]] == [
        ("merge", "done"), ("push", "failed"), ("ci", "pending"),
        ("deploy", "pending"), ("verify", "pending"), ("cleanup", "pending"),
    ]
    assert event.call_args.args == ("test", "deploy_failed")
    after_push.assert_not_called()


def test_host_entry_point_is_installed_from_the_released_commit(monkeypatch, tmp_path):
    repo = tmp_path / "repo"
    (repo / "scripts").mkdir(parents=True)

    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), "-c", "user.email=t@localhost", "-c", "user.name=t",
                                        *args], text=True).strip()

    git("init", "-q")
    git("commit", "-q", "--allow-empty", "-m", "no script")
    bare = git("rev-parse", "HEAD")
    (repo / "scripts" / "deploy.sh").write_text("#!/bin/sh\n# 新版\necho new\n")
    git("add", "scripts/deploy.sh")
    git("commit", "-q", "-m", "script")
    release = git("rev-parse", "HEAD")
    (repo / "scripts" / "deploy.sh").write_text("uncommitted\n")

    host = tmp_path / "host" / "deploy.sh"
    host.parent.mkdir()
    host.write_text("#!/bin/sh\necho old\n")
    monkeypatch.setattr(deploy, "HALOWEBUI_DEPLOY_SCRIPT", str(host))
    logs = []
    monkeypatch.setattr(deploy, "_append_log", lambda slug, text: logs.append(text))

    deploy._install_host_script("test", str(repo), bare)  # a commit without the script keeps the host's
    assert host.read_text() == "#!/bin/sh\necho old\n" and logs == []

    deploy._install_host_script("test", str(repo), release)
    assert host.read_text() == "#!/bin/sh\n# 新版\necho new\n"  # the commit's copy, not the work tree's
    assert host.stat().st_mode & 0o777 == 0o755
    assert sorted(p.name for p in host.parent.iterdir()) == ["deploy.sh"]
    assert len(logs) == 1 and release[:8] in logs[0]

    deploy._install_host_script("test", str(repo), release)  # unchanged: nothing written or logged
    assert len(logs) == 1


def test_workflow_scope_rejection_is_pushed_again_with_gh_login(monkeypatch):
    rejection = "! [remote rejected] main -> main (refusing to allow an OAuth App to create or update " \
                "workflow `.github/workflows/docker-image.yml` without `workflow` scope)"
    git = Mock(side_effect=[subprocess.CompletedProcess([], 0, stdout="origin\n"),
                            subprocess.CompletedProcess([], 1, stderr=rejection),
                            subprocess.CompletedProcess([], 0, stderr="")])
    monkeypatch.setattr(deploy.projects, "git", git)
    pushed = {}
    monkeypatch.setattr(deploy.projects, "now", lambda: 1)
    import halowebui_teams.common as common
    monkeypatch.setattr(common, "update_team", lambda slug, mutate: mutate(pushed))
    team = {"project": {"path": "/test", "branch": "team", "base_branch": "main", "merged_at": 1}}

    assert deploy.projects.push("test", team, "base", SHA) == {"pushed": True, "ref": "main"}
    assert git.call_args_list[2] == call("/test", "-c", "credential.helper=",
                                         "-c", "credential.helper=!gh auth git-credential",
                                         "push", "origin", f"{SHA}:refs/heads/main",
                                         timeout=deploy.projects.PUSH_TIMEOUT)
    assert pushed["project"]["pushed"] == {"base": 1}


def test_other_push_failures_are_not_retried(monkeypatch):
    git = Mock(side_effect=[subprocess.CompletedProcess([], 0, stdout="origin\n"),
                            subprocess.CompletedProcess([], 1, stderr="! [rejected] main -> main (fetch first)")])
    monkeypatch.setattr(deploy.projects, "git", git)
    team = {"project": {"path": "/test", "branch": "team", "base_branch": "main", "merged_at": 1}}
    with pytest.raises(deploy.projects.ProjectError) as err:
        deploy.projects.push("test", team, "base", SHA)
    assert git.call_count == 2 and "fetch first" in err.value.message and "gh auth" not in err.value.message
