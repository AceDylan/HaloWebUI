"""常说的话 (utils/prompt_said.py): counted out of one's own messages, and how often a prompt is used."""

import time
import uuid
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

import open_webui.config  # noqa: F401  (runs the Alembic migrations)
from open_webui.internal.db import get_db
from open_webui.models.chats import ChatMessage
from open_webui.models.prompts import Prompts
from open_webui.routers import prompts
from open_webui.utils.auth import get_verified_user
from open_webui.utils.prompt_said import repeated, same_words


def client(owner, role="user"):
    app = FastAPI()
    app.state.config = SimpleNamespace(
        USER_PERMISSIONS={"workspace": {"prompts": False}, "sharing": {"public_prompts": False}}
    )
    app.include_router(prompts.router)
    app.dependency_overrides[get_verified_user] = lambda: SimpleNamespace(id=owner, role=role)
    return TestClient(app)


def test_the_same_words_are_counted_once_a_second_whatever_the_case_or_the_full_stop():
    assert same_words(" 合并上线，按发布流程。 ") == same_words("合并上线 按发布流程")
    rows = [
        ("合并上线 按发布流程", 50),
        ("合并上线 按发布流程。", 40),
        ("合并上线 按发布流程", 40),  # the same message in a copied chat
        ("合并上线  按发布流程", 30),
        ("继续", 29), ("继续", 28), ("继续", 27),  # too short to be worth a prompt
        ("https://example.com/a", 9), ("https://example.com/a", 8), ("https://example.com/a", 7),
        ("只说过两次的一句话", 6), ("只说过两次的一句话", 5),
    ]
    assert repeated(rows) == [{"text": "合并上线 按发布流程", "count": 3, "at": 50, "opening": False}]
    # there is a prompt for it already, with more behind it
    assert repeated(rows, ["合并上线，按发布流程，先跑检查"]) == []


def test_an_opening_before_different_things_counts():
    rows = [(f"翻译成英文并润色：第 {i} 段", 100 - i) for i in range(4)]
    rows += [("总结这次会议：同一段", i) for i in range(1, 4)]
    found = {one["text"]: (one["count"], one["opening"]) for one in repeated(rows)}
    assert found == {"翻译成英文并润色": (4, True), "总结这次会议：同一段": (3, False)}


def _say(user_id, text, at, role="user", **more):
    key = uuid.uuid4().hex
    with get_db() as db:
        db.add(ChatMessage(id=key, chat_id="c", user_id=user_id, role=role, content=text, created_at=at, updated_at=at, **more))
        db.commit()
    return key


def test_endpoint_counts_only_ones_own_questions_of_this_month():
    me, other, now = uuid.uuid4().hex, uuid.uuid4().hex, int(time.time())
    for i in range(3):
        _say(me, "看一下服务器磁盘还剩多少", now - i * 60)
        _say(me, "这是模型的一段回答文字", now - i * 60, role="assistant")
        _say(me, "很久以前常说的那句话", now - 40 * 86400 - i)
        _say(other, "别人常说的一句私密话", now - i * 60)
    assert client(me, "admin").get("/said").json() == {
        "items": [{"text": "看一下服务器磁盘还剩多少", "count": 3, "at": now, "opening": False}]
    }


def test_a_use_is_counted_and_is_no_edit():
    owner = uuid.uuid4().hex
    me = client(owner)
    made = me.post("/create", json={"name": "周报", "content": "正文", "access_control": {}, "command": uuid.uuid4().hex, "meta": {"note": 1}}).json()
    assert me.post(f"/id/{made['id']}/used").json() is True
    assert me.post(f"/id/{made['id']}/used").json() is True
    kept = Prompts.get_prompt_by_id(made["id"])
    assert kept.meta["note"] == 1 and kept.meta["used"]["n"] == 2
    assert kept.updated_at == made["updated_at"]
    assert client(uuid.uuid4().hex).post(f"/id/{made['id']}/used").status_code == 404


def test_the_quiz_asks_only_what_stands_on_its_own():
    me, now = uuid.uuid4().hex, int(time.time())

    def ask(text, model="gpt-x", at=now, **more):
        question = _say(me, text, at, **more)
        if model:
            _say(me, "回答", at, role="assistant", parent_id=question, model=model)
        return question

    first = ask("解释一下乐观锁和悲观锁的区别")
    ask("解释一下乐观锁和悲观锁的区别。", at=now - 5)
    ask("那第二种怎么实现呢", parent_id=first)
    ask("看看这张图里写了什么字", meta={"files": [{"id": "f"}]})
    ask("把线上的服务重启一下", model="hermes-agent")
    ask("这一句没有得到任何回答", model=None)
    ask("/codex 修一下登录的问题")
    ask("太短了")
    items = client(me).get("/asked", params={"seed": 3}).json()["items"]
    assert items == [{"text": "解释一下乐观锁和悲观锁的区别", "at": now}]
