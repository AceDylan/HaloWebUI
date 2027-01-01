"""External runners as team members: the executor bridge for tasks assigned to a runner
(``reclaude``, ``cchclaude``, ``anyclaude``, ``officlaude``, ``codex``, ``agy``, ``offiagy``).

The Kanban dispatcher leaves such tasks alone (a runner name is not a Hermes profile), so this
bridge claims them like any external worker would and drives the existing runner script
(``reclaude-run.sh``, ``cchclaude-run.sh``, ``anyclaude-run.sh``, ``officlaude-run.sh``, ``codex-run.sh``,
``agy-run.sh``, ``offiagy-run.sh``) — no Hermes agent sits in between waiting for it. All of them share the run
directory protocol (meta.json / progress.log / result.json + result.md, QUESTION: and
``answer`` in the same session). All but agy-run.sh would park a run for a quota reset and continue
it by themselves (``auto_resume``); for a team's runs that is off unless the user set it so
(``quota.run_env``): a limit pauses the task until they decide (``quota_holds.py``).

Per task attempt (one Kanban ``task_runs`` row = one claim):
* launch: claim → write the task file (the same context a Hermes worker reads:
  ``build_worker_context`` = task body, parent handoffs, earlier attempts, comments) →
  ``systemd-run --user`` the runner with a run id chosen here, so it is recorded before it
  starts. No HERMES_SESSION_* in its environment: the runner's own completion notice finds no
  chat and stays quiet, and autopilot-supervisor skips runs whose origin cannot get a report,
  so only this bridge ever resumes these runs.
* follow (every bridge tick): read the runner's meta.json, following its own continuations
  (``auto_resume_run`` = ``<id>-aN``) and our answers (also ``<id>-aN``); extend the claim while
  anything is alive or waiting; copy new progress.log tool lines as ``halo_tool`` events.
* finish: success → ``complete_task`` with the agent's final answer as the handoff;
  QUESTION → the task stays claimed, ``waiting_user`` until the user answers in the 协作台
  (their note is sent with ``answer``, same session); out of quota → the attempt ends, the task is
  paused for the user's decision and later goes on in the same session (``launch(resume=…)``); a run
  that still parks itself for a reset → stopped and paused the same way, or, with the old automatic
  handling, ``quota_wait`` until the runner resumes; stopped / failed → task blocked.
* notes written by the user while reclaude runs cannot reach it mid-run (print mode): they are
  sent with ``answer`` (same Claude session) when the current run ends, before the task is
  marked done.

The run ids of every runner run of an attempt are kept in the attempt's metadata
(``runner_runs``), so the board shows which runner runs belong to which attempt of which task.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, NamedTuple, Optional

from . import capacity, fallback, quota, quota_holds
from . import runners as runner_registry
from .common import (
    append_event,
    board_conn,
    dispatch_gate,
    executor_of,
    kb,
    task_executor,
    kbc,
    logger,
    member_of,
    now,
    read_team,
    RUNNER_EXECUTORS,
    redact,
    task_key,
    update_team,
)

TASK_DIR = Path(os.environ.get("HALO_TEAMS_TASK_DIR", "/root/.hermes/halo-teams/tasks"))
CLAIMER = "halowebui-teams-reclaude"  # the claim name of every runner member (kept from reclaude-only days)
CLAIM_TTL = 1800
# Runner members of the same kind that run at once (host-wide cap kanban.max_in_progress on top).
MAX_CONCURRENT = int(os.environ.get("HALO_TEAMS_RUNNER_MAX") or os.environ.get("HALO_TEAMS_RECLAUDE_MAX") or 1)
MAX_TURNS = int(os.environ.get("HALO_TEAMS_RECLAUDE_MAX_TURNS", "150") or 150)
MAX_PROGRESS_EVENTS = 400
PROGRESS_POLL_BYTES = 256 * 1024
PROGRESS_LINE_BYTES = 16 * 1024
LAUNCH_GRACE = 90          # seconds for the run dir to appear after systemd-run
INTERRUPT_RESUMES = 1      # a runner that died mid-run is resumed this many times per attempt
RESTART_TRIES = 3          # failed starts in a row of a continuation before the task ends with the reason
RESTART_RETRY = 60         # seconds before a failed continuation start tries again (its slot went back)
_HOME = os.environ.get("HALO_TEAMS_RUNS_HOME", "/root/.hermes")
_SCRIPTS = os.environ.get("HALO_TEAMS_RUNNER_SCRIPTS", "/root/.hermes/scripts")


class Runner(NamedTuple):
    name: str
    runs_root: Path
    script: str
    extra_args: tuple       # added to run and answer (what this runner accepts)
    answer_sets_id: bool    # answer is told the new run id (--run-id) instead of picking <id>-aN itself

    @property
    def fail_prefix(self) -> str:
        return f"{self.name} 运行失败"


_TURNS = ("--max-turns", str(MAX_TURNS))
# One Runner per external runner in the registry (runners.SPECS): codex and agy take no
# --max-turns, agy's `answer` is told the new run id.
RUNNERS = {
    spec.name: Runner(spec.name, spec.runs_root, spec.script_path, _TURNS if spec.max_turns else (), spec.answer_sets_id)
    for spec in runner_registry.SPECS if not spec.native
}
assert tuple(RUNNERS) == RUNNER_EXECUTORS
_ASSIGNEES_SQL = "(" + ",".join("'%s'" % name for name in RUNNERS) + ")"
_RUN_ID_RE = re.compile(r"^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}(-a[0-9]+)*$")
# "Name: detail" (reclaude, codex) or just the name (agy never echoes parameters; codex's bare
# "mcp server.tool").
_PROGRESS_TOOL_RE = re.compile(r"^(\d\d:\d\d:\d\d) \[tool#(\d+)\] ([^:]{1,60}?)(?::\s?(.*))?$")
_launcher = {"fn": None}  # tests replace the systemd launch


def runner_of(name: Any) -> Optional[Runner]:
    return RUNNERS.get(str(name or ""))


def _read_meta(rn: Runner, run_id: str) -> dict:
    if not run_id or not _RUN_ID_RE.match(run_id):
        return {}
    try:
        data = json.loads((rn.runs_root / run_id / "meta.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _pid_alive(pid: Any) -> bool:
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    try:
        with open(f"/proc/{pid}/stat", encoding="ascii", errors="replace") as handle:
            return handle.read().rsplit(")", 1)[-1].split()[0] != "Z"
    except (OSError, IndexError):
        return False


def new_run_id() -> str:
    return time.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(4)


def _next_answer_id(rn: Runner, run_id: str) -> str:
    n = 1
    while (rn.runs_root / f"{run_id}-a{n}").exists():
        n += 1
    return f"{run_id}-a{n}"


def _launch(unit: str, argv: list[str], extra_env: Optional[dict] = None) -> tuple[bool, str]:
    """Start *argv* as a transient user unit. ``extra_env``: variables for this run only (a /work
    step's own offiagy model, see runners.run_args)."""
    if _launcher["fn"] is not None:
        return _launcher["fn"](unit, argv, extra_env) if extra_env else _launcher["fn"](unit, argv)
    env = dict(os.environ)
    env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
    env.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path={env['XDG_RUNTIME_DIR']}/bus")
    # The unit gets the user manager's bare PATH, not ours: agy-run.sh calls `agy` by name and it
    # lives in /root/.local/bin, so hand down the gateway's PATH (what /agy from a chat runs with).
    cmd = ["systemd-run", "--user", "--quiet", "--collect", "--unit", unit,
           "--setenv=HERMES_HOME=/root/.hermes", "--setenv=HALO_TEAMS_MEMBER_RUN=1",
           f"--setenv=PATH={env.get('PATH') or '/usr/local/bin:/usr/bin:/bin'}",
           *(f"--setenv={key}={value}" for key, value in (extra_env or {}).items()), "--", *argv]
    try:
        proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.SubprocessError) as exc:
        return False, f"{type(exc).__name__}"
    if proc.returncode != 0:
        return False, redact(proc.stderr or proc.stdout, 300)
    return True, ""


