"""缩略图: gallery and history tiles get a small WebP of a stored picture instead of the
full-size original (2026-12-06, the studio felt slow on a phone).

Throwaway SQLite database, schema from the app's own migrations (as test_video_cover).
"""

import io
import os
import sys
import tempfile
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="halo-image-thumb-test-"))
os.environ["DATA_DIR"] = str(_TMP)
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP}/webui.db"
os.environ.setdefault("WEBUI_SECRET_KEY", "image-thumb-test-secret")
os.environ.setdefault("HALO_RUNTIME_MIGRATION_DONE", "true")

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image  # noqa: E402

import open_webui.config  # noqa: E402,F401  (runs the Alembic migrations)
from open_webui.models.files import FileForm, Files  # noqa: E402
from open_webui.routers import files as files_router  # noqa: E402
from open_webui.utils import image_thumb  # noqa: E402
from open_webui.utils.auth import get_verified_user  # noqa: E402


class _User:
    def __init__(self, id: str):
        self.id = id
        self.role = "user"


def _client(who):
    app = FastAPI()
    app.include_router(files_router.router, prefix="/api/v1/files")
    app.dependency_overrides[get_verified_user] = lambda: who["user"]
    return TestClient(app)


def _store(tmp_path, file_id, picture: Image.Image, fmt: str, content_type: str, **save):
    path = str(tmp_path / f"{file_id}.{fmt.lower()}")
    picture.save(path, fmt, **save)
    Files.insert_new_file(
        "th-owner",
        FileForm(id=file_id, filename=os.path.basename(path), path=path, meta={"content_type": content_type}),
    )
    return path


def test_a_still_picture_comes_back_small_once_and_only_for_who_may_read_it(tmp_path, monkeypatch):
    path = _store(tmp_path, "th-big", Image.new("RGBA", (1200, 1600), (10, 200, 30, 120)), "PNG", "image/png")
    who = {"user": _User("th-owner")}
    client = _client(who)

    res = client.get("/api/v1/files/th-big/thumb")
    assert res.status_code == 200 and res.headers["content-type"] == "image/webp"
    assert "max-age" in res.headers["cache-control"]
    assert len(res.content) < os.path.getsize(path)
    with Image.open(io.BytesIO(res.content)) as thumb:
        assert max(thumb.size) == image_thumb.THUMB_MAX_SIDE
        assert thumb.size == (480, 640)
        assert thumb.mode == "RGBA"  # a cut-out keeps its transparency
    assert os.path.isfile(image_thumb.thumb_path("th-big"))

    # made once: the cached thumbnail is served without decoding the picture again
    monkeypatch.setattr(image_thumb, "make_thumb", lambda *a, **k: (_ for _ in ()).throw(AssertionError("again")))
    assert client.get("/api/v1/files/th-big/thumb").content == res.content

    who["user"] = _User("th-other")
    assert client.get("/api/v1/files/th-big/thumb").status_code == 404
    assert client.get("/api/v1/files/nope/thumb").status_code == 404


def test_small_animated_and_non_picture_files_are_not_cut(tmp_path):
    small = _store(tmp_path, "th-small", Image.new("RGB", (300, 200), "red"), "JPEG", "image/jpeg")
    frames = [Image.new("RGB", (900, 900), c) for c in ("red", "blue")]
    gif = str(tmp_path / "th-gif.gif")
    frames[0].save(gif, "GIF", save_all=True, append_images=frames[1:], duration=100, loop=0)
    Files.insert_new_file("th-owner", FileForm(id="th-gif", filename="a.gif", path=gif, meta={"content_type": "image/gif"}))
    Files.insert_new_file("th-owner", FileForm(id="th-pdf", filename="a.pdf", path=small, meta={"content_type": "application/pdf"}))
    client = _client({"user": _User("th-owner")})

    res = client.get("/api/v1/files/th-small/thumb")
    assert res.status_code == 200 and res.headers["content-type"] == "image/jpeg"
    assert res.content == Path(small).read_bytes()

    res = client.get("/api/v1/files/th-gif/thumb")
    assert res.status_code == 200 and res.headers["content-type"] == "image/gif"
    assert res.content == Path(gif).read_bytes()  # the motion stays
    assert not os.path.exists(image_thumb.thumb_path("th-gif"))

    assert client.get("/api/v1/files/th-pdf/thumb").status_code == 404
