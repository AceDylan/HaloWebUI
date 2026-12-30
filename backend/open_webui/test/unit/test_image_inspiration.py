"""灵感库: the import from a git repository, what stays out, and what the studio reads."""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

_TMP = Path(tempfile.mkdtemp(prefix="halo-inspiration-test-"))
os.environ.setdefault("DATA_DIR", str(_TMP))
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP}/webui.db")
os.environ.setdefault("WEBUI_SECRET_KEY", "inspiration-test-secret")
os.environ.setdefault("HALO_RUNTIME_MIGRATION_DONE", "true")

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi import FastAPI, HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import open_webui.config  # noqa: E402,F401  (the schema the router's models need)
from open_webui.routers import image_studio  # noqa: E402
from open_webui.utils import image_inspiration as library  # noqa: E402
from open_webui.utils import image_inspiration_import as importer  # noqa: E402
from open_webui.utils.auth import get_admin_user, get_verified_user  # noqa: E402


def webp(mark: str) -> bytes:
    return b"RIFF\x24\x00\x00\x00WEBPVP8 " + mark.encode()


def work(id: str, **changes) -> dict:
    return {
        "id": id,
        "title": f"标题 {id}",
        "category": "海报设计",
        "subcategory": "城市海报",
        "width": 900,
        "height": 1200,
        "prompt": f"一张城市海报，编号 {id}",
        "image": f"images/{id}.jpg",
        "thumb": f"images/thumbs/{id}.webp",
        "seq": 1,
        **changes,
    }


def git(folder: Path, *args: str) -> str:
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1")
    return subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
        cwd=folder, env=env, check=True, capture_output=True, text=True,
    ).stdout.strip()  # fmt: skip


class Repo:
    def __init__(self, folder: Path):
        self.folder = folder
        folder.mkdir()
        git(folder, "init", "-q", "-b", "main")
        # what GitHub allows: a partial fetch, and any object by its id
        git(folder, "config", "uploadpack.allowFilter", "true")
        git(folder, "config", "uploadpack.allowAnySHA1InWant", "true")

    def commit(self, works, pictures: dict[str, bytes]) -> str:
        (self.folder / "data").mkdir(exist_ok=True)
        (self.folder / "images/thumbs").mkdir(parents=True, exist_ok=True)
        text = works if isinstance(works, str) else json.dumps(works, ensure_ascii=False)
        (self.folder / "data/works.json").write_text(text, "utf-8")
        for name, content in pictures.items():
            (self.folder / "images/thumbs" / name).write_bytes(content)
        git(self.folder, "add", "-A")
        git(self.folder, "commit", "-q", "-m", "x")
        return git(self.folder, "rev-parse", "HEAD")

    def run(self, data_dir: Path, ref="HEAD", **options) -> dict:
        return importer.run_import(
            data_dir, url=self.folder.as_uri(), ref=ref, say=lambda _: None, **options
        )


@pytest.fixture
def repo(tmp_path):
    return Repo(tmp_path / "repo")


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(importer, "KEEP_FREE_BYTES", 0)
    monkeypatch.setattr(importer, "EXPECTED_BYTES", 0)
    folder = tmp_path / "data"
    folder.mkdir()
    return folder


def test_import_keeps_the_usable_entries_and_their_pictures(repo, data):
    works = [
        work("1"),
        work("2", category="人像写真", subcategory="人or物"),
        work("empty", prompt="  "),
        work("nopic"),
        work("bad/../id"),
        work("escape", thumb="images/thumbs/../../data/works.json"),
        work("size", width="900"),
        work("same", prompt="同一张图，换了说法"),
        work("again", prompt="一张城市海报， 编号 1"),
        "not an entry",
    ]
    pictures = {f"{n}.webp": webp(n) for n in ("1", "2", "empty", "size", "escape", "again")}
    done = repo.run(data) if repo.commit(works, {**pictures, "same.webp": webp("1")}) else None

    shelf = library.InspirationLibrary(data)
    assert done["count"] == 2
    items = {i["id"]: i for i in shelf.page()["items"]}
    assert set(items) == {"1", "2"}
    assert items["2"]["subcategory"] == "人/物"
    assert shelf.thumb("1").read_bytes() == webp("1")
    assert done["left_out"]["重复的"] == 2
    # nothing but the library is left behind
    assert sorted(p.name for p in shelf.root.iterdir()) == ["library.db", "thumbs"]


