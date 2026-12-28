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
        assert replay() is None and seen == chunks  # an ambiguous delivery is not repeated right away
        # but what was lost (a question, a result) still has to arrive: once more, later
        clock = tg.notice_receipts.time.time() + tg.notice_receipts.RESEND_AFTER + 1
        monkeypatch.setattr(tg.notice_receipts, "time", NS(time=lambda: clock))
        assert replay() == replay() == 3 and seen == [*chunks, chunks[1]]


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
    monkeypatch.setattr(notify, "ask_message", lambda team, task, waited=0: (task["id"], []))
    monkeypatch.setattr(notify, "_remember", lambda slug, keys: team["notified"].extend(keys))
    monkeypatch.setattr(notify, "update_team", lambda slug, change: change(team))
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
    notify.tick_board("slug", team)
    assert delivered == ["one", "two"]
    start = tg.notice_receipts.time.time()
    for hours in (1, 2):  # sent once more; a second lost answer is final
        monkeypatch.setattr(tg.notice_receipts, "time", NS(time=lambda: start + hours * 3600))
        notify.tick_board("slug", team)
        assert delivered == ["one", "two", "one"]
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
def test_ambiguous_picture_delivery_is_repeated_once_later(remote, monkeypatch, part):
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
    receipts, start = remote.remote.notice_receipts, time.time()
    for hours in (1, 2):
        monkeypatch.setattr(receipts, "time", NS(time=lambda: start + hours * 3600))
        remote.remote.tick()
        assert calls == [part, part] and len(remote.sent) == int(part == "photo")
    state["status"] = "gone"
    remote.remote.tick()
    assert calls == [part, part] and not remote.remote.jobs()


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


@pytest.fixture
def deploy_board(tmp_path, monkeypatch):
    """Real board JSON, tick, callback and segmented SQLite receipts; no Telegram/CI calls."""
    from halowebui_teams import common, notify, teams, tg

    clock = [10_000]
    slug = "halo-deployboard"
    store = tmp_path / "tg.json"
    monkeypatch.setenv("HALO_TEAMS_TG_STORE", str(store))
    monkeypatch.setattr(common, "kb", lambda: NS(board_metadata_path=lambda slug: tmp_path / f"{slug}.json"))
    monkeypatch.setattr(notify, "now", lambda: clock[0])
    monkeypatch.setattr(notify, "target_for", lambda team: {"chat_id": "56", "thread_id": "7"})
    monkeypatch.setattr(notify.link, "team_url", lambda *_: "")
    monkeypatch.setattr(notify.link, "telegram_progress_enabled", lambda: False)
    monkeypatch.setattr(teams, "snapshot", lambda *_: {"team": {"phase": "completed"}, "tasks": []})
    monkeypatch.setattr(tg, "ready", lambda: True)
    monkeypatch.setattr(tg, "markup", lambda *_: None)
    monkeypatch.setattr(tg, "_from_thread", lambda make: asyncio.run(make()))
    sends, outcomes = [], []

    class BadRequest(Exception):
        pass

    async def send_message(**kw):
        assert kw["chat_id"] == 56 and kw["message_thread_id"] == 7
        sends.append(kw["text"])
        outcome = outcomes.pop(0) if outcomes else "ok"
        if outcome == "unknown":
            raise TimeoutError()
        if outcome == "rejected":
            raise BadRequest()
        return NS(message_id=len(sends))

    monkeypatch.setitem(tg._state, "app", NS(bot=NS(send_message=send_message)))
    common.update_team(slug, lambda r: r.update(
        team_id="deploy-board", owner="owner", state="completed", completed_at=clock[0], round=2,
        notified=[], conclusion={"status": "ready"}, auto_deploy=True,
        project={"name": "test", "deploy": {"started_at": clock[0], "status": "running"}}))
    read = lambda: common.read_team(slug)

    def finish(status="succeeded"):
        clock[0] += 1
        common.update_team(slug, lambda r: r["project"]["deploy"].update(status=status, finished_at=clock[0]))
        return notify._deploy_key(read()["project"]["deploy"])

    def receipt(event):
        return tg.notice_receipts.state_for(store, tg.notice_receipts.delivery_key(
            "owner", "deploy-board", "56", "7", event))

    return NS(clock=clock, store=store, sends=sends, outcomes=outcomes, board=read, finish=finish, receipt=receipt,
              callback=lambda: notify.deploy_notice(slug, read()), tick=lambda: notify.tick_board(slug, read()))


