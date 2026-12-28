"""逐项验收: the lead's acceptance as one line per requirement, graded, and what follows from it.

The lead (``lead.check_acceptance``) answers with ``items``: every requirement of the goal with
``pass | fail | unverified`` and its evidence (a test command and its result, a screenshot, a review).
This module checks that answer, grades what did not pass, and decides:

* ``missing`` (fail: asked for and not done, or done wrong) → goes back to the team by itself
  (``refill``: a fix task and a re-review, at most ``MAX_REFILLS`` times), then holds the release;
* ``unverified`` (a key requirement nobody verified) → goes back once with the rest of a refill, or
  alone when none was made yet; still unverified, the automatic release is held for the user;
* ``after_release`` (only a live system can show it) → ships, then ``online_check`` looks at it;
* ``minor`` (unverified, not key) → listed, holds nothing.

The grade is worked out here from what the lead observed; the lead does not decide what ships. The old
fields stay what readers of them expect: ``verdict`` (met | partial | unmet, from the grades) and
``gaps`` (what 「让团队补上」 makes good: one press puts them on the board, ``fill``).
"""

from __future__ import annotations

import os
import shutil
from pathlib import Path
from typing import Any, Callable, Optional

from .common import TEAM_EVENT_TASK, append_event, board_conn, logger, now, read_team, redact, set_board_archived, update_team

RESULTS = ("pass", "fail", "unverified")
RESULT_WORD = {"pass": "通过", "fail": "失败", "unverified": "未验证"}
RESULT_MARK = {"pass": "✅", "fail": "❌", "unverified": "⚪"}
EVIDENCE_KINDS = ("test", "screenshot", "review", "code", "result")
BLOCKING = ("missing", "unverified")
MAX_ITEMS = 20
MAX_EVIDENCE = 3
MAX_REFILLS = 2
# In the team's directory and kept when a release cleans up the worktree (projects.clean_shipped keeps .halo/)
EVIDENCE_DIR = ".halo/evidence"
EVIDENCE_RULE = ("验收会逐条核对用户的要求，只认证据：在 result 里写明你实际验证过哪些要求、跑了什么命令、结果如何；"
                 f"界面类的要求截图存到 `{EVIDENCE_DIR}/`（不进 git）并写出路径；没验证的如实写「未验证」和原因。\n\n")


# --- the lead's answer -----------------------------------------------------------------------------

def _evidence(team: dict, raw: Any) -> list[dict]:
    """What an item is backed by. A file is only evidence when it is there: a path that does not
    resolve inside the workspace is dropped, and a screenshot without its file altogether."""
    from .conclusion import file_kind, resolve_file

    out = []
    for entry in raw if isinstance(raw, list) else [raw]:
        if isinstance(entry, str):
            entry = {"text": entry}
        if not isinstance(entry, dict):
            continue
        kind = str(entry.get("kind") or "").strip().lower()
        path = str(entry.get("path") or "").strip().strip("`").removeprefix("./")
        workspace = str(team.get("workspace") or "").rstrip("/")
        if workspace and path.startswith(workspace + "/"):
            path = path[len(workspace) + 1:]
        found = resolve_file(team, path) if path and not path.startswith("/") else None
        if kind == "screenshot" and (found is None or file_kind(found.name) != "image"):
            continue
        item = {"kind": kind if kind in EVIDENCE_KINDS else "result"}
        if text := redact(entry.get("text") or "", 240):
            item["text"] = text
        if found is not None:
            item["path"] = redact(path, 300)
        if len(item) > 1:
            out.append(item)
    return out[:MAX_EVIDENCE]


def _grade(item: dict) -> str:
    if item["result"] == "pass":
        return ""
    if item["result"] == "fail":
        return "missing"
    if item.get("after_release"):
        return "after_release"
    return "unverified" if item.get("key") else "minor"


