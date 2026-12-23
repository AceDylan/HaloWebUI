"""A failed release of a team that ships on its own (``auto_deploy``) repairs itself.

2026-12-08 a /work team's CI failed on lint (12 explicit ``any`` in a test): the user had to say
「构建失败 解决问题」, confirm the lead's tasks, wait for them, then press 推送部署 again (the review gate
held the second release back: tasks after the final review). Now the failure decides what comes next:

* **repair**: the code is at fault (CI failed, the pre-push check found lint problems, a merge conflict, the new build failed on the host after
  one retry). A 「修复发布失败」 task carrying the failure (the failed CI log, the deploy output) goes to
  the team's developer, the team reopens for a round, and once it is done the team ships again as
  usual (``deploy.tick_board``; ``deploy.final_review_block`` lets these tasks through: CI judges them).
* **retry**: nothing in the code to fix (CI not found, timed out or unreadable, a push refused for
  another reason than credentials, the first failure of the host deploy). The release runs again once,
  ``RETRY_DELAY`` seconds later.
* **nothing**: only a person can act (gh lacks the workflow scope, the user's checkout is in the way,
  the review before release did not pass, ``MAX_REPAIRS`` repairs done). The notice asks as before.

``plan`` decides in the release thread, before the failure notice goes out, and writes
``auto_recover`` and a ``note`` on the deploy record (the notice and the 变更 tab show the note).
``tick`` carries it out from the bridge loop. ``team["release_recovery"]`` counts repairs and the
retries spent until a release succeeds or a person ships by hand (``reset``).
"""

from __future__ import annotations

import os
import re
from typing import Optional

from .common import TEAM_EVENT_TASK, append_event, board_conn, logger, now, read_team, redact, set_board_archived, update_team

MAX_REPAIRS = 3
MAX_REQUEUES = 8  # with capacity.WAIT_SECONDS (3 h) about a day of queueing before a person looks
RETRY_DELAY = 60
STEP = "release_fix"  # the step of a repair task on the board
LOG_CHARS = 6000
PRE_PUSH_FAILED = "推送前检查没通过"  # what the repository's .githooks/pre-push says when it holds a push
STEP_LABELS = {"merge": "合并到主分支", "push": "推送 origin", "ci": "CI 构建", "deploy": "拉取并部署",
               "verify": "核实线上"}
_GH_LOG_PREFIX = re.compile(r"^[^\t\n]*\t[^\t\n]*\t\d{4}-\d\d-\d\dT[\d:.]+Z ", re.M)


def _queued_out(message: str) -> bool:
    """A review / fix queued past its wait limit for a host slot (capacity.release_slot)."""
    from .capacity import WAIT_TIMEOUT

    return message.startswith(WAIT_TIMEOUT)


def _decide(step: str, message: str, retried: bool) -> str:
    """"repair" | "retry" | "requeue" | "" (a person decides)."""
    if _queued_out(message):
        return "requeue"  # nothing failed: the release queues again, counted apart (MAX_REQUEUES)
    if step == "ci":
        return "repair" if message.startswith("GitHub CI 未通过") else ("" if retried else "retry")
    if step == "merge":
        return "repair" if message.startswith("合并冲突") or "不能直接快进" in message else ""
    if step == "push":
        if PRE_PUSH_FAILED in message:
            return "repair"
        return "" if retried or "gh auth refresh" in message else "retry"
    if step in ("deploy", "verify"):
        return "repair" if retried else "retry"
    return ""  # review (its own loop gave up), cleanup (already live), anything else


def _fixer(team: dict) -> Optional[dict]:
    """Who repairs: the member who wrote the code (dev / fix steps, newest first), else the developer."""
    members = {m.get("name"): m for m in team.get("members") or [] if isinstance(m, dict)}
    entries = sorted((e for e in (team.get("tasks") or {}).values() if isinstance(e, dict)),
                     key=lambda e: e.get("seq") or 0, reverse=True)
    for steps in ((STEP, "dev", "fix"), ("frontend", "fix_frontend")):
        for entry in entries:
            if entry.get("step") in steps and entry.get("member") in members:
                return members[entry["member"]]
    if "developer" in members:
        return members["developer"]
    return next((m for m in members.values() if m.get("kind") in ("codex", "code")), None)


