"""The /work strategy: who does each step of the ``work`` workflow, with which model and effort,
what happens when they cannot, and how review findings get fixed — as configuration, so changing
the division of work never needs a code change. See ``docs/work-strategy.md`` for the contract.

Model (``~/.hermes/halo-teams-runners.json`` → ``work``, ``version: 2``):

* **Seats** (``seats``): named, reusable executor settings ``{id, label, runner, fallback, model,
  effort, on_fail}``. Empty model / effort = the runner's own default; ``on_fail`` is ``fallback``
  (walk the backups) or ``pause`` (stop and ask). Every runner is listed once in ``runners.SPECS``
  with what one run of it can be given (``runners.capabilities``).
* **Profiles**: the top level is the default ``/work``, ``presets.deep`` / ``presets.fast`` the other
  two. Each has the six switches, the five main steps (each ``{seat}`` or a custom executor), the
  finer steps (``substeps``: inherit the main step unless set), the review policy (``review``: who
  fixes what the final review finds, together or split, how many re-reviews) and the review before
  release (``audit``: reviewer, fixers; switched on by ``codex_review``). Neither sets a number of rounds:
  a review runs again after the fixes until it passes (``MAX_REVIEW_ROUNDS`` / ``AUDIT_MAX_ROUNDS`` only
  stop a loop that never converges; then nothing ships and the user decides).
* An old file (no ``version``) is converted on load (``from_legacy``): one seat per step, nothing
  else changes, so it plans exactly the teams it planned before (tests/test_work_legacy.py).

One function resolves a profile for a goal (``build``): the plan's members and tasks, the flow line,
the frozen strategy the team keeps (``deploy.py`` reads its review-before-release settings from it),
and the preview (``preview``) — /work help, the web card, Telegram and QQ all read the same result.
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import time
import tempfile
from pathlib import Path
from typing import Any, Optional

from . import lanes, runners

VERSION = 2
PROFILES = ("default", "deep", "fast")
PROFILE_LABELS = {"default": "默认工作流", "deep": "深度多模型", "fast": "快速精简"}
PROFILE_COMMANDS = {"default": "/work", "deep": "/work 深度", "fast": "/work 快速"}
FLAGS = ("plan_review", "dual_plan", "plan_approval", "ui_review", "split_dev", "codex_review")
FLAG_LABELS = {"plan_review": "规划后审阅", **dict(runners.WORK_EXTRA_FLAGS)}
MAIN_STEPS = runners.WORK_STEPS
STEP_LABELS = {m["key"]: m["label"] for m in runners.WORK_STEP_META}
SUBSTEP_META = (
    {"key": "plan_alt", "label": "第二方案", "inherits": "plan", "when": "dual_plan",
     "hint": "双方案时独立写对比方案（不看另一份）"},
    {"key": "plan_merge", "label": "摸底与方案合成", "inherits": "plan_review", "when": "dual_plan",
     "hint": "双方案时摸底现状、逐条对比两份方案合成最终规划；分拆开发且不做 UI 互审时还写后端派活单"},
    {"key": "design", "label": "设计稿", "inherits": "plan_review", "when": "ui_review",
     "hint": "UI 互审时出交互流程、界面与文案设计稿"},
    {"key": "copy_review", "label": "交互文案审稿", "inherits": "plan", "when": "ui_review",
     "hint": "UI 互审时审设计稿的交互断点、边界状态与文案"},
    {"key": "design_final", "label": "设计定稿", "inherits": "plan_review", "when": "ui_review",
     "hint": "UI 互审时取舍审稿意见定稿设计；分拆开发时还定接口与后端派活单"},
)
SUBSTEPS = tuple(m["key"] for m in SUBSTEP_META)
SUBSTEP_PARENT = {m["key"]: m["inherits"] for m in SUBSTEP_META}
SUBSTEP_LABELS = {m["key"]: m["label"] for m in SUBSTEP_META}
ON_FAIL = ("fallback", "pause")
ON_FAIL_LABELS = {"fallback": "自动切备用", "pause": "暂停问我"}
FIX_BY = ("reviewer", "author", "fixer")
FIX_BY_LABELS = {"reviewer": "审阅者直接修", "author": "原作者修", "fixer": "指定修复者"}
SPLIT = ("together", "separate")
SPLIT_LABELS = {"together": "一起修", "separate": "前后端分开修"}
# Reviews run until they pass; nobody sets a number of rounds. A review asking for fixes gets another
# round of fixes and a re-review (review_loop.py), at most this many re-reviews; still failing after
# them, nothing ships (the review gate before release reads the last verdict) and the user decides.
MAX_REVIEW_ROUNDS = 5
# The review before release likewise: review, fix, review again until it passes, at most this many.
AUDIT_MAX_ROUNDS = 5
MAX_SEATS = 24
SEAT_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")
REMEMBER_MODELS = 8
ROLE_LABELS = {
    **STEP_LABELS, **SUBSTEP_LABELS,
    "fix": "修复", "fix_frontend": "前端修复",
    "audit": "交付前独立审查", "audit_fix": "独立审查后修复", "audit_fix_frontend": "独立审查后修前端",
    "release_fix": "发布失败自动修复",  # release_repair.STEP: a task added after a release failed
    "merge": "合并并行改动",  # lanes.STEP: a task added when backend and frontend run side by side
}
# One seat per main step when an old file is converted (and in the built-in defaults).
LEGACY_SEATS = {"plan": ("planner", "规划席"), "plan_review": ("plan_reviewer", "规划审阅席"),
                "dev": ("backend", "后端席"), "frontend": ("frontend", "前端席"), "review": ("reviewer", "审阅席")}
AUDITOR = {"id": "auditor", "label": "独立审查席", "runner": "codex", "fallback": [], "model": "", "effort": "",
           "on_fail": "fallback"}
# The old wording the user asked to rename (「Codex 审查」 → 交付前独立审查): legacy_wording maps it back.
_AUDIT_FLOW_RE = re.compile(r"交付前独立审查（[Cc]odex，(?:最多 2 轮|审到通过为止)）")
LEGACY_AUDIT_WORDS = "Codex 2 轮审查"
REVIEW_VERDICT_RULE = (
    "交付给看板的完整结果必须包含独立的审阅结论行，本轮无需修复时也要写。"
    "使用 `RESULT:` 协议时，把结论写在 `RESULT:` 下一行，再写交接。"
    "直接交付审阅报告时，把结论写在最终回答的第一行。"
    "调用 `kanban_complete` 时，把结论写在 `result` 的第一行。"
    "结论行只写纯文本 `结论：通过`（没有必修问题，或都已修好且受影响的测试通过）或 "
    "`结论：需要修复`（仍有必修问题或验证未通过）。说明另起行。"
    "自动发布读取看板结果，缺少有效结论会跳过自动部署。"
)
# Product scoping before planning (the rules live in one skill; the plan steps only point at it).
PRODUCT_SPEC = "~/.hermes/skills/software-development/product-spec/SKILL.md"
SCOPING_RULE = (
    f"动笔前先读 `{PRODUCT_SPEC}`，判断需求类型（新功能 / 优化 / BUG / 重构 / 小改）并只套对应骨架，篇幅和需求成正比；"
    "用户点名要的功能不得自行降级、推迟或删掉，确实要裁先按 `QUESTION:` 协议问。\n"
)
# What every code review checks besides correctness: the scope the plan fixed and its failure paths.
REVIEW_SCOPE = ("范围（是否做了规划写明不做或需求没要求的事、是否漏掉用户点名的功能）、失败与边界路径是否按规划落地、"
                "改到 HaloWebUI / Hermes 功能时相关入口（工作台、对话、TG / QQ 机器人）是否都方便用、"
                "改动文件能否通过项目 CI 的静态检查（lint / 类型检查，必要时对改动文件跑一下）、")
# Tests passing is not CI passing: a /work team once shipped a reviewed change that failed CI on
# ESLint alone. Whoever writes code checks the changed files the way CI will.
STATIC_GATE = ("测试通过后，再对改动过的文件跑项目 CI 会查的静态检查（按仓库 AGENTS.md / CI 配置，例如 ESLint、"
               "`ruff check`、`svelte-check` 或类型检查；只查改动文件，不做整站构建），有报错先修掉，并写进回执。")


class StrategyError(ValueError):
    """A configuration that cannot be saved (Chinese message naming the profile and step)."""


def legacy_wording(text: str) -> str:
    """*text* with the default review-before-release phrase put back the way the old code wrote it
    (only for the regression test against plans frozen before the rename)."""
    return _AUDIT_FLOW_RE.sub(LEGACY_AUDIT_WORDS, str(text or ""))


# --- normalization ---------------------------------------------------------------------------------

def _scope(*parts: str) -> str:
    return " · ".join(p for p in parts if p)


def _fail(scope: str, message: str) -> StrategyError:
    return StrategyError(f"{scope}：{message}" if scope else message)


def _settings(raw: Any, scope: str, *, strict: bool, default: Optional[dict] = None) -> Optional[dict]:
    """{runner, fallback, model, effort, on_fail} from *raw*; None when unusable (lenient)."""
    default = default or {}
    raw = raw if isinstance(raw, dict) else {}
    runner = raw.get("runner")
    if not isinstance(runner, str) or runner not in runners.BY_NAME:
        if strict:
            raise _fail(scope, f"执行器「{runner or '(空)'}」不受支持（可选：{'、'.join(runners.NAMES)}）")
        runner = default.get("runner")
        if runner not in runners.BY_NAME:
            return None
    fallback = raw.get("fallback", default.get("fallback") or [])
    if not isinstance(fallback, list):
        if strict:
            raise _fail(scope, "备用执行器必须是列表")
        fallback = list(default.get("fallback") or [])
    chain = [n for n in runners._known_runners(fallback) if n != runner]
    if strict and len(chain) != len(fallback):
        raise _fail(scope, "备用执行器只能是有效且互不重复的执行器，不能包含首选执行器")
    model = str(raw.get("model") or "").strip()
    effort = str(raw.get("effort") or "").strip().lower()
    problem = runners.settings_error(runner, model, effort)
    if problem:
        if strict:
            raise _fail(scope, problem)
        model = model if not runners.settings_error(runner, model, "") else ""
        effort = effort if not runners.settings_error(runner, "", effort) else ""
    on_fail = raw.get("on_fail") or "fallback"
    if on_fail not in ON_FAIL:
        if strict:
            raise _fail(scope, "执行器不可用时只能「自动切备用」（fallback）或「暂停问我」（pause）")
        on_fail = "fallback"
    return {"runner": runner, "fallback": chain, "model": model, "effort": effort, "on_fail": on_fail}


def _seat(raw: Any, index: int, *, strict: bool) -> Optional[dict]:
    if not isinstance(raw, dict):
        if strict:
            raise _fail(f"第 {index} 个席位", "格式不对")
        return None
    sid = str(raw.get("id") or "").strip()
    label = re.sub(r"\s+", " ", str(raw.get("label") or "")).strip()
    scope = f"席位「{label or sid or index}」"
    if not SEAT_ID_RE.match(sid):
        if strict:
            raise _fail(scope, "id 只能用小写字母开头的字母、数字、- 和 _（最多 32 个字符）")
        return None
    if not label or len(label) > 20:
        if strict:
            raise _fail(scope, "名称不能为空，最多 20 个字")
        label = label[:20] or sid
    settings = _settings(raw, scope, strict=strict)
    if settings is None:
        return None
    return {"id": sid, "label": label, **settings}


def _ref(raw: Any, scope: str, seats: dict, *, strict: bool, optional: bool = False,
         default: Optional[dict] = None) -> Optional[dict]:
    """A step's executor: ``{"seat": id}`` or a custom ``{"seat": None, runner, …}``. ``optional``:
    None / {} / ``{"inherit": true}`` mean "inherit" (finer steps, fixers)."""
    if optional and (raw is None or raw == {} or (isinstance(raw, dict) and raw.get("inherit") is True)):
        return None
    if isinstance(raw, dict) and raw.get("seat"):
        sid = str(raw["seat"])
        if sid in seats:
            return {"seat": sid}
        if strict:
            raise _fail(scope, f"引用的席位「{sid}」不存在")
        custom = _settings(raw, scope, strict=False)
        return {"seat": None, **custom} if custom else (copy.deepcopy(default) if default else None)
    if strict and not isinstance(raw, dict):
        raise _fail(scope, "请选择一个席位或自定义执行器")
    custom = _settings(raw, scope, strict=strict, default=_ref_settings(default, seats) if default else None)
    if custom is None:
        return copy.deepcopy(default) if default else None
    return {"seat": None, **custom}


def _ref_settings(ref: Optional[dict], seats: dict) -> Optional[dict]:
    if not ref:
        return None
    if ref.get("seat"):
        seat = seats.get(ref["seat"])
        return {k: seat[k] for k in ("runner", "fallback", "model", "effort", "on_fail")} if seat else None
    return {k: ref[k] for k in ("runner", "fallback", "model", "effort", "on_fail")}


def _choice(raw: Any, choices: tuple, default: str, scope: str, labels: dict, *, strict: bool) -> str:
    if raw not in choices:
        if strict and raw is not None:
            raise _fail(scope, "只能是 " + " / ".join(f"{labels[c]}（{c}）" for c in choices))
        return default
    return raw


def _profile(raw: Any, base: dict, seats: dict, label: str, *, strict: bool) -> dict:
    """One profile from *raw*, missing parts from *base* (the built-in profile)."""
    if strict and not isinstance(raw, dict):
        raise _fail(label, "配置必须是对象")
    raw = raw if isinstance(raw, dict) else {}
    out: dict = {}
    for flag in FLAGS:
        value = raw.get(flag, base[flag])
        if not isinstance(value, bool):
            if strict:
                raise _fail(label, f"{FLAG_LABELS[flag]}开关必须为布尔值")
            value = bool(base[flag])
        out[flag] = value
    steps = raw.get("steps") if isinstance(raw.get("steps"), dict) else {}
    if strict and (not isinstance(raw.get("steps"), dict) or set(steps) != set(MAIN_STEPS)):
        raise _fail(label, "请提供规划、规划审阅、后端/全栈开发、前端开发、审阅修复五个环节的配置")
    out["steps"] = {key: _ref(steps.get(key), _scope(label, STEP_LABELS[key]), seats, strict=strict,
                              default=base["steps"][key]) for key in MAIN_STEPS}
    subs = raw.get("substeps") if isinstance(raw.get("substeps"), dict) else {}
    if strict and "substeps" in raw and not isinstance(raw.get("substeps"), dict):
        raise _fail(label, "细分环节（substeps）必须是对象")
    out["substeps"] = {key: _ref(subs.get(key), _scope(label, SUBSTEP_LABELS[key]), seats, strict=strict,
                                 optional=True) for key in SUBSTEPS}
    review_raw = raw.get("review") if isinstance(raw.get("review"), dict) else {}
    if strict and "review" in raw and not isinstance(raw.get("review"), dict):
        raise _fail(label, "审修策略（review）必须是对象")
    rbase = base["review"]
    rscope = _scope(label, "审修策略")
    review = {
        "fix_by": _choice(review_raw.get("fix_by", rbase["fix_by"]), FIX_BY, rbase["fix_by"],
                          _scope(rscope, "审出问题谁来修"), FIX_BY_LABELS, strict=strict),
        "split": _choice(review_raw.get("split", rbase["split"]), SPLIT, rbase["split"],
                         _scope(rscope, "前后端"), SPLIT_LABELS, strict=strict),
        "fixer": _ref(review_raw.get("fixer"), _scope(rscope, "修复者"), seats, strict=strict, optional=True),
        "fixer_frontend": _ref(review_raw.get("fixer_frontend"), _scope(rscope, "前端修复者"), seats, strict=strict,
                               optional=True),
    }
    if review["fix_by"] == "fixer" and review["fixer"] is None:
        if strict:
            raise _fail(_scope(rscope, "修复者"), "选了「指定修复者」就要选一个席位或自定义执行器")
        review["fix_by"] = "reviewer"
    out["review"] = review
    audit_raw = raw.get("audit") if isinstance(raw.get("audit"), dict) else {}
    if strict and "audit" in raw and not isinstance(raw.get("audit"), dict):
        raise _fail(label, "交付前独立审查（audit）必须是对象")
    abase = base["audit"]
    ascope = _scope(label, "交付前独立审查")
    audit = {
        "reviewer": _ref(audit_raw.get("reviewer", abase["reviewer"]), _scope(ascope, "审查者"), seats, strict=strict,
                         default=abase["reviewer"]),
        "fixer": _ref(audit_raw.get("fixer"), _scope(ascope, "修复者"), seats, strict=strict, optional=True),
        "fixer_frontend": _ref(audit_raw.get("fixer_frontend"), _scope(ascope, "前端修复者"), seats, strict=strict,
                               optional=True),
        "split": _choice(audit_raw.get("split", abase["split"]), SPLIT, abase["split"], _scope(ascope, "前后端"),
                         SPLIT_LABELS, strict=strict),
    }
    out["audit"] = audit
    if strict:
        _check_pipeline_refs(out, seats, label)
    return out


def _check_pipeline_refs(profile: dict, seats: dict, label: str) -> None:
    """The review before release and its fixes run inside the release pipeline: only runners that
    are processes it can wait on (not Hermes) and, for the reviewer, ones that can review."""
    ascope = _scope(label, "交付前独立审查")
    checks = [("审查者", profile["audit"]["reviewer"], True), ("修复者", profile["audit"]["fixer"], False),
              ("前端修复者", profile["audit"]["fixer_frontend"], False)]
    for what, ref, reviews in checks:
        settings = _ref_settings(ref, seats)
        if not settings:
            continue
        for name in [settings["runner"], *settings["fallback"]]:
            spec = runners.BY_NAME[name]
            if spec.native or (reviews and not spec.audit):
                raise _fail(_scope(ascope, what), f"{spec.label} 不能在发布流水线里{'审查' if reviews else '修复'}"
                                                   f"（{runners.audit_note(spec)}），请换一个外部执行器")


def _builtin_review() -> dict:
    return {"fix_by": "reviewer", "split": "together", "fixer": None, "fixer_frontend": None}


def _builtin_audit() -> dict:
    return {"reviewer": {"seat": AUDITOR["id"]}, "fixer": None, "fixer_frontend": None, "split": "together"}


def from_legacy(cfg: Optional[dict] = None) -> dict:
    """The strategy an old ``work`` config (flags + ``steps`` {runner, fallback} + ``presets``) means:
    one seat per step of the default profile, a deep / fast step that differs gets a seat of its own;
    finer steps inherit, the reviewer fixes, the review before release stays Codex (until it passes) with the
    Claude family fixing. ``cfg`` None = the saved legacy view (``runners.work_config``)."""
    from .workflow import effective_work_config

    cfg = runners.work_config() if cfg is None else cfg
    seats: list[dict] = []
    by_step: dict[str, str] = {}
    base = effective_work_config(cfg, "")
    for key in MAIN_STEPS:
        sid, label = LEGACY_SEATS[key]
        step = base["steps"][key]
        seats.append({"id": sid, "label": label, "runner": step["runner"], "fallback": list(step["fallback"]),
                      "model": "", "effort": "", "on_fail": "fallback"})
        by_step[key] = sid
    seats.append(dict(AUDITOR, fallback=[]))
    seat_map = {s["id"]: s for s in seats}
    profiles: dict[str, dict] = {}
    for profile in PROFILES:
        eff = effective_work_config(cfg, "" if profile == "default" else profile)
        steps: dict[str, dict] = {}
        for key in MAIN_STEPS:
            step = eff["steps"][key]
            sid = by_step[key]
            seat = seat_map[sid]
            if seat["runner"] != step["runner"] or seat["fallback"] != list(step["fallback"]):
                sid = f"{by_step[key]}_{profile}"
                if sid not in seat_map:
                    seat_map[sid] = {"id": sid, "label": f"{PROFILE_LABELS[profile][:2]} · {LEGACY_SEATS[key][1]}",
                                     "runner": step["runner"], "fallback": list(step["fallback"]),
                                     "model": "", "effort": "", "on_fail": "fallback"}
                    seats.append(seat_map[sid])
            steps[key] = {"seat": sid}
        profiles[profile] = {**{flag: bool(eff[flag]) for flag in FLAGS}, "steps": steps,
                             "substeps": {key: None for key in SUBSTEPS}, "review": _builtin_review(),
                             "audit": _builtin_audit()}
    return {"version": VERSION, "seats": seats, "profiles": profiles}


def defaults() -> dict:
    return from_legacy(copy.deepcopy(runners.DEFAULT_WORK_CONFIG))


def normalize(raw: Any, *, strict: bool = False) -> dict:
    """A version-2 ``work`` value (file or API: default profile at the top level, ``presets.deep`` /
    ``presets.fast``) → the canonical strategy {version, seats, profiles}. ``strict``: refuse anything
    invalid with a Chinese message naming where; otherwise fall back to the built-in values."""
    if strict and not isinstance(raw, dict):
        raise StrategyError("配置必须是对象")
    raw = raw if isinstance(raw, dict) else {}
    builtin = defaults()
    seats_in = raw.get("seats")
    if strict and not isinstance(seats_in, list):
        raise StrategyError("seats（席位）必须是列表")
    seats_in = seats_in if isinstance(seats_in, list) else builtin["seats"]
    if strict and len(seats_in) > MAX_SEATS:
        raise StrategyError(f"席位最多 {MAX_SEATS} 个")
    seats: dict[str, dict] = {}
    labels: set[str] = set()
    for index, entry in enumerate(seats_in[:MAX_SEATS], 1):
        seat = _seat(entry, index, strict=strict)
        if seat is None:
            continue
        if seat["id"] in seats or seat["label"] in labels:
            if strict:
                raise _fail(f"席位「{seat['label']}」", "id 和名称都不能和别的席位重复")
            continue
        seats[seat["id"]] = seat
        labels.add(seat["label"])
    presets = raw.get("presets") if isinstance(raw.get("presets"), dict) else {}
    if strict and (not isinstance(raw.get("presets"), dict) or set(presets) != {"deep", "fast"}):
        raise StrategyError("presets 必须包含深度（deep）和快速（fast）两档配置")
    builtin_seats = seats_of(builtin)
    profiles = {}
    for profile in PROFILES:
        source = raw if profile == "default" else presets.get(profile)
        base = _materialize(builtin["profiles"][profile], seats, builtin_seats)
        profiles[profile] = _profile(source, base, seats, PROFILE_LABELS[profile], strict=strict)
    return {"version": VERSION, "seats": list(seats.values()), "profiles": profiles}


def _materialize(profile: dict, seats: dict, builtin_seats: dict) -> dict:
    """*profile* (built-in) with every reference to a seat this config does not have turned into a
    custom executor with that built-in seat's settings: what a missing part falls back to."""
    out = copy.deepcopy(profile)

    def fix(ref: Optional[dict]) -> Optional[dict]:
        if ref and ref.get("seat") and ref["seat"] not in seats:
            return {"seat": None, **_ref_settings(ref, builtin_seats)}
        return ref

    out["steps"] = {k: fix(v) for k, v in out["steps"].items()}
    out["audit"]["reviewer"] = fix(out["audit"]["reviewer"])
    return out


