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
        "field": "model.resolved",
        "op": "glob",
        "value": "gpt-chat",
    }
    assert routes["2"]["rules"][1]["preset"]["params"] == {
        "match": "glob",
        "source": "gpt-chat",
        "upstream": "gpt-6-astra",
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


def test_key_mode_edits_one_of_two_keys_on_same_provider(monkeypatch):
    monkeypatch.setenv("HALO_CCHP_GROUP_ID", "01234567-1234-1234-1234-0123456789ab")
    scope = versions._scope()
    group_id = scope.split(":")[1]
    empty = {"version": 2, "rules": [], "patches": [], "lock_all": False}
    docs = {scope: empty}
    keys = []
    routes = {}
    for ref, label, target in [
        ("one", "Flash A", "gemini-3.5-flash-lite"),
        ("two", "Flash B", "gemini-3.5-flash"),
    ]:
        doc = copy.deepcopy(empty)
        doc["rules"] = [
            {
                "enabled": True,
                "when": {
                    "field": "model.resolved",
                    "op": "glob",
                    "value": "gemini-flash",
                },
                "actions": [{"target": "model", "op": "set", "value": target}],
                "preset": {
                    "id": "model_redirect",
                    "part": "redirect",
                    "version": 1,
                    "params": {
                        "match": "glob",
                        "source": "gemini-flash",
                        "upstream": target,
                    },
                },
            }
        ]
        docs["provider_key:" + ref] = doc
        keys.append(
            {
                "provider_id": "google",
                "id": ref,
                "provider_group_ids": [group_id],
                "status": "active",
                "name": label,
                "priority": 2 if ref == "one" else 7,
                "weight": 100,
                "secret_last_four": "MASK",
            }
        )
        routes[ref] = {
            "providerName": "Google",
            "providerId": "google",
            "providerGroupIds": [group_id],
            "selectedEndpointId": "ep",
            "keyId": ref,
            "keyName": label,
        }
    keys.append(dict(keys[0], id="archived", status="disabled"))
    keys.append(dict(keys[0], id="elsewhere", provider_group_ids=["other"]))
    untouched = copy.deepcopy(docs["provider_key:two"])

    def call(op, *args, body=None, dry=False):
        if op == "getProviderGroup":
            return {"routingStrategy": "manual"}
        if op == "listProviderKeyPage":
            return {
                "providers": [{"id": "google", "name": "Google", "enabled": True}],
                "keys": keys,
            }
        if op == "listUsageLogs":
            return {"page": {"items": []}}
        assert op == "saveRequestOverrideRuleSet" and args[1] == "provider_key:one"
        if not dry:
            doc = docs[args[1]]
            doc.update(body)
            doc["version"] += 1

    monkeypatch.setattr(versions, "_call", call)
    monkeypatch.setattr(versions, "_read", lambda s: copy.deepcopy(docs[s]))
    monkeypatch.setattr(
        versions,
        "_routes",
        lambda scope, alias: routes if alias == "gemini-flash" else {},
    )
    monkeypatch.setattr(
        versions, "_test_route", lambda *args: {"tested": "gemini-4-flash"}
    )
    snap = versions.handle({"action": "list"})
    assert snap["key_only"] and [r["alias"] for r in snap["rows"]] == [
        "gpt-chat",
        "claude-chat",
        "gemini-chat",
        "auto-chat",
        "gpt-image",
        "gemini-image",
        "gemini-flash",
    ]
    items = snap["rows"][-1]["providers"]
    assert [i["key_name"] for i in items] == ["Flash A", "Flash B"]
    assert items[0]["key_ref"] != items[1]["key_ref"] and "MASK" not in str(snap)
    base = dict(alias="gemini-flash", version=2, route="one", route_version=2)
    view = versions.handle(dict(base, action="route_list"))["routes"]
    assert [x["key_ref"] for x in view] == [x["key_ref"] for x in items]
    with pytest.raises(versions.TeamError):
        versions.handle(dict(base, action="route_inherit"))
    saved = versions.handle(dict(base, action="route_switch", target="gemini-4-flash"))
    assert (
        saved["target"] == "gemini-4-flash" and saved["key_ref"] == items[0]["key_ref"]
    )
    assert (
        docs["provider_key:one"]["rules"][0]["preset"]["params"]["upstream"]
        == "gemini-4-flash"
    )
    assert docs["provider_key:two"] == untouched and docs[scope] == empty
    with pytest.raises(versions.TeamError):
        versions.handle(dict(base, action="route_list", alias="auto-free"))


def test_key_display_does_not_return_secrets_or_identifiers():
    for bad in ("sk-example", "Bearer sample", "abcdefghijklmnopqrstuvwxyz", "", None):
        display = versions._key_identity("sensitive-internal-id", bad)
        assert display["key_name"].startswith("密钥 ")
        assert "sensitive-internal-id" not in str(display)
        assert not bad or bad not in str(display)


def test_literal_glob_redirects_for_other_aliases_do_not_block_a_shared_key():
    def redirect(source, model):
        return {
            "enabled": True,
            "when": {"field": "model.resolved", "op": "glob", "value": source},
            "actions": [{"target": "model", "op": "set", "value": model}],
            "preset": {
                "id": "model_redirect",
                "params": {"source": source, "match": "glob", "upstream": model},
            },
        }

    doc = {
        "rules": [
            redirect("gpt-chat", "gpt-6.2-sol"),
            redirect("gpt-image", "gpt-image-2.6"),
        ]
    }
    assert versions._override(doc, "gpt-chat") == "gpt-6.2-sol"
    assert versions._override(doc, "gpt-image") == "gpt-image-2.6"
    doc["rules"].append(redirect("gpt-*", "gpt-5"))
    with pytest.raises(versions.TeamError, match="自定义规则"):
        versions._override(doc, "gpt-chat")


@pytest.fixture
def ordered(managed, monkeypatch):
    scope = versions._scope()
    managed["rules"] = []
    group = scope.split(":")[1]
    strategy = {"routingStrategy": "manual"}
    keys = [
        {
            "id": key,
            "provider_id": key,
            "name": "chat",
            "provider_group_ids": [group],
            "priority": priority,
            "weight": weight,
            "status": "active",
        }
        for key, priority, weight in [
            ("second", 4, 60),
            ("first", 0, 100),
            ("tie", 4, 40),
        ]
    ]
    docs = {
        "provider_key:" + item["id"]: {
            "version": 2,
            "rules": [
                {
                    "enabled": True,
                    "when": {"field": "model.resolved", "op": "glob", "value": a},
                    "actions": [{"target": "model", "op": "set", "value": name}],
                }
                for a, name in [("gpt-chat", "gpt-6"), ("gpt-image", "gpt-image-2")]
            ],
        }
        for item in keys
    }
    entries = {
        item["id"]: {
            "providerName": item["id"],
            "keyName": item["name"],
            "providerId": item["provider_id"],
            "providerGroupIds": item["provider_group_ids"],
            "keyId": item["id"],
            "selectedEndpointId": "endpoint",
        }
        for item in keys
    }
    calls = []

    def call(op, *args, body=None, dry=False):
        if op == "getProviderGroup":
            return strategy
        if op == "listUsageLogs":
            return {"page": {"items": []}}
        if op == "listProviderKeyPage":
            return {
                "providers": [
                    {"id": k["id"], "name": k["name"], "enabled": True} for k in keys
                ],
                "keys": keys,
            }
        if op == "getProviderKey":
            return {"key": next(k for k in keys if k["id"] == args[-1])}
        assert op == "batchUpdateProviderKeyPriorities"
        calls.append((dry, body))
        if not dry:
            (item,) = body["items"]
            k = next(k for k in keys if k["id"] == item["providerKeyId"])
            assert k["priority"] == item["expectedPriority"]
            k["priority"] = item["priority"]

    monkeypatch.setattr(versions, "_call", call)
    monkeypatch.setattr(
        versions,
        "_routes",
        lambda scope, alias: entries if alias in ("gpt-chat", "gpt-image") else {},
    )
    monkeypatch.setattr(
        versions, "_read", lambda ref: managed if ref == scope else docs[ref]
    )
    return calls, strategy


def test_priority_order_and_shared_key_changes_with_cas(ordered):
    calls, _ = ordered
    base = dict(alias="gpt-chat", version=5)
    rows = versions.handle(dict(base, action="route_list"))["routes"]
    assert [(r["priority"], r["weight"]) for r in rows] == [(0, 100), (4, 60), (4, 40)]
    assert rows[0]["shared"] == ["gpt-image"]
    change = dict(
        base,
        action="route_priority",
        route="second",
        route_version=2,
        priority=-1,
        expected_priority=4,
    )
    result = versions.handle(change)
    assert result["priority"] == -1
    assert calls == [
        (
            dry,
            {
                "items": [
                    {"providerKeyId": "second", "expectedPriority": 4, "priority": -1}
                ]
            },
        )
        for dry in (True, False)
    ]
    with pytest.raises(versions.TeamError, match="变化"):
        versions.handle(change)
    assert len(calls) == 2
    snap = versions.handle({"action": "list"})
    for row in snap["rows"]:
        if row["alias"] in ("gpt-chat", "gpt-image"):
            assert [r["priority"] for r in row["providers"]] == [-1, 0, 4]
            assert row["providers"][0]["key_ref"] == result["key_ref"]


def test_nonmanual_out_of_range_or_wrong_key_cannot_write(ordered):
    calls, strategy = ordered
    form = dict(
        alias="gpt-image",
        version=5,
        action="route_priority",
        route="first",
        route_version=2,
        expected_priority=0,
    )
    for number in [True, 1.5, -1000, 1000, None]:
        with pytest.raises(versions.TeamError):
            versions.handle(dict(form, priority=number))
    with pytest.raises(versions.TeamError):
        versions.handle(dict(form, route="missing", priority=1))
    strategy["routingStrategy"] = "cost"
    with pytest.raises(versions.TeamError, match="手动"):
        versions.handle(dict(form, priority=1))
    assert not calls


def test_image_redirect_checks_only_the_selected_key_catalog(ordered, monkeypatch):
    def catalog(op, body, *args):
        assert op == "previewProviderModels"
        assert body == dict(keyId="first", endpointId="endpoint")
        return {"models": [{"id": "gpt-image-2"}, {"id": "gpt-6"}]}

    monkeypatch.setattr(versions, "_post", catalog)
    form = dict(alias="gpt-image", version=5, route="first", route_version=2)
    assert versions.handle(dict(form, action="route_models"))["models"] == [
        "gpt-image-2"
    ]
    assert versions.handle(dict(form, action="route_test", target="gpt-image-2"))[
        "catalog"
    ]
    for name in ("gpt-6", "gpt-image-unlisted", "gemini-nano-banana-3"):
        with pytest.raises(versions.TeamError):
            versions.handle(dict(form, action="route_switch", target=name))


def test_user_prefix_redirects_are_visible_and_keep_their_scope(routes):
    def make(source, upstream):
        return {
            "enabled": True,
            "name": source,
            "when": {"field": "model.resolved", "op": "glob", "value": source},
            "actions": [{"op": "set", "target": "model", "value": upstream}],
            "preset": {
                "id": "model_redirect",
                "version": 1,
                "part": "redirect",
                "params": {"match": "glob", "source": source, "upstream": upstream},
            },
        }

    old = make("deepseek*", "deepseek-v4.1-flash")
    routes["1"]["rules"] = [copy.deepcopy(old), make("auto*", "deepseek-v4.1-flash")]
    data = dict(alias="auto-chat", version=5, route="1", route_version=3)
    row = versions.handle(dict(data, action="route_list"))["routes"][0]
    assert (row["source"], row["target"], row["reason"]) == (
        "auto*",
        "deepseek-v4.1-flash",
        "",
    )
    updated = versions.handle(dict(data, action="route_switch", target="deepseek-v5"))
    assert updated["source"] == "auto*"
    assert routes["1"]["rules"][0] == old
    assert routes["1"]["rules"][1]["preset"]["params"] == {
        "match": "glob",
        "source": "auto*",
        "upstream": "deepseek-v5",
    }
    assert routes["1"]["rules"][1]["when"]["value"] == "auto*"
    assert versions._override(routes["1"], "auto-chat") == "deepseek-v5"


def test_existing_compatible_claude_route_can_be_changed_back_to_native():
    family = versions._route_family("claude-chat", "gemini-4-neon-cc-format")
    assert versions._route_target(family, "gemini-4-neon-cc-format")
    assert versions._route_target(family, "claude-opus-5")
    assert not versions._route_target(family, "gemini-4-neon")


def test_auto_pool_and_new_passthrough_keys_are_editable_without_allowing_paid_gpt(
    routes,
):
    base = dict(alias="auto-chat", version=5, route="1", route_version=3)
    initial = versions.handle(dict(base, action="route_list"))["routes"][0]
    assert initial["target"] == "auto-chat" and not initial["reason"]
    saved = versions.handle(dict(base, action="route_switch", target="ark-auto-free"))
    assert saved["target"] == "ark-auto-free" and not saved["reason"]
    with pytest.raises(versions.TeamError):
        versions.handle(
            dict(base, route_version=4, action="route_switch", target="gpt-6")
        )
