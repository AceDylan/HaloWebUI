"""Who is looking at HaloWebUI right now, and what to do when nobody is.

A finished reply (and a pending command approval) is pushed to the user's
notification webhook - the settings page promises "任务在没有打开页面时完成，
会推送到这里" - so the push must fire exactly when no tab shows the person the
reply. "A tab" is a live socket, but the socket registry alone gets this wrong:

- ``USER_POOL`` only lists sockets whose handshake token decoded. The browser
  presents the token it was built with on every reconnect; after a re-login
  (secret rotation, expiry) that token is stale, so a reconnected tab streams
  the reply fine yet is invisible there. The tab that sent the request is known
  by its ``session_id``, and the socket.io server itself knows whether that
  socket is still connected, registered or not.
- Phones drop the socket the moment the browser goes to the background and
  reconnect on resume; a server restart makes every tab reconnect. A completion
  that lands in such a gap must not read as "the person left".
- A connected socket is not a person. A desktop tab left open in a background
  window or behind a locked screen keeps its socket for hours, and reading that
  as "someone is watching" meant nothing was pushed: no finished replies, and
  no approvals either - which then auto-denied after
  HERMES_AGENT_APPROVAL_TIMEOUT while the person was away.

So each tab reports whether the browser shows it (``document.visibilityState``)
in its socket handshake and on every ``visibilitychange``; socket/main.py keeps
the last report per socket and drops it on disconnect. A counted socket (a
registered socket of the user, or the requesting session while it is still
connected) is someone looking when it is visible, when it has never reported
(an older cached frontend, another client: unknown reads as visible, never as
away), or when it went hidden less than CHAT_WEBHOOK_HIDDEN_GRACE_SECONDS ago
(switching to another window for a moment is not leaving).

The opposite complaint came first and still rules: "the page is open, I am
looking at it, and Telegram buzzes anyway". Never push while a tab is on
screen. There is deliberately no idle timer: watching a long reply stream for
minutes without touching anything is normal, so only the browser's own
visible/hidden decides.

- A finished reply is skipped as soon as a tab shows it: a visible or
  unreported socket, or one that went hidden after the reply finished (it was
  on screen then). While a tab is hidden for less than the hidden grace the
  push keeps waiting (the person may be back in a moment); once nobody can see
  the page it waits out CHAT_WEBHOOK_GRACE_SECONDS for a tab to (re)connect,
  then goes out.
- A pending approval is pushed when nobody has been able to see the page for
  the approval grace, and in any case once it has waited
  CHAT_WEBHOOK_APPROVAL_FORCE_SECONDS unanswered, present or not: someone
  actually watching would have answered by then. One push per approval at
  most; an approval answered, auto-denied or ended with its run is never
  pushed afterwards (the caller says what "still pending" means).

Pushes run off the event loop and never delay the chat completion event or the
post-response bookkeeping. Visibility lives next to SESSION_POOL: in memory for
a single worker (every tab reports again when it reconnects after a restart),
in Redis when WEBSOCKET_MANAGER=redis so any worker sees every tab's report.

Environment:
- CHAT_WEBHOOK_GRACE_SECONDS: how long a finished reply waits for a tab to
  (re)connect before the webhook is posted (default 30; 0 posts at once).
- CHAT_WEBHOOK_HIDDEN_GRACE_SECONDS: how long a hidden tab still counts as
  someone looking (default 45).
- CHAT_WEBHOOK_APPROVAL_FORCE_SECONDS: an approval still unanswered this long
  after it was asked is pushed even with a tab on screen (default 75; capped by
  the caller below the approval's own timeout).
"""

import asyncio
import logging
import math
import os
import time
from typing import Callable, Optional

from open_webui.env import SRC_LOG_LEVELS
from open_webui.models.users import Users
from open_webui.socket.main import (
    get_session_ids_by_user_id,
    get_tab_visibility,
    sio,
)
from open_webui.utils.webhook import post_webhook

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))


def _seconds_from_env(name: str, default: int) -> int:
    try:
        return max(0, int(os.environ.get(name, str(default))))
    except ValueError:
        return default


