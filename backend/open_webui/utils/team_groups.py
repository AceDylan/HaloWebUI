"""跨项目协作: moving a group (models/agent_team_groups.py) on.

The lead divides the goal over the chosen repositories once; after the user approved that plan every repository is
an ordinary team of its own, started as soon as what it waits for is done and there is room (``max_parallel``).
When all of them are done their branches are checked together (联合验收) before anything is merged; then they are
released one by one in the order they depend on each other, and one that fails stops the ones after it. A release
can be taken back out, one repository or all of them, newest first.

A repository whose account ran out of quota pauses like any other team until the user decides; it takes none of
the room meanwhile, what does not depend on it goes on, and the acceptance and the releases wait.

``next_actions`` decides (pure), ``advance`` carries out: every step is written down before it is done
(``AgentTeamGroups.update`` checks the revision), and can be repeated after a restart without doing it twice —
a team's id follows from the group, the repository and the try; Hermes' release goes on from where it stopped.
"""

import asyncio
import logging
import re
import time
from typing import Any, Optional

from open_webui.models.agent_team_groups import OVER, WORKING, AgentTeamGroupModel, AgentTeamGroups, asks_user
from open_webui.models.agent_teams import AgentTeamModel, AgentTeams
from open_webui.models.users import Users
from open_webui.utils.agent_teams import (
    ENABLE_AGENT_TEAMS,
    GOAL_MAX_CHARS,
    PLAN_TIMEOUT_SECONDS,
    PLANNING_STALE_SECONDS,
    AssistantAccess,
    TeamsError,
    default_title,
    input_label,
    hermes_call,
    hermes_target,
    reconcile,
    result_settled,
    start_planning,
    start_team,
)

log = logging.getLogger(__name__)

SWEEP_SECONDS = 15
MAX_PARALLEL = 5
DEFAULT_PARALLEL = 3
RELEASE_GRACE = 90          # after a release was asked for: Hermes may not show it yet
REWORK_TIMEOUT = 15 * 60    # the lead of a repository answers a rework within this
SEEN_WINDOW = 25            # its page was read this recently: the user is looking at it
ACCEPTANCE = "acceptance"   # the part name of the joint acceptance's team
FINISHED = ("ready", "released", "skipped")          # a repository the next one can build on
BUSY = ("planning", "running", "rework")             # takes room (a quota pause or a question does not)
_locks: dict[str, asyncio.Lock] = {}
_background: set = set()
_seen: dict[str, float] = {}


def lock_of(group_id: str) -> asyncio.Lock:
    """One at a time per group in this process; between processes the revision decides."""
    if len(_locks) > 500:
        for key in [k for k, lock in _locks.items() if not lock.locked()]:
            _locks.pop(key, None)
    return _locks.setdefault(group_id, asyncio.Lock())


def mark_seen(group_id: str) -> None:
    if len(_seen) > 500:
        _seen.clear()
    _seen[group_id] = time.time()


async def tell(before: str, group: AgentTeamGroupModel, target) -> None:
    """The owner hears (Telegram, through Hermes) that the group now waits for them, or is done; not while
    its page is open in front of them. Only news: it never holds the group up."""
    if group.status == before or not (asks_user(group) or group.status == "done"):
        return
    if time.time() - _seen.get(group.id, 0) < SEEN_WINDOW:
        return
    try:
        await hermes_call(target, "POST", "/notify", json_body={"event": f"group_{group.status}", "group": public_group(group)})
    except TeamsError as exc:
        log.info("team groups: could not tell about %s (%s)", group.id, exc.detail)


# --- reading ------------------------------------------------------------------------------------------------

def items_of(group: AgentTeamGroupModel) -> dict[str, dict]:
    items = (group.state or {}).get("items")
    return items if isinstance(items, dict) else {}


def projects_of(group: AgentTeamGroupModel) -> list[dict]:
    return [p for p in (group.plan or {}).get("projects") or [] if isinstance(p, dict) and p.get("key")]


def files_of(group: AgentTeamGroupModel) -> dict[str, dict]:
    """The files that came with the goal (``{name, path}``, as in a team's inputs) under a name of their
    own each: a second one of the same name gets a number."""
    out: dict[str, dict] = {}
    for row in (group.settings or {}).get("inputs") or []:
        if not isinstance(row, dict) or not row.get("path"):
            continue
        label, n = input_label(row), 2
        stem, dot, end = label.rpartition(".")
        while label in out:
            label, n = f"{stem} ({n}).{end}" if dot and stem else f"{input_label(row)} ({n})", n + 1
        out[label] = row
    return out


def with_files(plan: dict, names: list[str], chosen: Optional[dict[str, list[str]]] = None) -> dict:
    """The plan with the files each repository gets. As the lead divided them, and one it gave to nobody
    goes to every repository that has work; ``chosen`` (the user's own division) is taken as it is."""
    if not names:
        return plan
    projects = []
    for project in plan.get("projects") or []:
        asked = (chosen or {}).get(project.get("key")) if chosen is not None else project.get("files")
        projects.append({**project, "files": [] if project.get("skip") else [n for n in names if n in (asked or [])]})
    if chosen is None:
        left = {n for n in names if not any(n in p["files"] for p in projects)}
        for project in projects:
            if left and not project.get("skip"):
                project["files"] = [n for n in names if n in project["files"] or n in left]
    return {**plan, "projects": projects}