def _set_run_meta(conn: Any, run_row_id: int, updates: dict) -> dict:
    with kbc().write_txn(conn, allow_nested=True):
        row = conn.execute("SELECT metadata FROM task_runs WHERE id = ?", (run_row_id,)).fetchone()
        current = {}
        if row and row[0]:
            try:
                current = json.loads(row[0]) or {}
            except ValueError:
                current = {}
        current.update(updates)
        conn.execute("UPDATE task_runs SET metadata = ? WHERE id = ?", (json.dumps(current, ensure_ascii=False), run_row_id))
    return current


def close_preserving(conn: Any, run_row: Optional[int], action):
    """Run a Kanban call that closes the attempt (block / complete / reclaim): Kanban rewrites the
    attempt's metadata column when it closes it, which would drop which runner runs belong to it."""
    keep = _run_meta(conn, run_row) if run_row else {}
    result = action()
    if run_row and keep:
        _set_run_meta(conn, run_row, {**keep, **_run_meta(conn, run_row)})
    return result


def _run_meta(conn: Any, run_row_id: Optional[int]) -> dict:
    if not run_row_id:
        return {}
    row = conn.execute("SELECT metadata FROM task_runs WHERE id = ?", (run_row_id,)).fetchone()
    if not row or not row[0]:
        return {}
    try:
        value = json.loads(row[0])
    except (ValueError, TypeError, RecursionError):
        return {}
    return value if isinstance(value, dict) else {}


def _host_cap() -> Optional[int]:
    try:
        from .teams import _dispatch_kwargs

        cap = _dispatch_kwargs().get("max_in_progress")
        return int(cap) if cap else None
    except Exception:
        return None


# --- launch -------------------------------------------------------------------------------------

def _task_text(conn: Any, team: dict, task_id: str) -> str:
    try:
        context = kb().build_worker_context(conn, task_id)
    except Exception:
        task = kb().get_task(conn, task_id)
        context = (task.body or task.title) if task else ""
    from . import lanes

    context = lanes.localize(team, task_id, context)  # a lane works in its own worktree
    return (
        "你是 HaloWebUI 协作台里一个协作团队的成员，下面是你在共享任务板上的任务（含前置任务交接和用户留言）。\n"
        "直接完成它，不要再派发给别的代理或 runner。\n"
        "完成时，最终回答写清楚：做了什么、产出物在哪个文件、给后续成员的交接要点——这段会原样交给依赖你的成员。\n"
        "如果必须由用户决定才能继续，按 QUESTION: 协议停下（用户会在协作台里回答）。\n"
        "你没有 kanban_complete / kanban_comment / kanban_block 这些任务板工具，也不需要它们：下面说明里让你调用"
        "这些工具的地方，一律改为写进最终回答，协作台会据此更新任务板。\n\n"
        + context
    )


def step_settings(team: dict, task_id: str, runner: str) -> dict:
    """The model / effort a /work step set for *runner* ({} = the runner's own default; a fallback
    runner or one the user switched to runs with its own)."""
    name = member_of(team, task_id)
    # a model the user picked for this task when its quota ran out
    picked = ((((team.get("tasks") or {}).get(task_id) or {}).get("runner_model")) or {}).get(runner)
    for member in team.get("members") or []:
        if member.get("name") == name:
            settings = dict(((member.get("runner_settings") or {}).get(runner)) or {})
            return {**settings, "model": picked} if picked else settings
    return {"model": picked} if picked else {}


def _run_args(rn: Runner, settings: dict, tag: str) -> runner_registry.RunArgs:
    return runner_registry.run_args(rn.name, settings.get("model"), settings.get("effort"), scratch=TASK_DIR, tag=tag)


def _run_env(rn: Runner, args: runner_registry.RunArgs) -> dict:
    """What this run gets besides the unit's environment: its step's settings and the quota policy."""
    return {**args.env, **quota.run_env(rn.name, args.model)}


def _resume_text(conn: Any, task_id: str, run_row: int, earlier: dict, why: str = "") -> tuple[str, list]:
    """What a conversation that goes on after a quota pause (or after the user's stop) is told: how to pick
    up, and the user's notes it has not seen yet."""
    raw = earlier.get("delivered_comment_ids")
    seen = [i for i in raw if isinstance(i, int)] if isinstance(raw, list) else []
    notes = _undelivered_notes(conn, task_id, _int(earlier.get("launched_at")), seen)
    text = quota_holds.STOP_RESUME_TEXT if why == "stopped" else quota_holds.RESUME_TEXT
    if notes:
        text += "\n\n用户在这期间给你补充了说明，请一并按说明处理：\n" + "\n".join(
            f"- {redact(r[2], 2000, one_line=False)}" for r in notes)
    return text, [int(r[0]) for r in notes]


def launch(rn: Runner, slug: str, conn: Any, team: dict, task_id: str, *, previous_run: str = "",
           cwd: str = "", claimed: bool = False, resume: Optional[dict] = None) -> Optional[str]:
    """``claimed``: the caller already claimed the task (under the admission gate). ``resume``: the task
    goes on after a quota pause or a stop (``quota_holds.resume_of``), in the conversation it had when there is one."""
    if not claimed and kb().claim_task(conn, task_id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER) is None:
        return None
    run_row = conn.execute("SELECT current_run_id FROM tasks WHERE id = ?", (task_id,)).fetchone()[0]
    session = str((resume or {}).get("run_id") or "")
    if session and cwd and (was := _read_meta(rn, session).get("cwd")) and os.path.realpath(str(was)) != os.path.realpath(cwd):
        session = ""  # a conversation belongs to the directory it was in (this task's worktree changed)
    run_id = _next_answer_id(rn, session) if session else new_run_id()
    TASK_DIR.mkdir(parents=True, exist_ok=True)
    task_file = TASK_DIR / f"{slug}-{task_id}-{run_id}.md"
    notes: list = []
    if session:
        text, notes = _resume_text(conn, task_id, run_row, _run_meta(conn, (resume or {}).get("row")), str((resume or {}).get("why") or ""))
    else:
        text = _task_text(conn, team, task_id)
    task_file.write_text(text, encoding="utf-8")
    cwd = cwd or team.get("workspace") or "/root"
    Path(cwd).mkdir(parents=True, exist_ok=True)
    args = _run_args(rn, step_settings(team, task_id, rn.name), run_id)
    if session:
        argv = args.command([rn.script, "answer", session, "--task-file", str(task_file), *rn.extra_args,
                             *(["--run-id", run_id] if rn.answer_sets_id else [])])
    else:
        argv = args.command([rn.script, "run", "--cwd", cwd, "--task-file", str(task_file), "--run-id", run_id,
                             *rn.extra_args, "--no-vault-archive"])
    _set_run_meta(conn, run_row, {
        "runner": rn.name, "runner_run_id": run_id,
        "runner_runs": [{"run_id": run_id, "kind": "quota_resume", "parent": session} if session
                        else {"run_id": run_id, "kind": "launch"}],
        **({"resumed_run": session} if session else {}), **({"delivered_comment_ids": notes} if notes else {}),
        "runner_model": runner_registry.model_label(rn.name, model=args.model, effort=args.effort)[0],
        **({"runner_args": {k: v for k, v in (("model", args.model), ("effort", args.effort)) if v}}
           if args.model or args.effort else {}),
        "runner_phase": "starting", "launched_at": now(), "progress_seen": 0, "tool_events": 0,
        "interrupt_resumes": 0, **({"parent_runner_run_id": previous_run} if previous_run else {}),
    })
    ok, why = _launch(f"halo-team-{run_id}", argv, _run_env(rn, args))
    if resume:
        quota_holds.resumed(slug, task_id)  # used, whatever became of the start
    if not ok:
        _fail(rn, conn, task_id, run_row, f"{rn.fail_prefix}：启动失败（{why or '未知原因'}）", fail_kind="missing",
              slug=slug)
        return None
    append_event(conn, task_id, "halo_runner", {
        "phase": "continued" if session else "launched", "runner": rn.name, "runner_run_id": run_id,
        "text": f"{rn.name} 接着原来的会话继续（run {run_id}）" if session else f"{rn.name} 已启动（run {run_id}）"}, run_id=run_row)
    if notes:
        append_event(conn, task_id, "halo_comment_delivered", {"comment_ids": notes, "via": "runner_answer"}, run_id=run_row)
    return run_id


