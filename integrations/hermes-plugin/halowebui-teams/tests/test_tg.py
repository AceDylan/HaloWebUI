"""Telegram link: notices from the bridge loop, /team, buttons and replies (no real Telegram)."""

import asyncio
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

from tg_html import assert_telegram_html

TG_USER = "5550001"
OWNER = "u1"


def _is_done(message):
    """The done notice: 「🟢 <b>标题</b> · 完成」 under its eyebrow."""
    lines = message["text"].split("\n")
    return len(lines) > 1 and lines[0].startswith("<code>TEAM #") and lines[1].startswith("🟢 <b>") \
        and lines[1].endswith("· 完成")


def _kb():
    from hermes_cli import kanban_db

    return kanban_db


@pytest.fixture
def linked(tmp_path, monkeypatch):
    """halo-teams.json linking TG_USER to OWNER, a temp message store, a fake Telegram."""
    import halowebui_teams.link as link
    import halowebui_teams.notify as notify
    import halowebui_teams.tg as telegram

    cfg = tmp_path / "halo-teams.json"
    cfg.write_text(json.dumps({
        "halowebui": {"url": "http://127.0.0.1:9", "public_url": "https://halo.example"},
        "telegram": {"owners": {TG_USER: OWNER}},
    }))
    monkeypatch.setenv("HALO_TEAMS_LINK_FILE", str(cfg))
    monkeypatch.setenv("HALO_TEAMS_TG_STORE", str(tmp_path / "tg.json"))
    link._cache.update(mtime=None, data={})
    sent = []

    def fake_send(chat_id, text, buttons=None, *, thread_id=None, silent=False, delivery_key=None):
        sent.append({"chat": str(chat_id), "text": text, "buttons": buttons or [], "silent": silent})
        return 1000 + len(sent)

    async def fake_asend(chat_id, text, buttons=None, *, thread_id=None, reply_to=None):
        sent.append({"chat": str(chat_id), "text": text, "buttons": buttons or [], "reply_to": reply_to})
        return 2000 + len(sent)

    def fake_send_photo(chat_id, path, caption="", *, thread_id=None, reply_to=None):
        sent.append({"chat": str(chat_id), "photo": str(path), "text": caption, "buttons": [], "reply_to": reply_to})
        return 1000 + len(sent)

    monkeypatch.setattr(telegram, "ready", lambda: True)
    monkeypatch.setattr(telegram, "send", fake_send)
    monkeypatch.setattr(telegram, "edit", lambda *_: "ok")
    monkeypatch.setattr(telegram, "send_photo", fake_send_photo)
    monkeypatch.setattr(telegram, "asend", fake_asend)
    notify._seen.clear()
    return SimpleNamespace(link=link, notify=notify, telegram=telegram, sent=sent, cfg=cfg)


def _create(pkg, team_id, plan_dict, origin=None):
    plan, errors = pkg.plan.validate_plan(plan_dict)
    assert not errors
    return pkg.teams.create_team(team_id, plan, owner=OWNER, goal="做一个小工具", origin=origin)


def _tick(pkg, team_id, linked):
    slug = pkg.common.board_slug(team_id)
    linked.notify.tick_board(slug, pkg.common.read_team(slug))


def _buttons(message):
    return [spec for row in message["buttons"] for _label, spec in row]


def test_first_look_records_without_sending_then_new_failure_notifies_once(pkg, team_id, plan_dict, linked):
    first = _create(pkg, team_id, plan_dict, origin={"platform": "telegram", "chat_id": TG_USER, "user_id": TG_USER})
    _tick(pkg, team_id, linked)
    assert linked.sent == []
    slug = pkg.common.board_slug(team_id)
    t2 = first["tasks"]["T2"]
    with pkg.common.board_conn(slug) as conn:
        _kb().claim_task(conn, t2, claimer="w")
        _kb().block_task(conn, t2, reason="编译失败：缺少 <依赖>")
    _tick(pkg, team_id, linked)
    _tick(pkg, team_id, linked)
    assert len(linked.sent) == 1
    msg = linked.sent[0]
    assert msg["chat"] == TG_USER
    assert "frontend-dev" in msg["text"] and "&lt;依赖&gt;" in msg["text"]  # escaped for HTML
    assert f"cb:rt:{team_id}:{t2}" in _buttons(msg)
    assert any(b.startswith("url:https://halo.example/teams/") for b in _buttons(msg))
    entry = linked.telegram.lookup(TG_USER, 1001)
    assert entry["kind"] == "fail" and entry["task"] == t2 and entry["team"] == team_id


def test_open_page_suppresses_the_notice_and_counts_it_as_given(pkg, team_id, plan_dict, linked):
    first = _create(pkg, team_id, plan_dict, origin={"platform": "telegram", "chat_id": TG_USER, "user_id": TG_USER})
    _tick(pkg, team_id, linked)
    slug = pkg.common.board_slug(team_id)
    with pkg.common.board_conn(slug) as conn:
        _kb().claim_task(conn, first["tasks"]["T1"], claimer="w")
        _kb().block_task(conn, first["tasks"]["T1"], reason="需要账号")
    linked.notify.mark_seen(team_id)
    _tick(pkg, team_id, linked)
    linked.notify._seen.clear()
    _tick(pkg, team_id, linked)
    assert linked.sent == []


def test_web_team_goes_to_the_owners_chat_unless_turned_off(pkg, team_id, plan_dict, linked):
    import uuid

    assert linked.notify.target_for({"owner": OWNER}) == {"chat_id": TG_USER}
    assert linked.notify.target_for({"owner": "someone-else"}) is None
    linked.cfg.write_text(json.dumps({"telegram": {"owners": {TG_USER: OWNER}, "notify_web_teams": False}}))
    os.utime(linked.cfg, (1, 1))  # a different mtime: the settings are read again
    assert linked.notify.target_for({"owner": OWNER}) is None
    origin = {"platform": "telegram", "chat_id": "-100", "thread_id": "7", "user_id": TG_USER}
    assert linked.notify.target_for({"origin": origin, "owner": OWNER}) == {"chat_id": "-100", "thread_id": "7"}
    # a chat started by someone not linked to this owner never gets the owner's notices
    assert linked.notify.target_for({"origin": {**origin, "user_id": "999"}, "owner": OWNER}) is None


def test_done_notice_carries_the_conclusion(pkg, team_id, plan_dict, linked):
    first = _create(pkg, team_id, plan_dict)  # started in the browser → owner's chat
    _tick(pkg, team_id, linked)
    slug = pkg.common.board_slug(team_id)
    kb = _kb()
    with pkg.common.board_conn(slug) as conn:
        for key in ("T1", "T2"):
            kb.claim_task(conn, first["tasks"][key], claimer="w")
            kb.complete_task(conn, first["tasks"][key], result="ok", summary="ok")
        kb.recompute_ready(conn)
        kb.claim_task(conn, first["tasks"]["T3"], claimer="w")
        kb.complete_task(conn, first["tasks"]["T3"], result="评审通过", summary="评审通过")
    _tick(pkg, team_id, linked)  # completes; the conclusion is written synchronously in tests
    _tick(pkg, team_id, linked)
    done = [m for m in linked.sent if _is_done(m)]
    assert len(done) == 1
    assert "<code>▰▰▰▰▰▰▰▰▰▰</code> 3/3 个任务" in done[0]["text"]
    assert_telegram_html(done[0]["text"])
    assert any(b.endswith(f"/teams/{team_id}/conclusion") for b in _buttons(done[0]))
    assert f"cb:kb:{team_id}" in _buttons(done[0])  # 存入知识库