def release_order(projects: list[dict]) -> list[str]:
    """The repositories, each after the ones it depends on (the plan's order otherwise)."""
    left, out = [p["key"] for p in projects], []
    needs = {p["key"]: [d for d in p.get("depends_on") or [] if d in left] for p in projects}
    while left:
        ready = next((k for k in left if all(d in out for d in needs[k])), left[0])
        out.append(ready)
        left.remove(ready)
    return out


def _held(live: dict) -> list[dict]:
    return [h for h in live.get("quota_holds") or [] if isinstance(h, dict)]


def _hold_note(holds: list[dict]) -> str:
    asking = [h for h in holds if h.get("state") != "waiting"]
    first = (asking or holds)[0]
    return f"{first.get('reason') or '额度受限'}；{first.get('status') or '等你决定'}"


def view_of(project: dict, item: dict, team: Optional[AgentTeamModel], snap: Optional[dict], error: Optional[str],
            now: Optional[int] = None) -> dict:
    """Where one repository stands: ``{state, note, …}``. State: waiting, planning, running, rework, paused,
    quota, attention, ready, failed, stopped, releasing, released, release_failed, rolling_back,
    rollback_failed, rolled_back, skipped."""
    now = now or int(time.time())

    def out(state: str, note: str = "", **more: Any) -> dict:
        return {"state": state, "note": note, **more}

    if project.get("skip") or item.get("skipped"):
        return out("skipped", project.get("reason") or "你选择跳过这个仓库" if item.get("skipped") or not project.get("reason") else project["reason"])
    if not item.get("team_id"):
        return out("waiting")
    if team is None:
        return out("failed", "这个仓库的协作已经被删除，可以重新做一次")
    if team.status in ("planning", "starting"):
        return out("planning", team.error or "")
    if team.status == "plan_ready":
        return out("attention", "计划好了，但有成员没有可用的执行器：打开这个仓库的协作看一下再批准")
    if team.status in ("plan_failed", "start_failed"):
        return out("failed", team.error or "没有开始成功")
    if team.status == "cancelled":
        return out("stopped", "已取消")
    live = snap.get("team") if isinstance(snap, dict) and isinstance(snap.get("team"), dict) else {}
    if error or not live:
        # Hermes did not answer: what was last seen stands, nothing is decided on it
        return out(str(item.get("seen") or "running"), f"暂时读不到实时状态：{error or 'Hermes 没有返回'}", stale=True)
    phase, holds = str(live.get("phase") or team.phase or ""), _held(live)
    deploy = live.get("deploy") if isinstance(live.get("deploy"), dict) else {}
    undo = live.get("rollback") if isinstance(live.get("rollback"), dict) else {}
    if item.get("rollback"):
        asked = int(item["rollback"].get("at") or 0)
        if item["rollback"].get("refused"):
            return out("rollback_failed", item["rollback"]["refused"])
        if undo.get("status") == "running":
            return out("rolling_back", _step_note(undo))
        if undo.get("status") == "succeeded":
            return out("rolled_back", undo.get("note") or "")
        if undo.get("status") and int(undo.get("finished_at") or 0) > asked or now - asked >= RELEASE_GRACE:
            return out("rollback_failed", undo.get("error") or "回滚没有开始，请再试一次")
        return out("rolling_back")
    if phase == "stopped":
        return out("stopped", "这个仓库的协作已停止")
    rework = item.get("rework") if isinstance(item.get("rework"), dict) else {}
    if rework.get("status") == "failed":
        return out("attention", rework.get("error") or "返工没有安排成，打开这个仓库的协作看一下")
    if rework.get("status") in ("asked", "thinking"):
        return out("rework", "负责人在安排返工")
    if item.get("release"):
        asked = int(item["release"].get("at") or 0)
        if item["release"].get("refused"):
            return out("release_failed", item["release"]["refused"])
        if deploy.get("status") == "running":
            return out("releasing", _step_note(deploy))
        if deploy.get("status") == "succeeded":
            return out("released", deploy.get("note") or "", sha=deploy.get("sha") or "")
        if deploy.get("quota_hold") and holds:
            return out("quota", _hold_note(holds), releasing=True)
        if int(deploy.get("finished_at") or 0) > asked or now - asked >= RELEASE_GRACE:
            return out("release_failed", deploy.get("error") or "发布没有开始，请重试")
        return out("releasing")
    if phase == "completed":
        # released from its own page: later than its last rework, and not taken back out since
        since = max(int(rework.get("done_at") or 0), int(undo.get("finished_at") or 0) if undo.get("status") == "succeeded" else 0)
        if deploy.get("status") == "succeeded" and int(deploy.get("finished_at") or 0) > since:
            return out("released", "已在它自己的协作里发布", sha=deploy.get("sha") or "")
        if live.get("project_cleaned"):
            return out("ready", "这个仓库最后没有改动", unchanged=True)
        if not result_settled(live):
            return out("running", "成员都做完了，负责人在写结论")
        verdict = ((live.get("conclusion") or {}).get("acceptance") or {}).get("verdict")
        return out("ready", "负责人自己验收：没有完全达成目标" if verdict in ("unmet", "partial") else "", verdict=verdict or "")
    if holds and (any(h.get("state") != "waiting" for h in holds) or not _working(snap)):
        return out("quota", _hold_note(holds))
    if phase == "paused":
        return out("paused", "已暂停派发")
    if phase == "attention":
        return out("attention", str((live.get("stage") or {}).get("now") or "有任务需要你处理"))
    return out("running", str((live.get("stage") or {}).get("now") or ""))


