"""Admission for new team work. Never reclaim, cancel or edit a queued task here."""
from __future__ import annotations

from collections import Counter
import fcntl
import json
import sqlite3
import os
import re
import threading
import time
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path

from .common import RUNNER_EXECUTORS, kb, logger

MIB = 1024 ** 2
CGROUP = Path("/sys/fs/cgroup")
SCOPE = re.compile(r"(?:" + "|".join(RUNNER_EXECUTORS) + r")-run-.*-(\d+)\.scope$")
# Reserve half a GiB for the host. Budget 768 MiB per new worker, not its hard limit.
WORKER = 768
RESERVE = 512
RECOVERY_SECONDS = 15
# A release review / fix queues for a slot apart from its own run time limit (2026-12-16: a 900 s
# review limit spent on waiting failed the release into a person's hands).


def _env_seconds(key: str, default: int) -> int:
    """A bad value falls back: capacity is imported by reclaude, a typo must not stop the plugin."""
    try:
        return max(0, int(os.environ.get(key) or default))
    except ValueError:
        return default


WAIT_SECONDS = _env_seconds("HALO_RELEASE_WAIT_SECONDS", 3 * 3600)
WAIT_POLL = 5
WAIT_TIMEOUT = "排队等待资源超时"  # release_repair: re-queue the release, not a code problem
UNKNOWN_BOARD = 1  # unreadable boards together hold one slot for the round, never the whole host
_warned: dict[str, float] = {}


@dataclass(frozen=True)
class Budget:
    heavy: int
    light: int
    reason: str


def _pressure(path: Path) -> float:
    return float(path.read_text().split("avg10=", 1)[1].split()[0])


def _group() -> Path:
    line = next(x for x in Path("/proc/self/cgroup").read_text().splitlines() if x.startswith("0::"))
    return CGROUP / line[3:].lstrip("/")


def _headroom(group: Path) -> int:
    room = 1 << 60
    if ".." in group.parts or (group != CGROUP and CGROUP not in group.parents):
        raise ValueError("unexpected cgroup path")
    while group != CGROUP:
        for key in ("memory.max", "memory.high"):
            value = (group / key).read_text().strip()
            if value != "max":
                room = min(room, int(value) - int((group / "memory.current").read_text()))
        group = group.parent
    return room // MIB


def available_mib():
    return next(int(line.split()[1]) for line in Path("/proc/meminfo").read_text().splitlines()
                if line.startswith("MemAvailable:")) // 1024


