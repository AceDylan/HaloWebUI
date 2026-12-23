"""Teams that work on a real project: the team's own branch in a git worktree.

A project is a git repository on this machine (its top level; never the home directory or the
Hermes home). At approval the team gets the branch ``halo/<board>`` from the repository's current
HEAD, checked out as a linked worktree at the team's usual workspace path: members (Hermes and
runners alike) work there and the user's own checkout is never touched. Every finished task is
committed on that branch (``[T2 · member] title``); the 变更 view lists commits and files. Merging
into the base branch, pushing, and throwing the branch away are explicit user actions — nothing
here pushes on its own. The one exception is a team that finished without changing anything: its
empty branch is cleaned up (``clean_if_empty``), and new work for it starts a fresh one (``revive``).

Parallel members of a free team share the worktree (the plan gives them different files), so a commit
holds whatever the worktree had when its task finished: the overall diff is exact, the per-task split
is best effort. /work steps that run side by side get a worktree each (lanes.py).
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path
from typing import Any, Optional

from .common import logger, now

GIT_TIMEOUT = 60
PUSH_TIMEOUT = 300  # HaloWebUI's pre-push hook lints the changed files first
WORKFLOW_SCOPE_REJECTED = "without `workflow` scope"
# For this one push, ask only gh's login (the Hermes github-auth skill's command-scoped reset):
# a stored token without the workflow scope can otherwise shadow it. Global config is never changed.
GH_CREDENTIAL = ("-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential")
DIFF_MAX = 200_000
# Glob form avoids git 2.34 rejecting ``:(exclude).halo`` when ``.halo/`` is also in ``.gitignore``.
EXCLUDE = ":(exclude,glob)**/.halo/**"
# Never committed or shown even in a repository that does not ignore them: what running tests or
# installing packages leaves behind (members run tests in the worktree).
JUNK = (EXCLUDE, ":(exclude,glob)**/__pycache__/**", ":(exclude,glob)**/*.py[co]", ":(exclude,glob)**/.pytest_cache/**",
        ":(exclude,glob)**/node_modules/**", ":(exclude,glob)**/.DS_Store")
# Rebuilt by the next run, so never a reason to keep a released worktree (``clean_shipped``).
LEFTOVERS = ("__pycache__", ".pytest_cache", ".ruff_cache", ".mypy_cache", ".svelte-kit", ".venv", "node_modules",
             "*.tsbuildinfo")  # tsc -b writes one next to every tsconfig
AUTHOR = ("Halo Team", "halo-team@localhost")
_BRANCH_RE = re.compile(r"^[A-Za-z0-9._/-]{1,120}$")
PICKER_MAX = 12  # projects offered by the web page's picker
NAME_MIN = 3  # shorter project names and aliases are never matched in a goal
SCAN_ROOTS_ENV = "HALO_TEAMS_PROJECT_ROOTS"


_URL_CREDENTIALS = re.compile(r"(\w+://)[^/\s@]+@")


class ProjectError(Exception):
    def __init__(self, status: int, message: str):
        # git output can carry a remote URL with credentials in it: never pass those on.
        from .common import redact

        message = redact(_URL_CREDENTIALS.sub(r"\1***@", str(message)), 600)
        super().__init__(message)
        self.status = status
        self.message = message


def git(cwd: str, *args: str, timeout: int = GIT_TIMEOUT, check: bool = False) -> subprocess.CompletedProcess:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    result = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, timeout=timeout, env=env)
    if check and result.returncode != 0:
        raise ProjectError(409, (result.stderr or result.stdout or "git 失败").strip()[-400:])
    return result


def _home() -> str:
    return os.path.realpath(os.path.expanduser("~"))


def _forbidden(path: str) -> bool:
    real = os.path.realpath(path)
    hermes_home = os.path.realpath(os.environ.get("HERMES_HOME") or os.path.join(_home(), ".hermes"))
    return real in ("/", _home()) or real == hermes_home or real.startswith(hermes_home + os.sep)


def toplevel(path: str) -> Optional[str]:
    """The repository top level of *path* when it is one we may work in, else None."""
    if not path or not os.path.isabs(path) or not os.path.isdir(path) or _forbidden(path):
        return None
    try:
        result = git(path, "rev-parse", "--show-toplevel", timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    top = result.stdout.strip()
    if result.returncode != 0 or not top or _forbidden(top):
        return None
    return os.path.realpath(top)


def _recent_run_dirs(limit: int = 60) -> list[str]:
    """Directories recent runner runs worked in (newest first)."""
    roots = [Path(_home()) / ".hermes" / f"{name}-runs" for name in ("reclaude", "cchclaude", "anyclaude", "officlaude", "codex")]
    metas = []
    for root in roots:
        try:
            metas += [p for p in root.glob("*/meta.json")]
        except OSError:
            continue
    metas.sort(key=lambda p: p.stat().st_mtime if p.exists() else 0, reverse=True)
    out = []
    for meta in metas[:limit]:
        try:
            cwd = str(json.loads(meta.read_text(encoding="utf-8")).get("cwd") or "")
        except (OSError, ValueError):
            continue
        if cwd and cwd not in out:
            out.append(cwd)
    return out


def _scan_roots() -> list[str]:
    """Where repositories that live on this machine are looked for: ``~`` and ``~/work``, or the
    ``HALO_TEAMS_PROJECT_ROOTS`` list (``:``/``,``/``;`` separated; set but empty: nowhere)."""
    raw = os.environ.get(SCAN_ROOTS_ENV)
    if raw is None:
        return [_home(), os.path.join(_home(), "work")]
    return [os.path.expanduser(p.strip()) for p in re.split(r"[:;,\n]", raw) if p.strip()]


def _last_active(top: str) -> float:
    """When the repository was last used (its index, HEAD or HEAD log changed); 0 when unknown."""
    times = []
    for name in ("index", "HEAD", os.path.join("logs", "HEAD")):
        try:
            times.append(os.stat(os.path.join(top, ".git", name)).st_mtime)
        except OSError:
            continue
    return max(times, default=0.0)


def _discovered() -> list[str]:
    """Repositories that live here: direct sub-directories of the scan roots that are a repository's
    own top level (``.git`` is a directory; a linked worktree's ``.git`` file does not count),
    most recently used first. Reads directories only, no git process."""
    workspace = os.path.realpath(_workspace_root())
    found: dict[str, float] = {}
    for root in _scan_roots():
        try:
            entries = list(os.scandir(root))
        except OSError:
            continue
        for entry in entries:
            if entry.name.startswith("."):
                continue
            try:
                if not entry.is_dir() or not os.path.isdir(os.path.join(entry.path, ".git")):
                    continue
                real = os.path.realpath(entry.path)
            except OSError:
                continue
            if real in found or _forbidden(real) or real == workspace or real.startswith(workspace + os.sep):
                continue
            found[real] = _last_active(real)
    return sorted(found, key=lambda path: found[path], reverse=True)


def candidates() -> list[dict]:
    """Every project the goal can name: HERMES_DISPATCH_PROJECTS first, then where recent runs worked,
    then the repositories that live here (``_discovered``). A repository from several sources is
    one entry (the names it was given are its aliases)."""
    named: list[tuple[str, str]] = []
    for item in re.split(r"[;,\n]", os.environ.get("HERMES_DISPATCH_PROJECTS", "")):
        name, _, path = item.partition("=")
        if name.strip() and path.strip():
            named.append((name.strip(), os.path.expanduser(path.strip())))
    named += [("", cwd) for cwd in _recent_run_dirs()]
    workspace = os.path.realpath(_workspace_root())
    seen: dict[str, dict] = {}

    def add(top: str, name: str = "") -> None:
        entry = seen.get(top)
        if entry is None:
            seen[top] = {"path": top, "name": os.path.basename(top), "aliases": []}
            entry = seen[top]
        if name and name.lower() != entry["name"].lower() and name not in entry["aliases"]:
            entry["aliases"].append(name)

    for name, path in named:
        top = toplevel(path)
        if top is None or top.startswith(workspace + os.sep):
            continue
        add(top, name)
    for top in _discovered():  # its own top level already (.git is a directory): no git process
        add(top)
    return list(seen.values())


def picker() -> list[dict]:
    """The projects the web page offers to choose from: the first ``PICKER_MAX`` candidates."""
    return candidates()[:PICKER_MAX]


def _names(entry: dict) -> list[str]:
    """The names a goal can pick *entry* by (``suggest`` ignores shorter ones)."""
    return [name for name in [entry["name"], *entry["aliases"]] if len(name) >= NAME_MIN]


def known_labels() -> list[str]:
    """The projects ``suggest`` can recognise, for telling the user: ``AICheckIn（书签 / hub）``."""
    labels = []
    for entry in candidates():
        names = _names(entry)
        if names:
            labels.append(names[0] + (f"（{' / '.join(names[1:])}）" if len(names) > 1 else ""))
    return labels


def _workspace_root() -> str:
    from .teams import WORKSPACE_ROOT

    return str(WORKSPACE_ROOT)


def suggest(goal: str) -> Optional[dict]:
    """The project the goal names first (by folder name or alias), if any."""
    best = None
    for entry in candidates():
        for name in _names(entry):
            match = re.search(rf"(?<![A-Za-z0-9_.-]){re.escape(name)}(?![A-Za-z0-9_-])", goal or "", re.IGNORECASE)
            if match and (best is None or match.start() < best[0]):
                best = (match.start(), entry)
    return best[1] if best else None


def describe(path: str) -> Optional[dict]:
    """{path, name, branch, head, dirty} for the plan; None when not a usable repository."""
    top = toplevel(path)
    if top is None:
        return None
    branch = git(top, "rev-parse", "--abbrev-ref", "HEAD", timeout=10).stdout.strip()
    head = git(top, "rev-parse", "--short", "HEAD", timeout=10).stdout.strip()
    dirty = bool(git(top, "status", "--porcelain", "--untracked-files=no", timeout=20).stdout.strip())
    return {"path": top, "name": os.path.basename(top), "branch": branch, "head": head, "dirty": dirty}


def context_text(path: str, limit: int = 3500) -> str:
    """What the lead should know about the project: top-level entries and the start of its guide."""
    top = toplevel(path)
    if top is None:
        return ""
    try:
        entries = sorted(e.name + ("/" if e.is_dir() else "") for e in os.scandir(top) if not e.name.startswith("."))
    except OSError:
        entries = []
    parts = [f"项目：{os.path.basename(top)}（{top}）", "顶层：" + "  ".join(entries[:60])]
    for name in ("CLAUDE.md", "AGENTS.md", "README.md"):
        guide = Path(top) / name
        if guide.is_file():
            try:
                parts.append(f"{name} 开头：\n" + guide.read_text(encoding="utf-8", errors="replace")[:1800])
            except OSError:
                pass
            break
    return "\n".join(parts)[:limit]


def _common_dir(path: str) -> str:
    return git(path, "rev-parse", "--path-format=absolute", "--git-common-dir", timeout=10).stdout.strip()


def prepare(repo: str, slug: str, workspace: str) -> dict:
    """Create the team's branch and worktree; the project record kept with the team."""
    top = toplevel(repo)
    if top is None:
        raise ProjectError(400, f"{repo} 不是可以协作的 git 仓库")
    base_branch = git(top, "rev-parse", "--abbrev-ref", "HEAD", timeout=10).stdout.strip()
    base_sha = git(top, "rev-parse", "HEAD", timeout=10, check=True).stdout.strip()
    branch = f"halo/{slug}"
    suffix = 2
    while git(top, "rev-parse", "--verify", "--quiet", f"refs/heads/{branch}", timeout=10).returncode == 0:
        branch = f"halo/{slug}-{suffix}"
        suffix += 1
    if os.path.exists(workspace) and os.listdir(workspace):
        # A create that got this far before (idempotent retry): the worktree is already ours.
        mine = git(workspace, "rev-parse", "--abbrev-ref", "HEAD", timeout=10).stdout.strip()
        if mine.startswith(f"halo/{slug}") and _common_dir(workspace) == _common_dir(top):
            base_sha = git(workspace, "merge-base", "HEAD", base_sha, timeout=10).stdout.strip() or base_sha
            return {"path": top, "name": os.path.basename(top), "base_branch": base_branch if base_branch != "HEAD" else "",
                    "base_sha": base_sha, "branch": mine, "created_at": now()}
        raise ProjectError(409, f"工作目录 {workspace} 已存在且不为空")
    Path(workspace).parent.mkdir(parents=True, exist_ok=True)
    git(top, "worktree", "add", "-b", branch, workspace, base_sha, check=True)
    return {"path": top, "name": os.path.basename(top), "base_branch": base_branch if base_branch != "HEAD" else "",
            "base_sha": base_sha, "branch": branch, "created_at": now()}


def commit_all(workspace: str, message: str) -> Optional[str]:
    git(workspace, "add", "-A", "--", ".", *JUNK, check=True)
    if git(workspace, "diff", "--cached", "--quiet").returncode == 0:
        return None
    git(workspace, "-c", f"user.name={AUTHOR[0]}", "-c", f"user.email={AUTHOR[1]}", "commit", "-q", "--no-verify",
        "-m", message, check=True)
    return git(workspace, "rev-parse", "HEAD").stdout.strip()


def commit_finished(slug: str, team: dict, done: list[dict]) -> list[str]:
    """Commit the worktree for every newly finished task (bridge loop). Returns the task ids handled."""
    project = team.get("project") or {}
    workspace = team.get("workspace") or ""
    if not project.get("branch") or project.get("discarded_at") or not os.path.isdir(workspace):
        return []  # a discarded team's workspace is a plain directory now: never run git add there
    handled = []
    last = project.get("last_head") or project.get("base_sha")
    owners: dict[str, list] = {}
    for task in done:
        member = task.get("member") or ""
        message = f"[{task.get('key') or ''} · {member}] {task.get('title') or ''}".strip()
        try:
            sha = commit_all(workspace, message[:200])
        except (ProjectError, OSError, subprocess.SubprocessError) as exc:
            logger.warning("halowebui-teams: commit for %s %s failed: %s", slug, task.get("id"),
                           getattr(exc, "message", type(exc).__name__))
            break
        handled.append(task["id"])
        if sha:
            logger.info("halowebui-teams: %s committed %s for %s", slug, sha[:10], task.get("key"))
        # Commits the member made itself since the last finished task are this task's too.
        head = git(workspace, "rev-parse", "HEAD").stdout.strip()
        if last and head and head != last:
            for made in git(workspace, "rev-list", f"{last}..{head}").stdout.split():
                owners[made] = [task.get("key") or "", member]
        last = head or last
    if handled:
        from .common import update_team

        def apply(rec: dict) -> None:
            entry = rec.setdefault("project", {})
            entry["last_head"] = last
            entry["task_commits"] = {**(entry.get("task_commits") or {}), **owners}

        update_team(slug, apply)
    return handled


def _numstat(cwd: str, *spec: str) -> list[dict]:
    out = []
    result = git(cwd, "diff", "--numstat", "-M", *spec, "--", ".", *JUNK)
    for line in result.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) != 3:
            continue
        added, removed, path = parts
        out.append({"path": path, "added": int(added) if added.isdigit() else None,
                    "removed": int(removed) if removed.isdigit() else None, "binary": not added.isdigit()})
    return out


