"""Gemini generateContent image models draw one picture per call (supports_batch=False).
The studio's 张数 asks them that many times at once; a failed call keeps the drawn ones."""

import asyncio
import pathlib
import sys
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import images as images_router  # noqa: E402

MODEL_ID = "gemini-3.1-flash-image-preview"


@pytest.fixture
def gemini_setup(monkeypatch):
    cfg = SimpleNamespace(
        ENABLE_IMAGE_GENERATION=True,
        IMAGE_GENERATION_ENGINE="gemini",
        IMAGE_GENERATION_MODEL="",
        IMAGE_SIZE="",
        IMAGE_ASPECT_RATIO="",
        IMAGE_RESOLUTION="",
        ENABLE_IMAGE_GENERATION_SHARED_KEY=False,
        IMAGES_OPENAI_API_BASE_URL="",
        IMAGES_OPENAI_API_KEY="",
        IMAGES_OPENAI_API_FORCE_MODE=False,
        IMAGES_GEMINI_API_BASE_URL="",
        IMAGES_GEMINI_API_KEY="",
        IMAGES_GEMINI_API_FORCE_MODE=False,
        IMAGES_GROK_API_BASE_URL="",
        IMAGES_GROK_API_KEY="",
        IMAGE_MODEL_FILTER_REGEX="",
    )
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config=cfg)))
    user = SimpleNamespace(id="user-1", role="admin")

    monkeypatch.setattr(images_router, "_image_runs", {})
    monkeypatch.setattr(
        images_router.openai_router,
        "_get_openai_user_config",
        lambda _user: ([], [], {}),
    )
    monkeypatch.setattr(
        images_router.gemini_router,
        "_get_gemini_user_config",
        lambda _user: (
            ["https://generativelanguage.googleapis.com/v1beta"],
            ["gemini-key"],
            {"0": {"remark": "Gemini"}},
        ),
    )
    monkeypatch.setattr(
        images_router.grok_router,
        "_get_grok_user_config",
        lambda _user: ([], [], {}),
    )

    async def fake_discover(_request, _user, engine, source):
        if engine != "gemini":
            return []
        return [
            images_router._build_image_model_entry(
                model_id=MODEL_ID,
                name=MODEL_ID,
                generation_mode="gemini_generate_content_image",
                detection_method="metadata",
                supports_background=False,
                supports_batch=False,
                size_mode="aspect_ratio",
                text_output_supported=True,
                source=source,
            )
        ]

    monkeypatch.setattr(
        images_router, "_discover_image_models_for_source", fake_discover
    )

    calls: list[dict] = []
    failing: set[int] = set()

    async def fake_generate_content(_request, _user, **kwargs):
        index = len(calls)
        calls.append(kwargs)
        await asyncio.sleep(0)
        if index in failing:
            raise HTTPException(status_code=502, detail=f"upstream failed {index}")
        return [{"url": f"/api/v1/files/gemini-{index}"}]

    monkeypatch.setattr(
        images_router, "_generate_via_gemini_generate_content", fake_generate_content
    )

    source = images_router._list_image_provider_sources(
        request, user, "gemini", context="runtime", credential_source="auto"
    )[0]
    model = images_router._build_image_model_selection_key(MODEL_ID, source)
    return SimpleNamespace(
        request=request, user=user, model=model, calls=calls, failing=failing
    )


def _generate(setup, **form):
    return asyncio.run(
        images_router.image_generations(
            setup.request,
            images_router.GenerateImageForm(prompt="draw a cat", model=setup.model, **form),
            user=setup.user,
        )
    )


def test_studio_count_asks_gemini_once_per_picture(gemini_setup):
    result = _generate(gemini_setup, n=3, aspect_ratio="3:4")

    assert [image["url"] for image in result] == [
        "/api/v1/files/gemini-0",
        "/api/v1/files/gemini-1",
        "/api/v1/files/gemini-2",
    ]
    assert len(gemini_setup.calls) == 3
    assert all(call["aspect_ratio"] == "3:4" for call in gemini_setup.calls)


def test_count_is_capped_at_four(gemini_setup):
    assert len(_generate(gemini_setup, n=9)) == 4


def test_each_picture_keeps_the_reference_images(gemini_setup):
    refs = ["/api/v1/files/a/content", "/api/v1/files/b/content"]
    result = _generate(gemini_setup, n=2, image_urls=refs)

    assert len(result) == 2
    assert [call["image_urls"] for call in gemini_setup.calls] == [refs, refs]
    assert [call["image_url"] for call in gemini_setup.calls] == [refs[0], refs[0]]


def test_a_single_picture_is_one_plain_call(gemini_setup):
    assert _generate(gemini_setup, n=1) == [{"url": "/api/v1/files/gemini-0"}]
    assert len(gemini_setup.calls) == 1


def test_the_chat_keeps_its_single_picture(gemini_setup):
    # The chat's image panel hides 张数 for supports_batch=False models.
    assert len(_generate(gemini_setup, n=3, chat_generation=True)) == 1
    assert len(gemini_setup.calls) == 1


def test_a_failed_call_keeps_the_drawn_pictures(gemini_setup):
    gemini_setup.failing.add(1)
    with pytest.raises(images_router.ImagePartialBatchError) as exc:
        _generate(gemini_setup, n=3)

    assert exc.value.requested_n == 3
    assert [image["url"] for image in exc.value.images] == [
        "/api/v1/files/gemini-0",
        "/api/v1/files/gemini-2",
    ]
    assert [failure["index"] for failure in exc.value.failures] == [1]
    # Callers that caught the old name still catch it.
    assert images_router.OpenAIImagePartialBatchError is images_router.ImagePartialBatchError


def test_the_studio_receives_the_drawn_pictures_of_a_partial_batch(gemini_setup):
    gemini_setup.failing.add(0)
    result = _generate(gemini_setup, n=3, client_request_id="run-partial")

    assert [image["url"] for image in result] == [
        "/api/v1/files/gemini-1",
        "/api/v1/files/gemini-2",
    ]


def test_every_call_failing_raises_the_first_error(gemini_setup):
    gemini_setup.failing.update({0, 1})
    with pytest.raises(HTTPException) as exc:
        _generate(gemini_setup, n=2)
    assert exc.value.status_code == 502
