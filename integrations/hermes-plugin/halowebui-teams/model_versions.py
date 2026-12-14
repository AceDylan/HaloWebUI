"""Manage only the host's explicitly configured CCHP chat redirects.

Use the CLI's private login and optimistic rule-set revisions. Neither credentials,
request contents nor the full CCHP rule documents leave this process.
"""

import copy
import hashlib
import http.client
import json
import os
import re
import subprocess
import time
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


def _scope():
    group = os.environ.get("HALO_CCHP_GROUP_ID", "")
    if not re.fullmatch(r"[a-f0-9-]{36}", group):
        raise TeamError(503, "Hermes 未配置 CCHP 管理分组")
    return "provider_group:" + group


def _call(operation, *args, body=None, dry=False):
    command = ["/usr/local/bin/cchp", "api", operation, *args, "--json"]
    if body is not None:
        command.extend(["--body-file", "-", "--allow-write", "--confirm", operation])
        if dry:
            command.append("--dry-run")
    try:
        result = subprocess.run(
            command,
            input=json.dumps(body).encode() if body is not None else None,
            capture_output=True,
            timeout=25,
            check=False,
        )
        envelope = json.loads(result.stdout)
    except (OSError, subprocess.TimeoutExpired, ValueError):
        raise TeamError(502, "CCHP 未返回结果，请刷新核对当前版本") from None
    if result.returncode or not envelope.get("ok"):
        raise TeamError(502, "CCHP 操作失败，请刷新后检查分组、权限和版本")
    return envelope.get("data") or {}


def _read(scope):
    return _call("getRequestOverrideRuleSets", "--scope", scope)["phases"]["attempt"][
        "ruleSet"
    ]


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


def _managed(document):
    found = {}
    for rule in document.get("rules") or []:
        preset = rule.get("preset") or {}
        params = preset.get("params") or {}
        alias, target = params.get("source"), params.get("upstream")
        if not rule.get("enabled") or alias not in ALIASES:
            continue
        if (
            alias in found
            or preset.get("id") != "model_redirect"
            or params.get("match") != "exact"
            or rule.get("lock")
            or not _eligible(alias, target)
            or rule.get("when")
            != {"field": "model.resolved", "op": "eq", "value": alias}
            or rule.get("actions")
            != [{"target": "model", "op": "set", "value": target}]
        ):
            raise TeamError(409, "存在重复、锁定或自定义的模型规则，请先在 CCHP 核对")
        found[alias] = rule
    return found


def _targets(document):
    return {
        alias: rule["actions"][0]["value"] for alias, rule in _managed(document).items()
    }


def _history(scope):
    return _call(
        "listRequestOverrideRevisions", "--scope", scope, "--phase", "attempt"
    )["revisions"]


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


def _inventory(scope):
    group = scope.split(":", 1)[1]
    strategy = _call("getProviderGroup", "--group-id", group)["routingStrategy"]
    page = _call("listProviderKeyPage", "--status", "active", "--limit", "100")
    if page.get("partial") or page.get("nextCursor"):
        raise TeamError(409, "密钥列表不完整，请在 CCHP 核对")
    enabled = {p["id"] for p in page["providers"] if p["enabled"]}
    keys = {
        k["id"]: k
        for k in page["keys"]
        if k["provider_id"] in enabled
        and k.get("status") == "active"
        and group in k["provider_group_ids"]
    }
    return strategy, keys


def _scheduled(scope, alias, inventory):
    """Use CCHP's own whitelist/endpoint selection. Equal priorities share a tier."""
    strategy, keys = inventory
    ordered = []
    for route, entry in _routes(scope, alias).items():
        key = keys.get(entry["keyId"])
        if not key or key["provider_id"] != entry["providerId"]:
            continue
        ordered.append(
            (
                route,
                {
                    **entry,
                    "priority": key["priority"],
                    "weight": key["weight"],
                    "strategy": strategy,
                },
            )
        )
    if strategy == "manual":
        ordered.sort(
            key=lambda item: (item[1]["priority"], item[1]["providerName"], item[0])
        )
    return dict(ordered)


