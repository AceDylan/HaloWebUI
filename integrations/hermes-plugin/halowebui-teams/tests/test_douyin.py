"""抖音调研: bin/douyin-research against a fake douyin-open-cli, and the QR login that /douyin and
HaloWebUI's 抖音来源 share (no real Douyin, no real chat platform)."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from test_remote import OWNER, TG_USER, _dispatch, _event, remote  # noqa: F401 — remote is a fixture

PLUGIN = Path(__file__).resolve().parents[1]
BIN = PLUGIN / "bin" / "douyin-research"

FAKE_CLI = r'''#!/usr/bin/env python3
"""douyin-open-cli as far as douyin-research uses it; state in $FAKE_DOUYIN_STATE."""
import json, os, sys
path = os.environ["FAKE_DOUYIN_STATE"]
state = json.load(open(path))
args = sys.argv[1:]
state.setdefault("calls", []).append(" ".join(args[:2]))
def out(body):
    json.dump(state, open(path, "w"))
    print(json.dumps(body))
    sys.exit(0)
if args[:2] == ["auth", "status"]:
    out({"ok": True, "data": {"logged_in": state["auth"], "reauthorization_required": not state["auth"]}})
if args[:2] == ["auth", "login"]:
    if state.get("login_error"):
        out({"ok": False, "error": {"code": "LOGIN_FAIL", "message": "upstream down"}})
    if "--complete" in args and state.get("scanned"):
        state["auth"] = True
    if state["auth"]:
        out({"ok": True, "data": {"status": "success"}})
    qr = os.path.join(os.path.dirname(path), "qr.png")
    open(qr, "wb").write(b"png")
    body = {"status": "pending", "qr_image_path": qr,
            "expires_at": "2999-01-01T00:00:00.123456789+08:00"}
    if state.get("retry_after"):
        body["retry_after_seconds"] = state["retry_after"]
    out({"ok": True, "data": body})
if args[0] == "search":
    if not state["auth"]:
        out({"ok": False, "error": {"code": "AUTH_REQUIRED", "message": "login required"}})
    kind = args[1]
    keyword = args[args.index("--keyword") + 1]
    if kind == "users":
        out({"ok": True, "data": {"err_no": 0, "data": {"has_more": False, "result": [
            {"uid": "u1", "nickname": "Ai Agent", "follower_count": 1872, "signature": "链路全通"}]}}})
    out({"ok": True, "data": {"err_no": 0, "data": {"has_more": False, "video_list": [
        {"item_id": "v1", "title": keyword + " 上手实测", "nickname": "阿杰", "link": "https://www.douyin.com/video/1",
         "create_time": 1764800000, "duration": 61000, "statistics": {"digg_count": 1234}}]}}})
out({"ok": False, "error": {"code": "UNKNOWN", "message": "unexpected " + " ".join(args)}})
'''


@pytest.fixture
def cli(tmp_path, monkeypatch):
    """A fake douyin-open-cli (logged in unless a test says not) and a temp login state file."""
    fake = tmp_path / "douyin-open-cli"
    fake.write_text(FAKE_CLI)
    fake.chmod(0o755)
    state = tmp_path / "cli-state.json"
    state.write_text(json.dumps({"auth": True}))
    monkeypatch.setenv("DOUYIN_OPEN_CLI_BIN", str(fake))
    monkeypatch.setenv("FAKE_DOUYIN_STATE", str(state))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("HALO_DOUYIN_LOGIN", str(tmp_path / "douyin-login.json"))

    class Cli:
        def read(self):
            return json.loads(state.read_text())

        def set(self, **values):
            state.write_text(json.dumps({**self.read(), **values}))

    return Cli()


def _research(*args):
    done = subprocess.run([sys.executable, str(BIN), *args], capture_output=True, text=True, env=os.environ.copy())
    return json.loads(done.stdout)


def test_search_numbers_the_works_and_answers_a_repeat_from_the_cache(cli):
    first = _research("--kinds", "video", "AI Agent")
    assert first["status"] == "ok"
    evidence = first["evidence_items"][0]
    assert evidence["n"] == 1 and evidence["url"] == first["items"][0]["url"]
    assert "阿杰" in evidence["content"] and "1234" in evidence["content"]
    searches = [c for c in cli.read()["calls"] if c.startswith("search")]

    again = _research("--kinds", "video", "AI Agent")
    assert again["cached"] is True and again["items"] == first["items"]
    assert [c for c in cli.read()["calls"] if c.startswith("search")] == searches


def test_an_expired_login_sends_the_qr_and_the_waiting_douyin_starts_once_scanned(cli, remote, monkeypatch):
    import halowebui_teams.douyin as douyin

    started = []

    def start(owner, kind, question, key, origin, *, douyin=False):
        started.append((owner, kind, question, douyin))
        return {"kind": kind, "id": "chat-9"}

    monkeypatch.setattr(remote.link, "remote_start", start)
    cli.set(auth=False)

    _dispatch(remote.remote, _event("telegram", TG_USER, "/douyin 露营装备"))
    assert started == []
    assert any("photo" in m and m["chat"] == TG_USER for m in remote.sent)

    douyin.tick()  # not scanned yet: still waiting
    assert started == []

    cli.set(scanned=True)
    douyin.tick()
    assert started == [(OWNER, "answer", "露营装备", True)]
    assert any("已重新登录" in (m.get("text") or "") for m in remote.sent)
    assert douyin.pending() is None


def test_a_web_run_without_login_sends_the_qr_to_the_owners_telegram(cli, remote):
    import halowebui_teams.douyin as douyin

    cli.set(auth=False)
    record = douyin.research(["露营"], owner=OWNER)
    assert record["status"] == "auth_required"
    assert record["login"]["where"] == "telegram" and record["login"]["notified"] is True
    assert any("photo" in m and m["chat"] == TG_USER for m in remote.sent)
    assert "full_json" not in record


def test_user_url_is_encoded_and_creator_questions_include_users_kind(cli):
    import halowebui_teams.douyin as douyin

    res = douyin.research(["AI Agent"], owner=OWNER, question="找做 AI 技术分享的头部博主")
    assert res["status"] == "ok"
    users = [it for it in res["items"] if it["kind"] == "user"]
    assert len(users) == 1
    assert users[0]["url"] == "https://www.douyin.com/search/Ai%20Agent?type=user"


def test_second_douyin_while_qr_pending_replies_and_login_error_does_not_claim_notified(cli, remote, monkeypatch):
    import halowebui_teams.douyin as douyin
    from test_remote import QQ_USER

    monkeypatch.setattr(remote.link, "remote_start", lambda *a, **kw: {"kind": "answer", "id": "c1"})
    cli.set(auth=False, retry_after=300)

    ev1 = _event("qqbot", QQ_USER, "/douyin 露营装备", message_id="msg-qq-1")
    _dispatch(remote.remote, ev1)
    photos = [m for m in remote.sent if "photo" in m and m["chat"] == QQ_USER]
    assert len(photos) == 1 and photos[0]["reply_to"] == "msg-qq-1"

    # retry_after_seconds prevents immediate --complete polling
    calls_before = len(cli.read()["calls"])
    douyin.tick()
    assert len(cli.read()["calls"]) == calls_before

    # second /douyin while waiting sends a visible notice instead of silence
    sent_before = len(remote.sent)
    _dispatch(remote.remote, _event("qqbot", QQ_USER, "/douyin 咖啡", message_id="msg-qq-2"))
    assert any("等待" in (m.get("text") or "") or "正在等" in (m.get("text") or "") for m in remote.sent[sent_before:])

    # when login initiation fails, research() must not claim QR was sent to Telegram
    douyin._save({})
    cli.set(auth=False, login_error=True)
    rec = douyin.research(["露营"], owner=OWNER)
    assert rec["status"] == "auth_required"
    assert rec["login"]["notified"] is False and rec["login"]["where"] == ""


def test_concurrent_searches_serialize_cleanly(cli):
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(_research, "--kinds", "video", "并发测试A")
        f2 = pool.submit(_research, "--kinds", "video", "并发测试B")
        r1, r2 = f1.result(), f2.result()
    assert r1["status"] == "ok" and r2["status"] == "ok"
