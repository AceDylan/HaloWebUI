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
state.setdefault("argv", []).append(args)
def out(body):
    json.dump(state, open(path, "w"))
    print(json.dumps(body))
    sys.exit(0)
if args[:2] == ["auth", "status"]:
    if "status_data" in state:
        out({"ok": True, "data": state["status_data"]})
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
    if state.get("search_error"):
        out(state["search_error"])
    if state.get("auto_refresh"):
        state["auto_refresh"] = False
        state["auth"] = True
        state.pop("status_data", None)
    if not state["auth"]:
        out({"ok": False, "error": {"code": "AUTH_REQUIRED", "message": "login required"}})
    kind = args[1]
    if kind in (state.get("offline_kinds") or []):
        out({"ok": False,
             "data": {"err_no": 28001056, "err_msg": "该能力API已下线，不再支持调用"},
             "error": {"code": "API_ERROR", "message": "err_no=28001056 message=该能力API已下线，不再支持调用"}})
    keyword = args[args.index("--keyword") + 1]
    if kind == "users":
        out({"ok": True, "data": {"err_no": 0, "data": {"has_more": False, "result": [
            {"uid": "u1", "nickname": "Ai Agent", "follower_count": 1872, "signature": "链路全通",
             **({"avatar_thumb": {"url_list": ["https://p26-sign.douyinpic.com/avatar.jpeg"]}} if state.get("rich") else {})}]}}})
    if kind == "image-text" and state.get("rich"):
        out({"ok": True, "data": {"err_no": 0, "data": {"has_more": False, "data": [
            {"item_id": "7714560114434442929", "title": keyword + " 图文合集", "nickname": "小美",
             "share_url": "https://www.iesdouyin.com/share/video/7714560114434442929/",
             "cover": {"url_list": ["https://p26-sign.douyinpic.com/it-cover.webp", "https://p3-sign.douyinpic.com/it-cover.jpeg"]}}]}}})
    if kind == "video" and state.get("rich"):
        out({"ok": True, "data": {"err_no": 0, "data": {"has_more": False, "video_list": [
            {"item_id": "7629721369059609894", "title": keyword + " 上手实测", "nickname": "阿杰",
             "link": "https://www.iesdouyin.com/share/video/7629721369059609894/?scene_from=1",
             "cover": "https://p3-sign.douyinpic.com/v-cover.jpeg",
             "create_time": 1764800000, "duration": 61000, "statistics": {"digg_count": 1234}}]}}})
    out({"ok": True, "data": {"err_no": 0, "data": {"has_more": False, "video_list": [
        {"item_id": "v1", "title": keyword + " 上手实测", "nickname": "阿杰", "link": "https://www.douyin.com/video/1",
         "create_time": 1764800000, "duration": 61000, "statistics": {"digg_count": 1234}}]}}})
if args[:2] == ["video", "get"]:
    if not state["auth"]:
        out({"ok": False, "error": {"code": "AUTH_REQUIRED", "message": "login required"}})
    if state.get("video_get_raw_error"):
        out(state["video_get_raw_error"])
    if state.get("video_get_error"):
        out({"ok": True, "data": {"err_no": 500, "err_msg": "detail unavailable"}})
    payload = json.loads(args[args.index("--data") + 1])
    vmap = {}
    for vid in payload.get("VideoIds") or []:
        svid = str(vid)
        if svid == "7714560114434442929":
            vmap[svid] = {
                "ItemInfo": {
                    "BaseInfo": {"Id": vid, "CreateTime": 1764800000, "OpenUserId": "ou-1",
                                 "ItemTitle": "图文合集", "Desc": "第一张和第二张"},
                    "ShareInfo": {"Url": f"https://www.iesdouyin.com/share/video/{svid}/?did=99"},
                    "VideoInfo": {"Cover": {"UrlList": ["https://p26-sign.douyinpic.com/it-cover.jpeg"]}},
                    "StatisticsInfo": {"DiggCountI64": 88, "CommentCountI64": 5},
                    "Images": [
                        {"UrlList": ["https://p26-sign.douyinpic.com/s1.webp", "https://p26-sign.douyinpic.com/s1.jpeg"]},
                        {"UrlList": ["https://p26-sign.douyinpic.com/s2.webp", "https://p26-sign.douyinpic.com/s2.jpeg"]},
                    ],
                },
                "RelatedUserInfo": {f"{svid}.1": {"BaseInfo": {"OpenId": "ou-1", "Nickname": "小美"}}},
            }
        elif svid == "7629721369059609894":
            vmap[svid] = {
                "ItemInfo": {
                    "BaseInfo": {"Id": vid, "CreateTime": 1764800000, "OpenUserId": "ou-2",
                                 "ItemTitle": "上手实测", "Desc": "视频简介"},
                    "ShareInfo": {"Url": f"https://www.iesdouyin.com/share/video/{svid}/?did=11"},
                    "VideoInfo": {"Cover": {"UrlList": ["https://p3-sign.douyinpic.com/v-cover.jpeg"]}},
                    "StatisticsInfo": {"DiggCountI64": 1234},
                },
                "RelatedUserInfo": {f"{svid}.2": {"BaseInfo": {"OpenId": "ou-2", "Nickname": "阿杰"}}},
            }
    out({"ok": True, "data": {"err_no": 0, "data": {"VideoInfo": vmap, "NotExistVideos": []}}})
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