def is_v2(raw: Any) -> bool:
    return isinstance(raw, dict) and raw.get("version") == VERSION


def load() -> dict:
    """The strategy new teams are planned with: the saved version-2 config, else the old config
    converted (an old file is never rewritten just by reading it)."""
    raw = runners.overrides().get("work")
    if is_v2(raw):
        return normalize(raw)
    return from_legacy()


# --- views -------------------------------------------------------------------------------------------

def seats_of(strategy: dict) -> dict[str, dict]:
    return {s["id"]: s for s in strategy["seats"]}


def expand(ref: Optional[dict], seats: dict) -> Optional[dict]:
    """A step's executor as the API and the file show it: ``seat`` (id or null) plus the settings it
    resolves to (a seat's own; old readers use ``runner`` / ``fallback``)."""
    if ref is None:
        return None
    settings = _ref_settings(ref, seats)
    if settings is None:
        return None
    return {"seat": ref.get("seat") or None, **copy.deepcopy(settings)}


def _external_profile(profile: dict, seats: dict) -> dict:
    return {
        **{flag: profile[flag] for flag in FLAGS},
        "steps": {key: expand(profile["steps"][key], seats) for key in MAIN_STEPS},
        "substeps": {key: expand(profile["substeps"][key], seats) for key in SUBSTEPS},
        "review": {**{k: profile["review"][k] for k in ("fix_by", "split")},
                   "fixer": expand(profile["review"]["fixer"], seats),
                   "fixer_frontend": expand(profile["review"]["fixer_frontend"], seats)},
        "audit": {"reviewer": expand(profile["audit"]["reviewer"], seats),
                  "fixer": expand(profile["audit"]["fixer"], seats),
                  "fixer_frontend": expand(profile["audit"]["fixer_frontend"], seats),
                  "split": profile["audit"]["split"]},
    }