def _ci_log(repo: str, run_id) -> str:
    """The tail of the failed jobs' log (``gh run view --log-failed``), without the job/time prefix."""
    from . import deploy

    gh_repo = deploy._github_repo(repo)
    if not gh_repo or not run_id:
        return ""
    try:
        res = deploy._run_gh(["run", "view", str(run_id), "-R", gh_repo, "--log-failed"], cwd=repo, timeout=90)
    except Exception as exc:  # noqa: BLE001 — the task says how to read it otherwise
        logger.info("halowebui-teams: could not read the CI log of run %s (%s)", run_id, type(exc).__name__)
        return ""
    if res.returncode != 0:
        return ""
    return deploy._clean_output(_GH_LOG_PREFIX.sub("", res.stdout or ""), LOG_CHARS).strip()


def _task(step: str, message: str, dep: dict, team: dict, log: str, attempt: int) -> tuple[str, str]:
    """(title, description) of the repair task."""
    project = team.get("project") or {}
    base = project.get("base_branch") or "main"
    sha = str(dep.get("sha") or "")[:8]
    run_id = dep.get("ci_run_id")
    from . import deploy

    gh_repo = deploy._github_repo(project.get("path") or "") or "<owner/repo>"
    lines = [f"推送部署在「{STEP_LABELS.get(step, step)}」这一步失败了（目标提交 {sha or '未知'}）：{message}", ""]
    if step == "ci":
        title = "修复 CI 失败"
        lines.append(f"CI 运行：{dep.get('ci_url') or run_id or '见协作台「变更」'}。")
        if not log and run_id:
            lines.append(f"失败日志没能自动取到，用 `gh run view {run_id} -R {gh_repo} --log-failed` 查看。")
    elif step == "push":
        title = "修复推送前检查"
        lines.append(f"仓库的推送前检查（.githooks/pre-push）发现本次改动新增了代码规范问题，所以没有推送。"
                     f"在团队工作区执行 `npm run lint:changed -- --base origin/{base}` 查看全部问题，逐条修好并跑到通过。")
    elif step == "merge":
        title = "合并主分支并解决冲突"
        lines.append(f"主分支 {base} 在团队开工后有了新提交，和团队分支合不上。在团队工作区（团队分支上）执行 `git merge {base}`，"
                     f"把 {base} 合进团队分支，解决冲突（保留双方的意图）并完成合并提交，再跑受影响的定向测试。"
                     f"这是本任务要求的合并；反方向把团队分支合进 {base}、推送 {base} 仍由发布流程来做。")
    else:
        title = "修复上线失败"
        lines.append("CI 已通过、镜像已构建，但部署到本机后没能通过（部署脚本失败时会自动恢复旧版本），自动重试一次仍然失败。"
                     "下面是部署输出的末尾；根据它找出新版本启动或健康检查失败的原因。")
    if log:
        lines += ["", "失败日志（末尾）：", "```", log, "```"]
    lines += [
        "",
        "要求：",
        "- 先找到失败的根因再改；本机只跑定向测试 / lint / 类型检查，遵守仓库 AGENTS.md（禁止在本机构建）。",
        "- 不要删除或跳过测试，不要放宽 lint / CI 门禁，不要改 CI 配置来绕过失败。",
        "- 改动留在团队工作区：完成后系统自动提交，并重新合并、推送、等 CI、部署。不要 push、不要部署，"
        + (f"除上面要求的把 {base} 合进团队分支外不要做别的合并。" if step == "merge" else "不要合并主分支。"),
    ]
    if step == "ci" and run_id:
        lines.append(f"- 确认失败与代码无关（GitHub Actions 自身或网络抖动）时，执行 `gh run rerun {run_id} --failed -R {gh_repo}` "
                     "重跑失败的 job，并在结果里写明依据；不要为此改代码。")
    lines.append("- 结果里写清：失败原因、改了什么、跑了哪些检查。")
    return f"{title}（发布自动修复·第 {attempt} 次）", "\n".join(lines)


def reset(rec: dict) -> None:
    """A release went live, or a person ships by hand: the counts start over (an update_team mutation)."""
    rec.pop("release_recovery", None)


