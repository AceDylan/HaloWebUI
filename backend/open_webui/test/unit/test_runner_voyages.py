"""The star fleet's voyage log on the server (utils/runner_voyages.py)."""

import asyncio
import json
from types import SimpleNamespace

import pytest

from open_webui.utils import hermes_jobs, runner_voyages
from open_webui.utils.hermes_sessions import HermesSessionsError

NOW = 1_798_720_000


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(runner_voyages, "DATA_DIR", tmp_path)
    monkeypatch.setattr(runner_voyages.time, "time", lambda: NOW)
    monkeypatch.setattr(runner_voyages, "_usual", None)
    return tmp_path


def run(run_id, parent="", at=NOW, status="success", agent="officlaude", **more):
    return {"run_id": run_id, "parent_run": parent, "started_at": at, "status": status, "agent": agent, **more}


def ids():
    return [v["id"] for v in runner_voyages.listing()]


def test_a_chain_is_one_voyage_and_belongs_to_its_first_success():
    runner_voyages.record([
        run("c", "b", NOW + 2, agent="codex"),
        run("a", at=NOW, status="error", title="修舰桥", project="HaloWebUI"),
        run("b", "a", NOW + 1, agent="offiagy", title="继续", duration_s=9.5, tool_calls=3),
        run("failed", at=NOW, status="error"),
        run("bad", at=float("nan")),
    ], full=True)
    assert runner_voyages.listing() == [{
        # the report of run "b" is where its crate stands
        "id": "a", "run": "b", "agent": "offiagy", "at": NOW + 1, "duration_s": 9.5, "tool_calls": 3,
        "project": "HaloWebUI", "title": "修舰桥", "later": ["b", "c"]}]


def test_voyages_outlive_the_runs_and_a_chain_that_lost_its_middle_is_not_counted_again():
    a, b, c = run("a", at=NOW), run("b", "a", NOW + 1), run("c", "b", NOW + 2)
    runner_voyages.record([a, b, c, run("old", at=NOW - 9)], full=True)
    runner_voyages.record([c], full=True)  # Hermes deleted the rest
    runner_voyages.record([c, run("d", "c", NOW + 3)], full=False)
    assert ids() == ["a", "old"]


def test_a_short_list_leaves_a_run_with_an_unknown_predecessor_for_a_full_one():
    late = run("b", "a", NOW)
    runner_voyages.record([late, run("alone")], full=False)
    assert ids() == ["alone"]
    runner_voyages.record([run("a", at=NOW - 5), late, run("alone")], full=True)
    assert sorted(ids()) == ["a", "alone"]


def test_only_the_latest_voyages_keep_their_details(monkeypatch, data_dir):
    monkeypatch.setattr(runner_voyages, "DETAILED", 1)
    runner_voyages.record([run("a", at=NOW, title="旧"), run("b", at=NOW + 1, title="新")], full=True)
    assert [v.get("title") for v in runner_voyages.listing()] == ["新", None]
    assert "旧" not in (data_dir / runner_voyages.FILE).read_text(encoding="utf-8")


def test_an_unreadable_log_is_kept_aside_and_nothing_new_writes_nothing(data_dir):
    path = data_dir / runner_voyages.FILE
    path.write_text("{", encoding="utf-8")
    runner_voyages.record([run("a")], full=True)
    assert ids() == ["a"]
    assert (data_dir / f"{runner_voyages.FILE}.bad-{NOW}").read_text(encoding="utf-8") == "{"
    path.write_text(json.dumps(json.loads(path.read_text(encoding="utf-8")), indent=1), encoding="utf-8")
    before = path.read_text(encoding="utf-8")
    runner_voyages.record([run("a")], full=True)
    assert path.read_text(encoding="utf-8") == before


def test_remember_never_fails_the_page_that_asked(monkeypatch):
    def broken(*_args):
        raise OSError("disk full")

    monkeypatch.setattr(runner_voyages, "_save", broken)
    asyncio.run(runner_voyages.remember([run("a")], full=True))