def test_images_flag_fetches_slides_prefers_jpeg_and_falls_back_on_detail_error(cli):
    cli.set(rich=True)
    # text-only first so we also prove --images does not collide with the text-only cache
    plain = _research("咖啡")
    assert "images" not in plain

    with_imgs = _research("--images", "--max-images", "4", "咖啡")
    assert with_imgs["status"] == "ok"
    assert "video get" in cli.read()["calls"]
    imgs = with_imgs["images"]
    assert len(imgs) == 3  # 2 image-text slides + 1 video cover, interleaved round-robin
    assert imgs[0]["image_kind"] == "image" and imgs[0]["url_list"][0].endswith(".jpeg")
    assert imgs[1]["image_kind"] == "cover"
    assert imgs[2]["image_kind"] == "image" and imgs[2]["index"] == 2 and imgs[2]["total"] == 2

    # explicit `images <url>` subcommand fetches only via video get without search
    calls_before = len(cli.read()["calls"])
    direct = _research("images", "https://www.douyin.com/note/7714560114434442929")
    new_calls = cli.read()["calls"][calls_before:]
    assert new_calls == ["video get"]
    assert direct["status"] == "ok" and len(direct["images"]) == 2
    assert direct["items"][0]["author"] == "小美"

    # video get failure still degrades to search cover URLs
    cli.set(rich=True, video_get_error=True)
    fallback = _research("--images", "--max-images", "3", "露营")
    assert fallback["status"] == "ok"
    assert len(fallback["images"]) == 2
    assert all(img["image_kind"] == "cover" for img in fallback["images"])
    assert fallback["images"][0]["url_list"][0].endswith(".jpeg")


