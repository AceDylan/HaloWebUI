"""分项目回滚: take a release of a project team back out, on the user's explicit press.

What a team released is the range its merges added to the base branch (``project.releases``: the tip
before each merge, and after it). A rollback makes one commit on top of the base branch *as it is now*
that takes exactly those changes out — never a reset, never a force push, so what other teams released
since stays — pushes it, and delivers it with the project's own CI, deploy and verify steps. Changes made
since on the same lines stop it (nothing is pushed): a person has to sort that out.

State: ``project.rollback`` = ``{status, steps, step, sha, undone, error, …}``, next to the release's own
record (``project.deploy``), which stays as it was. One cut off half-way (the gateway restarted) goes on from
where it stopped when it is asked for again.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Optional

from . import deploy, gateway_release, projects, release_repair
from .common import logger, now, read_team, redact, update_team

STEPS = {"revert": "撤回这次的改动", "push": "推送 origin", "ci": "等待 CI 构建", "deploy": "拉取并部署", "verify": "核实线上"}


def outstanding(team: Optional[dict]) -> list[dict]:
    """The merges of this team that are still on the base branch, oldest first."""
    project = (team or {}).get("project") or {}
    return [r for r in project.get("releases") or [] if isinstance(r, dict) and r.get("from") and r.get("to") and not r.get("undone_at")]


def public_state(team: dict) -> Optional[dict]:
    entry = (team.get("project") or {}).get("rollback")
    if not isinstance(entry, dict) or not entry.get("status"):
        return None
    keep = ("status", "step", "steps", "started_at", "finished_at", "sha", "error", "note", "ci_url")
    return {k: entry[k] for k in keep if entry.get(k) not in (None, "")}


def _unfinished(entry: dict) -> bool:
    """The revert is made, but it did not get all the way (CI, deploy or check failed, or a restart)."""
    return entry.get("status") in ("interrupted", "failed") and bool(entry.get("sha"))


def can(team: Optional[dict]) -> bool:
    """Whether there is something to take back out, or a rollback to finish."""
    project = (team or {}).get("project") or {}
    entry = project.get("rollback") or {}
    return ((bool(outstanding(team)) or _unfinished(entry)) and entry.get("status") != "running"
            and (project.get("deploy") or {}).get("status") != "running")


def _steps(profile: dict) -> list[dict]:
    keys = ["revert", "push"]
    if profile["wait_ci"] or profile["gh_workflow"]:
        keys.append("ci")
    if profile["command"]:
        keys.append("deploy")
    if profile.get("verify_command"):
        keys.append("verify")
    return [{"key": key, "label": STEPS[key], "status": "pending"} for key in keys]


def start(slug: str, *, by: str = "user") -> dict:
    team = read_team(slug)
    if not team:
        raise projects.ProjectError(404, "team not found")
    project = team.get("project") or {}
    if not project.get("path") or not project.get("base_branch"):
        raise projects.ProjectError(404, "这个团队不是在项目里做的")
    profile = deploy.profile_for(project["path"])
    if profile.get("blocked"):
        raise projects.ProjectError(409, profile["blocked"])
    with deploy._lock:
        team = read_team(slug) or team
        current = (team.get("project") or {}).get("rollback") or {}
        if slug in deploy._inflight:
            if current.get("status") == "running":
                return dict(current)
            raise projects.ProjectError(409, "这个项目正在发布，等它结束再回滚")
        resume = _unfinished(current) or (current.get("status") == "running" and bool(current.get("sha")))
        if not resume and not outstanding(team):
            raise projects.ProjectError(409, "这个团队没有可以回滚的发布")
        deploy._inflight.add(slug)
    entry = ({**current, "status": "running", "error": "", "finished_at": None} if resume else
             {"status": "running", "by": redact(by, 40), "step": "revert", "steps": _steps(profile), "started_at": now(),
              "finished_at": None, "sha": "", "error": "", "note": "", "log": ""})
    try:
        update_team(slug, lambda rec: rec.setdefault("project", {}).update(rollback=entry))
        release_repair._drop(slug, "这次发布已回滚，不再自动重试或修复")
        deploy._append_team_event(slug, "rollback_started", by=by)
        threading.Thread(target=_run, args=(slug, profile, by), name=f"halo-rollback-{slug[-8:]}", daemon=True).start()
    except Exception:
        with deploy._lock:
            deploy._inflight.discard(slug)
        raise
    return entry


def _run(slug: str, profile: dict, by: str) -> None:
    deploy._record.key = "rollback"  # the shared steps (CI, deploy, verify) report into this record
    try:
        team = read_team(slug) or {}
        project = team.get("project") or {}
        repo, base = project["path"], project["base_branch"]
        entry = project.get("rollback") or {}
        sha = str(entry.get("sha") or "")
        deploy._set_step(slug, "revert", "running")
        if not sha:
            sha, touched, undone = revert(team)
            deploy._update_deploy(slug, lambda d: d.update(sha=sha, undone=undone, restart_path_matches=deploy._restart_matches(profile, touched)))
        deploy._set_step(slug, "revert", "done", f"回滚提交 {sha[:8]}")
        deploy._set_step(slug, "push", "running", f"推送 {base} 到 origin")
        if not _pushed(project, sha):
            _move_base(repo, base, sha)
            # bringing back old code may bring back its old lint problems: a rollback is never held for that
            projects.push_ref(repo, f"{sha}:refs/heads/{base}", hooks=False)
        deploy._set_step(slug, "push", "done", f"已推送 {base}")
        # The base branch no longer has these changes: said before the slow part, so that a failed
        # build or deploy is never read as "still released".
        done = set((read_team(slug) or {}).get("project", {}).get("rollback", {}).get("undone") or [])
        update_team(slug, lambda rec: [r.update(undone_at=now(), undone_by=sha) for r in rec["project"].get("releases") or [] if r.get("to") in done])
        _deliver(slug, profile, repo, sha, base, str(project.get("branch") or ""), resume=bool(entry.get("sha")))
        deploy._update_deploy(slug, lambda d: d.update(status="succeeded", step="done", finished_at=now(), error=""))
        deploy._append_team_event(slug, "rollback_succeeded", sha=sha[:10], by=by)
        logger.info("halowebui-teams: %s rolled back with %s", slug, sha[:10])
    except projects.ProjectError as exc:
        _fail(slug, exc.message, by)
    except Exception as exc:  # noqa: BLE001
        logger.warning("halowebui-teams: rollback of %s failed", slug, exc_info=True)
        _fail(slug, f"回滚异常：{type(exc).__name__}: {redact(exc, 200)}", by)
    finally:
        deploy._record.key = "deploy"
        with deploy._lock:
            deploy._inflight.discard(slug)


def _fail(slug: str, message: str, by: str) -> None:
    def apply(d: dict) -> None:
        for step in d.get("steps") or []:
            if step.get("status") == "running":
                step.update(status="failed", at=now(), detail=redact(message, 240))
        d.update(status="failed", finished_at=now(), error=redact(message, 600))

    deploy._update_deploy(slug, apply)
    deploy._append_team_event(slug, "rollback_failed", error=redact(message, 200), by=by)


def _pushed(project: dict, sha: str) -> bool:
    try:
        return deploy._remote_contains(project, sha)
    except projects.ProjectError:
        return False


def revert(team: dict) -> tuple[str, list[str], list[str]]:
    """The rollback commit on top of the base branch's tip, made in a throw-away worktree:
    ``(sha, files it changes, the releases it undoes)``. The base branch itself is not moved here."""
    project = team["project"]
    repo, base = project["path"], project["base_branch"]
    ranges = outstanding(team)
    tip = projects.git(repo, "rev-parse", f"refs/heads/{base}", timeout=10, check=True).stdout.strip()
    where = tempfile.mkdtemp(prefix="halo-rollback-")
    tree = os.path.join(where, "tree")
    try:
        projects.git(repo, "worktree", "add", "--detach", "-q", tree, tip, check=True)
        for item in reversed(ranges):  # newest first: each one was made on top of the one before it
            patch = os.path.join(where, "undo.patch")
            made = subprocess.run(["git", "-C", repo, "diff", "--binary", "--full-index", "--no-renames", item["to"], item["from"]],
                                  capture_output=True, timeout=projects.GIT_TIMEOUT)
            if made.returncode != 0:
                raise projects.ProjectError(409, "读不到这次发布的提交，不能自动回滚")
            if not made.stdout.strip():
                continue
            Path(patch).write_bytes(made.stdout)
            applied = projects.git(tree, "apply", "--index", "--3way", patch)
            if applied.returncode != 0:
                stuck = projects.git(tree, "diff", "--name-only", "--diff-filter=U").stdout.split("\n")
                names = [n for n in stuck if n] or re.findall(r"patch failed: ([^:\n]+)", applied.stderr)
                raise projects.ProjectError(409, "这次发布之后又有别的改动动过同样的地方，不能自动回滚"
                                            + (f"（{'、'.join(dict.fromkeys(names[:6]))}）" if names else "") + "；没有推送任何东西")
        if projects.git(tree, "diff", "--cached", "--quiet").returncode == 0:
            raise projects.ProjectError(409, "这次发布的改动已经不在主分支上了，不用回滚")
        message = (f"回滚：{team.get('title') or project.get('branch') or ''}\n\n撤回 "
                   + "、".join(f"{r['from'][:8]}..{r['to'][:8]}" for r in ranges))
        projects.git(tree, "-c", f"user.name={projects.AUTHOR[0]}", "-c", f"user.email={projects.AUTHOR[1]}", "commit", "-q",
                     "--no-verify", "-m", message, check=True)
        sha = projects.git(tree, "rev-parse", "HEAD").stdout.strip()
        touched = projects.git(tree, "diff", "--name-only", tip, sha).stdout.splitlines()
        # kept until the base branch has it: a worktree's detached commit is nobody's otherwise
        projects.git(repo, "update-ref", f"refs/halo/rollback/{sha[:12]}", sha, check=True)
        return sha, touched, [r["to"] for r in ranges]
    finally:
        projects.git(repo, "worktree", "remove", "--force", tree)
        shutil.rmtree(where, ignore_errors=True)
        projects.git(repo, "worktree", "prune")


def _move_base(repo: str, base: str, sha: str) -> None:
    """Fast-forward the local base branch to the rollback, in the user's checkout when it is on it."""
    if projects.git(repo, "merge-base", "--is-ancestor", sha, f"refs/heads/{base}").returncode == 0:
        return
    if projects.git(repo, "merge-base", "--is-ancestor", f"refs/heads/{base}", sha).returncode != 0:
        raise projects.ProjectError(409, f"{base} 刚有了新提交，回滚没有推送；请再试一次")
    if projects.git(repo, "rev-parse", "--abbrev-ref", "HEAD", timeout=10).stdout.strip() == base:
        if projects.git(repo, "status", "--porcelain", "--untracked-files=no", timeout=20).stdout.strip():
            raise projects.ProjectError(409, f"{repo} 里有未提交的改动，先提交或暂存再回滚")
        projects.git(repo, "merge", "--ff-only", sha, check=True)
        return
    if f"branch refs/heads/{base}\n" in projects.git(repo, "worktree", "list", "--porcelain", timeout=10).stdout + "\n":
        raise projects.ProjectError(409, f"{base} 正在别的工作区里检出，不能自动回滚")
    old = projects.git(repo, "rev-parse", f"refs/heads/{base}", check=True).stdout.strip()
    projects.git(repo, "update-ref", f"refs/heads/{base}", sha, old, check=True)


