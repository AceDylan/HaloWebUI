"""额度策略：什么算额度受限、什么时候恢复、每个执行器还剩多少，以及额度受限时协作台怎么做。

The user decides what happens when an account runs out of quota (2026-12-22): a team member that hits
a limit pauses and asks, whatever step it is on, instead of waiting inside the runner, moving to a
backup or changing the model by itself. This module knows nothing about teams; ``quota_holds`` keeps
the paused tasks and carries out what the user picks.

* **Policy** (``~/.hermes/halo-teams-runners.json`` → ``quota_policy``): one for the whole 协作台 —
  自由协作, the three /work profiles and the runs inside the release pipeline — apart from a step's
  ``on_fail`` (what happens when its runner cannot work for any other reason). Read when it is needed,
  so a change counts from the next limit on, also for teams already at work.
* **Runs** (``run_env``): the runner scripts park themselves for a reset (all but agy) and reclaude also
  changes the model. For a team's runs both are switched off per run, by environment variables, so
  runs started outside 协作台 keep doing what they do.
* **Limits** (``limit_of_run`` / ``limit_of_check``): which window ran out (5 小时 / 每周 / a model's own)
  and when it is back, from whatever the runner left behind.
* **Usage** (``usage``): what is left on each account, for the table the user picks a runner from.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional
from zoneinfo import ZoneInfo

from . import runners
from .common import now, read_log_tail, redact

BEIJING = timezone(timedelta(hours=8))
POLICY_KEY = "quota_policy"
RESET_MARGIN = 60               # seconds after an announced reset before the account is looked at again
RESET_MAX = 40 * 86400          # a reset further away than this is a misread date
RECHECK_CHOICES = (10, 30, 60, 180)

ON_LIMIT = ("pause", "auto")
ON_LIMIT_LABELS = {"pause": "暂停问我", "auto": "按原有策略自动处理"}
RESUME = ("choice", "auto")
RESUME_LABELS = {"choice": "我选择后才启用", "auto": "恢复后自动继续，不用问"}
DEFAULT_POLICY = {
    "exhausted": "pause",         # an account's 5-hour / weekly quota is used up
    "model_exhausted": "pause",   # only one model's own quota is used up
    "switch_model": False,        # let the runner go on with another model by itself
    "switch_runner": False,       # let a task limited by quota move to its backup by itself
    "resume": "choice",           # go on after the reset: only once the user picked it / always
    "handoff": True,              # write a handover when another runner takes over
    "recheck_minutes": 30,        # how often an account without a known reset time is looked at
}
# Not settings: what never changes, shown next to the settings so the page says all of it.
FIXED = (
    {"key": "network", "label": "网络及临时故障", "value": "沿用现有策略", "hint": "断线、上游报错、登录失效仍按环节的「自动切备用 / 暂停问我」处理"},
    {"key": "decision_timeout", "label": "等待决定超时", "value": "永不自动继续", "hint": "你没选之前一直停着，不会替你决定"},
    {"key": "keep_work", "label": "已完成工作保留", "value": "开启", "hint": "暂停、换人、终止都不丢工作区改动，也不清理分支"},
)
WINDOW_LABELS = {"five_hour": "5 小时额度", "weekly": "周额度", "daily": "每日额度", "model": "模型专属额度",
                 "account": "额度", "unknown": "额度"}


# --- policy ----------------------------------------------------------------------------------------

class PolicyError(ValueError):
    """A policy that cannot be saved (Chinese)."""


class StalePolicy(PolicyError):
    """The policy changed after this page read it."""


def _normalize(raw: Any, *, strict: bool = False) -> dict:
    if strict and not isinstance(raw, dict):
        raise PolicyError("额度策略必须是对象")
    raw = raw if isinstance(raw, dict) else {}
    out = dict(DEFAULT_POLICY)
    checks = {
        "exhausted": ("额度耗尽", lambda v: v in ON_LIMIT),
        "model_exhausted": ("模型专属额度耗尽", lambda v: v in ON_LIMIT),
        "switch_model": ("自动更换模型", lambda v: isinstance(v, bool)),
        "switch_runner": ("自动更换 Runner", lambda v: isinstance(v, bool)),
        "resume": ("等待恢复后续跑", lambda v: v in RESUME),
        "handoff": ("换人交接摘要", lambda v: isinstance(v, bool)),
        "recheck_minutes": ("定期检查间隔", lambda v: type(v) is int and v in RECHECK_CHOICES),
    }
    for key, (label, valid) in checks.items():
        if key not in raw:
            continue
        if valid(raw[key]):
            out[key] = raw[key]
        elif strict:
            raise PolicyError(f"{label}的值不对")
    if strict and (unknown := set(raw) - set(checks)):
        raise PolicyError(f"不认识的设置：{'、'.join(sorted(map(str, unknown)))}")
    return out


def policy() -> dict:
    return _normalize(runners.overrides().get(POLICY_KEY))


def _revision(value: dict) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:16]


def public_policy() -> dict:
    """GET /quota-policy: the policy, its defaults, the choices and what is fixed."""
    current = policy()
    return {
        "policy": current, "defaults": dict(DEFAULT_POLICY), "revision": _revision(current),
        "options": {
            "exhausted": [{"value": k, "label": ON_LIMIT_LABELS[k]} for k in ON_LIMIT],
            "model_exhausted": [{"value": k, "label": ON_LIMIT_LABELS[k]} for k in ON_LIMIT],
            "resume": [{"value": k, "label": RESUME_LABELS[k]} for k in RESUME],
            "recheck_minutes": [{"value": m, "label": f"每 {m} 分钟" if m < 60 else f"每 {m // 60} 小时"}
                                for m in RECHECK_CHOICES],
        },
        "fixed": [dict(row) for row in FIXED],
    }


def save_policy(payload: Any, revision: Any = None) -> dict:
    """Save the policy (missing keys keep what is saved); equal to the defaults = the key goes."""
    if not isinstance(payload, dict):
        raise PolicyError("额度策略必须是对象")
    with runners._override_lock:
        data = runners._read_override_for_write()
        saved = _normalize(data.get(POLICY_KEY))
        if revision is not None and revision != _revision(saved):
            raise StalePolicy("额度策略刚在别处改过，请刷新后再保存")
        value = _normalize({**saved, **payload}, strict=True)
        if value == DEFAULT_POLICY:
            data.pop(POLICY_KEY, None)
        else:
            data[POLICY_KEY] = value
        runners._write_override(data)
    return public_policy()


def pauses(window: str = "") -> bool:
    """Whether a limit of this window stops the task and asks (else: the old automatic handling)."""
    return policy()["model_exhausted" if window == "model" else "exhausted"] == "pause"


# --- the runner scripts' own handling ---------------------------------------------------------------

def run_env(name: str, model: Any = "") -> dict:
    """Variables that keep one run of *name* from deciding for the user: no parking for a reset, no
    other model. Only for this run — the scripts' defaults (runs started outside 协作台) stay.
    Continuations for other reasons (turn limit, time limit, a transient error) are not touched."""
    current, spec = policy(), runners.BY_NAME.get(name)
    if spec is None or spec.native:
        return {}
    env: dict[str, str] = {}
    if current["exhausted"] == "pause":
        env.update({"claude": {"RECLAUDE_QUOTA_WAIT_MAX": "0"}, "codex": {"CODEX_AUTO_CONTINUE": "0"}}.get(spec.family, {}))
        if name == "offiagy":
            env["OFFIAGY_AUTO_CONTINUE"] = "0"
    if name == "reclaude" and not current["switch_model"]:
        # reclaude goes on with its fallback model after a model's own limit, unless that model is
        # the one it runs already.
        own = str(model or "").strip() or _own_model(name)
        if own:
            env["RECLAUDE_FALLBACK_MODEL"] = own
    return env


def _own_model(name: str) -> str:
    try:
        from .runner_settings import _catalogs, _current

        value = _current(name, (_catalogs.get("claude") or {}).get("models") or [])
        return str(value.get("resolved") or value.get("model") or "")
    except Exception:  # noqa: BLE001 — unreadable settings: a run that did change its model is still caught
        return ""


def changed_model(meta: dict) -> str:
    """The model a runner moved a team's run to by itself although the policy says not to ("" = none)."""
    if policy()["switch_model"]:
        return ""
    if meta.get("model_switch") == "preflight":
        return str(meta.get("model_switch_to") or "")
    return str(meta.get("auto_resume_model") or "")


