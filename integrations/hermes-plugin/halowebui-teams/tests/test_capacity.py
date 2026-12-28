import asyncio
import time
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from halowebui_teams import api, capacity, plan, projects, runners
from test_reclaude import _runner_team, setup  # noqa: F401

real_sample = capacity.sample
real_boards = capacity.boards


@pytest.mark.parametrize("memory, room, pressure, expected", [
    (3400, 2500, 0, (3, 2)), (3072, 2500, 0, (3, 1)), (2816, 2500, 0, (3, 1)), (2815, 2500, 0, (2, 1)),
    (6000, 2500, 0, (3, 2)), (4000, 1700, 0, (2, 2)), (2048, 2500, 0, (2, 1)),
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


@pytest.mark.parametrize("configured, shown", [(None, 3), (2, 2), (6, 3)])
def test_the_pages_say_what_the_host_really_runs_at_once(monkeypatch, configured, shown):
    from halowebui_teams import reclaude

    monkeypatch.setattr(reclaude, "_host_cap", lambda: configured)
    assert capacity.members_at_once() == shown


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
    assert set(data) == {"lead_model", "hermes_models", "registry", "assistants", "projects", "parallel_cap"}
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


# --- 2026-12-16 review M1: a release queues ahead of new work, apart from its run time ----------

def _queued(name):
    return [p.name for p in capacity._home().glob(f"halo-admission.*.{name}")]


def _until(check, seconds=5):
    deadline = time.monotonic() + seconds
    while not check():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)


def test_queued_release_goes_before_ready_work_on_another_board(pkg, setup, monkeypatch):
    monkeypatch.setattr(capacity, "WAIT_POLL", 0.05)
    busy = {"one", "two"}  # two heavy runners outside the teams fill the host
    monkeypatch.setattr(capacity, "live_scopes", lambda: set(busy))
    notes, got, done = [], threading.Event(), threading.Event()

    def review():
        with capacity.release_slot("codex", "20261216-010000-aaaaaaaa", 30, on_wait=notes.append):
            got.set()
            done.wait(10)

    thread = threading.Thread(target=review, daemon=True)
    thread.start()
    try:
        _queued_release_first(setup, busy, notes, got)
    finally:
        done.set()
        thread.join(5)
    setup.tick()
    assert setup.task("T1").status == "running" and not _queued("lease")


def _queued_release_first(setup, busy, notes, got):
    _until(lambda: notes)
    assert notes == [True] and capacity.waiting()  # the step says 「排队等待资源」 while it waits
    setup.tick()
    assert setup.task("T1").status == "ready"
    with capacity.gate():
        busy.discard("one")  # a slot frees; the board tick comes before the release's next poll
    setup.tick()
    assert setup.task("T1").status == "ready" and not setup.fake.calls
    assert got.wait(5) and notes == [True, False] and not capacity.waiting()
    setup.tick()  # the release holds the freed slot, the outside runner the other one
    assert setup.task("T1").status == "ready"


def test_releases_queue_in_order_and_ignore_the_per_kind_cap(pkg, setup, monkeypatch):
    monkeypatch.setattr(capacity, "WAIT_POLL", 0.02)
    busy = {"one", "two"}
    monkeypatch.setattr(capacity, "live_scopes", lambda: set(busy))
    order, hold = [], threading.Event()

    def review(run_id):
        with capacity.release_slot("codex", run_id, 30):
            order.append(run_id)
            hold.wait(10)

    first = threading.Thread(target=review, args=("20261216-010000-00000001",), daemon=True)
    second = threading.Thread(target=review, args=("20261216-010000-00000002",), daemon=True)
    try:
        first.start()
        _until(lambda: len(capacity.waiting()) == 1)
        time.sleep(0.01)  # distinct queue stamps
        second.start()
        _until(lambda: len(capacity.waiting()) == 2)
        with capacity.gate():
            busy.discard("one")  # one slot: the older release takes it, the newer keeps waiting
        _until(lambda: order)
        time.sleep(0.1)
        assert order == ["20261216-010000-00000001"] and len(capacity.waiting()) == 1
        with capacity.gate():
            busy.clear()  # both codex reviews run although codex's own per-kind cap is 1
        _until(lambda: len(order) == 2)
    finally:
        hold.set()
        first.join(5)
        second.join(5)
    assert order == ["20261216-010000-00000001", "20261216-010000-00000002"]


def test_queue_timeout_is_recognised_and_leaves_nothing_behind(pkg, setup, monkeypatch):
    from halowebui_teams import release_repair

    monkeypatch.setattr(capacity, "WAIT_POLL", 0.01)
    monkeypatch.setattr(capacity, "live_scopes", lambda: {"one", "two"})
    with pytest.raises(projects.ProjectError) as err:
        with capacity.release_slot("codex", "20261216-010000-bbbbbbbb", 0.05):
            pytest.fail("over budget")
    assert err.value.message.startswith(capacity.WAIT_TIMEOUT)
    # requeued (counted apart), never a person's job nor a spent retry / repair
    assert release_repair._decide("review", err.value.message, True) == "requeue"
    assert not _queued("wait") and not _queued("lease")


def test_cancelled_or_crashed_waiters_release_the_queue(pkg, setup, monkeypatch):
    monkeypatch.setattr(capacity, "WAIT_POLL", 0.01)
    monkeypatch.setattr(capacity, "live_scopes", lambda: {"one", "two"})

    def cancel(_waiting):
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        with capacity.release_slot("codex", "20261216-010000-cccccccc", 30, on_wait=cancel):
            pytest.fail("over budget")
    assert not _queued("wait")
    stale = capacity._home() / "halo-admission.codex.20261216-010000-dddddddd.wait"
    stale.write_text("")  # its process died: nobody holds the flock
    with capacity.gate():
        assert capacity.waiting() == []
    assert not stale.exists()


# --- review M2: one bad board or row never zeroes the host's budget ------------------------------

def _board_file(pkg, slug):
    path = pkg.common.kb().kanban_db_path(board=slug)
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def test_empty_and_tableless_boards_do_not_stop_healthy_ones(pkg, setup):
    import sqlite3

    _board_file(pkg, "halo-empty-board").write_bytes(b"")
    with sqlite3.connect(_board_file(pkg, "halo-no-tasks")) as conn:
        conn.execute("CREATE TABLE other (x)")
    setup.mine += ["halo-empty-board", "halo-no-tasks"]
    assert capacity.usage() == ({}, 0)
    setup.tick()
    assert setup.task("T1").status == "running"


def test_malformed_run_metadata_still_counts_the_task(pkg, setup):
    setup.tick()
    for bad in ("not json", "[1, 2]", '"text"'):
        with pkg.common.board_conn(setup.slug) as conn:
            run_row = conn.execute("SELECT current_run_id FROM tasks WHERE id=?", (setup.tasks["T1"],)).fetchone()[0]
            conn.execute("UPDATE task_runs SET metadata=? WHERE id=?", (bad, run_row))
        counts, other = capacity.usage()
        assert counts == {"reclaude": 1} and other == 0


def test_a_locked_board_holds_one_slot_for_the_round_then_recovers(pkg, setup):
    import sqlite3

    path = _board_file(pkg, "halo-locked")
    with sqlite3.connect(path) as conn:
        conn.execute("CREATE TABLE tasks (id, assignee, status, current_run_id)")
        conn.execute("CREATE TABLE task_runs (id, metadata)")
    setup.mine.append("halo-locked")
    writer = sqlite3.connect(path, isolation_level=None)
    writer.execute("BEGIN EXCLUSIVE")
    try:
        assert capacity.usage() == ({}, capacity.UNKNOWN_BOARD)
        with capacity.gate():
            assert capacity.room()[0] == 2 - capacity.UNKNOWN_BOARD
        setup.tick()  # the healthy board still gets the remaining slot
        assert setup.task("T1").status == "running"
    finally:
        writer.execute("ROLLBACK")
        writer.close()
    assert capacity.usage() == ({"reclaude": 1}, 0)


# --- review S1 / S3 ------------------------------------------------------------------------------

def test_nudge_hands_kanban_exactly_the_free_slots(pkg, setup, monkeypatch):
    """Codex audits P0-2 / P0-A: Kanban spends max_spawn minus this board's running count taken
    after its reclaim step; only max_spawn = the reservation keeps new workers within it."""
    from hermes_cli import kanban_db_dispatch as kbd

    seen, held = [], []
    monkeypatch.delenv("HERMES_HALO_TEAMS_NO_NUDGE", raising=False)
    monkeypatch.setattr(kbd, "count_running_tasks", lambda conn: 1)

    def dispatch(conn, **kw):
        seen.append((kw["max_spawn"], kw.get("max_in_progress")))
        held.append(sorted(p.name for p in capacity._home().glob("halo-admission.reserved.*.lease")))
        return type("R", (), {"spawned": []})()

    monkeypatch.setattr(kbd, "dispatch_once", dispatch)
    for free, expected in ((2, 2), (1, 1), (0, 0), (-1, 0)):
        monkeypatch.setattr(capacity, "room", lambda free=free: (free, {}))
        pkg.teams.nudge_dispatch(setup.slug)
        # P0-A: max_spawn is the reservation itself, whatever Kanban counts after its reclaim step
        assert seen[-1][0] == expected and len(held[-1]) == max(0, free)
    assert not list(capacity._home().glob("halo-admission.reserved.*"))  # given back after the tick
    pkg.common.update_team(setup.slug, lambda rec: rec.update(state="paused"))
    pkg.teams.nudge_dispatch(setup.slug)
    assert len(seen) == 4


def test_reserved_slots_count_for_every_other_admission_path(pkg, setup, monkeypatch):
    with capacity.reserve("halo-x-1") as taken:
        assert taken == 2
        with capacity.gate():
            assert capacity.room()[0] == 0
        setup.tick()
        assert setup.task("T1").status == "ready"
    setup.tick()
    assert setup.task("T1").status == "running"


def test_heavy_work_is_sized_by_the_runner_slice_not_the_gateway(monkeypatch):
    group = capacity.CGROUP / "app.slice" / "hermes-gateway.service"
    rooms = {group: 300, group.parent: 1 << 20}
    monkeypatch.setattr(capacity, "available_mib", lambda: 3400)
    monkeypatch.setattr(capacity, "_group", lambda: group)
    monkeypatch.setattr(capacity, "_headroom", lambda g: rooms[g])
    monkeypatch.setattr(capacity, "_pressure", lambda path: 0)
    monkeypatch.setattr(capacity.os, "getloadavg", lambda: (0, 0, 0))
    assert (real_sample().heavy, real_sample().light) == (3, 2)
    rooms[group] = 100  # the gateway itself is tight: only its own light work stops
    assert (real_sample().heavy, real_sample().light) == (3, 0)
    rooms[group], rooms[group.parent] = 2000, 700  # the runners' slice is tight
    assert real_sample().heavy == 0


def test_unreadable_boards_together_hold_one_slot(pkg, setup, monkeypatch):
    setup.mine += ["halo-broken-1", "halo-broken-2"]
    real = capacity._board_rows
    monkeypatch.setattr(capacity, "_board_rows", lambda slug: None if "broken" in slug else real(slug))
    assert capacity.usage() == ({}, capacity.UNKNOWN_BOARD)
    setup.tick()
    assert setup.task("T1").status == "running"


def test_a_bad_wait_setting_falls_back(monkeypatch):
    monkeypatch.setenv("HALO_RELEASE_WAIT_SECONDS", "3h")
    assert capacity._env_seconds("HALO_RELEASE_WAIT_SECONDS", 10800) == 10800
    monkeypatch.setenv("HALO_RELEASE_WAIT_SECONDS", "600")
    assert capacity._env_seconds("HALO_RELEASE_WAIT_SECONDS", 10800) == 600


def test_a_team_reopened_while_its_release_queued_is_not_merged(pkg, setup, monkeypatch):
    from halowebui_teams import deploy

    def review_step():
        return pkg.common.read_team(setup.slug)["project"]["deploy"]["steps"][0]["detail"]

    pkg.common.update_team(setup.slug, lambda rec: rec.update(project={"deploy": {"status": "running", "round": 0,
        "by": "user", "steps": [{"key": "review", "status": "running", "detail": "第 1/2 轮 Codex 审查中"}]}}))
    deploy._releasing.slug, deploy._releasing.detail = setup.slug, ""
    try:
        deploy._queue_note(True)
        assert review_step().startswith("排队等待资源")
        deploy._queue_note(False)
        assert review_step() == "第 1/2 轮 Codex 审查中"
        deploy._go_on(setup.slug)
        pkg.common.update_team(setup.slug, lambda rec: rec.update(round=1))
        with pytest.raises(projects.ProjectError) as err:
            deploy._go_on(setup.slug)
        assert not err.value.message.startswith(capacity.WAIT_TIMEOUT)  # a person's call, not a requeue
    finally:
        deploy._releasing.slug = ""


def test_recovery_holds_each_level_for_the_whole_window(monkeypatch):
    """Codex audit P1-4: 0 → 1 at 1 s → 2 at 16 s must not open the second slot at 16 s."""
    raw = [capacity.Budget(0, 0, "low")]
    now = [0]
    monkeypatch.setattr(capacity, "sample", lambda: raw[0])
    monkeypatch.setattr(capacity, "time", type("Clock", (), {"monotonic": staticmethod(lambda: now[0])}))
    ctl = capacity.Controller()
    seen = []
    for at, heavy in ((0, 0), (1, 1), (15, 1), (16, 2), (30, 2), (31, 2)):
        now[0], raw[0] = at, capacity.Budget(heavy, heavy, "x")
        seen.append(ctl.read().heavy)
    assert seen == [0, 0, 0, 1, 1, 2]


def test_odd_scope_or_deep_metadata_still_counts(pkg, setup):
    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(run, scope_unit=["not", "a", "string"])
    assert capacity.usage() == ({"reclaude": 1}, 0)
    with pkg.common.board_conn(setup.slug) as conn:
        run_row = conn.execute("SELECT current_run_id FROM tasks WHERE id=?", (setup.tasks["T1"],)).fetchone()[0]
        conn.execute("UPDATE task_runs SET metadata=? WHERE id=?", ("[" * 100000 + "]" * 100000, run_row))
    assert capacity.usage() == ({"reclaude": 1}, 0)



# --- Codex audit 20261216-010027-9365e986 -----------------------------------------------------------

def test_idle_claims_do_not_block_each_others_continuation(monkeypatch):
    """P1-1: two claims between runs at a one-slot budget: one continues, the other after it."""
    from collections import Counter

    monkeypatch.setattr(capacity, "sample", lambda: capacity.Budget(1, 1, "test"))
    inv = [(Counter(reclaude=2), 0, 2)]
    monkeypatch.setattr(capacity, "inventory", lambda: inv[0])
    with capacity.gate():
        assert capacity.restart_room("a:T1", "reclaude", 9) is True
        assert capacity.restart_room("b:T1", "reclaude", 9) is False
    inv[0] = (Counter(reclaude=2), 0, 1)  # a's continuation now runs
    with capacity.gate():
        assert capacity.restart_room("b:T1", "reclaude", 9) is False
    capacity._restarts.clear()  # a finished long ago, its claim closed
    inv[0] = (Counter(reclaude=1), 0, 1)
    with capacity.gate():
        assert capacity.restart_room("b:T1", "reclaude", 9) is True


def test_a_continued_runs_scope_is_its_claims_own(pkg, setup, monkeypatch):
    import json

    setup.tick()
    first = setup.run_meta("T1")["runner_run_id"]
    answer = first[:-8] + "aaaaaaaa"
    setup.fake.write(first, status="question")
    setup.fake.write(answer, status="running", scope_unit="answer.scope")
    with pkg.common.board_conn(setup.slug) as conn:
        row = conn.execute("SELECT current_run_id FROM tasks WHERE id=?", (setup.tasks["T1"],)).fetchone()[0]
        meta = json.loads(conn.execute("SELECT metadata FROM task_runs WHERE id=?", (row,)).fetchone()[0])
        meta["runner_runs"] = [{"run_id": first, "kind": "launch"}, {"run_id": answer, "kind": "answer"}]
        conn.execute("UPDATE task_runs SET metadata=? WHERE id=?", (json.dumps(meta), row))
    monkeypatch.setattr(capacity, "live_scopes", lambda: {"answer.scope"})
    assert capacity.inventory() == ({"reclaude": 1}, 0, 0)  # counted once, and it is running


def test_boards_fall_back_to_directories_when_hermes_cannot_list(tmp_path, monkeypatch):
    """P1-2: one bad board.json makes list_boards raise; the host keeps its budget."""
    (tmp_path / "halo-a").mkdir()
    (tmp_path / "halo-b").mkdir()

    class Broken:
        def list_boards(self, **kw):
            raise UnicodeDecodeError("utf-8", b"\xff", 0, 1, "bad board.json")

        def boards_root(self):
            return tmp_path

    (tmp_path / "halo-a" / "board.json").write_text("{}")
    (tmp_path / "halo-b" / "kanban.db").write_bytes(b"")
    for odd in ("_archived", "halo-x.bak", "halo-empty-dir"):
        (tmp_path / odd).mkdir()
    (tmp_path / "_archived" / "board.json").write_text("{}")
    (tmp_path / "halo-x.bak" / "board.json").write_text("{}")
    monkeypatch.setattr(capacity, "kb", lambda: Broken())
    assert real_boards() == ["default", "halo-a", "halo-b"]  # Hermes' slug rule, real boards only


def test_a_name_hermes_rejects_is_not_a_board(monkeypatch):
    class Strict:
        def kanban_db_path(self, board=None):
            raise ValueError("invalid board slug")

    monkeypatch.setattr(capacity, "kb", lambda: Strict())
    assert capacity._board_rows("_archived") == []


def test_unreadable_board_floor_counts_hermes_own_workers(pkg, setup, monkeypatch):
    """P0-3: Hermes' workers on an unreadable board cannot be attributed: all of them are the floor."""
    setup.mine.append("halo-broken")
    real = capacity._board_rows
    monkeypatch.setattr(capacity, "_board_rows", lambda slug: None if slug == "halo-broken" else real(slug))
    monkeypatch.setattr(capacity, "native_workers", lambda: ["t_elsewhere", None])
    assert capacity.usage() == ({}, 2)
    setup.tick()
    assert setup.task("T1").status == "ready"


def test_studio_runner_queues_for_a_slot_and_can_be_cancelled(pkg, monkeypatch, tmp_path):
    """P0-3: the video studio's runner is a heavy agent like any other."""
    from halowebui_teams import studio_ask

    monkeypatch.setattr(studio_ask, "SCRATCH_ROOT", tmp_path)

    monkeypatch.setattr(capacity, "WAIT_POLL", 0.02)
    monkeypatch.setattr(capacity, "live_scopes", lambda: {"one", "two"})
    monkeypatch.setattr(capacity, "boards", lambda: [])
    started = []
    monkeypatch.setattr(studio_ask.subprocess, "Popen", lambda *a, **kw: started.append(a))
    job = {"id": "job-cancel", "name": "reclaude", "status": "running", "studio": "video"}
    out = []
    thread = threading.Thread(target=lambda: out.append(studio_ask._run_runner(job, [], 60)), daemon=True)
    thread.start()
    _until(lambda: capacity.waiting())
    job["status"] = "cancelled"
    thread.join(5)
    assert out == [("", {})] and not started and not capacity.waiting()


def test_archive_waits_for_light_room_unless_a_person_asked(monkeypatch):
    """P1-5: below the light budget the automatic archive stays pending (the bridge retries)."""
    from halowebui_teams import vault_archive

    monkeypatch.setattr(vault_archive, "_should_start", lambda team, force=False: True)
    monkeypatch.setattr(vault_archive, "read_team", lambda slug: {})
    monkeypatch.setattr(capacity, "sample", lambda: capacity.Budget(0, 0, "critical"))
    assert vault_archive._launch("halo-light", 1) is None



def test_claims_waiting_for_a_person_do_not_starve_a_release(pkg, setup, monkeypatch):
    """Review 20261216-051250-ebcf7300 M1: two claims idle on a question; the release gets a slot, and
    an answer after that waits for it instead of overshooting."""
    from collections import Counter

    monkeypatch.setattr(capacity, "WAIT_POLL", 0.02)
    inv = [(Counter(reclaude=2), 0, 2)]
    monkeypatch.setattr(capacity, "inventory", lambda: inv[0])
    with capacity.release_slot("codex", "20261216-060000-eeeeeeee", 1):
        inv[0] = (Counter(reclaude=2, codex=1), 0, 2)  # the release's lease is counted now
        with capacity.gate():
            assert capacity.restart_room("a:T1", "reclaude", 9) is True   # one process + this continuation = 2
            assert capacity.restart_room("b:T1", "reclaude", 9) is False  # a third would overshoot
        with capacity.gate():
            assert capacity.room()[0] <= 0  # new board work still counts every claim


def test_a_runner_that_restarts_itself_is_not_idle(pkg, setup):
    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    import os

    setup.fake.write(run, status="question", auto_resume="scheduled", auto_resume_pid=os.getpid())
    assert capacity.inventory()[2] == 0
    setup.fake.write(run, status="question", auto_resume="", auto_resume_pid=None)
    assert capacity.inventory()[2] == 1



# --- Codex audit 20261216-053537-6e57b20f -----------------------------------------------------------

def test_a_wrong_runner_runs_field_is_counted_not_fatal(pkg, setup):
    """P1-A: {"runner_runs": 1} is valid JSON of the wrong shape."""
    import json

    setup.tick()
    with pkg.common.board_conn(setup.slug) as conn:
        row = conn.execute("SELECT current_run_id FROM tasks WHERE id=?", (setup.tasks["T1"],)).fetchone()[0]
        meta = json.loads(conn.execute("SELECT metadata FROM task_runs WHERE id=?", (row,)).fetchone()[0])
        meta["runner_runs"] = 1
        conn.execute("UPDATE task_runs SET metadata=? WHERE id=?", (json.dumps(meta), row))
    counts, other, idle = capacity.inventory()
    assert counts == {"reclaude": 1} and other == 0
    with capacity.gate():
        assert capacity.room()[0] == 1


def test_continuations_yield_to_queued_releases_and_hold_back_new_work(monkeypatch):
    """P1-B: a queued release goes before a continuation; a continuation that waits keeps new board
    work out; a granted continuation counts once its process shows."""
    from collections import Counter

    monkeypatch.setattr(capacity, "sample", lambda: capacity.Budget(1, 1, "test"))
    inv = [(Counter(reclaude=1), 0, 1)]
    monkeypatch.setattr(capacity, "inventory", lambda: inv[0])
    monkeypatch.setattr(capacity, "waiting", lambda: ["halo-admission.codex.r.wait"])
    with capacity.gate():
        assert capacity.restart_room("a:T1", "reclaude", 9) is False  # the release first
        assert capacity.room()[0] < 0  # and the deferred continuation before new work
    monkeypatch.setattr(capacity, "waiting", lambda: [])
    with capacity.gate():
        assert capacity.restart_room("a:T1", "reclaude", 9) is True and not capacity._pending


def test_a_granted_continuation_is_not_counted_twice(pkg, setup, monkeypatch):
    setup.tick()
    with capacity.gate():
        capacity._restarts[f"{setup.slug}:{setup.tasks['T1']}"] = (time.monotonic(), "reclaude")
        cap, busy = capacity._process_room()  # its claim runs: the grant goes
    assert (cap, busy) == (2, 1) and not capacity._restarts


def test_the_claim_runs_outside_the_host_gate(pkg, setup, monkeypatch):
    """P1-C: SQLite may wait in claim_task; the host-wide gate is not held then, a lease is."""
    import fcntl

    real = pkg.common.kb().claim_task
    seen = []

    def claim(conn, task_id, **kw):
        with (capacity._home() / "halo-admission.lock").open("a") as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                seen.append("gate free")
                fcntl.flock(handle, fcntl.LOCK_UN)
            except BlockingIOError:
                seen.append("gate held")
        seen.append(sorted(p.name.split(".")[1] for p in capacity._home().glob("halo-admission.*.lease")))
        return real(conn, task_id, **kw)

    monkeypatch.setattr(pkg.common.kb(), "claim_task", claim, raising=False)
    import halowebui_teams.reclaude as reclaude
    monkeypatch.setattr(reclaude, "kb", lambda: type("K", (), {"__getattr__": lambda self, n: claim if n == "claim_task" else getattr(pkg.common.kb(), n)})())
    setup.tick()
    assert seen[:2] == ["gate free", ["reclaude"]] and setup.task("T1").status == "running"
    assert not list(capacity._home().glob("halo-admission.*.lease"))


def test_notes_that_could_not_be_handed_over_are_kept(pkg, setup, monkeypatch):
    """P1-D: a continuation that did not start never completes the task on the old answer."""
    from halowebui_teams import reclaude

    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(run, status="success")
    setup.fake.result(run, "旧答案")
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "再加一个接口", author_name="Ace", owner="u1")
    monkeypatch.setattr(reclaude, "_answer", lambda *a, **kw: (None, "boom"))
    monkeypatch.setattr(reclaude, "RESTART_RETRY", 0)
    setup.tick()
    assert setup.task("T1").status == "running" and setup.run_meta("T1")["restart_failures"] == 1
    assert not setup.run_meta("T1").get("delivered_comment_ids") and not capacity._restarts
    setup.tick()
    setup.tick()
    assert setup.task("T1").status != "done"  # the third failed start ends it with the reason


