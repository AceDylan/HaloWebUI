"""The workflow of a 协作台 team that changes a repository, on the existing Kanban + worktree + runner
infrastructure:
  - ``work``: ``/work`` 配置的执行器依次规划 → 可选规划审阅 → 开发 → 审阅修复 → 发布。
    默认/快速档交付流水线不再跑 Codex 审查（``skips_codex_review``），除非对应档位开启了
    ``codex_review``；自由协作在绑定 Git 项目且需要改代码时也会自动切入 ``work``。
    需求里没认出项目时不走这套模板，改在新目录里按自由协作做（``fresh_from``，见 ``FRESH_FROM``）。
  - ``auto``: 自由协作（负责人动态拆解，适合非代码任务或定制分工）。

Two earlier templates are retired (``RETIRED``): asked for, they are planned as the /work profile that took
their place; a team already planned by one keeps its plan, its name and its review before release.
"""

from __future__ import annotations

import re
from typing import Any, Optional

from . import runners
from .common import COMMAND_SEPARATORS, redact

WORKFLOWS = ("auto", "work")
WORKFLOW_LABELS = {"auto": "自由协作", "work": "工作流（/work）"}
RETIRED = {"dev_pipeline": "deep", "dev_lite": "fast"}  # → the /work profile
WORK_PRESETS = ("", "deep", "fast")
WORK_PRESET_LABELS = {
    "": "默认设置",
    "deep": "深度多模型",
    "fast": "快速精简",
}
# A /work goal that names no project is done in a fresh directory as a free-form plan (the lead
# divides the work; nothing is committed or released), marked ``fresh_from: "work"`` (plan.py); its
# temporary files are cleaned up once it is done (teams.clean_fresh_workspace).
FRESH_FROM = ("work",)


def normalize_work_preset(value: Any) -> str:
    raw = str(value or "").strip().lower()
    return raw if raw in ("deep", "fast") else ""


def effective_work_config(cfg: dict, preset: Any = "") -> dict:
    """Resolve the active /work profile (default / deep / fast) from the saved config. A deep / fast
    profile missing from *cfg* takes its switches from ``runners.DEFAULT_WORK_PRESETS`` and the top-level
    runners, as ``runners._normalize_work_config`` does (``runners.work_config()`` always fills both in,
    so this only guards hand-built configs)."""
    p = normalize_work_preset(preset)
    source, steps = cfg, None
    if p:
        presets = cfg.get("presets") if isinstance(cfg.get("presets"), dict) else {}
        if isinstance(presets.get(p), dict):
            source = presets[p]
        else:
            source, steps = runners.DEFAULT_WORK_PRESETS[p], cfg["steps"]
    if steps is None:
        steps = source.get("steps") if isinstance(source.get("steps"), dict) else cfg["steps"]
    out = {key: bool(source.get(key)) for key in ("plan_review", *(k for k, _ in runners.WORK_EXTRA_FLAGS))}
    out["steps"] = steps
    if "frontend" not in steps:
        out["steps"] = {**steps, "frontend": runners.DEFAULT_WORK_CONFIG["steps"]["frontend"]}
    return out


def skips_codex_review(workflow: Any, team: Optional[dict] = None) -> bool:
    """The default work workflow ends with review and fixes. The team/plan's ``codex_review``
    flag controls whether delivery also runs an independent review."""
    if isinstance(team, dict) and isinstance(team.get("codex_review"), bool):
        return not team["codex_review"]
    return normalize_workflow(workflow) == "work"