def plan(slug: str, step: str, message: str) -> None:
    """Right after a release failed: decide whether it repairs itself and say so on the deploy record."""
    from . import deploy

    team = read_team(slug) or {}
    project = team.get("project") or {}
    dep = project.get("deploy") or {}
    # (a completed team's board is archived: team["archived"] says nothing here). A release a person
    # started that only queued too long goes on queueing too: they asked for it, nothing failed.
    requeue = _queued_out(message)
    # only a release a person asked for keeps queueing with auto_deploy off; an automatic one stops
    # when the switch is turned off
    asked = (dep.get("requested_by") or dep.get("by") or "auto") != "auto"
    if (not (team.get("auto_deploy") or (requeue and asked)) or team.get("state") != "completed" or project.get("discarded_at")
            or not os.path.isdir(team.get("workspace") or "")):
        if requeue:
            deploy._update_deploy(slug, lambda d: d.update(note="排队等资源超时；团队状态已变，没有自动重新排队，需要时请手动推送部署"))
        return
    state = team.get("release_recovery") if isinstance(team.get("release_recovery"), dict) else {}
    key = f"{str(dep.get('sha') or '')[:12]}:{step}"
    kind = _decide(step, message, key in (state.get("retried") or []))
    # A retry / repair belongs to the round the failed release was started for, never a newer one
    # (whose own completion and acceptance decide its release): tick() drops it once they differ.
    release_round = int(dep.get("round") if dep.get("round") is not None else team.get("round") or 0)
    if kind == "requeue" and release_round != int(team.get("round") or 0):
        deploy._update_deploy(slug, lambda d: d.update(note="排队等资源超时；团队已开始新一轮，这次发布不再重排，新一轮完成后照常发布"))
        return
    if kind == "requeue":
        # counted per round: a newer round's release starts its own count
        waits = int(state.get("requeues") or 0) if state.get("requeues_round", release_round) == release_round else 0
        if waits >= MAX_REQUEUES:
            deploy._update_deploy(slug, lambda d: d.update(note=f"已排队等资源 {waits} 次仍没轮到，不再自动重新排队，需要你看一下"))
            return
        recover = {"action": "retry", "status": "pending", "step": step, "due": now() + RETRY_DELAY,
                   "round": release_round, "requeue": True,
                   "requested_by": dep.get("requested_by") or dep.get("by") or "auto"}
        update_team(slug, lambda rec: rec.update(release_recovery={**state, "requeues": waits + 1,
                                                                   "requeues_round": release_round}))
        deploy._update_deploy(slug, lambda d: d.update(
            auto_recover=recover, note=f"自动处理：全机重任务一直满载，排队等资源超时（不是代码问题），{RETRY_DELAY} 秒后重新排队"
                                       f"（第 {waits + 1}/{MAX_REQUEUES} 次，不占自动重试和修复次数）"))
        return
    repairs = int(state.get("repairs") or 0)
    fixer = _fixer(team) if kind == "repair" else None
    if kind == "repair" and (repairs >= MAX_REPAIRS or fixer is None):
        note = (f"已自动修复 {repairs} 次仍然失败，需要你看一下" if fixer
                else "团队里没有能修代码的成员，没有自动修复")
        deploy._update_deploy(slug, lambda d: d.update(note=note))
        return
    if not kind:
        return
    stamp = now()
    if kind == "retry":
        recover = {"action": "retry", "status": "pending", "step": step, "due": stamp + RETRY_DELAY,
                   "round": release_round}
        note = f"自动处理：这类失败与代码无关，{RETRY_DELAY} 秒后自动重试一次"
        update_team(slug, lambda rec: rec.update(release_recovery={
            **state, "retried": [*(state.get("retried") or []), key][-20:]}))
    else:
        log = _ci_log(project.get("path") or "", dep.get("ci_run_id")) if step == "ci" else ""
        if step in ("deploy", "verify"):
            log = deploy._clean_output(dep.get("log") or "", LOG_CHARS).strip()
        title, text = _task(step, message, dep, team, log, repairs + 1)
        recover = {"action": "repair", "status": "pending", "step": step, "title": title, "text": text,
                   "member": fixer["name"], "attempt": repairs + 1, "round": release_round}
        note = (f"自动处理：失败日志已交给 {fixer['name']} 修复（第 {repairs + 1}/{MAX_REPAIRS} 次），"
                "修好后自动重新推送部署")
    deploy._update_deploy(slug, lambda d: d.update(auto_recover=recover, note=note))


def _drop(slug: str, why: str) -> None:
    from . import deploy

    def apply(d: dict) -> None:
        if (d.get("auto_recover") or {}).get("status") == "pending":
            d["auto_recover"] = {**d["auto_recover"], "status": "dropped"}
            d["note"] = why

    deploy._update_deploy(slug, apply)


