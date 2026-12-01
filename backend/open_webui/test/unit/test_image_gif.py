"""GIF requests against the OpenAI images routes: payload, verification, stored type."""
import asyncio
import base64
import io
import json
import pathlib
import sys

import pytest
from fastapi import HTTPException
from PIL import Image

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import images as images_router  # noqa: E402


def _gif() -> bytes:
    frames = [Image.new("RGB", (8, 8), color) for color in ("red", "blue")]
    out = io.BytesIO()
    frames[0].save(out, format="GIF", save_all=True, append_images=frames[1:], duration=100)
    return out.getvalue()


def _png() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (8, 8), "red").save(out, format="PNG")
    return out.getvalue()


@pytest.fixture
def upstream(monkeypatch):
    """Answers every image request with ``upstream.reply``; records the bodies and uploads."""

    class Upstream:
        reply = _gif()
        images = 1
        bodies: list = []
        uploads: list = []

    state = Upstream()
    state.bodies, state.uploads = [], []

    async def send(**kwargs):
        state.bodies.append(kwargs.get("json_body") or kwargs.get("form_fields"))
        image = {"b64_json": base64.b64encode(state.reply).decode()}
        body = {"data": [image] * state.images}
        return {"status": 200, "response_body": json.dumps(body), "headers": {}}, {}

    monkeypatch.setattr(images_router, "_send_openai_image_request_with_key_pool", send)
    monkeypatch.setattr(
        images_router,
        "upload_file",
        lambda request, file, user, file_metadata=None: state.uploads.append(file)
        or type("Stored", (), {"id": "file-id"})(),
    )
    return state


class _Request:
    class app:
        @staticmethod
        def url_path_for(_name, id):
            return f"/files/{id}/content"


COMMON = dict(
    model_id="gpt-image",
    prompt="a waving cat",
    size="auto",
    background=None,
    source={"base_url": "https://relay.example/v1", "key": "k", "api_config": {}},
)


def test_generation_sends_gif_without_streaming_and_stores_it_as_gif(upstream):
    result = asyncio.run(
        images_router._generate_via_openai_images_endpoint(
            _Request(), None, stream=True, n=1, output_format="gif", **COMMON
        )
    )
    body = upstream.bodies[0]
    assert body["output_format"] == "gif" and body["size"] == "auto"
    # Without this the relay answers output_format=gif with a PNG.
    assert body["prompt"].startswith("a waving cat") and "animated GIF" in body["prompt"]
    assert "stream" not in body and "partial_images" not in body
    assert result[0]["url"] == "/files/file-id/content"
    assert upstream.uploads[0].filename.endswith(".gif")
    assert upstream.uploads[0].headers["content-type"] == "image/gif"
    assert upstream.uploads[0].file.read() == upstream.reply


def test_each_image_of_a_batch_keeps_the_gif_request(upstream):
    result = asyncio.run(
        images_router._generate_via_openai_images_endpoint(
            _Request(), None, n=2, output_format="gif", **COMMON
        )
    )
    assert len(result) == 2
    assert [body["output_format"] for body in upstream.bodies] == ["gif", "gif"]


def test_a_relay_that_ignores_the_request_is_an_error_not_a_still(upstream):
    upstream.reply = _png()
    with pytest.raises(HTTPException) as failure:
        asyncio.run(
            images_router._generate_via_openai_images_endpoint(
                _Request(), None, n=1, output_format="gif", **COMMON
            )
        )
    assert failure.value.status_code == 502
    assert len(upstream.bodies) == 1 and not upstream.uploads


def test_a_still_request_is_unchanged(upstream):
    upstream.reply = _png()
    asyncio.run(images_router._generate_via_openai_images_endpoint(_Request(), None, n=1, **COMMON))
    assert "output_format" not in upstream.bodies[0]
    assert upstream.bodies[0]["prompt"] == "a waving cat"
    assert upstream.uploads[0].headers["content-type"] == "image/png"


