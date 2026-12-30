"""精答 / 讨论 / 自动分流 (and QQ's /team) from Telegram and QQ: commands and the read-back (no real
chat platform, no real HaloWebUI)."""

import asyncio
import json
import time
from types import SimpleNamespace

import pytest

TG_USER = "5550001"
QQ_USER = "QQOPENID01"
OWNER = "u1"


@pytest.fixture
def remote(tmp_path, monkeypatch):
    """Linked Telegram and QQ users, a temp job store, adapters that record what they send."""
    import halowebui_teams.link as link
    import halowebui_teams.remote as remote

    cfg = tmp_path / "halo-teams.json"
    cfg.write_text(json.dumps({
        "halowebui": {"url": "http://127.0.0.1:9", "public_url": "https://halo.example"},
        "telegram": {"owners": {TG_USER: OWNER}},
        "qqbot": {"owners": {QQ_USER: OWNER}},
    }))
    monkeypatch.setenv("HALO_TEAMS_LINK_FILE", str(cfg))
    monkeypatch.setenv("HALO_REMOTE_JOBS", str(tmp_path / "jobs.json"))
    link._cache.update(mtime=None, data={})
    sent = []

    class Adapter:
        def __init__(self, platform):
            self.platform = SimpleNamespace(value=platform)

        async def send(self, chat_id, text, reply_to=None, metadata=None):
            sent.append({"platform": self.platform.value, "chat": chat_id, "text": text, "reply_to": reply_to})
            return SimpleNamespace(success=True, message_id="m1")

        async def send_image_file(self, chat_id, path, caption=None, metadata=None):
            sent.append({"platform": self.platform.value, "chat": chat_id, "photo": path, "text": caption})
            return SimpleNamespace(success=True)

    for platform in ("telegram", "qqbot"):
        remote._state["adapters"][platform] = Adapter(platform)
    monkeypatch.setattr(remote, "ready", lambda platform: platform in ("telegram", "qqbot"))

    def run_sync(make):  # the bridge thread's send, without a gateway loop
        return asyncio.run(make())

    monkeypatch.setattr(remote, "_from_thread", run_sync)
    calls = []
    yield SimpleNamespace(remote=remote, link=link, sent=sent, calls=calls)
    remote._state["adapters"].clear()


def _event(platform, user, text, message_id="77"):
    command, _, args = text[1:].partition(" ") if text.startswith("/") else (None, "", "")
    source = SimpleNamespace(platform=SimpleNamespace(value=platform), chat_id=user, user_id=user, thread_id=None,
                             user_name="me")
    return SimpleNamespace(source=source, text=text, message_id=message_id, internal=False,
                           is_command=lambda: command is not None, get_command=lambda: command,
                           get_command_args=lambda: args)


def _dispatch(remote, event):
    async def go():
        result = remote._dispatch(event)
        while remote._tasks:
            await asyncio.gather(*list(remote._tasks))
        return result

    return asyncio.run(go())


def test_answer_from_telegram_starts_a_run_and_remembers_it(remote, monkeypatch):
    def start(owner, kind, question, key, origin):
        remote.calls.append((owner, kind, question, key, origin))
        return {"kind": kind, "id": "chat-1"}

    monkeypatch.setattr(remote.link, "remote_start", start)
    result = _dispatch(remote.remote, _event("telegram", TG_USER, "/answer 为什么天是蓝的"))
    assert result == {"action": "skip", "reason": "halo answer command"}
    # the chat it came from goes along: a team 自动分流 starts sends its plan back there
    origin = {"platform": "telegram", "chat_id": TG_USER, "user_id": TG_USER}
    assert remote.calls == [(OWNER, "answer", "为什么天是蓝的", f"telegram:{TG_USER}:77", origin)]
    job = remote.remote.jobs()["answer:chat-1"]
    assert job["platform"] == "telegram" and job["chat_id"] == TG_USER and job["reply_to"] == "77"
    assert "已交给精答" in remote.sent[-1]["text"] and "https://halo.example/answer/chat-1" in remote.sent[-1]["text"]


def test_link_comes_back_as_text_with_the_command_for_a_closer_look(remote, monkeypatch):
    monkeypatch.setattr(remote.link, "remote_start", lambda *a: {"kind": "link", "id": "j1"})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/link https://github.com/a/b"))
    # nothing to open: the digest has no page of its own
    assert "已交给链接要点" in remote.sent[-1]["text"] and "🌐" not in remote.sent[-1]["text"]
    monkeypatch.setattr(remote.link, "remote_state", lambda *a: {
        "kind": "link", "status": "done", "title": "a/b", "by": "GPT", "text": "**它是什么**：一个网关", "repo": "a/b"})
    remote.remote.tick()
    said = remote.sent[-1]["text"]
    assert "链接要点好了" in said and "一个网关" in said and "/codex https://github.com/a/b " in said and "🌐" not in said
    assert remote.remote.jobs() == {}


def test_a_link_that_cannot_be_read_says_why(remote, monkeypatch):
    remote.remote.put_job({"kind": "link", "id": "j2", "owner": OWNER, "platform": "telegram", "chat_id": TG_USER,
                           "at": time.time(), "question": "https://b23.tv/x"})
    monkeypatch.setattr(remote.link, "remote_state", lambda *a: {"kind": "link", "status": "failed", "title": "B 站", "error": "B 站不让服务器读取视频"})
    remote.remote.tick()
    assert "没完成：B 站不让服务器读取视频" in remote.sent[-1]["text"] and remote.remote.jobs() == {}


def test_a_redelivered_command_says_nothing_twice(remote, monkeypatch):
    monkeypatch.setattr(remote.link, "remote_start",
                        lambda *a: {"kind": "discuss", "id": "chat-2", "deduplicated": True})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/discuss 要不要换工作"))
    assert remote.sent == []
    assert "discuss:chat-2" in remote.remote.jobs()


def test_unlinked_users_and_other_messages_go_on_to_hermes(remote, monkeypatch):
    monkeypatch.setattr(remote.link, "remote_start", lambda *a: pytest.fail("must not start"))
    assert _dispatch(remote.remote, _event("telegram", "999", "/answer 你好")) is None
    assert _dispatch(remote.remote, _event("telegram", TG_USER, "随便聊聊")) is None
    # Telegram's /team is tg.py's (buttons and replies), not this module's
    assert _dispatch(remote.remote, _event("telegram", TG_USER, "/team 做个网站")) is None
    # 「批准」 with no plan waiting is an ordinary message
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "批准")) is None


