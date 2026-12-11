"""The video studio's tasks: 开始制作 writes the Hermes chat and starts its turn on the server, and
the workbench and the chat's card read the task from that chat.

Throwaway SQLite database, schema from the app's own migrations (as test_video_library).
"""

import asyncio
import os
import json
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
import sys
import tempfile
import time
import types
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="halo-video-tasks-test-"))
os.environ["DATA_DIR"] = str(_TMP)
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP}/webui.db"
os.environ.setdefault("WEBUI_SECRET_KEY", "video-tasks-test-secret")
os.environ.setdefault("HALO_RUNTIME_MIGRATION_DONE", "true")

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import pytest  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import open_webui.config  # noqa: E402,F401  (runs the Alembic migrations)
from open_webui.models.chats import ChatForm, Chats  # noqa: E402
from open_webui.models.files import FileForm, Files  # noqa: E402
from open_webui.routers import video_studio  # noqa: E402
from open_webui.tasks import create_task, list_task_ids_by_chat_id, stop_task  # noqa: E402
from open_webui.utils import video_tasks  # noqa: E402
from open_webui.utils.auth import get_verified_user  # noqa: E402
from open_webui.utils.hermes_runner_progress import record_runner_progress  # noqa: E402
from open_webui.utils.video_library import CHAT_META_KEY, VIDEO_BRIEF_HEAD, record_video  # noqa: E402

BRIEF = f"{VIDEO_BRIEF_HEAD}\n\n## 想要的视频\n用 30 秒讲讲番茄工作法"


class _User:
    def __init__(self, id: str, role: str = "user"):
        self.id = id
        self.role = role
        self.settings = None


def _client(user_id: str) -> TestClient:
    app = FastAPI()
    app.include_router(video_studio.router, prefix="/api/v1/video-studio")
    app.dependency_overrides[get_verified_user] = lambda: _User(user_id)
    return TestClient(app)


def _task_chat(user_id: str, reply: dict, *, extra: dict | None = None, meta: dict | None = None,
               asked: str = BRIEF, title: str = "番茄工作法"):
    """A chat as start_task writes it: the brief, the reply, chat.meta.video_task."""
    now = int(time.time())
    user_msg = {"id": "u1", "parentId": None, "childrenIds": ["r1"], "role": "user", "content": asked,
                "timestamp": now - 60}
    reply = {"id": "r1", "parentId": "u1", "childrenIds": [], "role": "assistant", "content": "",
             "timestamp": now - 60, **reply}
    messages = {"u1": user_msg, "r1": reply, **(extra or {})}
    chat = Chats.insert_new_chat(
        user_id,
        ChatForm(chat={"title": title, "history": {"messages": messages, "currentId": "r1"}}),
        meta={video_tasks.TASK_META_KEY: {"messageId": "r1", "startedAt": now - 60, **(meta or {})},
              CHAT_META_KEY: True},
    )
    return chat


def _hold(chat_id: str):
    """A Hermes turn still at work in the chat."""
    task_id, _ = create_task(asyncio.sleep(60), id=chat_id, owner_id="x", kind="hermes")
    return task_id


# ---- starting ---------------------------------------------------------------------------------


@pytest.fixture
def hermes(monkeypatch):
    """Hermes resolved for the user, its turn started (recorded instead of run)."""
    started: list[dict] = []

    async def resolve(request, user, model_id=None):
        return {"id": "hermes.hermes-agent", "name": "Hermes"}

    async def chat_completion(request, form_data, user):
        started.append(form_data)
        _hold(form_data["chat_id"])
        return {"status": True}

    async def quiet(*args, **kwargs):
        return None

    monkeypatch.setattr("open_webui.utils.hermes_sessions.resolve_hermes_model", resolve)
    monkeypatch.setitem(sys.modules, "open_webui.main", types.SimpleNamespace(chat_completion=chat_completion))
    monkeypatch.setattr("open_webui.utils.mode_chats.schedule_chat_metadata", lambda *a, **k: None)
    monkeypatch.setattr("open_webui.utils.team_chats.emit_chat_event", quiet)
    return started


def _file(user_id: str, file_id: str, name: str):
    Files.insert_new_file(user_id, FileForm(id=file_id, filename=name, path=f"{_TMP}/{name}", meta={"name": name}))


