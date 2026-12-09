"""Offline contract test of the real runner importer and library ID builder.
Only external storage and framework/model adapters are replaced. No live Hermes, FFmpeg or cover generation.
"""
import asyncio
import importlib.util
import io
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace


def test_versioned_and_legacy_runner_callbacks(monkeypatch):
    backend = Path(__file__).resolve().parents[3]
    monkeypatch.syspath_prepend(str(backend))

    def adapter(name, **attrs):
        module = ModuleType(name)
        module.__dict__.update(attrs)
        monkeypatch.setitem(sys.modules, name, module)

    rows = {}
    class Items:
        @staticmethod
        def get_item(owner, item, kind):
            return rows.get((owner, item))
        @staticmethod
        def upsert_items(owner, forms):
            for form in forms:
                rows[owner, form.id] = form
    adapter("open_webui.models.image_studio", ImageStudioItemForm=SimpleNamespace, ImageStudioItems=Items)
    spec = importlib.util.spec_from_file_location("offline_video_library", backend / "open_webui/utils/video_library.py")
    library = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(library)
    def store(request, owner, metadata, name, stream, mime):
        assert stream.tell() == 0
        library.record_video(owner.id, file_id=str(len(rows)), name=name, size=len(stream.read()),
                             content_type=mime, run=metadata["video_run"], origin=metadata["media_origin"])
    adapter("open_webui.utils.hermes_agent", _store_generated_file=store)
    owner = SimpleNamespace(id="me")
    contents, fetched = b"first", []
    async def fetch(path):
        fetched.append(path)
        return io.BytesIO(contents), "video/mp4", None
    def notify(paths, versions=None):
        return asyncio.run(library.import_run_videos(None, owner, paths=paths, run={"run_id":"r1"},
                                                     fetch=fetch, versions=versions))
    paths = [f"/v{i}/final.mp4" for i in range(12)]
    versions = {p: "r1" for p in paths}
    assert notify(paths, versions) == {"stored": paths, "skipped": [], "failed": []}
    assert notify(paths, versions)["skipped"] == paths
    assert fetched == paths
    assert notify(paths[:1], {paths[0]: "r2"})["stored"] == paths[:1]
    assert len(rows) == 13
    old = ["/legacy/final.mp4"]
    assert notify(old)["stored"] == old
    assert notify(old)["skipped"] == old
    contents = b"other"
    assert notify(old)["stored"] == old
    assert len(rows) == 15
    assert all('/v' not in str(row.data.get('name')) for row in rows.values())
