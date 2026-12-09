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