def changes(team: dict) -> dict:
    """The 变更 view: branch, commits since the base, files (+/-), what is not committed yet,
    and the delivery/deploy status."""
    from . import deploy, release_rollback
    from .workflow import skips_codex_review

    project = team.get("project") or {}
    workspace = team.get("workspace") or ""
    if not project.get("branch"):
        return {"project": None}
    info = {k: project.get(k) for k in ("path", "name", "base_branch", "base_sha", "branch", "merged_at",
                                         "merged_sha", "pushed", "discarded_at", "auto_cleaned", "shipped_cleaned")}
    deploy_state = project.get("deploy") if isinstance(project.get("deploy"), dict) else None
    undo = {"rollback": release_rollback.public_state(team), "can_rollback": release_rollback.can(team)}
    raw_profile = deploy.public_profile(project.get("path"))
    profile = {
        **raw_profile,
        "codex_review": bool(raw_profile["codex_review"]) and not skips_codex_review(team.get("workflow"), team),
    }
    auto_deploy = bool(team.get("auto_deploy"))
    if project.get("discarded_at") or not os.path.isdir(workspace):
        return {"project": info, "commits": [], "files": [], "pending": [], "available": False,
                "merged": bool(project.get("merged_at")), "deploy": deploy_state, **undo,
                "deploy_profile": profile, "auto_deploy": auto_deploy}
    base = project["base_sha"]
    log = git(workspace, "log", "--format=%H%x1f%s%x1f%an%x1f%at", f"{base}..HEAD", "-n", "200").stdout
    commits = []
    owners = project.get("task_commits") or {}
    for line in log.splitlines():
        sha, subject, author, at = (line.split("\x1f") + ["", "", "", ""])[:4]
        key = re.match(r"^\[(\S+) · ([^\]]+)\]", subject)
        task_key, member = (key.group(1), key.group(2)) if key else (owners.get(sha) or [None, None])[:2]
        commits.append({"sha": sha, "subject": subject, "author": author, "at": int(at or 0),
                        "task_key": task_key or None, "member": member or None})
    files = _numstat(workspace, base)  # committed + not yet committed, against the base
    pending = [line[3:] for line in git(workspace, "status", "--porcelain", "--", ".", *JUNK).stdout.splitlines()
               if len(line) > 3]
    repo = project["path"]
    base_branch = project.get("base_branch") or ""
    behind = 0
    if base_branch:
        counted = git(repo, "rev-list", "--count", f"{project['branch']}..{base_branch}", timeout=20)
        behind = int(counted.stdout.strip() or 0) if counted.returncode == 0 else 0
    # What git says, not a flag: a team that got more work after a merge has something to merge again.
    merged = bool(base_branch) and bool(commits) and not pending and git(
        repo, "merge-base", "--is-ancestor", project["branch"], base_branch, timeout=20).returncode == 0
    return {"project": info, "commits": commits, "files": files, "pending": pending[:200], "available": True,
            "added": sum(f["added"] or 0 for f in files), "removed": sum(f["removed"] or 0 for f in files),
            "base_moved": behind, "merged": merged, "deploy": deploy_state, **undo,
            "deploy_profile": profile, "auto_deploy": auto_deploy}


