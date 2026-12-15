import copy

import pytest

from halowebui_teams import model_versions as versions
from halowebui_teams.teams import TeamError


class FakeGateway:
    """In-memory stand-in for llm-gateway's /admin API, shaped like its real answers."""

    def __init__(self, aliases):
        self.version = 0
        self.config = dict(aliases)
        self.aliases = dict(aliases)
        self.channels = {
            "main": {"priority": 0, "models": ["*"], "model_map": {}, "keys": 2},
            "backup": {"priority": 1, "models": ["gpt-6"], "model_map": {}, "keys": 1},
        }
        self.upstream = {
            "main": ["gpt-6", "gpt-6.1", "gpt-image-2", "claude-opus-5"],
            "backup": ["gpt-6", "gpt-6.1"],
        }
        self.revisions = []
        self.tests = []
        self.reply_model = None
        self.reply_channel = None
        self.fail_write = False
        self.writes = []

    def state(self):
        return {
            "version": self.version,
            "aliases": [
                {"alias": a, "target": t, "config_target": self.config.get(a)}
                for a, t in sorted(self.aliases.items())
            ],
            "channels": [
                {
                    "name": n,
                    "type": "openai",
                    "endpoint": "openai.conversation.chat_completions.create",
                    "models": c["models"],
                    "model_map": dict(c["model_map"]),
                    "priority": c["priority"],
                    "weight": 1,
                    "disabled": False,
                    "keys": [{"index": i} for i in range(c["keys"])],
                    "overrides": {"model_map": dict(c["model_map"])},
                }
                for n, c in self.channels.items()
            ],
        }

    def bump(self):
        self.version += 1
        self.revisions.append(
            {
                "version": self.version,
                "created_at": f"2026-12-14T00:00:0{self.version}Z",
                "aliases": dict(self.aliases),
                "channels": {
                    n: {"model_map": dict(c["model_map"])}
                    for n, c in self.channels.items()
                },
            }
        )

    def __call__(self, method, path, body=None, timeout=25):
        path, _, query = path.partition("?")
        if method == "GET" and path == "state":
            return self.state()
        if method == "GET" and path == "models":
            return {
                "models": [{"id": a, "owner": "alias"} for a in self.aliases],
                "upstream": copy.deepcopy(self.upstream),
            }
        if method == "GET" and path == "usage":
            return {
                "records": [
                    {
                        "requested_model": "gpt-chat",
                        "final_model": "gpt-6",
                        "outcome": "succeeded",
                    },
                    {
                        "requested_model": "gpt-chat",
                        "final_model": "x y",
                        "outcome": "succeeded",
                    },
                ]
            }
        if method == "GET" and path == "routes":
            model = dict(p.split("=") for p in query.split("&"))["model"]
            resolved = self.aliases.get(model, model)
            slots = [
                {"channel": n}
                for n, c in sorted(
                    self.channels.items(), key=lambda kv: kv[1]["priority"]
                )
                if "*" in c["models"]
                or resolved in c["models"]
                or model in c["model_map"]
            ]
            return {"plans": [{"model": resolved, "slots": slots}] if slots else []}
        if method == "GET" and path == "revisions":
            return {"revisions": list(reversed(self.revisions))}
        if method == "GET" and path.startswith("revisions/"):
            return next(r for r in self.revisions if r["version"] == int(path[10:]))
        if method == "POST" and path == "test":
            self.tests.append(body)
            channel = self.reply_channel or body.get("channel") or "main"
            model = self.reply_model or body["model"]
            return {
                "ok": True,
                "text": "OK",
                "final_model": model,
                "channel": channel,
                "ms": 12,
                "attempts": [{"channel": channel, "upstream_model": model}],
            }
        if body.get("version") != self.version:
            raise TeamError(409, "conflict")
        self.writes.append((method, path, body))
        if method == "PUT" and path.startswith("aliases/"):
            self.aliases[path[8:]] = body["target"]
        elif method == "PATCH" and path.startswith("channels/"):
            ch = self.channels[path[9:]]
            if "priority" in body:
                ch["priority"] = body["priority"]
            for k, v in (body.get("model_map") or {}).items():
                if v:
                    ch["model_map"][k] = v
                else:
                    ch["model_map"].pop(k, None)
        else:
            raise AssertionError((method, path))
        self.bump()
        if self.fail_write:
            raise TeamError(502, "timeout after write")
        return {}


@pytest.fixture()
def fake(monkeypatch):
    g = FakeGateway({"gpt-chat": "gpt-6"})
    monkeypatch.setattr(versions, "_admin", g)
    return g


def test_handle_uses_the_gateway_without_any_router_setting(fake, monkeypatch):
    monkeypatch.delenv("HALO_ROUTER", raising=False)
    snap = versions.handle({"action": "list"})
    assert snap["version"] == 0 and not snap["key_only"]
    assert snap["rows"] == [
        {
            "alias": "gpt-chat",
            "target": "gpt-6",
            "providers": [],
            "image": False,
            "seen": ["gpt-6"],
            "mismatch": False,
        }
    ]


