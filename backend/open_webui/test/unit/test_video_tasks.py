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


# ---- rounds: 画面小样, answers, another version -------------------------------------------------

SAMPLE_REPORT = (
    "✅ officlaude 运行完成\n\n画面小样做好了，美术方向：暖色水彩。\n"
    "- 角色图：`D:\\HermesWork\\视频\\小样\\20261217-1200-番茄\\01-角色.png`\n"
    "- 关键画面：D:\\HermesWork\\视频\\小样\\20261217-1200-番茄\\02-开场.png\n"
    "- 预览：D:\\HermesWork\\视频\\小样\\20261217-1200-番茄\\03-预览.mp4\n\n"
    "QUESTION: 这个方向可以吗？可以就回「就按这个做」，不行说说要怎么改。\n\n---\n**Obsidian 归档** 略"
)
PC_DONE = "成片在家里电脑：`D:\\HermesWork\\视频\\20261217-1300-番茄.mp4`"


def _add(chat_id: str, message: dict, *, current: bool = True):
    """A message added the way the chat page adds one: under its parent, the branch's new tip."""
    message = {"childrenIds": [], "content": "", "timestamp": int(time.time()), **message}
    parent = message.get("parentId")
    if parent:
        kids = Chats.get_chat_by_id(chat_id).chat["history"]["messages"][parent].get("childrenIds") or []
        Chats.upsert_message_to_chat_by_id_and_message_id(
            chat_id, parent, {"childrenIds": [*kids, message["id"]]}, set_current=False)
    Chats.upsert_message_to_chat_by_id_and_message_id(chat_id, message["id"], message, set_current=current)


def _report(chat_id: str, run_id: str, content: str, *, parent: str, at: int, key: str, status: str = "success"):
    _add(chat_id, {"id": f"{key}-n", "parentId": parent, "role": "user", "timestamp": at,
                   "content": f"[后台任务完成通知] officlaude 运行 {run_id} 已结束，状态：{status}",
                   "hermes_notice": {"source": "officlaude-runner", "run_id": run_id}})
    _add(chat_id, {"id": f"{key}-r", "parentId": f"{key}-n", "role": "assistant", "timestamp": at,
                   "content": content, "done": True})


def _answer_round(chat_id: str, key: str, *, parent: str, at: int, run: dict | None = None, done: bool = True,
                  said: str = "回答", **extra):
    _add(chat_id, {"id": f"{key}-u", "parentId": parent, "role": "user", "timestamp": at, "content": said})
    _add(chat_id, {"id": key, "parentId": f"{key}-u", "role": "assistant", "timestamp": at, "done": done,
                   "model": "hermes.hermes-agent", **({"hermes_run": run} if run else {}), **extra})


def _runner_task(user_id: str, run_id: str = "20261217-120000-aaaaaaaa", *, at: int | None = None, **kw):
    at = at or int(time.time()) - 600
    chat = _task_chat(user_id, {"done": True, "completedAt": at, "timestamp": at, "model": "hermes.hermes-agent",
                                "hermes_run": {"dispatch": "officlaude", "runner_run_id": run_id, "fast_dispatch": True}},
                      meta={"maker": "officlaude", "startedAt": at}, **kw)
    return chat, at


def test_a_sample_report_waits_for_the_user_and_its_pc_paths_are_not_a_video():
    run = "20261217-120000-aaaaaaaa"
    chat, at = _runner_task("vt-sample", run)
    _report(chat.id, run, SAMPLE_REPORT, parent="r1", at=at + 60, key="s1")
    task = video_tasks.get_task("vt-sample", chat.id)
    assert task["state"] == "replied" and task["waiting"] == "sample" and task["pcVideos"] == []
    assert task["samples"]["paths"] == [
        "D:\\HermesWork\\视频\\小样\\20261217-1200-番茄\\01-角色.png",
        "D:\\HermesWork\\视频\\小样\\20261217-1200-番茄\\02-开场.png",
        "D:\\HermesWork\\视频\\小样\\20261217-1200-番茄\\03-预览.mp4",
    ]
    assert task["question"].startswith("这个方向可以吗") and "Obsidian" not in task["question"]
    assert task["samplePhase"] == "sample" and task["messageId"] == "r1"


def test_server_samples_are_pictures_and_a_plain_question_waits_for_an_answer():
    run = "20261217-120100-bbbbbbbb"
    chat, at = _runner_task("vt-sample-img", run)
    _report(chat.id, run, "画面小样（服务器）：\n![01-角色](/api/v1/files/smp-1/content)\n![02-开场](/api/v1/files/smp-2/content)\n"
            "QUESTION: 可以吗？", parent="r1", at=at + 60, key="s1")
    task = video_tasks.get_task("vt-sample-img", chat.id)
    assert task["waiting"] == "sample"
    assert task["samples"]["images"] == [{"url": "/api/v1/files/smp-1/content", "name": "01-角色"},
                                         {"url": "/api/v1/files/smp-2/content", "name": "02-开场"}]
    other, at2 = _runner_task("vt-sample-img", "20261217-120200-cccccccc")
    _report(other.id, "20261217-120200-cccccccc", "歌词第 3 行听不清。\n\nQUESTION: 是「晚风」还是「完封」？",
            parent="r1", at=at2 + 60, key="q1")
    asked = video_tasks.get_task("vt-sample-img", other.id)
    assert (asked["state"], asked["waiting"], asked["question"]) == ("replied", "question", "是「晚风」还是「完封」？")
    assert asked["now"].startswith("在等你回复：") and asked["samplePhase"] is None


def test_the_question_on_the_card_leaves_out_the_report_footer():
    """offiagy's real report (2026-12-17): the reply hint and the quota line came after QUESTION."""
    run = "20261217-170824-9e5eef1e"
    chat, at = _runner_task("vt-footer", run)
    _report(chat.id, run, "画面小样（第 1 版）\n![01-角色](/api/v1/files/smp-9/content)\n\n"
            "QUESTION: 小样可以吗？回「继续」就批量制作；要改的话直接写改哪里。\n\n"
            "↩️ 直接回复你的决定，Hermes 会在同一个会话里续跑。\n\n"
            "**offiagy 额度**：Gemini 5 小时 剩余 **95%**（21:41 重置）", parent="r1", at=at + 60, key="s1")
    task = video_tasks.get_task("vt-footer", chat.id)
    assert task["waiting"] == "sample"
    assert task["question"] == "小样可以吗？回「继续」就批量制作；要改的话直接写改哪里。"


@pytest.mark.parametrize("runner_id", ["20261217-120000-aaaaaaaa-a1", "20261217-130000-dddddddd"])
def test_the_task_follows_an_answer_typed_in_the_chat_to_the_runner(runner_id):
    """claude-type runners name the answer round <id>-a1, agy / offiagy give it a new id."""
    run, user = "20261217-120000-aaaaaaaa", "vt-follow"
    chat, at = _runner_task(user, run)
    _report(chat.id, run, SAMPLE_REPORT, parent="r1", at=at + 60, key="s1")
    _answer_round(chat.id, "r2", parent="s1-r", at=at + 120,
                  run={"dispatch": "officlaude", "runner_run_id": runner_id, "continued_from": run, "fast_dispatch": True})
    task = video_tasks.get_task(user, chat.id)
    assert (task["state"], task["messageId"], task["round"]) == ("background", "r2", 1)
    assert task["runner"]["runId"] == runner_id and task["waiting"] is None
    assert task["roundStartedAt"] == at + 120 and task["startedAt"] == at
    _report(chat.id, runner_id, f"做好了。{PC_DONE}", parent="r2", at=at + 900, key="d1")
    done = video_tasks.get_task(user, chat.id)
    assert done["state"] == "done" and done["pcVideos"] == ["D:\\HermesWork\\视频\\20261217-1300-番茄.mp4"]
    assert done["endedAt"] == at + 900
    # 「用同样需求再做」 still takes the first round
    assert done["again"]["idea"] == "番茄工作法"


