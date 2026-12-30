"""/api/v1/remote: 精答 / 讨论 / 自动分流 started from Telegram or QQ through Hermes, and read back."""

import pathlib
import sys
import time
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import answers, auto, discussions, remote  # noqa: E402
from open_webui.routers import teams as teams_router  # noqa: E402
from open_webui.utils import agent_teams as teams_utils  # noqa: E402
from open_webui.utils import mode_dispatch  # noqa: E402
from open_webui.utils import mode_illustrate  # noqa: E402

H = {"X-Hermes-Key": "k", "X-Halo-Owner": "u1"}


@pytest.fixture
def client(monkeypatch):
    async def target(request, user):
        return teams_utils.HermesTarget("http://hermes", {"Authorization": "Bearer k"}, str(user.id))

    monkeypatch.setattr(teams_router, "hermes_target", target)
    monkeypatch.setattr(teams_router.Users, "get_user_by_id", lambda uid: SimpleNamespace(id=uid) if uid == "u1" else None)
    teams_router._hermes_auth_cache.clear()
    remote._keys.clear()
    app = FastAPI()
    app.include_router(remote.router, prefix="/api/v1/remote")
    return TestClient(app)


def test_only_the_users_own_hermes_key_is_accepted(client):
    body = {"question": "q", "key": "k1"}
    assert client.post("/api/v1/remote/answer", json=body).status_code == 401
    assert client.post("/api/v1/remote/answer", json=body, headers={**H, "X-Hermes-Key": "wrong"}).status_code == 401
    assert client.post("/api/v1/remote/answer", json=body, headers={**H, "X-Halo-Owner": "u2"}).status_code == 401
    assert client.get("/api/v1/remote/answer/c1").status_code == 401
    assert client.post("/api/v1/remote/team", json=body, headers=H).status_code == 422


def test_start_each_kind_once_per_key(client, monkeypatch):
    started, remotes = [], []

    async def open_answer(request, user, *, question, context, origin, files=None):
        started.append(("answer", question, context, origin))
        return "chat-a"

    async def open_discussion(request, user, *, question, context, origin, files=None):
        started.append(("discuss", question, context, origin))
        return "chat-d"

    async def start_auto(request, user, form, origin=None, remote=None):
        started.append(("auto", form.question, form.client_key, origin))
        remotes.append(remote)
        return {"id": "route-1"}

    monkeypatch.setattr(answers, "open_for_chat", open_answer)
    monkeypatch.setattr(discussions, "open_for_chat", open_discussion)
    monkeypatch.setattr(auto, "start", start_auto)
    first = client.post("/api/v1/remote/answer", json={"question": " 天为什么是蓝的 ", "key": "tg:1:7"}, headers=H)
    assert first.json() == {"kind": "answer", "id": "chat-a"}
    again = client.post("/api/v1/remote/answer", json={"question": "天为什么是蓝的", "key": "tg:1:7"}, headers=H)
    assert again.json() == {"kind": "answer", "id": "chat-a", "deduplicated": True}
    assert client.post("/api/v1/remote/discuss", json={"question": "要不要换工作", "key": "qq:2:8"},
                       headers=H).json()["id"] == "chat-d"
    assert client.post("/api/v1/remote/auto", json={"question": "比较方案", "key": "qq:2:9"},
                       headers=H).json()["id"] == "route-1"
    # standalone runs: no chat of origin to report back into (the result goes to the Telegram / QQ chat)
    assert started == [("answer", "天为什么是蓝的", None, None), ("discuss", "要不要换工作", None, None),
                       ("auto", "比较方案", "remote:qq:2:9", None)]
    assert client.post("/api/v1/remote/answer", json={"question": "   ", "key": "x"}, headers=H).status_code == 400
    # a QQ key (openid + message id) is longer than a 分流's client_key may be
    qq = "qqbot:" + "A" * 32 + ":ROBOT1.0_" + "b" * 100
    assert client.post("/api/v1/remote/auto", json={"question": "长 key", "key": qq}, headers=H).status_code == 200
    key = started[-1][2]
    assert key.startswith("remote:sha256:") and len(key) <= 128
    assert auto.CreateForm(question="q", client_key=key).client_key == key
    # the Telegram / QQ chat goes to the 分流 (a team it starts sends its plan there), cleaned
    origin = {"platform": "telegram", "chat_id": "52", "user_id": "52", "secret": "x", "thread_id": ""}
    assert client.post("/api/v1/remote/auto", json={"question": "做个工具", "key": "tg:52:3", "origin": origin},
                       headers=H).status_code == 200
    assert remotes[-1] == {"platform": "telegram", "chat_id": "52", "user_id": "52"}
    assert remotes[:2] == [None, None]