def parse(team: dict, raw: Any) -> tuple[list[dict], list[str]]:
    """(items, what is wrong with the answer). A 「pass」 without evidence is not one: it comes back as
    unverified, and named as a problem so the lead gets one chance to point at the evidence."""
    ships = bool((team.get("project") or {}).get("branch"))
    items, unproven = [], []
    rows = raw.get("items") if isinstance(raw, dict) else None
    for entry in (rows if isinstance(rows, list) else [])[:MAX_ITEMS]:
        if not isinstance(entry, dict):
            continue
        title = redact(entry.get("title") or "", 80)
        result = str(entry.get("result") or "").strip().lower()
        if not title:
            continue
        item: dict[str, Any] = {"title": title, "result": result if result in RESULTS else "unverified",
                                "evidence": _evidence(team, entry.get("evidence"))}
        detail = redact(entry.get("detail") or "", 300, one_line=False)
        if entry.get("key") is True:
            item["key"] = True
        if item["result"] == "pass" and not item["evidence"]:
            item["result"] = "unverified"
            detail = detail or "写了通过，但没有给出测试、截图或审阅证据"
            unproven.append(title)
        if ships and item["result"] == "unverified" and entry.get("after_release") is True:
            item["after_release"] = True
        if item["result"] != "pass":
            if detail:
                item["detail"] = detail
            if (side := str(entry.get("side") or "").strip().lower()) in ("frontend", "backend"):
                item["side"] = side
            item["grade"] = _grade(item)
        items.append(item)
    if not items:
        return [], ["items 是空的：把目标拆成一条条要求，每条写结果和证据"]
    problems = [f"这些要求写了 pass 却没有可用的证据（截图的 path 必须真实存在）：{'、'.join(unproven)}。"
                "补上证据；找不到证据就写 unverified"] if unproven else []
    return items, problems


def counts(items: list[dict]) -> dict:
    return {result: sum(1 for i in items if i["result"] == result) for result in RESULTS}


def summarize(items: list[dict]) -> dict:
    """The entry's fields that follow from the items: ``verdict``, ``gaps``, ``counts``."""
    blocking = [i for i in items if i.get("grade") in BLOCKING]
    done = any(i["result"] == "pass" for i in items)
    failed = any(i.get("grade") == "missing" for i in items)
    return {"items": items, "counts": counts(items),
            "verdict": "met" if not blocking else "partial" if done or not failed else "unmet",
            "gaps": [{"title": i["title"], "detail": i.get("detail") or "", "grade": i["grade"]}
                     for i in items if i.get("grade") in (*BLOCKING, "minor")]}


def to_fill(acceptance: dict) -> list[dict]:
    """The gaps 「让团队补上」 works on: what keeps the result from being done; the small unverified ones
    only when there is nothing else. (model.ts gapsToFill names the same ones beside the button.)"""
    gaps = [g for g in acceptance.get("gaps") or [] if isinstance(g, dict)]
    return [g for g in gaps if g.get("grade") != "minor"] or gaps


def keep_screenshots(team: dict, items: list[dict]) -> None:
    """Screenshots outside ``.halo/`` go with the worktree when the release cleans it up: a copy in
    ``.halo/evidence/`` is what the report links to."""
    from .conclusion import file_kind, resolve_file

    for item in items:
        for evidence in item["evidence"]:
            path = evidence.get("path") or ""
            if not path or path.startswith(".halo/") or file_kind(path) != "image":
                continue
            source = resolve_file(team, path)
            if source is None:
                continue
            rel = f"{EVIDENCE_DIR}/{path.replace('/', '--')}"
            target = Path(team["workspace"]) / rel
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
            except OSError:
                logger.info("halowebui-teams: could not keep the screenshot %s", path, exc_info=True)
                continue
            evidence["path"] = rel


def previous_items(team: dict) -> str:
    """The items the last refill was made for: the next check judges the same list again."""
    log = team.get("gap_refills") or []
    rows = (log[-1] or {}).get("items") if log else None
    if not rows:
        return ""
    return ("上一次逐项验收的结果（之后团队补做过，见后面的任务）。沿用这些条目和标题，按现在的事实重新判断每一条：\n"
            + "\n".join(f"- [{RESULT_WORD.get(r.get('result'), '')}] {r.get('title')}" for r in rows))


# --- holding the automatic release -----------------------------------------------------------------

def _titles(rows: list[dict], limit: int = 5) -> str:
    named = "、".join(str(r.get("title") or "") for r in rows[:limit])
    return named + (f" 等 {len(rows)} 项" if len(rows) > limit else "")


