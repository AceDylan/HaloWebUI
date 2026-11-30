"""The history's type filter (GET /api/v1/chats/?kind=): one kind of work at a time — 精答, 讨论,
协作, 生图, 视频 — read on the server from every folder and the pinned chats too, by the same marks the
rows carry (utils/chat_kinds), still without archived chats or the runs' own chats, a page at a
time. Without ``kind`` the list is what it always was."""

import asyncio
import pathlib
import sys
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.models import chats as chats_model  # noqa: E402
from open_webui.models.agent_teams import AgentTeam  # noqa: E402
from open_webui.models.chats import Chat, Chats  # noqa: E402
from open_webui.models.image_studio import ImageStudioItem  # noqa: E402
from open_webui.routers.chats import get_session_user_chat_list  # noqa: E402
from open_webui.utils import chat_kinds as kinds_mod  # noqa: E402
from open_webui.utils import mode_dispatch  # noqa: E402

USER = "u1"


@pytest.fixture
def session(monkeypatch):
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    for model in (Chat, AgentTeam, ImageStudioItem):
        model.__table__.create(engine)
    maker = sessionmaker(bind=engine)

    @contextmanager
    def get_db():
        with maker() as db:
            yield db

    monkeypatch.setattr(kinds_mod, "get_db", get_db)
    monkeypatch.setattr(chats_model, "get_db", get_db)
    # marking older runs is tested on its own; here the list reads what is in the table
    monkeypatch.setattr(mode_dispatch, "backfill", lambda user_id: 0)
    return maker


def _chat(db, chat_id, *, updated_at=1, user=USER, meta=None, pinned=False, archived=False, folder=None):
    db.add(
        Chat(
            id=chat_id,
            user_id=user,
            title=chat_id,
            chat={},
            meta=meta or {},
            created_at=1,
            updated_at=updated_at,
            archived=archived,
            pinned=pinned,
            folder_id=folder,
        )
    )


def _team(db, team_id, chat_id, user=USER):
    db.add(
        AgentTeam(
            id=team_id, user_id=user, chat_id=chat_id, title="t", goal="g",
            status="done", phase="done", created_at=1, updated_at=1,
        )
    )


def _studio(db, item_id, kind, chat_id, user=USER):
    db.add(ImageStudioItem(id=item_id, user_id=user, kind=kind, data={"chatId": chat_id}, created_at=1, updated_at=1))


def _list(**params):
    params.setdefault("page", None)
    params.setdefault("include_folders", False)
    params.setdefault("kind", None)
    return asyncio.run(get_session_user_chat_list(user=SimpleNamespace(id=USER), **params))


@pytest.fixture
def history(session):
    """One chat of every mark, a few that must never show under a filter, and the same marks on
    another account."""
    with session() as db:
        _chat(db, "plain", updated_at=100)
        _chat(db, "ask", updated_at=99, meta={"answer_desk": {}}, folder="f1")
        _chat(db, "asked", updated_at=98, meta={"mode_dispatch": ["answer"]}, pinned=True)
        _chat(db, "auto_ask", updated_at=97, meta={"auto_route": {"mode": "answer"}})
        _chat(db, "talk", updated_at=96, meta={"discussion_room": {}})
        # handed to both: the row says 讨论, so it is under 讨论 only
        _chat(db, "talked", updated_at=95, meta={"mode_dispatch": ["answer", "discuss"]})
        _chat(db, "auto_talk", updated_at=94, meta={"auto_route": {"mode": "discuss"}})
        _chat(db, "team", updated_at=93, folder="f2")
        _chat(db, "auto_team", updated_at=92, meta={"auto_route": {"mode": "team"}, "mode_dispatch": ["answer"]})
        # a discussion and a team worked in it: 讨论 wins, as on its row
        _chat(db, "talk_team", updated_at=91, meta={"discussion_room": {}})
        _chat(db, "pics", updated_at=90, pinned=True)
        # made images, then handed a message to 精答: 精答 wins
        _chat(db, "pics_asked", updated_at=89, meta={"mode_dispatch": ["answer"]})
        _chat(db, "brief", updated_at=88, meta={"video_studio": True})
        _chat(db, "made", updated_at=87)
        # handed to Hermes / routed without a mode: no 精答 / 讨论 / 协作 mark
        _chat(db, "to_hermes", updated_at=86, meta={"auto_route": {"mode": "hermes"}})
        _chat(db, "auto_only", updated_at=85, meta={"auto_route": {"mode": None}})
        # never listed: archived, and a 精答 run's own chat (its source chat stands for it)
        _chat(db, "ask_archived", updated_at=84, meta={"answer_desk": {}}, archived=True)
        _chat(db, "ask_run", updated_at=83, meta={"answer_desk": {}, "dispatched_from": "asked"})
        _chat(db, "theirs", updated_at=82, user="u2", meta={"answer_desk": {}})
        _team(db, "t1", "team")
        _team(db, "t2", "talk_team")
        _team(db, "t3", "plain", user="u2")
        _studio(db, "gallery_chat_r1_0", "gallery", "pics")
        _studio(db, "gallery_chat_r2_0", "gallery", "pics_asked")
        _studio(db, "gallery_manual", "gallery", "plain")  # made in the studio, not a chat
        _studio(db, "video_1", "video", "made")
        _studio(db, "video_2", "video", "plain", user="u2")
        db.commit()
    return session