def changed_paths(team: dict) -> Optional[list[str]]:
    """Files the team changed or added against the base (None: not a project team)."""
    project = team.get("project") or {}
    workspace = team.get("workspace") or ""
    if not project.get("base_sha"):
        return None
    if not os.path.isdir(workspace):
        return []
    paths = [f["path"] for f in _numstat(workspace, project["base_sha"])]
    untracked = git(workspace, "ls-files", "--others", "--exclude-standard", "--", ".", *JUNK).stdout.splitlines()
    return list(dict.fromkeys(p.split(" => ")[-1].rstrip("}") for p in paths + untracked if p))


def summary_text(team: dict, limit: int = 4000) -> str:
    """The change set in a few lines, for the lead's conclusion."""
    data = changes(team)
    if not data.get("project") or not data.get("available"):
        return ""
    info = data["project"]
    lines = [f"项目 {info['name']}（{info['path']}），团队分支 {info['branch']}（基于 {info.get('base_branch') or '分离 HEAD'} "
             f"{(info.get('base_sha') or '')[:10]}）：{len(data['files'])} 个文件，+{data['added']} −{data['removed']}。"]
    lines += [f"- 提交 {c['sha'][:8]} {c['subject']}" for c in data["commits"][:30]]
    lines += [f"- {f['path']}：+{f['added'] if f['added'] is not None else '?'} −{f['removed'] if f['removed'] is not None else '?'}"
              for f in data["files"][:80]]
    if data["pending"]:
        lines.append(f"（还有 {len(data['pending'])} 个未提交的改动，合并或推送前会自动提交）")
    return "\n".join(lines)[:limit]


