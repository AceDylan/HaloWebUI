from types import SimpleNamespace

import pytest

from open_webui.utils.dispatch_files import conversation_file_ids


def test_current_documents_and_user_images_from_active_history_are_deduplicated():
    messages = [
        {"role": "user", "files": [{"id": "removed", "type": "file"}], "content": [
            {"type": "image_url", "image_url": {"url": "openwebui-file://photo"}},
        ]},
        {"role": "assistant", "content": [
            {"type": "image_url", "image_url": {"url": "/api/v1/files/generated/content"}},
        ]},
        {"role": "user", "content": [
            {"type": "text", "text": "分析之前的附件"},
            {"type": "image_url", "image_url": {"url": "/api/v1/files/photo/content"}},
            {"type": "image_url", "image_url": {"url": "https://example.org/photo.png"}},
        ]},
    ]
    metadata = {"files": [{"file": {"id": "doc"}}, {"id": "doc"}]}
    assert conversation_file_ids(metadata, messages) == ["doc", "photo"]
    assert conversation_file_ids({"files": []}, messages) == ["photo"]


def test_team_dispatch_receives_historical_images_as_owned_host_files(tmp_path, monkeypatch):
    from open_webui.models.files import Files
    from open_webui.utils import agent_team_dispatch as dispatch, hermes_agent

    user = SimpleNamespace(id="u1", role="user")
    path = tmp_path / "uploads/photo.png"
    path.parent.mkdir()
    path.write_bytes(b"fixture")
    record = SimpleNamespace(id="photo", user_id="u1", filename="photo.png", path=str(path))
    monkeypatch.setattr(hermes_agent, "DATA_DIR", str(tmp_path))
    monkeypatch.setattr(Files, "get_file_by_id", lambda id: record if id == "photo" else None)
    monkeypatch.setattr(hermes_agent, "_host_data_dir", lambda: "/host/data")
    messages = [{"role": "user", "content": [{"type": "image_url", "image_url": {
        "url": "/api/v1/files/photo/content"}}]}, {"role": "user", "content": "分析附件"}]
    metadata = {"chat_id": "chat", "message_id": "reply", "files": []}
    assert dispatch.dispatch_inputs(metadata, messages, user) == [{"name": "photo.png", "path": "/host/data/uploads/photo.png"}]
    record.user_id = "other"
    assert dispatch.dispatch_inputs(metadata, messages, user) == []
    with pytest.raises(dispatch.TeamsError):
        dispatch.dispatch_inputs(metadata, messages[:1], user)
    record.user_id = "u1"
    path.unlink()
    with pytest.raises(dispatch.TeamsError, match="未开始"):
        dispatch.dispatch_inputs({**metadata, "files": [{"id": "photo"}]}, messages, user)


def test_raw_document_text_limits_and_unreadable_files(tmp_path, monkeypatch):
    from open_webui.models.files import Files
    from open_webui.routers.discussions import _load_files
    from open_webui.utils.discussion_room import FILE_TEXT_CHARS, _files_block

    path = tmp_path / "notes.txt"
    path.write_text("已验证的附件正文" * FILE_TEXT_CHARS, encoding="utf-8")
    record = SimpleNamespace(id="doc", user_id="u1", filename=path.name, path=str(path),
                             meta={"content_type": "text/plain"}, data={})
    monkeypatch.setattr(Files, "get_file_by_id", lambda _: record)
    user = SimpleNamespace(id="u1", role="user")
    loaded = _load_files(["doc", "doc"], user)
    assert len(loaded) == 1 and len(loaded[0]["text"]) == FILE_TEXT_CHARS
    assert loaded[0]["text"].startswith("已验证的附件正文")
    record.data = {"content": "已有提取文本"}
    path.unlink()
    assert _load_files(["doc"], user)[0]["text"] == "已有提取文本"
    record.data = {}
    loaded = _load_files(["doc"], user)
    assert "could not be read" in _files_block({"files": loaded}, sees_images=False, gets_images=False)
    record.user_id = "other"
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        _load_files(["doc"], user)
    assert exc.value.status_code == 404