# A finished reply can wait this long for a tab to (re)connect.
WEBHOOK_GRACE_SECONDS = _seconds_from_env("CHAT_WEBHOOK_GRACE_SECONDS", 30)
# An approval auto-denies after HERMES_AGENT_APPROVAL_TIMEOUT; only ride out a
# reconnect here, the rest of that window belongs to the person.
APPROVAL_WEBHOOK_GRACE_SECONDS = min(WEBHOOK_GRACE_SECONDS, 10)
# A tab the browser hides still counts as someone looking for this long.
HIDDEN_TAB_GRACE_SECONDS = _seconds_from_env("CHAT_WEBHOOK_HIDDEN_GRACE_SECONDS", 45)
# An approval unanswered this long is pushed whoever is looking.
APPROVAL_WEBHOOK_FORCE_SECONDS = _seconds_from_env(
    "CHAT_WEBHOOK_APPROVAL_FORCE_SECONDS", 75
)
POLL_SECONDS = 2.0

# tab_presence() answers
SEEN = "seen"  # a tab shows the page
LEAVING = "leaving"  # only hidden tabs, one of them hidden for less than the grace
AWAY = "away"  # nobody can see the page

# Strong references: asyncio keeps only weak ones, and a push waiting out its
# grace window must not be garbage-collected mid-wait.
_PENDING: set = set()

# Approvals already pushed (key -> when), so one is never pushed twice even if
# it is asked again (a run whose event stream dropped is polled and may show
# the same approval once more).
_PUSHED_ONCE: dict = {}
_PUSHED_ONCE_TTL_SECONDS = 24 * 3600


def _counted_sids(user_id: Optional[str], session_id: Optional[str]) -> list:
    """The sockets that can show the user something: their registered ones and
    the very socket that sent the request while it is still open."""
    sids: list = []
    if user_id:
        for sid in get_session_ids_by_user_id(user_id):
            if sid and sid not in sids:
                sids.append(sid)
    if session_id and session_id not in sids:
        try:
            connected = bool(sio.manager.is_connected(session_id, "/"))
        except Exception:
            connected = False
        if connected:
            sids.append(session_id)
    return sids


def _visibility(sid: str) -> Optional[dict]:
    try:
        record = get_tab_visibility(sid)
    except Exception:
        return None
    return record if isinstance(record, dict) else None


def tab_presence(
    user_id: Optional[str],
    session_id: Optional[str] = None,
    *,
    seen_since: Optional[float] = None,
    now: Optional[float] = None,
) -> str:
    """SEEN, LEAVING or AWAY for the user's tabs right now.

    *seen_since* (epoch seconds): a tab that went hidden at or after this
    moment was on screen then, and counts as SEEN."""
    now = time.time() if now is None else now
    state = AWAY
    for sid in _counted_sids(user_id, session_id):
        record = _visibility(sid)
        if record is None or record.get("visible") is not False:
            return SEEN  # visible, or never reported: unknown is never away
        try:
            since = float(record.get("since") or 0.0)
        except (TypeError, ValueError):
            return SEEN
        if seen_since is not None and since >= seen_since:
            return SEEN
        if now - since < HIDDEN_TAB_GRACE_SECONDS:
            state = LEAVING
    return state


def has_live_tab(user_id: Optional[str], session_id: Optional[str] = None) -> bool:
    """True when someone can see a tab of the user: a visible (or unreported)
    socket, or one hidden for less than HIDDEN_TAB_GRACE_SECONDS."""
    return tab_presence(user_id, session_id) != AWAY


def describe_tabs(user_id: Optional[str], session_id: Optional[str] = None) -> str:
    """For the log: what each counted tab reported, e.g. "2 tabs: hidden 312s, visible"."""
    try:
        sids = _counted_sids(user_id, session_id)
    except Exception as e:
        return f"unknown ({e})"
    if not sids:
        return "no tab connected"
    now = time.time()
    parts = []
    for sid in sids:
        record = _visibility(sid)
        if record is None:
            parts.append("never reported")
        elif record.get("visible") is not False:
            parts.append("visible")
        else:
            try:
                parts.append(f"hidden {int(now - float(record.get('since') or 0))}s")
            except (TypeError, ValueError):
                parts.append("hidden")
    return f"{len(sids)} tab{'s' if len(sids) != 1 else ''}: {', '.join(parts)}"