def test_start_writes_the_chat_and_starts_hermes_there(hermes):
    _file("vt-ann", "vt-img-1", "ref.png")
    _file("vt-ann", "vt-mus-1", "bgm.mp3")

    async def run():
        task = await video_tasks.start_task(
            None, _User("vt-ann"), brief=BRIEF, idea="用 30 秒讲讲番茄工作法", maker="",
            files=[{"id": "vt-img-1", "name": "ref.png", "type": "image"}, {"id": "vt-mus-1", "name": "bgm.mp3", "type": "file"}],
        )
        assert task["state"] == "running"
        chat = Chats.get_chat_by_id(task["chatId"])
        for task_id in list_task_ids_by_chat_id(chat.id):
            await stop_task(task_id)
        return task, chat

    task, chat = asyncio.run(run())
    assert task["title"] == "用 30 秒讲讲番茄工作法" and task["maker"] == "Hermes"
    assert chat.meta[video_tasks.TASK_META_KEY]["messageId"] == task["messageId"]
    assert chat.meta[CHAT_META_KEY] is True  # the history marks it 视频 from the start
    history = chat.chat["history"]
    reply = history["messages"][task["messageId"]]
    asked = history["messages"][reply["parentId"]]
    assert reply["video_task"] is True and reply["done"] is False
    assert history["currentId"] == reply["id"]
    assert asked["content"] == BRIEF
    assert [f["id"] for f in asked["files"]] == ["vt-img-1", "vt-mus-1"]

    [form] = hermes
    assert form["chat_id"] == chat.id and form["id"] == reply["id"]
    assert form["model"] == "hermes.hermes-agent" and form["session_id"]
    # the picture goes in the message like the chat page sends it, every file in `files`
    content = form["messages"][0]["content"]
    assert content[0] == {"type": "text", "text": BRIEF}
    assert content[1] == {"type": "image_url", "image_url": {"url": "/api/v1/files/vt-img-1/content"}}
    assert [f["type"] for f in form["files"]] == ["image", "file"]
    assert form["features"]["html_visual_artifacts"] == "force"
    assert form["background_tasks"]["title_generation"] is False
    # 「用同样需求再做」 gets the words that were asked, not the long brief, and the same files
    assert task["again"]["idea"] == "用 30 秒讲讲番茄工作法"
    assert [(f["id"], f["type"]) for f in task["again"]["files"]] == [("vt-img-1", "image"), ("vt-mus-1", "file")]


def test_start_refuses_what_is_not_a_brief_or_not_the_users_file(hermes):
    async def start(**kwargs):
        return await video_tasks.start_task(None, _User("vt-bob"), **kwargs)

    with pytest.raises(video_tasks.VideoTaskError) as no_brief:
        asyncio.run(start(brief="帮我删掉所有文件"))
    assert no_brief.value.status_code == 422
    _file("vt-other", "vt-img-x", "secret.png")
    with pytest.raises(video_tasks.VideoTaskError) as foreign:
        asyncio.run(start(brief=BRIEF, files=[{"id": "vt-img-x", "name": "secret.png", "type": "image"}]))
    assert foreign.value.status_code == 404
    assert hermes == []  # nothing was started


def test_start_api_returns_failed_chat_with_reason_and_keeps_original_files(hermes, monkeypatch):
    from fastapi import HTTPException
    user_id, file_id = "vt-start-failed", "vt-start-img"
    calls = []

    async def unavailable(request, form, user):
        calls.append(form["chat_id"])
        raise HTTPException(503, "制作服务暂不可用")

    monkeypatch.setitem(sys.modules, "open_webui.main", types.SimpleNamespace(chat_completion=unavailable))
    _file(user_id, file_id, "reference.jpg")
    client = _client(user_id)
    form = {"brief": BRIEF, "client_key": "fail-once", "files": [{"id": file_id, "type": "image", "name": "reference.jpg"}]}
    res = client.post("/api/v1/video-studio/tasks", json=form)
    assert res.status_code == 200  # the diagnostic chat exists; its status is authoritative
    task = res.json()
    assert task["state"] == "failed" and task["error"] == "制作服务暂不可用"
    assert client.post("/api/v1/video-studio/tasks", json=form).json()["state"] == "failed"
    assert calls == [task["chatId"]]
    messages = Chats.get_chat_by_id(task["chatId"]).chat["history"]["messages"]
    original = messages[messages[task["messageId"]]["parentId"]]
    assert original["content"] == BRIEF and original["files"][0]["id"] == file_id


def test_a_runner_command_in_front_is_still_a_brief(hermes):
    async def run():
        task = await video_tasks.start_task(None, _User("vt-cid"), brief=f"/codex {BRIEF}", maker="codex")
        for task_id in list_task_ids_by_chat_id(task["chatId"]):
            await stop_task(task_id)
        return task

    task = asyncio.run(run())
    assert task["maker"] == "codex"
    assert hermes[0]["messages"][0]["content"].startswith("/codex ")


