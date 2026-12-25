"""Project delivery pipeline for 协作台: merge → push → wait CI → deploy → clean up branch.

A team working in a git repository works safely in its own worktree and branch (``halo/<slug>``).
When the team finishes, this module either runs automatically (when ``team["auto_deploy"]`` is
enabled and the team changed files without failing acceptance) or on demand (the 「一键推送部署」
button in the 变更 tab, or Telegram's 「🚀 推送部署」 button).

Project-specific deploy recipes come from ``~/.hermes/halo-teams-deploy.json`` (overrideable via
``HALO_TEAMS_DEPLOY_CONFIG``), then built-in host recipes matched by project name (when a matched
recipe's local entry point is missing, shipping is refused rather than silently downgraded to
push-only), and finally a safe merge → push → cleanup pipeline for any other git repository.
Credentials in git/command output are always redacted.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import threading
import time
from contextlib import ExitStack
from functools import partial
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import urlencode

from . import acceptance as acceptance_report
from . import gateway_release, projects, quota, release_quota, release_repair, vault_archive
from .common import TEAM_EVENT_TASK, append_event, board_conn, logger, now, read_team, redact, update_team

CI_POLL_INTERVAL = 15
DEFAULT_CI_TIMEOUT = 1800
DEFAULT_CMD_TIMEOUT = 600
DEFAULT_REVIEW_ROUNDS = 2
DEFAULT_REVIEW_TIMEOUT = 900
FIX_TIMEOUT = 1800
FIX_MAX_TURNS = 120
REVIEW_MAX_CHARS = 8000
DEFAULT_VERIFY_TIMEOUT = 120
LOG_MAX_CHARS = 6000
_SHA_RE = re.compile(r"^[0-9a-f]{7,40}$", re.I)
_GH_REPO_RE = re.compile(r"github\.com[:/]([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?$")
_REVIEW_VERDICT_RE = re.compile(r"结论[*_`]*\s*[:：]\s*[*_`]*\s*(通过|需要修复)[*_`]*[。.]?")
_REVIEW_FENCE_RE = re.compile(r"(`{3,}|~{3,})(.*)")
# "T8 第 1 轮复审完成，结论：通过。": a sentence that ends in the verdict (after a clause break).
_REVIEW_TAIL_RE = re.compile(r"[，,；;。.！!][*_`\s]*(结论[*_`]*\s*[:：]\s*[*_`]*\s*(通过|需要修复))[*_`]*[。.！!]?[*_`]*$")
# After an inline 「结论：需要修复」 any clause may follow; after 「结论：通过」 only a new sentence:
# 「结论：通过，但测试未跑」 is a hedge, not a pass.
_INLINE_FIX_END = "，,；;。.！!（( \t"
_INLINE_PASS_END = "。.！! \t"

_inflight: set[str] = set()


class _Record(threading.local):
    """Which record the steps of this thread report into: the release, or its rollback (release_rollback)."""
    key = "deploy"


_record = _Record()
_lock = threading.Lock()


def _config_path() -> Path:
    override = os.environ.get("HALO_TEAMS_DEPLOY_CONFIG")
    if override:
        return Path(override)
    hermes_home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
    return hermes_home / "halo-teams-deploy.json"


def _load_config() -> dict:
    path = _config_path()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


HALOWEBUI_DEPLOY_SCRIPT = "/root/halowebui/deploy.sh"
PUSH_ONLY_NOTE = "只合并并推送了：这个项目没有配置部署，线上不会自动更新"
GATEWAY_DEPLOY_SCRIPT = "/root/llm-gateway/deploy.sh"


def _verify_live(name: str, read: str) -> str:
    """The check after a release: the version that answers is this commit or one after it. A container
    that runs, or a CI that ended green, may still be the old version (the theme's CI publishes nothing
    when a newer push came in between, and its page takes up to two minutes to follow). *read* prints
    the running commit, nothing while the service is not healthy."""
    return f"""
for i in $(seq 1 ${{LIVE_VERIFY_TRIES:-14}}); do
  live=$({read})
  if [ "$live" = {{sha}} ]; then echo "{name}线上已是 {{short_sha}}"; exit 0; fi
  if [ -n "$live" ] && git fetch -q origin {{base_branch}} && git merge-base --is-ancestor {{sha}} "$live"; then echo "{name}线上是更新的 $live，已包含 {{short_sha}}"; exit 0; fi
  sleep ${{LIVE_VERIFY_WAIT:-15}}
