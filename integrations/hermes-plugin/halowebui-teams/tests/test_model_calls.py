import time
import urllib.parse

import pytest

from halowebui_teams import model_calls

NOW = 1_800_000_000
MIDNIGHT = NOW - 10 * 3600


def iso(at):
    return time.strftime("%Y-%m-%dT%H:%M:%S.123456789Z", time.gmtime(at))


def call(model, at=NOW - 60, outcome="succeeded", **more):
    return {
        "id": f"{model}-{at}", "time": iso(at), "requested_model": model, "upstream_model": f"{model}-real", "channel": "main",
        "duration_ms": 900, "outcome": outcome, "user_agent": "python-httpx", "client": "halo", "status": 200, "error": "", **more,
    }


class FakeGateway:
    """llm-gateway's request log, asked the way the page needs it."""

    def __init__(self, records):
        self.records = records
        self.asked = []

    def __call__(self, method, path, body=None, timeout=25):
        assert method == "GET" and body is None
        self.asked.append(path)
        path, _, query = path.partition("?")
        q = dict(urllib.parse.parse_qsl(query))
        since = NOW - int(q["since"][:-1]) * 3600 if q["since"].endswith("h") else model_calls._at(q["since"])
        rows = [r for r in self.records if model_calls._at(r["time"]) >= since and r["outcome"] != "running"]
        if path == "usage":
            outcome = q.get("outcome")
            found = [r for r in self.records if model_calls._at(r["time"]) >= since and outcome in (None, r["outcome"])]
            return {"records": sorted(found, key=lambda r: r["time"], reverse=True)[: int(q["limit"])]}
        assert path == "usage/summary"
        groups = {}
        for r in rows:
            # model= is any of its names, as the gateway has it
            names = (r["requested_model"], r.get("resolved_model"), r["upstream_model"], r.get("final_model"))
            if q.get("client", r["client"]) != r["client"] or q.get("model", r["requested_model"]) not in names:
                continue
            # by=model is the name the answer gave itself, or what was sent if it gave none
            group = r.get("final_model") or r["upstream_model"] if q["by"] == "model" else r[q["by"]]
            row = groups.setdefault(group, {"group": group, "requests": 0, "failed": 0, "canceled": 0, "avg_ms": 900, "input_tokens": 0, "output_tokens": 0, "cost": 0.0})
            row["requests"] += 1
            row["failed"] += r["outcome"] in ("failed", "canceled")
            row["canceled"] += r["outcome"] == "canceled"
            row["input_tokens"] += 10
            row["cost"] += 0.01
        return {"rows": list(groups.values())}


@pytest.fixture
def gateway(monkeypatch):
    def use(records, channels=()):
        fake = FakeGateway(records)
        monkeypatch.setattr(model_calls, "_admin", fake)
        monkeypatch.setattr(model_calls, "_state", lambda: {"channels": list(channels)})
        monkeypatch.setattr(model_calls.time, "time", lambda: NOW)
        model_calls._kept.clear()
        return fake

    yield use
    model_calls._kept.clear()


def test_calls_are_told_by_day_and_what_runs_apart(gateway):
    gateway([
        call("gpt-chat"), call("gpt-chat", NOW - 3600), call("gpt-chat", MIDNIGHT - 60), call("gpt-chat", MIDNIGHT - 3 * 86400),
        call("gpt-chat", outcome="canceled"), call("gemini-chat", NOW - 5, "running"),
    ])
    found = model_calls.read(MIDNIGHT)
    assert found["today"]["gpt-chat"] == {"n": 3, "bad": 0, "gone": 1, "ms": 900, "tokens": 30, "cost": 0.03}
    assert found["week"]["gpt-chat"]["n"] == 5
    assert [day.get("gpt-chat", 0) for day in found["days"]] == [3, 1, 0, 1, 0, 0, 0]
    assert [one["model"] for one in found["running"]] == ["gemini-chat"]
    assert found["latest"] == {"gpt-chat": {"upstream": "gpt-chat-real", "reported": "", "channel": "main", "at": NOW - 60, "ms": 900}}
    assert found["hours"]["gpt-chat"][22:] == [1, 2] and len(found["hours"]["gpt-chat"]) == 24


def test_a_pool_is_told_by_who_answered_and_the_real_codex_as_itself(gateway):
    gateway([
        call("auto-chat", upstream_model="deepseek-v4"), call("auto-chat", upstream_model="gemini-4"), call("auto-fast", upstream_model="gemini-lite"),
        call("gpt-6.2-sol", client="codex", user_agent="codex_exec/1.0"), call("gpt-6.2-sol"),
    ])
    today = model_calls.read(MIDNIGHT)["today"]
    assert {name: cell["n"] for name, cell in today.items()} == {"deepseek-v4": 1, "gemini-4": 1, "auto-fast": 1, "codex": 1, "gpt-6.2-sol": 1}


