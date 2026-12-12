import copy

import pytest

from halowebui_teams import model_versions as versions


@pytest.fixture()
def managed(monkeypatch):
    monkeypatch.setenv("HALO_CCHP_GROUP_ID", "01234567-1234-1234-1234-0123456789ab")
    rule = {
        "enabled": True,
        "name": "GPT",
        "when": {"field": "model.resolved", "op": "eq", "value": "gpt-chat"},
        "actions": [{"target": "model", "op": "set", "value": "gpt-6"}],
        "preset": {
            "id": "model_redirect",
            "params": {"source": "gpt-chat", "match": "exact", "upstream": "gpt-6"},
        },
    }
    doc = {
        "version": 5,
        "rules": [rule, {"enabled": True, "name": "unrelated"}],
        "patches": [],
        "lock_all": False,
    }
    monkeypatch.setattr(versions, "_read", lambda scope: copy.deepcopy(doc))
    return doc


def test_switch_changes_only_one_alias_and_preserves_history(managed, monkeypatch):
    calls = []

    def save(operation, *args, body, dry=False):
        calls.append((operation, dry))
        if not dry:
            managed.update(body)
            managed["version"] += 1

    monkeypatch.setattr(versions, "_call", save)
    monkeypatch.setattr(versions, "_probe", lambda a, t: {"tested": t})
    form = {
        "action": "switch",
        "version": 5,
        "alias": "gpt-chat",
        "target": "gpt-6.2-sol",
    }
    assert versions.handle(form) == {"version": 6, "target": "gpt-6.2-sol"}
    assert managed["rules"][1] == {"enabled": True, "name": "unrelated"}
    assert calls == [
        ("saveRequestOverrideRuleSet", True),
        ("saveRequestOverrideRuleSet", False),
    ]
    with pytest.raises(versions.TeamError):
        versions.handle(form)
    assert len(calls) == 2


@pytest.mark.parametrize(
    "target", ["claude-opus-5", "gpt-image-2", "gpt-chat", "gpt-6/../admin", "gpt-*"]
)
def test_no_cross_family_or_patterns(managed, target):
    with pytest.raises(versions.TeamError, match="同系列"):
        versions.handle(
            {"action": "switch", "alias": "gpt-chat", "target": target, "version": 5}
        )


def test_failure_does_not_write(managed, monkeypatch):
    def failed(*args):
        raise versions.TeamError(502, "failed")

    monkeypatch.setattr(versions, "_probe", failed)
    monkeypatch.setattr(
        versions, "_call", lambda *a, **kw: pytest.fail("unexpected write")
    )
    with pytest.raises(versions.TeamError, match="failed"):
        versions.handle(
            {"action": "switch", "alias": "gpt-chat", "target": "gpt-7", "version": 5}
        )


def test_block_modified_or_duplicate_rules(managed):
    managed["rules"].append(managed["rules"][0])
    with pytest.raises(versions.TeamError, match="重复"):
        versions.handle(
            {"action": "switch", "alias": "gpt-chat", "target": "gpt-7", "version": 5}
        )


def test_gateway_must_opt_in(monkeypatch):
    monkeypatch.delenv("HALO_CCHP_GROUP_ID", raising=False)
    with pytest.raises(versions.TeamError, match="未配置"):
        versions.handle({"action": "list"})


def test_unknown_save_outcome_is_read_back_once_without_replaying(managed, monkeypatch):
    writes = []

    def save(operation, *args, body, dry=False):
        if not dry:
            writes.append(operation)
            managed.update(body)
            managed["version"] += 1
            raise versions.TeamError(502, "timeout")

    monkeypatch.setattr(versions, "_call", save)
    monkeypatch.setattr(versions, "_probe", lambda a, t: {"tested": t})
    assert (
        versions.handle(
            {"action": "switch", "alias": "gpt-chat", "target": "gpt-7", "version": 5}
        )["version"]
        == 6
    )
    assert writes == ["saveRequestOverrideRuleSet"]


def test_auto_cannot_be_remapped_and_unrelated_wildcards_are_untouched(
    managed, monkeypatch
):
    managed["rules"].append(
        {"enabled": True, "when": {"op": "glob", "value": "other*"}}
    )
    assert versions._targets(managed) == {"gpt-chat": "gpt-6"}
    with pytest.raises(versions.TeamError):
        versions.handle(
            {"action": "switch", "alias": "auto-free", "target": "gpt-7", "version": 5}
        )