def test_done_notice_waits_for_the_picture_and_brings_it(pkg, team_id, plan_dict, linked):
    """The picture is the result's last step: 「完成」 goes out once it is drawn, with it."""
    from pathlib import Path

    import halowebui_teams.illustrate as illustrate

    first = _create(pkg, team_id, plan_dict)
    _tick(pkg, team_id, linked)
    slug = pkg.common.board_slug(team_id)
    kb = _kb()
    with pkg.common.board_conn(slug) as conn:
        for key in ("T1", "T2"):
            kb.claim_task(conn, first["tasks"][key], claimer="w")
            kb.complete_task(conn, first["tasks"][key], result="ok", summary="ok")
        kb.recompute_ready(conn)
        kb.claim_task(conn, first["tasks"]["T3"], claimer="w")
        kb.complete_task(conn, first["tasks"]["T3"], result="评审通过", summary="评审通过")
    pkg.teams.snapshot(team_id)  # completes; the conclusion is written synchronously in tests
    pkg.common.update_team(slug, lambda rec: rec["conclusion"].update(
        illustration={"status": "generating", "started_at": pkg.common.now(), "by": "auto"}))
    _tick(pkg, team_id, linked)
    _tick(pkg, team_id, linked)
    assert not [m for m in linked.sent if _is_done(m)]  # still drawing: not done yet

    team = pkg.common.read_team(slug)
    picture = Path(team["workspace"]) / "images" / "result-1.png"
    picture.parent.mkdir(parents=True, exist_ok=True)
    picture.write_bytes(b"\x89PNG fake")
    entry = {"status": "ready", "path": "images/result-1.png", "prompt_path": "images/result-1.prompt.md",
             "template": "手绘万能图", "title": "结果", "by": "auto"}
    conclusion_file = pkg.conclusion.conclusion_path(team)
    conclusion_file.write_text(illustrate.place(conclusion_file.read_text(encoding="utf-8"), illustrate.block_for(entry)),
                               encoding="utf-8")
    pkg.common.update_team(slug, lambda rec: rec["conclusion"].update(illustration=entry))
    _tick(pkg, team_id, linked)
    done = [i for i, m in enumerate(linked.sent) if _is_done(m)]
    assert len(done) == 1
    text, photo = linked.sent[done[0]], linked.sent[done[0] + 1]
    assert "[图：" not in text["text"] and "提示词" not in text["text"]  # the picture comes as a picture
    assert photo["photo"] == str(picture.resolve()) and photo["reply_to"] == 1000 + done[0] + 1
    _tick(pkg, team_id, linked)
    assert len([m for m in linked.sent if "photo" in m]) == 1


def test_a_picture_outside_the_workspace_is_not_sent(linked):
    assert linked.notify.picture_of({"workspace": "/tmp", "conclusion": {"illustration": {
        "status": "ready", "path": "../etc/passwd"}}}) is None
    assert linked.notify.picture_of({"workspace": "/tmp", "conclusion": {"illustration": {
        "status": "generating", "path": "x.png"}}}) is None


def test_done_notice_time_runs_until_the_answer_is_checked(linked):
    """A quick answer: 1m55s of tasks + conclusion and check → 「用时 2 分 6 秒」, not 「1 分钟」."""
    team = {"team_id": "t-1", "title": "查询武夷山明日天气", "approved_at": 1000, "completed_at": 1115,
            "conclusion": {"generated_at": 1122, "acceptance": {"status": "ready", "verdict": "met", "at": 1126}}}
    text, _buttons_ = linked.notify.done_message(team, {"tasks": [{"title": "T1", "status": "done"}]}, "答案")
    assert "1/1 个任务 · 用时 2 分 6 秒" in text
    assert [linked.notify.duration(s) for s in (59, 60, 115, 600, 3725)] == [
        "59 秒", "1 分钟", "1 分 55 秒", "10 分钟", "1 小时 2 分钟"]


def _finish(pkg, team_id, plan_dict, linked):
    first = _create(pkg, team_id, plan_dict)
    slug = pkg.common.board_slug(team_id)
    kb = _kb()
    with pkg.common.board_conn(slug) as conn:
        for key in ("T1", "T2"):
            kb.claim_task(conn, first["tasks"][key], claimer="w")
            kb.complete_task(conn, first["tasks"][key], result="ok", summary="ok")
        kb.recompute_ready(conn)
        kb.claim_task(conn, first["tasks"]["T3"], claimer="w")
        kb.complete_task(conn, first["tasks"]["T3"], result="评审通过", summary="评审通过")
    pkg.teams.snapshot(team_id)  # completes; the conclusion is written synchronously in tests
    return slug


def test_a_written_conclusion_is_handed_to_halowebui_once(pkg, team_id, plan_dict, linked, monkeypatch):
    import halowebui_teams.bridge as bridge
    import halowebui_teams.illustrate as illustrate

    calls = []
    outcome = {"error": None}

    def concluded(owner, tid, *, telegram):
        calls.append((owner, tid, telegram))
        if outcome["error"]:
            raise linked.link.HaloError(*outcome["error"])
        return {"posted": True, "chat_id": "c1"}

    monkeypatch.setattr(linked.link, "concluded", concluded)
    monkeypatch.setenv("API_SERVER_KEY", "k-test")
    slug = _finish(pkg, team_id, plan_dict, linked)
    team = pkg.common.read_team(slug)
    assert team["state"] == "completed" and team["conclusion"]["status"] == "ready"
    # the lead is still checking it against the goal: wait (bounded)
    pkg.common.update_team(slug, lambda rec: rec["conclusion"].update(acceptance={"status": "checking",
                                                                                   "started_at": pkg.common.now()}))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    assert calls == []
    pkg.common.update_team(slug, lambda rec: rec["conclusion"].update(acceptance={"status": "ready", "verdict": "met"}))
    # its picture is being drawn: the chat gets the result with it (bounded wait)
    pkg.common.update_team(slug, lambda rec: rec["conclusion"].update(
        illustration={"status": "generating", "started_at": pkg.common.now(), "by": "auto"}))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    assert calls == []
    pkg.common.update_team(slug, lambda rec: rec["conclusion"].update(
        illustration={"status": "generating", "started_at": pkg.common.now() - illustrate.WAIT - 1, "by": "auto"}))
    assert not illustrate.drawing(pkg.common.read_team(slug)["conclusion"])  # given up on: sent without it
    pkg.common.update_team(slug, lambda rec: rec["conclusion"].update(
        illustration={"status": "ready", "path": "images/result-1.png", "by": "auto"}))
    # HaloWebUI busy: tried again a minute later, not every tick
    outcome["error"] = (409, "这个对话正在回答别的问题")
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    assert calls == [(OWNER, team_id, True)]  # Telegram is told about the finish: no second push
    outcome["error"] = None
    pkg.common.update_team(slug, lambda rec: rec.update(report_tried_at=pkg.common.now() - 61))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    assert len(calls) == 2 and pkg.common.read_team(slug)["reported"] == str(team["conclusion"]["generated_at"])
    # a rewrite the user asked for is not sent again on its own
    pkg.common.update_team(slug, lambda rec: rec["conclusion"].update(generated_at=pkg.common.now() + 5, by="user"))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    assert len(calls) == 2
    # ... but the one written after new work is (a new version, by the bridge)
    pkg.common.update_team(slug, lambda rec: (rec["conclusion"].update(generated_at=pkg.common.now() + 9, by="auto"),
                                              rec.update(report_tried_at=0)))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    assert len(calls) == 3
    # HaloWebUI no longer has the team: given up, not retried forever
    outcome["error"] = (404, "协作任务不存在")
    pkg.common.update_team(slug, lambda rec: (rec["conclusion"].update(generated_at=pkg.common.now() + 20),
                                              rec.update(report_tried_at=0)))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    pkg.common.update_team(slug, lambda rec: rec.update(report_tried_at=0))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    assert len(calls) == 4


def test_conclusions_from_before_the_hand_over_are_not_sent(pkg, team_id, plan_dict, linked, monkeypatch):
    import halowebui_teams.bridge as bridge

    calls = []
    monkeypatch.setattr(linked.link, "concluded", lambda *a, **kw: calls.append(a) or {})
    monkeypatch.setenv("API_SERVER_KEY", "k-test")
    slug = _finish(pkg, team_id, plan_dict, linked)
    old = pkg.common.now() - 3600
    pkg.common.update_team(slug, lambda rec: (rec["conclusion"].update(generated_at=old), rec.pop("reported", None)))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    assert calls == [] and pkg.common.read_team(slug)["reported"] == str(old)
    # not linked to HaloWebUI (no API key): nothing is tried
    monkeypatch.delenv("API_SERVER_KEY")
    pkg.common.update_team(slug, lambda rec: (rec["conclusion"].update(generated_at=pkg.common.now()),))
    bridge.report_conclusion(slug, pkg.common.read_team(slug))
    assert calls == []


def test_plan_card_lists_members_tasks_and_buttons(linked):
    team = {"id": "11111111-2222-3333-4444-555555555555", "title": "研究 <雨>", "plan": {
        "summary": "两人并行", "max_parallel": 2,
        "members": [{"name": "researcher", "role": "研究员", "executor": "hermes", "runner": "hermes", "model": "gemini-chat"},
                    {"name": "dev", "role": "开发", "executor": "agy", "runner": "codex", "runner_note": "agy 不可用",
                     "model": "gpt-chat"}],
        "tasks": [{"key": "T1", "title": "查资料", "member": "researcher", "depends_on": []},
                  {"key": "T2", "title": "画图", "member": "dev", "depends_on": ["T1"]}],
        "lead_model": {"model": "gpt-chat"}}}
    text, buttons = linked.notify.plan_message(team)
    assert_telegram_html(text)
    assert text.startswith("<code>TEAM #111111</code>\n🟣 <b>研究 &lt;雨&gt;</b> · 计划好了\n两人并行")  # no workflow given: none shown
    assert "<b>乘组 2 位</b>\n<blockquote><b>researcher</b> · 研究员\n  Hermes · gemini-chat\n<b>dev</b> · 开发\n" in text
    assert "  codex（agy 不可用）</blockquote>" in text and "codex · gpt-chat" not in text  # runners bring their own model
    assert "<b>共 2 步</b>（最多同时 2 个）\n<blockquote>1. 查资料 — researcher\n2. 画图 — dev（等 1）</blockquote>" in text
    specs = [spec for row in buttons for _l, spec in row]
    assert f"cb:ap:{team['id']}" in specs and f"cb:cx:{team['id']}" in specs
    assert "gpt-chat" in text