def _working(snap: Optional[dict]) -> bool:
    return any(isinstance(t, dict) and t.get("sub_status") in ("running", "review", "queued") for t in (snap or {}).get("tasks") or [])


def _step_note(entry: dict) -> str:
    step = next((s for s in entry.get("steps") or [] if isinstance(s, dict) and s.get("status") == "running"), None)
    return f"{step.get('label') or ''}{'：' + str(step['detail']) if step.get('detail') else ''}" if step else ""


async def load(group: AgentTeamGroupModel, target) -> dict[str, dict]:
    """Every part of the group as it is now: ``{key: {view…, team, snap}}`` (and ``acceptance``)."""
    async def one(key: str, project: dict, item: dict):
        team = AgentTeams.get(item["team_id"], group.user_id) if item.get("team_id") else None
        snap = error = None
        if team is not None:
            team, snap, error = await reconcile(team, target)
        return key, {**view_of(project, item, team, snap, error), "team": team, "snap": snap}

    items = items_of(group)
    parts = [one(p["key"], p, items.get(p["key"]) or {}) for p in projects_of(group)]
    check = (group.state or {}).get("acceptance") or {}
    if check.get("team_id"):
        parts.append(one(ACCEPTANCE, {}, check))
    return dict(await asyncio.gather(*parts))


# --- deciding -----------------------------------------------------------------------------------------------

def next_actions(group: AgentTeamGroupModel, views: dict[str, dict]) -> list[tuple]:
    """What to do now, from what is seen. Pure: the same state always gives the same answer."""
    state, settings, projects = group.state or {}, group.settings or {}, projects_of(group)
    seen = {p["key"]: views.get(p["key"], {"state": "waiting"}) for p in projects}
    stale = any(v.get("stale") for v in views.values())
    if state.get("paused"):
        return []
    if group.status == "running":
        actions: list[tuple] = [("rework", key) for key, item in items_of(group).items()
                                if (item.get("rework") or {}).get("status") in ("asked", "thinking")]
        busy = sum(v["state"] in BUSY for v in seen.values())
        for project in projects:
            if seen[project["key"]]["state"] != "waiting":
                continue
            if all(seen[d]["state"] in FINISHED for d in project.get("depends_on") or [] if d in seen) and busy < _room(settings):
                actions.append(("start", project["key"]))
                busy += 1
        if not actions and not stale and all(v["state"] in FINISHED for v in seen.values()):
            changed = [k for k, v in seen.items() if v["state"] == "ready" and not v.get("unchanged")]
            return [("accept",)] if changed else [("finish", "done")]
        return actions
    if group.status == "accepting":
        check = views.get(ACCEPTANCE)
        if not check:
            return [("accept",)]
        return [("verdict",)] if check["state"] == "ready" else []
    if group.status == "accepted":
        return [("status", "releasing")] if settings.get("auto_release") else []
    if group.status == "releasing":
        if stale:
            return []  # never decide about a release on an old picture
        for key in release_order(projects):
            view = seen[key]
            if view["state"] in ("released", "skipped") or (view["state"] == "ready" and view.get("unchanged")):
                continue
            if view["state"] == "ready":
                return [("release", key)]
            if view["state"] in ("release_failed", "stopped", "failed", "attention"):
                return [("status", "release_failed")]
            return []  # on its way, or paused for quota until the user decides
        return [("finish", "done")]
    if group.status == "rolling_back":
        for key in state.get("rollback") or []:
            view = seen.get(key) or {"state": "rolled_back"}
            if view["state"] == "rolled_back":
                continue
            if view["state"] == "rollback_failed":
                return [("status", "release_failed")]
            return [] if (items_of(group).get(key) or {}).get("rollback") else [("rollback", key)]
        left = [k for k, v in seen.items() if v["state"] == "released"]
        return [("status", "release_failed")] if left else [("finish", "rolled_back")]
    return []


def _room(settings: dict) -> int:
    value = settings.get("max_parallel")
    return max(1, min(value if isinstance(value, int) else DEFAULT_PARALLEL, MAX_PARALLEL))


LIST_MARK = re.compile(r"^\d{1,2}[.、)）]\s*")
VERDICT = re.compile(r"联合验收\s*[:：]\s*(不通过|通过)")
# The same answer in the reviewer's own words (「验收结论：通过」, 「结论：通过，可以一起发布」), read only when
# nobody wrote the line above. A pass with a reservation in its sentence is for the user to judge, and
# 「测试结果：通过」 or 「第 2 条结论：通过」 is about one check, not about all of it.
LOOSE_VERDICT = re.compile(r"(?:(?:联合)?验收的?(?:最终)?(?:结论|结果)|(?:^|(?<=[。；;！!]))\s*(?:最终)?结论)\s*(?:[:：]|是|为)\s*"
                           r"通过([^。；;]*)")