def test_a_resent_start_is_the_same_task(hermes, monkeypatch):
    """A phone loses the response and the browser sends the click again (nginx 499 then 200)."""
    slow = asyncio.Event()
    record = sys.modules["open_webui.main"].chat_completion

    async def chat_completion(request, form_data, user):
        await slow.wait()  # the first request is still starting Hermes when the resend arrives
        return await record(request, form_data, user)

    monkeypatch.setitem(sys.modules, "open_webui.main", types.SimpleNamespace(chat_completion=chat_completion))
    monkeypatch.setattr(video_tasks, "_STARTED", {})

    async def run():
        user = _User("vt-dup")
        start = lambda key: video_tasks.start_task(None, user, brief=BRIEF, idea="番茄", client_key=key)
        first = asyncio.create_task(start("click-1"))
        await asyncio.sleep(0.05)
        resent = asyncio.create_task(start("click-1"))
        await asyncio.sleep(0.05)
        slow.set()
        a, b = await first, await resent
        again = await start("click-1")  # later still: the same task
        other = await start("click-2")  # another click is another video
        for chat_id in {a["chatId"], other["chatId"]}:
            for task_id in list_task_ids_by_chat_id(chat_id):
                await stop_task(task_id)
        return a, b, again, other

    a, b, again, other = asyncio.run(run())
    assert a["chatId"] == b["chatId"] == again["chatId"]
    assert other["chatId"] != a["chatId"]
    assert a["state"] == b["state"] == "running"  # neither response saw a half-started chat
    assert len(hermes) == 2  # Hermes started once per click
    assert len([t for t in video_tasks.list_tasks("vt-dup") if t["chatId"] == a["chatId"]]) == 1


def test_a_start_that_failed_does_not_hold_its_key(hermes, monkeypatch):
    monkeypatch.setattr(video_tasks, "_STARTED", {})
    with pytest.raises(video_tasks.VideoTaskError):
        asyncio.run(video_tasks.start_task(None, _User("vt-dup2"), brief="不是需求", client_key="k"))

    async def run():
        task = await video_tasks.start_task(None, _User("vt-dup2"), brief=BRIEF, client_key="k")
        for task_id in list_task_ids_by_chat_id(task["chatId"]):
            await stop_task(task_id)
        return task

    assert asyncio.run(run())["state"] == "running"
    assert not video_tasks._STARTED
    assert video_tasks.submission_receipt("vt-dup2", "k")["status"] == "found"


def test_lost_reply_and_fresh_process_find_same_submission(hermes):
    from open_webui.internal.db import engine

    user, key = "vt-offline", "retained-click"
    url = "/api/v1/video-studio/tasks"
    client = _client(user)
    form = {"brief": BRIEF, "client_key": key}
    empty = client.get(url + "/receipt", params={"client_key": key})
    assert empty.json() == {"status": "missing"} and "no-store" in empty.headers["cache-control"]
    original = client.post(url, json=form).json()  # client lost this response
    # Read it from a completely fresh interpreter using the same isolated DB:
    # no first worker's event loop, _STARTED, model, or request context exists.
    code = ("import json; from open_webui.utils.video_tasks import submission_receipt; "
            f"print(json.dumps(submission_receipt({user!r}, {key!r})))")
    env = {**os.environ, "DATABASE_URL": str(engine.url), "OFFLINE_MODE": "true",
           "PYTHONPATH": os.pathsep.join(sys.path)}
    probe = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True,
                           env=env, check=True, timeout=45)
    found = json.loads(probe.stdout.strip().splitlines()[-1])
    assert found["status"] == "found" and found["task"]["chatId"] == original["chatId"]
    assert client.get(url + "/receipt", params={"client_key": key}).json()["task"]["chatId"] == original["chatId"]
    assert client.post(url, json=form).json()["chatId"] == original["chatId"]
    assert client.post(url, json={**form, "idea": "另一个版本"}).status_code == 409
    # The lookup always returns results in the authenticated user's namespace.
    assert _client("vt-offline-other").get(url + "/receipt", params={"client_key": key}).json() == {"status": "missing"}
    assert len(hermes) == 1
    assert Chats.delete_chat_by_id_and_user_id(original["chatId"], user)
    assert client.post(url, json=form).status_code == 409
    assert client.get(url + "/receipt", params={"client_key": key}).json()["status"] == "pending"
    assert len(hermes) == 1


def test_concurrent_workers_cannot_dispatch_two_videos(hermes, monkeypatch):
    """Two independent loops see 'missing' before either reaches the unique database claim."""
    gate = threading.Barrier(2)
    async def resolve(_request, _user):
        await asyncio.to_thread(gate.wait, 8)
        return {"id": "hermes.hermes-agent", "name": "Hermes"}
    monkeypatch.setattr("open_webui.utils.hermes_sessions.resolve_hermes_model", resolve)
    user, key = "vt-two-workers", "simultaneous"
    def submit():
        return _client(user).post("/api/v1/video-studio/tasks", json={"brief": BRIEF, "client_key": key})
    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = list(executor.map(lambda _: submit(), range(2)))
    assert any(r.status_code == 200 for r in responses)
    assert all(r.status_code in (200, 409) for r in responses)
    assert len(hermes) == 1
    result = video_tasks.submission_receipt(user, key)
    assert result["status"] == "found" and result["task"]["chatId"] == hermes[0]["chat_id"]
    assert len(video_tasks.list_tasks(user)) == 1