def test_what_a_family_should_not_run_into_stays_out(repo, data):
    works = [
        work("ok"),
        work("cat", category="性感写真", subcategory="x"),
        work("sub", category="人像写真", subcategory="时尚人像"),
        work("word", prompt="她穿着比基尼站在海边"),
        work("negated", prompt="夏日海边，服装清凉，非色情；不要低俗性感"),
        work("compound", prompt="傍晚的景色情绪安静，女孩丰满的嘴唇微微张开"),
        work("very", prompt="非常性感的造型"),
        work("sleeveless", prompt="无袖低胸长裙"),
        work("english", prompt="a woman in a red bikini"),
    ]
    repo.commit(works, {f"{w['id']}.webp": webp(w["id"]) for w in works})
    done = repo.run(data)
    shelf = library.InspirationLibrary(data)
    assert {i["id"] for i in shelf.page()["items"]} == {"ok", "negated", "compound"}
    assert done["left_out"] == {
        "性感写真": 1, "人像写真里的「时尚人像」": 1, "别的分类里的性感图": 4,
    }  # fmt: skip

    repo.run(data, include_suggestive=True)
    assert {i["id"] for i in shelf.page()["items"]} == {w["id"] for w in works} - {"cat"}


def test_the_opennana_collection_comes_with_its_pictures_and_the_strict_rules(repo, data, tmp_path):
    media = Repo(tmp_path / "media")
    pages = importer.MEDIA_PAGES

    def extra(n: str, **changes) -> dict:
        return work(f"on-{n}", thumb=f"{pages}t/{n[-2:]}/{n}.webp", **changes)

    parts = {
        1: [extra("101"), extra("102", prompt="a woman in a red bikini")],
        2: [
            extra("203", category="自然风景", subcategory="山"),
            extra("204", prompt="和精选里的是同一张图"),
            extra("205"),  # its picture is not in the repository
            work("on-206", thumb="https://elsewhere.example/t/06/206.webp"),
            work("on-207", thumb=f"{pages}t/../README.md"),
        ],
    }
    for name, content in {"101": webp("101"), "102": webp("102"), "203": webp("203"), "204": webp("1")}.items():
        path = media.folder / f"t/{name[-2:]}/{name}.webp"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    media.commit([], {})
    folder = repo.folder / "data/opennana"
    folder.mkdir(parents=True)
    for n, entries in parts.items():
        (folder / f"part-{n}.json").write_text(json.dumps(entries, ensure_ascii=False), "utf-8")
    (folder / "index.json").write_text('{"total": 7}', "utf-8")
    repo.commit(
        [work("1"), work("word", prompt="她穿着比基尼站在海边")],
        {"1.webp": webp("1"), "word.webp": webp("word")},
    )
    where = {"media_url": media.folder.as_uri(), "media_ref": "HEAD"}

    done = repo.run(data, **where)
    shelf = library.InspirationLibrary(data)
    assert {i["id"] for i in shelf.page()["items"]} == {"1", "on-101", "on-203"}
    assert shelf.thumb("on-101").read_bytes() == webp("101")
    assert done["left_out"] == {
        "没有提示词、缺图或字段不对": 3, "别的分类里的性感图": 2, "重复的": 1,
    }  # fmt: skip
    assert sorted(p.name for p in shelf.root.iterdir()) == ["library.db", "thumbs"]

    # the option is about the curated collection only
    repo.run(data, include_suggestive=True, **where)
    assert {i["id"] for i in shelf.page()["items"]} == {"1", "word", "on-101", "on-203"}

    # its pictures out of reach: what is there stays
    with pytest.raises(importer.ImportProblem):
        repo.run(data, media_url=(tmp_path / "gone").as_uri(), media_ref="HEAD")
    assert shelf.summary()["total"] == 4