def test_the_command_alone_explains_and_lists_what_is_going(remote, monkeypatch):
    remote.remote.put_job({"kind": "discuss", "id": "c9", "owner": OWNER, "platform": "qqbot", "chat_id": QQ_USER,
                           "question": "周末去哪", "at": time.time() - 120})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/answer"))
    text = remote.sent[-1]["text"]
    assert "/answer 问题" in text and "/team 目标" in text and "周末去哪" in text
    assert "**" not in text  # QQ gets plain text


def test_a_finished_answer_comes_back_with_its_picture(remote, monkeypatch):
    remote.remote.put_job({"kind": "answer", "id": "chat-1", "owner": OWNER, "platform": "telegram",
                           "chat_id": TG_USER, "reply_to": "77", "question": "为什么天是蓝的", "at": time.time()})
    states = iter([{"status": "running"},
                   {"status": "done", "title": "天空为什么是蓝色", "by": "🔭物理老师", "text": "因为**瑞利散射**。",
                    "url": "/answer/chat-1", "picture": True}])
    monkeypatch.setattr(remote.link, "remote_state", lambda owner, kind, run_id: next(states))
    monkeypatch.setattr(remote.link, "remote_picture", lambda owner, kind, run_id: b"\x89PNG fake")
    remote.remote.tick()
    assert remote.sent == []
    remote.remote.tick()
    text, photo = remote.sent[0], remote.sent[1]
    assert text["reply_to"] == "77"
    assert "精答好了" in text["text"] and "物理老师" in text["text"] and "瑞利散射" in text["text"]
    assert "https://halo.example/answer/chat-1" in text["text"]
    assert photo["photo"].endswith("picture.png") and "天空为什么是蓝色" in photo["text"]
    assert remote.remote.jobs() == {}


def test_a_long_result_goes_out_whole(remote, monkeypatch):
    remote.remote.put_job({"kind": "discuss", "id": "d1", "owner": OWNER, "platform": "qqbot", "chat_id": QQ_USER,
                           "question": "q", "at": time.time()})
    remote.remote.put_job({"kind": "answer", "id": "a9", "owner": OWNER, "platform": "telegram", "chat_id": TG_USER,
                           "question": "q", "at": time.time()})
    texts = {"d1": "字" * 20000, "a9": "长" * (remote.remote.TEXT_MAX_CHARS + 100)}
    monkeypatch.setattr(remote.link, "remote_state", lambda owner, kind, run_id: {
        "status": "done", "title": "长结论", "text": texts[run_id], "url": f"/{kind}/{run_id}"})
    remote.remote.tick()
    qq = next(m["text"] for m in remote.sent if m["platform"] == "qqbot")
    tg = next(m["text"] for m in remote.sent if m["platform"] == "telegram")
    # the adapter splits it into messages; nothing is left to the page
    assert "字" * 20000 in qq and "后面的在网页看" not in qq and "https://halo.example/discuss/d1" in qq
    # only past the cap
    assert "后面的在网页看" in tg and tg.count("长") <= remote.remote.TEXT_MAX_CHARS + 10


def test_a_failed_run_is_told_once(remote, monkeypatch):
    remote.remote.put_job({"kind": "answer", "id": "a2", "owner": OWNER, "platform": "qqbot", "chat_id": QQ_USER,
                           "question": "q", "at": time.time()})
    monkeypatch.setattr(remote.link, "remote_state", lambda *a: {"status": "failed", "error": "模型超时",
                                                                 "url": "/answer/a2"})
    remote.remote.tick()
    remote.remote.tick()
    assert len(remote.sent) == 1 and "没完成：模型超时" in remote.sent[0]["text"]


def test_not_sent_is_tried_again(remote, monkeypatch):
    remote.remote.put_job({"kind": "answer", "id": "a3", "owner": OWNER, "platform": "telegram", "chat_id": TG_USER,
                           "question": "q", "at": time.time()})
    monkeypatch.setattr(remote.link, "remote_state", lambda *a: {"status": "done", "text": "答案", "url": "/answer/a3"})
    monkeypatch.setattr(remote.remote, "send", lambda job, text: False)
    remote.remote.tick()
    assert "answer:a3" in remote.remote.jobs()


def test_auto_routing_follows_the_run_it_picked(remote, monkeypatch):
    remote.remote.put_job({"kind": "auto", "id": "r1", "owner": OWNER, "platform": "telegram", "chat_id": TG_USER,
                           "question": "比较三种方案", "at": time.time()})
    monkeypatch.setattr(remote.link, "remote_state", lambda *a: {
        "status": "dispatched", "mode": "discuss", "target_id": "d7", "reason": "需要多角度权衡"})
    remote.remote.tick()
    assert "交给讨论（需要多角度权衡）" in remote.sent[0]["text"]
    assert "https://halo.example/discuss/d7" in remote.sent[0]["text"]
    assert list(remote.remote.jobs()) == ["discuss:d7"]


def test_auto_routing_to_a_team(remote, monkeypatch):
    for platform, user in (("telegram", TG_USER), ("qqbot", QQ_USER)):
        remote.remote.put_job({"kind": "auto", "id": f"r-{platform}", "owner": OWNER, "platform": platform,
                               "chat_id": user, "question": "做个小工具", "at": time.time()})
    monkeypatch.setattr(remote.link, "remote_state", lambda owner, kind, run_id: {
        "status": "dispatched", "mode": "team", "target_id": f"team{run_id[2:]}", "read_only": True})
    remote.remote.tick()
    # Telegram: the 协作台's own notices (buttons) take over; QQ: followed here
    assert list(remote.remote.jobs()) == ["team:teamqqbot"]
    tg, qq = (next(m for m in remote.sent if m["platform"] == p) for p in ("telegram", "qqbot"))
    assert "计划好了发到这里" in tg["text"] and "批准并开始" in tg["text"] and "只读" in tg["text"]
    assert "回「批准」开始" in qq["text"]


def test_auto_routing_that_failed(remote, monkeypatch):
    remote.remote.put_job({"kind": "auto", "id": "r2", "owner": OWNER, "platform": "qqbot", "chat_id": QQ_USER,
                           "question": "改服务器配置", "at": time.time()})
    monkeypatch.setattr(remote.link, "remote_state", lambda *a: {"status": "failed", "error": "需要真实文件检查"})
    remote.remote.tick()
    assert "没有派发" in remote.sent[0]["text"] and "需要真实文件检查" in remote.sent[0]["text"]
    assert remote.remote.jobs() == {}


