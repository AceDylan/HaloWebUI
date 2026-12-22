"""任务接手：what a task had reached when it stopped, for the card the user decides on and for whoever
goes on with it.

* ``progress_of`` — the short version shown on the decision card (已完成 / 未完成), taken from the run's
  own to-do list, else from the last thing the member said. Read from the runner's files, no model call.
* ``save_work`` — a task that pauses in a project keeps its unfinished changes as a commit on the team's
  branch, so a member working next to it does not sweep them into a commit of its own.
* ``write`` — the handover another runner starts from: ``.halo/handoff/<key>-<n>.md`` in the directory it
  works in (never committed), and a note on the task, which every member reads as part of its task.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Optional

from .common import kb, logger, read_log_tail, redact, task_key

FOLDER = ".halo/handoff"
AUTHOR = "handoff"           # the task note's author (shown as the system, not as the user or a member)
EVENTS_TAIL = 2 * 1024 * 1024
LIST_MAX = 12
FILES_MAX = 60
_CHECK = re.compile(r"\b(pytest|vitest|jest|svelte-check|eslint|ruff|mypy|tsc|go test|cargo test|npm (?:run )?test|"
                    r"npx vitest|playwright|unittest|phpunit|gradle|mvn)\b")
STATE = {"done": "已完成", "archived": "已取消", "running": "进行中", "ready": "未开始", "todo": "未开始（等前置）", "blocked": "停着"}


# --- what the run left behind --------------------------------------------------------------------------

def _events(run_dir: Path) -> list[dict]:
    try:
        tail, _ = read_log_tail(run_dir / "events.jsonl", EVENTS_TAIL)
    except OSError:
        return []
    out = []
    for line in tail.splitlines():
        if line.startswith("{"):
            try:
                value = json.loads(line)
            except ValueError:
                continue
            if isinstance(value, dict):
                out.append(value)
    return out


def _todo_items(event: dict) -> Optional[list[tuple[str, bool]]]:
    """A to-do list in one stream event: Claude's TodoWrite call, Codex's ``todo_list`` item."""
    item = event.get("item") if isinstance(event.get("item"), dict) else {}
    if item.get("type") == "todo_list" and isinstance(item.get("items"), list):
        return [(str(i.get("text") or i.get("title") or ""), bool(i.get("completed")))
                for i in item["items"] if isinstance(i, dict)]
    message = event.get("message") if isinstance(event.get("message"), dict) else {}
    for block in message.get("content") or [] if isinstance(message.get("content"), list) else []:
        if isinstance(block, dict) and block.get("type") == "tool_use" and isinstance(block.get("input"), dict):
            todos = block["input"].get("todos")
            if isinstance(todos, list):
                return [(str(t.get("content") or t.get("text") or ""), t.get("status") == "completed")
                        for t in todos if isinstance(t, dict)]
    return None


def _said(event: dict) -> str:
    """What the member said to the user in one stream event."""
    item = event.get("item") if isinstance(event.get("item"), dict) else {}
    if item.get("type") == "agent_message":
        return str(item.get("text") or "")
    message = event.get("message") if isinstance(event.get("message"), dict) else {}
    if event.get("type") == "assistant" and isinstance(message.get("content"), list):
        return "\n".join(str(b.get("text") or "") for b in message["content"]
                         if isinstance(b, dict) and b.get("type") == "text").strip()
    return ""


def progress_of(run_dirs: list[Path]) -> dict:
    """{done, open, last} over an attempt's runs, newest first: its latest to-do list and last words."""
    out: dict[str, Any] = {"done": [], "open": [], "last": ""}
    for run_dir in run_dirs:
        for event in reversed(_events(run_dir)):
            if not out["last"] and (said := _said(event)):
                out["last"] = redact(said, 400)
            if not (out["done"] or out["open"]) and (todos := _todo_items(event)):
                for text, done in todos[:40]:
                    text = redact(text, 100)
                    if text:
                        out["done" if done else "open"].append(text)
            if out["last"] and (out["done"] or out["open"]):
                break
        if out["done"] or out["open"]:
            break
    out["done"], out["open"] = out["done"][-LIST_MAX:], out["open"][:LIST_MAX]
    return out


def checks_run(run_dirs: list[Path], limit: int = 12) -> list[str]:
    """The test / lint commands an attempt ran, newest first (what they said is in the run's log)."""
    found: list[str] = []
    for run_dir in run_dirs:
        try:
            tail, _ = read_log_tail(run_dir / "progress.log", 128 * 1024)
        except OSError:
            continue
        for line in reversed(tail.splitlines()):
            if "[tool#" in line and _CHECK.search(line):
                command = redact(line.split(": ", 1)[-1], 160)
                if command not in found:
                    found.append(command)
            if len(found) >= limit:
                return found
    return found


