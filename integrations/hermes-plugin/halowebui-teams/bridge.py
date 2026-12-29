"""Background loop in the gateway process (started once, when the api_server routes are wired).

Every few seconds, for each team board that is running (not paused/stopped):
* nudges the Kanban dispatcher for that board, so a task whose dependencies just finished
  starts within seconds instead of at the gateway's next 60 s tick (same settings, same
  per-board lock as the gateway's own tick);
* drives tasks assigned to an external runner — reclaude, cchclaude, anyclaude, officlaude, codex, agy, offiagy (see
  ``reclaude.py``): claim, launch, follow, finish;
* has the lead diagnose a task that failed or got blocked (see ``lead.py``);
* sends the team's Telegram notices (a member asks, a task fails, the team finished; see
  ``notify.py``);
* hands a freshly written conclusion to HaloWebUI, which puts it in the chat the team was
  started from (``report_conclusion``);
* removes the temporary files a /work goal done in a fresh directory left behind once it is done
  (``teams.clean_fresh_workspace``; its results stay).

Paused (board archived) and stopped teams are left alone: nothing new starts there.
HALO_TEAMS_BRIDGE=0 disables the loop (the gateway's own dispatcher still runs Hermes members).
"""

from __future__ import annotations

import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from .common import board_conn, kb, logger, now, read_team, team_boards, update_team

INTERVAL = float(os.environ.get("HALO_TEAMS_BRIDGE_INTERVAL", "8") or 8)
_started = {"thread": None}
_stop = threading.Event()


def _active(slug: str) -> bool:
    team = read_team(slug)
    return bool(team) and not team.get("archived") and team.get("state") == "running"


def _has_ready_native(slug: str) -> bool:
    from .capacity import NATIVE_DISPATCH  # the same rows the nudge reserves slots for

    with board_conn(slug) as conn:
        row = conn.execute(
            f"SELECT 1 FROM tasks WHERE status IN ({','.join('?' * len(NATIVE_DISPATCH))}) AND assignee = 'default' "
            "AND claim_lock IS NULL LIMIT 1", NATIVE_DISPATCH).fetchone()
    return row is not None


# A slow worktree must not block dispatch, notifications or other gateway plugins.
_project_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="halo-project-check")
_project_jobs = {}
_cold_boards = {}


def _check_project(slug: str) -> None:
    from . import deploy, online_check, projects, release_rollback

    try:
        team = read_team(slug)
        if not team:
            return
        _commit_finished(slug, team)
        from . import lanes

        from . import capacity

        background = capacity.controller.read().light > 0  # worktree removal can wait for memory
        if team.get("lanes"):
            team = read_team(slug) or team
            if team.get("state") == "completed":
                lanes.land_leftovers(slug, team)
            if background:
                lanes.clean(slug, read_team(slug) or team)
        team = read_team(slug) or team
        if background and (team["project"].get("deploy") or {}).get("status") not in ("running", "interrupted"):
            projects.clean_if_empty(slug, team)
        deploy.tick_board(slug, read_team(slug) or team)
        release_rollback.tick_board(slug, read_team(slug) or team)
        online_check.tick_board(slug, read_team(slug) or team)
    except Exception:
        logger.warning("halowebui-teams: project check failed for %s", slug, exc_info=True)


def _cold(team: dict) -> bool:
    entry = team.get("conclusion") or {}
    return (team.get("state") in ("completed", "stopped")
            and now() - max(team.get("completed_at") or 0, team.get("stopped_at") or 0,
                            entry.get("generated_at") or 0) > REPORT_WINDOW
            and (entry.get("vault_archive") or {}).get("status") not in ("pending", "running")
            and entry.get("status") != "generating"
            and (entry.get("acceptance") or {}).get("status") != "checking"
            and ((entry.get("acceptance") or {}).get("online") or {}).get("status") not in ("pending", "running")
            and (entry.get("illustration") or {}).get("status") != "generating"
            and ((team.get("project") or {}).get("deploy") or {}).get("status") != "running"
            and ((team.get("project") or {}).get("rollback") or {}).get("status") != "running"
            and not team.get("quota_holds"))  # a release waiting for its account's reset