def test_a_job_that_never_finishes_is_given_up(remote, monkeypatch):
    remote.remote.put_job({"kind": "answer", "id": "old", "owner": OWNER, "platform": "qqbot", "chat_id": QQ_USER,
                           "question": "q", "at": time.time() - 4 * 3600})
    monkeypatch.setattr(remote.link, "remote_state", lambda *a: pytest.fail("not read again"))
    remote.remote.tick()
    assert "不再等了" in remote.sent[0]["text"] and remote.remote.jobs() == {}


def test_a_vanished_run_is_dropped(remote, monkeypatch):
    remote.remote.put_job({"kind": "answer", "id": "x", "owner": OWNER, "platform": "qqbot", "chat_id": QQ_USER,
                           "question": "q", "at": time.time()})

    def gone(*a):
        raise remote.link.HaloError(404, "不存在")

    monkeypatch.setattr(remote.link, "remote_state", gone)
    remote.remote.tick()
    assert remote.remote.jobs() == {} and remote.sent == []


PLAN_TEAM = {"id": "5f3c2a10-team-q", "title": "做个小工具", "status": "plan_ready",
             "plan": {"summary": "两人分工", "members": [{"name": "dev", "role": "开发", "runner": "codex"}],
                      "tasks": [{"key": "T1", "title": "写代码", "member": "dev"}]}}


def test_qq_team_plan_approve_and_result(remote, monkeypatch, tmp_path):
    created = []
    monkeypatch.setattr(remote.link, "create", lambda owner, goal, origin, auto, workflow="auto", work_preset="": created.append((goal, origin, auto))
                        or {"id": "5f3c2a10-team-q", "title": goal})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 做个小工具"))
    assert created == [("做个小工具", {"platform": "qqbot", "chat_id": QQ_USER, "user_id": QQ_USER}, False)]
    assert "回「批准」才开始" in remote.sent[-1]["text"]

    team = dict(PLAN_TEAM)
    monkeypatch.setattr(remote.link, "get", lambda owner, team_id: team)
    remote.remote.tick()
    remote.remote.tick()
    plans = [m for m in remote.sent if "· 计划好了" in m["text"]]
    assert len(plans) == 1
    assert "<b>" not in plans[0]["text"] and "写代码" in plans[0]["text"] and "回「批准」开始" in plans[0]["text"]
    assert plans[0]["text"].startswith("◈ TEAM #5f3c2a\n🟣 做个小工具 · 计划好了")
    assert "乘组 1 位\n│ dev · 开发\n│   codex" in plans[0]["text"] and "│ 1. 写代码 — dev" in plans[0]["text"]
    assert "回复这条消息" not in plans[0]["text"]

    approved = []
    monkeypatch.setattr(remote.link, "approve", lambda owner, team_id: approved.append(team_id) or team)
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "批准", "78")) == {
        "action": "skip", "reason": "answer the team plan (QQ)"}
    assert approved == ["5f3c2a10-team-q"] and "已批准" in remote.sent[-1]["text"]
    # once approved, 「批准」 is an ordinary message again
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "批准", "79")) is None

    team.update(status="running", phase="running")
    remote.remote.tick()
    team.update(phase="completed")
    import halowebui_teams.notify as notify

    picture = tmp_path / "pic.png"
    picture.write_bytes(b"png")
    board = {"conclusion": {"status": "ready"}}
    monkeypatch.setattr("halowebui_teams.common.read_team", lambda slug: board)
    monkeypatch.setattr(notify, "_conclusion_markdown", lambda rec: "## 结论\n小工具做好了。")
    monkeypatch.setattr(notify, "picture_of", lambda rec: picture)
    remote.remote.tick()
    done = [m for m in remote.sent if (m.get("text") or "").startswith("◈ TEAM #5f3c2a\n🟢 做个小工具 · 完成")]
    assert len(done) == 1 and "小工具做好了" in done[0]["text"] and "/teams/5f3c2a10-team-q/conclusion" in done[0]["text"]
    assert remote.sent[-1].get("photo") == str(picture)
    assert remote.remote.jobs() == {}


def test_qq_team_waits_for_its_conclusion(remote, monkeypatch):
    remote.remote.put_job({"kind": "team", "id": "7a1b2c3d-team-w", "owner": OWNER, "platform": "qqbot", "chat_id": QQ_USER,
                           "question": "g", "at": time.time(), "approved": True})
    monkeypatch.setattr(remote.link, "get", lambda *a: {"id": "7a1b2c3d-team-w", "title": "t", "status": "running",
                                                        "phase": "completed"})
    monkeypatch.setattr("halowebui_teams.common.read_team", lambda slug: {"conclusion": {"status": "generating"}})
    remote.remote.tick()
    assert remote.sent == [] and "team:7a1b2c3d-team-w" in remote.remote.jobs()


def test_qq_team_follows_a_release_that_repairs_itself(remote, monkeypatch):
    import halowebui_teams.notify as notify

    remote.remote.put_job({"kind": "team", "id": "7a1b2c3d-team-r", "owner": OWNER, "platform": "qqbot",
                           "chat_id": QQ_USER, "question": "g", "at": time.time(), "approved": True})
    team = {"id": "7a1b2c3d-team-r", "title": "t", "status": "running", "phase": "completed"}
    monkeypatch.setattr(remote.link, "get", lambda *a: team)
    failed = {"status": "failed", "started_at": 100, "finished_at": 200, "error": "GitHub CI 未通过",
              "auto_recover": {"status": "pending", "kind": "repair"}}
    board = {"conclusion": {"status": "ready"}, "project": {"name": "calc", "deploy": failed}}
    monkeypatch.setattr("halowebui_teams.common.read_team", lambda slug: board)
    monkeypatch.setattr(notify, "_conclusion_markdown", lambda rec: "## 结论\n做好了。")
    monkeypatch.setattr(notify, "waits_for_deploy", lambda rec: False)
    remote.remote.tick()
    assert len(remote.sent) == 1 and "做完了，发布没成功，正在自动处理" in remote.sent[0]["text"]
    key = "team:7a1b2c3d-team-r"
    assert remote.remote.jobs()[key]["recovering"] is True  # kept: the release is being repaired
    remote.remote.tick()
    assert key in remote.remote.jobs() and len(remote.sent) == 1
    # the repair reopens the team: the job waits for the round's own done notice
    team["phase"] = "running"
    failed["auto_recover"]["status"] = "started"
    remote.remote.tick()
    assert remote.remote.jobs()[key].get("done_sent") is False
    team["phase"] = "completed"
    board["project"]["deploy"] = {"status": "succeeded", "started_at": 300, "finished_at": 400}
    remote.remote.tick()
    assert len(remote.sent) == 2 and "完成" in remote.sent[1]["text"]
    assert key not in remote.remote.jobs()