def test_edit_sends_gif_and_a_stored_gif_source_goes_up_as_png(upstream, monkeypatch):
    monkeypatch.setattr(
        images_router, "_resolve_image_edit_input", lambda *_: ("image/gif", _gif())
    )
    seen = {}
    original = images_router._send_openai_image_request_with_key_pool

    async def send(**kwargs):
        seen["files"] = kwargs.get("files")
        return await original(**kwargs)

    monkeypatch.setattr(images_router, "_send_openai_image_request_with_key_pool", send)
    asyncio.run(
        images_router._generate_via_openai_image_edits_endpoint(
            _Request(), None, image_url="/files/x/content", n=1, output_format="gif", **COMMON
        )
    )
    assert upstream.bodies[0]["output_format"] == "gif"
    assert "animated GIF" in upstream.bodies[0]["prompt"]
    assert seen["files"][0]["mime"] == "image/png"


def test_a_relay_answering_with_extra_images_yields_only_what_was_asked(upstream):
    upstream.images = 2
    result = asyncio.run(
        images_router._generate_via_openai_images_endpoint(
            _Request(), None, n=1, output_format="gif", **COMMON
        )
    )
    assert len(result) == 1 and len(upstream.uploads) == 1


def _png_of(width: int, height: int) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), "red").save(out, format="PNG")
    return out.getvalue()


@pytest.mark.parametrize(
    ("size", "words"),
    [
        ("3072x2048", ("landscape", "3:2")),
        ("2048x3072", ("portrait", "2:3")),
        ("2048x2048", ("square", "1:1")),
        ("3840x2160", ("landscape", "16:9")),
    ],
)
def test_an_exact_size_names_its_shape_in_the_prompt(upstream, size, words):
    # The cch gpt-image route ignores `size` and draws the shape the prompt describes.
    upstream.reply = _png()
    asyncio.run(
        images_router._generate_via_openai_images_endpoint(
            _Request(), None, n=1, **{**COMMON, "size": size}
        )
    )
    body = upstream.bodies[0]
    assert body["size"] == size
    assert body["prompt"].startswith("a waving cat\n\n")
    assert all(word in body["prompt"] for word in words)


def test_no_size_or_auto_leaves_the_prompt_alone(upstream):
    upstream.reply = _png()
    for size in (None, "auto"):
        asyncio.run(
            images_router._generate_via_openai_images_endpoint(
                _Request(), None, n=1, **{**COMMON, "size": size}
            )
        )
    assert [body["prompt"] for body in upstream.bodies] == ["a waving cat", "a waving cat"]


def test_shape_and_gif_wording_both_reach_the_prompt(upstream):
    asyncio.run(
        images_router._generate_via_openai_images_endpoint(
            _Request(), None, n=1, output_format="gif", **{**COMMON, "size": "1024x1536"}
        )
    )
    prompt = upstream.bodies[0]["prompt"]
    assert "portrait" in prompt and "2:3" in prompt and "animated GIF" in prompt


def test_the_result_reports_the_pixels_actually_drawn(upstream):
    upstream.reply = _png_of(48, 32)
    result = asyncio.run(
        images_router._generate_via_openai_images_endpoint(
            _Request(), None, n=1, **{**COMMON, "size": "3072x2048"}
        )
    )
    assert result[0]["size"] == "48x32"


def test_edit_also_names_the_shape_and_reports_real_pixels(upstream, monkeypatch):
    monkeypatch.setattr(images_router, "_resolve_image_edit_input", lambda *_: ("image/png", _png()))
    upstream.reply = _png_of(20, 30)
    result = asyncio.run(
        images_router._generate_via_openai_image_edits_endpoint(
            _Request(), None, image_url="/files/x/content", n=1, **{**COMMON, "size": "1024x1536"}
        )
    )
    fields = upstream.bodies[0]
    prompt = fields["prompt"] if isinstance(fields, dict) else dict(fields)["prompt"]
    assert "portrait" in prompt and "2:3" in prompt
    assert result[0]["size"] == "20x30"