_BACKEND_ONLY_RE = re.compile(
    r"纯后端|仅后端|不改前端|没有前端|无前端|backend[- ]only|no[- ]ui",
    re.I,
)
_SKIP_DESIGN_RE = re.compile(
    r"纯后端|仅后端|不改前端|没有前端|无前端|跳过设计|不需要设计稿|不用设计稿|backend[- ]only|no[- ]ui",
    re.I,
)
# HaloWebUI appends these to the goal (utils/vault_notes.py goal_notes, routers/auto.py): the notes
# are context, not what the user asked for; the constraint is an explicit "change nothing".
NOTES_MARK = "\n\n笔记库里可能相关的笔记（"
READONLY_MARK = "用户约束：只读任务"
READ_ONLY_WORDS = ("只读", "只要结论", "只给结论", "只出结论", "只评估", "只分析")
_CONCLUSION_ONLY_RE = re.compile(r"只(?:给|要|出)结论")
_NO_EDIT_RE = re.compile(
    r"(?:不(?:要|用|需要|必)?|无需|无须|别)\s*(?:修改|改动|改)\s*"
    r"(?:任何|仓库|业务)?\s*(?:代码|文件)(?![\u4e00-\u9fff])"
)
# Single-character verbs also appear in nouns that only name what to look at: 写入性能, 调用链,
# 加载慢 are analysis subjects, not change requests.
_EDIT_REQUEST_RE = re.compile(
    r"改|修|加(?!载)|删|补|写(?!入|法)|更新|调(?!查|研|用|度|试)|优化|重构|实现|迁移|升级|"
    r"新增|新建|创建|重命名|替换|清理|整理|翻译"
)


def user_goal(goal: str) -> str:
    """The goal without the related notes HaloWebUI appended to it."""
    return str(goal or "").split(NOTES_MARK, 1)[0]


def read_only_goal(goal: str) -> bool:
    """Recognize an explicit read-only constraint in the goal or its first line."""
    if READONLY_MARK in goal:
        return True
    body = user_goal(goal).strip()
    if not body:
        return False
    for word in READ_ONLY_WORDS:
        if body.startswith(word):
            after = body[len(word):len(word) + 1]
            if not after or after in COMMAND_SEPARATORS:
                return True
    first_line = body.splitlines()[0]
    if _CONCLUSION_ONLY_RE.search(first_line):
        return True
    remaining, constraint_count = _NO_EDIT_RE.subn(" ", first_line)
    return bool(constraint_count and not _EDIT_REQUEST_RE.search(remaining))


def wants_repo_change(parsed: dict, goal: str) -> bool:
    """Whether the team is to change the repository: the lead's own judgement of the goal
    (``repo_change``), except that an explicit read-only goal (read_only_goal) never does. A lead that did not say
    is read from the kinds of work it planned."""
    if read_only_goal(goal):
        return False
    said = parsed.get("repo_change")
    if isinstance(said, bool):
        return said
    kinds = {runners.normalize_kind(m.get("kind")) for m in parsed.get("members") or [] if isinstance(m, dict)}
    return bool(kinds & {"code", "codex", "ui", "complex"})


_PLAN_ROLE_RE = re.compile(r"规划|方案|设计|调研|摸底|分析|架构|文档|plan|design|research", re.I)
_REVIEW_ROLE_RE = re.compile(r"审阅|审查|复核|验收|测试|质检|review|audit|qa|test", re.I)
_IMPL_ROLE_RE = re.compile(
    r"开发|编码|实现|写前端|写后端|写代码|重构|修改|修\s*bug|dev|code|implement|frontend|backend",
    re.I,
)
_UI_ROLE_RE = re.compile(r"前端|界面|页面|样式|交互|视觉|frontend|ui|ux|css|svelte", re.I)


_CODE_REVIEW_PHRASE_RE = re.compile(r"code[-_\s]*review(?:er)?|代码审[查阅]", re.I)


