"""Presence: when a finished reply or a pending approval goes to the notification
webhook. A tab is a registered socket or the requesting session still connected;
it counts as someone looking while the browser shows it (or it never said), or
for a short grace after it was hidden. A reply push waits a grace window for a
reconnecting tab; an approval is also pushed once it has waited too long; a push
never raises."""

import asyncio
import time
from unittest.mock import MagicMock

import pytest

from open_webui.socket import main as socket_main
from open_webui.utils import presence


class _Manager:
    def __init__(self, connected=()):
        self.connected = set(connected)

    def is_connected(self, sid, namespace):
        assert namespace == "/"
        return sid in self.connected


def _presence(monkeypatch, *, registered=None, connected=(), visibility=None):
    """registered: user id -> socket ids; visibility: socket id -> record."""
    registered = {} if registered is None else registered
    visibility = {} if visibility is None else visibility
    monkeypatch.setattr(
        presence,
        "get_session_ids_by_user_id",
        lambda uid: list(registered.get(uid, [])),
    )
    monkeypatch.setattr(presence, "get_tab_visibility", lambda sid: visibility.get(sid))
    monkeypatch.setattr(presence, "sio", MagicMock(manager=_Manager(connected)))
    return registered, visibility


def _hidden(seconds_ago):
    return {"visible": False, "since": time.time() - seconds_ago}


VISIBLE = {"visible": True, "since": 0}


# --- who counts as looking -------------------------------------------------


def test_registered_socket_or_requesting_session_counts_as_a_tab(monkeypatch):
    _presence(monkeypatch, registered={"u1": ["s1"]}, connected={"sid-unregistered"})
    assert presence.has_live_tab("u1")
    # A tab that reconnected with a stale handshake token: streaming, unregistered.
    assert presence.has_live_tab("u2", "sid-unregistered")
    assert not presence.has_live_tab("u2", "sid-gone")
    assert not presence.has_live_tab("u2")
    assert not presence.has_live_tab(None, None)


def test_a_tab_that_never_reported_counts_as_visible(monkeypatch):
    # An older cached frontend or another client: unknown is never "away".
    _presence(monkeypatch, registered={"u1": ["s1"]})
    assert presence.tab_presence("u1") == presence.SEEN
    assert presence.has_live_tab("u1")


def test_tabs_hidden_past_the_grace_are_nobody(monkeypatch):
    _presence(
        monkeypatch,
        registered={"u1": ["s1", "s2"]},
        visibility={"s1": _hidden(600), "s2": _hidden(120)},
    )
    assert presence.tab_presence("u1") == presence.AWAY
    assert not presence.has_live_tab("u1")


def test_a_tab_hidden_a_moment_ago_still_counts(monkeypatch):
    _presence(monkeypatch, registered={"u1": ["s1"]}, visibility={"s1": _hidden(5)})
    assert presence.tab_presence("u1") == presence.LEAVING
    assert presence.has_live_tab("u1")


def test_one_visible_tab_is_enough(monkeypatch):
    _presence(
        monkeypatch,
        registered={"u1": ["s1", "s2"]},
        visibility={"s1": _hidden(600), "s2": VISIBLE},
    )
    assert presence.tab_presence("u1") == presence.SEEN


def test_the_requesting_session_follows_its_visibility_too(monkeypatch):
    _, visibility = _presence(
        monkeypatch, connected={"sid-req"}, visibility={"sid-req": _hidden(600)}
    )
    assert not presence.has_live_tab("u2", "sid-req")
    visibility["sid-req"] = _hidden(3)
    assert presence.has_live_tab("u2", "sid-req")
    visibility["sid-req"] = VISIBLE
    assert presence.tab_presence("u2", "sid-req") == presence.SEEN


def test_a_tab_hidden_after_the_moment_was_on_screen_then(monkeypatch):
    _presence(monkeypatch, registered={"u1": ["s1"]}, visibility={"s1": _hidden(1)})
    assert presence.tab_presence("u1", seen_since=time.time() - 10) == presence.SEEN
    assert presence.tab_presence("u1", seen_since=time.time()) == presence.LEAVING


def test_manager_and_visibility_errors_never_read_as_away_wrongly(monkeypatch):
    broken = MagicMock()
    broken.manager.is_connected.side_effect = RuntimeError("boom")
    monkeypatch.setattr(presence, "get_session_ids_by_user_id", lambda uid: [])
    monkeypatch.setattr(presence, "sio", broken)
    assert not presence.has_live_tab("u1", "sid")

    def lookup_boom(sid):
        raise RuntimeError("redis down")

    monkeypatch.setattr(presence, "get_session_ids_by_user_id", lambda uid: ["s1"])
    monkeypatch.setattr(presence, "get_tab_visibility", lookup_boom)
    # A registered tab whose report cannot be read is someone looking.
    assert presence.has_live_tab("u1")