def test_plan_notice_only_for_telegram_teams(linked):
    team = {"id": "11111111-2222-3333-4444-555555555555", "title": "x", "plan": {"members": [], "tasks": []}}
    assert linked.notify.plan_notice(OWNER, "plan_ready", team, {})["sent"] is False
    tg = {"platform": "telegram", "chat_id": TG_USER, "user_id": TG_USER}
    assert linked.notify.plan_notice("u-other", "plan_ready", team, tg)["sent"] is False
    out = linked.notify.plan_notice(OWNER, "plan_ready", team, tg)
    assert out["sent"] is True
    assert linked.telegram.latest_open_plan(TG_USER)[1]["team"] == team["id"]
    linked.telegram.mark_acted(TG_USER, out["message_id"], "approve")
    assert linked.telegram.latest_open_plan(TG_USER) is None



def test_a_group_that_waits_for_its_owner_is_told_in_their_chat(linked, monkeypatch):
    monkeypatch.setattr(linked.link, "public_url", lambda path="": "https://halo.test" + path)
    group = {"id": "11111111-2222-3333-4444-555555555555", "title": "统一 <登录>", "status": "plan_ready", "projects": [
        {"key": "hub", "name": "Hub", "state": "waiting", "depends_on": []},
        {"key": "web", "name": "Web", "state": "waiting", "depends_on": ["hub", "wiki"]},
        {"key": "wiki", "name": "Wiki", "state": "skipped", "depends_on": []}]}
    text, buttons = linked.notify.group_message(group)
    assert_telegram_html(text)
    assert "统一 &lt;登录&gt;" in text and "计划好了" in text
    assert "<b>Hub</b> · 先做\n<b>Web</b> · 等 hub</blockquote>" in text and "Wiki" not in text
    assert buttons == [[("🌐 打开看看", "url:https://halo.test/teams/group/" + group["id"])]]
    refused = {**group, "status": "rejected", "acceptance": {"issues": {"web": "字段名 <对不上>"}}}
    assert "<b>Web</b> · 字段名 &lt;对不上&gt;" in linked.notify.group_message(refused)[0]
    assert linked.notify.group_notice(OWNER, group)["sent"] is True
    assert linked.notify.group_notice("u-other", group)["sent"] is False
    assert linked.notify.group_notice(OWNER, {**group, "status": "running"})["sent"] is False
    monkeypatch.setattr(linked.link, "notify_web_teams", lambda: False)
    assert linked.notify.group_notice(OWNER, group)["sent"] is False


def test_a_group_is_decided_on_its_message(linked, monkeypatch):
    """Every choice of the group page is a button; what cannot be taken back is asked once more."""
    monkeypatch.setattr(linked.link, "public_url", lambda path="": "https://halo.test" + path)
    gid = "11111111-2222-3333-4444-555555555555"
    group = {"id": gid, "title": "统一登录", "status": "plan_ready", "revision": 7, "settings": {}, "projects": [
        {"key": "hub", "name": "Hub", "state": "waiting", "depends_on": [], "goal": "出登录接口"}]}
    calls, answers, shown, reply = [], [], {}, {}

    def call(method, path, owner, body=None, *, timeout=30, prefix=""):
        calls.append((path, owner, body, prefix))
        if isinstance(reply.get("error"), Exception):
            raise reply["error"]
        return reply.get("group") or {**group, "status": "running"}

    monkeypatch.setattr(linked.link, "call", call)

    def tell(status, **over):
        shown.clear()
        told = linked.notify.group_notice(OWNER, {**group, "status": status, **over})
        assert told["sent"] is True
        shown["id"], shown["rows"] = told["message_id"], [
            [SimpleNamespace(text=t, callback_data="ht:" + s[3:] if s.startswith("cb:") else None, url=s[4:] if s.startswith("url:") else None) for t, s in row]
            for row in linked.sent[-1]["buttons"]]
        return [[b.text for b in row] for row in shown["rows"]]

    class Query:
        def __init__(self, data, user=TG_USER):
            self.data, self.from_user = data, SimpleNamespace(id=int(user), first_name="Ace")
            self.message = SimpleNamespace(chat_id=int(TG_USER), message_id=shown["id"], text_html="卡片",
                                           reply_markup=SimpleNamespace(inline_keyboard=shown["rows"]))

        async def answer(self, text="", show_alert=False):
            answers.append(text)

        async def edit_message_reply_markup(self, reply_markup):
            shown["rows"] = reply_markup.inline_keyboard

        async def edit_message_text(self, **kw):
            shown.update(text=kw["text"], rows=kw["reply_markup"].inline_keyboard if kw["reply_markup"] else [])

    def press(label, user=TG_USER):
        data = next(b.callback_data for row in shown["rows"] for b in row if label in b.text)
        assert len(data.encode()) <= 64
        asyncio.run(linked.telegram._handle_callback(Query(data, user)))
        return [[b.text for b in row] for row in shown["rows"]]

    assert tell("plan_ready") == [["✅ 批准并开始", "✖ 取消"], ["🌐 打开看看"]]
    assert "<b>Hub</b> · 先做：出登录接口" in linked.sent[-1]["text"]
    assert press("批准") == [["🌐 打开看看"]]
    assert calls[-1] == (f"/{gid}/decide", OWNER, {"action": "approve", "revision": 7}, "/api/v1/team-groups/hermes")
    assert "已批准" in shown["text"]
    asyncio.run(linked.telegram._handle_callback(Query(f"ht:gy:{gid}")))  # once
    assert len(calls) == 1 and "处理过" in answers[-1]

    # what cannot be undone by the next press is asked first; the choices come back with 返回
    check = {"attempt": 2, "issues": {"hub": ["字段不对"]}}
    assert tell("rejected", acceptance=check) == [["🔁 交回去返工"], ["🔎 重新验收", "☑️ 当作通过"], ["🌐 打开看看"]]
    assert press("当作通过") == [["✅ 确定", "← 返回"], ["🌐 打开看看"]] and len(calls) == 1
    assert press("返回")[0] == ["🔁 交回去返工"]
    press("当作通过")
    # taken as passed: the same message goes on with the release, asked first since it did not really pass
    reply["group"] = {**group, "status": "accepted", "acceptance": {**check, "overridden": True}}
    assert press("确定") == [["🚀 按顺序发布"], ["🌐 打开看看"]]
    assert calls[-1][2] == {"action": "override", "revision": 7, "attempt": 2}
    reply["group"] = {**group, "status": "releasing"}
    assert press("按顺序发布")[0] == ["✅ 确定", "← 返回"]
    assert press("确定") == [["🌐 打开看看"]] and calls[-1][2]["action"] == "release"

    assert tell("accepted", acceptance={"attempt": 1})[0] == ["🚀 按顺序发布"]
    press("按顺序发布")
    assert calls[-1][2]["action"] == "release"  # a real pass: one press
    assert tell("release_failed")[0] == ["🚀 重试发布", "☑️ 到此为止"]
    assert tell("plan_failed", error="超时")[0] == ["🔄 重新做计划", "✖ 取消"]
    assert tell("done") == [["🌐 打开看看"]]

    # an older HaloWebUI has no such route; somebody else's press does nothing
    tell("plan_ready")
    reply["error"] = linked.link.HaloError(404, "Not Found")
    before = len(calls)
    press("批准")
    assert "旧版本" in answers[-1] and len(calls) == before + 1
    press("批准", user="999")
    assert answers[-1].startswith("只有") and len(calls) == before + 1


