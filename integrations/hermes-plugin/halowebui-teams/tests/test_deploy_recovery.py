"""Gateway restart with a durable board and an empty process-local worker registry."""
import copy
import json
import os
from pathlib import Path
import subprocess
import time
from unittest.mock import Mock, call

import pytest

from halowebui_teams import deploy

SHA = "a" * 40
NEWER = "c" * 40
RUN_ID = 47123928776


def _command(path, contents):
    path.write_text("#!/bin/sh\nset -eu\n" + contents)
    path.chmod(0o755)


def _fake_host_tools(monkeypatch, tmp_path):
    monkeypatch.setenv("PATH", str(tmp_path) + os.pathsep + os.environ["PATH"])
    _command(tmp_path / "docker", '''case "$*" in
        *Config.Env*) printf 'WEBUI_BUILD_VERSION=%s\\n' "$(cat live)";;
        *Health.Status*) echo healthy;;
        *) exit 9;;
    esac''')
    _command(tmp_path / "curl", '''case "$*" in
        *health/ready*) echo checked >> probes; cat ready;;
        *health) :;;
        *) exit 9;;
    esac''')
    (tmp_path / "ready").write_text('{"database":"ok","hermes":"error"}')


def _setup(monkeypatch, tmp_path, entry, *, remote, contains=True, live_matches=True, merged=None):
    """``remote``: origin's head; ``contains``: whether it has SHA; ``merged``: what a replayed merge returns."""
    target = entry.get("sha") or merged
    script = tmp_path / "deploy.sh"
    script.write_text("""#!/bin/sh
# halo-board-lock-v1
set -eu
[ "$1" = --board-locked ] && [ .deploy.lock -ef "/proc/$$/fd/9" ]
shift
printf '%s %s\\n' "$HALO_DEPLOY_CI_RUN_ID" "$*" >> host-calls
if [ "$1" = --verify ]; then
    test "$(cat live)" = "$2"
elif [ "$(cat live)" != "$1" ]; then
    printf '%s\\n' "$1" >> switches
    printf '%s\\n' "$1" > live
fi
""")
    (tmp_path / "live").write_text(target if live_matches else "1" * 40)
    _fake_host_tools(monkeypatch, tmp_path)
    # This board fixture uses synthetic SHAs; real Git and the real host script
    # exercise dispatch and interleaved releases in the integration fixture below.
    _command(tmp_path / "git", '''case "$3" in
        merge-base) [ "$5" = "$6" ] || [ "$5" = "$OLDER" ] || [ "$6" = "$NEWER" ];;
        cat-file) test -f candidate;;
        show) cat candidate;;
        *) exit 9;;
    esac''')
    monkeypatch.setenv("OLDER", "1" * 40)
    monkeypatch.setenv("NEWER", NEWER)
    monkeypatch.setattr(deploy, "HALOWEBUI_DEPLOY_SCRIPT", str(script))
    profile = deploy._normalize_profile({
        "command": f"sh {deploy.HALOWEBUI_DEPLOY_SCRIPT} {{sha}}",
        "verify_command": "true",
        "wait_ci": True, "ci_workflow": "Docker Image CI", "cleanup": False, "restart_gateway_paths": ["plugin/"],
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
        f"{RUN_ID} {SHA}", f"{RUN_ID} --verify {SHA}",
    ]
    assert (tmp_path / "switches").exists() == bool(deploys)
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


@pytest.mark.parametrize("pending", [True, False], ids=["late-after-ci", "resumed-after-switch"])
@pytest.mark.parametrize("db_ready", [True, False])
def test_contained_release_never_installs_or_executes_its_entry(monkeypatch, tmp_path, pending, db_ready):
    entry = {"status": "running", "step": "deploy", "sha": SHA, "started_at": 123,
             "touched_files": ["plugin/old.py"],
             "steps": _steps([("merge", "done"), ("push", "done"), ("ci", "done"),
                              ("deploy", "pending" if pending else "running")])}
    board, _, _ = _setup(monkeypatch, tmp_path, entry, remote=NEWER)
    (tmp_path / "live").write_text(NEWER)
    host = tmp_path / "deploy.sh"
    original = host.read_bytes()
    # Weaker historical verifier would report success and damage the next release's entry.
    (tmp_path / "candidate").write_text("touch ran-old-script\nexit 0\n")
    if not db_ready:
        (tmp_path / "ready").write_text('{"database":"error","nested":{"database":"ok"}}')
    restart = Mock()
    monkeypatch.setattr(deploy, "_schedule_gateway_restart", restart)
    dep = _resume(board)
    assert dep["status"] == ("succeeded" if db_ready else "failed")
    assert host.read_bytes() == original and (tmp_path / "live").read_text() == NEWER
    assert (tmp_path / "probes").is_file() and not (tmp_path / "host-calls").exists()
    assert not (tmp_path / "switches").exists() and not (tmp_path / "ran-old-script").exists()
    restart.assert_not_called()


@pytest.mark.parametrize("live", [SHA, "unknown"])
def test_legacy_pair_or_unknown_live_sha_blocks_without_replacing_entry(monkeypatch, tmp_path, live):
    entry = {"status": "running", "step": "deploy", "sha": SHA,
             "steps": _steps([("deploy", "pending")])}
    board, _, _ = _setup(monkeypatch, tmp_path, entry, remote=SHA)
    host = tmp_path / "deploy.sh"
    host.write_text("echo ran >> legacy-calls")
    (tmp_path / "candidate").write_text("echo ran-other >> legacy-calls")
    (tmp_path / "live").write_text(live)
    dep = _resume(board)
    assert dep["status"] == "failed"
    assert ("lock-aware deploy.sh" if live == SHA else "Cannot identify") in dep["error"]
    assert host.read_text() == "echo ran >> legacy-calls" and not (tmp_path / "legacy-calls").exists()


def test_concurrent_releases_promote_only_the_successful_live_entry(monkeypatch, tmp_path):
    # Real Git, flock, process scheduling, and host_release.sh. Only Docker, HTTP,
    # and the actual app switch are fakes. No external network or host service.
    _fake_host_tools(monkeypatch, tmp_path)
    repo = tmp_path / "repo"
    (repo / "scripts").mkdir(parents=True)
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), "-c", "user.email=t@localhost",
                                        "-c", "user.name=t", *args], text=True).strip()
    git("init", "-q")
    git("commit", "-q", "--allow-empty", "-m", "base")
    base = git("rev-parse", "HEAD")
    host = tmp_path / "deploy.sh"
    host.write_text("previous installed entry")
    source = repo / "scripts" / "deploy.sh"
    source.write_text("echo old-weak-script >> switches\nexit 0\n")
    git("add", "scripts/deploy.sh")
    git("commit", "-qm", "legacy A")
    a = git("rev-parse", "HEAD")
    new = """#!/bin/sh
# halo-board-lock-v1
set -eu
[ "$1" = --board-locked ] && [ .deploy.lock -ef "/proc/$$/fd/9" ]
flock -x 9
[ "$(cat live)" != "$2" ] || exit 0
touch entering
while [ ! -f continue ]; do sleep .02; done
echo "$2" >> switches
echo "$2" > live
"""
    source.write_text(new)
    git("commit", "-qam", "lock-aware B")
    b = git("rev-parse", "HEAD")
    source.write_text("echo not-the-committed-script")
    (tmp_path / "live").write_text(base)
    monkeypatch.setenv("HALO_DEPLOY_REPO", str(repo))
    dispatch = Path(deploy.__file__).with_name("host_release.sh")
    def run(sha):
        return subprocess.Popen(["sh", str(dispatch), str(host), "deploy", sha], cwd=tmp_path)
    first = run(b)
    try:
        deadline = time.monotonic() + 4
        while not (tmp_path / "entering").exists() and time.monotonic() < deadline:
            time.sleep(.01)
        assert (tmp_path / "entering").exists() and host.read_text() == "previous installed entry"
        late = run(a)
        (tmp_path / "continue").touch()
        assert first.wait(timeout=5) == 0 and late.wait(timeout=5) == 0
    finally:
        (tmp_path / "continue").touch()
        first.wait(timeout=5)
    assert (tmp_path / "switches").read_text().splitlines() == [b]
    assert (tmp_path / "probes").read_text().splitlines() == ["checked"]
    assert host.read_text() == new and host.stat().st_mode & 0o777 == 0o755
    assert not list(tmp_path.glob("deploy.sh.stage.*"))
    # Simulate a crash after the app went live but before the entry rename.
    host.write_text("previous installed entry")
    assert run(b).wait(timeout=5) == 0 and host.read_text() == new
    assert (tmp_path / "switches").read_text().splitlines() == [b]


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