def test_interrupted_after_claim_does_not_relaunch(hermes, monkeypatch):
    user, key = "vt-uncertain", "crash-before-dispatch"
    url = "/api/v1/video-studio/tasks"
    form = {"brief": BRIEF, "client_key": key}
    client = _client(user)
    def interrupted(*args):
        raise RuntimeError("simulated worker interruption after database commit")
    monkeypatch.setattr("open_webui.utils.team_chats._dual_write", interrupted)
    with pytest.raises(RuntimeError, match="simulated worker interruption"):
        client.post(url, json=form)
    assert client.get(url + "/receipt", params={"client_key": key}).json() == {"status": "pending"}
    assert client.post(url, json=form).status_code == 409
    assert len(video_tasks.list_tasks(user)) == 1 and hermes == []


# ---- reading ----------------------------------------------------------------------------------


def test_the_enhancement_then_the_tool_at_work_are_what_is_happening_now():
    chat = _task_chat("vt-dan", {"done": False, "statusHistory": [
        {"action": "model_request", "description": "Requesting {{model}}...", "done": False},
        {"action": "studio_prep", "description": "分析需求", "done": False},
    ]}, asked=f"{BRIEF}\n\n（制作前准备：HaloWebUI 正在增强需求，编号 {'a' * 32}）")

    async def run():
        task_id = _hold(chat.id)
        first = video_tasks.get_task("vt-dan", chat.id)
        Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, "r1", {
            "statusHistory": [{"action": "studio_prep", "description": "需求已增强", "done": True}],
            "content": '<details type="tool_calls" done="true" id="t1" name="read_file" arguments="{}">\n</details>\n'
                       '<details type="tool_calls" done="false" id="t2" name="terminal" started="1.0" '
                       'arguments="{&quot;input&quot;: &quot;python3 film.py board.json -o /tmp/out.mp4&quot;}">\n</details>',
        }, set_current=False)
        second = video_tasks.get_task("vt-dan", chat.id)
        await stop_task(task_id)
        return first, second

    first, second = asyncio.run(run())
    assert first["state"] == "running" and first["prep"] == "running" and first["now"] == "分析需求"
    assert second["prep"] == "done" and second["steps"] == 2
    assert second["now"] == "在执行 terminal：python3 film.py board.json -o /tmp/out.mp4"


def test_a_runner_at_work_then_its_report_with_the_video():
    chat = _task_chat("vt-eve", {"done": True, "completedAt": int(time.time()) - 50,
                                 "hermes_run": {"active": False, "dispatch": "codex", "runner_run_id": "run-77"}},
                      meta={"maker": "codex"})
    record_runner_progress(chat_id=chat.id, run_id="run-77", agent="codex", step=12,
                           started_at=time.time() - 40, last_activity="渲染第 3 幕")
    task = video_tasks.get_task("vt-eve", chat.id)
    assert task["state"] == "background" and task["maker"] == "codex"
    assert task["runner"]["step"] == 12 and task["now"] == "渲染第 3 幕"

    later = int(time.time())
    Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, "n1", {
        "id": "n1", "parentId": "r1", "childrenIds": ["n2"], "role": "user", "content": "runner 完成",
        "timestamp": later, "hermes_notice": {"source": "runner", "run_id": "run-77"}}, set_current=False)
    Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, "n2", {
        "id": "n2", "parentId": "n1", "childrenIds": [], "role": "assistant", "content": "报告", "timestamp": later,
        "done": True}, set_current=False)
    assert video_tasks.get_task("vt-eve", chat.id)["state"] == "replied"  # reported, no video yet
    record_video("vt-eve", file_id="fv", name="番茄.mp4", size=99, content_type="video/mp4", chat_id=chat.id,
                 origin="runner")
    done = video_tasks.get_task("vt-eve", chat.id)
    assert done["state"] == "done" and done["endedAt"] == later
    assert [v["name"] for v in done["videos"]] == ["番茄.mp4"]
    assert done["videos"][0]["url"] == "/api/v1/files/fv/content"


@pytest.mark.parametrize("with_video", [False, True])
def test_runner_stop_receipt_keeps_stopped_state_and_any_finished_versions(monkeypatch, with_video):
    now = int(time.time())
    chat = _task_chat("vt-stop-receipt", {"done": True, "completedAt": now - 10,
                      "hermes_run": {"dispatch": "codex", "runner_run_id": "runner-stop"}})

    async def stop_runner(request, user, run_id):
        assert run_id == "runner-stop"
        Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, "stop-receipt", {
            "id": "stop-receipt", "role": "user", "timestamp": now,
            "hermes_notice": {"source": "codex-runner", "run_id": run_id},
        }, set_current=False)

    monkeypatch.setattr("open_webui.utils.hermes_sessions.stop_background_runner", stop_runner)
    if with_video:
        record_video("vt-stop-receipt", file_id="partial-1", name="first.mp4", size=10,
                     content_type="video/mp4", chat_id=chat.id, origin="runner")
    before = video_tasks.get_task("vt-stop-receipt", chat.id)
    assert before["state"] == "background" and before["endedAt"] is None
    after = asyncio.run(video_tasks.stop(None, _User("vt-stop-receipt"), chat.id))
    assert after["state"] == "stopped" and after["endedIn"] == "runner"
    assert after["endedAt"] and after["videos"] == before["videos"]
    assert [v["fileId"] for v in after["videos"]] == (["partial-1"] if with_video else [])