@pytest.mark.parametrize("release,state,count", [("ok", "done", 1), ("unknown", "sending", 1),
                                                  ("rejected", "done", 2)])
def test_late_deployment_is_independent_of_an_uncertain_completion(deploy_board, release, state, count):
    from halowebui_teams import notify

    b = deploy_board
    b.tick()  # completion still waiting for the running deployment
    assert not b.sends
    b.clock[0] += notify.DEPLOY_WAIT
    b.outcomes.extend(["unknown", release])
    b.tick()
    assert b.receipt("done:2") == "sending" and not b.board()["notified"]
    key = b.finish()
    b.callback()
    if release != "ok":
        assert key not in b.board()["notified"]
    b.tick()  # retries explicit rejection without requiring a second deploy callback
    b.callback()
    b.tick()
    assert len(b.sends) == count + 1
    assert "· 完成" in b.sends[0] and "推送部署完成" not in b.sends[0]
    assert all("推送部署完成" in msg and "· 完成" not in msg for msg in b.sends[1:])
    assert b.receipt("done:2") == "sending" and b.receipt(key) == state
    assert b.board()["notified"] == ([key] if state == "done" else [])


@pytest.mark.parametrize("outcome", ["ok", "unknown", "rejected"])
def test_early_result_only_in_combined_completion(deploy_board, outcome):
    b = deploy_board
    key = b.finish("failed")
    b.callback()
    assert not b.sends and not b.board()["notified"]  # handing off isn't acceptance
    b.outcomes.append(outcome)
    b.tick()
    b.callback()
    b.tick()
    b.callback()
    assert len(b.sends) == (2 if outcome == "rejected" else 1)
    # one message: the result, whose header already says the release did not go out
    assert all("· 做完了，发布没成功" in msg and "🚀 推送部署失败" in msg for msg in b.sends)
    assert b.receipt(key) is None  # no standalone transport attempt
    assert set(b.board()["notified"]) == (set() if outcome == "unknown" else {"done:2", key})


def test_separate_deploy_not_repeated_in_retry_of_rejected_completion(deploy_board):
    from halowebui_teams import notify

    b = deploy_board
    b.clock[0] += notify.DEPLOY_WAIT
    b.outcomes.append("rejected")
    b.tick()
    assert b.receipt("done:2") == "ready"
    key = b.finish()
    b.callback()
    b.tick()
    assert len(b.sends) == 3
    assert "推送部署完成" in b.sends[1] and "推送部署完成" not in b.sends[2]
    assert set(b.board()["notified"]) == {"done:2", key}


def test_bridge_recovers_late_result_without_archive_callback(deploy_board):
    from halowebui_teams import notify

    b = deploy_board
    b.clock[0] += notify.DEPLOY_WAIT
    b.outcomes.append("unknown")
    b.tick()
    key = b.finish("skipped")
    b.tick()
    assert len(b.sends) == 1  # bounded handoff wait still applies
    b.clock[0] += notify.DEPLOY_NOTICE_WAIT
    b.tick()
    b.callback()
    assert len(b.sends) == 2 and "没有自动发布" in b.sends[-1]
    assert b.board()["notified"] == [key]


def test_fresh_release_on_old_team_retries_without_resending_historical_conclusion(deploy_board):
    from halowebui_teams import notify

    b = deploy_board
    b.clock[0] += notify.RECENT + 60
    key = b.finish()
    b.outcomes.append("rejected")
    b.callback()
    b.tick()
    b.tick()
    assert len(b.sends) == 2 and all("推送部署完成" in text and "· 完成" not in text for text in b.sends)
    assert b.board()["notified"] == [key]


def test_upgrade_does_not_replay_old_unknown_completion_or_backfill_ambiguous_history(deploy_board):
    from halowebui_teams import notice_receipts, notify

    b = deploy_board
    # The old gateway recorded this completion attempt before we stored bundle membership.
    done = notice_receipts.delivery_key("owner", "deploy-board", "56", "7", "done:2")
    assert notice_receipts.reserve(b.store, done, ["old completion"]) == ("send", [])
    key = b.finish()
    b.clock[0] += notify.DEPLOY_NOTICE_WAIT
    b.tick()
    assert not b.sends and not b.board()["notified"]
    b.callback()  # a real handoff for this deployment
    b.tick()
    assert len(b.sends) == 1 and "推送部署完成" in b.sends[0] and "· 完成" not in b.sends[0]
    assert b.receipt("done:2") == "sending" and b.board()["notified"] == [key]