@pytest.mark.parametrize("resume", [False, True], ids=["ship", "resume"])
@pytest.mark.parametrize("late", ["clean", "leftovers", "dirty", "staged", "untracked", "ignored", "commit", "switch", "removal-race"])
def test_ship_only_cleans_work_in_shipped_sha(tmp_path, monkeypatch, resume, late):
    """Real Git, simulate a user's edit after CI, right before normal/resumed cleanup."""
    from halowebui_teams import common

    repo, ws = tmp_path / "repo", tmp_path / "board"
    repo.mkdir()

    def git(folder, *args):
        return subprocess.check_output(["git", "-C", str(folder), *args], text=True).strip()

    git(repo, "init", "-q", "-b", "main")
    git(repo, "config", "user.email", "test@localhost")
    git(repo, "config", "user.name", "test")
    (repo / "src").write_text("shipped")
    (repo / ".gitignore").write_text("notes.local\n")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "release")
    sha = git(repo, "rev-parse", "HEAD")
    git(repo, "worktree", "add", "-qb", "halo/board", str(ws), sha)
    (ws / ".halo").mkdir()
    (ws / ".halo" / "conclusion.md").write_text("keep")
    profile = deploy._normalize_profile({"verify_command": "test-only", "cleanup": True}, "test")
    entry = {"status": "running", "step": "ci", "started_at": 100, "sha": sha,
             "steps": deploy._initial_steps(profile, True)}
    board = {"workspace": str(ws), "project": {"path": str(repo), "branch": "halo/board",
             "base_branch": "main", "merged_sha": sha, "deploy": entry}}

    def update(_, mutate):
        mutate(board)
        return board

    monkeypatch.setattr(deploy, "read_team", lambda _: board)
    monkeypatch.setattr(deploy, "update_team", update)
    monkeypatch.setattr(common, "update_team", update)
    monkeypatch.setattr(deploy, "_remote_contains", lambda *args: True)
    monkeypatch.setattr(deploy, "_merge_and_push", lambda *args: (sha, []))
    monkeypatch.setattr(deploy.vault_archive, "pre_mark", lambda *args, **kw: None)
    monkeypatch.setattr(deploy, "_notify_finished", lambda *args, **kw: None)
    events = Mock()
    monkeypatch.setattr(deploy, "_append_team_event", events)

    def after_ci(*_):
        if late in {"dirty", "staged", "commit"}:
            (ws / "src").write_text("new work")
            if late != "dirty":
                git(ws, "add", "src")
            if late == "commit":
                git(ws, "commit", "-qm", "not shipped")
        elif late in {"untracked", "ignored"}:
            (ws / ("notes.local" if late == "ignored" else "new-file")).write_text("unsaved draft")
        elif late == "switch":
            git(ws, "commit", "--allow-empty", "-qm", "not shipped")
            git(ws, "switch", "-qc", "new-work", sha)
        elif late == "leftovers":  # what the members' test runs leave; this repository ignores none of it
            for path in ("pkg/__pycache__/a.cpython-311.pyc", ".pytest_cache/v/x", "web/node_modules/d/i.js", ".venv/bin/x", "web/tsconfig.tsbuildinfo"):
                (ws / path).parent.mkdir(parents=True, exist_ok=True)
                (ws / path).write_text("generated")
            (ws / "node_modules").symlink_to(repo)

    if late == "removal-race":
        run_git = deploy.projects.git

        def just_before_remove(folder, *args, **kwargs):
            if "worktree" in args and "remove" in args:
                (ws / "late-untracked").write_text("last-minute draft")
            return run_git(folder, *args, **kwargs)

        monkeypatch.setattr(deploy.projects, "git", just_before_remove)
    monkeypatch.setattr(deploy, "_run_verify_command", after_ci)
    deploy._run_ship("board", profile, "user", cleanup=True, resume=resume)
    assert entry["status"] == "succeeded"  # never replay deployment over skipped cleanup
    assert events.call_args.args == ("board", "deploy_succeeded")
    cleaned = late in {"clean", "leftovers"}
    assert events.call_args.kwargs["cleanup"] == entry["cleanup"] == cleaned
    step, = [s for s in entry["steps"] if s["key"] == "cleanup"]
    assert step["status"] == ("done" if cleaned else "skipped")
    if late in {"dirty", "staged", "untracked", "ignored"}:  # says which file, so a leftover is not taken for work
        assert {"untracked": "new-file", "ignored": "notes.local"}.get(late, "src") in step["detail"]
    assert (ws / ".halo" / "conclusion.md").read_text() == "keep"
    assert bool(git(repo, "branch", "--list", "halo/board")) != cleaned
    assert (ws / ".git").exists() != cleaned
    assert bool(board["project"].get("discarded_at")) == cleaned
    if not cleaned:
        assert "保留" in entry["note"]
    if late in {"dirty", "staged", "commit"}:
        assert (ws / "src").read_text() == "new work"
    if late == "commit":
        assert git(ws, "rev-parse", "HEAD") != sha
    if late in {"untracked", "ignored"}:
        assert (ws / ("notes.local" if late == "ignored" else "new-file")).is_file()
    if late == "switch":
        board.update(state="completed", conclusion={"status": "ready", "generated_at": 500})
        board["project"]["base_sha"] = sha
        # Even after restarting the bridge, retained work is not an orphaned empty tree.
        assert not deploy.projects.clean_if_empty("board", board)
        assert git(ws, "branch", "--show-current") == "new-work"
        assert git(repo, "rev-parse", "halo/board") != sha
    if late == "removal-race":
        assert (ws / "late-untracked").read_text() == "last-minute draft"


