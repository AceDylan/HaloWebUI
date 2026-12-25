#!/usr/bin/env python3
"""reclaude-notify.py — deliver a finished background agent run to the chat that launched it.

Shared by the runners: reclaude-run.sh (defaults), codex-run.sh and agy_runner.py (which
pass --agent/--runner-name/--tool-marker/--answer-command/--config-file).

It finds the hermes session that launched this run, then:
  * HaloWebUI (api_server): POSTs to HaloWebUI's /api/v1/hermes/notifications. The
    payload carries the report itself (mode=display: HaloWebUI shows it as the reply,
    no model turn) and, for an older HaloWebUI, the prompt of a follow-up turn in which
    hermes reads result.md and reports.
  * Telegram and QQ, for a run started with --detach (RUNNER_DETACHED_LOG is set): sends
    the report straight to the chat through runner-deliver.py and records it in the chat's
    session. Nothing else would: a detached run has no gateway watcher.
The chat is the one the run (or this round of it, `answer`) was sent from; every Telegram / QQ
conversation an earlier round came from gets the report in its record, and a QQ chat whose
task was finished on the page one line saying so.
  * Telegram or QQ without --detach, CLI: left alone; the gateway's background-process
    notice delivers those.
RUNNER_DIRECT_DELIVERY=0 turns both report paths off (HaloWebUI gets only the prompt,
Telegram is left to the gateway).

Two ways to learn the origin, in order:
  1. What the runner recorded at launch (--origin-session / meta.json's
     origin_session_id), taken from the HERMES_SESSION_* variables hermes
     bridges into every tool subprocess. This is exact and tool-name agnostic.
  2. Legacy fallback: reverse-engineer it from tool-call provenance in state.db
     (read-only) for runs launched before the runner recorded it.
Path 2 is inherently fragile — it broke once when hermes renamed the `process`
tool to `process_manage`, and it never worked for a plain background launch
(`terminal(background=true)` returns "Background process started" with no run
id, so nothing links the launch to the run until somebody polls).

Config (KEY=VALUE lines):
  HALOWEBUI_NOTIFY_URL=http://127.0.0.1:3000/api/v1/hermes/notifications
  HALOWEBUI_NOTIFY_TOKEN=<same value as HERMES_AGENT_NOTIFY_TOKEN in the container>
Every --config-file is consulted in order and the results are layered, earlier files
winning per key; a file that defines nothing usable is logged and skipped over instead
of shadowing the next one. $RECLAUDE_NOTIFY_CONFIG replaces the whole list (so a test
never falls through to the production credentials); with no --config-file the default is
/root/.hermes/reclaude-runner.env.

Always exits 0; never affects the runner's own exit code. Stdlib only.
"""
import argparse
import datetime
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request

SCRIPT_VERSION = "2026-12-25.6"
CONFIG_FILE = "/root/.hermes/reclaude-runner.env"
REQUIRED_CONFIG_KEYS = ("HALOWEBUI_NOTIFY_URL", "HALOWEBUI_NOTIFY_TOKEN")
STATE_DB = "/root/.hermes/state.db"
LOOKBACK_SECONDS = 48 * 3600
# Poll/wait tool for background processes.  Hermes 0.21 renamed `process` to
# `process_manage`; both names appear in state.db, so the provenance fallback
# accepts either.  Add new spellings here rather than at the call sites.
PROCESS_TOOL_NAMES = ("process", "process_manage")
PROVENANCE_TOOL_NAMES = ("terminal",) + PROCESS_TOOL_NAMES
RETRY_ATTEMPTS = 10
RETRY_INTERVAL_SECONDS = 30
# HTTP 409 from HaloWebUI means only "that chat is mid-turn", and a turn always ends —
# unlike a 5xx, which may be a server that stays broken. Outlasting someone else's turn
# is exactly what this notice has to do, and ten attempts is not enough to: on
# 2026-09-15 codex run 20260915-193235-32b394d1 finished 56 seconds after it started,
# spent all ten attempts against a busy chat between 19:33:31 and 19:38:01, and its
# result was then lost for good — nothing anywhere redelivers a notice the notifier gave
# up on (reclaude-notify-backfill.py only records what happened, it never re-sends).
# So "busy" gets its own, longer budget; every other retryable error keeps the original.
BUSY_HTTP_STATUS = 409
BUSY_RETRY_ATTEMPTS = 40  # 40 x 30s = 20 minutes of someone else's turn
HTTP_TIMEOUT_SECONDS = 30
# Report sent to the chat: result.md, capped (the quota footer, the last line, always kept).
DIGEST_MAX_CHARS = 6000
# HaloWebUI shows the whole report on one page and accepts 20000 characters
# (NOTIFICATION_CONTENT_MAX_CHARS); a prompt the user asked for was cut at 6000 there.
HALOWEBUI_DIGEST_MAX_CHARS = 18000
DIRECT_PLATFORMS = ("telegram", "qqbot")
HERMES_PYTHON = "/usr/local/lib/hermes-agent/venv/bin/python"
DELIVER_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "runner-deliver.py")
DELIVER_TIMEOUT_SECONDS = 180
# A detached run can end before the turn that launched it has replied; hold its report
# until that reply is in (RUNNER_LAUNCH_REPLY_WAIT seconds at most, 0 = never wait).
LAUNCH_REPLY_WAIT_SECONDS = 60
LAUNCH_REPLY_POLL_SECONDS = 2
# A cron job's own reply reaches the chat only after its turn ends and the worker delivers
# it; the job's execution stays claimed/running in cron/executions.db until then.
CRON_SESSION_RE = re.compile(r"^cron_(.+)_\d{8}_\d{6}$")
CRON_DELIVERY_WAIT_SECONDS = 180
# HaloWebUI's address for a link under a Telegram / QQ report: halo-teams.json's
# halowebui.public_url; /c/<session id> there imports that conversation and opens it.
HALO_TEAMS_CONFIG = os.path.join(os.environ.get("HERMES_HOME") or "/root/.hermes", "halo-teams.json")
WEB_SESSION_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")  # HaloWebUI's SESSION_ID_RE
STATUS_LABELS = {
    "success": ("✅", "已完成"),
    "question": ("❓", "等你决定"),
    "max_turns": ("⏸", "达到轮数上限"),
    "quota_blocked": ("⛔", "没有启动"),
    "timeout": ("⏱", "超时"),
}
SESSION_LABELS = {"reclaude": "Claude 会话", "cchclaude": "Claude 会话", "anyclaude": "Claude 会话", "officlaude": "Claude 会话",
                  "codex": "codex thread", "agy": "AGY conversation", "offiagy": "AGY conversation"}


def log(message):
    stamp = datetime.datetime.now().strftime("%H:%M:%S")
    sys.stdout.write(f"{stamp} {message}\n")
    sys.stdout.flush()


def read_config_file(path):
    """The KEY=VALUE lines of *path* as a dict; {} when it cannot be read."""
    config = {}
    try:
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                config[key.strip()] = value.strip().strip('"').strip("'")
    except OSError as exc:
        log(f"config {path} unreadable: {exc}")
    return config


def config_candidates(paths=None):
    """The config files to consult, most specific first.

    ``RECLAUDE_NOTIFY_CONFIG`` *replaces* the list instead of heading it: a test or a
    diagnostic run pointed at a throwaway config must never fall through to the
    production credentials when its own file is incomplete.
    """
    override = os.environ.get("RECLAUDE_NOTIFY_CONFIG", "").strip()
    if override:
        return [override]
    ordered, seen = [], set()
    for path in [p for p in (paths or []) if p] or [CONFIG_FILE]:
        if path not in seen:
            seen.add(path)
            ordered.append(path)
    return ordered


def load_config(paths=None, required=REQUIRED_CONFIG_KEYS):
    """Layer the candidate config files, the earliest file winning per key.

    Layering rather than "the first file that exists wins" is the point: codex-run.sh
    passes ``--config-file codex-runner.env --config-file reclaude-runner.env``, so an
    empty or half-written codex-runner.env used to shadow the working one and codex
    notifications were skipped silently while reclaude kept working.  A candidate now
    only supplies the keys it actually defines with a non-empty value, and one that
    supplies none of *required* is logged instead of ending the search.

    Returns ``(config, sources)``; *sources* lists every candidate with the key names it
    contributed — paths and key names only, never values.
    """
    config, sources = {}, []
    candidates = config_candidates(paths)
    for index, path in enumerate(candidates):
        if not os.path.exists(path):
            sources.append({"path": path, "exists": False, "provided": []})
            continue
        provided = []
        for key, value in read_config_file(path).items():
            if key in config or not value.strip():
                continue
            config[key] = value
            provided.append(key)
        sources.append({"path": path, "exists": True, "provided": sorted(provided)})
        if required and not any(key in provided for key in required):
            remaining = len(candidates) - index - 1
            log(
                f"config {path} exists but defines no usable {' / '.join(required)}; "
                + (f"reading the next candidate ({remaining} left)" if remaining
                   else "no further candidate to fall back on")
            )
    return config, sources


def missing_config_keys(config, required=REQUIRED_CONFIG_KEYS):
    """Which *required* keys the merged config still lacks."""
    return [key for key in required if not (config.get(key) or "").strip()]


def _json_object(value):
    try:
        value = json.loads(value or "{}")
        return value if isinstance(value, dict) else {}
    except (TypeError, ValueError):
        return {}


def _launch_args(command, tool_marker):
    """Recognize an actual runner invocation, never a mention inside --task."""
    try:
        lexer = shlex.shlex(command, posix=True, punctuation_chars=";&|")
        lexer.whitespace_split = True
        lexer.commenters = ""
        segments = [[]]
        for token in lexer:
            if token in {";", "&&", "||", "|", "&"}:
                segments.append([])
            else:
                segments[-1].append(token)
        for words in segments:
            if words and words[0] in {"bash", "sh"}:
                words = words[1:]
            if (
                len(words) >= 2
                and os.path.basename(words[0]) == os.path.basename(tool_marker)
                and words[1] in {"run", "answer"}
            ):
                return words[1:]
    except (TypeError, ValueError):
        pass
    return []


def _terminal_calls(raw_calls):
    try:
        calls = json.loads(raw_calls or "[]")
    except (TypeError, ValueError):
        return
    if not isinstance(calls, list):
        return
    for call in calls:
        if not isinstance(call, dict):
            continue
        function = call.get("function") or {}
        if not isinstance(function, dict):
            continue
        if function.get("name") != "terminal":
            continue
        arguments = function.get("arguments") or {}
        if isinstance(arguments, str):
            arguments = _json_object(arguments)
        if isinstance(arguments, dict) and isinstance(arguments.get("command"), str):
            yield call.get("id") or call.get("call_id"), arguments["command"]