def release_hold(team: dict) -> str:
    """Why the acceptance holds the automatic release ('' when it does not)."""
    acceptance = (team.get("conclusion") or {}).get("acceptance") or {}
    tail = "已暂停自动推送部署，等你决定：可以让团队补上，或在「变更」里手动一键推送部署"
    if not acceptance:
        return "负责人没有做逐项验收（结论由任务记录整理，或没写成），" + tail
    if acceptance.get("status") == "failed":
        return f"负责人的逐项验收没做成（{acceptance.get('error') or '原因未知'}），{tail}"
    if acceptance.get("status") != "ready":
        return ""
    items = acceptance.get("items")
    if not isinstance(items, list):  # judged before there were items
        return ("负责人验收未通过（目标未达成），已跳过自动推送部署；检查后可在「变更」里手动一键推送部署"
                if acceptance.get("verdict") == "unmet" else "")
    missing = [i for i in items if i.get("grade") == "missing"]
    unverified = [i for i in items if i.get("grade") == "unverified"]
    if not missing and not unverified:
        return ""
    tried = len(team.get("gap_refills") or [])
    parts = [f"{len(missing)} 项要求没有做到（{_titles(missing)}）" if missing else "",
             f"{len(unverified)} 项关键要求没有验证（{_titles(unverified)}）" if unverified else ""]
    return ("验收未通过：" + "，".join(p for p in parts if p) + (f"；已补做 {tried} 次" if tried else "") + "。" + tail)


# --- 自动补做 ----------------------------------------------------------------------------------------

def _to_refill(team: dict, items: list[dict]) -> list[dict]:
    made = len(team.get("gap_refills") or [])
    todo = [i for i in items if i.get("grade") in BLOCKING]
    if not todo or made >= MAX_REFILLS:
        return []
    # nobody could verify it the last time either: that is the user's call, not another round
    return todo if made == 0 or any(i["grade"] == "missing" for i in todo) else []


def _refusal(slug: str, team: dict, *, asked: bool = False) -> str:
    """Why this team does not go back to work by itself ('' when it may; *asked*: the user pressed
    「让团队补上」, which a rewritten conclusion does not stand in the way of)."""
    from . import deploy

    project = team.get("project") or {}
    entry = team.get("conclusion") or {}
    release = project.get("deploy") or {}
    if not project.get("branch") or project.get("discarded_at") or not os.path.isdir(team.get("workspace") or ""):
        return "not on a project branch"
    if team.get("state") != "completed" or team.get("repo_change") is False:
        return "not a finished team that changes code"
    if not asked and (entry.get("by") or "auto") != "auto":
        return "the user had the conclusion rewritten"
    if release.get("status") in ("running", "interrupted") or (
            release.get("status") == "succeeded" and int(release.get("round") or 0) == int(team.get("round") or 0)):
        return "being released, or out already"
    return deploy.final_review_block(slug, team)  # its review never passed: the user decides about that first


def _members(team: dict) -> tuple[Optional[dict], Optional[dict], Optional[dict]]:
    """(who fixes, who fixes the frontend when that is someone else, who reviews)."""
    from . import release_repair

    members = {m.get("name"): m for m in team.get("members") or [] if isinstance(m, dict)}
    entries = sorted((e for e in (team.get("tasks") or {}).values() if isinstance(e, dict)),
                     key=lambda e: e.get("seq") or 0, reverse=True)

    def last(*steps: str) -> Optional[dict]:
        return next((members[e["member"]] for e in entries if e.get("step") in steps and e.get("member") in members), None)

    fixer = release_repair._fixer(team)
    front = last("fix_frontend", "frontend")
    strategy = team.get("strategy") if isinstance(team.get("strategy"), dict) else {}
    reviewer = last("review") if strategy.get("final_review") else None
    return fixer, (front if front and fixer and front["name"] != fixer["name"] else None), reviewer