LOOSE_FAIL = re.compile(r"(?:结论|验收结果)\s*(?:[:：]|是|为)\s*(?:不|未|没有?)通过")
RESERVED = re.compile(r"但|不过|除了|除.{1,20}外|仍|尚|还[有需要没]|有条件|部分|基本|前提|待|需要?(?:先|修|改|补)|[?？]|吗")
BUT = re.compile(r"但|不过|前提")
ISSUE = re.compile(r"^需要修改\s*[:：]\s*[【\[]?\s*([^】\]:：]+?)\s*[】\]]?\s*[:：]\s*(.+)$")


def _takes_back(line: str) -> bool:
    return bool(BUT.match(line) or LOOSE_FAIL.search(line) or any(RESERVED.search(m.group(1)) for m in LOOSE_VERDICT.finditer(line)))


def has_verdict(texts: list[str]) -> bool:
    """Whether the texts state a verdict at all, however unclear."""
    return any(p.search(str(text or "").replace("*", "")) for text in texts for p in (VERDICT, LOOSE_VERDICT, LOOSE_FAIL))


def read_verdict(texts: list[str], keys: list[str]) -> dict:
    """The joint acceptance's answer: ``{result: pass | fail | unclear, issues: {repository: [text]}}``. The last
    verdict line counts; one that passes but still lists something to change is not a pass, and one that passes
    with a reservation (「通过，但…」) or is contradicted after it is unclear. Without that line
    the reviewer's own wording does, as long as it says one thing."""
    # (Markdown around it goes; a field name inside a sentence keeps its underscores)
    lines = [LIST_MARK.sub("", line.replace("*", "").strip(" \t_`#>-•")).strip() for text in texts for line in str(text or "").splitlines()]
    issues: dict[str, list[str]] = {}
    names = {k.lower(): k for k in keys}
    for line in lines:
        if match := ISSUE.match(line):
            key = names.get(match.group(1).strip().lower())
            if key and match.group(2).strip() not in issues.setdefault(key, []):
                issues[key].append(match.group(2).strip()[:600])
    last = max((i for i, line in enumerate(lines) if VERDICT.search(line)), default=None)
    if last is not None:
        *_, match = VERDICT.finditer(lines[last])
        said = [match.group(1)]
        # A pass that goes on with a reservation, or is taken back further down, is for the user to judge.
        after = [lines[last][match.end():], *lines[last + 1:]]
        if said == ["通过"] and (RESERVED.search(after[0]) or any(_takes_back(line) for line in after)):
            said = []
    else:
        said = []
        passed = [not RESERVED.search(m.group(1)) for line in lines for m in LOOSE_VERDICT.finditer(line)]
        failed = any(LOOSE_FAIL.search(line) for line in lines)
        if failed != bool(passed) and all(passed):
            said = ["不通过" if failed else "通过"]
    result = "unclear" if not said else "pass" if said[-1] == "通过" and not issues else "fail"
    return {"result": result, "issues": {k: v[:10] for k, v in issues.items()}}


# --- doing --------------------------------------------------------------------------------------------------

def part_goal(group: AgentTeamGroupModel, project: dict, upstream: list[dict]) -> str:
    """One repository's goal: its own part first, then what it has to know about the others."""
    plan = group.plan or {}
    text = [str(project.get("goal") or "").strip(),
            f"【跨项目协作】这是「{group.title}」里 {project['name']} 这个仓库的部分，别的仓库由别的团队做：只改本仓库的文件，不要合并、推送或部署"
            "（全部做完并一起验收后，协作台按顺序统一发布）。\n总目标：" + str(group.goal or "").strip()[:1200]]
    if plan.get("contract"):
        text.append("跨项目约定（各仓库都照这个做；发现约定行不通就在结果里写明，不要自己改约定）：\n" + str(plan["contract"]))
    done = [f"- {u['key']}：工作区 {u.get('workspace') or '（未知）'}，分支 {u.get('branch') or '（未知）'}"
            + (f"\n  {str(u['summary'])[:600]}" if u.get("summary") else "") for u in upstream]
    if done:
        text.append("已经做完的上游仓库（还没合并；只读参考，要对着它们的实现来接，不要改它们的文件）：\n" + "\n".join(done))
    return "\n\n".join(t for t in text if t)[:GOAL_MAX_CHARS]


def _part_meta(group: AgentTeamGroupModel, key: str, name: str) -> dict:
    return {"group": {"id": group.id, "key": key, "name": name, "title": group.title},
            "delivery_policy": "manual", "auto_deploy": False, "auto_start": True}


