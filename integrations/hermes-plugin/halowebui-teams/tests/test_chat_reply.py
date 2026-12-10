"""Telegram: a reply to a HaloWebUI push goes on in that chat (no real Telegram, no real HaloWebUI)."""

import asyncio
import json
from types import SimpleNamespace

import pytest

TG_USER = "5550001"
OWNER = "u1"
CHAT = "0a1b2c3d-0000-4000-8000-000000000001"
URL = f"https://halo.example/c/{CHAT}"


@pytest.fixture
def linked(tmp_path, monkeypatch):
    import halowebui_teams.chat_reply as chat_reply
    import halowebui_teams.link as link
    import halowebui_teams.remote as remote
    import halowebui_teams.tg as tg

    cfg = tmp_path / "halo-teams.json"
    cfg.write_text(json.dumps({
        "halowebui": {"url": "http://127.0.0.1:9", "public_url": "https://halo.example"},
        "telegram": {"owners": {TG_USER: OWNER}},
    }))
    monkeypatch.setenv("HALO_TEAMS_LINK_FILE", str(cfg))
    monkeypatch.setenv("HALO_REMOTE_JOBS", str(tmp_path / "jobs.json"))
    monkeypatch.setenv("HALO_TEAMS_TG_STORE", str(tmp_path / "tg.json"))
    link._cache.update(mtime=None, data={})
    sent = []

    class Adapter:
        platform = SimpleNamespace(value="telegram")

        async def send(self, chat_id, text, reply_to=None, metadata=None):
            sent.append({"chat": chat_id, "text": text, "reply_to": reply_to})
            return SimpleNamespace(success=True, message_id="m1")

        async def send_image_file(self, chat_id, path, caption=None, metadata=None):
            sent.append({"chat": chat_id, "photo": open(path, "rb").read(), "text": caption})
            return SimpleNamespace(success=True)

        async def send_document(self, chat_id, path, caption=None, metadata=None):
            sent.append({"chat": chat_id, "document": path.rsplit("/", 1)[-1], "text": caption})
            return SimpleNamespace(success=True)

        async def send_video(self, chat_id, path, caption=None, metadata=None):
            sent.append({"chat": chat_id, "video": path.rsplit("/", 1)[-1], "text": caption})
            return SimpleNamespace(success=True)

    remote._state["adapters"]["telegram"] = Adapter()
    monkeypatch.setattr(remote, "ready", lambda platform: platform == "telegram")
    monkeypatch.setattr(tg, "ready", lambda: True)
    monkeypatch.setattr(remote, "_from_thread", lambda make: asyncio.run(make()))
    yield SimpleNamespace(chat_reply=chat_reply, link=link, remote=remote, tg=tg, sent=sent)
    remote._state["adapters"].clear()


def _event(text, quoted, reply_to="900", user=TG_USER):
    from gateway.platforms.event import MessageEvent
    from gateway.session import Platform, SessionSource

    source = SessionSource(platform=Platform("telegram"), chat_id=user, user_id=user, user_name="Ace")
    return MessageEvent(text=text, source=source, user_id=user, message_id="77",
                        reply_to_message_id=reply_to, reply_to_text=quoted)


def _run(linked, event):
    async def main():
        result = linked.tg.on_pre_gateway_dispatch(event=event)
        await asyncio.sleep(0)
        for task in list(linked.tg._tasks):
            await task
        return result

    return asyncio.run(main())


def test_which_quoted_messages_are_pushes(linked):
    quoted = linked.chat_reply.quoted_chat
    assert quoted(f"🚭 Hub戒烟打卡组件 - {URL}\n\n✅ 官方 Claude 运行 … 已完成\n\n做好了") == CHAT
    assert quoted(f"⏳ Hermes 请求执行命令\n🛡️ Codex 终审规则优化 - {URL}\n\n命令: rm") == CHAT
    assert quoted(f"……后半段正文\n\n🌐 {URL}") == CHAT  # a later part of a long push
    assert quoted(f"🌐 {URL}") == CHAT  # the caption of a file sent with it
    assert quoted(f"标题 - https://halo.example/c/{CHAT.upper()}") == CHAT
    # a Hermes answer that only mentions a chat link in its text, another host, a runner report's
    # Hermes-session link (its reply goes on in the runner, Hermes' own fast path)
    assert quoted(f"第一行\n第二行\n你可以打开 {URL}") is None
    assert quoted(f"标题 - https://evil.example/c/{CHAT}") is None
    assert quoted("✅ agy 运行 x\n\n🌐 网页查看：https://halo.example/c/20261208_190801_fcbf3aae") is None
    assert quoted("") is None


