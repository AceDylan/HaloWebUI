"""The release's own runners out of quota: the release stops where it is, asks, and goes on at the round
(or the fix) that was stopped — with the runner the user picked."""

import json
import os
import subprocess
import time

import pytest

from test_deploy import _completed, _git, repo  # noqa: F401 — the fixture


def _paused(pkg, slug, timeout=10.0):
    deadline = time.time() + timeout
    from halowebui_teams import deploy

    while time.time() < deadline:
        team = pkg.common.read_team(slug)
        dep = team["project"].get("deploy") or {}
        if slug not in deploy._inflight and dep.get("status") not in (None, "running"):
            return team, dep
        time.sleep(0.02)
    raise AssertionError("the release did not stop in time")


@pytest.fixture
def limited(monkeypatch):
    """A runner whose next run ends for quota (its script's meta.json says so)."""
    from halowebui_teams import deploy, quota_holds, reclaude

    monkeypatch.setattr(quota_holds, "_asked", {})
    spent = {}

    def run(argv, **_kw):
        name = os.path.basename(argv[0]).removesuffix("-run.sh")
        run_id = argv[argv.index("--run-id") + 1]
        runs.append((name, _kw["env"].get("CODEX_AUTO_CONTINUE"), _kw["env"].get("RECLAUDE_QUOTA_WAIT_MAX")))
        root = reclaude.RUNNERS[name].runs_root / run_id
        root.mkdir(parents=True, exist_ok=True)
        if spent.get(name):
            at = time.strftime("%Y-%m-%d %H:%M +0800", time.gmtime(time.time() + 8 * 3600 + 7200))
            (root / "meta.json").write_text(json.dumps({"status": "error", "failure_kind": "quota_window", "auto_resume_at": at}))
            return subprocess.CompletedProcess(argv, 1, "", "limit")
        (root / "meta.json").write_text('{"status": "success"}')
        verdict = answers.pop(0) if answers else "PASS"
        (root / "result.json").write_text(json.dumps({"review_verdict": verdict, "result": f"VERDICT: {verdict}"}))
        return subprocess.CompletedProcess(argv, 0, "", "")

    runs, answers, real = [], [], subprocess.run
    monkeypatch.setattr(deploy.subprocess, "run",
                        lambda argv, **kw: run(argv, **kw) if str(argv[0]).endswith("-run.sh") else real(argv, **kw))
    return type("L", (), dict(spent=spent, runs=runs, answers=answers))


@pytest.fixture
def release(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch, real_review, real_fix, limited):  # noqa: F811
    from halowebui_teams import deploy

    slug, ws = _completed(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch, codex_review=True)
    monkeypatch.setattr(deploy, "_run_codex_once", real_review)
    monkeypatch.setattr(deploy, "_run_claude_fix", real_fix)
    limited.slug, limited.ws, limited.team_id, limited.repo = slug, ws, team_id, repo
    return limited


def _hold(pkg, slug):
    from halowebui_teams import quota_holds

    return quota_holds.held(pkg.common.read_team(slug), "release")


def _decide(pkg, r, action, **kw):
    from halowebui_teams import quota_holds

    return quota_holds.decide(r.team_id, action, [{"task_id": "release", "hold_id": _hold(pkg, r.slug)["id"]}], owner="u1", **kw)


