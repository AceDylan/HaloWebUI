"""The video picker searches a fixed vault subtree before both search limits."""

from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from open_webui.routers import vault
from open_webui.utils import vault_notes


def test_scoped_lookup_does_not_lose_idea_to_unrelated_files(tmp_path, monkeypatch):
    monkeypatch.setenv(vault_notes.VAULT_DIR_ENV, str(tmp_path))
    folder = tmp_path / "知识库" / "视频选题" / "睡眠"
    folder.mkdir(parents=True)
    (folder / "夜色.md").write_text("这条拍深睡。")
    for n in range(51):
        (tmp_path / f"深睡{n:02d}.md").write_text("另一类笔记")

    app = FastAPI()
    app.include_router(vault.router, prefix="/vault")
    app.dependency_overrides[vault.get_admin_user] = lambda: SimpleNamespace(role="admin")
    with TestClient(app) as client:
        # The ordinary composer still searches the entire vault and ranks title hits first.
        args = {"q": "深睡", "limit": 50}
        assert len(client.get("/vault/notes", params=args).json()["notes"]) == 50
        # Even the walk cap is spent inside the chosen directory, not on those 51 files.
        monkeypatch.setattr(vault_notes, "MAX_NOTES", 1)
        for q in ("深睡", ""):
            result = client.get("/vault/notes", params={**args, "q": q, "scope": "video_ideas"})
            assert result.status_code == 200 and result.json()["enabled"]
            assert [(n["path"], n["snippet"]) for n in result.json()["notes"]] == [
                ("知识库/视频选题/睡眠/夜色.md", "")
            ]
        assert client.get("/vault/notes", params={"scope": "任意目录"}).status_code == 422
