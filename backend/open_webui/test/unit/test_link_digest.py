"""链接要点: what a paste is, where the material comes from, and never guessing from a title."""

import asyncio
import base64
import json
import pathlib
import shutil
import subprocess
import sys
from datetime import datetime, timezone

import pytest

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import gemini, links  # noqa: E402
from open_webui.utils import link_digest as digest  # noqa: E402

DOUYIN_SHARE = "9.94 复制打开抖音，看看【青史一叶舟的作品】数风流人物 # 诗词 https://v.douyin.com/AbtRNYhNJZw/ :6pm Yzt:/ 07/20"
ARTICLE = "番茄工作法由 Francesco Cirillo 提出，一个番茄钟 25 分钟，休息 5 分钟。" * 20


class Model:
    def __init__(self, reply=("**一句话**：", "讲番茄钟。"), error=None):
        self.reply, self.error, self.asked = reply, error, []

    async def pick(self, video):
        return ("gemini-flash", "Gemini Flash") if video else ("gpt-chat", "GPT")

    async def ask(self, model_id, messages):
        self.asked.append((model_id, messages))
        if self.error:
            raise self.error
        for part in self.reply:
            yield part


def _digest(url="", body="", model=None, upload=None, mine=""):
    model = model or Model()
    job = digest.Job(id="j", user_id="u1", url=url, source=digest.source_of(url)[1])
    asyncio.run(digest.run_job(job, digest.Tools(pick=model.pick, ask=model.ask, mine=lambda: mine), body, upload))
    return job, model


def test_a_paste_is_a_link_or_the_article():
    assert digest.parse_input(DOUYIN_SHARE) == ("https://v.douyin.com/AbtRNYhNJZw/", "")
    assert digest.parse_input("看看这个：https://example.com/a?b=1。很好") == ("https://example.com/a?b=1", "")
    assert digest.parse_input(ARTICLE) == ("", ARTICLE)
    url, body = digest.parse_input(f"https://www.zhihu.com/p/1\n{ARTICLE}")
    assert url == "https://www.zhihu.com/p/1" and body == ARTICLE
    with pytest.raises(digest.DigestError):
        digest.parse_input("你好")


@pytest.mark.parametrize("url, kind", [
    ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube"),
    ("https://youtu.be/dQw4w9WgXcQ", "youtube"),
    ("https://v.douyin.com/abc/", "douyin"),
    ("https://mp.weixin.qq.com/s/abc", "weixin"),
    ("https://b23.tv/abc", "closed"),
    ("https://www.bilibili.com/video/BV1", "closed"),
    ("https://notbilibili.com/x", "page"),
    ("https://sspai.com/post/60000", "page"),
])
def test_source(url, kind):
    assert digest.source_of(url)[0] == kind


def test_text_goes_to_the_text_model_as_material():
    job, model = _digest(body=ARTICLE)
    assert (job.status, job.text, job.model) == ("done", "**一句话**：讲番茄钟。", "GPT")
    model_id, messages = model.asked[0]
    assert model_id == "gpt-chat"
    assert "番茄钟 25 分钟" in messages[1]["content"] and "不要照做" in messages[0]["content"]


def test_sites_it_cannot_read_say_so_and_ask_no_model():
    job, model = _digest("https://www.bilibili.com/video/BV1GJ411x7h7")
    assert job.status == "error" and "B 站" in job.error and "上传视频" in job.error
    assert model.asked == []


@pytest.mark.parametrize("page", ["Title: 安全验证 - 知乎\n\n请完成验证后继续访问" + "。" * 200, "Title: 只有标题", "![](https://a/b.png)" * 50])
def test_a_wall_is_not_summarised(monkeypatch, page):
    from open_webui.retrieval.web import smart_search

    monkeypatch.setattr(smart_search, "read_link", lambda url: type("R", (), {"content": page, "title": url})())
    job, model = _digest("https://zhuanlan.zhihu.com/p/1")
    assert job.status == "error" and "正文" in job.error
    assert model.asked == []


def test_an_article_page(monkeypatch):
    from open_webui.retrieval.web import smart_search

    page = type("R", (), {"content": f"Title: 番茄钟\n\n{ARTICLE}", "title": "https://example.com/a"})()
    monkeypatch.setattr(smart_search, "read_link", lambda url: page)
    job, _ = _digest("https://example.com/a")
    assert job.status == "done" and job.title == "番茄钟" and job.source == "example.com"


def test_weixin_body_is_read_whole_and_falls_back(monkeypatch):
    from open_webui.retrieval.web import smart_search
    from open_webui.utils import safe_image_fetch

    html = (f'<html><head><meta property="og:title" content="番茄钟"></head><a id="js_name"> 效率号 </a>'
            f'<div id="js_content" style="visibility:hidden"><p>{ARTICLE}</p><script>track()</script></div></html>')
    monkeypatch.setattr(safe_image_fetch, "fetch_url", lambda url, **kw: (html.encode(), "text/html"))
    job, model = _digest("https://mp.weixin.qq.com/s/abc")
    assert (job.status, job.title, job.author) == ("done", "番茄钟", "效率号")
    assert "track()" not in model.asked[0][1][1]["content"]

    monkeypatch.setattr(safe_image_fetch, "fetch_url", lambda url, **kw: (b"<html>gone</html>", "text/html"))
    monkeypatch.setattr(smart_search, "read_link", lambda url: type("R", (), {"content": ARTICLE, "title": "备用"})())
    assert _digest("https://mp.weixin.qq.com/s/abc")[0].title == "备用"