# --- when is it back --------------------------------------------------------------------------------

_MONTHS = {m: i for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}
_FULL = re.compile(r"(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::\d{2})?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?")
_MONTH_DAY = re.compile(r"(?<![\d-])(\d{1,2})(?:-|月)(\d{1,2})日?\s+(\d{1,2}):(\d{2})")
_CLOCK = re.compile(r"(?<![\d:])(\d{1,2}):(\d{2})(?!:?\d)")
_AMPM = re.compile(r"(?:(?P<mon>[A-Za-z]{3,9})\.?\s+(?P<day>\d{1,2}),?\s+(?:at\s+)?)?(?P<hour>\d{1,2})(?::(?P<minute>\d{2}))?\s*"
                   r"(?P<ampm>[ap])\.?m\b\.?(?:\s*\((?P<tz>[A-Za-z_/+-]{2,40})\))?", re.I)
_EPOCH = re.compile(r"(?:resets?_?at|resets_in)\W{1,6}(1\d{9})(?:\d{3})?\b", re.I)
_SPAN = re.compile(r"(\d+(?:\.\d+)?)\s*(天|days?|d|小时|hours?|hrs?|h|分钟|分|minutes?|mins?|m|秒|seconds?|secs?|s)(?![A-Za-z])", re.I)
_SPAN_LEAD = re.compile(r"(?:约|try again in|retry (?:after|in)|resets? in|再过|还要)\s*((?:\d+(?:\.\d+)?\s*[^\d，。；;,.（）()]{1,9}\s*){1,4})", re.I)
_RESET_WORDS = re.compile(r"重置|恢复|reset|try again|retry|available", re.I)