def _pause(rn: Runner, conn: Any, slug: str, task_id: str, run_row: Optional[int], limit: dict) -> bool:
    """Close the attempt because its runner is out of quota and leave the task to the user."""
    if run_row:
        _set_run_meta(conn, run_row, {"runner": rn.name, "runner_phase": "quota_hold", "fail_kind": "quota"})
    try:
        quota_holds.reset_recurrence(conn, task_id)
        close_preserving(conn, run_row, lambda: kb().block_task(conn, task_id, reason=quota_holds.block_text(rn.name, limit)))
    except Exception:
        logger.warning("halowebui-teams: could not pause %s", task_id, exc_info=True)
    task = kb().get_task(conn, task_id)
    if task is None or task.status != "blocked":
        return False
    runner_registry.mark_down(rn.name, "quota", quota_holds.reason_line({**limit, "runner": rn.name}), fail_kind="quota",
                              resume_at=quota.stamp(limit.get("reset_at")) or None)
    quota_holds.hold(slug, conn, task_id, rn.name, limit, phase="runtime", run_row=run_row)
    return True


def _fail(rn: Runner, conn: Any, task_id: str, run_row: Optional[int], reason: str, *, fail_kind: str = "",
          slug: str = "", window: str = "") -> None:
    """Close the attempt as failed. With *fail_kind* (the runner itself cannot work: missing /
    auth / quota / network) the task then moves on to the next runner of its chain — for quota only
    when the user set it so; otherwise it pauses and asks (``quota_holds``)."""
    if slug and (limit := quota_holds.limit_if_held(slug, conn, task_id, rn.name, reason.split("：", 1)[-1], fail_kind=fail_kind,
                                                    run_row=run_row, window=window)):
        _pause(rn, conn, slug, task_id, run_row, limit)
        return
    if run_row:
        _set_run_meta(conn, run_row, {"runner_phase": "failed", **({"fail_kind": fail_kind} if fail_kind else {})})
    append_event(conn, task_id, "halo_runner", {"phase": "failed", "runner": rn.name, "text": redact(reason, 600),
                                                 **({"fail_kind": fail_kind} if fail_kind else {})},
                 run_id=run_row)
    try:
        close_preserving(conn, run_row, lambda: kb().block_task(conn, task_id, reason=redact(reason, 400)))
    except Exception:
        logger.warning("halowebui-teams: could not block %s", task_id, exc_info=True)
        return
    if fail_kind and slug:
        why = f"{runner_registry.FAIL_KINDS.get(fail_kind, fail_kind)}：{reason.split('：', 1)[-1]}"
        fallback.reroute(slug, conn, task_id, rn.name, why, phase="runtime", fail_kind=fail_kind, run_row=run_row)


# --- follow -------------------------------------------------------------------------------------

def _run_chain(rn: Runner, run_id: str) -> list[tuple[str, dict]]:
    """Snapshot each automatic continuation in order, including an announced but not yet ready child."""
    chain, seen = [], set()
    family = "-".join(run_id.split("-")[:3]) + "-a"  # base id; continuations may be nested
    while True:
        meta = _read_meta(rn, run_id)
        chain.append((run_id, meta))
        seen.add(run_id)
        nxt = str(meta.get("auto_resume_run") or "")
        if (meta.get("auto_resume") != "started" or not _RUN_ID_RE.fullmatch(nxt)
                or not nxt.startswith(family) or nxt in seen):
            return chain
        run_id = nxt


def _effective_run(rn: Runner, run_id: str) -> tuple[str, dict]:
    return _run_chain(rn, run_id)[-1]


def _copy_progress(rn: Runner, conn: Any, task_id: str, run_row: int, rmeta: dict, runner_run: str,
                   *, final: bool = False) -> dict:
    """Follow an append-only, newline-delimited progress log; don't reread old bytes on each tick."""
    written = int(rmeta.get("tool_events") or 0)
    if written >= MAX_PROGRESS_EVENTS:
        return {}
    path = rn.runs_root / runner_run / "progress.log"
    seen_key, cursor_key = f"progress_seen:{runner_run}", f"progress_cursor:{runner_run}"
    seen = int(rmeta.get(seen_key) or 0)  # legacy installs persisted only the number of lines consumed
    cursor = rmeta.get(cursor_key) or {}
    events = []
    try:
        with path.open("rb") as handle:
            st = os.fstat(handle.fileno())
            file_id = [st.st_dev, st.st_ino]
            offset = cursor.get("offset", 0)
            lines = cursor.get("lines", 0)
            skipping = cursor.get("skipping", False)
            if cursor and (cursor.get("file") != file_id or st.st_size < offset):
                offset, lines, seen, skipping = 0, 0, 0, False
            handle.seek(offset)
            # A completed run has no next tick: drain the remaining snapshot in bounded chunks.
            end = st.st_size if final else min(st.st_size, offset + PROGRESS_POLL_BYTES)
            while offset < end and written + len(events) < MAX_PROGRESS_EVENTS:
                raw = handle.readline(min(end - offset, PROGRESS_LINE_BYTES + 1))
                if not raw:  # truncated after fstat
                    break
                complete = raw.endswith(b"\n")
                if skipping:  # the first piece of this oversized line has already been counted
                    offset += len(raw)
                    skipping = not complete
                    continue
                oversized = len(raw) > PROGRESS_LINE_BYTES and not complete
                if not complete and not oversized and not (final and offset + len(raw) == st.st_size):
                    break  # wait for the whole line, including a possibly split UTF-8 character
                # Keep splitlines semantics for old CR/Unicode-separated records and old line counters.
                for line in raw.decode("utf-8", "replace").splitlines():
                    if lines >= seen and written + len(events) < MAX_PROGRESS_EVENTS:
                        match = _PROGRESS_TOOL_RE.match(line)
                        if match:
                            # Never show a partial secret/token just because its line exceeded the bound.
                            preview = "（超长参数已省略）" if oversized else redact(match.group(4), 160)
                            events.append({"name": match.group(3).strip()[:60], "preview": preview,
                                           "runner_run_id": runner_run})
                    lines += 1
                offset += len(raw)
                skipping = oversized
    except OSError:
        return {}
    next_cursor = {"file": file_id, "offset": offset, "lines": lines, "skipping": skipping}
    if next_cursor == cursor:
        return {}
    for event in events:
        append_event(conn, task_id, "halo_tool", event, run_id=run_row)
    return {cursor_key: next_cursor, seen_key: max(seen, lines), "tool_events": written + len(events)}


def _final_answer(rn: Runner, runner_run: str) -> str:
    try:
        data = json.loads((rn.runs_root / runner_run / "result.json").read_text(encoding="utf-8"))
        text = data.get("result") or data.get("answer") or data.get("response") or ""
        if text:
            return str(text)
    except (OSError, ValueError, AttributeError):
        pass
    try:
        return (rn.runs_root / runner_run / "result.md").read_text(encoding="utf-8")
    except OSError:
        return ""


def _question_text(answer: str) -> str:
    idx = answer.rfind("QUESTION:")
    return answer[idx:].strip() if idx >= 0 else answer.strip()[-1200:]


def _undelivered_notes(conn: Any, task_id: str, since_ts: int, delivered: list) -> list:
    rows = conn.execute(
        "SELECT id, author, body, created_at FROM task_comments WHERE task_id = ? AND created_at >= ? ORDER BY id",
        (task_id, since_ts),
    ).fetchall()
    return [r for r in rows if str(r[1] or "").startswith("user:") and int(r[0]) not in set(delivered)]