def _eligible_work_steps(
    member: dict,
    tasks: list[dict],
    *,
    has_plan_review: bool,
    need_frontend: bool,
) -> list[str]:
    """Which active /work steps carry the responsibility *member* has in the lead's plan.
    Returns an empty list when no active step matches (so promotion keeps the lead's plan)."""
    kind = runners.normalize_kind(member.get("kind"))
    name = str(member.get("name") or "")
    role_head = f"{name} {member.get('role') or ''}"
    role_head_for_impl = _CODE_REVIEW_PHRASE_RE.sub(" ", role_head)
    member_tasks = [t for t in tasks if isinstance(t, dict) and str(t.get("member") or "") == name]
    text = " ".join([
        role_head,
        str(member.get("focus") or ""),
        *(str(t.get("title") or "") for t in member_tasks),
        *(str(t.get("description") or "")[:200] for t in member_tasks),
    ])
    text_for_impl = _CODE_REVIEW_PHRASE_RE.sub(" ", text)
    head_plan = bool(_PLAN_ROLE_RE.search(role_head))
    head_review = bool(_REVIEW_ROLE_RE.search(role_head))
    head_impl = bool(_IMPL_ROLE_RE.search(role_head_for_impl))
    head_ui = bool(_UI_ROLE_RE.search(role_head))

    # Plan-review responsibility (e.g. "规划审阅" / "只审查实施规划"): only matches when plan_review/dual_plan is active.
    is_plan = bool(_PLAN_ROLE_RE.search(text))
    is_review = bool(_REVIEW_ROLE_RE.search(text))
    is_impl = bool(_IMPL_ROLE_RE.search(text_for_impl))
    is_ui = kind == "ui" or bool(_UI_ROLE_RE.search(text))
    if (head_plan and head_review and not head_impl and not head_ui) or (
        is_plan and is_review and not is_impl and not is_ui
    ):
        return ["plan_review"] if has_plan_review else []

    # Pure planning / research / writing role
    if kind in ("research", "writing") or (head_plan and not head_impl and not head_review and not head_ui):
        return ["plan", *(["plan_review"] if has_plan_review else [])]

    # Pure code-review / QA role (must NOT also carry implementation/frontend coding duties like "前端开发与测试")
    if head_review and not head_impl and not head_ui:
        return ["review"]

    # Implementation roles (frontend/UI vs general/backend coding) take priority over auxiliary "测试" mentions
    if head_ui or (kind == "ui" and not head_review):
        return ["frontend"] if need_frontend else ["dev"]
    if head_impl:
        return ["dev"]

    if is_plan and not is_impl and not is_review:
        return ["plan", *(["plan_review"] if has_plan_review else [])]
    if is_review and not is_impl and not is_ui:
        return ["review"]
    if is_ui:
        return ["frontend"] if need_frontend else ["dev"]
    return ["dev"]


def promotion_prefs(
    parsed: dict,
    prefs: dict[str, str],
    library: Optional[dict] = None,
    *,
    goal: str = "",
    feedback: str = "",
    preset: str = "fast",
) -> Optional[dict[str, str]]:
    """The runners the promoted ``/work`` template (``fast`` preset) should use for the lead's plan,
    or None when the template cannot preserve what the user asked for (a runner named for a role
    whose active /work step uses a different family, two runners of one family, an image member,
    or a preferred assistant): the lead's own plan is kept then."""
    if (library or {}).get("preferred"):
        return None
    eff = effective_work_config(runners.work_config(), preset)
    steps = eff["steps"]
    goal_and_fb = user_goal(goal) + "\n" + (feedback or "")
    backend_only = bool(_BACKEND_ONLY_RE.search(goal_and_fb))
    has_plan_review = bool(eff["dual_plan"] or eff["plan_review"])
    need_frontend = eff["split_dev"] and not backend_only
    tasks = parsed.get("tasks") if isinstance(parsed.get("tasks"), list) else []
    named: dict[str, str] = {}
    for member in parsed.get("members") or []:
        if not isinstance(member, dict):
            continue
        if runners.normalize_kind(member.get("kind")) == "image":
            return None
        executor = str(member.get("executor") or "").strip().lower()
        if not executor:
            continue
        family = runners.family_of(executor)
        if family not in ("claude", "agy", "codex") or named.get(family, executor) != executor:
            return None
        eligible = _eligible_work_steps(member, tasks, has_plan_review=has_plan_review, need_frontend=need_frontend)
        step_families = {
            runners.family_of(steps[s]["runner"])
            for s in eligible
            if isinstance(steps.get(s), dict) and steps[s].get("runner")
        }
        if family not in step_families:
            return None
        named[family] = executor
    return {**prefs, **named}


