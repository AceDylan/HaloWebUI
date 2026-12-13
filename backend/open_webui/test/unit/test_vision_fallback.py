"""看图兜底: images sent to a model that cannot read them reach it as words, described once
by the 看图模型; without one (or when it fails) as a note that the image could not be read."""

import asyncio
import uuid
from types import SimpleNamespace

from open_webui.models.files import FileForm, Files
from open_webui.utils import vision_fallback as vf

PNG = "data:image/png;base64,iVBORw0KGgo="


def _user():
    return SimpleNamespace(id=f"vision-{uuid.uuid4().hex[:8]}", role="user")


def _ask(*urls, text="这是什么？"):
    return [
        {"role": "system", "content": "你是助手"},
        {
            "role": "user",
            "content": [{"type": "text", "text": text}]
            + [{"type": "image_url", "image_url": {"url": url}} for url in urls],
        },
    ]


def _run(messages, model_id, describe, user=None, statuses=None):
    async def on_status(data):
        if statuses is not None:
            statuses.append(data)

    return asyncio.run(
        vf.replace_images_with_descriptions(
            SimpleNamespace(), user or _user(), messages, model_id, on_status=on_status, describe=describe
        )
    )


def _texts(messages):
    return [part["text"] for part in messages[-1]["content"]]


def test_model_cannot_see_follows_the_app_rule():
    assert vf.model_cannot_see({"info": {"meta": {"capabilities": {"vision": False}}}}) is True
    assert vf.model_cannot_see({"info": {"meta": {"capabilities": {"vision": True}}}}) is False
    assert vf.model_cannot_see({"info": {"meta": {}}}) is False  # unset: the app assumes it sees
    assert vf.model_cannot_see({}) is False


def test_images_become_descriptions_and_are_described_once():
    calls = []

    async def describe(url):
        calls.append(url)
        return "一只橘猫趴在键盘上"

    inline = PNG + uuid.uuid4().hex  # unique per run, so the in-memory cache starts empty
    statuses = []
    first = _run(_ask(inline), "vision-model", describe, statuses=statuses)
    texts = _texts(first)
    assert texts[0] == "这是什么？"
    assert "一只橘猫趴在键盘上" in texts[1] and "看图模型" in texts[1]
    assert all(part["type"] == "text" for part in first[-1]["content"])
    assert first[0] == {"role": "system", "content": "你是助手"}
    assert [s["done"] for s in statuses] == [False, True]

    again = _run(_ask(inline, text="再看看"), "vision-model", describe)
    assert "一只橘猫趴在键盘上" in _texts(again)[1]
    assert calls == [inline]  # the second turn used the stored description


def test_without_a_vision_model_the_image_is_a_note():
    async def describe(url):
        raise AssertionError("nothing to describe with")

    out = _run(_ask(PNG), "", describe)
    assert _texts(out)[1] == vf.NOTE_UNREADABLE


def test_a_failed_description_says_the_image_could_not_be_read():
    async def describe(url):
        raise TimeoutError("slow")

    statuses = []
    out = _run(_ask(PNG + uuid.uuid4().hex), "vision-model", describe, statuses=statuses)
    assert _texts(out)[1] == vf.NOTE_UNREADABLE
    assert statuses[-1]["done"] is True and "没能读出来" in statuses[-1]["description"]


def test_only_the_newest_images_are_described_per_request():
    described = []

    async def describe(url):
        described.append(url)
        return f"图 {url[-4:]}"

    urls = [PNG + f"{n:04d}" + uuid.uuid4().hex[:4] for n in range(vf.MAX_NEW_DESCRIPTIONS + 2)]
    out = _run(_ask(*urls), "vision-model", describe)
    texts = _texts(out)[1:]
    assert len(described) == vf.MAX_NEW_DESCRIPTIONS
    assert set(described) == set(urls[-vf.MAX_NEW_DESCRIPTIONS:])
    assert texts[:2] == [vf.NOTE_OLDER, vf.NOTE_OLDER]


def test_a_file_image_keeps_its_description_on_the_file():
    user = _user()
    file_id = str(uuid.uuid4())
    Files.insert_new_file(
        user.id,
        FileForm(id=file_id, filename="cat.png", path="/nowhere/cat.png", meta={"content_type": "image/png"}),
    )
    url = f"openwebui-file://{file_id}"
    calls = []

    async def describe(image_url):
        calls.append(image_url)
        return "收据，合计 128 元"

    _run(_ask(url), "vision-model", describe, user=user)
    stored = Files.get_file_by_id(file_id).meta["vision_description"]
    assert stored == {"model": "vision-model", "text": "收据，合计 128 元"}

    _run(_ask(url), "vision-model", describe, user=user)
    assert calls == [url]
    # Another 看图模型 describes it afresh; another person's request does not read or write it.
    _run(_ask(url), "other-model", describe, user=user)
    assert len(calls) == 2
    assert vf.cached_description(url, "other-model", "someone-else") is None


def test_messages_without_images_are_left_alone():
    messages = [{"role": "user", "content": "你好"}]
    assert vf.has_images(messages) is False
    assert vf.has_images(_ask(PNG)) is True
