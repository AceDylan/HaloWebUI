"""结论配图 for 精答 / 讨论台: where the picture goes, which template draws it, and when none is drawn."""

import asyncio
import pathlib
import sys
from types import SimpleNamespace

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.utils import answer_desk as desk  # noqa: E402
from open_webui.utils import mode_illustrate as mi  # noqa: E402

READY = {"status": "ready", "url": "/api/v1/files/p/content"}


def test_the_picture_goes_under_the_title_or_on_top():
    assert mi.with_picture("# 标题\n\n正文", READY, "标题") == "# 标题\n\n![标题](/api/v1/files/p/content)\n\n正文"
    assert mi.with_picture("正文\n第二行", READY) == "![配图](/api/v1/files/p/content)\n\n正文\n第二行"
    # not ready, or nothing to put it on: the text as it is
    assert mi.with_picture("正文", {"status": "generating"}) == "正文"
    assert mi.with_picture("正文", None) == "正文"
    assert mi.with_picture("", READY) == ""


def test_the_answer_as_the_chat_keeps_it_has_its_picture_before_its_sources():
    run = {
        "answer": {"content": "用 Postgres。"},
        "research": {"sources": [{"n": 1, "title": "文档", "url": "https://e.com"}]},
        "illustration": READY,
    }
    content = desk.stored_content(run)
    assert content.startswith("![配图](/api/v1/files/p/content)\n\n用 Postgres。")
    assert content.endswith("1. [文档](https://e.com)")


def test_the_template_is_the_users_hand_drawn_one(monkeypatch):
    from open_webui.models import image_studio

    items = [
        SimpleNamespace(id="other", data={"name": "海报", "config": {"prompt": "海报："}}),
        SimpleNamespace(id="mine", data={"name": "手绘万能图（改）", "config": {"prompt": "按名字：", "model": "m2"}}),
        SimpleNamespace(
            id="halo_hand_v1_auto_style",
            data={"name": "手绘万能图 · 自动选画风与画幅", "config": {"prompt": "画：", "model": "modelref::x::gpt-image", "size": "1536x1024", "aspectRatio": "3:2"}},
        ),
    ]
    monkeypatch.setattr(image_studio.ImageStudioItems, "get_items_by_user_id", lambda user_id, kind=None, limit=None: items)
    assert mi.picture_template("u1") == {
        "name": "手绘万能图 · 自动选画风与画幅",
        "prompt": "画：",
        "model": "modelref::x::gpt-image",
        "size": "1536x1024",
        "aspect": "3:2",
    }
    monkeypatch.setattr(image_studio.ImageStudioItems, "get_items_by_user_id", lambda user_id, kind=None, limit=None: items[:2])
    assert mi.picture_template("u1")["prompt"] == "按名字："
    monkeypatch.setattr(image_studio.ImageStudioItems, "get_items_by_user_id", lambda user_id, kind=None, limit=None: items[:1])
    assert mi.picture_template("u1") is None


def test_drawing_uses_the_templates_model_and_canvas(monkeypatch):
    from open_webui.routers import images

    forms = []

    async def fake_generations(request, form, user=None):
        forms.append(form)
        return [{"url": "/api/v1/files/new/content"}]

    monkeypatch.setattr(images, "image_generations", fake_generations)
    template = {"name": "手绘万能图", "prompt": "画：", "model": "modelref::openai::personal::id:c1::gpt-image", "size": "1536x1024", "aspect": "3:2"}
    picture = asyncio.run(mi.draw(None, SimpleNamespace(id="u1"), template, "标题：X"))
    assert forms[0].prompt == "画：\n标题：X" and forms[0].model == template["model"]
    assert forms[0].size == "1536x1024" and forms[0].aspect_ratio == "3:2" and forms[0].background is None
    assert picture == {"url": "/api/v1/files/new/content", "model": "gpt-image", "template": "手绘万能图", "prompt": "画：\n标题：X", "size": "1536x1024"}
    # without a template: the default image model and the plain hand-drawn prompt
    asyncio.run(mi.draw(None, SimpleNamespace(id="u1"), None, "标题：Y"))
    assert forms[1].model is None and forms[1].prompt.startswith(mi.FALLBACK_PROMPT.rstrip())


def test_it_is_off_by_switch_or_without_image_generation(monkeypatch):
    from open_webui.routers import images

    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config=SimpleNamespace(ENABLE_IMAGE_GENERATION=True))))
    monkeypatch.setattr(images, "_can_use_image_generation", lambda request, user: True)
    assert mi.may_illustrate(request, SimpleNamespace(id="u1")) is True
    monkeypatch.setenv(mi.AUTO_ENV, "0")
    assert mi.may_illustrate(request, SimpleNamespace(id="u1")) is False
    monkeypatch.delenv(mi.AUTO_ENV)
    monkeypatch.setattr(images, "_can_use_image_generation", lambda request, user: False)
    assert mi.may_illustrate(request, SimpleNamespace(id="u1")) is False
    request.app.state.config.ENABLE_IMAGE_GENERATION = False
    monkeypatch.setattr(images, "_can_use_image_generation", lambda request, user: True)
    assert mi.may_illustrate(request, SimpleNamespace(id="u1")) is False


def test_a_condensed_reply_drops_its_thinking(monkeypatch):
    from open_webui.utils import chat as chat_utils

    async def fake(request, payload, user):
        assert payload["stream"] is False and payload["messages"][0]["content"] == mi.CONDENSE_SYSTEM
        return {"choices": [{"message": {"content": "<think>嗯</think>标题：X"}}]}

    monkeypatch.setattr(chat_utils, "generate_chat_completion", fake)
    assert asyncio.run(mi.condense(None, None, "m", "长文", {})) == "标题：X"


