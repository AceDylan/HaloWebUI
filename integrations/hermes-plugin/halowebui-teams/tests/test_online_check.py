"""上线后核验 (online_check.py): what only the live system can show does not hold the release; once it is out
the release's reviewer looks at it, read-only, and only what is wrong or open reaches the user."""

import json

import pytest

import halowebui_teams.notify as notify
import halowebui_teams.online_check as online
from test_acceptance import LIVE, PASS
import halowebui_teams.acceptance as report
from test_review_loop import _make
from test_work_dispatch import board  # noqa: F401 — the board fixture


@pytest.fixture
def shipped(pkg, board, tmp_path, monkeypatch):
    b = _make(pkg, board)
    items, _ = report.parse({"project": {"branch": "b"}}, {"items": [PASS, LIVE, {**LIVE, "title": "收到推送"}]})
    ago = pkg.common.now() - online.SETTLE - 5
    pkg.common.update_team(b.slug, lambda rec: rec.update({
        "state": "completed", "completed_at": ago, "workspace": str(tmp_path),
        "conclusion": {"status": "ready", "acceptance": {"status": "ready", **report.summarize(items)}},
        "project": {"name": "app", "path": str(tmp_path), "branch": "halo/x",
                    "deploy": {"status": "succeeded", "sha": "a" * 40, "round": rec.get("round") or 0, "finished_at": ago}}}))
    monkeypatch.setenv("HALO_TEAMS_ONLINE_CHECK_SYNC", "1")
    b.sent = []
    monkeypatch.setattr(notify, "online_notice", lambda slug, team: b.sent.append(slug))
    b.runs = []

    def run(answer):
        def _run(team, rows):
            b.runs.append([r["title"] for r in rows])
            if isinstance(answer, Exception):
                raise answer
            return json.dumps({"items": answer}, ensure_ascii=False), "codex"
        monkeypatch.setattr(online, "_run", _run)

    b.answer = run
    b.team = lambda: pkg.common.read_team(b.slug)
    b.acceptance = lambda: b.team()["conclusion"]["acceptance"]
    return b


def test_all_seen_live_is_written_down_and_not_announced(shipped):
    shipped.answer([{"n": 1, "result": "pass", "evidence": "打开了 /export"}, {"n": 2, "result": "pass", "evidence": "日志里有送达"}])
    assert online.tick_board(shipped.slug, shipped.team()) is True
    entry = shipped.acceptance()
    assert shipped.runs == [["线上能打开导出页", "收到推送"]] and shipped.sent == []
    assert entry["counts"] == {"pass": 3, "fail": 0, "unverified": 0} and entry["online"]["status"] == "done"
    assert entry["items"][1]["online"] and "打开了 /export" in entry["items"][1]["evidence"][0]["text"]
    assert online.tick_board(shipped.slug, shipped.team()) is False and len(shipped.runs) == 1  # once


def test_a_failure_there_becomes_a_gap_and_reaches_the_user(shipped):
    shipped.answer([{"n": 1, "result": "fail", "evidence": "404"}, {"n": 2, "result": "pass", "evidence": ""}])
    online.tick_board(shipped.slug, shipped.team())
    entry = shipped.acceptance()
    assert entry["verdict"] == "partial" and entry["gaps"][0]["grade"] == "missing" and "404" in entry["gaps"][0]["detail"]
    assert entry["items"][2]["result"] == "unverified"  # a pass that says nothing about what was seen
    assert (entry["online"]["failed"], entry["online"]["open"]) == (1, 1) and shipped.sent == [shipped.slug]


def test_a_look_that_breaks_off_says_so(shipped):
    shipped.answer(RuntimeError("boom"))
    online.tick_board(shipped.slug, shipped.team())
    assert shipped.acceptance()["online"]["status"] == "failed" and shipped.sent == [shipped.slug]
    assert shipped.acceptance()["items"][1]["grade"] == "after_release"