def test_the_page_gets_the_log_with_or_without_hermes(monkeypatch):
    async def stats(request, user, days):
        rows = [run("a"), run("b", status="running", agent="codex")]
        await runner_voyages.remember(rows, full=days == hermes_jobs.RUNNER_STATS_MAX_DAYS, days=days)
        return {"days": days, "runs": rows}

    monkeypatch.setattr(hermes_jobs, "runner_stats", stats)
    out = asyncio.run(hermes_jobs.voyages(None, None))
    assert [v["id"] for v in out["voyages"]] == ["a"] and out["running"] == ["codex"] and out["live"]

    async def down(request, user, days):
        raise HermesSessionsError(502, "连不上 Hermes")

    monkeypatch.setattr(hermes_jobs, "runner_stats", down)
    out = asyncio.run(hermes_jobs.voyages(None, None))
    assert [v["id"] for v in out["voyages"]] == ["a"] and out["running"] == [] and out["live"] is False


def test_voyages_uses_short_window_after_seed_and_falls_back_for_unknown_parent(monkeypatch):
    now = [NOW]
    monkeypatch.setattr(runner_voyages.time, "time", lambda: now[0])
    asked: list[int] = []

    async def stats(request, user, days):
        asked.append(days)
        rows = (
            [run("old", at=NOW - 10 * 86400, status="error"), run("child", "old", at=now[0])]
            if days == hermes_jobs.RUNNER_STATS_MAX_DAYS and now[0] > NOW
            else [run("child", "old", at=now[0])]
            if now[0] > NOW
            else [run("seed", at=NOW)]
        )
        await runner_voyages.remember(rows, full=days == hermes_jobs.RUNNER_STATS_MAX_DAYS, days=days)
        return {"days": days, "runs": rows}

    monkeypatch.setattr(hermes_jobs, "runner_stats", stats)

    # First open seeds with full 90 days; immediate follow-up asks only 3 days.
    asyncio.run(hermes_jobs.voyages(None, None))
    assert asked == [90]
    asked.clear()
    asyncio.run(hermes_jobs.voyages(None, None))
    assert asked == [3]

    # After 5 days idle, window expands to cover the gap (5 + 2 = 7 days), and an unknown
    # continuation predecessor triggers one full fallback that settles the chain permanently.
    now[0] = NOW + 5 * 86400
    asked.clear()
    out = asyncio.run(hermes_jobs.voyages(None, None))
    assert asked == [7, 90]
    assert sorted(v["id"] for v in out["voyages"]) == ["old", "seed"]

    # Subsequent open is back to 3 days because child -> old is now in roots.
    asked.clear()
    asyncio.run(hermes_jobs.voyages(None, None))
    assert asked == [3]


def test_concurrent_voyage_requests_share_one_hermes_sync(monkeypatch):
    calls = 0
    started = asyncio.Event()
    release = asyncio.Event()

    async def stats(request, user, days):
        nonlocal calls
        calls += 1
        started.set()
        await release.wait()
        rows = [run("a")]
        await runner_voyages.remember(rows, full=days == hermes_jobs.RUNNER_STATS_MAX_DAYS, days=days)
        return {"days": days, "runs": rows}

    monkeypatch.setattr(hermes_jobs, "runner_stats", stats)

    async def go():
        first = asyncio.create_task(hermes_jobs.voyages(None, None))
        await started.wait()
        rest = [asyncio.create_task(hermes_jobs.voyages(None, None)) for _ in range(3)]
        release.set()
        return await asyncio.gather(first, *rest)

    results = asyncio.run(go())
    assert calls == 1
    assert all([v["id"] for v in r["voyages"]] == ["a"] and r["live"] for r in results)