def _run(status="done", ended=None, **extra):
    return {"id": "m1", "question": "天为什么是蓝的", "status": status,
            "endedAt": (ended if ended is not None else time.time() - 60) * 1000,
            "answer": {"content": "因为瑞利散射。"}, "assistant": {"emoji": "🔭", "name": "物理老师"}, **extra}


def test_state_waits_for_the_picture_then_gives_the_result(client, monkeypatch):
    chat = SimpleNamespace(title="天空为什么是蓝色")
    run = _run(illustration={"status": "ready", "url": "/api/v1/files/abcdef12-3456/content"},
               research={"sources": [{"n": 1, "title": "维基", "url": "https://w.example"}]})
    monkeypatch.setattr(remote, "_chat_run", lambda kind, chat_id, user: (chat, run))
    monkeypatch.setitem(mode_illustrate.DRAWING, "c1", {})
    assert client.get("/api/v1/remote/answer/c1", headers=H).json()["status"] == "running"
    mode_illustrate.DRAWING.pop("c1")
    got = client.get("/api/v1/remote/answer/c1", headers=H).json()
    assert got["status"] == "done" and got["title"] == "天空为什么是蓝色" and got["by"] == "🔭物理老师"
    assert got["url"] == "/answer/c1" and got["picture"] is True
    assert "瑞利散射" in got["text"] and "资料来源" in got["text"] and "/api/v1/files/" not in got["text"]


def test_state_of_running_failed_and_gone_runs(client, monkeypatch):
    chat = SimpleNamespace(title="New Chat")
    runs = {"c1": _run("answering"), "c2": _run("error", error="模型超时"), "c3": _run("done", ended=time.time()),
            "c4": _run("stopped")}
    monkeypatch.setattr(remote, "_chat_run", lambda kind, chat_id, user: (chat, runs[chat_id]) if chat_id in runs
                        else (None, None))
    assert client.get("/api/v1/remote/answer/c1", headers=H).json()["status"] == "running"
    failed = client.get("/api/v1/remote/answer/c2", headers=H).json()
    assert failed["status"] == "failed" and failed["error"] == "模型超时" and failed["title"] == "天为什么是蓝的"
    # just finished: its picture's slot is taken right after, so not done yet
    assert client.get("/api/v1/remote/answer/c3", headers=H).json()["status"] == "running"
    assert client.get("/api/v1/remote/discuss/c4", headers=H).json()["status"] == "stopped"
    assert client.get("/api/v1/remote/discuss/nope", headers=H).json()["status"] == "gone"


def _asking(status="running"):
    return {"id": "a1", "executionId": "e1", "status": status, "round": 1, "turns": [], "clarify": {
        "status": "done", "questions": [{"id": "q1", "text": "预算多少？", "options": ["1000 以内", "3000"], "usual": 1,
                                         "answer": None}]}}


class _Live:
    def __init__(self, ask):
        self.ask, self.sent = ask, 0

    def save(self):
        pass

    async def send_state(self):
        self.sent += 1