def test_a_pool_goes_by_the_name_the_answer_gave_itself(gateway):
    gateway([
        call("auto-chat", upstream_model="deepseek-v4", final_model="hy4-free"), call("auto-chat", NOW - 90, upstream_model="auto-chat", final_model="kimi-k3"),
        call("auto-chat", NOW - 120, "failed", upstream_model="deepseek-v4"), call("auto-chat", NOW - 5, "running", upstream_model="deepseek-v4"),
        call("auto-fast", upstream_model="deepseek-v4", final_model="hy4-free"),
    ])
    found = model_calls.read(MIDNIGHT)
    counted = {"hy4-free": 1, "kimi-k3": 1, "deepseek-v4": 1, "auto-fast": 1}
    assert all({name: cell["n"] for name, cell in found[span].items()} == counted for span in ("today", "week", "month"))
    assert found["days"][0] == counted
    # counted under one name, shown under the same
    assert {one["model"] for one in found["feed"]} == set(counted) and [one["model"] for one in found["running"]] == ["deepseek-v4"]
    assert found["latest"]["hy4-free"]["upstream"] == "deepseek-v4" and found["latest"]["hy4-free"]["reported"] == "hy4-free"


def test_what_another_name_led_into_a_pool_does_not_weigh_on_it(gateway):
    led = {"resolved_model": "auto-chat", "upstream_model": "deepseek-v4", "final_model": "deepseek-v4"}
    gateway([
        *(call("auto-chat", NOW - 60 - i, upstream_model="deepseek-v4", final_model="hy4-free") for i in range(8)),
        *(call("auto-chat", NOW - 90 - i, final_model="kimi-k3") for i in range(2)),
        *(call("auto-fast", NOW - 200 - i, "failed", **led) for i in range(30)),
    ])
    today = model_calls.read(MIDNIGHT)["today"]
    assert {name: cell["n"] for name, cell in today.items()} == {"auto-fast": 30, "hy4-free": 8, "kimi-k3": 2}


def test_another_name_of_the_answer_is_told_beside_the_one_sent_and_moves_nobody(gateway):
    gateway([
        call("gpt-image", upstream_model="gpt-image-2.6", final_model="gpt-image-2-codex"), call("gpt-chat", final_model="gpt-chat-real"),
        call("glm-chat", upstream_model="glm-5.3", final_model="z-ai/GLM-5.3"), call("grok-chat", NOW - 3, "running", final_model="other"), call("kimi-chat"),
    ])
    found = model_calls.read(MIDNIGHT)
    assert {name: one["reported"] for name, one in found["latest"].items()} == {"gpt-image": "gpt-image-2-codex", "gpt-chat": "", "glm-chat": "", "kimi-chat": ""}
    assert found["today"]["gpt-image"]["n"] == 1 and "gpt-image-2-codex" not in found["today"]
    assert found["running"][0]["reported"] == ""


def test_failures_go_by_their_kind_and_never_tell_the_text(gateway):
    secret = "https://up.example/v1 key sk-abc said: too many requests"
    gateway([
        call("gpt-image", outcome="failed", status=400, error="rejected by the safety system"),
        call("gpt-chat", outcome="failed", status=429, error=secret), call("gpt-chat", NOW - 99, "failed", status=429, error=secret),
        call("claude-chat", outcome="interrupted", status=200, error="stream error: reset"),
        call("claude-chat", outcome="failed", status=499, error="context canceled"),
        call("kimi-chat", outcome="failed", status=500, error="boom", user_agent="deploy-check"),
    ])
    found = model_calls.read(MIDNIGHT)
    assert [(f["model"], f["kind"], f["n"]) for f in found["faults"]][0] == ("gpt-chat", "limit", 2)
    assert {(f["model"], f["kind"]) for f in found["faults"]} == {("gpt-chat", "limit"), ("gpt-image", "refuse"), ("claude-chat", "cut")}
    assert "sk-abc" not in str(found) and "up.example" not in str(found)


@pytest.mark.parametrize("status,error,kind", [(401, "", "auth"), (504, "timeout", "slow"), (502, "bad gateway", "down"), (400, "", "refuse"), (None, "no first byte", "slow")])
def test_every_failure_has_a_kind(status, error, kind):
    assert model_calls.kind_of(status, error) == kind


def test_who_is_served_goes_by_channels_that_are_on(gateway):
    gateway([], [
        {"name": "a", "models": ["GPT-chat", "claude*"], "model_map": {"glm-chat": "glm-5"}},
        {"name": "b", "models": ["grok-chat"], "disabled": True},
    ])
    assert model_calls.read(MIDNIGHT)["served"] == ["claude*", "glm-chat", "gpt-chat"]


def test_an_answer_is_kept_for_a_moment_and_a_strange_midnight_is_a_day(gateway):
    fake = gateway([call("gpt-chat")])
    first = model_calls.read(MIDNIGHT)
    asked = len(fake.asked)
    assert model_calls.read(MIDNIGHT) is first and len(fake.asked) == asked
    assert model_calls.read(5)["midnight"] == NOW - 86400
