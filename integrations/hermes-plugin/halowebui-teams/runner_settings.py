"""The default model and thinking effort of every background runner, for HaloWebUI's
「Hermes 模型 → Runner」 tab.

  GET /v1/halo-teams/runner-settings[?refresh=1]   {runners: [row]}
  PUT /v1/halo-teams/runner-settings               {changes: {name: {model, effort, long_context?, follow?, was?}}}

There is no second copy of these settings: each runner's own configuration file is read and written,
so the terminal, /officlaude & co. and the 协作台 all start with what the page shows.

  officlaude   ~/.claude-official/settings.json: ``model``, ``effortLevel`` and
               ``modelSettings.<model>.effortLevel`` (what current models read)
  reclaude     the same file through claude-shared-ensure ("follow"), or its own overlay
               ~/.claude-shared/reclaude-settings.json, which that script merges last
  cchclaude / anyclaude   the settings file their wrapper passes: ``env.ANTHROPIC_MODEL``, ``effortLevel``
  codex        ~/.codex/config.toml: ``model``, ``model_reasoning_effort``
  offiagy      ``offiagy_model`` in halo-teams-runners.json; its effort is part of the model id
  agy          ``agy_model`` / ``agy_effort`` there (agy_gateway.py); empty = Hermes' gemini-chat

What can be picked comes from the runners themselves (cached for an hour, ``refresh`` asks again):
Claude Code's initialize handshake (no model request, no quota), ``codex debug models``,
``offiagy models`` and the model lists of the relays.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Optional

from . import runners
from .common import logger, redact
from .teams import TeamError

NAMES = ("officlaude", "reclaude", "cchclaude", "anyclaude", "codex", "offiagy", "agy")
RELAYS = ("cchclaude", "anyclaude")

OFFICIAL_SETTINGS = Path(os.environ.get("HALO_TEAMS_OFFICLAUDE_SETTINGS", "/root/.claude-official/settings.json"))
RECLAUDE_OVERLAY = Path(os.environ.get("HALO_TEAMS_RECLAUDE_OVERLAY", "/root/.claude-shared/reclaude-settings.json"))
CLAUDE_ENSURE = os.environ.get("HALO_TEAMS_CLAUDE_ENSURE", "/root/.local/bin/claude-shared-ensure")

CATALOG_TTL = 3600
CATALOG_TIMEOUT = 40
COMMON_MAX = 40            # a list this short is shown whole; longer ones show the usual models first
# Claude Code does not keep "max" (written to settings it silently runs at the model's default), and the
# environment variable that would force it also overrides a single run's --effort.
CLAUDE_NOT_KEPT = ("max",)
AGY_EFFORTS = ("low", "medium", "high", "xhigh", "max")  # agy --effort; "none" is refused for gateway models
EFFORT_ORDER = ("none", "minimal", "low", "medium", "high", "xhigh", "max")
_LONG = "[1m]"
_VARIANT = re.compile(r"(.+)-(none|minimal|low|medium|high|xhigh|max)")

SCOPE = {
    "officlaude": "/officlaude、协作台和终端里的 officlaude",
    "reclaude": "/reclaude、协作台和终端里的 reclaude，切到哪个组织都一样",
    "cchclaude": "/cchclaude、协作台和终端里的 cchclaude",
    "anyclaude": "/anyclaude、协作台和终端里的 anyclaude",
    "codex": "/codex、协作台和终端里的 codex",
    "offiagy": "/offiagy 和协作台；终端里直接开的 offiagy 用 AGY 自己选的模型",
    "agy": "/agy、协作台和终端里的 agy；回答卡片不受影响",
}

_write_lock = threading.RLock()
_catalogs: dict[str, dict] = {}
_catalog_locks = {key: threading.Lock() for key in ("claude", "codex", "agy", *RELAYS)}


# --- what can be picked ---------------------------------------------------------------------------

def _catalog(key: str, fetch: Callable[[], list], force: bool) -> dict:
    """{at, models, error}: the cached list, or a new one. A failed read keeps the last list."""
    def fresh() -> bool:
        entry = _catalogs.get(key)
        return bool(entry and entry["models"] and time.time() - entry["at"] < CATALOG_TTL)

    started = time.time()
    if fresh() and not force:
        return _catalogs[key]
    with _catalog_locks[key]:
        entry = _catalogs.get(key) or {"at": 0.0, "models": [], "error": ""}
        if fresh() and (not force or entry["at"] >= started):  # someone else just read it
            return entry
        try:
            models = fetch()
            if not models:
                raise ValueError("返回列表为空")
            entry = {"at": time.time(), "models": models, "error": ""}
        except Exception as exc:  # noqa: BLE001 — shown on the page, the other runners still load
            logger.warning("halowebui-teams: %s model list failed: %s", key, type(exc).__name__)
            entry = {**entry, "error": f"模型列表没读到：{redact(str(exc) or type(exc).__name__, 140)}"}
        _catalogs[key] = entry
        return entry


def _env() -> dict:
    return {**os.environ, "PATH": runners._gateway_path() + ":/root/.local/bin"}


def _claude_models() -> list[dict]:
    """Claude Code's own model picker, from the SDK's initialize handshake."""
    request = json.dumps({"type": "control_request", "request_id": "models",
                          "request": {"subtype": "initialize"}}) + "\n"
    proc = subprocess.Popen(
        [runners._which("officlaude") or "officlaude", "-p", "--input-format", "stream-json", "--output-format",
         "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=_env(), cwd="/tmp")
    timer = threading.Timer(CATALOG_TIMEOUT, proc.kill)
    timer.start()
    try:
        proc.stdin.write(request)
        proc.stdin.flush()
        for line in proc.stdout:
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if isinstance(message, dict) and message.get("type") == "control_response":
                return _parse_claude_models((message.get("response") or {}).get("response") or {})
        raise ValueError("Claude Code 没有返回模型列表")
    finally:
        timer.cancel()
        proc.kill()
        proc.stdin.close()
        proc.stdout.close()
        proc.wait()


def _parse_claude_models(response: dict) -> list[dict]:
    out = []
    for row in response.get("models") or []:
        value, resolved = str(row.get("value") or ""), str(row.get("resolvedModel") or "")
        if value and resolved:
            out.append({"id": value, "resolved": resolved, "name": str(row.get("displayName") or value),
                        "efforts": [e for e in row.get("supportedEffortLevels") or [] if e not in CLAUDE_NOT_KEPT]})
    return out


def _codex_models() -> list[dict]:
    proc = subprocess.run([runners._which("codex") or "codex", "debug", "models"], capture_output=True, text=True,
                          timeout=CATALOG_TIMEOUT, env=_env(), cwd="/tmp")
    if proc.returncode:
        raise ValueError(runners.failure_line(proc.stderr) or f"codex debug models 退出码 {proc.returncode}")
    return [{"id": m["slug"], "name": m.get("display_name") or m["slug"],
             "efforts": [level["effort"] for level in m.get("supported_reasoning_levels") or []],
             "default_effort": m.get("default_reasoning_level") or ""}
            for m in json.loads(proc.stdout).get("models") or [] if m.get("visibility") == "list"]


def _get_json(url: str, headers: dict) -> dict:
    request = urllib.request.Request(url, headers={**headers, "User-Agent": "halowebui-teams/runner-check"})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=20) as resp:
        return json.loads(resp.read())


def _model_ids(ids: Any) -> list[dict]:
    """Relay model names as rows; names no runner option can carry are left out."""
    seen = dict.fromkeys(_bare(str(i)) for i in ids)
    return [{"id": i} for i in seen if runners.MODEL_RE.fullmatch(i)]


def _relay_models(name: str) -> list[dict]:
    env = runners._json_file(_relay_file(name)).get("env") or {}
    base, key = str(env.get("ANTHROPIC_BASE_URL") or "").rstrip("/"), str(env.get("ANTHROPIC_AUTH_TOKEN") or
                                                                      env.get("ANTHROPIC_API_KEY") or "")
    if not base or not key:
        raise ValueError("设置文件里没有中转地址或密钥")
    data = _get_json(base + "/v1/models?limit=1000",
                     {"x-api-key": key, "Authorization": f"Bearer {key}", "anthropic-version": "2023-06-01"})
    return _model_ids(m.get("id") for m in data.get("data") or [])


def _agy_gateway():
    """(agy_gateway module, its environment) of the installed agy runner; None when it is not there."""
    script = os.path.join(runners._SCRIPTS, "agy_gateway.py")
    if not os.path.isfile(script):
        return None
    spec = importlib.util.spec_from_file_location("_halo_agy_gateway_settings", script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module, {**os.environ, "HERMES_HOME": runners._HOME}


def _agy_models() -> list[dict]:
    module, env = _agy_gateway() or (None, None)
    if module is None:
        raise ValueError("没有安装 agy_gateway.py")
    details = module.provider_details(env)
    data = _get_json(details["base_url"].rstrip("/") + "/v1beta/models?pageSize=1000",
                     {"x-goog-api-key": details["api_key"]})
    return _model_ids(str(m.get("name") or "").removeprefix("models/") for m in data.get("models") or [])


def _offiagy_families(listed: list[dict]) -> list[dict]:
    """``offiagy models`` lists one id per effort (gemini-4-neon-high): one row per model, with the
    efforts it comes in. ``bare``: the id also exists without an effort."""
    rows: dict[str, dict] = {}
    for m in listed:
        match = _VARIANT.fullmatch(m["id"])
        base, effort = match.groups() if match else (m["id"], "")
        name = re.sub(r"\s*\([^()]*\)$", "", m["name"]) if effort else m["name"]
        row = rows.setdefault(base, {"id": base, "name": name, "efforts": [], "bare": False})
        if effort:
            row["efforts"].append(effort)
        else:
            row["bare"] = True
    for row in rows.values():
        row["efforts"].sort(key=EFFORT_ORDER.index)
    return list(rows.values())


def _usual_names() -> set[str]:
    """The gateway names Hermes itself is configured with (gpt-chat, claude-chat …)."""
    try:
        from .plan import configured_models

        return {str(m["model"]) for m in configured_models()}
    except Exception:  # noqa: BLE001
        return set()


# --- files ----------------------------------------------------------------------------------------

def _bare(model: str) -> str:
    return re.sub(r"\[1m\]$", "", model, flags=re.IGNORECASE)


def _relay_file(name: str) -> Path:
    return Path(runners._settings_file(runners.BY_NAME[name]))


def _write_text(path: Path, text: str) -> None:
    """Replace *path* in one step; owner-only unless the file already is more open."""
    path = Path(os.path.realpath(path))
    mode = path.stat().st_mode & 0o777 if path.exists() else 0o600
    tmp = path.with_name(f".{path.name}.halo-{os.getpid()}.tmp")
    try:
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            os.fchmod(out.fileno(), mode)
            out.write(text)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _read_json(path: Path) -> dict:
    """For a write: a broken or missing file is an error, never replaced by an empty one."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise TeamError(400, f"{path} 读不出来或不是合法 JSON，先在服务器上修好再改") from None
    if not isinstance(data, dict):
        raise TeamError(400, f"{path} 不是 JSON 对象，先在服务器上修好再改")
    return data