def _runs(rmeta: dict) -> list:
    """The claim's run chain; a field of the wrong shape counts as empty (never raise after a start)."""
    chain = rmeta.get("runner_runs")
    return [r for r in chain if isinstance(r, dict)] if isinstance(chain, list) else []


def _int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _unit_up(unit: str) -> bool:
    """The transient unit of a start is up (its run directory may not be there yet)."""
    if _launcher["fn"] is not None:
        return False
    env = dict(os.environ)
    env.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
    env.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path={env['XDG_RUNTIME_DIR']}/bus")
    try:
        proc = subprocess.run(["systemctl", "--user", "show", "-p", "ActiveState", "--value", f"{unit}.service"],
                              env=env, capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.SubprocessError):
        return False
    return proc.stdout.strip() in ("active", "activating", "reloading")


def _came_up(rn: Runner, unit: str, run_id: str, why: str) -> bool:
    """A start reported as failed that ran after all: its run directory is there, or (systemd-run
    timed out) its unit is up. Never start the same session twice."""
    if (rn.runs_root / run_id).exists():
        return True
    return why == "TimeoutExpired" and _unit_up(unit)


_RESTART_CLEAR = {"restart_pending": None, "restart_pending_at": None, "restart_batch": None,
                  "restart_kind": None, "restart_launch_failed": None}


def _answer(rn: Runner, conn: Any, task_id: str, run_row: int, rmeta: dict, runner_run: str, text: str,
            kind: str, ids: list, since: int = 0) -> tuple[Optional[str], str]:
    """Go on with the same session as the next ``<id>-aN``: ``(run id, "")`` once started, else
    ``(None, why)`` when it surely did not start (its preparation or its launch failed). The start is
    journaled first (``restart_pending`` with the note batch *ids*): when recording it fails after the
    start, the next try takes that run over instead of starting the session again. *since*: when the
    batch was looked up (before it was read), the next lookup's start. Use through _restart (its
    slot, retries and backoff)."""
    try:  # nothing has started yet: any error here is a failed start (slot back, backoff, tries)
        next_id = _next_answer_id(rn, runner_run)
        TASK_DIR.mkdir(parents=True, exist_ok=True)
        task_file = TASK_DIR / f"answer-{next_id}.md"
        task_file.write_text(text, encoding="utf-8")
        argv = [rn.script, "answer", runner_run, "--task-file", str(task_file), *rn.extra_args]
        if rn.answer_sets_id:
            argv += ["--run-id", next_id]
        # the same session goes on with the model / effort it started with
        settings = rmeta.get("runner_args")
        args = _run_args(rn, settings if isinstance(settings, dict) else {}, next_id)
        unit = f"halo-team-{next_id}"
        command = args.command(argv)
        env = _run_env(rn, args)
        rmeta = _set_run_meta(conn, run_row, {**_RESTART_CLEAR, "restart_pending": next_id,
                                              "restart_pending_at": min(since or now(), now()),
                                              "restart_batch": list(ids), "restart_kind": kind})
    except Exception as exc:  # noqa: BLE001
        logger.warning("halowebui-teams: preparing the %s of %s failed", kind, runner_run, exc_info=True)
        return None, f"续跑准备失败（{type(exc).__name__}）"
    try:
        ok, why = _launch(unit, command, env)
    except Exception as exc:  # noqa: BLE001 — unknown whether it started: look for it like a timeout
        logger.warning("halowebui-teams: launching %s raised", next_id, exc_info=True)
        ok, why = _came_up(rn, unit, next_id, "TimeoutExpired"), type(exc).__name__
    if not ok and not _came_up(rn, unit, next_id, why):
        logger.warning("halowebui-teams: answer launch failed for %s: %s", runner_run, why)
        try:  # its directory may still show up late (taken over then); no unit to wait for
            _set_run_meta(conn, run_row, {"restart_launch_failed": True})
        except Exception:  # noqa: BLE001
            logger.warning("halowebui-teams: could not note the failed start of %s", next_id, exc_info=True)
        return None, why or "未知原因"
    try:
        _record_answer(rn, conn, task_id, run_row, rmeta, runner_run, next_id)
    except Exception:  # noqa: BLE001 — it runs: the next poll takes it over from restart_pending
        logger.warning("halowebui-teams: started %s but could not record it yet", next_id, exc_info=True)
    return next_id, ""


def _record_answer(rn: Runner, conn: Any, task_id: str, run_row: int, rmeta: dict, runner_run: str,
                   next_id: str, kind: str = "answer", ids: list = ()) -> None:
    """Record a started continuation from its journal (``restart_*``): the run chain, the note batch
    it carried as delivered (only that batch), and a resume as used, in one write. *kind* / *ids*
    stand in for a journal written before batches were journaled."""
    if rmeta.get("restart_kind"):
        kind = str(rmeta.get("restart_kind"))
        raw = rmeta.get("restart_batch")
    else:
        raw = list(ids)
    ids = [i for i in raw if isinstance(i, int)] if isinstance(raw, list) else []
    raw = rmeta.get("delivered_comment_ids")
    delivered = [i for i in raw if isinstance(i, int)] if isinstance(raw, list) else []
    runs = _runs(rmeta) + [{"run_id": next_id, "kind": kind, "parent": runner_run}]
    # notes are looked up from launched_at on: from just before this batch was read, so a note written
    # meanwhile (or while the start was pending) is still delivered later (delivered ids skip the rest);
    # its run dir's grace (runner_meta_wait_since) runs from now: the journal may have waited on the lock
    updates = {**_RESTART_CLEAR, "runner_run_id": next_id, "runner_runs": runs, "runner_phase": "starting",
               "launched_at": _int(rmeta.get("restart_pending_at")) or now(), "question": None,
               "restart_failures": 0, "restart_retry_at": None, "runner_meta_wait_since": now()}
    if ids:
        updates["delivered_comment_ids"] = delivered + [i for i in ids if i not in delivered]
    if kind == "resume":
        updates["interrupt_resumes"] = _int(rmeta.get("interrupt_resumes")) + 1
    _set_run_meta(conn, run_row, updates)
    append_event(conn, task_id, "halo_runner", {
        "phase": "answered" if kind == "answer" else "continued", "runner": rn.name, "runner_run_id": next_id,
        "text": {"answer": f"已把你的说明交给 {rn.name}，同一会话续跑（run {next_id}）",
                 "notes": f"{rn.name} 这一轮结束，带着你的补充说明续跑同一会话（run {next_id}）",
                 "resume": f"runner 被打断，已在同一会话里接着跑（run {next_id}）"}.get(kind, f"续跑 run {next_id}")},
        run_id=run_row)
    if ids:
        append_event(conn, task_id, "halo_comment_delivered", {"comment_ids": ids, "via": "runner_answer"},
                     run_id=run_row)


_RESTART_WHAT = {"notes": "补充说明", "answer": "回答", "resume": "中断后续跑"}