def _save(group: AgentTeamGroupModel, *, item: Optional[tuple[str, dict]] = None, state: Optional[dict] = None, **fields) -> AgentTeamGroupModel:
    """Write a step down before it is done. Raises when the group moved on meanwhile."""
    after = {**(group.state or {}), **(state or {})}
    if item:
        items = dict(after.get("items") or {})
        items[item[0]] = {**(items.get(item[0]) or {}), **item[1]}
        after["items"] = items
    updated = AgentTeamGroups.update(group, state=after, **fields)
    if updated is None:
        raise TeamsError(409, "跨项目协作的状态刚变过，请刷新")
    return updated


def can_continue(group: AgentTeamGroupModel) -> bool:
    """A group the user stopped after its plan was approved can go on from where it stood."""
    return group.status == "stopped" and bool(group.approved_at) and bool(projects_of(group))


def why_not_continue(team: AgentTeamModel) -> str:
    """Why a stopped team that is one repository's part may not go on by itself ("" = it may): never two teams
    on one repository's part, and nothing goes on inside a group that was stopped."""
    part = (team.meta or {}).get("group")
    group = AgentTeamGroups.get(str(part.get("id") or ""), team.user_id) if isinstance(part, dict) else None
    if group is None:
        return ""
    check = part.get("key") == ACCEPTANCE
    current = ((group.state or {}).get("acceptance") if check else items_of(group).get(part.get("key"))) or {}
    if current.get("team_id") != team.id or current.get("skipped"):
        return "这一部分在跨项目协作里已经重做或跳过了，旧的这次不能再接着做"
    if group.status == "stopped":
        return "整个跨项目协作已经停下了：到跨项目协作的页面里点「接着做」"
    if group.status in OVER or (check and group.status != "accepting"):
        return "跨项目协作已经走到后面了，这一部分不能再接着做"
    return ""


def continued(group: AgentTeamGroupModel) -> AgentTeamGroupModel:
    """The stopped group as it was before the stop, written down before its teams are told. A repository whose
    team never got going is planned again; a joint acceptance that was cut short is done again."""
    state, items = group.state or {}, items_of(group)
    before = state.get("stopped_from")
    if before not in ("accepted", "rejected", "releasing", "release_failed", "rolling_back"):
        before = "releasing" if any(i.get("release") for i in items.values()) and not before else "running"
    after: dict = {"paused": False, "stopped_from": None}
    if before == "running":
        for key, item in items.items():
            team = AgentTeams.get(item["team_id"], group.user_id) if item.get("team_id") else None
            if item.get("team_id") and (team is None or team.status == "cancelled"):
                items = {**items, key: {**item, "team_id": None, "attempt": int(item.get("attempt") or 1) + 1, "seen": None}}
        check = state.get("acceptance") or {}
        after.update(items=items, acceptance={k: check[k] for k in ("attempt", "runner") if check.get(k)})
    return _save(group, status=before, state=after, finished_at=None)


async def _facts(group: AgentTeamGroupModel, key: str, view: dict, target) -> dict:
    """What the next repository and the joint acceptance need from a finished one."""
    team, live = view.get("team"), ((view.get("snap") or {}).get("team") or {})
    if team is None:
        return {}
    facts = {"workspace": live.get("workspace") or "", "summary": ""}
    try:
        changes = await hermes_call(target, "GET", f"/{team.id}/changes")
        project = (changes or {}).get("project") or {}
        facts.update(branch=project.get("branch") or "", base_sha=project.get("base_sha") or "")
        said = await hermes_call(target, "GET", f"/{team.id}/conclusion")
        facts["summary"] = " ".join(str((said or {}).get("markdown") or "").split())[:900]
    except TeamsError as exc:
        log.info("team groups: no details of %s in %s (%s)", key, group.id, exc.detail)
    return facts


async def _start(request, user, target, group: AgentTeamGroupModel, key: str, views: dict) -> AgentTeamGroupModel:
    projects = {p["key"]: p for p in projects_of(group)}
    project, settings, item = projects[key], group.settings or {}, items_of(group).get(key) or {}
    upstream = [{"key": d, **await _facts(group, d, views[d], target)} for d in project.get("depends_on") or []
                if (views.get(d) or {}).get("state") in ("ready", "released")]
    attempt = int(item.get("attempt") or 1)
    team_id = AgentTeams.group_part_id(group.id, key, attempt)
    group = _save(group, item=(key, {"team_id": team_id, "attempt": attempt, "started_at": int(time.time())}))
    meta = {**_part_meta(group, key, project["name"]), "project": project["path"]}
    for name in ("workflow", "work_preset", "lead_model", "runner_prefs", "vault_mode"):
        if settings.get(name):
            meta[name] = settings[name]
    files = files_of(group)
    inputs = [files[name] for name in project.get("files") or [] if name in files]
    if inputs:
        meta["inputs"] = inputs
    team, made = AgentTeams.claim_group_part(team_id, group.user_id, part_goal(group, project, upstream),
                                             f"{project['name']} · {group.title}"[:60], meta)
    if made:
        start_planning(team, target, access=AssistantAccess(request, user))
    return group