def _key_targets(scope):
    inventory = _inventory(scope)
    docs = {}
    aliases = {}
    for alias in KEY_ALIASES:
        items = []
        for entry in _scheduled(scope, alias, inventory).values():
            kid = entry["keyId"]
            if kid not in docs:
                docs[kid] = _read("provider_key:" + kid)
            try:
                rule = _key_rule(docs[kid], alias)
                source = rule["when"]["value"] if rule else alias
                target = rule["actions"][0]["value"] if rule else alias
            except TeamError:
                target = source = None
            items.append(
                {
                    "name": entry["providerName"],
                    "source": source,
                    "target": target
                    if target and _MODEL.fullmatch(target)
                    else "自定义规则",
                    "priority": entry["priority"],
                    "weight": entry["weight"],
                    **_key_identity(kid, entry.get("keyName")),
                }
            )
        aliases[alias] = items
    return inventory[0], aliases


def _snapshot(scope):
    current = _read(scope)
    targets = _targets(current)
    strategy, providers = (None, {}) if targets else _key_targets(scope)
    logs = _call("listUsageLogs", "--limit", "100")["page"]["items"]
    rows = []
    for alias in [*targets, *AUTO] if targets else KEY_ALIASES:
        hits = [
            r
            for r in logs
            if r.get("requestedModel") == alias and r.get("status") == "succeeded"
        ]
        seen = list(
            dict.fromkeys(
                r["finalModel"]
                for r in hits
                if isinstance(r.get("finalModel"), str)
                and re.fullmatch(r"[\w.:/-]{1,150}", r["finalModel"])
            )
        )
        rows.append(
            {
                "alias": alias,
                "target": targets.get(alias),
                "providers": providers.get(alias, []),
                "image": alias in IMAGE_ALIASES,
                "seen": seen[:6],
                "mismatch": alias in targets
                and any(n.split("/")[-1] != targets[alias] for n in seen),
            }
        )
    return {
        "version": current["version"],
        "rows": rows,
        "key_only": not targets,
        "strategy": strategy,
        "history": []
        if not targets
        else [
            {"version": item["version"], "at": item["createdAt"]}
            for item in _history(scope)
            if 0 < item["version"] < current["version"]
        ][:15],
    }


def _options(alias):
    data = _call("listModels", "--q", ALIASES[alias] + "-", "--page-size", "100")
    return [
        {
            "name": m["canonicalName"],
            "context": m.get("contextWindow"),
            "vision": m.get("supportsImage"),
            "tools": m.get("supportsTools"),
        }
        for m in data["models"]
        if m.get("enabled")
        and _eligible(alias, m.get("canonicalName"))
        and (
            not m.get("operations")
            or any(op.startswith("conversation.") for op in m["operations"])
        )
    ]