done
echo "{name}线上还是 ${{live:-读不到的版本}}，没有换到 {{short_sha}}"; exit 1
""".strip()


def _json_field(url: str, key: str) -> str:
    return f"""curl -fsS -m 15 {url} | python3 -c 'import json,sys; print(json.load(sys.stdin).get("{key}",""))' 2>/dev/null"""


THEME_VERIFY = _verify_live("监控页", _json_field("https://monitor.acedylan.us/assets/cfsm-release.json", "source_sha"))
HALOWEBUI_VERIFY = _verify_live(
    "HaloWebUI ",
    """[ "$(docker inspect -f '{{.State.Health.Status}}' halowebui 2>/dev/null)" = healthy ] && """
    + _json_field("http://127.0.0.1:3000/api/version", "build"))
GATEWAY_VERIFY = _verify_live("llm-gateway ", _json_field("http://127.0.0.1:8081/healthz", "version"))
# The Hub's page does not say its version (/api/health answers {"ok": true} only, on purpose): it is the
# checkout there, once the container runs the image last built from it.
HUB_VERIFY = _verify_live(
    "Hub ",
    "python3 /root/vps/vpsctl.py run hk-vps 'cd /root/AICheckIn && "
    """[ "$(docker inspect -f "{{.State.Health.Status}} {{.Image}}" aicheckin)" = "healthy $(docker image inspect -f "{{.Id}}" aicheckin:latest)" ] """
    "&& git rev-parse HEAD' 2>/dev/null | grep -Eox '[0-9a-f]{40}'")
WEBOBSIDIAN_VERIFY = _verify_live(
    "WebObsidian ",
    """docker inspect -f '{{if eq .State.Health.Status "healthy"}}{{index .Config.Labels "org.opencontainers.image.revision"}}{{end}}' webobsidian 2>/dev/null""")


def _builtin_profiles() -> list[tuple[Callable[[str], bool], Callable[[str], list[str]], dict]]:
    """Built-in deploy profiles for repositories on this host: (project matcher, required entry
    points, recipe). Always overridable in ~/.hermes/halo-teams-deploy.json."""
    return [
        (
            lambda top: os.path.basename(top) == "HaloWebUI",
            lambda top: [HALOWEBUI_DEPLOY_SCRIPT],
            {
                "configured": True,
                "label": "HaloWebUI（GitHub CI 构建镜像 → 拉取部署）",
                "wait_ci": True,
                "ci_workflow": "Docker Image CI",
                "ci_timeout": 1800,
                "command": f"sh {HALOWEBUI_DEPLOY_SCRIPT} {{sha}}",
                "verify_command": HALOWEBUI_VERIFY,
                "verify_timeout": 420,
                # deploy.sh may wait up to 5 minutes for running replies before it switches; killing
                # it part-way through the switch would leave no rollback
                "timeout": 900,
                "cleanup": True,
                "restart_gateway_paths": ["integrations/hermes-plugin/halowebui-teams/"],
            },
        ),
        (
            lambda top: os.path.basename(top) == "AICheckIn",
            lambda top: ["/root/vps/vpsctl.py"],
            {
                "configured": True,
                "label": "AICheckIn / Hub（hk-vps 拉取并重建容器）",
                "wait_ci": False,
                "command": (
                    "python3 /root/vps/vpsctl.py run hk-vps "
                    "'cd /root/AICheckIn && git pull --ff-only && docker compose up -d --build "
                    "&& docker image prune -f'"
                ),
                "verify_command": HUB_VERIFY,
                "verify_timeout": 420,
                "timeout": 600,
                "cleanup": True,
            },
        ),
        (
            lambda top: os.path.basename(top).lower() == "webobsidian",
            lambda top: ["/opt/webobsidian/docker-compose.yml"],
            {
                "configured": True,
                "label": "WebObsidian（GitHub CI 构建镜像 → 拉取部署）",
                "wait_ci": True,
                "ci_workflow": "Docker Image CI",
                "ci_timeout": 1800,
                "command": "cd /opt/webobsidian && docker compose pull -q && docker compose up -d && docker image prune -f",
                "verify_command": WEBOBSIDIAN_VERIFY,
                "verify_timeout": 420,
                "timeout": 600,
                "cleanup": True,
            },
        ),
        (
            lambda top: os.path.basename(top) == "cf-server-monitor",
            lambda top: [os.path.join(top, ".github", "workflows", "deploy.yml")],
            {
                "configured": True,
                "label": "CF-Server-Monitor（触发 GitHub Actions 部署）",
                "gh_workflow": "deploy.yml",
                "wait_ci": True,
                "ci_workflow": "Deploy to Cloudflare Workers",
                "ci_timeout": 900,
                "cleanup": True,
            },
        ),
        (
            lambda top: os.path.basename(top) == "llm-gateway",
            lambda top: [GATEWAY_DEPLOY_SCRIPT],
            {
                "configured": True,
                "label": "llm-gateway（GitHub CI 构建镜像 → 按 digest 切换）",
                "wait_ci": True,
                "ci_workflow": "ci",
                "ci_timeout": 2400,
                # checks the new version against the live configuration, waits for requests under way,
                # and goes back by itself when the new one does not answer
                "command": f"bash {GATEWAY_DEPLOY_SCRIPT} {{sha}}",
                "verify_command": GATEWAY_VERIFY,
                "verify_timeout": 420,
                "timeout": 1200,
                "cleanup": True,
            },
        ),
        (
            lambda top: os.path.basename(top).lower() == "cfsm-sao",
            lambda top: [os.path.join(top, ".github", "workflows", "build-theme.yml")],
            {
                "configured": True,
                "label": "CFSM-SAO 监控主题（GitHub CI 构建并切换线上）",
                "wait_ci": True,
                "ci_workflow": "Build theme",
                "ci_timeout": 1800,
                "verify_command": THEME_VERIFY,
                "verify_timeout": 420,
                "cleanup": True,
            },
        ),
    ]


def _normalize_profile(raw: dict, default_label: str) -> dict:
    wait_ci = bool(raw.get("wait_ci") or raw.get("gh_workflow"))
    command = str(raw.get("command") or "").strip()
    verify_command = str(raw.get("verify_command") or "").strip()
    gh_workflow = str(raw.get("gh_workflow") or "").strip()
    configured = bool(raw.get("configured", bool(command or wait_ci or gh_workflow)))
    return {
        "configured": configured,
        "label": str(raw.get("label") or default_label).strip()[:120],
        "wait_ci": wait_ci,
        "gh_workflow": gh_workflow,
        "ci_workflow": str(raw.get("ci_workflow") or "").strip()[:120],
        "ci_timeout": max(60, min(int(raw.get("ci_timeout") or DEFAULT_CI_TIMEOUT), 7200)),
        "command": command,
        "verify_command": verify_command,
        "verify_timeout": max(15, min(int(raw.get("verify_timeout") or DEFAULT_VERIFY_TIMEOUT), 600)),
        "codex_review": bool(raw.get("codex_review", True)),
        "codex_review_rounds": max(1, min(int(raw.get("codex_review_rounds") or DEFAULT_REVIEW_ROUNDS), 3)),
        "timeout": max(30, min(int(raw.get("timeout") or DEFAULT_CMD_TIMEOUT), 3600)),
        "cleanup": bool(raw.get("cleanup", True)),
        "restart_gateway_paths": [
            str(p).strip() for p in (raw.get("restart_gateway_paths") or []) if str(p or "").strip()
        ],
        "blocked": str(raw.get("blocked") or "").strip()[:300],
    }


def profile_for(repo_path: Optional[str]) -> dict:
    """Resolve the deploy profile for *repo_path* (user config first, then built-ins, then push-only)."""
    top = projects.toplevel(repo_path) if repo_path else None
    real = os.path.realpath(top or repo_path) if (top or repo_path) else ""
    name = os.path.basename(real) if real else ""
    cfg = _load_config()
    by_proj = cfg.get("projects") if isinstance(cfg.get("projects"), dict) else {}
    for key in (real, repo_path or "", name):
        if key and isinstance(by_proj.get(key), dict):
            return _normalize_profile(by_proj[key], f"{name or '项目'} 自定义部署")
    if real:
        for matcher, requires, spec in _builtin_profiles():
            try:
                if not matcher(real):
                    continue
                missing = [p for p in requires(real) if not os.path.isfile(p)]
            except OSError:
                continue
            profile = _normalize_profile(spec, spec.get("label") or name)
            if missing:
                # Never degrade silently to push-only: merging and pushing without the real deploy
                # step leaves production on the old build while the team reports success.
                profile["blocked"] = (
                    f"部署入口 {', '.join(missing)} 不存在，已停止推送部署（不会只合并推送）；"
                    f"恢复该文件，或在 {_config_path()} 里为这个项目写明部署方式"
                )[:300]
            return profile
    return _normalize_profile(
        {"configured": False, "label": "合并到主分支、推送 origin 并清理团队分支", "cleanup": True},
        "合并到主分支、推送 origin 并清理团队分支",
    )


def public_profile(repo_path: Optional[str]) -> dict:
    """Safe, UI-facing deploy profile summary (never exposes raw commands or secrets)."""
    p = profile_for(repo_path)
    return {
        "configured": bool(p["configured"]),
        "label": p["label"],
        "has_ci": bool(p["wait_ci"] or p["gh_workflow"]),
        "has_command": bool(p["command"]),
        "has_verify": bool(p["verify_command"]),
        "codex_review": bool(p["codex_review"]),
        "cleanup": bool(p["cleanup"]),
        **({"blocked": p["blocked"]} if p.get("blocked") else {}),
    }


def public_state(team: dict) -> Optional[dict]:
    """Compact deploy state for snapshots / stage rail (no full log)."""
    entry = (team.get("project") or {}).get("deploy")
    if not isinstance(entry, dict) or not entry.get("status"):
        return None
    keep = ("status", "by", "step", "steps", "started_at", "finished_at", "seconds",
            "sha", "base_branch", "ci_url", "ci_run_id", "cleanup", "codex_review", "error", "note", "profile_label",
            "audit", "audit_switches", "auto_recover", "quota_hold", "ended_by_user", "hold")
    return {k: entry[k] for k in keep if entry.get(k) not in (None, "")}


def _clean_output(text: Any, limit: int = LOG_MAX_CHARS) -> str:
    if isinstance(text, bytes):
        text = text.decode("utf-8", "replace")
    cleaned = projects._URL_CREDENTIALS.sub(r"\1***@", str(text or ""))
    cleaned = redact(cleaned, limit + 500, one_line=False)
    return cleaned[-limit:] if len(cleaned) > limit else cleaned


def _initial_steps(profile: dict, cleanup: bool, *, codex_review: bool = False, audit: Optional[dict] = None) -> list[dict]:
    steps: list[dict] = []
    if codex_review:
        audit = audit or audit_config({}, profile)
        rounds = "审到通过为止" if audit.get("frozen") else f"最多 {audit['rounds']} 轮"  # /work: no setting
        steps.append({"key": "review", "label": f"交付前独立审查（{audit['label']}，{rounds}）",
                      "status": "pending"})
    steps += [
        {"key": "merge", "label": "合并到主分支", "status": "pending"},
        {"key": "push", "label": "推送 origin", "status": "pending"},
    ]
    if profile["wait_ci"] or profile["gh_workflow"]:
        steps.append({"key": "ci", "label": "等待 CI 构建" if not profile["gh_workflow"] else "执行部署工作流",
                      "status": "pending"})
    if profile["command"]:
        steps.append({"key": "deploy", "label": "拉取并部署", "status": "pending"})
    if profile.get("verify_command"):
        steps.append({"key": "verify", "label": "核实线上", "status": "pending"})
    if cleanup:
        steps.append({"key": "cleanup", "label": "清理分支", "status": "pending"})
    return steps


def _update_deploy(slug: str, fn: Callable[[dict], None], *, defer_archive: bool = False) -> Optional[dict]:
    if _record.key != "deploy":
        updated = update_team(slug, lambda rec: fn(rec.setdefault("project", {}).setdefault(_record.key, {})))
        return ((updated or {}).get("project") or {}).get(_record.key)

    def apply(rec: dict) -> None:
        entry = rec.setdefault("project", {}).setdefault("deploy", {})
        previous = (entry.get("status"), entry.get("finished_at"))
        fn(entry)
        if (entry.get("status") in vault_archive.DEPLOY_TERMINAL
                and (entry.get("status"), entry.get("finished_at")) != previous):
            # A bridge tick can see this terminal state before _notify_finished runs.
            marker = vault_archive.pre_mark(rec, waiting=False, defer_archive=defer_archive)
            if marker:
                rec["conclusion"]["vault_archive"] = marker

    updated = update_team(slug, apply)
    return ((updated or {}).get("project") or {}).get("deploy")


def _set_step(slug: str, key: str, status: str, detail: str = "") -> None:
    stamp = now()

    def apply(d: dict) -> None:
        if status == "running":
            d["step"] = key
        for s in d.get("steps") or []:
            if s.get("key") == key:
                s["status"] = status
                s["at"] = stamp
                if detail:
                    s["detail"] = redact(detail, 240)
                break

    _update_deploy(slug, apply)


def _append_team_event(slug: str, action: str, **payload: Any) -> None:
    try:
        with board_conn(slug) as conn:
            append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": action, **payload})
    except Exception:  # noqa: BLE001 — timeline audit must never break deploy
        logger.debug("halowebui-teams: could not append %s event for %s", action, slug)


def _github_repo(repo_path: str) -> Optional[str]:
    res = projects.git(repo_path, "remote", "get-url", "origin", timeout=10)
    if res.returncode != 0:
        return None
    m = _GH_REPO_RE.search((res.stdout or "").strip())
    return m.group(1) if m else None


def _run_gh(args: list[str], *, cwd: str, timeout: int = 30) -> subprocess.CompletedProcess:
    env = {**os.environ, "GH_PROMPT_DISABLED": "1", "NO_COLOR": "1"}
    return subprocess.run(["gh", *args], cwd=cwd, capture_output=True, text=True, timeout=timeout, env=env)


def _wait_for_ci(slug: str, repo_path: str, sha: str, base_branch: str, profile: dict, *, resume=False) -> tuple[str, Optional[int]]:
    """Wait for the GitHub Actions run for *sha* (triggering ``gh_workflow`` first if configured)."""
    gh_repo = _github_repo(repo_path)
    if not gh_repo:
        raise projects.ProjectError(409, "origin 不是 GitHub 仓库，无法等待 GitHub Actions")
    if profile["gh_workflow"] and not resume:
        trig = _run_gh(["workflow", "run", profile["gh_workflow"], "-R", gh_repo, "--ref", base_branch],
                       cwd=repo_path, timeout=45)
        if trig.returncode != 0:
            raise projects.ProjectError(502, "触发 GitHub Actions 失败：" + _clean_output(trig.stderr or trig.stdout, 300))
        time.sleep(min(5, CI_POLL_INTERVAL))

    deadline = time.time() + int(profile["ci_timeout"])
    workflow_name = profile.get("ci_workflow") or ""
    run_url = ""
    run_id: Optional[int] = None
    no_run_deadline = time.time() + 180

    while time.time() < deadline:
        query = urlencode({"head_sha": sha, "branch": base_branch, "per_page": 100})
        res = _run_gh(["api", f"repos/{gh_repo}/actions/runs?{query}"], cwd=repo_path, timeout=30)
        if res.returncode != 0:
            raise projects.ProjectError(502, "查询 GitHub CI 状态失败：" + _clean_output(res.stderr or res.stdout, 300))
        runs = json.loads(res.stdout).get("workflow_runs", [])
        matched = next((r for r in runs if r.get("head_sha") == sha
                        and (not workflow_name or r.get("name") == workflow_name)
                        and (not profile["gh_workflow"] or r.get("event") == "workflow_dispatch")), None)
        if matched:
            run_url = str(matched.get("html_url") or "")
            run_id = matched.get("id")
            status = str(matched.get("status") or "")
            conclusion = str(matched.get("conclusion") or "")
            _update_deploy(slug, lambda d: d.update({"ci_url": run_url, "ci_run_id": run_id}))
            if status == "completed":
                if conclusion == "success":
                    return run_url, run_id
                raise projects.ProjectError(502, f"GitHub CI 未通过（{conclusion or 'failed'}）" + (f"：{run_url}" if run_url else ""))
            _set_step(slug, "ci", "running", f"CI 运行中（{status}）")
        elif time.time() > no_run_deadline:
            raise projects.ProjectError(504, f"推送后超过 3 分钟仍未发现 {sha[:8]} 的 GitHub Actions 运行")
        time.sleep(CI_POLL_INTERVAL)
    raise projects.ProjectError(504, f"等待 GitHub CI 超时（超过 {int(profile['ci_timeout'] // 60)} 分钟）")


def _append_log(slug: str, section: str) -> None:
    if not section:
        return

    def apply(d: dict) -> None:
        prev = str(d.get("log") or "")
        combined = (prev + "\n\n" + section).strip() if prev else section.strip()
        d["log"] = _clean_output(combined)

    _update_deploy(slug, apply)


def _run_shell_step(slug: str, repo_path: str, cmd_template: str, sha: str, base_branch: str, branch: str,
                    timeout: int, label: str, *, ci_run_id: Optional[int] = None) -> str:
    """Execute a configured shell command (deploy or online verify) and append redacted output."""
    if sha and not _SHA_RE.match(sha):
        raise projects.ProjectError(400, "提交 SHA 格式异常")
    short_sha = sha[:8] if sha else ""
    subs = {
        "sha": shlex.quote(sha),
        "short_sha": shlex.quote(short_sha),
        "base_branch": shlex.quote(base_branch),
        "branch": shlex.quote(branch),
        "repo": shlex.quote(repo_path),
    }
    cmd = cmd_template
    for key, val in subs.items():
        cmd = cmd.replace("{" + key + "}", val)
    env = {
        **os.environ,
        "HALO_DEPLOY_SHA": sha,
        "HALO_DEPLOY_SHORT_SHA": short_sha,
        "HALO_DEPLOY_BASE_BRANCH": base_branch,
        "HALO_DEPLOY_BRANCH": branch,
        "HALO_DEPLOY_REPO": repo_path,
        "HALO_DEPLOY_CI_RUN_ID": str(ci_run_id) if ci_run_id is not None else "",
    }
    try:
        proc = subprocess.run(
            # Not a login shell: its greeting would fill the log and pass for the failure's last line.
            ["bash", "-c", cmd],
            cwd=repo_path,
            capture_output=True,
            text=True,
            timeout=int(timeout),
            env=env,
        )
    except subprocess.TimeoutExpired as exc:
        # TimeoutExpired carries bytes even in text mode.
        out = "\n".join(part for part in (_clean_output(exc.stdout or ""), _clean_output(exc.stderr or "")) if part)
        _append_log(slug, f"=== {label}（超时）===\n{out}")
        raise projects.ProjectError(504, f"{label}超时（超过 {timeout} 秒）") from None
    output = _clean_output((proc.stdout or "") + ("\n" + proc.stderr if proc.stderr else ""))
    _append_log(slug, f"=== {label} ===\n{output}" if output else "")
    if proc.returncode != 0:
        tail = output.strip().splitlines()[-1] if output.strip() else f"exit {proc.returncode}"
        raise projects.ProjectError(502, f"{label}失败（exit {proc.returncode}）：{tail[:240]}")
    return output


def _run_deploy_command(slug: str, repo_path: str, sha: str, base_branch: str, branch: str, profile: dict,
                        *, ci_run_id: Optional[int]) -> str:
    return _run_shell_step(slug, repo_path, profile["command"], sha, base_branch, branch,
                           int(profile["timeout"]), "部署命令", ci_run_id=ci_run_id if _host_deploy(profile) else None)


def _run_verify_command(slug: str, repo_path: str, sha: str, base_branch: str, branch: str, profile: dict) -> str:
    return _run_shell_step(slug, repo_path, profile["verify_command"], sha, base_branch, branch,
                           int(profile.get("verify_timeout") or DEFAULT_VERIFY_TIMEOUT), "线上核实")


def _host_deploy(profile: dict) -> bool:
    return profile["command"] in (f"sh {HALOWEBUI_DEPLOY_SCRIPT} {{sha}}",
                                  f"sh {HALOWEBUI_DEPLOY_SCRIPT} {{short_sha}}")


def _host_release(slug: str, repo: str, sha: str, base: str, branch: str, *, verify: bool,
                  timeout: int, ci_run_id: Optional[int]) -> bool:
    """Return whether a strictly newer release was verified instead of switching."""
    dispatcher = Path(__file__).with_name("host_release.sh")
    mode = "verify" if verify else "deploy"
    cmd = f"sh {shlex.quote(str(dispatcher))} {shlex.quote(HALOWEBUI_DEPLOY_SCRIPT)} {mode} {{sha}}"
    out = _run_shell_step(slug, repo, cmd, sha, base, branch, timeout,
                          "核对线上镜像" if verify else "部署命令", ci_run_id=ci_run_id)
    return "HALO_RELEASE_ALREADY_CONTAINED" in out.splitlines()


_releasing = threading.local()  # the slug whose review / fix runs on this release thread


def _queue_note(waiting: bool) -> None:
    """While a review or fix queues for a host slot the step says so; then its own text comes back."""
    slug = getattr(_releasing, "slug", "")
    if not slug:
        return
    if waiting:
        dep = ((read_team(slug) or {}).get("project") or {}).get("deploy") or {}
        _releasing.detail = next((s.get("detail") or "" for s in dep.get("steps") or [] if s.get("key") == "review"), "")
        _set_step(slug, "review", "running", "排队等待资源（全机重任务已满，空出后优先给发布）")
    elif getattr(_releasing, "detail", ""):
        _set_step(slug, "review", "running", _releasing.detail)


# An automatic release given up for this commit is not started again for it (tick_board's auto_key):
# only new work (or a person) ships it.
AUTO_GIVEN_UP = ("这次自动推送部署已放弃；同一提交不会再自动发布，需要时在「变更」里手动一键推送部署"
                 "（之后有新改动并通过验收会照常自动发布）")


def release_block(slug: str, team: dict, release_round: Any, requested_by: str) -> str:
    """Why a release may not go on now ('' when it may), against *team* as just read from disk.
    Every release: still the round it was started for, the branch not discarded. One started
    automatically (``requested_by`` auto) also needs what tick_board starts it through: auto_deploy
    still on, the team completed, its acceptance met (``acceptance_block``). A person's release keeps
    their call. Checked before a retry starts, before each review / fix run and right before the merge."""
    project = team.get("project") or {}
    if project.get("discarded_at"):
        return "团队分支已放弃"
    if release_round is not None and int(release_round) != int(team.get("round") or 0):
        return "团队已开始新一轮，新一轮完成并通过验收后照常发布"
    if (requested_by or "auto") != "auto":
        return ""
    if not team.get("auto_deploy"):
        return "自动推送部署已关闭，需要时可在「变更」里手动一键推送部署"
    if team.get("state") != "completed":
        return "团队已不在完成状态，" + AUTO_GIVEN_UP
    return acceptance_block(slug, team)


def _go_on(slug: str) -> dict:
    """This release thread's own record against the team on disk now; 409 (no requeue, no repair)
    when it may not go on. Returns the team it read."""
    team = read_team(slug) or {}
    dep = (team.get("project") or {}).get("deploy") or {}
    why = release_block(slug, team, dep.get("round"), dep.get("requested_by") or dep.get("by") or "auto")
    if why:
        raise projects.ProjectError(409, f"这次发布不再继续：{why}")
    return team


def _run_runner(spec: Any, argv: list[str], workspace: str, timeout: int,
                extra_env: Optional[dict] = None, on_slot: Optional[Callable[[], None]] = None,
                model: str = "") -> subprocess.CompletedProcess:
    """One foreground runner run inside the pipeline: bounded by its own ``--timeout`` (so it never
    goes on editing after we gave up), no automatic continuation, no notice of its own. Options the
    Claude CLI gets after ``--`` (a step's own model / effort) stay last. ``on_slot()``: once the slot
    is there, instead of the plain _go_on (a fix registers itself with it)."""
    env = {**os.environ, "RUNNER_SUPPRESS_NOTIFY": "1", "RECLAUDE_AUTO_CONTINUE": "0",
           **quota.run_env(getattr(spec, "name", ""), model), **(extra_env or {})}
    cut = argv.index("--") if "--" in argv else len(argv)
    full = [*argv[:cut], "--timeout", str(timeout), "--no-vault-archive", *argv[cut:]]
    from . import capacity

    name = getattr(spec, "name", None) or Path(spec.script_path).name.removesuffix("-run.sh")
    # Waiting for a slot has its own limit: `timeout` is only the run's.
    try:
        with capacity.release_slot(name, argv[argv.index("--run-id") + 1], on_wait=_queue_note):
            if on_slot:
                on_slot()
            elif getattr(_releasing, "slug", ""):  # queued or not: the team may have moved on meanwhile
                _go_on(_releasing.slug)
            return subprocess.run(full, cwd=workspace, capture_output=True, text=True, timeout=timeout + 120, env=env)
    except subprocess.TimeoutExpired:
        raise projects.ProjectError(504, f"{spec.label} 超时（超过 {timeout // 60} 分钟）") from None


def _runner_files(spec: Any, run_id: str) -> tuple[dict, str]:
    run_dir = spec.runs_root / run_id
    data: dict = {}
    text = ""
    try:
        loaded = json.loads((run_dir / "result.json").read_text(encoding="utf-8"))
        data = loaded if isinstance(loaded, dict) else {}
    except (OSError, ValueError):
        pass
    try:
        text = (run_dir / "result.md").read_text(encoding="utf-8")
    except OSError:
        pass
    return data, text


def _task_file(name: str, text: str) -> Path:
    from . import reclaude

    reclaude.TASK_DIR.mkdir(parents=True, exist_ok=True)
    path = reclaude.TASK_DIR / name
    path.write_text(text, encoding="utf-8")
    return path


def _review_text(base_branch: str, round_num: int, max_rounds: int, *, goal: str, previous: str,
                 sides: bool = False) -> str:
    return (
        f"合并前代码审查（第 {round_num}/{max_rounds} 轮）：只读审查当前目录（git worktree）里团队分支相对 `{base_branch}` 的全部改动。\n"
        f"- 用 `git log {base_branch}..HEAD` 和 `git diff {base_branch}...HEAD` 看改动，需要时读相关代码。\n"
        "- 只有合并后会真实出问题的才判 FAIL：没做到目标要求的行为、正常使用会出错或崩溃、安全 / 权限隐患、丢数据、"
        "破坏已有功能。目标没有要求的假设输入、可选的加固、补测试、文档措辞、风格偏好、改动之前就有的问题都不判 FAIL，"
        "写成「建议」即可。\n"
        "- 一次把所有必须修的问题都列出来，不要留到下一轮。\n"
        "- 这是代码审查：只读环境里跑不了测试、连不上线上服务都不算缺少证据，按代码判断；"
        "团队的实测结果可以看 `.halo/` 下的回执（不一定有，没有不影响结论）。\n"
        "- 有必须修的问题就判 FAIL，逐条写出文件、行号、问题和改法；没有就判 PASS。\n"
        + ("- 每条必须修的问题标注归属「【后端】」或「【前端】」：前后端问题会分别交给不同的修复者。\n" if sides else "")
        + (f"\n这次要达成的目标：\n{goal[:3000]}\n" if goal else "")
        + (f"\n上一轮的审查意见（之后已经修过）。这一轮先核对它们是否真的修好，再看修复有没有引入新问题；"
           f"上一轮看过而没提的代码，只有确实漏掉了会真实出问题的缺陷才判 FAIL：\n{previous}\n" if previous else "")
    )


def _run_codex_once(workspace: str, base_branch: str, round_num: int, max_rounds: int, *,
                    goal: str = "", previous: str = "", settings: Optional[dict] = None,
                    sides: bool = False) -> tuple[str, str]:
    """One read-only ``codex-run.sh run --audit`` (Codex's own configured model unless the strategy set
    one: ``settings`` {model?, effort?}). Returns ``(verdict, report)``; the verdict is the one the
    runner parsed (PASS | FAIL | BLOCKED), never guessed from the text. ``previous``: the report of the
    round before, whose findings were fixed."""
    from . import reclaude, runners

    spec = runners.BY_NAME["codex"]
    run_id = reclaude.new_run_id()
    task_file = _task_file(f"deploy-review-r{round_num}-{run_id}.md",
                           _review_text(base_branch, round_num, max_rounds, goal=goal, previous=previous, sides=sides))
    args = runners.run_args("codex", (settings or {}).get("model"), (settings or {}).get("effort"))
    proc = _run_runner(spec, args.command([spec.script_path, "run", "--audit", "--cwd", workspace, "--task-file",
                                           str(task_file), "--run-id", run_id]), workspace, DEFAULT_REVIEW_TIMEOUT)
    release_quota.check_run(spec, run_id, proc.returncode)
    data, text = _runner_files(spec, run_id)
    verdict = str(data.get("review_verdict") or "").upper()
    if verdict not in ("PASS", "FAIL"):
        verdict = "BLOCKED"
    text = text or str(data.get("result") or "") or f"{proc.stdout or ''}\n{proc.stderr or ''}"
    return verdict, _clean_output(text, REVIEW_MAX_CHARS).strip()


VERDICT_RE = re.compile(r"^VERDICT:\s*(PASS|FAIL)$", re.I)
REVIEW_MAX_TURNS = 80
_SIDE_NOTE = {"backend": "只修标「【后端】」的问题（标「【前端】」的另有人修）", "frontend": "只修标「【前端】」的问题（标「【后端】」的另有人修）"}


def verdict_line(text: str) -> str:
    """PASS | FAIL from the answer's last non-empty line ``VERDICT: PASS`` / ``VERDICT: FAIL`` (bold or
    code marks around it allowed), else BLOCKED: nothing else in the text counts."""
    lines = [line.strip().strip("*`_ ").strip() for line in str(text or "").splitlines() if line.strip()]
    match = VERDICT_RE.match(lines[-1]) if lines else None
    return match.group(1).upper() if match else "BLOCKED"


def _tree_state(workspace: str) -> tuple[str, str]:
    head = projects.git(workspace, "rev-parse", "HEAD", timeout=10).stdout.strip()
    status = projects.git(workspace, "status", "--porcelain", timeout=20).stdout
    return head, status


def _run_review_once(runner_name: str, workspace: str, base_branch: str, round_num: int, max_rounds: int, *,
                     goal: str = "", previous: str = "", settings: Optional[dict] = None,
                     sides: bool = False) -> tuple[str, str]:
    """One review before release by a runner without a read-only mode (Claude family, AGY): read-only
    by instruction, the verdict is the answer's last ``VERDICT:`` line, and a review that changed the
    branch or the working tree counts as no verdict (BLOCKED)."""
    from . import reclaude, runners

    spec = runners.BY_NAME[runner_name]
    run_id = reclaude.new_run_id()
    task_file = _task_file(
        f"deploy-review-r{round_num}-{run_id}.md",
        _review_text(base_branch, round_num, max_rounds, goal=goal, previous=previous, sides=sides)
        + "\n**只读审查**：不要修改、创建或删除任何文件，不要 git commit / push，也不要调用其他代理或审查工具；"
          "发现问题只写进回答。\n回答的最后一行单独写结论：`VERDICT: PASS` 或 `VERDICT: FAIL`（只认这一行，"
          "没有这一行就当作没有结论）。\n",
    )
    before = _tree_state(workspace)
    args = runners.run_args(runner_name, (settings or {}).get("model"), (settings or {}).get("effort"),
                            scratch=reclaude.TASK_DIR, tag=run_id)
    base = [spec.script_path, "run", "--cwd", workspace, "--task-file", str(task_file), "--run-id", run_id,
            *(["--max-turns", str(REVIEW_MAX_TURNS)] if spec.max_turns else [])]
    proc = _run_runner(spec, args.command(base), workspace, DEFAULT_REVIEW_TIMEOUT, args.env, model=args.model)
    release_quota.check_run(spec, run_id, proc.returncode)
    data, text = _runner_files(spec, run_id)
    text = text or str(data.get("result") or "") or f"{proc.stdout or ''}\n{proc.stderr or ''}"
    verdict = verdict_line(text)
    if _tree_state(workspace) != before:
        verdict = "BLOCKED"
        text += f"\n\n（{runner_name} 在只读审查时改动了分支或工作区，结论作废；请检查团队分支后再处理）"
    return verdict, _clean_output(text, REVIEW_MAX_CHARS).strip()


def _pick_claude_fixer(team: dict) -> tuple[Optional[str], str]:
    """Select the Claude runner to fix review findings: respects explicit user pref (no auto-fallback)
    or walks the Claude family order."""
    from . import runners

    prefs = team.get("runner_prefs") if isinstance(team.get("runner_prefs"), dict) else {}
    explicit = str(prefs.get("claude") or "").strip().lower()
    release_quota.ask_if_limited(explicit if explicit in runners.BY_NAME else runners.kind_default("code"))
    if explicit and explicit in runners.BY_NAME:
        picked = runners.select(explicit, auto=False)
        if picked["executor"]:
            return picked["executor"], ""
        return None, f"你指定的 {explicit} 不可用（不自动顺延）：{runners.fallback_reason(picked)}"
    picked = runners.select(runners.kind_default("code"), auto=True)
    if picked["executor"]:
        return picked["executor"], ""
    return None, f"Claude 家族均不可用：{runners.fallback_reason(picked)}"


def _pick(actor: dict) -> tuple[Optional[str], dict, str, str]:
    """(runner, its model / effort, switch note, error) for one role of the review before release:
    the runner a command named (no fallback), else the configured one walking its backups unless it
    pauses. A backup runs with its own defaults."""
    from . import runners

    locked = str(actor.get("locked") or "")
    start = locked or actor["runner"]
    release_quota.ask_if_limited(start)
    if locked:
        picked = runners.select(locked, auto=False)
    else:
        chain = [start] if actor.get("on_fail") == "pause" else [start, *(actor.get("fallback") or [])]
        picked = runners.select(start, auto=True, chain=chain)
    executor = picked["executor"]
    label = "Codex" if start == "codex" else start
    if executor is None:
        why = runners.fallback_reason(picked) or "未知原因"
        if locked:
            return None, {}, "", f"你指定的 {locked} 不可用（不自动顺延）：{why}"
        if actor.get("on_fail") == "pause":
            return None, {}, "", f"{label} 不可用（这一步设为暂停问你）：{why}"
        return None, {}, "", f"{label} 不可用：{why}"
    settings = ({k: actor[k] for k in ("model", "effort") if actor.get(k)}
                if executor == actor["runner"] else {})
    note = f"{start} 不可用（{runners.fallback_reason(picked)}），改由 {executor}" if executor != start else ""
    return executor, settings, note, ""


def audit_config(team: dict, profile: dict) -> dict:
    """The review before release as the team was planned (``strategy.audit``, frozen at planning): it
    reviews until it passes (``AUDIT_MAX_ROUNDS`` only stops a loop that never converges). A team
    without one (older teams, other workflows) keeps what it always did: Codex, the project's rounds
    (default 2), the Claude family fixing."""
    strategy = team.get("strategy") if isinstance(team.get("strategy"), dict) else {}
    audit = strategy.get("audit") if isinstance(strategy.get("audit"), dict) else None
    if audit:  # only runners the pipeline can run (a hand-edited file could name Hermes)
        audit = {**audit, **{key: _pipeline_actor(audit.get(key), review=key == "reviewer")
                             for key in ("reviewer", "fixer", "fixer_frontend")}}
    if not audit or not isinstance(audit.get("reviewer"), dict) or audit["reviewer"].get("runner") not in _runner_names():
        return {"label": "Codex", "rounds": int(profile.get("codex_review_rounds") or DEFAULT_REVIEW_ROUNDS),
                "reviewer": {"runner": "codex", "fallback": [], "model": "", "effort": "", "on_fail": "fallback",
                             "locked": ""},
                "fixer": {"auto": "claude"}, "fixer_frontend": None, "split": "together", "frozen": False}
    reviewer = audit["reviewer"]
    from .work_strategy import AUDIT_MAX_ROUNDS

    rounds = AUDIT_MAX_ROUNDS  # a /work team reviews until it passes (no setting; the cap stops a loop)
    fixer = audit.get("fixer") if isinstance(audit.get("fixer"), dict) else {"auto": "claude"}
    fe = audit.get("fixer_frontend") if isinstance(audit.get("fixer_frontend"), dict) else None
    shown = reviewer.get("locked") or reviewer["runner"]
    return {"label": "Codex" if shown == "codex" else shown, "rounds": rounds, "reviewer": reviewer,
            "fixer": fixer, "fixer_frontend": fe,
            "split": "separate" if audit.get("split_effective") == "separate" and fe else "together", "frozen": True}


def _pipeline_actor(actor: Any, *, review: bool) -> Optional[dict]:
    from . import runners

    if not isinstance(actor, dict) or actor.get("auto"):
        return actor if isinstance(actor, dict) else None

    def usable(name: Any) -> bool:
        spec = runners.BY_NAME.get(str(name or ""))
        return bool(spec and not spec.native and (spec.audit or not review))

    if not usable(actor.get("runner")):
        return None if review else {"auto": "claude"}
    return {**actor, "fallback": [n for n in actor.get("fallback") or [] if usable(n)],
            **({"locked": actor["locked"]} if usable(actor.get("locked")) else {"locked": ""})}


def _runner_names() -> tuple:
    from . import runners

    return runners.NAMES


def _run_claude_fix(runner_name: str, workspace: str, review_text: str, round_num: int, *,
                    settings: Optional[dict] = None, side: str = "") -> str:
    """One fix run after a failed review before release (any external runner; the name is historic).
    ``side``: backend / frontend when the two are fixed separately."""
    from . import reclaude, runners

    spec = runners.BY_NAME[runner_name]
    run_id = reclaude.new_run_id()
    task_file = _task_file(
        f"deploy-fix-r{round_num}-{run_id}.md",
        f"交付前独立审查第 {round_num} 轮未通过，请按下面的审查意见修复当前分支的代码并重新运行相关测试"
        + (f"，{_SIDE_NOTE[side]}" if side in _SIDE_NOTE else "") + "：\n\n"
        f"{review_text}\n\n"
        "要求：只修复审查指出的问题；不要 git push、不要合并主分支、不要部署，也不要再调用其他代理或审查工具。\n"
        + ("没有归你修的问题时，回答「无需修复」后直接结束。\n" if side in _SIDE_NOTE else ""),
    )
    args = runners.run_args(runner_name, (settings or {}).get("model"), (settings or {}).get("effort"),
                            scratch=reclaude.TASK_DIR, tag=run_id)
    base = [spec.script_path, "run", "--cwd", workspace, "--task-file", str(task_file), "--run-id", run_id,
            *(["--max-turns", str(FIX_MAX_TURNS)] if spec.max_turns else [])]
    from . import teams

    slug = getattr(_releasing, "slug", "")
    with ExitStack() as fixing:
        # From the slot on (not while queued) until its commit, the fixer owns the team's worktree:
        # the release still eligible and the team marked under teams._lock, so no plan change reopens
        # it meanwhile (a reopen before this point stops the fix here instead).
        on_slot = (lambda: fixing.enter_context(teams.release_fix(slug, lambda: _go_on(slug)))) if slug else None
        proc = _run_runner(spec, args.command(base), workspace, FIX_TIMEOUT, args.env, on_slot=on_slot, model=args.model)
        release_quota.check_run(spec, run_id, proc.returncode)  # what it changed so far stays in the worktree
        _data, text = _runner_files(spec, run_id)
        if proc.returncode != 0:
            why = "它有问题要你回答" if proc.returncode == 2 else f"exit {proc.returncode}"
            raise projects.ProjectError(502, f"{runner_name} 没能修完审查问题（{why}），已暂停合并")
        # On the team branch, so the next round reviews it; the release checked once more first.
        with teams._lock:
            if slug:
                _go_on(slug)
            projects.commit_all(workspace, f"[交付前独立审查修复 · 第 {round_num} 轮] {runner_name}"
                                           + ({"backend": "（后端）", "frontend": "（前端）"}.get(side, "")))
    return _clean_output(text or proc.stdout or "", 1600)


def _note_switch(slug: str, what: str, note: str) -> None:
    """A reviewer / fixer that took over from an unavailable one: in the log and on the deploy record
    (the cards show 「谁 → 谁，因为什么」)."""
    if not note:
        return
    _append_log(slug, f"=== 交付前独立审查：{what}切换 ===\n{note}")
    _update_deploy(slug, lambda d: d.update(audit_switches=[*(d.get("audit_switches") or []),
                                                           {"what": what, "text": redact(note, 240), "at": now()}][-10:]))


def _fix_round(slug: str, team: dict, audit: dict, workspace: str, text: str, round_num: int, max_rounds: int,
               fixed: tuple = ()) -> None:
    """``fixed``: the sides already done before the release paused for quota in the middle of this fix."""
    done = [*fixed]
    try:
        _fix_sides(slug, team, audit, workspace, text, round_num, max_rounds, done)
    except release_quota.QuotaStop as stop:
        role = "fixer_frontend" if "backend" in done and audit["split"] == "separate" else "fixer"
        raise stop.at(role, stage="fix", round=round_num, text=text, fixed=done) from None


def _fix_sides(slug: str, team: dict, audit: dict, workspace: str, text: str, round_num: int, max_rounds: int,
               done: list) -> None:
    jobs = [("", audit["fixer"])]
    if audit["split"] == "separate":
        jobs = [("backend", audit["fixer"]), ("frontend", audit["fixer_frontend"])]
    for side, actor in jobs:
        if side in done:
            continue
        what = {"backend": "后端修复者", "frontend": "前端修复者"}.get(side, "修复者")
        if actor is None or actor.get("auto"):
            fixer, err = _pick_claude_fixer(team)
            settings, note = {}, ""
        else:
            fixer, settings, note, err = _pick(actor)
        if not fixer:
            raise projects.ProjectError(409, f"{audit['label']} 第 {round_num} 轮审查未通过，但无法自动修复（{err}）；已暂停合并")
        _note_switch(slug, what, f"{note} 修复" if note else "")
        _set_step(slug, "review", "running", f"第 {round_num} 轮发现问题，正由 {fixer} 修复"
                  + ({"backend": "后端", "frontend": "前端"}.get(side, "")))
        kwargs = {k: v for k, v in (("settings", settings), ("side", side)) if v}
        fix_out = _run_claude_fix(fixer, workspace, text, round_num, **kwargs)
        _append_log(slug, f"=== {fixer} 自动修复{('（' + side + '）') if side else ''}（第 {round_num} 轮）===\n{fix_out}")
        done.append(side)


def _run_codex_review(slug: str, team: dict, workspace: str, base_branch: str, profile: dict) -> tuple[str, str]:
    """The review before release (交付前独立审查): up to N rounds of review + fix, with the reviewer,
    rounds and fixers the team was planned with (``audit_config``). Returns ``(detail, the full SHA
    the passing round reviewed)``."""
    from .workflow import user_goal

    audit = release_quota.apply_choices(team, audit_config(team, profile))
    max_rounds = audit["rounds"]
    point = release_quota.resume_point(team)
    if point.get("stage") == "fix":
        planned = audit["reviewer"]  # the fix goes on first; the reviewer is picked after it
        reviewer, settings, note, err = str(planned.get("locked") or planned["runner"]), {}, "", ""
    else:
        try:
            reviewer, settings, note, err = _pick(audit["reviewer"])
        except release_quota.QuotaStop as stop:
            raise stop.at("reviewer", stage="review", round=int(point.get("round") or 1), text=point.get("text") or "") from None
    if not reviewer:
        raise projects.ProjectError(409, f"{err}；已暂停合并等待你处理" if "不可用" in err else err)
    _note_switch(slug, "审查者", f"{note} 审查" if note else "")
    label = "Codex" if reviewer == "codex" else reviewer
    _update_deploy(slug, lambda d: d.update(audit={"reviewer": reviewer, "label": label, "rounds": max_rounds,
                                                   "split": audit["split"],
                                                   **({"settings": settings} if settings else {})}))
    from . import teams

    # The review reads the committed diff, and what it passes is what gets merged: steps still on a
    # branch of their own come in and the rest is committed now (projects.merge then lands nothing
    # new, or the release stops for a new review). Never a newer round's work in progress.
    with teams._lock:
        _go_on(slug)
        projects._land_lanes(slug, read_team(slug) or team)
        projects.commit_all(workspace, f"[收尾] {team.get('title') or ''}")

    goal = user_goal(team.get("goal") or "")
    sides = audit["split"] == "separate"
    _releasing.slug, _releasing.detail = slug, ""
    try:
        return _review_rounds(slug, team, audit, workspace, base_branch, reviewer, settings, label, goal, sides, point)
    finally:
        _releasing.slug = ""


def _head(workspace: str) -> str:
    return projects.git(workspace, "rev-parse", "HEAD", timeout=10).stdout.strip()


def _review_rounds(slug: str, team: dict, audit: dict, workspace: str, base_branch: str, reviewer: str,
                   settings: dict, label: str, goal: str, sides: bool, point: Optional[dict] = None) -> tuple[str, str]:
    """``point``: where a release that paused for quota goes on (release_quota.resume_point)."""
    max_rounds = audit["rounds"]
    point = point or {}
    text, first = str(point.get("text") or ""), min(int(point.get("round") or 1), max_rounds)
    if point.get("stage") == "fix" and first < max_rounds:
        _fix_round(slug, team, audit, workspace, text, first, max_rounds, tuple(point.get("fixed") or ()))
        first += 1
        try:
            reviewer, settings, note, err = _pick(audit["reviewer"])
        except release_quota.QuotaStop as stop:
            raise stop.at("reviewer", stage="review", round=first, text=text) from None
        if not reviewer:
            raise projects.ProjectError(409, err)
        _note_switch(slug, "审查者", f"{note} 审查" if note else "")
        label = "Codex" if reviewer == "codex" else reviewer
    for round_num in range(first, max_rounds + 1):
        _set_step(slug, "review", "running", f"第 {round_num}/{max_rounds} 轮 {label} 审查中")
        kwargs = {k: v for k, v in (("settings", settings), ("sides", sides)) if v}
        reviewed = _head(workspace)  # what this round reviews; a pass vouches for this commit only
        try:
            if reviewer == "codex":
                verdict, text = _run_codex_once(workspace, base_branch, round_num, max_rounds, goal=goal, previous=text,
                                                **kwargs)
            else:
                verdict, text = _run_review_once(reviewer, workspace, base_branch, round_num, max_rounds, goal=goal,
                                                 previous=text, **kwargs)
        except release_quota.QuotaStop as stop:
            raise stop.at("reviewer", stage="review", round=round_num, text=text) from None
        _append_log(slug, f"=== {label} 审查第 {round_num} 轮（{verdict}）===\n{text}")
        if _head(workspace) != reviewed:
            raise projects.ProjectError(
                409, "审查期间团队分支有了新提交，这次发布不再继续；请重新推送部署让新改动经过审查")
        if verdict == "PASS":
            return f"第 {round_num} 轮审查通过（{label}）", reviewed
        if verdict == "FAIL" and round_num < max_rounds:
            _fix_round(slug, team, audit, workspace, text, round_num, max_rounds)
            continue
        if verdict == "BLOCKED":
            tail = text.splitlines()[-1][:160] if text else "没有输出"
            raise projects.ProjectError(
                409, f"{label} 第 {round_num}/{max_rounds} 轮审查没有给出结论，已暂停自动合并（{tail}）；请查看部署日志后处理")
        raise projects.ProjectError(
            409, f"{label} 第 {round_num}/{max_rounds} 轮审查未通过，已暂停自动合并；请查看部署日志后处理")
    raise projects.ProjectError(409, f"{label} 审查未通过，已暂停自动合并")


def _schedule_gateway_restart() -> bool:
    """Detached graceful reload of hermes-gateway (SIGUSR1 drain -> systemd restart) so the
    current response and Telegram notice finish first."""
    if os.environ.get("HALO_TEAMS_NO_GATEWAY_RESTART") == "1":
        return False
    try:
        subprocess.Popen(
            ["bash", "-lc", "sleep 3 && systemctl --user reload hermes-gateway"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except OSError:
        logger.warning("halowebui-teams: failed to schedule gateway restart", exc_info=True)
        return False
    return True


def _notify_finished(slug: str, *, defer_archive: bool = False) -> None:
    from . import notify

    try:
        if not (defer_archive and vault_archive.defer_to_reload(slug)):
            vault_archive.run_bounded(slug)
    except Exception as exc:
        logger.warning("halowebui-teams: archive before deploy notice failed for %s (%s)", slug, type(exc).__name__)
    try:
        fresh = read_team(slug)
        if fresh:
            notify.deploy_notice(slug, fresh)
    except Exception:
        logger.warning("halowebui-teams: deploy notice failed for %s", slug, exc_info=True)


def _remote_contains(project: dict, sha: str) -> bool:
    """Whether origin's base branch has *sha* — it may have moved on since (another release landed)."""
    repo, ref = project["path"], "refs/heads/" + project["base_branch"]
    result = projects.git(repo, "ls-remote", "--exit-code", "origin", ref, timeout=30)
    parts = result.stdout.strip().split()
    if result.returncode or len(parts) != 2 or parts[1] != ref:
        raise projects.ProjectError(502, f"读取远端 {ref} 失败：" + _clean_output(result.stderr or result.stdout, 200))
    remote = parts[0]
    if remote == sha:
        return True
    if projects.git(repo, "cat-file", "-e", f"{remote}^{{commit}}", timeout=10).returncode:
        projects.git(repo, "fetch", "-q", "origin", ref, timeout=120)
    return projects.git(repo, "merge-base", "--is-ancestor", sha, remote, timeout=30).returncode == 0