async def wait_for_live_tab(
    user_id: Optional[str],
    session_id: Optional[str] = None,
    *,
    grace_seconds: Optional[float] = None,
    poll_seconds: Optional[float] = None,
) -> bool:
    """True as soon as a tab shows the user what just happened; False once
    nobody can see the page and *grace_seconds* for a (re)connect are over.

    A tab hidden for less than the hidden grace keeps this waiting. It cannot
    keep it waiting long: a tab that hides after the wait began was on screen
    (SEEN), so only tabs hidden before it count, and they run out of grace at
    most HIDDEN_TAB_GRACE_SECONDS after the start."""
    grace = (
        float(WEBHOOK_GRACE_SECONDS)
        if grace_seconds is None
        else max(0.0, float(grace_seconds))
    )
    poll = max(POLL_SECONDS if poll_seconds is None else poll_seconds, 0.01)
    started = time.time()
    loop = asyncio.get_running_loop()
    deadline = loop.time() + grace
    while True:
        state = tab_presence(user_id, session_id, seen_since=started)
        if state == SEEN:
            return True
        remaining = deadline - loop.time()
        if state == AWAY and remaining <= 0:
            return False
        await asyncio.sleep(min(poll, remaining) if remaining > 0 else poll)


async def wait_for_approval_push(
    user_id: Optional[str],
    session_id: Optional[str] = None,
    *,
    still_pending: Callable[[], bool],
    grace_seconds: Optional[float] = None,
    force_after_seconds: Optional[float] = None,
    poll_seconds: Optional[float] = None,
) -> Optional[str]:
    """Watch an approval until it needs a push or no longer does.

    Returns "away" once nobody has been able to see the page for
    *grace_seconds* in a row, "overdue" once it is still pending
    *force_after_seconds* after the start (None: never), or None as soon as
    ``still_pending()`` is False (answered, auto-denied, run over)."""
    grace = (
        float(APPROVAL_WEBHOOK_GRACE_SECONDS)
        if grace_seconds is None
        else max(0.0, float(grace_seconds))
    )
    force_after = (
        math.inf if force_after_seconds is None else max(0.0, float(force_after_seconds))
    )
    poll = max(POLL_SECONDS if poll_seconds is None else poll_seconds, 0.01)
    loop = asyncio.get_running_loop()
    started = loop.time()
    away_since = None
    while True:
        if not still_pending():
            return None
        now = loop.time()
        if tab_presence(user_id, session_id) == AWAY:
            if away_since is None:
                away_since = now
            if now - away_since >= grace:
                return "away"
        else:
            away_since = None
        if now - started >= force_after:
            return "overdue"
        wake = started + force_after
        if away_since is not None:
            wake = min(wake, away_since + grace)
        await asyncio.sleep(max(0.01, min(poll, wake - now)))


def _webhook_url(user_id: str, log_tag: str) -> Optional[str]:
    try:
        return Users.get_user_webhook_url_by_id(user_id) or None
    except Exception as e:
        log.warning(f"{log_tag} webhook skipped: cannot read the webhook url: {e}")
        return None


# Replies asked from Telegram (a reply to a push, routers/remote.py): Hermes sends the
# answer back there itself, so the away push would say it twice. message id -> until.
_ANSWERED_ELSEWHERE: dict = {}
_ANSWERED_ELSEWHERE_TTL_SECONDS = 6 * 3600


def answered_elsewhere(message_id: Optional[str]) -> None:
    """The reply *message_id* is delivered to where it was asked: no away push for it."""
    if not message_id:
        return
    now = time.time()
    for key, until in list(_ANSWERED_ELSEWHERE.items()):
        if until <= now:
            _ANSWERED_ELSEWHERE.pop(key, None)
    _ANSWERED_ELSEWHERE[message_id] = now + _ANSWERED_ELSEWHERE_TTL_SECONDS


