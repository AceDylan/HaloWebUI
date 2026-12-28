"""The team lead's plan: one model call proposes members (each a HaloWebUI assistant template and
a task kind) and dependent tasks; a deterministic validator decides whether the plan can run
(names, references, cycles) and works out which runner each member starts on (task kind →
default runner → first available one along the fallback order, see ``runners.py``). The user
approves — and may change any member's runner — in HaloWebUI before anything starts.

The lead runs on Hermes' own default model (``model.default`` in config.yaml, read on every
call, so changing Hermes' model needs no change here), falling back along Hermes' configured
``fallback_providers``. ``auxiliary.halo_team_lead`` (provider + model) overrides that.
"""

from __future__ import annotations

import json
import re
import time
from typing import Any, Callable, Optional

from . import assistants, library as library_mod, quota, runners
from .common import EXECUTORS, GOAL_MAX, HOST_PARALLEL, LEAD_NAME, logger, redact

LEAD_TASK = "halo_team_lead"  # auxiliary.halo_team_lead in config.yaml overrides the lead's model
MAX_MEMBERS = 6
MAX_TASKS = 10
# A workflow template (/work with finer steps, fixers and re-review rounds) may need more.
TEMPLATE_MAX_MEMBERS = 12
TEMPLATE_MAX_TASKS = 20
DEFAULT_PARALLEL_CAP = HOST_PARALLEL
# What a task may say. The joint acceptance of a 跨项目协作 lists up to 8 repositories in one task: cut in the
# middle it would check some of them and never learn how to write its verdict.
TASK_TEXT_MAX = 20_000
_NAME_RE = re.compile(r"^[a-z][a-z0-9-]{1,30}$")
_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{1,12}$")
_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)```", re.S)
# "decision": HaloWebUI's 辅助决策模型 picked it (plan/decide); like "goal", the chain starts there
EXECUTOR_SOURCES = ("auto", "goal", "user", "decision")

SYSTEM_PROMPT = """你是一个多代理团队的负责人（team-lead）。用户给你一个协作目标，你要把它拆成：团队成员（角色）和带依赖关系的任务计划。

只输出一个 JSON 对象，不要输出任何其他文字。格式：
{
  "title": "不超过 20 个字的团队任务名",
  "summary": "一两句话说明你打算怎么分工",
  "effort": "quick（只有快答才写这个键，见下）",
  "repo_change": true（只有给了「项目」才写这个键，见下）,
  "size": "small 或 big（只有 repo_change 为 true 才写，见下）", "size_reason": "为什么算大活（20 个字以内，size 为 big 才写）",
  "members": [
    {"name": "backend-dev", "role": "后端开发", {member_assistant}, "kind": "code", "model": "模型名", "focus": "负责什么"}
  ],
  "tasks": [
    {"key": "T1", "title": "任务名", "description": "完整、可独立执行的任务说明", "member": "backend-dev", "depends_on": []}
  ]{assistant_json}
}

成员：
- 人数跟着目标的分量走：一个简单问题或一次事实查询 1 个成员就够（不要评审）；一般的调研 / 写作 / 小功能 2 到 3 个；大的改动 3 到 4 个；最多 6 个。不要为了凑人数拆出没必要的角色。name 用小写英文和连字符（如 backend-dev、frontend-dev、qa-engineer、reviewer），role 用中文。
{assistant_rules}
- kind：这个成员的任务类型，决定由哪种执行器（runner）来做：
{kinds}
- 只有用户在目标里明确点名用某个执行器做某部分时，那个成员才加 "executor"：{executors} 之一；否则不要写 executor，系统会按 kind 所属引擎家族自动选择并检查可用性（Claude：officlaude→cchclaude→anyclaude→reclaude；Codex：codex；AGY：offiagy→agy）。
- 用户明确点名了某个执行器时，该执行器不可用时**不会自动顺延**，会停下让用户自己选择。
- 用户写「官方 claude」「用官网 claude」「官方账号跑」或 officlaude 时，明确点名的成员用 executor="officlaude"；写「offiagy」「agy 官方登录」时用 executor="offiagy"；写「codex」时用 executor="codex"。
- model：这个成员由 Hermes 执行时用哪个模型（kind 默认走 Hermes 的成员一定用它；其他成员在 runner 不可用、退回 Hermes 时用它）。按这个成员的活从下面挑最合适的一个；用户在目标里点名了模型就用点名的；拿不准就用默认：
{models}

{library}助手模板（编号：名称（类型）— 说明）：
{catalog}

快答：
- 目标只是一个简单问题或一次事实查询——几分钟能查清、答案一两段话就够（例如「某某开播了吗」「某比赛结束了吗」「A 和 B 哪个更贵」「某个词是什么意思」）——写 "effort": "quick"：只安排 1 个成员、1 个任务，不要评审；任务 description 写清要回答的问题本身和需要给出的依据（来源、时间），不要求写成文件。
- 要讲方法、给步骤或写成文的（「如何…」「怎么做…」「写一份…」、指南、报告、方案、长文），要生图、要写代码或在项目里做、要多方面对比分析的，都不是快答，不要写 effort。拿不准就不写。

任务：
- 和人数一样按分量来：简单目标 1 到 2 个任务，一般 2 到 6 个，最多 10 个；key 用 T1、T2…；每个任务只分给一个成员，member 必须是 members 里的 name。
- depends_on 写这个任务开始前必须完成的任务 key。互不依赖的任务要能并行；需要汇总或评审的任务依赖它要看的所有任务。不能有循环依赖。
- 合适时安排一个评审 / 测试成员在最后检查前面成员的产出。
- 每个任务的 description 要自成一体：写清楚要做什么、产出物写到工作目录下的哪个文件、完成标准。并行任务不能写同一个文件。
- 目标要图片（生成一张图、配图、插画、海报、封面、信息图、示意图）时，安排一个 kind 为 "image" 的成员：只有它能调用 gpt-image 生图。它的任务依赖提供内容的任务；description 写清要几张图（一般 1 到 3 张）、每张画什么、给谁看、用在哪、横版 / 竖版 / 方形、图里要出现的文字（逐字写出）。不要让别的成员用 SVG、代码或网上找图来代替生图——除非目标要的就是可编辑的矢量图或代码生成的数据图表。
- 不要安排需要用户手动操作、需要密钥或会改动生产服务的任务。
- 如果给了「项目」：团队在这个 git 仓库的独立分支（一个 worktree）上工作，工作目录就是仓库根。任务要指向真实的文件和模块，description 写清改哪些文件、怎么验证（跑哪些测试 / 检查）；并行任务改不同的文件；不要安排 push、合并到主分支、部署、构建镜像的任务——审查、合并、推送和部署由协作台在完成后统一处理。
- 给了「项目」就要写 repo_change，按用户**这次要的结果**判断（笔记、对话背景只是参考）：要把仓库里的东西改好（修复、新增、优化、重构、改文档 / 样式 / 配置 / 测试，「看下并处理掉」「不对就改」也算）写 true；只要看法、原因、评估、对比、建议、策略、清单、总结、审查报告（「看下有没有问题」「还有优化空间吗」「值得重构吗」）写 false。拿不准写 false。
- repo_change 为 true 时还要写 size，按活的大小和做错的代价判断。写 "big"：要跨前后端或好几个模块一起改、要改数据结构或迁移已有数据、动到登录权限 / 付款 / 删除数据 / 部署流程、要重做一块功能或界面，或者有好几种做法、选错要返工。写 "small"：改一两处、修一个说得清的问题、调样式文案配置、加一个小按钮小开关。拿不准写 "small"。
- repo_change 为 false 时：任务都是只读的，不改仓库里的文件；产出完整写进任务结果，确实要落文件的写到 .halo/ 下。"""

USER_TEMPLATE = """协作目标：
{goal}

工作目录（所有成员共用，产出物写在这里）：{workspace}
{project}{extra}"""


TEMPLATE_RULE = ("- assistant：优先从下面的「助手模板」里选最贴切的一个，填它的编号；同一个模板可以给多个成员。"
                 "确实没有合适的模板时填 null，并在 role / focus 里写清这个角色做什么。")


def system_prompt(library: Optional[dict] = None) -> str:
    """The lead's instructions. ``library``: the user's assistants HaloWebUI sent (library.usable)."""
    kinds = "\n".join(f"  - \"{k}\"：{v['label']}（{v['hint']}）" for k, v in runners.KINDS.items())
    catalog = assistants.catalog_text() or "（没有可用的助手模板，assistant 一律填 null）"
    executors = " / ".join(f'"{n}"' for n in EXECUTORS)
    models = "\n".join(f"  - \"{m['model']}\"{'（默认）' if m['default'] else ''}" + (f"：{m['hint']}" if m["hint"] else "")
                       for m in hermes_models()) or "  （Hermes 没有可选的模型，不写 model）"
    if library is not None:
        parts = library_mod.prompt_parts(library)
        rules, member_json, top_json = parts["rules"], parts["member_json"], parts["top_json"]
        shelf = ("你的助手库（ref：名称（领域）— 说明｜可升级 = 可以写升级）：\n" + parts["library"] + "\n\n"
                 + ("其他可用的内置模板（ref：名称 — 说明）：\n" + parts["templates"] + "\n\n" if parts["templates"] else ""))
    else:
        rules, member_json, top_json, shelf = TEMPLATE_RULE, '"assistant": "17"', "", ""
    # str.replace, not format: the prompt's JSON example has braces of its own. The user's own
    # text (assistant names and prompts) goes in last, so a brace in it is never a placeholder.
    return (SYSTEM_PROMPT.replace("{member_assistant}", member_json).replace("{assistant_json}", top_json)
            .replace("{kinds}", kinds).replace("{catalog}", catalog).replace("{executors}", executors)
            .replace("{models}", models).replace("{assistant_rules}", rules).replace("{library}", shelf))


# Asked when the user comments on a plan of a project that changes the repository: whether they want
# the lead's own division of work (free-form) or the /work fast template the plan is promoted to. The
# lead reads the feedback; no keyword list (「不需要工作流里的设计稿」 is a /work adjustment, not an exit).
STAY_FREE_RULE = """
这个项目要改仓库时，协作台会把计划自动切入「/work 快速」工作流（固定流程：规划 → 开发 → 审阅修复 → 完成后自动发布），不用你的分工。上一版计划{previous_kind}。
请按用户的修改意见在 JSON 里加一个布尔键 "stay_free"：
- 写 true：用户要你自己的分工——回到 / 保持自由协作、不要工作流、增删成员或角色、按他说的拆分并行、让某个成员单独负责某一步。
- 写 false：用户只是调整工作流里的范围、步骤或细节（例如去掉设计稿、不要并行、先后端再前端、补验收条件、某一步换执行器），或要求改回 / 继续用工作流。
- 拿不准就写 {default}（保持上一版的方式）。
"""


def stay_free_rule(previous_stay_free: bool) -> str:
    return STAY_FREE_RULE.format(
        previous_kind="按用户要求用了你自己的分工（自由协作）" if previous_stay_free else "就是这个工作流模板",
        default="true" if previous_stay_free else "false")


def build_messages(goal: str, workspace: str, feedback: str = "", previous: Optional[dict] = None,
                   project: Optional[dict] = None, inputs: Optional[list] = None,
                   library: Optional[dict] = None, ask_stay_free: Optional[bool] = None) -> list:
    """``ask_stay_free``: the plan being adjusted was promoted (False) or kept free on request (True):
    the lead also says whether the user wants its own division of work (``stay_free``)."""
    extra = ""
    if inputs:
        from .teams import inputs_dir, safe_input_name

        folder = inputs_dir(project and project.get("path"))
        extra += ("\n用户随目标附带了文件，开工时会放进工作目录的 " + folder + "/ 下，成员可以直接读（图片可以看图）；"
                  "计划里要用到它们的任务，description 写清读哪个文件：\n"
                  + "\n".join(f"- {folder}/{safe_input_name(n)}" for n in inputs[:20]) + "\n")
    if previous:
        extra += "\n上一版计划（用户要求修改）：\n" + json.dumps(_plan_for_lead(previous), ensure_ascii=False)[:6000] + "\n"
    if feedback:
        fb = feedback.strip()
        if len(fb) > 2000:
            fb = "…" + fb[-1999:]
        extra += "\n用户对计划的修改意见：\n" + fb + "\n"
        if ask_stay_free is not None:
            extra += stay_free_rule(ask_stay_free)
    project_text = ""
    if project and project.get("path"):
        from . import projects

        project_text = ("\n在项目里做（团队分支，工作目录是它的一个 worktree）：\n"
                        + (projects.context_text(project["path"]) or project["path"]) + "\n")
    user = USER_TEMPLATE.format(goal=goal.strip()[:GOAL_MAX], workspace=workspace, project=project_text, extra=extra)
    return [{"role": "system", "content": system_prompt(library)}, {"role": "user", "content": user}]


def _plan_for_lead(plan: dict) -> dict:
    """A previous plan the way the lead writes one (no availability details)."""
    members = []
    for m in plan.get("members") or []:
        entry = {k: m.get(k) for k in ("name", "role", "kind", "focus") if m.get(k)}
        entry["assistant"] = library_mod.lead_value(m.get("assistant"))
        if isinstance(m.get("assistant"), dict) and m["assistant"].get("reason"):
            entry["assistant_reason"] = m["assistant"]["reason"]
        if m.get("executor_source") in ("goal", "user") and m.get("executor"):
            entry["executor"] = m["executor"]
        if m.get("model_source") == "user" and m.get("model"):
            entry["model"] = m["model"]  # the user's pick stays
        members.append(entry)
    return {"title": plan.get("title"), "summary": plan.get("summary"),
            **({"effort": plan["effort"]} if plan.get("effort") else {}),
            **({"repo_change": plan["repo_change"]} if "repo_change" in plan else {}), "members": members,
            "tasks": [{k: t.get(k) for k in ("key", "title", "description", "member", "depends_on")}
                      for t in plan.get("tasks") or []],
            **library_mod.for_lead(plan)}


def extract_json(raw: str) -> Optional[dict]:
    """The first JSON object in a model reply (code fences and chatter tolerated)."""
    if not raw:
        return None
    decoder = json.JSONDecoder()
    # A brace before `reached` sits inside an object that failed to parse (a reply cut off by
    # max_tokens, say): never return one of its inner objects as the whole answer.
    reached = -1
    for match in re.finditer(r"\{", raw):
        if match.start() < reached:
            continue
        try:
            value, _ = decoder.raw_decode(raw, match.start())
        except json.JSONDecodeError as exc:
            reached = exc.pos
            continue
        if isinstance(value, dict):
            return value
    candidates = [m.group(1) for m in _FENCE_RE.finditer(raw)] + [raw]
    for text in candidates:
        start, end = text.find("{"), text.rfind("}")
        if start < 0 or end <= start:
            continue
        try:
            value = json.loads(text[start : end + 1])
        except ValueError:
            continue
        if isinstance(value, dict):
            return value
    return None


# --- the lead's model -----------------------------------------------------------------------------

def _config() -> dict:
    try:
        from hermes_cli.config import load_config

        cfg = load_config() or {}
    except Exception:
        return {}
    return cfg if isinstance(cfg, dict) else {}


def configured_models(cfg: Optional[dict] = None) -> list[dict]:
    """Models Hermes has configured that a lead can run on: [{model, provider, default}] — the
    main default first, then each custom provider's own model and the fallback models."""
    cfg = _config() if cfg is None else cfg
    out: list[dict] = []

    def add(provider: Any, model: Any, default: bool = False) -> None:
        model = str(model or "").strip()
        if model and not any(m["model"] == model for m in out):
            out.append({"model": model, "provider": str(provider or "main"), "default": default})

    main = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
    add(main.get("provider"), main.get("default"), True)
    customs = cfg.get("custom_providers") if isinstance(cfg.get("custom_providers"), list) else []
    for entry in customs:
        if isinstance(entry, dict) and entry.get("name") and entry.get("model"):
            add(f"custom:{entry['name']}", entry["model"])
    for entry in cfg.get("fallback_providers") or []:
        if isinstance(entry, dict) and entry.get("provider") not in (None, "", "custom"):
            add(entry.get("provider"), entry.get("model"))
    return out


# A member that runs on Hermes (its own kind's default, or the fallback at the end of every runner
# chain) runs a Kanban worker on one of the models Hermes has configured. The lead recommends one
# per member; the user can change it before approval. What the lead and the picker say about each:
MODEL_HINTS = {
    "gpt-chat": "综合最强：推理、规划、调研、代码",
    "claude-chat": "写作和长文、代码、细致的分析",
    "gemini-chat": "长上下文、读大量资料、多模态",
    "deepseek-chat": "快而省：简单查询、整理格式、小改动",
}
MODEL_SOURCES = ("lead", "default", "user", "decision")


def hermes_models(cfg: Optional[dict] = None) -> list[dict]:
    """[{model, default, hint}] — what a Hermes member can run on (no providers or keys)."""
    return [{"model": m["model"], "default": m["default"], "hint": MODEL_HINTS.get(m["model"], "")}
            for m in configured_models(cfg)]


def member_model(entry: dict, models: Optional[list] = None) -> dict:
    """``{model, model_source, model_recommended}`` for a member: the user's or the lead's pick when
    Hermes has that model, else Hermes' default model. ``models``: configured_models()."""
    models = configured_models() if models is None else models
    names = [m["model"] for m in models]
    default = next((m["model"] for m in models if m["default"]), names[0] if names else "")
    requested = str(entry.get("model") or "").strip()[:80]
    source = entry.get("model_source") if entry.get("model_source") in MODEL_SOURCES else ("lead" if requested else "default")
    if names and requested not in names:
        requested = ""  # not a model Hermes has (any more)
    if not requested:
        requested, source = default, "default"
    recommended = str(entry.get("model_recommended") or "").strip()
    if source != "user" or (names and recommended not in names) or not recommended:
        recommended = requested if source != "user" else default
    return {"model": requested, "model_source": source, "model_recommended": recommended}


def runner_settings(raw: Any) -> dict:
    """A member's per-runner settings ``{runner: {model?, effort?}}`` (a /work step's own model and
    effort, see runners.run_args), keeping only what that runner can take."""
    out: dict = {}
    if not isinstance(raw, dict):
        return out
    for name, value in raw.items():
        if name not in runners.BY_NAME or not isinstance(value, dict):
            continue
        model, effort = str(value.get("model") or "").strip(), str(value.get("effort") or "").strip()
        if runners.settings_error(name, model, effort):
            continue
        entry = {k: v for k, v in (("model", model), ("effort", effort)) if v}
        if entry:
            out[name] = entry
    return out


def task_model(member: dict, cfg: Optional[dict] = None) -> dict:
    """Kanban ``create_task`` fields that pin a member's model and its provider, so its Hermes
    worker runs exactly that (never the CLI's own resolution of the default). {} when unknown.
    A /work step's own Hermes effort goes with it (``reasoning_effort``; Hermes' default otherwise)."""
    models = configured_models(cfg)
    model = str(member.get("model") or "").strip()
    route = next((m for m in models if m["model"] == model), None) if model else None
    route = route or next((m for m in models if m["default"]), None)
    effort = str(((member.get("runner_settings") or {}).get("hermes") or {}).get("effort") or "")
    if route is None:
        return {"reasoning_effort": effort} if effort else {}
    provider = route["provider"] if route["provider"] not in ("", "main", "auto") else None
    return {"model_override": route["model"], "provider_override": provider,
            **({"reasoning_effort": effort} if effort else {})}


def lead_routes(cfg: Optional[dict] = None, preferred: Optional[str] = None) -> list[dict]:
    """The models the lead tries, in order: [{provider, model, source, label}]. Read from Hermes'
    config on every call — the lead follows Hermes' default model, it does not pin one. A team
    may prefer another configured model (``preferred``); the default chain follows it."""
    cfg = _config() if cfg is None else cfg
    routes: list[dict] = []

    def add(provider: Any, model: Any, source: str, **extra: Any) -> None:
        provider, model = str(provider or "").strip(), str(model or "").strip()
        if not model or any(r["model"] == model and r["provider"] == provider for r in routes):
            return
        routes.append({"provider": provider or "main", "model": model, "source": source, **extra})

    if preferred:
        match = next((m for m in configured_models(cfg) if m["model"] == preferred), None)
        if match:
            add(match["provider"], match["model"], "team")
    aux = ((cfg.get("auxiliary") or {}).get(LEAD_TASK) or {}) if isinstance(cfg.get("auxiliary"), dict) else {}
    if isinstance(aux, dict) and aux.get("model"):
        add(aux.get("provider"), aux.get("model"), "config")
    main = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
    if main.get("default"):
        add(main.get("provider"), main.get("default"), "hermes_default")
    customs = cfg.get("custom_providers") if isinstance(cfg.get("custom_providers"), list) else []
    for entry in cfg.get("fallback_providers") or []:
        if not isinstance(entry, dict) or not entry.get("model"):
            continue
        model = str(entry["model"])
        named = next((c for c in customs if isinstance(c, dict) and (c.get("name") == model or c.get("model") == model)), None)
        if named:
            add(f"custom:{named.get('name')}", model, "hermes_fallback")
        elif entry.get("provider") and entry.get("provider") != "custom":
            add(entry.get("provider"), model, "hermes_fallback")
    return routes


SOURCE_LABEL = {"team": "这个协作任务指定", "config": "协作台配置", "hermes_default": "Hermes 默认模型",
                "hermes_fallback": "Hermes 备用模型"}


def lead_model_info(cfg: Optional[dict] = None) -> dict:
    """What the lead will use now (shown in HaloWebUI before a plan is made) and the models a
    team can pick instead."""
    cfg = _config() if cfg is None else cfg
    routes = lead_routes(cfg)
    choices = [m["model"] for m in configured_models(cfg)]
    if not routes:
        return {"model": "", "source": "", "label": "没有配置模型", "fallbacks": [], "choices": choices}
    first = routes[0]
    return {"model": first["model"], "source": first["source"], "label": SOURCE_LABEL.get(first["source"], ""),
            "fallbacks": [r["model"] for r in routes[1:]], "choices": choices}


SAFE_MAX_TOKENS = 8000
_MAX_TOKENS_ERROR = re.compile(r"max_tokens|max_completion_tokens|max_output_tokens|maximum.{0,30}tokens|"
                               r"tokens.{0,40}(exceed|too large|range|limit)", re.I)


def _codex_spent() -> str:
    """Why no Codex credential can answer now (「Codex 额度用完，约 23:30 恢复」); "" when one can.
    Read from Hermes' credential pool, which remembers the reset time of a 429. Nothing is asked of OpenAI."""
    try:
        from agent.credential_pool import load_pool

        until = load_pool("openai-codex").next_available_at()
    except Exception:  # noqa: BLE001 — a hint: without it the model is simply tried
        return ""
    # A minute-long throttle is not a spent quota.
    what = "Codex 额度用完" if until and until - time.time() > 600 else "Codex 暂时被限流"
    return f"{what}，约 {quota.beijing(until)} 恢复" if until else ""


def call_model(messages: list, timeout: int = 150, *, max_tokens: int = 4000,
               temperature: float = 0.3, preferred: Optional[str] = None,
               on_route: Optional[Callable[[dict, list], None]] = None,
               deadline: Optional[float] = None) -> tuple[Optional[str], str, dict]:
    """One lead call along ``lead_routes``: ``(text, "", used)`` or ``(None, reason, used)``. Never raises.
    ``on_route(route, failures so far)`` before each model is tried (progress)."""
    try:
        from agent.auxiliary_client import call_llm
    except Exception as exc:  # pragma: no cover - import smoke
        return None, f"auxiliary client unavailable: {type(exc).__name__}", {}
    routes = lead_routes(preferred=preferred)
    if not routes:
        return None, "Hermes 没有配置默认模型（config.yaml 的 model.default）", {}
    failures: list[str] = []
    for route in routes:
        if on_route is not None:
            try:
                on_route(route, list(failures))
            except Exception:  # noqa: BLE001 — progress must never break the call
                pass
        budget = timeout if deadline is None else min(timeout, int(deadline - time.monotonic()))
        if budget <= 0:
            break
        codex = route["provider"] == "openai-codex"
        if codex and (spent := _codex_spent()):
            failures.append(f"{route['model']}：{spent}")
            logger.info("halowebui-teams: lead model %s skipped: %s", route["model"], spent)
            continue
        try:
            try:
                resp = call_llm(task=None, provider=route["provider"], model=route["model"], messages=messages,
                                temperature=temperature, max_tokens=max_tokens, timeout=budget)
            except Exception as exc:
                # A long answer asks for more output than some providers allow (deepseek-chat: 8192):
                # the same route once more within the common cap.
                if max_tokens <= SAFE_MAX_TOKENS or not _MAX_TOKENS_ERROR.search(str(exc)):
                    raise
                budget = timeout if deadline is None else min(timeout, int(deadline - time.monotonic()))
                if budget <= 0:
                    break
                resp = call_llm(task=None, provider=route["provider"], model=route["model"], messages=messages,
                                temperature=temperature, max_tokens=SAFE_MAX_TOKENS, timeout=budget)
            text = resp.choices[0].message.content or ""
        except Exception as exc:
            why = (codex and _codex_spent()) or f"{type(exc).__name__}: {redact(exc, 160)}"
            failures.append(f"{route['model']}：{why}")
            logger.warning("halowebui-teams: lead model %s failed: %s", route["model"], why)
            continue
        if not text.strip():
            failures.append(f"{route['model']}：没有返回内容")
            continue
        used = {"model": route["model"], "source": route["source"], "label": SOURCE_LABEL.get(route["source"], ""),
                "fallback_from": [f.split("：", 1)[0] for f in failures], "fallback_reason": "；".join(failures),
                **({"requested": preferred} if preferred else {})}
        return text, "", used
    if deadline is not None and int(deadline - time.monotonic()) <= 0:
        failures.append("负责人模型调用等待超时")
    return None, "负责人模型都调用失败：" + "；".join(failures), {"model": "", "fallback_reason": "；".join(failures)}


# --- validation ----------------------------------------------------------------------------------

def _clean_text(value: Any, limit: int, *, one_line: bool = True) -> str:
    return redact(value, limit, one_line=one_line) if value is not None else ""


_KIND_WORDS = (
    ("image", re.compile(r"生图|配图|插画|海报|封面图|信息图|示意图|画一张|画一幅|生成.{0,6}(图片|图像|一张图|图)|"
                         r"illustration|poster|infographic|image gen", re.I)),
    ("complex", re.compile(r"重构|跨.{0,6}项目|架构调整|大规模|迁移|整体改造", re.I)),
    ("ui", re.compile(r"前端|界面|\bui\b|\bux\b|视觉|设计稿|页面|组件|样式|交互|css|frontend|design", re.I)),
    ("code", re.compile(r"后端|服务端|接口|\bapi\b|数据库|脚本|测试|代码|bug|修复|实现|开发|部署|运维|backend|server|test|code|review|评审", re.I)),
    ("research", re.compile(r"调研|研究|搜集|资料|分析|对比|评估|research|survey|analy", re.I)),
    ("writing", re.compile(r"文档|报告|撰写|写作|总结|汇总|方案|说明|doc|report|writ", re.I)),
)


def infer_kind(*texts: Any) -> str:
    joined = " ".join(str(t or "") for t in texts)
    for kind, pattern in _KIND_WORDS:
        if pattern.search(joined):
            return kind
    return runners.DEFAULT_KIND


def assign_runners(members: list[dict], availability: Optional[dict] = None) -> None:
    """Work out each member's runner in place: ``executor`` = where its chain starts (the user's
    or the goal's explicit choice, else the configured chain or kind default), ``runner`` = what will actually run
    it now, ``runner_note`` = why that differs. ``availability=None`` checks live."""
    for m in members:
        source = m.get("executor_source") if m.get("executor_source") in EXECUTOR_SOURCES else "auto"
        chain = m.get("fallback_chain") if runners.is_auto(source) and m["kind"] != "image" else None
        default_chain = m.get("default_chain") if m["kind"] != "image" else None
        default = (chain[0] if chain else (default_chain[0] if default_chain else runners.kind_default(m["kind"])))
        start = m.get("executor") if source in ("goal", "user", "decision") and m.get("executor") in EXECUTORS else default
        if m["kind"] == "image":  # gpt-image is a Hermes tool: no runner can draw for this member
            start, source = "hermes", "auto"
        m.update(executor_source=source, recommended=default, executor=start)
    if availability is None:
        needed = sorted({name for m in members for name in (
            m.get("fallback_chain") or runners.chain_from(m["executor"], auto=runners.is_auto(m["executor_source"]))
        )})
        availability = runners.check(needed)
    for m in members:
        limited = availability.get(m["executor"])
        if quota.stays(limited):  # the user decides about quota: it is not handed to a backup here either
            m.update(runner=m["executor"], runner_note=f"{redact(limited.get('reason') or '额度用完', 160)}；轮到它时会先停下来等你决定")
            continue
        picked = runners.select(m["executor"], availability, auto=runners.is_auto(m["executor_source"]),
                                chain=m.get("fallback_chain"))
        m["runner"] = picked["executor"]
        m["runner_note"] = runners.fallback_reason(picked) if picked["executor"] != m["executor"] else ""
        if picked["executor"] is None:
            m["runner_note"] = "执行链上没有可用的 runner：" + (m["runner_note"] or "全部不可用")


def validate_plan(raw: Any, *, parallel_cap: int = DEFAULT_PARALLEL_CAP,
                  availability: Optional[dict] = None, check_runners: bool = True,
                  library: Optional[dict] = None) -> tuple[Optional[dict], list[str]]:
    """Normalize a proposed plan. Returns ``(plan, [])`` or ``(None, errors)`` (Chinese, user-facing).
    ``check_runners=False`` skips the runner assignment (no availability probe).

    ``library`` (library.usable): the lead's fresh answer may name the user's assistants, upgrades
    and new ones (recorded, never written here). Without it the member assistants a stored plan
    already decided are kept as they are, and template ids are looked up as before."""
    errors: list[str] = []
    if not isinstance(raw, dict):
        return None, ["计划不是一个 JSON 对象"]
    members_in = raw.get("members")
    tasks_in = raw.get("tasks")
    if not isinstance(members_in, list) or not members_in:
        errors.append("计划里没有成员")
        members_in = []
    if not isinstance(tasks_in, list) or not tasks_in:
        errors.append("计划里没有任务")
        tasks_in = []
    template = bool(raw.get("workflow")) and str(raw.get("workflow")).strip().lower() in ("work", "dev_pipeline", "dev_lite")
    max_members = TEMPLATE_MAX_MEMBERS if template else MAX_MEMBERS
    max_tasks = TEMPLATE_MAX_TASKS if template else MAX_TASKS
    if len(members_in) > max_members:
        errors.append(f"成员最多 {max_members} 个（计划里有 {len(members_in)} 个）")
    if len(tasks_in) > max_tasks:
        errors.append(f"任务最多 {max_tasks} 个（计划里有 {len(tasks_in)} 个）")

    members: list[dict] = []
    names: set[str] = set()
    models = configured_models()
    choices = library_mod.Choices(raw, library) if library is not None else None
    for index, entry in enumerate(members_in[:max_members], 1):
        if not isinstance(entry, dict):
            errors.append(f"第 {index} 个成员格式不对")
            continue
        name = str(entry.get("name") or "").strip().lower().replace("_", "-").replace(" ", "-")
        if not _NAME_RE.match(name) or name == LEAD_NAME:
            errors.append(f"成员名「{name or '(空)'}」不合法（小写英文、数字、连字符，2–31 个字符，不能叫 {LEAD_NAME}）")
            continue
        if name in names:
            errors.append(f"成员名「{name}」重复")
            continue
        executor = str(entry.get("executor") or "").strip().lower()
        source = str(entry.get("executor_source") or "").strip()
        if executor and executor not in EXECUTORS:
            errors.append(f"成员「{name}」的执行来源「{executor}」不支持（只支持 {'、'.join(EXECUTORS)}）")
            continue
        if source not in EXECUTOR_SOURCES:
            # The lead only writes an executor when the goal named one; a plan stored before
            # sources existed keeps exactly the runners the user reviewed.
            source = "goal" if executor else "auto"
        stored = library_mod.stored_member(entry.get("assistant")) if choices is None else None
        if choices is not None:
            chosen, template = choices.member(entry.get("assistant"), entry.get("assistant_reason"))
        elif stored is not None:
            chosen, template = stored, None
        else:
            template = assistants.resolve(entry.get("assistant"))
            chosen = {**assistants.public(template), "action": "template"} if template else None
        role = _clean_text(entry.get("role"), 40) or (chosen["name"] if chosen else name)
        focus = _clean_text(entry.get("focus"), 300)
        kind = (runners.normalize_kind(entry.get("kind")) or (template["kind"] if template else "")
                or (runners.normalize_kind(chosen.get("kind")) if chosen else "") or infer_kind(role, focus))
        names.add(name)
        members.append({
            "name": name,
            "role": role,
            "focus": focus,
            "kind": kind,
            "assistant": chosen,
            "executor": executor or "",
            "executor_source": source,
            **member_model(entry, models),
        })
        if entry.get("assistant_preferred") and chosen:
            members[-1]["assistant_preferred"] = True
        settings = runner_settings(entry.get("runner_settings"))
        if settings:
            members[-1]["runner_settings"] = settings
        if entry.get("on_fail") == "pause":
            members[-1]["on_fail"] = "pause"
            backup = entry.get("backup") if isinstance(entry.get("backup"), list) else []
            members[-1]["backup"] = list(dict.fromkeys(n for n in backup if isinstance(n, str) and n in EXECUTORS))
        default_chain = entry.get("default_chain")
        if not (isinstance(default_chain, list) and default_chain) and isinstance(entry.get("fallback_chain"), list) and entry["fallback_chain"]:
            default_chain = entry["fallback_chain"]
        if kind != "image" and isinstance(default_chain, list):
            default_chain = list(dict.fromkeys(n for n in default_chain if isinstance(n, str) and n in EXECUTORS))
            if default_chain:
                members[-1]["default_chain"] = default_chain
        else:
            default_chain = None
        chain = entry.get("fallback_chain")
        if source == "auto" and kind != "image":
            raw_chain = chain if isinstance(chain, list) and chain else default_chain
            if isinstance(raw_chain, list):
                cleaned_chain = list(dict.fromkeys(n for n in raw_chain if isinstance(n, str) and n in EXECUTORS))
                if cleaned_chain:
                    members[-1].update(fallback_chain=cleaned_chain, executor=cleaned_chain[0])

    tasks: list[dict] = []
    keys: set[str] = set()
    for index, entry in enumerate(tasks_in[:max_tasks], 1):
        if not isinstance(entry, dict):
            errors.append(f"第 {index} 个任务格式不对")
            continue
        key = str(entry.get("key") or f"T{index}").strip()
        if not _KEY_RE.match(key):
            errors.append(f"任务编号「{key}」不合法")
            continue
        if key in keys:
            errors.append(f"任务编号「{key}」重复")
            continue
        title = _clean_text(entry.get("title"), 80)
        if not title:
            errors.append(f"任务 {key} 没有标题")
            continue
        member = str(entry.get("member") or "").strip().lower().replace("_", "-")
        if member not in names:
            errors.append(f"任务 {key} 分给了不存在的成员「{member or '(空)'}」")
            continue
        deps_raw = entry.get("depends_on") or []
        if isinstance(deps_raw, str):
            deps_raw = [deps_raw]
        if not isinstance(deps_raw, list):
            errors.append(f"任务 {key} 的依赖格式不对")
            continue
        deps = []
        for dep in deps_raw:
            dep = str(dep).strip()
            if dep and dep not in deps:
                deps.append(dep)
        keys.add(key)
        tasks.append({
            "key": key,
            "title": title,
            "description": _clean_text(entry.get("description"), TASK_TEXT_MAX, one_line=False) or title,
            "member": member,
            "depends_on": deps,
        })
        step = str(entry.get("step") or "").strip()
        if step and re.fullmatch(r"[a-z_]{1,24}", step):
            tasks[-1]["step"] = step
    for task in tasks:
        for dep in task["depends_on"]:
            if dep == task["key"]:
                errors.append(f"任务 {task['key']} 依赖了它自己")
            elif dep not in keys:
                errors.append(f"任务 {task['key']} 依赖了不存在的任务 {dep}")
    if not errors:
        cycle = _find_cycle(tasks)
        if cycle:
            errors.append("任务之间有循环依赖：" + " → ".join(cycle))
    if errors:
        return None, errors

    used = {t["member"] for t in tasks}
    members = [m for m in members if m["name"] in used]
    if choices is not None:
        proposals = choices.finish(members, tasks)
    else:
        proposals = library_mod.stored_proposals(raw.get("assistant_proposals"), members)
    for m in members:
        # A member without an explicit kind is classified by what it is asked to do.
        if not m["kind"]:
            m["kind"] = infer_kind(m["role"], m["focus"], *(t["title"] for t in tasks if t["member"] == m["name"]))
    if check_runners:
        assign_runners(members, availability)
    else:
        for m in members:
            chain = m.get("fallback_chain") or m.get("default_chain")
            m.setdefault("recommended", chain[0] if chain else runners.kind_default(m["kind"]))
            if not m["executor"]:
                m["executor"] = m["recommended"]
            m.setdefault("runner", m["executor"])
            m.setdefault("runner_note", "")
    layers = layers_of(tasks)
    widest = max((len(layer) for layer in layers), default=0)
    effort = quick_effort(raw, members, tasks)
    plan = {
        "title": _clean_text(raw.get("title"), 40) or (tasks[0]["title"] if tasks else "协作任务"),
        "summary": _clean_text(raw.get("summary"), 400, one_line=False),
        "lead": {"name": LEAD_NAME, "role": "负责人", **({"model": raw["lead"].get("model")} if isinstance(raw.get("lead"), dict) and raw["lead"].get("model") else {})},
        "members": members,
        "tasks": tasks,
        "layers": layers,
        "max_parallel": min(widest, parallel_cap) if widest else 0,
        "widest_layer": widest,
        "executors": sorted({m["runner"] or m["executor"] for m in members}),
    }
    if effort:
        plan["effort"] = effort
    if proposals:
        plan["assistant_proposals"] = proposals
    if library is not None:
        plan["assistant_library"] = {"may_write": library["may_write"]}
    elif isinstance(raw.get("assistant_library"), dict):
        plan["assistant_library"] = {"may_write": bool(raw["assistant_library"].get("may_write"))}
    if isinstance(raw.get("lead_model"), dict):
        plan["lead_model"] = raw["lead_model"]
    if isinstance(raw.get("decider"), dict):
        plan["decider"] = raw["decider"]
    if raw.get("workflow"):
        from . import workflow as wf_mod

        wf = wf_mod.normalize_workflow(raw.get("workflow"))
        if wf != "auto":
            plan["workflow"] = wf
    if raw.get("promoted_from") in ("auto",):
        plan["promoted_from"] = str(raw["promoted_from"])
    if raw.get("fresh_from"):
        from . import workflow as wf_mod

        if (raw["fresh_from"] in wf_mod.FRESH_FROM and not plan.get("workflow")
                and not (isinstance(raw.get("project"), dict) and raw["project"].get("path"))):
            plan["fresh_from"] = str(raw["fresh_from"])  # a /work goal that named no project (propose_plan)
    if raw.get("work_preset"):
        from . import workflow as wf_mod

        preset = wf_mod.normalize_work_preset(raw.get("work_preset"))
        if preset:
            plan["work_preset"] = preset
    if isinstance(raw.get("codex_review"), bool):
        plan["codex_review"] = raw["codex_review"]
    if isinstance(raw.get("strategy"), dict) and plan.get("workflow") == "work":
        plan["strategy"] = json.loads(json.dumps(raw["strategy"]))  # frozen: what deploy and the cards read
    if raw.get("stay_free") is True:
        plan["stay_free"] = True
    if isinstance(raw.get("feedback_history"), list):
        history = [str(item).strip()[:1000] for item in raw["feedback_history"] if isinstance(item, str) and item.strip()]
        if history:
            plan["feedback_history"] = history[-10:]
    if isinstance(raw.get("repo_change"), bool) and isinstance(raw.get("project"), dict):
        plan["repo_change"] = raw["repo_change"]
    if isinstance(raw.get("runner_prefs"), dict):
        from . import workflow as wf_mod

        prefs = wf_mod.normalize_runner_prefs(raw.get("runner_prefs"))
        if prefs:
            plan["runner_prefs"] = prefs
    if isinstance(raw.get("project"), dict) and raw["project"].get("path"):
        plan["project"] = {k: raw["project"].get(k) for k in ("path", "name", "branch", "head", "dirty", "auto", "deploy_profile")
                           if raw["project"].get(k) not in (None, "")}
    return plan, []


QUICK = "quick"
QUICK_KINDS = ("research", "writing")


def quick_effort(raw: dict, members: list[dict], tasks: list[dict]) -> str:
    """"quick" when the lead marked the goal as a quick answer and the plan is one: a single
    research / writing task outside a project (an image, code or a second task is not)."""
    if str(raw.get("effort") or "").strip().lower() != QUICK:
        return ""
    if len(tasks) != 1 or len(members) != 1 or (isinstance(raw.get("project"), dict) and raw["project"].get("path")):
        return ""
    return QUICK if members[0].get("kind") in QUICK_KINDS else ""


def layers_of(tasks: list[dict]) -> list[list[str]]:
    """Tasks grouped by longest dependency path (depth 0 = no dependencies)."""
    by_key = {t["key"]: t for t in tasks}
    depth: dict[str, int] = {}

    def depth_of(key: str, trail: tuple = ()) -> int:
        if key in depth:
            return depth[key]
        if key in trail:
            return 0
        deps = [d for d in by_key[key]["depends_on"] if d in by_key]
        value = 0 if not deps else 1 + max(depth_of(d, trail + (key,)) for d in deps)
        depth[key] = value
        return value

    for t in tasks:
        depth_of(t["key"])
    out: list[list[str]] = []
    for t in tasks:
        d = depth[t["key"]]
        while len(out) <= d:
            out.append([])
        out[d].append(t["key"])
    return out


def _find_cycle(tasks: list[dict]) -> Optional[list[str]]:
    graph = {t["key"]: list(t["depends_on"]) for t in tasks}
    state: dict[str, int] = {}
    stack: list[str] = []

    def visit(node: str) -> Optional[list[str]]:
        state[node] = 1
        stack.append(node)
        for dep in graph.get(node, []):
            if state.get(dep) == 1:
                return stack[stack.index(dep):] + [dep]
            if state.get(dep) is None:
                found = visit(dep)
                if found:
                    return found
        stack.pop()
        state[node] = 2
        return None

    for key in graph:
        if state.get(key) is None:
            found = visit(key)
            if found:
                return found
    return None


def resolve_project(goal: str, choice: str, also: str = "") -> Optional[dict]:
    """The project a plan works in: "none" → none; a path → that repository; "" → the project the
    goal (or *also*: a re-plan's feedback, see ``replan_place``) names, if any (``auto``). Raises
    ValueError for a path that is not a usable repository."""
    from . import deploy, projects
    from .workflow import user_goal

    choice = (choice or "").strip()
    if choice == "none":
        return None
    if choice:
        described = projects.describe(choice)
        if described is None:
            raise ValueError(f"{choice} 不是可以协作的 git 仓库（要是本机某个仓库的根目录，不能是主目录）")
        return {**described, "deploy_profile": deploy.public_profile(described["path"])}
    # a note's title or path must not pick the repository
    suggested = projects.suggest("\n".join(filter(None, (user_goal(goal), str(also or "").strip()))))
    described = projects.describe(suggested["path"]) if suggested else None
    return {**described, "auto": True, "deploy_profile": deploy.public_profile(described["path"])} if described else None


def replan_place(previous: Optional[dict], choice: str, feedback: str = "") -> tuple[str, str]:
    """Where a (re-)plan works, as ``resolve_project``'s (choice, also). A re-plan keeps the previous
    plan's project (or fresh directory) unless the request names a place; an explicit choice ("none"
    included) is never second-guessed. Except a /work goal that named no project (``fresh_from``):
    the feedback may name one now (「在 HaloWebUI 里做」), else it stays in a fresh directory."""
    choice = (choice or "").strip()
    if choice or not isinstance(previous, dict):
        return choice, ""
    project = previous.get("project") if isinstance(previous.get("project"), dict) else {}
    path = str(project.get("path") or "")
    if not path and previous.get("fresh_from"):
        return "", str(feedback or "")
    return path or "none", ""


def propose_plan(goal: str, workspace: str, *, feedback: str = "", previous: Optional[dict] = None,
                 parallel_cap: int = DEFAULT_PARALLEL_CAP, timeout: int = 150, lead_model: str = "",
                 project: Optional[dict] = None, team_id: str = "", inputs: Optional[list] = None,
                 library: Optional[dict] = None, workflow: str = "auto",
                 runner_prefs: Optional[dict[str, str]] = None, work_preset: str = "") -> dict:
    """Ask the lead model for a plan, then validate it. An explicitly chosen ``work`` / ``dev_pipeline``
    (or legacy ``dev_lite``) is built from its template instead. A free-form (``auto``) goal on a git
    project the lead judges to change the repository is promoted to ``work``: the ``fast`` preset for
    a small change, the standard one (its plan is reviewed by another company's model) for a big one. A
    ``work`` goal without a project is planned free-form in a fresh directory (``fresh_from``)."""
    from . import progress, workflow as wf_mod

    previous = previous if isinstance(previous, dict) else None
    prev_promoted = bool(previous and previous.get("promoted_from") == "auto")
    prev_stay_free = bool(previous and previous.get("stay_free") is True)
    # The lead decides from the user's feedback whether to keep its own division of work (stay_free).
    ask_stay_free = prev_stay_free if feedback and feedback.strip() and (prev_promoted or prev_stay_free) else None
    prev_feedbacks = [
        str(item).strip()
        for item in ((previous or {}).get("feedback_history") or [])
        if isinstance(item, str) and item.strip()
    ]
    all_feedbacks = ([*prev_feedbacks, feedback.strip()] if (feedback and feedback.strip()) else prev_feedbacks)[-10:]
    combined_feedback = "\n".join(all_feedbacks)
    wf = wf_mod.normalize_workflow(workflow)
    if wf == "auto" and previous and not prev_promoted:
        # a /work goal re-planned in its fresh directory is still a /work goal (a project may be named now)
        wf = wf_mod.normalize_workflow(previous.get("workflow") or previous.get("fresh_from"))
    prefs = wf_mod.normalize_runner_prefs(runner_prefs or (previous or {}).get("runner_prefs"))
    preset = wf_mod.normalize_work_preset(work_preset or (previous or {}).get("work_preset"))

    def finished(plan: dict, attempts: int) -> dict:
        estimate = progress.estimate_plan(plan)
        if estimate:
            plan["estimate"] = estimate
        return {"ok": True, "plan": plan, "attempts": attempts}

    fresh_from = ""
    if wf in wf_mod.FRESH_FROM and not (project and project.get("path")):
        # The /work template commits, pushes and deploys a repository: with no project named, the
        # lead divides the work in a fresh directory instead (nothing to ship; cleaned up when done).
        wf, fresh_from, project = "auto", wf, None
    if wf != "auto":
        progress.planning_step(team_id, "check", f"正在按「{wf_mod.WORKFLOW_LABELS[wf]}」生成多模型协作计划并检查执行器")
        raw = wf_mod.build_pipeline_plan(
            goal, workflow=wf, project=project, feedback=combined_feedback, runner_prefs=prefs, inputs=inputs,
            lead_model={"model": lead_model, "requested": lead_model} if lead_model else None,
            work_preset=preset)
        if all_feedbacks:
            raw["feedback_history"] = all_feedbacks
        plan, errors = validate_plan(raw, parallel_cap=parallel_cap)
        if plan is None:
            return {"ok": False, "error": "研发流水线计划校验失败：" + "；".join(errors)}
        return finished(plan, 1)

    library = library_mod.usable(library)

    if project and project.get("path"):
        workspace = project["path"] + "（团队分支的 worktree，批准时创建）"
    progress.planning_step(team_id, "prepare", "读目标，整理可选的成员模板、执行来源和模型" + (
        f"；在项目 {project.get('name') or project['path']} 里做" if project and project.get("path")
        else "；没认出项目，在新目录里做" if fresh_from else ""))
    messages = build_messages(goal, workspace, combined_feedback or feedback, previous, project, inputs, library,
                              ask_stay_free=ask_stay_free)
    last_errors: list[str] = []
    for attempt in range(2):
        def on_route(route: dict, failures: list, attempt: int = attempt) -> None:
            note = f"（{failures[-1].split('：', 1)[0]} 没有响应，改用 {route['model']}）" if failures else ""
            if attempt == 0:
                text = f"负责人（{route['model']}）在理解目标、挑选成员、拆分带依赖的任务{note}"
            else:
                text = f"上一版计划没通过检查（{'；'.join(last_errors)[:120]}），负责人（{route['model']}）在改{note}"
            progress.planning_step(team_id, "model", text, model=route["model"], attempt=attempt + 1)

        text, reason, used = call_model(messages, timeout=timeout, preferred=lead_model or None, on_route=on_route)
        if text is None:
            return {"ok": False, "error": reason, "lead_model": used}
        progress.planning_step(team_id, "check", "检查计划：成员、任务依赖，为每位成员匹配可用的执行来源",
                               model=used.get("model") or "", attempt=attempt + 1)
        parsed = extract_json(text)
        if parsed is None:
            last_errors = ["负责人返回的不是 JSON"]
        else:
            parsed["lead_model"] = used
            said = parsed.get("stay_free")
            stay_free = said if ask_stay_free is not None and isinstance(said, bool) else prev_stay_free
            # "size" stays with the lead's text: only the promotion below reads it
            for key in ("workflow", "promoted_from", "fresh_from", "work_preset", "codex_review", "stay_free",
                        "feedback_history", "project", "runner_prefs"):
                parsed.pop(key, None)  # decided here, never by the lead's text
            if fresh_from:
                parsed["fresh_from"] = fresh_from
            if project:
                parsed["project"] = project
                parsed["repo_change"] = wf_mod.wants_repo_change(parsed, goal)
            from_template = False
            if stay_free:
                parsed["stay_free"] = True
            elif project and parsed["repo_change"]:
                promoted, chosen, big = wf_mod.promotion(parsed, prefs, library, goal=goal, feedback=combined_feedback)
                if chosen is not None:
                    reviewed = wf_mod.effective_work_config(runners.work_config(), promoted)["codex_review"]
                    ship_note = "完成后自动审查并部署" if reviewed else "完成后自动部署"
                    entry = "/work 快速" if promoted == "fast" else "/work"
                    size_note = f"是大活（{big}），规划先让另一家模型审一遍；" if big else ""
                    progress.planning_step(team_id, "check", f"要改仓库代码，{size_note}自动切入「{entry}」，{ship_note}")
                    parsed = wf_mod.build_pipeline_plan(
                        goal, workflow="work", work_preset=promoted, project=project, feedback=combined_feedback,
                        runner_prefs=chosen, inputs=inputs, promoted_from="auto", lead_model=used, big=big)
                    from_template = True
            if all_feedbacks:
                parsed["feedback_history"] = all_feedbacks
            if prefs:
                parsed["runner_prefs"] = {**prefs, **(parsed.get("runner_prefs") or {})}
            parsed.setdefault("lead", {})
            if isinstance(parsed["lead"], dict):
                parsed["lead"]["model"] = used.get("model")
            if prefs and isinstance(parsed.get("members"), list):
                wf_mod.apply_runner_prefs(parsed["members"], prefs)
            plan, last_errors = validate_plan(parsed, parallel_cap=parallel_cap,
                                              library=None if from_template else library)
            if plan is not None:
                return finished(plan, attempt + 1)
        messages = messages + [
            {"role": "assistant", "content": text[:6000]},
            {"role": "user", "content": "这个计划不能用：" + "；".join(last_errors) + "。请改正后只输出 JSON。"},
        ]
    return {"ok": False, "error": "负责人给出的计划两次都没通过检查：" + "；".join(last_errors)}


# --- HaloWebUI's 辅助决策模型 ---------------------------------------------------------------------
# The lead writes the plan (roles, tasks, new assistants: text); a decision model HaloWebUI's user
# chose may then pick each member's executor, model and assistant from what is offered here. The
# picks come back through apply_decision and the plan is validated again like any other.

def decision_options() -> dict:
    """What a member may be given: Hermes' models and the engine families. Inside a family the
    user's order decides the runner, so each family is offered as the runner it starts on."""
    availability = runners.check()
    executors = []
    for family, chain in runners.family_orders().items():
        start = runners.family_start(family)
        executors.append({
            "name": start, "label": runners.FAMILY_LABELS[family], "note": runners.BY_NAME[start].note,
            "available": any((availability.get(n) or {}).get("available") or runners.BY_NAME[n].native for n in chain),
            "reason": (availability.get(start) or {}).get("reason") or ""})
    return {"models": hermes_models(), "executors": executors,
            "kinds": {k: runners.kind_default(k) for k in runners.KINDS}}


def apply_decision(plan: dict, picks: Any, library: Optional[dict] = None,
                   availability: Optional[dict] = None) -> tuple[Optional[dict], list[str]]:
    """The plan with the decision's picks — ``{member: {executor?, model?, assistant?}}`` — for
    what is still automatic: an executor the goal or the user named, a model the user picked, an
    assistant the user preferred and an image member's executor stay. Then validated again."""
    if not isinstance(plan, dict) or not isinstance(picks, dict):
        return None, ["决策结果格式不对"]
    plan = json.loads(json.dumps(plan))
    names = {m["model"] for m in configured_models()}
    usable = library_mod.usable(library) if library is not None else None
    for member in plan.get("members") or []:
        pick = picks.get(member.get("name")) if isinstance(member, dict) else None
        if not isinstance(pick, dict):
            continue
        executor = str(pick.get("executor") or "")
        # It picks the engine; the runner inside a family stays the user's order. A template plan's
        # division of work is fixed.
        if (executor in EXECUTORS and member.get("kind") != "image" and not plan.get("workflow")
                and member.get("executor_source") not in ("goal", "user")
                and runners.family_of(executor) != runners.family_of(member.get("executor"))):
            member.update(executor=runners.family_start(runners.family_of(executor)), executor_source="decision")
        model = str(pick.get("model") or "")
        if model in names and member.get("model_source") != "user":
            member.update(model=model, model_source="decision")
        ref = str(pick.get("assistant") or "")
        if ref and usable is not None and not member.get("assistant_preferred"):
            chosen = library_mod.choice_for(usable, ref, str(pick.get("reason") or ""))
            if chosen is not None:
                member["assistant"] = chosen
    return validate_plan(plan, availability=availability)