def find_origin(
    run_id,
    launch_task_file,
    parent_run,
    tool_marker="reclaude-run.sh",
    db_path=STATE_DB,
):
    """Resolve a unique launching session from tool-call/result provenance.

    Inline --task runs get their ID after launch, so the launch command cannot
    contain it. A process poll result contains the ID and process session_id;
    follow that ID to its terminal result, then the terminal call_id. Never
    choose the latest chat merely mentioning someone else's run.
    """
    since = time.time() - LOOKBACK_SECONDS
    try:
        db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=10)
    except sqlite3.Error as exc:
        log(f"origin lookup skipped: cannot open state.db ({exc})")
        return None
    try:
        origins = set()
        banner = re.compile(
            r"(?:^|\n)==== (?:codex|reclaude|cchclaude|anyclaude|officlaude) run "
            + re.escape(run_id)
            + r" (?:started|finished)(?::|\s)"
        )
        placeholders = ", ".join("?" * len(PROVENANCE_TOOL_NAMES))
        results = db.execute(
            f"""select m.session_id, s.source, m.tool_name, m.tool_call_id, m.content
               from messages m join sessions s on s.id=m.session_id
               where m.role='tool' and m.timestamp >= ? and m.content like ?
                 and m.tool_name in ({placeholders})""",
            (since, f"%{run_id}%", *PROVENANCE_TOOL_NAMES),
        )
        for session_id, source, tool_name, call_id, raw in results:
            result = _json_object(raw)
            output = result.get("output_preview") or result.get("output") or ""
            if not isinstance(output, str) or not banner.search(output):
                continue
            terminal_call_ids = {call_id} if tool_name == "terminal" else set()
            process_id = result.get("session_id")
            if tool_name in PROCESS_TOOL_NAMES and isinstance(process_id, str):
                for terminal_call_id, content in db.execute(
                    """select tool_call_id, content from messages where session_id=?
                       and role='tool' and tool_name='terminal' and timestamp>=?
                       and content like ?""",
                    (session_id, since, f"%{process_id}%"),
                ):
                    if _json_object(content).get("session_id") == process_id:
                        terminal_call_ids.add(terminal_call_id)
            for (raw_calls,) in db.execute(
                "select tool_calls from messages where session_id=? and role='assistant' and timestamp>=?",
                (session_id, since),
            ):
                for launch_call_id, command in _terminal_calls(raw_calls):
                    if launch_call_id in terminal_call_ids and _launch_args(
                        command, tool_marker
                    ):
                        origins.add((session_id, source or ""))
        if origins:
            return next(iter(origins)) if len(origins) == 1 else None

        # Compatibility for launches with an explicit ID/task file or answer
        # command. Parse the arguments; SQL LIKE on the entire command also
        # matches diagnostic prompts quoting another run's ID.
        candidates = set()
        for session_id, source, raw_calls in db.execute(
            """
                select m.session_id, s.source, m.tool_calls
                from messages m join sessions s on s.id = m.session_id
                where m.role = 'assistant' and m.timestamp >= ?
                  and m.tool_calls like ?
                """,
            (since, f"%{tool_marker}%"),
        ):
            for _, command in _terminal_calls(raw_calls):
                args = _launch_args(command, tool_marker)
                if not args:
                    continue
                options = {}
                index = 2 if args[0] == "answer" else 1
                while index + 1 < len(args):
                    if args[index] == "--":
                        break
                    options[args[index]] = args[index + 1]
                    index += 2
                if (
                    options.get("--run-id") == run_id
                    or (
                        launch_task_file
                        and options.get("--task-file") == launch_task_file
                    )
                    or (parent_run and args[:2] == ["answer", parent_run])
                ):
                    candidates.add((session_id, source or ""))
        if len(candidates) == 1:
            return next(iter(candidates))
    except sqlite3.Error as exc:
        log(f"origin lookup failed: {exc}")
    finally:
        db.close()
    return None


def read_meta(run_dir):
    """meta.json of *run_dir* as a dict; {} when missing or unreadable."""
    try:
        with open(os.path.join(run_dir, "meta.json"), encoding="utf-8") as handle:
            meta = json.load(handle)
    except (OSError, ValueError):
        return {}
    return meta if isinstance(meta, dict) else {}


def session_source(session_id, db_path=STATE_DB):
    """sessions.source for *session_id*; None when the row (or the DB) is missing."""
    try:
        db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=10)
    except sqlite3.Error as exc:
        log(f"origin source lookup skipped: cannot open state.db ({exc})")
        return None
    try:
        row = db.execute("select source from sessions where id=?", (session_id,)).fetchone()
    except sqlite3.Error as exc:
        log(f"origin source lookup failed: {exc}")
        return None
    finally:
        db.close()
    return row[0] if row else None


def recorded_origin(meta, session_id="", platform="", db_path=STATE_DB):
    """The launching session as the runner recorded it, or None if it recorded none.

    The runner copies hermes's HERMES_SESSION_ID / HERMES_SESSION_PLATFORM into
    meta.json at launch, so the origin is known before the run even starts.
    state.db only supplies the authoritative `source`; when the row is missing
    (pruned history, unreadable DB) the recorded platform stands in for it, so a
    HaloWebUI run is still delivered.
    """
    session_id = (session_id or meta.get("origin_session_id") or "").strip()
    if not session_id:
        return None
    platform = (
        platform
        or meta.get("origin_platform")
        or meta.get("origin_source")
        or ""
    ).strip()
    source = session_source(session_id, db_path)
    if source == "cron" and platform in DIRECT_PLATFORMS:
        # A cron job's turn has no chat; runner-detach.py recorded the job's Telegram
        # delivery target as the platform, and that chat is where the report goes.
        return session_id, platform
    if platform == "api_server" and source in DIRECT_PLATFORMS:
        # A Telegram / QQ conversation imported into HaloWebUI (same id there), and this run was
        # sent from the page: "qqbot" here once sent the report to the page's id as a QQ number.
        return session_id, platform
    return session_id, (platform if source is None else source)


PARENT_ROUNDS_MAX = 50
RUN_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")


def earlier_rounds(run_dir):
    """(run directory, meta.json) of every round this run continues (parent_run), newest first."""
    rounds, seen = [], set()
    run_dir = os.path.normpath(run_dir)
    for _ in range(PARENT_ROUNDS_MAX):
        parent = str(read_meta(run_dir).get("parent_run") or "")
        if not RUN_ID_RE.match(parent) or parent in seen:
            break
        seen.add(parent)
        run_dir = os.path.join(os.path.dirname(run_dir), parent)
        meta = read_meta(run_dir)
        if not meta:
            break
        rounds.append((run_dir, meta))
    return rounds


def chat_sessions(session_id, run_dir, db_path=STATE_DB):
    """The Telegram / QQ conversations this task was worked on from: this round's own, then
    those of the earlier rounds. A HaloWebUI chat of its own is not one (it has no such row)."""
    ids = [session_id] + [str(meta.get("origin_session_id") or "").strip() for _dir, meta in earlier_rounds(run_dir)]
    return [sid for sid in dict.fromkeys(ids)
            if sid and not CRON_SESSION_RE.match(sid) and session_source(sid, db_path) in DIRECT_PLATFORMS]


QUOTA_FOOTER_MARKER = "reclaude 额度"
QUOTA_FOOTER_MARKERS = (QUOTA_FOOTER_MARKER, "官方 Claude 额度", "offiagy 额度", "Hermes Codex 额度")


def has_quota_footer(result_path, marker=None):
    """result.md 末尾是否带着 runner 写入的实时额度页脚。"""
    try:
        with open(result_path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            handle.seek(max(0, handle.tell() - 2000))
            text = handle.read().decode("utf-8", "replace")
            markers = (marker,) if marker is not None else QUOTA_FOOTER_MARKERS
            return any(item in text for item in markers)
    except OSError:
        return False


def build_prompt(
    run_id,
    status,
    run_dir,
    session_id,
    agent="reclaude",
    answer_command="reclaude-run.sh answer",
):
    result_path = os.path.join(run_dir, "result.md")
    session_label = SESSION_LABELS.get(agent, "agent session")
    lines = [
        f"[后台任务完成通知] {agent} 运行 {run_id} 已结束，状态：{status}，{session_label}：{session_id}。",
        f"请用 read_file 读取 {result_path}，把其中内容如实转述给我（保留文件、提交、验证结果和风险，不要缩写成一句话）。",
    ]
    if status == "question":
        lines.append(
            f"这次结束是因为它需要我做决定：请把 QUESTION 块原样转给我并等待我的回答；我回答后用 {answer_command} {run_id} 续跑。"
        )
    elif status == "max_turns":
        lines.append(
            f"这次结束是因为达到了轮数上限：请说明进展，并问我是否用 {answer_command} {run_id} 继续。"
        )
    elif status != "success":
        lines.append(
            f"这次没有正常完成：请一并读取 {os.path.join(run_dir, 'progress.log')} 的最后 40 行和 stderr.log，说明失败原因。"
        )
    if has_quota_footer(result_path):
        lines.append(
            "result.md 末尾有一行实时额度（用量或余额 / 重置时间），"
            "请把它一字不改地放在你回复的最后一行；如果那行写的是无法获取，也照实说，不要用旧数值代替。"
        )
    lines.append(f"不要重新执行原任务，不要启动新的 {agent} 运行。")
    return "\n".join(lines)


def direct_delivery_enabled():
    return os.environ.get("RUNNER_DIRECT_DELIVERY", "1").strip() != "0"


def _read_text(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except OSError:
        return ""


def _tail_lines(path, count):
    lines = [line for line in _read_text(path).splitlines() if line.strip()]
    return lines[-count:]


def _strip_result_header(body, agent, run_id):
    """result.md without the runner's own header: "# <agent> run <id>", the status /
    session / model / turns / cost list, then a "---" line. The digest's first two lines
    already say all of it; repeated, it came right under them and used up the excerpt a
    later fast dispatch quotes. A result.md not starting with that header is kept whole
    (agy writes none, and a "---" in its text is part of the answer)."""
    lines = body.splitlines()
    if not lines or not re.match(rf"#\s+{re.escape(agent)}\s+run\s+{re.escape(run_id)}\s*$", lines[0].strip()):
        return body
    for index, line in enumerate(lines[1:], start=1):
        if line.strip() == "---":
            return "\n".join(lines[index + 1:]).strip()
        if line.strip() and not line.lstrip().startswith("- "):
            break  # not the header list: leave the text alone
    return body


def _cost_label(value):
    try:
        cost = float(value)
    except (TypeError, ValueError):
        return ""
    return f"${cost:.2f}" if cost > 0 else ""


def _short_session(session_id):
    """A session UUID as its first 8 characters: the report line is read on a phone, the
    full id stays in the notice line and meta.json for resuming."""
    session_id = str(session_id or "")
    if re.fullmatch(r"[0-9a-fA-F]{8}-[0-9a-fA-F-]{27,}", session_id):
        return session_id[:8]
    return session_id


RUNNER_NOTE_HEADING = "**runner 提示**"


def _scheduled_resume_label(run_dir):
    """"04:31" (or "09-29 04:31" on another day) when the runner parked this run and will
    resume it by itself (meta.json auto_resume=scheduled); "" otherwise."""
    meta = read_meta(run_dir)
    if meta.get("auto_resume") != "scheduled":
        return ""
    match = re.match(r"(\d{4})-(\d{2}-\d{2}) (\d{2}:\d{2})", str(meta.get("auto_resume_at") or ""))
    if not match:
        return ""
    beijing_today = (datetime.datetime.now(datetime.timezone.utc)
                     + datetime.timedelta(hours=8)).strftime("%Y-%m-%d")
    day = f"{match.group(1)}-{match.group(2)}"
    return match.group(3) if day == beijing_today else f"{match.group(2)} {match.group(3)}"


def _number(value):
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _meta_epoch(value):
    """A meta.json time ("2026-10-02 22:56:14 +0800", or agy's ISO form) as epoch seconds."""
    text = str(value or "").strip()
    for parse in (lambda t: datetime.datetime.strptime(t, "%Y-%m-%d %H:%M:%S %z"),
                  lambda t: datetime.datetime.fromisoformat(t.replace("Z", "+00:00"))):
        try:
            moment = parse(text)
        except ValueError:
            continue
        if moment.tzinfo is not None:
            return moment.timestamp()
    return None


def _chat_duration(ms):
    """'2 小时 3 分', '4 分 8 秒', '45 秒': the Telegram report's time, read on a phone."""
    seconds = int(ms) // 1000
    minutes, sec = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours} 小时 {minutes} 分" if minutes else f"{hours} 小时"
    return f"{minutes} 分 {sec} 秒" if minutes else f"{sec} 秒"


def _human_duration(ms):
    seconds = int(ms) // 1000
    minutes, sec = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours}h{minutes:02d}m{sec:02d}s" if hours else f"{minutes}m{sec:02d}s"