def _probe(alias, model):
    # The caller cannot supply an endpoint, credentials, prompt or arbitrary request options.
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        raise TeamError(503, "Hermes 缺少本机网关凭据")
    prompt = "Answer only OK."
    path = "/v1/chat/completions"
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + key}
    body = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": 512,
    }
    if alias == "gpt-chat":
        path = "/v1/responses"
        body = {
            "model": model,
            "input": body["messages"],
            "instructions": prompt,
            "store": False,
            "stream": True,
        }
    elif alias == "claude-chat":
        path = "/v1/messages"
        headers.update({"x-api-key": key, "anthropic-version": "2023-06-01"})
    elif alias == "gemini-chat":
        path = f"/v1beta/models/{model}:generateContent"
        headers = {"Content-Type": "application/json", "x-goog-api-key": key}
        body = {"contents": [{"role": "user", "parts": [{"text": prompt}]}]}
    start = time.monotonic()
    conn = http.client.HTTPConnection("127.0.0.1", 8081, timeout=60)
    try:
        conn.request("POST", path, json.dumps(body), headers)
        res = conn.getresponse()
        if res.status != 200:
            raise TeamError(502, f"测试失败，网关返回 HTTP {res.status}，未切换")
        raw = res.read(256 * 1024)
        if raw.lstrip().startswith((b"event:", b"data:")):
            events = [
                json.loads(line[5:])
                for line in raw.splitlines()
                if line.startswith(b"data:") and line[5:].strip().startswith(b"{")
            ]
            data = next(
                (
                    e["response"]
                    for e in events
                    if e.get("type") == "response.completed"
                ),
                {},
            )
        else:
            data = json.loads(raw)
        actual = data.get("modelVersion") or data.get("model") or ""
        parts = data.get("content") or []
        if data.get("candidates"):
            parts = data["candidates"][0].get("content", {}).get("parts", [])
        if data.get("output"):
            parts = [p for item in data["output"] for p in item.get("content", [])]
        text = (data.get("choices") or [{}])[0].get("message", {}).get("content")
        if not (
            isinstance(text, str) and text.strip() or any(p.get("text") for p in parts)
        ):
            raise TeamError(502, "上游没有返回正文，未切换")
        if not isinstance(actual, str) or actual.split("/")[-1] != model:
            raise TeamError(409, "上游未回报目标版本或回报不一致，未切换")
    except (
        OSError,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        IndexError,
        http.client.HTTPException,
    ):
        raise TeamError(502, "测试超时或上游响应异常，未切换") from None
    finally:
        conn.close()
    return {"tested": model, "ms": round((time.monotonic() - start) * 1000)}


def _switch(scope, current, alias, target):
    changed = copy.deepcopy(current)
    rule = _managed(changed)[alias]
    rule["actions"][0]["value"] = target
    rule["preset"]["params"]["upstream"] = target
    rule["name"] = f"模型重定向:{alias} → {target}"
    body = {k: changed[k] for k in ("version", "lock_all", "rules", "patches")}
    args = ("saveRequestOverrideRuleSet", "--scope", scope, "--phase", "attempt")
    _call(*args, body=body, dry=True)
    try:
        _call(*args, body=body)
    except TeamError:
        # Never replay a possibly completed save. Read back even after a timeout.
        fresh = _read(scope)
        if _targets(fresh).get(alias) != target:
            raise
    else:
        fresh = _read(scope)
    if _targets(fresh) != _targets(changed) or fresh["version"] <= current["version"]:
        raise TeamError(409, "读回结果不一致，请刷新核对")
    return {"version": fresh["version"], "target": target}


def handle(form):
    if os.environ.get("HALO_ROUTER") == "llm-gateway":
        from . import model_versions_gateway

        return model_versions_gateway.handle(form)
    scope = _scope()
    action, alias = form.get("action"), form.get("alias")
    if action == "list":
        return _snapshot(scope)
    if isinstance(action, str) and action.startswith("route_"):
        return _route_action(scope, form)
    if not isinstance(alias, str) or alias not in ALIASES:
        raise TeamError(400, "仅支持已托管的聊天别名")
    if action == "options":
        return {"options": _options(alias)}
    if action == "history":
        version = form.get("revision")
        if type(version) is not int or version <= 0:
            raise TeamError(400, "历史版本无效")
        doc = _call(
            "getRequestOverrideRevision",
            "--scope",
            scope,
            "--phase",
            "attempt",
            "--version",
            str(version),
        )["document"]
        return {"target": _targets(doc).get(alias)}
    target = form.get("target")
    if action not in ("test", "switch") or not _eligible(alias, target):
        raise TeamError(400, "请选择同系列的具体聊天型号")
    if not _LOCK.acquire(blocking=False):
        raise TeamError(409, "已有测试或切换正在执行")
    try:
        current = _read(scope)
        if (
            current["version"] != form.get("version")
            or alias not in _managed(current)
            or current.get("lock_all")
            or current.get("patches")
        ):
            raise TeamError(409, "规则已变化或被锁定，请刷新后核对")
        test = _probe(alias, target)
        if action == "test" or target == _targets(current)[alias]:
            return test
        return _switch(scope, current, alias, target)
    finally:
        _LOCK.release()