EXPECTED = {
    "answer": ["ask", "asked", "auto_ask", "pics_asked"],
    "discuss": ["talk", "talked", "auto_talk", "talk_team"],
    "team": ["team", "auto_team"],
    "image": ["pics"],
    "video": ["brief", "made"],
}


@pytest.mark.parametrize("kind", sorted(EXPECTED))
def test_each_filter_lists_the_chats_marked_that_way(history, kind):
    rows = _list(page=1, kind=kind)

    assert [row.id for row in rows] == EXPECTED[kind]  # newest first
    # the same marks the rows carry: never a chat whose row says something else
    assert all(row.kind in kinds_mod.KIND_GROUPS[kind] for row in rows)
    assert sorted(kinds_mod.chat_ids_of_kind(USER, kind)) == sorted(
        EXPECTED[kind] + (["ask_archived", "ask_run"] if kind == "answer" else [])
    )


def test_a_filter_reaches_into_folders_and_pinned_chats(history):
    rows = {row.id: row for row in _list(page=1, kind="answer")}

    assert rows["ask"].folder_id == "f1"  # in a folder, though the plain list leaves folders out
    assert "asked" in rows  # pinned
    assert "pics" in {row.id for row in _list(page=1, kind="image")}  # pinned
    assert "team" in {row.id for row in _list(page=1, kind="team")}  # in a folder


def test_a_filter_leaves_out_archived_chats_runs_and_other_accounts(history):
    listed = {row.id for kind in EXPECTED for row in _list(page=1, kind=kind)}

    assert not {"ask_archived", "ask_run", "theirs"} & listed
    # no mark of 精答 / 讨论 / 协作 / 生图 / 视频: under no filter
    assert not {"plain", "to_hermes", "auto_only"} & listed


def test_a_filter_pages_like_the_list_even_past_a_chunk(session, monkeypatch):
    # small chunks so that 130 chats cross many of them, in the marks and in the list
    monkeypatch.setattr(kinds_mod, "ID_CHUNK", 7)
    monkeypatch.setattr(chats_model, "CHAT_ID_CHUNK", 7)
    with session() as db:
        for index in range(130):
            _chat(
                db,
                f"ask{index:03d}",
                updated_at=1_000 + index,
                meta={"answer_desk": {}},
                pinned=index % 10 == 0,
                folder="f1" if index % 3 == 0 else None,
            )
        _chat(db, "tie_a", updated_at=500, meta={"answer_desk": {}})
        _chat(db, "tie_b", updated_at=500, meta={"answer_desk": {}})
        for index in range(20):
            _chat(db, f"plain{index:02d}", updated_at=2_000 + index)
        db.commit()

    pages = [_list(page=page, kind="answer") for page in (1, 2, 3, 4)]

    assert [len(page) for page in pages] == [60, 60, 12, 0]
    ids = [row.id for page in pages for row in page]
    assert ids[:3] == ["ask129", "ask128", "ask127"]
    assert ids[-2:] == ["tie_b", "tie_a"]  # same time: the same order every time
    assert len(ids) == len(set(ids)) == 132
    assert [row.id for row in _list(kind="answer")] == ids  # no page: all of them


def test_without_a_kind_the_list_is_unchanged(history):
    plain = _list(page=1)
    assert [row.id for row in plain] == [
        "plain", "auto_ask", "talk", "talked", "auto_talk", "auto_team", "talk_team",
        "pics_asked", "brief", "made", "to_hermes", "auto_only",
    ]  # no pinned, no folders, no archived, no runs
    assert {row.id: row.kind for row in plain}["talk_team"] == "discuss"
    direct = Chats.get_chat_title_id_list_by_user_id(USER, skip=0, limit=60)
    assert [row.id for row in plain] == [row.id for row in direct]
    assert [row.id for row in _list()] == [row.id for row in plain]  # no page: the same here

    with_folders = [row.id for row in _list(page=1, include_folders=True)]
    assert "ask" in with_folders and "team" in with_folders
    assert "asked" not in with_folders and "pics" not in with_folders  # pinned: their own section


def test_nothing_for_an_empty_or_unknown_kind(history):
    assert kinds_mod.chat_ids_of_kind(USER, "auto") == []
    assert kinds_mod.chat_ids_of_kind(USER, "nope") == []
    assert Chats.get_chat_title_id_list_by_user_id(USER, chat_ids=[]) == []
    assert kinds_mod.chat_ids_of_kind("nobody", "video") == []


def test_a_kind_without_chats_lists_nothing_rather_than_everything(session):
    with session() as db:
        _chat(db, "plain")
        db.commit()

    assert _list(page=1, kind="video") == []
    assert [row.id for row in _list(page=1)] == ["plain"]


def test_no_rows_when_the_lookup_fails(history, monkeypatch):
    @contextmanager
    def broken():
        raise RuntimeError("db down")
        yield

    monkeypatch.setattr(kinds_mod, "get_db", broken)
    assert kinds_mod.chat_ids_of_kind(USER, "answer") == []