def external(strategy: dict) -> dict:
    """The canonical strategy as stored in the file and sent over the API."""
    seats = seats_of(strategy)
    out = {"version": VERSION, "seats": copy.deepcopy(strategy["seats"]),
           **_external_profile(strategy["profiles"]["default"], seats)}
    out["presets"] = {p: _external_profile(strategy["profiles"][p], seats) for p in ("deep", "fast")}
    return out


def legacy_view(strategy: dict) -> dict:
    """The old shape (flags + ``steps`` {runner, fallback} + ``presets``) — what ``runners.work_config``
    returns, the old settings page edits and older code reads."""
    seats = seats_of(strategy)

    def profile_view(profile: dict) -> dict:
        steps = {}
        for key in MAIN_STEPS:
            settings = _ref_settings(profile["steps"][key], seats)
            steps[key] = {"runner": settings["runner"], "fallback": list(settings["fallback"])}
        return {**{flag: profile[flag] for flag in FLAGS}, "steps": steps}

    out = profile_view(strategy["profiles"]["default"])
    out["presets"] = {p: profile_view(strategy["profiles"][p]) for p in ("deep", "fast")}
    return out


def seat_usage(strategy: dict) -> dict[str, list[str]]:
    """{seat id: ["默认工作流 · 规划 / 方案顾问", …]} — where each seat is used."""
    usage: dict[str, list[str]] = {s["id"]: [] for s in strategy["seats"]}
    for profile_key in PROFILES:
        profile = strategy["profiles"][profile_key]
        label = PROFILE_LABELS[profile_key]
        refs = [(STEP_LABELS[k], profile["steps"][k]) for k in MAIN_STEPS]
        refs += [(SUBSTEP_LABELS[k], profile["substeps"][k]) for k in SUBSTEPS]
        refs += [("审修策略 · 修复者", profile["review"]["fixer"]),
                 ("审修策略 · 前端修复者", profile["review"]["fixer_frontend"]),
                 ("交付前独立审查 · 审查者", profile["audit"]["reviewer"]),
                 ("交付前独立审查 · 修复者", profile["audit"]["fixer"]),
                 ("交付前独立审查 · 前端修复者", profile["audit"]["fixer_frontend"])]
        for where, ref in refs:
            if ref and ref.get("seat") in usage:
                usage[ref["seat"]].append(_scope(label, where))
    return usage


def _raw_refs(raw: dict) -> list[tuple[str, Any]]:
    """Every (where, ref) of a raw version-2 payload, for the deleted-seat check."""
    out = []
    for profile_key in PROFILES:
        source = raw if profile_key == "default" else ((raw.get("presets") or {}).get(profile_key) or {})
        if not isinstance(source, dict):
            continue
        label = PROFILE_LABELS[profile_key]
        for key in MAIN_STEPS:
            out.append((_scope(label, STEP_LABELS[key]), ((source.get("steps") or {}) if isinstance(source.get("steps"), dict) else {}).get(key)))
        subs = source.get("substeps") if isinstance(source.get("substeps"), dict) else {}
        for key in SUBSTEPS:
            out.append((_scope(label, SUBSTEP_LABELS[key]), subs.get(key)))
        review = source.get("review") if isinstance(source.get("review"), dict) else {}
        audit = source.get("audit") if isinstance(source.get("audit"), dict) else {}
        out += [(_scope(label, "审修策略 · 修复者"), review.get("fixer")),
                (_scope(label, "审修策略 · 前端修复者"), review.get("fixer_frontend")),
                (_scope(label, "交付前独立审查 · 审查者"), audit.get("reviewer")),
                (_scope(label, "交付前独立审查 · 修复者"), audit.get("fixer")),
                (_scope(label, "交付前独立审查 · 前端修复者"), audit.get("fixer_frontend"))]
    return out


def check_deleted_seats(raw: dict, saved: dict) -> None:
    """A seat the saved config had that the new one drops while steps still point at it: refuse,
    naming where it is used (a seat cannot be deleted while in use)."""
    kept = {str(s.get("id")) for s in raw.get("seats") or [] if isinstance(s, dict)}
    saved_labels = {s["id"]: s["label"] for s in saved["seats"]}
    gone: dict[str, list[str]] = {}
    for where, ref in _raw_refs(raw):
        if isinstance(ref, dict) and ref.get("seat") and str(ref["seat"]) not in kept and str(ref["seat"]) in saved_labels:
            gone.setdefault(str(ref["seat"]), []).append(where)
    for sid, places in gone.items():
        raise StrategyError(f"席位「{saved_labels[sid]}」还在被使用：{'、'.join(places[:6])}"
                            + (f" 等 {len(places)} 处" if len(places) > 6 else "")
                            + "；先把这些环节换成别的席位或自定义，再删除它")


# --- who does what -----------------------------------------------------------------------------------

def _actor(ref: Optional[dict], seats: dict, *, source_if_none: str = "inherit") -> Optional[dict]:
    settings = _ref_settings(ref, seats)
    if settings is None:
        return None
    seat = seats.get(ref.get("seat")) if ref and ref.get("seat") else None
    return {**copy.deepcopy(settings), "seat": seat["id"] if seat else None,
            "seat_label": seat["label"] if seat else "", "source": "seat" if seat else "custom"}


def actor_key(actor: dict) -> tuple:
    return (actor["runner"], tuple(actor["fallback"]), actor["model"], actor["effort"], actor["on_fail"])


def roles(strategy: dict, profile_key: str) -> dict[str, dict]:
    """Every role of a profile with the executor it resolves to: main steps, finer steps (inherited
    or their own), the fixers of the review policy and the review before release."""
    seats = seats_of(strategy)
    profile = strategy["profiles"][profile_key]
    out: dict[str, dict] = {}
    for key in MAIN_STEPS:
        out[key] = {**_actor(profile["steps"][key], seats), "inherits": None}
    for key in SUBSTEPS:
        own = _actor(profile["substeps"][key], seats)
        parent = SUBSTEP_PARENT[key]
        out[key] = {**own, "inherits": None} if own else {**out[parent], "inherits": parent, "source": "inherit"}
    review = profile["review"]
    if review["fix_by"] == "fixer":
        fix = _actor(review["fixer"], seats)
        out["fix"] = {**fix, "inherits": None}
        fe = _actor(review["fixer_frontend"], seats)
        out["fix_frontend"] = {**fe, "inherits": None} if fe else {**fix, "inherits": "fix", "source": "inherit"}
    elif review["fix_by"] == "author":
        out["fix"] = {**out["dev"], "inherits": "dev", "source": "author"}
        out["fix_frontend"] = {**out["frontend"], "inherits": "frontend", "source": "author"}
    audit = profile["audit"]
    out["audit"] = {**_actor(audit["reviewer"], seats), "inherits": None}
    afix = _actor(audit["fixer"], seats)
    out["audit_fix"] = ({**afix, "inherits": None} if afix else
                        {"runner": runners.family_start("claude"), "fallback": [], "model": "", "effort": "",
                         "on_fail": "fallback", "seat": None, "seat_label": "", "source": "auto", "auto": "claude",
                         "inherits": None})
    afe = _actor(audit["fixer_frontend"], seats)
    out["audit_fix_frontend"] = ({**afe, "inherits": None} if afe else
                                 {**out["audit_fix"], "inherits": "audit_fix",
                                  "source": "auto" if out["audit_fix"].get("auto") else "inherit"})
    return out


# --- the plan of one /work run ----------------------------------------------------------------------

# Member names say the job, never a runner: the strategy decides who runs each step.
MAIN_MEMBERS = {"plan": "planner", "plan_review": "plan-reviewer", "dev": "developer",
                "frontend": "frontend-dev", "review": "reviewer"}
OWN_MEMBERS = {"plan_alt": "alt-planner", "plan_merge": "plan-lead", "design": "designer",
               "copy_review": "copy-reviewer", "design_final": "design-lead", "fix": "fixer", "fix_frontend": "fe-fixer"}
MEMBER_ORDER = ("planner", "alt-planner", "copy-reviewer", "plan-reviewer", "plan-lead", "designer", "design-lead",
                "developer", "fixer", "frontend-dev", "fe-fixer", "reviewer")
RUNNER_TAGS = {"offiagy": "AGY", "officlaude": "Claude", "codex": "Codex", "hermes": "Hermes"}
FLOW_NAMES = {"codex": "Codex", "hermes": "Hermes"}


def locked_runner(actor: dict, prefs: dict) -> str:
    """The runner a command named for this actor's family (``/work cchclaude …``): it replaces the
    actor's runner and never falls back."""
    return str(prefs.get(runners.family_of(actor["runner"])) or "")


def flow_label(actor: dict, prefs: dict) -> str:
    """「offiagy（不行换 agy）」「codex·gpt-6.2 (xhigh)」「cchclaude」 (named in the command)."""
    chosen = locked_runner(actor, prefs)
    if chosen:
        return chosen
    runner = actor["runner"]
    label = FLOW_NAMES.get(runner, runner)
    if actor.get("model"):
        label += "·" + actor["model"]
    label = runners.with_effort(label, actor.get("effort") or "")
    fallback = actor.get("fallback") or []
    if actor.get("on_fail") == "pause":
        return f"{label}（不行就暂停问你）"
    if len(fallback) == 1:
        return f"{label}（不行换 {fallback[0]}）"
    if fallback:
        return f"{label}（不行依次换 {'、'.join(fallback)}）"
    return label