def test_what_a_discussion_asks_first_is_read_and_answered_from_the_chat(client, monkeypatch):
    live = _Live(_asking())
    monkeypatch.setattr(remote, "_chat_run", lambda *a: (SimpleNamespace(title="买哪台"), live.ask))
    monkeypatch.setattr(discussions, "_own", lambda chat_id, user: SimpleNamespace(id=chat_id))
    monkeypatch.setitem(discussions.LIVE, "c1", live)
    asked = client.get("/api/v1/remote/discuss/c1", headers=H).json()["clarify"]
    assert (asked["ask_id"], asked["execution_id"]) == ("a1", "e1")
    assert asked["questions"] == [{"id": "q1", "text": "预算多少？", "options": ["1000 以内", "3000"], "usual": 1, "answer": None}]
    url, target = "/api/v1/remote/discuss/c1/clarify", {"ask_id": "a1", "execution_id": "e1"}
    got = client.post(url, json={**target, "picks": {"q1": 0}, "text": "最好静音"}, headers=H)
    assert got.status_code == 200 and got.json()["clarify"]["questions"][0]["answer"] == 0
    assert live.ask["interjections"][0]["text"] == "最好静音"
    assert client.post(url, json={**target, "picks": {"q1": 5}}, headers=H).status_code == 400
    assert client.post(url, json=target, headers=H).status_code == 400
    assert client.post(url, json={**target, "execution_id": "old", "picks": {"q1": 1}}, headers=H).status_code == 409
    assert client.post(url, json={**target, "picks": {"q1": 1}}).status_code == 401
    # the moderator is writing: nothing is asked any more
    live.ask["status"] = "concluding"
    assert "clarify" not in client.get("/api/v1/remote/discuss/c1", headers=H).json()
    assert client.post(url, json={**target, "picks": {"q1": 1}}, headers=H).status_code == 409


def test_state_of_an_auto_route(client, monkeypatch):
    rows = {"r1": {"status": "dispatched", "mode": "discuss", "target_id": "d7", "reason": "多角度", "href": "/discuss/d7",
                   "title": "比较方案", "read_only": False, "degraded": None},
            "r2": {"status": "routing", "title": "t"},
            "r3": {"status": "error", "error": "需要真实文件检查", "title": "t"}}

    def own(route_id, user):
        if route_id not in rows:
            raise auto.HTTPException(404, "这条分流记录不存在")
        return route_id

    monkeypatch.setattr(auto, "_own", own)
    monkeypatch.setattr(auto, "public", lambda row, user: rows[row])
    got = client.get("/api/v1/remote/auto/r1", headers=H).json()
    assert got["status"] == "dispatched" and got["mode"] == "discuss" and got["target_id"] == "d7"
    assert got["url"] == "/discuss/d7" and got["reason"] == "多角度"
    assert client.get("/api/v1/remote/auto/r2", headers=H).json()["status"] == "running"
    assert client.get("/api/v1/remote/auto/r3", headers=H).json()["error"] == "需要真实文件检查"
    assert client.get("/api/v1/remote/auto/none", headers=H).json()["status"] == "gone"


def test_picture_only_of_the_users_own_ready_picture(client, monkeypatch, tmp_path):
    from open_webui.models.files import Files
    from open_webui.storage.provider import Storage

    image = tmp_path / "pic.png"
    image.write_bytes(b"\x89PNG data")
    run = _run(illustration={"status": "ready", "url": "/api/v1/files/abcdef12-3456/content"})
    monkeypatch.setattr(remote, "_chat_run", lambda kind, chat_id, user: (SimpleNamespace(title="t"), run))
    files = {"abcdef12-3456": SimpleNamespace(user_id="u1", path="p", meta={"content_type": "image/png"})}
    monkeypatch.setattr(Files, "get_file_by_id", lambda file_id: files.get(file_id))
    monkeypatch.setattr(Storage, "get_file", lambda path: str(image))
    got = client.get("/api/v1/remote/answer/c1/picture", headers=H)
    assert got.status_code == 200 and got.content == b"\x89PNG data" and got.headers["content-type"] == "image/png"
    files["abcdef12-3456"].user_id = "u2"
    assert client.get("/api/v1/remote/answer/c1/picture", headers=H).status_code == 404
    run["illustration"] = {"status": "generating"}
    assert client.get("/api/v1/remote/discuss/c1/picture", headers=H).status_code == 404


def test_result_content_with_and_without_the_picture():
    run = _run(illustration={"status": "ready", "url": "/api/v1/files/abcdef12-3456/content"},
               card={"status": "ready", "html": "<div>card</div>"})
    with_picture = mode_dispatch.result_content("answer", run)
    assert "/api/v1/files/abcdef12-3456/content" in with_picture and "card" not in with_picture
    assert "/api/v1/files/" not in mode_dispatch.result_content("answer", run, picture=False)


