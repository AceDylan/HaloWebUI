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


class Cancelled(Exception):
    """A queued release_slot() whose caller gave up (cancelled())."""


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


NATIVE = re.compile(r"hermes-worker-kanban-.*\.scope$")
# Hermes names a worker's scope hermes-worker-kanban-<task id>-run-<run id | missing> (kanban_db_dispatch)
_NATIVE_TASK = re.compile(r"hermes-worker-kanban-(.+)-run-(?:\d+|missing)\.scope")
_SLUG = re.compile(r"[a-z0-9][a-z0-9\-_]{0,63}")  # Hermes' own board slug rule (kanban_db)


def native_workers() -> list:
    """Hermes' own Kanban workers alive now: the task id their scope name carries (None when it
    carries none). The name says no board."""
    found = []
    for entry in _group().parent.iterdir():
        if NATIVE.fullmatch(entry.name):
            try:
                if (entry / "cgroup.procs").read_text().strip():
                    match = _NATIVE_TASK.fullmatch(entry.name)
                    found.append(match[1] if match else None)
            except FileNotFoundError:
                continue
    return found


def native_scopes() -> int:
    return len(native_workers())


def _unclaimed_native(claimed: Counter) -> int:
    """Live Hermes workers no running claim on a readable board accounts for: a task archived while
    its worker runs (Hermes clears the claim, not the process), a worker of an unreadable board.
    By task id where the scope name has one, else by count."""
    extra = unnamed = 0
    matched = Counter()
    for task_id in native_workers():
        if task_id is None:
            unnamed += 1
        elif matched[task_id] < claimed[task_id]:
            matched[task_id] += 1
        else:
            extra += 1
    return extra + max(0, unnamed - (sum(claimed.values()) - sum(matched.values())))


def boards():
    """Every board, archived ones too (a paused team's work still runs). When Hermes cannot list
    them (one bad board.json), fall back to the board directories instead of zeroing the host."""
    try:
        return [item["slug"] for item in kb().list_boards(include_archived=True)]
    except Exception as exc:  # noqa: BLE001
        _warn("boards", "halowebui-teams: cannot list boards (%s); reading the board directories", type(exc).__name__)
        root = kb().boards_root()
        found = [p.name for p in root.iterdir() if p.is_dir() and _SLUG.fullmatch(p.name) and p.name != "default"
                 and ((p / "board.json").exists() or (p / "kanban.db").exists())] if root.is_dir() else []
        return ["default", *sorted(found)]


def _warn(key: str, message: str, *args) -> None:
    """At most one warning per key in 10 minutes: a bad board must not flood the log every tick."""
    stamp = time.monotonic()
    if stamp - _warned.get(key, -1e9) >= 600:
        _warned[key] = stamp
        logger.warning(message, *args)


_RUNNING = ("SELECT t.id, t.assignee, r.metadata FROM tasks t LEFT JOIN task_runs r ON t.current_run_id=r.id "
            "WHERE t.status='running'")


def _board_rows(slug: str):
    """``(task id, assignee, run metadata)`` of the board's running tasks; None when unknown this round.

    An empty file (Hermes recreates one on a racing connect) or a DB without a tasks table runs
    nothing. A lock timeout or an unreadable file is unknown, not zero and not the whole host."""
    try:
        path = kb().kanban_db_path(board=slug)
    except ValueError:
        return []  # not a board name (e.g. an _archived/ directory): nothing of ours runs there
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
                return [(row[0], row[1], None)
                        for row in conn.execute("SELECT id, assignee FROM tasks WHERE status='running'")]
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


def _run_ids(meta: dict) -> list:
    """The runner runs of a claim: the launch and every answer / resume after it (each its own scope)."""
    ids = [meta.get("runner_run_id")]
    chain = meta.get("runner_runs")
    for entry in chain if isinstance(chain, list) else []:
        if isinstance(entry, dict):
            ids.append(entry.get("run_id"))
    return [run for run in ids if isinstance(run, str) and run]


def _executing(reclaude, name: str, runs: list, live: set) -> bool:
    """A runner claim with nothing running under it (its run ended with a question or an interruption,
    waiting to be continued) is idle: it holds its claim, not a process."""
    if not runs or any(_scope_of(reclaude, name, run) in live for run in runs):
        return True
    try:
        meta = reclaude._read_meta(reclaude.RUNNERS[name], runs[-1])
    except (KeyError, TypeError, ValueError, AttributeError, RecursionError):
        return True
    if meta.get("auto_resume") in ("scheduled", "started") and reclaude._pid_alive(meta.get("auto_resume_pid")):
        return True  # the runner restarts itself at its time, past every admission check
    return meta.get("status") in ("running", "starting", "", None) and (
        not meta.get("runner_pid") or reclaude._pid_alive(meta.get("runner_pid")))