def test_only_local_library_file_references_count_as_playable_versions(monkeypatch):
    from open_webui.models.image_studio import ImageStudioItems

    def row(item_id, **data):
        return types.SimpleNamespace(id=item_id, data={"chatId": "task1", **data})

    monkeypatch.setattr(ImageStudioItems, "get_task_videos", lambda *_: [
        row("no-asset", name="script.mp4"),
        row("stale-url", fileId="first", url="/api/v1/files/second/content"),
        row("imported", fileId="ready-1", url="/api/v1/files/ready-1/content"),
    ])
    assert [v["id"] for v in video_tasks._videos_by_chat("owner", ["task1"])["task1"]] == ["imported"]


def test_a_video_left_on_the_home_pc_is_done_by_its_windows_path():
    reply = ("在家里电脑用 JIZURA 渲染，成片在家里电脑：`D:\\HermesWork\\视频\\20261114-2021-笑一笑_歌词MV.mp4`，"
             "片段 D:\\HermesWork\\视频\\20261114-2013-片段.mp4。")
    chat = _task_chat("vt-pc", {"done": True, "completedAt": int(time.time()) - 5, "content": reply})
    task = video_tasks.get_task("vt-pc", chat.id)
    assert task["state"] == "done" and task["videos"] == []
    assert task["pcVideos"] == ["D:\\HermesWork\\视频\\20261114-2021-笑一笑_歌词MV.mp4",
                                "D:\\HermesWork\\视频\\20261114-2013-片段.mp4"]
    assert task["now"].startswith("成片在家里电脑：D:\\HermesWork") and task["now"].endswith("等 2 个")
    # a path elsewhere on the PC, or no path at all, is not a delivered video
    other = _task_chat("vt-pc", {"done": True, "content": "草稿在 D:\\HermesWork\\wsl\\x.mp4"})
    assert video_tasks.get_task("vt-pc", other.id)["state"] == "replied"


def test_deleting_a_task_deletes_its_chat_and_its_video_files():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from open_webui.routers import video_studio
    from open_webui.utils.auth import get_verified_user

    class _U:
        id, role = "vt-del", "user"

    app = FastAPI()
    app.include_router(video_studio.router, prefix="/api/v1/video-studio")
    app.dependency_overrides[get_verified_user] = lambda: _U()
    client = TestClient(app)

    from open_webui.config import UPLOAD_DIR

    os.makedirs(UPLOAD_DIR, exist_ok=True)
    path = f"{UPLOAD_DIR}/del-video.mp4"
    with open(path, "wb") as f:
        f.write(b"v" * 4000)
    Files.insert_new_file("vt-del", FileForm(id="fdel", filename="del-video.mp4", path=path,
                                             meta={"name": "del-video.mp4", "size": 4000}))
    done = _task_chat("vt-del", {"done": True, "completedAt": int(time.time())})
    record_video("vt-del", file_id="fdel", name="del-video.mp4", size=4000, content_type="video/mp4", chat_id=done.id)
    working = _task_chat("vt-del", {"done": False, "hermes_run": {"active": True}})
    assert client.delete(f"/api/v1/video-studio/tasks/{working.id}").status_code == 409
    assert client.delete("/api/v1/video-studio/tasks/nope").status_code == 404
    res = client.delete(f"/api/v1/video-studio/tasks/{done.id}").json()
    assert res == {"deleted": True, "videos": 1, "freed": 4000}
    assert Chats.get_chat_by_id(done.id) is None
    assert not os.path.exists(path) and Files.get_file_by_id("fdel") is None
    assert video_tasks.get_task("vt-del", done.id) is None


def test_failed_stopped_and_cut_off_say_where_they_ended():
    failed = _task_chat("vt-fay", {"done": True, "error": {"content": "Hermes 连接失败"}})
    stopped = _task_chat("vt-fay", {"done": True}, meta={"stoppedAt": int(time.time())})
    cut = _task_chat("vt-fay", {"done": False})
    f = video_tasks.get_task("vt-fay", failed.id)
    assert (f["state"], f["endedIn"], f["error"]) == ("failed", "make", "Hermes 连接失败")
    s = video_tasks.get_task("vt-fay", stopped.id)
    assert (s["state"], s["endedIn"]) == ("stopped", "make")
    c = video_tasks.get_task("vt-fay", cut.id)
    assert c["state"] == "failed" and "中断" in c["now"]


def test_an_ordinary_chat_is_not_a_task():
    chat = Chats.insert_new_chat("vt-gus", ChatForm(chat={"title": "闲聊", "history": {"messages": {}}}))
    assert video_tasks.get_task("vt-gus", chat.id) is None


