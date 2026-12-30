import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import open_webui.config  # noqa: F401
from open_webui.routers import fact_check as router
from open_webui.utils import fact_check as fc
from open_webui.utils.auth import get_verified_user

CLAIM = {"checkable": True, "claim": "珠峰高 8848.86 米", "search": "珠峰高度 2020 公布"}
PAGES = {"ok": True, "sources": [
    {"n": 1, "title": "新华社 [快讯]", "url": "https://news.example/a", "excerpt": "8848.86 米", "published": "2020-12-08"},
    {"n": 2, "title": "论坛", "url": "javascript:alert(1)", "excerpt": "坏链接"},
    {"n": 3, "title": "百科", "url": "https://wiki.example/b", "excerpt": "高程 8848.86 米"},
]}


def tools(replies, found=PAGES, seen=None):
    left = [json.dumps(r, ensure_ascii=False) if isinstance(r, dict) else r for r in replies]

    async def ask(messages):
        if seen is not None:
            seen.append(messages)
        return left.pop(0)

    async def search(question):
        if seen is not None:
            seen.append(question)
        return found

    return fc.Tools(ask=ask, search=search)


def run(*args, **kwargs):
    return asyncio.run(fc.check(*args, **kwargs))


def test_verdict_with_sources_from_the_search_only():
    seen = []
    judged = {"verdict": "true", "summary": "与官方公布一致。", "points": [
        {"text": "官方公布为 8848.86 米，见 https://evil.example/x", "sources": [1, 2, 9, "1"]},
        {"text": "没有来源的话", "sources": []},
        {"text": "[点我](https://evil.example)", "sources": [2]}]}
    out = run(tools([CLAIM, judged], seen=seen), "它高 8848.86 米", "珠峰……", "珠峰多高")
    assert out["verdict"] == "true" and "✅ 属实" in out["content"]
    assert "evil.example" not in out["content"] and "javascript" not in out["content"]
    assert "没有来源的话" not in out["content"]
    assert r"[新华社 \[快讯\]](<https://news.example/a>)（2020-12-08）" in out["content"]
    assert "[百科](<https://wiki.example/b>)" in out["content"]
    assert seen[1] == "珠峰高度 2020 公布"
    assert "它高 8848.86 米" in seen[0][1]["content"] and "珠峰多高" in seen[0][1]["content"]
    assert "javascript" not in seen[2][1]["content"]  # that page is not shown to the model either


@pytest.mark.parametrize("judged", [
    {"verdict": "true", "summary": "我记得是对的", "points": []},
    {"verdict": "off", "points": [{"text": "x", "sources": [99]}]},
    {"verdict": "maybe", "points": "?"},
])
def test_no_page_behind_it_is_unknown(judged):
    out = run(tools([CLAIM, judged]), "x")
    assert out["verdict"] == "unknown" and "查不到" in out["content"]


def test_what_cannot_be_looked_up_is_not_searched():
    seen = []
    out = run(tools([{"checkable": False, "reason": "这是个人看法。"}], seen=seen), "我觉得好看")
    assert out["verdict"] == "unknown" and "这是个人看法" in out["content"] and len(seen) == 1


def test_nothing_found_is_unknown_but_a_failed_search_is_an_error():
    assert run(tools([CLAIM], {"ok": False, "sources": []}), "x")["verdict"] == "unknown"
    with pytest.raises(fc.FactCheckError):
        run(tools([CLAIM], {"sources": [], "failed_queries": [{"query": "a"}]}), "x")
    with pytest.raises(fc.FactCheckError):
        run(tools(["不是 JSON"]), "x")


def client(monkeypatch, *, role="admin", search=True, allowed=True):
    app = FastAPI()
    app.state.config = SimpleNamespace(ENABLE_WEB_SEARCH=search, USER_PERMISSIONS={})
    app.include_router(router.router, prefix="/fact-check")
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id="u1", role=role)
    monkeypatch.setattr(router, "has_permission", lambda *_a: allowed)

    async def fake(_request, _user):
        return tools([CLAIM, {"verdict": "true", "summary": "对", "points": [{"text": "对", "sources": [1]}]}])

    monkeypatch.setattr(router, "_tools", fake)
    return TestClient(app)


def test_route_needs_web_search_and_its_permission(monkeypatch):
    body = {"quote": "珠峰高 8848.86 米"}
    assert client(monkeypatch).post("/fact-check", json=body).json()["verdict"] == "true"
    assert client(monkeypatch, search=False).post("/fact-check", json=body).status_code == 400
    assert client(monkeypatch, role="user", allowed=False).post("/fact-check", json=body).status_code == 403
    assert client(monkeypatch, role="user").post("/fact-check", json=body).status_code == 200
    router._running.add("u1")
    try:
        assert client(monkeypatch).post("/fact-check", json=body).status_code == 429
    finally:
        router._running.clear()
