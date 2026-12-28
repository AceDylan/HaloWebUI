"""Multi-model development pipeline templates for HaloWebUI 协作台.

Implements the reference collaboration workflow on top of the existing Kanban + worktree + runner
infrastructure:
  - ``dev_pipeline``: Claude 主控摸底 → Claude & AGY 并行独立出方案 → Claude 逐条对比合成并
    通过 QUESTION: 协议暂停等你拍板 → （可选 UI 环节）Claude 出设计稿 → AGY 审交互和文案 →
    Claude 取舍改稿并定接口/派活单 → Codex 写成块后端交回执 → Claude 读改动写前端跑测试；
    完成后交付流水线自动执行 Codex 审查（最多 2 轮 + Claude 自动修复）→ 直接合并主分支推送
    → CI → 自动拉取更新部署 → 清理分支 → 核实线上。
  - ``dev_lite``: 兼容历史数据的旧轻量研发模式（已移除独立入口，自动切入改为走 ``work`` 快速档）。
  - ``work``: ``/work`` 配置的执行器依次规划 → 可选规划审阅 → 开发 → 审阅修复 → 发布。
    默认/快速档交付流水线不再跑 Codex 审查（``skips_codex_review``），除非对应档位开启了
    ``codex_review``；自由协作在绑定 Git 项目且需要改代码时也会自动切入 ``work`` 的 ``fast`` 档。
    需求里没认出项目时不走这套模板，改在新目录里按自由协作做（``fresh_from``，见 ``FRESH_FROM``）。
  - ``auto``: 现有自由协作（负责人动态拆解，适合非代码任务或定制分工）。
"""

from __future__ import annotations

import re
from typing import Any, Optional

from . import runners
from .common import COMMAND_SEPARATORS, redact

WORKFLOWS = ("auto", "dev_pipeline", "dev_lite", "work")
WORKFLOW_LABELS = {
    "auto": "自由协作",
    "dev_pipeline": "多模型研发（完整）",
    "dev_lite": "快速研发（精简）",
    "work": "工作流（/work）",
}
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
    raw = str(value or "").strip().lower()
    return raw if raw in WORKFLOWS else "auto"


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


def _title_from_goal(goal: str, workflow: str) -> str:
    first = " ".join(str(goal or "").split())
    prefix = {"dev_pipeline": "研发：", "work": "工作："}.get(workflow, "快研：")
    if not first:
        return prefix + "协作开发"
    max_body = 24 - len(prefix)
    body = first[:max_body].rstrip("，。；：、,. ") + ("…" if len(first) > max_body else "")
    return redact(prefix + body, 40)