def diff(team: dict, path: str) -> str:
    project = team.get("project") or {}
    workspace = team.get("workspace") or ""
    if not project.get("base_sha") or not os.path.isdir(workspace):
        raise ProjectError(404, "没有可看的改动")
    if not path or path.startswith("/") or ".." in Path(path).parts or "\x00" in path:
        raise ProjectError(400, "路径不对")
    text = git(workspace, "diff", "-M", project["base_sha"], "--", path, EXCLUDE).stdout
    if not text and path in git(workspace, "ls-files", "--others", "--exclude-standard", "--", path,
                                EXCLUDE).stdout.split("\n"):
        text = git(workspace, "diff", "--no-index", "/dev/null", path).stdout  # new, not added yet
    return text[:DIFF_MAX] + ("\n… （太长，截断）" if len(text) > DIFF_MAX else "")


def _land_lanes(slug: str, team: dict) -> None:
    """A step still on a branch of its own (lanes.py) comes into the team's branch first, or this stops."""
    from . import lanes

    if lanes.has_active(team):
        lanes.land_leftovers(slug, team, strict=True)


def merge(slug: str, team: dict, expect: Optional[str] = None) -> dict:
    """Merge the team's branch into the base branch of the user's checkout (explicit action).
    *expect*: the full SHA a review passed — after the leftovers landed and the rest was committed
    the branch must still be exactly that commit (409: review again), and that commit is merged."""
    project = team.get("project") or {}
    repo, branch, base_branch = project.get("path"), project.get("branch"), project.get("base_branch")
    if not repo or not branch:
        raise ProjectError(404, "这个团队不是在项目里做的")
    if not base_branch:
        raise ProjectError(409, "开始时项目处于分离 HEAD，没有可合并的目标分支；请推送团队分支后自己合并")
    workspace = team.get("workspace") or ""
    _land_lanes(slug, team)
    if os.path.isdir(workspace):
        commit_all(workspace, f"[收尾] {team.get('title') or ''}")
    target = branch
    if expect:
        tip = git(repo, "rev-parse", "-q", "--verify", f"refs/heads/{branch}^{{commit}}", timeout=10).stdout.strip()
        if tip != expect:
            raise ProjectError(409, "审查之后团队分支又有了新内容（并行分支合入或收尾提交），这次发布不再合并；"
                                    "请重新推送部署让新改动经过审查")
        target = expect  # the reviewed commit itself, not whatever the branch name points at by then
    before = git(repo, "rev-parse", f"refs/heads/{base_branch}", timeout=10).stdout.strip()
    current = git(repo, "rev-parse", "--abbrev-ref", "HEAD", timeout=10).stdout.strip()
    if current == base_branch:
        if git(repo, "status", "--porcelain", "--untracked-files=no", timeout=20).stdout.strip():
            raise ProjectError(409, f"{repo} 里有未提交的改动，先提交或暂存再合并")
        in_the_way = _untracked_in_the_way(repo, base_branch, target)
        if in_the_way:
            raise ProjectError(409, f"{repo} 里有 {len(in_the_way)} 个没被 git 跟踪的文件和团队新增的文件同名，合并会覆盖它们："
                               + "、".join(in_the_way[:8]) + ("…" if len(in_the_way) > 8 else "") + "。先移走或删掉再合并")
        result = git(repo, "merge", "--ff-only", target)
        how = "fast-forward"
        if result.returncode != 0:
            result = git(repo, "-c", f"user.name={AUTHOR[0]}", "-c", f"user.email={AUTHOR[1]}", "merge", "--no-ff",
                         "--no-edit", "-m", f"Merge {branch}: {team.get('title') or ''}", target)
            how = "merge"
            if result.returncode != 0:
                detail = (result.stdout or result.stderr).strip()[-300:]
                if git(repo, "rev-parse", "-q", "--verify", "MERGE_HEAD", timeout=10).returncode != 0:
                    raise ProjectError(409, f"合并没能开始，你的工作区没有变化（{detail}）")
                git(repo, "merge", "--abort")
                raise ProjectError(409, f"合并冲突，已撤回（{detail}）")
    else:
        checked_out = git(repo, "worktree", "list", "--porcelain", timeout=10).stdout
        if f"branch refs/heads/{base_branch}\n" in checked_out + "\n":
            raise ProjectError(409, f"{base_branch} 正在别的工作区里检出，请在那里合并 {branch}")
        if git(repo, "merge-base", "--is-ancestor", base_branch, target, timeout=20).returncode != 0:
            raise ProjectError(409, f"{base_branch} 之后有了新提交，不能直接快进；请在你的工作区合并 {branch}")
        new = git(repo, "rev-parse", f"{target}^{{commit}}", timeout=10).stdout.strip()
        old = git(repo, "rev-parse", base_branch, timeout=10).stdout.strip()
        git(repo, "update-ref", f"refs/heads/{base_branch}", new, old, check=True)
        how = "fast-forward"
    sha = git(repo, "rev-parse", base_branch, timeout=10).stdout.strip()
    from .common import update_team

    def apply(rec: dict) -> None:
        entry = rec.setdefault("project", {})
        pushed = {k: v for k, v in (entry.get("pushed") or {}).items() if k != "base"}  # this merge is not pushed yet
        entry.update({"merged_at": now(), "merged_sha": sha, "pushed": pushed or None})
        if before and sha and before != sha:  # what a rollback takes back out (release_rollback)
            entry["releases"] = [*(entry.get("releases") or []), {"from": before, "to": sha, "at": now()}][-20:]

    update_team(slug, apply)
    return {"merged": True, "how": how, "sha": sha, "base_branch": base_branch}