@pytest.mark.parametrize("change", ["none", "switched", "ignored", "new-deploy", "edited-at-remove"])
def test_background_cleanup_requires_exact_empty_tree(tmp_path, monkeypatch, change):
    from halowebui_teams import common, projects

    repo, ws = tmp_path / "repo", tmp_path / "ws"
    repo.mkdir()

    def git(folder, *args):
        return subprocess.check_output(["git", "-C", str(folder), *args], text=True).strip()

    git(repo, "init", "-q", "-b", "main")
    (repo / ".gitignore").write_text("draft.local\n")
    git(repo, "add", ".")
    git(repo, "-c", "user.email=test@localhost", "-c", "user.name=test", "commit", "-qm", "base")
    sha = git(repo, "rev-parse", "HEAD")
    git(repo, "worktree", "add", "-qb", "halo/empty", str(ws), sha)
    (ws / ".halo").mkdir()
    (ws / ".halo" / "receipt").write_text("record")
    team = {"workspace": str(ws), "state": "completed", "conclusion": {"status": "ready", "generated_at": 3},
            "project": {"path": str(repo), "base_sha": sha, "branch": "halo/empty"}}
    snapshot = {**team, "project": team["project"].copy()}
    monkeypatch.setattr(common, "update_team", lambda _, fn: fn(team))
    monkeypatch.setattr(common, "read_team", lambda _: team)
    if change == "switched":
        git(ws, "switch", "-qc", "unrelated")
    elif change == "ignored":
        (ws / "draft.local").write_text("don't remove")
    elif change == "new-deploy":
        team["project"]["deploy"] = {"status": "running"}
    elif change == "edited-at-remove":
        run_git = projects.git

        def edit(folder, *args, **kwargs):
            if "worktree" in args and "remove" in args:
                (ws / "draft").write_text("late")
            return run_git(folder, *args, **kwargs)

        monkeypatch.setattr(projects, "git", edit)
    cleaned = change == "none"
    assert projects.clean_if_empty("board", snapshot) is cleaned
    assert (ws / ".halo" / "receipt").read_text() == "record"
    assert bool(git(repo, "branch", "--list", "halo/empty")) != cleaned
    assert (ws / ".git").exists() != cleaned
    assert bool(team["project"].get("auto_cleaned")) == cleaned


