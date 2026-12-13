"""HaloWebUI ↔ Hermes memory (memory.py): the USER.md profile, Hindsight recall, HaloWebUI 记忆."""

import json

import pytest

import halowebui_teams.memory as memory


@pytest.fixture
def home(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / "memories").mkdir()
    return tmp_path


@pytest.fixture
def posts(monkeypatch):
    sent = []

    def fake_post(url, body, timeout):
        sent.append((url, body))
        return fake_post.answer

    fake_post.answer = {}
    monkeypatch.setattr(memory, "_post", fake_post)
    return sent, fake_post


def test_profile_drops_hermes_only_entries(home):
    (home / "memories" / "USER.md").write_text(
        "身份：中文交流\n§\n工具路由：生图先加载 image-generation-routing\n§\n回答偏好：先给结论\n",
        encoding="utf-8",
    )
    out = memory.profile()
    assert out["entries"] == ["身份：中文交流", "回答偏好：先给结论"]
    assert isinstance(out["updated_at"], int)


def test_profile_without_a_file_is_empty(home):
    assert memory.profile() == {"entries": [], "updated_at": None}


def test_recall_uses_the_configured_bank_and_keeps_text_only(home, posts):
    sent, fake = posts
    (home / "hindsight").mkdir()
    (home / "hindsight" / "config.json").write_text(
        json.dumps({"api_url": "http://localhost:9999/", "bank_id": "b1"}), encoding="utf-8"
    )
    fake.answer = {"results": [{"text": " 用户住在上海 ", "mentioned_at": "2026-12-01", "scores": {}}, {"text": ""}]}
    out = memory.recall("我住哪", limit=5)
    assert out == {"results": [{"text": "用户住在上海", "mentioned_at": "2026-12-01"}]}
    url, body = sent[0]
    assert url == "http://localhost:9999/v1/default/banks/b1/memories/recall"
    assert body["query"] == "我住哪" and body["types"] == ["observation"]


def test_recall_needs_a_query(home, posts):
    with pytest.raises(ValueError):
        memory.recall("  ")


def test_retain_replaces_one_document_per_owner_pinned_first(home, posts):
    sent, _ = posts
    out = memory.retain_halowebui("u-1", [{"content": "喜欢猫"}, {"content": "用中文\n回答", "pinned": True}])
    assert out == {"document_id": "halowebui-memories:u-1", "count": 2}
    url, body = sent[0]
    assert url.endswith("/v1/default/banks/hermes/memories")
    item = body["items"][0]
    assert item["document_id"] == "halowebui-memories:u-1" and item["update_mode"] == "replace"
    lines = item["content"].splitlines()
    assert lines[1] == "- 【置顶，一直遵守】用中文 回答" and lines[2] == "- 喜欢猫"
    assert all(isinstance(v, str) for v in item["metadata"].values())


def test_retain_with_nothing_left_says_so(home, posts):
    sent, _ = posts
    memory.retain_halowebui("u-1", [])
    assert "没有保存任何条目" in sent[0][1]["items"][0]["content"]


@pytest.mark.parametrize("owner", ["", "../x", "a b"])
def test_retain_refuses_odd_owner_ids(home, posts, owner):
    with pytest.raises(ValueError):
        memory.retain_halowebui(owner, [])