def _untracked_in_the_way(repo: str, base_branch: str, branch: str) -> list[str]:
    """Files the team added that sit untracked in the user's checkout: git refuses such a merge."""
    added = git(repo, "diff", "-z", "--name-only", "--no-renames", "--diff-filter=A", f"{base_branch}...{branch}",
                timeout=20).stdout.split("\0")
    if not any(added):
        return []
    untracked = set(git(repo, "ls-files", "-z", "--others", "--exclude-standard", timeout=20).stdout.split("\0"))
    return [path for path in added if path and path in untracked]


def push(slug: str, team: dict, what: str, sha: Optional[str] = None) -> dict:
    """Push the team branch, or the base branch after a merge (explicit action)."""
    project = team.get("project") or {}
    repo, branch, base_branch = project.get("path"), project.get("branch"), project.get("base_branch")
    if not repo or not branch:
        raise ProjectError(404, "这个团队不是在项目里做的")
    ref = branch if what == "branch" else base_branch
    if what not in ("branch", "base") or not ref or not _BRANCH_RE.match(ref):
        raise ProjectError(400, "要推送哪个分支？")
    if what == "base" and not project.get("merged_at"):
        raise ProjectError(409, "还没合并，先合并再推送")
    remote = git(repo, "remote", timeout=10).stdout.split()
    if "origin" not in remote:
        raise ProjectError(409, "这个仓库没有 origin 远程")
    workspace = team.get("workspace") or ""
    if what == "branch":
        _land_lanes(slug, team)
    if what == "branch" and os.path.isdir(workspace):
        commit_all(workspace, f"[收尾] {team.get('title') or ''}")
    if sha is not None and (what != "base" or not re.fullmatch("[0-9a-f]{40}", sha)):
        raise ProjectError(409, "发布目标不是有效的完整合并 SHA")
    source = sha or f"refs/heads/{ref}"
    push_ref(repo, f"{source}:refs/heads/{ref}")
    from .common import update_team

    def apply(rec: dict) -> None:
        entry = rec.setdefault("project", {})
        entry["pushed"] = {**(entry.get("pushed") or {}), what: now()}

    update_team(slug, apply)
    return {"pushed": True, "ref": ref}