def test_douyin_image_command_prefix_waiting_and_native_chat_delivery(cli, remote, monkeypatch):
    import io
    from PIL import Image
    import halowebui_teams.douyin as douyin
    from test_remote import QQ_USER

    started = []

    def start(owner, kind, question, key, origin, *, douyin=False, douyin_images=False):
        started.append((owner, kind, question, douyin, douyin_images))
        return {"kind": kind, "id": f"chat-{len(started)}"}

    monkeypatch.setattr(remote.link, "remote_start", start)

    # bare `/douyin 图` gives usage without starting a run
    _dispatch(remote.remote, _event("telegram", TG_USER, "/douyin 图"))
    assert started == []
    assert any("用法：/douyin 图" in (m.get("text") or "") for m in remote.sent)

    # `/douyin 图 咖啡探店` strips prefix and sets douyin_images=True
    _dispatch(remote.remote, _event("telegram", TG_USER, "/douyin 图 咖啡探店"))
    assert started[-1] == (OWNER, "answer", "咖啡探店", True, True)
    assert any("含图" in (m.get("text") or "") for m in remote.sent)

    # expired login preserves douyin_images=True after QR scan
    cli.set(auth=False)
    _dispatch(remote.remote, _event("telegram", TG_USER, "/douyin 图片 露营装备"))
    assert len(started) == 1
    cli.set(scanned=True)
    douyin.tick()
    assert started[-1] == (OWNER, "answer", "露营装备", True, True)

    # WebP bytes converted to JPEG for both Telegram and QQ; QQ caps count and notes remainder
    buf = io.BytesIO()
    Image.new("RGB", (4, 4), (20, 120, 220)).save(buf, format="WEBP")
    webp_bytes = buf.getvalue()

    img_entries = [
        {"id": f"file-000{i}-abcd", "content_type": "image/webp", "title": f"作品{i}",
         "author": "作者A", "work_url": f"https://www.iesdouyin.com/share/video/{i}/", "index": i, "total": 5}
        for i in range(1, 6)
    ]
    monkeypatch.setattr(remote.link, "remote_media", lambda owner, kind, run_id, fid: webp_bytes)
    remote.sent.clear()
    qq_job = {"platform": "qqbot", "chat_id": QQ_USER, "kind": "answer", "id": "c-qq", "owner": OWNER, "question": "q"}
    remote.remote._send_run_images(qq_job, {"images": img_entries, "picture": True, "url": "/answer/c-qq"})
    qq_photos = [m for m in remote.sent if "photo" in m and m["chat"] == QQ_USER]
    assert len(qq_photos) == 3  # qqbot cap 4 minus 1 when 结论配图 already sent
    assert all(p["photo"].endswith(".jpg") for p in qq_photos)
    assert any("已发 3/5 张抖音图片" in (m.get("text") or "") for m in remote.sent)

    # Telegram receives all 5 (within cap 6) with work_url in caption
    remote.sent.clear()
    tg_job = {"platform": "telegram", "chat_id": TG_USER, "kind": "answer", "id": "c-tg", "owner": OWNER, "question": "q"}
    remote.remote._send_run_images(tg_job, {"images": img_entries, "picture": False, "url": "/answer/c-tg"})
    tg_photos = [m for m in remote.sent if "photo" in m and m["chat"] == TG_USER]
    assert len(tg_photos) == 5
    assert "https://www.iesdouyin.com/share/video/1/" in (tg_photos[0].get("text") or "")

    # all media fetches failing posts a graceful fallback notice
    def fail_media(*a, **kw):
        raise remote.link.HaloError(502, "down")

    monkeypatch.setattr(remote.link, "remote_media", fail_media)
    remote.sent.clear()
    remote.remote._send_run_images(tg_job, {"images": img_entries[:2], "url": "/answer/c-tg"})
    assert not any("photo" in m for m in remote.sent)
    assert any("没能发到聊天" in (m.get("text") or "") for m in remote.sent)


def test_douyin_research_ssrf_allowlist_and_webp_normalization():
    import importlib.machinery
    import importlib.util
    import io
    from PIL import Image

    loader = importlib.machinery.SourceFileLoader("douyin_research_bin", str(BIN))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)

    assert mod._allowed_image_host("p26-sign.douyinpic.com") is True
    assert mod._allowed_image_host("p3.byteimg.com") is True
    assert mod._allowed_image_host("douyinpic.com.evil.com") is False
    assert mod._allowed_image_host("127.0.0.1") is False

    buf = io.BytesIO()
    Image.new("RGBA", (6, 6), (255, 0, 0, 128)).save(buf, format="WEBP")
    out, ct, ext = mod._normalize_image_bytes(buf.getvalue(), "image/webp")
    assert ct == "image/jpeg" and ext == ".jpg" and out[:3] == b"\xff\xd8\xff"
    assert mod._normalize_image_bytes(b"not an image") is None


def _bin_module():
    import importlib.machinery
    import importlib.util

    loader = importlib.machinery.SourceFileLoader("douyin_research_bin", str(BIN))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