# --- the socket side of the reports ----------------------------------------


@pytest.fixture
def socket_pools(monkeypatch):
    session_pool, user_pool, visibility = {}, {}, {}
    monkeypatch.setattr(socket_main, "SESSION_POOL", session_pool)
    monkeypatch.setattr(socket_main, "USER_POOL", user_pool)
    monkeypatch.setattr(socket_main, "TAB_VISIBILITY", visibility)
    emitted = []

    async def emit(*args, **kwargs):
        emitted.append(args)

    monkeypatch.setattr(socket_main.sio, "emit", emit)
    return session_pool, user_pool, visibility


def test_reports_are_kept_per_socket_and_cleared_on_disconnect(monkeypatch, socket_pools):
    session_pool, user_pool, visibility = socket_pools
    user = MagicMock(id="u1")
    user.model_dump.return_value = {"id": "u1", "name": "U"}
    monkeypatch.setattr(socket_main, "decode_token", lambda token: {"id": "u1"})
    monkeypatch.setattr(socket_main.Users, "get_user_by_id", lambda uid: user)

    async def scenario():
        # The handshake carries the state of a tab hidden for two minutes.
        await socket_main.connect(
            "s1", {}, {"token": "t", "visibility": {"visible": False, "hidden_ms": 120000}}
        )
        assert user_pool == {"u1": ["s1"]}
        assert visibility["s1"]["visible"] is False
        assert 115 <= time.time() - visibility["s1"]["since"] <= 125

        await socket_main.presence_visibility("s1", {"visible": True, "hidden_ms": 0})
        assert visibility["s1"]["visible"] is True

        # An unregistered (stale-token) socket reports too: the requesting tab.
        await socket_main.connect("s2", {}, {"visibility": {"visible": True}})
        assert "s2" in visibility and "s2" not in session_pool

        await socket_main.disconnect("s1")
        await socket_main.disconnect("s2")
        assert visibility == {}
        assert user_pool == {}

    asyncio.run(scenario())


def test_malformed_reports_are_ignored_and_durations_capped(socket_pools):
    _, _, visibility = socket_pools
    socket_main.record_tab_visibility("s1", None)
    socket_main.record_tab_visibility("s1", {"visible": "yes"})
    socket_main.record_tab_visibility("s1", "hidden")
    assert visibility == {}
    socket_main.record_tab_visibility("s1", {"visible": False, "hidden_ms": "junk"})
    assert time.time() - visibility["s1"]["since"] < 5
    socket_main.record_tab_visibility("s1", {"visible": False, "hidden_ms": -5})
    assert time.time() - visibility["s1"]["since"] < 5
    socket_main.record_tab_visibility("s1", {"visible": False, "hidden_ms": 10**15})
    assert (
        time.time() - visibility["s1"]["since"]
        <= socket_main.MAX_REPORTED_HIDDEN_SECONDS + 5
    )
    socket_main.forget_tab_visibility("s1")
    socket_main.forget_tab_visibility("s1")  # twice: no error
    assert visibility == {}


# --- waiting for a tab -------------------------------------------------------


def test_wait_returns_at_once_for_a_live_tab_and_gives_up_after_the_grace(monkeypatch):
    _presence(monkeypatch, registered={"u1": ["s1"]})
    assert asyncio.run(
        presence.wait_for_live_tab("u1", grace_seconds=5, poll_seconds=0.01)
    )

    async def timed():
        loop = asyncio.get_running_loop()
        started = loop.time()
        ok = await presence.wait_for_live_tab(
            "u2", "sid", grace_seconds=0.05, poll_seconds=0.01
        )
        return ok, loop.time() - started

    ok, elapsed = asyncio.run(timed())
    assert ok is False
    assert elapsed < 1.0
    assert asyncio.run(presence.wait_for_live_tab("u2", grace_seconds=0)) is False


def test_wait_sees_a_tab_that_reconnects_inside_the_grace(monkeypatch):
    registered, _ = _presence(monkeypatch)

    async def scenario():
        async def come_back():
            await asyncio.sleep(0.03)
            registered["u1"] = ["s1"]

        asyncio.create_task(come_back())
        return await presence.wait_for_live_tab(
            "u1", grace_seconds=2, poll_seconds=0.01
        )

    assert asyncio.run(scenario()) is True