def _restart_matches(profile: dict, paths: list) -> list:
    return [prefix for prefix in profile.get("restart_gateway_paths") or []
            if any(path.startswith(prefix) for path in paths)]


def _record_touched(slug: str, profile: dict, paths: list) -> None:
    # Only the human-facing sample is capped; persist decisions from the entire diff for resume.
    _update_deploy(slug, lambda d: d.update(touched_files=paths[:80],
                                           restart_path_matches=_restart_matches(profile, paths)))


_GATEWAY_NOTES = {
    "pending": "当前网关尚未加载本次插件，通知后将重新核对线上版本并请求平滑重载",
    "requested": "已请求 Hermes 网关平滑重载，尚未确认加载完成",
    "source-mismatch": "磁盘插件与线上提交不一致，未重载；请核对后重新发布",
    "unverified": "未能核实插件或提交重载请求，请核对 Hermes 网关",
    "superseded": "线上版本已更新，本次未重载网关",
}


def _same_release(slug: str, team: dict, workspace: str, reviewed: str) -> None:
    """Right before the merge: still the round this release was started for, and exactly the head the
    review passed (no newer commit, no uncommitted change for the merge to sweep in)."""
    started = ((team.get("project") or {}).get("deploy") or {}).get("round")
    if started is not None and int(started) != int(team.get("round") or 0):
        raise projects.ProjectError(409, "审查期间团队已开始新一轮，这次发布不再合并；新一轮完成后照常发布")
    head = projects.git(workspace, "rev-parse", "HEAD", timeout=10).stdout.strip()
    dirty = projects.git(workspace, "status", "--porcelain", "--", ".", *projects.JUNK, timeout=20).stdout.strip()
    if head != reviewed or dirty:
        raise projects.ProjectError(409, "审查通过后团队分支又有改动，这次发布不再合并；请重新推送部署让新改动经过审查")