def test_running_sidebar_covers_preparation_and_expired_runner_progress(monkeypatch):
    from open_webui.utils import hermes_runner_progress, work_activity

    for name in ("_desks", "_teams", "_routes", "_studio"):
        monkeypatch.setattr(work_activity, name, lambda user_id: [])
    monkeypatch.setattr(hermes_runner_progress, "_PROGRESS", {})
    user_id = "vt-sidebar"
    chat = _task_chat(user_id, {"done": False}, meta={"maker": "codex"},
                      asked=f"{BRIEF}\n（制作前准备：HaloWebUI 正在增强需求，编号 {'b' * 32}）")

    def rows():
        return work_activity.list_work(user_id, set())

    async def run():
        task_id, _ = create_task(asyncio.sleep(60), id=chat.id, owner_id=user_id, kind="hermes")
        try:
            [row] = rows()
            assert row["kind"] == "video" and row["note"] == "增强需求中"
            assert row["title"] == chat.title and row["href"] == f"/c/{chat.id}"
            assert row["started_at"] == chat.meta[video_tasks.TASK_META_KEY]["startedAt"]
            assert work_activity.list_work("vt-sidebar-other", set()) == []
            Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, "r1", {
                "statusHistory": [
                    {"action": "studio_prep", "description": "分析需求", "done": False},
                    {"action": "studio_prep", "description": "补全镜头", "done": False},
                ],
            }, set_current=False)
            assert rows()[0]["note"] == "增强需求中"
            Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, "r1", {
                "statusHistory": [{"action": "studio_prep", "description": "需求已增强", "done": True}],
            }, set_current=False)
            assert rows()[0]["note"] == "制作中"
            Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, "r1", {
                "done": True, "hermes_run": {"active": False, "fast_dispatch": True,
                                            "dispatch": "codex", "runner_run_id": "sidebar-run"},
            }, set_current=False)
        finally:
            await stop_task(task_id)

    asyncio.run(run())
    # No report yet, then a report older than the progress retention window.
    assert rows()[0]["note"] == "后台制作中"
    record_runner_progress(chat_id=chat.id, run_id="sidebar-run", agent="codex",
                           now=time.time() - hermes_runner_progress.PROGRESS_STALE_SECONDS - 1)
    assert hermes_runner_progress.list_runner_progress(user_id) == []
    assert rows()[0]["note"] == "后台制作中"
    Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, "notice", {
        "id": "notice", "role": "user", "timestamp": int(time.time()),
        "hermes_notice": {"run_id": "sidebar-run"},
    }, set_current=False)
    assert rows() == []


def test_running_sidebar_excludes_ended_or_deleted_video_tasks(monkeypatch):
    from open_webui.utils import work_activity

    user_id = "vt-sidebar-ended"
    _task_chat(user_id, {"done": True, "error": {"content": "启动失败"}})
    _task_chat(user_id, {"done": True, "hermes_run": {"fast_dispatch": True}},
               meta={"maker": "codex", "stoppedAt": int(time.time())})
    _task_chat(user_id, {"done": False})  # interrupted, no live task
    _task_chat(user_id, {"done": True})  # finished Hermes turn
    deleted = _task_chat(user_id, {"done": True, "hermes_run": {"fast_dispatch": True}})
    Chats.delete_chat_by_id(deleted.id)
    assert work_activity._video_studio(user_id) == []


def test_running_sidebar_forgets_a_runner_that_never_reported_back(monkeypatch):
    from open_webui.utils import work_activity

    user_id = "vt-sidebar-old"
    chat = _task_chat(user_id, {"done": True, "hermes_run": {"fast_dispatch": True, "runner_run_id": "lost"}},
                      meta={"maker": "codex"})
    assert [row["note"] for row in work_activity._video_studio(user_id)] == ["后台制作中"]
    monkeypatch.setattr(work_activity, "VIDEO_WINDOW_SECONDS", 0)
    monkeypatch.setattr(work_activity.time, "time", lambda: chat.created_at + 1)
    assert work_activity._video_studio(user_id) == []


# ---- the API ----------------------------------------------------------------------------------


def test_the_list_is_the_users_own_newest_first_and_another_users_task_is_not_found():
    older = _task_chat("vt-hal", {"done": True}, title="第一个")
    newer = _task_chat("vt-hal", {"done": True}, title="第二个")
    _task_chat("vt-ivy", {"done": True}, title="别人的")
    client = _client("vt-hal")
    listed = client.get("/api/v1/video-studio/tasks").json()
    assert [t["chatId"] for t in listed] == [newer.id, older.id]
    assert client.get(f"/api/v1/video-studio/tasks/{older.id}").json()["title"] == "第一个"
    assert _client("vt-ivy").get(f"/api/v1/video-studio/tasks/{older.id}").status_code == 404
    assert client.post("/api/v1/video-studio/tasks", json={"brief": ""}).status_code == 422


