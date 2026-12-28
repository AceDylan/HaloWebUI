"""跨项目协作的统一规划: one goal over several repositories, divided by the lead into what each one does.

The lead gets the goal and a short description of every chosen repository and answers with one plan for all:
the agreements between them (接口约定), what each repository has to do, which one waits for which, and what the
joint acceptance checks. HaloWebUI keeps it, lets the user edit it, and then runs one ordinary project team per
repository (its own worktree, branch, review and release) in that order — nothing here starts anything.
"""

from __future__ import annotations

import json
from typing import Any, Optional

from . import deploy, plan as plan_mod, projects
from .common import EXECUTORS, redact

MAX_PROJECTS = 8
GOAL_MAX = 3000
CONTRACT_MAX = 4000

SYSTEM = """你是跨项目协作的总负责人。用户给你一个目标和几个 git 仓库，你把目标拆成每个仓库各自要做的事，每个仓库由一个独立的团队在自己的分支上完成。
只输出一个 JSON 对象，不要写别的：
{
  "title": "不超过 20 个字的名字",
  "summary": "一两句话说清整体怎么做",
  "contract": "跨项目约定：接口路径、字段名和类型、错误码、版本兼容、上线先后。各团队会照着它各做各的，所以要具体到能直接写代码；没有接口往来就写空字符串",
  "projects": [
    {"name": "仓库名（原样照抄）", "goal": "这个仓库要做什么", "depends_on": ["要等哪个仓库先做完"], "skip": false, "reason": "为什么要等它；或者为什么不用改"}
  ],
  "acceptance": ["联合验收要核对的一件事"]
}
规则：
- 给你的每个仓库都要在 projects 里出现一次，name 原样照抄。
- goal 要自成一体：改哪些模块、做到什么算完成、怎么验证。只写这个仓库的事，不要写别的仓库。
- depends_on 只写真的非等不可的先后（比如要对着对方已经写好的实现来接）。能靠 contract 先约定好的就不要依赖，让它们并行。不能有循环依赖。
- 不用改的仓库写 "skip": true 并说明原因，goal 可以为空。
- 不要安排合并、推送、部署：每个仓库做完并通过联合验收后，协作台按依赖顺序统一发布。
- acceptance 写 2 到 6 条，写清跨仓库要对上的地方（一边改了字段，另一边是不是也按新的来）。"""


def described(paths: Any) -> tuple[list[dict], list[str]]:
    """The chosen repositories with a key each (its folder name; a second one of that name gets a number)."""
    out: list[dict] = []
    errors: list[str] = []
    seen: set[str] = set()
    for path in paths if isinstance(paths, list) else []:
        info = projects.describe(str(path or ""))
        if info is None:
            errors.append(f"{redact(path, 120)} 不是可以协作的 git 仓库")
            continue
        if info["path"] in seen:
            continue
        seen.add(info["path"])
        key, n = info["name"], 2
        while any(p["key"].lower() == key.lower() for p in out):
            key, n = f"{info['name']}-{n}", n + 1
        out.append({**info, "key": key, "deploy_profile": deploy.public_profile(info["path"])})
    return out, errors


def _names(repos: list[dict]) -> dict[str, str]:
    names = {}
    for repo in repos:
        for name in (repo["key"], repo["name"], repo["path"]):
            names.setdefault(str(name).strip().lower(), repo["key"])
    return names