def push_ref(repo: str, refspec: str, *, hooks: bool = True) -> None:
    """``git push origin <refspec>`` (never forced), with gh's own login when the stored token may not change workflows.
    ``hooks=False`` skips the repository's pre-push check."""
    push = ("push", *(() if hooks else ("--no-verify",)), "origin", refspec)
    result = git(repo, *push, timeout=PUSH_TIMEOUT)
    if result.returncode != 0 and WORKFLOW_SCOPE_REJECTED in (result.stderr or result.stdout):
        # 2026-12-03 a change to .github/workflows was refused twice and waited for a person.
        logger.info("halowebui-teams: push of %s needs the workflow scope; retrying with gh's login", refspec.split(":")[-1])
        result = git(repo, *GH_CREDENTIAL, *push, timeout=PUSH_TIMEOUT)
    if result.returncode != 0:
        error = (result.stderr or result.stdout).strip()
        # Only a person can grant gh the scope (browser authorisation); a fix team cannot.
        hint = ("（改了 .github/workflows，gh 登录也缺 workflow 权限：需在本机执行一次 "
                "gh auth refresh -h github.com -s workflow 后再发布）") if WORKFLOW_SCOPE_REJECTED in error else ""
        raise ProjectError(502, "推送失败" + hint + "：" + error[-300:])


def clean_shipped(slug: str, team: dict, branch: str, sha: str) -> str:
    """Remove only the worktree/ref covered by this delivery. Empty result means cleaned.
    Never run a forced discard in a publication path, including after a restart."""
    return _clean_matching_tree(slug, team, branch, sha)


def _kept_because(workspace: str, extra: str) -> str:
    """Which files kept the worktree: a leftover to delete looks different from work nobody committed."""
    from .common import redact

    changed = git(workspace, "-c", "core.quotePath=off", "diff", "--name-only", "HEAD", "--")
    names = list(dict.fromkeys([*(changed.stdout or "").splitlines(), *extra.splitlines()]))
    listed = "、".join(redact(name, 80) for name in names[:3]) + (f" 等 {len(names)} 个文件" if len(names) > 3 else "")
    return "工作区里有没提交的文件，已保留" + (f"：{listed}" if names else "") + "；无需重新发布"