def short_label(actor: dict, prefs: dict) -> str:
    """The executor alone (no backups): for the review-before-release line."""
    chosen = locked_runner(actor, prefs)
    if chosen:
        return chosen
    label = FLOW_NAMES.get(actor["runner"], actor["runner"])
    if actor.get("model"):
        label += "·" + actor["model"]
    return runners.with_effort(label, actor.get("effort") or "")


def _member_text(name: str, *, dual: bool, split: bool, fix_by: str, rounds: int,
                 read_only: bool = False) -> tuple[str, str, str]:
    """(role, kind, focus) of a /work member."""
    if name == "planner":
        if read_only:
            return "分析", "ui", "读代码与现状，给出结论与依据"
        return ("方案顾问" if dual else "规划", "ui",
                "独立出对比方案并审阅交互与文案" if dual else "读代码与现状，出实现规划、文件边界、验收标准与测试命令")
    if name == "plan-reviewer":
        if read_only:
            return "结论核查", "code", "对照代码核查分析结论并定稿"
        return ("主控规划" if dual else "规划审阅", "code", "摸底、独立出方案、逐条对比合成与设计定稿" if dual else "核查并定稿实施规划")
    if name == "developer":
        return ("后端开发" if split else "开发", "codex",
                "按派活单完成成块后端代码与单元测试并交回执" if split else "按规划完成前后端代码与测试，交开发回执")
    if name == "frontend-dev":
        return "前端开发", "ui", "读后端改动与回执，按规划与设计稿完成前端实现、联调与前端测试并交回执"
    if name == "reviewer":
        if fix_by == "reviewer":
            return ("审阅修复", "code",
                    "审阅前后端全部改动、直接修掉发现的问题并跑受影响测试" if split else "审阅开发改动、直接修掉发现的问题并跑测试")
        return "审阅", "code", "审阅全部改动、写问题清单" + ("并复审修复结果" if rounds else "交给修复者")
    return {
        "alt-planner": ("第二方案", "ui", "独立写一份对比方案（不看另一份）"),
        "plan-lead": ("摸底与合成", "code", "摸底现状、逐条对比两份方案合成最终规划"),
        "designer": ("设计稿", "code", "出交互流程、界面布局、状态反馈与文案设计稿"),
        "copy-reviewer": ("交互文案审稿", "ui", "审设计稿的交互断点、边界状态与文案"),
        "design-lead": ("设计定稿", "code", "取舍审稿意见定稿设计" + ("，定接口与后端派活单" if split else "")),
        "fixer": ("修复", "code", "按审阅问题清单修复并跑受影响测试"),
        "fe-fixer": ("前端修复", "ui", "按审阅问题清单修前端问题并跑前端测试"),
    }[name]


def member_spec(name: str, role: str, kind: str, focus: str, actor: dict, prefs: dict) -> dict:
    """A /work member: starts on the actor's runner (or the runner the command named for its family:
    no fallback then), walks its backups unless it pauses, runs with its own model / effort."""
    runner = actor["runner"]
    chain = [runner] if actor.get("on_fail") == "pause" else [runner, *actor["fallback"]]
    chosen = locked_runner(actor, prefs)
    entry: dict[str, Any] = {"name": name, "role": role, "kind": kind, "focus": focus, "assistant": None,
                             "executor": chosen or runner, "executor_source": "user" if chosen else "auto",
                             "default_chain": chain}
    if not chosen:
        entry["fallback_chain"] = list(chain)
    if (not chosen or chosen == runner) and (actor.get("model") or actor.get("effort")):
        entry["runner_settings"] = {runner: {k: actor[k] for k in ("model", "effort") if actor.get(k)}}
        if runner == "hermes" and actor.get("model"):
            entry.update(model=actor["model"], model_source="user")
    if actor.get("on_fail") == "pause" and not chosen:
        entry["on_fail"] = "pause"
        entry["backup"] = list(actor["fallback"])
    return entry


def role_brief(role: str, actor: dict, prefs: dict, member: Optional[str] = None) -> dict:
    locked = locked_runner(actor, prefs)
    out = {"key": role, "label": ROLE_LABELS.get(role, role), "runner": actor["runner"],
           "fallback": list(actor["fallback"]), "model": actor["model"], "effort": actor["effort"],
           "on_fail": actor["on_fail"], "seat": actor.get("seat"), "seat_label": actor.get("seat_label") or "",
           "source": actor.get("source") or "custom", "inherits": actor.get("inherits"),
           "locked": locked, "executor": locked or actor["runner"], "member": member}
    if actor.get("auto"):
        out["auto"] = actor["auto"]
    return out


def review_text(review: dict, fixer: str, split_fix: bool) -> str:
    """「审阅者直接修」「原作者修 · 前后端分开修 · 复审到通过为止」「codex 修 · 一起修 · 复审到通过为止」."""
    if review["fix_by"] == "reviewer":
        return FIX_BY_LABELS["reviewer"]
    who = FIX_BY_LABELS["author"] if review["fix_by"] == "author" else f"{fixer} 修"
    split = SPLIT_LABELS["separate"] if split_fix else SPLIT_LABELS["together"]
    return " · ".join((who, split, REREVIEW_TEXT))


REREVIEW_TEXT = "复审到通过为止"


def ship_tail(role_map: dict, prefs: dict, work_codex_review: bool) -> str:
    """How a task that may be the last before release ends: no push / merge / deploy, the pipeline does."""
    audit_actor = role_map["audit"]
    who = locked_runner(audit_actor, prefs) or audit_actor["runner"]
    audit_name = "Codex" if who == "codex" else who
    return (f"不要 git push、不要合并主分支、不要部署（后续由交付流水线自动执行 {audit_name} 独立审查并上线）。"
            if work_codex_review
            else "不要 push、不要合并主分支、不要部署——提交、推送、部署和清理由后面的发布流水线自动完成。")