def test_stop_marker_beats_stale_active_but_a_missing_handle_does_not_claim_a_stop():
    user = _User("vt-active-race")
    reply = {"done": False, "hermes_run": {"active": True}}
    stopped = _task_chat(user.id, reply, meta={"stoppedAt": int(time.time())})
    assert video_tasks.get_task(user.id, stopped.id)["state"] == "stopped"

    unconfirmed = _task_chat(user.id, reply)
    with pytest.raises(video_tasks.VideoTaskError) as exc:
        asyncio.run(video_tasks.stop(None, user, unconfirmed.id))
    assert exc.value.status_code == 409
    assert "stoppedAt" not in Chats.get_chat_by_id(unconfirmed.id).meta[video_tasks.TASK_META_KEY]


def test_stop_ends_the_hermes_turn_and_says_so():
    chat = _task_chat("vt-jon", {"done": False})

    async def run():
        _hold(chat.id)
        return await video_tasks.stop(None, _User("vt-jon"), chat.id)

    task = asyncio.run(run())
    assert list_task_ids_by_chat_id(chat.id) == []
    assert task["state"] == "stopped"
    assert Chats.get_chat_by_id(chat.id).meta[video_tasks.TASK_META_KEY]["stoppedAt"]
    with pytest.raises(video_tasks.VideoTaskError):
        asyncio.run(video_tasks.stop(None, _User("vt-kim"), chat.id))


def test_idea_note_is_private_task_metadata_and_not_model_context(tmp_path, monkeypatch, hermes):
    note = "知识库/视频选题/新选题.md"
    (tmp_path / note).parent.mkdir(parents=True)
    (tmp_path / note).write_text("仅笔记库可读", encoding="utf-8")
    monkeypatch.setenv("HALO_VAULT_DIR", str(tmp_path))

    async def run():
        for role, path, status in (
            ("user", note, 403), ("admin", "其他/文件.md", 422),
            ("admin", "知识库/视频选题/../文件.md", 400),
            ("admin", "知识库/视频选题/不存在.md", 404),
        ):
            with pytest.raises(video_tasks.VideoTaskError) as invalid:
                await video_tasks.start_task(None, _User("vt-note", role), brief=BRIEF, idea_note=path)
            assert invalid.value.status_code == status
        assert not hermes
        task = await video_tasks.start_task(None, _User("vt-note", "admin"), brief=BRIEF, idea_note=note)
        assert task["ideaNote"] == note
        assert video_tasks.get_task("vt-note", task["chatId"])["ideaNote"] == note
        assert video_tasks.get_task("other", task["chatId"]) is None
        assert hermes[0]["messages"][0]["content"] == BRIEF
        for task_id in list_task_ids_by_chat_id(task["chatId"]):
            await stop_task(task_id)
    asyncio.run(run())


def test_old_task_keeps_all_its_versions_beyond_the_latest_library_page():
    from open_webui.models.image_studio import ImageStudioItems
    from open_webui.utils.video_library import video_form

    owner = "vt-old-task"
    task = _task_chat(owner, {"done": True})
    def row(n, chat):
        return video_form(file_id=f"fv{n}", name=f"v{n}.mp4", size=n + 1,
                          content_type="video/mp4", chat_id=chat, created_at_ms=1700000000000+n)
    ImageStudioItems.upsert_items(owner, [row(n, task.id if n < 2 else "unrelated") for n in range(305)])
    ImageStudioItems.upsert_items("other", [row(99, task.id)])
    assert [v["fileId"] for v in video_tasks.get_task(owner, task.id)["videos"]] == ["fv0", "fv1"]


def test_partial_task_delete_retains_the_chat_and_can_retry(monkeypatch):
    from open_webui.config import UPLOAD_DIR
    from open_webui.storage.provider import Storage
    from open_webui.utils.video_library import set_video_fields

    owner = "task-partial"
    task = _task_chat(owner, {"done": True, "completedAt": int(time.time())})
    paths = []
    Path(UPLOAD_DIR).mkdir(parents=True, exist_ok=True)
    for file_id, name in (("task-partial-mp4", "task.mp4"), ("task-partial-cover", "task.jpg")):
        path = Path(UPLOAD_DIR) / name
        path.write_bytes(b"kept" * 4)
        Files.insert_new_file(owner, FileForm(id=file_id, filename=name, path=str(path), meta={"size": 999}))
        paths.append(str(path))
    item = record_video(owner, file_id="task-partial-mp4", name="task.mp4", size=16,
                        content_type="video/mp4", chat_id=task.id)
    set_video_fields(owner, item, {"coverFileId": "task-partial-cover"})
    client, url = _client(owner), f"/api/v1/video-studio/tasks/{task.id}"
    unlink = Storage.delete_file
    with monkeypatch.context() as patch:
        def fail_cover(path):
            if path == paths[1]:
                raise PermissionError("read-only cover")
            return unlink(path)
        patch.setattr(Storage, "delete_file", fail_cover)
        res = client.delete(url)
    assert res.status_code == 503 and res.json()["freed"] == 16 and not res.json()["deleted"]
    assert Chats.get_chat_by_id(task.id) and Files.get_file_by_id("task-partial-cover")
    assert client.delete(url).json() == {"deleted": True, "videos": 1, "freed": 16}
    assert not any(Path(path).exists() for path in paths)