def test_a_reply_goes_on_in_the_chat_and_its_answer_comes_back(linked, monkeypatch):
    calls = []

    def reply(owner, chat_id, text, key, approval=False):
        calls.append((owner, chat_id, text, key, approval))
        return {"kind": "chat", "chat_id": chat_id, "title": "Hub 戒烟打卡组件", "message_id": "m-a"}

    monkeypatch.setattr(linked.link, "chat_reply", reply)
    result = _run(linked, _event("继续，把天气也加上", f"🚭 Hub戒烟打卡组件 - {URL}\n\n已完成"))
    assert result == {"action": "skip", "reason": "reply to a HaloWebUI push"}
    assert calls == [(OWNER, CHAT, "继续，把天气也加上", f"telegram:{TG_USER}:77", False)]
    assert "已接着网页对话「Hub 戒烟打卡组件」" in linked.sent[-1]["text"] and linked.sent[-1]["reply_to"] == "77"
    job = linked.remote.jobs()["chat:m-a"]
    assert job["chat"] == CHAT and job["reply_to"] == "77" and job["owner"] == OWNER

    states = iter([
        {"status": "running"},
        {"status": "done", "title": "Hub 戒烟打卡组件", "text": "加好了，天气在第一行。",
         "media": [{"id": "f1", "name": "shot.png", "content_type": "image/png"},
                   {"id": "f2", "name": "clip.mp4", "content_type": "video/mp4"}]},
    ])
    monkeypatch.setattr(linked.link, "chat_reply_state", lambda owner, chat_id, message_id: next(states))
    monkeypatch.setattr(linked.link, "chat_file", lambda owner, chat_id, file_id: b"PNG" if file_id == "f1" else b"MP4")
    linked.remote.tick()
    assert len(linked.sent) == 1  # still answering
    linked.remote.tick()
    answer = linked.sent[1]
    # headed like a push (title - link): replying to the answer goes on again
    assert answer["text"].startswith(f"💬 Hub 戒烟打卡组件 - {URL}\n\n加好了")
    assert answer["reply_to"] == "77"
    assert linked.chat_reply.quoted_chat(answer["text"]) == CHAT
    assert linked.sent[2]["photo"] == b"PNG" and linked.sent[2]["text"] == f"🌐 {URL}"
    assert linked.sent[3]["video"] == "clip.mp4"
    assert linked.remote.jobs() == {}


def test_an_approval_push_is_answered_from_telegram(linked, monkeypatch):
    calls = []

    def reply(owner, chat_id, text, key, approval=False, approval_ref=""):
        calls.append((text, approval, approval_ref))
        return {"kind": "approval", "chat_id": chat_id, "title": "清理构建", "choice": "once", "label": "允许（这一次）"}

    monkeypatch.setattr(linked.link, "chat_reply", reply)
    _run(linked, _event("允许", f"⏳ Hermes 请求执行命令 [{'a' * 32}]\n清理构建 - {URL}\n\n命令: rm -rf build"))
    assert calls == [("允许", True, "a" * 32)]
    assert linked.sent[-1]["text"].startswith("已提交「允许（这一次）」") and linked.remote.jobs() == {}


def test_what_halowebui_refuses_is_said_with_the_chats_link(linked, monkeypatch):
    def refuse(*args, **kwargs):
        raise linked.link.HaloError(409, "网页里这个对话还在回答上一条，等它答完再回复。")

    monkeypatch.setattr(linked.link, "chat_reply", refuse)
    _run(linked, _event("再加一个", f"标题 - {URL}"))
    assert linked.sent[-1]["text"] == f"⚠️ 网页里这个对话还在回答上一条，等它答完再回复。\n🌐 {URL}"


def test_a_failed_turn_is_told_and_others_pass_through(linked, monkeypatch):
    monkeypatch.setattr(linked.link, "chat_reply", lambda *a, **k: {"kind": "chat", "title": "t", "message_id": "m-b"})
    _run(linked, _event("继续", f"t - {URL}"))
    monkeypatch.setattr(linked.link, "chat_reply_state",
                        lambda *a: {"status": "failed", "title": "t", "error": "模型限流"})
    linked.remote.tick()
    assert linked.sent[-1]["text"] == f"⚠️ 「t」这一轮没答完：模型限流\n🌐 {URL}"
    assert linked.remote.jobs() == {}
    # not a push, a stranger, no reply: Hermes handles them as before
    assert linked.tg.on_pre_gateway_dispatch(event=_event("继续", "Hermes 的普通回答")) is None
    assert linked.tg.on_pre_gateway_dispatch(event=_event("继续", f"t - {URL}", user="999")) is None
    assert linked.tg.on_pre_gateway_dispatch(event=_event("继续", f"t - {URL}", reply_to=None)) is None


@pytest.mark.parametrize("stamp", ["b" * 32, ""])
def test_approval_handoff_preserves_exact_push_or_leaves_legacy_unbound(linked, monkeypatch, stamp):
    """Exercise the actual bridge without a real Telegram gateway transport."""
    captured = []
    def submit(owner, cid, text, key, *, approval, approval_ref=""):
        captured.append((owner, cid, approval, approval_ref))
        return {"kind": "approval", "title": "test", "label": "允许一次"}

    monkeypatch.setattr(linked.link, "chat_reply", submit)
    source = SimpleNamespace(chat_id=TG_USER, platform=SimpleNamespace(value="telegram"))
    marker = f" [{stamp}]" if stamp else ""
    event = SimpleNamespace(message_id="91", reply_to_text=f"⏳ Hermes 请求执行命令{marker}\ntitle - {URL}")
    asyncio.run(linked.chat_reply.continue_chat(source, OWNER, CHAT, "允许", event))
    assert captured == [(OWNER, CHAT, True, stamp)]
    assert "以 Hermes 确认结果为准" in linked.sent[-1]["text"]