def test_a_written_reply_to_a_groups_plan_is_what_to_change(linked, monkeypatch):
    calls = []
    monkeypatch.setattr(linked.link, "call", lambda m, path, owner, body=None, **kw: calls.append((path, body)) or {})
    entry = {"kind": "group", "owner": OWNER, "group": "g-1", "status": "plan_ready", "revision": 3}
    linked.telegram.remember_message(TG_USER, 701, entry)
    assert _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("网页等接口做完", reply_to="701")))
    assert calls == [("/g-1/decide", {"action": "replan", "feedback": "网页等接口做完", "revision": 3})]
    assert "已把你的意见交给负责人" in linked.sent[-1]["text"]
    linked.telegram.remember_message(TG_USER, 702, {**entry, "status": "rejected"})
    assert _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("重做", reply_to="702")))
    assert len(calls) == 1 and "打开页面" in linked.sent[-1]["text"]


def test_markdown_to_plain_text(linked):
    md = "# 结论\n\n**要点**：`a` 和 [链接](http://x)\n\n| 列 | 值 |\n|---|---|\n| a | 1 |\n- 一\n- 二"
    out = linked.notify.plain(md)
    assert "#" not in out and "**" not in out and "`" not in out and "http" not in out
    assert "a · 1" in out and "• 一" in out


# --- incoming ------------------------------------------------------------------------------------

def _event(text, user=TG_USER, reply_to=None, platform="telegram"):
    from gateway.platforms.event import MessageEvent
    from gateway.session import Platform, SessionSource

    source = SessionSource(platform=Platform(platform), chat_id=user, user_id=user, user_name="Ace")
    return MessageEvent(text=text, source=source, user_id=user, message_id="77", reply_to_message_id=reply_to)


def _run(coro_fn):
    async def main():
        result = coro_fn()
        await asyncio.sleep(0)
        for task in list(__import__("halowebui_teams.tg", fromlist=["_tasks"])._tasks):
            await task
        return result

    return asyncio.run(main())


def test_team_command_starts_a_team_with_its_origin(linked, monkeypatch):
    calls = []
    monkeypatch.setattr(linked.link, "create", lambda owner, goal, origin, auto_start=False, workflow="auto", work_preset="":
                        calls.append((owner, goal, origin)) or {"id": "11111111-2222-3333-4444-555555555555", "title": goal})
    result = _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/team 研究下雨天山上的云")))
    assert result == {"action": "skip", "reason": "halo team command"}
    assert calls == [(OWNER, "研究下雨天山上的云", {"platform": "telegram", "chat_id": TG_USER, "user_id": TG_USER})]
    assert "负责人做计划" in linked.sent[-1]["text"] and linked.sent[-1]["reply_to"] == "77"


def test_strangers_and_other_platforms_pass_through(linked):
    assert linked.telegram.on_pre_gateway_dispatch(event=_event("/team x", user="999")) is None
    assert linked.telegram.on_pre_gateway_dispatch(event=_event("/team x", platform="discord")) is None
    assert linked.telegram.on_pre_gateway_dispatch(event=_event("你好")) is None
    assert linked.sent == []


def test_reply_to_plan_replans_and_plain_approve_approves(linked, monkeypatch):
    team_id = "11111111-2222-3333-4444-555555555555"
    linked.telegram.remember_message(TG_USER, 501, {"team": team_id, "kind": "plan", "owner": OWNER})
    calls = []
    monkeypatch.setattr(linked.link, "replan", lambda o, t, f: calls.append(("replan", t, f)) or {})
    monkeypatch.setattr(linked.link, "approve", lambda o, t: calls.append(("approve", t)) or {"id": t, "title": "x"})
    assert _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("加一个评审", reply_to="501")))
    assert calls == [("replan", team_id, "加一个评审")]
    assert linked.telegram.latest_open_plan(TG_USER) is None  # the card was answered
    linked.telegram.remember_message(TG_USER, 502, {"team": team_id, "kind": "plan", "owner": OWNER})
    assert _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("批准")))
    assert calls[-1] == ("approve", team_id)
    assert linked.telegram.on_pre_gateway_dispatch(event=_event("批准")) is None  # nothing open any more
    linked.telegram.remember_message(TG_USER, 503, {"team": team_id, "kind": "plan", "owner": OWNER})
    linked.telegram.close_plan_cards(team_id, "approved")  # approved in the browser meanwhile
    assert linked.telegram.on_pre_gateway_dispatch(event=_event("批准")) is None


def test_an_open_question_is_brought_up_once_more_but_not_at_night(pkg, linked, team_id, plan_dict, monkeypatch):
    import halowebui_teams.teams as teams

    notify = linked.notify
    _create(pkg, team_id, plan_dict)
    slug = pkg.common.board_slug(team_id)
    _tick(pkg, team_id, linked)  # the baseline
    clock, night = {"at": 1_000_000}, {"now": False}
    monkeypatch.setattr(notify, "now", lambda: clock["at"])
    monkeypatch.setattr(notify, "_night", lambda: night["now"])
    asked = [_ask_task("QUESTION: 用哪个邮箱？", status="blocked")]
    monkeypatch.setattr(teams, "snapshot", lambda _id: {"team": {"phase": "attention"}, "tasks": asked})
    linked.sent.clear()

    def tick(later=0):
        clock["at"] += later
        _tick(pkg, team_id, linked)
        return [m["text"] for m in linked.sent if "邮箱" in m["text"]]

    assert len(tick()) == 1
    assert len(tick(notify.ASK_AGAIN - 60)) == 1
    night["now"] = True
    assert len(tick(3600)) == 1  # due at night: it waits until morning
    night["now"] = False
    texts = tick(3600)
    assert len(texts) == 2 and "还在等你回复（3 小时" in texts[-1]
    assert len(tick(24 * 3600)) == 2  # once
    asked.clear()
    tick()
    assert pkg.common.read_team(slug)["open_asks"] == {}

    # shown on the open page only: it comes to Telegram sooner once the user has left
    asked.append(_ask_task("QUESTION: 换哪个邮箱？", attempts=3, status="blocked"))
    linked.sent.clear()
    notify.mark_seen(team_id)
    assert tick() == [] and tick(notify.ASK_AGAIN_SEEN) == []
    notify._seen.clear()
    assert len(tick()) == 1 and len(tick(24 * 3600)) == 1


def test_reply_to_question_answers_the_member(linked, monkeypatch):
    import halowebui_teams.teams as teams

    posted = []
    monkeypatch.setattr(teams, "post_message", lambda *a, **k: posted.append((a, k)) or {})
    expected = {"task": "t_abc", "attempt": 2, "run_id": 9, "kind": "ask"}
    linked.telegram.remember_message(TG_USER, 601, {"team": "t-1", "kind": "ask", "task": "t_abc", "owner": OWNER,
                                                    "member": "writer", "expected": expected})
    assert _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("用 A 方案", reply_to="601")))
    assert posted == [(("t-1", "t_abc", "用 A 方案"), {"author_name": "Ace", "owner": OWNER, "expected": expected})]
    assert "writer" in linked.sent[-1]["text"]


def test_buttons_approve_and_retry(linked, monkeypatch):
    import halowebui_teams.teams as teams

    calls = []
    monkeypatch.setattr(linked.link, "approve", lambda o, t: calls.append(("approve", o, t)) or {})
    monkeypatch.setattr(teams, "retry", lambda t, k, **kw: calls.append(("retry", t, k, kw["owner"])) or {})
    answers, edits = [], []

    class Query:
        def __init__(self, data, user):
            self.data = data
            self.from_user = SimpleNamespace(id=int(user), first_name="Ace")
            self.message = SimpleNamespace(chat_id=int(TG_USER), message_id=9, text_html="卡片", reply_markup=None)

        async def answer(self, text="", show_alert=False):
            answers.append(text)

        async def edit_message_text(self, **kw):
            edits.append(kw["text"])

    asyncio.run(linked.telegram._handle_callback(Query("ht:ap:team-1", TG_USER)))
    linked.telegram.remember_message(TG_USER, 9, {"kind": "fail", "owner": OWNER, "team": "team-1",
                                                 "task": "t_9", "expected": {"kind": "fail", "task": "t_9",
                                                                              "run_id": 9, "attempt": 1}})
    asyncio.run(linked.telegram._handle_callback(Query("ht:rt:team-1:t_9", TG_USER)))
    asyncio.run(linked.telegram._handle_callback(Query("ht:ap:team-1", "999")))
    assert calls == [("approve", OWNER, "team-1"), ("retry", "team-1", "t_9", OWNER)]
    assert answers[-1].startswith("只有") and edits[0].endswith("<b>✅ 已批准，成员开始干活了</b>")


