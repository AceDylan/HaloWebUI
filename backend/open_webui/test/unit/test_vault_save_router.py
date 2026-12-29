"""Tests for POST /api/v1/vault/save router forwarding."""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from open_webui.routers import vault as vault_router
from open_webui.utils.agent_teams import TeamsError


def test_save_vault_note_forwards_to_hermes(monkeypatch):
    seen = {}

    async def fake_target(request, user):
        seen["user_id"] = user.id
        return SimpleNamespace(api_root="http://hermes.test", headers={}, owner=user.id)

    async def fake_call(target, method, path, *, json_body=None, timeout=None):
        seen["call"] = (method, path, json_body, timeout)
        return {"ok": True, "path": "知识库/测试（2026-12-07）.md", "category": "knowledge", "label": "知识库", "action": "created"}

    monkeypatch.setattr(vault_router, "hermes_target", fake_target)
    monkeypatch.setattr(vault_router, "hermes_call", fake_call)

    form = vault_router.SaveVaultNoteForm(
        title="测试",
        content="正文内容",
        category="video",
        source_kind="answer",
        source_id="c1",
        idempotency_key="answer:c1:video",
        archive_protocol=2,
        confirm_revision="a" * 64,
    )
    out = asyncio.run(vault_router.save_vault_note(SimpleNamespace(), form, SimpleNamespace(id="admin-1")))
    assert out["ok"] is True
    assert seen["user_id"] == "admin-1"
    method, path, body, timeout = seen["call"]
    assert (method, path, timeout) == ("POST", "/vault-save", 30)
    assert body["archive_protocol"] == 2 and body["confirm_revision"] == "a" * 64
    assert body["category"] == "video"
    assert body["idempotency_key"] == "answer:c1:video"


def test_save_vault_note_maps_teams_error(monkeypatch):
    async def fake_target(request, user):
        raise TeamsError(403, "没有 Hermes 连接")

    monkeypatch.setattr(vault_router, "hermes_target", fake_target)
    form = vault_router.SaveVaultNoteForm(title="t", content="body")
    with pytest.raises(HTTPException) as exc:
        asyncio.run(vault_router.save_vault_note(SimpleNamespace(), form, SimpleNamespace(id="admin-1")))
    assert exc.value.status_code == 403
    assert "Hermes" in exc.value.detail


@pytest.mark.parametrize("kind", ["answer", "discuss"])
def test_long_question_source_evidence_uses_only_rich_plugin_route(monkeypatch, kind):
    from pydantic import ValidationError

    seen = []
    async def target(*_):
        return object()

    async def call(_, method, path, **kwargs):
        seen.append((method, path, kwargs["json_body"]))
        raise TeamsError(404, "route missing")

    monkeypatch.setattr(vault_router, "hermes_target", target)
    monkeypatch.setattr(vault_router, "hermes_call", call)
    payload = dict(title="x", content="结论 [3]", category="knowledge", source_id="c", source_kind=kind,
                   archive_protocol=3, evidence={"web": [{"n": 3, "url": "https://example.org/doc"}], "notes": [], "background": []})
    form = vault_router.SaveVaultNoteForm(**payload, question="q" * 8000)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(vault_router.save_vault_note(object(), form, SimpleNamespace(id="u")))
    assert exc.value.status_code == 503
    assert [(m, p) for m, p, _ in seen] == [("POST", "/vault-save/v3")]  # never replay against v2
    assert len(seen[0][2]["question"]) == 8000 and seen[0][2]["evidence"]["web"][0]["n"] == 3
    with pytest.raises(ValidationError):
        vault_router.SaveVaultNoteForm(**payload, question="q" * 8001)


def test_journal_entry_goes_to_hermes_once_and_keeps_its_refusal(monkeypatch):
    from pydantic import ValidationError

    seen = []

    async def target(*_):
        return object()

    async def call(_, method, path, **kwargs):
        seen.append((method, path, kwargs["json_body"]))
        if len(seen) > 1:
            raise TeamsError(400, "日志没有写入：疑似凭据")
        return {"ok": True, "action": "created", "path": "日志/2026-12/2026-12-28.md"}

    monkeypatch.setattr(vault_router, "hermes_target", target)
    monkeypatch.setattr(vault_router, "hermes_call", call)
    form = vault_router.JournalEntryForm(title="晚饭", content="火锅", key="draft-1:abcdef")
    out = asyncio.run(vault_router.add_journal_entry(object(), form, SimpleNamespace(id="u")))
    assert out["path"].startswith("日志/")
    assert seen == [("POST", "/journal", {"title": "晚饭", "content": "火锅", "key": "draft-1:abcdef"})]
    with pytest.raises(HTTPException) as exc:
        asyncio.run(vault_router.add_journal_entry(object(), form, SimpleNamespace(id="u")))
    assert (exc.value.status_code, exc.value.detail) == (400, "日志没有写入：疑似凭据")
    assert vault_router.JournalEntryForm(content="x", key="draft-1:abcdef", date="2026-12-26").date == "2026-12-26"
    for bad in ({"content": ""}, {"key": "短"}, {"content": "字" * 32001}, {"date": "../12-26"}):
        with pytest.raises(ValidationError):
            vault_router.JournalEntryForm(**{"content": "x", "key": "draft-1:abcdef", **bad})