def inventory():
    """``(counts, other, idle)``: running claims per assignee (release leases and reservations too),
    live runner scopes and Hermes workers no claim accounts for (or a floor for unreadable boards),
    and runner claims with no process under them. Read inside gate(). One bad board or row never
    zeroes the budget."""
    from . import reclaude

    global _idle_kinds
    counts = Counter()
    live = live_scopes()
    scopes = set(live)
    unknown = idle = 0
    active = set()
    native = Counter()  # task ids of Hermes' own running claims on readable boards
    idle_kinds = Counter()
    for slug in boards():
        rows = _board_rows(slug)
        if rows is None:
            unknown = UNKNOWN_BOARD  # not per board: two broken files must not zero the host
            continue
        for task_id, name, metadata in rows:
            counts[name] += 1
            if name not in reclaude.RUNNERS:
                native[task_id] += 1
                continue
            try:  # a row is counted before anything about it can fail
                meta = json.loads(metadata) if metadata else {}
                runs = _run_ids(meta) if isinstance(meta, dict) else []
                for run in runs:
                    scopes.discard(_scope_of(reclaude, name, run))
                if _executing(reclaude, name, runs, live):
                    active.add(f"{slug}:{task_id}")
                else:
                    idle += 1
                    idle_kinds[name] += 1
            except Exception:  # noqa: BLE001 — counted and treated as running (conservative)
                continue
    # Reviews and fixes in the deploy pipeline don't have a Kanban claim. Their process
    # holds a lease through launch and execution. After a crash, the kernel releases it.
    for lease in _held("lease"):
        parts = lease.name.split(".")
        if len(parts) != 4:
            continue
        counts[parts[1]] += 1
        scopes.discard(_scope_of(reclaude, parts[1], parts[2]))
    for key in active:  # a granted continuation that now runs counts once, as its claim
        _restarts.pop(key, None)
    _idle_kinds = idle_kinds
    # Hermes' live workers outside every readable claim, merged with the unreadable-board floor (a
    # worker of that board is one of them): the larger, never both. A worker whose claim row and
    # nudge reservation both still count in the instant after its start is counted twice, briefly.
    return counts, len(scopes) + max(unknown, _unclaimed_native(native)), idle


def usage():
    counts, other, _idle = inventory()
    return counts, other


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
    """``(free, counts)``: slots new board work may take now, by running processes (a claim idle
    between runs does not block other projects), after queued releases and continuations waiting for
    a host slot; ``counts`` per assignee for the per-kind limit: running processes, granted
    continuations not visible yet and continuations waiting for a slot (a continuation goes before
    new work of its kind). A continuation that waits only for its kind takes no host slot. Call
    inside gate(); a failure to read occupancy gives no room this round."""
    try:
        cap, busy = _process_room()
        counts = Counter(_last_counts)
    except Exception as exc:  # noqa: BLE001
        _warn("room", "halowebui-teams: cannot establish occupancy (%s), deferring dispatch this round", type(exc).__name__)
        return 0, {}
    _prune(_pending, PENDING_SECONDS)
    host = 0
    for _at, kind, for_host in _pending.values():
        counts[kind] += 1
        host += bool(for_host)
    return cap - busy - len(waiting()) - host, counts


last_launched = ""


def fair_order(slugs):
    ordered = sorted(slugs)
    if last_launched in ordered:
        offset = ordered.index(last_launched) + 1
        return ordered[offset:] + ordered[:offset]
    return ordered


RESTART_GRACE = 120  # a granted continuation counts until its own scope is surely visible
_restarts: dict[str, tuple] = {}  # key -> (granted at, runner kind)


PENDING_SECONDS = 60  # a deferred continuation re-asserts itself every bridge tick
# key -> (deferred at, runner kind, waits for a host slot): one that waits only for its kind (another
# task of that kind runs) holds back new work of that kind, not the host slot other kinds could use
_pending: dict[str, tuple] = {}
_last_counts: Counter = Counter()
_idle_kinds: Counter = Counter()  # runner claims per kind with no process under them (inventory)


def _prune(table: dict, seconds: float) -> None:
    stamp = time.monotonic()
    for key, entry in list(table.items()):
        if stamp - entry[0] > seconds:
            del table[key]


