"""上线后核验: the requirements only a live system can show (``after_release``, acceptance.py).

They do not hold the release. Once it went live, the release's own reviewer looks at them on the
running service — read-only — and its answers go into the acceptance they came from: a requirement
that failed there becomes a gap 「让团队补上」 can ask for, one that could not be checked stays 「未验证」
with the reason. The user is told only when something is not right.

State: ``conclusion.acceptance.online`` = ``{status: running | done | failed, round, sha, runner, at, …}``.
One run per release; a run the gateway's restart cut off is started once more.
"""

from __future__ import annotations

import os
import threading
from typing import Optional

from .common import TEAM_EVENT_TASK, append_event, board_conn, logger, now, read_team, redact, update_team

TIMEOUT = 1200
MAX_ATTEMPTS = 2
SETTLE = 60         # the release may reload the gateway a few seconds after it finished
WINDOW = 6 * 3600   # a release older than this is not looked at any more
_lock = threading.Lock()
_running: set[str] = set()


def _due(team: dict) -> list[dict]:
    """The requirements to look at now ([] when there is nothing to do)."""
    project = team.get("project") or {}
    release = project.get("deploy") or {}
    entry = team.get("conclusion") or {}
    acceptance = entry.get("acceptance") or {}
    online = acceptance.get("online") or {}
    if (team.get("state") != "completed" or release.get("status") != "succeeded" or not release.get("sha")
            or (project.get("rollback") or {}).get("status")
            or int(release.get("round") or 0) != int(team.get("round") or 0)
            or not SETTLE <= now() - int(release.get("finished_at") or 0) <= WINDOW
            or online.get("status") in ("done", "failed") or int(online.get("attempts") or 0) >= MAX_ATTEMPTS):
        return []
    return _open(team)


def _open(team: dict) -> list[dict]:
    acceptance = (team.get("conclusion") or {}).get("acceptance") or {}
    return [i for i in acceptance.get("items") or [] if i.get("grade") == "after_release"]


def _release(team: dict) -> tuple[int, str]:
    deploy = (team.get("project") or {}).get("deploy") or {}
    return int(team.get("round") or 0), str(deploy.get("sha") or "")


def _current(team: dict, expected: tuple[int, str]) -> bool:
    project = team.get("project") or {}
    deploy = project.get("deploy") or {}
    return (team.get("state") == "completed" and _release(team) == expected
            and deploy.get("status") == "succeeded" and int(deploy.get("round") or 0) == expected[0]
            and not (project.get("rollback") or {}).get("status"))


def tick_board(slug: str, team: dict) -> bool:
    items = _due(team)
    if not items:
        _give_up(slug, team)
        return False
    with _lock:
        if slug in _running:
            return False
        _running.add(slug)
    try:
        expected = _release(team)
        if not _set(slug, expected, status="running", started_at=now(), attempts=_attempts(team) + 1):
            with _lock:
                _running.discard(slug)
            return False
        if os.environ.get("HALO_TEAMS_ONLINE_CHECK_SYNC") == "1":  # tests
            _guarded(slug, expected)
        else:
            threading.Thread(target=_guarded, args=(slug, expected), name=f"halo-online-{slug[-8:]}", daemon=True).start()
        return True
    except Exception:
        with _lock:
            _running.discard(slug)
        raise


def _attempts(team: dict) -> int:
    online = ((team.get("conclusion") or {}).get("acceptance") or {}).get("online") or {}
    return int(online.get("attempts") or 0)


def _give_up(slug: str, team: dict) -> None:
    """A run cut off for the last time does not stay 「核验中」 for good."""
    online = ((team.get("conclusion") or {}).get("acceptance") or {}).get("online") or {}
    if online.get("status") == "running" and slug not in _running:
        _set(slug, _release(team), status="failed", error="核验被网关重启打断", at=now())


def _set(slug: str, expected: tuple[int, str], **fields) -> bool:
    applied = False

    def mutate(rec: dict) -> None:
        nonlocal applied
        if not _current(rec, expected):
            return
        acceptance = (rec.get("conclusion") or {}).get("acceptance")
        if isinstance(acceptance, dict):
            acceptance["online"] = {**(acceptance.get("online") or {}), **fields}
            applied = True

    update_team(slug, mutate)
    return applied


def _guarded(slug: str, expected: tuple[int, str]) -> None:
    from . import release_quota

    try:
        _check(slug, expected)
    except release_quota.QuotaStop as stop:
        _failed(slug, expected, f"{stop.runner} 额度受限，没能核验")
    except Exception as exc:  # noqa: BLE001
        logger.warning("halowebui-teams: online check of %s failed", slug, exc_info=True)
        _failed(slug, expected, redact(getattr(exc, "message", "") or f"{type(exc).__name__}", 200))
    finally:
        with _lock:
            _running.discard(slug)


def _failed(slug: str, expected: tuple[int, str], why: str) -> None:
    if _set(slug, expected, status="failed", error=why, at=now()):
        _notify(slug, expected)