def test_the_merge_needs_the_reviewed_head_of_the_same_round(monkeypatch):
    """Codex audit P0-B: a newer round or a change after the passing review is not merged."""
    from halowebui_teams import deploy

    out = {"rev-parse": "abc", "status": ""}
    monkeypatch.setattr(deploy.projects, "git", lambda repo, *args, **kw: type("R", (), {"stdout": out[args[0]]})())
    team = {"round": 1, "project": {"deploy": {"round": 1}}}
    deploy._same_release("halo-x", team, "/ws", "abc")
    for change in ({"round": 2}, {"rev-parse": "def"}, {"status": " M app.py"}):
        out = {"rev-parse": "abc", "status": ""}
        current = {**team, **{k: v for k, v in change.items() if k == "round"}}
        out.update({k: v for k, v in change.items() if k != "round"})
        with pytest.raises(projects.ProjectError):
            deploy._same_release("halo-x", current, "/ws", "abc")



def test_the_merge_check_ignores_what_commit_all_never_commits(tmp_path):
    """Review F2: a tracked .halo/plan.md rewritten after the review does not block the release; a new
    untracked file the merge would sweep in does."""
    import subprocess
    from halowebui_teams import deploy

    def git(*args):
        subprocess.run(["git", "-C", str(tmp_path), *args], check=True, capture_output=True)

    git("init", "-q")
    git("config", "user.email", "t@example.invalid")
    git("config", "user.name", "t")
    (tmp_path / ".halo").mkdir()
    (tmp_path / ".halo" / "plan.md").write_text("v1")
    (tmp_path / "app.py").write_text("print(1)\n")
    git("add", "-f", ".")
    git("commit", "-qm", "init")
    head = subprocess.run(["git", "-C", str(tmp_path), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    team = {"round": 0, "project": {"deploy": {"round": 0}}}
    (tmp_path / ".halo" / "plan.md").write_text("v2")
    deploy._same_release("halo-x", team, str(tmp_path), head)
    (tmp_path / "new.py").write_text("x = 1\n")
    with pytest.raises(projects.ProjectError):
        deploy._same_release("halo-x", team, str(tmp_path), head)


# --- Codex audit 20261216-085500-reaudit7 -------------------------------------------------------------

def test_a_hermes_worker_archived_while_it_runs_still_holds_its_slot(pkg, setup, monkeypatch):
    """P0-1: Hermes' archive_task clears the claim of a running task, not its worker; a readable board
    no longer accounts for it, the live scope does."""
    from test_reclaude import _kb

    t2 = setup.tasks["T2"]  # a Hermes member's task
    with pkg.common.board_conn(setup.slug) as conn:
        assert _kb().claim_task(conn, t2, ttl_seconds=600, claimer="hermes-worker") is not None
    monkeypatch.setattr(capacity, "native_workers", lambda: [t2])
    counts, other, _idle = capacity.inventory()
    assert sum(counts.values()) == 1 and other == 0  # its claim, counted once
    with pkg.common.board_conn(setup.slug) as conn:
        assert _kb().archive_task(conn, t2)
    counts, other, _idle = capacity.inventory()
    assert sum(counts.values()) == 0 and other == 1  # the worker still runs
    with capacity.gate():
        assert capacity.room()[0] == 1
    monkeypatch.setattr(capacity, "native_workers", lambda: [None])  # a name without a task id: by count
    assert capacity.inventory()[1] == 1


def test_an_unreadable_boards_floor_and_unclaimed_workers_are_not_added_up(pkg, setup, monkeypatch):
    from test_reclaude import _kb

    t2 = setup.tasks["T2"]
    with pkg.common.board_conn(setup.slug) as conn:
        _kb().claim_task(conn, t2, ttl_seconds=600, claimer="hermes-worker")
    setup.mine.append("halo-broken")
    real = capacity._board_rows
    monkeypatch.setattr(capacity, "_board_rows", lambda slug: None if slug == "halo-broken" else real(slug))
    for workers, other in (([t2], 1), ([t2, "t_elsewhere"], 1), ([t2, "t_a", "t_b"], 2), ([t2, None], 1)):
        monkeypatch.setattr(capacity, "native_workers", lambda workers=workers: workers)
        assert capacity.inventory()[1] == other, workers


def test_a_claim_waiting_for_an_answer_does_not_hold_the_kind_limit(pkg, setup, monkeypatch):
    """A Codex task waiting for a person keeps its claim, not the per-kind slot: another project's
    task of the same kind starts. The host-wide cap still counts processes."""
    from halowebui_teams import reclaude
    from test_reclaude import _runner_team

    monkeypatch.setattr(reclaude, "MAX_CONCURRENT", 1)
    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(run, status="question")
    setup.fake.result(run, "QUESTION: 选哪种？")
    setup.tick()
    _, _, tick, _, task = _runner_team(pkg, setup, [("other", "reclaude")])
    tick()
    assert task("T1").status == "running"
    _, _, tick3, _, task3 = _runner_team(pkg, setup, [("third", "reclaude")])
    tick3()
    assert task3("T1").status == "ready"  # the other one runs: the kind is at its limit


def _release_team(pkg, slug, **deploy):
    pkg.common.update_team(slug, lambda rec: rec.update({
        "state": "completed", "auto_deploy": True, "round": 0,
        "conclusion": {"status": "ready", "acceptance": {"status": "ready", "verdict": "met"}},
        "project": {"path": "/r", "branch": "halo/x", "base_branch": "main", "deploy": {
            "status": "running", "round": 0, "by": "auto", "requested_by": "auto",
            "steps": [{"key": "review", "status": "running", "detail": "第 1/2 轮 Codex 审查中"},
                      {"key": "merge", "status": "pending"}], **deploy}}}))


def _runner_calls(monkeypatch, script):
    import subprocess

    from halowebui_teams import deploy

    ran, real = [], subprocess.run

    def run(argv, *a, **kw):
        if argv and argv[0] == script:
            ran.append(argv)
            return subprocess.CompletedProcess(argv, 0, "", "")
        return real(argv, *a, **kw)

    monkeypatch.setattr(deploy.subprocess, "run", run)
    return ran


def test_an_automatic_release_queued_while_auto_deploy_was_turned_off_does_not_go_on(pkg, setup, monkeypatch):
    """P0-2 path B: the switch is read again once the slot is there, before the review runs."""
    from halowebui_teams import deploy

    _release_team(pkg, setup.slug)
    monkeypatch.setattr(capacity, "WAIT_POLL", 0.02)
    busy = {"one", "two"}
    monkeypatch.setattr(capacity, "live_scopes", lambda: set(busy))
    ran = _runner_calls(monkeypatch, "/x/codex-run.sh")
    spec = type("Spec", (), {"name": "codex", "label": "Codex", "script_path": "/x/codex-run.sh"})()
    errors = []

    def release():
        deploy._releasing.slug, deploy._releasing.detail = setup.slug, ""
        try:
            deploy._run_runner(spec, ["/x/codex-run.sh", "run", "--run-id", "20261216-090000-aaaaaaaa"], "/tmp", 60)
        except projects.ProjectError as exc:
            errors.append(exc)
        finally:
            deploy._releasing.slug = ""

    thread = threading.Thread(target=release, daemon=True)
    thread.start()
    _until(capacity.waiting)
    pkg.common.update_team(setup.slug, lambda rec: rec.update(auto_deploy=False))
    busy.clear()
    thread.join(5)
    assert not ran and len(errors) == 1 and errors[0].status == 409
    assert "自动推送部署已关闭" in errors[0].message and not errors[0].message.startswith(capacity.WAIT_TIMEOUT)
    assert not capacity.waiting() and not _queued("lease")


def test_the_last_check_before_the_merge_covers_releases_without_a_review(pkg, setup, monkeypatch):
    """P0-2: an automatic release without the review is checked right before the merge too; a person's
    release keeps their call."""
    from halowebui_teams import deploy

    merged = []
    monkeypatch.setattr(deploy.projects, "changed_paths", lambda team: [])
    monkeypatch.setattr(deploy.projects, "changes", lambda team: {})
    monkeypatch.setattr(deploy.projects, "merge", lambda slug, team: merged.append(slug) or {"sha": "a" * 40})
    monkeypatch.setattr(deploy.projects, "push", lambda *a: None)
    _release_team(pkg, setup.slug)
    pkg.common.update_team(setup.slug, lambda rec: rec["conclusion"]["acceptance"].update(verdict="unmet"))
    team = pkg.common.read_team(setup.slug)
    with pytest.raises(projects.ProjectError) as err:
        deploy._merge_and_push(setup.slug, team, {}, False)
    assert err.value.status == 409 and "验收未通过" in err.value.message and not merged
    pkg.common.update_team(setup.slug, lambda rec: rec["project"]["deploy"].update(by="user", requested_by="user"))
    deploy._merge_and_push(setup.slug, pkg.common.read_team(setup.slug), {}, False)
    assert merged == [setup.slug]


def _git_workspace(path):
    import subprocess

    def git(*args):
        return subprocess.run(["git", "-C", str(path), *args], check=True, capture_output=True, text=True).stdout.strip()

    git("init", "-q")
    git("config", "user.email", "t@example.invalid")
    git("config", "user.name", "t")
    (path / "app.py").write_text("print(1)\n")
    git("add", ".")
    git("commit", "-qm", "init")
    return git


AUDIT = {"rounds": 2, "split": "together", "fixer": None, "label": "Codex"}


def test_a_review_that_fails_after_a_reopen_starts_no_fix(pkg, setup, monkeypatch, tmp_path, real_fix):
    """P0-3: the team reopened for a new round while the review ran; its FAIL must not let a fixer
    loose on the new round's worktree (the slot it frees is taken at once, without a queue)."""
    from halowebui_teams import deploy, runners

    _git_workspace(tmp_path)
    _release_team(pkg, setup.slug, by="user", requested_by="user")
    monkeypatch.setattr(deploy, "_run_claude_fix", real_fix)
    fixer = deploy._pick_claude_fixer({})[0]
    ran = _runner_calls(monkeypatch, runners.BY_NAME[fixer].script_path)

    def review(*_a, **_k):
        pkg.common.update_team(setup.slug, lambda rec: rec.update(round=1, state="running"))
        return "FAIL", "需要修复：接口少了一个字段"

    monkeypatch.setattr(deploy, "_run_codex_once", review)
    deploy._releasing.slug, deploy._releasing.detail = setup.slug, ""
    try:
        with pytest.raises(projects.ProjectError) as err:
            deploy._review_rounds(setup.slug, pkg.common.read_team(setup.slug), AUDIT, str(tmp_path), "main",
                                  "codex", {}, "Codex", "", False)
    finally:
        deploy._releasing.slug = ""
    assert err.value.status == 409 and "新一轮" in err.value.message and not ran


def test_a_pass_vouches_for_the_reviewed_commit_only(pkg, setup, monkeypatch, tmp_path):
    """P0-3: a commit that lands while the review runs is not merged on that review's pass; the pass
    hands over the SHA it reviewed."""
    from halowebui_teams import deploy

    git = _git_workspace(tmp_path)
    head = git("rev-parse", "HEAD")
    _release_team(pkg, setup.slug, by="user", requested_by="user")
    monkeypatch.setattr(deploy, "_run_codex_once", lambda *_a, **_k: ("PASS", "ok"))
    detail, reviewed = deploy._review_rounds(setup.slug, {}, AUDIT, str(tmp_path), "main", "codex", {}, "Codex", "", False)
    assert reviewed == head and len(reviewed) == 40

    def review(*_a, **_k):
        (tmp_path / "late.py").write_text("x = 1\n")
        git("add", ".")
        git("commit", "-qm", "late")
        return "PASS", "ok"

    monkeypatch.setattr(deploy, "_run_codex_once", review)
    with pytest.raises(projects.ProjectError) as err:
        deploy._review_rounds(setup.slug, {}, AUDIT, str(tmp_path), "main", "codex", {}, "Codex", "", False)
    assert err.value.status == 409 and "新提交" in err.value.message


@pytest.mark.parametrize("kind", ["notes", "answer", "resume"])
def test_a_continuation_that_cannot_start_gives_its_slot_back_and_waits(pkg, setup, monkeypatch, kind):
    """P1-1: every continuation (notes after a success, an answer, a resume) that failed to start gives
    its reservation back at once, tries again only after RESTART_RETRY, and ends the task after
    RESTART_TRIES failures in a row."""
    from halowebui_teams import reclaude

    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    if kind == "notes":
        setup.fake.write(run, status="success")
        setup.fake.result(run, "旧答案")
        pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "再加一个接口", author_name="Ace", owner="u1")
    elif kind == "answer":
        setup.fake.write(run, status="question")
        setup.fake.result(run, "QUESTION: 选哪种？")
        setup.tick()
        pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二种", author_name="Ace", owner="u1")
    else:
        setup.fake.write(run, runner_pid=999999999)  # died mid-run
    tries = []

    def launcher(unit, argv, *_extra):
        if argv[1] == "answer":
            tries.append(unit)
            return False, "boom"
        return setup.fake(unit, argv)

    monkeypatch.setitem(reclaude._launcher, "fn", launcher)
    setup.tick()
    assert len(tries) == 1 and not capacity._restarts  # the slot went back at once
    assert setup.run_meta("T1")["restart_failures"] == 1 and setup.task("T1").status == "running"
    setup.tick()
    assert len(tries) == 1 and not capacity._restarts and not capacity._pending  # waits, holding nothing
    clock = [reclaude.now()]
    monkeypatch.setattr(reclaude, "now", lambda: clock[0])
    for _ in range(2):
        clock[0] += reclaude.RESTART_RETRY + 1
        setup.tick()
    assert len(tries) == 3 and setup.task("T1").status != "running" and not capacity._restarts


def test_a_broken_run_chain_field_never_starts_the_same_answer_twice(pkg, setup):
    """P1-1: {"runner_runs": 1} is read before the start; the started answer is recorded."""
    import json

    setup.tick()
    first = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(first, status="question")
    setup.fake.result(first, "QUESTION: 选哪种？")
    setup.tick()
    with pkg.common.board_conn(setup.slug) as conn:
        row = conn.execute("SELECT current_run_id FROM tasks WHERE id=?", (setup.tasks["T1"],)).fetchone()[0]
        meta = json.loads(conn.execute("SELECT metadata FROM task_runs WHERE id=?", (row,)).fetchone()[0])
        meta["runner_runs"] = 1
        conn.execute("UPDATE task_runs SET metadata=? WHERE id=?", (json.dumps(meta), row))
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二种", author_name="Ace", owner="u1")
    setup.tick()
    assert len(setup.fake.calls) == 2 and setup.run_meta("T1")["runner_run_id"] == f"{first}-a1"
    setup.fake.write(f"{first}-a1", status="question")  # it ended before the next poll
    setup.tick()
    setup.tick()
    assert len(setup.fake.calls) == 2


def test_a_start_that_timed_out_but_came_up_is_not_started_again(pkg, setup, monkeypatch):
    """P1-1: systemd-run timed out, yet the run is there (now, or by the next try): one session run."""
    from halowebui_teams import reclaude

    setup.tick()
    first = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(first, status="question")
    setup.fake.result(first, "QUESTION: 选哪种？")
    setup.tick()
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二种", author_name="Ace", owner="u1")

    def slow(unit, argv, *_extra):
        setup.fake(unit, argv)
        return False, "TimeoutExpired"

    monkeypatch.setitem(reclaude._launcher, "fn", slow)
    setup.tick()
    meta = setup.run_meta("T1")
    assert meta["runner_run_id"] == f"{first}-a1" and not meta.get("restart_failures")
    setup.tick()
    assert len(setup.fake.calls) == 2

    # a start that shows up only after the failure is taken over at the next try, not started again
    setup.fake.write(f"{first}-a1", status="question")
    setup.tick()
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "还是第一种", author_name="Ace", owner="u1")
    lost = []
    monkeypatch.setitem(reclaude._launcher, "fn", lambda unit, argv, *_e: lost.append(argv) or (False, "TimeoutExpired"))
    setup.tick()
    pending = setup.run_meta("T1")["restart_pending"]
    assert pending == f"{first}-a1-a1" and len(lost) == 1
    setup.fake.write(pending, status="running", runner_pid=__import__("os").getpid())
    clock = [reclaude.now() + reclaude.RESTART_RETRY + 1]
    monkeypatch.setattr(reclaude, "now", lambda: clock[0])
    setup.tick()
    assert setup.run_meta("T1")["runner_run_id"] == pending and len(lost) == 1