async def _accept(target, group: AgentTeamGroupModel, views: dict) -> AgentTeamGroupModel:
    """The joint acceptance: a team of one that reads all the finished branches (its plan comes from Hermes)."""
    check = (group.state or {}).get("acceptance") or {}
    attempt = int(check.get("attempt") or 0) + 1
    team_id = AgentTeams.group_part_id(group.id, ACCEPTANCE, attempt)
    group = _save(group, status="accepting", state={"acceptance": {
        "team_id": team_id, "attempt": attempt, "started_at": int(time.time()), **({"runner": check["runner"]} if check.get("runner") else {})}})
    ready = [p for p in projects_of(group) if (views.get(p["key"]) or {}).get("state") == "ready" and not views[p["key"]].get("unchanged")]
    rows = [{"key": p["key"], **await _facts(group, p["key"], views[p["key"]], target)} for p in ready]
    plan = group.plan or {}
    title = f"联合验收 · {group.title}"[:60]
    team, made = AgentTeams.claim_group_part(team_id, group.user_id, f"联合验收：{group.goal}"[:GOAL_MAX_CHARS], title,
                                             {**_part_meta(group, ACCEPTANCE, "联合验收"), "vault_mode": "off"})
    if not made:
        return group
    try:
        body = await hermes_call(target, "POST", "/groups/acceptance", json_body={
            "title": group.title, "goal": group.goal, "contract": plan.get("contract") or "", "acceptance": plan.get("acceptance") or [], "projects": rows,
            **({"runner": check["runner"]} if check.get("runner") else {})})
        ready_team = AgentTeams.update(team.id, team.user_id, expect_status=("planning",), status="plan_ready", plan=(body or {}).get("plan"))
        if ready_team is not None:
            await start_team(ready_team, target)
    except TeamsError as exc:
        AgentTeams.update(team.id, team.user_id, expect_status=("planning",), status="plan_failed", error=f"联合验收没能开始：{exc.detail}"[:1000])
    return group


async def _verdict(target, group: AgentTeamGroupModel, views: dict) -> AgentTeamGroupModel:
    team = views[ACCEPTANCE]["team"]
    said = await hermes_call(target, "GET", f"/{team.id}/conclusion") or {}
    results = [t.get("result") for t in said.get("tasks") or [] if isinstance(t, dict)]
    keys = [p["key"] for p in projects_of(group)]
    found = read_verdict([r for r in results if r], keys)
    if found["result"] == "unclear" and not has_verdict(results):  # a reserved pass is not looked up again in the summary
        found = read_verdict([said.get("markdown") or ""], keys)
    check = {**((group.state or {}).get("acceptance") or {}), "verdict": found["result"], "issues": found["issues"], "at": int(time.time()), "held": []}
    fields: dict = {}
    if found["result"] == "pass" and (group.settings or {}).get("auto_release"):
        # The joint check is about how the repositories fit together; what one of them left undone of its own
        # goal is in its own acceptance. Such a group waits for the user, like one without automatic release.
        check["held"] = [p.get("name") or p["key"] for p in projects_of(group)
                         if (views.get(p["key"]) or {}).get("verdict") in ("partial", "unmet")]
        if check["held"]:
            fields["settings"] = {**(group.settings or {}), "auto_release": False}
    return _save(group, status="accepted" if found["result"] == "pass" else "rejected", state={"acceptance": check}, **fields)


async def _ask(target, group: AgentTeamGroupModel, key: str, what: str) -> AgentTeamGroupModel:
    """Ask Hermes to release a repository, or to take its release back out. Written down first: a second
    sweep sees it was asked and does not ask again."""
    team_id = (items_of(group).get(key) or {}).get("team_id")
    group = _save(group, item=(key, {what: {"at": int(time.time())}}))
    path = "/changes/deploy" if what == "release" else "/changes/rollback"
    try:
        await hermes_call(target, "POST", f"/{team_id}{path}", json_body={}, timeout=60)
    except TeamsError as exc:
        if not exc.uncertain:  # it said no; a lost answer is looked up in the live state instead
            group = _save(group, item=(key, {what: {"at": int(time.time()), "refused": exc.detail[:600]}}))
    return group


async def _rework(target, group: AgentTeamGroupModel, key: str, views: dict) -> AgentTeamGroupModel:
    """对负责人说 on the user's behalf: ask the repository's lead, and carry out what it proposes."""
    item = items_of(group).get(key) or {}
    rework, team_id = dict(item.get("rework") or {}), item.get("team_id")
    try:
        if rework.get("status") == "asked":
            # a new try to the same team; its release and rollback are of the round before
            group = _save(group, item=(key, {"rework": {**rework, "status": "thinking", "at": int(time.time())}, "release": None, "rollback": None}))
            await hermes_call(target, "POST", f"/{team_id}/adjust", json_body={"text": rework.get("text") or "", "actor": "跨项目协作"}, timeout=60)
            return group
        change = (((views.get(key) or {}).get("snap") or {}).get("team") or {}).get("change") or {}
        if change.get("status") == "ready":
            await hermes_call(target, "POST", f"/{team_id}/change/{change['id']}/apply", json_body={"actor": "跨项目协作"}, timeout=60)
            return _save(group, item=(key, {"rework": {**rework, "status": "done", "done_at": int(time.time())}}))
        if change.get("status") in ("failed", "answered") or int(time.time()) - int(rework.get("at") or 0) > REWORK_TIMEOUT:
            why = change.get("error") or (change.get("proposal") or {}).get("reply") or "负责人没有给出返工安排"
            return _save(group, item=(key, {"rework": {**rework, "status": "failed", "error": str(why)[:600]}}))
    except TeamsError as exc:
        if not exc.uncertain:
            return _save(group, item=(key, {"rework": {**rework, "status": "failed", "error": exc.detail[:600]}}))
    return group