def test_switch_tests_then_writes_once_and_reads_back(fake):
    form = {"action": "switch", "alias": "gpt-chat", "target": "gpt-6.1", "version": 0}
    assert versions.handle(form) == {"version": 1, "target": "gpt-6.1"}
    assert fake.tests == [{"model": "gpt-6.1", "endpoint": "responses"}]
    assert [w[:2] for w in fake.writes] == [("PUT", "aliases/gpt-chat")]
    with pytest.raises(TeamError) as err:
        versions.handle(form)
    assert err.value.status == 409
    assert versions.handle(
        {"action": "history", "alias": "gpt-chat", "revision": 1}
    ) == {"target": "gpt-6.1"}


def test_switch_refuses_when_upstream_reports_another_model(fake):
    fake.reply_model = "gpt-6"
    with pytest.raises(TeamError) as err:
        versions.handle(
            {"action": "switch", "alias": "gpt-chat", "target": "gpt-6.1", "version": 0}
        )
    assert err.value.status == 409 and not fake.writes


def test_lost_write_answer_is_confirmed_by_read_back_not_replayed(fake):
    fake.fail_write = True
    form = {"action": "switch", "alias": "gpt-chat", "target": "gpt-6.1", "version": 0}
    assert versions.handle(form) == {"version": 1, "target": "gpt-6.1"}
    assert len(fake.writes) == 1


@pytest.mark.parametrize(
    "target", ["claude-opus-5", "gpt-image-2", "gpt-chat", "gpt-6/../x"]
)
def test_switch_rejects_targets_outside_the_family(fake, target):
    with pytest.raises(TeamError):
        versions.handle(
            {"action": "switch", "alias": "gpt-chat", "target": target, "version": 0}
        )
    assert not fake.tests


def _route(alias, name, version=0):
    routes = versions.handle(
        {"action": "route_list", "alias": alias, "version": version}
    )["routes"]
    return next(r for r in routes if r["key_name"].startswith(name))


def test_route_switch_sets_only_that_channels_version(fake):
    r = _route("gpt-chat", "backup")
    assert r["target"] == "gpt-6" and r["override"] is None and r["manual"]
    assert versions.handle(
        {
            **{
                "alias": "gpt-chat",
                "version": 0,
                "route": r["route"],
                "route_version": 0,
            },
            "action": "route_models",
        }
    ) == {"models": ["gpt-6", "gpt-6.1"]}
    out = versions.handle(
        {
            "action": "route_switch",
            "alias": "gpt-chat",
            "version": 0,
            "route": r["route"],
            "route_version": 0,
            "target": "gpt-6.1",
        }
    )
    assert out["override"] == "gpt-6.1" and out["version"] == 1
    assert fake.tests[-1] == {
        "model": "gpt-6.1",
        "endpoint": "responses",
        "channel": "backup",
    }
    assert fake.channels["main"]["model_map"] == {}
    back = versions.handle(
        {
            "action": "route_inherit",
            "alias": "gpt-chat",
            "version": 1,
            "route": r["route"],
            "route_version": 1,
        }
    )
    assert back["override"] is None and fake.channels["backup"]["model_map"] == {}
    assert versions.handle(
        {
            "action": "route_history",
            "alias": "gpt-chat",
            "version": 2,
            "route": r["route"],
            "route_version": 2,
            "revision": 1,
        }
    ) == {"target": "gpt-6.1"}


def test_route_test_refuses_a_reply_from_another_channel(fake):
    r = _route("gpt-chat", "backup")
    fake.reply_channel = "main"
    with pytest.raises(TeamError) as err:
        versions.handle(
            {
                "action": "route_switch",
                "alias": "gpt-chat",
                "version": 0,
                "route": r["route"],
                "route_version": 0,
                "target": "gpt-6.1",
            }
        )
    assert err.value.status == 409 and not fake.writes


def test_priority_needs_the_expected_value(fake):
    r = _route("gpt-chat", "backup")
    base = {
        "action": "route_priority",
        "alias": "gpt-chat",
        "version": 0,
        "route": r["route"],
        "route_version": 0,
        "priority": -3,
    }
    with pytest.raises(TeamError):
        versions.handle({**base, "expected_priority": 0})
    out = versions.handle({**base, "expected_priority": 1})
    assert out["priority"] == -3 and fake.channels["backup"]["priority"] == -3


def test_key_only_mode_and_image_lines_use_the_catalog(fake):
    fake.aliases.clear()
    fake.config.clear()
    snap = versions.handle({"action": "list"})
    assert snap["key_only"] and snap["strategy"] == "manual"
    assert [p["key_name"] for p in snap["rows"][0]["providers"]] == [
        "main（2 个密钥）",
        "backup",
    ]
    r = _route("gpt-image", "main")
    out = versions.handle(
        {
            "action": "route_switch",
            "alias": "gpt-image",
            "version": 0,
            "route": r["route"],
            "route_version": 0,
            "target": "gpt-image-2",
        }
    )
    assert out["target"] == "gpt-image-2" and not fake.tests
    with pytest.raises(TeamError):
        versions.handle(
            {
                "action": "route_inherit",
                "alias": "gpt-image",
                "version": 1,
                "route": r["route"],
                "route_version": 1,
            }
        )