def test_qq_team_cancel_and_replan(remote, monkeypatch):
    remote.remote.put_job({"kind": "team", "id": "teamc", "owner": OWNER, "platform": "qqbot", "chat_id": QQ_USER,
                           "question": "g", "at": time.time(), "plan_sent": True, "plan_at": time.time()})
    replans = []
    monkeypatch.setattr(remote.link, "replan", lambda owner, team_id, feedback: replans.append(feedback) or {})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 重做 只要一个人"))
    assert replans == ["只要一个人"]
    assert remote.remote.jobs()["team:teamc"]["plan_sent"] is False
    remote.remote.update_job("team:teamc", plan_sent=True, plan_at=time.time())
    cancelled = []
    monkeypatch.setattr(remote.link, "cancel", lambda owner, team_id: cancelled.append(team_id) or {})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "取消"))
    assert cancelled == ["teamc"] and remote.remote.jobs() == {}


def test_qq_plan_failure_is_told_once_per_failure(remote, monkeypatch):
    remote.remote.put_job({"kind": "team", "id": "6e5d4c3b-team-f", "owner": OWNER, "platform": "qqbot",
                           "chat_id": QQ_USER, "question": "g", "at": time.time()})
    team = {"id": "6e5d4c3b-team-f", "title": "改配置", "status": "plan_failed", "error": "要在一个 git 项目里做",
            "updated_at": 100}
    monkeypatch.setattr(remote.link, "get", lambda *a: team)

    def failures():
        return [m for m in remote.sent if "负责人没做出计划" in (m.get("text") or "")]

    for _ in range(3):  # the bridge loop reads the team every few seconds
        remote.remote.tick()
    assert len(failures()) == 1 and "/team 重做" in failures()[0]["text"]

    # the same failure, its row touched afterwards (updated_at refreshed, auto-titled): not told again
    team.update(updated_at=105, title="🔍 HaloWebUI 两轮审修机制")
    remote.remote.tick()
    remote.remote.tick()
    assert len(failures()) == 1

    # 「/team 重做」 here, and the new plan fails too: told again, once
    replans = []
    monkeypatch.setattr(remote.link, "replan", lambda owner, team_id, feedback: replans.append(feedback) or {})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 重做 在 HaloWebUI 里做", "80"))
    assert replans == ["在 HaloWebUI 里做"]
    team.update(status="planning", updated_at=110)
    remote.remote.tick()
    team.update(status="plan_failed", updated_at=112)
    remote.remote.tick()
    remote.remote.tick()
    assert len(failures()) == 2

    # replanned on the page (nothing said here; seen planning) and failed for the same reason: told once
    team.update(status="planning", updated_at=120)
    remote.remote.tick()
    team.update(status="plan_failed", updated_at=121)
    remote.remote.tick()
    remote.remote.tick()
    assert len(failures()) == 3

    # failed for another reason: told once
    team.update(updated_at=130, error="又没认出项目")
    remote.remote.tick()
    remote.remote.tick()
    assert len(failures()) == 4 and "又没认出项目" in failures()[-1]["text"]

    # replanned on the page into a plan: the plan still comes here
    team.update(PLAN_TEAM, id="6e5d4c3b-team-f", title="改配置", updated_at=150)
    remote.remote.tick()
    remote.remote.tick()
    assert len([m for m in remote.sent if "· 计划好了" in m["text"]]) == 1 and len(failures()) == 4


def test_qq_gets_plain_text_and_telegram_markdown(remote):
    async def go():
        await remote.remote.asend("qqbot", QQ_USER, "**粗体** 和 `代码`")
        await remote.remote.asend("telegram", TG_USER, "**粗体**")

    asyncio.run(go())
    assert remote.sent[0]["text"] == "粗体 和 代码"
    assert remote.sent[1]["text"] == "**粗体**"


def test_a_team_started_from_qq_does_not_notify_telegram(remote):
    import halowebui_teams.notify as notify

    team = {"owner": OWNER, "origin": {"platform": "qqbot", "chat_id": QQ_USER, "user_id": QQ_USER}}
    assert notify.target_for(team) is None
    assert notify.target_for({"owner": OWNER, "origin": {}}) == {"chat_id": TG_USER}


def test_install_captures_the_adapters(remote):
    remote.remote._state["adapters"].clear()

    async def go():
        remote.remote.install(None, SimpleNamespace(platform=SimpleNamespace(value="qqbot")))
        remote.remote.install(None, SimpleNamespace(platform=SimpleNamespace(value="discord")))

    asyncio.run(go())
    assert list(remote.remote._state["adapters"]) == ["qqbot"]


def test_qq_team_command_picks_a_workflow(remote, monkeypatch):
    created = []
    monkeypatch.setattr(remote.link, "create", lambda owner, goal, origin, auto, workflow="auto", work_preset="":
                        created.append((goal, auto, workflow, work_preset)) or {"id": "5f3c2a10-team-m", "title": goal})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 直接 多模型 给 HaloWebUI 加按钮"))
    assert created == [("给 HaloWebUI 加按钮", True, "work", "deep")]
    assert remote.sent[-1]["text"].startswith("◈ TEAM #5f3c2a · /work 深度\n🔵 给 HaloWebUI 加按钮 · 已交给负责人做计划\n")


def test_qq_prompt_replies_parse():
    import halowebui_teams.remote as remote

    assert remote.prompt_reply("答 用方案 B") == ("answer", None, "用方案 B")
    assert remote.prompt_reply("答#2：用 A") == ("answer", 2, "用 A")
    assert remote.prompt_reply("回答：好") == ("answer", None, "好")
    assert remote.prompt_reply("重试") == ("retry", None, "")
    assert remote.prompt_reply("重试＃3 换个端口") == ("retry", 3, "换个端口")
    assert remote.prompt_reply("按建议。") == ("advice", None, "")
    for text in ("答案是 42", "答", "重试一下行不行吗", "你好"):
        assert remote.prompt_reply(text) is None, text