def _restart(rn: Runner, slug: str, conn: Any, task: Any, run_row: int, rmeta: dict, runner_run: str, text: str,
             kind: str, ids: list = (), since: int = 0) -> Optional[str]:
    """Continue a claimed task's session (notes after a success, an answer, a resume after an
    interruption) carrying the user notes *ids* (looked up at *since*): the run id once started (the
    notes then count as delivered); None while it waits for a slot, the board's write lock or its
    retry time, after a failed start (claim and notes kept, the slot given back) and once
    RESTART_TRIES starts in a row failed (the task then fails with the reason). The slot it is
    granted is held until the start has an outcome, however long that takes; then given back at
    once if it surely did not start, else counted until its run shows (capacity._restarts)."""
    key = f"{slug}:{task.id}"
    pending = str(rmeta.get("restart_pending") or "")
    if pending.startswith(runner_run + "-a") and _RUN_ID_RE.fullmatch(pending):
        if (rn.runs_root / pending).exists():  # it came up late: the batch it carried, not today's notes
            _record_answer(rn, conn, task.id, run_row, rmeta, runner_run, pending, kind, list(ids))
            return pending
        if not rmeta.get("restart_launch_failed") and (
                now() - _int(rmeta.get("restart_pending_at")) <= LAUNCH_GRACE or _unit_up(f"halo-team-{pending}")):
            # started (or maybe started) and not recorded: wait for its directory, never start it twice
            kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
            return None
    if now() < _int(rmeta.get("restart_retry_at")):
        kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
        return None
    # Its journal (restart_pending) is written before the start: when another writer holds the board
    # it would wait there holding the slot. Try the lock briefly first; taken: next round, asking nothing.
    if capacity.write_probe(slug) is None:
        return None
    # This attempt already owns a claim. Keep it and its notes when running processes (of all kinds,
    # or of its own kind) fill the budget; claims idle like this one don't count against each other.
    with capacity.gate():
        granted = capacity.restart_room(key, rn.name, MAX_CONCURRENT)
    if not granted:
        kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
        return None
    started = None  # unknown until _answer returns (it does not raise; if it ever did: counted on)
    try:
        next_id, why = _answer(rn, conn, task.id, run_row, rmeta, runner_run, text, kind, list(ids), since)
        started = bool(next_id)
    finally:  # surely not started: the slot back now; started or unknown: RESTART_GRACE from now
        if started is False:
            capacity.forget_restart(key)
        else:
            capacity.restart_started(key)
    if next_id:
        return next_id
    tries = _int(rmeta.get("restart_failures")) + 1
    if tries >= RESTART_TRIES:
        _fail(rn, conn, task.id, run_row,
              f"{rn.fail_prefix}：{_RESTART_WHAT.get(kind, '续跑')}连续 {tries} 次没能交给它继续（{redact(why, 200)}）")
        return None
    _set_run_meta(conn, run_row, {"restart_failures": tries, "restart_retry_at": now() + RESTART_RETRY})
    kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
    return None


def _quota_intent(slug: str, tid: str, previous: Optional[dict], new: Optional[dict]) -> bool:
    """Journal the exact attempt before its external stop; don't erase a newer decision."""
    changed = False

    def mutate(team: dict) -> None:
        nonlocal changed
        entry = (team.get("tasks") or {}).get(tid)
        if entry is None or entry.get("quota_stop") != previous:
            return
        if new is None:
            entry.pop("quota_stop", None)
        else:
            entry["quota_stop"] = new
        changed = True

    update_team(slug, mutate)
    return changed


def _owns_quota_run(conn: Any, intent: dict) -> bool:
    task = kb().get_task(conn, intent["task_id"])
    return bool(task and task.status == "running" and task.claim_lock == CLAIMER
                and task.assignee == intent["runner"] and task.current_run_id == intent["attempt"]
                and _run_meta(conn, intent["attempt"]).get("runner_run_id") == intent["run_id"])


