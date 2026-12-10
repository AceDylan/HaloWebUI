import asyncio
import pathlib
import sys
from types import SimpleNamespace

import pytest
from fastapi import Response

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.routers import images as images_router  # noqa: E402
from open_webui.routers.images import (  # noqa: E402
    GenerateImageForm,
    _image_run_key,
    _run_image_generation_once,
)


@pytest.fixture(autouse=True)
def _fresh_runs(monkeypatch):
    monkeypatch.setattr(images_router, "_image_runs", {})


def _user(user_id="u1"):
    return SimpleNamespace(id=user_id)


def test_run_key_needs_an_id_and_belongs_to_the_user():
    assert _image_run_key(_user(), None) is None
    assert _image_run_key(_user(), "  ") is None
    assert _image_run_key(_user(), "a1-b2_c3") == ("u1", "a1-b2_c3")
    # Only a plain token is kept.
    assert _image_run_key(_user(), "x/../y z") == ("u1", "xyz")
    assert _image_run_key(_user("u2"), "a1") != _image_run_key(_user(), "a1")


def test_a_resent_request_joins_the_running_generation():
    # The 10-05 phone case: the browser re-sent the POST while the first one
    # was still generating; the upstream must be called once.
    calls = []

    async def scenario():
        release = asyncio.Event()

        async def start():
            calls.append(1)
            await release.wait()
            return [{"url": "/api/v1/files/f1/content"}]

        key = ("u1", "run-1")
        first = asyncio.ensure_future(_run_image_generation_once(key, start))
        await asyncio.sleep(0)
        second = asyncio.ensure_future(_run_image_generation_once(key, start))
        await asyncio.sleep(0)
        release.set()
        return await first, await second

    first, second = asyncio.run(scenario())
    assert calls == [1]
    assert first == second == [{"url": "/api/v1/files/f1/content"}]


def test_a_dropped_connection_does_not_stop_the_generation_and_a_retry_gets_it():
    calls = []

    async def scenario():
        release = asyncio.Event()

        async def start():
            calls.append(1)
            await release.wait()
            return ["image"]

        key = ("u1", "run-2")
        dropped = asyncio.ensure_future(_run_image_generation_once(key, start))
        await asyncio.sleep(0)
        dropped.cancel()  # the client went away
        await asyncio.sleep(0)
        release.set()
        await asyncio.sleep(0)
        return await _run_image_generation_once(key, start)

    assert asyncio.run(scenario()) == ["image"]
    assert calls == [1]


def test_a_failed_run_reports_its_error_to_the_resend_and_other_ids_run_apart():
    calls = []

    async def scenario():
        async def fail():
            calls.append("fail")
            raise RuntimeError("upstream said no")

        async def succeed():
            calls.append("ok")
            return ["image"]

        with pytest.raises(RuntimeError):
            await _run_image_generation_once(("u1", "bad"), fail)
        with pytest.raises(RuntimeError):
            await _run_image_generation_once(("u1", "bad"), fail)
        return await _run_image_generation_once(("u1", "good"), succeed)

    assert asyncio.run(scenario()) == ["image"]
    assert calls == ["fail", "ok"]


def test_finished_runs_are_forgotten_after_the_keep_window():
    calls = []

    async def scenario():
        async def start():
            calls.append(1)
            return ["image"]

        await _run_image_generation_once(("u1", "old"), start)
        started_at, run = images_router._image_runs[("u1", "old")]
        images_router._image_runs[("u1", "old")] = (
            started_at - images_router._IMAGE_RUN_KEEP_SECONDS - 1,
            run,
        )
        await _run_image_generation_once(("u1", "new"), start)
        assert ("u1", "old") not in images_router._image_runs
        await _run_image_generation_once(("u1", "old"), start)

    asyncio.run(scenario())
    assert calls == [1, 1, 1]


def test_the_route_runs_once_per_client_request_id(monkeypatch):
    calls = []

    async def fake_generations(request, form_data, user):
        calls.append(form_data.prompt)
        return [{"url": "/x"}]

    monkeypatch.setattr(images_router, "_image_generations", fake_generations)

    async def scenario():
        user = _user()
        tagged = GenerateImageForm(prompt="a cat", client_request_id="r1")
        untagged = GenerateImageForm(prompt="a dog")
        await images_router.image_generations(None, tagged, user=user)
        await images_router.image_generations(None, tagged, user=user)
        await images_router.image_generations(None, untagged, user=user)
        await images_router.image_generations(None, untagged, user=user)

    asyncio.run(scenario())
    assert calls == ["a cat", "a dog", "a dog"]


def test_join_only_receipt_never_creates_work_including_for_a_missing_or_foreign_id():
    async def scenario():
        key = ("u1", "r1")
        user = _user()
        missing = {"state": "unknown"}

        async def absent(user_id):
            seen = await images_router.join_image_generation("r1", Response(), user=_user(user_id))
            covers = seen.pop("covers_seconds")
            return seen == missing and 0 <= covers <= images_router._IMAGE_RUN_KEEP_SECONDS

        assert await absent("u1") and not images_router._image_runs
        gate = asyncio.Event()

        async def draw():
            await gate.wait()
            return [{"url": "/owned"}]

        first = asyncio.create_task(_run_image_generation_once(key, draw))
        await asyncio.sleep(0)
        assert await absent("u2")
        assert await images_router.join_image_generation("r/1", Response(), user=user) == missing
        waiting = asyncio.create_task(images_router.join_image_generation("r1", Response(), user=user))
        await asyncio.sleep(0)
        gate.set()
        assert await waiting == {"state": "done", "images": await first}
        response = Response()
        assert await images_router.join_image_generation("r1", response, user=user) == await waiting
        assert response.headers["Cache-Control"] == "private, no-store"
        started_at, run = images_router._image_runs[key]
        images_router._image_runs[key] = (started_at - images_router._IMAGE_RUN_KEEP_SECONDS - 1, run)
        assert await images_router.join_image_generation("r1", response, user=user) == missing
        assert key not in images_router._image_runs

    asyncio.run(scenario())


def test_a_missing_receipt_says_how_far_back_it_proves_the_request_never_arrived(monkeypatch):
    now = images_router.time.monotonic()
    monkeypatch.setattr(images_router, "UVICORN_WORKERS", 1)
    monkeypatch.setattr(images_router, "_IMAGE_RUNS_SINCE", now - 90)
    assert 90 <= images_router._image_runs_cover_seconds() <= 92
    monkeypatch.setattr(images_router, "_IMAGE_RUNS_SINCE", now - 10**6)
    assert images_router._image_runs_cover_seconds() == images_router._IMAGE_RUN_KEEP_SECONDS
    # with several workers another one may hold the run: prove nothing
    monkeypatch.setattr(images_router, "UVICORN_WORKERS", 2)
    assert images_router._image_runs_cover_seconds() == 0
