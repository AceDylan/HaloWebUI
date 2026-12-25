"""The video library: videos Hermes or a runner hands over are listed in the video studio.

Throwaway SQLite database, schema from the app's own migrations (as test_image_studio_items).
"""

import hashlib
import io
import os
import sys
import tempfile
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="halo-video-library-test-"))
os.environ["DATA_DIR"] = str(_TMP)
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP}/webui.db"
os.environ.setdefault("WEBUI_SECRET_KEY", "video-library-test-secret")
os.environ.setdefault("HALO_RUNTIME_MIGRATION_DONE", "true")

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import open_webui.config  # noqa: E402,F401  (runs the Alembic migrations)
from open_webui.internal.db import get_db  # noqa: E402
from open_webui.models.chats import Chat  # noqa: E402
from open_webui.models.image_studio import ImageStudioItems  # noqa: E402
from open_webui.routers import video_studio  # noqa: E402
from open_webui.utils.auth import get_verified_user  # noqa: E402
from open_webui.utils.video_library import is_video_brief, mark_video_chat, record_video  # noqa: E402


class _User:
    def __init__(self, id: str):
        self.id = id
        self.role = "user"


def _client(user_id: str) -> TestClient:
    app = FastAPI()
    app.include_router(video_studio.router, prefix="/api/v1/video-studio")
    app.dependency_overrides[get_verified_user] = lambda: _User(user_id)
    return TestClient(app)


def _add_chat(chat_id: str, user_id: str, title: str):
    with get_db() as db:
        db.add(Chat(id=chat_id, user_id=user_id, title=title, chat={}, created_at=1, updated_at=1, meta={}))
        db.commit()


def test_a_video_fetched_twice_is_listed_once_with_its_latest_copy():
    for file_id in ("f-1", "f-2"):
        assert record_video(
            "vid-ann", file_id=file_id, name="/root/out/片头.mp4", size=1234,
            content_type="video/mp4", chat_id="chat-a", origin="runner",
            content_sha256=hashlib.sha256(b"file").hexdigest(),
        )
    rows = ImageStudioItems.get_items_by_user_id("vid-ann", kind="video")
    assert len(rows) == 1
    data = rows[0].data
    assert data["fileId"] == "f-2" and data["url"] == "/api/v1/files/f-2/content"
    assert data["name"] == "片头.mp4" and data["title"] == "片头"
    assert data["origin"] == "runner" and data["chatId"] == "chat-a"


def test_the_library_comes_a_page_at_a_time_with_titles_and_search():
    _add_chat("chat-b", "vid-bob", "电脑的历史")
    for index in range(5):
        record_video(
            "vid-bob", file_id=f"b{index}", name=f"clip-{index}.mp4", size=index + 1,
            content_type="video/mp4", chat_id="chat-b" if index != 3 else "gone",
            created_at_ms=1_700_000_000_000 + index * 1000,
        )
    client = _client("vid-bob")
    first = client.get("/api/v1/video-studio/items?limit=2").json()
    assert [item["data"]["name"] for item in first["items"]] == ["clip-4.mp4", "clip-3.mp4"]
    assert first["items"][0]["data"]["chatTitle"] == "电脑的历史"
    # a chat deleted since: no way back, the video stays
    assert "chatId" not in first["items"][1]["data"]
    assert first["next"]
    second = client.get(f"/api/v1/video-studio/items?limit=2&before={first['next']}").json()
    assert [item["data"]["name"] for item in second["items"]] == ["clip-2.mp4", "clip-1.mp4"]
    found = client.get("/api/v1/video-studio/items?q=CLIP-0").json()
    assert [item["data"]["name"] for item in found["items"]] == ["clip-0.mp4"]
    assert found["next"] is None
    item_id = found["items"][0]["id"]
    assert client.get("/api/v1/video-studio/items", params={"item_id": item_id}).json()["items"] == found["items"]
    assert _client("vid-eve").get("/api/v1/video-studio/items", params={"item_id": item_id}).json()["items"] == []
    # someone else's library is their own
    assert _client("vid-eve").get("/api/v1/video-studio/items").json()["items"] == []