def _merge_and_push(slug: str, team: dict, profile: dict, codex_review: bool) -> tuple[str, list]:
    project = team["project"]
    repo, branch, base_branch = (project[k] for k in ("path", "branch", "base_branch"))
    workspace = team.get("workspace") or ""
    # 0. The review before release (交付前独立审查: up to N rounds + fixes, optional)
    reviewed = ""
    if codex_review:
        before_review = projects.changed_paths(team) or []
        _record_touched(slug, profile, before_review)
        info_pre = projects.changes(team)
        if info_pre.get("merged"):
            _set_step(slug, "review", "done", "分支已合并，跳过审查")
        else:
            review_detail, reviewed = _run_codex_review(slug, team, workspace, base_branch, profile)
            _set_step(slug, "review", "done", review_detail)

    # Record touched paths before merge/cleanup so we know if plugin files changed.
    touched = projects.changed_paths(team) or []
    _record_touched(slug, profile, touched)

    # 1. Merge
    _set_step(slug, "merge", "running", f"合并 {branch} 到 {base_branch}")
    info = projects.changes(team)
    if info.get("merged"):
        sha = project.get("merged_sha") or projects.git(repo, "rev-parse", base_branch, timeout=10).stdout.strip()
        _set_step(slug, "merge", "done", f"已合并（{sha[:8]}）")
    else:
        from . import teams

        # The last check and the merge under the lock every reopen takes (a plan change, a release
        # repair): a new round starts before the check or after the merge, never in between.
        with teams._lock:
            team = _go_on(slug) or team
            if reviewed:
                _same_release(slug, team, workspace, reviewed)
            # a reviewed release merges exactly the commit the review passed (or stops for a new one)
            merged = projects.merge(slug, team, **({"expect": reviewed} if reviewed else {}))
        sha = merged.get("sha") or ""
        _set_step(slug, "merge", "done", f"{merged.get('how') or 'merged'} · {sha[:8]}")
    _update_deploy(slug, lambda d: d.update({"sha": sha}))

    # 2. Push
    team = read_team(slug) or team
    _set_step(slug, "push", "running", f"推送 {base_branch} 到 origin")
    pushed = (team.get("project") or {}).get("pushed") or {}
    if pushed.get("base"):
        _set_step(slug, "push", "done", f"{base_branch} 已推送")
    else:
        projects.push(slug, team, "base", sha)
        _set_step(slug, "push", "done", f"已推送 {base_branch}")

    return sha, touched