def _result_events(run_dir):
    """(count, summed num_turns, last total_cost_usd) of Claude Code's result events."""
    count, turns, cost = 0, 0, None
    try:
        handle = open(os.path.join(run_dir, "events.jsonl"), encoding="utf-8", errors="replace")
    except OSError:
        return 0, 0, None
    with handle:
        for line in handle:
            if '"result"' not in line:
                continue
            event = _json_object(line)
            if event.get("type") != "result":
                continue
            count += 1
            turns += int(_number(event.get("num_turns")) or 0)
            cost = _number(event.get("total_cost_usd"))
    return count, turns, cost


def _session_cost(run_dir):
    """The session's running cost at the end of *run_dir* (Claude Code keeps counting on --resume)."""
    summary = _json_object(_read_text(os.path.join(run_dir, "result.json")))
    if "session_cost_usd" in summary:
        return _number(summary.get("session_cost_usd"))
    return _number(summary.get("total_cost_usd"))  # before 2026-10-03 it was the running total


def _cost_before(run_dir, session):
    """What the session had cost when *run_dir* started: the run it resumed, or 0.0."""
    meta = read_meta(run_dir)
    if not meta.get("resume_from"):
        return 0.0
    root, parent = os.path.dirname(os.path.abspath(run_dir)), meta.get("parent_run")
    for _ in range(50):
        if not parent or "/" in str(parent):
            break
        parent_dir = os.path.join(root, str(parent))
        summary = _json_object(_read_text(os.path.join(parent_dir, "result.json")))
        if session and summary.get("session_id") and summary["session_id"] != session:
            break
        value = _session_cost(parent_dir)
        if value is not None:
            return value
        parent = read_meta(parent_dir).get("parent_run")
    return 0.0


def run_figures(run_dir):
    """This run's own cost, turns and duration: {"cost", "turns", "duration_ms"} (None = unknown).

    reclaude-stream.py writes them into result.json since 2026-10-03 (session_cost_usd marks
    that).  An older result.json had the last result event's turns and duration (a run whose
    background agents reported back answers several prompts: 080100 said 21 turns · 9m12s for
    291 turns in 107 minutes) and the session's running cost (each continuation of
    20261001-173907 showed everything spent since its first run); those are worked out again
    from events.jsonl and meta.json."""
    summary = _json_object(_read_text(os.path.join(run_dir, "result.json")))
    if "session_cost_usd" in summary:
        return {"cost": _number(summary.get("total_cost_usd")), "turns": _number(summary.get("num_turns")),
                "duration_ms": _number(summary.get("duration_ms"))}
    figures = {"cost": _number(summary.get("total_cost_usd")), "turns": _number(summary.get("num_turns")),
               "duration_ms": _number(summary.get("duration_ms"))}
    count, turns, session_cost = _result_events(run_dir)
    if count > 1:
        meta = read_meta(run_dir)
        started, ended = _meta_epoch(meta.get("started_at")), _meta_epoch(meta.get("ended_at"))
        figures["turns"] = float(turns)
        if started is not None and ended is not None and ended >= started:
            figures["duration_ms"] = (ended - started) * 1000
    if session_cost is not None:
        figures["cost"] = session_cost
    if figures["cost"] is not None:
        before = _cost_before(run_dir, summary.get("session_id"))
        if before and figures["cost"] >= before:
            figures["cost"] = figures["cost"] - before
    return figures


def report_figures(run_dir):
    """The figures for the report: this run's, plus the runs the runner itself continued into it
    (max_turns, a quota wait: meta auto_resume=started) — one task, one report, its whole cost.
    {"cost", "turns", "duration_ms", "segments"}."""
    dirs, current = [run_dir], run_dir
    root = os.path.dirname(os.path.abspath(run_dir))
    for _ in range(50):
        parent = read_meta(current).get("parent_run")
        if not parent or "/" in str(parent):
            break
        parent_dir = os.path.join(root, str(parent))
        if read_meta(parent_dir).get("auto_resume") != "started":
            break
        dirs.insert(0, parent_dir)
        current = parent_dir
    total = {"cost": None, "turns": None, "duration_ms": None}
    for directory in dirs:
        figures = run_figures(directory)
        for key, value in figures.items():
            if value is not None:
                total[key] = (total[key] or 0.0) + value
    total["segments"] = len(dirs)
    return total


# A file the report hands over: ``MEDIA:<path>`` on its own line (the runner protocol asks
# for it). Telegram gets it as an attachment (runner-deliver.py), HaloWebUI fetches it from
# Hermes and shows it in place (a video plays, a picture shows).
MEDIA_TAG_RE = re.compile(r"MEDIA:\s*[`\"']?(/[^\s`\"']+)")
# A report that only names the file ("视频保存在 `/root/output/x.mp4`") left it unseen in
# both places. A bare path counts too, but only to a video, audio clip or picture this run
# made: an older file the report merely mentions stays text.
PRODUCED_MEDIA_RE = re.compile(
    r"(?<![\w/:.])(/(?:[^\s`'\"<>()\[\]|*]+/)*[^\s`'\"<>()\[\]|*/]+"
    r"\.(?:mp4|m4v|mov|webm|mkv|avi|mp3|m4a|wav|ogg|oga|opus|flac|aac|png|jpe?g|gif|webp))(?![A-Za-z0-9_.])",
    re.IGNORECASE)
PRODUCED_MEDIA_MAX = 6


def _media_text(body):
    """Ignore fenced examples and command output when discovering delivered files."""
    lines, fence = [], ""
    for line in body.splitlines(keepends=True):
        match = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if match:
            marker = match.group(1)
            if not fence:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence):
                fence = ""
            lines.append("\n")
        else:
            lines.append("\n" if fence else line)
    return "".join(lines)


def _run_started_at(run_dir):
    """When the task began: the first round's task.md (a resumed run "<id>-a1" is the same
    task, and the file it reports may come from an earlier round)."""
    name = os.path.basename(os.path.normpath(run_dir))
    first = re.match(r"\d{8}-\d{6}-[0-9a-f]+", name)
    for directory in ([os.path.join(os.path.dirname(os.path.normpath(run_dir)), first.group(0))]
                      if first else []) + [run_dir]:
        try:
            return os.path.getmtime(os.path.join(directory, "task.md"))
        except OSError:
            continue
    return None


def media_lines(body, shown, run_dir, *, library_videos=False):
    """``MEDIA:`` lines to add under the report shown as *shown* (*body* cut short): tags the
    cut dropped, or, only without explicit tags, media files named by the report.

    An explicit delivery list is authoritative. Render logs can name silent intermediate
    videos, narration tracks and preview frames; they must not become extra attachments.
    Decide from the full report, even when the delivery tags were cut from *shown*."""
    body, shown = _media_text(body), _media_text(shown)
    tagged = list(dict.fromkeys(MEDIA_TAG_RE.findall(body)))
    kept = set(MEDIA_TAG_RE.findall(shown))
    paths = [path for path in tagged if path not in kept]
    if tagged:
        return [f"MEDIA:{path}" for path in paths]
    started = _run_started_at(run_dir)
    produced = []
    if started is not None:
        for path in dict.fromkeys(PRODUCED_MEDIA_RE.findall(body)):
            # Keep chat digests compact, but never apply their six-attachment display
            # limit to library filing. In library mode inspect only video candidates.
            if (library_videos and not VIDEO_FILE_RE.search(path)) or (
                not library_videos and len(produced) >= PRODUCED_MEDIA_MAX
            ):
                continue
            try:
                if os.path.isfile(path) and os.path.getmtime(path) >= started - 60:
                    produced.append(path)
            except OSError:
                continue
    return [f"MEDIA:{path}" for path in paths + produced]


_RUNNER_PROGRESS_MOD = None
_RUNNER_PROGRESS_LOADED = False


def _runner_progress_module():
    """Load sibling runner-progress.py once for RunModel + format_model_label; None if absent."""
    global _RUNNER_PROGRESS_MOD, _RUNNER_PROGRESS_LOADED
    if _RUNNER_PROGRESS_LOADED:
        return _RUNNER_PROGRESS_MOD
    _RUNNER_PROGRESS_LOADED = True
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "runner-progress.py")
    if not os.path.isfile(path):
        return None
    try:
        spec = importlib.util.spec_from_file_location("_reclaude_notify_runner_progress", path)
        if spec and spec.loader:
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            _RUNNER_PROGRESS_MOD = mod
    except Exception:
        _RUNNER_PROGRESS_MOD = None
    return _RUNNER_PROGRESS_MOD


def _format_run_model(agent, run_dir, summary):
    """'<model> · 思考强度 <档位>' for a finished run's header line (runtime/run-local facts only)."""
    rp = _runner_progress_module()
    meta = read_meta(run_dir)
    fields = {}
    if rp is not None and hasattr(rp, "read_run_model"):
        try:
            fields = rp.read_run_model(agent, meta, run_dir, allow_config=False) or {}
        except Exception:
            fields = {}
    model = fields.get("model") or str(summary.get("model") or "").strip()
    effort = fields.get("reasoning_effort") or str(
        summary.get("reasoning_effort") or summary.get("effort") or ""
    ).strip().lower()
    source = fields.get("model_source") or "runtime"
    if rp is not None and hasattr(rp, "_model_fields") and hasattr(rp, "format_model_label"):
        return rp.format_model_label(rp._model_fields(model, effort, source=source))
    return re.sub(r"\[[^\]]*\]$", "", model) if model else ""