def test_card_title_search_keeps_filename_matches_and_pages_only_matching_videos():
    user = "vid-title-search"
    chat_id = "vid-title-chat"
    _add_chat(chat_id, user, "睡眠质量 Sleep%_ 访谈")
    for index, metadata in enumerate((
        {"chat_id": chat_id},
        {"origin": "runner", "run": {"title": "睡眠质量 sLeEp%_ 剪辑", "run_id": "r"}},
        {"origin": "runner", "run": {"title": "SleepXX (different title)", "run_id": "s"}},
        {},
    )):
        record_video(user, file_id=f"search-{index}", name="final.mp4", size=100,
                     content_type="video/mp4", created_at_ms=1_700_000_000_000 + index * 1000, **metadata)
    client = _client(user)

    def page(**params):
        result = client.get("/api/v1/video-studio/items", params=params)
        assert result.status_code == 200
        return result.json()

    assert page(limit=1)["items"][0]["data"]["fileId"] == "search-3"
    first = page(q=" 睡眠质量 SLEEP%_ ", limit=1)
    assert [(row["data"]["fileId"], row["data"]["runTitle"]) for row in first["items"]] == [
        ("search-1", "睡眠质量 sLeEp%_ 剪辑")]
    assert first["next"]
    second = page(q="睡眠质量 SLEEP%_", limit=1, before=first["next"])
    assert [(row["data"]["fileId"], row["data"]["chatTitle"]) for row in second["items"]] == [
        ("search-0", "睡眠质量 Sleep%_ 访谈")]
    assert second["next"] is None
    assert len(page(q="SLEEP%_")["items"]) == 2
    assert len(page(q="FINAL.MP4")["items"]) == 4  # filename remains searchable under a different card title

    with get_db() as db:
        db.get(Chat, chat_id).title = "新的对话标题"
        db.commit()
    assert [row["data"]["chatTitle"] for row in page(q="新的对话")["items"]] == ["新的对话标题"]
    assert not page(q="访谈")["items"]


def test_deleted_or_other_users_chat_never_provides_a_search_match_or_returned_title():
    from open_webui.models.image_studio import ImageStudioItemForm

    owner, other, foreign_chat = "vid-title-owned", "vid-title-other", "vid-title-foreign"
    _add_chat(foreign_chat, other, "绝不能展示的外部标题")
    client = _client(owner)
    for index, chat_id in enumerate((foreign_chat, "vid-title-deleted")):
        ImageStudioItems.upsert_items(owner, [ImageStudioItemForm(
            id=f"vid-title-legacy-{index}", kind="video", data={
                "fileId": f"vid-title-{index}", "name": "common.mp4", "chatId": chat_id,
                "chatTitle": "过期的缓存标题", "runTitle": "仍属于我的任务",
            },
        )])
    record_video(other, file_id="foreign-vid", name="common.mp4", size=10,
                 content_type="video/mp4", chat_id=foreign_chat)
    url = "/api/v1/video-studio/items"
    for private_or_stale in ("外部标题", "过期的缓存"):
        assert client.get(url, params={"q": private_or_stale}).json()["items"] == []
    results = client.get(url, params={"q": "属于我的任务"}).json()["items"]
    assert len(results) == 2
    assert all("chatTitle" not in row["data"] and "chatId" not in row["data"] for row in results)
    assert not _client(other).get(url, params={"q": "属于我的任务"}).json()["items"]


def test_taking_a_video_out_touches_only_the_library():
    item_id = record_video("vid-cat", file_id="c1", name="a.mp4", size=9, content_type="video/mp4")
    assert _client("vid-eve").delete(f"/api/v1/video-studio/items/{item_id}").status_code == 404
    assert _client("vid-cat").delete("/api/v1/video-studio/items/gallery_x").status_code == 404
    assert _client("vid-cat").delete(f"/api/v1/video-studio/items/{item_id}").json() == {"deleted": True, "freed": 0}
    assert ImageStudioItems.get_items_by_user_id("vid-cat", kind="video") == []


def test_hermes_files_record_videos_but_not_other_files(monkeypatch):
    from open_webui.storage.provider import Storage
    from open_webui.utils import hermes_agent

    monkeypatch.setattr(Storage, "upload_file", lambda stream, name: (len(stream.read()), f"/tmp/{name}"))
    user = _User("vid-dan")
    url = hermes_agent._store_generated_file(
        None, user, {"chat_id": "chat-d", "media_origin": "runner"}, "成片.mp4", b"x" * 10, "video/mp4"
    )
    hermes_agent._store_generated_file(None, user, {"chat_id": "chat-d"}, "封面.png", io.BytesIO(b"png"), "image/png")
    rows = ImageStudioItems.get_items_by_user_id("vid-dan", kind="video")
    assert len(rows) == 1
    assert rows[0].data["url"] == url
    assert rows[0].data["origin"] == "runner" and rows[0].data["chatId"] == "chat-d"