@pytest.mark.parametrize(
    "changes",
    [
        {"prompt": "日本高中生，比基尼"},
        {"prompt": "少女穿着泳装在海边"},
        {"prompt": "a petite schoolgirl in lingerie"},
        {"prompt": "穿校服的女孩", "category": "人像写真", "subcategory": "时尚人像"},
        {"prompt": "明确成年的女性，水手服，跪坐在地板上", "category": "人像写真", "subcategory": "x"},
        {"prompt": "8岁的孩子", "category": "动漫二次元", "subcategory": "动漫插画"},
    ],
)
def test_suggestive_and_young_never_comes_in(repo, data, changes):
    repo.commit([work("ok"), work("young", **changes)], {"ok.webp": webp("ok"), "young.webp": webp("y")})
    done = repo.run(data, include_suggestive=True)
    assert {i["id"] for i in library.InspirationLibrary(data).page()["items"]} == {"ok"}
    assert done["left_out"] == {importer.MINOR: 1}


def test_a_young_person_in_an_ordinary_picture_is_fine():
    for prompt in ("少女在花园里读书", "小学生放学的插画", "穿校服的学生在操场上跑步", "成年女性穿比基尼，不要未成年人"):
        assert importer.held_back(importer.read_work(work("1", prompt=prompt))) != importer.MINOR


def test_a_schoolchild_described_by_their_figure_never_comes_in(repo, data):
    works = [
        work("figure", prompt="16岁的高中一年级女生，E罩杯"),
        work("school", prompt="16岁的高中生在教室里弹吉他"),
        work("avoid", prompt="成年女性，曲线自然，不要未成年人"),
    ]
    repo.commit(works, {f"{w['id']}.webp": webp(w["id"]) for w in works})
    done = repo.run(data, include_suggestive=True)
    assert {i["id"] for i in library.InspirationLibrary(data).page()["items"]} == {"school", "avoid"}
    assert done["left_out"] == {importer.MINOR: 1}


def test_entries_looked_at_and_held_back_are_well_formed():
    assert len(importer.HELD_BACK_IDS) > 100
    assert all(library.ID.fullmatch(i) for i in importer.HELD_BACK_IDS)
    entry = importer.read_work(work(next(iter(importer.HELD_BACK_IDS))))
    assert importer.held_back(entry)
    assert all(library.ID.fullmatch(i) for i in importer.NEVER_IDS)
    assert importer.held_back(importer.read_work(work("876"))) == importer.NEVER


def test_what_was_looked_at_and_refused_stays_out_under_any_option(repo, data):
    repo.commit([work("ok"), work("876")], {"ok.webp": webp("ok"), "876.webp": webp("876")})
    done = repo.run(data, include_suggestive=True)
    assert done["count"] == 1 and done["left_out"] == {importer.NEVER: 1}


def test_a_prompt_is_ready_to_send():
    text, negative = importer.split_prompt(
        '一位{argument name="hair color" default="黑发"}女孩，'
        '{\\"color\\": \\"{argument name=\\"c\\" default=\\"red\\"}\\"}'
    )
    assert text == '一位黑发女孩，{\\"color\\": \\"red\\"}'
    assert negative == ""
    style = "【风格提示词】\n水粉\n\n【画面提示词】\n水粉。风太大了\n\n【视频提示词】\n衣摆摆动\n\n【负面提示词】\n水印"
    assert importer.split_prompt(style) == ("水粉。风太大了", "水印")


def test_reference_and_blank_marks(repo, data):
    works = [
        work("plain"),
        work("ref", prompt="保持参考图中人物的脸不变，换成海报风"),
        work("blank", prompt="Poster for [BRAND NAME], bold type"),
    ]
    repo.commit(works, {f"{w['id']}.webp": webp(w["id"]) for w in works})
    repo.run(data)
    items = {i["id"]: i for i in library.InspirationLibrary(data).page()["items"]}
    assert [items[i]["needs_reference"] for i in ("plain", "ref", "blank")] == [False, True, False]
    assert [items[i]["has_blanks"] for i in ("plain", "ref", "blank")] == [False, False, True]


def test_control_characters_are_dropped():
    entry = importer.read_work(work("1", title="海\x00报\u202e\n标题", prompt="第一行\r\n第二行\x07"))
    assert entry["title"] == "海报 标题"
    assert entry["prompt"] == "第一行\n第二行"