def promotion(parsed: dict, prefs: dict[str, str], library: Optional[dict] = None, *, goal: str = "",
              feedback: str = "") -> tuple[str, Optional[dict[str, str]], str]:
    """How a free-form goal that changes a repository goes through /work: ``(preset, its runners, why it
    is a big one)``. The lead judged the size: a big change takes the standard preset, where another
    company's model reviews the plan before anyone writes code; a small one the ``fast`` preset. A big
    one whose named runners do not fit the standard steps still gets ``fast``; runners None when
    neither fits (the lead's own plan is kept)."""
    if str(parsed.get("size") or "").strip().lower() == "big":
        chosen = promotion_prefs(parsed, prefs, library, goal=goal, feedback=feedback, preset="")
        if chosen is not None:
            why = " ".join(str(parsed.get("size_reason") or "").split()).strip("。.（）() ")[:40]
            return "", chosen, why or "牵涉的地方多"
    return "fast", promotion_prefs(parsed, prefs, library, goal=goal, feedback=feedback), ""


def normalize_workflow(value: Any) -> str:
    """The workflow a stored plan or team says, a retired one included."""
    raw = str(value or "").strip().lower()
    return raw if raw in WORKFLOWS or raw in RETIRED else "auto"


def current_workflow(value: Any, preset: Any = "") -> tuple[str, str]:
    """What a new plan is made with: ``(workflow, /work profile)``. A retired workflow is /work now, in
    the profile that took its place unless another was asked for."""
    wf, chosen = normalize_workflow(value), normalize_work_preset(preset)
    return ("work", chosen or RETIRED[wf]) if wf in RETIRED else (wf, chosen)


def normalize_runner_prefs(raw: Any) -> dict[str, str]:
    """Validate per-family runner overrides: ``{"claude": "cchclaude", "agy": "agy"}``.
    Empty value = auto family order; non-empty value = explicit runner (no auto-fallback)."""
    if not isinstance(raw, dict):
        return {}
    out: dict[str, str] = {}
    for fam in ("claude", "agy", "codex"):
        val = str(raw.get(fam) or "").strip().lower()
        if val and val in runners.BY_NAME and runners.BY_NAME[val].family == fam:
            out[fam] = val
    return out


def apply_runner_prefs(members: list[dict], runner_prefs: Optional[dict[str, str]]) -> None:
    """Apply task-level per-family overrides onto members that were not already explicitly named."""
    prefs = normalize_runner_prefs(runner_prefs)
    if not prefs:
        return
    for m in members:
        if m.get("kind") == "image":
            continue
        if m.get("executor_source") in ("user", "goal"):
            continue
        default_exec = m.get("executor") or runners.kind_default(m.get("kind") or runners.DEFAULT_KIND)
        fam = runners.family_of(default_exec)
        chosen = prefs.get(fam)
        if chosen:
            m["executor"] = chosen
            m["executor_source"] = "user"
            m.pop("fallback_chain", None)


def _title_from_goal(goal: str) -> str:
    first = " ".join(str(goal or "").split())
    prefix = "工作："
    if not first:
        return prefix + "协作开发"
    max_body = 24 - len(prefix)
    body = first[:max_body].rstrip("，。；：、,. ") + ("…" if len(first) > max_body else "")
    return redact(prefix + body, 40)


def _work_member_spec(name: str, role: str, kind: str, focus: str, step_cfg: dict, prefs: dict) -> dict:
    runner = step_cfg["runner"]
    chain = [runner, *step_cfg["fallback"]]
    chosen = prefs.get(runners.family_of(runner))
    entry = {"name": name, "role": role, "kind": kind, "focus": focus, "assistant": None,
             "executor": chosen or runner, "executor_source": "user" if chosen else "auto",
             "default_chain": chain}
    if not chosen:
        entry["fallback_chain"] = list(chain)
    return entry