# --- The short report for a phone -------------------------------------------------------------
# Half of a week's reports on Telegram / QQ ran past 1500 characters while their first paragraph
# (58 characters at the median) already said what happened. A run that changed something
# (it has a RESULT block) is told in short there: its opening, what it says is risky or left, its
# suggestions. Whole as before: answers and analyses (the text is the answer), questions,
# failures. The whole text stays one tap away (delivery-full.md, 看全文) and on the web page.
BRIEF_MIN_CHARS = 700      # shorter than this, the report is its own summary
BRIEF_OPENING_CHARS = 450
BRIEF_CAUTIONS = 4
BRIEF_CAUTION_CHARS = 160
RESULT_LINE_RE = re.compile(r"^\s*(?:#{1,6}\s+)?(?:\*\*)?RESULT\s*[:：]", re.MULTILINE)
_FENCE_RE = re.compile(r"^\s*(?:```|~~~)")
_ASKS_RE = re.compile(r"需要你|要你(?!说的)|请你|你来|你手动|得你")
_CAUTION_RE = re.compile(
    _ASKS_RE.pattern + r"|手动(?:执行|操作|跑|点|重启|处理)|风险|注意|未验证|没有?验证|未能验证|没测|未测|未完成|没有?完成|没做"
    r"|没有做|未做|还没|尚未|未部署|未推送|没有?部署|没有?推送|没有?上线|未上线|待确认|遗留|剩余"
    r"|(?:测试|部署|构建|验证|推送)失败")
_NO_CAUTION_RE = re.compile(
    r"(?:没有|无|无需|不需要|不用|不必)[^，。；]{0,8}(?:风险|遗留|剩余|手动|注意|未完成)"
    r"|(?:风险|遗留|剩余|未完成|未验证)[^，。；]{0,8}[:：]?\s*(?:无|没有|很低|低)(?=$|[，。；）)*\s])|(?:不|无)需要?你|不用你")
_LEAD_RE = re.compile(r"^\s*(?:[-*•]|\d{1,2}[.、)])\s+")
_LABEL_RE = re.compile(r"[:：]\s*\**\s*$|^\*\*[^*]+\*\*$")


def _sentences(text):
    """The sentences of *text* outside code; a line that only announces what follows
    ("还没实测：") goes with the deeper lines under it."""
    lines, fenced = [], False
    for line in text.splitlines():
        if _FENCE_RE.match(line):
            fenced = not fenced
        elif not fenced and line.strip():
            depth, words = len(line) - len(line.lstrip()), _LEAD_RE.sub("", line).strip()
            if lines and lines[-1][2] and (depth > lines[-1][0] or lines[-1][1] == lines[-1][3]):
                lines[-1][1] = lines[-1][1].rstrip("。；") + ("" if lines[-1][1] == lines[-1][3] else "；") + words
                continue
            lines.append([depth, words, bool(_LABEL_RE.search(words)), words])
    return [part.strip() for _depth, words, label, _first in lines
            for part in ([words] if label else re.split(r"(?<=。)", words)) if part.strip()]


def _cautions(result, before=""):
    """What the RESULT block says is risky, unverified or left, and what any part of the report
    (*before* it) asks of the user, word for word; None when that is more than a short report
    can carry."""
    found = []
    for text, wanted in ((before, _ASKS_RE), (result, _CAUTION_RE)):
        for sentence in _sentences(text):
            if wanted.search(_NO_CAUTION_RE.sub("", sentence)) and sentence not in found:
                found.append(sentence)
    if len(found) > BRIEF_CAUTIONS or any(len(sentence) > BRIEF_CAUTION_CHARS for sentence in found):
        return None
    return found


def _opening(text):
    """The report's first paragraphs, whole, up to its first heading, table or code: what the
    writer put first. "" when the first one alone is too long to be an opening."""
    kept, size = [], 0
    for block in re.split(r"\n\s*\n", text.strip()):
        block = block.strip("\n")
        first = block.lstrip().split("\n", 1)[0]
        if re.match(r"#{1,6}\s|-{3,}\s*$|\*\*[^*]+\*\*\s*$", first):
            if kept:
                break
            block = block.split("\n", 1)[1].strip("\n") if "\n" in block else ""
            if not block:
                continue
        if not block.strip():
            continue
        if _FENCE_RE.match(block) or block.lstrip().startswith("|") or size + len(block) > BRIEF_OPENING_CHARS:
            break
        kept.append(block)
        size += len(block)
    # "已上线，改了这些：" says nothing without the list that did not fit.
    while kept and re.search(r"[:：]\**\s*$", kept[-1]):
        kept.pop()
    return "\n\n".join(kept)


def gateway_module(name):
    """A stdlib-only module of the gateway by path, or None when it cannot be loaded."""
    path = os.path.join(os.environ.get("HERMES_AGENT_DIR", "/usr/local/lib/hermes-agent"), "gateway", f"{name}.py")
    try:
        import importlib.util

        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    except Exception as exc:  # never cost the report
        log(f"{name}: {type(exc).__name__}: {exc}")
        return None


def suggestions_module():
    """gateway/runner_suggestions.py, or None."""
    return gateway_module("runner_suggestions")


def is_summary(run_dir):
    """Whether this review put other reviews together (汇总复核)."""
    module = suggestions_module()
    try:
        return bool(module and module.is_summary(run_dir))
    except Exception as exc:  # never cost the report
        log(f"suggestions: {type(exc).__name__}: {exc}")
        return False


JOINT_SETTLE_TIMEOUT_SECONDS = 180


def settle_joint(args):
    """A review of a report that both other models judge (联合复核) ended: the last one starts the
    summary. What gateway/runner_joint.py says about it, {} for any other run."""
    meta = read_meta(args.run_dir)
    agent, _, judged = str(meta.get("review_of") or "").partition("/")
    judged_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.normpath(args.run_dir))), f"{agent}-runs", judged)
    group = _json_object(_read_text(os.path.join(judged_dir, "joint-review.json"))) if judged else {}
    task = re.sub(r"(?:-a\d+)+$", "", args.run_id)
    if not any(re.sub(r"(?:-a\d+)+$", "", str(member.get("run") or "")) == task for member in group.get("members") or ()):
        return {}
    script = os.path.join(os.environ.get("HERMES_AGENT_DIR", "/usr/local/lib/hermes-agent"), "gateway", "runner_joint.py")
    try:
        proc = subprocess.run([sys.executable, script, "settle", judged_dir], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True, timeout=JOINT_SETTLE_TIMEOUT_SECONDS)
        said = json.loads((proc.stdout or "").strip().splitlines()[-1])
        log(f"joint review: {said}" + (f"; {proc.stderr.strip()[-300:]}" if said.get("state") == "failed" else ""))
        return {**said, "judged": judged, "runner": str(group.get("runner") or "officlaude")}
    except Exception as exc:  # never cost the report
        log(f"joint review: {type(exc).__name__}: {exc}")
        return {}


def joint_line(joint, status):
    """What comes after this review of a 联合复核; "" for any other report."""
    state = joint.get("state")
    if state == "waiting":
        return (f"🧩 {joint.get('waiting')} 还在复核，到齐后自动汇总，不用再点。" if status == "success"
                else f"🧩 {joint.get('waiting')} 还在复核，做完照样发过来，只是没有汇总了。")
    if state == "summing":
        return f"🧩 两份复核到齐，正在自动汇总（运行编号 `{joint.get('summary')}`），结论直接发到这里。"
    if state == "failed":
        return f"🧩 两份复核到齐了，但汇总没能启动；发 /{joint.get('runner')} 汇总复核 {joint.get('judged')} 再试。"
    if state == "single":
        again = f"/{joint.get('runner')} 联合复核 {joint.get('judged')}"
        # runner_joint.start uses the finished one again. One waiting for its quota goes on by itself.
        hint = ("它会在额度重置后自己接着复核，那份报告下面会有「汇总」按钮。" if "等重置" in str(joint.get("missing"))
                else f"要补齐就发 `{again}`：做好的那份直接用，只重跑缺的，到齐后自动汇总。")
        if status == "success":
            return f"🧩 这次只有这一份，没有汇总（{joint.get('missing')}）。{hint}"
        return (f"🧩 另一家的复核已经做完，照常可用，只是没有汇总。{hint}" if joint.get("done")
                else f"🧩 两家都没做成，这次没有复核结果。再试发 `{again}`。")
    return ""


def given_back_line(run_id):
    """The picked suggestions this run did not get done: open again, and said so; "" for none."""
    module = suggestions_module()
    try:
        items = module.given_back(run_id) if module else []
    except Exception as exc:  # never cost the report
        log(f"suggestions: {type(exc).__name__}: {exc}")
        return ""
    if not items:
        return ""
    named = "；".join(f"#{item['id']} {item['title']}" + (f"（{item['why']}）" if item.get("why") else "") for item in items)
    return f"↩️ 没做完的建议已放回 /ideas：{named}"


def suggestion_lines(items):
    """A suggestion list as a chat shows it: boxes instead of the Markdown "- [x]"."""
    return [f"{'☑' if item['on'] else '☐'} {item['n']}. {item['title']}"
            + (f"：{item['detail']}" if item["detail"] else "") for item in items]


def without_list(body, suggestions):
    """*body* less its suggestion list (said in its own place)."""
    kept, inside = [], False
    for line in body.splitlines():
        if suggestions.HEADING_RE.match(line):
            inside = True
        elif inside and line.strip() and not suggestions.ITEM_RE.match(line) and line[:1] not in " \t":
            inside = False
        if not inside:
            kept.append(line)
    return "\n".join(kept)


def brief_report(body, items=(), card=""):
    """*body* (less its suggestion list, *items*, and its usage *card*, as a chat shows it) in
    short, or "" when it should go out whole."""
    mark = RESULT_LINE_RE.search(body)
    if mark is None or len(body) < BRIEF_MIN_CHARS:
        return ""
    result = body[mark.end():]
    opening, cautions = _opening(body[:mark.start()] or result), _cautions(result, body[:mark.start()])
    if not opening or cautions is None:
        return ""
    parts = [opening]
    fresh = [sentence for sentence in cautions if sentence not in opening]
    if fresh:
        parts.append("⚠️ 留意：\n" + "\n".join(f"- {sentence}" for sentence in fresh))
    if card:
        parts.append(card)
    if items:
        parts.append("建议清单：\n" + "\n".join(suggestion_lines(items)))
    brief = "\n\n".join(parts)
    return brief if len(brief) < len(body) * 0.8 else ""