def test_an_automatic_continuation_reports_for_its_round_but_an_answer_round_does_not():
    run, user = "20261217-140000-eeeeeeee", "vt-auto"
    chat, at = _runner_task(user, run)
    # paused for the quota: still going by itself
    _report(chat.id, run, "⏳ 额度用完，暂停中，约 21:00 自动接着跑（不用管）", parent="r1", at=at + 30, key="p1",
            status="quota_blocked")
    assert video_tasks.get_task(user, chat.id)["state"] == "background"
    _report(chat.id, f"{run}-a1", f"做完了 {PC_DONE}", parent="p1-r", at=at + 90, key="a1")
    assert video_tasks.get_task(user, chat.id)["state"] == "done"

    other, at2 = _runner_task(user, run.replace("eeeeeeee", "ffffffff"))
    rid = run.replace("eeeeeeee", "ffffffff")
    _report(other.id, rid, "QUESTION: 用哪首歌？", parent="r1", at=at2 + 30, key="q")
    # a reply that went back to the run but did not record where from: its report is not this round's
    _answer_round(other.id, "r2", parent="q-r", at=at2 + 60,
                  run={"dispatch": "officlaude", "runner_run_id": f"{rid}-a1"})
    _report(other.id, f"{rid}-a1", f"好了 {PC_DONE}", parent="r2", at=at2 + 90, key="x")
    task = video_tasks.get_task(user, other.id)
    assert (task["messageId"], task["state"], task["question"]) == ("r1", "replied", "用哪首歌？")


def test_hermes_rounds_follow_the_next_message_and_a_stop_only_holds_its_round():
    user = "vt-hermes-rounds"
    chat = _task_chat(user, {"done": True, "completedAt": int(time.time()), "model": "hermes.hermes-agent",
                             "content": "歌词有一句听不清。\n\nQUESTION: 第二句是什么？"})
    assert video_tasks.get_task(user, chat.id)["waiting"] == "question"

    async def run():
        _answer_round(chat.id, "r2", parent="r1", at=int(time.time()), done=False)
        task_id = _hold(chat.id)
        live = video_tasks.get_task(user, chat.id)
        await stop_task(task_id)
        return live

    live = asyncio.run(run())
    assert (live["state"], live["messageId"]) == ("running", "r2")
    # stopped in round 2, then answered again in the chat: the new round is not 「已停止」
    stopped = _task_chat(user, {"done": True, "model": "hermes.hermes-agent"}, meta={"stoppedAt": int(time.time())})
    assert video_tasks.get_task(user, stopped.id)["state"] == "stopped"  # legacy data: the first round
    _answer_round(stopped.id, "r2", parent="r1", at=int(time.time()), content="好的，这就做", )
    after = video_tasks.get_task(user, stopped.id)
    assert (after["state"], after["messageId"]) == ("replied", "r2")
    Chats.set_chat_meta_value_by_id(stopped.id, video_tasks.TASK_META_KEY, {
        **Chats.get_chat_by_id(stopped.id).meta[video_tasks.TASK_META_KEY], "stoppedOn": "r2"})
    assert video_tasks.get_task(user, stopped.id)["state"] == "stopped"
    # a round with its video is finished: what is said afterwards is a chat, not the task
    made = _task_chat(user, {"done": True, "model": "hermes.hermes-agent"})
    record_video(user, file_id="vt-hr-v1", name="a.mp4", size=1, content_type="video/mp4", chat_id=made.id)
    _answer_round(made.id, "r2", parent="r1", at=int(time.time()), content="谢谢")
    assert video_tasks.get_task(user, made.id)["messageId"] == "r1"


@pytest.fixture
def answering(hermes, monkeypatch):
    """The chat's owner exists (a follow-up turn runs as them) and no settle pause."""
    from open_webui.models.users import Users
    from open_webui.utils import hermes_notify

    monkeypatch.setattr(hermes_notify, "RELOAD_SETTLE_SECONDS", 0)
    monkeypatch.setattr(video_tasks, "_REPLYING", {})

    def owner(user_id):
        if Users.get_user_by_id(user_id) is None:
            Users.insert_new_user(user_id, user_id, f"{user_id}@example.com", role="user")
        return user_id

    async def drain(chat_id):
        for task_id in list_task_ids_by_chat_id(chat_id):
            await stop_task(task_id)

    return types.SimpleNamespace(started=hermes, owner=owner, drain=drain)


def test_reply_texts_and_their_checks():
    say = video_tasks.reply_prompt
    assert say("approve", "") == "画面小样可以，就按这个方向批量制作，做完整片并交付。"
    assert say("approve", "片尾加 logo") == "画面小样可以，就按这个方向批量制作，做完整片并交付。\n补充要求：片尾加 logo"
    assert say("revise", "主角换成短发") == "小样修改意见：主角换成短发\n按意见改小样，改好再给我看一次，先不要批量制作。"
    assert say("answer", " 是晚风 ") == "是晚风"
    assert say("again", "结尾慢一点") == "成片修改意见：结尾慢一点\n在原来的工程上改，改好重新交付一版，不用再出小样。"
    for action in ("revise", "answer", "again"):
        with pytest.raises(video_tasks.VideoTaskError) as empty:
            say(action, "  ")
        assert empty.value.status_code == 422
    with pytest.raises(video_tasks.VideoTaskError):
        say("delete", "x")


def test_approving_the_samples_goes_back_to_the_runner_session_and_the_task_follows(answering):
    user = answering.owner("vt-approve")
    run = "20261217-150000-abcdef12"
    chat, at = _runner_task(user, run)
    _report(chat.id, run, SAMPLE_REPORT, parent="r1", at=at + 60, key="s1")
    client = _client(user)
    url = f"/api/v1/video-studio/tasks/{chat.id}/reply"
    assert client.post(url, json={"action": "approve", "expected_ref": "nope"}).status_code == 409
    assert client.post(url, json={"action": "revise", "expected_ref": "r1"}).status_code == 422
    assert client.post(url, json={"action": "again", "text": "x", "expected_ref": "r1"}).status_code == 409
    assert _client("vt-approve-other").post(url, json={"action": "approve", "expected_ref": "r1"}).status_code == 404
    assert answering.started == []
    res = client.post(url, json={"action": "approve", "text": "片尾加 logo", "expected_ref": "r1", "client_key": "k1"})
    assert res.status_code == 200, res.text
    task = res.json()
    [form] = answering.started
    assert form["hermes_options"] == {"dispatch": "officlaude", "continue_run": run}
    assert form["messages"][-1]["content"].startswith("画面小样可以，就按这个方向批量制作")
    assert task["state"] == "running" and task["messageId"] == form["id"] and task["samplePhase"] == "batch"
    stored = Chats.get_chat_by_id(chat.id)
    meta = stored.meta[video_tasks.TASK_META_KEY]
    assert meta["messageId"] == form["id"] and meta["firstMessageId"] == "r1" and meta["phase"] == "batch"
    messages = stored.chat["history"]["messages"]
    assert messages[form["id"]]["video_task"] is True
    assert messages[messages[form["id"]]["parentId"]]["hermesOptions"]["continue_run"] == run
    # the phone resends the same click: the same round, nothing started again
    again = client.post(url, json={"action": "approve", "text": "片尾加 logo", "expected_ref": "r1", "client_key": "k1"})
    assert again.status_code == 200 and again.json()["messageId"] == form["id"] and len(answering.started) == 1
    # another click while it runs
    assert client.post(url, json={"action": "approve", "expected_ref": form["id"], "client_key": "k2"}).status_code == 409
    asyncio.run(answering.drain(chat.id))
    # the round ends in the runner, which reports the finished video
    Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, form["id"], {
        "done": True, "hermes_run": {"dispatch": "officlaude", "runner_run_id": f"{run}-a1", "continued_from": run}},
        set_current=False)
    _report(chat.id, f"{run}-a1", f"整片好了 {PC_DONE}", parent=form["id"], at=int(time.time()) + 5, key="f1")
    done = video_tasks.get_task(user, chat.id)
    assert done["state"] == "done" and done["pcVideos"] and done["again"]["idea"] == "番茄工作法"
    assert done["cardMessageId"] == form["id"]