async def advance(request, user, target, group: AgentTeamGroupModel) -> AgentTeamGroupModel:
    """Read every part, and do what follows from it. Safe to call at any time."""
    if group.status == "planning":
        if int(time.time()) - group.updated_at > PLANNING_STALE_SECONDS:
            return AgentTeamGroups.update(group, status="plan_failed", error="规划被中断（服务重启或超时），请重新生成计划") or group
        return group
    if (group.status not in WORKING or (group.state or {}).get("paused")
            or (group.status == "accepted" and not (group.settings or {}).get("auto_release"))):
        return group  # nothing happens before the user says so
    views = await load(group, target)
    fresh = {k: v["state"] for k, v in views.items() if k != ACCEPTANCE and not v.get("stale")}
    items = items_of(group)
    if any((items.get(k) or {}).get("seen") != s for k, s in fresh.items()):
        group = _save(group, state={"items": {**items, **{k: {**(items.get(k) or {}), "seen": s} for k, s in fresh.items()}}})
    for action, *args in next_actions(group, views):
        if action == "start":
            group = await _start(request, user, target, group, args[0], views)
        elif action == "accept":
            group = await _accept(target, group, views)
        elif action == "verdict":
            group = await _verdict(target, group, views)
        elif action in ("release", "rollback"):
            group = await _ask(target, group, args[0], action)
        elif action == "rework":
            group = await _rework(target, group, args[0], views)
        elif action == "status":
            group = _save(group, status=args[0])
        elif action == "finish":
            group = _save(group, status=args[0], finished_at=int(time.time()))
    return group


# --- planning -----------------------------------------------------------------------------------------------

async def plan_job(group: AgentTeamGroupModel, target, feedback: str = "", previous: Optional[dict] = None) -> None:
    settings, files = group.settings or {}, list(files_of(group))
    try:
        body = await hermes_call(target, "POST", "/groups/plan", timeout=PLAN_TIMEOUT_SECONDS + 30, json_body={
            "goal": group.goal, "projects": settings.get("projects") or [], "feedback": feedback, "previous": previous,
            "lead_model": settings.get("lead_model") or "", **({"files": files} if files else {})})
        plan = (body or {}).get("plan") if isinstance(body, dict) and body.get("ok") else None
        if isinstance(plan, dict):
            plan = with_files(plan, files)
            fields = {"status": "plan_ready", "plan": plan, "error": None, "title": (plan.get("title") or group.title)[:60]}
        else:
            fields = {"status": "plan_failed", "error": str((body or {}).get("error") or "负责人没有给出可用的计划")[:1000]}
    except TeamsError as exc:
        old = exc.remote_status in (404, 405)
        fields = {"status": "plan_failed", "error": "Hermes 上的协作台插件还没更新，做不了跨项目规划" if old else exc.detail[:1000]}
    except Exception as exc:  # noqa: BLE001
        log.exception("team groups: planning failed")
        fields = {"status": "plan_failed", "error": f"规划出错：{type(exc).__name__}"}
    updated = AgentTeamGroups.update(group, **fields)
    if updated is not None:
        await tell(group.status, updated, target)


def keep(coro) -> None:
    task = asyncio.create_task(coro)
    _background.add(task)
    task.add_done_callback(_background.discard)


def kick(request, user, target, group_id: str) -> None:
    """Move the group on right after a click instead of at the next sweep."""
    async def run():
        async with lock_of(group_id):
            group = AgentTeamGroups.get(group_id, user.id)
            if group is None:
                return
            try:
                await tell(group.status, await advance(request, user, target, group), target)
            except TeamsError as exc:
                log.info("team groups: %s did not move on (%s)", group_id, exc.detail)
            except Exception:  # noqa: BLE001 — the next sweep tries again
                log.exception("team groups: moving %s on failed", group_id)

    keep(run())


async def sweep(app) -> int:
    from open_webui.utils.team_repeat import _background_request

    moved = 0
    targets: dict[str, Any] = {}
    for group in AgentTeamGroups.working():
        if lock_of(group.id).locked():
            continue
        if group.user_id not in targets:
            user = Users.get_user_by_id(group.user_id)
            try:
                request = _background_request(app)
                targets[group.user_id] = (request, user, await hermes_target(request, user)) if user else None
            except TeamsError:
                targets[group.user_id] = None
        if not targets[group.user_id]:
            continue
        async with lock_of(group.id):
            current = AgentTeamGroups.get(group.id, group.user_id)
            if current is None:
                continue
            try:
                await tell(current.status, await advance(*targets[group.user_id], current), targets[group.user_id][2])
                moved += 1
            except TeamsError as exc:
                log.info("team groups: %s did not move on (%s)", group.id, exc.detail)
            except Exception:  # noqa: BLE001
                log.exception("team groups: moving %s on failed", group.id)
    return moved