def _clean_matching_tree(slug: str, team: dict, branch: str, sha: str, *, empty_version=None) -> str:
    import shutil
    import tempfile

    from .common import read_team, update_team
    from .vault_archive import workspace_lock

    empty = empty_version is not None
    keep_note = "工作区或分支有变化，已保留；无需重新发布"
    with workspace_lock(slug):
        if empty:
            # The bridge snapshot could predate a new task or an explicit release decision.
            team = read_team(slug) or {}
            if _empty_candidate(team) != empty_version:
                return keep_note
        workspace = team.get("workspace") or ""
        project = team.get("project") or {}
        repo = project.get("path") or ""
        if (not branch or branch != project.get("branch") or not os.path.isdir(workspace)
                or not repo or (team.get("conclusion") or {}).get("status") == "generating"):
            return keep_note
        ref = f"refs/heads/{branch}"
        curr = git(workspace, "symbolic-ref", "-q", "HEAD")
        head = git(workspace, "rev-parse", "--verify", "HEAD")
        if (curr.returncode or curr.stdout.strip() != ref or head.returncode
                or (empty and (head.stdout.strip() != sha or project.get("base_sha") != sha))
                or git(workspace, "merge-base", "--is-ancestor", head.stdout.strip(), sha).returncode):
            return keep_note
        # Check tracked changes (including staged files), and ALL untracked files,
        # even when the repo's .gitignore would hide them. Preserve ambiguous work; only what
        # running tests or installing packages leaves behind does not count.
        dirty = git(workspace, "diff", "--quiet", "HEAD", "--")
        leftovers = () if empty else LEFTOVERS
        extra = git(workspace, "-c", "core.quotePath=off", "ls-files", "--others", "--", ".", ":(exclude,top).halo", *JUNK,
                    *(f":(exclude,glob)**/{name}{rest}" for name in leftovers for rest in ("", "/**")))
        if dirty.returncode or extra.returncode or extra.stdout:
            return _kept_because(workspace, extra.stdout)

        # Preserve the team's receipts. Avoid --force: let Git recheck for edits at
        # removal time as well. Only the already-backed-up, root .halo/ is exempt.
        folder = Path(workspace)
        keep = folder / ".halo"
        with tempfile.TemporaryDirectory(prefix="halo-clean-") as tmp:
            ignore = Path(tmp) / "keep.ignore"
            ignore.write_text("\n".join(["/.halo/", "*.py[co]", ".DS_Store", *leftovers, ""]), encoding="utf-8")
            # Keep this copy even if the filesystem fails during restoration.
            saved = None
            if keep.is_symlink():
                return keep_note
            if keep.is_dir():
                saved = Path(tempfile.mkdtemp(prefix="halo-receipts-", dir=folder.parent)) / ".halo"
                shutil.copytree(keep, saved, symlinks=True)
            result = git(repo, "-c", f"core.excludesFile={ignore}", "worktree", "remove", workspace)
            if result.returncode:
                if saved is not None and keep.is_dir():
                    shutil.rmtree(saved.parent)
                return keep_note
            # Removing the checkout and deleting its ref are separate Git operations.
            # The bridge/next process must not mistake this directory for a live checkout
            # if restoring receipts, listing worktrees or the compare-and-delete fails.
            if empty:
                update_team(slug, lambda rec: rec["project"].update(
                    discarded_at=now(), auto_cleaned=True, shipped_cleaned=False,
                    cleanup_ref_head=head.stdout.strip(), cleanup_receipts_pending=saved is not None))
            folder.mkdir(parents=True, exist_ok=True)
            if saved is not None:
                saved.rename(keep)
                saved.parent.rmdir()
                if empty:
                    update_team(slug, lambda rec: rec["project"].pop("cleanup_receipts_pending", None))
        # A new commit between inspection and removal must not be deleted. Do
        # not delete the branch if it has since been checked out elsewhere.
        trees = git(repo, "worktree", "list", "--porcelain")
        if (trees.returncode or f"branch {ref}" in trees.stdout.splitlines()
                or git(repo, "update-ref", "-d", ref, head.stdout.strip()).returncode):
            return "原工作区已清理，但分支无法安全删除，已保留分支；无需重新发布"
        if empty:
            update_team(slug, lambda rec: rec["project"].pop("cleanup_ref_head", None))
        else:
            update_team(slug, lambda rec: rec["project"].update(
                discarded_at=now(), auto_cleaned=False, shipped_cleaned=True))
    return ""


def discard(slug: str, team: dict) -> dict:
    """Explicitly discard an ended team's worktree.
    Publication uses clean_shipped instead and never force-removes work."""
    project = team.get("project") or {}
    repo, branch = project.get("path"), project.get("branch")
    if not repo or not branch:
        raise ProjectError(404, "这个团队不是在项目里做的")
    if (team.get("conclusion") or {}).get("status") == "generating":
        raise ProjectError(409, "负责人正在写结论（要读这些文件），写完再放弃分支")
    from .vault_archive import workspace_lock

    workspace = team.get("workspace") or ""
    from . import lanes

    lanes.discard(slug, team, repo)
    with workspace_lock(slug):
        if os.path.isdir(workspace):
            # The conclusion and archive receipts live in <workspace>/.halo.
            import shutil
            import tempfile

            keep = Path(workspace) / ".halo"
            saved = None
            if keep.is_dir():
                saved = Path(tempfile.mkdtemp(prefix="halo-keep-")) / ".halo"
                shutil.copytree(keep, saved)
            git(repo, "worktree", "remove", "--force", workspace, check=True)
            Path(workspace).mkdir(parents=True, exist_ok=True)  # the team's record still points here
            if saved is not None:
                shutil.copytree(saved, keep)
                shutil.rmtree(saved.parent, ignore_errors=True)
    git(repo, "worktree", "prune", timeout=20)
    git(repo, "branch", "-D", branch, timeout=20)
    from .common import update_team

    update_team(slug, lambda rec: rec.setdefault("project", {}).update(
        {"discarded_at": now(), "auto_cleaned": False, "shipped_cleaned": False}))
    return {"discarded": True}


def _empty_candidate(team: dict) -> Optional[int]:
    from .lanes import has_active

    project = team.get("project") or {}
    entry = team.get("conclusion") or {}
    if has_active(team):  # work of this team is still on a branch of its own
        return None
    # Publication owns cleanup once started. In particular a skipped/not-requested
    # cleanup is a durable decision, even with older receipts and after restart.
    if (project.get("deploy") or team.get("state") != "completed" or not project.get("branch")
            or project.get("discarded_at") or entry.get("status") not in ("ready", "failed")
            or (entry.get("acceptance") or {}).get("status") == "checking"
            or (entry.get("illustration") or {}).get("status") == "generating"):
        return None
    version = entry.get("generated_at") or entry.get("finished_at") or 0
    return None if project.get("clean_checked") == version else version