def _prompt_of(body) -> str:
    return body["prompt"] if isinstance(body, dict) else dict(body)["prompt"]


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("9:16", "9:16"),
        (" 16 : 9 ", "16:9"),
        ("18:32", "9:16"),
        ("2.39:1", "2.39:1"),
        ("4:1", "4:1"),
        ("0:1", None),
        ("16:0", None),
        ("-9:16", None),
        ("16x9", None),
        ("wide", None),
        ("100:1", None),
        ("", None),
        (None, None),
    ],
)
def test_an_openai_aspect_ratio_is_read_leniently_but_safely(value, expected):
    assert images_router._parse_openai_aspect_ratio(value) == expected


@pytest.mark.parametrize(
    ("ratio", "shape"),
    [("16:9", "landscape (wider than tall)"), ("9:16", "portrait (taller than wide)")],
)
def test_a_ratio_without_a_size_is_said_in_the_prompt_and_no_size_is_sent(upstream, ratio, shape):
    # 故事版 / 宽屏 on gpt-image: no pixel preset, the shape is only said in words.
    upstream.reply = _png()
    asyncio.run(
        images_router._generate_via_openai_images_endpoint(
            _Request(), None, n=1, aspect_ratio=ratio, **{**COMMON, "size": None}
        )
    )
    body = upstream.bodies[0]
    assert "size" not in body
    assert body["prompt"] == (
        f"a waving cat\n\nCompose the picture as a {shape} image with a {ratio} aspect ratio."
    )


def test_an_exact_size_wins_over_a_ratio(upstream):
    upstream.reply = _png()
    asyncio.run(
        images_router._generate_via_openai_images_endpoint(
            _Request(), None, n=1, aspect_ratio="16:9", **{**COMMON, "size": "1024x1024"}
        )
    )
    body = upstream.bodies[0]
    assert body["size"] == "1024x1024"
    assert "square" in body["prompt"] and "1:1" in body["prompt"] and "16:9" not in body["prompt"]


def test_a_batch_keeps_the_ratio_in_every_request(upstream):
    upstream.reply = _png()
    asyncio.run(
        images_router._generate_via_openai_images_endpoint(
            _Request(), None, n=2, aspect_ratio="9:16", **{**COMMON, "size": None}
        )
    )
    assert len(upstream.bodies) == 2
    assert all("9:16" in body["prompt"] and "size" not in body for body in upstream.bodies)


def test_edit_says_the_ratio_without_a_size(upstream, monkeypatch):
    monkeypatch.setattr(images_router, "_resolve_image_edit_input", lambda *_: ("image/png", _png()))
    upstream.reply = _png_of(30, 20)
    asyncio.run(
        images_router._generate_via_openai_image_edits_endpoint(
            _Request(),
            None,
            image_url="/files/x/content",
            n=1,
            aspect_ratio="16:9",
            **{**COMMON, "size": None},
        )
    )
    fields = upstream.bodies[0]
    assert "size" not in (fields if isinstance(fields, dict) else dict(fields))
    prompt = _prompt_of(fields)
    assert prompt.startswith("a waving cat\n\n") and "landscape" in prompt and "16:9" in prompt


def test_an_edit_with_neither_size_nor_ratio_leaves_the_prompt_alone(upstream, monkeypatch):
    # Measured 2026-11-30 on the cch gpt-image route: with no size and no shape in the prompt
    # it keeps the reference's shape (683x1024 in, 1025x1535 out; 1024x683 in, 1535x1024 out),
    # so nothing is added for it.
    monkeypatch.setattr(images_router, "_resolve_image_edit_input", lambda *_: ("image/png", _png_of(20, 30)))
    upstream.reply = _png()
    asyncio.run(
        images_router._generate_via_openai_image_edits_endpoint(
            _Request(), None, image_url="/files/x/content", n=1, **{**COMMON, "size": None}
        )
    )
    fields = upstream.bodies[0]
    assert "size" not in (fields if isinstance(fields, dict) else dict(fields))
    assert _prompt_of(fields) == "a waving cat"