@pytest.fixture()
def routes(managed, monkeypatch):
    scope = versions._scope()
    entries = {
        key: {
            "providerName": name,
            "keyId": key,
            "providerId": name,
            "providerGroupIds": [scope.split(":")[1]],
            "selectedEndpointId": "endpoint",
            "selectedEndpointName": "Responses",
        }
        for key, name in (("1", "Primary"), ("2", "Backup"))
    }
    other = {
        "enabled": True,
        "when": {"field": "model.resolved", "op": "eq", "value": "codex"},
        "actions": [{"target": "model", "op": "set", "value": "gpt-5"}],
    }
    docs = {
        key: {
            "version": 3,
            "rules": [copy.deepcopy(other)],
            "lock_all": False,
            "patches": [],
        }
        for key in entries
    }

    def read(s):
        return copy.deepcopy(managed if s == scope else docs[s.split(":")[1]])

    def call(op, *args, body=None, dry=False):
        assert op == "saveRequestOverrideRuleSet"
        key = args[1].split(":")[1]
        assert docs[key]["version"] == body["version"]
        if not dry:
            docs[key].update(body)
            docs[key]["version"] += 1

    monkeypatch.setattr(versions, "_read", read)
    monkeypatch.setattr(versions, "_call", call)
    monkeypatch.setattr(versions, "_routes", lambda *args: entries)
    monkeypatch.setattr(
        versions, "_test_route", lambda entry, alias, target: {"tested": target}
    )
    return docs


def test_switch_one_supplier_and_restore_inheritance(routes, managed):
    base = dict(alias="gpt-chat", version=5)
    before = copy.deepcopy(routes)
    update = versions.handle(
        dict(
            base,
            action="route_switch",
            route="2",
            route_version=3,
            target="gpt-6-astra",
        )
    )
    assert update["override"] == "gpt-6-astra"
    assert (
        routes["1"] == before["1"]
        and routes["2"]["rules"][0] == before["2"]["rules"][0]
    )
    assert routes["2"]["rules"][1]["when"] == {
        "field": "model.requested",
        "op": "eq",
        "value": "gpt-chat",
    }
    assert versions._targets(managed) == {"gpt-chat": "gpt-6"}
    rows = versions.handle(dict(base, action="route_list"))["routes"]
    assert [(row["provider"], row["target"]) for row in rows] == [
        ("Primary", "gpt-6"),
        ("Backup", "gpt-6-astra"),
    ]
    with pytest.raises(versions.TeamError, match="已变更"):
        versions.handle(
            dict(
                base, action="route_switch", route="2", route_version=3, target="gpt-7"
            )
        )
    reset = versions.handle(
        dict(base, action="route_inherit", route="2", route_version=4)
    )
    assert reset["target"] == "gpt-6" and reset["override"] is None
    assert routes["2"]["rules"] == before["2"]["rules"]


def test_route_limits_scope_and_protects_custom_rules(routes):
    base = dict(
        alias="gpt-chat",
        version=5,
        action="route_switch",
        route_version=3,
        target="gpt-7",
    )
    with pytest.raises(versions.TeamError, match="不在当前分组"):
        versions.handle(dict(base, route="wrong"))
    routes["1"]["rules"][0]["when"] = {
        "field": "model.resolved",
        "op": "glob",
        "value": "gpt-*",
    }
    with pytest.raises(versions.TeamError, match="自定义规则"):
        versions.handle(dict(base, route="1"))
    assert routes["1"]["version"] == 3


def test_pin_rejects_different_key_or_model(monkeypatch):
    row = {"keyId": "k", "selectedEndpointId": "ep"}
    result = {
        "id": "id",
        "status": "passed",
        "providerKeyId": "k",
        "endpointId": "ep",
        "modelName": "gpt-6",
        "responseExcerpt": "OK",
        "totalMs": 120,
    }

    def post(op, body):
        assert (
            op == "createProviderTestRun"
            and body["keyId"] == "k"
            and body["endpointId"] == "ep"
        )
        return {"finishedAt": "now", "executions": [result]}

    monkeypatch.setattr(versions, "_post", post)
    attempt = {"providerKeyId": "k", "endpointId": "ep", "upstreamModel": "gpt-6"}

    def read(op, *args):
        return (
            {"turns": [{"requestId": "req"}]}
            if op == "getProviderTestExecution"
            else {"items": [attempt]}
        )

    monkeypatch.setattr(versions, "_call", read)
    assert versions._test_route(row, "gpt-chat", "gpt-6")["ms"] == 120
    attempt["providerKeyId"] = "other"
    with pytest.raises(versions.TeamError, match="转到其他"):
        versions._test_route(row, "gpt-chat", "gpt-6")
    attempt.update(providerKeyId="k", upstreamModel="gpt-5")
    with pytest.raises(versions.TeamError, match="转到其他"):
        versions._test_route(row, "gpt-chat", "gpt-6")