def test_the_studio_queues_two_minutes_at_most(monkeypatch, tmp_path):
    """P1-2: HaloWebUI gives the job timeout + 180 s from the submission; the queue takes at most
    120 s of it, then the job fails the usual way (the backend goes on without the runner)."""
    from contextlib import contextmanager

    from halowebui_teams import studio_ask

    monkeypatch.setattr(studio_ask, "SCRATCH_ROOT", tmp_path)
    seen = {}

    @contextmanager
    def slot(name, run_id, wait=None, **kw):
        seen["wait"] = wait
        raise projects.ProjectError(503, f"{capacity.WAIT_TIMEOUT}（排队超过 2 分钟），{kw['timeout_note']}")
        yield

    monkeypatch.setattr(capacity, "release_slot", slot)
    job = {"id": "job-queue", "name": "reclaude", "status": "running", "studio": "video"}
    with pytest.raises(RuntimeError) as err:
        studio_ask._run_runner(job, [], 900)
    assert seen["wait"] == studio_ask.QUEUE_WAIT_SECONDS == 120
    assert "全机重任务已满，暂时没排上" in str(err.value)


# --- Codex audit 20261216-093000-reaudit8 -------------------------------------------------------------

def _question(pkg, setup):
    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(run, status="question")
    setup.fake.result(run, "QUESTION: 选哪种？")
    setup.tick()
    return run