# The candidate API understands whitelist patterns, endpoint bindings and conversion
# policy. Matching them again in Python would disagree with the gateway.
_PROTOCOLS = {
    "gpt-chat": ("openai.conversation.responses.create", "builtin:cl_codex:responses"),
    "claude-chat": (
        "anthropic.conversation.anthropic_messages.create",
        "builtin:cl_claude_code:anthropic_messages",
    ),
    "gemini-chat": (
        "google.conversation.gemini_generate_content.create",
        "builtin:cl_oh_my_pi:gemini_generate_content",
    ),
}
_PROTOCOLS["gemini-flash"] = _PROTOCOLS["gemini-chat"]
_PROTOCOLS["gemini-image"] = _PROTOCOLS["gemini-chat"]
_PROTOCOLS["gpt-image"] = ("openai.image.generate", None)
_CHAT = (
    "openai.conversation.chat_completions.create",
    "builtin:cl_hermes_agents:chat_completions",
)


def _post(operation, body, *args):
    _call(operation, *args, body=body, dry=True)
    return _call(operation, *args, body=body)


def _routes(scope, alias):
    group = scope.split(":", 1)[1]
    endpoint, _ = _PROTOCOLS.get(alias, _CHAT)
    data = _post(
        "listProviderTestTargetCandidates",
        {
            "modelName": alias,
            "catalogEndpointId": endpoint,
            "groupIds": [group],
        },
    )
    result = {}
    for entry in data.get("candidates") or []:
        groups = entry.get("providerGroupIds") or []
        if (
            not entry.get("supported")
            or not entry.get("providerEnabled")
            or entry.get("keyStatus") != "active"
            or group not in groups
            or not entry.get("selectedEndpointId")
        ):
            continue
        identity = "|".join(
            [
                scope,
                alias,
                entry["providerId"],
                entry["keyId"],
                entry["selectedEndpointId"],
            ]
        )
        result[hashlib.sha256(identity.encode()).hexdigest()[:24]] = entry
    return result


def _key_rule(doc, alias):
    """Recognize a literal alias or one native trailing-star prefix. Reject overlaps."""
    match = None
    for rule in doc.get("rules") or []:
        when = rule.get("when") or {}
        actions = rule.get("actions") or []
        if not rule.get("enabled") or not any(
            a.get("target") == "model" for a in actions
        ):
            continue
        # CCHP's model-name preset supports both a literal glob and "auto*".
        # Preserve the whole source when editing. Multiple matching rules are ambiguous.
        value = when.get("value")
        glob = when.get("op") == "glob"
        prefix = (
            glob
            and isinstance(value, str)
            and value.endswith("*")
            and _MODEL.fullmatch(value[:-1])
        )
        if when.get("field") in ("model.requested", "model.resolved"):
            if prefix and not alias.startswith(value[:-1]):
                continue
            if (
                when.get("op") == "eq"
                or (glob and isinstance(value, str) and _MODEL.fullmatch(value))
            ) and value != alias:
                continue
        params = (rule.get("preset") or {}).get("params") or {}
        if (
            match
            or rule.get("lock")
            or rule.get("managedBy")
            or (prefix and not rule.get("preset"))
            or when
            not in (
                {
                    "field": "model.resolved",
                    "op": "glob",
                    "value": value if prefix else alias,
                },
                {"field": "model.resolved", "op": "eq", "value": alias},
                {"field": "model.requested", "op": "eq", "value": alias},
            )
            or actions
            != [{"target": "model", "op": "set", "value": actions[0].get("value")}]
            or not isinstance(actions[0].get("value"), str)
            or (
                rule.get("preset")
                and (
                    rule["preset"].get("id") != "model_redirect"
                    or params
                    != {
                        "match": "glob" if glob else "exact",
                        "source": value,
                        "upstream": actions[0]["value"],
                    }
                )
            )
        ):
            raise TeamError(409, "线路有冲突或自定义规则，请在 CCHP 核对")
        match = rule
    return match