def _run_ship(slug: str, profile: dict, by: str, cleanup: bool, codex_review: bool = False, resume: bool = False) -> None:
    started = now()
    need_gateway_restart = False
    host_gateway = None
    gateway_state = ""
    defer_archive = False
    cleanup_note = ""
    paused = False
    try:
        team = read_team(slug)
        if not team:
            return
        project = team.get("project") or {}
        repo = project.get("path") or ""
        branch = project.get("branch") or ""
        base_branch = project.get("base_branch") or ""
        entry = project.get("deploy") or {}
        pushed_before = False
        if resume:
            started = entry.get("started_at") or started
            sha = entry.get("sha") or project.get("merged_sha") or ""
            pushed_before = bool(re.fullmatch(r"[0-9a-f]{40}", sha)) and _remote_contains(project, sha)
        if pushed_before:
            _update_deploy(slug, lambda d: d.update(sha=sha))
            matches = entry.get("restart_path_matches")
            if not isinstance(matches, list):  # before the full-path decision was persisted
                matches = _restart_matches(profile, entry.get("touched_files") or [])
            _set_step(slug, "merge", "done", f"核对目标提交 {sha[:8]}")
            _set_step(slug, "push", "done", f"origin/{base_branch} 已包含 {sha[:8]}")
        else:
            # Fresh, or interrupted before the merge reached origin: merge and push skip what already happened.
            sha, touched = _merge_and_push(slug, team, profile, codex_review)
            matches = _restart_matches(profile, touched)
            if resume and not _remote_contains(project, sha):
                raise projects.ProjectError(409, f"origin/{base_branch} 不包含 {sha[:8]}，请核对推送记录")

        # 3. CI (optional)
        ci_run_id = None
        if profile["wait_ci"] or profile["gh_workflow"]:
            _set_step(slug, "ci", "running", "等待 GitHub Actions 完成")
            ci_url, ci_run_id = _wait_for_ci(slug, repo, sha, base_branch, profile, resume=pushed_before)
            _set_step(slug, "ci", "done", f"CI 通过" + (f" (#{ci_run_id})" if ci_run_id else ""))
            if ci_url:
                _update_deploy(slug, lambda d: d.update({"ci_url": ci_url, "ci_run_id": ci_run_id}))

        # 4. Deploy command (optional)
        contained = False
        if profile["command"]:
            deploy_step = next((s for s in entry.get("steps") or [] if s.get("key") == "deploy"), {})
            previously_started = deploy_step.get("status") != "pending"
            _set_step(slug, "deploy", "running", "核对目标并部署" if _host_deploy(profile) else "正在执行部署命令")
            if _host_deploy(profile):
                # The host transaction is idempotent for the same live digest; health
                # failures are not evidence that the image needs installing again.
                contained = _host_release(slug, repo, sha, base_branch, branch, verify=False,
                                          timeout=int(profile["timeout"]), ci_run_id=ci_run_id)
            elif resume and previously_started:
                raise projects.ProjectError(409, "部署命令已启动，需人工核对线上目标 SHA 后再清理")
            else:
                _run_deploy_command(slug, repo, sha, base_branch, branch, profile, ci_run_id=ci_run_id)
            _set_step(slug, "deploy", "done", "已由更新版本包含，未切换" if contained else "部署完成")

        # Custom, non-host recipes retain their path-triggered reload. The managed
        # host compares the actual loaded subtree even if only another board touched it.
        managed = _host_deploy(profile)
        prefixes = profile.get("restart_gateway_paths") or []
        if managed and prefixes and not contained:
            canonical = [p for p in prefixes if p.rstrip("/") == gateway_release.PLUGIN]
            extra_change = any(p in prefixes and p not in canonical for p in matches)
            if canonical or extra_change:
                host_gateway = partial(gateway_release.reconcile, repo, sha, HALOWEBUI_DEPLOY_SCRIPT,
                                       track_plugin=bool(canonical), extra_change=extra_change)
        elif not managed:
            need_gateway_restart = bool(matches)
            defer_archive = need_gateway_restart and os.environ.get("HALO_TEAMS_NO_GATEWAY_RESTART") != "1"

        # 5. Online verification (optional)
        if profile.get("verify_command"):
            _set_step(slug, "verify", "running", "正在核实线上状态")
            if managed and _host_release(slug, repo, sha, base_branch, branch, verify=True,
                                         timeout=DEFAULT_VERIFY_TIMEOUT, ci_run_id=ci_run_id):
                host_gateway = None  # A newer board won between deploy and verify.
        if host_gateway:
            gateway_state = host_gateway()
            need_gateway_restart = defer_archive = gateway_state == "pending"
        if profile.get("verify_command"):
            _run_verify_command(slug, repo, sha, base_branch, branch, profile)
            _set_step(slug, "verify", "done", "线上核实通过")

        # 6. Cleanup worktree & branch (optional)
        if cleanup:
            team = read_team(slug) or team
            _set_step(slug, "cleanup", "running", f"清理 {branch} 分支与 worktree")
            if (team.get("project") or {}).get("discarded_at"):
                _set_step(slug, "cleanup", "done", "分支已清理")
            else:
                # CI/verification may have taken minutes: the live checkout is no
                # longer necessarily the one that entered either launch path.
                try:
                    cleanup_note = projects.clean_shipped(slug, team, branch, sha)
                except (OSError, subprocess.SubprocessError, projects.ProjectError):
                    logger.warning("halowebui-teams: cannot confirm cleanup for %s", slug, exc_info=True)
                    cleanup_note = "未能确认清理结果，请核对工作区与分支；无需重新发布"
                _set_step(slug, "cleanup", "skipped" if cleanup_note else "done",
                          cleanup_note or "已清理工作区与分支")

        finished = now()
        note = "检测到协作台插件改动，将在数秒后平滑重启 Hermes 网关加载新版插件" if defer_archive else ""
        if host_gateway:
            note = _GATEWAY_NOTES.get(gateway_state, "")
        # "已发布" of a repository nobody told us how to deploy is only a push: say so
        pushed_only = "" if profile["wait_ci"] or profile["command"] else PUSH_ONLY_NOTE
        note = "；".join(filter(None, [pushed_only, cleanup_note, note]))
        cleaned = cleanup and not cleanup_note
        _update_deploy(slug, lambda d: d.update({
            "status": "succeeded",
            "cleanup": cleaned,
            "step": "done",
            "finished_at": finished,
            "seconds": max(1, finished - started),
            "error": "",
            **({"note": note} if note else {}),
        }), defer_archive=defer_archive)
        _append_team_event(slug, "deploy_succeeded", sha=sha[:10], by=by, cleanup=cleaned)
        update_team(slug, release_repair.reset)
        logger.info("halowebui-teams: %s shipped %s (%s)", slug, sha[:10], profile["label"])
    except release_quota.QuotaStop as stop:
        # Not over: it goes on from here once the user decided (or the quota is back, if they chose that).
        release_quota.pause(slug, stop, by)
        paused = True
    except projects.ProjectError as exc:
        # A resume that cannot finish fails like any release, so 重试推送部署 can start over.
        _fail_ship(slug, started, exc.message, by, defer_archive=defer_archive)
    except Exception as exc:  # noqa: BLE001
        logger.warning("halowebui-teams: ship failed for %s", slug, exc_info=True)
        _fail_ship(slug, started, f"发布异常：{type(exc).__name__}: {redact(exc, 240)}", by, defer_archive=defer_archive)
    finally:
        try:
            _mark_attempt(slug)
            if not paused:
                _notify_finished(slug, defer_archive=defer_archive)
            if need_gateway_restart:
                if host_gateway:
                    gateway_state = host_gateway(dispatch=True)
                    scheduled = gateway_state == "requested"
                    _update_deploy(slug, lambda d: d.update(note="；".join(
                        filter(None, [cleanup_note, _GATEWAY_NOTES.get(gateway_state, "")]))))
                else:
                    scheduled = _schedule_gateway_restart()
                if not scheduled and defer_archive and vault_archive.release_deferred(slug):
                    vault_archive.run_bounded(slug)
        finally:
            with _lock:
                _inflight.discard(slug)