def attempt_dirs(conn: Any, row: Optional[int]) -> list[Path]:
    """The run directories of a task's attempt, newest first."""
    from .reclaude import RUNNERS, _run_meta, _runs

    meta = _run_meta(conn, row)
    runner = RUNNERS.get(str(meta.get("runner") or ""))
    if runner is None:
        return []
    ids = [str(meta.get("runner_run_id") or "")]
    for run in reversed(_runs(meta)):
        ids += [str(run.get("run_id") or ""), str(run.get("parent") or "")]
    return [runner.runs_root / run_id for run_id in dict.fromkeys(i for i in ids if i)]


# --- the worktree --------------------------------------------------------------------------------------

def place(team: dict, task_id: str) -> str:
    """The directory *task_id* works in: its lane's, its project's, else the team's."""
    from . import lanes

    lane = lanes.active(team, task_id)
    return str(lane["path"]) if lane else str(team.get("workspace") or "")


def save_work(slug: str, conn: Any, team: dict, task_id: str) -> str:
    """Commit what a paused task left uncommitted on the team's branch ("" = nothing, or not now).
    Not while another member works in the same directory: its half-done files would go in too."""
    from . import lanes, projects

    project = team.get("project") or {}
    if not project.get("branch") or project.get("discarded_at") or team.get("repo_change") is False:
        return ""
    where = place(team, task_id)
    if not os.path.isdir(where):
        return ""
    if not lanes.active(team, task_id):
        others = [row[0] for row in conn.execute("SELECT id FROM tasks WHERE status = 'running' AND id != ?", (task_id,))]
        if any(tid in (team.get("tasks") or {}) and not lanes.active(team, tid) for tid in others):
            return ""
    entry = (team.get("tasks") or {}).get(task_id) or {}
    try:
        with lanes.git_lock(slug):
            return projects.commit_all(where, f"[{entry.get('key') or ''} · {entry.get('member') or ''}] 额度受限暂停，保存进度") or ""
    except Exception as exc:  # noqa: BLE001 — the files stay where they are either way
        logger.warning("halowebui-teams: could not save the paused work of %s on %s (%s)", task_id, slug, type(exc).__name__)
        return ""


def _git_part(team: dict, where: str) -> list[str]:
    from . import projects

    project = team.get("project") or {}
    if not project.get("branch") or not os.path.isdir(where):
        return ["不在 Git 项目里工作：直接看工作目录里的文件。"]
    base = project.get("base_sha") or "HEAD"
    lines = [f"- 目录：`{where}`，分支 `{projects.git(where, 'rev-parse', '--abbrev-ref', 'HEAD', timeout=10).stdout.strip()}`，"
             f"起点 `{str(base)[:10]}`"]
    log = projects.git(where, "log", "--format=%h %s", f"{base}..HEAD", "-n", "30", timeout=20).stdout.strip()
    lines += ["- 已有提交：", *(f"  - {redact(line, 160)}" for line in log.splitlines())] if log else ["- 还没有提交"]
    files = projects._numstat(where, base)
    if files:
        lines.append(f"- 相对起点改了 {len(files)} 个文件（含未提交的）：")
        lines += [f"  - `{f['path']}` +{f['added'] if f['added'] is not None else '?'} −{f['removed'] if f['removed'] is not None else '?'}"
                  for f in files[:FILES_MAX]]
        if len(files) > FILES_MAX:
            lines.append(f"  - … 还有 {len(files) - FILES_MAX} 个，用 `git diff --stat {str(base)[:10]}` 看全部")
    pending = projects.git(where, "status", "--porcelain", "--", ".", *projects.JUNK, timeout=20).stdout.splitlines()
    if pending:
        lines += ["- 还没提交的：", *(f"  - {redact(line, 160)}" for line in pending[:FILES_MAX])]
    return lines


# --- the handover ---------------------------------------------------------------------------------------