def test_a_list_row_knows_whether_the_picture_is_still_being_drawn():
    from open_webui.utils import answer_desk, discussion_room

    assert mi.picture_summary(None) is None
    assert mi.picture_summary({}) is None
    drawing = {"status": "generating", "startedAt": 5, "step": "draw", "template": "手绘万能图"}
    assert mi.picture_summary(drawing) == {"status": "generating", "startedAt": 5}
    assert answer_desk.summary_meta({"status": "done", "illustration": drawing})["picture"] == {"status": "generating", "startedAt": 5}
    setup = {"mode": "roundtable", "rounds": 2, "seats": [], "moderator": {"model": "m", "name": "m"}}
    ask = {"status": "done", "illustration": {"status": "ready", "url": "/x", "startedAt": 7}}
    assert discussion_room.summary_meta(setup, [ask])["picture"] == {"status": "ready", "startedAt": 7}
    assert discussion_room.summary_meta(setup, [{"status": "done"}])["picture"] is None


def test_a_digest_is_the_text_itself_plain_and_short():
    text = "<think>想想</think># 结论\n\n```py\nx = 1\n```\n![图](/a.png)\n- 看 [文档](https://e.com)\n\n" + "长" * 3000
    out = mi.digest(text)
    assert out.startswith("# 结论\n- 看 文档\n") and "想想" not in out and "x = 1" not in out and "https" not in out
    assert len(out) == mi.DIGEST_MAX_CHARS
    assert mi.digest("```\nonly code\n```") == "```\nonly code\n```"


def test_a_slow_or_failed_condense_still_draws_the_picture(monkeypatch):
    """11-07: gemini-chat took 148 s to condense, the picture failed without ever calling gpt-image."""
    from open_webui.utils import image_studio_record

    drawn, changes = [], []

    async def slow_condense(request, user, model_id, text, metadata):
        raise asyncio.TimeoutError()

    async def fake_draw(request, user, template, content):
        drawn.append(content)
        return {"url": "/api/v1/files/p/content", "model": "gpt-image", "template": "手绘信息图", "prompt": content, "size": "auto"}

    async def on_change(entry):
        changes.append(entry)

    monkeypatch.setattr(mi, "condense", slow_condense)
    monkeypatch.setattr(mi, "draw", fake_draw)
    monkeypatch.setattr(mi, "picture_template", lambda user_id: None)
    monkeypatch.setattr(image_studio_record, "record_chat_images_in_studio", lambda *a, **k: None)
    entry = asyncio.run(mi._illustrate(None, SimpleNamespace(id="u1"), "c1", "m1", "# 结论\n用 Postgres。", "gemini-chat", "answer", on_change))
    assert drawn == ["# 结论\n用 Postgres。"]
    assert entry["status"] == "ready" and entry["url"] == "/api/v1/files/p/content"
    assert [c.get("step") for c in changes][:2] == ["condense", "draw"]


def test_drawing_again_keeps_the_picture_there_was_until_the_new_one_is_ready(monkeypatch):
    from open_webui.utils import image_studio_record

    asked, drawn, kept = [], [], []

    async def condense(request, user, model_id, text, metadata):
        asked.append(text)
        return "标题：X"

    async def draw(request, user, template, content):
        drawn.append(content)
        if len(drawn) == 2:
            raise mi.IllustrateError("生图没有返回图片")
        return {"url": f"/api/v1/files/new{len(drawn)}/content", "model": "gpt-image", "template": "手绘信息图", "prompt": content, "size": "auto"}

    monkeypatch.setattr(mi, "condense", condense)
    monkeypatch.setattr(mi, "draw", draw)
    monkeypatch.setattr(mi, "picture_template", lambda user_id: None)
    monkeypatch.setattr(image_studio_record, "record_chat_images_in_studio", lambda *a, **k: None)

    def go(before, wish=None):
        changes = []

        async def on_change(entry):
            changes.append(entry)

        again = mi.redraw(before, wish)
        entry = asyncio.run(mi._illustrate(None, SimpleNamespace(id="u1"), "c1", "m1", "# 结论", "m", "answer", on_change, None, again))
        kept.append([(mi.shown_url(one), mi.with_picture("正文", one).split("\n")[0]) for one in changes[:-1]])
        return entry

    first = {"status": "ready", "url": "/old", "template": "旧模板", "model": "m0", "startedAt": 1, "endedAt": 2}
    done = go(first, "  字少一点，\n不要蓝底 ")
    assert asked[0].endswith("字少一点， 不要蓝底") and "# 结论" in asked[0]
    assert drawn[0].startswith("标题：X") and "照它来画）：字少一点， 不要蓝底" in drawn[0]
    # shown meanwhile, on the page and in the chat
    assert set(kept[0]) == {("/old", "![配图](/old)")}
    assert done["status"] == "ready" and done["url"] == "/api/v1/files/new1/content" and "before" not in done
    # one that fails leaves the picture there was, and says why
    lost = go(done)
    assert asked[1] == "# 结论" and "照它来画" not in drawn[1]
    assert (lost["status"], lost["url"], lost["error"], lost["endedAt"]) == ("ready", done["url"], "生图没有返回图片", done["endedAt"])
    # cut off by a restart while drawing: the one before is still the one to go back to
    assert mi.redraw({"status": "generating", "startedAt": 1, "before": {"url": "/old"}}) == {"before": {"url": "/old"}}
    assert mi.redraw({"status": "failed", "error": "x"}) == {} == mi.redraw(None)