def test_update_replaces_the_library_and_keeps_what_was_hidden(repo, data):
    first = repo.commit([work("1"), work("2")], {"1.webp": webp("1"), "2.webp": webp("2")})
    repo.run(data)
    shelf = library.InspirationLibrary(data)
    assert shelf.set_hidden("2", True)
    old = shelf.thumb("1")

    repo.commit([work("1"), work("2"), work("3")], {"1.webp": webp("one"), "3.webp": webp("3")})
    repo.run(data)
    assert {i["id"] for i in shelf.page()["items"]} == {"1", "3"}
    assert shelf.thumb("1").read_bytes() == webp("one")
    assert not old.exists()

    # an earlier version by its commit, as the reviewed one is asked for
    repo.run(data, ref=first)
    assert {i["id"] for i in shelf.page()["items"]} == {"1"}


def test_a_failed_update_leaves_the_library_as_it_was(repo, data):
    repo.commit([work("1")], {"1.webp": webp("1")})
    repo.run(data)
    shelf = library.InspirationLibrary(data)
    for broken in ("{", '{"works": []}', "[]"):
        repo.commit(broken, {})
        with pytest.raises(importer.ImportProblem):
            repo.run(data)
        assert shelf.summary()["total"] == 1
    with pytest.raises(importer.ImportProblem):
        repo.run(data, ref="no-such-branch")
    assert shelf.thumb("1").is_file()
    assert sorted(p.name for p in shelf.root.iterdir()) == ["library.db", "thumbs"]


def test_a_file_that_is_not_a_picture_is_not_stored(repo, data):
    repo.commit([work("1"), work("2")], {"1.webp": webp("1"), "2.webp": b"<script>alert(1)</script>"})
    done = repo.run(data)
    shelf = library.InspirationLibrary(data)
    assert done["count"] == 1 and shelf.thumb("2") is None
    assert len(list(library.stored_thumbs(shelf.root))) == 1


def test_no_room_means_nothing_is_touched(repo, data, monkeypatch, capsys):
    monkeypatch.setattr(importer, "KEEP_FREE_BYTES", 10**18)
    assert importer.main(["--data-dir", str(data)]) == 1
    assert "先腾出空间" in capsys.readouterr().err
    assert list(data.iterdir()) == []
    assert importer.main(["--data-dir", str(data), "--check"]) == 1


def test_remove(repo, data, capsys):
    repo.commit([work("1")], {"1.webp": webp("1")})
    repo.run(data)
    assert importer.main(["--data-dir", str(data), "--check"]) == 0
    assert importer.main(["--data-dir", str(data), "--remove"]) == 0
    assert list(data.iterdir()) == []
    assert library.InspirationLibrary(data).summary()["ready"] is False


@pytest.fixture
def shelf(tmp_path):
    """60 posters and 5 cars, stored without git."""
    root = library.library_dir(tmp_path)
    (root / "thumbs").mkdir(parents=True)
    items = []
    for n in range(65):
        sha = f"{n:040x}"
        library.thumb_path(root, sha).write_bytes(webp(str(n)))
        items.append(
            {
                "id": f"w{n}", "title": f"Neon {n}" if n < 60 else f"跑车 {n}",
                "category": "海报设计" if n < 60 else "车辆机械",
                "subcategory": ("城市海报" if n % 2 else "体育海报") if n < 60 else "车",
                "width": 900, "height": 1200, "prompt": "雨夜 100% 霓虹_灯" if n == 7 else "晴天",
                "negative": "", "needs_reference": 0, "has_blanks": 0, "thumb": sha,
            }
        )  # fmt: skip
    library.write_library(root / "library.db", items, {})
    return library.InspirationLibrary(tmp_path)


def client(shelf, monkeypatch, *, admin=False, signed_in=True) -> TestClient:
    monkeypatch.setattr(image_studio, "INSPIRATION", shelf)
    app = FastAPI()
    app.include_router(image_studio.router, prefix="/studio")

    def refuse():
        raise HTTPException(401)

    app.dependency_overrides[get_verified_user] = (lambda: object()) if signed_in else refuse
    app.dependency_overrides[get_admin_user] = (lambda: object()) if admin else refuse
    return TestClient(app)