# The route itself: which size and ratio reach the OpenAI images helpers.
_GPT_IMAGE_META = {
    "id": "gpt-image",
    "name": "gpt-image",
    "generation_mode": "openai_images",
    "size_mode": "exact",
    "supports_quality": True,
    "supports_background": True,
    "supports_batch": True,
    "default_image_route": "generations",
    "reference_image_default_route": "edits",
    "supported_image_routes": ["generations", "chat", "edits"],
}


@pytest.fixture
def route(monkeypatch):
    calls: list = []
    source = {"base_url": "https://relay.example/v1", "key": "k", "api_config": {}}

    async def discover(*_args, **_kwargs):
        return [dict(_GPT_IMAGE_META)]

    async def generations(_request, _user, **kwargs):
        calls.append(("generations", kwargs))
        return [{"url": "/files/out/content"}]

    async def edits(_request, _user, **kwargs):
        calls.append(("edits", kwargs))
        return [{"url": "/files/out/content"}]

    monkeypatch.setattr(
        images_router, "_select_runtime_image_provider_source_from_ref", lambda *a, **k: source
    )
    monkeypatch.setattr(images_router, "_discover_image_models_for_source", discover)
    monkeypatch.setattr(images_router, "_apply_image_model_regex_filter", lambda _r, models: models)
    monkeypatch.setattr(images_router, "_get_capability_overrides", lambda _r: {})
    monkeypatch.setattr(images_router, "_generate_via_openai_images_endpoint", generations)
    monkeypatch.setattr(images_router, "_generate_via_openai_image_edits_endpoint", edits)

    from types import SimpleNamespace

    config = SimpleNamespace(ENABLE_IMAGE_GENERATION=True, IMAGE_GENERATION_ENGINE="openai")
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config=config)), state=SimpleNamespace())
    user = SimpleNamespace(id="u1", role="admin")

    def run(**form):
        calls.clear()
        asyncio.run(
            images_router._image_generations(
                request,
                images_router.GenerateImageForm(
                    prompt="a waving cat", model="gpt-image", model_ref={"provider": "openai"}, **form
                ),
                user,
            )
        )
        assert len(calls) == 1
        return calls[0]

    return run


def test_route_sends_a_ratio_without_a_size_to_the_images_helper(route):
    name, kwargs = route(aspect_ratio="16:9")
    assert name == "generations"
    assert kwargs["size"] is None and kwargs["aspect_ratio"] == "16:9"


def test_route_auto_sends_neither_size_nor_ratio(route):
    for form in ({}, {"size": "auto"}):
        name, kwargs = route(**form)
        assert name == "generations"
        assert kwargs["size"] is None and kwargs["aspect_ratio"] is None


def test_route_an_exact_size_keeps_the_ratio_out(route):
    _name, kwargs = route(size="1024x1536", aspect_ratio="16:9")
    assert kwargs["size"] == "1024x1536" and kwargs["aspect_ratio"] is None


def test_route_a_gif_never_takes_the_ratio(route):
    _name, kwargs = route(aspect_ratio="16:9", output_format="gif")
    assert kwargs["size"] == "auto" and kwargs["aspect_ratio"] is None
    assert kwargs["output_format"] == "gif"


def test_route_an_edit_takes_the_ratio_too(route):
    name, kwargs = route(aspect_ratio="9:16", image_url="data:image/png;base64,AAAA")
    assert name == "edits"
    assert kwargs["size"] is None and kwargs["aspect_ratio"] == "9:16"


def test_route_an_unreadable_ratio_is_dropped(route):
    _name, kwargs = route(aspect_ratio="1000:1")
    assert kwargs["size"] is None and kwargs["aspect_ratio"] is None