def _attempt_key(team: dict) -> str:
    """What an automatic ship would ship: the round and the branch's head."""
    head = projects.git(team["workspace"], "rev-parse", "HEAD", timeout=10).stdout.strip()
    return f"{int(team.get('round') or 0)}:{head[:12]}"


def _mark_attempt(slug: str) -> None:
    """This head has been through the pipeline (its own commits — review fixes, leftovers — included):
    auto-deploy waits for new work instead of shipping the same thing again."""
    team = read_team(slug) or {}
    if (team.get("project") or {}).get("discarded_at") or not os.path.isdir(team.get("workspace") or ""):
        return
    started = ((team.get("project") or {}).get("deploy") or {}).get("round")
    if started is not None and int(started) != int(team.get("round") or 0):
        return  # a newer round's head was never through this release: it ships when that round is done
    try:
        key = _attempt_key(team)
    except (OSError, subprocess.SubprocessError):
        return
    _update_deploy(slug, lambda d: d.update({"auto_key": key}))


def _fail_ship(slug: str, started: int, message: str, by: str, *, defer_archive: bool = False) -> None:
    finished = now()
    current_step = ""

    def apply(d: dict) -> None:
        nonlocal current_step
        current_step = str(d.get("step") or "")
        for s in d.get("steps") or []:
            if s.get("status") == "running":
                s["status"] = "failed"
                s["at"] = finished
                s["detail"] = redact(message, 240)
        d.update({
            "status": "failed",
            "finished_at": finished,
            "seconds": max(1, finished - started),
            "error": redact(message, 600),
        })

    _update_deploy(slug, apply, defer_archive=defer_archive)
    _append_team_event(slug, "deploy_failed", step=current_step, error=redact(message, 200), by=by)
    logger.warning("halowebui-teams: ship of %s failed at %s: %s", slug, current_step, message)
    try:  # before the failure notice: it says what happens next
        release_repair.plan(slug, current_step, message)
    except Exception:  # noqa: BLE001 — the failure stands as it is; the notice asks a person
        logger.warning("halowebui-teams: release repair plan failed for %s", slug, exc_info=True)


