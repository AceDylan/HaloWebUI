"""额度受限时的发布：the pipeline's own runners (the review before release and its fixes) pause like a member.

The release stops where it is — the team branch, the rounds already reviewed and the fixes already
committed stay — and becomes an ``interrupted`` release with a hold of its own (``quota_holds``, key
``release``). Whoever decides sees the same choices as for a task:

* wait / retry: the release goes on at the round (or the fix) that was stopped, not from the first one;
* another runner: that role only (审查者 / 修复者), or every later use of the runner in this round;
* keep it paused; end it: this release only — the branch and its commits stay, it can be shipped by hand.

Nothing here merges or deploys: going on is ``deploy.start`` with the checks every release passes.
"""

from __future__ import annotations

import threading
from typing import Any, Optional

from . import quota, quota_holds, runners
from .common import logger, now, read_team, redact, update_team

ROLES = {"reviewer": "交付前审查", "fixer": "审查问题修复", "fixer_frontend": "审查问题修复（前端）"}


class QuotaStop(Exception):
    """A run of the pipeline met a limit the user decides about."""

    def __init__(self, runner: str, limit: dict):
        super().__init__(f"{runner} 额度受限")
        self.runner, self.limit = runner, limit
        self.role = "reviewer"
        self.point: dict[str, Any] = {}

    def at(self, role: str, **point: Any) -> "QuotaStop":
        """Where the release goes on: {stage: review | fix, round, text, fixed}."""
        if not self.point:
            self.role, self.point = role, point
        return self


# --- in the pipeline -------------------------------------------------------------------------------------

def ask_if_limited(name: str) -> None:
    """Before a role's runner is picked: out of quota = pause instead of its backup."""
    info = runners.check([name]).get(name) or {}
    if quota.stays(info):
        raise QuotaStop(name, quota.limit_of_check(info))


def check_run(spec: Any, run_id: str, returncode: int) -> None:
    """After a run that did not succeed: a limit pauses the release instead of failing it."""
    name = getattr(spec, "name", "")
    if returncode == 0 or name not in runners.BY_NAME:
        return
    from .reclaude import RUNNERS, _read_meta

    rn = RUNNERS.get(name)
    meta = _read_meta(rn, run_id) if rn else {}
    if not (meta.get("status") == "quota_blocked" or quota.is_quota_kind(meta.get("failure_kind"))):
        return
    limit = quota.limit_of_run(rn.runs_root / run_id, meta)
    quota.forget_usage(name)
    if quota.pauses(limit["window"]) and not quota.policy()["switch_runner"]:
        raise QuotaStop(name, limit)


def apply_choices(team: dict, audit: dict) -> dict:
    """The review's roles with the runners the user picked for this release or for the rest of the round."""
    dep = (team.get("project") or {}).get("deploy") or {}
    chosen = dep.get("audit_choice") if isinstance(dep.get("audit_choice"), dict) else {}
    out = dict(audit)
    for role in ROLES:
        actor = audit.get(role)
        if role == "fixer_frontend" and actor is None:
            continue
        pick = chosen.get(role) if isinstance(chosen.get(role), dict) else {}
        name = str(pick.get("runner") or "")
        if not name and isinstance(actor, dict) and (planned := str(actor.get("locked") or actor.get("runner") or "")):
            swap = quota_holds.swapped(team, planned)
            name = swap if swap != planned and _fits(swap, role) else ""
        if name and _fits(name, role):
            out[role] = {"runner": name, "locked": name, "fallback": [], "on_fail": "pause",
                         "model": str(pick.get("model") or ""), "effort": ""}
    return out


def _fits(name: str, role: str) -> bool:
    spec = runners.BY_NAME.get(name)
    return bool(spec and not spec.native and (spec.audit or role != "reviewer"))


def resume_point(team: dict) -> dict:
    """Where the paused review goes on ({} = from the first round)."""
    point = ((team.get("project") or {}).get("deploy") or {}).get("audit_resume")
    return point if isinstance(point, dict) and int(point.get("round") or 0) >= 1 else {}


