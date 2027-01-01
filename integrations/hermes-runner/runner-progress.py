#!/usr/bin/env python3
"""runner-progress.py — report a detached runner's progress to the HaloWebUI chat that launched it.

A runner started from HaloWebUI with `--detach` (reclaude, cchclaude, anyclaude, officlaude, codex, agy, offiagy) works for many
minutes after the hermes turn that launched it has ended; until its report arrives the
chat knows nothing, and asking hermes "查看进度" cost a two-minute model turn. This
reporter is started next to the runner by runner-detach.py (HaloWebUI launches only). It
reads the run directory — meta.json (status, started_at) and progress.log (the
`[tool#N] Tool: detail` lines) — and POSTs `mode=progress` to the notification endpoint
the completion report uses:

  * once as soon as the run directory exists ("started"),
  * once more about FIRST_UPDATE_SECONDS in, so a two-minute run shows what it is
    doing instead of only "已运行 N 分钟",
  * then whenever the step count or what the agent says it is doing has moved, at most
    once per MIN_GAP_SECONDS (15 s, checked every CHECK_SECONDS = 5 s: with 60 s / 15 s
    the page ran a minute or two behind the Telegram progress message, 2026-12-06),
  * at least every --interval seconds (default 180, RUNNER_PROGRESS_INTERVAL) while
    nothing moves,
  * and once when meta.json says the run is over (the report itself follows from
    reclaude-notify.py and replaces the progress line in the chat).

When the runner resumes the same session by itself — max turns reached, or parked until
the quota resets (meta.json auto_resume=scheduled|started, auto_resume_run=<id>-aN) — the
reporter goes on with that run: the continuation used to work for an hour with nothing
on the chat's banner. It waits for the continuation's directory (through a quota wait,
unless the parked run is stopped) and reports it the same way, at most MAX_CONTINUATIONS
times.

The chat shows "reclaude · 已运行 12 分钟 · 第 198 步 · 最近：<what the agent last said it is doing>"
(its last command, "Bash: npm test", until it has said anything).

Config: HALOWEBUI_NOTIFY_URL / HALOWEBUI_NOTIFY_TOKEN from the same KEY=VALUE files the
notifier reads (RECLAUDE_NOTIFY_CONFIG, then each --config-file, earlier file winning per
key; default /root/.hermes/reclaude-runner.env). Missing config or an unreachable
HaloWebUI never affects the runner: this process only reads the run directory.

Stdlib only.
"""
import argparse
import datetime
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

SCRIPT_VERSION = "2026-12-19.1"
DEFAULT_CONFIG = "/root/.hermes/reclaude-runner.env"
REQUIRED_KEYS = ("HALOWEBUI_NOTIFY_URL", "HALOWEBUI_NOTIFY_TOKEN")
RUNNING_STATUSES = {"", "running", "queued", "starting", "waiting", "retrying"}
CHECK_SECONDS = 5
DEFAULT_INTERVAL = 180
FIRST_UPDATE_SECONDS = 40
MIN_GAP_SECONDS = 15
MAX_LIFETIME_SECONDS = 12 * 3600
MISSING_RUN_DIR_SECONDS = 300
HTTP_TIMEOUT_SECONDS = 10
TAIL_BYTES = 64 * 1024
ACTIVITY_MAX_CHARS = 240
MAX_CONTINUATIONS = 8
# After a run ends the runner still classifies it and may schedule a continuation
# (auto_resume=…) before it notifies (notify.json): wait this long for either.
SETTLE_SECONDS = 90
SETTLE_CHECK_SECONDS = 3
AUTO_RESUMING = ("scheduled", "started")
# Endings the runner never continues by itself: reported at once, no settling.
FINAL_STATUSES = {"success", "finished", "question", "stopped", "cancelled", "quota_blocked"}
_RUN_ID_RE = re.compile(r"^[0-9]{8}-[0-9]{6}-[0-9a-f]{6,32}(?:-a[0-9]+)*$")