def build(strategy: dict, preset: str = "", *, prefs: Optional[dict] = None, backend_only: bool = False,
          skip_design: bool = False, ctx_tail: str = "", read_only: bool = False) -> dict:
    """The /work plan of *preset* for one goal: ``members`` and ``tasks`` (each task with its ``step``),
    the ``flow`` line, ``codex_review`` (the review before release is on) and the frozen ``strategy``
    the team keeps. Pure: no model call, no availability probe."""
    profile_key = preset if preset in ("deep", "fast") else "default"
    profile = strategy["profiles"][profile_key]
    prefs = dict(prefs or {})
    role_map = roles(strategy, profile_key)
    dual_plan, plan_review_on, plan_approval = profile["dual_plan"], profile["plan_review"], profile["plan_approval"]
    ui_review_on = profile["ui_review"] and not skip_design
    split_dev = profile["split_dev"]
    need_frontend = split_dev and not backend_only
    work_codex_review = not read_only and bool(profile["codex_review"])
    review = profile["review"]
    fix_by = review["fix_by"]
    rounds = MAX_REVIEW_ROUNDS if fix_by != "reviewer" else 0  # re-reviews, at most (see review_loop.py)
    split_fix = fix_by != "reviewer" and review["split"] == "separate" and need_frontend

    member_of: dict[str, str] = dict(MAIN_MEMBERS)
    for key in SUBSTEPS:
        parent = SUBSTEP_PARENT[key]
        member_of[key] = member_of[parent] if actor_key(role_map[key]) == actor_key(role_map[parent]) else OWN_MEMBERS[key]
    if fix_by == "author":
        member_of["fix"] = MAIN_MEMBERS["dev"]
        member_of["fix_frontend"] = MAIN_MEMBERS["frontend"] if need_frontend else MAIN_MEMBERS["dev"]
    elif fix_by == "fixer":
        member_of["fix"] = (MAIN_MEMBERS["dev"] if actor_key(role_map["fix"]) == actor_key(role_map["dev"])
                            else OWN_MEMBERS["fix"])
        if need_frontend and actor_key(role_map["fix_frontend"]) == actor_key(role_map["frontend"]):
            member_of["fix_frontend"] = MAIN_MEMBERS["frontend"]
        elif actor_key(role_map["fix_frontend"]) == actor_key(role_map["fix"]):
            member_of["fix_frontend"] = member_of["fix"]
        else:
            member_of["fix_frontend"] = OWN_MEMBERS["fix_frontend"]
    home_role = {}
    for role, name in member_of.items():
        home_role.setdefault(name, role)
    for role in (*MAIN_STEPS, *SUBSTEPS, "fix", "fix_frontend"):  # a member's own role decides its executor
        if role in member_of and (MAIN_MEMBERS.get(role) == member_of[role] or OWN_MEMBERS.get(role) == member_of[role]):
            home_role[member_of[role]] = role

    tasks: list[dict[str, Any]] = []
    used: list[str] = []

    def member(role: str) -> str:
        name = member_of[role]
        if name not in used:
            used.append(name)
        return name

    labels: dict[str, str] = {}

    def label(role: str) -> str:
        name = member_of[role]
        if name not in labels:
            actor = role_map[home_role[name]]
            executor = locked_runner(actor, prefs) or actor["runner"]
            labels[name] = RUNNER_TAGS.get(executor, executor)
        return labels[name]

    def add_task(title: str, role: str, depends_on: list[str], description: str) -> str:
        key = f"T{len(tasks) + 1}"
        tasks.append({"key": key, "title": title, "member": member(role), "depends_on": list(depends_on),
                      "description": description, "step": role})
        return key

    def finish(flow: str) -> dict:
        members = []
        for name in MEMBER_ORDER:
            if name not in used:
                continue
            role = home_role[name]
            text_role, kind, focus = _member_text(name, dual=dual_plan, split=split_dev, fix_by=fix_by, rounds=rounds,
                                                  read_only=read_only)
            spec = member_spec(name, text_role, kind, focus, role_map[role], prefs)
            executor = spec["executor"]
            spec["role"] = f"{RUNNER_TAGS.get(executor, executor)} {spec['role']}"
            members.append(spec)

        active = sorted({t["step"] for t in tasks}, key=lambda r: list(ROLE_LABELS).index(r))
        final_review = None
        if not read_only and tasks[-1]["step"] not in ("fix", "fix_frontend"):
            final_review = next((t["key"] for t in reversed(tasks) if t["step"] == "review"), None)
        snapshot = {
            "version": VERSION, "preset": profile_key if profile_key != "default" else "",
            "preset_label": PROFILE_LABELS[profile_key], "command": PROFILE_COMMANDS[profile_key],
            "flow": flow, "final_review": final_review, "read_only": read_only,
            "scenario": {"backend_only": backend_only, "skip_design": skip_design, "named": prefs},
            "flags": {flag: profile[flag] for flag in FLAGS},
            "roles": {role: role_brief(role, role_map[role], prefs, member_of.get(role)) for role in active},
            "review": {} if read_only else {
                "fix_by": fix_by, "fix_by_label": FIX_BY_LABELS[fix_by], "split": review["split"],
                "split_effective": "separate" if split_fix else "together", "rounds": rounds,
                "ship_tail": ship_tail(role_map, prefs, work_codex_review),
                "text": review_text(review, short_label(role_map["fix"], prefs) if "fix" in role_map else "", split_fix),
            },
            "audit": audit_snapshot(profile, role_map, prefs, enabled=work_codex_review, need_frontend=need_frontend),
        }
        return {"members": members, "tasks": tasks, "flow": flow, "codex_review": work_codex_review,
                "strategy": snapshot, "roles": role_map, "member_of": member_of}

    if read_only:
        analysis = add_task(
            f"{label('plan')} 分析并给出结论", "plan", [],
            ("真实阅读代码与现状，按需求给出完整结论，包含发现、依据（文件路径和行号）、建议与优先级。"
             "把完整结论写入 `.halo/analysis.md` 和最终回答。除 `.halo/` 外，不创建、修改或删除任何文件，不 git commit。"
             + ctx_tail))
        steps = [f"{flow_label(role_map['plan'], prefs)} 分析"]
        if plan_review_on or dual_plan:
            add_task(
                f"{label('plan_review')} 核查结论并定稿", "plan_review", [analysis],
                ("对照真实代码逐条核查 `.halo/analysis.md` 的事实与结论，改错补漏后定稿，"
                 "把完整结论写入最终回答。只修改 `.halo/` 下的文件，不 git commit。"))
            steps.append(f"{flow_label(role_map['plan_review'], prefs)} 核查定稿")
        steps.append("交付结论（不改代码、不提交、不部署）")
        return finish(" → ".join(steps))

    approval_gate = (
        "\n**拍板闸门（必须遵守）**：写完 `.halo/plan.md` 后，先不要结束任务，请以 `QUESTION:` 开头"
        "把最终方案要点和取舍发给用户，请用户「拍板确认进入开发」或「提出修改意见」；"
        "Hermes 成员用 `kanban_block`（`kind=needs_input`）写明问题。"
        "如果用户提出修改意见，先修订 `.halo/plan.md` 并再次用 `QUESTION:` 确认；"
        "收到用户明确拍板同意后，再输出最终确认结果完成本任务。"
    )
    soft_question_gate = (
        "遇到需要用户拍板的重大需求歧义或方案分歧，按 `QUESTION:` 协议暂停；"
        "Hermes 成员用 `kanban_block`（`kind=needs_input`）写明问题。收到答复后更新定稿和审阅记录，"
        "再完成本任务以放行开发。"
    )
    backend_spec_hint = (
        "同时明确前后端文件边界、接口契约与单元测试要求，便于后端成员按边界实现。"
        if split_dev and not ui_review_on
        else ""
    )

    pair = split_dev and need_frontend  # a backend and a frontend step: may they run side by side? (lanes.py)
    parallel_rule = "\n" + lanes.PARALLEL_RULE if pair else ""
    parallel_check = lanes.PARALLEL_CHECK if pair else ""

    if dual_plan:
        t_ctx = add_task(
            f"{label('plan_merge')} 摸底（查代码 / 查现状）", "plan_merge", [],
            ("先完整理解需求并做事实摸底：真实阅读相关代码、配置、现有测试与项目根目录的 "
             "`AGENTS.md` / `CLAUDE.md`（只读核查，不改业务代码）。\n"
             + SCOPING_RULE +
             "把需求类型、已核实的事实与推测 / 待确认（分开写）、涉及模块路径、约束与待决策问题写入 `.halo/context.md`，"
             "供下一步双模型各自独立出方案使用。"
             + ctx_tail))
        t_p1 = add_task(
            f"{label('plan_review')} 独立出方案", "plan_review", [t_ctx],
            ("阅读 `.halo/context.md`，**独立**产出一份完整技术与实现方案，写入 `.halo/proposal-lead.md`。\n"
             "要求：不要读取或等待另一份方案；写清架构取舍、涉及文件、前后端边界、失败与边界路径、风险与轻量定向测试策略。"
             "本步骤只写方案文档，不改业务代码。"))
        t_p2 = add_task(
            f"{label('plan_alt')} 独立出方案", "plan_alt", [t_ctx],
            ("阅读 `.halo/context.md`，**独立**产出一份完整技术与交互方案，写入 `.halo/proposal-agy.md`。\n"
             "要求：不要读取或参考 `.halo/proposal-lead.md`；重点从全局架构、交互体验、边界条件、"
             "可维护性和替代方案角度给出独立判断。本步骤只写方案文档，不改业务代码。"))
        plan_end = add_task(
            f"{label('plan_merge')} 逐条对比合成方案" + ("并请你拍板" if plan_approval else ""), "plan_merge",
            [t_p1, t_p2],
            ("同时阅读 `.halo/proposal-lead.md` 与 `.halo/proposal-agy.md`，逐条对比并合成为一份最终实施规划，"
             "写入 `.halo/plan.md`（并把对比记录写入 `.halo/plan-review.md`）。\n"
             "必须在方案里**逐条标清**：① 采纳了谁的方案；② 没采纳的原因；③ 最终改动文件、接口契约、"
             "验收标准（正常路径 + 至少一条失败或边界路径）与轻量测试命令；④ 本期不做（只写用户没要求的延伸项）。"
             + parallel_rule
             + (approval_gate if plan_approval else "\n" + soft_question_gate)
             + "本步只修改 `.halo/` 中的规划与审阅文件。"))
    else:
        t_p1 = add_task(
            f"{label('plan')} 出规划" + ("并请你拍板" if (plan_approval and not plan_review_on) else ""), "plan", [],
            ("先真实阅读项目代码、配置与现状（项目根目录的 AGENTS.md / CLAUDE.md 里的约定必须遵守），"
             "为用户的需求写一份可以直接照着开发的规划，写入 `.halo/plan.md`。"
             + SCOPING_RULE +
             "规划包含：① 需求类型与理解（已核实的事实和假设分开写）、本期不做的范围（只写用户没要求的延伸项）；"
             "② 实现方案与关键取舍（确有取舍时才比较方案），失败后怎么继续；③ 逐个列出要改 / 新增的文件和改法；"
             "④ 接口与数据契约；⑤ 验收标准（正常路径 + 至少一条失败或边界路径）；"
             "⑥ 要跑的测试命令（只用轻量定向测试，不要整站构建）。"
             + backend_spec_hint + parallel_rule
             + "本步骤只读分析并写规划，不改任何业务代码。"
             + (approval_gate if (plan_approval and not plan_review_on) else "")
             + ctx_tail))
        if plan_review_on:
            plan_end = add_task(
                "审阅规划并定稿" + ("（请你拍板）" if plan_approval else ""), "plan_review", [t_p1],
                ("通读 `.halo/plan.md`、真实代码以及项目的 `AGENTS.md` / `CLAUDE.md`，核查需求覆盖（有没有擅自裁掉用户点名的功能）、"
                 "文件路径、接口契约、失败与边界路径是否写进验收标准、测试命令。发现明确的问题就直接修订 `.halo/plan.md` 定稿；把审阅结论与改动"
                 "记录在 `.halo/plan-review.md`。"
                 + backend_spec_hint + parallel_check
                 + (approval_gate if plan_approval else soft_question_gate)
                 + "本步只修改 `.halo/` 中的规划与审阅文件。"))
        else:
            plan_end = t_p1

    if ui_review_on:
        t_d1 = add_task(
            f"{label('design')} 出设计稿（交互与文案）", "design", [plan_end],
            ("基于已定稿的 `.halo/plan.md`，产出交互流程、界面布局、状态反馈与关键文案设计稿，"
             "写入 `.halo/design.md`（若某项改动确实不涉及界面，请在文件里简要说明后供审稿确认）。"))
        t_d2 = add_task(
            f"{label('copy_review')} 审交互和文案", "copy_review", [t_d1],
            ("对照 `.halo/plan.md` 审查 `.halo/design.md`：重点挑出交互断点、多余步骤、"
             "边界状态遗漏、文案晦涩或与现有产品风格不一致之处，给出具体修改建议，写入 `.halo/design-review.md`。"))
        pre_dev = add_task(
            f"{label('design_final')} 取舍改稿" + ("并定接口与派活单" if split_dev else "并定稿设计"), "design_final", [t_d2],
            ("1) 阅读 `.halo/design-review.md`，对建议做取舍并定版 `.halo/design-final.md`（注明采纳与舍弃理由）；\n"
             + ("2) 制定完整接口契约、数据模型、验收标准与文件边界，写出清晰可执行的后端派活单到 `.halo/backend-spec.md`，"
                "明确告诉后端成员负责实现哪些后端模块与单元测试，以及前端和总验证留给后续成员处理。"
                if split_dev
                else "2) 如设计定稿影响了实施细节，同步修订 `.halo/plan.md` 以供开发严格遵循。")))
    elif split_dev and dual_plan:
        pre_dev = add_task(
            f"{label('plan_merge')} 定接口与验收标准（派活单）", "plan_merge", [plan_end],
            ("按已定稿的 `.halo/plan.md`，制定接口契约、文件边界与验收标准，"
             "写出清晰可执行的后端派活单到 `.halo/backend-spec.md`。"))
    else:
        pre_dev = plan_end

    tail = ship_tail(role_map, prefs, work_codex_review)
    fixes_list = fix_by != "reviewer"
    review_tail = tail if not fixes_list else "不要 push、不要合并主分支、不要部署。"
    if split_dev:
        t_dev = add_task(
            f"{label('dev')} 写成块后端并交回执", "dev", [pre_dev],
            ("严格按照 `.halo/backend-spec.md`（若未单独生成则按 `.halo/plan.md` 中的后端范围与接口契约）"
             "实现成块后端代码与单元测试并跑通验证。" + STATIC_GATE + "\n"
             "完成后将改动文件、关键设计、测试命令及实测结果写入回执 `.halo/backend-receipt.md`。"
             "只改后端范围内的代码，不要 push、不要合并主分支、不要部署。"))
        review_dep = t_dev
        if need_frontend:
            t_fe = add_task(
                f"{label('frontend')} 读改动并写前端", "frontend", [t_dev],
                ("1) 通读 `.halo/backend-receipt.md` 和分支 git diff，核对后端接口契约与返回结构；\n"
                 + ("2) 按 `.halo/design-final.md` 与 `.halo/plan.md` 完成前端代码实现、前后端联调与前端定向测试；\n"
                    if ui_review_on
                    else "2) 按 `.halo/plan.md` 完成前端实现、前后端联调与前端定向测试（若规划确认本次无前端改动，核对接口后直接写回执说明跳过）；\n")
                 + "3) " + STATIC_GATE + "\n4) 将前端改动文件、测试命令及实测结果写入回执 `.halo/frontend-receipt.md`。"
                 "不要 git push、不要合并主分支、不要部署。"))
            review_dep = t_fe
        receipt_hint = ("`.halo/backend-receipt.md`、`.halo/frontend-receipt.md`" if need_frontend
                        else "`.halo/backend-receipt.md`")
        if not fixes_list:
            add_task(
                f"{label('review')} 审阅并修复问题", "review", [review_dep],
                (f"通读 `.halo/plan.md`、{receipt_hint} 和当前分支相对主分支的完整 git diff，逐条对照验收标准审阅："
                 f"前后端契约一致性、{REVIEW_SCOPE}正确性、遗漏的需求、回归风险、安全问题与项目约定。发现的问题由你直接修改代码修掉"
                 "（不要只提意见），再运行受影响的定向测试确认通过。" + STATIC_GATE + "把审阅结论、修了什么、测试命令与实际结果写入 "
                 f"`.halo/review.md` 和最终回答。{REVIEW_VERDICT_RULE}{tail}"))
        else:
            _review_rounds(add_task, label, review_dep, receipt_hint, "前后端契约一致性、", split_fix=split_fix,
                           backend_only=not need_frontend, ship_tail=tail, review_tail=review_tail)
    else:
        dev_refs = []
        if plan_review_on or dual_plan:
            dev_refs.append("以定稿后的 `.halo/plan.md` 为准，并参考 `.halo/plan-review.md`。")
        if ui_review_on:
            dev_refs.append("界面交互与文案严格遵循 `.halo/design-final.md`。")
        t_dev = add_task(
            f"{label('dev')} 按规划开发", "dev", [pre_dev],
            ("严格按照 `.halo/plan.md` 完成全部代码改动（前端和后端都由你写）与对应测试，并运行规划里的测试命令。"
             + STATIC_GATE + "规划有明显错误时按代码事实修正，并在回执里说明。完成后把改动文件清单、与规划的差异、"
             "测试命令与实际结果写入 `.halo/dev-receipt.md`。不要 push、不要合并主分支、不要部署。"
             + "".join(dev_refs)))
        if not fixes_list:
            add_task(
                f"{label('review')} 审阅并修复问题", "review", [t_dev],
                ("通读 `.halo/plan.md`、`.halo/dev-receipt.md` 和当前分支相对主分支的完整 git diff，逐条对照验收标准审阅："
                 f"{REVIEW_SCOPE}正确性、遗漏的需求、回归风险、安全问题、与项目约定是否一致。发现的问题由你直接修改代码修掉"
                 "（不要只提意见），再运行受影响的测试确认通过。把审阅结论、修了什么、测试命令与实际结果写入 "
                 f"`.halo/review.md` 和最终回答。{REVIEW_VERDICT_RULE}{tail}"))
        else:
            _review_rounds(add_task, label, t_dev, "`.halo/dev-receipt.md`", "", split_fix=False,
                           backend_only=False, ship_tail=tail, review_tail=review_tail)

    flow = _flow(profile, role_map, prefs, skip_design=skip_design, backend_only=backend_only,
                 split_fix=split_fix, rounds=rounds, need_frontend=need_frontend)
    return finish(flow["text"])