def sample() -> Budget:
    """Heavy work runs in runner scopes beside the gateway: their room is the parent slice's. The
    gateway's own cgroup (memory.high) only bounds light work done inside it."""
    try:
        mem = available_mib()
        group = _group()
        room = _headroom(group)
        runner_room = _headroom(group.parent)
    except (OSError, ValueError, IndexError, StopIteration):
        return Budget(0, 0, "memory unknown")
    if mem < 1024:
        return Budget(0, 0, "critical memory")
    light = 1 if room >= 128 else 0
    if mem < 2048 or runner_room < WORKER + 128:
        return Budget(0, light, "memory reserve")
    try:
        pressure = max(_pressure(Path("/proc/pressure/memory")), _pressure(group.parent / "memory.pressure"))
        cpu = _pressure(Path("/proc/pressure/cpu"))
        load = os.getloadavg()[0] / max(1, os.cpu_count() or 1)
    except (OSError, ValueError, IndexError):
        return Budget(1, light, "pressure unknown")
    if pressure >= 10 or cpu >= 85 or load >= 2:
        return Budget(0, light, "high pressure")
    if pressure >= 2 or cpu >= 50 or load >= 1.25:
        return Budget(1, light, "elevated pressure")
    slots = min(2, (mem - RESERVE) // WORKER, (runner_room - 128) // WORKER)
    return Budget(slots, 2 if light and mem > 3072 and slots == 2 and room >= 256 else light, "available")


class Controller:
    """Derate immediately. Require sustained headroom before raising either limit."""
    def __init__(self):
        self.lock = threading.Lock()
        self.current = None
        self.since = [None, None]
        self.low = [0, 0]  # the lowest raw limit seen since the recovery started

    def read(self) -> Budget:
        with self.lock:
            raw = sample()
            old = self.current or raw
            limits = []
            now = time.monotonic()
            for i, (before, after) in enumerate(((old.heavy, raw.heavy), (old.light, raw.light))):
                if after > before:
                    if self.since[i] is None:
                        self.since[i], self.low[i] = now, after
                    self.low[i] = min(self.low[i], after)
                    if now - self.since[i] < RECOVERY_SECONDS:
                        limits.append(before)
                        continue
                    # only the level held through the whole window; a higher one starts its own now
                    if after > self.low[i]:
                        self.since[i], after, self.low[i] = now, self.low[i], after
                        limits.append(after)
                        continue
                self.since[i] = None
                limits.append(after)
            result = Budget(*limits, raw.reason if limits == [raw.heavy, raw.light] else "recovering")
            if self.current != result:
                logger.info("halowebui-teams: admission %s", result)
            self.current = result
            return result


controller = Controller()


@contextmanager
def gate():
    """Serialize the final inventory + claim across boards, gateway threads and processes."""
    with (_home() / "halo-admission.lock").open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def _home():
    return Path(os.environ.get("HERMES_HOME") or "/root/.hermes")


def live_scopes() -> set[str]:
    """Runner scopes are siblings of the gateway. Ignore lingering children of finished wrappers."""
    found = set()
    for entry in _group().parent.iterdir():
        match = SCOPE.fullmatch(entry.name)
        if match:
            try:
                if match[1] in (entry / "cgroup.procs").read_text().splitlines():
                    found.add(entry.name)
            except FileNotFoundError:
                continue
    return found


def boards():
    return [item["slug"] for item in kb().list_boards(include_archived=True)]


def _warn(key: str, message: str, *args) -> None:
    """At most one warning per key in 10 minutes: a bad board must not flood the log every tick."""
    stamp = time.monotonic()
    if stamp - _warned.get(key, -1e9) >= 600:
        _warned[key] = stamp
        logger.warning(message, *args)


_RUNNING = ("SELECT t.assignee, r.metadata FROM tasks t LEFT JOIN task_runs r ON t.current_run_id=r.id "
            "WHERE t.status='running'")


def _board_rows(slug: str):
    """``(assignee, run metadata)`` of the board's running tasks; None when unknown this round.

    An empty file (Hermes recreates one on a racing connect) or a DB without a tasks table runs
    nothing. A lock timeout or an unreadable file is unknown, not zero and not the whole host."""
    path = kb().kanban_db_path(board=slug)
    try:
        if not path.exists() or path.stat().st_size == 0:
            return []
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.2)) as conn:
            try:
                return conn.execute(_RUNNING).fetchall()
            except sqlite3.OperationalError as exc:
                if "no such table" not in str(exc):
                    raise
                if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks'").fetchone():
                    return []
                return [(row[0], None) for row in conn.execute("SELECT assignee FROM tasks WHERE status='running'")]
    except (OSError, sqlite3.Error) as exc:
        _warn("board:" + slug, "halowebui-teams: cannot read running work on board %s (%s); holding %d slot this round",
              slug, type(exc).__name__, UNKNOWN_BOARD)
        return None


def _scope_of(reclaude, name: str, run_id) -> str:
    try:
        scope = reclaude._read_meta(reclaude.RUNNERS[name], run_id).get("scope_unit")
    except (KeyError, TypeError, ValueError, AttributeError, RecursionError):
        return ""
    return scope if isinstance(scope, str) else ""  # a list / object in meta.json must not raise


def _held(suffix: str) -> list[Path]:
    """Admission files whose process still holds the flock. A crashed holder's file is removed (call
    inside gate(): the holder creates and locks its file there)."""
    live = []
    for path in _home().glob(f"halo-admission.*.{suffix}"):
        try:
            with path.open("r") as handle:
                try:
                    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    live.append(path)
                else:
                    path.unlink(missing_ok=True)
        except FileNotFoundError:
            continue
    return live