def validate(raw: Any, repos: list[dict], files: Any = None) -> tuple[Optional[dict], list[str]]:
    """The lead's (or the user's edited) plan, checked: every repository once, known dependencies, no cycle."""
    if not isinstance(raw, dict):
        return None, ["返回的不是 JSON 对象"]
    names, errors = _names(repos), []
    given: dict[str, dict] = {}
    for item in raw.get("projects") if isinstance(raw.get("projects"), list) else []:
        if not isinstance(item, dict):
            continue
        key = names.get(str(item.get("name") or item.get("key") or "").strip().lower())
        if key is None:
            errors.append(f"没有这个仓库：{redact(item.get('name'), 60)}")
        elif key in given:
            errors.append(f"{key} 写了两次")
        else:
            given[key] = item
    items = []
    for repo in repos:
        item = given.get(repo["key"])
        if item is None:
            errors.append(f"缺少 {repo['key']}")
            continue
        skip = item.get("skip") is True
        goal = redact(item.get("goal") or "", GOAL_MAX, one_line=False).strip()
        if not goal and not skip:
            errors.append(f"{repo['key']} 没写要做什么")
        depends = []
        for dep in item.get("depends_on") if isinstance(item.get("depends_on"), list) else []:
            name = names.get(str(dep or "").strip().lower())
            if name is None:
                errors.append(f"{repo['key']} 依赖了不存在的仓库：{redact(dep, 60)}")
            elif name != repo["key"] and name not in depends:
                depends.append(name)
        wanted = [str(f) for f in item.get("files") or []] if isinstance(item.get("files"), list) else []
        items.append({"key": repo["key"], **({"files": [f for f in files if f in wanted and not skip]} if files else {}), "name": repo["name"], "path": repo["path"], "branch": repo.get("branch") or "",
                      "goal": goal, "depends_on": depends, "skip": skip, "reason": redact(item.get("reason") or "", 300),
                      "dirty": bool(repo.get("dirty")), "deploy_profile": repo.get("deploy_profile") or {}})
    if items and all(i["skip"] for i in items):
        errors.append("所有仓库都跳过了，没有要做的事")
    cycle = plan_mod._find_cycle(items) if not errors else None
    if cycle:
        errors.append("依赖成环：" + " → ".join(cycle))
    if errors:
        return None, errors
    acceptance = [redact(a, 300) for a in (raw.get("acceptance") if isinstance(raw.get("acceptance"), list) else []) if str(a or "").strip()][:10]
    return {"title": redact(raw.get("title") or "", 40), "summary": redact(raw.get("summary") or "", 600, one_line=False),
            "contract": redact(raw.get("contract") or "", CONTRACT_MAX, one_line=False), "projects": items, "acceptance": acceptance}, []