def _override(doc, alias):
    rule = _key_rule(doc, alias)
    return rule["actions"][0]["value"] if rule else None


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


def _route_info(alias, default, route, entry, doc):
    item = {
        "route": route,
        **_key_identity(entry["keyId"], entry.get("keyName")),
        "provider": entry["providerName"],
        "endpoint": entry.get("selectedEndpointName") or "",
        "priority": entry.get("priority"),
        "weight": entry.get("weight"),
        "manual": entry.get("strategy") == "manual",
        "shared": sorted(
            {
                value
                for rule in doc.get("rules") or []
                if rule.get("enabled")
                and any(a.get("target") == "model" for a in rule.get("actions") or [])
                and isinstance((value := (rule.get("when") or {}).get("value")), str)
                and value != alias
                and (
                    _MODEL.fullmatch(value)
                    or (value.endswith("*") and _MODEL.fullmatch(value[:-1]))
                )
            }
        ),
        "version": doc["version"],
        "override": None,
        "target": None,
        "reason": "",
    }
    try:
        rule = _key_rule(doc, alias)
        override = rule["actions"][0]["value"] if rule else None
        item["source"] = rule["when"]["value"] if rule else alias
        item["shared"] = [name for name in item["shared"] if name != item["source"]]
    except TeamError as exc:
        return {**item, "reason": exc.message}
    target = override or default
    item.update(override=override, target=target or alias)
    if len(entry["providerGroupIds"]) != 1:
        item["reason"] = "跨分组共享的线路，请在 CCHP 核对"
    elif doc.get("lock_all") or doc.get("patches"):
        item["reason"] = "线路含锁定或补丁规则，请在 CCHP 核对"
    elif target and not _route_target(_route_family(alias, override), target):
        item["reason"] = "由上游自动选择或不属于可调整的同系列型号"
    return item


def _catalog(entry, family):
    data = _post(
        "previewProviderModels",
        {"keyId": entry["keyId"], "endpointId": entry["selectedEndpointId"]},
        "--provider-id",
        entry["providerId"],
    )
    return sorted(
        {
            m["id"]
            for m in data.get("models") or []
            if _route_target(family, m.get("id"))
        }
    )


def _test_route(entry, alias, target):
    if alias in IMAGE_ALIASES:
        # A chat test would be meaningless here; verify the key's model list without a paid draw.
        if target not in _catalog(entry, alias):
            raise TeamError(409, "该密钥的上游目录未列出此生图型号，未修改映射")
        return {"tested": target, "catalog": True}
    _, template = _PROTOCOLS.get(alias, _CHAT)
    spec = {
        "keyId": entry["keyId"],
        "endpointId": entry["selectedEndpointId"],
        "templateRef": template,
        "modelName": target,
        "turnTimeoutMs": 60000,
        "prompts": [{"kind": "text", "text": "Answer only OK."}],
    }
    run = _post("createProviderTestRun", spec)
    deadline = time.monotonic() + 75
    while not run.get("finishedAt"):
        if time.monotonic() >= deadline:
            raise TeamError(504, "指定线路测试超时，未修改映射")
        time.sleep(1.5)
        run = _call("getProviderTestRun", "--run-id", run["id"])
    results = run.get("executions") or []
    if len(results) != 1:
        raise TeamError(502, "没有唯一的线路测试结果，未修改映射")
    result = results[0]
    if (
        result.get("status") != "passed"
        or not str(result.get("responseExcerpt") or "").strip()
        or result.get("providerKeyId") != entry["keyId"]
        or result.get("endpointId") != entry["selectedEndpointId"]
        or result.get("modelName") != target
    ):
        raise TeamError(
            502, "指定供应商未通过测试，请检查支持的型号、额度和端点。映射未修改"
        )
    turns = (
        _call("getProviderTestExecution", "--execution-id", result["id"]).get("turns")
        or []
    )
    if len(turns) != 1 or not turns[0].get("requestId"):
        raise TeamError(502, "缺少线路测试明细，未修改映射")
    attempts = (
        _call("listUsageLogAttempts", "--request-id", turns[0]["requestId"]).get(
            "items"
        )
        or []
    )
    if not attempts or not all(
        a.get("providerKeyId") == entry["keyId"]
        and a.get("endpointId") == entry["selectedEndpointId"]
        and a.get("upstreamModel") == target
        for a in attempts
    ):
        raise TeamError(409, "请求被转到其他线路或型号，未修改映射")
    return {"tested": target, "ms": result.get("totalMs")}