def _qq_team_board(monkeypatch, tasks, diagnoses=None):
    """A running QQ team whose board says *tasks* (the snapshot) need the user."""
    import halowebui_teams.notify as notify

    board = {"team_id": "9a8b7c6d-team-a", "title": "加按钮", "members": [{"name": "claude-lead", "role": "主控"}],
             "diagnoses": diagnoses or {}}
    monkeypatch.setattr("halowebui_teams.common.read_team", lambda slug: board)
    snap = {"team": {"title": board["title"], "phase": "attention"}, "tasks": tasks}
    monkeypatch.setattr("halowebui_teams.teams.snapshot", lambda team_id, owner=None: snap)
    monkeypatch.setattr(notify, "now", lambda: int(time.time()))
    return snap


def test_qq_team_question_comes_in_full_and_an_answer_goes_to_the_member(remote, monkeypatch):
    remote.remote.put_job({"kind": "team", "id": "9a8b7c6d-team-a", "owner": OWNER, "platform": "qqbot",
                           "chat_id": QQ_USER, "question": "g", "at": time.time(), "approved": True})
    team = {"id": "9a8b7c6d-team-a", "title": "加按钮", "status": "running", "phase": "running"}
    monkeypatch.setattr(remote.link, "get", lambda *a: team)
    ask = {"id": "t_aaaa", "title": "合成方案", "member": "claude-lead", "sub_status": "waiting_user", "attempts": 1,
           "current_run": {"question": "方案 A 还是方案 B？A 快，B 稳。"}}
    snap = _qq_team_board(monkeypatch, [ask])
    remote.remote.tick()
    remote.remote.tick()  # once only
    asks = [m for m in remote.sent if "在任务「合成方案」里问你" in m["text"]]
    assert len(asks) == 1
    text = asks[0]["text"]
    assert text.split("\n")[:2] == ["◈ TEAM #9a8b7c", "【#1000】🟣 加按钮 · 等你回复"]  # the number under the eyebrow
    assert "│ 方案 A 还是方案 B" in text and "回「答 你的回答」" in text
    assert "<b>" not in text and "回复这条消息" not in text and "请到网页看" not in text

    posted = []
    import halowebui_teams.teams as teams

    monkeypatch.setattr(teams, "post_message", lambda team_id, task_id, body, author_name, owner=None, expected=None:
                        posted.append((team_id, task_id, body, owner)) or {})
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "答 用 B", "80")) == {
        "action": "skip", "reason": "answer a team notice (QQ)"}
    assert posted == [("9a8b7c6d-team-a", "t_aaaa", "用 B", OWNER)]
    assert "已转给 claude-lead" in remote.sent[-1]["text"]
    # answered: the next 「答」 is an ordinary message; the same wait is not sent again
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "答 再说一次", "81")) is None
    remote.remote.tick()
    assert len([m for m in remote.sent if "在任务「合成方案」里问你" in m["text"]]) == 1
    # the member works again: the notice is closed
    snap["tasks"] = []
    snap["team"]["phase"] = "running"
    remote.remote.tick()
    assert remote.remote.jobs()["team:9a8b7c6d-team-a"]["prompts"] == {}


def test_qq_team_failure_retries_with_a_note_or_the_leads_advice(remote, monkeypatch):
    remote.remote.put_job({"kind": "team", "id": "9a8b7c6d-team-a", "owner": OWNER, "platform": "qqbot",
                           "chat_id": QQ_USER, "question": "g", "at": time.time(), "approved": True})
    monkeypatch.setattr(remote.link, "get", lambda *a: {"id": "9a8b7c6d-team-a", "title": "加按钮",
                                                        "status": "running", "phase": "attention"})
    diagnosis = {"status": "ready", "cause": "端口被占", "action": "retry_with_note", "note": "换 8081"}
    fail = {"id": "t_bbbb", "title": "写后端", "member": "codex-dev", "sub_status": "failed", "attempts": 2,
            "block_reason": "address already in use", "diagnosis": diagnosis}
    other = {"id": "t_cccc", "title": "写前端", "member": "claude-lead", "sub_status": "failed", "attempts": 1,
             "block_reason": "tests failed"}
    _qq_team_board(monkeypatch, [fail, other])
    remote.remote.tick()
    fails = [m["text"] for m in remote.sent if "失败" in m["text"]]
    assert [t.split("\n")[1].split("】")[0] for t in fails] == ["【#1000", "【#1001"]
    assert "「按建议」" in fails[0] and "「按建议」" not in fails[1] and "address already in use" in fails[0]

    import halowebui_teams.teams as teams
    import halowebui_teams.lead as lead

    calls = []
    monkeypatch.setattr(teams, "post_message", lambda team_id, task_id, body, author_name, owner=None, expected=None:
                        calls.append(("note", task_id, body)) or {})
    monkeypatch.setattr(teams, "retry", lambda team_id, task_id, owner=None, actor="", expected=None: calls.append(("retry", task_id)) or {})
    monkeypatch.setattr(lead, "apply_diagnosis", lambda team_id, task_id, owner=None, actor="", expected=None:
                        calls.append(("advice", task_id)) or {})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "重试#1000 换个端口", "82"))
    assert calls == [("note", "t_bbbb", "换个端口"), ("retry", "t_bbbb")] and "带着你的说明重试" in remote.sent[-1]["text"]
    # 按建议: only the failure with advice; #1 is settled, #2 has none → an ordinary message
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "按建议", "83")) is None
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "重试", "84"))
    assert calls[-1] == ("retry", "t_cccc") and remote.sent[-1]["text"] == "🔁 已重试。"


def test_qq_failure_waits_for_the_leads_diagnosis_without_a_generic_notice(remote, monkeypatch):
    remote.remote.put_job({"kind": "team", "id": "9a8b7c6d-team-a", "owner": OWNER, "platform": "qqbot",
                           "chat_id": QQ_USER, "question": "g", "at": time.time(), "approved": True})
    monkeypatch.setattr(remote.link, "get", lambda *a: {"id": "9a8b7c6d-team-a", "title": "加按钮",
                                                        "status": "running", "phase": "attention"})
    fail = {"id": "t_bbbb", "title": "写后端", "member": "codex-dev", "sub_status": "failed", "attempts": 1,
            "block_reason": "boom"}
    thinking = {"t_bbbb": {"status": "thinking", "attempt": 1, "started_at": int(time.time())}}
    _qq_team_board(monkeypatch, [fail], diagnoses=thinking)
    remote.remote.tick()
    assert remote.sent == []
    # a task in triage: nothing to answer here, the page once
    _qq_team_board(monkeypatch, [{"id": "t_dddd", "title": "x", "member": "m", "sub_status": "", "status": "triage"}])
    remote.remote.tick()
    remote.remote.tick()
    assert [m["text"].split("\n")[:3] for m in remote.sent] == [["◈ TEAM #9a8b7c", "🟣 加按钮 · 需要你处理", "请到网页看。"]]