def test_search_is_hermes_web_search_the_chat_way(client, monkeypatch):
    """/search runs the chat's own keyword step, engine and page text, and numbers each page once."""
    from open_webui.routers import retrieval
    from open_webui.utils import agent_web_search, middleware

    seen = {}

    async def keywords(request, model_id, messages, user):
        seen["keywords"] = (model_id, messages)
        return ["k1", "k2", "k3"]

    async def web(request, form, user=None):
        if form.query == "k3":
            raise RuntimeError("smart-search CLI search failed (research: timeout)")
        url = f"https://{form.query}.example"
        return {"docs": [
            {"content": f"page {form.query} " * 40, "metadata": {"source": url, "title": form.query}},
            {"content": "shared page " * 40, "metadata": {"source": "https://same.example"}},
        ], "filenames": [url, "https://same.example"]}

    async def extract(request, files, queries, user):
        return [{"source": f, "document": [d["content"] for d in f["docs"]],
                 "metadata": [d["metadata"] for d in f["docs"]]} for f in files]

    app_config = SimpleNamespace(ENABLE_WEB_SEARCH=True, TASK_MODEL_EXTERNAL="task-model",
                                 TASK_MODEL="", WEB_SEARCH_ENGINE="smart_search")
    client.app.state.config = app_config
    monkeypatch.setattr(middleware, "generate_web_search_queries", keywords)
    monkeypatch.setattr(retrieval, "process_web_search", web)
    monkeypatch.setattr(agent_web_search, "_extract_sources", extract)

    assert client.post("/api/v1/remote/search", json={"question": "q"}).status_code == 401
    body = client.post("/api/v1/remote/search", json={"question": " 对比今天的台风 "}, headers=H).json()
    assert seen["keywords"] == ("task-model", [{"role": "user", "content": "对比今天的台风"}])
    # a comparison: all three keywords at once
    assert body["ok"] is True and body["queries"] == ["k1", "k2", "k3"]
    assert body["tier"] == "deep" and body["possibly_missing"] == ["台风"]
    assert body["sources"][0]["excerpt"].startswith("page k1")
    assert [(s["n"], s["url"], s["query"]) for s in body["sources"]] == [
        (1, "https://k1.example", "k1"), (2, "https://same.example", "k1"), (3, "https://k2.example", "k2")]
    assert body["failed_queries"][0]["query"] == "k3" and "timeout" in body["failed_queries"][0]["reason"]

    app_config.ENABLE_WEB_SEARCH = False
    off = client.post("/api/v1/remote/search", json={"question": "q"}, headers=H).json()
    assert off["ok"] is False and off["error"]


def test_a_link_digest_is_started_and_read_back(client, monkeypatch):
    from open_webui.routers import links
    from open_webui.utils import link_digest as digest

    digest.JOBS.clear()

    def start_job(user_id, tools, *, url="", body=""):
        job = digest.JOBS["j1"] = digest.Job(id="j1", user_id=user_id, url=url, source=digest.source_of(url)[1])
        return job

    monkeypatch.setattr(links.digest, "start_job", start_job)
    assert client.post("/api/v1/remote/link", json={"question": "你好", "key": "k0"}, headers=H).status_code == 400
    got = client.post("/api/v1/remote/link", json={"question": "看看 https://github.com/a/b", "key": "k1"}, headers=H)
    assert got.json() == {"kind": "link", "id": "j1"}
    state = lambda: client.get("/api/v1/remote/link/j1", headers=H).json()  # noqa: E731
    assert state()["status"] == "running"
    job = digest.JOBS["j1"]
    job.status, job.title, job.repo, job.text, job.model, job.note = "done", "a/b", "a/b", "★ 5\n\n一个网关", "GPT", "没读源码"
    done = state()
    assert (done["status"], done["title"], done["repo"], done["by"]) == ("done", "a/b", "a/b", "GPT")
    assert done["text"] == "★ 5\n\n一个网关\n\n来源：https://github.com/a/b\n\n（没读源码）"
    job.status, job.error = "error", "B 站不让服务器读取视频"
    assert (state()["status"], state()["error"]) == ("failed", "B 站不让服务器读取视频")
    # a restart dropped it: the chat is told, not left waiting
    digest.JOBS.clear()
    assert state()["status"] == "failed" and "重新发" in state()["error"]