def brief_review(body, items=()):
    """A review whose summary is on its way: what it says first, and its list. "" for the whole."""
    opening = _opening(body) if len(body) >= BRIEF_MIN_CHARS else ""
    parts = [opening] + (["建议清单：\n" + "\n".join(suggestion_lines(items))] if items else [])
    brief = "\n\n".join(parts)
    return brief if opening and len(brief) < len(body) * 0.8 else ""


def build_digest(run_id, status, run_dir, session_id, agent="reclaude", chat=False,
                 max_chars=DIGEST_MAX_CHARS, followups="", web_link="", brief=False, picks="", given_back="", joint=None):
    """The report as the user reads it: a status line, result.md, and what to do next.

    *chat* (a Telegram report): the next step is spelled as the command that goes straight
    back to the run's session; a plain reply there takes a model turn (about a minute).

    The second line says who answered and what it took (model, turns, duration, cost,
    session); result.md's own header, which repeats that, is left out. Capped at
    *max_chars* (DIGEST_MAX_CHARS for a chat, more for HaloWebUI); a longer result keeps its
    head and the quota footer and points at result.md for the rest. *web_link* (a Telegram /
    QQ report): the same conversation in HaloWebUI, one line above the quota footer. *brief*:
    the short form for a phone where the report allows one (``brief_report``). *picks*: how the
    suggestions are picked on this platform, said under a report that has some. *given_back*: the
    line of ``given_back_line``. *joint*: from ``settle_joint``; a review that is summed up with another
    one goes out short too.
    """
    result_path = os.path.join(run_dir, "result.md")
    icon, label = STATUS_LABELS.get(status, ("❌", f"没有正常完成（{status}）"))
    resume_at = _scheduled_resume_label(run_dir) if status != "success" else ""
    if resume_at:
        # Parked until the quota resets, not failed: a ❌ here had the user wake up to
        # "没有正常完成（error）" for a run that went on by itself an hour later.
        icon, label = "⏳", f"额度用完，暂停中，约 {resume_at} 自动接着跑（不用管）"
    summary = _json_object(_read_text(os.path.join(run_dir, "result.json")))
    review = summary.get("review_verdict") if agent == "codex" else None
    if status == "success" and review:
        icon, label = {
            "PASS": ("✅", "审计通过"),
            "FAIL": ("❌", "审计发现问题"),
            "BLOCKED": ("⏸️", "审计受阻"),
        }.get(review, ("⏸️", "审计结果待核验"))
        reason = {"verification": "证据不足", "environment": "环境阻断"}.get(
            summary.get("review_failure_class"))
        if reason:
            label += f"（{reason}）"
    meta = read_meta(run_dir)
    if status == "success" and meta.get("mode") == "review":
        icon, label = ("🧩", "复核汇总完成") if is_summary(run_dir) else ("🔍", "复核完成")
        judged = str(meta.get("review_of") or "").replace("/", " 运行 ", 1)
        if judged and not chat:
            # HaloWebUI offers the next model, and 「汇总」 once two gave their opinion, by this
            # (src/lib/utils/hermes.ts). Its pill leaves out what is in brackets.
            coming = {"waiting": "，等另一份", "summing": "，正在汇总"}.get((joint or {}).get("state"), "")
            label += f"（对象 {judged}{coming}）"
    figures = report_figures(run_dir)
    details = []
    model_label = _format_run_model(agent, run_dir, summary)
    if model_label:
        details.append(model_label)
    if session_id and not chat:
        # Telegram: the session id helps nobody reading on a phone (the run id in the first
        # line is what "继续" and a quoted reply go by); HaloWebUI keeps it in 详情.
        details.append(f"{SESSION_LABELS.get(agent, 'session')} {_short_session(session_id)}")
    amounts = []
    if _cost_label(figures["cost"]):
        amounts.append(_cost_label(figures["cost"]))
    if figures["turns"]:
        amounts.append(f"{int(figures['turns'])} 轮")
    if figures["duration_ms"]:
        amounts.append(_chat_duration(figures["duration_ms"]) if chat else _human_duration(figures["duration_ms"]))
    elif summary.get("duration_human"):
        amounts.append(str(summary["duration_human"]))
    if figures["segments"] > 1 and amounts:
        # The amounts cover the whole task, not just the last stretch of it.
        details.append(f"自动续跑 {figures['segments'] - 1} 次")
        amounts[0] = "共 " + amounts[0]
    details += amounts
    lines = [f"{icon} {'官方 Claude' if agent == 'officlaude' else agent} 运行 {run_id} · {label}"]
    if details:
        lines.append(" · ".join(details))

    body = _strip_result_header(_read_text(result_path).strip(), agent, run_id)
    if resume_at and body.startswith("API Error") and RUNNER_NOTE_HEADING in body:
        # The raw upstream error ("… (not your usage limit) · 拼车 5 小时额度已用完 …") only
        # contradicts itself; the runner note below says the same thing plainly.
        body = body[body.index(RUNNER_NOTE_HEADING):]
    footer = ""
    if body:
        head, _, last = body.rpartition("\n")
        if any(marker in last for marker in QUOTA_FOOTER_MARKERS):
            body, footer = head.rstrip(), last.strip()
            # The quota helpers put a rule above their line; without the line it dangles.
            body = re.sub(r"\n+-{3,}\s*$", "", body).rstrip()
    full_body = body
    suggestions = suggestions_module() if chat else None
    items = suggestions.parse(body) if suggestions else []
    cards = gateway_module("runner_card") if chat else None
    if brief and status == "success" and not review:
        plain = without_list(body, suggestions) if items else body
        short = brief_report(cards.without(plain), items, cards.block(plain)) if cards else brief_report(plain, items)
        if not short and (joint or {}).get("state") in ("waiting", "summing"):
            short = brief_review(plain, items)
    else:
        short = ""
    if short:
        body = short
    elif items:
        # Markdown's "- [x]" is not drawn in a chat.
        boxes = iter(suggestion_lines(items))
        body = "\n".join(next(boxes, line) if suggestions.ITEM_RE.match(line) else line for line in body.splitlines())
    if len(body) > max_chars:
        rest = len(body) - max_chars
        body = (body[:max_chars].rstrip()
                + f"\n\n…（后面还有约 {rest} 字，完整结果在 {result_path}，需要时让 Hermes 读取）")
    lines += ["", body or f"（没有 result.md：{result_path}）"]
    attachments = media_lines(full_body, body, run_dir)
    if attachments:
        lines += ["", *attachments]
    if items and picks:
        lines += ["", picks]
    if given_back:
        lines += ["", given_back]
    if joint and joint_line(joint, status):
        lines += ["", joint_line(joint, status)]

    # Telegram: the gateway hands a plain reply to this report straight back to the run
    # (runner_dispatch.awaited_report, up to an hour; the command works after that too).
    if status == "question" and chat:
        lines += ["", f"↩️ 直接回复你的决定，原样交回同一个会话续跑（不经过模型）；"
                      f"隔了一小时以上再回，发「/{agent} 你的决定」。"]
    elif status == "question":
        lines += ["", "↩️ 直接回复你的决定，Hermes 会在同一个会话里续跑。"]
    elif status == "max_turns" and chat:
        lines += ["", f"↩️ 回复「继续」（后面可以接着写要求），在同一个会话里接着跑（不经过模型）；"
                      f"隔了一小时以上再回，发 /{agent} 继续。"]
    elif status == "max_turns":
        lines += ["", "↩️ 回复「继续」，可以在同一个会话里接着跑。"]
    elif status == "success" and chat and review:
        lines += ["", "↩️ 追问可引用回复本报告；需要实施修改时，发 /codex 加具体修改要求，新开执行任务。"]
    elif status == "success" and chat:
        # The gateway sends a reply that quotes this report back to the run (runner_dispatch
        # replied_report); a fresh message goes to Hermes' model, which may start something new.
        lines += ["", "↩️ 要接着做：引用回复这条报告写新要求，回到同一个会话（不经过模型）。"]
    elif status != "success" and "runner 提示" not in body:
        progress = _tail_lines(os.path.join(run_dir, "progress.log"), 8)
        if progress:
            lines += ["", "最后几步：", "```", *progress, "```"]
    if followups:
        lines += ["", followups]
    if web_link:
        lines += ["", f"🌐 网页查看：{web_link}"]
    if footer:
        lines += ["", footer]
    return "\n".join(lines)


def build_session_notice(run_id, status, run_dir, session_id, digest, agent="reclaude",
                         answer_command="reclaude-run.sh answer"):
    """What the chat's session records next to the delivered report (a user-role line)."""
    result_path = os.path.join(run_dir, "result.md")
    session_label = SESSION_LABELS.get(agent, "agent session")
    hint = ""
    if status in ("question", "max_turns"):
        hint = f"用户回复后用 {answer_command} {run_id} --task \"<用户的话>\" --detach 续跑同一个会话。"
    return (
        f"[后台任务完成通知] {agent} 运行 {run_id} 已结束，状态：{status}，{session_label}：{session_id}。\n"
        f"（下面的报告已由 runner 直接发给用户，不要再转述；用户接着问时以它为准，完整结果见 {result_path}。{hint}）\n\n"
        + digest
    )


def wait_for_launch_reply(session_id, since, db_path=STATE_DB, timeout=None):
    """Hold a fast run's report until the turn that launched it has replied.

    On 2026-09-24 an agy run finished 12 s after it started, so its report reached the
    Telegram chat before the launching turn's own "已启动" reply. That reply is the first
    assistant message without tool calls in the launching session after the run started.
    Returns the seconds waited, or None when it gave up (then the report goes anyway).
    """
    if timeout is None:
        try:
            timeout = float(os.environ.get("RUNNER_LAUNCH_REPLY_WAIT", LAUNCH_REPLY_WAIT_SECONDS))
        except ValueError:
            timeout = LAUNCH_REPLY_WAIT_SECONDS
    if timeout <= 0 or not session_id:
        return None
    started = time.monotonic()
    while True:
        try:
            db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5)
            try:
                row = db.execute(
                    """select 1 from messages where session_id=? and role='assistant' and timestamp>=?
                       and (tool_calls is null or tool_calls in ('', '[]')) limit 1""",
                    (session_id, since),
                ).fetchone()
            finally:
                db.close()
        except sqlite3.Error:
            return None
        if row:
            return round(time.monotonic() - started, 1)
        if time.monotonic() - started >= timeout:
            return None
        time.sleep(LAUNCH_REPLY_POLL_SECONDS)