def _process_room():
    """``(cap, busy)``: busy = running processes = claims − claims idle between runs (waiting for a
    person) + leases and reservations + continuations granted but not yet visible (``_last_counts``:
    the same per kind). Call inside gate()."""
    global _last_counts, _idle_kinds
    from . import reclaude

    cap = controller.read().heavy
    if not cap:
        _last_counts = Counter()
        return 0, 0
    configured = reclaude._host_cap()
    _idle_kinds = Counter()
    counts, other, idle = inventory()
    # the per-kind limit (reclaude.MAX_CONCURRENT) counts processes too: a Codex task waiting for a
    # person's answer does not keep another project's Codex task from starting; a granted
    # continuation counts under its kind until its process shows (then as its claim)
    _prune(_restarts, RESTART_GRACE)
    _last_counts = Counter(counts) - _idle_kinds + Counter(entry[1] for entry in _restarts.values())
    return min(cap, configured if configured is not None else cap) - other, sum(counts.values()) - idle + len(_restarts)


def restart_room(key: str, name: str, per_kind: int) -> bool:
    """May a claimed runner task of kind *name* continue now (an answer, notes, a resume)? Under the
    host cap and under its kind's cap (*per_kind* processes, granted continuations included). Queued
    releases go first. A continuation that has to wait holds back new work: of every kind (one host
    slot) when the host is full, else of its own kind only, so it gets its turn once that kind frees.
    Call inside gate()."""
    # the claim asks again only once its last continuation ran (or did not start): an old grant of
    # its own is not another process of its kind
    _restarts.pop(key, None)
    try:
        cap, busy = _process_room()
    except Exception as exc:  # noqa: BLE001 — unknown occupancy: keep the claim, try next round
        _warn("restart", "halowebui-teams: cannot establish occupancy for a continuation (%s)", type(exc).__name__)
        return False
    host = busy + len(waiting()) < cap
    if host and _last_counts.get(name, 0) < per_kind:
        _pending.pop(key, None)
        _restarts[key] = (time.monotonic(), name)
        return True
    _pending[key] = (time.monotonic(), name, not host)
    return False


def forget_restart(key: str) -> None:
    """A granted continuation that did not start gives its slot back."""
    with gate():
        _restarts.pop(key, None)


@contextmanager
def admit(name: str, tag: str, per_kind: int):
    """One slot for new board work of runner *name*: a flocked lease (counted under *name*) taken in
    gate(), so the claim itself (SQLite may wait) runs outside it. Yields whether it got one."""
    path = handle = None
    try:
        with gate():
            free, counts = room()
            if free > 0 and counts.get(name, 0) < per_kind:
                path = _home() / f"halo-admission.{name}.{tag}.lease"
                handle = path.open("x")
                fcntl.flock(handle, fcntl.LOCK_EX)
        yield handle is not None
    finally:
        if handle is not None:
            with gate():
                path.unlink(missing_ok=True)
                handle.close()


@contextmanager
def reserve(tag: str, limit: int | None = None):
    """Take the free slots (at most *limit*) for work that claims them itself outside gate() (Kanban's
    dispatch_once): flocked lease files every other admission path counts. Yields how many were taken."""
    held = []
    try:
        with gate():
            free, _counts = room()
            for index in range(max(0, free if limit is None else min(free, limit))):
                path = _home() / f"halo-admission.reserved.{tag}~{index}.lease"
                handle = path.open("x")
                fcntl.flock(handle, fcntl.LOCK_EX)
                held.append((path, handle))
        yield len(held)
    finally:
        if held:
            with gate():
                for path, handle in held:
                    path.unlink(missing_ok=True)
                    handle.close()


@contextmanager
def release_slot(name, run_id, wait=None, on_wait=None, cancelled=None,
                 timeout_note="已暂停合并，将自动重新排队"):
    """A release review or fix: queues ahead of new board work (a flocked ``.wait`` file, gone with
    a crash) and only under the host-wide cap. The wait has its own limit (``WAIT_SECONDS``), apart
    from the run's; at that limit the error starts with ``WAIT_TIMEOUT`` and the release re-queues.
    ``on_wait(True)`` when it starts to queue, ``on_wait(False)`` once it got the slot.
    ``cancelled()`` true while queued: leave the queue with ``Cancelled``."""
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
                try:
                    cap, busy = _process_room()
                except Exception as exc:  # noqa: BLE001 — unknown occupancy: wait this round
                    _warn("release", "halowebui-teams: cannot establish occupancy for a release (%s)", type(exc).__name__)
                    cap, busy = 0, 0
                queue = waiting()
                ahead = queue.index(marker.name) if marker.name in queue else 0
                if busy + ahead < cap:
                    handle = lease.open("x")
                    fcntl.flock(handle, fcntl.LOCK_EX)
                    marker.unlink(missing_ok=True)  # same gate: never counted twice
                    queued.close()
                    queued = None
                    break
            if cancelled and cancelled():
                raise Cancelled()
            if time.monotonic() >= deadline:
                raise projects.ProjectError(503, f"{WAIT_TIMEOUT}（排队超过 {max(1, limit // 60)} 分钟），{timeout_note}")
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