def test_another_version_of_a_hermes_video_keeps_the_old_one_and_reads_the_new_round(answering):
    user = answering.owner("vt-again")
    at = int(time.time()) - 300
    chat = _task_chat(user, {"done": True, "completedAt": at, "timestamp": at, "model": "hermes.hermes-agent"},
                      meta={"startedAt": at})
    record_video(user, file_id="vt-again-v1", name="番茄.mp4", size=10, content_type="video/mp4", chat_id=chat.id,
                 created_at_ms=(at + 10) * 1000)
    assert video_tasks.get_task(user, chat.id)["state"] == "done"
    client = _client(user)
    url = f"/api/v1/video-studio/tasks/{chat.id}/reply"
    assert client.post(url, json={"action": "approve", "expected_ref": "r1"}).status_code == 409
    res = client.post(url, json={"action": "again", "text": "结尾慢一点", "expected_ref": "r1"})
    assert res.status_code == 200, res.text
    [form] = answering.started
    assert "hermes_options" not in form  # Hermes made it: the chat simply goes on
    assert form["messages"][-1]["content"].startswith("成片修改意见：结尾慢一点")
    new_id = form["id"]
    asyncio.run(answering.drain(chat.id))
    Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, new_id, {"done": True, "content": "改好了"},
                                                      set_current=False)
    # the old video is still listed, but this round has none yet
    task = video_tasks.get_task(user, chat.id)
    assert task["state"] == "replied" and [v["fileId"] for v in task["videos"]] == ["vt-again-v1"]
    # the same file delivered again (same library row, its old date): the round's text links it
    Chats.upsert_message_to_chat_by_id_and_message_id(
        chat.id, new_id, {"content": "改好了 [番茄.mp4](/api/v1/files/vt-again-v1/content)"}, set_current=False)
    assert video_tasks.get_task(user, chat.id)["state"] == "done"


def test_two_answers_at_once_start_one_round(answering, monkeypatch):
    user = answering.owner("vt-race")
    run = "20261217-160000-abcdef34"
    chat, at = _runner_task(user, run)
    _report(chat.id, run, SAMPLE_REPORT, parent="r1", at=at + 60, key="s1")

    async def both():
        send = lambda key, action, text="": video_tasks.reply(None, _User(user), chat.id, action=action, text=text,
                                                              expected_ref="r1", client_key=key)
        results = await asyncio.gather(send("a", "approve"), send("b", "revise", "换个色调"), return_exceptions=True)
        await answering.drain(chat.id)
        return results

    results = asyncio.run(both())
    assert len(answering.started) == 1
    assert sum(isinstance(r, dict) for r in results) == 1
    [error] = [r for r in results if isinstance(r, Exception)]
    assert isinstance(error, video_tasks.VideoTaskError) and error.status_code == 409


def test_a_telegram_answer_goes_back_to_the_runner_only_right_after_its_report():
    run = "20261217-170000-abcdef56"
    chat, at = _runner_task("vt-tg", run)
    assert video_tasks.continue_options_for_chat(Chats.get_chat_by_id(chat.id)) is None  # still in the background
    _report(chat.id, run, SAMPLE_REPORT, parent="r1", at=at + 60, key="s1")
    options = video_tasks.continue_options_for_chat(Chats.get_chat_by_id(chat.id))
    assert options == {"dispatch": "officlaude", "continue_run": run}
    _add(chat.id, {"id": "chat-u", "parentId": "s1-r", "role": "user", "content": "顺便问个别的"})
    assert video_tasks.continue_options_for_chat(Chats.get_chat_by_id(chat.id)) is None
    plain = Chats.insert_new_chat("vt-tg", ChatForm(chat={"title": "闲聊", "history": {"messages": {}}}))
    assert video_tasks.continue_options_for_chat(plain) is None


def test_a_chain_like_the_live_ones_reads_its_last_answer_round():
    """Shape of a live task (2026-11): anyclaude asked, was answered twice in the chat (<id>-a1),
    then the user sent the chat to another runner, which is not the task's round."""
    run, user = "20261108-214651-df4a6c41", "vt-live"
    chat, at = _runner_task(user, run)
    _report(chat.id, run, "需要确认\n\nQUESTION: 继续吗？", parent="r1", at=at + 10, key="a")
    _answer_round(chat.id, "r2", parent="a-r", at=at + 20,
                  run={"dispatch": "anyclaude", "runner_run_id": f"{run}-a1", "continued_from": run, "fast_dispatch": True})
    _report(chat.id, f"{run}-a1", "做了一半，还没有成片", parent="r2", at=at + 30, key="b")
    _answer_round(chat.id, "r3", parent="b-r", at=at + 40,
                  run={"dispatch": "officlaude", "runner_run_id": "20261108-231805-b8dca6f8", "fast_dispatch": True})
    _report(chat.id, "20261108-231805-b8dca6f8", "另一件事的报告", parent="r3", at=at + 50, key="c")
    task = video_tasks.get_task(user, chat.id)
    assert (task["messageId"], task["state"], task["waiting"]) == ("r2", "replied", None)


POEM_SAMPLE = (
    "✅ officlaude 运行完成\n\n画面小样（第 1 版）\n美术方向：水墨。\n\n"
    "## 诗画对照\n\n| 诗句 | 意思 | 画面 | 动作 |\n|---|---|---|---|\n"
    "| 床前明月光 | 月光照在床前 | 冷白月光铺地 | 窗纱轻摆 |\n| 疑是地上霜 | 以为是霜 | 地面泛霜色 | 光斑移动 |\n\n"
    "## 关键画面\n![01-月夜](/api/v1/files/pm-1/content)\n\n"
    "[03-动作.mp4](/api/v1/files/pm-clip/content)\n\n"
    '<div><video src="/api/v1/files/pm-clip/content" controls preload="metadata" playsinline style="x"></video></div>\n\n'
    "QUESTION: 小样可以吗？回「继续」就批量制作；要改的话直接写改哪里。"
)


def test_a_poem_sample_clip_is_a_sample_not_the_video_and_its_table_comes_with_it():
    run, user = "20261217-150000-abababab", "vt-poem"
    chat, at = _runner_task(user, run)
    # a clip filed into the library before samples were kept out of it still does not finish the task
    record_video(user, file_id="pm-clip", name="03-动作.mp4", size=10, content_type="video/mp4", chat_id=chat.id)
    _report(chat.id, run, POEM_SAMPLE, parent="r1", at=at + 60, key="s1")
    task = video_tasks.get_task(user, chat.id)
    assert (task["state"], task["waiting"], task["samplePhase"]) == ("replied", "sample", "sample")
    assert task["samples"]["videos"] == [{"url": "/api/v1/files/pm-clip/content", "name": "03-动作.mp4"}]
    assert task["samples"]["images"] == [{"url": "/api/v1/files/pm-1/content", "name": "01-月夜"}]
    assert task["samples"]["table"] == ("诗句｜意思｜画面｜动作\n床前明月光｜月光照在床前｜冷白月光铺地｜窗纱轻摆\n"
                                        "疑是地上霜｜以为是霜｜地面泛霜色｜光斑移动")
    assert task["question"].startswith("小样可以吗")
    # confirmed: the next round's finished video is filed and finishes the task
    rid = f"{run}-a1"
    _answer_round(chat.id, "r2", parent="s1-r", at=at + 120,
                  run={"dispatch": "officlaude", "runner_run_id": rid, "continued_from": run, "fast_dispatch": True})
    assert video_tasks.get_task(user, chat.id)["state"] == "background"
    record_video(user, file_id="pm-final", name="静夜思.mp4", size=99, content_type="video/mp4", chat_id=chat.id,
                 created_at_ms=(at + 900) * 1000)
    _report(chat.id, rid, "做好了。\n[静夜思.mp4](/api/v1/files/pm-final/content)", parent="r2", at=at + 900, key="d1")
    done = video_tasks.get_task(user, chat.id)
    assert done["state"] == "done" and done["now"].startswith("成片")
    assert "pm-final" in [v["fileId"] for v in done["videos"]]


