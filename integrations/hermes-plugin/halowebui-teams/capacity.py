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
    try:
        mem = available_mib()
        group = _group()
        room = _headroom(group)
    except (OSError, ValueError, IndexError, StopIteration):
        return Budget(0, 0, "memory unknown")
    if mem < 1024 or room < 128:
        return Budget(0, 0, "critical memory")
    if mem < 2048 or room < WORKER + 128:
        return Budget(0, 1, "memory reserve")
    try:
        pressure = max(_pressure(Path("/proc/pressure/memory")), _pressure(group / "memory.pressure"))
        cpu = _pressure(Path("/proc/pressure/cpu"))
        load = os.getloadavg()[0] / max(1, os.cpu_count() or 1)
    except (OSError, ValueError, IndexError):
        return Budget(1, 1, "pressure unknown")
    if pressure >= 10 or cpu >= 85 or load >= 2:
        return Budget(0, 1, "high pressure")
    if pressure >= 2 or cpu >= 50 or load >= 1.25:
        return Budget(1, 1, "elevated pressure")
    slots = min(2, (mem - RESERVE) // WORKER, (room - 128) // WORKER)
    return Budget(slots, 2 if mem > 3072 and slots == 2 else 1, "available")


class Controller:
    """Derate immediately. Require sustained headroom before raising either limit."""
    def __init__(self):
        self.lock = threading.Lock()
        self.current = None
        self.since = [None, None]

    def read(self) -> Budget:
        with self.lock:
            raw = sample()
            old = self.current or raw
            limits = []
            now = time.monotonic()
            for i, (before, after) in enumerate(((old.heavy, raw.heavy), (old.light, raw.light))):
                if after > before:
                    if self.since[i] is None:
                        self.since[i] = now
                    if now - self.since[i] < RECOVERY_SECONDS:
                        limits.append(before)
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


def usage():
    """Read each DB once. A claim counts before systemd starts; its live scope counts only once."""
    from . import reclaude

    counts = Counter()
    scopes = live_scopes()
    for slug in boards():
        path = kb().kanban_db_path(board=slug)
        if not path.exists():  # e.g. an unused default board
            continue
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.2)) as conn:
            for name, metadata in conn.execute(
                "SELECT t.assignee, r.metadata FROM tasks t LEFT JOIN task_runs r ON t.current_run_id=r.id "
                "WHERE t.status='running'"
            ):
                counts[name] += 1
                if name in reclaude.RUNNERS and metadata:
                    run = json.loads(metadata).get("runner_run_id")
                    scopes.discard(reclaude._read_meta(reclaude.RUNNERS[name], run).get("scope_unit"))
    # Reviews and fixes in the deploy pipeline don't have a Kanban claim. Their process
    # holds a lease through launch and execution. After a crash, the kernel releases it.
    for lease in _home().glob("halo-admission.*.lease"):
        _, name, run_id, _ = lease.name.split(".")
        with lease.open("r") as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                counts[name] += 1
                scopes.discard(reclaude._read_meta(reclaude.RUNNERS[name], run_id).get("scope_unit"))
            else:
                lease.unlink()
    return counts, len(scopes)


def limits():
    from . import reclaude

    cap = controller.read().heavy
    if not cap:
        return 0, {}
    try:
        configured = reclaude._host_cap()
        counts, other = usage()
        return max(0, min(cap, configured if configured is not None else cap) - other), counts
    except Exception:
        logger.warning("halowebui-teams: cannot establish occupancy, deferring dispatch", exc_info=True)
        return 0, {}


last_launched = ""


def fair_order(slugs):
    ordered = sorted(slugs)
    if last_launched in ordered:
        offset = ordered.index(last_launched) + 1
        return ordered[offset:] + ordered[:offset]
    return ordered


@contextmanager
def release_slot(name, run_id, timeout):
    """Wait outside the admission lock. A timed-out review must pause the release before merge."""
    from . import projects, reclaude

    lease = _home() / f"halo-admission.{name}.{run_id}.lease"
    deadline = time.monotonic() + timeout
    while True:
        with gate():
            cap, counts = limits()
            if sum(counts.values()) < cap and counts.get(name, 0) < reclaude.MAX_CONCURRENT:
                handle = lease.open("x")
                fcntl.flock(handle, fcntl.LOCK_EX)
                break
        if time.monotonic() >= deadline:
            raise projects.ProjectError(503, "等待审查或修复资源超时，已暂停合并")
        time.sleep(5)
    try:
        yield
    finally:
        with gate(), handle:
            lease.unlink(missing_ok=True)