def pause(slug: str, stop: QuotaStop, by: str) -> dict:
    """The release thread's end for now: an interrupted release and its hold, written together."""
    from . import deploy

    key = quota_holds.RELEASE
    team = read_team(slug) or {}
    dep = (team.get("project") or {}).get("deploy") or {}
    round_num = int(stop.point.get("round") or 1)
    record = quota_holds.new_record(key, stop.runner, stop.limit, phase="release")
    fixing = stop.point.get("stage") == "fix"
    record.update(key="发布", title=ROLES.get(stop.role, "发布"), step=stop.role, progress={
        "done": [*(f"第 {n} 轮审查和修复" for n in range(1, round_num)), *([f"第 {round_num} 轮审查"] if fixing else [])],
        "open": [f"第 {round_num} 轮{'修复' if fixing else '审查'}",
                 *(str(s.get("label") or "") for s in dep.get("steps") or [] if s.get("key") != "review" and s.get("status") == "pending")]})
    again = dep.get("quota_resumed") if isinstance(dep.get("quota_resumed"), dict) else {}
    quota_holds.keep_waiting(record, again)

    def mutate(rec: dict) -> None:
        d = rec.setdefault("project", {}).setdefault("deploy", {})
        rec.setdefault("quota_holds", {})[key] = record
        d.update(status="interrupted", quota_hold=record["id"], audit_resume=stop.point,
                 error=redact(f"{quota_holds.reason_line(record)}；发布{quota_holds.state_line(record)}", 300))
        for step in d.get("steps") or []:
            if step.get("status") == "running":
                step.update(status="pending", detail=f"第 {round_num} 轮，{quota_holds.reason_line(record)}", at=now())

    update_team(slug, mutate)
    deploy._append_team_event(slug, "release_quota_hold", hold=record["id"], state=record["state"], runner=stop.runner,
                              text=f"发布暂停：{quota_holds.reason_line(record)}；{quota_holds.state_line(record)}", by=by)
    logger.info("halowebui-teams: release of %s paused for %s quota (%s)", slug, stop.runner, record["state"])
    return record


# --- deciding -----------------------------------------------------------------------------------------------

def _current(slug: str, hold: dict) -> Optional[dict]:
    """The deploy record while it is still paused by *hold*."""
    dep = ((read_team(slug) or {}).get("project") or {}).get("deploy") or {}
    return dep if dep.get("status") == "interrupted" and dep.get("quota_hold") == hold["id"] else None


