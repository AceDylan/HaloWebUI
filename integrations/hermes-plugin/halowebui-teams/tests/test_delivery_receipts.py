"""Gateway message receipts. Real handlers and temporary receipt stores, no network or live models."""
import asyncio
import time
from contextlib import nullcontext
from types import SimpleNamespace as NS

import pytest

from test_remote import OWNER, QQ_USER, TG_USER, remote  # noqa: F401 — shared offline adapter fixture


@pytest.mark.parametrize("rejected", [True, False], ids=["explicit-reject", "lost-receipt"])
def test_segmented_notice_after_partial_send(tmp_path, monkeypatch, rejected):
    from halowebui_teams import tg

    monkeypatch.setenv("HALO_TEAMS_TG_STORE", str(tmp_path / "messages.json"))
    monkeypatch.setattr(tg, "markup", lambda buttons: buttons)
    seen = []
    class BadRequest(Exception):
        pass

    async def send_message(**kw):
        seen.append(kw["text"])
        if len(seen) == 2:
            raise (BadRequest() if rejected else TimeoutError())
        return NS(message_id=len(seen))

    monkeypatch.setitem(tg._state, "app", NS(bot=NS(send_message=send_message)))
    text = "a" * 3100 + "\n" + "b" * 3100
    chunks = tg.split_html(text)
    assert len(chunks) == 2
    def replay():
        return asyncio.run(tg.asend("777", text, delivery_key="task:result:1"))
    assert replay() is None and seen == chunks
    if rejected:
        assert replay() == replay() == 3 and seen == [*chunks, chunks[1]]
        tg.remember_message("777", 3, {"kind": "done"})
        assert tg.lookup("777", 1)["kind"] == tg.lookup("777", 3)["kind"] == "done"
    else:
        assert replay() is None and seen == chunks
        clock = tg.notice_receipts.time.time() + 3600  # waiting cannot confirm rejection
        monkeypatch.setattr(tg.notice_receipts, "time", NS(time=lambda: clock))
        assert replay() is None and seen == chunks


def test_a_notice_reworded_between_its_parts_goes_out_whole(tmp_path):
    from halowebui_teams import notice_receipts as receipts

    store = tmp_path / "messages.json"
    assert receipts.reserve(store, "k", ["a", "b"]) == ("send", [])
    receipts.record(store, "k", [1], ["a", "b"], "ready")
    assert receipts.reserve(store, "k", ["a", "b"]) == ("send", [1])
    receipts.record(store, "k", [1], ["a", "b"], "ready")
    assert receipts.reserve(store, "k", ["A", "b"]) == ("send", [])


def test_superseded_plan_is_not_sent_but_current_receipt_has_its_revision(monkeypatch):
    from halowebui_teams import tg, notify, link

    monkeypatch.setattr(notify, "_own_telegram_origin", lambda *_: True)
    monkeypatch.setattr(notify, "plan_message", lambda *_: ("plan", []))
    monkeypatch.setattr(tg, "ready", lambda: True)
    monkeypatch.setattr(link, "get", lambda *_: {"status": "plan_ready", "plan_revision": "new"})
    sent, saved = [], []
    monkeypatch.setattr(tg, "send", lambda *args, **kw: sent.append(kw) or 11)
    monkeypatch.setattr(tg, "remember_message", lambda chat, mid, entry: saved.append(entry))
    post = lambda version: notify.plan_notice("me", "plan_ready", {"id": "team", "plan_revision": version}, {"chat_id": "1"})
    assert post("old")["sent"] is False and not sent and not saved
    assert post("new") == {"sent": True, "message_id": 11, "revision": "new"}
    assert "new" in sent[0]["delivery_key"] and saved[0]["plan_revision"] == "new"


@pytest.mark.parametrize("case", ["attempt", "run", "waiting", "ended"])
def test_stale_bot_reply_cannot_append_note_or_restart(pkg, monkeypatch, case):
    teams = pkg.teams
    row = NS(id="task", status="blocked", block_kind="needs_input", last_failure_error="", consecutive_failures=0)
    run = NS(id="new", metadata={})
    changes = []
    board = {"state": "running" if case != "ended" else "completed", "tasks": {"task": {}}}
    monkeypatch.setattr(teams, "_require_team", lambda *a: ("board", board))
    monkeypatch.setattr(teams, "board_conn", lambda slug: nullcontext(None))
    monkeypatch.setattr(teams, "kb", lambda: NS(get_task=lambda *a: row, list_runs=lambda *a: [run],
                                                  add_comment=lambda *a: changes.append("note")))
    monkeypatch.setattr(teams, "retry", lambda *a, **kw: changes.append("retry"))
    expected = {"task": "task", "attempt": 1, "kind": "ask", "run_id": "new"}
    if case == "attempt":
        expected["attempt"] = 0
    elif case == "run":
        expected["run_id"] = "old"
    elif case == "waiting":
        row.status = "ready"
    with pytest.raises(teams.TeamError) as exc:
        teams.post_message("team", "task", "old answer", author_name="user", owner="me", expected=expected)
    assert exc.value.status == 409 and not changes