def _member_spec(name: str, role: str, kind: str, focus: str, prefs: dict[str, str]) -> dict:
    default_exec = runners.kind_default(kind)
    fam = runners.family_of(default_exec)
    chosen = prefs.get(fam)
    entry: dict[str, Any] = {
        "name": name,
        "role": role,
        "kind": kind,
        "focus": focus,
        "assistant": None,
    }
    if chosen:
        entry["executor"] = chosen
        entry["executor_source"] = "user"
    return entry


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
    workflow: str,
    project: Optional[dict] = None,
    feedback: str = "",
    runner_prefs: Optional[dict[str, str]] = None,
    inputs: Optional[list[str]] = None,
    promoted_from: str = "",
    lead_model: Optional[dict] = None,
    work_preset: str = "",
    big: str = "",
) -> dict:
    """Build a deterministic raw plan dict matching the reference diagram, ready for ``validate_plan``.
    ``big``: why the lead took the goal for a big change (``promotion``), said in the summary."""
    wf = normalize_workflow(workflow)
    prefs = normalize_runner_prefs(runner_prefs)
    preset = normalize_work_preset(work_preset) if wf == "work" else ""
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
    read_only = wf == "work" and read_only_goal(goal)
    goal = user_goal(goal)
    goal_and_fb = goal + "\n" + (feedback or "")
    backend_only = bool(_BACKEND_ONLY_RE.search(goal_and_fb))
    skip_design = backend_only or bool(_SKIP_DESIGN_RE.search(goal_and_fb))
    work_codex_review: Optional[bool] = None
    strategy: Optional[dict] = None

    if wf == "work":
        from . import work_strategy

        built = work_strategy.build(work_strategy.load(), preset, prefs=prefs, backend_only=backend_only,
                                    skip_design=skip_design, ctx_tail=ctx_tail, read_only=read_only)
        members, tasks = built["members"], built["tasks"]
        work_codex_review = built["codex_review"]
        strategy = built["strategy"]
        preset_tag = f" · {WORK_PRESET_LABELS[preset]}" if preset else ""
        flow_text = built["flow"]
        if promoted_from == "auto" and not read_only:
            summary = (
                f"检测到需改动仓库代码，{f'而且是大活（{big}），' if big else ''}"
                f"已自动切入工作流（/work{preset_tag}）并开启完成后自动部署："
                f"{flow_text}。"
            )
        else:
            summary = f"工作流（/work{preset_tag}）：{flow_text}。"
    elif wf == "dev_lite":
        members = [
            _member_spec("claude-lead", "Claude 主控", "code",
                         "理解需求、查代码定接口与派活单；读 Codex 改动、写前端并跑完整测试（按默认配置）", prefs),
            _member_spec("codex-dev", "Codex 后端", "codex",
                         "按派活单写成块后端代码与单元测试，提交回执（按默认配置）", prefs),
        ]
        tasks = [
            {
                "key": "T1",
                "title": "主控摸底并定接口与派活单",
                "member": "claude-lead",
                "depends_on": [],
                "description": (
                    "作为 Claude 主控，先真实阅读项目代码、数据/配置与现状，整理实现方案、接口契约、"
                    "文件边界与验收标准，写入 `.halo/backend-spec.md`（写清 Codex 负责哪些后端文件、"
                    "接口输入输出、边界条件与必须通过的单元测试；以及前端/联调留给主控处理的部分）。"
                    "本阶段只读分析并写派活单，不改业务代码。" + ctx_tail
                ),
            },
            {
                "key": "T2",
                "title": "Codex 写成块后端并交回执",
                "member": "codex-dev",
                "depends_on": ["T1"],
                "description": (
                    "严格按照 `.halo/backend-spec.md` 的派活单实现后端代码与对应单元测试并运行验证。"
                    "完成后把改动文件清单、接口契约核对、测试命令与实际结果写入 `.halo/backend-receipt.md`，"
                    "只改派活单指定的后端文件，不要推远端或合并分支。"
                ),
            },
            {
                "key": "T3",
                "title": "主控读改动、写前端并跑全套测试",
                "member": "claude-lead",
                "depends_on": ["T2"],
                "description": (
                    "通读 `.halo/backend-receipt.md` 与当前分支的 git diff，逐项核对后端实现是否符合验收标准；"
                    "如有前端改动由你完成前端实现与联调；最后运行完整的后端/前端测试与构建检查，"
                    "把修改汇总和实测命令结果写入最终回答（不要 push、不要合并主分支、不要部署）。"
                ),
            },
        ]
        summary = (
            ("检测到需改动仓库代码，已自动晋升为快速研发并开启完成后自动部署：" if promoted_from == "auto" else "快速研发模式：")
            + "Claude 主控摸底定接口 → Codex 写后端交回执 → Claude 读改动、写前端并跑测试；完成后自动走 Codex 审查（最多 2 轮）→ 直合主分支推送、自动拉取部署、清理分支与核实线上。"
        )
    else:
        members = [
            _member_spec("claude-lead", "Claude 主控", "code",
                         "理解需求查代码/线上、对比合成方案等你拍板、出设计稿、定接口、写前端、读改动跑测试（按默认配置）", prefs),
            _member_spec("agy-advisor", "AGY 方案与交互顾问", "ui",
                         "独立出对比方案（与 Claude 并行），以及审查设计稿的交互与文案（按默认配置）", prefs),
            _member_spec("codex-dev", "Codex 后端", "codex",
                         "按派活单写成块后端代码与单元测试并提交回执（按默认配置）", prefs),
        ]
        tasks = [
            {
                "key": "T1",
                "title": "主控摸底（查代码 / 查数据 / 查线上）",
                "member": "claude-lead",
                "depends_on": [],
                "description": (
                    "作为 Claude 主控，先完整理解需求并做事实摸底：查阅相关代码文件、数据结构/配置、"
                    "现有测试及线上约束（只读核查，不改任何业务代码）。\n"
                    "把关键事实、涉及模块路径、约束与待决策问题清晰写入 `.halo/context.md`，供下一步"
                    "Claude 与 AGY 各自独立出方案使用。" + ctx_tail
                ),
            },
            {
                "key": "T2",
                "title": "Claude 独立出方案",
                "member": "claude-lead",
                "depends_on": ["T1"],
                "description": (
                    "阅读 `.halo/context.md`，**独立**产出一份完整技术与实现方案，写入 `.halo/proposal-claude.md`。\n"
                    "要求：不要读取或等待 AGY 的方案；写清架构取舍、涉及文件、前后端边界、风险与测试策略。"
                    "本步骤只写方案文档，不改业务代码。"
                ),
            },
            {
                "key": "T3",
                "title": "AGY 独立出方案",
                "member": "agy-advisor",
                "depends_on": ["T1"],
                "description": (
                    "阅读 `.halo/context.md`，**独立**产出一份完整技术与交互方案，写入 `.halo/proposal-agy.md`。\n"
                    "要求：不要读取或参考 `.halo/proposal-claude.md`；重点从全局架构、交互体验、边界条件、"
                    "可维护性和替代方案角度给出独立判断。本步骤只写方案文档，不改业务代码。"
                ),
            },
            {
                "key": "T4",
                "title": "逐条对比合成方案并请你拍板",
                "member": "claude-lead",
                "depends_on": ["T2", "T3"],
                "description": (
                    "同时阅读 `.halo/proposal-claude.md` 与 `.halo/proposal-agy.md`，逐条对比并合成为一份最终方案，"
                    "写入 `.halo/plan-final.md`。\n"
                    "必须在方案里**逐条标清**：① 采纳了谁的方案；② 没采纳的原因；③ 最终改动范围、前后端分工与验收标准。\n"
                    "**拍板闸门（必须遵守）**：写完 `.halo/plan-final.md` 后，先不要结束任务，请以 `QUESTION:` 开头"
                    "把最终方案要点和采纳对比发给用户，请用户「拍板确认进入开发」或「提出修改意见」。"
                    "如果用户提出修改意见，先修订 `.halo/plan-final.md` 并再次用 `QUESTION:` 确认；"
                    "收到用户明确拍板同意后，再输出最终确认结果完成本任务。"
                ),
            },
        ]
        if not skip_design:
            tasks += [
                {
                    "key": "T5",
                    "title": "出设计稿（交互与文案）",
                    "member": "claude-lead",
                    "depends_on": ["T4"],
                    "description": (
                        "基于已拍板的 `.halo/plan-final.md`，产出交互流程、界面布局、状态反馈与关键文案设计稿，"
                        "写入 `.halo/design.md`（若某项改动确实不涉及界面，请在文件里简要说明后供审稿确认）。"
                    ),
                },
                {
                    "key": "T6",
                    "title": "AGY 审交互和文案",
                    "member": "agy-advisor",
                    "depends_on": ["T5"],
                    "description": (
                        "对照 `.halo/plan-final.md` 审查 `.halo/design.md`：重点挑出交互断点、多余步骤、"
                        "边界状态遗漏、文案晦涩或与现有产品风格不一致之处，给出具体修改建议，写入 `.halo/design-review.md`。"
                    ),
                },
                {
                    "key": "T7",
                    "title": "取舍改稿并定接口与验收标准",
                    "member": "claude-lead",
                    "depends_on": ["T6"],
                    "description": (
                        "1) 阅读 `.halo/design-review.md`，对建议做取舍并定版 `.halo/design-final.md`（注明采纳与舍弃理由）；\n"
                        "2) 制定完整接口契约、数据模型、验收标准与文件边界，写出清晰可执行的后端派活单到 `.halo/backend-spec.md`，"
                        "明确告诉 Codex 负责实现哪些后端模块与单元测试，以及前端和总验证留给主控处理。"
                    ),
                },
                {
                    "key": "T8",
                    "title": "Codex 写成块后端并交回执",
                    "member": "codex-dev",
                    "depends_on": ["T7"],
                    "description": (
                        "严格按照 `.halo/backend-spec.md` 的派活单实现成块后端代码与单元测试并跑通验证。\n"
                        "完成后将改动文件、关键设计、测试命令及实测结果写入回执 `.halo/backend-receipt.md`。"
                        "只改派活单范围内的后端代码，不要 push、不要合并主分支。"
                    ),
                },
                {
                    "key": "T9",
                    "title": "主控读改动、写前端并跑全套测试",
                    "member": "claude-lead",
                    "depends_on": ["T8"],
                    "description": (
                        "1) 通读 `.halo/backend-receipt.md` 和分支 git diff，核查后端代码质量与接口契约；\n"
                        "2) 按 `.halo/design-final.md` 完成前端代码实现与前后端联调；\n"
                        "3) 自己运行全套相关单元测试、类型/构建检查，修掉发现的问题，把实测命令与结果写入最终回答。"
                        "不要 git push、不要合并主分支、不要部署（后续由交付流水线执行 Codex 审查并上线）。"
                    ),
                },
            ]
        else:
            tasks += [
                {
                    "key": "T5",
                    "title": "定接口与验收标准（派活单）",
                    "member": "claude-lead",
                    "depends_on": ["T4"],
                    "description": (
                        "按已拍板的 `.halo/plan-final.md`，制定接口契约、文件边界与验收标准，"
                        "写清晰可执行的后端派活单到 `.halo/backend-spec.md`。"
                    ),
                },
                {
                    "key": "T6",
                    "title": "Codex 写成块后端并交回执",
                    "member": "codex-dev",
                    "depends_on": ["T5"],
                    "description": (
                        "严格按照 `.halo/backend-spec.md` 的派活单实现后端代码与单元测试并跑通验证，"
                        "将改动清单与实测结果写入回执 `.halo/backend-receipt.md`。不要 push 或合并主分支。"
                    ),
                },
                {
                    "key": "T7",
                    "title": "主控读改动、联调并跑全套测试",
                    "member": "claude-lead",
                    "depends_on": ["T6"],
                    "description": (
                        "通读 `.halo/backend-receipt.md` 与 git diff，完成联调与补充修复，"
                        "自己跑通全套测试并输出实测证据。不要 push、不要合并主分支、不要部署。"
                    ),
                },
            ]
        summary = (
            "多模型研发流水线：Claude 主控摸底 → Claude & AGY 并行独立出方案 → 逐条对比合成并等你拍板 → "
            + ("出设计稿 & AGY 审交互文案 → 取舍定接口 → " if not skip_design else "定接口派活 → ")
            + "Codex 写成块后端交回执 → Claude 读改动、写前端并跑测试；完成后自动走 Codex 审查（最多 2 轮）→ 直合主分支推送、部署更新与线上核实。"
        )

    plan: dict[str, Any] = {
        "title": _title_from_goal(goal, wf),
        "summary": summary,
        "workflow": wf,
        "runner_prefs": prefs,
        "members": members,
        "tasks": tasks,
        "lead": {"name": "team-lead", "role": "负责人"},
        "lead_model": lead_model or {},
    }
    if promoted_from:
        plan["promoted_from"] = promoted_from
    if preset:
        plan["work_preset"] = preset
    if work_codex_review is not None:
        plan["codex_review"] = work_codex_review
    if strategy is not None:
        plan["strategy"] = strategy
    if project:
        plan["project"] = project
        plan["repo_change"] = not read_only
    return plan