def _deliver(slug: str, profile: dict, repo: str, sha: str, base: str, branch: str, *, resume: bool) -> None:
    """CI → deploy → verify of the rollback commit: the project's own recipe, as in a release."""
    run_id = None
    if profile["wait_ci"] or profile["gh_workflow"]:
        deploy._set_step(slug, "ci", "running", "等待 GitHub Actions 完成")
        url, run_id = deploy._wait_for_ci(slug, repo, sha, base, profile, resume=resume)
        deploy._set_step(slug, "ci", "done", "CI 通过")
        if url:
            deploy._update_deploy(slug, lambda d: d.update(ci_url=url))
    managed, contained = deploy._host_deploy(profile), False
    if profile["command"]:
        deploy._set_step(slug, "deploy", "running", "正在部署回滚后的版本")
        if managed:
            contained = deploy._host_release(slug, repo, sha, base, branch, verify=False, timeout=int(profile["timeout"]), ci_run_id=run_id)
        else:
            deploy._run_deploy_command(slug, repo, sha, base, branch, profile, ci_run_id=run_id)
        deploy._set_step(slug, "deploy", "done", "已由更新版本包含，未切换" if contained else "部署完成")
    if profile.get("verify_command"):
        deploy._set_step(slug, "verify", "running", "正在核实线上状态")
        if managed:
            contained = deploy._host_release(slug, repo, sha, base, branch, verify=True, timeout=deploy.DEFAULT_VERIFY_TIMEOUT,
                                             ci_run_id=run_id) or contained
        deploy._run_verify_command(slug, repo, sha, base, branch, profile)
        deploy._set_step(slug, "verify", "done", "线上核实通过")
    note = _reload_plugin(slug, profile, repo, sha, managed=managed, contained=contained)
    if note:
        deploy._update_deploy(slug, lambda d: d.update(note=note))