def test_hermes_delivery_separates_versions_and_keeps_the_cover_only_for_an_exact_replay(monkeypatch):
    from open_webui.models.image_studio import ImageStudioItemForm
    from open_webui.storage.provider import Storage
    from open_webui.utils import hermes_agent, video_cover
    from open_webui.utils.video_library import set_video_fields

    user = _User("vid-direct-revisions")
    # Do not adopt a pre-upgrade row merely because name and length match.
    legacy = "video_" + hashlib.sha1("final.mp4\x004".encode()).hexdigest()[:24]
    ImageStudioItems.upsert_items(user.id, [ImageStudioItemForm(id=legacy, kind="video",
        data={"fileId": "legacy", "name": "final.mp4", "size": 4, "cover": "legacy-cover"})])
    uploaded = []
    def store(stream, name):
        # Assert that the bytes hashed are the same bytes handed to storage.
        uploaded.append(b"".join(iter(lambda: stream.read(2), b"")))
        return len(uploaded[-1]), f"/fake/{name}"
    covers = []
    monkeypatch.setattr(Storage, "upload_file", store)
    monkeypatch.setattr(video_cover, "start", lambda req, user, item: covers.append(item))

    def deliver(chat, msg, body):
        file_url = hermes_agent._store_generated_file(None, user, {"chat_id": chat, "message_id": msg},
                                                      "final.mp4", io.BytesIO(body), "video/mp4")
        assert uploaded[-1] == body
        row = ImageStudioItems.get_item(user.id, covers[-1], kind="video")
        assert row.data["url"] == file_url
        return row
    first = deliver("chat-1", "reply-1", b"aaaa")
    set_video_fields(user.id, first.id, {"cover": "first-cover", "coverStatus": "ready"})
    second = deliver("chat-1", "reply-1", b"bbbb")
    assert second.id != first.id and not second.data.get("cover")
    assert deliver("chat-2", "reply-1", b"aaaa").id != first.id
    # the same bytes again in that chat, recovered or repeated by a later reply: one row, one cover
    for reply in ("reply-1", "reply-2"):
        replay = deliver("chat-1", reply, b"aaaa")
        assert replay.id == first.id and replay.data["cover"] == "first-cover"
    assert len(ImageStudioItems.get_items_by_user_id(user.id, kind="video")) == 4
    assert ImageStudioItems.get_item(user.id, legacy, kind="video").data["fileId"] == "legacy"
    # No reliable delivery identity: don't risk sharing a row based on name/length alone.
    assert deliver(None, None, b"aaaa").id != deliver(None, None, b"aaaa").id


def test_a_telegram_run_files_its_videos_once_with_where_they_came_from(monkeypatch):
    import asyncio

    from open_webui.storage.provider import Storage
    from open_webui.utils.video_library import import_run_videos

    monkeypatch.setattr(Storage, "upload_file", lambda stream, name: (len(stream.read()), f"/tmp/{name}"))
    fetched = []

    async def fetch(path):
        fetched.append(path)
        if path.endswith("gone.mp4"):
            return None, None, "文件不存在或不允许读取"
        return io.BytesIO(b"v" * 7), "video/mp4", None

    user = _User("vid-tg")
    run = {"run_id": "20261015-224655-9fe3765e", "runner": "codex-runner", "platform": "telegram",
           "title": "生成一段视频，讲述长征"}
    paths = ["/root/output/长征.mp4", "/root/output/gone.mp4", "/root/output/cover.png", "relative.mp4"]
    out = asyncio.run(import_run_videos(None, user, paths=paths, run=run, fetch=fetch))
    assert out["stored"] == ["/root/output/长征.mp4"]
    assert out["failed"] == [{"path": "/root/output/gone.mp4", "reason": "文件不存在或不允许读取"}]
    # pictures and relative paths are never asked for
    assert fetched == ["/root/output/长征.mp4", "/root/output/gone.mp4"]
    rows = ImageStudioItems.get_items_by_user_id("vid-tg", kind="video")
    assert len(rows) == 1
    data = rows[0].data
    assert data["origin"] == "runner" and "chatId" not in data
    assert (data["runId"], data["runner"], data["platform"], data["runTitle"]) == (
        "20261015-224655-9fe3765e", "codex", "telegram", "生成一段视频，讲述长征")
    # the notifier posting again rechecks the bytes but does not store the same video twice
    again = asyncio.run(import_run_videos(None, user, paths=paths[:1], run=run, fetch=fetch))
    assert again == {"stored": [], "skipped": ["/root/output/长征.mp4"], "failed": []}
    assert len(fetched) == 3