@pytest.mark.parametrize("fault", ["ref-lock", "list", "advanced", "occupied", "legacy", "complete"])
def test_empty_cleanup_split_then_apply_followup(tmp_path, monkeypatch, fault):
    """Real Git/board.json: apply either adds the task on the right tree or leaves the board untouched."""
    from contextlib import nullcontext
    from types import SimpleNamespace

    from halowebui_teams import common, lead, projects, teams

    repo, ws, other = tmp_path / "repo", tmp_path / "team", tmp_path / "other"
    repo.mkdir()

    def git(folder, *args):
        return subprocess.check_output(["git", "-C", str(folder), *args], text=True).strip()

    git(repo, "init", "-q", "-b", "main")
    git(repo, "config", "user.email", "test@localhost")
    git(repo, "config", "user.name", "test")
    (repo / "app").write_text("original")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "base")
    sha = git(repo, "rev-parse", "HEAD")
    team_id, branch = "12345678abcd", "halo/empty"
    slug = common.board_slug(team_id)
    git(repo, "worktree", "add", "-qb", branch, str(ws), sha)
    (ws / ".halo").mkdir()
    receipt = ws / ".halo" / "conclusion.md"
    receipt.write_text("important receipt")
    board = {"team_id": team_id, "owner": "owner", "workspace": str(ws), "state": "completed",
             "conclusion": {"status": "ready", "generated_at": 3}, "members": [{"name": "dev"}],
             "change": {"id": "change", "status": "ready", "proposal": {"add_tasks": [{"key": "N1", "member": "dev"}]}},
             "project": {"path": str(repo), "base_sha": sha, "base_branch": "main", "branch": branch}}
    monkeypatch.setattr(common, "kb", lambda: SimpleNamespace(board_metadata_path=lambda _: tmp_path / "board.json"))
    common.update_team(slug, lambda rec: rec.update(board))
    ref_lock = repo / ".git" / "refs" / "heads" / (branch + ".lock")
    if fault == "list":
        orig = projects.git

        def no_list(folder, *args, **kw):
            if args[:2] == ("worktree", "list"):
                # The durable removal receipt must precede even this first ref-cleanup operation.
                assert common.read_team(slug)["project"]["auto_cleaned"]
                return subprocess.CompletedProcess(args, 1, "", "unavailable")
            return orig(folder, *args, **kw)
        monkeypatch.setattr(projects, "git", no_list)
    elif fault != "complete":
        ref_lock.touch()  # real update-ref -d <ref> <old> fails after a successful worktree remove
    assert projects.clean_if_empty(slug, common.read_team(slug)) is (fault == "complete")
    rec = common.read_team(slug)
    assert not (ws / ".git").exists() and receipt.read_text() == "important receipt"
    if fault == "complete":
        assert not git(repo, "branch", "--list", branch)
        git(repo, "commit", "--allow-empty", "-qm", "main moved")
        sha = git(repo, "rev-parse", "HEAD")  # normal full cleanup revives from current main
    else:
        assert git(repo, "rev-parse", branch) == sha
    assert rec["project"]["auto_cleaned"] and rec["project"]["discarded_at"]
    assert not projects.clean_if_empty(slug, rec)  # a bridge restart does not delete the remaining ref
    if ref_lock.exists():
        ref_lock.unlink()
    if fault == "legacy":  # older binaries saved only clean_checked, not proof of removal
        common.update_team(slug, lambda row: row.update(project={**board["project"], "clean_checked": 3}))
    if fault in ("advanced", "occupied"):
        git(repo, "worktree", "add", "-q", str(other), branch)
        if fault == "advanced":
            git(other, "commit", "--allow-empty", "-qm", "unshipped")
            git(repo, "worktree", "remove", str(other))  # unoccupied but has new work: do not reset it
    branch_sha = git(repo, "rev-parse", branch) if fault != "complete" else None
    # Stub only Kanban/external dispatch; exercise the user's actual apply handler, project
    # recovery, reopening and durable team state with a fresh read of board.json.
    monkeypatch.setattr(teams, "snapshot", lambda team_id: {"tasks": []})
    monkeypatch.setattr(lead, "board_conn", lambda _: nullcontext(None))
    monkeypatch.setattr(lead, "set_board_archived", Mock())
    monkeypatch.setattr(lead, "append_event", Mock())
    monkeypatch.setattr(lead, "_close_cards", Mock())
    monkeypatch.setattr(teams, "nudge_dispatch", Mock())

    def add_task(conn, slug, team, task, member, **kwargs):
        assert (ws / "app").read_text() == "original" and git(ws, "branch", "--show-current") == branch
        return "task-id", {"key": task["key"], "member": member["name"]}

    monkeypatch.setattr(teams, "add_board_task", add_task)
    if fault in ("advanced", "occupied", "legacy"):
        with pytest.raises(teams.TeamError) as exc:
            lead.apply_change(team_id, "change", owner="owner")
        assert exc.value.status == 409
        after = common.read_team(slug)
        assert after["state"] == "completed" and after["change"]["status"] == "ready" and not after.get("tasks")
        assert not (ws / ".git").exists() and git(repo, "rev-parse", branch) == branch_sha
        if fault == "occupied":
            assert git(other, "branch", "--show-current") == branch
        teams.nudge_dispatch.assert_not_called()
    else:
        assert lead.apply_change(team_id, "change", owner="owner")["reopened"]
        after = common.read_team(slug)
        assert after["state"] == "running" and after["tasks"]["task-id"]["key"] == "N1"
        assert not after["project"].get("auto_cleaned") and not after["project"].get("cleanup_ref_head")
        assert git(ws, "rev-parse", "HEAD") == sha and git(repo, "branch", "--show-current") == "main"
        teams.nudge_dispatch.assert_called_once_with(slug)
    assert receipt.read_text() == "important receipt"