def _finish_quota_stop(slug: str, conn: Any, intent: dict, *, close: bool = True) -> None:
    """The stop receipt survives a crash between blocking the attempt and recording the switch."""
    tid, attempt, name = intent["task_id"], intent["attempt"], intent["runner"]
    rn = RUNNERS[name]
    reason = f"{rn.fail_prefix}：额度用完，要到 {intent['resume_at'] or '很久以后'} 才能续跑"

    def entry() -> dict:
        return ((read_team(slug) or {}).get("tasks") or {}).get(tid) or {}

    def handed_off(current: dict) -> bool:
        return bool(current.get("pending_fallback") or current.get("quota_row") == attempt or any(
            s.get("run_row") == attempt and s.get("phase") == "runtime" for s in current.get("trail") or []))

    if entry().get("quota_stop") != intent:
        return
    if close and _owns_quota_run(conn, intent):
        kb().heartbeat_claim(conn, tid, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
        # Don't repeat a stop call here or emit a failure event for a no-op block.
        limit = quota_holds.limit_if_held(slug, conn, tid, name, reason.split("：", 1)[-1], run_row=attempt,
                                          window=intent.get("window") or "")
        if limit:
            if _pause(rn, conn, slug, tid, attempt, limit):
                _quota_intent(slug, tid, intent, None)
            return
        try:
            close_preserving(conn, attempt, lambda: kb().block_task(conn, tid, reason=redact(reason, 400)))
        except Exception:
            logger.warning("halowebui-teams: quota block not confirmed for %s", tid, exc_info=True)
    task = kb().get_task(conn, tid)
    if task and task.status == "running" and task.current_run_id == attempt and task.assignee == name:
        return  # Blocking was not confirmed: leave the journal for the next poll.
    if (task and task.status == "blocked" and not task.claim_lock and task.assignee == name
            and fallback._attempt(conn, tid) == attempt and not handed_off(entry())):
        with kbc().write_txn(conn, allow_nested=True):
            if _run_meta(conn, attempt).get("fail_kind") != "quota":
                _set_run_meta(conn, attempt, {"runner_phase": "failed", "fail_kind": "quota",
                                             "runner": name, "runner_run_id": intent["run_id"]})
                append_event(conn, tid, "halo_runner", {"phase": "failed", "runner": name, "text": reason,
                                                         "fail_kind": "quota"}, run_id=attempt)
        why = f"{runner_registry.FAIL_KINDS['quota']}：{reason.split('：', 1)[-1]}"
        fallback.reroute(slug, conn, tid, name, why, phase="runtime", fail_kind="quota", run_row=attempt)
        if not handed_off(entry()):
            return  # No handoff or explicit no-backup decision has been durably recorded.
    _quota_intent(slug, tid, intent, None)


def _reconcile_quota_stop(rn: Runner, slug: str, conn: Any, intent: dict, meta: dict) -> bool:
    """Return False only for a genuine alternative outcome to process via the normal follow path."""
    if not _owns_quota_run(conn, intent):
        return True
    tid, run_id = intent["task_id"], intent["run_id"]
    kb().heartbeat_claim(conn, tid, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
    status, auto = meta.get("status"), meta.get("auto_resume")
    if intent.get("confirmed"):
        if _quota_stopped(meta):
            _finish_quota_stop(slug, conn, intent)
            return True
        # A newer observation contradicts the saved receipt; don't close a live attempt on replay.
        pending = {k: v for k, v in intent.items() if k != "confirmed"}
        if not _quota_intent(slug, tid, intent, pending):
            return True
        intent = pending
    if _quota_stopped(meta):
        confirmed = True
    elif auto == "scheduled" and status not in ("running", "success", "question"):
        confirmed = _stop_runner_run(rn, run_id)
    elif (auto not in ("scheduled", "started") and not _pid_alive(meta.get("auto_resume_pid"))
          and not _pid_alive(meta.get("runner_pid")) and status in ("success", "question", "error", "no_result", "quota_blocked", "interrupted")):
        # A different terminal result won the race. Don't relabel it as our requested stop.
        return not _quota_intent(slug, tid, intent, None)
    else:
        return True  # Still running, metadata missing, or a continuation is starting.
    if confirmed:
        receipt = {**intent, "confirmed": True}
        if _quota_intent(slug, tid, intent, receipt):
            _finish_quota_stop(slug, conn, receipt)
    return True


def follow(rn: Runner, slug: str, conn: Any, team: dict, task: Any) -> None:
    run_row = task.current_run_id
    rmeta = _run_meta(conn, run_row)
    runner_run = str(rmeta.get("runner_run_id") or "")
    if not runner_run:
        # Claimed by us but nothing recorded (crash between claim and launch): retry the launch.
        if task.claim_lock == CLAIMER and now() - int(task.started_at or now()) > LAUNCH_GRACE:
            _fail(rn, conn, task.id, run_row, f"{rn.fail_prefix}：认领后没有启动记录")
        return
    chain = _run_chain(rn, runner_run)
    if team.get("state") != "stopped" and _changed_model(rn, slug, conn, task, run_row, chain):
        return
    for child, child_meta in chain[1:]:
        # The previous poll may have left a budget-limited backlog. No later tick will visit this
        # parent after promotion, so finish its snapshot before moving on to the next segment.
        drained = _copy_progress(rn, conn, task.id, run_row, rmeta, runner_run, final=True)
        runs = _runs(rmeta)
        if not any(r.get("run_id") == child for r in runs):
            runs.append({"run_id": child, "kind": "auto_continue", "parent": runner_run})
        rmeta = _set_run_meta(conn, run_row, {
            **drained, "runner_run_id": child, "runner_runs": runs, "runner_phase": "running" if child_meta else "starting",
            "resume_at": None, "runner_meta_wait_since": None if child_meta else now(),
        })
        append_event(conn, task.id, "halo_runner", {"phase": "continued", "runner": rn.name, "runner_run_id": child,
                                                     "text": f"runner 自动续跑同一会话（run {child}）"}, run_id=run_row)
        runner_run = child
    live_id, meta = chain[-1]
    intent = ((team.get("tasks") or {}).get(task.id) or {}).get("quota_stop")
    if intent and (intent["task_id"], intent["attempt"], intent["runner"], intent["run_id"]) != (
            task.id, run_row, rn.name, live_id):
        # An independently resumed child/new attempt is not the target. Follow its own state.
        _quota_intent(slug, task.id, intent, None)
        intent = None
    if not meta:
        if intent:
            kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
            return  # Missing or partially written metadata is not a stop receipt.
        # A continuation's metadata can appear after the parent's "started" marker. Its grace
        # starts at discovery, not the original claim; keep launched_at for pending user notes.
        # No valid start (missing, not a number, in the future): the grace starts now, once.
        wait_since = _int(rmeta.get("runner_meta_wait_since")) or _int(rmeta.get("launched_at"))
        if not 0 < wait_since <= now():
            _set_run_meta(conn, run_row, {"runner_meta_wait_since": now()})
            kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
            return
        if now() - wait_since > LAUNCH_GRACE:
            _fail(rn, conn, task.id, run_row, f"{rn.fail_prefix}：run {runner_run} 没有生成运行目录", fail_kind="missing",
                  slug=slug)
        else:
            kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
        return
    status = str(meta.get("status") or "")
    alive = capacity.run_alive(sys.modules[__name__], rn, runner_run, meta, rmeta, _live_scopes(meta), now(),
                               lambda: _unit_up(f"halo-team-{runner_run}"))
    updates = _copy_progress(rn, conn, task.id, run_row, rmeta, runner_run, final=not alive)
    if rmeta.get("runner_meta_wait_since") is not None:
        updates["runner_meta_wait_since"] = None
    if not rmeta.get("runner_model_final"):  # the model the run reports (Claude: its first event)
        started = rmeta.get("runner_args") or {}
        label, final = runner_registry.model_label(rn.name, rn.runs_root / runner_run, model=started.get("model") or "",
                                                   effort=started.get("effort") or "")
        if label and (final or label != rmeta.get("runner_model")):
            updates = {**(updates or {}), "runner_model": label, "runner_model_final": final}
    if updates:
        rmeta = _set_run_meta(conn, run_row, updates)
    auto = str(meta.get("auto_resume") or "")
    if team.get("state") == "stopped":
        return
    if intent and _reconcile_quota_stop(rn, slug, conn, intent, meta):
        return
    if status in ("running", "starting", ""):  # the inventory's rule (capacity.run_alive)
        if alive:
            kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
            if status == "running" and rmeta.get("runner_phase") != "running":
                _set_run_meta(conn, run_row, {"runner_phase": "running", "question": None})
            return
        status = "interrupted"
    if auto == "scheduled":
        if _pid_alive(meta.get("auto_resume_pid")) and _must_not_wait(meta):
            intent = {"task_id": task.id, "attempt": run_row, "runner": rn.name, "run_id": live_id,
                      "resume_at": redact(meta.get("auto_resume_at"), 80),
                      **({"window": "model"} if meta.get("failure_kind") == "model_limit" else {})}
            if _quota_intent(slug, task.id, None, intent):
                _reconcile_quota_stop(rn, slug, conn, intent, meta)
            return
        kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
        if _pid_alive(meta.get("auto_resume_pid")):
            if rmeta.get("runner_phase") != "quota_wait":
                resume_at = str(meta.get("auto_resume_at") or "")
                _set_run_meta(conn, run_row, {"runner_phase": "quota_wait", "resume_at": resume_at})
                kind = str(meta.get("failure_kind") or "")
                why = "额度用完" if quota.is_quota_kind(kind) else ("达到轮数上限" if "turn" in kind else "暂时中断")
                append_event(conn, task.id, "halo_runner", {
                    "phase": "quota_wait", "runner": rn.name, "runner_run_id": runner_run, "resume_at": resume_at,
                    "status": status, "text": f"{rn.name} {why}，runner 会在 {resume_at or '重置后'} 自动续跑同一会话（不是失败）"},
                    run_id=run_row)
            return
        status = "interrupted"  # the waiting runner died (reboot): resume it ourselves below
    if not rmeta.get("restart_pending"):
        # the recorded run has ended and no start of ours is pending: a continuation granted for this
        # claim is over (it may have started and ended between two inventories), its slot is free
        capacity.forget_restart(f"{slug}:{task.id}")
    if status == "quota_blocked":
        reason = redact(_final_answer(rn, runner_run) or "额度预检没有通过", 200)
        _fail(rn, conn, task.id, run_row, f"{rn.fail_prefix}：额度不足，没有启动（{reason}）", fail_kind="quota", slug=slug)
        return
    if status not in ("success", "question", "stopped") and quota.is_quota_kind(meta.get("failure_kind")):
        # (offiagy ends such a run as a timeout: what stopped it is what counts)
        text = runner_registry.run_failure_text(runner_registry.BY_NAME[rn.name], rn.runs_root / runner_run)
        _fail(rn, conn, task.id, run_row, f"{rn.fail_prefix}：{runner_registry.failure_line(text) or '额度用完'}", fail_kind="quota",
              slug=slug, window="model" if meta.get("failure_kind") == "model_limit" else "")
        return
    raw = rmeta.get("delivered_comment_ids")
    delivered = [i for i in raw if isinstance(i, int)] if isinstance(raw, list) else []

    taken = now()  # before the notes are read: the next lookup starts here (see _record_answer)
    if status == "success":
        notes = _undelivered_notes(conn, task.id, _int(rmeta.get("launched_at")), delivered)
        if notes:
            # Not started yet: the notes stay undelivered and the claim stays, never complete on
            # the old answer (_restart ends the task after RESTART_TRIES failed starts).
            text = "用户在协作台给你补充了说明，请按说明继续，完成后同样在最终回答里写交接摘要：\n" + "\n".join(
                f"- {redact(r[2], 2000, one_line=False)}" for r in notes)
            _restart(rn, slug, conn, task, run_row, rmeta, runner_run, text, "notes", [int(r[0]) for r in notes], taken)
            return
        answer = _final_answer(rn, runner_run)
        from . import lanes

        if unmerged := lanes.check_merge(slug, team, task.id):
            _fail(rn, conn, task.id, run_row, f"{rn.fail_prefix}：{unmerged}")
            return
        summary = redact(answer, 1500, one_line=False)
        final = _set_run_meta(conn, run_row, {"runner_phase": "done"})
        kb().complete_task(conn, task.id, result=redact(answer, 60000, one_line=False), summary=summary,
                           metadata=final)
        return
    if status == "question":
        kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
        if rmeta.get("runner_phase") != "question":
            question = _question_text(_final_answer(rn, runner_run))
            _set_run_meta(conn, run_row, {"runner_phase": "question", "question": redact(question, 4000, one_line=False),
                                          "question_at": now()})
            append_event(conn, task.id, "halo_runner", {"phase": "question", "runner": rn.name,
                                                         "runner_run_id": runner_run,
                                                         "text": redact(question, 4000, one_line=False)}, run_id=run_row)
            return
        notes = _undelivered_notes(conn, task.id, _int(rmeta.get("question_at")), delivered)
        if notes:
            text = "\n\n".join(redact(r[2], 4000, one_line=False) for r in notes)
            _restart(rn, slug, conn, task, run_row, rmeta, runner_run, text, "answer", [int(r[0]) for r in notes], taken)
        return
    if status == "stopped":
        _fail(rn, conn, task.id, run_row, f"{rn.fail_prefix}：{rn.name} 运行 {runner_run} 被停止")
        return
    if status in ("error", "no_result"):
        text = runner_registry.run_failure_text(runner_registry.BY_NAME[rn.name], rn.runs_root / runner_run)
        if rmeta.get("resumed_run") and (meta.get("failure_kind") == "session_rebound" or _SESSION_GONE.search(text[:600])):
            _start_over(rn, slug, conn, task.id, run_row, failure=runner_registry.failure_line(text))
            return
        kind = runner_registry.classify_failure(text, meta.get("failure_kind"), status)
        if kind:
            _fail(rn, conn, task.id, run_row, f"{rn.fail_prefix}：{runner_registry.failure_line(text) or status}",
                  fail_kind=kind, slug=slug)
            return
    if status == "interrupted" and _int(rmeta.get("interrupt_resumes")) < INTERRUPT_RESUMES and meta.get("session_id"):
        # notes written since this run started (also while the resume waited for a slot) go with it
        notes = _undelivered_notes(conn, task.id, _int(rmeta.get("launched_at")), delivered)
        text = "你上一轮被打断了（runner 进程意外退出或本机重启）。请检查已完成的部分，接着把任务做完。"
        if notes:
            text += "\n\n用户在这期间给你补充了说明，请一并按说明处理，完成后同样在最终回答里写交接摘要：\n" + "\n".join(
                f"- {redact(r[2], 2000, one_line=False)}" for r in notes)
        _restart(rn, slug, conn, task, run_row, rmeta, runner_run, text, "resume", [int(r[0]) for r in notes], taken)
        return
    _fail(rn, conn, task.id, run_row, f"{rn.fail_prefix}：run {runner_run} 状态 {status or '未知'}")


def _live_scopes(meta: dict) -> set:
    """Live runner scopes, read only for a run that names a scope and has no pid to go by."""
    if meta.get("runner_pid") or not meta.get("scope_unit"):
        return set()
    try:
        return capacity.live_scopes()
    except (OSError, ValueError, StopIteration):
        return set()


# A conversation that cannot go on after a quota pause (its account changed, or it was never stored).
_SESSION_GONE = re.compile(r"No conversation found|session.{0,40}(not found|does not exist|expired)|绑定另外的|no rollout found|"
                           r"thread.{0,20}not found", re.I)


def _start_over(rn: Runner, slug: str, conn: Any, task_id: str, run_row: int, *, failure: str) -> None:
    """The user's wait / retry goes on with a new conversation of the same runner: it starts from a
    handover, not from nothing."""
    from . import handoff

    team = read_team(slug) or {}
    _set_run_meta(conn, run_row, {"runner_phase": "failed", "session_lost": True})
    append_event(conn, task_id, "halo_runner", {"phase": "session_lost", "runner": rn.name, "text":
                 f"原来的会话续不上了（{redact(failure, 160) or '会话不存在'}），改由 {rn.name} 开新会话，按交接摘要接着做"}, run_id=run_row)
    path = handoff.write(slug, conn, team, task_id, taken_from=rn.name, given_to=rn.name, why="原来的会话续不上", row=run_row)
    quota_holds.reset_recurrence(conn, task_id)
    close_preserving(conn, run_row, lambda: kb().block_task(conn, task_id, reason="原会话续不上，改开新会话接着做"))
    if path:
        update_team(slug, lambda rec: rec["tasks"][task_id].update(
            handoff={"path": path, "from": rn.name, "to": rn.name, "at": now()}))
    kb().unblock_task(conn, task_id)


def _must_not_wait(meta: dict) -> bool:
    """A run parked for its account's reset although the user decides about that."""
    if quota.is_quota_kind(meta.get("failure_kind")):
        return quota.pauses("model" if meta.get("failure_kind") == "model_limit" else "") or _wait_too_long(meta)
    return _wait_too_long(meta)


def _changed_model(rn: Runner, slug: str, conn: Any, task: Any, run_row: int, chain: list) -> bool:
    """A runner that went on with another model after a limit although that is switched off: stopped, and
    the task paused. (``run_env`` keeps it from happening; a script that does not know it is caught here.)"""
    model = next((m for _run, meta in chain if (m := quota.changed_model(meta))), "")
    if not model or not quota.pauses("model"):
        return False
    live_id, meta = chain[-1]
    kb().heartbeat_claim(conn, task.id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER)
    if meta.get("status") in ("success", "question"):
        return False  # it is done already: its work counts
    if not _quota_stopped(meta) and (meta.get("status") in ("running", "starting", None, "") or meta.get("auto_resume") == "scheduled"):
        if not meta or not _stop_live(rn, live_id, meta):
            return True  # not confirmed: next tick
    _fail(rn, conn, task.id, run_row, f"{rn.fail_prefix}：原来的模型额度用完，runner 自己换成了 {model}，已停下", fail_kind="quota",
          slug=slug, window="model")
    return True


def _stop_live(rn: Runner, run_id: str, meta: dict) -> bool:
    """Stop one running run and confirm it."""
    try:
        from gateway.runner_dispatch import stop_run

        asyncio.run(asyncio.wait_for(stop_run({**meta, "run_id": run_id, "_agent": rn.name, "_dir": str(rn.runs_root / run_id)},
                                              stopped_by="HaloWebUI 协作台（额度受限，等你决定）"), timeout=10))
        live_id, after = _effective_run(rn, run_id)
        return live_id == run_id and _quota_stopped(after)
    except Exception:
        logger.warning("halowebui-teams: stop %s not confirmed", run_id, exc_info=True)
        return False


def _wait_too_long(meta: dict) -> bool:
    """A quota wait that ends later than the allowed wait moves the task to the next runner."""
    resume = runner_registry._iso_or_text_ts(meta.get("auto_resume_at"))
    if resume is None:
        return False
    return resume - time.time() > runner_registry.quota_wait_max()


def _quota_stopped(meta: dict) -> bool:
    return (meta.get("status") == "stopped" and meta.get("auto_resume") not in ("scheduled", "started")
            and not _pid_alive(meta.get("auto_resume_pid")) and not _pid_alive(meta.get("runner_pid")))


def _stop_runner_run(rn: Runner, run_id: str) -> bool:
    """Confirm this exact suspended run cannot resume before freeing its board claim."""
    try:
        from gateway.runner_dispatch import stop_run

        live_id, meta = _effective_run(rn, run_id)
        if live_id != run_id or meta.get("auto_resume") != "scheduled" or meta.get("status") in (
                "success", "question", "running"):
            return live_id == run_id and _quota_stopped(meta)
        why = asyncio.run(asyncio.wait_for(stop_run(
            {**meta, "run_id": run_id, "_agent": rn.name, "_dir": str(rn.runs_root / run_id)},
            stopped_by="HaloWebUI 协作台（改用下一个执行来源）"), timeout=10))
        if not why:
            live_id, after = _effective_run(rn, run_id)
            return live_id == run_id and _quota_stopped(after)
    except Exception:
        logger.warning("halowebui-teams: stop %s not confirmed", run_id, exc_info=True)
    return False


# --- board tick / stop --------------------------------------------------------------------------

def tick_board(slug: str, team: dict) -> None:
    with dispatch_gate(slug):
        # A tick may have read the old board before the stop acquired the gate.
        team = read_team(slug) or team
        if team.get("state") != "stopped":
            _tick_board(slug, team)


def _tick_board(slug: str, team: dict) -> None:
    held = fallback.reconcile_pending(slug, team)
    fallback.hold_native_quota(slug, team)
    fallback.reroute_native_work(slug, team)
    with board_conn(slug) as conn:
        # Recovery also covers a crash after the old claim closed, when follow() no longer sees it.
        for tid, entry in (team.get("tasks") or {}).items():
            intent = entry.get("quota_stop") or {}
            if intent.get("confirmed") and intent.get("task_id") == tid:
                _finish_quota_stop(slug, conn, intent, close=False)
        running = conn.execute(
            "SELECT id, assignee FROM tasks WHERE status = 'running' AND assignee IN " + _ASSIGNEES_SQL
        ).fetchall()
        for task_id, assignee in running:
            try:  # one task's broken record must not stop the others' follow-up and claim renewal
                task = kb().get_task(conn, task_id)
                if task is not None and task.claim_lock == CLAIMER:
                    follow(RUNNERS[assignee], slug, conn, team, task)
            except Exception:  # noqa: BLE001
                logger.warning("halowebui-teams: follow-up of %s on %s failed", task_id, slug, exc_info=True)
    if team.get("archived") or team.get("state") != "running":
        return
    from . import lanes, review_loop

    try:  # a review that just finished: settle the rounds after a pass, add the next one after a fail
        review_loop.tick_board(slug, team)
    except Exception:
        logger.warning("halowebui-teams: review loop failed for %s", slug, exc_info=True)
    try:  # backend and frontend side by side: merge the pair that is done, open the next one
        lanes.tick_board(slug, read_team(slug) or team)
    except Exception:
        logger.warning("halowebui-teams: parallel steps failed for %s", slug, exc_info=True)
    with board_conn(slug) as conn:
        ready = conn.execute(
            "SELECT id, assignee FROM tasks WHERE status = 'ready' AND assignee IN " + _ASSIGNEES_SQL
            + " AND claim_lock IS NULL ORDER BY priority DESC, created_at"
        ).fetchall()
    if not ready:
        return
    # A failure in follow() above may have created a new pending handoff in this tick.
    fresh = read_team(slug) or team
    held.update(tid for tid, entry in (fresh.get("tasks") or {}).items() if entry.get("pending_fallback"))
    if not capacity.controller.read().heavy:
        return
    for task_id, assignee in ready:
        if task_id in held:
            continue
        info = runner_registry.check([assignee]).get(assignee) or {}
        with board_conn(slug) as conn:
            resume = quota_holds.resume_of(conn, fresh, task_id, assignee)
        # A task the user let go on (or whose reset has come) tries, whatever the last look said of its quota.
        if not info.get("available") and not (resume and quota.is_quota_check(info)):
            with board_conn(slug) as conn:
                # it may end on a Hermes worker, which starts on its own: its worktree comes first
                if lanes.is_open(fresh, task_id) and lanes.workdir(slug, conn, fresh, task_id) is None:
                    continue
                fallback.reroute(slug, conn, task_id, assignee, info.get("reason") or f"{assignee} 不可用",
                                 phase="launch", fail_kind="quota" if quota.is_quota_check(info) else "", info=info)
            continue
        with board_conn(slug) as conn:
            if not _still_ready(conn, task_id, assignee):
                continue
            with capacity.gate():  # cheap look first: no worktree for work that cannot start now
                free, counts = capacity.room()
            if free <= 0:
                return
            if counts.get(assignee, 0) >= MAX_CONCURRENT:
                continue
            # Slow steps stay outside the host-wide gate: the worktree (under the board's git lock)
            # and, after the claim, systemd-run. This board's dispatch_gate still holds off a stop.
            cwd = lanes.workdir(slug, conn, fresh, task_id)
            if cwd is None:
                continue
            previous = ""
            runs = kb().list_runs(conn, task_id)
            if runs:
                previous = str(_run_meta(conn, runs[-1].id).get("runner_run_id") or "")
            # The claim waits for the board's write lock (Hermes' long busy timeout) holding its lease:
            # try the lock briefly first, taken → this board waits for its next round.
            if capacity.write_probe(slug) is None:
                return
            # A lease for one slot (counted under the assignee) taken in the gate; the claim, where
            # SQLite may wait, runs outside it. The lease goes once the running row counts.
            with capacity.admit(assignee, f"{slug}-{task_id}", MAX_CONCURRENT) as admitted:
                if not admitted:
                    return
                current = read_team(slug)
                if not current or current.get("archived") or current.get("state") != "running":
                    return
                if (current.get("tasks") or {}).get(task_id, {}).get("pending_fallback"):
                    continue
                if not _still_ready(conn, task_id, assignee):
                    continue
                if kb().claim_task(conn, task_id, ttl_seconds=CLAIM_TTL, claimer=CLAIMER) is None:
                    continue
            # `current`: the team as read before this tick does not know a round (or lane) added in it
            if launch(RUNNERS[assignee], slug, conn, current, task_id, previous_run=previous, cwd=cwd, claimed=True, resume=resume):
                capacity.last_launched = slug


def _still_ready(conn: Any, task_id: str, assignee: str) -> bool:
    row = conn.execute("SELECT assignee FROM tasks WHERE id=? AND status='ready' AND claim_lock IS NULL",
                       (task_id,)).fetchone()
    return bool(row) and row[0] == assignee


def stop_task(slug: str, conn: Any, task_id: str, *, expected_run: str = "") -> dict:
    """An acknowledgement alone is not a terminal receipt; observe the exact effective run."""
    task = kb().get_task(conn, task_id)
    rn = runner_of(task.assignee) if task else None
    run_row = task.current_run_id if task else None
    runner_run = str(_run_meta(conn, run_row).get("runner_run_id") or expected_run)
    receipt = {"outcome": "unconfirmed", "runner_run_id": expected_run or runner_run}
    if not rn or not runner_run:
        return receipt
    live_id, meta = _effective_run(rn, runner_run)
    if expected_run and expected_run not in (runner_run, live_id) and _effective_run(rn, expected_run)[0] != live_id:
        return receipt  # never retarget a different attempt
    receipt["runner_run_id"] = live_id
    if not meta:
        return receipt
    if meta.get("status") == "running" or meta.get("auto_resume") == "scheduled":
        try:
            from gateway.runner_dispatch import stop_run

            why = asyncio.run(asyncio.wait_for(stop_run(
                {**meta, "run_id": live_id, "_agent": rn.name, "_dir": str(rn.runs_root / live_id)},
                stopped_by="HaloWebUI 协作台"), timeout=10))
            if why:
                logger.warning("halowebui-teams: stop not acknowledged for %s", live_id)
                return receipt
        except Exception:
            logger.warning("halowebui-teams: stop %s failed", live_id, exc_info=True)
            return receipt
        observed_id, meta = _effective_run(rn, live_id)
        if observed_id != live_id:
            receipt["runner_run_id"] = observed_id
            return receipt  # a scheduled continuation raced the acknowledgement
    status = str(meta.get("status") or "")
    if meta.get("auto_resume") in ("scheduled", "started"):
        return receipt
    if status == "stopped":
        if run_row:
            _set_run_meta(conn, run_row, {"runner_phase": "stopped"})
        append_event(conn, task_id, "halo_runner", {"phase": "stopped", "runner": rn.name,
                     "runner_run_id": live_id, "text": f"{rn.name} 运行 {live_id} 已确认停止"}, run_id=run_row)
        receipt["outcome"] = "stopped"
    elif status == "success":
        # It finished before our stop. Preserve the output without following pending notes.
        answer = _final_answer(rn, live_id)
        final = _set_run_meta(conn, run_row, {"runner_phase": "done"}) if run_row else {}
        kb().complete_task(conn, task_id, result=redact(answer, 60000, one_line=False),
                           summary=redact(answer, 1500, one_line=False), metadata=final)
        receipt["outcome"] = "terminal"
    elif status in ("error", "no_result", "interrupted", "quota_blocked", "question"):
        if run_row:
            _set_run_meta(conn, run_row, {"runner_phase": "question" if status == "question" else "failed"})
        receipt["outcome"] = "terminal"
    return receipt


def member_label(team: dict, task_id: str) -> str:
    member = member_of(team, task_id)
    return f"{task_key(team, task_id)} {member}（{task_executor(team, task_id)}）"