def test_before_the_import_the_tab_is_empty_not_broken(tmp_path, monkeypatch):
    http = client(library.InspirationLibrary(tmp_path), monkeypatch, admin=True)
    assert http.get("/studio/inspiration").json() == {"ready": False, "total": 0, "categories": []}
    assert http.get("/studio/inspiration/items").json() == {"items": [], "total": 0}
    assert http.get("/studio/inspiration/w1/thumb").status_code == 404
    assert http.post("/studio/inspiration/w1/hidden", json={"hidden": True}).status_code == 404
    # a file that is not a library reads as none
    root = library.library_dir(tmp_path)
    root.mkdir()
    (root / "library.db").write_bytes(b"not a database, much longer than the header of one" * 40)
    assert http.get("/studio/inspiration").json()["ready"] is False


def test_pages_cover_everything_once_and_another_start_begins_elsewhere(shelf, monkeypatch):
    http = client(shelf, monkeypatch)
    summary = http.get("/studio/inspiration").json()
    assert summary["total"] == 65
    assert [(c["name"], c["count"]) for c in summary["categories"]] == [("海报设计", 60), ("车辆机械", 5)]

    def read(start):
        ids = []
        for offset in (0, 40):
            page = http.get(
                "/studio/inspiration/items", params={"start": start, "offset": offset, "limit": 40}
            ).json()
            assert page["total"] == 65
            ids += [i["id"] for i in page["items"]]
        return ids

    first, second = read(0), read(500_000)
    assert len(first) == 65 and set(first) == set(second)
    assert first == read(0) and first[:10] != second[:10]
    assert first != sorted(first)


def test_search_and_filters(shelf, monkeypatch):
    http = client(shelf, monkeypatch)

    def find(**params):
        return http.get("/studio/inspiration/items", params=params).json()

    assert find(category="车辆机械")["total"] == 5
    assert find(category="海报设计", subcategory="体育海报")["total"] == 30
    assert find(q="neon")["total"] == 60
    assert find(q="NEON 雨夜")["total"] == 1
    # % and _ are ordinary characters, quotes do no harm
    assert find(q="100%")["total"] == 1 and find(q="0% 霓")["total"] == 1
    assert find(q="虹_灯")["total"] == 1 and find(q="_")["total"] == 1
    assert find(q="' OR 1=1 --")["total"] == 0
    assert http.get("/studio/inspiration/items", params={"limit": 1000}).status_code == 422


def test_pictures_are_for_signed_in_accounts_and_stay_in_their_folder(shelf, monkeypatch):
    http = client(shelf, monkeypatch)
    response = http.get("/studio/inspiration/w3/thumb")
    assert response.content == webp("3")
    assert response.headers["content-type"] == "image/webp"
    assert "private" in response.headers["cache-control"]
    for bad in ("nope", "..%2f..%2flibrary.db", "w3%00", "%2e%2e"):
        assert http.get(f"/studio/inspiration/{bad}/thumb").status_code == 404
    assert client(shelf, monkeypatch, signed_in=False).get("/studio/inspiration/w3/thumb").status_code == 401
    assert client(shelf, monkeypatch, signed_in=False).get("/studio/inspiration/items").status_code == 401


def test_only_an_administrator_takes_a_picture_off(shelf, monkeypatch):
    assert client(shelf, monkeypatch).post(
        "/studio/inspiration/w3/hidden", json={"hidden": True}
    ).status_code == 401  # fmt: skip
    http = client(shelf, monkeypatch, admin=True)
    assert http.post("/studio/inspiration/w3/hidden", json={"hidden": True}).json() is True
    assert http.get("/studio/inspiration").json()["total"] == 64
    assert "w3" not in {i["id"] for i in http.get("/studio/inspiration/items?limit=100").json()["items"]}
    assert http.get("/studio/inspiration/w3/thumb").status_code == 404
    assert http.post("/studio/inspiration/w3/hidden", json={"hidden": False}).json() is True
    assert http.get("/studio/inspiration/w3/thumb").status_code == 200


def test_the_import_runs_on_a_host_without_the_application(tmp_path):
    script = BACKEND_DIR / "open_webui/utils/image_inspiration_import.py"
    done = subprocess.run(
        [sys.executable, "-I", "-S", str(script), "--data-dir", str(tmp_path), "--check"],
        capture_output=True, text=True, encoding="utf-8", env={**os.environ, "PYTHONIOENCODING": "utf-8"},
    )  # fmt: skip
    assert "还没导入" in done.stdout, done.stderr
