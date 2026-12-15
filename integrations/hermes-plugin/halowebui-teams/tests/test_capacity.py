import asyncio
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from halowebui_teams import api, capacity, plan, projects, runners
from test_reclaude import _runner_team, setup  # noqa: F401

real_sample = capacity.sample


@pytest.mark.parametrize("memory, room, pressure, expected", [
    (3400, 2500, 0, (2, 2)), (3072, 2500, 0, (2, 1)), (2048, 2500, 0, (2, 1)),
    (2047, 2500, 0, (0, 1)), (1400, 2500, 0, (0, 1)), (970, 2500, 0, (0, 0)),
    (4000, 1200, 0, (1, 1)), (4000, 700, 0, (0, 1)), (4000, 2500, 4, (1, 1)),
    (4000, 2500, 15, (0, 1)),
])
def test_resource_bands(monkeypatch, memory, room, pressure, expected):
    monkeypatch.setattr(capacity, "available_mib", lambda: memory)
    monkeypatch.setattr(capacity, "_group", lambda: capacity.CGROUP)
    monkeypatch.setattr(capacity, "_headroom", lambda group: room)
    monkeypatch.setattr(capacity, "_pressure", lambda path: pressure)
    monkeypatch.setattr(capacity.os, "getloadavg", lambda: (0, 0, 0))
    result = real_sample()
    assert (result.heavy, result.light) == expected


def test_missing_memory_stops_dispatch(monkeypatch):
    def missing():
        raise OSError()

    monkeypatch.setattr(capacity, "available_mib", missing)
    assert real_sample().heavy == 0


def test_recovery_does_not_flap_or_drop_work(setup, monkeypatch):
    budget = capacity.Budget(0, 0, "critical")
    monkeypatch.setattr(capacity, "sample", lambda: budget)
    now = 100
    monkeypatch.setattr(capacity, "time", type("Clock", (), {"monotonic": lambda: now}))
    for now, amount in [(100, 0), (108, 2), (116, 0), (124, 2), (132, 2)]:
        budget = capacity.Budget(amount, amount, "test")
        setup.tick()
        assert setup.task("T1").status == "ready" and not setup.fake.calls
    now = 140
    setup.tick()
    assert setup.task("T1").status == "running" and len(setup.fake.calls) == 1
    budget = capacity.Budget(0, 0, "critical")
    setup.fake.write(setup.run_meta("T1")["runner_run_id"], status="success")
    setup.tick()
    assert setup.task("T1").status == "done" and len(setup.fake.calls) == 1


def test_last_slot_claimed_once_across_projects(pkg, setup, monkeypatch):
    monkeypatch.setattr(capacity, "live_scopes", lambda: {"unrelated.scope"})
    _, _, tick, _, task = _runner_team(pkg, setup, [("other", "codex")])
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda run: run(), [tick, setup.tick]))
    assert sorted([task("T1").status, setup.task("T1").status]) == ["ready", "running"]
    assert len(setup.fake.calls) == 1
    assert capacity.fair_order(setup.mine)[-1] == capacity.last_launched
    monkeypatch.setattr(capacity, "live_scopes", set)
    tick()
    setup.tick()
    assert task("T1").status == setup.task("T1").status == "running"
    assert len(setup.fake.calls) == 2


def test_deferred_stop_cannot_be_resurrected(pkg, setup, monkeypatch):
    monkeypatch.setattr(capacity, "live_scopes", lambda: {"one", "two"})
    setup.tick()
    pkg.teams.control(setup.team_id, "stop", owner="u1")
    monkeypatch.setattr(capacity, "live_scopes", set)
    setup.tick()
    assert not setup.fake.calls


def test_meta_overlaps_catalog_and_registry_and_reads_config_once(monkeypatch):
    barrier = threading.Barrier(2, timeout=3)
    reads = []

    def part():
        barrier.wait()
        return []

    monkeypatch.setattr(plan, "_config", lambda: reads.append(1) or {})
    monkeypatch.setattr(projects, "picker", part)
    monkeypatch.setattr(runners, "public_registry", part)
    monkeypatch.setattr(api, "_json_response", lambda data: data)
    data = asyncio.run(api._meta(None))
    assert set(data) == {"lead_model", "hermes_models", "registry", "assistants", "projects"}
    assert len(reads) == 1


def test_release_uses_last_slot_and_returns_it_after_failure(pkg, setup):
    setup.tick()
    with pytest.raises(RuntimeError):
        with capacity.release_slot("codex", "20261215-120000-12345678", 0):
            with pytest.raises(projects.ProjectError):
                with capacity.release_slot("officlaude", "20261215-120000-87654321", 0):
                    pytest.fail("over budget")
            raise RuntimeError("failed audit")
    with capacity.release_slot("officlaude", "20261215-120000-87654321", 0):
        assert capacity.usage()[0]["officlaude"] == 1


def test_one_scope_and_its_claim_consume_one_slot(pkg, setup, monkeypatch):
    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(run, scope_unit="mine.scope")
    monkeypatch.setattr(capacity, "live_scopes", lambda: {"mine.scope", "external.scope"})
    counts, extra = capacity.usage()
    assert counts == {"reclaude": 1} and extra == 1


def test_restart_waits_for_outside_occupancy_without_losing_answer(pkg, setup, monkeypatch):
    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(run, status="question")
    setup.fake.result(run, "QUESTION: 选哪种？")
    setup.tick()
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二种", author_name="Ace", owner="u1")
    monkeypatch.setattr(capacity, "live_scopes", lambda: {"one", "two"})
    setup.tick()
    assert len(setup.fake.calls) == 1
    monkeypatch.setattr(capacity, "live_scopes", set)
    setup.tick()
    setup.tick()
    assert len(setup.fake.calls) == 2 and setup.fake.calls[-1][1] == "answer"