def start(slug: str, *, by: str = "user", cleanup: Optional[bool] = None, auto_key: str = "",
          codex_review: Optional[bool] = None, expect_round: Optional[int] = None,
          requested_by: str = "") -> dict:
    """Start the [Codex review] → merge → push → CI → deploy → cleanup → [verify] pipeline."""
    team = read_team(slug)
    if not team:
        raise projects.ProjectError(404, "team not found")
    project = team.get("project") or {}
    repo, branch, base_branch = project.get("path"), project.get("branch"), project.get("base_branch")
    if not repo or not branch:
        raise projects.ProjectError(404, "这个团队不是在项目里做的")
    if not base_branch:
        raise projects.ProjectError(409, "开始时项目处于分离 HEAD，无法自动合并和推送主分支")
    if project.get("discarded_at") and not project.get("merged_at"):
        raise projects.ProjectError(409, "团队分支已删除，无法推送部署")
    profile = profile_for(repo)
    if profile.get("blocked"):
        raise projects.ProjectError(409, profile["blocked"])
    do_cleanup = profile["cleanup"] if cleanup is None else bool(cleanup)
    if codex_review is None:
        from .workflow import skips_codex_review

        do_review = profile["codex_review"] and not skips_codex_review(team.get("workflow"), team)
    else:
        do_review = bool(codex_review)
    if do_cleanup and (team.get("conclusion") or {}).get("status") == "generating":
        raise projects.ProjectError(409, "负责人正在写结论（要读工作区文件），写完后再推送部署并清理")

    with _lock:
        current = ((read_team(slug) or {}).get("project") or {}).get("deploy") or {}
        if slug in _inflight:
            if ((read_team(slug) or {}).get("project") or {}).get("rollback", {}).get("status") == "running":
                raise projects.ProjectError(409, "这个项目正在回滚，等它结束再发布")
            return dict(current)
        resume = current.get("status") in ("running", "interrupted")
        fresh_round = int((read_team(slug) or team).get("round") or 0)
        if resume and current.get("round") is not None and int(current["round"]) != fresh_round:
            # an orphan recovered automatically (tick_board) may have been read before a reopen
            raise projects.ProjectError(409, "团队已开始新一轮，这次中断的发布不再恢复；新一轮完成并通过验收后照常发布")
        release_round = int(team.get("round") or 0)
        if expect_round is not None and not resume and release_round != int(expect_round):
            raise projects.ProjectError(409, "团队已开始新一轮，这次自动重试不再发布")
        requested_by = ((current.get("requested_by") or current.get("by")) if resume else "") or requested_by or by
        if resume:
            do_cleanup = bool(current.get("cleanup"))
            do_review = bool(current.get("codex_review"))
            if current.get("round") is not None:
                release_round = int(current["round"])
        _inflight.add(slug)

    entry = {
        "status": "running",
        "by": by,
        "requested_by": requested_by,  # who asked for this release in the first place (kept on retries)
        "step": "review" if do_review else "merge",
        "steps": _initial_steps(profile, do_cleanup, codex_review=do_review, audit=audit_config(team, profile)),
        "started_at": now(),
        "finished_at": None,
        "seconds": None,
        "sha": project.get("merged_sha") or "",
        "base_branch": base_branch,
        "cleanup": do_cleanup,
        "codex_review": do_review,
        "round": release_round,  # the round this release reviews and ships (a resume keeps it)
        "ci_url": "",
        "ci_run_id": None,
        "error": "",
        "note": "",
        "log": "",
        "profile_label": profile["label"],
        **({"auto_key": auto_key} if auto_key else {}),
    }
    if resume:
        entry = {**current, "status": "running", "error": ""}
        entry.pop("quota_hold", None)
    try:
        if by != "auto":
            update_team(slug, release_repair.reset)  # a person ships: automatic repairs count again
        if resume and current.get("quota_hold"):  # 「恢复发布」 on a release paused for quota = retry now
            from . import quota_holds

            quota_holds.went_on(slug, quota_holds.RELEASE, str(current["quota_hold"]))
        _update_deploy(slug, lambda d: (d.clear(), d.update(entry)))
        _append_team_event(slug, "deploy_resumed" if resume else "deploy_started", by=by, profile=profile["label"])
        thread = threading.Thread(
            target=_run_ship,
            args=(slug, profile, by, do_cleanup, do_review, resume),
            name=f"halo-deploy-{slug[-8:]}",
            daemon=True,
        )
        thread.start()
    except Exception:
        with _lock:
            _inflight.discard(slug)
        raise
    return entry