@pytest.fixture
def halo_known(monkeypatch):
    """HaloWebUI is a project a /work goal can name (projects.candidates), without scanning this machine."""
    import halowebui_teams.projects as projects

    monkeypatch.setattr(projects, "candidates", lambda: [{"path": "/r/HaloWebUI", "name": "HaloWebUI", "aliases": []}])


def test_qq_work_command_starts_the_work_workflow(remote, monkeypatch, halo_known):
    created = []
    monkeypatch.setattr(remote.link, "create", lambda owner, goal, origin, auto, workflow="auto", runner_prefs=None:
                        created.append((goal, auto, workflow, runner_prefs)) or {"id": "5f3c2a10-team-w", "title": goal})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/work anyclaude 给 HaloWebUI 加按钮"))
    assert created == [("给 HaloWebUI 加按钮", True, "work", {"claude": "anyclaude"})]
    text = remote.sent[-1]["text"]
    assert "已交给工作流" in text and "anyclaude 审阅修复" in text and "<b>" not in text
    assert "📁 项目 HaloWebUI" in text
    assert any(j["kind"] == "team" and j["id"] == "5f3c2a10-team-w" for j in remote.remote.chat_jobs("qqbot", QQ_USER))
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/work"))
    assert "/work 需求" in remote.sent[-1]["text"] and len(created) == 1
    # a goal that names no project: a fresh directory, said plainly, the names it would recognise
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/work 写个周报脚本"))
    text = remote.sent[-1]["text"]
    assert text.split("\n")[:4] == [
        "◈ TEAM #5f3c2a · 自由协作", "🔵 写个周报脚本 · 已交给负责人做计划",
        "📁 没认出项目，在新目录里做：负责人自己拆任务，不提交、不部署；做完自动清理临时文件，产出留着。",
        "要在项目里做，就在需求里写上项目名，能认出的有：HaloWebUI。"]
    assert "共 " not in text and "<" not in text and len(created) == 2


def test_qq_work_help_uses_the_same_config_as_the_start_receipt(remote, pkg, monkeypatch, tmp_path, halo_known):
    monkeypatch.setattr(pkg.runners, "OVERRIDE_FILE", tmp_path / "runners.json")
    cfg = pkg.runners.work_config()
    cfg["plan_review"] = True
    cfg["steps"]["plan_review"] = {"runner": "codex", "fallback": ["agy"]}
    pkg.runners.save_work_config(cfg)
    monkeypatch.setattr(remote.link, "create", lambda *_a: {"id": "5f3c2a10-team-w", "title": "工作"})

    for command in ("/work help", "/work 修 HaloWebUI 的 bug"):
        _dispatch(remote.remote, _event("qqbot", QQ_USER, command))
        assert "Codex（不行换 agy） 审阅规划" in remote.sent[-1]["text"]


def test_qq_work_deep_preset_passes_work_preset(remote, monkeypatch, halo_known):
    created = []
    monkeypatch.setattr(
        remote.link,
        "create",
        lambda owner, goal, origin, auto, workflow="auto", runner_prefs=None, work_preset="":
            created.append((goal, auto, workflow, runner_prefs, work_preset))
            or {"id": "5f3c2a10-team-d", "title": goal},
    )
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/work 深度 anyclaude 给 HaloWebUI 加多模型开关"))
    assert created == [("给 HaloWebUI 加多模型开关", True, "work", {"claude": "anyclaude"}, "deep")]
    assert "深度多模型" in remote.sent[-1]["text"] and "交付前独立审查（Codex，审到通过为止）" in remote.sent[-1]["text"]
    usage = remote.remote.usage_text("qqbot", QQ_USER)
    assert "/team 快速研发" not in usage and "自动转 /work 快速" in usage


def test_qq_work_read_only_receipt(remote, monkeypatch, halo_known):
    def create(owner, goal, origin, auto_start, workflow, prefs, *, work_preset):
        assert (goal, auto_start, workflow, prefs, work_preset) == ("只读 评估 HaloWebUI", True, "work", {}, "fast")
        return {"id": "5f3c2a10-team-w", "title": "评估"}

    monkeypatch.setattr(remote.link, "create", create)
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/work 快速\r\n只读 评估 HaloWebUI"))
    receipt = remote.sent[-1]["text"]
    assert "已交给工作流（快速精简 · 只读结论）" in receipt
    assert "分析完直接交付结论，不改代码、不提交、不部署。" in receipt
    assert "提交推送部署清理" not in receipt


def test_qq_team_receives_deploy_notice_without_notifying_telegram(remote, monkeypatch):
    import halowebui_teams.notify as notify

    remembered = []
    monkeypatch.setattr(notify, "_remember", lambda slug, keys: remembered.extend(keys))
    team = {
        "team_id": "5f3c2a10-team-w",
        "title": "工作：加减法",
        "owner": OWNER,
        "origin": {"platform": "qqbot", "chat_id": QQ_USER, "user_id": QQ_USER},
        "project": {
            "name": "calc",
            "deploy": {
                "status": "succeeded",
                "base_branch": "main",
                "sha": "abcdef123456",
                "seconds": 12,
                "cleanup": True,
                "finished_at": 1700000000,
                "ci_url": "https://github.com/AceDylan/calc/actions/runs/1",
            },
        },
        "notified": [],
    }
    assert notify.deploy_notice("halo-5f3c2a10", team) == 1
    assert len(remote.sent) == 1 and remote.sent[0]["platform"] == "qqbot"
    text = remote.sent[0]["text"]
    assert "推送部署完成" in text and "<b>" not in text and "https://github.com/AceDylan/calc/actions/runs/1" in text
    assert remembered == ["deploy:succeeded:1700000000"]