def test_the_automatic_review_of_a_delivery_is_read_into_the_task_for_that_round_only():
    run, user = "20261224-150000-abababab", "vt-review"
    chat, at = _runner_task(user, run)
    record_video(user, file_id="rv-1", name="番茄.mp4", size=10, content_type="video/mp4", chat_id=chat.id,
                 created_at_ms=(at + 60) * 1000)
    _report(chat.id, run, "✅ 做好了。审美自检：6 帧通过\n\n## 自动审片：横版\n\n"
            "- 0:12.5–0:16.0 · 确定 · 画面静止：3.5 秒完全没有变化\n"
            "- 1:02.0 · 疑似 · 画面与旁白：画面是海底，旁白在说跑车\n"
            "- 1:02.0 · 疑似 · 画面与旁白：画面是海底，旁白在说跑车\n"
            "- 这行不是审片结果 · 确定 · 不算\n\n已查：停滞、黑屏。没查成：语音识别没成功。\n\n"
            "## 文件\n- 0:01.0 · 确定 · 别的段落不算\n[番茄.mp4](/api/v1/files/rv-1/content)",
            parent="r1", at=at + 60, key="s1")
    review = video_tasks.get_task(user, chat.id)["review"]
    assert review["findings"] == [
        {"at": 12.5, "end": 16.0, "sure": True, "text": "画面静止：3.5 秒完全没有变化", "version": "横版"},
        {"at": 62.0, "end": 62.0, "sure": False, "text": "画面与旁白：画面是海底，旁白在说跑车", "version": "横版"}]
    assert review["checked"].startswith("已查：停滞") and review["fileIds"] == ["rv-1"]
    # the next round is being made: the old findings are gone with the old version
    _answer_round(chat.id, "r2", parent="s1-r", at=at + 120, run={
        "dispatch": "officlaude", "runner_run_id": f"{run}-a1", "continued_from": run, "fast_dispatch": True})
    assert video_tasks.get_task(user, chat.id)["review"] is None
    clean = video_tasks._review("## 自动审片\n\n未发现需要返工的问题。\n\n已查：停滞。", [])
    assert clean == {"findings": [], "checked": "已查：停滞。", "fileIds": []}
    assert video_tasks._review("做好了，没有审片", []) is None


def test_a_new_version_says_what_it_was_asked_to_change():
    run, user = "20261230-150000-abababab", "vt-asked"
    chat, at = _runner_task(user, run)
    record_video(user, file_id="as-1", name="番茄.mp4", size=10, content_type="video/mp4", chat_id=chat.id,
                 created_at_ms=(at + 60) * 1000)
    _report(chat.id, run, "✅ 做好了\n[番茄.mp4](/api/v1/files/as-1/content)", parent="r1", at=at + 60, key="s1")
    assert video_tasks.get_task(user, chat.id)["asked"] is None  # the first version
    want = "- [ ] 视频「番茄.mp4」 · 0:12.5（文件 as-1）：字幕错\n补充要求：快一点"
    first = f"{run}-a1"
    _answer_round(chat.id, "r2", parent="s1-r", at=at + 120, said=video_tasks.reply_prompt("again", want), run={
        "dispatch": "officlaude", "runner_run_id": first, "continued_from": run, "fast_dispatch": True})
    assert video_tasks.get_task(user, chat.id)["asked"] is None  # still being made
    record_video(user, file_id="as-2", name="番茄 2.mp4", size=11, content_type="video/mp4", chat_id=chat.id,
                 created_at_ms=(at + 300) * 1000)
    _report(chat.id, first, "✅ 改好了\n[番茄 2.mp4](/api/v1/files/as-2/content)", parent="r2", at=at + 300, key="d1")
    asked = video_tasks.get_task(user, chat.id)["asked"]
    assert asked["text"] == want and asked["fileIds"] == ["as-2"]
    # a later version that was asked for in other words is not held against the old list
    _answer_round(chat.id, "r3", parent="d1-r", at=at + 400, said="封面换成蓝色的", run={
        "dispatch": "officlaude", "runner_run_id": f"{run}-a2", "continued_from": first, "fast_dispatch": True})
    record_video(user, file_id="as-3", name="番茄 3.mp4", size=12, content_type="video/mp4", chat_id=chat.id,
                 created_at_ms=(at + 500) * 1000)
    _report(chat.id, f"{run}-a2", "✅ 好了\n[番茄 3.mp4](/api/v1/files/as-3/content)", parent="r3", at=at + 500, key="d2")
    done = video_tasks.get_task(user, chat.id)
    assert done["state"] == "done" and done["asked"] is None


def test_a_sample_without_a_table_or_clip_reads_as_before():
    run = "20261217-150100-cdcdcdcd"
    chat, at = _runner_task("vt-poem-none", run)
    _report(chat.id, run, "画面小样（第 1 版）\n![01-角色](/api/v1/files/smp-x/content)\n\nQUESTION: 可以吗？",
            parent="r1", at=at + 60, key="s1")
    samples = video_tasks.get_task("vt-poem-none", chat.id)["samples"]
    assert samples == {"paths": [], "images": [{"url": "/api/v1/files/smp-x/content", "name": "01-角色"}],
                       "videos": [], "table": ""}
    # a long table is bounded; Markdown headings after it are not part of it
    long = "\n".join(f"| 第{i}句 | 意 | 画 | 动 |" for i in range(200))
    table = video_tasks._poem_table(f"## 诗画对照\n{long}\n## 下一步\n不算")
    assert table.count("\n") == video_tasks.POEM_TABLE_MAX_LINES - 1 and "不算" not in table


# ---- quota pauses, failures, 继续 and 换人接手 ---------------------------------------------------

PAUSED_RUN = "20261217-204512-d5a34c73"
# the real report of a run parked for its quota (2026-12-17): its status is error, not quota_blocked
PAUSED_REPORT = (
    f"⏳ reclaude 运行 {PAUSED_RUN} · 额度用完，暂停中，约 22:41 自动接着跑（不用管）\n"
    "claude-fable-5-2 · Claude 会话 0fe743fa · $12.64 · 24 轮 · 44m32s\n\n"
    "You've hit your 5-hour limit · resets 11:40pm (Asia/Seoul)\n\n---\n\n**runner 提示**\n\n"
    "reclaude 5 小时额度已用完（…），任务中途被掐断；预计北京时间 2026-12-17 22:40 重置（约 1 小时 10 分钟后）。\n\n"
    "会话完整保留，额度重置后可以原地续跑。\n\n"
    f"⏳ runner 会在北京时间 **2026-12-17 22:41** 左右自动续跑同一会话（新 run：`{PAUSED_RUN}-a1`），无需任何操作；…"
)
TARGETS = [{"key": "officlaude", "label": "官方 Claude"}, {"key": "offiagy", "label": "offiagy"},
           {"key": "codex", "label": "codex"}]


def _beijing(text: str) -> float:
    import datetime

    return datetime.datetime.strptime(text, "%Y-%m-%d %H:%M").replace(
        tzinfo=datetime.timezone(datetime.timedelta(hours=8))).timestamp()


def _runner_report(chat_id: str, run_id: str, body: str, *, parent: str, at: int, key: str, status: str,
                   agent: str = "reclaude"):
    _add(chat_id, {"id": f"{key}-n", "parentId": parent, "role": "user", "timestamp": at,
                   "content": f"[后台任务完成通知] {agent} 运行 {run_id} 已结束，状态：{status}，Claude 会话：0fe743fa。",
                   "hermes_notice": {"source": f"{agent}-runner", "run_id": run_id}})
    _add(chat_id, {"id": f"{key}-r", "parentId": f"{key}-n", "role": "assistant", "timestamp": at,
                   "content": body, "done": True})


def _made_by(user_id: str, run_id: str, runner: str = "reclaude", *, at: int | None = None):
    at = at or int(time.time()) - 3600
    chat = _task_chat(user_id, {"done": True, "completedAt": at, "timestamp": at, "model": "hermes.hermes-agent",
                                "hermes_run": {"dispatch": runner, "runner_run_id": run_id, "fast_dispatch": True}},
                      meta={"maker": runner, "startedAt": at})
    return chat, at


def _clock(moment: float) -> tuple[str, str]:
    """(「2026-12-17 22:41」, 「22:41」) of a moment, Beijing time."""
    import datetime

    when = datetime.datetime.fromtimestamp(moment, datetime.timezone(datetime.timedelta(hours=8)))
    return when.strftime("%Y-%m-%d %H:%M"), when.strftime("%H:%M")