def _reload_plugin(slug: str, profile: dict, repo: str, sha: str, *, managed: bool, contained: bool) -> str:
    """The gateway loads the plugin from this repository: one that changed it has to be reloaded."""
    matches = (((read_team(slug) or {}).get("project") or {}).get("rollback") or {}).get("restart_path_matches") or []
    if not matches or contained:
        return ""
    if not managed:
        return "协作台插件也回滚了，稍后平滑重启 Hermes 网关" if deploy._schedule_gateway_restart() else "协作台插件也回滚了，请手动重载 Hermes 网关"
    plugin = [p for p in matches if p.rstrip("/") == gateway_release.PLUGIN]
    state = gateway_release.reconcile(repo, sha, deploy.HALOWEBUI_DEPLOY_SCRIPT, track_plugin=bool(plugin),
                                      extra_change=any(p not in plugin for p in matches), dispatch=True)
    return deploy._GATEWAY_NOTES.get(state, "")


def tick_board(slug: str, team: dict) -> None:
    """A rollback whose process is gone says so, and can be asked for again (it goes on where it was)."""
    entry: Any = (team.get("project") or {}).get("rollback")
    if not isinstance(entry, dict) or entry.get("status") != "running":
        return
    with deploy._lock:
        if slug in deploy._inflight:
            return

        def mark(rec: dict) -> None:
            mine = rec["project"].get("rollback") or {}
            if mine.get("status") == "running":
                mine.update(status="interrupted", error="回滚执行进程已中断，再点一次回滚会从停下的地方继续")

        update_team(slug, mark)
