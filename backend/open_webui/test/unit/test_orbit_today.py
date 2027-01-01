"""The real things of 今日三件事, counted from what the features keep (utils/orbit_today.py)."""

import os
import sys
import tempfile
import time
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="halo-orbit-today-test-"))
os.environ.setdefault("DATA_DIR", str(_TMP))
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP}/webui.db")
os.environ.setdefault("WEBUI_SECRET_KEY", "orbit-today-test-secret")
os.environ.setdefault("HALO_RUNTIME_MIGRATION_DONE", "true")

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import pytest  # noqa: E402

import open_webui.config  # noqa: E402,F401  (runs the Alembic migrations)
from open_webui.internal.db import get_db  # noqa: E402
from open_webui.models.chats import Chat, ChatMessage  # noqa: E402
from open_webui.models.image_studio import ImageStudioItem  # noqa: E402
from open_webui.utils import orbit_today, runner_voyages  # noqa: E402

NOW = int(time.time())
SINCE = NOW - 3600
WEEKS_AGO = NOW - 30 * 86400


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    orbit_today._cache.clear()
    monkeypatch.setattr(runner_voyages, "listing", lambda: [
        {"id": "a", "agent": "codex", "at": SINCE - 100, "duration_s": 500},
        {"id": "b", "agent": "codex", "at": SINCE - 900, "duration_s": 500},
    ])


def chat(*messages):
    return {"history": {"messages": {str(i): m for i, m in enumerate(messages)}}}


def user(at=NOW, **more):
    return {"role": "user", "timestamp": at, **more}


def reply(at=NOW, **more):
    return {"role": "assistant", "timestamp": at, "done": True, **more}


def test_a_chat_tells_what_was_done_in_it_today():
    found = orbit_today.count_chat(
        chat(
            user(files=[{"id": "f"}]),
            user(SINCE - 5, files=[{"id": "yesterday"}]),
            user(hermes_notice={"runner": "codex"}, files=[{"id": "report"}]),
            user(imageReferences=[{"id": "p"}]),
            reply(answer_desk={"id": 1}),
            reply(answer_desk={"id": 2}, done=False),
            reply(discussion_room={"id": 1}),
            reply(liveVoice=True),
            reply(NOW * 1000, liveVoice=True),
        ),
        NOW,
        SINCE,
    )
    assert found == {"paper": 1, "redraw": 1, "ask": 1, "discuss": 1, "voice": 2, "old": 0}


def test_an_old_chat_counts_when_it_is_asked_in_again_not_when_a_report_lands_there():
    assert orbit_today.count_chat(chat(user()), WEEKS_AGO, SINCE)["old"] == 1
    assert orbit_today.count_chat(chat(user(), user()), WEEKS_AGO, SINCE)["old"] == 1
    assert orbit_today.count_chat(chat(user(hermes_notice={"runner": "codex"}), reply()), WEEKS_AGO, SINCE)["old"] == 0
    for odd in (None, {}, {"history": None}, {"history": {"messages": [1]}}, chat({"role": "user", "timestamp": "x"})):
        assert set(orbit_today.count_chat(odd, WEEKS_AGO, SINCE).values()) == {0}


def test_counts_read_the_own_records_of_one_user_and_hide_tasks_from_others():
    def picture(id_, kind, at=NOW, who="alice", **data):
        return ImageStudioItem(id=id_, user_id=who, kind=kind, data={"id": id_, **data}, created_at=at, updated_at=at)

    with get_db() as db:
        db.add_all([
            picture("g1", "gallery"),
            picture("g2", "gallery", at=SINCE - 10),
            picture("g3", "gallery", who="bob"),
            picture("h1", "history", parameters={"references": [{"url": "x"}]}),
            picture("h2", "history", parameters={"references": []}),
            Chat(id="c1", user_id="alice", title="t", chat=chat(user(files=[1])), created_at=NOW, updated_at=NOW),
            Chat(id="c2", user_id="bob", title="t", chat=chat(user(files=[1])), created_at=NOW, updated_at=NOW),
        ])
        db.commit()
    found = orbit_today.counts("alice", SINCE, voyages=True)
    # a task that began before midnight and ended after it is today's
    assert found == {"redraw": 1, "draw": 1, "ask": 0, "discuss": 0, "task": 1, "paper": 1, "voice": 0, "old": 0}
    assert orbit_today.counts("bob", SINCE, voyages=False)["task"] == 0
    # asked for a whole month, it looks at a day
    orbit_today._cache.clear()
    assert orbit_today.counts("alice", 0, voyages=True)["task"] == 2


def test_totals_read_what_the_features_keep_for_this_user_only():
    import uuid

    from open_webui.models.agent_teams import AgentTeam
    from open_webui.models.files import File

    me, other = "orbit-totals-me", "orbit-totals-other"
    noon = (NOW // 86400 - 3) * 86400 + 12 * 3600
    with get_db() as db:
        for i, (who, at, meta) in enumerate([
            (me, noon, {"answer_desk": {"id": 1}}),
            (me, noon + 86400, {"auto_route": {"to": "chat"}, "tags": ["x"]}),
            (me, noon + 86400 + 60, None),
            (me, noon - 9 * 86400, {"discussion_room": {"id": 2}, "video_task": {"id": 3}}),
            (other, noon, {"answer_desk": {"id": 1}}),
        ]):
            db.add(Chat(id=f"orbit-totals-{i}", user_id=who, title="t", chat={}, meta=meta, created_at=at, updated_at=at))
        for i, (who, kind) in enumerate([(me, "gallery"), (me, "history"), (other, "gallery")]):
            db.add(ImageStudioItem(id=f"orbit-totals-{i}", user_id=who, kind=kind, data={}, created_at=NOW, updated_at=NOW))
        db.add(File(id=str(uuid.uuid4()), user_id=me, filename="a.txt", path="", meta={}, data={}, created_at=NOW, updated_at=NOW))
        for i, done in enumerate([NOW, None]):
            db.add(AgentTeam(id=f"orbit-totals-{i}", user_id=me, title="t", goal="g", status="running", phase="p", board="b", created_at=NOW, updated_at=NOW, finished_at=done))
        for i, (who, role, model) in enumerate([
            (me, "assistant", "gpt-chat"), (me, "assistant", "gpt-chat"), (me, "assistant", "modelref::x::claude-chat"),
            (me, "user", "gpt-chat"), (me, "assistant", None), (other, "assistant", "gpt-chat"),
        ]):
            db.add(ChatMessage(id=f"orbit-totals-{i}", chat_id="c", user_id=who, role=role, model=model, created_at=NOW, updated_at=NOW))
        db.commit()
    found = orbit_today.totals(me, 480)
    assert {k: v for k, v in found.items() if k != "age"} == {
        "chats": 4, "days": 3, "streak": 2, "pictures": 1, "files": 1, "teams": 1,
        "asks": 1, "discussions": 1, "films": 1, "autos": 1,
        "models": {"gpt-chat": 2, "modelref::x::claude-chat": 1},
    }
    assert found["age"] in (11, 12)
    nobody = orbit_today.totals("orbit-totals-nobody", 0)
    assert nobody["chats"] == 0 and nobody["models"] == {}


def test_the_longest_row_of_days():
    assert orbit_today.longest_streak(set()) == 0
    assert orbit_today.longest_streak({5, 1, 2, 3, 9, 10}) == 3