def test_an_answer_waits_while_its_kind_runs_and_goes_first_after(pkg, setup, monkeypatch):
    """P1-1: A (reclaude) waits for an answer and B (reclaude, another project) took the kind's slot.
    A's answer waits — without taking a host slot, so another kind / project starts meanwhile — and A
    continues once B is done, before new reclaude work."""
    from halowebui_teams import reclaude
    from test_reclaude import _runner_team

    monkeypatch.setattr(reclaude, "MAX_CONCURRENT", 1)
    _question(pkg, setup)
    _, _, tick_b, meta_b, task_b = _runner_team(pkg, setup, [("other", "reclaude")])
    tick_b()
    assert task_b("T1").status == "running"
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二种", author_name="Ace", owner="u1")
    setup.tick()
    assert len(setup.fake.calls) == 2 and setup.fake.calls[-1][1] == "run"  # A did not continue
    key = f"{setup.slug}:{setup.tasks['T1']}"
    assert capacity._pending[key][1:] == ("reclaude", False) and not capacity._restarts
    with capacity.gate():
        free, counts = capacity.room()
    assert free == 1 and counts["reclaude"] == 2  # B runs, A waits for the kind: one host slot left
    _, _, tick_c, _, task_c = _runner_team(pkg, setup, [("third", "codex")])
    tick_c()
    assert task_c("T1").status == "running"  # another kind, another project
    _, _, tick_d, _, task_d = _runner_team(pkg, setup, [("fourth", "reclaude")])
    setup.fake.write(meta_b("T1")["runner_run_id"], status="success")
    setup.fake.result(meta_b("T1")["runner_run_id"], "B 完成")
    tick_b()
    assert task_b("T1").status == "done"
    tick_d()
    assert task_d("T1").status == "ready"  # A's continuation goes first
    setup.tick()
    assert setup.fake.calls[-1][1] == "answer" and setup.run_meta("T1")["runner_run_id"].endswith("-a1")
    tick_d()
    assert task_d("T1").status == "ready"  # A runs now: the kind is full again