def decide(slug: str, conn: Any, hold: dict, action: str, *, runner: str = "", scope: str = "task", model: str = "",
           actor: str = "", via: str = "web", auto: bool = False) -> dict:
    """retry / switch / terminate for the release (waiting and keeping it paused is the same as for a task)."""
    key, role = quota_holds.RELEASE, str(hold.get("step") or "reviewer")
    if _current(slug, hold) is None:
        quota_holds.drop(slug, key, hold["id"])
        return quota_holds.result(key, hold, False, False, "发布状态已变化，请刷新")
    if action == "terminate":
        return _end(slug, conn, hold, actor, via)
    if action == "switch":
        if not _fits(runner, role):
            return quota_holds.result(key, hold, False, False, f"{runner} 不能做{ROLES.get(role, '这一步')}")
        if runner == hold["runner"] and not model:
            return quota_holds.result(key, hold, False, False, f"{runner} 就是现在的 Runner，要用它请选「立即重试」")
    stamp, before = now(), {}

    def apply(rec: dict, _hold: dict) -> None:
        rec["quota_holds"].pop(key, None)
        d = rec["project"]["deploy"]
        before.update(audit_choice=d.get("audit_choice"), runner_swaps=rec.get("runner_swaps"))
        d.pop("quota_hold", None)
        d["quota_resumed"] = quota_holds.resumed_mark(hold, auto=auto, by=actor, via=via, stamp=stamp)
        if model or (action == "switch" and runner != hold["runner"]):
            d["audit_choice"] = {**(d.get("audit_choice") or {}), role: {"runner": runner or hold["runner"], "model": model}}
        if action == "switch" and scope == "round":
            quota_holds.add_swap(rec, hold["runner"], runner)
        if not auto:
            quota_holds.remember(rec, hold, action, actor, via, **({"to": runner, "scope": scope} if action == "switch" else {}))

    if not quota_holds.update(slug, key, hold["id"], apply):
        return quota_holds.result(key, hold, False, False, "状态刚变化，请刷新")
    from . import deploy, projects

    try:
        started = deploy.start(slug, by="auto" if auto else "user")
        if started.get("status") != "running":  # the thread that paused it is just ending
            raise projects.ProjectError(409, "这次发布刚刚停下，还在收尾；请过几秒再选")
    except projects.ProjectError as exc:
        def restore(rec: dict) -> None:
            d = rec.setdefault("project", {}).setdefault("deploy", {})
            if d.get("status") == "interrupted" and not (rec.get("quota_holds") or {}).get(key):
                rec.setdefault("quota_holds", {})[key] = hold
                d["quota_hold"] = hold["id"]
                for name, value in (("audit_choice", before.get("audit_choice")),):
                    d.pop(name, None) if value is None else d.update({name: value})
                rec["runner_swaps"] = before.get("runner_swaps") or {}
                rec["quota_decided"] = [e for e in rec.get("quota_decided") or [] if e.get("id") != hold["id"]]

        update_team(slug, restore)
        return quota_holds.result(key, hold, False, False, exc.message)
    if action == "switch":
        text = f"发布改由 {runner} 做{ROLES.get(role, '这一步')}，从停下的那一轮继续"
    else:
        text = f"{'额度已恢复' if auto else '你选了立即重试'}：发布从停下的那一轮继续（{hold['runner']}）"
    quota_holds.event(conn, key, hold, "resume" if auto else action, "queued", text, actor, "auto" if auto else via)
    return quota_holds.result(key, hold, True, True, text)


def _end(slug: str, conn: Any, hold: dict, actor: str, via: str) -> dict:
    from . import deploy

    key, stamp = quota_holds.RELEASE, now()

    def apply(rec: dict, _hold: dict) -> None:
        rec["quota_holds"].pop(key, None)
        quota_holds.remember(rec, hold, "terminate", actor, via)

    if not quota_holds.update(slug, key, hold["id"], apply):
        return quota_holds.result(key, hold, False, False, "状态刚变化，请刷新")

    def close(d: dict) -> None:
        d.pop("quota_hold", None)
        d.update(status="failed", ended_by_user=True, finished_at=stamp, seconds=max(1, stamp - int(d.get("started_at") or stamp)),
                 error="你终止了这次发布（额度受限）", note="团队分支和已有提交都保留，需要时可以重新推送部署")
        for step in d.get("steps") or []:
            if step.get("status") in ("running", "pending"):
                step.update(status="skipped", at=stamp)

    deploy._update_deploy(slug, close)
    deploy._mark_attempt(slug)  # the same commit is not shipped again by itself
    text = "你终止了这次发布：团队分支和已有提交都保留，需要时可以重新推送部署"
    quota_holds.event(conn, key, hold, "terminate", "stopped", text, actor, via)
    threading.Thread(target=deploy._notify_finished, args=(slug,), name=f"halo-deploy-ended-{slug[-8:]}", daemon=True).start()
    return quota_holds.result(key, hold, True, True, text)


def reconcile(slug: str, team: dict) -> None:
    """A release hold whose release moved on (resumed by hand, a new round, the branch discarded) goes."""
    hold = quota_holds.held(team, quota_holds.RELEASE)
    if hold and _current(slug, hold) is None:
        quota_holds.drop(slug, quota_holds.RELEASE, hold["id"])