def wait_for_cron_delivery(job_id, db_path, timeout=None):
    """Hold a cron-launched run's report until the cron job has delivered its own reply.

    That reply ("已启动") is sent only after the cron turn ends and the worker cleans up,
    20-40 s after it is written: on 2026-10-01 run 20261001-090605-f4a96bf9 finished in
    10 s and its report reached Telegram before the job's reply. Waits while an execution
    of *job_id* is still claimed/running. Returns the seconds waited, or None when it gave
    up or cannot tell (then the report goes anyway).
    """
    if timeout is None:
        try:
            timeout = float(os.environ.get("RUNNER_LAUNCH_REPLY_WAIT", CRON_DELIVERY_WAIT_SECONDS))
        except ValueError:
            timeout = CRON_DELIVERY_WAIT_SECONDS
    if timeout <= 0 or not job_id:
        return None
    started = time.monotonic()
    while True:
        try:
            db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5)
            try:
                row = db.execute(
                    "select 1 from executions where job_id=? and status in ('claimed','running') limit 1",
                    (job_id,),
                ).fetchone()
            finally:
                db.close()
        except sqlite3.Error:
            return None
        if not row:
            return round(time.monotonic() - started, 1)
        if time.monotonic() - started >= timeout:
            return None
        time.sleep(LAUNCH_REPLY_POLL_SECONDS)


def deliver_to_chat(platform, chat_id, sessions, run_dir, digest, notice, run=(), name="delivery", sender=True,
                    record_only=False):
    """Send *digest* to the chat through runner-deliver.py; record *notice* in its session and
    in *sessions*. *sender*: the run was sent from this chat, so its user and thread are in the
    environment. *record_only*: nothing is sent.

    Returns the helper's JSON result (``success`` True/False). A send is never repeated
    once the helper exited 0, even if its output cannot be parsed. *run* (agent, run id,
    status): the helper puts the report's buttons under it.
    """
    message_file = os.path.join(run_dir, f"{name}.md")
    notice_file = os.path.join(run_dir, f"{name}-notice.md")
    for path, text in ((message_file, digest), (notice_file, notice)):
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.chmod(path, 0o600)
    command = [
        os.environ.get("HERMES_PYTHON", HERMES_PYTHON), DELIVER_SCRIPT,
        "--platform", platform, "--chat-id", chat_id,
        "--user-id", os.environ.get("HERMES_SESSION_USER_ID", "") if sender else "",
        "--thread-id", os.environ.get("HERMES_SESSION_THREAD_ID", "") if sender else "",
        "--message-file", message_file, "--mirror-file", notice_file,
    ]
    for session_id in sessions:
        command += ["--session-id", session_id]
    if record_only:
        command.append("--record-only")
    if run:
        command += ["--run-dir", run_dir, "--run-agent", run[0], "--run-id", run[1], "--run-status", run[2]]
    try:
        proc = subprocess.run(command, capture_output=True, text=True, timeout=DELIVER_TIMEOUT_SECONDS)
    except (OSError, subprocess.SubprocessError) as exc:
        return {"success": False, "error": f"{type(exc).__name__}: {exc}"[:300]}
    result = {}
    for line in reversed((proc.stdout or "").splitlines()):
        result = _json_object(line)
        if result:
            break
    if proc.returncode == 0:
        result["success"] = True
    else:
        result["success"] = False
        result.setdefault("error", (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()[-300:])
    return result


def post_notification(url, token, payload, user_agent="reclaude-runner/1.0", timeout=None):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
            "User-Agent": user_agent,
        },
    )
    with urllib.request.urlopen(request, timeout=timeout or HTTP_TIMEOUT_SECONDS) as response:
        return response.status, response.read().decode("utf-8", "replace")[:500]


# A run started from Telegram reports there only, so HaloWebUI's 视频库 never saw its videos.
# After the report went out they are posted to HaloWebUI, which fetches each from Hermes
# (GET /v1/media) like a report's MEDIA tag. Best effort: it never holds the report back.
VIDEO_FILE_RE = re.compile(r"\.(?:mp4|m4v|mov|webm|mkv)$", re.IGNORECASE)
VIDEO_FILING_PATH = "/api/v1/video-studio/runner-videos"
# HaloWebUI fetches up to 200 MB a video from Hermes before it answers.
VIDEO_FILING_TIMEOUT_SECONDS = 300
VIDEO_FILING_BATCH = 12  # runner-videos request limit


# A 画面小样 round (video-studio: the first non-empty lines say 「画面小样（第 N 版）」 and the
# report stops on a QUESTION) shows sample clips, not the finished video: they still go to
# the person, but stay out of the 视频库. Same rule as HaloWebUI's video_library.is_sample_round.
SAMPLE_HEAD_RE = re.compile(r"^[\s#>*_`-]*画面小样")
SAMPLE_QUESTION_RE = re.compile(r"^\s*(?:\*\*)?QUESTION(?:\*\*)?\s*[:：]", re.MULTILINE)
SAMPLE_HEAD_LINES = 6


def is_sample_round(text):
    """*text* (a runner's report) shows 画面小样 and waits for the person's answer."""
    text = str(text or "")
    head = [line for line in text.splitlines() if line.strip()][:SAMPLE_HEAD_LINES]
    return any(SAMPLE_HEAD_RE.match(line) for line in head) and bool(SAMPLE_QUESTION_RE.search(text))


def run_videos(run_dir):
    """The videos this run handed over: its report's MEDIA tags and the video files it made
    that the report names (the same rule as the MEDIA lines added under a report)."""
    body = _read_text(os.path.join(run_dir, "result.md"))
    paths = [line[len("MEDIA:"):] for line in media_lines(body, "", run_dir, library_videos=True)]
    return [path for path in paths if VIDEO_FILE_RE.search(path) and os.path.isfile(path)]


def run_title(run_dir):
    """The task's first line (the person's request), without a leading /command."""
    for line in _read_text(os.path.join(run_dir, "task.md")).splitlines():
        line = re.sub(r"^/[A-Za-z][\w-]*\s+", "", line.strip())
        if line:
            return line[:200]
    return ""


def video_filing_url(config):
    """HALOWEBUI_VIDEO_URL, or the notification URL's server with the video library's path."""
    url = config.get("HALOWEBUI_VIDEO_URL", "").strip()
    if url:
        return url
    notify_url = config.get("HALOWEBUI_NOTIFY_URL", "").strip()
    match = re.match(r"(https?://[^/]+)", notify_url)
    return f"{match.group(1)}{VIDEO_FILING_PATH}" if match else ""


def file_run_videos(args, record, save, platform):
    """Posts the run's videos to HaloWebUI's 视频库; records the outcome under "videos"."""
    try:
        paths = run_videos(args.run_dir)
        if not paths:
            return
        if is_sample_round(_read_text(os.path.join(args.run_dir, "result.md"))):
            record["videos"] = {"paths": paths, "skipped": "画面小样"}
            log(f"video library filing skipped: {len(paths)} 画面小样 clip(s)")
            return
        config, _ = load_config(args.config_file)
        url = video_filing_url(config)
        token = config.get("HALOWEBUI_NOTIFY_TOKEN", "").strip()
        if not url or not token:
            record["videos"] = {"paths": paths, "skipped": "notify not configured"}
            return
        # Repeated deliveries identify a source revision without re-downloading large videos.
        versions = {}
        for path in paths:
            try:
                st = os.stat(path)
                versions[path] = f"{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}:{st.st_ctime_ns}"
            except OSError:
                pass  # older/absent revisions use content comparison on the server
        batches = []
        for offset in range(0, len(paths), VIDEO_FILING_BATCH):
            chunk = paths[offset:offset + VIDEO_FILING_BATCH]
            payload = {
                "run_id": args.run_id, "runner": args.agent, "platform": platform,
                "title": run_title(args.run_dir), "paths": chunk,
                "versions": {p: versions[p] for p in chunk if p in versions},
            }
            try:
                status, body = post_notification(
                    url, token, payload, user_agent=f"{args.runner_name}/1.0",
                    timeout=VIDEO_FILING_TIMEOUT_SECONDS,
                )
                part = {"paths": chunk, "http_status": status}
                try:
                    result = json.loads(body)
                except (ValueError, TypeError):
                    result = None
                if isinstance(result, dict):
                    part["result"] = {k: result[k] for k in ("stored", "skipped", "failed") if k in result}
                else:
                    part["response"] = str(body)[:300]
                log(f"HaloWebUI video filing: {len(chunk)} path(s), HTTP {status}")
            except urllib.error.HTTPError as exc:
                part = {"paths": chunk, "http_status": exc.code}
                if len(paths) <= VIDEO_FILING_BATCH:
                    raise  # preserve legacy single-batch status record
            except Exception as exc:
                part = {"paths": chunk, "error": str(exc)[:200]}
            batches.append(part)
        record["videos"] = batches[0] if len(batches) == 1 else {"batches": batches}
    except urllib.error.HTTPError as exc:
        # 404: a HaloWebUI from before the video library; nothing else to do.
        record["videos"] = {"http_status": exc.code}
        log(f"video library filing: HTTP {exc.code}")
    except Exception as exc:  # never let the library cost the report
        record["videos"] = {"error": str(exc)[:200]}
        log(f"video library filing failed: {exc}")
    finally:
        if "videos" in record:
            save()


# Telling HaloWebUI the report is in the Telegram / QQ conversation must never hold the run up.
WEB_REFRESH_TIMEOUT_SECONDS = 10


def refresh_web_chat(args, record, save, session_id, key="web_refresh"):
    """After the report reached Telegram / QQ: tell HaloWebUI the run is over (mode=progress,
    finished, for the conversation's session id). It drops the run's progress bar and, when
    that conversation is imported there, brings the report in. Best effort."""
    session_id = (session_id or "").strip()
    if not WEB_SESSION_ID_RE.match(session_id) or CRON_SESSION_RE.match(session_id):
        return
    try:
        config, _ = load_config(args.config_file)
        url = config.get("HALOWEBUI_NOTIFY_URL", "").strip()
        token = config.get("HALOWEBUI_NOTIFY_TOKEN", "").strip()
        if not url or not token:
            return
        payload = {"chat_id": session_id, "run_id": args.run_id, "mode": "progress", "agent": args.agent,
                   "source": args.agent, "status": "finished", "runner_status": args.status}
        status, body = post_notification(url, token, payload, user_agent=f"{args.runner_name}/1.0",
                                         timeout=WEB_REFRESH_TIMEOUT_SECONDS)
        record[key] = {"http_status": status}
    except urllib.error.HTTPError as exc:
        record[key] = {"http_status": exc.code}
    except Exception as exc:  # never let HaloWebUI cost the report
        record[key] = {"error": str(exc)[:200]}
    save()


def said_on_the_page(run_dir):
    """Whether the chat was told once that a page round of the task *run_dir* is over: by any of
    the answers given on the page to that same round, not only the one this run goes on from."""
    root, name = os.path.split(os.path.normpath(run_dir))
    try:
        later = [entry for entry in os.listdir(root) if re.fullmatch(re.escape(name) + r"(?:-a\d+)+", entry)]
    except OSError:
        return False
    for entry in later:
        path = os.path.join(root, entry)
        if not (_json_object(_read_text(os.path.join(path, "notify.json"))).get("chat_note") or {}).get("sent"):
            continue
        asked = next((earlier for earlier, meta in earlier_rounds(path)
                      if meta.get("origin_platform") in DIRECT_PLATFORMS), "")
        if os.path.basename(asked) == name:
            return True
    return False