def test_a_review_out_of_quota_pauses_the_release_and_goes_on_later(pkg, release, monkeypatch):
    from halowebui_teams import deploy, progress, quota_holds

    r = release
    r.spent["codex"] = True
    deploy.start(r.slug, by="auto")
    team, dep = _paused(pkg, r.slug)
    hold = _hold(pkg, r.slug)
    assert dep["status"] == "interrupted" and dep["quota_hold"] == hold["id"] and "额度" in dep["error"]
    assert hold["step"] == "reviewer" and hold["runner"] == "codex" and hold["state"] == "ask"
    assert r.runs == [("codex", "0", None)]
    assert not _git(r.repo, "log", "--oneline", "main").count("\n")  # nothing was merged
    snap = pkg.teams.snapshot(r.team_id)["team"]
    assert snap["quota_holds"][0]["reason"].startswith("codex ")
    stage = progress.stage(r.slug, team, [], "completed")
    assert stage["label"] == "发布等你决定" and "codex" in stage["now"]
    for _ in range(3):  # neither the auto-deploy nor the release repair touches it
        assert not deploy.tick_board(r.slug, pkg.common.read_team(r.slug))
        quota_holds.tick(r.slug, pkg.common.read_team(r.slug))
    assert len(r.runs) == 1
    _decide(pkg, r, "wait")
    r.spent.clear()
    monkeypatch.setattr(quota_holds, "now", lambda: int(time.time()) + 7300)
    quota_holds.tick(r.slug, pkg.common.read_team(r.slug))
    team, dep = _paused(pkg, r.slug)
    assert dep["status"] == "succeeded" and not _hold(pkg, r.slug)
    assert _git(r.repo, "show", "main:app.py") == "print('v2')"


def test_a_fix_out_of_quota_goes_on_with_the_fix_not_the_first_round(pkg, release):
    from halowebui_teams import deploy

    r = release
    r.answers += ["FAIL"]
    r.spent["officlaude"] = True
    deploy.start(r.slug, by="user")
    _paused(pkg, r.slug)
    hold = _hold(pkg, r.slug)
    assert hold["step"] == "fixer" and hold["runner"] == "officlaude" and hold["progress"]["done"] == ["第 1 轮审查"]
    out = _decide(pkg, r, "switch", runner="reclaude")
    assert out["results"][0]["ok"], out
    _team, dep = _paused(pkg, r.slug)
    assert dep["status"] == "succeeded", dep.get("error")
    assert [name for name, *_ in r.runs] == ["codex", "officlaude", "reclaude", "codex"]  # one more review after the fix


def test_no_quota_before_the_review_pauses_instead_of_a_backup(pkg, release, availability):
    from halowebui_teams import deploy

    availability.quota["codex"] = "Codex 每周额度已用完"
    r = release
    deploy.start(r.slug, by="auto")
    _paused(pkg, r.slug)
    assert _hold(pkg, r.slug)["runner"] == "codex" and not r.runs
    with pytest.raises(pkg.teams.TeamError):
        _decide(pkg, r, "switch", runner="hermes")  # cannot review
    availability.quota.clear()
    _decide(pkg, r, "retry")
    _team, dep = _paused(pkg, r.slug)
    assert dep["status"] == "succeeded"


def test_ending_the_release_keeps_the_branch(pkg, release):
    from halowebui_teams import deploy

    r = release
    r.spent["codex"] = True
    deploy.start(r.slug, by="auto")
    _paused(pkg, r.slug)
    _decide(pkg, r, "terminate")
    _team, dep = _paused(pkg, r.slug)
    assert dep["status"] == "failed" and dep["ended_by_user"] and "保留" in dep["note"]
    assert _git(r.repo, "branch", "--list", f"halo/{r.slug}") and not _hold(pkg, r.slug)
    r.spent.clear()
    assert not deploy.tick_board(r.slug, pkg.common.read_team(r.slug)) and len(r.runs) == 1  # not started again by itself
    deploy.start(r.slug, by="user")  # but by hand
    _team, dep = _paused(pkg, r.slug)
    assert dep["status"] == "succeeded"


def test_a_new_round_takes_the_question_away(pkg, release):
    from halowebui_teams import deploy, quota_holds

    r = release
    r.spent["codex"] = True
    deploy.start(r.slug, by="auto")
    _paused(pkg, r.slug)
    pkg.common.update_team(r.slug, lambda rec: rec.update(round=1, state="running"))
    deploy.tick_board(r.slug, pkg.common.read_team(r.slug))
    quota_holds.tick(r.slug, pkg.common.read_team(r.slug))
    assert _hold(pkg, r.slug) is None and pkg.common.read_team(r.slug)["project"]["deploy"]["status"] == "failed"
