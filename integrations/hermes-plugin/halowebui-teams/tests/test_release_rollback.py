"""Taking a release back out (release_rollback.py): one commit on top of the base branch that undoes exactly
what the team merged, pushed (never forced) and delivered with the project's own steps."""

import json
import time

import pytest
from test_deploy import _create, _finish, _git, _wait_done, repo  # noqa: F401


def refused(match):
    import halowebui_teams.projects as projects  # (the package is loaded anew for every test)

    return pytest.raises(projects.ProjectError, match=match)


def _wait(pkg, slug, timeout=10.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        entry = (pkg.common.read_team(slug).get("project") or {}).get("rollback") or {}
        if entry.get("status") in ("succeeded", "failed"):
            _idle(slug, deadline)
            return entry
        time.sleep(0.05)
    raise AssertionError("rollback did not finish in time")


def _idle(slug, deadline):
    """The last word is written a moment before the pipeline's thread lets go of the team."""
    import halowebui_teams.deploy as deploy

    while slug in deploy._inflight:
        assert time.time() < deadline, "the pipeline did not let go"
        time.sleep(0.01)


@pytest.fixture
def shipped(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch):  # noqa: F811
    """A team whose change to app.py is live; the deploy command writes down which commit it put live."""
    import halowebui_teams.deploy as deploy

    live = tmp_path / "live.txt"
    cfg = tmp_path / "deploy.json"
    cfg.write_text(json.dumps({"projects": {"myapp": {"command": f"echo {{sha}} >> {live}", "verify_command": f"test -s {live}",
                                                      "codex_review": False, "cleanup": True}}}))
    monkeypatch.setenv("HALO_TEAMS_DEPLOY_CONFIG", str(cfg))
    monkeypatch.setattr(deploy, "CI_POLL_INTERVAL", 0.01)
    _git(repo, "push", "-q", "origin", "main")
    out = _create(pkg, team_id, plan_dict, repo)
    slug, tasks = out["board"], list(pkg.common.read_team(out["board"])["tasks"])
    where = pkg.common.read_team(slug)["workspace"]

    def change():
        with open(f"{where}/app.py", "w") as f:
            f.write("print('v2')\n")
        with open(f"{where}/new.py", "w") as f:
            f.write("x = 1\n")

    _finish(pkg, slug, tasks[0], change)
    for task in tasks[1:]:
        _finish(pkg, slug, task)
    deploy.start(slug)
    _team, dep = _wait_done(pkg, slug)
    assert dep["status"] == "succeeded", dep
    _idle(slug, time.time() + 10)
    return slug, live


def test_undoes_the_release_on_top_of_what_came_after_it(pkg, shipped, repo):  # noqa: F811
    import halowebui_teams.release_rollback as rb

    slug, live = shipped
    team = pkg.common.read_team(slug)
    assert (repo / "app.py").read_text() == "print('v2')\n" and len(rb.outstanding(team)) == 1 and rb.can(team)
    # somebody else's release since: it stays
    (repo / "other.py").write_text("y = 2\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "other work")
    _git(repo, "push", "-q", "origin", "main")
    before = _git(repo, "rev-parse", "main")

    assert rb.start(slug)["status"] == "running"
    entry = _wait(pkg, slug)
    assert entry["status"] == "succeeded", entry
    assert [(s["key"], s["status"]) for s in entry["steps"]] == [("revert", "done"), ("push", "done"), ("deploy", "done"), ("verify", "done")]
    assert (repo / "app.py").read_text() == "print('v1')\n" and not (repo / "new.py").exists()
    assert (repo / "other.py").read_text() == "y = 2\n"
    # a new commit on top, in both places, and it is what went live
    assert _git(repo, "rev-parse", "main~1") == before
    assert _git(repo, "ls-remote", "origin", "refs/heads/main").split()[0] == _git(repo, "rev-parse", "main") == entry["sha"]
    assert live.read_text().split()[-1] == entry["sha"]
    # the release's own record stands, and there is nothing left to undo
    team = pkg.common.read_team(slug)
    assert team["project"]["deploy"]["status"] == "succeeded" and not rb.can(team)
    with refused("没有可以回滚的发布"):
        rb.start(slug)
    assert "worktree " + str(repo) in _git(repo, "worktree", "list", "--porcelain")
    assert "halo-rollback" not in _git(repo, "worktree", "list")


def test_a_later_change_on_the_same_lines_stops_it_before_anything_is_pushed(pkg, shipped, repo):  # noqa: F811
    import halowebui_teams.release_rollback as rb

    slug, live = shipped
    (repo / "app.py").write_text("print('v3')\n")
    _git(repo, "commit", "-qam", "v3 by hand")
    _git(repo, "push", "-q", "origin", "main")
    before, lines = _git(repo, "rev-parse", "main"), live.read_text()
    rb.start(slug)
    entry = _wait(pkg, slug)
    assert entry["status"] == "failed" and "app.py" in entry["error"] and "没有推送任何东西" in entry["error"]
    assert _git(repo, "rev-parse", "main") == before and live.read_text() == lines
    assert rb.can(pkg.common.read_team(slug))


def test_a_failed_deploy_goes_on_from_there_without_a_second_revert(pkg, shipped, repo, tmp_path, monkeypatch):  # noqa: F811
    import halowebui_teams.release_rollback as rb

    slug, live = shipped
    cfg = tmp_path / "deploy.json"
    good = cfg.read_text()
    cfg.write_text(json.dumps({"projects": {"myapp": {"command": "echo no disk >&2; exit 3", "codex_review": False}}}))
    rb.start(slug)
    entry = _wait(pkg, slug)
    assert entry["status"] == "failed" and "exit 3" in entry["error"]
    sha, commits = _git(repo, "rev-parse", "main"), _git(repo, "rev-list", "--count", "main")
    # the base branch has it already: that is said even though the deploy failed
    assert not rb.outstanding(pkg.common.read_team(slug))
    assert rb.can(pkg.common.read_team(slug))  # and it can be finished
    cfg.write_text(good)
    rb.start(slug)
    entry = _wait(pkg, slug)
    assert entry["status"] == "succeeded" and entry["sha"] == sha
    assert _git(repo, "rev-list", "--count", "main") == commits and live.read_text().split()[-1] == sha
    assert not rb.can(pkg.common.read_team(slug))


def test_cut_off_half_way_says_so_and_a_release_does_not_start_over_it(pkg, shipped):
    import halowebui_teams.deploy as deploy
    import halowebui_teams.release_rollback as rb

    slug, _live = shipped
    pkg.common.update_team(slug, lambda rec: rec["project"].update(rollback={"status": "running", "steps": [], "sha": ""}))
    deploy._inflight.add(slug)
    try:
        rb.tick_board(slug, pkg.common.read_team(slug))
        assert pkg.common.read_team(slug)["project"]["rollback"]["status"] == "running"  # its thread is alive
        with refused("正在回滚"):
            deploy.start(slug)
    finally:
        deploy._inflight.discard(slug)
    rb.tick_board(slug, pkg.common.read_team(slug))
    state = rb.public_state(pkg.common.read_team(slug))
    assert state["status"] == "interrupted" and "从停下的地方继续" in state["error"]


def test_only_a_released_project_team_can_be_rolled_back(pkg, team_id, plan_dict, repo):  # noqa: F811
    import halowebui_teams.release_rollback as rb

    slug = _create(pkg, team_id, plan_dict, repo)["board"]
    assert not rb.can(pkg.common.read_team(slug))
    with refused("没有可以回滚的发布"):
        rb.start(slug)