def _fix_text(rows: list[dict], number: int, asked: bool) -> str:
    from .work_strategy import FIX_TAIL, STATIC_GATE

    why = "用户看过后要求补上" if asked else f"第 {number}/{MAX_REFILLS} 次自动补做"
    lines = [f"负责人逐项验收时发现下面这些用户点名的要求没有做到，或没有验证（{why}）。"
             "只处理这些条目，已经通过的不要重做：", ""]
    for index, row in enumerate(rows, 1):
        lines.append(f"{index}. 【{'没做到' if row['grade'] == 'missing' else '没验证'}】{row['title']}"
                     + (f"：{row['detail']}" if row.get("detail") else ""))
    lines += ["", "要求：",
              "- 「没做到」的补齐实现并跑受影响的定向测试；「没验证」的先实际验证，发现问题就修。",
              f"- 每条都写明证据：测试命令与实际结果；界面类的截图存到 `{EVIDENCE_DIR}/` 并写出路径。",
              "- 确实没有条件验证的（例如需要真实账号、真机或线上环境）写明原因，不要写成通过。",
              f"- {STATIC_GATE}", f"- 遵守仓库 AGENTS.md（禁止在本机构建）。{FIX_TAIL}"]
    return "\n".join(lines)


def _review_text(rows: list[dict], fix_keys: list[str], tail: str) -> str:
    from .work_strategy import REVIEW_VERDICT_RULE

    listed = "\n".join(f"- {r['title']}" for r in rows)
    return (f"复审自动补做的内容（{'、'.join(fix_keys)}）：读它们的结果和当前分支相对主分支的 git diff，逐条核对下面的要求是否真的做到、"
            f"证据是否属实，补做有没有引入新问题：\n{listed}\n\n"
            "把必须修的问题写进 `.halo/review.md` 末尾的「补做复审」小节，每条标注归属「【后端】」或「【前端】」。"
            "**本步只审阅、不改代码。**没有条件验证、且已写明原因的条目不算必修问题。"
            + REVIEW_VERDICT_RULE + tail)


def refill(slug: str, items: list[dict]) -> list[str]:
    """Put what is missing back on the board and reopen the team; the keys of the new tasks ([] when it
    stays as it is). Called while the acceptance still says 「checking」, so nobody — the notices, the
    release, a 跨项目协作 waiting for this repository — sees the team as finished in between."""
    return _place(slug, lambda team: _to_refill(team, items), items)


def fill(slug: str) -> list[str]:
    """「让团队补上」: the acceptance's gaps as tasks at once, whatever was tried before (the user asks).
    [] when this team is not made for it — no branch, a review that never passed, already released:
    then the lead plans it (lead.fill_gaps)."""
    entry = ((read_team(slug) or {}).get("conclusion") or {}).get("acceptance") or {}
    items = entry.get("items") or []
    named = {g.get("title") for g in to_fill(entry)}
    return _place(slug, lambda _team: [i for i in items if i.get("title") in named and i.get("result") != "pass"],
                  items, asked=True)