def usage():
    """Read each DB once. A claim counts before systemd starts; its live scope counts only once.
    Every board and row is read on its own: one bad board never zeroes the host's budget."""
    from . import reclaude

    counts = Counter()
    scopes = live_scopes()
    unknown = 0
    for slug in boards():
        rows = _board_rows(slug)
        if rows is None:
            unknown = UNKNOWN_BOARD  # not per board: two broken files must not zero the host
            continue
        for name, metadata in rows:
            counts[name] += 1
            if name in reclaude.RUNNERS and metadata:
                try:
                    run = json.loads(metadata).get("runner_run_id")
                except (ValueError, TypeError, AttributeError, RecursionError):
                    continue  # counted; only its scope cannot be matched (it may count once more)
                scopes.discard(_scope_of(reclaude, name, run))
    # Reviews and fixes in the deploy pipeline don't have a Kanban claim. Their process
    # holds a lease through launch and execution. After a crash, the kernel releases it.
    for lease in _held("lease"):
        parts = lease.name.split(".")
        if len(parts) != 4:
            continue
        counts[parts[1]] += 1
        scopes.discard(_scope_of(reclaude, parts[1], parts[2]))
    return counts, len(scopes) + unknown


def waiting() -> list[str]:
    """Release reviews / fixes queued for a slot, oldest first (file names)."""
    keyed = []
    for path in _held("wait"):
        try:
            keyed.append((path.stat().st_mtime_ns, path.name))
        except FileNotFoundError:
            continue
    return [name for _, name in sorted(keyed)]


def limits():
    from . import reclaude

    cap = controller.read().heavy
    if not cap:
        return 0, {}
    try:
        configured = reclaude._host_cap()
        counts, other = usage()
        return max(0, min(cap, configured if configured is not None else cap) - other), counts
    except Exception as exc:  # noqa: BLE001 — unknown occupancy: no new work this round only
        _warn("limits", "halowebui-teams: cannot establish occupancy (%s), deferring dispatch this round",
              type(exc).__name__)
        return 0, {}


def room():
    """Slots new board work may take now: queued releases go first. Call inside gate()."""
    cap, counts = limits()
    return cap - sum(counts.values()) - len(waiting()), counts


last_launched = ""


def fair_order(slugs):
    ordered = sorted(slugs)
    if last_launched in ordered:
        offset = ordered.index(last_launched) + 1
        return ordered[offset:] + ordered[:offset]
    return ordered


@contextmanager
def release_slot(name, run_id, wait=None, on_wait=None):
    """A release review or fix: queues ahead of new board work (a flocked ``.wait`` file, gone with
    a crash) and only under the host-wide cap. The wait has its own limit (``WAIT_SECONDS``), apart
    from the run's; at that limit the error starts with ``WAIT_TIMEOUT`` and the release re-queues.
    ``on_wait(True)`` when it starts to queue, ``on_wait(False)`` once it got the slot."""
    from . import projects

    limit = WAIT_SECONDS if wait is None else wait
    lease = _home() / f"halo-admission.{name}.{run_id}.lease"
    marker = _home() / f"halo-admission.{name}.{run_id}.wait"
    deadline = time.monotonic() + limit
    queued = handle = None
    notified = False
    try:
        while True:
            with gate():
                if queued is None:
                    queued = marker.open("x")
                    fcntl.flock(queued, fcntl.LOCK_EX)
                cap, counts = limits()
                queue = waiting()
                ahead = queue.index(marker.name) if marker.name in queue else 0
                if sum(counts.values()) + ahead < cap:
                    handle = lease.open("x")
                    fcntl.flock(handle, fcntl.LOCK_EX)
                    marker.unlink(missing_ok=True)  # same gate: never counted twice
                    queued.close()
                    queued = None
                    break
            if time.monotonic() >= deadline:
                raise projects.ProjectError(503, f"{WAIT_TIMEOUT}（排队超过 {max(1, limit // 60)} 分钟），已暂停合并，将自动重新排队")
            if on_wait and not notified:
                notified = True
                on_wait(True)
            time.sleep(WAIT_POLL)
    finally:
        if queued is not None:
            with gate():
                marker.unlink(missing_ok=True)
                queued.close()
    try:
        if notified:
            on_wait(False)
        yield
    finally:
        with gate(), handle:
            lease.unlink(missing_ok=True)