def _write_json(path: Path, data: dict) -> None:
    _write_text(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def _put(data: dict, key: str, value: str) -> None:
    if value:
        data[key] = value
    else:
        data.pop(key, None)


# --- current values -------------------------------------------------------------------------------

def _resolve(model: str, catalog: list[dict]) -> str:
    """The full model name behind an alias ("opus"); "" when it is an alias the catalog lacks."""
    wanted = model or "default"
    for row in catalog:
        if row["id"] == wanted:
            return _bare(row["resolved"])
    return _bare(model) if "-" in model else ""


def _claude_value(data: dict, catalog: list[dict]) -> dict:
    model = str(data.get("model") or "")
    model = "" if model == "default" else model
    resolved = _resolve(model, catalog)
    own = (data.get("modelSettings") or {}).get(resolved) or {}
    # Without the per-model entry current models ignore effortLevel and run at their default.
    return {"model": model, "effort": str(own.get("effortLevel") or ""), "resolved": resolved}


def claude_effort(name: str, model: str) -> str:
    """The saved effort of officlaude / reclaude for the model a run reported (labels only)."""
    data = runners._json_file(OFFICIAL_SETTINGS)
    if name == "reclaude":
        overlay = runners._json_file(RECLAUDE_OVERLAY)
        own = (overlay.get("modelSettings") or {}).get(_bare(model)) or {}
        if "effortLevel" in own:
            return str(own["effortLevel"] or "")
    return str(((data.get("modelSettings") or {}).get(_bare(model)) or {}).get("effortLevel") or "")


def _current(name: str, claude: list[dict]) -> dict:
    """{model, effort, resolved?, long_context?, follow?} as the runner would start now."""
    if name == "officlaude":
        return _claude_value(runners._json_file(OFFICIAL_SETTINGS), claude)
    if name == "reclaude":
        overlay = runners._json_file(RECLAUDE_OVERLAY)
        return {**_claude_value(overlay or runners._json_file(OFFICIAL_SETTINGS), claude), "follow": not overlay}
    if name in RELAYS:
        data = runners._json_file(_relay_file(name))
        raw = str((data.get("env") or {}).get("ANTHROPIC_MODEL") or "")
        model = _bare(raw)
        own = (data.get("modelSettings") or {}).get(model) or {}
        return {"model": model, "effort": str(own.get("effortLevel") or data.get("effortLevel") or ""),
                "long_context": raw != model}
    if name == "codex":
        model, effort = runners._codex_config()
        return {"model": model, "effort": effort}
    data = runners._json_file(runners.OVERRIDE_FILE)
    if name == "offiagy":
        saved = str(data.get("offiagy_model") or "")
        match = _VARIANT.fullmatch(saved)
        return {"model": match[1], "effort": match[2]} if match else {"model": saved, "effort": ""}
    return {"model": str(data.get("agy_model") or ""), "effort": str(data.get("agy_effort") or "")}


# --- rows -----------------------------------------------------------------------------------------

def _load(force: bool) -> dict[str, dict]:
    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = {"claude": pool.submit(_catalog, "claude", _claude_models, force),
                "codex": pool.submit(_catalog, "codex", _codex_models, force),
                "agy": pool.submit(_catalog, "agy", _agy_models, force),
                "offiagy": pool.submit(runners.offiagy_models, force=force)}
        for name in RELAYS:
            jobs[name] = pool.submit(_catalog, name, lambda n=name: _relay_models(n), force)
        out = {key: job.result() for key, job in jobs.items()}
    cache = runners._offiagy_models_cache
    out["offiagy"] = {"at": cache["at"], "models": _offiagy_families(out["offiagy"]), "error": cache["error"]}
    return out


def _claude_default_efforts(claude: list[dict]) -> list[str]:
    default = next((m for m in claude if m["id"] == "default"), None)
    return list(default["efforts"]) if default else [e for e in runners.CLAUDE_EFFORTS if e not in CLAUDE_NOT_KEPT]


def _relay_rows(listed: list[dict], claude: list[dict], usual: set[str]) -> list[dict]:
    """The relay's names, with Claude Code's efforts where it knows the model; ``common`` marks the ones
    shown before searching."""
    known = {_bare(m["resolved"]): m for m in claude}
    out = []
    for row in listed:
        match = known.get(row["id"])
        item = {"id": row["id"], "common": len(listed) <= COMMON_MAX or bool(match) or row["id"] in usual}
        if match:
            item.update(name=match["name"] if match["id"] != "default" else row["id"], efforts=match["efforts"])
        out.append(item)
    return out


def _row(name: str, catalogs: dict[str, dict], usual: set[str]) -> dict:
    spec, claude = runners.BY_NAME[name], catalogs["claude"]["models"]
    source = catalogs["claude" if name in ("officlaude", "reclaude") else name]
    row = {"name": name, "label": spec.label, "engine": spec.engine, "scope": SCOPE[name], "editable": True,
           "reason": "", "default_model": None, "effort_optional": True, **_current(name, claude),
           "models_at": int(source["at"]), "error": source["error"]}
    if name in ("officlaude", "reclaude"):
        default = next((m for m in claude if m["id"] == "default"), None)
        row["models"] = [{**m, "common": True} for m in claude if m["id"] != "default"]
        row["efforts"] = _claude_default_efforts(claude)
        row["default_model"] = f"Claude Code 默认{'（' + default['resolved'] + '）' if default else ''}"
    elif name in RELAYS:
        row["models"], row["efforts"] = _relay_rows(source["models"], claude, usual), _claude_default_efforts(claude)
    elif name == "codex":
        row["models"] = [{**m, "common": True} for m in source["models"]]
        row["efforts"] = list(runners.CODEX_EFFORTS)
    elif name == "offiagy":
        row["models"] = [{**m, "common": True} for m in source["models"]]
        row["efforts"], row["effort_optional"] = [], False
        label = str(runners._json_file(runners.AGY_SETTINGS).get("model") or "")
        row["default_model"] = f"AGY 默认{'（' + label + '）' if label else ''}"
    else:
        row["models"] = _relay_rows(source["models"], [], usual)
        row["efforts"], row["default_model"] = list(AGY_EFFORTS), "跟随 Hermes 网关的 gemini-chat"
        if not _agy_on_gateway():
            row.update(editable=False, error="", models=[],
                       reason="agy 现在用 Google 账号登录，模型由 AGY 自己的设置决定")
    current = next((m for m in row["models"] if m["id"] == row["model"]), None)
    if current:
        current["common"] = True
    elif row["model"]:  # set by hand, or the list could not be read: it stays selectable
        row["models"].insert(0, {"id": row["model"], "common": True, "listed": False})
    return row


def _agy_on_gateway() -> bool:
    try:
        module, env = _agy_gateway() or (None, None)
        return bool(module and module.api_key_mode(env))
    except Exception:  # noqa: BLE001
        return False


def get(*, refresh: bool = False) -> dict:
    catalogs, usual = _load(refresh), _usual_names()
    return {"runners": [_row(name, catalogs, usual) for name in NAMES]}


# --- saving ---------------------------------------------------------------------------------------

def _describe(value: dict) -> str:
    return " · ".join(filter(None, (value.get("model") or "默认模型", value.get("effort")))) + (
        "（跟随 officlaude）" if value.get("follow") else "")


def _check(row: dict, wanted: dict) -> dict:
    """The change as clean values, or the reason it cannot be saved."""
    name, label = row["name"], row["label"]
    if not row["editable"]:
        raise TeamError(400, f"{label}：{row['reason']}")
    was = wanted.get("was")
    if isinstance(was, dict) and any(key in row and was[key] != row[key] for key in was):
        raise TeamError(409, f"{label} 的设置刚在别处改过，现在是 {_describe(row)}；请重新读取后再改")
    out = {"model": str(wanted.get("model") or "").strip(), "effort": str(wanted.get("effort") or "").strip(),
           "long_context": bool(wanted.get("long_context")), "follow": bool(wanted.get("follow"))}
    if name == "reclaude" and out["follow"]:
        return out
    model, effort = out["model"], out["effort"]
    if not model and row["default_model"] is None:
        raise TeamError(400, f"{label}：要选一个模型")
    if model and not runners.MODEL_RE.fullmatch(model):
        raise TeamError(400, f"{label}：「{model[:40]}」不是合法的模型 ID")
    known = next((m for m in row["models"] if m["id"] == model), None)
    allowed = known["efforts"] if known and "efforts" in known else row["efforts"]
    if effort and effort not in allowed and effort != row["effort"]:
        raise TeamError(400, f"{label}：{model or '默认模型'} 的思考强度只能是 {' / '.join(allowed) or '默认'}")
    if name == "offiagy" and known and known.get("efforts") and not effort and not known.get("bare"):
        raise TeamError(400, f"{label}：{model} 要选一个思考强度")
    return out


def _claude_values(value: dict, claude: list[dict]) -> tuple[str, str, str]:
    resolved = _resolve(value["model"], claude)
    if not resolved:
        raise TeamError(502, "读不到 Claude Code 的模型列表，没法确定强度该写给哪个模型；请刷新后再试")
    return value["model"], value["effort"], resolved


def _save_official(value: dict, claude: list[dict]) -> None:
    model, effort, resolved = _claude_values(value, claude)
    data = _read_json(OFFICIAL_SETTINGS)
    _put(data, "model", model)
    _put(data, "effortLevel", effort)
    per_model = data.setdefault("modelSettings", {})
    if effort:
        per_model.setdefault(resolved, {"autoCompactWindow": "auto"})["effortLevel"] = effort
    else:
        per_model.get(resolved, {}).pop("effortLevel", None)
    _write_json(OFFICIAL_SETTINGS, data)


def _save_reclaude(value: dict, claude: list[dict]) -> None:
    if value["follow"]:
        RECLAUDE_OVERLAY.unlink(missing_ok=True)
        return
    model, effort, resolved = _claude_values(value, claude)
    # null = "not set here": claude-shared-ensure then drops officlaude's value too.
    _write_json(RECLAUDE_OVERLAY, {"model": model or None, "effortLevel": effort or None,
                                   "modelSettings": {resolved: {"effortLevel": effort or None}}})


def _save_relay(name: str, value: dict) -> None:
    path = _relay_file(name)
    data = _read_json(path)
    data.setdefault("env", {})["ANTHROPIC_MODEL"] = value["model"] + (_LONG if value["long_context"] else "")
    _put(data, "effortLevel", value["effort"])
    own = (data.get("modelSettings") or {}).get(value["model"])
    if isinstance(own, dict):  # it would win over effortLevel
        own.pop("effortLevel", None)
    _write_json(path, data)


def _toml_top(text: str, key: str, value: str) -> str:
    """*text* with the top-level ``key = "value"`` set (removed when empty); everything else as it was."""
    lines = text.splitlines(keepends=True)
    end = next((i for i, line in enumerate(lines) if line.lstrip().startswith("[")), len(lines))
    pattern = re.compile(rf"\s*{re.escape(key)}\s*=")
    at = next((i for i, line in enumerate(lines[:end]) if pattern.match(line)), None)
    new = [f"{key} = {json.dumps(value)}\n"] if value else []
    if at is None:
        lines[0:0] = new
    else:
        lines[at:at + 1] = new
    return "".join(lines)


def _save_codex(value: dict) -> None:
    import tomllib

    path = runners.CODEX_CONFIG
    try:
        text = path.read_text(encoding="utf-8")
        expected = tomllib.loads(text)
    except (OSError, ValueError):
        raise TeamError(400, f"{path} 读不出来或不是合法 TOML，先在服务器上修好再改") from None
    for key, val in (("model", value["model"]), ("model_reasoning_effort", value["effort"])):
        text = _toml_top(text, key, val)
        _put(expected, key, val)
    if tomllib.loads(text) != expected:
        raise TeamError(400, f"{path} 的写法比较特殊，没法安全地自动改，请在服务器上改")
    _write_text(path, text)


def _save_overrides(name: str, value: dict) -> None:
    with runners._override_lock:
        data = runners._read_override_for_write()
        if name == "offiagy":
            _put(data, "offiagy_model", "-".join(filter(None, (value["model"], value["effort"])))
                 if value["model"] else "")
        else:
            _put(data, "agy_model", value["model"])
            _put(data, "agy_effort", value["effort"])
        runners._write_override(data)


def _sync_reclaude() -> None:
    """Hand officlaude's settings (and reclaude's overlay) to every reclaude organization now."""
    try:
        proc = subprocess.run([CLAUDE_ENSURE], capture_output=True, text=True, timeout=30, env=_env())
        if "could not merge" in proc.stderr:
            logger.warning("halowebui-teams: %s", redact(proc.stderr, 300))
    except (OSError, subprocess.SubprocessError) as exc:  # the next launch runs it again
        logger.warning("halowebui-teams: claude-shared-ensure failed: %s", exc)


def save(changes: Any) -> dict:
    if not isinstance(changes, dict) or not changes:
        raise TeamError(400, "没有要保存的改动")
    unknown = [str(n)[:32] for n in changes if n not in NAMES]
    if unknown or not all(isinstance(v, dict) for v in changes.values()):
        raise TeamError(400, f"不认识的执行器：{'、'.join(unknown) or '格式不对'}")
    catalogs, usual = _load(False), _usual_names()
    claude = catalogs["claude"]["models"]
    with _write_lock:
        # Everything is checked before the first file is touched.
        values = {n: _check(_row(n, catalogs, usual), changes[n]) for n in NAMES if n in changes}
        for name, value in values.items():
            if name in ("officlaude", "reclaude") and not value["follow"]:
                _claude_values(value, claude)
        for name, value in values.items():
            if name == "officlaude":
                _save_official(value, claude)
            elif name == "reclaude":
                _save_reclaude(value, claude)
            elif name in RELAYS:
                _save_relay(name, value)
            elif name == "codex":
                _save_codex(value)
            else:
                _save_overrides(name, value)
        if "officlaude" in values or "reclaude" in values:
            _sync_reclaude()
    return get()


def label(name: str) -> Optional[str]:
    """「opus (high)」 of a runner as saved, from files and cached lists only; None when not one of these."""
    if name not in NAMES:
        return None
    value = _current(name, (_catalogs.get("claude") or {}).get("models") or [])
    return runners.with_effort(value.get("resolved") or value["model"], value["effort"])