async def periodic_team_groups(app) -> None:
    if not ENABLE_AGENT_TEAMS:
        return
    while True:
        await asyncio.sleep(SWEEP_SECONDS)
        try:
            await sweep(app)
        except Exception:  # noqa: BLE001
            log.exception("team groups: sweep failed")


# --- what the page shows -------------------------------------------------------------------------------------

STATUS_LABEL = {
    "planning": "负责人在统一规划", "plan_ready": "等你批准计划", "plan_failed": "计划没做成", "running": "各仓库开发中",
    "accepting": "联合验收中", "accepted": "验收通过，等你发布", "rejected": "验收没通过，等你决定", "releasing": "按顺序发布中",
    "release_failed": "发布停住了，等你决定", "rolling_back": "回滚中", "rolled_back": "已回滚", "done": "全部完成",
    "stopped": "已停止", "cancelled": "已取消",
}


def _seen_state(project: dict, item: dict) -> str:
    """Where a repository stood when it was last looked at."""
    return item.get("seen") or ("skipped" if project.get("skip") else "waiting")


def public_item(project: dict, item: dict, view: Optional[dict]) -> dict:
    view = view or {"state": _seen_state(project, item), "note": ""}
    team, live = view.get("team"), ((view.get("snap") or {}).get("team") or {})
    progress = (team.meta or {}).get("progress") if team is not None else None
    return {
        "key": project["key"], "name": project.get("name") or project["key"], "path": project.get("path") or "",
        "goal": project.get("goal") or "", "depends_on": project.get("depends_on") or [], "reason": project.get("reason") or "",
        "state": view["state"], "note": view.get("note") or "", "unchanged": bool(view.get("unchanged")),
        "team_id": item.get("team_id"), "attempt": int(item.get("attempt") or 1),
        "team": {"id": team.id, "title": team.title, "status": team.status, "phase": team.phase,
                 "executors": (team.plan or {}).get("executors") or []} if team is not None else None,
        "progress": progress, "quota_holds": [{**h, "team_id": team.id, "team_title": team.title, "project": project.get("name")} for h in _held(live)] if team is not None else [],
        "deploy": live.get("deploy") or None, "rollback": live.get("rollback") or None, "can_rollback": bool(live.get("can_rollback")),
        "deploy_profile": project.get("deploy_profile") or {},
    }


def _label(group: AgentTeamGroupModel) -> str:
    paused = bool((group.state or {}).get("paused")) and group.status in WORKING
    return ("已暂停 · " if paused else "") + STATUS_LABEL.get(group.status, group.status)


def brief_group(group: AgentTeamGroupModel) -> dict:
    """A row of the list: how it stands, without the plan and what each repository was asked to do."""
    items = items_of(group)
    return {
        "id": group.id, "title": group.title, "status": group.status, "paused": bool((group.state or {}).get("paused")),
        "label": _label(group), "error": group.error,
        "settings": {"auto_release": (group.settings or {}).get("auto_release")},
        "projects": [{"key": p["key"], "name": p.get("name") or p["key"], "state": _seen_state(p, items.get(p["key"]) or {}),
                      "quota_holds": []} for p in projects_of(group)],
        "updated_at": group.updated_at,
    }


def public_group(group: AgentTeamGroupModel, views: Optional[dict[str, dict]] = None) -> dict:
    state, settings, items = group.state or {}, group.settings or {}, items_of(group)
    check = state.get("acceptance") or {}
    seen = (views or {}).get(ACCEPTANCE) or {}
    team = seen.get("team")
    rows = [public_item(p, items.get(p["key"]) or {}, (views or {}).get(p["key"])) for p in projects_of(group)]
    paused = bool(state.get("paused"))
    return {
        "id": group.id, "title": group.title, "goal": group.goal, "status": group.status, "paused": paused,
        "label": _label(group), "can_continue": can_continue(group),
        "error": group.error, "plan": group.plan, "revision": group.revision,
        "settings": {**{k: settings.get(k) for k in ("projects", "auto_release", "workflow", "work_preset")}, "max_parallel": _room(settings)},
        "projects": rows, "order": release_order(projects_of(group)), "files": list(files_of(group)),
        "acceptance": {"attempt": check.get("attempt") or 0, "team_id": check.get("team_id"), "verdict": check.get("verdict"),
                       "issues": check.get("issues") or {}, "held": check.get("held") or [], "at": check.get("at"), "overridden": bool(check.get("overridden")), "runner": check.get("runner") or "",
                       "state": seen.get("state") or ("ready" if check.get("verdict") else None), "note": seen.get("note") or "",
                       "quota_holds": [{**h, "team_id": team.id, "team_title": team.title, "project": "联合验收"}
                                       for h in _held((seen.get("snap") or {}).get("team") or {})] if team is not None else []},
        "created_at": group.created_at, "updated_at": group.updated_at, "approved_at": group.approved_at, "finished_at": group.finished_at,
    }


def new_title(goal: str) -> str:
    return default_title(goal)