def _unit(word: str) -> int:
    word = word.lower()
    if word.startswith(("天", "d")):
        return 86400
    if word.startswith(("小时", "h")):
        return 3600
    if word.startswith(("分", "m")):
        return 60
    return 1


def _sane(ts: Optional[float], at: float) -> Optional[int]:
    return int(ts) if ts is not None and at - 300 < ts < at + RESET_MAX else None


def _next(at: float, tz: Any, hour: int, minute: int, month: int = 0, day: int = 0) -> Optional[float]:
    """The next moment that reads like this on a clock in *tz*."""
    base = datetime.fromtimestamp(at, tz)
    try:
        if month:
            out = base.replace(month=month, day=day, hour=hour, minute=minute, second=0, microsecond=0)
            return (out if out.timestamp() > at - 86400 else out.replace(year=out.year + 1)).timestamp()
        out = base.replace(hour=hour, minute=minute, second=0, microsecond=0)
        return (out if out.timestamp() > at - 300 else out + timedelta(days=1)).timestamp()
    except ValueError:
        return None


def parse_reset(text: Any, at: Optional[float] = None) -> Optional[int]:
    """When the quota is back, from a runner's own words (epoch seconds; None when they do not say).
    *at*: when it was written (a clock time or 「约 3 小时后」 counts from there). Times without a zone
    are Beijing time, as every script here writes them."""
    at = float(at or time.time())
    text = str(text or "").strip()
    if not text:
        return None
    if match := _EPOCH.search(text):
        if found := _sane(float(match.group(1)), at):
            return found
    # Only the parts that speak of the reset: an answer is full of other times.
    pieces = [p for p in re.split(r"[\n。；;]", text) if p.strip()]
    parts = pieces if len(pieces) == 1 and len(text) <= 40 else [p for p in pieces if _RESET_WORDS.search(p)]
    for part in parts:
        for match in _FULL.finditer(part):
            zone = match.group(6)
            try:
                tz = BEIJING if not zone else timezone.utc if zone == "Z" else datetime.strptime(zone.replace(":", ""), "%z").tzinfo
                stamp = datetime(*(int(match.group(i)) for i in range(1, 6)), tzinfo=tz).timestamp()
            except ValueError:
                continue
            if found := _sane(stamp, at):
                return found
        if match := _SPAN_LEAD.search(part):
            seconds = sum(float(n) * _unit(u) for n, u in _SPAN.findall(match.group(1)))
            if seconds and (found := _sane(at + seconds, at)):
                return found
        if match := _MONTH_DAY.search(part):
            if found := _sane(_next(at, BEIJING, int(match.group(3)), int(match.group(4)), int(match.group(1)), int(match.group(2))), at):
                return found
        if match := _AMPM.search(part):
            hour = int(match.group("hour")) % 12 + (12 if match.group("ampm").lower() == "p" else 0)
            month = _MONTHS.get(str(match.group("mon") or "")[:3].lower(), 0)
            try:
                tz = ZoneInfo(match.group("tz")) if match.group("tz") else BEIJING
            except Exception:  # noqa: BLE001 — an abbreviation is not a zone name
                tz = BEIJING
            if found := _sane(_next(at, tz, hour, int(match.group("minute") or 0), month, int(match.group("day") or 0) if month else 0), at):
                return found
        if match := _CLOCK.search(part):
            if int(match.group(1)) < 24 and (found := _sane(_next(at, BEIJING, int(match.group(1)), int(match.group(2))), at)):
                return found
    return None