def _save_route(scope, doc, alias, target):
    changed = copy.deepcopy(doc)
    rule = _key_rule(changed, alias)
    if target is None:
        if rule and rule["when"]["value"] != alias:
            raise TeamError(409, "前缀规则不能按单个别名删除，请在 CCHP 核对")
        if not rule:
            raise TeamError(409, "此线路已跟随分组")
        changed["rules"].remove(rule)
    else:
        if not rule:
            rule = {
                "enabled": True,
                "lock": False,
                "when": {"field": "model.resolved", "op": "glob", "value": alias},
                "preset": {
                    "id": "model_redirect",
                    "version": 1,
                    "part": "redirect",
                    "params": {"match": "glob", "source": alias, "upstream": target},
                },
            }
            changed["rules"].append(rule)
        rule.update(
            name=f"模型重定向:{rule['when']['value']} → {target}",
            actions=[{"target": "model", "op": "set", "value": target}],
        )
        if rule.get("preset"):
            rule["preset"]["params"]["upstream"] = target
    body = {k: changed[k] for k in ("version", "lock_all", "rules", "patches")}
    args = ("saveRequestOverrideRuleSet", "--scope", scope, "--phase", "attempt")
    _call(*args, body=body, dry=True)
    try:
        _call(*args, body=body)
    except TeamError:
        fresh = _read(scope)
        if _override(fresh, alias) != target:
            raise
    else:
        fresh = _read(scope)
    if fresh["version"] <= doc["version"] or _override(fresh, alias) != target:
        raise TeamError(409, "线路映射读回不一致，请刷新后核对")
    return fresh


def _change_priority(scope, alias, route, entry, form):
    priority, expected = form.get("priority"), form.get("expected_priority")
    if any(type(p) is not int or not -999 <= p <= 999 for p in (priority, expected)):
        raise TeamError(400, "优先级必须是 -999 到 999 的整数")
    if not _LOCK.acquire(blocking=False):
        raise TeamError(409, "已有操作正在执行")
    try:
        strategy, keys = _inventory(scope)
        key = keys.get(entry["keyId"])
        if strategy != "manual":
            raise TeamError(409, "该分组不使用手动优先级")
        if (
            not key
            or key["provider_id"] != entry["providerId"]
            or len(key["provider_group_ids"]) != 1
            or key["priority"] != expected
            or _read("provider_key:" + entry["keyId"])["version"]
            != form.get("route_version")
        ):
            raise TeamError(409, "密钥优先级或映射已变化，请刷新后重试")
        if priority != expected:
            op = "batchUpdateProviderKeyPriorities"
            body = {
                "items": [
                    {
                        "providerKeyId": entry["keyId"],
                        "expectedPriority": expected,
                        "priority": priority,
                    }
                ]
            }
            _call(op, body=body, dry=True)
            if (
                _routes(scope, alias).get(route) != entry
                or _read(scope)["version"] != form.get("version")
                or _read("provider_key:" + entry["keyId"])["version"]
                != form.get("route_version")
            ):
                raise TeamError(409, "线路已变化，请刷新后重试")
            try:
                _call(op, body=body)
            except TeamError:
                # Never replay a write after a timeout. Only a read-back can confirm it.
                pass
            current = _call(
                "getProviderKey",
                "--provider-id",
                entry["providerId"],
                "--key-id",
                entry["keyId"],
            )["key"]
            if (
                current.get("id") != entry["keyId"]
                or current.get("priority") != priority
            ):
                raise TeamError(409, "优先级未确认，请刷新核对，其他密钥未调整")
        return {
            "priority": priority,
            **_key_identity(entry["keyId"], entry.get("keyName")),
        }
    finally:
        _LOCK.release()


