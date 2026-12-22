"""quota.py: the policy (额度受限时怎么做), what each runner is told, when an account is back and what is left."""

import json
import time

import pytest

from halowebui_teams import quota, runners


@pytest.fixture(autouse=True)
def fresh(monkeypatch, tmp_path):
    monkeypatch.setattr(runners, "OVERRIDE_FILE", tmp_path / "runners.json")
    monkeypatch.setattr(runners, "_override_cache", {"mtime": None, "data": {}})
    monkeypatch.setattr(quota, "_usage", {})
    yield


def _saved(tmp_path):
    path = tmp_path / "runners.json"
    return json.loads(path.read_text()) if path.exists() else {}


def test_the_defaults_leave_every_decision_to_the_user():
    shown = quota.public_policy()
    assert shown["policy"] == {"exhausted": "pause", "model_exhausted": "pause", "switch_model": False, "switch_runner": False,
                               "resume": "choice", "handoff": True, "recheck_minutes": 30}
    fixed = {row["key"]: row["value"] for row in shown["fixed"]}
    assert fixed == {"network": "沿用现有策略", "decision_timeout": "永不自动继续", "keep_work": "开启"}


def test_saving_keeps_the_other_settings_and_refuses_a_stale_page(tmp_path):
    (tmp_path / "runners.json").write_text(json.dumps({"order": ["codex"], "codex_model": "x"}))
    before = quota.public_policy()["revision"]
    quota.save_policy({"exhausted": "auto", "recheck_minutes": 60}, before)
    assert _saved(tmp_path)["codex_model"] == "x" and quota.policy()["exhausted"] == "auto" and quota.policy()["model_exhausted"] == "pause"
    with pytest.raises(quota.StalePolicy):
        quota.save_policy({"exhausted": "pause"}, before)
    with pytest.raises(quota.PolicyError):
        quota.save_policy({"exhausted": "whatever"})
    with pytest.raises(quota.PolicyError):
        quota.save_policy({"surprise": 1})
    quota.save_policy(dict(quota.DEFAULT_POLICY))
    assert quota.POLICY_KEY not in _saved(tmp_path)  # the defaults are not written down


def test_a_teams_run_never_decides_for_the_user(monkeypatch):
    monkeypatch.setattr(quota, "_own_model", lambda name: "claude-x")
    assert quota.run_env("reclaude") == {"RECLAUDE_QUOTA_WAIT_MAX": "0", "RECLAUDE_FALLBACK_MODEL": "claude-x"}
    assert quota.run_env("reclaude", "opus")["RECLAUDE_FALLBACK_MODEL"] == "opus"
    assert quota.run_env("codex") == {"CODEX_AUTO_CONTINUE": "0"}
    assert quota.run_env("offiagy") == {"OFFIAGY_AUTO_CONTINUE": "0"}
    assert quota.run_env("agy") == {} and quota.run_env("hermes") == {} and quota.run_env("nope") == {}
    quota.save_policy({"exhausted": "auto", "switch_model": True})
    assert quota.run_env("reclaude") == {} and quota.run_env("codex") == {}


def _bj(text):
    return int(time.mktime(time.strptime(text, "%Y-%m-%d %H:%M")) - time.timezone - 8 * 3600)


@pytest.mark.parametrize("text, expected", [
    ("2026-12-22 23:30 +0800", "2026-12-22 23:30"),
    ("5 小时额度已用完，23:30 重置", "2026-12-22 23:30"),
    ("5 小时额度已用完，02:10 重置", "2026-12-23 02:10"),
    ("每周额度已用完，12-28 09:00 重置", "2026-12-28 09:00"),
    ("You've hit your limit · resets 11:30pm (Asia/Shanghai)", "2026-12-22 23:30"),
    ("try again in 1 hour 12 minutes", "2026-12-22 23:30"),
    ("没有说什么时候", None),
])
def test_reading_when_the_account_is_back(text, expected):
    at = _bj("2026-12-22 22:18")
    got = quota.parse_reset(text, at)
    assert got == (None if expected is None else _bj(expected)), got and quota.beijing(got, at)