def note_in_chats(args, record, save, session_id, agent_session):
    """A report shown on the page: the Telegram / QQ conversations the task was worked on from
    get it in their record (going back there, the next turn knows it), and a QQ chat that
    started the task one line saying it is done. Telegram gets none: HaloWebUI already tells it
    when nobody has the page open. Best effort."""
    try:
        sessions = chat_sessions(session_id, args.run_dir, args.state_db)
        if not sessions:
            return
        platform, chat_id = session_source(sessions[0], args.state_db), ""
        if args.status == "success" and record.get("delivered_at") and not getattr(args, "followups", ""):
            for run_dir, meta in earlier_rounds(args.run_dir):
                if meta.get("origin_platform") in DIRECT_PLATFORMS:
                    if meta["origin_platform"] == "qqbot" and not said_on_the_page(run_dir):
                        platform, chat_id = "qqbot", str(meta.get("origin_chat_id") or "").strip()
                    break
        digest = build_digest(args.run_id, args.status, args.run_dir, agent_session, agent=args.agent, chat=True,
                              web_link=web_chat_url(session_id))
        notice = build_session_notice(args.run_id, args.status, args.run_dir, agent_session, digest,
                                      agent=args.agent, answer_command=args.answer_command)
        link = web_chat_url(session_id)
        line = (f"✅ {args.agent} 运行 {args.run_id} · 已在网页完成\n\n报告在网页的对话里，要接着做，在网页说或引用这条回复都行。"
                + (f"\n🌐 网页查看：{link}" if link else ""))
        result = deliver_to_chat(platform, chat_id, sessions, args.run_dir, line, notice, name="chat-note",
                                 sender=False, record_only=not chat_id)
        if chat_id and not result.get("success") and not result.get("mirror_sessions"):
            # The line did not go out, and runner-deliver.py records only what did: the report
            # still belongs in those conversations.
            kept = deliver_to_chat(platform, "", sessions, args.run_dir, line, notice, name="chat-note",
                                   sender=False, record_only=True)
            result["mirror_sessions"] = kept.get("mirror_sessions") or []
        record["chat_note"] = {"sent": bool(chat_id and result.get("success")), "platform": platform,
                               **{key: result[key] for key in ("message_id", "mirror_sessions", "error") if key in result}}
        save()
        if not record.get("delivered_at"):
            refresh_web_chat(args, record, save, session_id)  # the page takes it from the record
    except Exception as exc:  # never cost the report
        log(f"chat note: {type(exc).__name__}: {exc}")


PICK_HINTS = {
    "telegram": "☑ 下面勾好再点「做选中的」；也可以直接回编号，例如「1 3 做，2 不要」。没选的会留着，发 /ideas 找回来。",
    "qqbot": "☑ 直接回编号挑着做，例如「1 3 做，2 不要」。没选的会留着，发 /ideas 找回来。",
}


def keep_suggestions(args):
    """The report's suggestion list goes on the open list (``/ideas``), whichever chat it is for."""
    module = suggestions_module()
    if module is None or args.status not in ("success", "question"):
        return
    body = _read_text(os.path.join(args.run_dir, "result.md"))
    kept = module.record(args.run_dir, args.agent, args.run_id, body)
    if kept:
        log(f"kept {kept} suggestion(s)")


def web_chat_url(session_id, config_path=None):
    """HaloWebUI's page for the Telegram / QQ conversation *session_id* ("" without a
    public_url, or for a cron session, which HaloWebUI does not import)."""
    session_id = (session_id or "").strip()
    if not WEB_SESSION_ID_RE.match(session_id) or CRON_SESSION_RE.match(session_id):
        return ""
    try:
        with open(config_path or HALO_TEAMS_CONFIG, encoding="utf-8") as handle:
            base = str((json.load(handle).get("halowebui") or {}).get("public_url") or "")
    except (OSError, ValueError, AttributeError):
        return ""
    base = base.strip().rstrip("/")
    return f"{base}/c/{session_id}" if base.startswith(("https://", "http://")) else ""


def deliver_direct(args, record, save, platform, chat_id, session_id, agent_session, sessions):
    """Report a detached run to its gateway chat, retrying like the HaloWebUI path."""
    given_back = given_back_line(args.run_id)
    digest = build_digest(args.run_id, args.status, args.run_dir, agent_session, agent=args.agent, chat=True,
                          followups=getattr(args, "followups", ""), web_link=web_chat_url(session_id),
                          picks=PICK_HINTS.get(platform, ""), given_back=given_back, joint=getattr(args, "joint", None))
    notice = build_session_notice(
        args.run_id, args.status, args.run_dir, agent_session, digest, agent=args.agent,
        answer_command=args.answer_command,
    )
    # The session keeps the whole report (the next turn answers from it); the chat gets it short.
    short = build_digest(args.run_id, args.status, args.run_dir, agent_session, agent=args.agent, chat=True,
                         followups=getattr(args, "followups", ""), web_link=web_chat_url(session_id),
                         brief=True, picks=PICK_HINTS.get(platform, ""), given_back=given_back,
                         joint=getattr(args, "joint", None))
    if short != digest:
        full_path = os.path.join(args.run_dir, "delivery-full.md")
        with open(full_path, "w", encoding="utf-8") as handle:
            # Its files went out with the short one.
            handle.write("\n".join(line for line in digest.splitlines() if not line.startswith("MEDIA:")))
        os.chmod(full_path, 0o600)
        digest = short
        record["brief"] = True
    record["attempted"] = True
    record["delivery"] = f"{platform}-direct"
    record["chat_id"] = chat_id
    # An automatic continuation (reclaude's auto_chain) has no launching turn to wait for.
    if not read_meta(args.run_dir).get("auto_chain"):
        try:
            since = os.path.getmtime(os.path.join(args.run_dir, "task.md"))
        except OSError:
            since = time.time()
        cron = CRON_SESSION_RE.match(session_id or "")
        if cron:
            executions_db = os.path.join(os.path.dirname(args.state_db), "cron", "executions.db")
            waited = wait_for_cron_delivery(cron.group(1), executions_db)
            record["waited_for"] = "cron delivery"
        else:
            waited = wait_for_launch_reply(session_id, since, db_path=args.state_db)
            if waited is None and os.environ.get("RUNNER_LAUNCH_REPLY_WAIT", "").strip() in ("0", "0.0"):
                # A chain's next round or a resume by autopilot-supervisor: no turn launched
                # it, so nothing will reply first (waiting held each such report back 60 s).
                waited = "off"
        record["waited_for_launch_reply"] = waited if waited is not None else "gave up"
    attempt = 0
    while True:
        attempt += 1
        result = deliver_to_chat(platform, chat_id, sessions, args.run_dir, digest, notice,
                                 run=(args.agent, args.run_id, args.status))
        if result.get("success"):
            record["delivered_at"] = datetime.datetime.now().isoformat(timespec="seconds")
            for key in ("message_id", "mirrored", "mirror_target", "mirror_sessions"):
                if key in result:
                    record[key] = result[key]
            log(f"sent the report to {platform} chat {chat_id} (session record: "
                f"{result.get('mirror_target', '?')} mirrored={result.get('mirrored')})")
            save()
            return 0
        record["error"] = result.get("error", "")
        if result.get("uncertain"):
            # The request reached the platform and only its reply timed out: the message is
            # most likely in the chat already, and a resend would post it a second time.
            record["uncertain"] = True
            record["attempts"] = attempt
            log(f"attempt {attempt}: {platform} reply timed out after the request went out "
                f"({record['error'][:200]}); not resending, it most likely arrived "
                f"(session record: {result.get('mirror_target', '?')} mirrored={result.get('mirrored')})")
            save()
            return 0
        log(f"attempt {attempt}: {platform} delivery failed: {record['error'][:200]}"
            f"{' (will retry)' if attempt < RETRY_ATTEMPTS else ''}")
        if attempt >= RETRY_ATTEMPTS:
            break
        time.sleep(RETRY_INTERVAL_SECONDS)
    record["failed"] = True
    record["attempts"] = attempt
    log(f"giving up after {attempt} attempts; the report stays in {args.run_dir}/result.md")
    save()
    return 0


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--status", required=True)
    parser.add_argument("--launch-task-file", default="")
    parser.add_argument("--parent-run", default="")
    parser.add_argument(
        "--agent",
        default="reclaude",
        help="agent label used in the notice text (reclaude, cchclaude, anyclaude, officlaude, codex, agy, offiagy)",
    )
    parser.add_argument(
        "--runner-name",
        default="reclaude-runner",
        help="payload `source` and User-Agent of the notification",
    )
    parser.add_argument(
        "--tool-marker",
        default="reclaude-run.sh",
        help="substring identifying the launching tool call in state.db",
    )
    parser.add_argument(
        "--answer-command",
        default="reclaude-run.sh answer",
        help="command the follow-up turn should use to resume the session",
    )
    parser.add_argument(
        "--config-file",
        action="append",
        default=[],
        help="KEY=VALUE config path; repeatable, layered in order (earlier file wins "
        "per key, a file that defines nothing usable is skipped over)",
    )
    parser.add_argument(
        "--version",
        action="version",
        version=SCRIPT_VERSION,
        help="print the script version (install guards compare it before overwriting)",
    )
    parser.add_argument(
        "--origin-session",
        default="",
        help="hermes session that launched this run (HERMES_SESSION_ID at launch); "
        "defaults to meta.json's origin_session_id",
    )
    parser.add_argument(
        "--origin-platform",
        default="",
        help="platform of that session (HERMES_SESSION_PLATFORM at launch), used only "
        "when state.db has no row for it",
    )
    parser.add_argument(
        "--state-db", default=STATE_DB, help="Hermes state DB (always opened read-only)"
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="resolve origin only; no HTTP request or run-file changes",
    )
    args = parser.parse_args()

    if args.dry_run:
        return notify(args)
    with open(os.path.join(args.run_dir, "notify.lock"), "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        receipt_dir = args.run_dir
        if os.environ.get("RUNNER_SUPPRESS_NOTIFY") == "1":
            return 0
        # Continuation precedes origin/config/display/dedupe checks.
        if args.agent == "reclaude":
            outcome = _continue_run(args.run_dir)
            if outcome.get("state") == "finished":
                args.run_id = outcome["target_run_id"]
                args.run_dir = outcome["target_dir"]
                args.status = outcome["codex_status"]
                args.agent = "codex"
                args.runner_name = "codex-runner"
                args.answer_command = "codex-run.sh answer"
                args.tool_marker = "codex-run.sh"
            elif outcome.get("state") == "launching":
                log("Codex continuation outcome pending; final report deferred")
                return 0
        previous = read_meta_notification(receipt_dir)
        if previous.get("delivered_at") and previous.get("run_id") == args.run_id:
            log("notification already delivered; duplicate skipped")
            return 0
        args.receipt_dir = receipt_dir
        try:
            args.followups = send_followups(args)
        except Exception as exc:  # never cost the report
            log(f"followups: {exc}")
        args.joint = settle_joint(args)
        return notify(args)


# What the user added while the run worked ("/officlaude 补充 …", gateway/runner_followups.py).
FOLLOWUPS_PY = os.path.join(os.environ.get("HERMES_AGENT_DIR", "/usr/local/lib/hermes-agent"),
                            "gateway", "runner_followups.py")
FOLLOWUP_LAUNCH_TIMEOUT_SECONDS = 120


def send_followups(args):
    """After a success: the next round of the same session with what was added meanwhile.
    Returns the report's line about it ("" when nothing was added)."""
    if not os.path.exists(FOLLOWUPS_PY):
        return ""
    spec = importlib.util.spec_from_file_location("runner_followups", FOLLOWUPS_PY)
    followups = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(followups)
    waiting = followups.pending(args.run_dir)
    if not waiting:
        return ""
    later = f"📌 你中途补充的 {len(waiting)} 条要求还没做，下次接着做时会一起带上。"
    if args.status != "success":
        return later
    texts = followups.take(args.run_dir)
    if not texts:
        return ""  # a 继续 sent just now has them
    task_file = os.path.join(args.run_dir, "followups.task.md")
    started = ""
    try:
        with open(task_file, "w", encoding="utf-8") as handle:
            handle.write(followups.task_text(texts, agent=args.agent, run_id=args.run_id))
        os.chmod(task_file, 0o600)
        started = launch_answer(args, task_file)
    finally:
        if not started:
            followups.restore(args.run_dir, texts)
    if not started:
        return later
    return f"📌 你中途补充的 {len(texts)} 条要求已在同一个会话里接着做，运行编号 `{started}`。"


def launch_answer(args, task_file):
    """Start ``<agent>-run.sh answer`` in the background; the new run's id, "" when none started."""
    meta = read_meta(args.run_dir)
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), f"{args.agent}-run.sh")
    # Not this run's scope, log, vault receipts or notice switch: the new run has its own.
    env = {key: value for key, value in os.environ.items()
           if not key.endswith("_SCOPE_UNIT") and not key.startswith("VAULT_ARCHIVE_")
           and key not in ("RUNNER_DETACHED_LOG", "RUNNER_SUPPRESS_NOTIFY")}
    for key, value in (("HERMES_SESSION_ID", meta.get("origin_session_id")),
                       ("HERMES_SESSION_PLATFORM", meta.get("origin_platform") or meta.get("origin_source")),
                       ("HERMES_SESSION_CHAT_ID", meta.get("origin_chat_id"))):
        if value:
            env[key] = str(value)
    proc = subprocess.run([script, "answer", args.run_id, "--detach", "--task-file", task_file], env=env,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                          timeout=FOLLOWUP_LAUNCH_TIMEOUT_SECONDS)
    match = re.search(rf"==== {re.escape(args.agent)} run (\S+) started", proc.stdout or "")
    log(f"followups: answer exited {proc.returncode}, new run {match.group(1) if match else '-'}")
    return match.group(1) if proc.returncode == 0 and match else ""


