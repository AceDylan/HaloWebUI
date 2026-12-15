"""Model version management (模型版本) on top of llm-gateway's /admin API.

Talks to the gateway at HALO_GATEWAY_URL (default http://127.0.0.1:8081) with its
admin key HALO_GATEWAY_ADMIN_KEY, both read from Hermes' environment (.env).

Mapping:
- a global gateway alias (gpt-chat -> gpt-5.2) is the group rule;
- a channel's model_map entry keyed by the alias is that line's own version;
- the gateway's single state version guards every write, so a stale page gets 409.
No upstream key, base URL or request content leaves this module.
"""

import hashlib
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from threading import Lock

from .teams import TeamError

FAMILIES = ("gpt", "claude", "gemini", "deepseek", "glm", "kimi", "grok")
ALIASES = {f"{family}-chat": family for family in FAMILIES}
AUTO = ("auto-free", "auto-chat")
KEY_ALIASES = (
    "gpt-chat",
    "claude-chat",
    "gemini-chat",
    "auto-chat",
    "gpt-image",
    "gemini-image",
    "gemini-flash",
)
IMAGE_ALIASES = {"gpt-image", "gemini-image"}
_LOCK = Lock()
_MODEL = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,126}")
_SEEN = re.compile(r"[\w.:/-]{1,150}")
# Which client protocol each alias is exercised with, as HaloWebUI calls it.
_ENDPOINTS = {
    "gpt-chat": "responses",
    "claude-chat": "anthropic",
    "gemini-chat": "gemini",
    "gemini-flash": "gemini",
    "gemini-image": "gemini",
}


def _base():
    url = os.environ.get("HALO_GATEWAY_URL", "http://127.0.0.1:8081").rstrip("/")
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise TeamError(
            503,
            "HALO_GATEWAY_URL 无效：请在 Hermes 的 .env 里填网关地址（如 http://127.0.0.1:8081），"
            "或删掉这一行用默认地址，然后重启 Hermes",
        )
    return url