def beijing(ts: Any, at: Optional[int] = None) -> str:
    """「23:30」 today, 「明天 02:10」, else 「12-28 09:00」 (Beijing time)."""
    try:
        when, today = datetime.fromtimestamp(int(ts), BEIJING), datetime.fromtimestamp(at or now(), BEIJING)
    except (TypeError, ValueError, OverflowError, OSError):
        return ""
    days = (when.date() - today.date()).days
    return when.strftime({0: "%H:%M", 1: "明天 %H:%M"}.get(days, "%m-%d %H:%M"))


def stamp(ts: Any) -> str:
    """「2026-12-22 23:30 +0800」: the way the runner scripts write a time (``parse_reset`` reads it back)."""
    try:
        return datetime.fromtimestamp(int(ts), BEIJING).strftime("%Y-%m-%d %H:%M +0800")
    except (TypeError, ValueError, OverflowError, OSError):
        return ""


def left(ts: Any, at: Optional[int] = None) -> str:
    """「1 小时 12 分钟」 until *ts*."""
    try:
        minutes = max(0, int(ts) - (at or now()) + 59) // 60
    except (TypeError, ValueError):
        return ""
    if minutes < 1:
        return "不到 1 分钟"
    days, hours, rest = minutes // 1440, minutes % 1440 // 60, minutes % 60
    if days:
        return f"{days} 天" + (f" {hours} 小时" if hours else "")
    return (f"{hours} 小时" + (f" {rest} 分钟" if rest else "")) if hours else f"{rest} 分钟"


# --- which limit was it ----------------------------------------------------------------------------

_WEEKLY = re.compile(r"周额度|每周|weekly|seven.?day|7.?day|本周", re.I)
_FIVE_HOUR = re.compile(r"5\s*小时|five.?hour|5.?h(?:our)?\b|session limit", re.I)
_MODEL = re.compile(r"按模型单独|模型专属|\b(opus|sonnet|haiku|fable)\b[^，。\n]{0,12}(?:额度|limit)", re.I)


def is_quota_kind(kind: Any) -> bool:
    """A runner's own ``failure_kind`` that says quota (``quota_window``, ``model_limit``, …)."""
    kind = str(kind or "")
    return runners._RECLAUDE_FAIL_KIND.get(kind) == "quota" or "quota" in kind


def window_of(text: str, kind: Any = "") -> str:
    text = str(text or "")[:4000]
    if str(kind or "") == "model_limit" or (_MODEL.search(text) and not _WEEKLY.search(text.split("额度", 1)[0][-12:])):
        return "model"
    if _FIVE_HOUR.search(text) and not (_WEEKLY.search(text) and re.search(r"(?:周额度|每周)[^，。]{0,12}(?:用完|0%)", text)):
        return "five_hour"
    return "weekly" if _WEEKLY.search(text) else "account"