def test_runner_versions_and_all_accepted_paths(monkeypatch):
    import asyncio
    from open_webui.storage.provider import Storage
    from open_webui.utils.video_library import import_run_videos, RUN_VIDEOS_MAX

    uploads = []
    def upload(stream, name):
        data = stream.read()
        uploads.append(data)
        return len(data), f"/tmp/{name}"
    monkeypatch.setattr(Storage, "upload_file", upload)
    revision = b"first"
    async def fetch(path):
        return io.BytesIO(revision), "video/mp4", None

    user = _User("vid-revs")
    paths = [f"/render/v{i}/final.mp4" for i in range(RUN_VIDEOS_MAX)]
    def notify(paths):
        return asyncio.run(import_run_videos(None, user, paths=paths, run={"run_id": "r1"}, fetch=fetch))
    assert notify(paths) == {"stored": paths, "skipped": [], "failed": []}
    assert notify(paths[:1])["skipped"] == paths[:1]
    revision = b"other"  # unchanged basename, length and path
    assert notify(paths[:1])["stored"] == paths[:1]
    assert len(uploads) == RUN_VIDEOS_MAX + 1
    assert len(ImageStudioItems.get_items_by_user_id(user.id, kind="video")) == len(uploads)


def test_the_runner_videos_endpoint_needs_the_notification_token(monkeypatch):
    from open_webui.routers import video_studio as router_module

    calls = []

    async def fake_import(request, user, *, paths, run, versions=None):
        calls.append((user.id, paths, run))
        return {"stored": paths, "skipped": [], "failed": []}

    monkeypatch.setattr(router_module, "import_run_videos", fake_import)
    monkeypatch.setattr(router_module.Users, "get_first_user", lambda: _User("vid-owner"))
    app = FastAPI()
    app.include_router(video_studio.router, prefix="/api/v1/video-studio")
    client = TestClient(app)
    body = {"run_id": "20261016-221115-37da9b06", "runner": "officlaude", "platform": "telegram",
            "title": "帮我生成一个讲述halowebui的视频", "paths": ["/root/work/halo-video/out/a.mp4"]}
    monkeypatch.delenv("HERMES_AGENT_NOTIFY_TOKEN", raising=False)
    assert client.post("/api/v1/video-studio/runner-videos", json=body).status_code == 503
    monkeypatch.setenv("HERMES_AGENT_NOTIFY_TOKEN", "notify-secret")
    assert client.post("/api/v1/video-studio/runner-videos", json=body,
                       headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.post("/api/v1/video-studio/runner-videos", json={**body, "run_id": "../x"},
                       headers={"Authorization": "Bearer notify-secret"}).status_code == 422
    res = client.post("/api/v1/video-studio/runner-videos", json=body,
                      headers={"Authorization": "Bearer notify-secret"})
    assert res.status_code == 200 and res.json()["stored"] == body["paths"]
    assert calls == [("vid-owner", body["paths"], {"run_id": body["run_id"], "runner": "officlaude",
                                                    "platform": "telegram", "title": body["title"]})]


def _add_file(file_id: str, user_id: str, name: str, size: int, created_at: int, path: str | None = "/data/x"):
    from open_webui.models.files import File

    with get_db() as db:
        db.add(File(id=file_id, user_id=user_id, filename=name, path=path,
                    meta={"name": name, "size": size, "content_type": "audio/mpeg"},
                    created_at=created_at, updated_at=created_at))
        db.commit()


def test_the_workbench_lists_only_the_users_own_mp3_uploads_newest_first():
    _add_file("mus-1", "mus-ann", "旧歌.mp3", 100, 10)
    _add_file("mus-2", "mus-ann", "新歌.MP3", 200, 30)
    _add_file("mus-3", "mus-ann", "新歌.MP3", 200, 20)  # same name and length need not mean the same mix
    _add_file("mus-4", "mus-ann", "notes.pdf", 300, 40)
    _add_file("mus-5", "mus-ann", "lost.mp3", 300, 50, path=None)
    _add_file("mus-6", "mus-bob", "bob.mp3", 400, 60)
    listed = _client("mus-ann").get("/api/v1/video-studio/music").json()
    assert [m["id"] for m in listed] == ["mus-2", "mus-3", "mus-1"]
    assert listed[0] == {"id": "mus-2", "name": "新歌.MP3", "size": 200, "createdAt": 30_000}
    assert [m["id"] for m in _client("mus-ann").get("/api/v1/video-studio/music?limit=1").json()] == ["mus-2"]
    assert _client("mus-ann").get("/api/v1/video-studio/music?limit=500").status_code == 422
    assert [m["id"] for m in _client("mus-bob").get("/api/v1/video-studio/music").json()] == ["mus-6"]


def test_a_chat_sent_from_the_video_studio_is_marked_once():
    from open_webui.models.chats import Chats

    head = "请制作一个视频（来自 HaloWebUI 视频工作台）。\n\n## 想要的视频\n片头"
    assert is_video_brief(head)
    assert is_video_brief("/codex " + head)
    assert is_video_brief([{"type": "text", "text": head}])
    assert not is_video_brief("帮我请制作一个视频（来自 HaloWebUI 视频工作台）")
    assert not is_video_brief("/codex 做个片头")

    _add_chat("vid-chat", "vid-cat", "New Chat")
    _add_chat("plain-chat", "vid-cat", "New Chat")
    earlier = [{"role": "user", "content": head}, {"role": "assistant", "content": "好"}]
    assert not mark_video_chat("plain-chat", earlier + [{"role": "user", "content": "再快一点"}])
    assert mark_video_chat("vid-chat", [{"role": "user", "content": "/reclaude " + head}])
    assert not mark_video_chat("vid-chat", [{"role": "user", "content": head}])  # already marked
    assert not mark_video_chat("missing", [{"role": "user", "content": head}])
    assert Chats.get_chat_by_id("vid-chat").meta.get("video_studio") is True
    assert "video_studio" not in (Chats.get_chat_by_id("plain-chat").meta or {})


def test_the_home_pc_state_comes_from_the_hosts_report(monkeypatch):
    import json as _json
    import time as _time

    from open_webui.env import DATA_DIR

    report = DATA_DIR / video_studio.PC_STATUS_FILE
    client = _client("vid-pc")
    report.unlink(missing_ok=True)
    assert client.get("/api/v1/video-studio/pc").json() == {"state": "unknown", "checkedAt": None}
    now = int(_time.time())
    report.write_text(_json.dumps({"state": "ready", "checked": now - 10}))
    assert client.get("/api/v1/video-studio/pc").json() == {"state": "ready", "checkedAt": (now - 10) * 1000}
    report.write_text(_json.dumps({"state": "off", "checked": now}))
    assert client.get("/api/v1/video-studio/pc").json()["state"] == "off"
    report.write_text(_json.dumps({"state": "on-wsl-hung", "checked": now}))
    assert client.get("/api/v1/video-studio/pc").json()["state"] == "on-wsl-hung"
    # an old report (the host stopped publishing) or a state it does not know: unknown
    report.write_text(_json.dumps({"state": "ready", "checked": now - video_studio.PC_STATUS_STALE_SECONDS - 5}))
    assert client.get("/api/v1/video-studio/pc").json()["state"] == "unknown"
    report.write_text("not json")
    assert client.get("/api/v1/video-studio/pc").json()["state"] == "unknown"
    report.unlink()



def _stored(user_id: str, file_id: str, name: str, size: int = 2048) -> str:
    from open_webui.config import UPLOAD_DIR
    from open_webui.models.files import FileForm, Files

    os.makedirs(UPLOAD_DIR, exist_ok=True)
    path = os.path.join(str(UPLOAD_DIR), f"{file_id}_{name}")
    with open(path, "wb") as f:
        f.write(b"x" * size)
    Files.insert_new_file(user_id, FileForm(id=file_id, filename=name, path=path, meta={"name": name, "size": size}))
    return path


def test_a_video_deleted_with_its_files_frees_the_space():
    video = _stored("vid-hd", "hd-video", "成片.mp4", 5000)
    cover = _stored("vid-hd", "hd-cover", "cover.jpg", 300)
    item_id = record_video("vid-hd", file_id="hd-video", name="成片.mp4", size=5000, content_type="video/mp4")
    from open_webui.utils.video_library import set_video_fields

    set_video_fields("vid-hd", item_id, {"coverFileId": "hd-cover", "cover": "/api/v1/files/hd-cover/content"})
    # someone else cannot
    assert _client("vid-other").delete(f"/api/v1/video-studio/items/{item_id}?files=true").status_code == 404
    res = _client("vid-hd").delete(f"/api/v1/video-studio/items/{item_id}?files=true").json()
    assert res == {"deleted": True, "freed": 5300}
    assert not os.path.exists(video) and not os.path.exists(cover)
    from open_webui.models.files import Files

    assert Files.get_file_by_id("hd-video") is None and Files.get_file_by_id("hd-cover") is None
    assert ImageStudioItems.get_items_by_user_id("vid-hd", kind="video") == []


def test_only_the_selected_mp3_is_deleted_even_for_matching_names_and_lengths():
    a = _stored("vid-mu", "mu-1", "夏日.mp3", 1000)
    b = _stored("vid-mu", "mu-2", "夏日.mp3", 1000)
    Path(b).write_bytes(b"y" * 1000)  # a different mix with exactly the same name and length
    c = _stored("vid-mu", "mu-3", "别的.mp3", 700)
    client = _client("vid-mu")
    assert {m["name"] for m in client.get("/api/v1/video-studio/music").json()} == {"夏日.mp3", "别的.mp3"}
    assert _client("vid-x").delete("/api/v1/video-studio/music/mu-1").status_code == 404
    assert client.delete("/api/v1/video-studio/music/mu-1").json() == {"deleted": 1, "freed": 1000}
    assert not os.path.exists(a) and Path(b).read_bytes() == b"y" * 1000 and os.path.exists(c)
    assert {m["id"] for m in client.get("/api/v1/video-studio/music").json()} == {"mu-2", "mu-3"}
    assert client.delete("/api/v1/video-studio/music/mu-1").status_code == 404


def test_music_delete_failure_preserves_the_row_and_reports_only_bytes_really_removed(monkeypatch):
    from open_webui.models.files import Files
    from open_webui.storage.provider import Storage

    path = Path(_stored("mu-retry", "retry-mp3", "mix.mp3", 99))
    path.write_bytes(b"changed")  # stale metadata must not be counted
    client, url = _client("mu-retry"), "/api/v1/video-studio/music/retry-mp3"
    with monkeypatch.context() as patch:
        def denied(_):
            raise PermissionError("read-only volume")
        patch.setattr(Storage, "delete_file", denied)
        failed = client.delete(url)
    assert failed.status_code == 503
    assert failed.json()["freed"] == 0 and failed.json()["deleted"] is False
    assert Files.get_file_by_id("retry-mp3") and path.is_file()
    assert client.delete(url).json() == {"deleted": 1, "freed": 7}
    assert not path.exists() and Files.get_file_by_id("retry-mp3") is None


def test_a_missing_music_file_frees_zero_bytes():
    path = Path(_stored("mu-missing", "missing-mp3", "mix.mp3", 9999))
    path.unlink()
    res = _client("mu-missing").delete("/api/v1/video-studio/music/missing-mp3")
    assert res.json() == {"deleted": 1, "freed": 0}


def test_video_and_cover_partial_failure_retains_the_library_handle_for_retry(monkeypatch):
    from open_webui.models.files import Files
    from open_webui.storage.provider import Storage
    from open_webui.utils.video_library import set_video_fields

    owner = "partial-delete"
    path = _stored(owner, "partial-mp4", "movie.mp4", 43)
    cover = _stored(owner, "partial-cover", "cover.jpg", 12)
    item = record_video(owner, file_id="partial-mp4", name="movie.mp4", size=999, content_type="video/mp4")
    set_video_fields(owner, item, {"coverFileId": "partial-cover"})
    client, url = _client(owner), f"/api/v1/video-studio/items/{item}?files=true"
    unlink = Storage.delete_file
    with monkeypatch.context() as patch:
        def fail_cover(p):
            if p == cover:
                raise PermissionError("volume unavailable")
            return unlink(p)
        patch.setattr(Storage, "delete_file", fail_cover)
        failed = client.delete(url)
    assert failed.status_code == 503 and failed.json()["freed"] == 43
    assert not Path(path).exists() and Files.get_file_by_id("partial-mp4") is None
    assert Path(cover).exists() and Files.get_file_by_id("partial-cover")
    assert ImageStudioItems.get_item(owner, item, "video")
    assert client.delete(url).json() == {"deleted": True, "freed": 12}
    assert not Path(cover).exists() and ImageStudioItems.get_item(owner, item, "video") is None


def test_cloud_cache_retry_ignores_only_an_already_absent_object(tmp_path, monkeypatch):
    from unittest.mock import Mock
    from open_webui.storage import provider

    class Absent(Exception):
        def __init__(self, code):
            self.error_code = code

    monkeypatch.setattr(provider, "UPLOAD_DIR", str(tmp_path))
    cached = tmp_path / "movie.mp4"
    cached.write_bytes(b"cache")
    azure = object.__new__(provider.AzureStorageProvider)
    azure.resource_not_found_error = Absent
    azure.container_client = Mock()
    blob = azure.container_client.get_blob_client.return_value
    blob.delete_blob.side_effect = Absent("ContainerNotFound")
    import pytest
    with pytest.raises(Absent):
        azure.delete_file("https://invalid/container/movie.mp4")
    assert cached.exists()
    blob.delete_blob.side_effect = Absent("BlobNotFound")
    assert azure.delete_file("https://invalid/container/movie.mp4") == 5
    assert azure.delete_file("https://invalid/container/movie.mp4") == 0

    gcs = object.__new__(provider.GCSStorageProvider)
    gcs.not_found_error = Absent
    gcs.bucket = Mock()
    gcs.bucket.get_blob.return_value = None
    gcs.bucket.exists.return_value = False
    cached.write_bytes(b"local")
    with pytest.raises(RuntimeError):
        gcs.delete_file("gs://bucket/movie.mp4")
    assert cached.exists()
    gcs.bucket.exists.return_value = True
    assert gcs.delete_file("gs://bucket/movie.mp4") == 5
    assert not cached.exists()


def test_music_pages_search_before_limit_order_ties_and_keep_each_owner_isolated():
    for i in range(10):
        _add_file(f"pick-{i}", "pick-a", f"song-{i}.mp3", 80, 40)
    _add_file("pick-hidden", "pick-b", "unshared.mp3", 50, 100)
    _add_file("pick-old", "pick-a", "sun_100%.mp3", 32, 10)
    _add_file("pick-unrelated", "pick-a", "sunX100Y.mp3", 32, 10)
    client, url = _client("pick-a"), "/api/v1/video-studio/music/page"
    first = client.get(url, params={"limit": 6}).json()
    assert [x["id"] for x in first["items"]] == [f"pick-{i}" for i in range(9, 3, -1)]
    second = client.get(url, params={"before": first["next"], "limit": 6}).json()
    assert len(second["items"]) == 6 and not second["next"]
    assert not ({x["id"] for x in first["items"]} & {x["id"] for x in second["items"]})
    assert [x["id"] for x in client.get(url, params={"q": "_100%"}).json()["items"]] == ["pick-old"]
    assert not client.get(url, params={"q": "unshared"}).json()["items"]
    assert client.get(url, params={"before": "bad"}).status_code == 400


def test_m4a_and_wav_uploads_are_listed_and_deletable_like_mp3():
    _add_file("fmt-1", "fmt-ann", "朗诵.m4a", 100, 10)
    _add_file("fmt-2", "fmt-ann", "录音.WAV", 200, 20)
    _add_file("fmt-3", "fmt-ann", "歌.mp3", 300, 30)
    _add_file("fmt-4", "fmt-ann", "别的.ogg", 400, 40)
    _add_file("fmt-5", "fmt-ann", "m4a.txt", 500, 50)
    client = _client("fmt-ann")
    assert [m["id"] for m in client.get("/api/v1/video-studio/music").json()] == ["fmt-3", "fmt-2", "fmt-1"]
    assert [m["id"] for m in client.get("/api/v1/video-studio/music/page?q=朗诵").json()["items"]] == ["fmt-1"]
    assert client.delete("/api/v1/video-studio/music/fmt-4").status_code == 404
    path = Path(_stored("fmt-bob", "fmt-wav", "读诗.wav", 64))
    assert _client("fmt-ann").delete("/api/v1/video-studio/music/fmt-wav").status_code == 404
    assert _client("fmt-bob").delete("/api/v1/video-studio/music/fmt-wav").json() == {"deleted": 1, "freed": 64}
    assert not path.exists()


POEM_SAMPLE_REPLY = (
    "画面小样（第 1 版）\n\n## 诗画对照\n| 诗句 | 意思 | 画面 | 动作 |\n|---|---|---|---|\n"
    "| 床前明月光 | 月光照在床前 | 冷白月光铺地 | 窗纱轻摆 |\n\n"
    "动作最难的镜头：\nMEDIA:/tmp/poem/03-动作.mp4\n\nQUESTION: 小样可以吗？回「继续」就批量制作；要改的话直接写改哪里。"
)


def test_a_sample_clip_stays_in_the_chat_and_out_of_the_library(monkeypatch):
    import base64

    from open_webui.storage.provider import Storage
    from open_webui.utils import hermes_agent, video_cover
    from open_webui.utils.video_library import is_sample_round, sample_aware

    covers = []
    monkeypatch.setattr(video_cover, "start", lambda request, user, item_id: covers.append(item_id))
    monkeypatch.setattr(Storage, "upload_file", lambda stream, name: (len(stream.read()), f"/tmp/{name}"))
    user = _User("vid-sample")
    assert is_sample_round(POEM_SAMPLE_REPLY)
    # a runner's report: its headline comes first
    assert is_sample_round("✅ officlaude 运行 20261217-1 · 已完成\nclaude-opus · 3 轮\n\n" + POEM_SAMPLE_REPLY)
    assert not is_sample_round("画面小样（第 1 版）\n还在做，稍后发")  # no question: not waiting
    assert not is_sample_round("成片做好了。\n\nMEDIA:/tmp/a.mp4")
    assert not is_sample_round("成片做好了。\n\n" * 5 + "上一版的画面小样已删除\nQUESTION: 要再改吗？")

    url = hermes_agent._store_generated_file(None, user, sample_aware({"chat_id": "chat-s"}, POEM_SAMPLE_REPLY),
                                             "03-动作.mp4", b"x" * 10, "video/mp4")
    assert url.startswith("/api/v1/files/")
    from open_webui.models.files import Files

    stored = Files.get_file_by_id(url.split("/")[4])
    assert stored.meta["data"]["sample"] is True
    # small clips come inlined as data URLs: the same rule holds on that path
    clip = base64.b64encode(b"y" * 12).decode()
    text = POEM_SAMPLE_REPLY.replace("MEDIA:/tmp/poem/03-动作.mp4", f"[03-动作.mp4](data:video/mp4;base64,{clip})")
    shown = hermes_agent._store_data_url_files(None, user, {"chat_id": "chat-s"}, text)
    assert "<video" in shown and "data:video" not in shown
    assert ImageStudioItems.get_items_by_user_id("vid-sample", kind="video") == [] and covers == []

    # the finished video after the go-ahead is filed (and gets its cover) as before
    done = hermes_agent._store_data_url_files(None, user, {"chat_id": "chat-s"},
                                              f"成片：\n[静夜思.mp4](data:video/mp4;base64,{clip})")
    rows = ImageStudioItems.get_items_by_user_id("vid-sample", kind="video")
    assert len(rows) == 1 and rows[0].data["name"] == "静夜思.mp4" and rows[0].data["url"] in done
    assert covers == [rows[0].id]


def test_trim_failed_file_record_leaves_only_the_source(monkeypatch):
    from open_webui.models.files import Files
    from open_webui.utils import video_trim

    user = "trim-write-failure"
    source = Path(_stored(user, "trim-original", "original.mp4"))
    item = record_video(user, file_id="trim-original", name="original.mp4", size=2048, content_type="video/mp4")
    before = set(source.parent.iterdir())
    insert = Files.insert_new_file
    attempted = []

    def failed_insert(uid, form):
        # A failed refresh after commit also returns None.
        assert insert(uid, form) is not None
        attempted.append(form.id)
        return None

    async def render(src, dst, segments):
        Path(dst).write_bytes(b"rendered")

    monkeypatch.setattr(video_trim, "trim_video", render)
    monkeypatch.setattr(Files, "insert_new_file", failed_insert)
    res = _client(user).post(f"/api/v1/video-studio/items/{item}/trim", json={"segments": [{"start": 0, "end": 1}]})
    assert res.status_code == 500 and "保存文件记录失败" in res.json()["detail"]
    assert len(attempted) == 1 and Files.get_file_by_id(attempted[0]) is None
    assert set(source.parent.iterdir()) == before and source.is_file()
    assert [row.id for row in ImageStudioItems.get_items_by_user_id(user, kind="video")] == [item]