def test_shipping_a_held_release_from_telegram_is_asked_once_more(pkg, linked, monkeypatch):
    import halowebui_teams.deploy as deploy
    import halowebui_teams.teams as teams

    started, answers, shown = [], [], {}
    monkeypatch.setattr(teams, "_require_team", lambda t, o: (f"halo-{t}", {}))
    monkeypatch.setattr(deploy, "start", lambda slug, by: started.append((slug, by)))
    button = lambda text, data=None, url=None: SimpleNamespace(text=text, callback_data=data, url=url)  # noqa: E731
    keyboard = [[button("🛠 让团队补上", "ht:fx:team-1"), button("🚀 仍然发布", "ht:da:team-1")],
                [button("🌐 打开协作台", url="https://halo.example/teams/team-1")]]

    class Query:
        def __init__(self, data, rows):
            self.data = data
            self.from_user = SimpleNamespace(id=int(TG_USER), first_name="Ace")
            self.message = SimpleNamespace(chat_id=int(TG_USER), message_id=9, text_html="卡片",
                                           reply_markup=SimpleNamespace(inline_keyboard=rows))

        async def answer(self, text="", show_alert=False):
            answers.append(text)

        async def edit_message_reply_markup(self, reply_markup):
            shown["rows"] = reply_markup.inline_keyboard

        async def edit_message_text(self, **kw):
            shown["rows"] = kw["reply_markup"].inline_keyboard

    def press(data, rows):
        asyncio.run(linked.telegram._handle_callback(Query(data, rows)))
        return [[b.text for b in row] for row in shown["rows"]]

    asked = press("ht:da:team-1", keyboard)
    assert asked == [["✅ 确认发布", "← 先不发"], ["🛠 让团队补上"], ["🌐 打开协作台"]] and not started
    assert "没通过验收" in answers[-1]
    confirm = shown["rows"]
    assert press("ht:db:team-1", confirm)[0] == ["🚀 仍然发布"] and not started
    # confirmed: it starts, and 「先不发」 goes with the question it answered
    assert press("ht:dp:team-1", confirm) == [["🛠 让团队补上"], ["🌐 打开协作台"]]
    assert started == [("halo-team-1", "telegram")]


def test_knowledge_button_saves_and_keeps_the_notices_other_buttons(linked, monkeypatch):
    saved, answers, edits = [], [], []
    monkeypatch.setattr(linked.link, "save_knowledge", lambda o, t: saved.append((o, t)) or {"knowledge_id": "kb1"})
    button = lambda text, data=None, url=None: SimpleNamespace(text=text, callback_data=data, url=url)  # noqa: E731
    keyboard = [[button("🛠 让团队补上", "ht:fx:team-1"), button("📚 存入知识库", "ht:kb:team-1")],
                [button("📄 阅读结论", url="https://halo.example/teams/team-1/conclusion")]]

    class Query:
        data = "ht:kb:team-1"
        from_user = SimpleNamespace(id=int(TG_USER), first_name="Ace")
        message = SimpleNamespace(chat_id=int(TG_USER), message_id=9, text_html="✅ 完成",
                                  reply_markup=SimpleNamespace(inline_keyboard=keyboard))

        async def answer(self, text="", show_alert=False):
            answers.append((text, show_alert))

        async def edit_message_text(self, **kw):
            edits.append(kw)

    asyncio.run(linked.telegram._handle_callback(Query()))
    assert saved == [(OWNER, "team-1")] and answers == [("📚 已存入「协作结论」知识库", False)]
    rows = [[(b.text, b.callback_data or b.url) for b in row] for row in edits[0]["reply_markup"].inline_keyboard]
    assert rows == [[("🛠 让团队补上", "ht:fx:team-1")], [("📄 阅读结论", "https://halo.example/teams/team-1/conclusion")]]

    def refuse(o, t):
        raise linked.link.HaloError(409, "还没有结论可以存")

    monkeypatch.setattr(linked.link, "save_knowledge", refuse)
    asyncio.run(linked.telegram._handle_callback(Query()))
    assert answers[-1] == ("还没有结论可以存", True)

    # an admin's goes into Obsidian: the answer names the note
    monkeypatch.setattr(linked.link, "save_knowledge", lambda o, t: {"vault_path": "知识库/看板调研.md"})
    asyncio.run(linked.telegram._handle_callback(Query()))
    assert answers[-1] == ("📚 已存进笔记库：知识库/看板调研.md", False)


# --- HaloWebUI client ----------------------------------------------------------------------------

def test_halowebui_client_sends_key_and_owner_and_reads_errors(linked, monkeypatch):
    seen = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            seen.append((self.path, self.headers.get("X-Hermes-Key"), self.headers.get("X-Halo-Owner"),
                         json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            if self.path.endswith("/approve"):
                body, code = {"detail": "这个计划已经批准过或状态已变化"}, 409
            else:
                body, code = {"id": "abc", "status": "planning"}, 200
            raw = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        linked.cfg.write_text(json.dumps({"halowebui": {"url": f"http://127.0.0.1:{server.server_port}"},
                                          "telegram": {"owners": {TG_USER: OWNER}}}))
        os.utime(linked.cfg, (2, 2))
        monkeypatch.setenv("API_SERVER_KEY", "k-test")
        assert linked.link.create(OWNER, "目标", {"platform": "telegram"})["status"] == "planning"
        with pytest.raises(linked.link.HaloError) as err:
            linked.link.approve(OWNER, "abc")
        assert err.value.status == 409 and "已经批准过" in err.value.message
        linked.link.create(OWNER, "目标", {"platform": "qqbot"}, True, "work", work_preset="fast")
    finally:
        server.shutdown()
    assert seen[0][:3] == ("/api/v1/teams/hermes/teams", "k-test", OWNER)
    assert seen[0][3] == {"goal": "目标", "origin": {"platform": "telegram"}}
    assert seen[2][3] == {"goal": "目标", "origin": {"platform": "qqbot"}, "auto_start": True, "workflow": "work", "work_preset": "fast"}


def test_team_command_can_start_without_approval(linked, monkeypatch):
    calls = []
    monkeypatch.setattr(linked.link, "create", lambda owner, goal, origin, auto_start=False, workflow="auto", work_preset="":
                        calls.append((goal, auto_start)) or {"id": "11111111-2222-3333-4444-555555555555", "title": goal})
    for text in ("/team 直接 写一首诗", "/team ！写一首诗", "/team 自动：写一首诗", "/team 直接对比两个方案"):
        _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event(text)))
    assert calls == [("写一首诗", True), ("写一首诗", True), ("写一首诗", True), ("直接对比两个方案", False)]
    assert "直接开始" in linked.sent[0]["text"] and "批准后才会开始" in linked.sent[-1]["text"]


def test_team_command_picks_a_workflow(linked, monkeypatch):
    split = linked.telegram.split_team_args
    assert split("多模型 给 HaloWebUI 加按钮") == ("给 HaloWebUI 加按钮", False, "work", "deep")
    assert split("多模型研发：加按钮") == ("加按钮", False, "work", "deep")
    # 「快速研发」 is no longer a standalone /team workflow selector; code-change goals auto-promote to /work 快速
    assert split("直接 快速研发 修 bug") == ("快速研发 修 bug", True, "auto", "")
    assert split("快速研发 修 bug") == ("快速研发 修 bug", False, "auto", "")
    assert split("！多模型 加按钮") == ("加按钮", True, "work", "deep")
    assert split("自由协作 分析一下") == ("分析一下", False, "auto", "")
    # 「快速」 alone, or a word without a separator after it, is part of the goal
    assert split("快速 看下日志") == ("快速 看下日志", False, "auto", "")
    assert split("多模型对比一下") == ("多模型对比一下", False, "auto", "")
    assert split("多模型 多模型研发 x") == ("多模型研发 x", False, "work", "deep")
    assert "/team 快速研发" not in linked.telegram.USAGE
    assert "自动转 /work 快速" in linked.telegram.USAGE
    calls = []
    monkeypatch.setattr(linked.link, "create", lambda owner, goal, origin, auto_start=False, workflow="auto", work_preset="":
                        calls.append((goal, auto_start, workflow, work_preset)) or {"id": "11111111-2222-3333-4444-555555555555", "title": goal})
    _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/team 多模型 给 HaloWebUI 加按钮")))
    assert calls == [("给 HaloWebUI 加按钮", False, "work", "deep")]
    assert linked.sent[-1]["text"].startswith("<code>TEAM #111111 · /work 深度</code>\n🔵 <b>给 HaloWebUI 加按钮</b> · 已交给负责人做计划")
    _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/team 分析一下日志")))
    assert linked.sent[-1]["text"].startswith("<code>TEAM #111111</code>\n")  # a free team may still turn into /work