def _messages(goal: str, repos: list[dict], feedback: str, previous: Optional[dict], files: Any = None) -> list[dict]:
    each = max(900, 9000 // max(1, len(repos)))
    shelf = "\n\n".join(f"### {r['key']}\n{projects.context_text(r['path'], each)}" for r in repos)
    text = f"目标：\n{goal.strip()[:6000]}\n\n要一起改的仓库：\n{shelf}\n"
    if files:
        text += ("\n用户随目标带了附件（开工时放进仓库工作目录的 inputs/ 下，成员可以直接读）：\n" + "\n".join(f"- {f}" for f in files)
                 + "\n在每个仓库里多写一项 \"files\"：它用得上的附件名，原样照抄；用不上就写 []。拿不准就给它。\n")
    if previous:
        kept = {k: previous.get(k) for k in ("title", "summary", "contract", "acceptance")}
        kept["projects"] = [{k: p.get(k) for k in ("key", "goal", "depends_on", "skip", "reason", *(("files",) if files else ()))} for p in previous.get("projects") or [] if isinstance(p, dict)]
        text += "\n上一版计划：\n" + json.dumps(kept, ensure_ascii=False)[:8000] + "\n"
    if feedback.strip():
        text += "\n用户对计划的修改意见（照着改，没提到的保持不变）：\n" + feedback.strip()[:2000] + "\n"
    return [{"role": "system", "content": SYSTEM}, {"role": "user", "content": text}]


def propose(goal: str, paths: Any, *, feedback: str = "", previous: Optional[dict] = None, lead_model: str = "",
            timeout: int = 120, files: Any = None) -> dict:
    """``{ok, plan}`` or ``{ok: False, error}``. Read-only: repositories are described, nothing is created."""
    repos, errors = described(paths)
    if errors:
        return {"ok": False, "error": "；".join(errors)}
    if not 2 <= len(repos) <= MAX_PROJECTS:
        return {"ok": False, "error": f"请选 2 到 {MAX_PROJECTS} 个仓库"}
    files = [redact(f, 120) for f in files if str(f or "").strip()][:20] if isinstance(files, list) else []
    messages = _messages(goal, repos, feedback, previous if isinstance(previous, dict) else None, files)
    problems: list[str] = []
    for _attempt in range(2):
        text, reason, used = plan_mod.call_model(messages, timeout=timeout, max_tokens=6000, preferred=lead_model or None)
        if text is None:
            return {"ok": False, "error": reason, "lead_model": used}
        parsed = plan_mod.extract_json(text)
        plan, problems = validate(parsed, repos, files) if parsed is not None else (None, ["负责人返回的不是 JSON"])
        if plan is not None:
            return {"ok": True, "plan": {**plan, "lead_model": used}}
        messages = [*messages, {"role": "assistant", "content": text[:6000]},
                    {"role": "user", "content": "这个计划不能用：" + "；".join(problems) + "。请改正后只输出 JSON。"}]
    return {"ok": False, "error": "负责人给出的跨项目计划两次都没通过检查：" + "；".join(problems)}


def check(raw: Any) -> dict:
    """A plan the user edited: the same rules, with the repositories as they are now."""
    paths = [p.get("path") for p in (raw or {}).get("projects") or [] if isinstance(p, dict)] if isinstance(raw, dict) else []
    repos, errors = described(paths)
    plan, more = validate(raw, repos) if not errors else (None, [])
    return {"ok": True, "plan": plan} if plan is not None else {"ok": False, "error": "；".join([*errors, *more])}


# --- joint acceptance ----------------------------------------------------------------------------------------

VERDICT_HELP = ("最后单独写一行结论，一字不差：「联合验收：通过」或「联合验收：不通过」。不通过时，在结论前给每个要改的仓库各写一行："
                "「需要修改：<仓库名>：<哪里不对、应该怎样>」。")


def acceptance_plan(data: dict) -> dict:
    """The plan of the joint acceptance: one reviewer that reads every repository's finished branch side by
    side. HaloWebUI starts it like any other plan, so quota, switching runners and the result work the same."""
    rows = [p for p in data.get("projects") or [] if isinstance(p, dict) and p.get("workspace")]
    if not rows:
        return {"ok": False, "error": "没有可以验收的仓库"}
    # What to do, how to answer and where the branches are come first; what is only background comes last.
    parts = ["怎么做：下面每个仓库都要看，逐条核对，重点看仓库之间对得上对不上（接口路径、字段名和类型、错误码、兼容旧版本、上线先后）。可以在各仓库的工作区里跑它们自己的"
             "测试和检查，但不要改任何文件，不要提交、合并、推送或部署。每条写依据（文件和行号，或命令和输出）。\n" + VERDICT_HELP]
    lines = []
    for row in rows:
        base = str(row.get("base_sha") or "")[:40]
        lines.append(f"- {redact(row.get('key'), 60)}：工作区 {row['workspace']}（分支 {redact(row.get('branch') or '', 120)}）"
                     + (f"，看改动：git -C {row['workspace']} diff {base}" if base else ""))
    parts.append(f"各仓库已经做完、还没合并的成果（{len(rows)} 个）：\n" + "\n".join(lines))
    checks = [redact(a, 300) for a in data.get("acceptance") or [] if str(a or "").strip()][:10]
    if checks:
        parts.append("要核对：\n" + "\n".join(f"{i}. {c}" for i, c in enumerate(checks, 1)))
    if str(data.get("contract") or "").strip():
        parts.append("跨项目约定：\n" + str(data["contract"]).strip()[:CONTRACT_MAX])
    parts.append(f"总目标：\n{str(data.get('goal') or '').strip()[:GOAL_MAX]}")
    said = [f"- {redact(row.get('key'), 60)}：{redact(row.get('summary'), 700)}" for row in rows if row.get("summary")]
    if said:
        parts.append("各仓库自己说做了什么（只是线索，以实际改动为准）：\n" + "\n".join(said))
    acceptor = {"name": "acceptor", "role": "联合验收", "kind": "codex", "focus": "跨仓库核对接口和兼容性"}
    runner = str(data.get("runner") or "").strip().lower()
    if runner:
        if runner not in EXECUTORS:
            return {"ok": False, "error": f"不认识的执行者：{redact(runner, 40)}"}
        acceptor.update(executor=runner, executor_source="user")
    raw = {"title": f"联合验收：{redact(data.get('title') or '跨项目协作', 24)}", "summary": f"核对 {len(rows)} 个仓库的改动能不能一起用",
           "lead": {"focus": "只看，不改"},
           "members": [acceptor],
           "tasks": [{"key": "T1", "title": "跨仓库联合验收", "member": "acceptor", "depends_on": [], "description": "\n\n".join(parts)}]}
    plan, errors = plan_mod.validate_plan(raw)
    return {"ok": True, "plan": plan} if plan is not None else {"ok": False, "error": "；".join(errors)}