def test_a_kind_wait_holds_no_host_slot_and_a_host_wait_holds_one(monkeypatch):
    """P1-1: what a deferred continuation holds back depends on why it waits."""
    from collections import Counter

    monkeypatch.setattr(capacity, "sample", lambda: capacity.Budget(2, 2, "test"))
    inv = [(Counter(codex=2), 0, 1)]  # one codex process runs, one codex claim waits for an answer
    monkeypatch.setattr(capacity, "inventory", lambda: inv[0])
    monkeypatch.setattr(capacity, "_idle_kinds", Counter(codex=1))

    def run(idle):
        def fake():
            capacity._idle_kinds = Counter(codex=idle)
            return inv[0]
        monkeypatch.setattr(capacity, "inventory", fake)

    run(1)
    with capacity.gate():
        assert capacity.restart_room("a:T1", "codex", 1) is False
        free, counts = capacity.room()
    assert free == 1 and counts["codex"] == 2 and counts["reclaude"] == 0
    inv[0] = (Counter(codex=2, reclaude=1), 0, 1)  # the host is full too now
    with capacity.gate():
        assert capacity.restart_room("a:T1", "codex", 1) is False
        assert capacity.room()[0] == -1  # it holds the next host slot
    inv[0] = (Counter(codex=1, reclaude=1), 0, 1)  # the other codex task ended
    with capacity.gate():
        assert capacity.restart_room("a:T1", "codex", 1) is True
        free, counts = capacity.room()
    assert free == 0 and counts["codex"] == 1  # granted, not visible yet: counted under its kind


def test_a_continuation_whose_preparation_raises_is_a_failed_start(pkg, setup, monkeypatch, tmp_path):
    """P1-2: writing the answer file fails before anything started: the slot goes back at once, the
    next try waits RESTART_RETRY and the third failure ends the task with the reason."""
    from halowebui_teams import reclaude

    _question(pkg, setup)
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二种", author_name="Ace", owner="u1")
    blocker = tmp_path / "not-a-dir"
    blocker.write_text("x")
    monkeypatch.setattr(reclaude, "TASK_DIR", blocker)  # mkdir fails: FileExistsError
    setup.tick()
    meta = setup.run_meta("T1")
    assert meta["restart_failures"] == 1 and meta["restart_retry_at"] and len(setup.fake.calls) == 1
    assert not capacity._restarts and not meta.get("delivered_comment_ids")
    with capacity.gate():
        assert capacity.room()[0] == 2  # nothing held for it
    clock = [reclaude.now()]
    monkeypatch.setattr(reclaude, "now", lambda: clock[0])
    for _ in range(2):
        clock[0] += reclaude.RESTART_RETRY + 1
        setup.tick()
    assert setup.task("T1").status != "running" and len(setup.fake.calls) == 1 and not capacity._restarts


def test_a_start_whose_record_fails_is_taken_over_not_started_again(pkg, setup, monkeypatch):
    """P1-2: the answer started but writing its record failed: the journal written before the start
    (restart_pending) lets the next poll wait for it and take it over — never a second start."""
    from halowebui_teams import reclaude

    first = _question(pkg, setup)
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二种", author_name="Ace", owner="u1")
    real_record, real_fake = reclaude._record_answer, setup.fake
    started = []

    def quiet(unit, argv, *_e):  # the unit is up, its run directory not yet
        started.append(argv)
        return True, ""

    monkeypatch.setitem(reclaude._launcher, "fn", quiet)
    monkeypatch.setattr(reclaude, "_record_answer", lambda *a, **k: (_ for _ in ()).throw(OSError("disk")))
    setup.tick()
    meta = setup.run_meta("T1")
    pending = meta["restart_pending"]
    assert pending == f"{first}-a1" and len(started) == 1 and meta["runner_run_id"] == first
    monkeypatch.setattr(reclaude, "_record_answer", real_record)
    setup.tick()  # within LAUNCH_GRACE, no directory yet: wait, do not start it again
    assert len(started) == 1 and setup.run_meta("T1")["runner_run_id"] == first
    real_fake.write(pending, status="running", runner_pid=__import__("os").getpid())
    setup.tick()
    meta = setup.run_meta("T1")
    assert meta["runner_run_id"] == pending and len(started) == 1 and len(meta["delivered_comment_ids"]) == 1
    assert not meta.get("restart_pending")