def test_qq_closed_numbers_are_not_reused_and_multiple_unqualified_answers_do_not_choose(remote, monkeypatch):
    import halowebui_teams.teams as teams

    job = {"kind": "team", "id": "9a8b7c6d-team-a", "owner": OWNER, "platform": "qqbot",
           "chat_id": QQ_USER, "question": "g", "at": time.time(), "approved": True}
    remote.remote.put_job(job)
    ask = {"id": "t_a", "title": "选方案", "member": "lead", "sub_status": "waiting_user",
           "attempts": 1, "current_run": {"id": "r1", "question": "选哪个？"}}
    snap = _qq_team_board(monkeypatch, [ask])
    key = "team:" + job["id"]
    def tick():
        return remote.remote._tick_prompts(key, remote.remote.jobs()[key], snap)
    assert tick()
    old = next(iter(remote.remote.jobs()[key]["prompts"].values()))["n"]
    snap["tasks"] = []
    assert not tick()
    snap["tasks"] = [{**ask, "id": "t_b"}, {**ask, "id": "t_c"}]
    assert tick()
    current = [p["n"] for p in remote.remote.jobs()[key]["prompts"].values()]
    assert len(set(current)) == 2 and min(current) > old
    calls = []
    monkeypatch.setattr(teams, "post_message", lambda *args, **kw: calls.append((args, kw)))
    _dispatch(remote.remote, _event("qqbot", QQ_USER, f"答#{old} A", "80"))
    assert "已过期" in remote.sent[-1]["text"] and not calls
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "答 A", "81"))
    assert "带上" in remote.sent[-1]["text"] and not calls
    _dispatch(remote.remote, _event("qqbot", QQ_USER, f"答#{current[0]} A", "82"))
    assert len(calls) == 1 and calls[0][1]["expected"] == {"kind": "ask", "task": "t_b", "attempt": 1, "run_id": "r1"}


# --- what a QQ team can do after it stopped, finished or asked ---------------------------------------

STOPPED_ID = "5f3c2a10-1111-4222-8333-444455556666"


def _board(state, **over):
    return {"team_id": STOPPED_ID, "owner": OWNER, "title": "四句诗", "state": state, "round": 0,
            "origin": {"platform": "qqbot", "chat_id": QQ_USER, "user_id": QQ_USER}, **over}


@pytest.fixture
def boards(remote, monkeypatch):
    kept = {"b1": _board("stopped", stopped_at=time.time(), stop_confirmed=True)}
    monkeypatch.setattr("halowebui_teams.common.team_boards", lambda: list(kept))
    monkeypatch.setattr("halowebui_teams.common.read_team", kept.get)

    def update(slug, mutate):
        mutate(kept[slug])
        return kept[slug]
    monkeypatch.setattr("halowebui_teams.common.update_team", update)
    return kept


def test_qq_stopped_team_goes_on_by_a_word_or_its_number(remote, boards, monkeypatch):
    asked = []
    monkeypatch.setattr(remote.link, "continue_stopped", lambda owner, team_id: asked.append((owner, team_id)) or {"changed": True})
    monkeypatch.setattr(remote.link, "create", lambda *a, **k: pytest.fail("「接着做」 is not a goal"))
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "接着做"))["action"] == "skip"
    assert asked == [(OWNER, STOPPED_ID)] and "接着做了，做完的保留" in remote.sent[-1]["text"]
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 接着做 5f3c2a10", "78"))
    assert len(asked) == 2
    # stopped long ago: the word alone is a message to Hermes, the command still means this team
    boards["b1"]["stopped_at"] = time.time() - 3600
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "接着做", "79")) is None
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 接着做", "80"))
    assert len(asked) == 3
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 接着做 deadbeef", "81"))
    assert len(asked) == 3 and "没有找到" in remote.sent[-1]["text"]
    boards["b1"]["owner"] = "someone-else"
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 接着做 5f3c2a10", "82"))
    assert len(asked) == 3


def test_qq_goal_that_begins_with_the_word_is_still_a_goal(remote, boards, monkeypatch):
    goals = []
    monkeypatch.setattr(remote.link, "create", lambda owner, goal, *a, **k: goals.append(goal) or {"id": "t9", "title": goal})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 接着做 上次的登录页"))
    assert goals == ["接着做 上次的登录页"]


def test_qq_hears_again_of_a_team_put_back_to_work(remote, boards):
    key = f"team:{STOPPED_ID}"
    remote.remote.follow_again("b1", boards["b1"])
    assert remote.remote.jobs() == {}  # still stopped
    boards["b1"].update(state="running", round=1)
    remote.remote.follow_again("b1", boards["b1"])
    job = remote.remote.jobs()[key]
    assert (job["platform"], job["chat_id"], job["approved"]) == ("qqbot", QQ_USER, True)
    remote.remote.drop_job(key)
    remote.remote.follow_again("b1", boards["b1"])  # once per round
    assert remote.remote.jobs() == {}
    boards["b1"].update(round=2, origin={"platform": "qqbot", "chat_id": QQ_USER, "user_id": "STRANGER"})
    remote.remote.follow_again("b1", boards["b1"])
    assert remote.remote.jobs() == {}


def test_qq_stop_notice_says_how_to_go_on(remote, monkeypatch):
    remote.remote.put_job({"kind": "team", "id": STOPPED_ID, "owner": OWNER, "platform": "qqbot", "chat_id": QQ_USER,
                           "question": "g", "at": time.time(), "approved": True})
    monkeypatch.setattr(remote.link, "get", lambda *a: {"id": STOPPED_ID, "title": "四句诗", "status": "running", "phase": "stopped"})
    monkeypatch.setattr(remote.remote, "_live_snapshot", lambda job: None)
    remote.remote.tick()
    assert "已停止" in remote.sent[0]["text"] and "回「接着做」" in remote.sent[0]["text"] and "/team 接着做 5f3c2a10" in remote.sent[0]["text"]
    assert remote.remote.jobs() == {}