_TOOL_STEP_RE = re.compile(r"\[tool#(\d+)\]")
_LINE_PREFIX_RE = re.compile(r"^\d{2}:\d{2}:\d{2}\s+\[[^\]]+\]\s*")
# What the agent last said it is doing ("本机重启后已核对…，现在查 jp/sg 的失败服务") reads better
# than its last shell command; the command is the fallback (no narration yet, or a runner that
# writes none). Same rule as the Telegram "/reclaude 进度" reply (gateway/runner_dispatch.py).
_NARRATION_RE = re.compile(r"^\d{2}:\d{2}:\d{2}\s+\[assistant\]\s*(.+)$")
# Claude Code retrying a failed API request by itself (reclaude-stream.py writes the line): while
# that is the newest line, it is what the run is doing — anyrouter can take minutes to answer.
_RETRY_RE = re.compile(r"^\d{2}:\d{2}:\d{2}\s+\[api-retry\]\s*(.+)$")
# The runner's own bookkeeping, not what the agent is doing: agy's first lines are
# "[gateway] model=…" and "[init] conversation=?" (the banner showed the latter as 在做).
_HOUSEKEEPING_RE = re.compile(r"^(?:====|\[(?:init|gateway|result|protocol|runner)\])")
# Progress lines echo commands; a token in one must not end up on screen.
_SECRET_RES = (
    re.compile(r"(?i)\b(authorization:\s*bearer)\s+\S+"),
    re.compile(r"(?i)\b(bearer)\s+[A-Za-z0-9._~+/=-]{12,}"),
    re.compile(
        r"(?i)\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|ACCESS_KEY)[A-Z0-9_]*)=\S+"
    ),
    re.compile(r"\b(sk|ghp|gho|github_pat|xox[bap])[-_][A-Za-z0-9_-]{10,}"),
)


def redact(text):
    for pattern in _SECRET_RES:
        text = pattern.sub(lambda m: f"{m.group(1)} [redacted]" if m.lastindex else "[redacted]", text)
    return text


def read_config(paths):
    config = {}
    for path in paths:
        try:
            with open(path, encoding="utf-8") as handle:
                for line in handle:
                    line = line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    key, value = line.split("=", 1)
                    key = key.strip()
                    value = value.strip().strip('"').strip("'")
                    if key and value and key not in config:
                        config[key] = value
        except OSError:
            continue
    return config


def config_paths(extra):
    paths = []
    override = os.environ.get("RECLAUDE_NOTIFY_CONFIG", "").strip()
    if override:
        paths.append(override)
    paths.extend(extra or [DEFAULT_CONFIG])
    return paths