def tick() -> None:
    from .teams import clean_fresh_workspace, fresh_cleanup_due, nudge_dispatch
    from . import capacity, gallery, vault_archive

    background = capacity.controller.read().light > 0
    try:
        if background:
            gallery.flush()
    except Exception as exc:
        logger.warning("image gallery queue flush failed (%s)", type(exc).__name__)

    slugs = set(team_boards())
    for removed in _cold_boards.keys() - slugs:
        del _cold_boards[removed]
    for done in [slug for slug, job in _project_jobs.items() if job.done()]:
        del _project_jobs[done]
    paused: list[str] = []
    for slug in capacity.fair_order(slugs):
        try:
            stamp = kb().board_metadata_path(slug).stat().st_mtime_ns
            previous, until = _cold_boards.get(slug, (None, 0))
            if previous == stamp and time.monotonic() < until:
                continue
            team = read_team(slug)
            if not team:
                continue
            try:
                from . import reclaude

                reclaude.tick_board(slug, team)
            except Exception:
                logger.warning("halowebui-teams: runner tick failed for %s", slug, exc_info=True)
            try:
                from . import quota_holds

                quota_holds.tick(slug, read_team(slug) or team)  # resets that are due
            except Exception:
                logger.warning("halowebui-teams: quota tick failed for %s", slug, exc_info=True)
            if (read_team(slug) or {}).get("quota_holds"):
                paused.append(slug)
            if _active(slug) and _has_ready_native(slug):
                nudge_dispatch(slug)
            _catch_up_conclusion(slug, team)
            try:
                from . import lead

                lead.tick_board(slug, read_team(slug) or team)  # the lead diagnoses failed tasks
            except Exception:
                logger.warning("halowebui-teams: diagnosis tick failed for %s", slug, exc_info=True)
            try:
                from . import notify

                notify.tick_board(slug, read_team(slug) or team)
            except Exception:
                logger.warning("halowebui-teams: notice tick failed for %s", slug, exc_info=True)
            try:
                from . import remote

                remote.follow_again(slug, read_team(slug) or team)
            except Exception:
                logger.warning("halowebui-teams: QQ follow-up failed for %s", slug, exc_info=True)
            try:
                report_conclusion(slug, read_team(slug) or team)
            except Exception:
                logger.warning("halowebui-teams: conclusion hand-over failed for %s", slug, exc_info=True)
            if (team.get("project") or {}).get("branch") and slug not in _project_jobs:
                _project_jobs[slug] = _project_pool.submit(_check_project, slug)
            elif (background and team.get("fresh_from") and slug not in _project_jobs
                  and fresh_cleanup_due(read_team(slug) or team)):
                # a /work goal done in a fresh directory: its temporary files, off the loop (big folders)
                _project_jobs[slug] = _project_pool.submit(clean_fresh_workspace, slug)
            if background:
                vault_archive.tick_board(slug, read_team(slug) or team)
            if _cold(team):
                _cold_boards[slug] = (stamp, time.monotonic() + 300)
            else:
                _cold_boards.pop(slug, None)
        except Exception:
            logger.warning("halowebui-teams: bridge tick failed for %s", slug, exc_info=True)
    try:
        from . import quota_notice

        quota_notice.tick(paused)  # one message per account, over all teams
    except Exception:
        logger.warning("halowebui-teams: quota notices failed", exc_info=True)


def _commit_finished(slug: str, team: dict) -> None:
    """A team working on a project commits each finished task on its branch (see projects.py)."""
    if team.get("workflow") == "work" and team.get("repo_change") is False:
        return
    if not (team.get("project") or {}).get("branch") or not team.get("tasks"):
        return
    from . import lanes

    with lanes.git_lock(slug):  # the runner tick commits too, before it merges (lanes.py)
        _commit_finished_locked(slug, read_team(slug) or team)


def _commit_finished_locked(slug: str, team: dict) -> None:
    from . import lanes, projects

    committed = set(team.get("committed") or [])
    ids = [t for t in team["tasks"] if t not in committed]
    if not ids:
        return
    with board_conn(slug) as conn:
        done = {row[0]: row[1] or "" for row in conn.execute(
            f"SELECT id, title FROM tasks WHERE id IN ({','.join('?' * len(ids))}) AND status IN ('done','archived')",
            ids)}
        running = {row[0] for row in conn.execute("SELECT id FROM tasks WHERE status = 'running'")}
    if not done:
        return
    busy = any(t in team["tasks"] and not lanes.active(team, t) for t in running)
    rows, handled = [], []
    for t in ids:
        if t in done:
            entry = team["tasks"][t]
            title = done[t]
            if entry.get("key") and title.startswith(entry["key"] + " "):
                title = title[len(entry["key"]) + 1:]
            row = {"id": t, **entry, "title": title}
            if lanes.active(team, t):  # its own worktree
                if lanes.commit_task(team, row):
                    handled.append(t)
            elif busy and entry.get("step") in lanes.DOC_STEPS:
                handled.append(t)  # wrote .halo/ only; what is in the worktree is another member's, half done
            else:
                rows.append(row)
    rows.sort(key=lambda r: r.get("seq") or 0)
    handled += projects.commit_finished(slug, team, rows) if rows else []
    if handled:
        update_team(slug, lambda rec: rec.update({"committed": [*(rec.get("committed") or []), *handled]}))


CONCLUSION_CATCH_UP = 6 * 3600