def test_interleave_gives_every_keyword_a_turn_and_drops_reposts():
    mod = _bin_module()

    def work(n, kw, title):
        return {"kind": "video", "id": f"work:{n}", "keyword": kw, "title": title}

    first = [work(i, "甲", f"甲的第{i}条作品标题足够长") for i in range(8)]
    second = [work(10 + i, "乙", f"乙的第{i}条作品标题足够长") for i in range(8)]
    third = [
        work(20, "丙", "#杨幂 杨幂怀孕停工养胎，生父被爆竟然是他"),
        work(21, "丙", "杨幂怀孕停工养胎，生父被爆竟然是他 #明星 @某某"),  # a repost under another ID
        work(22, "丙", "#杨幂"),  # too short to tell apart: kept
        work(23, "丙", "#杨幂"),
    ]
    out = mod.interleave([first, second, third])
    assert [i["keyword"] for i in out[:7]] == ["甲", "乙", "丙", "甲", "乙", "甲", "乙"]  # 丙's 2nd is the repost
    assert {i["keyword"] for i in out[:16]} == {"甲", "乙", "丙"}
    assert [i["id"] for i in out if i["keyword"] == "丙"] == ["work:20", "work:22", "work:23"]
    users = [{"kind": "user", "id": "user:1", "title": "同名博主"}, {"kind": "user", "id": "user:2", "title": "同名博主"}]
    assert len(mod.interleave([users])) == 2


def test_research_forwards_sort_and_days_and_ignores_bad_values(cli):
    import halowebui_teams.douyin as douyin

    res = douyin.research(["露营装备"], owner=OWNER, question="最近最火的露营装备", sort="likes", days=7)
    assert res["status"] == "ok"
    video = [a for a in cli.read()["argv"] if a[:2] == ["search", "video"]][-1]
    image_text = [a for a in cli.read()["argv"] if a[:2] == ["search", "image-text"]][-1]
    assert video[video.index("--sort-type") + 1] == "1" and video[video.index("--publish-time") + 1] == "7"
    assert image_text[image_text.index("--sort-type") + 1] == "1" and "--publish-time" not in image_text

    douyin.research(["露营好物"], owner=OWNER, question="露营好物", sort="hot", days=30)
    last = [a for a in cli.read()["argv"] if a[:2] == ["search", "video"]][-1]
    assert "--sort-type" not in last and "--publish-time" not in last


def test_token_expired_skips_precheck_qr_so_cli_can_auto_refresh(cli, remote, monkeypatch):
    import halowebui_teams.douyin as douyin

    started = []

    def start(owner, kind, question, key, origin, *, douyin=False):
        started.append((owner, kind, question, douyin))
        return {"kind": kind, "id": "chat-refresh"}

    monkeypatch.setattr(remote.link, "remote_start", start)
    cli.set(
        auth=False,
        auto_refresh=True,
        status_data={
            "logged_in": False,
            "credential_status": "expired",
            "expires_at": "2026-12-04T22:44:00+08:00",
            "reauthorization_required": True,
            "reauthorization_reason": "token_expired",
            "missing_scopes": [],
        },
    )

    st = _research("status")
    assert st["status"] == "token_expired" and st["ok"] is False
    assert st["reauthorization_reason"] == "token_expired"

    # `/douyin 状态` tells the user it will auto-refresh instead of demanding a QR scan
    _dispatch(remote.remote, _event("telegram", TG_USER, "/douyin 状态"))
    assert "自动尝试续期" in remote.sent[-1]["text"]

    # `/douyin 主题` proceeds directly without issuing a QR login first
    remote.sent.clear()
    _dispatch(remote.remote, _event("telegram", TG_USER, "/douyin 氛围编程"))
    assert started == [(OWNER, "answer", "氛围编程", True)]
    assert not any("photo" in m for m in remote.sent)
    assert "auth login" not in cli.read()["calls"]

    # When the CLI subsequently searches, auto-refresh succeeds with zero QR code sent
    res = douyin.research(["氛围编程"], owner=OWNER)
    assert res["status"] == "ok"
    assert not any("photo" in m for m in remote.sent)

    # If refresh truly fails with AUTH_REQUIRED, search triggers the QR code; a follow-up /douyin queues on it
    cli.set(
        auth=False,
        auto_refresh=False,
        status_data={
            "logged_in": False,
            "credential_status": "expired",
            "reauthorization_required": True,
            "reauthorization_reason": "token_expired",
        },
    )
    failed = douyin.research(["需要重登"], owner=OWNER)
    assert failed["status"] == "auth_required" and failed["login"]["notified"] is True
    assert any("photo" in m and m["chat"] == TG_USER for m in remote.sent)

    sent_before = len(remote.sent)
    _dispatch(remote.remote, _event("telegram", TG_USER, "/douyin 排队测试"))
    assert len(started) == 1  # queued on the active pending QR instead of starting early
    assert any("正在等刚才那张" in (m.get("text") or "") for m in remote.sent[sent_before:])