def test_how_long_a_voyage_took_stays_and_comes_back_for_those_that_lost_it(monkeypatch, data_dir):
    monkeypatch.setattr(runner_voyages, "DETAILED", 1)
    rows = [run("a", at=NOW - 50, title="旧", duration_s=700, tool_calls=12), run("b", at=NOW, title="新", duration_s=5)]
    path = data_dir / runner_voyages.FILE
    # as the log was before its numbers were kept for good
    path.write_text(json.dumps({
        "voyages": {"a": {"agent": "officlaude", "at": NOW - 50}, "gone": {"agent": "codex", "at": NOW - 99}},
        "roots": {}, "synced_at": NOW,
    }), encoding="utf-8")
    assert runner_voyages.sync_days(90) == 90
    runner_voyages.record(rows, full=True, days=90)
    found = {v["id"]: v for v in runner_voyages.listing()}
    assert found["a"] == {"id": "a", "agent": "officlaude", "at": NOW - 50, "duration_s": 700, "tool_calls": 12}
    assert "duration_s" not in found["gone"]
    # asked for once
    assert runner_voyages.sync_days(90) == runner_voyages.MIN_SYNC_DAYS
    before = path.read_text(encoding="utf-8")
    runner_voyages.record(rows, full=True, days=90)
    assert path.read_text(encoding="utf-8") == before


def test_how_long_a_task_usually_takes_comes_from_the_latest_finished_ones(monkeypatch):
    day = 86400
    rows = [run(f"c{i}", at=NOW - i, agent="codex", duration_s=seconds) for i, seconds in enumerate([300, 480, 600, 900, 1200, 6000])]
    rows += [run(f"r{i}", at=NOW - i, agent="reclaude", duration_s=60) for i in range(4)]  # too few to say
    rows += [run(f"o{i}", at=NOW - 91 * day - i, agent="offiagy", duration_s=60) for i in range(9)]  # too long ago
    rows += [run(f"n{i}", at=NOW - i, agent="agy") for i in range(9)]  # nothing known of them
    assert runner_voyages.usual() == {}  # no log yet
    runner_voyages.record(rows, full=True)
    assert runner_voyages.usual() == {"codex": {"low": 510, "high": 1125, "long": 3600}}
    # the page asks every few seconds: the log is read again only when it changed
    monkeypatch.setattr(runner_voyages, "_load", lambda: pytest.fail("read again"))
    assert runner_voyages.usual()["codex"]["low"] == 510


def test_running_tasks_say_it_and_ask_for_a_fresh_log_once_a_day(monkeypatch):
    runner_voyages.record([run(f"c{i}", at=NOW - i, agent="codex", duration_s=600) for i in range(6)], full=True)
    asked = []

    async def voyages(request, user):
        asked.append(user.id)
        raise HermesSessionsError(502, "连不上 Hermes")

    monkeypatch.setattr(hermes_jobs, "voyages", voyages)
    monkeypatch.setattr(hermes_jobs, "_asked_usual_at", 0.0)
    admin, member = SimpleNamespace(id="u1", role="admin"), SimpleNamespace(id="u2", role="user")
    running = [{"run_id": "x", "agent": "codex"}, {"run_id": "y", "agent": "someone"}]

    def rows(user, runs=running):
        async def go():
            found = await hermes_jobs.with_usual(None, user, runs)
            await asyncio.sleep(0)
            return found

        return asyncio.run(go())

    assert rows(admin) == [{**running[0], "usual": {"low": 600, "high": 600, "long": 600}}, running[1]]
    assert asked == []  # the log is from today
    monkeypatch.setattr(runner_voyages, "stale", lambda: True)
    monkeypatch.setattr(hermes_jobs, "_asked_usual_at", 0.0)
    assert rows(admin, []) == [] and asked == []
    assert rows(member)[0]["usual"] and asked == []  # only who may ask Hermes for it
    assert rows(admin)[0]["usual"] and rows(admin)[0]["usual"] and asked == ["u1"]  # once, and never in the way
    monkeypatch.setattr(runner_voyages, "usual", lambda: 1 / 0)
    assert rows(member) == running


def test_a_log_is_stale_after_a_day(monkeypatch):
    assert runner_voyages.stale()
    runner_voyages.record([run("a")], full=True)
    assert not runner_voyages.stale()
    monkeypatch.setattr(runner_voyages.time, "time", lambda: NOW + 2 * 86400)
    assert runner_voyages.stale()
