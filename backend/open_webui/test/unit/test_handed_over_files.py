"""A file another page hands to a chat arrives as an id only; the model still gets its full text."""

import asyncio
from types import SimpleNamespace

from open_webui.models.files import FileModel
from open_webui.retrieval.utils import get_sources_from_files
from open_webui.utils import middleware

OWNER = SimpleNamespace(id="u", role="user")


def _documents(monkeypatch, user, *, data=None, **item):
    stored = FileModel(
        id="f", user_id="u", filename="a.md", path="/data/a.md",
        meta={"name": "a.md", "processing_mode": "full_context"},
        data={"content": "默认端口 5100"} if data is None else data, created_at=1, updated_at=1,
    )  # fmt: skip
    monkeypatch.setattr(middleware.Files, "get_file_by_id", {"f": stored}.get)
    monkeypatch.setattr(middleware, "process_file", lambda *_: None)
    config = SimpleNamespace(FILE_PROCESSING_DEFAULT_MODE="retrieval", BYPASS_EMBEDDING_AND_RETRIEVAL=False)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config=config)))
    metadata = {"files": [{"type": "file", "id": "f", "name": "a.md", "status": "uploaded", **item}]}
    asyncio.run(middleware._ensure_requested_chat_file_modes(request, metadata, user, {}, None))
    sources = get_sources_from_files(request, metadata["files"], ["端口"], None, 3, None, 3, 0, 0, False, user=user)
    return [text for source in sources for text in source["document"] if text]


def test_the_stored_text_is_filled_in(monkeypatch):
    assert _documents(monkeypatch, OWNER) == ["默认端口 5100"]


def test_someone_elses_file_is_not_read(monkeypatch):
    assert _documents(monkeypatch, SimpleNamespace(id="other", role="user")) == []


def test_text_that_came_with_the_file_is_kept(monkeypatch):
    sent = {"data": {"content": "改过的正文"}, "meta": {"processing_mode": "full_context"}}
    assert _documents(monkeypatch, OWNER, file=sent) == ["改过的正文"]