def _rejected(run_dir: Path) -> dict:
    """The last refused ``rate_limit_event`` of a Claude run's stream."""
    try:
        tail, _ = read_log_tail(run_dir / "events.jsonl", 256 * 1024)
    except OSError:
        return {}
    for line in reversed(tail.splitlines()):
        if "rate_limit" not in line:
            continue
        try:
            info = json.loads(line).get("rate_limit_info") or {}
        except (ValueError, AttributeError):
            continue
        if isinstance(info, dict) and str(info.get("status") or "").lower() == "rejected":
            return info
    return {}


def limit_of_run(run_dir: Path, meta: Optional[dict] = None, reason: str = "") -> dict:
    """{window, reset_at, model, text} of the limit that stopped a runner's run."""
    meta = meta or {}
    ended = runners._iso_or_text_ts(meta.get("ended_at")) or time.time()
    info = _rejected(run_dir)
    kind = str(info.get("rateLimitType") or "")
    note = ""
    try:  # the runner's own account of why it stopped comes last
        note, _ = read_log_tail(run_dir / "result.md", 6000)
    except OSError:
        pass
    text = f"{reason}\n{note}"
    window = {"five_hour": "five_hour", "seven_day": "weekly"}.get(kind) or ("model" if kind else window_of(text, meta.get("failure_kind")))
    if meta.get("failure_kind") == "model_limit":
        window = "model"
    reset = None
    try:
        reset = _sane(float(info["resetsAt"]) if info.get("resetsAt") else None, ended)
    except (TypeError, ValueError):
        pass
    reset = reset or parse_reset(meta.get("auto_resume_at"), ended) or parse_reset(text, ended)
    model = ""
    if window == "model":
        match = re.search(r"\b(opus|sonnet|haiku|fable)\b", f"{kind} {text}", re.I)
        model = match.group(1).capitalize() if match else ""
    return {"window": window, "reset_at": reset, "model": model, "text": redact(reason, 240)}


def limit_of_check(info: dict) -> dict:
    """The same from a runner's availability (``runners.check``): found before anything started."""
    text = str(info.get("reason") or "")
    spent = [w for w in (info.get("usage") or {}).get("windows") or [] if w.get("remaining") == 0]
    last = max(spent, key=lambda w: w.get("reset_at") or 0, default=None)
    checked = info.get("checked_at") or None
    return {"window": (last or {}).get("key") or window_of(text), "model": "", "text": redact(text, 240),
            "reset_at": (last or {}).get("reset_at") or parse_reset(info.get("resume_at"), checked) or parse_reset(text, checked)}


def is_quota_check(info: Optional[dict]) -> bool:
    """A runner that is not available because of quota (now, or its last run just failed for it)."""
    info = info or {}
    return info.get("available") is False and (info.get("state") == "quota" or info.get("fail_kind") == "quota")


def stays(info: Optional[dict]) -> bool:
    """A chosen runner that is only out of quota keeps its work: the task pauses and asks when it is about
    to start, instead of being given to a backup beforehand (a new plan, a plain retry)."""
    return is_quota_check(info) and not policy()["switch_runner"] and pauses(limit_of_check(info or {})["window"])


# --- what is left ------------------------------------------------------------------------------------

USAGE_SCRIPTS = {"officlaude": "officlaude-quota.py", "codex": "codex-quota.py", "offiagy": "offiagy-quota.py"}
_LEFT = re.compile(r"([^·：:|]+?)\s*剩余\s*\**(\d{1,3})%\**\s*(?:（([^）]*?)\s*重置）)?")
_USED = re.compile(r"(5 小时额度|周额度)已用\s*(\d{1,3})(?:\.\d+)?%")
_usage: dict[str, dict] = {}
_usage_lock = threading.Lock()


def _window_key(label: str) -> str:
    if re.search(r"5 小时", label):
        return "five_hour"
    if re.search(r"每日|24 小时", label):
        return "daily"
    return "weekly" if re.search(r"每周|周", label) else "account"


def parse_usage(line: str, at: Optional[float] = None) -> list[dict]:
    """The windows a quota script printed: [{key, label, remaining, reset_at}]."""
    clean = str(line or "").replace("**", "")
    clean = clean.split("：", 1)[1] if re.match(r"^[^：]{0,30}额度：", clean) else clean
    rows = [{"key": _window_key(label), "label": label.strip(" ·"), "remaining": min(100, int(pct)),
             "reset_at": parse_reset(reset, at) if reset else None} for label, pct, reset in _LEFT.findall(clean)]
    if not rows:  # reclaude's preflight says what is used
        rows = [{"key": _window_key(label), "label": label, "remaining": max(0, 100 - int(pct)), "reset_at": None}
                for label, pct in _USED.findall(clean)]
    return rows