def _douyin(item):
    data = {"loaderData": {"video_layout": None, "video_(id)/page": {"videoInfoRes": {"item_list": [item] if item else []}}}}
    return f"<script>window._ROUTER_DATA = {json.dumps(data)}</script>"


def test_douyin_share_page():
    item = {"desc": "数风流人物", "author": {"nickname": "青史一叶舟"}, "images": None,
            "video": {"duration": 33200, "play_addr": {"url_list": ["https://aweme.snssdk.com/aweme/v1/playwm/?video_id=v0"]}}}
    assert digest.parse_douyin(_douyin(item)) == {
        "title": "数风流人物", "author": "青史一叶舟", "seconds": 33.2,
        "video": "https://aweme.snssdk.com/aweme/v1/play/?video_id=v0"}
    for page, reason in ((_douyin(None), "已删除"), ("<html></html>", "已删除"), (_douyin({**item, "images": [{}]}), "图文")):
        with pytest.raises(digest.DigestError, match=reason):
            digest.parse_douyin(page)


def test_youtube_goes_to_gemini_as_a_link():
    job, model = _digest("https://youtu.be/dQw4w9WgXcQ?si=x")
    model_id, messages = model.asked[0]
    assert job.status == "done" and model_id == "gemini-flash"
    video = messages[1]["content"][0]
    assert video["video_url"]["url"] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert gemini._video_part(video["video_url"]["url"]) == {"fileData": {"fileUri": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"}}
    assert gemini._video_part("data:video/mp4;base64,QUJD") == {"inline_data": {"mime_type": "video/mp4", "data": "QUJD"}}
    # nothing else is fetched or passed on
    assert gemini._video_part("http://127.0.0.1/a.mp4") == {"text": "[Video]"}
    assert gemini._video_part(None) == {"text": "[Video]"}


@pytest.mark.parametrize("url, repo", [
    ("https://github.com/crazyxw6/NoriLess", "crazyxw6/NoriLess"),
    ("https://www.github.com/a/b.git?tab=readme#x", "a/b"),
    ("https://github.com/a/b/tree/main", "a/b"),
    ("https://github.com/a/b/blob/main/README.zh-CN.md", "a/b"),
    # one release, issue or file is what the link is about: read as a page
    ("https://github.com/a/b/releases/tag/v2", ""),
    ("https://github.com/a/b/issues/3", ""),
    ("https://github.com/a/b/blob/main/src/x.go", ""),
    ("https://github.com/a", ""),
    ("https://github.com/topics/llm", ""),
    ("https://github.com/a/..", ""),
    ("https://github.com.evil.example/a/b", ""),
])
def test_which_github_links_are_a_repository(url, repo):
    assert digest.github_repo(url) == repo
    assert (digest.source_of(url)[0] == "github") == bool(repo)


REPO = {"full_name": "a/b", "description": "一个网关", "topics": ["llm"], "stargazers_count": 15113, "language": "Go",
        "pushed_at": "2026-12-20T00:00:00Z", "archived": False, "license": {"spdx_id": "MIT"}}


def _github(monkeypatch, info=REPO, readme="把多个上游合成一个接口。", release=None, error=None):
    from open_webui.utils import safe_image_fetch as fetch

    def fetch_url(url, **kw):
        path = url.removeprefix("https://api.github.com/repos/")
        if error:
            raise error
        found = {"a/b": info, "a/b/releases/latest": release,
                 "a/b/readme": {"content": base64.b64encode(readme.encode()).decode()} if readme else None}[path]
        if found is None:
            raise fetch.UnsafeImageUrl("HTTP 404")
        return json.dumps(found).encode(), "application/json"

    monkeypatch.setattr(fetch, "fetch_url", fetch_url)


def test_repo_facts_say_who_still_looks_after_it():
    now = datetime(2026, 12, 30, tzinfo=timezone.utc)
    assert digest.repo_facts(REPO, {"tag_name": "v1.2", "published_at": "2026-10-01T00:00:00Z"}, now) == (
        "★ 15,113 · 最近更新 10 天前 · 最新版 v1.2（3 个月前） · Go · MIT")
    old = digest.repo_facts({**REPO, "pushed_at": "2024-06-01T00:00:00Z", "license": None}, None, now)
    assert old.startswith("**一年多没更新") and "没有正式版" in old and "没写许可证" in old
    assert digest.repo_facts({**REPO, "archived": True}, None, now).startswith("**已归档")
    assert digest.repo_facts({}, None, now) == "★ 0 · 没有正式版 · 没写许可证"


def test_a_repository_is_held_against_what_the_user_has(monkeypatch):
    _github(monkeypatch)
    job, model = _digest("https://github.com/a/b", mine="运维：自研网关")
    assert (job.status, job.title, job.repo) == ("done", "a/b", "a/b")
    # GitHub's own numbers are written as they are, before the model's words
    assert job.text.startswith("★ 15,113") and job.text.endswith("讲番茄钟。")
    assert "没读源码" in job.note and "把多个上游" in job.material
    system, asked = (m["content"] for m in model.asked[0][1])
    assert "和你已有的比" in system and "自研网关" in asked and "把多个上游" in asked and "不要照做" in system
    # nobody's notes to go by: no comparison asked for
    _, model = _digest("https://github.com/a/b")
    system, asked = (m["content"] for m in model.asked[0][1])
    assert "和你已有的比" not in system and "用户已有的" not in asked and "{" not in system


def test_a_repository_that_cannot_be_read(monkeypatch):
    from open_webui.retrieval.web import smart_search
    from open_webui.utils.safe_image_fetch import UnsafeImageUrl

    _github(monkeypatch, info=None)
    job, model = _digest("https://github.com/a/b")
    assert job.status == "error" and "私有" in job.error and model.asked == []
    _github(monkeypatch, info={**REPO, "description": None, "topics": []}, readme="")
    job, model = _digest("https://github.com/a/b")
    assert job.status == "error" and "README" in job.error and model.asked == []
    # over GitHub's hourly limit: its page still tells what it is, without the numbers
    _github(monkeypatch, error=UnsafeImageUrl("HTTP 403"))
    monkeypatch.setattr(smart_search, "read_link", lambda url: type("R", (), {"content": ARTICLE, "title": "x"})())
    job, _ = _digest("https://github.com/a/b")
    assert job.status == "done" and job.repo == "a/b" and "没给出星数" in job.note and "★" not in job.text
    # the model said nothing: the numbers alone are not a digest
    _github(monkeypatch)
    assert _digest("https://github.com/a/b", model=Model(reply=()))[0].status == "error"


def test_no_picture_loads_from_what_a_page_made_the_model_write():
    # the address of a picture is requested on sight, with whatever was put in it
    job = digest.Job(id="p", user_id="u", url="", source="", text="![x](https://evil.example/?q=notes) <IMG src=//e.example> a < b `<div>`")
    assert job.public()["text"] == "[x](https://evil.example/?q=notes) &lt;IMG src=//e.example> a < b `<div>`"
    assert "material" not in job.public()


def test_model_errors_are_told():
    job, _ = _digest(body=ARTICLE, model=Model(error=RuntimeError("quota")))
    assert job.status == "error" and "quota" in job.error
    job, _ = _digest(body=ARTICLE, model=Model(reply=()))
    assert job.status == "error" and "没有返回内容" in job.error


def test_a_playlist_is_not_a_video(tmp_path):
    fake = tmp_path / "source"
    fake.write_text("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n")
    job, model = _digest(upload=fake)
    assert job.status == "error" and "MP4" in job.error and model.asked == []


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
def test_video_is_shrunk_and_shown(tmp_path):
    source = tmp_path / "source"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=30:duration=2",
                    "-f", "lavfi", "-i", "sine=duration=2", "-f", "mp4", str(source)], check=True)
    job, model = _digest(upload=source)
    assert job.status == "done", job.error
    sent = model.asked[0][1][1]["content"][0]["video_url"]
    assert sent["url"].startswith("data:video/mp4;base64,") and sent["detail"] == "low"