def work_flow_label(step_cfg: dict, prefs: dict) -> str:
    """「offiagy（不行换 agy）」 for a step ``{runner, fallback}`` (the command's named runner wins)."""
    from . import work_strategy

    return work_strategy.flow_label({"model": "", "effort": "", "on_fail": "fallback", **step_cfg}, prefs)


def work_flow(
    cfg: Optional[dict],
    prefs: dict,
    *,
    preset: Any = "",
    skip_design: bool = False,
    backend_only: bool = False,
    read_only: bool = False,
) -> str:
    """The one-line /work flow of *preset*. ``cfg``: an old-shape config (flags + steps + presets);
    None = the saved strategy (seats, models, review policy — what /work really runs)."""
    from . import work_strategy

    strategy = work_strategy.load() if cfg is None else work_strategy.from_legacy(cfg)
    return work_strategy.build(strategy, normalize_work_preset(preset), prefs=normalize_runner_prefs(prefs),
                               skip_design=skip_design, backend_only=backend_only, read_only=read_only)["flow"]


def build_pipeline_plan(
    goal: str,
    *,
    project: Optional[dict] = None,
    feedback: str = "",
    runner_prefs: Optional[dict[str, str]] = None,
    inputs: Optional[list[str]] = None,
    promoted_from: str = "",
    lead_model: Optional[dict] = None,
    work_preset: str = "",
    big: str = "",
) -> dict:
    """The raw /work plan of *goal*, deterministic, ready for ``validate_plan``.
    ``big``: why the lead took the goal for a big change (``promotion``), said in the summary."""
    from . import work_strategy

    prefs = normalize_runner_prefs(runner_prefs)
    preset = normalize_work_preset(work_preset)
    fb_text = (feedback or "").strip()
    if len(fb_text) > 1200:
        fb_text = "…" + fb_text[-1199:]
    extra_feedback = f"\n\n用户补充意见：\n{fb_text}" if fb_text else ""
    input_note = (
        f"\n用户随目标附带了参考文件（在工作目录 {'.halo/inputs/' if project else 'inputs/'} 下）："
        + "、".join(inputs[:12])
        if inputs
        else ""
    )
    ctx_tail = extra_feedback + input_note
    read_only = read_only_goal(goal)
    goal = user_goal(goal)
    goal_and_fb = goal + "\n" + (feedback or "")
    backend_only = bool(_BACKEND_ONLY_RE.search(goal_and_fb))
    skip_design = backend_only or bool(_SKIP_DESIGN_RE.search(goal_and_fb))

    built = work_strategy.build(work_strategy.load(), preset, prefs=prefs, backend_only=backend_only,
                                skip_design=skip_design, ctx_tail=ctx_tail, read_only=read_only)
    preset_tag = f" · {WORK_PRESET_LABELS[preset]}" if preset else ""
    if promoted_from == "auto" and not read_only:
        summary = (f"检测到需改动仓库代码，{f'而且是大活（{big}），' if big else ''}"
                   f"已自动切入工作流（/work{preset_tag}）并开启完成后自动部署：{built['flow']}。")
    else:
        summary = f"工作流（/work{preset_tag}）：{built['flow']}。"

    plan: dict[str, Any] = {
        "title": _title_from_goal(goal),
        "summary": summary,
        "workflow": "work",
        "runner_prefs": prefs,
        "members": built["members"],
        "tasks": built["tasks"],
        "lead": {"name": "team-lead", "role": "负责人"},
        "lead_model": lead_model or {},
    }
    if promoted_from:
        plan["promoted_from"] = promoted_from
    if preset:
        plan["work_preset"] = preset
    if built["codex_review"] is not None:
        plan["codex_review"] = built["codex_review"]
    if built["strategy"] is not None:
        plan["strategy"] = built["strategy"]
    if project:
        plan["project"] = project
        plan["repo_change"] = not read_only
    return plan
