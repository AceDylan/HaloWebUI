"""Manage only the host's explicitly configured CCHP chat redirects.

Use the CLI's private login and optimistic rule-set revisions. Neither credentials,
request contents nor the full CCHP rule documents leave this process.
"""

import copy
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


def _snapshot(scope):
    current = _read(scope)
    targets = _targets(current)
    logs = _call("listUsageLogs", "--limit", "100")["page"]["items"]
    rows = []
    for alias in [*targets, *AUTO]:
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
                "seen": seen[:6],
                "mismatch": alias in targets
                and any(n.split("/")[-1] != targets[alias] for n in seen),
            }
        )
    return {
        "version": current["version"],
        "rows": rows,
        "history": [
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
    scope = _scope()
    action, alias = form.get("action"), form.get("alias")
    if action == "list":
        return _snapshot(scope)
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