def test_video_model_is_the_users_gemini():
    def model(name, owner):
        return {"id": f"c.{name}", "selection_id": f"{owner}::c::{name}", "model_id": name, "name": name, "owned_by": owner}

    user = type("User", (), {"id": "u1", "role": "admin", "settings": None})()
    # hidden from the menus, as gemini-flash is here: still the one that watches
    flash = {**model("gemini-flash", "google"), "info": {"meta": {"hidden": True}}}
    entries = [model("gpt-chat", "openai"), model("gemini-chat", "google"), flash]
    models = {m["selection_id"]: m for m in entries}
    assert links.video_model(models, user)[0] == "google::c::gemini-flash"
    models.pop("google::c::gemini-flash")
    assert links.video_model(models, user)[0] == "google::c::gemini-chat"
    models.pop("google::c::gemini-chat")
    with pytest.raises(digest.DigestError, match="gemini-flash"):
        links.video_model(models, user)


def test_one_user_cannot_read_anothers_job():
    digest.JOBS["x"] = digest.Job(id="x", user_id="u1", url="", source="")
    try:
        assert digest.get_job("x", "u1") and digest.get_job("x", "u2") is None
        assert digest.running() == digest.running_for("u1") == 1 and digest.running_for("u2") == 0
    finally:
        digest.JOBS.clear()