def audit_snapshot(profile: dict, role_map: dict, prefs: dict, *, enabled: bool, need_frontend: bool) -> dict:
    """What the release pipeline reads (frozen with the team): the reviewer, rounds and fixers."""
    audit = profile["audit"]
    split = audit["split"] == "separate" and need_frontend
    fixer = role_brief("audit_fix", role_map["audit_fix"], prefs)
    if fixer.get("auto"):  # the Claude family in its order (or the Claude runner the command named)
        fixer["locked"] = str(prefs.get("claude") or "")
        fixer["executor"] = fixer["locked"] or ""
    out = {"enabled": enabled, "rounds": AUDIT_MAX_ROUNDS, "split": audit["split"],
           "split_effective": "separate" if split else "together",
           "reviewer": role_brief("audit", role_map["audit"], prefs), "fixer": fixer,
           "fixer_frontend": role_brief("audit_fix_frontend", role_map["audit_fix_frontend"], prefs) if split else None}
    out["text"] = audit_text(out, prefs)
    return out


def audit_text(audit: dict, prefs: dict) -> str:
    """「交付前独立审查（Codex，审到通过为止）」 (+ who fixes when it is not the Claude family)."""
    reviewer = audit["reviewer"]
    who = reviewer["locked"] or short_label({**reviewer, "runner": reviewer["runner"]}, {})
    if who == "codex" and not reviewer["locked"]:
        who = "Codex"
    fixer = audit["fixer"]
    fix = ""
    if not fixer.get("auto"):
        fix = "，" + (fixer["locked"] or short_label(fixer, {})) + " 修"
        if audit.get("fixer_frontend"):
            fe = audit["fixer_frontend"]
            fix += f"、{fe['locked'] or short_label(fe, {})} 修前端"
    elif audit.get("split_effective") == "separate":
        fix = "，前后端分开修"
    return f"交付前独立审查（{who}，审到通过为止{fix}）"


def _review_rounds(add_task, label, review_dep: str, receipt_hint: str, contract: str, *, split_fix: bool,
                   backend_only: bool, ship_tail: str, review_tail: str) -> None:
    """Review that only lists the findings, then the first round: fixers (one, or backend + frontend
    in parallel) and a re-review. A re-review asking for fixes gets the next round on the board
    (``review_loop.py``) until a review passes; a review that passes settles the round after it."""
    tag_rule = ("每条标注归属「【后端】」或「【前端】」" if not backend_only else "每条标注「【后端】」（这次没有前端改动）")
    add_review = add_task(
        f"{label('review')} 审阅并列出问题（不改代码）", "review", [review_dep],
        (f"通读 `.halo/plan.md`、{receipt_hint} 和当前分支相对主分支的完整 git diff，逐条对照验收标准审阅："
         f"{contract}{REVIEW_SCOPE}正确性、遗漏的需求、回归风险、安全问题与项目约定。**本步只审阅、不改代码**：把必须修的问题写进 "
         f"`.halo/review.md`，{tag_rule}，每条写清文件（行号）、问题和改法；只是建议的另起「建议」小节。"
         "`.halo/review.md` 最后单独一行写结论：`结论：通过`（没有必须修的问题）或 `结论：需要修复`。最终回答里同样写出结论和"
         f"问题清单，交给修复者。{REVIEW_VERDICT_RULE}{review_tail}"))
    fixes: list[str] = []
    for title, step, text in fix_round_tasks(1, split_fix):
        # one after the other in the team's worktree; lanes.py starts both when both sides have work
        fixes.append(add_task(f"{label(step)} {title}", step, fixes[-1:] or [add_review], text))
    add_task(f"{label('review')} {rereview_title(1)}", "review", fixes, rereview_text(1, split_fix, ship_tail))


FIX_TAIL = "不要 push、不要合并主分支、不要部署。"


def fix_round_tasks(n: int, split_fix: bool) -> list[tuple[str, str, str]]:
    """(title without the runner, step, description) of the fixers of round *n*, in the order they
    run: split, the frontend fixer waits for the backend one, since they share the team's worktree and
    a finished task is committed with ``git add -A``. A review with must-fix items for both sides
    starts both, the frontend one in a worktree of its own (lanes.py)."""
    if split_fix:
        return [(f"修复审阅问题（后端）·第 {n} 轮", "fix", _fix_text("backend", n, FIX_TAIL)),
                (f"修复审阅问题（前端）·第 {n} 轮", "fix_frontend", _fix_text("frontend", n, FIX_TAIL))]
    return [(f"修复审阅问题（第 {n} 轮）", "fix", _fix_text("all", n, FIX_TAIL))]


def rereview_title(n: int) -> str:
    return f"复审修复结果（第 {n} 轮）"


def rereview_text(n: int, split_fix: bool, ship_tail: str) -> str:
    receipts = "`.halo/fix-receipt-backend.md`、`.halo/fix-receipt-frontend.md`" if split_fix else "`.halo/fix-receipt.md`"
    return (f"复审第 {n} 轮：读 `.halo/review.md`、修复回执 {receipts} 和当前分支相对主分支的 git diff，逐条核对上一轮的问题"
            "是否真的修好、修复有没有引入新问题。如果上一轮结论已是通过、修复回执都是「无需修复」，直接确认 `结论：通过` 并结束。"
            f"否则在 `.halo/review.md` 末尾追加「第 {n} 轮复审」小节，用同样格式列出仍需修的问题，最后单独一行写结论："
            "仍有必须修的问题就写 `结论：需要修复`（协作台会自动再派一轮修复和复审，直到通过）；都修好了就写 `结论：通过`。"
            "**本步只审阅、不改代码。**遇到需要用户拍板的重大分歧，按 `QUESTION:` 协议暂停"
            "（Hermes 成员用 `kanban_block`，`kind=needs_input`）。" + REVIEW_VERDICT_RULE + ship_tail)


def review_fix_again(n: int, previous: str, ship_tail: str) -> tuple[str, str]:
    """(title without the runner, description) of round *n* when the reviewer fixes it all itself."""
    return (f"审阅并修复问题（第 {n} 轮）",
            f"第 {n} 轮审阅修复：上一轮（{previous}）的结论是「需要修复」。读 `.halo/review.md` 和当前分支相对主分支的完整 "
            "git diff，把上一轮没修完或验证没通过的问题直接修掉（只改相关文件，不扩大改动范围），再运行受影响的定向测试确认通过，"
            + STATIC_GATE +
            f"同时核对上一轮的修复有没有引入新问题。在 `.halo/review.md` 末尾追加「第 {n} 轮」小节，写清修了什么、测试命令与实际"
            f"结果，并写进最终回答。{REVIEW_VERDICT_RULE}{ship_tail}")


def _fix_text(side: str, round_num: int, tail: str) -> str:
    scope = {"backend": "只负责标「【后端】」的条目（标「【前端】」的交给前端修复者）",
             "frontend": "只负责标「【前端】」的条目（标「【后端】」的交给后端修复者）",
             "all": "清单里的条目都由你修（不分前后端）"}[side]
    what = {"backend": "【后端】", "frontend": "【前端】", "all": ""}[side]
    receipt = {"backend": "`.halo/fix-receipt-backend.md`", "frontend": "`.halo/fix-receipt-frontend.md`",
               "all": "`.halo/fix-receipt.md`"}[side]
    return (f"读 `.halo/review.md` 最新一轮的问题清单（第 {round_num} 轮修复），{scope}。"
            f"**审阅结论为通过，或没有归你修的{what}必须修问题时，在 {receipt} 写一句「无需修复」的回执后直接结束。**"
            f"否则逐条修掉（只改相关文件，不扩大改动范围），再运行受影响的定向测试。{STATIC_GATE}把修了什么、测试命令与实际结果写进 "
            f"{receipt} 和最终回答。{tail}")


def _flow(profile: dict, role_map: dict, prefs: dict, *, skip_design: bool, backend_only: bool, split_fix: bool,
          rounds: int, need_frontend: bool) -> dict:
    """The one-line flow (``text``) and the label of each role in it."""
    lbl = {role: flow_label(actor, prefs) for role, actor in role_map.items() if role in ROLE_LABELS}
    parts: list[str] = []
    approve_tail = "并拍板" if profile["plan_approval"] else ""
    if profile["dual_plan"]:
        parts.extend([f"{lbl['plan_merge']} 摸底", f"{lbl['plan_review']} & {lbl['plan_alt']} 双方案",
                      f"{lbl['plan_merge']} 对比合成{approve_tail}"])
    elif profile["plan_review"]:
        parts.extend([f"{lbl['plan']} 出规划", f"{lbl['plan_review']} 审阅规划{approve_tail}"])
    else:
        parts.append(f"{lbl['plan']} 出规划{approve_tail}")
    if profile["ui_review"] and not skip_design:
        parts.append(f"{lbl['design']} 出设计稿 → {lbl['copy_review']} 审交互 → {lbl['design_final']} 定稿")
    fix_by = profile["review"]["fix_by"]
    if fix_by == "reviewer":
        review_part = f"{lbl['review']} 审阅修复"
    else:
        fix = f"{lbl['fix']} 修后端、{lbl['fix_frontend']} 修前端" if split_fix else f"{lbl['fix']} 修复"
        review_part = f"{lbl['review']} 审阅 → {fix}"
        if rounds:
            review_part += f" → {lbl['review']} 复审（不通过就再修再审，直到通过）"
    if profile["split_dev"]:
        parts.append(f"{lbl['dev']} 写后端")
        if not backend_only:
            parts.append(f"{lbl['frontend']} 写前端")
        parts.append(review_part)
    else:
        parts.extend([f"{lbl['dev']} 开发", review_part])
    if profile["codex_review"]:
        parts.append(audit_text(audit_snapshot(profile, role_map, prefs, enabled=True, need_frontend=need_frontend),
                                prefs))
    parts.append("提交推送部署清理")
    return {"text": " → ".join(parts), "labels": lbl, "fix": lbl.get("fix") or "", "split_fix": split_fix}