def _admin(method, path, body=None, timeout=25):
    key = os.environ.get("HALO_GATEWAY_ADMIN_KEY", "")
    if not key:
        raise TeamError(
            503,
            "Hermes 未配置网关管理密钥：请在 Hermes 的 .env 里设置 HALO_GATEWAY_ADMIN_KEY"
            "（llm-gateway 的 admin_key），然后重启 Hermes",
        )
    request = urllib.request.Request(
        _base() + "/admin/" + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as res:
            return json.loads(res.read(4 * 1024 * 1024) or b"{}")
    except urllib.error.HTTPError as exc:
        if exc.code == 409:
            raise TeamError(409, "网关配置已变化，请刷新后核对") from None
        if exc.code in (401, 403):
            raise TeamError(
                503, "网关拒绝了管理密钥，请核对 Hermes 的 .env 里的 HALO_GATEWAY_ADMIN_KEY"
            ) from None
        if exc.code == 400:
            # A 400 means the gateway refused the call outright (unknown field, failed
            # validation): nothing was written, so say why instead of reading back.
            raise TeamError(400, "网关拒绝了请求：" + _gateway_error(exc)) from None
        raise TeamError(502, f"网关返回 HTTP {exc.code}") from None
    except (OSError, ValueError):
        raise TeamError(
            502, "网关未返回结果（核对 HALO_GATEWAY_URL 和网关是否在运行），请刷新核对当前版本"
        ) from None


def _gateway_error(exc):
    try:
        message = json.loads(exc.read(64 * 1024) or b"{}")["error"]["message"]
    except (OSError, ValueError, KeyError, TypeError):
        return "参数不被接受"
    message = " ".join(str(message).split())[:160]
    # Validation messages name fields and values, never keys; still drop anything key-like.
    if not message or re.search(r"(?i)sk-|bearer|[a-z0-9_-]{32,}", message):
        return "参数不被接受"
    return message


def _eligible(alias, name):
    family = ALIASES.get(alias)
    if not family or not isinstance(name, str) or not _MODEL.fullmatch(name):
        return False
    return (
        name.startswith(family + "-")
        and any(c.isdigit() for c in name)
        and name != alias
        and not re.search(
            r"(^|[-.])(image|tts|transcribe|embedding|audio|media|banana|realtime)([-.]|$)",
            name,
        )
    )


def _key_identity(key_id, label):
    # Only expose a local reference and the display name, never a provider key,
    # its prefix, or last four characters. Discard labels resembling credentials.
    ref = hashlib.sha256(("halo:key:" + key_id).encode()).hexdigest()[:20]
    label = label.strip() if isinstance(label, str) else ""
    if not re.fullmatch(r"[\w .·()（）/+-]{1,48}", label) or re.search(
        r"(?i)sk-|bearer|[a-z0-9_-]{16,}", label
    ):
        label = "密钥 " + ref[:6]
    return {"key_ref": ref, "key_name": label}


def _route_family(alias, override):
    if alias in IMAGE_ALIASES:
        return alias
    if alias == "gemini-flash":
        return "gemini"
    if (
        alias == "claude-chat"
        and (override or "").startswith("gemini-")
        and override.endswith("-cc-format")
    ):
        return "claude-compat"
    if alias in ALIASES:
        return ALIASES[alias]
    if alias in AUTO and (not override or override == "ark-auto-free"):
        return "auto-pool"
    # The auto pools must never gain a paid or unrelated family from this page.
    return next(
        (
            family
            for family in ("deepseek", "glm", "kimi", "grok", "gemini")
            if (override or "").startswith(family + "-")
        ),
        None,
    )


def _route_target(family, name):
    if family == "auto-pool":
        return name == "ark-auto-free" or any(
            _route_target(f, name)
            for f in ("deepseek", "grok", "glm", "kimi", "gemini")
        )
    if family == "claude-compat":
        return _route_target("claude", name) or (
            _route_target("gemini", name) and name.endswith("-cc-format")
        )
    if family in IMAGE_ALIASES:
        if not isinstance(name, str) or not _MODEL.fullmatch(name) or name == family:
            return False
        if family == "gpt-image":
            return name.startswith("gpt-image-")
        return name.startswith("gemini-") and bool(
            re.search(r"-(?:image|nano-banana)(?:-|$)", name)
        )
    return bool(
        family
        and isinstance(name, str)
        and _MODEL.fullmatch(name)
        and name.startswith(family + "-")
        and name != family + "-chat"
        and not re.search(
            r"(^|[-.])(image|tts|transcribe|embedding|audio|media|banana|realtime)([-.]|$)",
            name,
        )
    )


def _state():
    return _admin("GET", "state")


def _targets(state):
    return {
        a["alias"]: a["target"]
        for a in state.get("aliases") or []
        if a.get("alias") in ALIASES and _eligible(a["alias"], a.get("target"))
    }


def _all_aliases(state):
    return {a["alias"]: a["target"] for a in state.get("aliases") or []}


def _channels(state):
    return {c["name"]: c for c in state.get("channels") or []}


def _endpoint(alias):
    return _ENDPOINTS.get(alias, "chat")


def _route_id(alias, channel):
    return hashlib.sha256(f"gw|{alias}|{channel}".encode()).hexdigest()[:24]


def _upstream():
    data = _admin("GET", "models")
    return data.get("models") or [], data.get("upstream") or {}


def _catalog(channel, upstream, family):
    names = upstream.get(channel["name"]) or [
        m for m in channel.get("models") or [] if "*" not in m
    ]
    return sorted({n for n in names if _route_target(family, n)})


def _candidates(state, alias, upstream):
    """Channels the gateway would use for alias, then any other channel that offers
    a model of the alias's family, so a line can be pointed at a version before
    it serves the alias at all."""
    order = []
    data = _admin(
        "GET",
        "routes?"
        + urllib.parse.urlencode({"model": alias, "endpoint": _endpoint(alias)}),
    )
    plans = data.get("plans") or []
    for slot in plans[0]["slots"] if plans else []:
        if slot["channel"] not in order:
            order.append(slot["channel"])
    channels = _channels(state)
    family = _route_family(alias, _all_aliases(state).get(alias))
    for name, ch in sorted(
        channels.items(), key=lambda kv: (kv[1].get("priority", 0), kv[0])
    ):
        # needs_key: the channel has no usable upstream key yet and takes no requests.
        if (
            name not in order
            and not ch.get("disabled")
            and not ch.get("needs_key")
            and family
        ):
            if _catalog(ch, upstream, family):
                order.append(name)
    return [channels[n] for n in order if n in channels]


def _route_info(state, alias, channel):
    aliases = _all_aliases(state)
    default = aliases.get(alias)
    mapping = channel.get("model_map") or {}
    override = mapping.get(alias) or None
    keys = len(channel.get("keys") or [])
    identity = _key_identity("channel:" + channel["name"], channel["name"])
    target = override or default or alias
    item = {
        "route": _route_id(alias, channel["name"]),
        **identity,
        "key_name": channel["name"] + (f"（{keys} 个密钥）" if keys > 1 else ""),
        "source": alias,
        # group carries the supplier name (AIHub, CPA…).
        "provider": channel.get("group") or channel.get("type") or channel["name"],
        "endpoint": channel.get("endpoint") or "",
        "priority": channel.get("priority", 0),
        "weight": channel.get("weight", 1),
        "manual": True,
        "shared": sorted(k for k in mapping if k != alias and k in KEY_ALIASES + AUTO),
        "version": state["version"],
        "override": override,
        "target": target,
        "reason": "",
    }
    family = _route_family(alias, override)
    if channel.get("disabled"):
        item["reason"] = "这条线路已停用，请在网关核对"
    elif channel.get("needs_key"):
        item["reason"] = "这条线路还没有可用的密钥，请先在网关填写"
    elif target != alias and not _route_target(family, target):
        item["reason"] = "由上游自动选择或不属于可调整的同系列型号"
    return item


def _history(state):
    data = _admin("GET", "revisions")
    return [
        {"version": r["version"], "at": r["created_at"]}
        for r in data.get("revisions") or []
        if 0 < r["version"] < state["version"]
    ][:15]


def _snapshot():
    state = _state()
    targets = _targets(state)
    aliases = _all_aliases(state)
    records = _admin("GET", "usage?limit=100").get("records") or []
    providers = {}
    if not targets:
        _, upstream = _upstream()
        for alias in KEY_ALIASES:
            providers[alias] = [
                {
                    "name": r["provider"],
                    "source": alias,
                    "target": r["target"],
                    "priority": r["priority"],
                    "weight": r["weight"],
                    "key_name": r["key_name"],
                    "key_ref": r["key_ref"],
                }
                for r in (
                    _route_info(state, alias, ch)
                    for ch in _candidates(state, alias, upstream)
                )
            ]
    rows = []
    names = [*targets, *(a for a in AUTO if a in aliases)] if targets else KEY_ALIASES
    for alias in names:
        seen = list(
            dict.fromkeys(
                r["final_model"]
                for r in records
                if r.get("requested_model") == alias
                and r.get("outcome") == "succeeded"
                and isinstance(r.get("final_model"), str)
                and _SEEN.fullmatch(r["final_model"])
            )
        )
        target = targets.get(alias)
        rows.append(
            {
                "alias": alias,
                "target": target,
                "providers": providers.get(alias, []),
                "image": alias in IMAGE_ALIASES,
                "seen": seen[:6],
                "mismatch": bool(target)
                and any(n.split("/")[-1] != target for n in seen),
            }
        )
    return {
        "version": state["version"],
        "rows": rows,
        "key_only": not targets,
        "strategy": None if targets else "manual",
        "history": _history(state) if targets else [],
    }


def _options(alias):
    models, upstream = _upstream()
    names = {m["id"] for m in models if m.get("owner") != "alias"}
    for listed in upstream.values():
        names.update(listed)
    return [
        {"name": n, "context": None, "vision": None, "tools": None}
        for n in sorted(names)
        if _eligible(alias, n)
    ]


def _revision(version):
    if type(version) is not int or version < 0:
        raise TeamError(400, "历史版本无效")
    return _admin("GET", f"revisions/{version}")


def _test(alias, target, channel=None):
    body = {"model": target, "endpoint": _endpoint(alias)}
    if channel:
        body["channel"] = channel
    result = _admin("POST", "test", body, timeout=90)
    if not result.get("ok"):
        raise TeamError(
            502, f"测试失败，网关返回 HTTP {result.get('status') or 502}，未切换"
        )
    if not str(result.get("text") or "").strip():
        raise TeamError(502, "上游没有返回正文，未切换")
    actual = result.get("final_model") or ""
    if actual.split("/")[-1] != target:
        raise TeamError(409, "上游未回报目标版本或回报不一致，未切换")
    attempts = result.get("attempts") or []
    if channel and (
        result.get("channel") != channel
        or not attempts
        or any(
            a.get("channel") != channel or a.get("upstream_model") != target
            for a in attempts
        )
    ):
        raise TeamError(409, "请求被转到其他线路或型号，未修改映射")
    return {"tested": target, "ms": result.get("ms")}


def _alias_action(form, action, alias):
    if not isinstance(alias, str) or alias not in ALIASES:
        raise TeamError(400, "仅支持已托管的聊天别名")
    if action == "options":
        return {"options": _options(alias)}
    if action == "history":
        version = form.get("revision")
        if type(version) is not int or version <= 0:
            raise TeamError(400, "历史版本无效")
        doc = _revision(version)
        state = _state()
        config = next(
            (
                a.get("config_target")
                for a in state.get("aliases") or []
                if a["alias"] == alias
            ),
            None,
        )
        value = (doc.get("aliases") or {}).get(alias, config) or None
        return {"target": value if _eligible(alias, value) else None}
    target = form.get("target")
    if action not in ("test", "switch") or not _eligible(alias, target):
        raise TeamError(400, "请选择同系列的具体聊天型号")
    if not _LOCK.acquire(blocking=False):
        raise TeamError(409, "已有测试或切换正在执行")
    try:
        state = _state()
        if state["version"] != form.get("version") or alias not in _targets(state):
            raise TeamError(409, "规则已变化或被锁定，请刷新后核对")
        test = _test(alias, target)
        if action == "test" or target == _targets(state)[alias]:
            return test
        try:
            _admin(
                "PUT",
                "aliases/" + urllib.parse.quote(alias, safe=""),
                {
                    "target": target,
                    "version": state["version"],
                    "note": f"halo: {alias} -> {target}",
                },
            )
        except TeamError as exc:
            # Never replay a write that may have landed. Only a read-back confirms it.
            # 400 and 409 are refusals: nothing landed.
            if exc.status in (400, 409):
                raise
        fresh = _state()
        if _targets(fresh).get(alias) != target or fresh["version"] <= state["version"]:
            raise TeamError(409, "读回结果不一致，请刷新核对")
        return {"version": fresh["version"], "target": target}
    finally:
        _LOCK.release()


def _patch_channel(state, channel, body):
    # Only priority / model_map / version: the gateway answers 400 to fields it does not
    # know. No "note" either: the gateway is gaining a channel field of that name.
    body = {**body, "version": state["version"]}
    try:
        _admin("PATCH", "channels/" + urllib.parse.quote(channel, safe=""), body)
    except TeamError as exc:
        if exc.status in (400, 409):
            raise
    return _state()


def _route_action(form):
    action, alias = form["action"], form.get("alias")
    state = _state()
    targets = _targets(state)
    key_only = not targets
    allowed = KEY_ALIASES if key_only else (*targets, *AUTO)
    if alias not in allowed:
        raise TeamError(400, "请选择可管理的模型别名")
    if form.get("version") != state["version"]:
        raise TeamError(409, "分组映射已变更，请刷新")
    _, upstream = _upstream()
    routes = {
        _route_id(alias, ch["name"]): ch for ch in _candidates(state, alias, upstream)
    }
    if action == "route_list":
        return {"routes": [_route_info(state, alias, ch) for ch in routes.values()]}
    route = form.get("route")
    channel = routes.get(route) if isinstance(route, str) else None
    if not channel:
        raise TeamError(409, "该线路不在当前可用候选中，请刷新")
    info = _route_info(state, alias, channel)
    if info["reason"] or state["version"] != form.get("route_version"):
        raise TeamError(409, info["reason"] or "线路映射已变更，请刷新")
    name = channel["name"]
    if action == "route_priority":
        priority, expected = form.get("priority"), form.get("expected_priority")
        if any(
            type(p) is not int or not -999 <= p <= 999 for p in (priority, expected)
        ):
            raise TeamError(400, "优先级必须是 -999 到 999 的整数")
        if channel.get("priority", 0) != expected:
            raise TeamError(409, "线路优先级已变化，请刷新后重试")
        if not _LOCK.acquire(blocking=False):
            raise TeamError(409, "已有操作正在执行")
        try:
            if priority != expected:
                fresh = _channels(_patch_channel(state, name, {"priority": priority}))
                if (fresh.get(name) or {}).get("priority") != priority:
                    raise TeamError(409, "优先级未确认，请刷新核对，其他线路未调整")
        finally:
            _LOCK.release()
        return {
            "priority": priority,
            "key_name": info["key_name"],
            "key_ref": info["key_ref"],
        }
    family = _route_family(alias, info["override"])
    if action == "route_history":
        version = form.get("revision")
        if version is None:
            return {"items": _history(state)}
        if type(version) is not int or not 0 < version < state["version"]:
            raise TeamError(400, "无效的线路历史版本")
        doc = _revision(version)
        patch = ((doc.get("channels") or {}).get(name) or {}).get("model_map") or {}
        overrides = (channel.get("overrides") or {}).get("model_map") or {}
        if key_only and alias in overrides and alias not in patch:
            # That version used the config file's own mapping, which the gateway does
            # not show while an override hides it; with no group rule to fall back to,
            # "follow the group" would be wrong.
            raise TeamError(
                409, "该版本用的是网关配置文件里的映射，请在型号列表里选择，或在网关撤销这条线路的修改"
            )
        config_value = None if alias in overrides else info["override"]
        value = patch.get(alias, config_value) or None
        if value is not None and not _route_target(family, value):
            raise TeamError(409, "历史型号不属于当前线路的模型系列")
        return {"target": value}
    if action == "route_models":
        return {"models": _catalog(channel, upstream, family)}
    inherit = action == "route_inherit"
    default = _all_aliases(state).get(alias)
    target = default if inherit else form.get("target")
    if (
        (inherit and key_only)
        or target == alias
        or action not in ("route_test", "route_switch", "route_inherit")
        or not _route_target(family, target)
    ):
        raise TeamError(400, "请选择此线路同系列、同用途的型号")
    if not _LOCK.acquire(blocking=False):
        raise TeamError(409, "已有测试或切换正在执行")
    try:
        if alias in IMAGE_ALIASES:
            # A chat test would be meaningless and a real draw costs money.
            if target not in _catalog(channel, upstream, family):
                raise TeamError(409, "该线路的上游目录未列出此生图型号，未修改映射")
            test = {"tested": target, "catalog": True}
        else:
            test = _test(alias, target, name)
        if action == "route_test":
            return test
        fresh = _patch_channel(
            state, name, {"model_map": {alias: "" if inherit else target}}
        )
        mapped = (_channels(fresh).get(name) or {}).get("model_map") or {}
        if fresh["version"] <= state["version"] or mapped.get(alias) != (
            None if inherit else target
        ):
            raise TeamError(409, "线路映射读回不一致，请刷新后核对")
        return _route_info(fresh, alias, _channels(fresh)[name])
    finally:
        _LOCK.release()


def handle(form):
    action = form.get("action")
    if action == "list":
        return _snapshot()
    if isinstance(action, str) and action.startswith("route_"):
        return _route_action(form)
    return _alias_action(form, action, form.get("alias"))