def test_qq_done_notice_of_a_held_release_is_not_plain_done(remote, monkeypatch):
    import halowebui_teams.notify as notify

    remote.remote.put_job({"kind": "team", "id": "7a1b2c3d-team-h", "owner": OWNER, "platform": "qqbot",
                           "chat_id": QQ_USER, "question": "g", "at": time.time(), "approved": True})
    monkeypatch.setattr(remote.link, "get", lambda *a: {"id": "7a1b2c3d-team-h", "title": "t", "status": "running", "phase": "completed"})
    board = {"team_id": "7a1b2c3d-team-h", "auto_deploy": True, "conclusion": {"status": "ready"}, "completed_at": 50,
             "project": {"name": "calc", "deploy": {"status": "skipped", "hold": True, "started_at": 100, "finished_at": 100,
                                                    "error": "验收未通过：1 项要求没有做到（导出）。已暂停自动推送部署"}}}
    monkeypatch.setattr("halowebui_teams.common.read_team", lambda slug: board)
    monkeypatch.setattr(notify, "_conclusion_markdown", lambda rec: "## 结论\n做好了。")
    monkeypatch.setattr(notify, "waits_for_deploy", lambda rec: False)
    remote.remote.tick()
    title = remote.sent[0]["text"].split("\n")[1]
    assert title.startswith("🟣") and title.endswith("做完了，发布被扣下，等你决定")


def test_qq_question_is_brought_up_once_more(remote, monkeypatch):
    import halowebui_teams.notify as notify
    import halowebui_teams.teams as teams

    key = f"team:{STOPPED_ID}"
    remote.remote.put_job({"kind": "team", "id": STOPPED_ID, "owner": OWNER, "platform": "qqbot", "chat_id": QQ_USER,
                           "question": "g", "at": time.time(), "approved": True})
    task = {"id": "t1", "key": "T1", "title": "写诗", "member": "poet",
            "block_reason": "QUESTION:\n1. 写哪个季节？\n   - A. 春天\n   - B. 冬天（推荐）"}
    board = {"team_id": STOPPED_ID, "title": "四句诗", "members": []}
    monkeypatch.setattr("halowebui_teams.common.read_team", lambda slug: board)
    monkeypatch.setattr(notify, "pending", lambda b, s: [("ask:t1:1", "ask", task)])
    monkeypatch.setattr(teams, "notice_ref", lambda t, kind: {"kind": kind})
    night = {"on": False}
    monkeypatch.setattr(notify, "_night", lambda: night["on"])

    def look():
        remote.remote._tick_prompts(key, remote.remote.jobs()[key], {"tasks": []})

    look()
    look()
    assert len(remote.sent) == 1 and "回「答 A」这样选" in remote.sent[0]["text"] and "回复这条消息" not in remote.sent[0]["text"]
    prompts = remote.remote.jobs()[key]["prompts"]
    prompts["ask:t1:1"]["at"] -= notify.ASK_AGAIN + 5
    remote.remote.update_job(key, prompts=prompts)
    night["on"] = True
    look()
    assert len(remote.sent) == 1  # not at night
    night["on"] = False
    look()
    look()
    assert len(remote.sent) == 2 and "还在等你回复" in remote.sent[1]["text"] and "【#" in remote.sent[1]["text"]


def test_qq_stop_ends_the_team_here_and_never_becomes_a_goal(remote, boards, monkeypatch):
    asked = []
    result = {"state": "stopped", "stop_confirmed": True, "unconfirmed_tasks": []}
    monkeypatch.setattr(remote.link, "stop", lambda owner, team_id: asked.append((owner, team_id)) or result)
    monkeypatch.setattr(remote.link, "create", lambda *a, **k: pytest.fail("「停止」 is not a goal"))
    boards["b1"] = _board("running")
    remote.remote.put_job({"kind": "team", "id": STOPPED_ID, "platform": "qqbot", "chat_id": QQ_USER, "owner": OWNER,
                           "at": time.time(), "approved": True})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 停止"))
    assert asked == [(OWNER, STOPPED_ID)]
    assert "🛑 已停止" in remote.sent[-1]["text"] and "回「接着做」" in remote.sent[-1]["text"]
    assert not remote.remote.jobs()  # told here: no second 「已停止」 from the bridge loop
    # the other ways to say it; a bare 「停止」 is Hermes' own
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "停止协作", "78"))
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/work 停止", "79"))
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 停止 #5f3c2a10", "80"))
    assert len(asked) == 4 and "要继续发 /team 接着做 5f3c2a10" in remote.sent[-1]["text"]
    assert _dispatch(remote.remote, _event("qqbot", QQ_USER, "停止", "81")) is None
    # a member that did not confirm: said so, and still followed
    result = {"state": "stopped", "stop_confirmed": False, "unconfirmed_tasks": [{"task_id": "t1"}]}
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 停止", "82"))
    assert "还有 1 个成员没确认停下" in remote.sent[-1]["text"]


def test_qq_stop_asks_which_of_several_and_says_when_there_is_none(remote, boards, monkeypatch):
    monkeypatch.setattr(remote.link, "stop", lambda *a: pytest.fail("nothing to stop yet"))
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 停止"))  # the only one is stopped already
    assert "没有正在进行的协作" in remote.sent[-1]["text"]
    boards["b1"] = _board("running")
    boards["b2"] = {**_board("paused"), "team_id": "deadbeef-0000-4000-8000-000000000000", "title": "另一个"}
    boards["b3"] = {**_board("running"), "team_id": "cafecafe-0000", "owner": "someone-else"}
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 停止", "78"))
    text = remote.sent[-1]["text"]
    assert "/team 停止 5f3c2a10" in text and "/team 停止 deadbeef" in text and "cafecafe" not in text
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 停止 cafecafe", "79"))
    assert "没有找到这个编号" in remote.sent[-1]["text"]


def test_a_goal_that_begins_with_stop_is_still_a_goal(remote, boards, monkeypatch):
    goals = []
    monkeypatch.setattr(remote.link, "create", lambda owner, goal, *a, **k: goals.append(goal) or {"id": "x", "title": goal})
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/team 停止维护的依赖有哪些"))
    assert goals == ["停止维护的依赖有哪些"]


def test_qq_says_nothing_while_the_members_are_being_stopped(remote, boards, monkeypatch):
    board = boards["b1"] = _board("stopped", stopped_at=time.time(), stop_confirmed=False)
    monkeypatch.setattr("halowebui_teams.common.board_slug", lambda team_id: "b1")
    monkeypatch.setattr(remote.remote, "_live_snapshot", lambda job: {"team": {"title": "四句诗", "phase": "attention"}, "tasks": []})
    remote.remote.put_job({"kind": "team", "id": STOPPED_ID, "platform": "qqbot", "chat_id": QQ_USER, "owner": OWNER,
                           "at": time.time(), "approved": True})
    remote.remote.tick()
    assert not remote.sent
    board["stopped_at"] -= 120  # nobody confirmed for minutes: that one needs the user
    remote.remote.tick()
    assert "需要你处理" in remote.sent[-1]["text"]
