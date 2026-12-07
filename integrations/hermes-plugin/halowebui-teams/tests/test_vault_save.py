"""Tests for halowebui-teams manual vault_save module."""

from __future__ import annotations

import datetime as dt
import subprocess

import pytest


@pytest.fixture
def vs():
    import halowebui_teams.vault_save as vault_save

    vault_save._idem_cache.clear()
    return vault_save


def test_save_creates_note_with_search_first_and_dedupes(vs, tmp_path):
    calls: list[tuple[list[str], str | None]] = []

    def fake_runner(args, *, stdin_text=None, timeout=25):
        calls.append((list(args), stdin_text))
        return subprocess.CompletedProcess(args, 0, stdout="ok", stderr="")

    fixed_dt = dt.datetime(2026, 12, 7, 20, 30, tzinfo=vs.BJT)
    payload = {
        "title": "川西秋季自驾 / 路线:对比?",
        "content": "结论：10 月中下旬走小环线最稳。",
        "category": "travel",
        "question": "川西秋天怎么玩",
        "source_kind": "answer",
        "source_id": "chat-1",
        "sources": [{"title": "路况", "url": "https://user:pass@example.com/road"}],
        "illustration_url": "/api/v1/files/img1/content",
        "idempotency_key": "answer:chat-1:travel",
    }
    res = vs.save_conclusion(payload, owner="u1", run_dir=tmp_path, runner=fake_runner, now_dt=fixed_dt)
    assert res["ok"] is True
    assert res["action"] == "created"
    assert res["path"] == "知识库/旅行/川西秋季自驾 路线 对比（2026-12-07）.md"
    assert calls[0][0][0] == "search"
    assert calls[1][0][0] == "create"
    assert "--manual" in calls[1][0]
    assert "--redact" in calls[1][0]
    md = calls[1][1] or ""
    assert "kind: reference" in md
    assert "## 结论" in md
    assert "## 验证" in md
    assert "[[知识库/旅行/心愿单与足迹（2026-12-07）]]" in md
    assert "https://example.com/road" in md
    assert "user:pass@" not in md
    assert "/api/v1/files/img1/content" in md

    # Second call with same idempotency_key dedupes without invoking helper again
    res2 = vs.save_conclusion(payload, owner="u1", run_dir=tmp_path, runner=fake_runner, now_dt=fixed_dt)
    assert res2["action"] == "deduped"
    assert res2["path"] == res["path"]
    assert len(calls) == 2


def test_save_retries_on_conflict_with_suffix_and_distinct_from(vs, tmp_path):
    create_cmds: list[list[str]] = []

    def fake_runner(args, *, stdin_text=None, timeout=25):
        if args[0] == "search":
            return subprocess.CompletedProcess(args, 0, stdout="", stderr="")
        create_cmds.append(list(args))
        if len(create_cmds) == 1:
            return subprocess.CompletedProcess(
                args, 3, stdout="", stderr="refused: 已有同主题笔记：知识库/老笔记（2026-12-01）.md"
            )
        return subprocess.CompletedProcess(args, 0, stdout="ok", stderr="")

    fixed_dt = dt.datetime(2026, 12, 7, 20, 30, tzinfo=vs.BJT)
    res = vs.save_conclusion(
        {"title": "老笔记", "content": "补充视角", "category": "knowledge", "source_kind": "discuss"},
        owner="u1",
        run_dir=tmp_path,
        runner=fake_runner,
        now_dt=fixed_dt,
    )
    assert res["path"] == "知识库/老笔记（2026-12-07-2）.md"
    assert "--distinct-from" in create_cmds[1]
    assert "知识库/老笔记（2026-12-01）.md" in create_cmds[1]


def test_save_rejects_bad_category_and_empty_content_and_gate_refusal(vs, tmp_path):
    from halowebui_teams.teams import TeamError

    with pytest.raises(TeamError) as exc:
        vs.save_conclusion({"title": "a", "content": "x", "category": "secret"}, owner="u1", run_dir=tmp_path)
    assert exc.value.status == 400

    with pytest.raises(TeamError) as exc2:
        vs.save_conclusion({"title": "a", "content": "   ", "category": "knowledge"}, owner="u1", run_dir=tmp_path)
    assert exc2.value.status == 400

    def refuse(args, *, stdin_text=None, timeout=25):
        rc = 0 if args[0] == "search" else 4
        return subprocess.CompletedProcess(args, rc, stdout="", stderr="疑似凭据")

    with pytest.raises(TeamError) as exc3:
        vs.save_conclusion({"title": "t", "content": "body", "category": "inbox"}, owner="u1", run_dir=tmp_path, runner=refuse)
    assert exc3.value.status == 400
    assert "疑似凭据" in exc3.value.message