def test_unrelated_missing_scopes_are_ok_and_missing_search_scope_requires_auth(cli):
    cli.set(
        auth=True,
        status_data={
            "logged_in": True,
            "credential_status": "valid",
            "expires_at": "2026-12-05T06:27:32+08:00",
            "reauthorization_required": True,
            "reauthorization_reason": "scope_insufficient",
            "missing_scopes": ["aweme_ai.avatar.manage", "douyin_comment_write"],
        },
    )
    ok_state = _research("status")
    assert ok_state["status"] == "ok" and ok_state["ok"] is True

    cli.set(
        auth=True,
        status_data={
            "logged_in": True,
            "credential_status": "valid",
            "reauthorization_required": True,
            "reauthorization_reason": "scope_insufficient",
            "missing_scopes": ["aweme.dy.video_search_v3"],
        },
    )
    need_auth = _research("status")
    assert need_auth["status"] == "auth_required"
    assert need_auth["missing_search_scopes"] == ["aweme.dy.video_search_v3"]


def test_refresh_failure_and_api_offline_fail_fast_without_sending_qr(cli, remote):
    import halowebui_teams.douyin as douyin

    # Transient refresh failure aborts after 1 call and does not send a QR
    cli.set(search_error={"ok": False, "error": {"code": "AUTH_REFRESH_FAILED", "message": "refresh timed out"}})
    rec = douyin.research(["词1", "词2", "词3"], owner=OWNER)
    assert rec["status"] == "error" and rec["code"] == "AUTH_REFRESH_FAILED"
    assert "refresh timed out" in rec["error"]
    assert len([c for c in cli.read()["calls"] if c.startswith("search")]) == 1
    assert not any("photo" in m for m in remote.sent)

    # 28001056 on both kinds skips remaining keywords (2 calls instead of 6) and sets singular error
    cli.set(search_error=None, offline_kinds=["video", "image-text"], calls=[])
    rec = douyin.research(["词A", "词B", "词C"], owner=OWNER)
    assert rec["status"] == "error" and rec["code"] == "API_OFFLINE"
    assert "28001056" in rec["error"] and "重新扫码无法解决" in rec["error"]
    assert len([c for c in cli.read()["calls"] if c.startswith("search")]) == 2
    assert not any("photo" in m for m in remote.sent)

    # Partial offline: video offline but image-text still online keeps returning results
    cli.set(offline_kinds=["video"], calls=[])
    partial = douyin.research(["词D", "词E"], owner=OWNER)
    assert partial["status"] == "ok" and len(partial["items"]) >= 1
    assert len([c for c in cli.read()["calls"] if c == "search video"]) == 1
    assert len([c for c in cli.read()["calls"] if c == "search image-text"]) == 2

    # CLI 1.0.12 removed `search` root command: aborts after 1 call
    cli.set(
        offline_kinds=[],
        calls=[],
        search_error={
            "ok": False,
            "error": {"code": "INVALID_ARGUMENT", "message": 'unknown command "search" for "douyin-open-cli"'},
        },
    )
    removed = douyin.research(["词F", "词G"], owner=OWNER)
    assert removed["status"] == "error" and removed["code"] == "API_OFFLINE"
    assert "已移除该命令" in removed["error"]
    assert len([c for c in cli.read()["calls"] if c.startswith("search")]) == 1

    # CLI 1.0.12 removed `video get` (Cobra reports unknown flag: --data on `video`)
    cli.set(
        search_error=None,
        video_get_raw_error={"ok": False, "error": {"code": "INVALID_ARGUMENT", "message": "unknown flag: --data"}},
    )
    img_err = _research("images", "7714560114434442929")
    assert img_err["status"] == "error" and img_err["code"] == "API_OFFLINE"
    assert "video get" in img_err["error"] and "重新扫码无法解决" in img_err["error"]