def _continue_run(run_dir):
    # This host-only helper is needed for reclaude continuation, not for importing the
    # notifier's report/media helpers or inspecting its version in a clean checkout.
    spec = importlib.util.spec_from_file_location(
        "runner_fallback", os.path.join(os.path.dirname(__file__), "runner_fallback.py"))
    runner_fallback = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner_fallback)
    return runner_fallback.continue_run(run_dir)


def read_meta_notification(run_dir):
    path = Path(run_dir) / "notify.json"
    return json.loads(path.read_text()) if path.exists() else {}


def notify(args):
    record = {
        "run_id": args.run_id,
        "status": args.status,
        "agent": args.agent,
        "attempted": False,
    }
    record_path = os.path.join(getattr(args, "receipt_dir", args.run_dir), "notify.json")

    def save():
        if args.dry_run:
            print(json.dumps({**record, "dry_run": True}, ensure_ascii=False))
            return
        try:
            with open(record_path, "w", encoding="utf-8") as handle:
                json.dump(record, handle, ensure_ascii=False, indent=2)
        except OSError:
            pass

    # What the runner recorded at launch beats anything reconstructed afterwards.
    meta = read_meta(args.run_dir)
    origin = recorded_origin(
        meta,
        args.origin_session,
        args.origin_platform,
        db_path=args.state_db,
    )
    resolved_by = "runner"
    if not origin:
        resolved_by = "state.db"
        origin = find_origin(
            args.run_id,
            args.launch_task_file,
            args.parent_run,
            tool_marker=args.tool_marker,
            db_path=args.state_db,
        )
    if not origin:
        record["skipped"] = "origin session not found"
        log(
            "notify skipped: the runner recorded no launching session and none could be "
            "found in state.db"
        )
        save()
        return 0
    session_id, source = origin
    record["origin_session"] = session_id
    record["origin_source"] = source
    record["origin_resolved_by"] = resolved_by
    log(f"origin session {session_id} (source={source or '?'}) resolved from {resolved_by}")
    # --detach (runner-detach.py) leaves this in the runner's environment, and nothing but
    # this notifier reports a detached run: there is no gateway watcher behind it.
    detached = bool(os.environ.get("RUNNER_DETACHED_LOG", "").strip())
    record["launch"] = "detached" if detached else "background"
    direct = (
        source in DIRECT_PLATFORMS and detached and direct_delivery_enabled()
    )
    if not args.dry_run and (direct or source == "api_server"):
        try:
            keep_suggestions(args)
        except Exception as exc:  # never cost the report
            log(f"suggestions: {type(exc).__name__}: {exc}")
    chat_id = (meta.get("origin_chat_id") or os.environ.get("HERMES_SESSION_CHAT_ID") or "").strip()
    agent_session = meta.get("session_id", "") or meta.get("thread_id", "")
    if args.dry_run:
        record["chat_id"] = session_id if source == "api_server" else (chat_id if direct else None)
        if direct:
            record["would_deliver"] = f"{source}:{chat_id or '?'}"
        save()
        return 0
    if source != "api_server":
        if direct:
            if not chat_id:
                record["skipped"] = f"origin is {source} but the runner recorded no chat id"
                log(f"notify skipped: {record['skipped']}")
                save()
                return 0
            # The launching session, then the ones earlier rounds came from.
            sessions = list(dict.fromkeys([session_id, *chat_sessions(session_id, args.run_dir, args.state_db)]))
            result = deliver_direct(args, record, save, source, chat_id, session_id, agent_session, sessions)
            if record.get("delivered_at") or record.get("uncertain"):
                for sid in sessions:
                    refresh_web_chat(args, record, save, sid,
                                     "web_refresh" if sid == session_id else f"web_refresh {sid}")
            file_run_videos(args, record, save, source)
            return result
        record["skipped"] = f"origin is {source}; gateway delivers"
        log(
            f"notify skipped: origin session {session_id} came from {source}; the gateway delivers there"
        )
        save()
        file_run_videos(args, record, save, source)
        return 0

    config, config_sources = load_config(args.config_file)
    url = config.get("HALOWEBUI_NOTIFY_URL", "").strip()
    token = config.get("HALOWEBUI_NOTIFY_TOKEN", "").strip()
    record["config_files"] = config_sources
    missing = missing_config_keys(config)
    if missing:
        record["skipped"] = "notify not configured"
        record["config_missing"] = missing
        looked_at = ", ".join(entry["path"] for entry in config_sources) or "(none)"
        log(f"notify skipped: {' / '.join(missing)} not set in any config file ({looked_at})")
        save()
        return 0

    payload = {
        "chat_id": session_id,
        "source": args.runner_name,
        "run_id": args.run_id,
        "prompt": build_prompt(
            args.run_id,
            args.status,
            args.run_dir,
            agent_session,
            agent=args.agent,
            answer_command=args.answer_command,
        ),
    }
    if direct_delivery_enabled():
        # A HaloWebUI that knows mode=display shows the report as the reply, with no model
        # turn; an older one ignores these keys and runs the prompt above.
        digest = build_digest(args.run_id, args.status, args.run_dir, agent_session, agent=args.agent,
                              max_chars=HALOWEBUI_DIGEST_MAX_CHARS, followups=getattr(args, "followups", ""),
                              given_back=given_back_line(args.run_id), joint=getattr(args, "joint", None))
        payload["mode"] = "display"
        payload["content"] = digest
        # The user turn HaloWebUI shows above the report: the notice's first line.
        payload["notice"] = build_session_notice(
            args.run_id, args.status, args.run_dir, agent_session, "", agent=args.agent,
            answer_command=args.answer_command,
        ).splitlines()[0]
    record["attempted"] = True
    record["chat_id"] = session_id
    attempt = 0
    busy_attempts = 0
    other_attempts = 0
    while True:
        attempt += 1
        try:
            status, body = post_notification(
                url, token, payload, user_agent=f"{args.runner_name}/1.0"
            )
            record["http_status"] = status
            record["response"] = body
            record["delivered_at"] = datetime.datetime.now().isoformat(
                timespec="seconds"
            )
            log(f"notified HaloWebUI chat {session_id}: HTTP {status} {body[:160]}")
            save()
            note_in_chats(args, record, save, session_id, agent_session)
            return 0
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", "replace")[:300] if exc.fp else ""
            record["http_status"] = exc.code
            record["response"] = body
            busy = exc.code == BUSY_HTTP_STATUS
            retryable = busy or exc.code == 429 or exc.code >= 500
            log(
                f"attempt {attempt}: HTTP {exc.code} {body[:160]}{' (will retry)' if retryable else ''}"
            )
            if not retryable:
                break
            if busy:
                busy_attempts += 1
            else:
                other_attempts += 1
        except (urllib.error.URLError, OSError) as exc:
            log(f"attempt {attempt}: {exc} (will retry)")
            other_attempts += 1
        # Each failure class spends its own budget, so a chat that stays busy cannot be
        # cut short by the budget meant for broken servers, and vice versa. Whichever
        # budget runs out first ends the loop, which keeps the total bounded.
        if busy_attempts >= BUSY_RETRY_ATTEMPTS or other_attempts >= RETRY_ATTEMPTS:
            break
        time.sleep(RETRY_INTERVAL_SECONDS)
    record["failed"] = True
    record["attempts"] = attempt
    record["busy_attempts"] = busy_attempts
    log(
        f"giving up after {attempt} attempts ({busy_attempts} of them a busy chat); "
        "the user can ask Hermes for the run result by run id"
    )
    save()
    note_in_chats(args, record, save, session_id, agent_session)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # never break the runner
        log(f"notify crashed: {exc}")
        sys.exit(0)