def is_answered_elsewhere(message_id: Optional[str]) -> bool:
    until = _ANSWERED_ELSEWHERE.get(message_id) if message_id else None
    return bool(until and until > time.time())


def _keep(task: asyncio.Task) -> asyncio.Task:
    _PENDING.add(task)
    task.add_done_callback(_PENDING.discard)
    return task


def schedule_away_webhook(
    *,
    user_id: str,
    session_id: Optional[str],
    name: str,
    message: str,
    event_data: dict,
    grace_seconds: Optional[float] = None,
    log_tag: str = "chat",
    media: Optional[list] = None,
    message_id: Optional[str] = None,
) -> Optional[asyncio.Task]:
    """Post *message* to the user's notification webhook unless a tab shows it
    (see wait_for_live_tab: someone on the page, or back within the grace).

    *media*: files a Telegram webhook gets after the message (see post_webhook).
    *message_id*: the reply pushed; one asked from Telegram is not pushed
    (:func:`answered_elsewhere`).
    Returns the background task, or None when the user has no webhook. Must be
    called from a running event loop; it never raises for delivery problems.
    """
    if is_answered_elsewhere(message_id):
        log.info(f"{log_tag} webhook skipped: the reply goes back to where it was asked")
        return None
    webhook_url = _webhook_url(user_id, log_tag)
    if not webhook_url:
        return None

    async def _push():
        try:
            if await wait_for_live_tab(
                user_id, session_id, grace_seconds=grace_seconds
            ):
                log.info(f"{log_tag} webhook skipped: a tab of user {user_id} shows it")
                return
            log.info(
                f"{log_tag} webhook: nobody has the page on screen, posting "
                f"({describe_tabs(user_id, session_id)})"
            )
            await asyncio.to_thread(
                post_webhook, name, webhook_url, message, event_data, media
            )
        except Exception as e:
            log.warning(f"{log_tag} webhook failed: {e}")

    return _keep(asyncio.create_task(_push()))


def _claim_once(key: Optional[str]) -> bool:
    """False when *key* was pushed already; True (and remembered) otherwise."""
    if not key:
        return True
    now = time.time()
    for old, at in list(_PUSHED_ONCE.items()):
        if now - at > _PUSHED_ONCE_TTL_SECONDS:
            _PUSHED_ONCE.pop(old, None)
    if key in _PUSHED_ONCE:
        return False
    _PUSHED_ONCE[key] = now
    return True


def schedule_approval_webhook(
    *,
    user_id: str,
    session_id: Optional[str],
    name: str,
    compose: Callable[[], tuple],
    still_pending: Callable[[], bool],
    grace_seconds: Optional[float] = None,
    force_after_seconds: Optional[float] = None,
    once_key: Optional[str] = None,
    log_tag: str = "approval",
) -> Optional[asyncio.Task]:
    """Push a pending approval to the user's notification webhook when nobody
    can see the page, or when it has waited *force_after_seconds* unanswered
    (see wait_for_approval_push). At most one push; none once it is answered.

    ``compose()`` -> (message, event_data), called when the push goes out, so
    the text can say how long is left. *once_key* names the approval: a second
    schedule for the same key never pushes again. Returns the background task,
    or None when the user has no webhook; never raises for delivery problems.
    """
    webhook_url = _webhook_url(user_id, log_tag)
    if not webhook_url:
        return None

    async def _push():
        try:
            reason = await wait_for_approval_push(
                user_id,
                session_id,
                still_pending=still_pending,
                grace_seconds=grace_seconds,
                force_after_seconds=force_after_seconds,
            )
            if reason is None:
                log.info(f"{log_tag} webhook skipped: answered before a push was due")
                return
            if not _claim_once(once_key):
                log.info(f"{log_tag} webhook skipped: this approval was pushed already")
                return
            message, event_data = compose()
            log.info(
                f"{log_tag} webhook: posting ({reason}; "
                f"{describe_tabs(user_id, session_id)})"
            )
            await asyncio.to_thread(
                post_webhook, name, webhook_url, message, event_data, None
            )
        except Exception as e:
            log.warning(f"{log_tag} webhook failed: {e}")

    return _keep(asyncio.create_task(_push()))