def build(slug: str, conn: Any, team: dict, task_id: str, *, taken_from: str, given_to: str, why: str,
          row: Optional[int] = None) -> str:
    """The handover's Markdown."""
    entry = (team.get("tasks") or {}).get(task_id) or {}
    task = kb().get_task(conn, task_id)
    where = place(team, task_id)
    dirs = attempt_dirs(conn, row)
    progress = progress_of(dirs)
    checks = checks_run(dirs)
    states = {r[0]: r[1] for r in conn.execute("SELECT id, status FROM tasks")}
    title = re.sub(r"^\S+\s+", "", task.title, count=1) if task and entry.get("key") and task.title.startswith(entry["key"] + " ") else (task.title if task else "")
    lines = [f"# 交接：{entry.get('key') or ''} {title}", "",
             f"{taken_from} 停在这里（{why}），改由 {given_to or '下一位'} 接手。先核对现场，再接着做；不要从头重来。", "",
             "## 原始需求和已批准的方案", "", redact(team.get("goal"), 3000, one_line=False), ""]
    if team.get("summary"):
        lines += [f"分工说明：{redact(team['summary'], 600)}", ""]
    if (Path(where) / ".halo" / "plan.md").is_file():
        lines += ["已批准的规划全文在 `.halo/plan.md`。", ""]
    from . import lead

    if later := lead.later_requests(team):
        lines += [later, ""]
    lines += ["## 进度", ""]
    lines += ["这个任务已完成：", *(f"- {t}" for t in progress["done"]), ""] if progress["done"] else []
    lines += ["这个任务未完成：", *(f"- {t}" for t in progress["open"]), ""] if progress["open"] else []
    if not progress["done"] and not progress["open"]:
        lines += ["上一位没有留下逐项清单，按下面的改动和任务说明核对做到哪一步。", ""]
    if progress["last"]:
        lines += [f"上一位最后说：{progress['last']}", ""]
    others = sorted((e for tid, e in (team.get("tasks") or {}).items() if tid != task_id and isinstance(e, dict)),
                    key=lambda e: e.get("seq") or 0)
    ids = {e.get("key"): tid for tid, e in (team.get("tasks") or {}).items() if isinstance(e, dict)}
    if others:
        lines += ["同一次协作的其他任务：", *(f"- {e.get('key')}（{e.get('member')}）：{STATE.get(states.get(ids.get(e.get('key')), ''), '未开始')}"
                                             for e in others), ""]
    lines += ["## 已修改的文件和 Git 变更", "", *_git_part(team, where), "", "## 测试结果和遗留问题", ""]
    lines += ["上一位跑过这些检查（结果以你重新跑的为准）：", *(f"- `{c}`" for c in checks)] if checks else ["没有查到上一位跑过测试或检查。"]
    notes = [r for r in conn.execute("SELECT author, body FROM task_comments WHERE task_id = ? ORDER BY id", (task_id,))
             if str(r[0] or "").startswith("user:")]
    if notes:
        lines += ["", "## 用户中途补充的要求", "", *(f"- {redact(body, 1000)}" for _author, body in notes)]
    lines += ["", "## 接手时", "",
              "1. 先看工作区：`git status`、`git log`、上面列的文件，确认哪些已经做完。",
              "2. 只做没完成的部分；已完成的不要重写，已经执行过的操作（装依赖、迁移数据、推送、部署、发消息）不要再做一遍，拿不准就先核对结果。",
              "3. 完成后重新跑受影响的检查，并在最终回答里写明接手后做了什么。", ""]
    return "\n".join(lines)


def write(slug: str, conn: Any, team: dict, task_id: str, *, taken_from: str, given_to: str, why: str,
          row: Optional[int] = None) -> str:
    """Write the handover file and leave a note about it on the task; the file's path relative to the
    working directory ("" when it could not be written: the note then carries the text)."""
    where = place(team, task_id)
    text = build(slug, conn, team, task_id, taken_from=taken_from, given_to=given_to, why=why, row=row)
    path = ""
    try:
        folder = Path(where) / FOLDER
        folder.mkdir(parents=True, exist_ok=True)
        n = 1
        while (folder / f"{task_key(team, task_id) or task_id}-{n}.md").exists():
            n += 1
        target = folder / f"{task_key(team, task_id) or task_id}-{n}.md"
        target.write_text(text, encoding="utf-8")
        path = target.relative_to(where).as_posix()
    except (OSError, ValueError):
        logger.warning("halowebui-teams: could not write the handover of %s", task_id, exc_info=True)
    note = (f"**交接**：这个任务之前由 {taken_from} 做到一半（{why}）。开工前先读 `{path}`（工作目录里），核对现场后接着做，"
            "不要重做已完成的部分，也不要重复已经执行过的操作。" if path else redact(text, 3500, one_line=False))
    kb().add_comment(conn, task_id, AUTHOR, note)
    return path


def note(team: dict, task_id: str) -> Optional[dict]:
    """The latest handover of a task, for the task's page: {path, from, to, at}."""
    value = ((team.get("tasks") or {}).get(task_id) or {}).get("handoff")
    return value if isinstance(value, dict) else None