def test_wait_holds_while_a_tab_was_just_hidden_and_takes_it_coming_back(monkeypatch):
    monkeypatch.setattr(presence, "HIDDEN_TAB_GRACE_SECONDS", 5)
    _, visibility = _presence(
        monkeypatch, registered={"u1": ["s1"]}, visibility={"s1": _hidden(1)}
    )

    async def scenario():
        async def come_back():
            await asyncio.sleep(0.1)
            visibility["s1"] = VISIBLE

        asyncio.create_task(come_back())
        # The reconnect grace alone (0) would have pushed at once.
        return await presence.wait_for_live_tab(
            "u1", grace_seconds=0, poll_seconds=0.01
        )

    assert asyncio.run(scenario()) is True


def test_wait_gives_up_when_the_hidden_tab_runs_out_of_grace(monkeypatch):
    monkeypatch.setattr(presence, "HIDDEN_TAB_GRACE_SECONDS", 0.3)
    _presence(monkeypatch, registered={"u1": ["s1"]}, visibility={"s1": _hidden(0.1)})

    async def timed():
        loop = asyncio.get_running_loop()
        started = loop.time()
        ok = await presence.wait_for_live_tab("u1", grace_seconds=0, poll_seconds=0.01)
        return ok, loop.time() - started

    ok, elapsed = asyncio.run(timed())
    assert ok is False
    assert 0.1 <= elapsed < 1.5


# --- the reply push ----------------------------------------------------------


TELEGRAM = "https://api.telegram.org/botX/sendMessage?chat_id=1"


def _schedule(monkeypatch, *, url=TELEGRAM, grace=0.05):
    posts = []
    monkeypatch.setattr(presence.Users, "get_user_webhook_url_by_id", lambda uid: url)
    monkeypatch.setattr(presence, "post_webhook", lambda *a: posts.append(a) or True)

    async def run():
        task = presence.schedule_away_webhook(
            user_id="u1",
            session_id="sid",
            name="HaloWebUI",
            message="m",
            event_data={"action": "chat"},
            grace_seconds=grace,
            log_tag="test",
        )
        if task is not None:
            await task
        return task

    return run, posts


def test_away_user_gets_the_webhook_after_the_grace(monkeypatch):
    _presence(monkeypatch)
    run, posts = _schedule(monkeypatch)
    assert asyncio.run(run()) is not None
    assert posts == [("HaloWebUI", TELEGRAM, "m", {"action": "chat"}, None)]


def test_connected_tab_suppresses_the_webhook(monkeypatch):
    _presence(monkeypatch, connected={"sid"})
    run, posts = _schedule(monkeypatch)
    asyncio.run(run())
    assert posts == []


def test_every_tab_hidden_past_the_grace_gets_the_webhook(monkeypatch):
    # The desktop tab left open in a background window: connected, not looked at.
    _presence(
        monkeypatch,
        registered={"u1": ["s1", "s2"]},
        connected={"sid"},
        visibility={"s1": _hidden(300), "s2": _hidden(90), "sid": _hidden(300)},
    )
    run, posts = _schedule(monkeypatch)
    asyncio.run(run())
    assert len(posts) == 1


def test_a_tab_hidden_just_now_that_comes_back_gets_no_webhook(monkeypatch):
    monkeypatch.setattr(presence, "HIDDEN_TAB_GRACE_SECONDS", 5)
    monkeypatch.setattr(presence, "POLL_SECONDS", 0.01)
    _, visibility = _presence(
        monkeypatch, registered={"u1": ["s1"]}, visibility={"s1": _hidden(2)}
    )
    run, posts = _schedule(monkeypatch, grace=0.05)

    async def scenario():
        async def come_back():
            await asyncio.sleep(0.15)
            visibility["s1"] = VISIBLE

        asyncio.create_task(come_back())
        await run()

    asyncio.run(scenario())
    assert posts == []


def test_one_visible_and_one_hidden_tab_gets_no_webhook(monkeypatch):
    _presence(
        monkeypatch,
        registered={"u1": ["s1", "s2"]},
        visibility={"s1": _hidden(600), "s2": VISIBLE},
    )
    run, posts = _schedule(monkeypatch)
    asyncio.run(run())
    assert posts == []


def test_no_webhook_url_schedules_nothing(monkeypatch):
    _presence(monkeypatch)
    run, posts = _schedule(monkeypatch, url=None)
    assert asyncio.run(run()) is None
    assert posts == []