def test_notes_written_while_a_resume_waits_go_with_it(pkg, setup, monkeypatch):
    """P1-3: the run was interrupted, its resume waited for a slot, the user wrote meanwhile: the
    resume carries the note and only that note counts as delivered."""
    from halowebui_teams import reclaude

    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(run, runner_pid=999999999)  # died mid-run
    monkeypatch.setattr(capacity, "live_scopes", lambda: {"one", "two"})
    setup.tick()
    assert len(setup.fake.calls) == 1
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "顺便把日志改成中文", author_name="Ace", owner="u1")
    monkeypatch.setattr(capacity, "live_scopes", set)
    setup.tick()
    assert setup.fake.calls[-1][1] == "answer"
    argv = setup.fake.calls[-1]
    text = open(argv[argv.index("--task-file") + 1], encoding="utf-8").read()
    assert "被打断" in text and "顺便把日志改成中文" in text
    meta = setup.run_meta("T1")
    assert len(meta["delivered_comment_ids"]) == 1 and meta["interrupt_resumes"] == 1
    # the resumed run succeeds: nothing left over, the task completes on its answer
    setup.fake.write(meta["runner_run_id"], status="success")
    setup.fake.result(meta["runner_run_id"], "改好了")
    setup.tick()
    assert setup.task("T1").status == "done" and len(setup.fake.calls) == 2


def test_a_late_takeover_delivers_only_the_batch_it_carried(pkg, setup, monkeypatch):
    """P1-3: the resume's start looked failed and showed up later; a note written in between is not
    marked delivered by the takeover, it goes with the next continuation."""
    from halowebui_teams import reclaude

    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(run, runner_pid=999999999)
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第一条", author_name="Ace", owner="u1")
    lost = []
    monkeypatch.setitem(reclaude._launcher, "fn", lambda unit, argv, *_e: lost.append(argv) or (False, "boom"))
    setup.tick()
    meta = setup.run_meta("T1")
    pending, batch = meta["restart_pending"], meta["restart_batch"]
    assert pending == f"{run}-a1" and len(batch) == 1 and meta["restart_failures"] == 1
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二条", author_name="Ace", owner="u1")
    setup.fake.write(pending, status="running", runner_pid=__import__("os").getpid())  # it came up late
    monkeypatch.setitem(reclaude._launcher, "fn", setup.fake)
    clock = [reclaude.now() + reclaude.RESTART_RETRY + 1]
    monkeypatch.setattr(reclaude, "now", lambda: clock[0])
    setup.tick()
    meta = setup.run_meta("T1")
    assert meta["runner_run_id"] == pending and meta["delivered_comment_ids"] == batch and len(lost) == 1
    setup.fake.write(pending, status="success")
    setup.fake.result(pending, "做完了")
    setup.tick()
    argv = setup.fake.calls[-1]
    assert argv[1] == "answer" and "第二条" in open(argv[argv.index("--task-file") + 1], encoding="utf-8").read()
    assert setup.task("T1").status == "running" and len(setup.run_meta("T1")["delivered_comment_ids"]) == 2


def test_a_board_whose_write_lock_is_held_reserves_nothing(pkg, setup, monkeypatch):
    """P1-4: Kanban's dispatch would wait for this board's write lock while holding every free slot:
    the nudge tries the lock briefly first and skips the round; a board with nothing Hermes could
    start reserves nothing."""
    import sqlite3

    from hermes_cli import kanban_db_dispatch as kbd
    from test_reclaude import _runner_team

    seen = []
    monkeypatch.delenv("HERMES_HALO_TEAMS_NO_NUDGE", raising=False)
    monkeypatch.setattr(capacity, "LOCK_PROBE_SECONDS", 0.05)
    monkeypatch.setattr(kbd, "dispatch_once", lambda conn, **kw: seen.append(
        (kw["max_spawn"], len(list(capacity._home().glob("halo-admission.reserved.*.lease"))))) or
        type("R", (), {"spawned": []})())
    path = pkg.common.kb().kanban_db_path(board=setup.slug)
    holder = sqlite3.connect(str(path), isolation_level=None)
    holder.execute("BEGIN IMMEDIATE")
    try:
        pkg.teams.nudge_dispatch(setup.slug)
        assert seen == [] and not list(capacity._home().glob("halo-admission.reserved.*"))
    finally:
        holder.execute("ROLLBACK")
        holder.close()
    pkg.teams.nudge_dispatch(setup.slug)
    assert seen == [(2, 2)]  # T2 ready and T3 waiting for it: Hermes work to start
    _, _, _, _, _ = _runner_team(pkg, setup, [("solo", "codex")])
    other = setup.mine[-1]
    pkg.teams.nudge_dispatch(other)
    assert seen[-1] == (0, 0)  # runner work only: nothing reserved, Kanban still ticks


def _fix_release(pkg, setup, tmp_path, **deploy_fields):
    git = _git_workspace(tmp_path)
    _release_team(pkg, setup.slug, **deploy_fields)
    pkg.common.update_team(setup.slug, lambda rec: rec.update(workspace=str(tmp_path), change={
        "id": "c1", "status": "ready", "proposal": {"add_tasks": [], "add_members": [], "edit_tasks": [],
                                                     "cancel_tasks": []}}))
    return git


def _during_fix(monkeypatch, script, action):
    import subprocess

    from halowebui_teams import deploy

    real = subprocess.run

    def run(argv, *a, **kw):
        if argv and argv[0] == script:
            action()
            return subprocess.CompletedProcess(argv, 0, "", "")
        return real(argv, *a, **kw)

    monkeypatch.setattr(deploy.subprocess, "run", run)


def test_a_plan_change_waits_while_a_release_fix_changes_the_project(pkg, setup, monkeypatch, tmp_path, real_fix):
    """P0-1: while the fixer works in the team's worktree a plan change is refused before it touches
    anything (no reopen, the proposal stays ready); the fix commits; afterwards the change applies."""
    from halowebui_teams import deploy, lead, runners

    git = _fix_release(pkg, setup, tmp_path, by="user", requested_by="user")
    monkeypatch.setattr(projects, "prepare_followup_locked", lambda slug, team: None)
    fixer = deploy._pick_claude_fixer({})[0]
    refused = []

    def fix():
        (tmp_path / "app.py").write_text("print(2)\n")
        with pytest.raises(pkg.teams.TeamError) as err:
            lead.apply_change(setup.team_id, "c1", owner="u1")
        refused.append(err.value)
        team = pkg.common.read_team(setup.slug)
        assert team["state"] == "completed" and team["round"] == 0 and team["change"]["status"] == "ready"

    _during_fix(monkeypatch, runners.BY_NAME[fixer].script_path, fix)
    before = git("rev-parse", "HEAD")
    deploy._releasing.slug, deploy._releasing.detail = setup.slug, ""
    try:
        real_fix(fixer, str(tmp_path), "接口少了一个字段", 1)
    finally:
        deploy._releasing.slug = ""
    assert refused and refused[0].status == 409 and "发布审查的自动修复正在改这个项目" in refused[0].message
    assert git("rev-parse", "HEAD") != before and not git("status", "--porcelain")
    assert not pkg.teams._release_fixing
    assert lead.apply_change(setup.team_id, "c1", owner="u1")["reopened"]


def test_a_fix_is_checked_again_before_its_commit(pkg, setup, monkeypatch, tmp_path, real_fix):
    """P0-1: the automatic release lost its eligibility while the fixer ran: nothing is committed."""
    from halowebui_teams import deploy, runners

    git = _fix_release(pkg, setup, tmp_path)
    fixer = deploy._pick_claude_fixer({})[0]

    def fix():
        (tmp_path / "app.py").write_text("print(2)\n")
        pkg.common.update_team(setup.slug, lambda rec: rec.update(auto_deploy=False))

    _during_fix(monkeypatch, runners.BY_NAME[fixer].script_path, fix)
    before = git("rev-parse", "HEAD")
    deploy._releasing.slug, deploy._releasing.detail = setup.slug, ""
    try:
        with pytest.raises(projects.ProjectError) as err:
            real_fix(fixer, str(tmp_path), "接口少了一个字段", 1)
    finally:
        deploy._releasing.slug = ""
    assert err.value.status == 409 and git("rev-parse", "HEAD") == before and not pkg.teams._release_fixing


def test_the_review_reads_the_branch_with_its_leftover_lanes_landed(pkg, setup, monkeypatch, tmp_path):
    """P0-2: a step left on its own branch comes in (and the rest is committed) before the review
    starts, so the commit the review passes is the one the merge takes."""
    from halowebui_teams import deploy

    git = _git_workspace(tmp_path)
    _release_team(pkg, setup.slug, by="user", requested_by="user")
    pkg.common.update_team(setup.slug, lambda rec: rec.update(workspace=str(tmp_path)))
    order = []

    def land(slug, team):
        (tmp_path / "lane.py").write_text("y = 1\n")
        git("add", ".")
        git("commit", "-qm", "lane")
        order.append(("land", git("rev-parse", "HEAD")))

    def review(*_a, **_k):
        order.append(("review", git("rev-parse", "HEAD")))
        return "PASS", "ok"

    (tmp_path / "loose.py").write_text("z = 1\n")  # uncommitted: committed before the review too
    monkeypatch.setattr(projects, "_land_lanes", land)
    monkeypatch.setattr(deploy, "_run_codex_once", review)
    _detail, reviewed = deploy._run_codex_review(setup.slug, pkg.common.read_team(setup.slug), str(tmp_path),
                                                 "main", {})
    assert order[0][0] == "land" and order[1][0] == "review" and order[1][1] == reviewed
    assert reviewed == git("rev-parse", "HEAD") and not git("status", "--porcelain")