def tick(slug: str, team: dict) -> bool:
    """Bridge loop: carry out the pending retry or repair of a failed release (True when it did)."""
    dep = (team.get("project") or {}).get("deploy") or {}
    recover = dep.get("auto_recover") if isinstance(dep.get("auto_recover"), dict) else {}
    from . import deploy

    if dep.get("status") != "failed" or recover.get("status") != "pending" or slug in deploy._inflight:
        return False  # (the release thread may still be sending its failure notice)
    if (not (team.get("auto_deploy") or (recover.get("requeue") and recover.get("requested_by", "auto") != "auto"))
            or team.get("state") != "completed"
            or int(team.get("round") or 0) != int(recover.get("round") or 0)
            or (team.get("project") or {}).get("discarded_at")):
        _drop(slug, "团队状态已变（新一轮、被停止或分支已清理），这次失败不再自动处理")
        return False
    if recover["action"] == "retry":
        if now() < int(recover.get("due") or 0):
            return False
        return _retry(slug, team, recover)
    return _repair(slug, recover)


def _retry(slug: str, team: dict, recover: dict) -> bool:
    from . import deploy, projects

    with board_conn(slug) as conn:
        append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": "deploy_auto_retry", "step": recover.get("step")})
    dep = (team.get("project") or {}).get("deploy") or {}
    # a re-queued release keeps what it was started with (a person may have chosen them) and who
    # asked; every retry is for the round the failed release was started for (start() re-checks)
    same = ({"cleanup": bool(dep.get("cleanup")), "codex_review": bool(dep.get("codex_review"))}
            if recover.get("requeue") else {})
    same["requested_by"] = recover.get("requested_by") or dep.get("requested_by") or dep.get("by") or ""
    # the team as it is now: an automatic release also needs auto_deploy, completion and its acceptance
    check = getattr(deploy, "release_block", None)  # (an older deploy module still loaded: start() checks the round)
    why = check(slug, read_team(slug) or {}, recover.get("round"), same["requested_by"] or "auto") if check else ""
    if why:
        _drop(slug, "自动重试没有开始：" + why)
        return False
    try:
        deploy.start(slug, by="auto", expect_round=int(recover.get("round") or 0), **same)
        return True
    except projects.ProjectError as exc:
        _drop(slug, "自动重试没能开始：" + redact(exc.message, 200))
        return False


def _repair(slug: str, recover: dict) -> bool:
    from . import deploy, review_loop, teams

    with teams._lock:
        team = read_team(slug) or {}
        members = {m.get("name"): m for m in team.get("members") or [] if isinstance(m, dict)}
        member = members.get(recover.get("member"))
        if team.get("state") != "completed" or member is None:
            _drop(slug, "团队状态已变，这次失败不再自动修复")
            return False
        entries = sorted((e for e in (team.get("tasks") or {}).values() if isinstance(e, dict)),
                         key=lambda e: e.get("seq") or 0)
        key = f"T{review_loop._next_key([(None, e) for e in entries])}"
        seq = max([int(e.get("seq") or 0) for e in entries] or [0]) + 1
        last = entries[-1].get("key") if entries else None
        task = {"key": key, "title": recover["title"], "description": recover["text"],
                "depends_on": [last] if last else [], "step": STEP}
        stamp = now()
        update_team(slug, lambda rec: teams.reopen(rec, stamp))
        set_board_archived(slug, False)
        team = read_team(slug) or team
        keys = dict(team.get("keys") or {})
        with board_conn(slug) as conn:
            task_id, entry = teams.add_board_task(conn, slug, team, task, member, seq=seq, keys=keys)

            def mutate(rec: dict) -> None:
                state = rec.get("release_recovery") if isinstance(rec.get("release_recovery"), dict) else {}
                rec["tasks"] = {**(rec.get("tasks") or {}), task_id: entry}
                rec["keys"] = keys
                rec["release_recovery"] = {**state, "repairs": int(state.get("repairs") or 0) + 1}

            update_team(slug, mutate)
            append_event(conn, TEAM_EVENT_TASK, "halo_team", {
                "action": "deploy_auto_repair", "step": recover.get("step"), "task": key, "member": member["name"],
                "attempt": recover.get("attempt"), "max": MAX_REPAIRS})
    deploy._update_deploy(slug, lambda d: d.update(
        auto_recover={**recover, "status": "started", "task": key, "text": ""},
        note=f"自动处理：已加修复任务 {key}（{member['name']}，第 {recover.get('attempt')}/{MAX_REPAIRS} 次），"
             "修好后自动重新推送部署"))
    teams.nudge_dispatch(slug)
    logger.info("halowebui-teams: release of %s failed at %s, repair task %s added", slug, recover.get("step"), key)
    return True