def test_webhook_errors_never_escape(monkeypatch):
    _presence(monkeypatch)
    monkeypatch.setattr(
        presence.Users,
        "get_user_webhook_url_by_id",
        lambda uid: "https://hooks.example/x",
    )

    def boom(*a):
        raise RuntimeError("down")

    monkeypatch.setattr(presence, "post_webhook", boom)

    async def run():
        await presence.schedule_away_webhook(
            user_id="u1",
            session_id=None,
            name="n",
            message="m",
            event_data={},
            grace_seconds=0,
        )

    asyncio.run(run())

    def lookup_boom(uid):
        raise RuntimeError("db down")

    monkeypatch.setattr(presence.Users, "get_user_webhook_url_by_id", lookup_boom)

    async def run_lookup():
        return presence.schedule_away_webhook(
            user_id="u1", session_id=None, name="n", message="m", event_data={}
        )

    assert asyncio.run(run_lookup()) is None


# --- the approval push ---------------------------------------------------------


@pytest.fixture
def approval_push(monkeypatch):
    posts = []
    composed = []
    monkeypatch.setattr(
        presence.Users, "get_user_webhook_url_by_id", lambda uid: TELEGRAM
    )
    monkeypatch.setattr(presence, "post_webhook", lambda *a: posts.append(a) or True)
    monkeypatch.setattr(presence, "POLL_SECONDS", 0.01)
    monkeypatch.setattr(presence, "_PUSHED_ONCE", {})

    def compose():
        composed.append(time.time())
        return f"msg {len(composed)}", {"action": "approval"}

    def schedule(*, still_pending, grace=0.05, force_after=0.2, once_key="run-1:req-1"):
        return presence.schedule_approval_webhook(
            user_id="u1",
            session_id="sid",
            name="HaloWebUI",
            compose=compose,
            still_pending=still_pending,
            grace_seconds=grace,
            force_after_seconds=force_after,
            once_key=once_key,
            log_tag="test approval",
        )

    return schedule, posts, composed


def test_an_approval_left_unanswered_is_pushed_once_even_with_a_tab_on_screen(
    monkeypatch, approval_push
):
    schedule, posts, composed = approval_push
    _presence(monkeypatch, registered={"u1": ["s1"]}, visibility={"s1": VISIBLE})

    async def scenario():
        loop = asyncio.get_running_loop()
        started = loop.time()
        await schedule(still_pending=lambda: True)
        elapsed = loop.time() - started
        # Asked again for the same approval (a dropped stream, then polling): no second push.
        await schedule(still_pending=lambda: True)
        return elapsed

    elapsed = asyncio.run(scenario())
    assert 0.2 <= elapsed < 1.5
    assert len(posts) == 1
    assert posts[0] == ("HaloWebUI", TELEGRAM, "msg 1", {"action": "approval"}, None)
    assert len(composed) == 1  # the text is made when it is sent


def test_an_approval_answered_in_time_is_never_pushed(monkeypatch, approval_push):
    schedule, posts, composed = approval_push
    _presence(monkeypatch, registered={"u1": ["s1"]}, visibility={"s1": VISIBLE})
    pending = {"value": True}

    async def scenario():
        async def answer():
            await asyncio.sleep(0.05)
            pending["value"] = False

        asyncio.create_task(answer())
        await schedule(still_pending=lambda: pending["value"], force_after=0.3)

    asyncio.run(scenario())
    assert posts == [] and composed == []


def test_an_approval_with_nobody_there_is_pushed_once_not_again_when_overdue(
    monkeypatch, approval_push
):
    schedule, posts, _ = approval_push
    _presence(monkeypatch, registered={"u1": ["s1"]}, visibility={"s1": _hidden(600)})

    async def scenario():
        loop = asyncio.get_running_loop()
        started = loop.time()
        await schedule(still_pending=lambda: True, grace=0.02, force_after=0.5)
        return loop.time() - started

    elapsed = asyncio.run(scenario())
    assert elapsed < 0.4  # pushed for being away, well before it was overdue
    assert len(posts) == 1


def test_an_approval_answered_while_away_is_not_pushed(monkeypatch, approval_push):
    schedule, posts, _ = approval_push
    _presence(monkeypatch)  # no tab at all, but the approval is already answered

    async def scenario():
        await schedule(still_pending=lambda: False)

    asyncio.run(scenario())
    assert posts == []


def test_approval_push_errors_never_escape(monkeypatch, approval_push):
    schedule, posts, _ = approval_push
    _presence(monkeypatch)

    def boom():
        raise RuntimeError("registry gone")

    async def scenario():
        await schedule(still_pending=boom)

    asyncio.run(scenario())
    assert posts == []