def _own(window: dict) -> bool:
    """A window every run of the account counts against (「Gemini 4 Argon 每周」 is one model's)."""
    return window["key"] in ("five_hour", "weekly", "daily") and not re.search(r"\d\s+[A-Z][a-z]+ 每周", window["label"])


def remember_usage(name: str, windows: list[dict], text: str = "") -> dict:
    """What a check just learned about *name* (kept for the picker, which never waits)."""
    own = [w for w in windows if _own(w)]
    remaining = min((w["remaining"] for w in own), default=None)
    state = "unknown" if remaining is None else "exhausted" if remaining == 0 else "low" if remaining <= 10 else "ok"
    entry = {"state": state, "remaining": remaining, "windows": windows, "text": redact(text, 200), "checked_at": now()}
    with _usage_lock:
        _usage[name] = entry
    return entry


def forget_usage(name: str = "") -> None:
    with _usage_lock:
        if name:
            _usage.pop(name, None)
        else:
            _usage.clear()


def usage(name: str) -> Optional[dict]:
    """The last known usage of *name*'s account (None: never read, or it cannot be read)."""
    with _usage_lock:
        entry = _usage.get(name)
    return json.loads(json.dumps(entry)) if entry else None


def read_usage(name: str, timeout: int = 8) -> Optional[dict]:
    """Ask the account now, with the read-only script of the runner (no model call, no quota used);
    None when the runner has none or it could not tell."""
    script = USAGE_SCRIPTS.get(name)
    path = os.path.join(runners._SCRIPTS, script) if script else ""
    if not path or not os.path.isfile(path):
        return None
    code, out = runners._run(["python3", path, "--timeout", str(timeout)], timeout=runners.PROBE_TIMEOUT)
    lines = [line for line in (out or "").strip().splitlines() if line.strip()]
    if code != 0 or not lines or "⚠️" in lines[-1]:
        return None
    windows = parse_usage(lines[-1])
    return remember_usage(name, windows, lines[-1].replace("**", "")) if windows else None


def spent_reset(entry: dict) -> Optional[int]:
    """When an account with a used-up window can work again: its last spent window's reset."""
    return max((w["reset_at"] for w in entry.get("windows") or [] if w["remaining"] == 0 and _own(w) and w.get("reset_at")),
               default=None)


def runner_table(availability: Optional[dict] = None) -> list[dict]:
    """Every runner for the 「换人」 picker: who can take over now and what is left on its account.
    ``light``: green (can work), red (limited), grey (cannot work), white (not known)."""
    avail = availability if availability is not None else runners.peek()
    rows = []
    for spec in runners.SPECS:
        info = avail.get(spec.name) or {}
        known = usage(spec.name) or info.get("usage") or {}
        limited = is_quota_check(info) or known.get("state") == "exhausted"
        reset = (spent_reset(known) if known else None) or (limit_of_check(info)["reset_at"] if limited else None)
        available = info.get("available")
        remaining = known.get("remaining")
        if limited:
            light, text = "red", "额度耗尽" + (f"，{beijing(reset)} 恢复" if reset else "")
        elif available is False:
            light, text = "grey", redact(info.get("reason") or "现在不可用", 80)
        elif available is None:
            light, text = "white", "还没检测"
        elif remaining is not None:
            light, text = "green", f"剩余 {remaining}%"
        else:
            light, text = "green", "可用，额度未知" if spec.family != "hermes" else "可用"
        rows.append({"name": spec.name, "label": spec.label, "family": spec.family, "engine": spec.engine,
                     "light": light, "text": text, "available": bool(available) and not limited, "remaining": remaining,
                     "takes_model": bool(spec.model_via), "models": runners.runner_models(spec.name),
                     "reset_at": reset, "windows": known.get("windows") or [], "checked_at": known.get("checked_at") or info.get("checked_at") or 0})
    return rows