def _skip_auto(slug: str, team: dict, profile: dict, auto_key: str, reason: str, *, hold: bool = False) -> None:
    """Record a skipped auto-deploy (once per attempt key) and tell the user why. ``hold``: the
    acceptance left something open, and the user decides whether it ships anyway."""
    project = team.get("project") or {}
    touched = projects.changed_paths(team) or []
    _update_deploy(slug, lambda d: (d.clear(), d.update({
        "status": "skipped",
        "by": "auto",
        "step": "skipped",
        "steps": _initial_steps(profile, profile["cleanup"]),
        "started_at": now(),
        "finished_at": now(),
        "base_branch": project.get("base_branch") or "",
        "cleanup": profile["cleanup"],
        "error": reason,
        **({"hold": "acceptance"} if hold else {}),
        "profile_label": profile["label"],
        "auto_key": auto_key,
        "touched_files": touched[:80],
    })))
    if vault_archive.is_eligible(team) and os.environ.get("HALO_TEAMS_VAULT_ARCHIVE_SYNC") != "1":
        threading.Thread(target=_notify_finished, args=(slug,), name=f"halo-deploy-notice-{slug[-8:]}",
                         daemon=True).start()
    else:
        _notify_finished(slug)


def _inline_verdict(line: str) -> str:
    """A verdict that shares its line with prose: the line opens with it and a sentence or clause
    goes on (``**结论：通过。** 没有必须修的问题``), or a sentence ends with it."""
    match = _REVIEW_VERDICT_RE.match(line)
    if match:
        word = match[1]
        rest = line[match.end():].lstrip("*_`")
        ends = _INLINE_PASS_END if word == "通过" else _INLINE_FIX_END
        if match[0].endswith(("。", ".")) or not rest or rest[0] in ends:
            return "pass" if word == "通过" else "fix"
        return ""
    match = _REVIEW_TAIL_RE.search(line)
    return ("pass" if match[2] == "通过" else "fix") if match else ""


def review_verdict(text: str) -> str:
    """The review's verdict outside Markdown code fences: its last standalone verdict line, or else
    the last line carrying one inline (see _inline_verdict). The review loop and the release gate
    both read it, so a round the loop settles is one the gate lets through."""
    standalone = inline = ""
    fence = ""
    for line in text.splitlines():
        marker = _REVIEW_FENCE_RE.fullmatch(line.strip().lstrip("> \t"))
        if fence:
            if marker and marker[1].startswith(fence) and not marker[2].strip():
                fence = ""
            continue
        if marker:
            fence = marker[1]
            continue
        stripped = line.strip(" \t\r\n*`_>#-")
        match = _REVIEW_VERDICT_RE.fullmatch(stripped)
        if match:
            standalone = "pass" if match[1] == "通过" else "fix"
        else:
            inline = _inline_verdict(stripped) or inline
    return standalone or inline


def final_review_block(slug: str, team: dict) -> str:
    """Return the reason to skip automatic shipping when a frozen final review did not pass."""
    strategy = team.get("strategy")
    key = strategy.get("final_review") if isinstance(strategy, dict) else None
    if not key:
        return ""

    from .conclusion import _task_rows

    rows = _task_rows(slug, team)
    review = next((row for row in rows if row["key"] == key), None)
    prefix = f"最终审阅（{key}）"
    suffix = "可在「变更」里手动一键推送部署"
    if review is None or review["status"] != "done":
        return f"{prefix}未完成或已取消，已跳过自动推送部署；核对改动后{suffix}"
    # A release repair (release_repair.py) comes after the review by design; CI judges it.
    repairs = {tid for tid, e in (team.get("tasks") or {}).items()
               if isinstance(e, dict) and e.get("step") == release_repair.STEP}
    if any(row.get("id") in repairs and row["status"] not in ("done", "archived") for row in rows):
        return f"发布失败后的自动修复任务没有完成，已跳过自动推送部署；处理后{suffix}"
    if any(row["seq"] > review["seq"] and row["status"] != "archived" and row.get("id") not in repairs for row in rows):
        return f"{prefix}之后又追加了任务，这些改动没有经过审阅，已跳过自动推送部署；确认后{suffix}"
    verdict = review_verdict(review["result"])
    if verdict == "pass":
        return ""
    if verdict == "fix":
        return f"{prefix}结论为「需要修复」，已跳过自动推送部署；处理后{suffix}"
    return f"{prefix}没有写出「结论：通过」，按未通过处理，已跳过自动推送部署；核对审阅结果后{suffix}"


def acceptance_block(slug: str, team: dict) -> str:
    """Why the team's acceptance does not let an automatic release through ('' when it does): the
    conclusion written, every requirement met or at least not in the way (acceptance.release_hold), the
    frozen final review passed.
    tick_board starts an automatic release only through it; release_block checks it again later."""
    entry = team.get("conclusion") or {}
    if entry.get("status") not in ("ready", "failed"):
        return "结论还没写好或已过期，" + AUTO_GIVEN_UP
    acceptance = entry.get("acceptance") or {}
    if acceptance.get("status") == "checking":
        return "负责人正在重新验收，已跳过自动推送部署；验收后可在「变更」里手动一键推送部署"
    return acceptance_report.release_hold(team) or final_review_block(slug, team)


def _superseded(slug: str, record: dict, team: dict) -> bool:
    """An interrupted release of an older round is closed as failed (kept as history) so the newer
    round's own release can follow its completion and acceptance."""
    started = record.get("round")
    if started is None or int(started) == int(team.get("round") or 0):
        return False
    closed = []

    def close(d: dict) -> None:  # only that very record: never a release started meanwhile
        if d.get("status") in ("running", "interrupted") and d.get("round") == started:
            d.update(status="failed", error="发布中断期间团队已开始新一轮，这次发布作废",
                     note="新一轮完成并通过验收后照常发布")
            closed.append(1)

    with _lock:
        if slug in _inflight:
            return False  # a release thread of this process owns it
        _update_deploy(slug, close)
    return bool(closed)


def tick_board(slug: str, team: dict) -> bool:
    """Bridge loop hook: automatically ship a completed project team when ``auto_deploy`` is on."""
    existing = (team.get("project") or {}).get("deploy") or {}
    # A running (orphaned) or interrupted release of an older round, whoever started it and wherever
    # it stopped: closed as failed, so the newer round ships through its own acceptance.
    if existing.get("status") in ("running", "interrupted") and _superseded(slug, existing, team):
        return False
    if existing.get("status") == "running":
        orphan = None
        with _lock:
            if slug not in _inflight:
                def mark(d: dict) -> None:
                    if d.get("status") == "running":
                        d.update(status="interrupted", error="发布执行进程已中断，请恢复以核对远端提交和线上状态")
                orphan = _update_deploy(slug, mark)
        if (orphan and orphan.get("status") == "interrupted" and orphan.get("by") == "auto"
                and orphan.get("sha") and team.get("auto_deploy") and team.get("state") == "completed"):
            try:
                start(slug, by="auto")
                return True
            except projects.ProjectError as exc:
                message = exc.message
                _update_deploy(slug, lambda d: d.update(error=message))
        return False
    if existing.get("status") == "interrupted":
        return False
    if existing.get("status") == "failed" and release_repair.tick(slug, team):
        return True
    if team.get("state") != "completed" or not team.get("auto_deploy"):
        return False
    project = team.get("project") or {}
    workspace = team.get("workspace") or ""
    if not project.get("branch") or project.get("discarded_at") or not os.path.isdir(workspace):
        return False
    entry = team.get("conclusion") or {}
    if entry.get("status") not in ("ready", "failed"):
        return False
    acceptance = entry.get("acceptance") or {}
    if acceptance.get("status") == "checking":
        return False
    if (entry.get("illustration") or {}).get("status") == "generating":
        return False

    auto_key = _attempt_key(team)
    if existing.get("auto_key") == auto_key:
        return False

    # Nothing changed at all? clean_if_empty handles it; never deploy an empty diff.
    info = projects.changes(team)
    if not info.get("commits") and not info.get("pending"):
        return False

    # Acceptance gate: a requirement is missing or a key one unverified, or the final review did not pass.
    profile = profile_for(project.get("path"))
    blocked = acceptance_block(slug, team)
    if blocked:
        _skip_auto(slug, team, profile, auto_key, blocked, hold=bool(acceptance_report.release_hold(team)))
        return False
    # Deploy entry point missing: stop instead of merging/pushing without the real deploy step.
    if profile.get("blocked"):
        _skip_auto(slug, team, profile, auto_key, profile["blocked"])
        return False

    try:
        start(slug, by="auto", auto_key=auto_key)
        return True
    except projects.ProjectError as exc:
        logger.info("halowebui-teams: auto-deploy skipped for %s: %s", slug, exc.message)
        return False