def _prompt(team: dict, items: list[dict]) -> str:
    project = team.get("project") or {}
    release = project.get("deploy") or {}
    listed = "\n".join(f"{n}. {i['title']}" + (f"（{i['detail']}）" if i.get("detail") else "") for n, i in enumerate(items, 1))
    return (
        f"上线后核验：项目 {project.get('name')}（{project.get('path')}）刚发布了提交 {str(release.get('sha'))[:12]}。"
        "下面这些要求在上线前没有条件验证，请在线上逐条核对：\n"
        f"{listed}\n\n"
        f"背景（这次协作的目标）：\n{redact(team.get('goal'), 2000, one_line=False)}\n\n"
        "**只读核验**：不要修改任何文件、配置或线上数据，不要提交、推送、重启、部署，不要发消息，也不要向任何上游模型发测试请求。\n"
        "- 看线上网页一律用 `python3 ~/.hermes/scripts/readonly_web.py`（用法见文件开头），它会挡住写请求。\n"
        "- 可以查看服务状态、日志和只读接口，不要输出任何凭据。\n"
        "- 没有条件核对的（需要真机、真实付款、会产生写入等）写 unverified 和原因，不要猜。\n\n"
        "最后只输出一个 JSON 对象，不要写别的：\n"
        '{"items": [{"n": 1, "result": "pass | fail | unverified", "evidence": "看了什么、看到什么（一两句话）"}]}'
    )


def _run(team: dict, items: list[dict]) -> tuple[str, str]:
    """(the runner's answer, the runner): by whoever reviews this team's releases."""
    from . import deploy, projects, reclaude, runners

    project = team["project"]
    repo = str(project.get("path") or "")
    name, settings, _note, error = deploy._pick(deploy.audit_config(team, deploy.profile_for(repo))["reviewer"])
    if name is None:
        raise projects.ProjectError(409, error)
    spec = runners.BY_NAME[name]
    run_id = reclaude.new_run_id()
    task_file = deploy._task_file(f"online-check-{run_id}.md", _prompt(team, items))
    args = runners.run_args(name, settings.get("model"), settings.get("effort"), scratch=reclaude.TASK_DIR, tag=run_id)
    base = [spec.script_path, "run", *(["--audit"] if spec.audit == "sandbox" else []), "--cwd", repo,
            "--task-file", str(task_file), "--run-id", run_id,
            *(["--max-turns", str(deploy.REVIEW_MAX_TURNS)] if spec.max_turns else [])]
    proc = deploy._run_runner(spec, args.command(base), repo, TIMEOUT, args.env, model=args.model)
    deploy.release_quota.check_run(spec, run_id, proc.returncode)
    data, text = deploy._runner_files(spec, run_id)
    return text or str(data.get("result") or ""), name


def _answers(text: str, count: int) -> dict[int, dict]:
    from .plan import extract_json

    parsed = extract_json(text)
    out = {}
    for row in (parsed.get("items") if isinstance(parsed, dict) else None) or []:
        try:
            n = int(row.get("n"))
        except (AttributeError, TypeError, ValueError):
            continue
        result = str(row.get("result") or "").strip().lower()
        evidence = redact(row.get("evidence") or "", 240)
        if 1 <= n <= count and result in ("pass", "fail", "unverified"):
            # the same rule as before the release: a pass says what was seen
            out[n] = {"result": result if evidence or result != "pass" else "unverified", "evidence": evidence}
    return out


def _check(slug: str, expected: tuple[int, str]) -> None:
    from . import acceptance as report

    team = read_team(slug) or {}
    items = _open(team)
    if not items or not _current(team, expected):
        return
    text, runner = _run(team, items)
    found = _answers(text, len(items))
    if not found:
        raise RuntimeError("no answer to read")
    outcome = {"failed": 0, "open": 0}
    applied = False

    def mutate(rec: dict) -> None:
        nonlocal applied
        acceptance = (rec.get("conclusion") or {}).get("acceptance")
        if not isinstance(acceptance, dict) or not _current(rec, expected):
            return  # new work since: its own check judges the requirements again
        applied = True
        slot = 0
        for item in acceptance.get("items") or []:
            if item.get("grade") != "after_release":
                continue
            slot += 1
            answer = found.get(slot) or {"result": "unverified", "evidence": "核验者没有给出这一条的结果"}
            item.update(result=answer["result"], online=True)
            if answer["result"] == "pass":
                item["evidence"] = [{"kind": "result", "text": f"上线后核验：{answer['evidence']}"}]
                item.pop("grade", None)
                item.pop("detail", None)
            else:
                if answer["result"] == "fail":
                    item["grade"] = "missing"
                else:
                    item["grade"] = "unverified" if item.get("key") else "minor"
                item["detail"] = f"上线后核验：{answer['evidence'] or '没有说明原因'}"
                outcome["failed" if answer["result"] == "fail" else "open"] += 1
        acceptance.update(report.summarize(acceptance.get("items") or []))
        acceptance["online"] = {**(acceptance.get("online") or {}), "status": "done", "runner": runner, "at": now(), **outcome}

    update_team(slug, mutate)
    if not applied:
        return
    with board_conn(slug) as conn:
        append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": "online_checked", "runner": runner, **outcome})
    logger.info("halowebui-teams: online check of %s: %s", slug, outcome)
    if outcome["failed"] or outcome["open"]:
        _notify(slug, expected)


def _notify(slug: str, expected: tuple[int, str]) -> Optional[int]:
    from . import notify

    try:
        team = read_team(slug) or {}
        return notify.online_notice(slug, team) if _current(team, expected) else None
    except Exception:  # noqa: BLE001 — the page shows it all the same
        logger.warning("halowebui-teams: online check notice of %s failed", slug, exc_info=True)
        return None