def test_auto_routes_only_allow_same_family_and_cannot_inherit(routes):
    routes["1"]["rules"] = [
        {
            "enabled": True,
            "when": {"field": "model.resolved", "op": "eq", "value": "auto-free"},
            "actions": [{"target": "model", "op": "set", "value": "deepseek-flash"}],
        }
    ]
    base = dict(alias="auto-free", version=5, route_version=3, route="1")
    for action in ("route_switch", "route_inherit"):
        with pytest.raises(versions.TeamError, match="同系列"):
            versions.handle(dict(base, action=action, target="gpt-6"))
    assert (
        versions.handle(dict(base, action="route_switch", target="deepseek-v4"))[
            "target"
        ]
        == "deepseek-v4"
    )


def test_provider_mode_has_only_the_shortlist_and_edits_provider_scope(monkeypatch):
    monkeypatch.setenv("HALO_CCHP_GROUP_ID", "01234567-1234-1234-1234-0123456789ab")
    scope = versions._scope()
    group_id = scope.split(":")[1]
    empty = {"version": 2, "rules": [], "patches": [], "lock_all": False}
    provider = copy.deepcopy(empty)
    provider["rules"] = [
        {
            "enabled": True,
            "when": {"field": "model.resolved", "op": "eq", "value": "gemini-flash"},
            "actions": [
                {"target": "model", "op": "set", "value": "gemini-3.5-flash-lite"}
            ],
        }
    ]
    key = copy.deepcopy(empty)
    docs = {scope: empty, "provider:google": provider, "provider_key:one": key}

    def call(op, *args, body=None, dry=False):
        if op == "listProviderKeyPage":
            return {
                "providers": [{"id": "google", "name": "Google", "enabled": True}],
                "keys": [{"provider_id": "google", "provider_group_ids": [group_id]}],
            }
        if op == "listUsageLogs":
            return {"page": {"items": []}}
        assert op == "saveRequestOverrideRuleSet" and args[1] == "provider:google"
        if not dry:
            provider.update(body)
            provider["version"] += 1

    monkeypatch.setattr(versions, "_call", call)
    monkeypatch.setattr(versions, "_read", lambda s: copy.deepcopy(docs[s]))
    monkeypatch.setattr(
        versions,
        "_routes",
        lambda *args: {
            "one": {
                "providerName": "Google",
                "providerId": "google",
                "providerGroupIds": [group_id],
                "keyId": "one",
                "selectedEndpointId": "ep",
            }
        },
    )
    monkeypatch.setattr(
        versions, "_test_route", lambda *args: {"tested": "gemini-4-flash"}
    )
    snap = versions.handle({"action": "list"})
    assert snap["provider_only"] and [r["alias"] for r in snap["rows"]] == [
        "gpt-chat",
        "claude-chat",
        "gemini-chat",
        "auto-chat",
        "gpt-image",
        "gemini-image",
        "gemini-flash",
    ]
    assert snap["rows"][-1]["providers"] == [
        {"name": "Google", "target": "gemini-3.5-flash-lite"}
    ]
    base = dict(alias="gemini-flash", version=2, route="one", route_version=2)
    with pytest.raises(versions.TeamError):
        versions.handle(dict(base, action="route_inherit"))
    saved = versions.handle(dict(base, action="route_switch", target="gemini-4-flash"))
    assert saved["target"] == "gemini-4-flash"
    assert provider["version"] == 3 and key == empty and key["rules"] == []
    key["rules"] = copy.deepcopy(provider["rules"])
    assert versions.handle(dict(base, action="route_list"))["routes"][0]["reason"]
    with pytest.raises(versions.TeamError):
        versions.handle(dict(base, action="route_list", alias="auto-free"))