def test_board_delivers_independent_notice_past_an_unknown_one(tmp_path, monkeypatch):
    from halowebui_teams import notify, teams, tg

    monkeypatch.setenv("HALO_TEAMS_TG_STORE", str(tmp_path / "messages.json"))
    team = {"owner": "me", "team_id": "team1", "state": "running", "notified": []}
    monkeypatch.setattr(notify, "read_team", lambda *_: team)
    monkeypatch.setattr(teams, "snapshot", lambda *_: {})
    monkeypatch.setattr(tg, "ready", lambda: True)
    monkeypatch.setattr(notify, "target_for", lambda *_: {"chat_id": "11"})
    monkeypatch.setattr(notify, "watching", lambda *_: False)
    monkeypatch.setattr(notify, "pending", lambda *_: [(k, "ask", {"id": k}) for k in ("one", "two")])
    monkeypatch.setattr(notify, "ask_message", lambda team, task: (task["id"], []))
    monkeypatch.setattr(notify, "_remember", lambda slug, keys: team["notified"].extend(keys))
    monkeypatch.setattr(notify, "_tick_progress", lambda *_: None)
    monkeypatch.setattr(tg, "markup", lambda *_: None)
    monkeypatch.setattr(tg, "remember_message", lambda *_: None)
    monkeypatch.setattr(tg, "_from_thread", lambda make: asyncio.run(make()))
    delivered = []

    async def send_message(**kw):
        delivered.append(kw["text"])
        if kw["text"] == "one":
            raise TimeoutError()
        return NS(message_id=2)

    monkeypatch.setitem(tg._state, "app", NS(bot=NS(send_message=send_message)))
    notify.tick_board("slug", team)
    now = tg.notice_receipts.time.time() + 7200
    monkeypatch.setattr(tg.notice_receipts, "time", NS(time=lambda: now))
    notify.tick_board("slug", team)
    assert delivered == ["one", "two"]
    assert team["notified"] == ["two"]


def pictured_run(remote, monkeypatch, platform="telegram"):
    job = {"kind": "answer", "id": "pictured", "owner": OWNER, "platform": platform,
           "chat_id": TG_USER if platform == "telegram" else QQ_USER,
           "thread_id": "7", "reply_to": "77", "question": "q", "at": time.time()}
    state = {"status": "done", "text": "result body", "picture": True, "url": "/answer/pictured"}
    remote.remote.put_job(job)
    monkeypatch.setattr(remote.link, "remote_state", lambda *a: state)
    monkeypatch.setattr(remote.link, "remote_picture", lambda *a: b"png")
    return job, state, remote.remote._state["adapters"][platform]


@pytest.mark.parametrize("platform", ["telegram", "qqbot"])
def test_pictured_result_retries_only_explicitly_rejected_photo(remote, monkeypatch, platform):
    job, _, adapter = pictured_run(remote, monkeypatch, platform)
    photos = []

    async def send_image_file(chat, path, caption=None, metadata=None):
        photos.append((chat, metadata))
        if len(photos) == 1:
            return NS(success=False, status_code=429)
        return NS(success=True)

    monkeypatch.setattr(adapter, "send_image_file", send_image_file)
    remote.remote.tick()
    assert remote.remote.jobs()["answer:pictured"]["result_delivery"]
    # Simulate another gateway tick loading the JSON + SQLite receipts from disk.
    remote.remote.tick()
    assert len(remote.sent) == 1 and len(photos) == 2 and not remote.remote.jobs()
    assert photos[0] == photos[1] == (job["chat_id"], {"thread_id": "7"})
    # Even if the original inbound command was redelivered after success.
    remote.remote.put_job(job)
    remote.remote.tick()
    assert len(remote.sent) == 1 and len(photos) == 2 and not remote.remote.jobs()


@pytest.mark.parametrize("part", ["photo", "text"])
def test_ambiguous_picture_delivery_is_not_replayed_even_later(remote, monkeypatch, part):
    job, state, adapter = pictured_run(remote, monkeypatch)
    calls = []

    async def lost(*a, **kw):
        calls.append(part)
        if part == "photo":
            return NS(success=False, error="network error")  # adapter cannot prove rejection
        raise TimeoutError()

    monkeypatch.setattr(adapter, "send_image_file" if part == "photo" else "send", lost)
    remote.remote.tick()
    assert "发送回执尚未确认" in remote.remote.usage_text(job["platform"], job["chat_id"])
    remote.remote.tick()
    assert calls == [part] and len(remote.sent) == int(part == "photo")
    state["status"] = "gone"
    remote.remote.tick()
    assert calls == [part] and not remote.remote.jobs()


def test_picture_fetch_failure_and_stale_job_do_not_resend_text_or_remove_replacement(remote, monkeypatch):
    job, _, _ = pictured_run(remote, monkeypatch)
    calls = []

    def image(*args):
        calls.append(args)
        if len(calls) == 1:
            raise remote.link.HaloError(503, "try later")  # no outbound photo yet
        remote.remote.put_job({**job, "owner": "new-owner", "chat_id": "new-chat"})
        return b"stale"

    monkeypatch.setattr(remote.link, "remote_picture", image)
    remote.remote.tick()
    remote.remote.tick()
    assert len(remote.sent) == 1 and "photo" not in remote.sent[0]
    assert remote.remote.jobs()["answer:pictured"]["owner"] == "new-owner"


def test_missing_picture_or_expired_pending_delivery_clears_silently(remote, monkeypatch):
    job, _, _ = pictured_run(remote, monkeypatch)

    def missing(*a):
        raise remote.link.HaloError(404, "gone")

    monkeypatch.setattr(remote.link, "remote_picture", missing)
    remote.remote.tick()
    assert not remote.remote.jobs() and len(remote.sent) == 1
    remote.remote.put_job({**job, "at": time.time() - 86400, "result_delivery": True})
    remote.remote.tick()
    assert not remote.remote.jobs() and len(remote.sent) == 1