def _with_fields(fake, **extra):
    """Add fields the real /admin/state carries (group, needs_key…) to the fake's channels."""
    plain = fake.state

    def state():
        s = plain()
        for ch in s["channels"]:
            ch.update(extra.get(ch["name"], {}))
        return s

    fake.state = state


def test_key_mode_shows_group_and_leaves_out_keyless_channels(fake):
    fake.aliases.clear()
    fake.config.clear()
    _with_fields(fake, main={"group": "CPA"}, backup={"group": "Linux", "needs_key": True})
    snap = versions.handle({"action": "list"})
    lines = snap["rows"][0]["providers"]
    assert [(p["name"], p["key_name"]) for p in lines] == [("CPA", "main（2 个密钥）")]
    keyless = versions._route_info(fake.state(), "gpt-chat", fake.state()["channels"][1])
    assert keyless["provider"] == "Linux" and "密钥" in keyless["reason"]


def test_gateway_refusal_is_reported_not_read_back(fake):
    calls = []

    def refuse(method, path, body=None, timeout=25):
        if method == "PATCH":
            calls.append(path)
            raise TeamError(400, "网关拒绝了请求：unknown channel field x")
        return fake(method, path, body, timeout)

    versions._admin = refuse  # the fixture's monkeypatch restores the real one
    r = _route("gpt-chat", "backup")
    with pytest.raises(TeamError) as err:
        versions.handle(
            {
                "action": "route_priority",
                "alias": "gpt-chat",
                "version": 0,
                "route": r["route"],
                "route_version": 0,
                "priority": 3,
                "expected_priority": 1,
            }
        )
    assert err.value.status == 400 and "unknown channel field" in str(err.value)
    assert calls == ["channels/backup"] and fake.version == 0


def test_admin_turns_a_400_into_its_reason(monkeypatch):
    import io
    import urllib.error

    def answer(body):
        def urlopen(request, timeout=25):
            raise urllib.error.HTTPError(request.full_url, 400, "Bad Request", {}, io.BytesIO(body))

        return urlopen

    monkeypatch.setenv("HALO_GATEWAY_ADMIN_KEY", "test-admin")
    monkeypatch.setattr(versions.urllib.request, "urlopen", answer(b'{"error":{"message":"unknown channel field colour"}}'))
    with pytest.raises(TeamError) as err:
        versions._admin("PATCH", "channels/x", {"colour": 1})
    assert err.value.status == 400 and str(err.value).endswith("unknown channel field colour")
    leaky = b'{"error":{"message":"bad key sk-abcdefghijklmnopqrstuvwxyz0123456789"}}'
    monkeypatch.setattr(versions.urllib.request, "urlopen", answer(leaky))
    with pytest.raises(TeamError) as err:
        versions._admin("PATCH", "channels/x", {})
    assert "sk-" not in str(err.value)


def test_key_mode_history_does_not_guess_the_config_mapping(fake):
    fake.aliases.clear()
    fake.config.clear()
    fake.channels["main"]["model_map"]["gpt-chat"] = "gpt-6"  # as if from the config file
    fake.bump()  # version 1: mapping present
    fake.channels["main"]["model_map"]["gpt-chat"] = "gpt-6.1"
    fake.bump()  # version 2: the page changed it
    fake.revisions[0]["channels"]["main"] = {}  # version 1 had no override: config value
    r = _route("gpt-chat", "main", version=2)
    form = {"action": "route_history", "alias": "gpt-chat", "version": 2, "route": r["route"], "route_version": 2}
    with pytest.raises(TeamError) as err:
        versions.handle({**form, "revision": 1})
    assert err.value.status == 409


def test_key_display_does_not_return_secrets_or_identifiers():
    for bad in ("sk-example", "Bearer sample", "abcdefghijklmnopqrstuvwxyz", "", None):
        display = versions._key_identity("sensitive-internal-id", bad)
        assert display["key_name"].startswith("密钥 ")
        assert "sensitive-internal-id" not in str(display)
        assert not bad or bad not in str(display)


def test_existing_compatible_claude_route_can_be_changed_back_to_native():
    family = versions._route_family("claude-chat", "gemini-4-neon-cc-format")
    assert versions._route_target(family, "gemini-4-neon-cc-format")
    assert versions._route_target(family, "claude-opus-5")
    assert not versions._route_target(family, "gemini-4-neon")


def test_missing_admin_key_says_what_to_configure(monkeypatch):
    monkeypatch.delenv("HALO_GATEWAY_ADMIN_KEY", raising=False)
    with pytest.raises(TeamError) as err:
        versions.handle({"action": "list"})
    assert err.value.status == 503 and "HALO_GATEWAY_ADMIN_KEY" in str(err.value)
