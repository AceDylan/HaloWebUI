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