@pytest.mark.parametrize("change", [
    lambda rec: rec["project"]["deploy"].update(status="failed"),
    lambda rec: rec["project"]["deploy"].update(finished_at=rec["project"]["deploy"]["finished_at"] + online.SETTLE),
    lambda rec: rec["project"]["deploy"].update(finished_at=rec["project"]["deploy"]["finished_at"] - online.WINDOW),
    lambda rec: rec["project"].update(rollback={"status": "succeeded"}),
    lambda rec: rec.update(round=int(rec.get("round") or 0) + 1),
    lambda rec: rec.update(state="running"),
    lambda rec: rec["conclusion"]["acceptance"].update(items=[]),
])
def test_when_there_is_nothing_to_look_at(pkg, shipped, change):
    shipped.answer([])
    pkg.common.update_team(shipped.slug, change)
    assert online.tick_board(shipped.slug, shipped.team()) is False and shipped.runs == []


def test_a_run_cut_off_by_a_restart_is_started_once_more_then_given_up(pkg, shipped):
    shipped.answer([{"n": 1, "result": "pass", "evidence": "ok"}, {"n": 2, "result": "pass", "evidence": "ok"}])
    online._set(shipped.slug, online._release(shipped.team()), status="running", attempts=1)
    assert online.tick_board(shipped.slug, shipped.team()) is True
    online._set(shipped.slug, online._release(shipped.team()), status="running", attempts=online.MAX_ATTEMPTS)
    assert online.tick_board(shipped.slug, shipped.team()) is False
    assert shipped.acceptance()["online"]["status"] == "failed"


def test_the_reviewer_is_told_to_only_look(shipped):
    prompt = online._prompt(shipped.team(), online._open(shipped.team()))
    assert "只读核验" in prompt and "readonly_web.py" in prompt and "2. 收到推送" in prompt


def test_key_unverified_keeps_grade_and_duplicate_titles_match_by_slot(pkg, shipped):
    items, _ = report.parse(
        {"project": {"branch": "b"}},
        {"items": [PASS, {**LIVE, "title": "检查页面", "key": True}, {**LIVE, "title": "检查页面", "key": False}]},
    )
    pkg.common.update_team(
        shipped.slug,
        lambda rec: rec["conclusion"]["acceptance"].update(report.summarize(items)),
    )
    shipped.answer([
        {"n": 1, "result": "unverified", "evidence": "需要真机"},
        {"n": 2, "result": "pass", "evidence": "桌面打开正常"},
    ])
    online.tick_board(shipped.slug, shipped.team())
    entry = shipped.acceptance()
    assert entry["items"][1]["grade"] == "unverified"
    assert entry["items"][2]["result"] == "pass"
    assert entry["verdict"] == "partial"


def test_stale_round_does_not_write_online_checked_event(pkg, shipped, monkeypatch):
    def _run_and_advance(team, rows):
        pkg.common.update_team(shipped.slug, lambda rec: rec.update(round=int(rec.get("round") or 0) + 1))
        return json.dumps({"items": [{"n": 1, "result": "pass", "evidence": "ok"}, {"n": 2, "result": "pass", "evidence": "ok"}]}), "codex"

    events = []
    monkeypatch.setattr(online, "_run", _run_and_advance)
    monkeypatch.setattr(online, "append_event", lambda conn, kind, actor, payload: events.append(payload))
    online.tick_board(shipped.slug, shipped.team())
    assert events == []
    assert shipped.acceptance()["online"]["status"] == "running"


@pytest.mark.parametrize("advance_round", [True, False])
def test_failed_old_check_cannot_poison_new_release(pkg, shipped, monkeypatch, advance_round):
    def broken(team, rows):
        def advance(rec):
            rec["round"] = int(rec.get("round") or 0) + int(advance_round)
            rec["project"]["deploy"].update(round=rec["round"], sha="b" * 40)
            rec["conclusion"]["acceptance"].pop("online")

        pkg.common.update_team(shipped.slug, advance)
        raise RuntimeError("old check timed out")

    monkeypatch.setattr(online, "_run", broken)
    assert online.tick_board(shipped.slug, shipped.team())
    assert "online" not in shipped.acceptance()
    assert shipped.sent == []
    shipped.answer([{"n": n, "result": "pass", "evidence": "ok"} for n in (1, 2)])
    assert online.tick_board(shipped.slug, shipped.team())
    assert shipped.acceptance()["online"]["status"] == "done"