def test_auto_started_plan_is_a_notice_and_a_failed_start_is_a_plan_card(linked):
    origin = {"platform": "telegram", "chat_id": TG_USER, "user_id": TG_USER}
    team = {"id": "11111111-2222-3333-4444-555555555555", "title": "写诗", "status": "running",
            "plan": {"members": [{"name": "poet", "role": "诗人", "runner": "hermes"}],
                     "tasks": [{"key": "T1", "title": "写诗", "member": "poet", "depends_on": []}]}}
    assert linked.notify.plan_notice(OWNER, "running", team, origin)["sent"]
    started = linked.sent[-1]
    assert "已直接开始" in started["text"] and not any(spec.startswith("cb:") for spec in _buttons(started))
    assert linked.telegram.lookup(TG_USER, 1000 + len(linked.sent))["kind"] == "started"
    failed = {**team, "status": "start_failed", "error": "启动失败：Hermes 不可用"}
    assert linked.notify.plan_notice(OWNER, "start_failed", failed, origin)["sent"]
    card = linked.sent[-1]
    assert "没能直接开始" in card["text"] and f"cb:ap:{team['id']}" in _buttons(card)


def test_team_list_says_what_happens_now_and_how_long_is_left(linked):
    import time

    at = int(time.time()) - 60
    text, buttons = linked.telegram.list_message([
        {"id": "t-run", "title": "调研看板", "status": "running", "phase": "running",
         "progress": {"done": 1, "total": 3},
         "stage": {"key": "running", "now": "#T2 writer：写文件 · advice.md", "eta": 420, "eta_high": 600, "at": at}},
        {"id": "t-plan", "title": "写方案", "status": "plan_ready",
         "stage": {"key": "approval", "now": "计划好了", "after_approval": 540, "after_approval_high": 760}},
        {"id": "t-late", "title": "老任务", "status": "running", "phase": "completed",
         "stage": {"key": "concluding", "now": "负责人在整合", "eta": 30, "eta_high": 40, "at": at}},
        {"id": "t-done", "title": "完成了", "status": "running", "phase": "completed"},
    ])
    assert_telegram_html(text)
    lines = text.split("\n")
    assert lines[:2] == ["<code>TEAM · 最近 4 个</code>", "<b>协作任务</b>"]
    assert lines[2].startswith("<blockquote>🔵 1. ") and "执行中 1/3" in lines[2]
    assert lines[3] == "└ #T2 writer：写文件 · advice.md · 还要约 6–9 分钟"
    assert lines[4].startswith("🟣 2. ") and "等你批准" in lines[4] and "批准后约 9–13 分钟出结果" in lines[5]
    assert "比平时久，快好了" in lines[7]
    assert lines[-1].startswith("🟢 4. ") and lines[-1].endswith("</blockquote>") and "└" not in lines[-1]


def test_split_html_keeps_lines_whole_and_entities_unbroken():
    import halowebui_teams.tg as telegram

    text = "<b>标题</b>\n" + "\n".join("第%d行 " % i + "字" * 300 for i in range(30))
    parts = telegram.split_html(text, 1000)
    assert len(parts) > 3 and all(len(p) <= 1000 for p in parts)
    assert "\n".join(parts) == text  # nothing lost, cut at line breaks
    long_line = "a" * 998 + "&lt;b&gt;" + "c" * 10  # the 1000th character falls inside &lt;
    cut = telegram.split_html(long_line, 1000)
    assert cut[0] == "a" * 998 and cut[1].startswith("&lt;") and "".join(cut) == long_line


def test_a_long_notice_goes_out_in_parts_and_a_reply_to_any_part_counts(tmp_path, monkeypatch):
    import halowebui_teams.tg as telegram

    monkeypatch.setenv("HALO_TEAMS_TG_STORE", str(tmp_path / "tg.json"))
    sent = []

    class Bot:
        async def send_message(self, **kwargs):
            sent.append(kwargs)
            return SimpleNamespace(message_id=500 + len(sent))

    monkeypatch.setitem(telegram._state, "app", SimpleNamespace(bot=Bot()))
    text = "✅ <b>完成</b>\n\n" + "\n".join("结论 " + "字" * 1000 for _ in range(8))
    message_id = asyncio.run(telegram.asend(TG_USER, text, [[("🌐 看", "url:https://halo.example/x")]], reply_to=9))
    assert len(sent) == 3 and message_id == 503
    assert sent[0]["reply_parameters"].message_id == 9 and "reply_parameters" not in sent[1]
    assert sent[0]["reply_markup"] is None and sent[-1]["reply_markup"] is not None
    assert all(len(s["text"]) <= telegram.CHUNK_CHARS for s in sent)
    assert "".join(s["text"] for s in sent).count("字") == 8000
    telegram.remember_message(TG_USER, message_id, {"team": "t1", "kind": "done"})
    assert telegram.lookup(TG_USER, 501)["kind"] == "done" and telegram.lookup(TG_USER, 503)["kind"] == "done"


def test_done_notice_carries_the_whole_conclusion(linked):
    notify = linked.notify
    team = {"team_id": "t1", "title": "长任务", "created_at": 0, "conclusion": {}}
    body = "\n\n".join("第%d段：" % i + "内容" * 800 for i in range(6))
    text, _buttons = notify.done_message(team, {"tasks": []}, body)
    assert "第5段" in text and text.count("内容") == 4800


@pytest.fixture
def named_projects(monkeypatch):
    """The projects a /work goal can name (projects.candidates), without scanning this machine."""
    import halowebui_teams.projects as projects

    known = [{"path": "/r/HaloWebUI", "name": "HaloWebUI", "aliases": []},
             {"path": "/r/AICheckIn", "name": "AICheckIn", "aliases": ["书签", "hub"]},
             {"path": "/r/ab", "name": "ab", "aliases": []}]  # too short to be named: not offered
    monkeypatch.setattr(projects, "candidates", lambda: known)
    return known


def test_work_command_starts_the_work_workflow(linked, monkeypatch, named_projects):
    split = linked.telegram.split_work_args
    assert split("给 HaloWebUI 加按钮") == ("给 HaloWebUI 加按钮", {})
    assert split("cchclaude 给 HaloWebUI 加按钮") == ("给 HaloWebUI 加按钮", {"claude": "cchclaude"})
    assert split("AnyClaude：修 bug") == ("修 bug", {"claude": "anyclaude"})
    assert split("agy reclaude 修 bug") == ("修 bug", {"agy": "agy", "claude": "reclaude"})
    # one per family, Hermes is not a runner here, a name glued to the text is the text
    assert split("cchclaude anyclaude 修") == ("anyclaude 修", {"claude": "cchclaude"})
    assert split("hermes 修") == ("hermes 修", {})
    assert split("codexify 修") == ("codexify 修", {})
    calls = []
    monkeypatch.setattr(linked.link, "create", lambda owner, goal, origin, auto_start=False, workflow="auto",
                        runner_prefs=None: calls.append((goal, auto_start, workflow, runner_prefs))
                        or {"id": "11111111-2222-3333-4444-555555555555", "title": "工作：" + goal})
    _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/work cchclaude 给 HaloWebUI 加按钮")))
    assert calls == [("给 HaloWebUI 加按钮", True, "work", {"claude": "cchclaude"})]
    text = linked.sent[-1]["text"]
    assert "已交给工作流" in text and "cchclaude 审阅修复" in text and "提交推送部署清理" in text
    assert "📁 项目 <b>HaloWebUI</b>" in text
    _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/work 修 hub 的 bug")))
    assert "officlaude（不行依次换 cchclaude、anyclaude、reclaude）" in linked.sent[-1]["text"]
    assert "offiagy（不行换 agy） 出规划" in linked.sent[-1]["text"]
    assert "📁 项目 <b>AICheckIn</b>" in linked.sent[-1]["text"]
    _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/work")))
    assert "工作流 /work" in linked.sent[-1]["text"] and len(calls) == 2


def test_work_without_a_project_says_it_works_in_a_fresh_directory(linked, monkeypatch, named_projects):
    calls = []
    monkeypatch.setattr(linked.link, "create", lambda owner, goal, origin, auto_start=False, workflow="auto",
                        runner_prefs=None: calls.append((goal, auto_start, workflow))
                        or {"id": "11111111-2222-3333-4444-555555555555", "title": "周报"})
    _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/work 写个周报脚本")))
    assert calls == [("写个周报脚本", True, "work")]  # still asked for as /work: planning decides where
    receipt = assert_telegram_html(linked.sent[-1]["text"])
    assert receipt.split("\n") == [
        "TEAM #111111 · 自由协作", "🔵 周报 · 已交给负责人做计划",
        "📁 没认出项目，在新目录里做：负责人自己拆任务，不提交、不部署；做完自动清理临时文件，产出留着。",
        "要在项目里做，就在需求里写上项目名，能认出的有：HaloWebUI、AICheckIn（hub）。",
        "计划好就直接开始；需要你处理或做完了会发到这里。"]
    assert "共 " not in receipt and "提交推送部署清理" not in receipt
    tg = linked.telegram
    many = tg.fresh_started({"id": "t1", "title": "x"}, [f"p{i}" for i in range(10)])
    assert "能认出的有：p0、p1、p2、p3、p4、p5、p6、p7 等 10 个。" in many and "p8" not in many
    assert "要在项目里做，就在需求里写上项目名。" in tg.fresh_started({"id": "t1", "title": "x"}, [])
    assert tg.work_place("给 HaloWebUI 加按钮 和 hub") == (named_projects[0], [])
    assert tg.work_place("写个周报") == (None, ["HaloWebUI", "AICheckIn（hub）"])