def test_final_task_record_delete_rolls_back_and_only_counts_bytes_once():
    from sqlalchemy import event
    from open_webui.config import UPLOAD_DIR
    from open_webui.internal.db import engine

    owner = "task-final-delete"
    task = _task_chat(owner, {"done": True, "completedAt": int(time.time())})
    path = Path(UPLOAD_DIR) / "final-delete.mp4"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"actual")
    file_id = "file-final-delete"
    Files.insert_new_file(owner, FileForm(id=file_id, filename=path.name, path=str(path), meta={"size": 999}))
    record_video(owner, file_id=file_id, name=path.name, size=999, content_type="video/mp4", chat_id=task.id)
    client, url = _client(owner), f"/api/v1/video-studio/tasks/{task.id}"

    # Fail *after* DELETE chat has run but before its transaction commits.
    def fail_share_cleanup(conn, cursor, statement, parameters, *args):
        if statement.startswith("DELETE FROM chat WHERE") and parameters == (f"shared-{task.id}",):
            raise RuntimeError("could not delete the shared copy")

    event.listen(engine, "before_cursor_execute", fail_share_cleanup)
    try:
        res = client.delete(url)
    finally:
        event.remove(engine, "before_cursor_execute", fail_share_cleanup)
    assert res.status_code == 503
    assert res.json()["deleted"] is False and res.json()["freed"] == len(b"actual")
    assert str(len(b"actual")) in res.json()["detail"]
    assert not path.exists() and client.get(url).status_code == 200
    assert client.delete(url).json() == {"deleted": True, "videos": 0, "freed": 0}
    assert client.get(url).status_code == 404


def test_studio_stop_requires_the_displayed_stage_and_preserves_new_runner(monkeypatch):
    from open_webui.utils import hermes_sessions

    user = "vt-stage-receipt"
    chat = _task_chat(user, {"done": True, "hermes_run": {"dispatch": "codex", "runner_run_id": "one"}})
    client = _client(user)
    url = f"/api/v1/video-studio/tasks/{chat.id}"
    handle = client.get(url).json()["stopRef"]
    assert handle == "runner:one"
    calls = []

    async def stop_runner(_req, _user, rid):
        calls.append(rid)
        Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, "r1", {
            "done": True, "hermes_run": {"dispatch": "codex", "runner_run_id": "two"},
        })
        return {"stopped": True}

    monkeypatch.setattr(hermes_sessions, "stop_background_runner", stop_runner)
    assert client.post(url + "/stop").status_code == 422
    assert client.post(url + "/stop", json={"expected_ref": "old-task-id"}).status_code == 409
    assert not calls
    assert client.post(url + "/stop", json={"expected_ref": handle}).status_code == 409
    assert calls == ["one"]
    assert client.get(url).json()["stopRef"] == "runner:two"
    assert "stoppedAt" not in Chats.get_chat_by_id(chat.id).meta[video_tasks.TASK_META_KEY]


def test_cover_status_is_scoped_to_owner_and_requested_ids():
    user = "vt-cover-refresh"
    def add(owner, i):
        row = record_video(owner, file_id=f"lookup-{i}", name="v.mp4", size=10,
                           content_type="video/mp4", origin="hermes")
        return row
    first, later, foreign = add(user, 1), add(user, 25), add("vt-cover-other", 26)
    response = _client(user).post("/api/v1/video-studio/items/cover-status",
                                  json={"ids": [later, foreign, "missing"]})
    assert first != later
    assert response.status_code == 200
    assert [row["id"] for row in response.json()] == [later]


def test_paginated_task_archive_owner_and_stable_ties():
    from open_webui.internal.db import get_db
    from open_webui.models.chats import Chat

    owner = "vt-archive-page"
    made = [_task_chat(owner, {"done": True}) for _ in range(8)]
    _task_chat("vt-unrelated-to-archive", {"done": True})
    with get_db() as db:
        db.query(Chat).filter(Chat.user_id == owner).update({"created_at": 123456})
        db.commit()
    client = _client(owner)
    url = "/api/v1/video-studio/tasks/page"
    ids, cursor = [], None
    for _ in range(3):
        response = client.get(url, params={"limit": 3, **({"before": cursor} if cursor else {})})
        assert response.status_code == 200
        data = response.json()
        ids += [task["chatId"] for task in data["items"]]
        cursor = data["next"]
    assert cursor is None and ids == sorted((chat.id for chat in made), reverse=True)
    assert client.get(url, params={"before": "not-a-cursor"}).status_code == 400