def read_meta(run_dir):
    try:
        with open(os.path.join(run_dir, "meta.json"), encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def parse_started_at(value):
    text = str(value or "").strip()
    for fmt in ("%Y-%m-%d %H:%M:%S %z", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.datetime.strptime(text, fmt).timestamp()
        except ValueError:
            continue
    try:
        # agy writes isoformat() with microseconds ("2026-10-03T06:19:45.960782+00:00"): without
        # this its banner never showed how long it had been running.
        return datetime.datetime.fromisoformat(text).timestamp()
    except ValueError:
        pass
    try:
        return float(text)
    except ValueError:
        return None


def read_progress(run_dir):
    """(step, last activity) from the tail of progress.log."""
    path = os.path.join(run_dir, "progress.log")
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as handle:
            handle.seek(max(0, size - TAIL_BYTES))
            tail = handle.read().decode("utf-8", "replace")
    except OSError:
        return None, ""
    steps = [int(value) for value in _TOOL_STEP_RE.findall(tail)]
    step = max(steps) if steps else None
    lines = [line for line in tail.splitlines() if line.strip()]
    retrying = _RETRY_RE.match(lines[-1]) if lines else None
    last = retrying.group(1) if retrying else next(
        (match.group(1) for match in map(_NARRATION_RE.match, reversed(lines)) if match), "")
    for line in reversed(tail.splitlines()) if not last else ():
        line = line.strip()
        if not line or "[tool-result]" in line or _HOUSEKEEPING_RE.match(line):
            continue
        last = _LINE_PREFIX_RE.sub("", line)
        break
    last = redact(" ".join(last.split()))
    if len(last) > ACTIVITY_MAX_CHARS:
        last = last[: ACTIVITY_MAX_CHARS - 1] + "…"
    return step, last


# The last steps one by one, for the fight a running task is shown as (HaloWebUI orbit/battle.ts):
# what kind of step, what it was about, whether it failed. Never the command itself. A kind is read
# off what is run, not off what is mentioned: "cat deploy.sh" looks something up, it releases nothing.
BEATS = 16
_BEAT_RE = re.compile(r"^(?:\d{2}:\d{2}:\d{2}\s+)?\[(tool#(\d+)|tool-result)\]\s*(.*)$")
_SHELL_RE = re.compile(r"^(?:Bash|shell|运行命令|exec_command|run_command)\s*:\s*|^(?:/bin/)?(?:ba|z)?sh -l?c\s+[\"']?")
# where a command starts: the line, after ; & | (, or after what only wraps it
_AT = (r"(?:^|[;&|(\n]\s*|\b(?:do|then|else)\s+)"
       r"(?:(?:[A-Za-z_]\w*=\S*|env|sudo|time|nohup|npx|timeout\s+\S+|python3?\s+-m|cd\s+\S+\s*(?:;|&&))\s+)*")
_RELEASES = (
    (_AT + r"git\s+(?:-C\s+\S+\s+)?push\b", "推送代码"),
    (_AT + r"(?:ba)?sh\s+\S*deploy\.sh\b", "部署上线"),
    (_AT + r"docker\s+compose\s+(?:\S+\s+)*?up\b", "部署上线"),
    (_AT + r"gh\s+(?:run|workflow)\s+(?:watch|view|run|rerun|list)\b", "等构建"),
    (_AT + r"gh\s+(?:pr|release)\s+(?:create|merge)\b", "提交合并"),
    (_AT + r"git\s+(?:-C\s+\S+\s+)?(?:commit|tag)\b", "提交代码"),
    (_AT + r"git\s+(?:-C\s+\S+\s+)?(?:merge|cherry-pick|rebase)\b", "合并代码"),
    (_AT + r"systemctl\s+(?:--\S+\s+)*(?:restart|reload)\b", "重启服务"),
)
_TESTS = (
    (_AT + r"(?:\S*/)?(?:vitest|jest)\b", "前端单测"),
    (_AT + r"(?:\S*/)?(?:pytest|unittest)\b|\bpython\S*\s+-m\s+(?:pytest|unittest)\b", "后端单测"),
    (_AT + r"(?:\S*/)?(?:svelte-check|tsc|mypy)\b", "类型检查"),
    (_AT + r"(?:\S*/)?(?:ruff|eslint|gofmt|shellcheck)\b|\bnode\s+--check\b", "语法检查"),
    (_AT + r"(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|lint|check)\S*", "跑测试"),
    (_AT + r"(?:go\s+(?:test|vet)|cargo\s+test|pc-repo)\b", "跑测试"),
    (r"readonly_web\.py|\bplaywright\b", "看页面"),
    (r"\bcurl\b[^;|]*/health\b", "健康检查"),
)
_EDITS = re.compile(
    r"^(?:Write|Edit|MultiEdit|NotebookEdit|file_change|edit_file|write_file|apply_patch|改文件|写文件)\b"
    r"|\bsed\s+(?:-\S+\s+)*-i|\bperl\s+-\w*i|(?:^|\s)(?:cat|tee)\s*>{1,2}\s*[^&\s]|\|\s*tee\s|\bapply_patch\b"
    r"|write_text\(|\.write\(|\.replace\(|open\([^)]*[\"'][wa]b?[\"']|" + _AT + r"(?:mv|cp|rm|mkdir|touch|chmod|ln)\s")
_WEB = re.compile(r"^(?:WebSearch|WebFetch|web_search|搜索网页|打开网页|browser)\b|\bhalo-search\b|\bsmart-search\b|\bcurl\b[^;|]*https?://(?!127\.|localhost)")
_LOOKS = re.compile(
    r"^(?:Read|Grep|Glob|LS|ToolSearch|read_file|读文件|找文件|搜索代码|列目录|view_image)\b|^mcp\b"
    r"|\b(?:rg|grep|cat|sed|head|tail|ls|fd|find|wc|jq|awk|diff|stat|du|df|ps|sqlite3|journalctl|identify|ffprobe)\b"
    r"|\bgit\s+(?:-C\s+\S+\s+)?(?:log|show|diff|status|blame|branch|fetch|ls-files)\b|\bdocker\s+(?:ps|logs|inspect|exec|images)\b"
    r"|\bvault-archive\.py\b|\.read(?:_text)?\(|\bjson\.load")
_FILE_RE = re.compile(r"([\w.\-\[\]()+@]+\.(?:svelte|tsx?|jsx?|mjs|py|go|rs|kts?|java|css|html|md|json|ya?ml|toml|sh|sql|txt|log|png|jpe?g|webp|svg|mp4|xlsx?|docx?|pptx?|pdf))(?![\w.])")
_FAILED_RE = re.compile(r"^(?:ERROR|err(?:or)?|fail(?:ed)?)\b", re.I)


def classify_step(text):
    """('scout' | 'forge' | 'test' | 'ship' | 'web' | 'other', what it was about) of one tool line."""
    call = _SHELL_RE.sub("", _SHELL_RE.sub("", str(text or "").strip()))  # codex: shell: /bin/bash -lc '…'
    for rules, kind in ((_RELEASES, "ship"), (_TESTS, "test")):
        for pattern, name in rules:
            if re.search(pattern, call):
                return kind, name
    files = _FILE_RE.findall(call)
    name = redact(files[0])[:40] if files else ""
    if _EDITS.search(call):
        return "forge", name
    if _WEB.search(call):
        return "web", ""
    if _LOOKS.search(call):
        return "scout", name
    return "other", ""


def read_beats(run_dir, limit=BEATS):
    """The last steps, oldest first: [{"n": step, "k": kind, "w": what, "f": 1 when it failed}]."""
    try:
        with open(os.path.join(run_dir, "progress.log"), "rb") as handle:
            handle.seek(0, os.SEEK_END)
            handle.seek(max(0, handle.tell() - TAIL_BYTES))
            tail = handle.read().decode("utf-8", "replace")
    except OSError:
        return []
    beats, waiting = [], []
    for line in tail.splitlines():
        match = _BEAT_RE.match(line)
        if not match:
            continue
        if match.group(2):
            kind, what = classify_step(match.group(3))
            beat = {"n": int(match.group(2)), "k": kind, "w": what}
            beats.append(beat)
            waiting.append(beat)
        elif waiting:  # results come in the order of the calls
            beat = waiting.pop(0)
            if _FAILED_RE.match(match.group(3)):
                beat["f"] = 1
    return beats[-limit:]


def _clock(text):
    """'2026-09-28 04:30:59 +0800' -> '04:30' in that offset (with the date when it is not today there)."""
    try:
        moment = datetime.datetime.strptime(str(text or "").strip(), "%Y-%m-%d %H:%M:%S %z")
    except ValueError:
        return str(text or "")
    today = datetime.datetime.now(moment.tzinfo).date()
    return moment.strftime("%H:%M") if moment.date() == today else moment.strftime("%m-%d %H:%M")


_SESSION_ID = re.compile(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}")
_CLAUDE = {"officlaude": ".claude-official", "cchclaude": ".claude-thirdparty",
           "anyclaude": ".claude-thirdparty", "reclaude": ".rec/claude/accounts"}
_EFFORTS = {"none", "minimal", "low", "medium", "high", "xhigh", "max", "auto"}
EFFORT_LABELS_ZH = {
    "none": "关闭",
    "minimal": "极低",
    "low": "低",
    "medium": "中",
    "high": "高",
    "xhigh": "超高",
    "max": "最大",
    "auto": "自动",
}


def _model_fields(model, effort, source="runtime"):
    # Only a model identifier and a known effort level may cross the report boundary.
    model = str(model or "").strip().removeprefix("gemini-api://models/")
    effort = str(effort or "").strip().lower()
    if (not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_./+()\[\] -]{0,127}", model)
            or redact(model) != model):
        model = ""
    if effort not in _EFFORTS:
        effort = ""
    if not (model or effort):
        return {}
    return {"model": model, "reasoning_effort": effort, "model_source": source}


def format_model_label(fields):
    """Human-readable '<model> · 思考强度 <档位>[（配置）]' for chat/report lines; '' when empty."""
    if not isinstance(fields, dict):
        return ""
    model = re.sub(r"\[[^\]]*\]$", "", str(fields.get("model") or "").strip())
    effort = str(fields.get("reasoning_effort") or "").strip().lower()
    parts = []
    if model:
        parts.append(model)
    if effort:
        parts.append(f"思考强度 {EFFORT_LABELS_ZH.get(effort, effort)}")
    if not parts:
        return ""
    suffix = "（配置）" if fields.get("model_source") == "config" else ""
    return " · ".join(parts) + suffix


def _codex_config():
    """Top-level model & model_reasoning_effort from $CODEX_HOME/config.toml (before any [section])."""
    cfg = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "config.toml"
    model, effort = "", ""
    try:
        for raw in cfg.read_text(encoding="utf-8").splitlines():
            line = raw.split("#", 1)[0].strip()
            if not line:
                continue
            if line.startswith("["):
                break
            m = re.match(r'^model\s*=\s*"([^"]+)"$', line)
            if m:
                model = m.group(1)
                continue
            e = re.match(r'^model_reasoning_effort\s*=\s*"([^"]+)"$', line)
            if e:
                effort = e.group(1)
    except OSError:
        return "", ""
    return model, effort


def _claude_config(agent, model_hint=""):
    """Configured model / effortLevel from a single-account Claude settings.json (never reclaude)."""
    if agent == "reclaude" or agent not in _CLAUDE:
        return "", ""
    path = Path.home() / _CLAUDE[agent] / "settings.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return "", ""
    if not isinstance(data, dict):
        return "", ""
    model = str(data.get("model") or "").strip()
    effort = ""
    ms = data.get("modelSettings")
    if isinstance(ms, dict):
        lookup = re.sub(r"\[[^\]]*\]$", "", str(model_hint or "").strip())
        entry = ms.get(lookup) if lookup else None
        if isinstance(entry, dict) and entry.get("effortLevel"):
            effort = str(entry["effortLevel"]).strip()
    if not effort and data.get("effortLevel"):
        effort = str(data["effortLevel"]).strip()
    return model, effort


def _session_path(agent, meta):
    """Resolve only the session the launcher recorded, never the newest session in a project."""
    home = Path.home()
    sid = str(meta.get("thread_id") or meta.get("session_id") or "")
    if not _SESSION_ID.fullmatch(sid):
        return None
    if agent == "codex":
        # Codex uses UUIDv7. The session date is the thread's creation date, even on resume.
        created = int(sid.replace("-", "")[:12], 16) / 1000
        codex_home = Path(os.environ.get("CODEX_HOME") or home / ".codex")
        sessions = codex_home / "sessions"
        for offset in (0, -86400, 86400):
            day = datetime.datetime.fromtimestamp(created + offset).strftime("%Y/%m/%d")
            path = next((sessions / day).glob(f"rollout-*-{sid}.jsonl"), None)
            if path:
                return path
        return next((codex_home / "archived_sessions").glob(f"rollout-*-{sid}.jsonl"), None)
    elif agent in _CLAUDE and meta.get("cwd"):
        folder = re.sub(r"[^A-Za-z0-9]", "-", str(meta["cwd"]))
        root = home / _CLAUDE[agent]
        prefix = "*/config/" if agent == "reclaude" else ""
        return next(root.glob(f"{prefix}projects/{folder}/{sid}.jsonl"), None)
    return None


class RunModel:
    """One cursor per run. Read appended metadata only, including a change on resume.
    The same thread can cover many runs. Never reuse its previous turn or a subagent."""
    def __init__(self):
        self.path = None
        self.offset = 0
        self.fields = {}

    def read(self, agent, meta, directory, *, allow_config=True):
        try:
            return self._read(agent, meta, directory, allow_config=allow_config)
        except (OSError, ValueError, TypeError, OverflowError, AttributeError, RecursionError):
            # Missing/partial logs must never interrupt the existing progress heartbeat.
            return self.fields

    def _read(self, agent, meta, directory, *, allow_config=True):
        if meta.get("phase") == "waiting_quota" or meta.get("status") in ("queued", "quota_blocked"):
            return {}
        model = meta.get("model")
        effort = meta.get("reasoning_effort") or meta.get("effort")
        if agent in ("agy", "offiagy"):
            source = "runtime"
            if not model:
                if self.fields:
                    return self.fields
                if not allow_config:
                    return _model_fields(model, effort, "runtime")
                settings = Path.home() / ".gemini/antigravity-cli/settings.json"
                model = json.loads(settings.read_text(encoding="utf-8")).get("model")
                source = "config"
            match = re.search(r"(?:-|\s+\()([a-z]+)\)?$", str(model), re.I)
            self.fields = _model_fields(model, effort or (match and match[1]), source)
            return self.fields

        config_used = False
        if agent in _CLAUDE and not self.fields:
            # Claude's init carries the model before the first assistant message.
            args = meta.get("provider_extra_args") or []
            for i, arg in enumerate(args):
                if arg == "--model" and i + 1 < len(args):
                    model = args[i + 1]
                elif isinstance(arg, str) and arg.startswith("--model="):
                    model = arg.partition("=")[2]
                elif arg == "--effort" and i + 1 < len(args):
                    effort = args[i + 1]
                elif isinstance(arg, str) and arg.startswith("--effort="):
                    effort = arg.partition("=")[2]
            try:
                with (Path(directory) / "events.jsonl").open("rb") as stream:
                    init = json.loads(stream.readline(256 * 1024))
                if init.get("type") == "system" and init.get("subtype") == "init":
                    model = init.get("model") or model
            except (OSError, ValueError):
                pass
            if allow_config and (not model or not effort):
                cfg_model, cfg_effort = _claude_config(agent, model_hint=model or "")
                if not model and cfg_model:
                    model = cfg_model
                    config_used = True
                if not effort and cfg_effort:
                    effort = cfg_effort
                    config_used = True
        if agent == "codex" and not self.fields and allow_config and (not model or not effort):
            cfg_model, cfg_effort = _codex_config()
            if not model and cfg_model:
                model = cfg_model
                config_used = True
            if not effort and cfg_effort:
                effort = cfg_effort
                config_used = True
        fallback = _model_fields(model, effort, source="config" if config_used else "runtime")
        started = parse_started_at(meta.get("started_at"))
        ended = parse_started_at(meta.get("ended_at") or meta.get("finished_at"))
        self.path = self.path or _session_path(agent, meta)
        if not self.path or started is None:
            return self.fields or fallback
        with self.path.open("rb") as stream:
            if os.fstat(stream.fileno()).st_size < self.offset:
                self.offset, self.fields = 0, {}
            stream.seek(self.offset)
            while True:
                line = stream.readline(1024 * 1024)
                if not line:
                    break
                if not line.endswith(b"\n"):
                    # Retry a partially written event next time. Skip oversized tool output.
                    if len(line) < 1024 * 1024:
                        break
                    while line and not line.endswith(b"\n"):
                        line = stream.readline(1024 * 1024)
                    self.offset = stream.tell()
                    continue
                self.offset = stream.tell()
                if agent == "codex" and b'"turn_context"' not in line[:150]:
                    continue
                if agent != "codex" and b'"assistant"' not in line:
                    continue
                try:
                    event = json.loads(line)
                    stamp = datetime.datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00"))
                    ts = stamp.timestamp()
                    if ts < started or (ended is not None and ts > ended + 5):
                        continue
                    if agent == "codex" and event.get("type") == "turn_context":
                        info = event["payload"]
                        fields = _model_fields(info.get("model"), info.get("effort"))
                    elif (agent in _CLAUDE and event.get("type") == "assistant"
                          and not event.get("isSidechain") and event.get("sessionId") == meta.get("session_id")):
                        live_effort = event.get("effort") or self.fields.get("reasoning_effort") or (
                            "" if config_used else effort
                        )
                        fields = _model_fields(event["message"].get("model"), live_effort)
                    else:
                        continue
                    if fields.get("model"):
                        self.fields = fields
                except (ValueError, KeyError, AttributeError, TypeError, OverflowError, RecursionError):
                    continue
        return self.fields or fallback


def read_run_model(agent, meta, directory, *, allow_config=True):
    """One-shot convenience wrapper around RunModel for progress replies and completion reports."""
    return RunModel().read(agent, meta or {}, directory, allow_config=allow_config)


def build_payload(chat_id, run_id, agent, meta, run_dir, *, final=False, model_reader=None):
    status = str((meta or {}).get("status") or "running").strip().lower()
    step, last = read_progress(run_dir)
    if not final and str((meta or {}).get("phase") or "") == "waiting_quota":
        # The quota preflight is sleeping until the reset; nothing has run yet.
        until = _clock(meta.get("waiting_until")) if meta.get("waiting_until") else "额度重置"
        step, last = None, f"额度不足，排队中，{until} 额度重置后自动开始"
    payload = {
        "chat_id": chat_id,
        "run_id": run_id,
        "mode": "progress",
        "agent": agent,
        "source": agent,
        "status": "finished" if final else "running",
        "started_at": parse_started_at((meta or {}).get("started_at")),
        "last_activity": last,
    }
    if not final:
        payload.update((model_reader or RunModel()).read(agent, meta or {}, run_dir))
    if step is not None:
        payload["step"] = step
        beats = [] if final else read_beats(run_dir)
        if beats:
            payload["beats"] = beats
    if final:
        payload["runner_status"] = status
    return payload


def post(url, token, payload):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
            "User-Agent": f"runner-progress/{SCRIPT_VERSION}",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except (urllib.error.URLError, OSError, ValueError):
        return None


def continuation_of(meta):
    """The run id the runner resumes this session as by itself (max turns, a quota wait), else ""."""
    if str((meta or {}).get("auto_resume") or "") not in AUTO_RESUMING:
        return ""
    following = str(meta.get("auto_resume_run") or "")
    return following if _RUN_ID_RE.match(following) else ""


def settle(run_dir, meta, *, sleep=time.sleep, clock=time.monotonic):
    """meta.json once the runner has decided what follows the ended run: a continuation
    (auto_resume) or its report (notify.json); after SETTLE_SECONDS, as it is."""
    if str(meta.get("status") or "").strip().lower() in FINAL_STATUSES:
        return meta
    deadline = clock() + SETTLE_SECONDS
    while ("auto_resume" not in meta and not os.path.exists(os.path.join(run_dir, "notify.json"))
           and clock() < deadline):
        sleep(SETTLE_CHECK_SECONDS)
        meta = read_meta(run_dir) or meta
    return meta


def wait_for_continuation(run_dir, next_dir, *, sleep=time.sleep, clock=time.monotonic):
    """True once the continuation's meta.json exists; False when the ended run stops waiting
    for it (stopped while parked: auto_resume=cancelled) or after MAX_LIFETIME_SECONDS."""
    deadline = clock() + MAX_LIFETIME_SECONDS
    while clock() < deadline:
        if read_meta(next_dir) is not None:
            return True
        if str((read_meta(run_dir) or {}).get("auto_resume") or "") not in AUTO_RESUMING:
            return False
        sleep(CHECK_SECONDS)
    return False


def run(args, *, sleep=time.sleep, clock=time.monotonic, send=post):
    config = read_config(config_paths(args.config_file))
    missing = [key for key in REQUIRED_KEYS if not config.get(key)]
    if missing:
        print(f"runner-progress: {' / '.join(missing)} not configured; not reporting", file=sys.stderr)
        return 0
    url, token = config["HALOWEBUI_NOTIFY_URL"], config["HALOWEBUI_NOTIFY_TOKEN"]
    run_id = args.run_id
    run_dir = os.path.join(args.runs_root, run_id)
    started = clock()
    last_post = None
    last_seen = None
    posts = 0
    hops = 0
    model_reader = RunModel()
    while True:
        elapsed = clock() - started
        meta = read_meta(run_dir)
        if meta is None:
            if elapsed > MISSING_RUN_DIR_SECONDS:
                return 0
        else:
            status = str(meta.get("status") or "").strip().lower()
            if status not in RUNNING_STATUSES:
                meta = settle(run_dir, meta, sleep=sleep, clock=clock)
                send(url, token, build_payload(args.chat_id, run_id, args.agent, meta, run_dir, final=True))
                following = continuation_of(meta)
                if not following or hops >= MAX_CONTINUATIONS:
                    return 0
                next_dir = os.path.join(args.runs_root, following)
                if not wait_for_continuation(run_dir, next_dir, sleep=sleep, clock=clock):
                    return 0
                run_id, run_dir, hops = following, next_dir, hops + 1
                model_reader = RunModel()
                started, last_post, last_seen, posts = clock(), None, None, 0
                continue
            payload = build_payload(args.chat_id, run_id, args.agent, meta, run_dir, model_reader=model_reader)
            seen = tuple(payload.get(key) for key in ("step", "last_activity", "model", "reasoning_effort", "model_source"))
            since = None if last_post is None else clock() - last_post
            due = (
                since is None
                or since >= args.interval
                or (posts == 1 and elapsed >= FIRST_UPDATE_SECONDS)
                or (seen != last_seen and since >= MIN_GAP_SECONDS)
            )
            if due:
                send(url, token, payload)
                last_post, last_seen, posts = clock(), seen, posts + 1
        if elapsed > MAX_LIFETIME_SECONDS:
            return 0
        sleep(CHECK_SECONDS)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--agent", required=True)
    parser.add_argument("--runs-root", required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--chat-id", required=True, help="the HaloWebUI chat (= hermes session id)")
    parser.add_argument(
        "--interval",
        type=float,
        default=float(os.environ.get("RUNNER_PROGRESS_INTERVAL", DEFAULT_INTERVAL) or DEFAULT_INTERVAL),
    )
    parser.add_argument("--config-file", action="append", default=[])
    args = parser.parse_args(argv)
    args.interval = max(30.0, args.interval)
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