def _merge_repo(tmp_path):
    import subprocess

    repo, ws = tmp_path / "repo", tmp_path / "ws"
    repo.mkdir()
    git_repo = _git_workspace(repo)
    git_repo("branch", "-M", "main")
    git_repo("worktree", "add", "-q", "-b", "halo/x", str(ws), "main")

    def git_ws(*args):
        return subprocess.run(["git", "-C", str(ws), *args], check=True, capture_output=True, text=True).stdout.strip()

    git_ws("config", "user.email", "t@example.invalid")
    git_ws("config", "user.name", "t")
    (ws / "feature.py").write_text("f = 1\n")
    git_ws("add", ".")
    git_ws("commit", "-qm", "feature")
    return repo, ws, git_repo, git_ws


@pytest.mark.parametrize("how", ["checked-out", "checked-out-moved", "elsewhere"])
def test_the_merge_takes_the_reviewed_commit_or_nothing(pkg, setup, tmp_path, how):
    """P0-2: projects.merge(expect=SHA): the branch moved after the review (a lane landed, a closing
    commit) → 409 and the base untouched; else exactly that commit is merged (fast-forward, a merge
    commit, or update-ref when the base is not checked out), and changes() sees it merged."""
    repo, ws, git_repo, git_ws = _merge_repo(tmp_path)
    reviewed = git_ws("rev-parse", "HEAD")
    if how == "checked-out-moved":
        (repo / "other.py").write_text("o = 1\n")
        git_repo("add", ".")
        git_repo("commit", "-qm", "main moved")
    if how == "elsewhere":
        git_repo("checkout", "-q", "-b", "side")
    base_before = git_repo("rev-parse", "main")
    team = {"title": "t", "workspace": str(ws), "project": {
        "path": str(repo), "branch": "halo/x", "base_branch": "main", "base_sha": base_before}}
    pkg.common.update_team(setup.slug, lambda rec: rec.update(workspace=str(ws), project=dict(team["project"])))
    (ws / "late.py").write_text("late = 1\n")  # the merge's closing commit would sweep this in
    with pytest.raises(projects.ProjectError) as err:
        projects.merge(setup.slug, team, expect=reviewed)
    assert err.value.status == 409 and "重新推送部署" in err.value.message
    assert git_repo("rev-parse", "main") == base_before
    git_ws("reset", "-q", "--hard", reviewed)
    git_ws("clean", "-qfd")
    merged = projects.merge(setup.slug, team, expect=reviewed)
    head = git_repo("rev-parse", "main")
    assert merged["sha"] == head
    if how == "checked-out-moved":
        assert merged["how"] == "merge" and reviewed in git_repo("rev-list", "--parents", "-n", "1", head).split()
    else:
        assert head == reviewed
    assert projects.changes(pkg.common.read_team(setup.slug))["merged"]


def test_an_automatic_release_given_up_says_it_will_not_retry_the_same_commit(pkg, setup):
    """Fix 7: tick_board never ships the same commit automatically again (auto_key): the note says so."""
    from halowebui_teams import deploy

    _release_team(pkg, setup.slug)
    pkg.common.update_team(setup.slug, lambda rec: rec.update(state="paused"))
    why = deploy.release_block(setup.slug, pkg.common.read_team(setup.slug), 0, "auto")
    assert "同一提交不会再自动发布" in why and "手动一键推送部署" in why and "完成并通过验收后照常发布" not in why
    pkg.common.update_team(setup.slug, lambda rec: rec.update(state="completed", conclusion={"status": "outdated"}))
    why = deploy.release_block(setup.slug, pkg.common.read_team(setup.slug), 0, "auto")
    assert "同一提交不会再自动发布" in why and "写好并通过验收后照常发布" not in why


# --- Codex audit 20261216-101500-reaudit9 -------------------------------------------------------------

def _fake_clock(monkeypatch, start=1000.0):
    clock = [start]
    monkeypatch.setattr(capacity, "time", type("T", (), {
        "monotonic": staticmethod(lambda: clock[0]), "sleep": staticmethod(lambda _s: None),
        "time": staticmethod(time.time)}))
    return clock


def test_a_continuation_preparing_past_the_grace_keeps_its_slot(pkg, setup, monkeypatch):
    """P0-1: the grant's journal waits on the board's write lock for more than RESTART_GRACE; a release
    review asking meanwhile for the last slot does not get it (no third heavy process), and the slot
    counts once after the start."""
    from halowebui_teams import reclaude

    monkeypatch.setattr(capacity, "live_scopes", lambda: {"outside.scope"})  # one heavy runner elsewhere
    _question(pkg, setup)
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二种", author_name="Ace", owner="u1")
    clock = _fake_clock(monkeypatch)
    real = reclaude._set_run_meta
    review = []

    def slow_journal(conn, run_row, updates):
        if updates.get("restart_pending") and not review:
            clock[0] += capacity.RESTART_GRACE + 80  # SQLite's busy wait, longer than the grace
            try:
                with capacity.release_slot("codex", "20261216-120000-aaaaaaaa", 0):
                    review.append("got the slot")
            except projects.ProjectError as exc:
                review.append(exc.status)
        return real(conn, run_row, updates)

    monkeypatch.setattr(reclaude, "_set_run_meta", slow_journal)
    setup.tick()
    assert review == [503] and setup.fake.calls[-1][1] == "answer"
    with capacity.gate():
        assert capacity.room()[0] == 0  # outside runner + the answer: full, counted once
    assert not capacity._restarts  # the inventory saw it run: counted as its claim from now on


def test_a_continuation_journaled_past_the_launch_grace_gets_its_own_grace(pkg, setup, monkeypatch):
    """The journal waits on the board's write lock for more than LAUNCH_GRACE and the new run's
    meta.json is not there yet: the next follow waits (its grace runs from the record, not from the
    note lookup) instead of failing a running continuation; only a whole grace later does it end."""
    import os

    from halowebui_teams import reclaude

    _question(pkg, setup)
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二种", author_name="Ace", owner="u1")
    clock = [reclaude.now()]
    monkeypatch.setattr(reclaude, "now", lambda: clock[0])
    real = reclaude._set_run_meta

    def slow_journal(conn, run_row, updates):
        if updates.get("restart_pending"):
            clock[0] += reclaude.LAUNCH_GRACE + 30  # SQLite's busy wait, longer than the launch grace
        return real(conn, run_row, updates)

    monkeypatch.setattr(reclaude, "_set_run_meta", slow_journal)
    setup.tick()
    answer = setup.run_meta("T1")["runner_run_id"]
    assert answer.endswith("-a1") and setup.fake.calls[-1][1] == "answer"
    os.remove(f"{setup.fake.root}/{answer}/meta.json")  # started, its runner has not written it yet
    setup.tick()
    assert setup.task("T1").status == "running" and len(setup.fake.calls) == 2
    clock[0] += reclaude.LAUNCH_GRACE + 30
    setup.tick()
    assert setup.task("T1").status == "blocked" and len(setup.fake.calls) == 2
    events = pkg.teams.timeline(setup.team_id, "u1")["events"]
    assert any(f"run {answer} 没有生成运行目录" in str(e.get("text") or "") for e in events)


@pytest.mark.parametrize("end", ["success", "question"])
def test_a_continuation_that_ends_between_two_inventories_frees_its_slot_at_once(pkg, setup, end):
    """P1-2: the answer started and ended before any inventory saw it run: its grant goes when follow()
    sees the run end (still claimed on a new question, or done), not RESTART_GRACE later."""
    _question(pkg, setup)
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第二种", author_name="Ace", owner="u1")
    setup.tick()
    answer = setup.run_meta("T1")["runner_run_id"]
    assert answer.endswith("-a1") and capacity._restarts
    setup.fake.write(answer, status=end)
    setup.fake.result(answer, "QUESTION: 还要别的吗？" if end == "question" else "做完了")
    setup.tick()
    assert setup.task("T1").status == ("done" if end == "success" else "running")
    assert not capacity._restarts
    with capacity.gate():
        assert capacity.room()[0] == 2


def test_the_inventory_drops_grants_of_tasks_that_no_longer_run(pkg, setup, monkeypatch):
    """P1-2: a started grant whose task is not running on its (readable) board goes; one of a board that
    cannot be read this round stays, and so does a grant still preparing its start."""
    setup.mine.append("halo-broken")
    real = capacity._board_rows
    monkeypatch.setattr(capacity, "_board_rows", lambda slug: None if slug == "halo-broken" else real(slug))
    stamp = capacity.time.monotonic()
    capacity._restarts.update({f"{setup.slug}:t_gone": (stamp, "reclaude"), "halo-broken:t_1": (stamp, "codex"),
                               f"{setup.slug}:t_prep": (None, "reclaude")})
    capacity.inventory()
    assert set(capacity._restarts) == {"halo-broken:t_1", f"{setup.slug}:t_prep"}


def test_a_grant_still_starting_never_expires_and_goes_with_its_outcome(monkeypatch):
    from collections import Counter

    clock = _fake_clock(monkeypatch)
    monkeypatch.setattr(capacity, "inventory", lambda: (Counter(reclaude=1), 0, 1))
    with capacity.gate():
        assert capacity.restart_room("a:T1", "reclaude", 9) is True
    clock[0] += 10 * capacity.RESTART_GRACE
    with capacity.gate():
        assert capacity._process_room() == (2, 1)  # still preparing: still counted
    capacity.restart_started("a:T1")
    clock[0] += capacity.RESTART_GRACE + 1
    with capacity.gate():
        assert capacity._process_room() == (2, 0)  # started, never seen: the grace ran out
    with capacity.gate():
        assert capacity.restart_room("a:T1", "reclaude", 9) is True
    capacity.forget_restart("a:T1")  # surely not started: back at once
    with capacity.gate():
        assert capacity._process_room() == (2, 0)