# --- preview ----------------------------------------------------------------------------------------

SCENARIOS = {"fullstack": (False, False, "全栈需求"), "backend": (True, True, "纯后端需求"),
             "nodesign": (False, True, "不要设计稿")}


def _skip_reason(role: str, profile: dict, *, backend_only: bool, skip_design: bool, split_fix: bool) -> str:
    fix_by = profile["review"]["fix_by"]
    if role == "plan":
        return "开启双方案时由「第二方案」和「摸底与方案合成」出方案" if profile["dual_plan"] else ""
    if role == "plan_review":
        return "未开启规划后审阅"
    if role in ("plan_alt", "plan_merge"):
        return "未开启双方案"
    if role in ("design", "copy_review", "design_final"):
        return "这次不出设计稿（纯后端或不要设计稿）" if profile["ui_review"] and skip_design else "未开启 UI 互审"
    if role == "frontend":
        return "纯后端需求，跳过前端" if profile["split_dev"] and backend_only else "未开启前后端分拆，开发一并写前端"
    if role in ("fix", "fix_frontend") and fix_by == "reviewer":
        return "审阅者直接修，不另派修复"
    if role == "fix_frontend" and not split_fix:
        if profile["review"]["split"] == "separate":
            return "这次没有前端改动（或没开前后端分拆），自动改为一起修"
        return "前后端一起修"
    if role == "audit":
        return "未开启交付前独立审查"
    return ""


def _executor_of(actor: dict, prefs: dict) -> tuple[str, str, str]:
    """(runner, model, effort) a role really starts with: the command's named runner takes over (and
    then runs with its own defaults)."""
    locked = locked_runner(actor, prefs)
    if locked and locked != actor["runner"]:
        return locked, "", ""
    return actor["runner"], actor["model"], actor["effort"]


def _step_entry(role: str, actor: dict, prefs: dict, avail: dict, **extra: Any) -> dict:
    runner, model, effort = _executor_of(actor, prefs)
    locked = bool(locked_runner(actor, prefs))
    return {
        **extra, "step": role, "step_label": ROLE_LABELS.get(role, role),
        "runner": runner, "model": model, "effort": effort,
        "fallback": [] if locked or actor["on_fail"] == "pause" else list(actor["fallback"]),
        "backup": list(actor["fallback"]) if actor["on_fail"] == "pause" and not locked else [],
        "on_fail": "pause" if locked else actor["on_fail"],
        "seat": actor.get("seat"), "seat_label": actor.get("seat_label") or "",
        "source": actor.get("source") or "custom", "custom": actor.get("source") == "custom",
        "inherits": actor.get("inherits"), "inherits_label": ROLE_LABELS.get(actor.get("inherits") or "", ""),
        "locked": locked, "auto": actor.get("auto") or "",
        "status": runners.status_brief(avail.get(runner)),
    }


def _warnings(built: dict, profile: dict, steps: list[dict], prefs: dict) -> list[str]:
    out: list[str] = []
    by_role: dict[str, dict] = {}
    for step in steps:
        by_role.setdefault(step["step"], step)

    def who(step: dict) -> str:
        return step["runner"] + (f"（{step['model']}）" if step["model"] else "")

    def same(a: str, b: str) -> bool:
        sa, sb = by_role.get(a), by_role.get(b)
        return bool(sa and sb and (sa["runner"], sa["model"]) == (sb["runner"], sb["model"]))

    for a, b, what in (("dev", "review", "审阅"), ("frontend", "review", "审阅"), ("dev", "audit", "交付前独立审查"),
                       ("frontend", "audit", "交付前独立审查")):
        if same(a, b):
            out.append(f"{ROLE_LABELS[a]}和{ROLE_LABELS[b]}最终都由 {who(by_role[a])} 来做，{what}不够独立")
    for step in steps:
        status = step["status"]
        if status["available"] is not False or step.get("auto"):
            continue
        name = f"{step['step_label']}：{step['runner']} 现在不可用（{status['reason']}）"
        if step["locked"]:
            out.append(f"{name}，你点名了它，到这一步会暂停等你换")
        elif step["on_fail"] == "pause":
            out.append(f"{name}，这一步设为暂停问你")
        elif not step["fallback"]:
            out.append(f"{name}，而且没有备用")
    audit = by_role.get("audit")
    if audit and runners.BY_NAME[audit["runner"]].audit == "instructed":
        out.append(f"交付前独立审查由 {audit['runner']} 做：{runners.audit_note(runners.BY_NAME[audit['runner']])}")
    review = built["strategy"]["review"]
    if review["fix_by"] != "reviewer" and review["split"] == "separate" and review["split_effective"] == "together":
        out.append("这次没有前端改动（或没开前后端分拆），审出的问题改为一起修")
    audit_cfg = built["strategy"]["audit"]
    if audit_cfg["enabled"] and audit_cfg["split"] == "separate" and audit_cfg["split_effective"] == "together":
        out.append("这次没有前端改动（或没开前后端分拆），交付前独立审查的问题改为一起修")
    return list(dict.fromkeys(out))


def preview(strategy: dict, preset: str = "", *, scenario: str = "fullstack", prefs: Optional[dict] = None,
            availability: Optional[dict] = None) -> dict:
    """What *preset* does for a kind of goal, step by step — the same ``build`` that plans the team,
    no model call. ``scenario``: fullstack | backend (纯后端) | nodesign (不要设计稿); ``prefs``: a runner
    named in the command ({family: runner}). Availability is the last known (never waits)."""
    from .workflow import normalize_runner_prefs

    profile_key = preset if preset in ("deep", "fast") else "default"
    scenario = scenario if scenario in SCENARIOS else "fullstack"
    backend_only, skip_design, scenario_label = SCENARIOS[scenario]
    prefs = normalize_runner_prefs(prefs)
    built = build(strategy, "" if profile_key == "default" else profile_key, prefs=prefs,
                  backend_only=backend_only, skip_design=skip_design)
    avail = availability if availability is not None else runners.peek()
    role_map = built["roles"]
    steps = [_step_entry(t["step"], role_map[t["step"]], prefs, avail, task=t["key"], title=t["title"],
                         member=t["member"], depends_on=t["depends_on"]) for t in built["tasks"]]
    audit = built["strategy"]["audit"]
    if audit["enabled"]:
        steps.append(_step_entry("audit", role_map["audit"], prefs, avail, task=None, member=None, depends_on=[],
                                 title="交付前独立审查（不通过就修复后再审，直到通过）"))
        fix_actor = dict(role_map["audit_fix"])
        entry = _step_entry("audit_fix", fix_actor, prefs, avail, task=None, member=None, depends_on=[],
                            title="审查不通过时修复" + ("（后端）" if audit["split_effective"] == "separate" else ""))
        if fix_actor.get("auto"):
            claude = prefs.get("claude") or ""
            entry.update(runner=claude or "", model="", effort="", locked=bool(claude),
                         fallback=[] if claude else list(runners.family_orders()["claude"]),
                         status=runners.status_brief(avail.get(claude)) if claude else {"state": "ok", "available": True,
                                                                                         "reason": "按 Claude 家族顺序挑可用的"})
        steps.append(entry)
        if audit["split_effective"] == "separate":
            steps.append(_step_entry("audit_fix_frontend", role_map["audit_fix_frontend"], prefs, avail, task=None,
                                     member=None, depends_on=[], title="审查不通过时修复（前端）"))
    present = {s["step"] for s in steps}
    split_fix = built["strategy"]["review"]["split_effective"] == "separate"
    skipped = []
    for role in (*MAIN_STEPS, *SUBSTEPS, "fix", "fix_frontend", "audit"):
        if role in present:
            continue
        reason = _skip_reason(role, strategy["profiles"][profile_key], backend_only=backend_only,
                              skip_design=skip_design, split_fix=split_fix)
        if reason:
            skipped.append({"step": role, "step_label": ROLE_LABELS[role], "reason": reason})
    return {
        "preset": "" if profile_key == "default" else profile_key, "preset_label": PROFILE_LABELS[profile_key],
        "command": PROFILE_COMMANDS[profile_key], "scenario": scenario, "scenario_label": scenario_label,
        "named": prefs, "flow": built["flow"], "steps": steps, "skipped": skipped,
        "review": built["strategy"]["review"], "audit": audit,
        "warnings": _warnings(built, strategy["profiles"][profile_key], steps, prefs),
        "task_count": len(built["tasks"]), "member_count": len(built["members"]),
    }


def preview_request(body: dict) -> dict:
    """POST /work-config/preview: ``{config?, preset?, scenario?, named?}`` → the preview, or
    ``{ok: false, error}`` for a draft that would not save (nothing is written)."""
    body = body if isinstance(body, dict) else {}
    draft = body.get("config")
    try:
        if draft is None:
            strategy = load()
        elif is_v2(draft):
            strategy = normalize(draft, strict=True)
        else:
            strategy = from_legacy(runners._normalize_work_config(draft, strict=True))
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}
    preset = str(body.get("preset") or "").strip().lower()
    preset = "" if preset in ("", "default") else preset
    if preset not in ("", "deep", "fast"):
        return {"ok": False, "error": "档位只能是 default / deep / fast"}
    named = body.get("named") if isinstance(body.get("named"), dict) else {}
    if isinstance(body.get("named"), str) and body["named"] in runners.BY_NAME:
        named = {runners.family_of(body["named"]): body["named"]}
    out = preview(strategy, preset, scenario=str(body.get("scenario") or "fullstack"), prefs=named)
    return {"ok": True, **out}


# --- save / roll back / what the editor reads ----------------------------------------------------------

def _previous_path() -> Path:
    path = runners.OVERRIDE_FILE
    return path.with_name(path.stem + ".work-prev.json")


HISTORY_LIMIT = 10


def _snapshot(raw: Any) -> Any:
    # Keep only strategy fields; never archive the entire runner override or its credentials.
    if raw is None:
        return None
    return external(normalize(raw)) if is_v2(raw) else runners._normalize_work_config(raw)


