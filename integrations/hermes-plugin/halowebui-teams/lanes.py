"""Backend and frontend of a /work team at the same time, each in its own worktree.

The plan lays the steps out one after the other, because the team shares one worktree and a finished
task is committed with ``git add -A`` (``bridge._commit_finished``). Two pairs can run side by side:

* **开发**: the plan's last line says ``前后端并行：是`` (the planner writes it when the interface
  contract is complete and both sides have real work) → the frontend stops waiting for the backend.
  With a design stage, the backend also starts right after the plan instead of after the design.
* **修复**: a review left must-fix items for both sides (【后端】 and 【前端】) → both fixers start.

The second side (the *lane*) works in a worktree of its own, on a branch from the team's branch; the
first one stays in the team's worktree. A 「合并」 task goes on the board between them and the task
that waited for them. This module merges and completes it without a runner; only a merge conflict
starts the member the task is assigned to. Anything unclear (no line in the plan, a Hermes member,
both sides on one runner, a worktree that cannot be made) keeps the old order.

A lane is ``team["lanes"][<task id of the second side>]``; its ``status``:
``serial`` (looked at, stays in order) · ``open`` (may start, no worktree yet) · ``active`` (has its
worktree) · ``skipped`` (the first side was done before it started: no worktree needed) ·
``merged`` (its worktree still to be removed) · ``cleaned`` / ``kept`` / ``discarded``.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import threading
from contextlib import nullcontext
from pathlib import Path
from typing import Any, Optional

from .common import (
    EXECUTOR_ASSIGNEE,
    TEAM_EVENT_TASK,
    append_event,
    board_conn,
    is_runner,
    kb,
    kbc,
    logger,
    now,
    read_team,
    update_team,
)

STEP = "merge"
AUTHOR = "协作台"
PENDING = ("todo", "ready")
OVER = ("done", "archived")
# Steps that only write .halo/ (never committed): nothing of theirs to commit while another member
# is editing the same worktree.
DOC_STEPS = frozenset({"plan", "plan_review", "plan_alt", "plan_merge", "design", "copy_review", "design_final"})
PARALLEL_RULE = (
    "规划最后单独一行写 `前后端并行：是` 或 `前后端并行：否（原因）`。同时满足才写「是」：接口契约已写全"
    "（路径、请求与返回字段、类型、错误码，前端不看后端代码就能写）；前后端都有成块的改动；两边不改同一个文件。"
    "写「是」时后端和前端各用一个独立工作区和分支同时开发，完成后由协作台合并，规划里不用写共用目录或提交的约定；拿不准写「否」。"
)
PARALLEL_CHECK = "核对规划最后的 `前后端并行：是/否` 判断是否成立（接口契约是否写全、两边是否不改同一个文件），不成立就改正。"
_MARK_RE = re.compile(r"^[\s>*_`#-]*前后端并行[*_`]*\s*[:：]\s*[*_`]*\s*(是|否)[*_`]*(?=$|[\s。.，,；;（(：:])(.*)$", re.M)

_git_locks: dict[str, threading.RLock] = {}
_git_locks_guard = threading.Lock()


def git_lock(slug: str) -> threading.RLock:
    """One git writer per team: the commits of finished tasks (project pool) and the merges here."""
    with _git_locks_guard:
        return _git_locks.setdefault(slug, threading.RLock())


# --- the record ---------------------------------------------------------------------------------

def lanes_of(team: Optional[dict]) -> dict[str, dict]:
    value = (team or {}).get("lanes")
    return value if isinstance(value, dict) else {}


def active(team: Optional[dict], task_id: str) -> Optional[dict]:
    lane = lanes_of(team).get(task_id)
    return lane if lane and lane.get("status") == "active" else None


def has_active(team: Optional[dict]) -> bool:
    return any(lane.get("status") == "active" for lane in lanes_of(team).values())


def is_open(team: Optional[dict], task_id: str) -> bool:
    return (lanes_of(team).get(task_id) or {}).get("status") == "open"


def _set(slug: str, task_id: str, **changes: Any) -> dict:
    def mutate(rec: dict) -> None:
        lanes = dict(rec.get("lanes") or {})
        lanes[task_id] = {**(lanes.get(task_id) or {}), **changes}
        rec["lanes"] = lanes

    return update_team(slug, mutate)


def _event(conn: Any, action: str, **payload: Any) -> None:
    append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": action, **payload})


def plan_mark(text: str) -> tuple[str, str]:
    """(``是`` | ``否`` | "", the reason) of the last 「前后端并行」 line of the plan."""
    found = _MARK_RE.findall(text or "")
    if not found:
        return "", ""
    mark, rest = found[-1]
    return mark, rest.strip(" \t*_`（）()。.，,；;：:")[:120]


def _entries(team: dict) -> list[tuple[str, dict]]:
    return sorted(((tid, e) for tid, e in (team.get("tasks") or {}).items() if isinstance(e, dict)),
                  key=lambda item: item[1].get("seq") or 0)


def _states(conn: Any) -> dict[str, tuple]:
    return {row[0]: (row[1], row[2], row[3])
            for row in conn.execute("SELECT id, status, claim_lock, assignee FROM tasks")}


def _idle(state: dict, task_id: str) -> bool:
    status, claim, _assignee = state.get(task_id, ("", None, ""))
    return status in PENDING and not claim


# --- which steps may run side by side ------------------------------------------------------------

def _room() -> bool:
    from . import reclaude

    cap = reclaude._host_cap()
    return cap is None or cap >= 2


def _apart(first: dict, second: dict) -> bool:
    """Both sides on runners, and on different ones (one member per runner kind at a time)."""
    from . import reclaude

    a, b = str(first.get("executor") or ""), str(second.get("executor") or "")
    return is_runner(a) and is_runner(b) and (a != b or reclaude.MAX_CONCURRENT > 1)


def _dev_pair(team: dict, entries: list, state: dict) -> Optional[dict]:
    devs = [(t, e) for t, e in entries if e.get("step") == "dev"]
    fronts = [(t, e) for t, e in entries if e.get("step") == "frontend"]
    if len(devs) != 1 or len(fronts) != 1:
        return None
    (dev_id, dev), (side_id, side) = devs[0], fronts[0]
    if side_id in lanes_of(team) or not _idle(state, side_id) or side.get("depends_on") != [dev.get("key")]:
        return None
    keys = {e.get("key"): t for t, e in entries}
    design = next(((t, e) for t, e in entries if e.get("step") == "design"), None)
    final = next(((t, e) for t, e in entries if e.get("step") == "design_final"), None)
    # with a design stage the backend waits for nothing the design decides: it starts after the plan
    early = bool(design and final and dev.get("depends_on") == [final[1].get("key")] and _idle(state, dev_id))
    start = list((design[1] if early else dev).get("depends_on") or [])
    if not start or any(state.get(keys.get(k) or "", ("",))[0] not in OVER for k in start):
        return None
    if state.get(dev_id, ("",))[0] not in (*PENDING, "running"):
        return None
    return {"kind": "dev", "first": (dev_id, dev), "side": (side_id, side), "early": early,
            "first_deps": start, "side_deps": list(dev.get("depends_on") or [])}


def _fix_pair(team: dict, entries: list, state: dict) -> Optional[dict]:
    done = [i for i, (t, e) in enumerate(entries)
            if e.get("step") == "review" and state.get(t, ("",))[0] == "done"]
    rest = entries[done[-1] + 1:] if done else []
    if [e.get("step") for _, e in rest[:2]] != ["fix", "fix_frontend"]:
        return None
    (fix_id, fix), (side_id, side) = rest[:2]
    if (side_id in lanes_of(team) or not _idle(state, side_id) or not _idle(state, fix_id)
            or side.get("depends_on") != [fix.get("key")]):
        return None
    return {"kind": "fix", "first": (fix_id, fix), "side": (side_id, side), "early": False,
            "review": entries[done[-1]][0], "first_deps": list(fix.get("depends_on") or []),
            "side_deps": list(fix.get("depends_on") or [])}


def _both_sides(text: str) -> bool:
    return "【后端】" in text and "【前端】" in text


def _decide(slug: str, conn: Any, team: dict) -> None:
    entries = _entries(team)
    state = _states(conn)
    pair = _dev_pair(team, entries, state) or _fix_pair(team, entries, state)
    if pair is None:
        return
    side_id, side = pair["side"]
    if pair["kind"] == "dev":
        try:
            text = (Path(team["workspace"]) / ".halo" / "plan.md").read_text(encoding="utf-8", errors="replace")
        except OSError:
            text = ""
        mark, why = plan_mark(text)
    else:
        from . import review_loop

        text = review_loop._result(conn, kb().get_task(conn, pair["review"]))
        mark, why = ("是" if review_loop._verdict(text) != "pass" and _both_sides(text) else ""), ""
    joins = [(t, e) for t, e in entries if side.get("key") in (e.get("depends_on") or []) and _idle(state, t)]
    if mark == "是" and not joins:
        mark, why = "否", "后面没有等它们的任务"
    if mark == "是" and not _room():
        mark, why = "否", "本机同时只能跑一个成员"
    # started early, the backend need not overlap the frontend to save time; a Hermes frontend would
    # still start on its own, before its worktree exists
    if mark == "是" and not (is_runner(side.get("executor")) if pair["early"] else _apart(pair["first"][1], side)):
        mark, why = "否", "两边用的是同一个执行器，或有一边由 Hermes 执行"
    if mark != "是":
        _set(slug, side_id, status="serial", reason=why)
        if mark and pair["kind"] == "dev":
            _event(conn, "parallel_declined", reason=why)
        return
    _open(slug, conn, team, entries, pair, joins)


# --- the board change ----------------------------------------------------------------------------

def _merge_text(first_key: str, side_key: str, path: str, branch: str) -> str:
    return (f"{first_key} 和 {side_key} 是同时做的：{first_key} 在团队目录，{side_key} 在独立工作区 `{path}`（分支 `{branch}`）。"
            "协作台会自动合并，没有冲突时这一步不启动执行器；**现在启动了你，说明自动合并有冲突或没有做成**。请：\n"
            f"1) 看 `{path}` 里的 `git status`，有没提交的改动就先在那里提交（不要提交 `.halo/`）；\n"
            f"2) 在你的工作目录执行 `git merge --no-ff {branch}`，逐个解决冲突，保留两边的意图；已经合并过就跳过；\n"
            "3) 对照 `.halo/plan.md` 的接口契约核对两边一致，跑两边受影响的定向测试；\n"
            "4) `git commit` 完成合并，在最终回答里写明解决了哪些冲突、测试命令与实际结果。\n"
            "不要删除那个工作区或分支（协作台会清理），不要 push、不要合并主分支、不要部署。")


def _merged_text(lane: dict, files: int) -> str:
    return (f"自动合并完成：{lane['side_key']} 的独立工作区（{files} 个文件）已合进团队分支，没有冲突，没有启动执行器。\n"
            f"给后续成员：{lane['first_key']} 和 {lane['side_key']} 是同时做的，没有互相看过对方的代码。请先逐条核对接口契约两边一致"
            "（路径、字段、类型、错误码），并跑前后端联调相关的定向测试，再看其他问题。")


def _open(slug: str, conn: Any, team: dict, entries: list, pair: dict, joins: list) -> None:
    from . import bridge, review_loop, teams, work_strategy as ws

    (first_id, first), (side_id, side) = pair["first"], pair["side"]
    member = next((m for m in team.get("members") or [] if m.get("name") == first.get("member")), None)
    project = team["project"]
    if member is None:
        return
    # the lane starts from a commit: what the finished tasks left is committed before anyone starts
    bridge._commit_finished(slug, team)
    key = f"T{review_loop._next_key(entries)}"
    keys = dict(team.get("keys") or {})
    branch = f"{project['branch']}--{str(side['key']).lower()}"
    path = f"{str(team['workspace']).rstrip('/')}--{str(side['key']).lower()}"
    executor = member.get("executor") or member.get("runner") or ""
    seq = int(side.get("seq") or 0) + 1
    what = "前后端改动" if pair["kind"] == "dev" else "前后端修复"
    task = {"key": key, "title": f"{ws.RUNNER_TAGS.get(executor, executor)} 合并{what}（无冲突时自动完成）",
            "description": _merge_text(first["key"], side["key"], path, branch), "depends_on": [first["key"], side["key"]],
            "step": STEP}
    merge_id, entry = teams.add_board_task(conn, slug, team, task, member, seq=seq, keys=keys)
    for join_id, _ in joins:
        kb().link_tasks(conn, merge_id, join_id)
    lane = {"status": "open", "kind": pair["kind"], "first": first_id, "first_key": first["key"],
            "side_key": side["key"], "merge": merge_id, "merge_key": key, "branch": branch, "path": path, "at": now()}

    def mutate(rec: dict) -> None:
        tasks = {t: dict(e) for t, e in (rec.get("tasks") or {}).items()}
        if merge_id not in tasks:  # it sits between the pair and the task that waits for them
            for e in tasks.values():
                if int(e.get("seq") or 0) >= seq:
                    e["seq"] = int(e["seq"]) + 1
        tasks[merge_id] = entry
        tasks[first_id]["depends_on"] = pair["first_deps"]
        tasks[side_id]["depends_on"] = pair["side_deps"]
        for join_id, _ in joins:
            deps = list(tasks[join_id].get("depends_on") or [])
            tasks[join_id]["depends_on"] = deps + [key] if key not in deps else deps
        rec.update(tasks=tasks, keys=keys, max_parallel=max(2, int(rec.get("max_parallel") or 0)))
        rec["lanes"] = {**(rec.get("lanes") or {}), side_id: lane}

    # The record first: a crash before the links change leaves the old order, never two members in
    # one worktree.
    update_team(slug, mutate)
    _notes(conn, entries, pair, lane)
    for task_id, old, new in ((first_id, first.get("depends_on") or [], pair["first_deps"]),
                              (side_id, side.get("depends_on") or [], pair["side_deps"])):
        for dep in [k for k in new if k not in old]:  # linked before unlinked: never ready in between
            kb().link_tasks(conn, keys[dep], task_id)
        for dep in [k for k in old if k not in new]:
            kb().unlink_tasks(conn, keys[dep], task_id)
    _event(conn, "parallel_started", first=first["key"], side=side["key"], merge=key, kind=pair["kind"],
           early=pair["early"])
    logger.info("halowebui-teams: %s runs %s and %s side by side, %s merges them", slug, first["key"], side["key"], key)


def _notes(conn: Any, entries: list, pair: dict, lane: dict) -> None:
    first_id, side_id = pair["first"][0], pair["side"][0]
    if pair["kind"] == "dev":
        kb().add_comment(conn, first_id, AUTHOR, (
            f"前端（{lane['side_key']}）和你同时开发，按 `.halo/plan.md` 的接口契约写，看不到你的代码。"
            "请严格按契约实现；确实要改契约时，在 `.halo/backend-receipt.md` 单列「契约变更」。"
            + ("设计稿还在做，你不用等它，也不要写前端。" if pair["early"] else "")))
    if pair["early"]:
        for task_id, e in entries:
            if e.get("step") == "design_final":
                kb().add_comment(conn, task_id, AUTHOR, (
                    f"后端（{lane['first_key']}）已经按 `.halo/plan.md` 的接口契约开工。定稿时不要改接口契约，也不用再写后端派活单；"
                    "设计确实需要改接口时，在 `.halo/design-final.md` 单列「契约变更」，由前端和审阅核对。"))


# --- where a task works ---------------------------------------------------------------------------

def _copy_newer(src: Path, dst: Path) -> None:
    """.halo/ is never committed, so the two worktrees hand its files over by copy: a file goes over
    when the other side lacks it or has an older one (copies keep their time, so unchanged files
    stay)."""
    if not src.is_dir() or src.is_symlink():
        return
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if not os.path.islink(os.path.join(root, d))]
        rel = os.path.relpath(root, src)
        target = dst if rel == "." else dst / rel
        for name in files:
            a, b = Path(root) / name, target / name
            try:
                if a.is_symlink() or b.is_symlink() or (b.exists() and b.stat().st_mtime_ns >= a.stat().st_mtime_ns):
                    continue
                target.mkdir(parents=True, exist_ok=True)
                shutil.copy2(a, b)
            except OSError:
                logger.warning("halowebui-teams: could not copy %s to the other worktree", a, exc_info=True)


def _is_lane_tree(lane: dict) -> bool:
    from . import projects

    path = lane.get("path") or ""
    if not os.path.isfile(os.path.join(path, ".git")):
        return False
    head = projects.git(path, "symbolic-ref", "-q", "HEAD", timeout=10)
    return head.returncode == 0 and head.stdout.strip() == f"refs/heads/{lane['branch']}"


def _create(workspace: str, lane: dict) -> str:
    """The lane's worktree from the team branch's commit; returns that commit."""
    from . import projects

    if _is_lane_tree(lane):  # made before a restart
        return projects.git(workspace, "merge-base", "HEAD", lane["branch"], check=True).stdout.strip()
    if os.path.exists(lane["path"]):
        raise projects.ProjectError(409, f"{lane['path']} 已存在")
    if lane["status"] == "active":  # its directory is gone, its commits are not: check the branch out again
        projects.git(workspace, "worktree", "prune", timeout=20)
        projects.git(workspace, "worktree", "add", lane["path"], lane["branch"], check=True)
        return lane.get("base") or projects.git(workspace, "merge-base", "HEAD", lane["branch"], check=True).stdout.strip()
    base = projects.git(workspace, "rev-parse", "HEAD", check=True).stdout.strip()
    projects.git(workspace, "worktree", "add", "-b", lane["branch"], lane["path"], base, check=True)
    return base


def workdir(slug: str, conn: Any, team: dict, task_id: str) -> Optional[str]:
    """The directory *task_id* starts in; None: it waits (the lane could not be made, back in order)."""
    workspace = team.get("workspace") or "/root"
    lane = lanes_of(team).get(task_id) or {}
    if lane.get("status") not in ("open", "active"):
        return workspace
    if lane["status"] == "active" and _is_lane_tree(lane):
        _copy_newer(Path(workspace) / ".halo", Path(lane["path"]) / ".halo")
        return lane["path"]
    row = conn.execute("SELECT status FROM tasks WHERE id = ?", (lane["first"],)).fetchone()
    if lane["status"] == "open" and (row is None or row[0] in OVER):
        _set(slug, task_id, status="skipped")  # the other side is done: the team's worktree is free
        return workspace
    try:
        with git_lock(slug):
            base = _create(workspace, lane)
        _copy_newer(Path(workspace) / ".halo", Path(lane["path"]) / ".halo")
    except Exception as exc:
        logger.warning("halowebui-teams: no worktree for %s on %s, back in order", lane["side_key"], slug, exc_info=True)
        if row is not None and row[0] not in OVER:
            kb().link_tasks(conn, lane["first"], task_id)
        _set(slug, task_id, status="skipped", reason=str(getattr(exc, "message", type(exc).__name__))[:200])
        _event(conn, "parallel_declined", reason="没能建独立工作区，改回先后进行")
        return None
    with kbc().write_txn(conn, allow_nested=True):  # a Hermes fallback starts where the task's row says
        conn.execute("UPDATE tasks SET workspace_path = ? WHERE id = ?", (lane["path"], task_id))
    kb().add_comment(conn, task_id, AUTHOR, _side_note(lane))
    _set(slug, task_id, status="active", base=base)
    return lane["path"]


def _side_note(lane: dict) -> str:
    who = "后端" if lane["kind"] == "dev" else "后端修复"
    return (f"**工作目录以这里为准**：你在独立工作区 `{lane['path']}`（分支 `{lane['branch']}`）里做，只改这个目录"
            "（规划里写的文件路径都指这个目录下的同名文件）；"
            f"{who}（{lane['first_key']}）正在团队目录里同时进行，看不到它的代码，也不要等它。"
            + ("任务说明里「通读后端回执和 git diff」改为：按 `.halo/plan.md` 的接口契约写，用模拟数据跑前端定向测试；"
               "契约写得不清楚的地方，在回执里列出你的假设。" if lane["kind"] == "dev" else
               "只修标【前端】的条目，不要改后端文件。")
            + f"完成后由协作台合并（{lane['merge_key']}），联调留给后面的审阅。")


def localize(team: dict, task_id: str, text: str) -> str:
    """The task text of a lane's member names its own worktree and branch, not the team's."""
    lane = active(team, task_id)
    if not lane:
        return text
    token = "\x00lane\x00"
    branch = str((team.get("project") or {}).get("branch") or "")
    text = text.replace(lane["path"], token)
    text = text.replace(str(team.get("workspace") or "").rstrip("/"), token)
    if branch:
        text = text.replace(lane["branch"], branch).replace(branch, lane["branch"])
    return text.replace(token, lane["path"])


# --- merging ---------------------------------------------------------------------------------------

def commit_task(team: dict, row: dict) -> bool:
    """A finished lane task is committed in its own worktree (bridge._commit_finished)."""
    from . import projects

    lane = active(team, row["id"])
    if not lane or not os.path.isdir(lane["path"]):
        return True
    message = f"[{row.get('key') or ''} · {row.get('member') or ''}] {row.get('title') or ''}".strip()
    try:
        projects.commit_all(lane["path"], message[:200])
        return True
    except (projects.ProjectError, OSError, subprocess.SubprocessError) as exc:
        logger.warning("halowebui-teams: commit for %s in its worktree failed: %s", row.get("key"),
                       getattr(exc, "message", type(exc).__name__))
        return False


def _contains(workspace: str, branch: str) -> bool:
    from . import projects

    return projects.git(workspace, "merge-base", "--is-ancestor", branch, "HEAD", timeout=20).returncode == 0


def _unmerged_files(workspace: str) -> list[str]:
    from . import projects

    return projects.git(workspace, "diff", "--name-only", "--diff-filter=U").stdout.splitlines()


def _merging(workspace: str) -> bool:
    from . import projects

    return projects.git(workspace, "rev-parse", "-q", "--verify", "MERGE_HEAD", timeout=10).returncode == 0


def _land(slug: str, team: dict, side_id: str) -> tuple[bool, list[str], str]:
    """Merge the lane into the team's branch: (done, files in conflict, git's words). A merge that
    does not go through is taken back."""
    from . import bridge, projects

    lane = lanes_of(team)[side_id]
    workspace = team["workspace"]
    entry = (team.get("tasks") or {}).get(side_id) or {}
    merger = (team.get("tasks") or {}).get(lane["merge"]) or {}
    with git_lock(slug):
        try:
            if _merging(workspace):  # cut off half-way (a restart): start over
                projects.git(workspace, "merge", "--abort")
            _copy_newer(Path(lane["path"]) / ".halo", Path(workspace) / ".halo")
            bridge._commit_finished(slug, team)
            if os.path.isdir(lane["path"]):
                projects.commit_all(lane["path"], f"[{lane['side_key']} · {entry.get('member') or ''}] 收尾")
            projects.commit_all(workspace, f"[{lane['first_key']} · {merger.get('member') or ''}] 收尾")
            result = projects.git(
                workspace, "-c", f"user.name={projects.AUTHOR[0]}", "-c", f"user.email={projects.AUTHOR[1]}", "merge",
                "--no-ff", "--no-verify", "--no-edit", "-m",
                f"[{lane['merge_key']} · {merger.get('member') or ''}] 合并 {lane['first_key']} 与 {lane['side_key']} 的并行改动",
                lane["branch"])
            if result.returncode != 0:
                files = _unmerged_files(workspace)
                if _merging(workspace):
                    projects.git(workspace, "merge", "--abort")
                return False, files, (result.stderr or result.stdout).strip()[-300:]
        except (projects.ProjectError, OSError, subprocess.SubprocessError) as exc:
            return False, [], str(getattr(exc, "message", "") or type(exc).__name__)[:300]
        _landed(slug, team, side_id)
    return True, [], ""


def _landed(slug: str, team: dict, side_id: str) -> None:
    from . import projects

    lane = lanes_of(team)[side_id]
    entry = (team.get("tasks") or {}).get(side_id) or {}
    workspace = team["workspace"]
    made = (projects.git(workspace, "rev-list", f"{lane['base']}..{lane['branch']}").stdout.split()
            if lane.get("base") else [])
    head = projects.git(workspace, "rev-parse", "HEAD").stdout.strip()

    def mutate(rec: dict) -> None:
        project = rec.setdefault("project", {})
        owners = project.get("task_commits") or {}
        # only commits without an owner: the base may be older than what a first merge brought in
        project["task_commits"] = {**{sha: [lane["side_key"], entry.get("member") or ""] for sha in made}, **owners}
        project["last_head"] = head or project.get("last_head")
        rec["lanes"][side_id] = {**rec["lanes"][side_id], "status": "merged", "merged_at": now()}

    update_team(slug, mutate)


def _changed(team: dict, lane: dict) -> int:
    from . import projects

    if not lane.get("base"):
        return 0
    return len(projects._numstat(team["workspace"], f"{lane['base']}...{lane['branch']}"))


def _settle(slug: str, conn: Any, side_id: str) -> None:
    """The merge task of a lane is up: merge and complete it without a runner, or leave it to its
    member when git cannot."""
    team = read_team(slug) or {}
    lane = lanes_of(team).get(side_id) or {}
    task = kb().get_task(conn, lane.get("merge") or "")
    if task is None or task.status != "ready" or task.claim_lock or lane.get("conflict"):
        return
    if lane["status"] == "active":
        files = _changed(team, lane)
        ok, conflicts, detail = _land(slug, team, side_id)
        if not ok:
            _set(slug, side_id, conflict=conflicts or [detail or "合并没能完成"])
            names = "、".join(f"`{f}`" for f in conflicts[:20])
            kb().add_comment(conn, task.id, AUTHOR,
                             f"自动合并没有成功：{'冲突文件 ' + names if names else detail}。需要你手动合并。"[:1900])
            _event(conn, "parallel_conflict", merge=lane["merge_key"], conflicts=conflicts[:20])
            logger.info("halowebui-teams: merging %s on %s needs %s: %s", lane["side_key"], slug, lane["merge_key"],
                        ", ".join(conflicts) or detail)
            return
        files = _changed(team, lane) or files
        text = _merged_text(lane, files)
        _event(conn, "parallel_merged", side=lane["side_key"], merge=lane["merge_key"], files=files)
    else:
        text = (f"无需合并：{lane['side_key']} 开始时 {lane['first_key']} 已经完成，直接在团队目录里接着做，"
                "没有单独的分支，没有启动执行器。")
    if kb().complete_task(conn, task.id, result=text, summary=text):
        logger.info("halowebui-teams: %s settled %s without a runner", slug, lane["merge_key"])


def check_merge(slug: str, team: dict, task_id: str) -> str:
    """The member that resolved a conflict says it is done: why it is not, or "" (then the lane is
    merged). Called before its task completes, so the review never starts on half of the work."""
    from . import projects

    side_id = next((sid for sid, lane in lanes_of(team).items()
                    if lane.get("merge") == task_id and lane.get("status") == "active"), None)
    if side_id is None:
        return ""
    lane, workspace = lanes_of(team)[side_id], team["workspace"]
    with git_lock(slug):
        left = _unmerged_files(workspace)
        if left:
            return "还有没解决的冲突：" + "、".join(left[:10])
        try:
            member = ((team.get("tasks") or {}).get(task_id) or {}).get("member") or ""
            projects.commit_all(workspace, f"[{lane['merge_key']} · {member}] 合并 {lane['side_key']} 的并行改动")
        except (projects.ProjectError, OSError, subprocess.SubprocessError) as exc:
            return "合并结果没能提交：" + str(getattr(exc, "message", "") or type(exc).__name__)[:200]
        if _contains(workspace, lane["branch"]):
            _landed(slug, team, side_id)
            return ""
    ok, files, detail = _land(slug, team, side_id)
    return "" if ok else f"分支 {lane['branch']} 还没有合进团队分支（{'、'.join(files[:10]) or detail}）"


def land_leftovers(slug: str, team: dict, *, strict: bool = False) -> None:
    """Lanes whose merge task is over without a merge (cancelled, or done by a Hermes member that
    skipped it). *strict*: before the team's branch is merged or pushed, refuse instead of leaving
    work behind."""
    from . import projects

    for side_id, lane in lanes_of(team).items():
        if lane.get("status") != "active":
            continue
        with board_conn(slug) as conn:
            state = _states(conn)
        if state.get(side_id, ("",))[0] == "running":
            if strict:
                raise projects.ProjectError(409, f"{lane['side_key']} 还在独立工作区里进行，等它完成并合并后再试")
            continue
        if not strict and (state.get(lane["merge"], ("archived",))[0] not in OVER or lane.get("left")):
            continue
        ok, files, detail = _land(slug, read_team(slug) or team, side_id)
        if ok:
            continue
        why = f"{lane['side_key']} 在分支 {lane['branch']} 上的改动没能合进团队分支（{'、'.join(files[:10]) or detail}）"
        if strict:
            raise projects.ProjectError(409, why + "，请先合并这个分支再试")
        _set(slug, side_id, left=True)
        with board_conn(slug) as conn:
            _event(conn, "parallel_left", side=lane["side_key"], branch=lane["branch"], conflicts=files[:20])
        logger.warning("halowebui-teams: %s: %s", slug, why)


# --- tick / clean-up --------------------------------------------------------------------------------

def tick_board(slug: str, team: dict) -> None:
    """Runner tick, after finished members were followed and before ready tasks start: settle the
    merges that are up, then see whether the next pair can run side by side."""
    project = team.get("project") or {}
    if (team.get("workflow") != "work" or team.get("archived") or team.get("state") != "running"
            or not project.get("branch") or project.get("discarded_at")
            or not os.path.isdir(team.get("workspace") or "")):
        return
    with board_conn(slug) as conn:
        for side_id, lane in lanes_of(team).items():
            if lane.get("status") not in ("open", "active", "skipped") or not lane.get("merge"):
                continue
            row = conn.execute("SELECT status, assignee FROM tasks WHERE id = ?", (lane["merge"],)).fetchone()
            if row is None or row[0] != "ready":
                continue
            # the native dispatcher claims a ready Hermes task on its own: not while we merge
            gate = (kbc()._dispatch_tick_lock(kb().kanban_db_path(board=slug))
                    if row[1] == EXECUTOR_ASSIGNEE["hermes"] else nullcontext(True))
            with gate as free:
                if free:
                    _settle(slug, conn, side_id)
        _decide(slug, conn, read_team(slug) or team)
    land_leftovers(slug, read_team(slug) or team)


def clean(slug: str, team: dict) -> None:
    """Remove the worktree and branch of merged lanes. Called off the bridge loop (a worktree can
    hold a large node_modules). Anything not in the team's branch stays."""
    for side_id, lane in lanes_of(team).items():
        if lane.get("status") != "merged":
            continue
        try:
            with git_lock(slug):
                gone = _remove(team.get("workspace") or "", lane)
        except Exception:  # a worktree left behind must not hold up the release of the team
            logger.warning("halowebui-teams: could not remove %s", lane["path"], exc_info=True)
            gone = False
        if not gone:
            logger.warning("halowebui-teams: %s keeps %s", slug, lane["path"])
        _set(slug, side_id, status="cleaned" if gone else "kept")


def _remove(workspace: str, lane: dict) -> bool:
    from . import projects

    if not _contains(workspace, lane["branch"]):
        return False
    if os.path.isdir(lane["path"]):
        if not _is_lane_tree(lane) or projects.git(
                lane["path"], "status", "--porcelain", "--", ".", *projects.JUNK).stdout.strip():
            return False  # someone wrote there after the merge
        projects.git(workspace, "worktree", "remove", "--force", lane["path"], check=True)
    return projects.git(workspace, "branch", "-D", lane["branch"], timeout=20).returncode == 0


def discard(slug: str, team: dict, repo: str) -> None:
    """The team's branch is thrown away: its lanes go with it."""
    from . import projects

    for side_id, lane in lanes_of(team).items():
        if lane.get("status") not in ("active", "merged", "kept"):
            continue
        if _is_lane_tree(lane):
            projects.git(repo, "worktree", "remove", "--force", lane["path"])
        projects.git(repo, "branch", "-D", lane["branch"], timeout=20)
        _set(slug, side_id, status="discarded")