def _paused(user_id: str, run_id: str = PAUSED_RUN, *, reset: float | None = None, at: int | None = None):
    """A task whose run is parked for its quota, resetting at *reset* (an hour from now)."""
    reset = reset or (int(time.time()) // 60 + 60) * 60
    full, short = _clock(reset)
    chat, at = _made_by(user_id, run_id, at=at)
    body = (PAUSED_REPORT.replace(PAUSED_RUN, run_id).replace("2026-12-17 22:41", full)
            .replace("约 22:41", f"约 {short}"))
    _runner_report(chat.id, run_id, body, parent="r1", at=at + 60, key="p", status="error")
    return chat, at


def test_a_run_parked_for_its_quota_waits_then_goes_on_by_itself(monkeypatch):
    from open_webui.utils import work_activity

    user = "vt-pause"
    reset = (int(time.time()) // 60 + 60) * 60
    _full, shown = _clock(reset)
    chat, at = _paused(user, reset=reset)
    clock = types.SimpleNamespace(time=lambda: reset - 41 * 60)
    monkeypatch.setattr(video_tasks, "time", clock)
    task = video_tasks.get_task(user, chat.id)
    assert (task["state"], task["pause"]) == ("background", {"resumeAt": shown})  # not 「已回复」
    assert task["now"] == f"reclaude 额度用完，约 {shown} 自动接着做"
    assert task["runner"]["runId"] == PAUSED_RUN and task["stopRef"] == f"runner:{PAUSED_RUN}"
    assert task["takeover"] == {"reason": "quota", "resume": False, "targets": TARGETS}
    assert task["tookOverFrom"] is None
    # a while after the reset and still nothing heard: not a failure yet, but not the time either
    monkeypatch.setattr(clock, "time", lambda: reset + 20 * 60)
    assert video_tasks.get_task(user, chat.id)["now"] == "reclaude 额度应已重置，等它自动接着做"
    monkeypatch.undo()
    assert [row["note"] for row in work_activity._video_studio(user)] == [f"等额度重置，约 {shown} 自动接着做"]
    # a Telegram reply goes back to the run (Hermes keeps it for the next round)
    options = video_tasks.continue_options_for_chat(Chats.get_chat_by_id(chat.id))
    assert options == {"dispatch": "reclaude", "continue_run": PAUSED_RUN}
    # the runner went on by itself
    record_runner_progress(chat_id=chat.id, run_id=f"{PAUSED_RUN}-a1", agent="reclaude", step=3,
                           started_at=time.time(), last_activity="接着渲染第 4 幕")
    going = video_tasks.get_task(user, chat.id)
    assert (going["state"], going["pause"], going["takeover"]) == ("background", None, None)
    assert going["runner"]["runId"] == f"{PAUSED_RUN}-a1" and going["now"] == "接着渲染第 4 幕"
    assert going["stopRef"] == f"runner:{PAUSED_RUN}-a1"
    assert [row["note"] for row in work_activity._video_studio(user)] == ["后台制作中"]
    _runner_report(chat.id, f"{PAUSED_RUN}-a1", f"✅ reclaude 运行 {PAUSED_RUN}-a1 · 已完成\n\n{PC_DONE}",
                   parent="p-r", at=int(time.time()) + 1, key="d", status="success")
    assert video_tasks.get_task(user, chat.id)["state"] == "done"


def test_resume_times_are_beijing_time():
    assert video_tasks._resume_by("", "12-18 04:31", int(_beijing("2026-12-17 23:00"))) == _beijing("2026-12-18 04:31")
    assert video_tasks._resume_by("", "00:10", int(_beijing("2026-12-17 23:50"))) == _beijing("2026-12-18 00:10")
    assert video_tasks._resume_by(PAUSED_REPORT, "22:41", 0) == _beijing("2026-12-17 22:41")
    assert video_tasks._resume_by("", "", 0) is None
    info = video_tasks._report_info("状态：error", "⏳ codex 运行 x · 额度用完，暂停中，约 12-18 04:31 自动接着跑（不用管）", 0)
    assert info["paused"] and info["resumeAt"] == "12-18 04:31" and info["end"] is None


def test_a_pause_long_past_its_reset_with_nothing_heard_can_go_on_or_be_handed_over(answering):
    user = answering.owner("vt-pause-lost")
    run, run2 = "20261217-204512-abcd0001", "20261217-204512-abcd0002"
    reset = (int(time.time()) // 60 - 31) * 60  # more than half an hour ago
    chat, at = _paused(user, run, reset=reset)
    task = video_tasks.get_task(user, chat.id)
    lost = "额度重置后没看到 reclaude 接着做"
    assert (task["state"], task["now"], task["error"], task["endedIn"], task["endedAt"]) == (
        "failed", lost, lost, "runner", at + 60)
    assert task["pause"] is None and "stopRef" not in task
    assert task["takeover"] == {"reason": "failed", "resume": True, "targets": TARGETS}
    assert video_tasks.continue_options_for_chat(Chats.get_chat_by_id(chat.id)) == {
        "dispatch": "reclaude", "continue_run": run}
    # still within the half hour: it waits
    soon, _ = _paused(user, "20261217-204512-abcd0009", reset=(int(time.time()) // 60 - 20) * 60)
    waiting = video_tasks.get_task(user, soon.id)
    assert (waiting["state"], waiting["now"]) == ("background", "reclaude 额度应已重置，等它自动接着做")
    client = _client(user)
    res = client.post(f"/api/v1/video-studio/tasks/{chat.id}/reply",
                      json={"action": "resume", "expected_ref": "r1", "client_key": "l1"})
    assert res.status_code == 200, res.text
    assert answering.started[-1]["hermes_options"] == {"dispatch": "reclaude", "continue_run": run}
    asyncio.run(answering.drain(chat.id))
    other, _ = _paused(user, run2, reset=reset)
    res = client.post(f"/api/v1/video-studio/tasks/{other.id}/reply",
                      json={"action": "handoff", "target": "codex", "expected_ref": "r1", "client_key": "l2"})
    assert res.status_code == 200, res.text
    form = answering.started[-1]
    assert form["hermes_options"] == {"dispatch": "codex", "handoff_run": run2}
    stored = Chats.get_chat_by_id(other.id).chat["history"]["messages"][form["id"]]
    assert stored["video_handoff"] == {"from": "reclaude", "run": run2, "resume": True}
    asyncio.run(answering.drain(other.id))


def test_a_pause_given_up_on_comes_back_when_the_run_reports():
    user = "vt-pause-back"
    reset = (int(time.time()) // 60 - 31) * 60
    run = "20261217-204512-abcd0003"
    chat, _ = _paused(user, run, reset=reset)
    assert video_tasks.get_task(user, chat.id)["state"] == "failed"
    record_runner_progress(chat_id=chat.id, run_id=f"{run}-a1", agent="reclaude", step=2,
                           started_at=time.time(), last_activity="接着剪辑")
    going = video_tasks.get_task(user, chat.id)
    assert (going["state"], going["now"], going["takeover"]) == ("background", "接着剪辑", None)
    assert going["runner"]["runId"] == f"{run}-a1"
    run2 = "20261217-204512-abcd0004"
    other, _ = _paused(user, run2, reset=reset)
    assert video_tasks.get_task(user, other.id)["state"] == "failed"
    _runner_report(other.id, f"{run2}-a1", f"✅ reclaude 运行 {run2}-a1 · 已完成\n\n{PC_DONE}",
                   parent="p-r", at=int(time.time()), key="d", status="success")
    assert video_tasks.get_task(user, other.id)["state"] == "done"


def test_a_pause_without_its_reset_time_is_taken_to_reset_six_hours_after_its_report():
    user = "vt-pause-unknown"
    body = "⏳ reclaude 运行 {run} · 额度用完，暂停中，额度重置后自动接着跑（不用管）"
    now = int(time.time())
    for run, ago, state in (("20261217-010000-abcd0005", 5 * 3600, "background"),
                            ("20261217-010000-abcd0006", 6 * 3600 + 32 * 60, "failed")):
        chat, at = _made_by(user, run, at=now - ago - 60)
        _runner_report(chat.id, run, body.format(run=run), parent="r1", at=at + 60, key="p", status="error")
        task = video_tasks.get_task(user, chat.id)
        assert task["state"] == state, run
        if state == "background":
            assert task["now"] == "reclaude 额度用完，额度重置后自动接着做"
        else:
            assert task["takeover"]["resume"] is True


def test_a_handoff_answer_that_did_not_get_through_is_not_taken_for_the_new_runners_run():
    current = {"reply": {}, "launched": False}
    rid = "20261217-190000-abcd0007"
    assert video_tasks._handoff_source(current, {"hermesOptions": {"dispatch": "codex", "handoff_run": rid}}) == ("", "")
    assert video_tasks._handoff_source(current, {"hermesOptions": {"dispatch": "codex", "continue_run": rid}}) == (
        rid, "codex")


@pytest.mark.parametrize("status, body, state, now, resume", [
    ("quota_blocked", f"⛔ reclaude 运行 RID · 没有启动\n\n---\n\n**runner 提示**\n\nreclaude 额度不够，这次没有启动。\n\n下次再试。",
     "failed", "reclaude 额度不够，这次没有启动。", False),
    ("error", "❌ reclaude 运行 RID · 没有正常完成（error）\nclaude · Claude 会话 0fe743fa · $1.00\n\n渲染时 ffmpeg 报错：找不到字体。\n\n别的",
     "failed", "渲染时 ffmpeg 报错：找不到字体。", True),
    ("error", "❌ reclaude 运行 RID · 没有正常完成（error）\n\n---\n\n**runner 提示**\n\n"
     "拼车换了上游账号。新会话接着做（原会话已续不上，不要再 answer）", "failed", "拼车换了上游账号。新会话接着做（原会话已续不上，不要再 answer）", False),
    ("no_result", "❌ reclaude 运行 RID · 没有正常完成（no_result）", "failed", "没有正常完成（no_result）", True),
    ("timeout", "⏱ reclaude 运行 RID · 超时\n\n跑了 4 小时没跑完。", "failed", "跑了 4 小时没跑完。", True),
    ("stopped", "⏹️ reclaude 运行 RID · 已停止（Telegram）", "stopped", "已停止", True),
])
def test_a_run_that_ended_short_of_the_video_says_why_and_offers_a_takeover(status, body, state, now, resume):
    user = "vt-ended"
    run = f"20261217-1{len(body) % 100000:05d}-{abs(hash(body)) % 16**8:08x}"
    chat, at = _made_by(user, run)
    _runner_report(chat.id, run, body.replace("RID", run), parent="r1", at=at + 60, key="e", status=status)
    task = video_tasks.get_task(user, chat.id)
    assert (task["state"], task["now"], task["endedIn"], task["endedAt"]) == (state, now, "runner", at + 60)
    assert task["error"] == ("" if state == "stopped" else now)
    assert task["takeover"] == {"reason": state, "resume": resume, "targets": TARGETS}
    options = video_tasks.continue_options_for_chat(Chats.get_chat_by_id(chat.id))
    assert options == ({"dispatch": "reclaude", "continue_run": run} if resume else None)


def test_a_failed_report_with_its_video_is_done_and_max_turns_going_on_is_at_work():
    user = "vt-ended-done"
    run = "20261217-110000-aaaa0001"
    chat, at = _made_by(user, run)
    _runner_report(chat.id, run, f"❌ reclaude 运行 {run} · 没有正常完成（error）\n\n{PC_DONE}", parent="r1",
                   at=at + 60, key="e", status="error")
    assert video_tasks.get_task(user, chat.id)["state"] == "done"
    run2 = "20261217-110000-aaaa0002"
    other, at2 = _made_by(user, run2)
    _runner_report(other.id, run2, f"⏸ reclaude 运行 {run2} · 达到轮数上限", parent="r1", at=at2 + 60, key="m",
                   status="max_turns")
    assert video_tasks.get_task(user, other.id)["state"] == "failed"
    record_runner_progress(chat_id=other.id, run_id=f"{run2}-a1", agent="reclaude", last_activity="接着做")
    going = video_tasks.get_task(user, other.id)
    assert going["state"] == "background" and going["runner"]["runId"] == f"{run2}-a1" and going["takeover"] is None


def test_a_launch_through_the_model_is_found_by_its_chat_or_ends_unconfirmed():
    user = "vt-model-path"
    now = int(time.time())
    chat = _task_chat(user, {"done": True, "completedAt": now - 30, "hermes_run": {"dispatch": "codex"}},
                      meta={"maker": "codex"})
    assert video_tasks.get_task(user, chat.id)["state"] == "background"
    record_runner_progress(chat_id=chat.id, run_id="20261218-090000-bbbb0001", agent="codex", step=4,
                           last_activity="写剧本")
    task = video_tasks.get_task(user, chat.id)
    assert task["runner"]["runId"] == "20261218-090000-bbbb0001" and task["now"] == "写剧本"
    assert task["stopRef"] == "runner:20261218-090000-bbbb0001"
    old = _task_chat(user, {"done": True, "completedAt": now - 700, "timestamp": now - 700,
                            "hermes_run": {"dispatch": "codex"}}, meta={"maker": "codex"})
    lost = video_tasks.get_task(user, old.id)
    assert (lost["state"], lost["now"], lost["endedIn"]) == ("failed", "没确认到 codex 已经启动", "runner")
    assert lost["takeover"] == {"reason": "failed", "resume": False, "targets": TARGETS[:2]}
    # its report came after all
    _runner_report(old.id, "20261218-090000-bbbb0002", f"✅ codex 运行 x · 已完成\n\n{PC_DONE}", parent="r1",
                   at=now - 10, key="late", status="success", agent="codex")
    assert video_tasks.get_task(user, old.id)["state"] == "done"


def test_a_launch_queued_for_its_quota_is_parked():
    user = "vt-queued"
    run = "20261218-010000-cccc0001"
    chat, _at = _made_by(user, run, "officlaude")
    record_runner_progress(chat_id=chat.id, run_id=run, agent="officlaude",
                           last_activity="额度不足，排队中，04:31 额度重置后自动开始")
    task = video_tasks.get_task(user, chat.id)
    assert (task["state"], task["pause"]) == ("background", {"resumeAt": "04:31"})
    assert task["now"] == "官方 Claude 额度不足，排队中，约 04:31 自动开始"
    assert task["takeover"] == {"reason": "quota", "resume": False, "targets": TARGETS[1:]}
    assert task["stopRef"] == f"runner:{run}"


def test_a_progress_check_typed_in_the_chat_is_not_the_tasks_round():
    user = "vt-progress-typed"
    chat = _task_chat(user, {"done": True, "model": "hermes.hermes-agent",
                             "content": "歌词有一句听不清。\n\nQUESTION: 第二句是什么？"})
    _answer_round(chat.id, "r2", parent="r1", at=int(time.time()), content="reclaude 没有在跑的任务。",
                  run={"dispatch": "reclaude", "fast_dispatch": True, "progress_check": True})
    task = video_tasks.get_task(user, chat.id)
    assert (task["messageId"], task["state"], task["waiting"]) == ("r1", "replied", "question")


def test_stopping_a_parked_run_names_its_runner_and_chat_and_it_can_go_on(monkeypatch, answering):
    from open_webui.utils import hermes_sessions

    user = answering.owner("vt-pause-stop")
    chat, _at = _paused(user, "20261217-204512-dddd0001")
    calls = []

    async def stop_runner(request, user_, run_id, **verified):
        calls.append((run_id, verified))
        return {"stopped": True}

    monkeypatch.setattr(hermes_sessions, "stop_background_runner", stop_runner)
    stopped = asyncio.run(video_tasks.stop(None, _User(user), chat.id,
                                           expected_ref="runner:20261217-204512-dddd0001"))
    assert calls == [("20261217-204512-dddd0001", {"agent": "reclaude", "chat_id": chat.id})]
    assert (stopped["state"], stopped["endedIn"]) == ("stopped", "runner")
    assert stopped["takeover"] == {"reason": "stopped", "resume": True, "targets": TARGETS}
    client = _client(user)
    url = f"/api/v1/video-studio/tasks/{chat.id}/reply"
    res = client.post(url, json={"action": "resume", "text": "片尾加字幕", "expected_ref": "r1", "client_key": "c1"})
    assert res.status_code == 200, res.text
    [form] = answering.started
    assert form["hermes_options"] == {"dispatch": "reclaude", "continue_run": "20261217-204512-dddd0001"}
    assert form["messages"][-1]["content"] == ("继续把视频做完：先核对已经做好的部分，从中断的地方接着做，不要重做。"
                                               "\n补充要求：片尾加字幕")
    meta = Chats.get_chat_by_id(chat.id).meta[video_tasks.TASK_META_KEY]
    assert meta["messageId"] == form["id"] and "stoppedAt" not in meta and "phase" not in meta
    assert client.post(url, json={"action": "resume", "expected_ref": "r1", "client_key": "c1"}).json()["messageId"] == form["id"]
    assert len(answering.started) == 1
    asyncio.run(answering.drain(chat.id))
    # an auto-resumed run is stopped by its own id, with its progress entry
    other, _ = _paused(user, "20261217-204512-dddd0002")
    record_runner_progress(chat_id=other.id, run_id="20261217-204512-dddd0002-a1", agent="reclaude")
    asyncio.run(video_tasks.stop(None, _User(user), other.id, expected_ref="runner:20261217-204512-dddd0002-a1"))
    assert calls[-1] == ("20261217-204512-dddd0002-a1", {})


def test_a_parked_task_can_only_be_handed_over_until_it_goes_on_by_itself(answering):
    user = answering.owner("vt-pause-hand")
    run = "20261217-204512-eeee0001"
    chat, _at = _paused(user, run)
    client = _client(user)
    url = f"/api/v1/video-studio/tasks/{chat.id}/reply"
    res = client.post(url, json={"action": "resume", "expected_ref": "r1"})
    assert res.status_code == 409 and "换人" in res.json()["detail"]
    assert client.post(url, json={"action": "handoff", "target": "reclaude", "expected_ref": "r1"}).status_code == 422
    assert client.post(url, json={"action": "handoff", "expected_ref": "r1"}).status_code == 422
    record_runner_progress(chat_id=chat.id, run_id=f"{run}-a1", agent="reclaude")
    late = client.post(url, json={"action": "handoff", "target": "codex", "expected_ref": "r1"})
    assert late.status_code == 409 and late.json()["detail"] == "额度已重置，已经自动接着做了；要换人先点停止"
    assert answering.started == []
    # a parked one: codex takes the parked run over
    other, _ = _paused(user, "20261217-204512-eeee0002")
    url = f"/api/v1/video-studio/tasks/{other.id}/reply"
    res = client.post(url, json={"action": "handoff", "target": "codex", "expected_ref": "r1", "client_key": "h1"})
    assert res.status_code == 200, res.text
    [form] = answering.started
    assert form["hermes_options"] == {"dispatch": "codex", "handoff_run": "20261217-204512-eeee0002"}
    assert form["messages"][-1]["content"] == (
        "接手这个视频任务，接着做完并按原需求交付。先看上一个执行器已有的剧本、素材、工程和小样，能用的直接沿用，不要从头重做。")
    assert res.json()["tookOverFrom"] == "reclaude" and res.json()["state"] == "running"
    stored = Chats.get_chat_by_id(other.id).chat["history"]["messages"][form["id"]]
    assert stored["video_handoff"] == {"from": "reclaude", "run": "20261217-204512-eeee0002", "resume": True}
    again = client.post(url, json={"action": "handoff", "target": "codex", "expected_ref": "r1", "client_key": "h1"})
    assert again.status_code == 200 and len(answering.started) == 1
    asyncio.run(answering.drain(other.id))
    # the handoff did not go (Hermes says why): failed, and it can still go on or go to someone else
    Chats.upsert_message_to_chat_by_id_and_message_id(other.id, form["id"], {
        "done": True, "content": "codex 现在不能接手：启动时出错（退出码 1）。",
        "hermes_run": {"dispatch": "codex", "fast_dispatch": True, "progress_check": True}}, set_current=False)
    failed = video_tasks.get_task(user, other.id)
    assert (failed["state"], failed["endedIn"], failed["messageId"]) == ("failed", "runner", form["id"])
    assert failed["now"] == "codex 现在不能接手：启动时出错（退出码 1）。"
    assert failed["takeover"] == {"reason": "failed", "resume": True, "targets": TARGETS[:2]}
    assert failed["tookOverFrom"] == "reclaude"
    # someone else: the run before it is what is taken over
    res = client.post(url, json={"action": "handoff", "target": "offiagy", "text": "节奏快一点",
                                 "expected_ref": form["id"], "client_key": "h2"})
    assert res.status_code == 200, res.text
    second = answering.started[-1]
    assert second["hermes_options"] == {"dispatch": "offiagy", "handoff_run": "20261217-204512-eeee0002"}
    assert second["messages"][-1]["content"].endswith("\n补充要求：节奏快一点")


def test_a_handoff_that_did_not_go_back_to_the_runner_continues_its_run(answering):
    user = answering.owner("vt-hand-back")
    run = "20261217-130000-ffff0001"
    chat, at = _runner_task(user, run, at=int(time.time()) - 3600)
    _report(chat.id, run, f"❌ 官方 Claude 运行 {run} · 没有正常完成（error）\n\n中途断了。", parent="r1",
            at=at + 60, key="e", status="error")
    meta = Chats.get_chat_by_id(chat.id).meta[video_tasks.TASK_META_KEY]
    Chats.set_chat_meta_value_by_id(chat.id, video_tasks.TASK_META_KEY, {**meta, "phase": "batch"})
    task = video_tasks.get_task(user, chat.id)
    assert task["takeover"] == {"reason": "failed", "resume": True, "targets": TARGETS[1:]}
    client = _client(user)
    url = f"/api/v1/video-studio/tasks/{chat.id}/reply"
    assert client.post(url, json={"action": "handoff", "target": "officlaude", "expected_ref": "r1"}).status_code == 409
    res = client.post(url, json={"action": "handoff", "target": "codex", "expected_ref": "r1"})
    assert res.status_code == 200, res.text
    [form] = answering.started
    assert form["hermes_options"] == {"dispatch": "codex", "handoff_run": run}
    assert "\n小样已确认，直接批量做，不用再出小样。" in form["messages"][-1]["content"]
    asyncio.run(answering.drain(chat.id))
    Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, form["id"], {
        "done": True, "content": "这个对话里没有能接手的别的执行器的任务。",
        "hermes_run": {"dispatch": "codex", "fast_dispatch": True, "progress_check": True}}, set_current=False)
    res = client.post(url, json={"action": "handoff", "target": "officlaude", "expected_ref": form["id"]})
    assert res.status_code == 200, res.text
    assert answering.started[-1]["hermes_options"] == {"dispatch": "officlaude", "continue_run": run}


def test_a_second_handoff_takes_over_the_runner_that_took_over(answering):
    user = answering.owner("vt-hand-twice")
    run, took = "20261217-140000-abab0001", "20261217-150000-abab0002"
    chat, at = _made_by(user, run)
    _runner_report(chat.id, run, f"❌ reclaude 运行 {run} · 没有正常完成（error）", parent="r1", at=at + 60,
                   key="e", status="error")
    client = _client(user)
    url = f"/api/v1/video-studio/tasks/{chat.id}/reply"
    assert client.post(url, json={"action": "handoff", "target": "codex", "expected_ref": "r1"}).status_code == 200
    form = answering.started[-1]
    asyncio.run(answering.drain(chat.id))
    Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, form["id"], {
        "done": True, "content": "已换 codex 接手", "timestamp": at + 120,
        "hermes_run": {"dispatch": "codex", "fast_dispatch": True, "runner_run_id": took, "took_over": run}},
        set_current=False)
    working = video_tasks.get_task(user, chat.id)
    assert (working["state"], working["maker"], working["tookOverFrom"], working["takeover"]) == (
        "background", "codex", "reclaude", None)
    assert client.post(url, json={"action": "handoff", "target": "offiagy",
                                  "expected_ref": form["id"]}).status_code == 409  # stop first
    _runner_report(chat.id, took, f"❌ codex 运行 {took} · 没有正常完成（error）\n\n素材下载失败。", parent=form["id"],
                   at=int(time.time()) + 1, key="c", status="error", agent="codex")
    failed = video_tasks.get_task(user, chat.id)
    assert (failed["state"], failed["now"]) == ("failed", "素材下载失败。")
    assert failed["takeover"]["targets"] == TARGETS[:2] and failed["tookOverFrom"] == "reclaude"
    assert client.post(url, json={"action": "handoff", "target": "offiagy", "expected_ref": form["id"]}).status_code == 200
    assert answering.started[-1]["hermes_options"] == {"dispatch": "offiagy", "handoff_run": took}


def test_a_typed_handoff_in_the_chat_is_followed():
    user = "vt-hand-typed"
    run, took = "20261217-160000-cdcd0001", "20261217-170000-cdcd0002"
    chat, at = _paused(user, run)
    _answer_round(chat.id, "r2", parent="p-r", at=at + 120,
                  run={"dispatch": "codex", "fast_dispatch": True, "runner_run_id": took, "took_over": run})
    task = video_tasks.get_task(user, chat.id)
    assert (task["messageId"], task["state"], task["tookOverFrom"]) == ("r2", "background", "reclaude")
    assert task["runner"]["runId"] == took and task["pause"] is None


def test_a_hermes_task_that_failed_goes_to_a_runner_with_the_brief_and_its_files(answering):
    user = answering.owner("vt-hand-hermes")
    _file(user, "vt-hh-img", "角色.png")
    _file(user, "vt-hh-doc", "歌词.txt")
    chat = _task_chat(user, {"done": True, "model": "hermes.hermes-agent", "error": {"content": "Hermes 连接失败"}},
                      asked=f"/reclaude {BRIEF}")
    files = [{"type": "image", "id": "vt-hh-img", "url": "/api/v1/files/vt-hh-img/content", "name": "角色.png",
              "status": "uploaded"},
             {"type": "file", "id": "vt-hh-doc", "url": "/api/v1/files/vt-hh-doc", "name": "歌词.txt",
              "status": "uploaded"},
             {"type": "file", "id": "vt-hh-gone", "url": "/api/v1/files/vt-hh-gone", "name": "删了.txt"}]
    Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, "u1", {"files": files}, set_current=False)
    task = video_tasks.get_task(user, chat.id)
    assert (task["state"], task["endedIn"]) == ("failed", "make")
    assert task["takeover"] == {"reason": "failed", "resume": True, "targets": TARGETS}
    client = _client(user)
    url = f"/api/v1/video-studio/tasks/{chat.id}/reply"
    res = client.post(url, json={"action": "handoff", "target": "codex", "expected_ref": "r1"})
    assert res.status_code == 200, res.text
    [form] = answering.started
    assert form["hermes_options"] == {"dispatch": "codex"}
    assert [f["id"] for f in form["files"]] == ["vt-hh-img", "vt-hh-doc"]
    text, image = form["messages"][-1]["content"]
    assert text["text"].startswith("接手这个视频任务") and text["text"].endswith(f"\n\n原始需求：\n{BRIEF}")
    assert "/reclaude" not in text["text"]
    assert image == {"type": "image_url", "image_url": {"url": "/api/v1/files/vt-hh-img/content"}}
    stored = Chats.get_chat_by_id(chat.id).chat["history"]["messages"]
    assert [f["id"] for f in stored[stored[form["id"]]["parentId"]]["files"]] == ["vt-hh-img", "vt-hh-doc"]
    assert stored[form["id"]]["video_handoff"] == {"from": "hermes", "run": "", "resume": True}
    assert res.json()["tookOverFrom"] == "Hermes"
    asyncio.run(answering.drain(chat.id))
    # Hermes' own failure goes on as the chat's next turn
    other = _task_chat(user, {"done": True, "model": "hermes.hermes-agent", "error": {"content": "超时"}})
    res = client.post(f"/api/v1/video-studio/tasks/{other.id}/reply", json={"action": "resume", "expected_ref": "r1"})
    assert res.status_code == 200, res.text
    assert "hermes_options" not in answering.started[-1]
    asyncio.run(answering.drain(other.id))


def test_handoff_words_from_telegram():
    say = video_tasks.handoff_request
    assert say("换 codex 接手") == ("codex", "")
    assert say("codex接手") == ("codex", "")
    assert say("  Codex 接手，片头短一点") == ("codex", "片头短一点")
    assert say("换官方 Claude 来接手，补充：结尾加字幕") == ("officlaude", "结尾加字幕")
    assert say("换成 OFFIAGY 接手") == ("offiagy", "")
    for text in ("我觉得 codex 接手比较好", "codex 接手了吗？", "换 reclaude 接手", "接手", "/codex 接手"):
        assert say(text) is None, text


def test_a_telegram_handoff_hands_the_task_over_and_other_replies_go_back_to_the_run(answering, monkeypatch):
    from open_webui.routers import remote
    from open_webui.utils import presence

    user = answering.owner("vt-hand-tg")
    run = "20261217-180000-efef0001"
    chat, at = _made_by(user, run)
    _runner_report(chat.id, run, f"❌ reclaude 运行 {run} · 没有正常完成（error）", parent="r1", at=at + 60,
                   key="e", status="error")
    quiet = []
    monkeypatch.setattr(presence, "answered_elsewhere", quiet.append)
    monkeypatch.setattr(remote, "_keys", {})

    def send(text, key):
        form = remote.ChatReplyForm(text=text, key=key)
        return asyncio.run(remote.chat_reply(None, chat.id, form, caller=(_User(user), None)))

    # an ordinary reply to the failed run goes back to its session
    out = send("我觉得 codex 接手比较好，你先接着做", "telegram:1:1")
    assert out["kind"] == "chat"
    assert answering.started[-1]["hermes_options"] == {"dispatch": "reclaude", "continue_run": run}
    asyncio.run(answering.drain(chat.id))
    Chats.upsert_message_to_chat_by_id_and_message_id(chat.id, out["message_id"], {"done": True}, set_current=False)
    other, at2 = _made_by(user, "20261217-180000-efef0002")
    _runner_report(other.id, "20261217-180000-efef0002", "❌ reclaude 运行 x · 没有正常完成（error）",
                   parent="r1", at=at2 + 60, key="e", status="error")

    def send_other(text, key):
        form = remote.ChatReplyForm(text=text, key=key)
        return asyncio.run(remote.chat_reply(None, other.id, form, caller=(_User(user), None)))

    out = send_other("换 codex 接手，片头短一点", "telegram:1:2")
    form = answering.started[-1]
    assert out == {"kind": "chat", "chat_id": other.id, "title": "番茄工作法", "message_id": form["id"]}
    assert form["hermes_options"] == {"dispatch": "codex", "handoff_run": "20261217-180000-efef0002"}
    assert form["messages"][-1]["content"].endswith("\n补充要求：片头短一点")
    assert quiet[-1] == form["id"]
    assert send_other("换 codex 接手，片头短一点", "telegram:1:2")["deduplicated"] is True
    assert answering.started[-1] is form
    asyncio.run(answering.drain(other.id))


def test_chat_runner_progress_finds_the_run_or_its_continuation_in_its_own_chat():
    from open_webui.utils.hermes_runner_progress import chat_runner_progress

    chat = _task_chat("vt-chat-progress", {"done": True})
    other = _task_chat("vt-chat-progress", {"done": True})
    base = "20261218-020000-acac0001"
    record_runner_progress(chat_id=chat.id, run_id=f"{base}-a2", agent="reclaude", now=time.time() - 5)
    record_runner_progress(chat_id=other.id, run_id=f"{base}-a3", agent="reclaude")
    record_runner_progress(chat_id=chat.id, run_id=f"{base}0", agent="reclaude")  # not a continuation
    assert chat_runner_progress(chat.id, base)["run_id"] == f"{base}-a2"
    assert chat_runner_progress(chat.id, base, user_id="someone-else") is None
    assert chat_runner_progress(chat.id, base, exclude={f"{base}-a2"}) is None
    assert chat_runner_progress(chat.id, since=time.time() - 1)["run_id"] == f"{base}0"
    assert chat_runner_progress(chat.id, since=time.time() + 60) is None