def test_work_receipt_and_help_read_the_current_configuration(linked, pkg, monkeypatch, tmp_path, named_projects):
    runners = pkg.runners
    monkeypatch.setattr(runners, "OVERRIDE_FILE", tmp_path / "runners.json")
    assert linked.telegram.work_flow() == (
        "offiagy（不行换 agy） 出规划 → "
        "officlaude（不行依次换 cchclaude、anyclaude、reclaude） 审阅规划 → "
        "Codex 写后端 → offiagy（不行换 agy） 写前端 → "
        "officlaude（不行依次换 cchclaude、anyclaude、reclaude） 审阅修复 → 提交推送部署清理"
    )
    cfg = runners.work_config()
    cfg["plan_review"] = True
    cfg["split_dev"] = False
    cfg["steps"]["dev"] = {"runner": "agy", "fallback": ["codex", "hermes"]}
    cfg["presets"]["fast"]["steps"]["plan"] = {"runner": "hermes", "fallback": []}
    runners.save_work_config(cfg)
    monkeypatch.setattr(linked.link, "create", lambda *_a: {"id": "11111111-2222-3333-4444-555555555555", "title": "工作"})
    _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/work anyclaude 修 HaloWebUI 的 bug")))
    receipt = assert_telegram_html(linked.sent[-1]["text"])
    route = [line.split(". ", 1)[1] for line in receipt.split("\n") if line[:1].isdigit()]
    assert " → ".join(route) == linked.telegram.work_flow({"claude": "anyclaude"})  # the flow, one step a line
    assert "anyclaude 审阅规划 → agy（不行依次换 codex、hermes） 开发 → anyclaude 审阅修复" in " → ".join(route)
    assert receipt.startswith("TEAM #111111 · /work 默认\n🔵 工作 · 已交给工作流\n📁 项目 HaloWebUI\n共 ")
    _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/work help")))
    help_text = linked.sent[-1]["text"]
    assert linked.telegram.esc(linked.telegram.work_flow()) in help_text
    assert linked.telegram.esc(linked.telegram.work_flow(preset="deep")) in help_text
    assert linked.telegram.esc(linked.telegram.work_flow(preset="fast")) in help_text
    assert "Hermes 出规划" in help_text
    assert "设置 → Hermes 模型" in help_text
    assert "/work 深度" in help_text
    assert "没认出项目就在新目录里做" in help_text and "没认出项目就在新目录里做" in linked.telegram.USAGE


def test_work_command_parses_deep_and_fast_presets_with_runners(linked, monkeypatch, named_projects):
    parse = linked.telegram.parse_work_args
    assert parse("深度 给 HaloWebUI 加按钮") == ("给 HaloWebUI 加按钮", {}, "deep")
    assert parse("深度 cchclaude 给 HaloWebUI 加按钮") == ("给 HaloWebUI 加按钮", {"claude": "cchclaude"}, "deep")
    assert parse("cchclaude 快速：修个文案") == ("修个文案", {"claude": "cchclaude"}, "fast")
    assert parse("深度优化接口") == ("深度优化接口", {}, "")
    # 「精简」「完整」常作动词，不能被当成档位吞掉
    assert parse("精简 设置页代码") == ("精简 设置页代码", {}, "")
    assert parse("完整 重写 README") == ("完整 重写 README", {}, "")

    calls = []
    monkeypatch.setattr(
        linked.link,
        "create",
        lambda owner, goal, origin, auto_start=False, workflow="auto", runner_prefs=None, work_preset="":
            calls.append((goal, auto_start, workflow, runner_prefs, work_preset))
            or {"id": "11111111-2222-3333-4444-555555555555", "title": "工作：" + goal},
    )
    _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/work 深度 cchclaude 改 HaloWebUI 协作台")))
    assert calls == [("改 HaloWebUI 协作台", True, "work", {"claude": "cchclaude"}, "deep")]
    text = linked.sent[-1]["text"]
    assert "深度多模型" in text and "双方案" in text and "交付前独立审查（Codex，审到通过为止）" in text


@pytest.mark.parametrize(
    "case",
    json.loads((Path(__file__).with_name("fixtures") / "work_command_cases.json").read_text(encoding="utf-8")),
    ids=lambda case: case["name"],
)
def test_work_parses_shared_command_cases(case):
    from halowebui_teams.tg import parse_work_args

    assert parse_work_args(case["args"]) == (case["goal"], case["prefs"], case["preset"])


def test_team_parses_newline_separators():
    from halowebui_teams.tg import split_team_args

    assert split_team_args("直接\n多模型\n改个东西") == ("改个东西", True, "work", "deep")


def test_tg_work_read_only_receipt(linked, monkeypatch, named_projects):
    def create(owner, goal, origin, auto_start, workflow, prefs, *, work_preset):
        assert (goal, auto_start, workflow, prefs, work_preset) == ("只读 评估 HaloWebUI", True, "work", {}, "fast")
        return {"id": "11111111-2222-3333-4444-555555555555", "title": "评估"}

    monkeypatch.setattr(linked.link, "create", create)
    _run(lambda: linked.telegram.on_pre_gateway_dispatch(event=_event("/work 快速\n只读 评估 HaloWebUI")))
    receipt = assert_telegram_html(linked.sent[-1]["text"])
    assert "已交给工作流（快速精简 · 只读结论）" in receipt
    assert "共 2 步" in receipt and "交付结论（不改代码、不提交、不部署）" in receipt
    assert "提交推送部署清理" not in receipt


def test_command_descriptions_fit_the_telegram_menu():
    """Hermes clamps menu descriptions to 40 characters (commands_platforms desc_limit)."""
    import halowebui_teams

    seen = {}

    class Ctx:
        def register_command(self, name, handler, description=""):
            seen[name] = description

        def __getattr__(self, _name):
            return lambda *a, **k: None

    halowebui_teams.register(Ctx())
    assert {"team", "work", "answer", "discuss", "auto", "link"} <= set(seen)
    assert {n: d for n, d in seen.items() if len(d) > 40} == {}


# --- a member's question as buttons ------------------------------------------------------------

ONE_QUESTION = ("QUESTION:\n1. 旧配置怎么处理？\n   - A. 保留（推荐）：随时能退回\n   - B. 清理：省 200 MB，不能恢复")
TWO_QUESTIONS = ONE_QUESTION + "\n2. 应用到哪些项目？（可多选）\n   - A. Hub\n   - B. HaloWebUI"


def _ask_task(question, **extra):
    return {"id": "t_abc", "key": "T1", "title": "整理配置", "member": "writer", "attempts": 2, "sub_status": "waiting_user",
            "current_run": {"id": 9, "question": question}, **extra}


def test_a_members_question_gets_its_options_as_buttons(linked):
    pytest.importorskip("gateway.runner_questions")
    team = {"team_id": "11111111-2222-3333-4444-555555555555", "title": "整理配置"}
    text, buttons = linked.notify.ask_message(team, _ask_task(ONE_QUESTION))
    assert_telegram_html(text)
    assert [row[0][0] for row in buttons[:2]] == ["A. 保留（推荐）", "B. 清理"]
    assert "点一个选项就是回答" in text and "随时能退回" in text
    _text, buttons = linked.notify.ask_message(team, _ask_task(TWO_QUESTIONS))
    # several questions: the recommended one is ticked, 「就这样回答」 sends them together
    assert [row[0][0] for row in buttons[:5]] == ["● 1A. 保留（推荐）", "○ 1B. 清理", "☐ 2A. Hub", "☐ 2B. HaloWebUI", "✅ 就这样回答"]
    assert all(len(("ht:" + spec[3:]).encode()) <= 64 for row in buttons for _label, spec in row if spec.startswith("cb:"))
    # nothing to choose from: typed, as before
    for question in ("QUESTION: 请把登录邮箱告诉我", "", "卡住了，需要账号"):
        text, buttons = linked.notify.ask_message(team, _ask_task(question))
        assert "直接回复这条消息就是回答它" in text and not any("cb:an:" in spec for row in buttons for _l, spec in row)