def _place(slug: str, pick: Callable[[dict], list[dict]], items: list[dict], *, asked: bool = False) -> list[str]:
    from . import projects, review_loop, teams
    from .vault_archive import workspace_lock
    from .work_strategy import FIX_TAIL, RUNNER_TAGS

    with teams._lock:
        team = read_team(slug) or {}
        todo = pick(team)
        if not todo:
            return []
        if why := _refusal(slug, team, asked=asked):
            logger.info("halowebui-teams: gaps of %s are not refilled: %s", slug, why)
            return []
        teams.refuse_during_release_fix(slug)
        fixer, front, reviewer = _members(team)
        strategy = team.get("strategy") if isinstance(team.get("strategy"), dict) else {}
        if fixer is None or (strategy.get("final_review") and reviewer is None):
            return []
        number = len(team.get("gap_refills") or []) + 1
        entries = sorted((e for e in (team.get("tasks") or {}).values() if isinstance(e, dict)),
                         key=lambda e: e.get("seq") or 0)
        next_key = review_loop._next_key([(None, e) for e in entries])
        seq = max([int(e.get("seq") or 0) for e in entries] or [0])
        last = [entries[-1]["key"]] if entries else []

        def tag(member: dict) -> str:
            executor = member.get("executor") or member.get("runner") or ""
            return RUNNER_TAGS.get(executor, executor)

        planned: list[tuple[dict, dict]] = []
        sides = [("fix", fixer, [i for i in todo if not (front and i.get("side") == "frontend")]),
                 ("fix_frontend", front, [i for i in todo if front and i.get("side") == "frontend"])]
        for step, member, rows in sides:
            if rows:
                planned.append(({"key": f"T{next_key + len(planned)}", "title": f"{tag(member)} 补上验收缺口（第 {number} 次）",
                                 "description": _fix_text(rows, number, asked), "step": step,
                                 "depends_on": [planned[-1][0]["key"]] if planned else last}, member))
        fix_keys = [task["key"] for task, _ in planned]
        if reviewer:
            tail = str((strategy.get("review") or {}).get("ship_tail") or FIX_TAIL)
            planned.append(({"key": f"T{next_key + len(planned)}", "title": f"{tag(reviewer)} 复审补做的内容（第 {number} 次）",
                             "description": _review_text(todo, fix_keys, tail), "step": "review",
                             "depends_on": fix_keys}, reviewer))
        stamp = now()
        with workspace_lock(slug):  # an empty worktree may be cleaned up while the user was deciding
            if asked:
                try:
                    projects.prepare_followup_locked(slug, read_team(slug) or team)
                except projects.ProjectError as exc:
                    raise teams.TeamError(exc.status, "没能恢复团队工作区：" + exc.message) from None
            update_team(slug, lambda rec: teams.reopen(rec, stamp))
        set_board_archived(slug, False)
        team = read_team(slug) or team
        keys = dict(team.get("keys") or {})
        added: dict[str, dict] = {}
        with board_conn(slug) as conn:
            for task, member in planned:
                seq += 1
                task_id, entry = teams.add_board_task(conn, slug, team, task, member, seq=seq, keys=keys)
                added[task_id] = {**entry, "gap_refill": number}  # (review_loop: not a round to settle)
            new_keys = [task["key"] for task, _ in planned]

            def mutate(rec: dict) -> None:
                rec["tasks"] = {**(rec.get("tasks") or {}), **added}
                rec["keys"] = keys
                rec["gap_refills"] = [*(rec.get("gap_refills") or []), {
                    "at": stamp, "tasks": new_keys, "titles": [i["title"] for i in todo],
                    "items": [{"title": i["title"], "result": i["result"]} for i in items],
                    **({"by": "user"} if asked else {})}]
                if reviewer and isinstance(rec.get("strategy"), dict):
                    rec["strategy"] = {**rec["strategy"], "final_review": new_keys[-1]}

            update_team(slug, mutate)
            append_event(conn, TEAM_EVENT_TASK, "halo_team", {
                "action": "gap_refill", "added": new_keys, "attempt": number, "max": MAX_REFILLS,
                **({"by": "user"} if asked else {}),
                "titles": [redact(i["title"], 40) for i in todo][:5]})
    teams.nudge_dispatch(slug)
    logger.info("halowebui-teams: %s left %d requirement(s) open, added %s", slug, len(todo), ", ".join(new_keys))
    return new_keys


# --- in words (Telegram / QQ) ----------------------------------------------------------------------

def headline(acceptance: dict) -> str:
    """「5 项要求：3 通过 · 1 失败 · 1 未验证」 ('' for a check without items)."""
    items = acceptance.get("items")
    if not isinstance(items, list) or not items:
        return ""
    n = acceptance.get("counts") or counts(items)
    parts = [f"{n[r]} {RESULT_WORD[r]}" for r in RESULTS if n.get(r)]
    return f"{len(items)} 项要求：" + " · ".join(parts)


def item_line(item: dict) -> str:
    """One requirement in a message: its mark, the evidence of a pass, or what is missing."""
    proof = next((e.get("text") or e.get("path") or "" for e in item.get("evidence") or []), "")
    detail = proof if item.get("result") == "pass" else (item.get("detail") or "")
    if item.get("grade") == "after_release" and not item.get("online"):
        detail = "上线后自动核验" + (f"：{detail}" if detail else "")
    return f"{RESULT_MARK.get(item.get('result'), '⚪')} {item.get('title')}" + (f"：{detail}" if detail else "")