def clean_if_empty(slug: str, team: dict) -> bool:
    """Remove an unchanged team's own worktree, never using forced discard in the bridge."""
    project = team.get("project") or {}
    version = _empty_candidate(team)
    if version is None or not os.path.isdir(team.get("workspace") or ""):
        return False
    note = _clean_matching_tree(slug, team, project["branch"], project.get("base_sha") or "", empty_version=version)
    if note:
        from .common import update_team

        def checked(rec: dict) -> None:
            if _empty_candidate(rec) == version:
                rec["project"]["clean_checked"] = version

        update_team(slug, checked)
        return False
    logger.info("halowebui-teams: %s changed nothing in %s, its branch %s was cleaned up", slug,
                project.get("name"), project.get("branch"))
    return True


def _require_team_tree(team: dict) -> None:
    """Fail closed on legacy receipt-only directories and foreign/detached checkouts."""
    project = team["project"]
    workspace = team.get("workspace") or ""
    repo = project.get("path") or ""
    if workspace and os.path.isfile(os.path.join(workspace, ".git")) and os.path.isdir(repo):
        curr = git(workspace, "symbolic-ref", "-q", "HEAD", timeout=10)
        paths = git(workspace, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", timeout=10)
        if (not curr.returncode and curr.stdout.strip() == f"refs/heads/{project['branch']}" and not paths.returncode
                and paths.stdout.splitlines() == [os.path.realpath(workspace), _common_dir(repo)]):
            return
    raise ProjectError(409, "无法确认工作区属于原团队分支；请先恢复该工作区，再追加任务")


def revive(slug: str, team: dict) -> None:
    """Recreate an empty team's checkout while preserving its receipts."""
    from .vault_archive import workspace_lock

    with workspace_lock(slug):
        _revive_locked(slug, team)


def _revive_locked(slug: str, team: dict) -> None:
    project = team.get("project") or {}
    if not project.get("auto_cleaned"):
        return
    if not project.get("discarded_at"):
        raise ProjectError(409, "工作区清理记录不完整，请先核对原团队分支")
    import shutil
    import tempfile

    from .common import update_team

    repo, branch, workspace = project.get("path") or "", project.get("branch") or "", team.get("workspace") or ""
    top = toplevel(repo)
    if top is None or not branch or not workspace:
        raise ProjectError(409, f"{repo} 已经不是可以协作的 git 仓库，不能再在里面追加工作")
    if project.get("cleanup_receipts_pending"):
        raise ProjectError(409, "工作区的回执尚未确认恢复；请先核对 .halo 备份和团队的清理记录")
    ref = f"refs/heads/{branch}"
    retained = git(top, "rev-parse", "--verify", "--quiet", ref, timeout=10)
    if retained.returncode == 0:
        # A split cleanup left our original ref behind. Never reset or delete it.
        # Git refuses a branch checked out elsewhere. A later/unrelated tip needs a person.
        base_sha = retained.stdout.strip()
        if base_sha != project.get("cleanup_ref_head") or base_sha != project.get("base_sha"):
            raise ProjectError(409, f"分支 {branch} 已存在且无法确认仍是清理时的提交，已保留；请先核对分支")
        add = ("worktree", "add", "--no-guess-remote", workspace, branch)
    elif retained.returncode == 1:
        base_sha = git(top, "rev-parse", project.get("base_branch") or project.get("base_sha") or "HEAD",
                       timeout=10, check=True).stdout.strip()
        add = ("worktree", "add", "-b", branch, workspace, base_sha)
    else:
        raise ProjectError(409, f"无法确认分支 {branch} 是否存在；请稍后重试")
    entries = os.listdir(workspace) if os.path.isdir(workspace) else []
    if set(entries) - {".halo"}:
        raise ProjectError(409, f"{workspace} 里有别的文件，不能重建团队分支")
    saved = None
    if (Path(workspace) / ".halo").exists():
        saved = Path(tempfile.mkdtemp(prefix="halo-keep-")) / ".halo"
        shutil.move(str(Path(workspace) / ".halo"), saved)
    try:
        if os.path.isdir(workspace):
            os.rmdir(workspace)
        git(top, *add, check=True)
    finally:
        if saved is not None:
            Path(workspace).mkdir(parents=True, exist_ok=True)
            shutil.move(str(saved), Path(workspace) / ".halo")
            shutil.rmtree(saved.parent, ignore_errors=True)
    _require_team_tree(team)
    if git(workspace, "rev-parse", "--verify", "HEAD", check=True).stdout.strip() != base_sha:
        raise ProjectError(409, f"恢复期间分支 {branch} 有变化，已保留；请先核对分支")

    def record(rec: dict) -> None:
        item = rec["project"]
        item.pop("cleanup_ref_head", None)
        item.pop("cleanup_receipts_pending", None)
        item.update(discarded_at=None, auto_cleaned=False, shipped_cleaned=False, clean_checked=None,
                    base_sha=base_sha, last_head=base_sha, task_commits={}, merged_at=None, merged_sha=None, pushed=None)

    update_team(slug, record)
    logger.info("halowebui-teams: %s got new work, branch %s again from %s", slug, branch, base_sha[:10])


def prepare_followup_locked(slug: str, team: dict) -> None:
    """Caller holds workspace_lock until the board is reopened (no empty cleanup in between)."""
    project = team.get("project") or {}
    if project.get("auto_cleaned"):
        _revive_locked(slug, team)
    elif project.get("branch"):
        _require_team_tree(team)