def _version_id(work: Any) -> str:
    encoded = json.dumps(work, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    return hashlib.sha256(encoded).hexdigest()


def _history() -> tuple[list, str]:
    try:
        raw = json.loads(_previous_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return [], ""
    except (OSError, ValueError):
        raise StrategyError("策略历史不可读，请先检查历史文件") from None
    if not isinstance(raw, dict):
        raise StrategyError("策略历史格式错误")
    rows = raw.get("versions", [raw] if "work" in raw else [])
    if not isinstance(rows, list):
        raise StrategyError("策略历史格式错误")
    versions = []
    for item in rows[:HISTORY_LIMIT]:
        if not isinstance(item, dict) or "work" not in item or not isinstance(item.get("saved_at"), int):
            raise StrategyError("策略历史条目格式错误")
        work = _snapshot(item["work"])
        versions.append({"id": _version_id(work), "saved_at": item["saved_at"], "work": work})
    return versions, str(raw.get("stable") or "")


def _write_history(versions: list, stable: str) -> None:
    # Keep the old one-step reader compatible. A marked current version needs no historic entry yet.
    path = _previous_path()
    data = {"versions": versions, "stable": stable}
    if versions:
        data.update({key: versions[0][key] for key in ("work", "saved_at")})
    file = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False)
    try:
        with file:
            json.dump(data, file, ensure_ascii=False, indent=2)
        os.replace(file.name, path)
    finally:
        Path(file.name).unlink(missing_ok=True)


def _remember(previous: Any) -> None:
    versions, stable = _history()
    work = _snapshot(previous)
    key = _version_id(work)
    rows = [{"id": key, "saved_at": int(time.time()), "work": work},
            *(v for v in versions if v["id"] != key)]
    if len(rows) > HISTORY_LIMIT:
        # Keep one explicitly marked stable snapshot, even past ten changes.
        drop = next(i for i in range(len(rows) - 1, -1, -1) if rows[i]["id"] != stable)
        rows.pop(drop)
    _write_history(rows, stable)


def _history_view(current: Any) -> dict:
    versions, stable = _history()
    return {"current": _version_id(_snapshot(current)), "stable": stable or None,
            "versions": [{k: row[k] for k in ("id", "saved_at")} | {"builtin": row["work"] is None}
                         for row in versions]}


def history_action(action: str, version_id: str, revision: str) -> dict:
    """Preview, mark or restore one exact saved version, never a team's pinned strategy."""
    with runners._override_lock:
        data = runners._read_override_for_write()
        current = _snapshot(data.get("work"))
        current_id = _version_id(current)
        if revision != current_id:
            raise StrategyError("配置已变化，请刷新再比较历史版本")
        versions, stable = _history()
        target = next((v for v in versions if v["id"] == version_id), None)
        if target is None and current_id != version_id:
            raise StrategyError("这个历史版本已经不存在，请刷新")
        work = current if current_id == version_id else target["work"]
        if action == "preview":
            return {"strategy": external(_saved_strategy(work))}
        if action == "mark":
            _write_history(versions, version_id)
        elif action == "restore":
            if current_id != version_id:
                _remember(current)
                if work is None:
                    data.pop("work", None)
                else:
                    data["work"] = work
                runners._write_override(data)
        else:
            raise StrategyError("未知的策略历史操作")
    return public()


def _saved_strategy(saved_raw: Any) -> dict:
    if is_v2(saved_raw):
        return normalize(saved_raw)
    return from_legacy(runners._normalize_work_config(saved_raw))


def merge_legacy(strategy: dict, legacy: dict) -> dict:
    """An old-shape save (an older settings page) applied to a saved strategy: switches as sent; a
    step whose runner or backups changed becomes a custom executor (keeping its model / effort when
    the runner is the same); seats, finer steps and policies stay."""
    out = copy.deepcopy(strategy)
    seats = seats_of(out)
    for profile_key in PROFILES:
        source = legacy if profile_key == "default" else legacy["presets"][profile_key]
        profile = out["profiles"][profile_key]
        for flag in FLAGS:
            profile[flag] = bool(source[flag])
        for key in MAIN_STEPS:
            want = source["steps"][key]
            have = _ref_settings(profile["steps"][key], seats)
            if have["runner"] == want["runner"] and have["fallback"] == list(want["fallback"]):
                continue
            keep = have if have["runner"] == want["runner"] else {"model": "", "effort": ""}
            profile["steps"][key] = {"seat": None, "runner": want["runner"], "fallback": list(want["fallback"]),
                                     "model": keep["model"], "effort": keep["effort"], "on_fail": have["on_fail"]}
    return out


def _remember_models(data: dict, strategy: dict) -> None:
    """Models typed for a runner that has no list of its own become suggestions next time."""
    memory = data.get("work_models") if isinstance(data.get("work_models"), dict) else {}
    used: dict[str, list[str]] = {}
    seats = seats_of(strategy)
    refs = [s for s in strategy["seats"]]
    for profile in strategy["profiles"].values():
        refs += [_ref_settings(r, seats) for r in (*profile["steps"].values(), *profile["substeps"].values(),
                                                   profile["review"]["fixer"], profile["review"]["fixer_frontend"],
                                                   profile["audit"]["reviewer"], profile["audit"]["fixer"],
                                                   profile["audit"]["fixer_frontend"]) if r]
    for ref in refs:
        if ref and ref.get("model") and runners.BY_NAME[ref["runner"]].models_from == "manual":
            used.setdefault(ref["runner"], []).append(ref["model"])
    if not used:
        return
    for runner, models in used.items():
        old = [m for m in memory.get(runner) or [] if isinstance(m, str)]
        memory[runner] = list(dict.fromkeys([*models, *old]))[:REMEMBER_MODELS]
    data["work_models"] = memory


def remembered_models() -> dict:
    raw = runners.overrides().get("work_models")
    return raw if isinstance(raw, dict) else {}


class StaleStrategy(StrategyError):
    """The strategy changed after this editor read it."""


def save_checked(payload: Any, revision: Any) -> dict:
    if not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{64}", revision):
        raise StrategyError("缺少有效的策略版本，请重新读取")
    return save(payload, expected=revision)


def save(payload: Any, *, expected: Optional[str] = None) -> dict:
    """Save a version-2 strategy (``version: 2``) or an old-shape config; the version it replaces is
    kept for ``rollback``. A config equal to the built-in one removes the ``work`` key."""
    if not isinstance(payload, dict):
        raise StrategyError("配置必须是对象")
    with runners._override_lock:
        data = runners._read_override_for_write()
        saved_raw = data.get("work")
        if expected is not None and expected != _version_id(_snapshot(saved_raw)):
            raise StaleStrategy("另一处已修改 /work 策略，本页草稿未保存")
        if is_v2(payload):
            check_deleted_seats(payload, _saved_strategy(saved_raw))
            strategy = normalize(payload, strict=True)
            work: Any = None if external(strategy) == external(defaults()) else external(strategy)
            _remember_models(data, strategy)
        else:
            legacy = runners._normalize_work_config(payload, strict=True)
            if is_v2(saved_raw):
                strategy = merge_legacy(normalize(saved_raw), legacy)
                work = None if external(strategy) == external(defaults()) else external(strategy)
            else:
                work = None if legacy == runners.DEFAULT_WORK_CONFIG else legacy
        if work != saved_raw:
            _remember(saved_raw)
        if work is None:
            data.pop("work", None)
        else:
            data["work"] = work
        runners._write_override(data)
    return public()


def rollback() -> dict:
    """Back to the version before the last save (once more = forward again)."""
    with runners._override_lock:
        versions, _ = _history()
        if not versions:
            raise StrategyError("还没有可以回退的上一次保存")
        data = runners._read_override_for_write()
        current = data.get("work")
        restored = versions[0]["work"]
        if restored is None:
            data.pop("work", None)
        else:
            data["work"] = restored
        _remember(current)
        runners._write_override(data)
    out = public()
    out["rolled_back"] = True
    return out


def public(*, availability: Optional[dict] = None) -> dict:
    """GET /work-config. The old fields stay as they were (``config`` / ``defaults`` in the old shape,
    ``runners``, ``steps_meta``, ``presets_meta``) so an older settings page keeps working; the strategy
    editor reads the rest."""
    history_error = ""
    with runners._override_lock:
        saved_raw = runners.overrides().get("work")
        strategy = _saved_strategy(saved_raw)
        try:
            history = _history_view(saved_raw)
        except StrategyError as exc:
            history, history_error = None, str(exc)  # do not hide the currently effective settings
    avail = availability if availability is not None else runners.peek()
    return {
        "config": legacy_view(strategy),
        "defaults": runners._normalize_work_config(runners.DEFAULT_WORK_CONFIG),
        "runners": runners.capabilities(remembered_models(), avail),
        "steps_meta": [dict(meta) for meta in runners.WORK_STEP_META],
        "presets_meta": [dict(meta) for meta in runners.WORK_PRESETS_META],
        "version": VERSION,
        # Present even if the history file cannot be read; never serialize the revision into the strategy.
        "save_revision": _version_id(_snapshot(saved_raw)),
        "strategy": external(strategy),
        "strategy_defaults": external(defaults()),
        "substeps_meta": [dict(meta, inherits_label=STEP_LABELS[meta["inherits"]]) for meta in SUBSTEP_META],
        "options": {
            "on_fail": [{"value": k, "label": ON_FAIL_LABELS[k]} for k in ON_FAIL],
            "fix_by": [{"value": k, "label": FIX_BY_LABELS[k]} for k in FIX_BY],
            "split": [{"value": k, "label": SPLIT_LABELS[k]} for k in SPLIT],
            "scenarios": [{"value": k, "label": v[2]} for k, v in SCENARIOS.items()],
            "max_seats": MAX_SEATS,
        },
        "seat_usage": seat_usage(strategy),
        "source": "v2" if is_v2(saved_raw) else ("legacy" if isinstance(saved_raw, dict) else "builtin"),
        "previous": ({k: history["versions"][0][k] for k in ("saved_at", "builtin")} if history and history["versions"] else None),
        **({"history": history} if history else {"history_error": history_error}),
        "preview": {key: preview(strategy, "" if key == "default" else key, availability=avail) for key in PROFILES},
        "help": help_text(strategy),  # the /work help Telegram and QQ send (Telegram HTML)
    }


# --- /work help (Telegram HTML; QQ strips the tags) ------------------------------------------------------

HELP_MAX = 3600


def help_text(strategy: Optional[dict] = None) -> str:
    """/work help: each profile's flow on its own line — the flow carries the review policy, the review
    before release and any step's model / effort. Includes the read-only command. When all three
    would not fit one Telegram message the backup lists are left out."""
    from .notify import esc

    strategy = strategy or load()

    def text(compact: bool) -> str:
        flows = {key: (_compact_flow(strategy, "" if key == "default" else key) if compact
                       else build(strategy, "" if key == "default" else key)["flow"]) for key in PROFILES}
        return (f"<b>工作流 /work</b>\n/work 需求 —— 当前默认流程：{esc(flows['default'])}。\n"
                f"/work 深度 需求 —— 当前深度流程：{esc(flows['deep'])}。\n"
                f"/work 快速 需求 —— 当前快速流程：{esc(flows['fast'])}。\n"
                "/work 只读 需求 —— 只要结论：分析（开了规划审阅就再核查定稿）后直接交付，不改代码、不提交、不部署（「只读」与档位、执行器名可任意顺序，如 /work 只读 快速 需求）。\n"
                "需求里写上项目名就在那个项目里做（例如「/work HaloWebUI 给设置页加个开关」）；"
                "没认出项目就在新目录里做：负责人自己拆任务，不提交、不部署，做完清理临时文件。\n"
                "在 HaloWebUI 设置 → Hermes 模型 中可分别自定义默认 / 深度 / 快速三档的模块开关、前后端执行器与兜底顺序。\n"
                "/work cchclaude 需求 —— 单次指定首选属于 Claude 家族的环节；指定后不可用时暂停等你换。\n"
                "/work 进度 —— 查看工作流进度。")

    full = text(False)
    return full if len(full) <= HELP_MAX else text(True)


def _compact_flow(strategy: dict, preset: str) -> str:
    """The flow without the backup lists (when all three do not fit one Telegram message)."""
    stripped = copy.deepcopy(strategy)
    for seat in stripped["seats"]:
        seat["fallback"] = []
    for profile in stripped["profiles"].values():
        for group in (profile["steps"], profile["substeps"]):
            for ref in group.values():
                if ref and not ref.get("seat"):
                    ref["fallback"] = []
    return build(stripped, preset)["flow"]