def test_tapping_an_option_answers_the_member(linked, monkeypatch):
    pytest.importorskip("gateway.runner_questions")
    import halowebui_teams.teams as teams

    posted, answers, shown = [], [], {}
    monkeypatch.setattr(teams, "post_message", lambda *a, **k: posted.append((a, k)) or {})
    expected = {"task": "t_abc", "attempt": 2, "run_id": 9, "kind": "ask"}
    team = {"team_id": "team-1", "title": "整理配置"}

    class Query:
        def __init__(self, message_id, data, rows, user=TG_USER):
            self.data = data
            self.from_user = SimpleNamespace(id=int(user), first_name="Ace")
            self.message = SimpleNamespace(chat_id=int(TG_USER), message_id=message_id, text_html="卡片",
                                           reply_markup=SimpleNamespace(inline_keyboard=rows))

        async def answer(self, text="", show_alert=False):
            answers.append((text, show_alert))

        async def edit_message_reply_markup(self, reply_markup):
            shown["rows"] = reply_markup.inline_keyboard

        async def edit_message_text(self, **kw):
            shown["text"], shown["markup"] = kw["text"], kw["reply_markup"]

    def ask(message_id, question):
        task = _ask_task(question)
        linked.telegram.remember_message(TG_USER, message_id, {
            "team": "team-1", "kind": "ask", "task": "t_abc", "owner": OWNER, "member": "writer", "expected": expected,
            "question": linked.notify.asked_text(task)})
        shown["rows"] = linked.telegram.markup(linked.notify.ask_message(team, task)[1]).inline_keyboard

    def tap(message_id, where, **kw):
        asyncio.run(linked.telegram._handle_callback(Query(message_id, f"ht:an:team-1:{where}", shown["rows"], **kw)))

    # one question, one answer: the tap sends it — the same words as from the web's card
    ask(701, ONE_QUESTION)
    tap(701, "0.1")
    (args, kwargs), = posted
    assert args[:2] == ("team-1", "t_abc") and "→ B. 清理：省 200 MB，不能恢复" in args[2]
    assert kwargs == {"owner": OWNER, "author_name": "Ace", "expected": expected}
    assert shown["text"].endswith("<b>✅ 已回答：清理</b>")
    tap(701, "0.0")  # already answered
    assert len(posted) == 1 and answers[-1][1] is True

    # several: ticked in place, sent together; a question left open is named
    posted.clear()
    ask(702, TWO_QUESTIONS)
    tap(702, "go")
    assert not posted and "第 2 题还没选" in answers[-1][0]
    tap(702, "0.1")
    tap(702, "1.0")
    tap(702, "1.1")
    assert [b.text for row in shown["rows"] for b in row][:5] == ["○ 1A. 保留（推荐）", "● 1B. 清理", "☑ 2A. Hub", "☑ 2B. HaloWebUI", "✅ 就这样回答"]
    assert not posted
    tap(702, "go")
    assert "→ B. 清理" in posted[0][0][2] and "→ A. Hub；B. HaloWebUI" in posted[0][0][2]
    # somebody else's tap changes nothing
    ask(703, ONE_QUESTION)
    tap(703, "0.0", user="999")
    assert len(posted) == 1


STOP_A, STOP_B = "5f3c2a10-0000-4000-8000-000000000001", "deadbeef-0000-4000-8000-000000000002"


@pytest.fixture
def working(linked, monkeypatch):
    """Two teams at work: one from this Telegram chat, one from QQ; ``.stopped`` collects the stops."""
    boards = {
        "b1": {"team_id": STOP_A, "title": "登录 <页>", "owner": OWNER, "state": "running",
               "origin": {"platform": "telegram", "chat_id": TG_USER, "user_id": TG_USER}},
        "b2": {"team_id": STOP_B, "title": "从 QQ 来的", "owner": OWNER, "state": "running",
               "origin": {"platform": "qqbot", "chat_id": "Q1", "user_id": "Q1"}},
    }
    stopped = []
    result = {"state": "stopped", "stop_confirmed": True, "unconfirmed_tasks": []}
    monkeypatch.setattr("halowebui_teams.common.team_boards", lambda: list(boards))
    monkeypatch.setattr("halowebui_teams.common.read_team", boards.get)
    monkeypatch.setattr(linked.link, "stop", lambda owner, team_id: stopped.append((owner, team_id)) or result)
    monkeypatch.setattr(linked.link, "recent", lambda owner: [])
    monkeypatch.setattr(linked.link, "create", lambda *a, **k: pytest.fail("「停止」 is not a goal"))
    return SimpleNamespace(boards=boards, stopped=stopped, result=result, sent=linked.sent, tg=linked.telegram, link=linked.link)


def _says(working, text, **kw):
    return _run(lambda: working.tg.on_pre_gateway_dispatch(event=_event(text, **kw)))


def test_stop_ends_the_team_this_chat_hears_of(working):
    for said in ("/team 停止", "/work 停止", "停止协作", "停止协作。"):
        assert _says(working, said)["action"] == "skip"
    assert working.stopped == [(OWNER, STOP_A)] * 4  # never the one QQ is told about
    last = working.sent[-1]
    assert "🛑 已停止「登录 &lt;页&gt;」，做完的保留" in last["text"] and last["reply_to"] == "77"
    assert ("▶️ 接着做", f"cb:co:{STOP_A}") in last["buttons"][0]
    assert _says(working, "停止") is None  # Hermes' own
    _says(working, "/team 停止 deadbeef")  # by its number: any of the user's
    assert working.stopped[-1] == (OWNER, STOP_B)


def test_stop_in_reply_to_a_notice_is_that_team_not_an_answer(working):
    working.tg.remember_message(TG_USER, 601, {"team": STOP_B, "kind": "ask", "task": "t1", "owner": OWNER, "expected": {"kind": "ask"}})
    _says(working, "停止协作", reply_to="601")
    assert working.stopped == [(OWNER, STOP_B)] and "已停止" in working.sent[-1]["text"]


def test_a_stop_a_member_did_not_confirm_is_not_said_to_be_done(working):
    working.result.update(stop_confirmed=False, unconfirmed_tasks=[{"task_id": "t1"}])
    _says(working, "/team 停止")
    assert "还有 1 个成员没确认停下" in working.sent[-1]["text"] and "cb:co:" not in str(working.sent[-1]["buttons"])


def test_stop_with_nothing_at_work_says_why(working, monkeypatch):
    working.boards["b1"]["state"] = "completed"
    _says(working, "/team 停止")
    assert "没有正在进行的协作" in working.sent[-1]["text"]
    monkeypatch.setattr(working.link, "recent", lambda owner: [{"id": "x", "status": "plan_ready"}])
    _says(working, "/team 停止")
    assert "点「取消」" in working.sent[-1]["text"]
    _says(working, "/team 停止 cafecafe")
    assert "没有找到这个编号" in working.sent[-1]["text"] and not working.stopped


def test_stop_of_several_is_picked_by_a_button(working):
    working.boards["b2"]["origin"] = {}  # from the web: told in the owner's Telegram chat
    _says(working, "/team 停止")
    asked = working.sent[-1]
    assert not working.stopped and _buttons(asked) == [f"cb:sp:{STOP_A}", f"cb:sp:{STOP_B}"]
    answers, edits = [], []

    async def answer(text, **_):
        answers.append(text)

    async def edit(reply_markup=None):
        edits.append(reply_markup)

    def press(team, user=TG_USER):
        asyncio.run(working.tg._handle_callback(SimpleNamespace(
            data=f"ht:sp:{team}", from_user=SimpleNamespace(id=int(user), first_name="A"), answer=answer,
            edit_message_reply_markup=edit,
            message=SimpleNamespace(chat_id=TG_USER, message_id=9, reply_markup=working.tg.markup(asked["buttons"])))))

    press(STOP_B, user="424242")
    assert not working.stopped and "主人" in answers[-1]
    press(STOP_B)
    assert working.stopped == [(OWNER, STOP_B)] and "已停止「从 QQ 来的」" in working.sent[-1]["text"]
    assert [row[0].callback_data for row in edits[-1].inline_keyboard] == [f"ht:sp:{STOP_A}"]
    working.boards["b1"]["state"] = "completed"  # finished before the tap
    press(STOP_A)
    assert len(working.stopped) == 1 and "不在进行" in answers[-1]


def test_a_goal_that_begins_with_stop_is_a_goal_in_telegram_too(working, monkeypatch):
    goals = []
    monkeypatch.setattr(working.link, "create", lambda owner, goal, *a, **k: goals.append(goal) or {"id": STOP_A, "title": goal})
    _says(working, "/team 停止维护的依赖有哪些")
    assert goals == ["停止维护的依赖有哪些"] and not working.stopped