def test_a_runner_claim_does_not_take_a_slot_while_its_board_is_locked(pkg, setup, monkeypatch):
    """P1-1: the claim would wait for the board's write lock (Hermes' long busy timeout) holding its
    lease: the lock is tried briefly first and the board waits for its next round."""
    import sqlite3

    from halowebui_teams import lanes, reclaude

    monkeypatch.setattr(capacity, "LOCK_PROBE_SECONDS", 0.05, raising=False)
    holder = sqlite3.connect(str(pkg.common.kb().kanban_db_path(board=setup.slug)), isolation_level=None)
    real_workdir, seen = lanes.workdir, []

    def workdir(*a, **kw):  # another writer takes the board right before the claim
        out = real_workdir(*a, **kw)
        holder.execute("BEGIN IMMEDIATE")
        return out

    def claim(conn, task_id, **kw):
        seen.append(sorted(p.name for p in capacity._home().glob("halo-admission.*.lease")))
        return None

    real_kb = pkg.common.kb()
    monkeypatch.setattr(lanes, "workdir", workdir)
    monkeypatch.setattr(reclaude, "kb", lambda: type("K", (), {
        "__getattr__": lambda self, n: claim if n == "claim_task" else getattr(real_kb, n)})())
    try:
        setup.tick()
    finally:
        holder.execute("ROLLBACK")
    assert seen == [] and setup.task("T1").status == "ready"
    assert not list(capacity._home().glob("halo-admission.*.lease"))
    monkeypatch.setattr(lanes, "workdir", real_workdir)
    monkeypatch.setattr(reclaude, "kb", lambda: real_kb)
    setup.tick()
    assert setup.task("T1").status == "running"
    holder.close()


def _nudges(pkg, monkeypatch):
    from hermes_cli import kanban_db_dispatch as kbd

    seen = []
    monkeypatch.delenv("HERMES_HALO_TEAMS_NO_NUDGE", raising=False)
    monkeypatch.setattr(kbd, "dispatch_once", lambda conn, **kw: seen.append(
        (kw["max_spawn"], len(list(capacity._home().glob("halo-admission.reserved.*.lease"))))) or
        type("R", (), {"spawned": []})())
    return seen


def test_a_nudge_waits_while_another_board_cannot_be_read(pkg, setup, monkeypatch):
    """P1-1: Kanban's cross-board count would wait on the unreadable board holding this nudge's
    reservation: no reservation and no dispatch_once this round. An archived board is not counted by
    Kanban, so it does not hold the nudge back."""
    from test_reclaude import _runner_team

    _runner_team(pkg, setup, [("other", "codex")])
    other = setup.mine[-1]
    seen = _nudges(pkg, monkeypatch)
    real = capacity._board_rows
    monkeypatch.setattr(capacity, "_board_rows", lambda slug: None if slug == other else real(slug))
    pkg.teams.nudge_dispatch(setup.slug)
    assert seen == [] and not list(capacity._home().glob("halo-admission.reserved.*"))
    pkg.common.set_board_archived(other, True)
    pkg.teams.nudge_dispatch(setup.slug)
    assert seen == [(1, 1)]  # the unreadable (archived) board still holds one slot in the inventory


def test_a_second_nudge_waits_for_the_first_holding_nothing(pkg, setup, monkeypatch):
    """P1-1: the reservation is taken under the board's nudge lock, not before it."""
    seen = _nudges(pkg, monkeypatch)
    lock = pkg.teams._nudge_lock(setup.slug)
    lock.acquire()
    thread = threading.Thread(target=pkg.teams.nudge_dispatch, args=(setup.slug,), daemon=True)
    try:
        thread.start()
        time.sleep(0.3)
        assert thread.is_alive() and not list(capacity._home().glob("halo-admission.reserved.*"))
    finally:
        lock.release()
    thread.join(10)
    assert seen == [(2, 2)]


def test_a_board_with_only_a_native_review_gets_its_nudge_slot(pkg, setup, monkeypatch):
    """P1-4: Kanban's review loop starts review rows; the bridge nudges for them; the reservation
    counts them too (capacity.NATIVE_DISPATCH)."""
    from halowebui_teams import bridge

    seen = _nudges(pkg, monkeypatch)
    with pkg.common.board_conn(setup.slug) as conn:
        conn.execute("UPDATE tasks SET status='done' WHERE id IN (?, ?)", (setup.tasks["T1"], setup.tasks["T3"]))
        conn.execute("UPDATE tasks SET status='review' WHERE id=?", (setup.tasks["T2"],))
    assert bridge._has_ready_native(setup.slug) is True
    assert pkg.teams._dispatchable(setup.slug) == 1
    pkg.teams.nudge_dispatch(setup.slug)
    assert seen == [(1, 1)]


def _drop_pid(pkg, setup, **claim):
    import json

    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    path = f"{setup.fake.root}/{run}/meta.json"
    meta = json.load(open(path))
    meta.pop("runner_pid")
    json.dump(meta, open(path, "w"))  # status running, a session, no pid: a broken record
    if claim:
        with pkg.common.board_conn(setup.slug) as conn:
            row = conn.execute("SELECT current_run_id FROM tasks WHERE id=?", (setup.tasks["T1"],)).fetchone()[0]
            current = json.loads(conn.execute("SELECT metadata FROM task_runs WHERE id=?", (row,)).fetchone()[0])
            current.update(claim)
            conn.execute("UPDATE task_runs SET metadata=? WHERE id=?", (json.dumps(current), row))
    return run


def _later(monkeypatch, seconds):
    from halowebui_teams import reclaude

    at = reclaude.now() + seconds
    monkeypatch.setattr(reclaude, "now", lambda: at)
    monkeypatch.setattr(capacity, "now", lambda: at, raising=False)


@pytest.mark.parametrize("launched_at", ["fine", "bad", "future"])
def test_a_run_without_a_pid_runs_for_the_launch_grace_then_is_resumed(pkg, setup, monkeypatch, launched_at):
    """P1-3: one rule for the inventory and follow(): a running record without runner_pid counts as
    running while it is within LAUNCH_GRACE of its start (the first seconds of a normal start), then as
    idle — and follow resumes it, even when its kind allows one process only (it does not wait for
    itself). A missing / bad / future launched_at does not hold it for ever."""
    from halowebui_teams import reclaude

    monkeypatch.setattr(reclaude, "MAX_CONCURRENT", 1)
    claim = {"fine": {}, "bad": {"launched_at": "坏值"}, "future": {"launched_at": reclaude.now() + 10 ** 6}}
    _drop_pid(pkg, setup, **claim[launched_at])
    assert capacity.inventory()[2] == 0  # counted: still starting
    setup.tick()
    assert len(setup.fake.calls) == 1 and setup.task("T1").status == "running"
    _later(monkeypatch, reclaude.LAUNCH_GRACE + 30)
    assert capacity.inventory()[2] == 1  # nothing runs under it any more
    setup.tick()
    assert setup.fake.calls[-1][1] == "answer" and setup.run_meta("T1")["interrupt_resumes"] == 1


def test_a_run_with_no_directory_and_no_start_stamp_fails_after_the_grace(pkg, setup, monkeypatch):
    """P1-3: no meta.json and no usable launched_at: the grace starts when follow first sees it, so the
    claim ends with the reason instead of waiting for ever."""
    import shutil

    from halowebui_teams import reclaude

    run = _drop_pid(pkg, setup, launched_at="坏值")
    shutil.rmtree(f"{setup.fake.root}/{run}")
    setup.tick()
    assert setup.task("T1").status == "running" and setup.run_meta("T1")["runner_meta_wait_since"]
    assert capacity.inventory()[2] == 0
    _later(monkeypatch, reclaude.LAUNCH_GRACE + 30)
    assert capacity.inventory()[2] == 1
    setup.tick()
    assert setup.task("T1").status == "blocked"


def test_a_note_written_while_the_batch_is_taken_is_delivered_next(pkg, setup, monkeypatch):
    """Advice: the next lookup starts from before the batch was read, so a note that lands after the
    read and before the start is journaled (a second later) goes with the next continuation."""
    from halowebui_teams import reclaude

    setup.tick()
    run = setup.run_meta("T1")["runner_run_id"]
    setup.fake.write(run, status="success")
    setup.fake.result(run, "旧答案")
    pkg.teams.post_message(setup.team_id, setup.tasks["T1"], "第一条", author_name="Ace", owner="u1")
    clock = [reclaude.now()]
    monkeypatch.setattr(reclaude, "now", lambda: clock[0])
    real = reclaude._undelivered_notes

    def notes(conn, task_id, since, delivered):
        rows = real(conn, task_id, since, delivered)
        if not getattr(notes, "done", False):
            notes.done = True
            cid = pkg.common.kb().add_comment(conn, task_id, "user:Ace", "第二条")
            conn.execute("UPDATE task_comments SET created_at=? WHERE id=?", (clock[0], cid))
            clock[0] += 2
        return rows

    monkeypatch.setattr(reclaude, "_undelivered_notes", notes)
    setup.tick()
    answer = setup.run_meta("T1")["runner_run_id"]
    assert answer.endswith("-a1") and len(setup.run_meta("T1")["delivered_comment_ids"]) == 1
    setup.fake.write(answer, status="success")
    setup.fake.result(answer, "第一条做完了")
    setup.tick()
    argv = setup.fake.calls[-1]
    assert argv[1] == "answer" and "第二条" in open(argv[argv.index("--task-file") + 1], encoding="utf-8").read()
    assert setup.task("T1").status == "running"