def test_a_clock_time_in_the_answer_is_not_a_reset():
    text = "已完成接口定义。会议改到 09:00。\n测试还没跑，因为额度用完了。"
    assert quota.parse_reset(text, _bj("2026-12-22 22:18")) is None


def test_usage_lines_become_windows_and_a_picker_row():
    at = _bj("2026-12-22 22:18")
    windows = quota.parse_usage("**Codex 额度**：5 小时 剩余 **0%**（23:30 重置） · 每周 剩余 **60%**（12-28 09:00 重置）", at)
    assert [(w["key"], w["remaining"]) for w in windows] == [("five_hour", 0), ("weekly", 60)]
    entry = quota.remember_usage("codex", windows)
    assert entry["state"] == "exhausted" and quota.spent_reset(entry) == _bj("2026-12-22 23:30")
    quota.remember_usage("officlaude", quota.parse_usage("**官方 Claude 额度**：5 小时 剩余 **68%** · 每周 剩余 **91%**"))
    ok = {"available": True, "state": "ok", "reason": "可用"}
    table = {row["name"]: row for row in quota.runner_table({n: ok for n in runners.NAMES})}
    assert (table["codex"]["light"], table["codex"]["available"]) == ("red", False)
    assert (table["officlaude"]["light"], table["officlaude"]["text"]) == ("green", "剩余 68%")
    assert table["cchclaude"]["text"] == "可用，额度未知" and table["cchclaude"]["remaining"] is None


def test_the_stream_says_which_window_ran_out(tmp_path):
    reset = int(time.time()) + 5000
    (tmp_path / "events.jsonl").write_text(json.dumps({"type": "rate_limit_event", "rate_limit_info": {
        "status": "rejected", "rateLimitType": "seven_day", "resetsAt": reset}}) + "\n")
    limit = quota.limit_of_run(tmp_path, {"failure_kind": "quota_window"}, "limit reached")
    assert (limit["window"], limit["reset_at"]) == ("weekly", reset)
    (tmp_path / "events.jsonl").write_text("")
    limit = quota.limit_of_run(tmp_path, {"failure_kind": "model_limit"}, "You've hit your Opus limit")
    assert (limit["window"], limit["model"], limit["reset_at"]) == ("model", "Opus", None)


def test_the_policy_over_http(monkeypatch):
    pytest.importorskip("aiohttp")
    import asyncio

    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    import halowebui_teams.api as api

    monkeypatch.setitem(api._installed, "done", True)  # no bridge
    monkeypatch.setattr(runners, "_cache", {})
    looked = []

    def check(names=None, *, force=False):
        looked.append(force)
        for name in runners.NAMES:
            runners._cache[name] = {"name": name, "available": True, "state": "ok", "reason": "可用", "checked_at": 9e9}
        return dict(runners._cache)

    monkeypatch.setattr(runners, "check", check)

    class Adapter:
        def _check_auth(self, request):
            return None

    async def run():
        app = web.Application()
        api.install(app, Adapter())
        async with TestClient(TestServer(app)) as client:
            shown = await (await client.get("/v1/halo-teams/quota-policy")).json()
            assert shown["policy"]["exhausted"] == "pause"
            saved = await client.put("/v1/halo-teams/quota-policy", json={"policy": {"switch_model": True}, "revision": shown["revision"]})
            assert saved.status == 200 and (await saved.json())["policy"]["switch_model"] is True
            stale = await client.put("/v1/halo-teams/quota-policy", json={"policy": {"switch_model": False}, "revision": shown["revision"]})
            assert stale.status == 409
            bad = await client.put("/v1/halo-teams/quota-policy", json={"policy": {"exhausted": 3}})
            assert bad.status == 400 and "额度耗尽" in (await bad.json())["error"]["message"]
            rows = (await (await client.get("/v1/halo-teams/quota/runners")).json())["runners"]
            assert {"codex", "officlaude", "hermes"} <= {r["name"] for r in rows}
            assert looked == [False] and all(r["available"] for r in rows)  # just started: looked first
            await client.get("/v1/halo-teams/quota/runners")
            assert looked == [False]
            await client.get("/v1/halo-teams/quota/runners?refresh=1")
            assert looked == [False, True]

    asyncio.run(run())