def _catch_up_conclusion(slug: str, team: dict) -> None:
    """A team that finished while no snapshot was read, or whose report was being written when
    the gateway restarted, still gets its conclusion (recent teams only: older ones on request)."""
    if team.get("state") == "running" and team.get("tasks"):
        ids = list(team["tasks"])
        with board_conn(slug) as conn:
            open_tasks = conn.execute(
                f"SELECT COUNT(*) FROM tasks WHERE id IN ({','.join('?' * len(ids))}) AND status NOT IN ('done','archived')",
                ids).fetchone()[0]
        if open_tasks == 0:
            from .teams import snapshot

            snapshot(team["team_id"])  # marks the team completed and starts its conclusion
        return
    if team.get("state") != "completed":
        return
    entry = team.get("conclusion") or {}
    from . import conclusion

    if entry.get("status") == "generating" and now() - int(entry.get("started_at") or 0) > conclusion.STALE_GENERATING:
        conclusion.start(slug, by="auto")
    elif not entry and now() - int(team.get("completed_at") or 0) < CONCLUSION_CATCH_UP:
        conclusion.start(slug, by="auto")
    elif entry.get("status") == "ready":
        conclusion.resume_acceptance(slug, team)


REPORT_RETRY = 60            # a hand-over HaloWebUI could not take (chat busy, HaloWebUI down) is tried again
REPORT_WINDOW = 6 * 3600     # ... for this long after the conclusion was written
REPORT_BASELINE_AGE = 600    # conclusions older than this when first seen predate the hand-over: not sent


def report_conclusion(slug: str, team: dict) -> None:
    """A conclusion the lead wrote when the team finished (or finished again after new work) goes
    to HaloWebUI, which puts it in the chat the team was started from. Once per written version,
    after the lead's acceptance check and the result's picture (bounded waits); a rewrite the user
    asked for is not re-sent."""
    from . import link, notify, vault_archive

    if team.get("state") != "completed" or not team.get("owner"):
        return
    entry = team.get("conclusion") or {}
    generated = int(entry.get("generated_at") or 0)
    if entry.get("status") != "ready" or not generated:
        return
    key = str(generated)
    reported = team.get("reported")
    if reported == key:
        return
    if (entry.get("by") or "auto") != "auto" or now() - generated > REPORT_WINDOW or (
            reported is None and now() - generated > REPORT_BASELINE_AGE):
        update_team(slug, lambda rec: rec.update({"reported": key}))
        return
    acceptance = entry.get("acceptance") or {}
    if (acceptance.get("status") == "checking"
            and now() - int(acceptance.get("started_at") or 0) < notify.ACCEPTANCE_WAIT):
        return
    from . import illustrate

    if illustrate.drawing(entry):  # the chat gets the result with its picture (bounded wait)
        return
    if vault_archive.is_active(entry.get("vault_archive")):
        return
    if not link.configured() or now() - int(team.get("report_tried_at") or 0) < REPORT_RETRY:
        return
    update_team(slug, lambda rec: rec.update({"report_tried_at": now()}))
    from . import tg as telegram

    told = telegram.ready() and notify.target_for(team) is not None
    try:
        result = link.concluded(team["owner"], team["team_id"], telegram=told)
    except link.HaloError as exc:
        if exc.status in (404, 422):  # the team is gone from HaloWebUI / its chat cannot take a reply
            update_team(slug, lambda rec: rec.update({"reported": key}))
        else:
            logger.info("halowebui-teams: HaloWebUI did not take the conclusion of %s yet (%s)", slug, exc.message)
        return
    fresh = update_team(slug, lambda rec: rec.update({"reported": key}))
    if isinstance(result, dict) and result.get("posted"):
        logger.info("halowebui-teams: conclusion of %s posted to its chat", slug)
        archive = (fresh.get("conclusion") or {}).get("vault_archive") or {}
        if archive.get("at") and archive != entry.get("vault_archive"):
            vault_archive.refresh_reply(fresh)


def _loop() -> None:
    logger.info("halowebui-teams: bridge loop started (every %.0fs)", INTERVAL)
    while not _stop.wait(INTERVAL):
        try:
            tick()
        except Exception:
            logger.warning("halowebui-teams: bridge loop error", exc_info=True)
        try:  # 精答 / 讨论 / 自动分流 (and QQ teams) started from a chat: their results back there
            from . import remote

            remote.tick()
        except Exception:
            logger.warning("halowebui-teams: remote read-back error", exc_info=True)


def start_bridge() -> None:
    if os.environ.get("HALO_TEAMS_BRIDGE", "1") == "0" or _started["thread"] is not None:
        return
    thread = threading.Thread(target=_loop, name="halowebui-teams-bridge", daemon=True)
    _started["thread"] = thread
    thread.start()


def _sleep_for_tests(seconds: float) -> None:  # pragma: no cover
    time.sleep(seconds)