def _route_action(scope, form):
    action, alias = form["action"], form.get("alias")
    group = _read(scope)
    targets = _targets(group)
    key_only = not targets
    allowed = KEY_ALIASES if key_only else (*targets, *AUTO)
    if alias not in allowed:
        raise TeamError(400, "请选择可管理的模型别名")
    default = targets.get(alias)
    if form.get("version") != group["version"]:
        raise TeamError(409, "分组映射已变更，请刷新")
    routes = (
        _scheduled(scope, alias, _inventory(scope))
        if key_only and action == "route_list"
        else _routes(scope, alias)
    )

    if action == "route_list":
        return {
            "routes": [
                _route_info(
                    alias,
                    default,
                    route,
                    entry,
                    _read("provider_key:" + entry["keyId"]),
                )
                for route, entry in routes.items()
            ]
        }
    route = form.get("route")
    entry = routes.get(route) if isinstance(route, str) else None
    if not entry:
        raise TeamError(409, "该线路不在当前分组的可用候选中，请刷新")
    edit_scope = "provider_key:" + entry["keyId"]
    doc = _read(edit_scope)
    info = _route_info(alias, default, route, entry, doc)
    if info["reason"] or doc["version"] != form.get("route_version"):
        raise TeamError(409, info["reason"] or "线路映射已变更，请刷新")
    if action == "route_priority":
        if not key_only:
            raise TeamError(409, "分组模式请到 CCHP 调整")
        return _change_priority(scope, alias, route, entry, form)
    family = _route_family(alias, info["override"])
    if action == "route_history":
        version = form.get("revision")
        if version is None:
            return {
                "items": [
                    {"version": item["version"], "at": item["createdAt"]}
                    for item in _history(edit_scope)
                    if 0 < item["version"] < doc["version"]
                ][:15]
            }
        if type(version) is not int or not 0 < version < doc["version"]:
            raise TeamError(400, "无效的线路历史版本")
        previous = _call(
            "getRequestOverrideRevision",
            "--scope",
            edit_scope,
            "--phase",
            "attempt",
            "--version",
            str(version),
        )["document"]
        value = _override(previous, alias)
        if value is not None and not _route_target(family, value):
            raise TeamError(409, "历史型号不属于当前线路的模型系列")
        return {"target": value}
    if action == "route_models":
        return {"models": _catalog(entry, family)}
    inherit = action == "route_inherit"
    target = default if inherit else form.get("target")
    if (
        (inherit and key_only)
        or target == alias
        or action
        not in (
            "route_test",
            "route_switch",
            "route_inherit",
        )
        or not _route_target(family, target)
    ):
        raise TeamError(400, "请选择此线路同系列、同用途的型号")
    if not _LOCK.acquire(blocking=False):
        raise TeamError(409, "已有测试或切换正在执行")
    try:
        test = _test_route(entry, alias, target)
        if action == "route_test":
            return test
        if (
            _read(scope)["version"] != group["version"]
            or _routes(scope, alias).get(route) != entry
        ):
            raise TeamError(409, "测试期间分组或线路已变更，请刷新")
        fresh = _save_route(edit_scope, doc, alias, None if inherit else target)
        if key_only:
            strategy, keys = _inventory(scope)
            key = keys.get(entry["keyId"])
            if not key:
                raise TeamError(409, "已写入映射，密钥状态已变化，请刷新核对")
            entry = {
                **entry,
                "priority": key["priority"],
                "weight": key["weight"],
                "strategy": strategy,
            }
        return _route_info(alias, default, route, entry, fresh)
    finally:
        _LOCK.release()
