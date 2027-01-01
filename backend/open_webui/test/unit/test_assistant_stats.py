"""Read-only usage stats for custom assistants (utils/assistant_stats.py & /assistant-library/stats)."""

import os
import sys
import tempfile
import time
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="halo-assistant-stats-test-"))
os.environ.setdefault("DATA_DIR", str(_TMP))
os.environ.setdefault("DATABASE_URL", f"sqlite:///{_TMP}/webui.db")
os.environ.setdefault("WEBUI_SECRET_KEY", "assistant-stats-test-secret")
os.environ.setdefault("HALO_RUNTIME_MIGRATION_DONE", "true")

BACKEND_DIR = Path(__file__).resolve().parents[3]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import pytest  # noqa: E402

import open_webui.config  # noqa: E402,F401
from open_webui.internal.db import get_db  # noqa: E402
from open_webui.models.chats import Chat  # noqa: E402
from open_webui.models.models import Model  # noqa: E402
from open_webui.utils import assistant_stats  # noqa: E402

USER_A = "assistant-stats-user-a"
USER_B = "assistant-stats-user-b"
NOW = int(time.time())


@pytest.fixture(autouse=True)
def clean_records():
    assistant_stats.clear_cache()
    with get_db() as db:
        db.query(Chat).filter(Chat.user_id.in_([USER_A, USER_B])).delete(synchronize_session=False)
        db.query(Model).filter(Model.id.like("asst-stats-%")).delete(synchronize_session=False)
        db.commit()
    yield
    assistant_stats.clear_cache()


def _add_model(db, mid: str, base: str | None = "gpt-chat"):
    db.add(
        Model(
            id=mid,
            user_id=USER_A,
            base_model_id=base,
            name=mid,
            params={},
            meta={},
            is_active=True,
            created_at=NOW - 1000,
            updated_at=NOW - 1000,
        )
    )


def _add_chat(db, cid: str, uid: str, data: dict, updated_at: int):
    db.add(
        Chat(
            id=cid,
            user_id=uid,
            title=cid,
            chat=data,
            meta={},
            created_at=updated_at - 60,
            updated_at=updated_at,
        )
    )


def test_assistant_stats_counts_chat_answer_discuss_without_double_counting():
    with get_db() as db:
        _add_model(db, "asst-stats-1", base="gpt-chat")
        _add_model(db, "asst-stats-2", base="gpt-chat")
        _add_model(db, "asst-stats-base", base=None)  # base model, not a custom assistant

        # 1. Ordinary chat using asst-stats-1 and base model
        _add_chat(
            db,
            "asst-stats-c1",
            USER_A,
            {"models": ["asst-stats-1", "asst-stats-base"], "history": {"messages": {}}},
            NOW - 500,
        )
        # 2. AnswerDesk chat where both chat.models and answerDesk reference asst-stats-1 (count once as answer)
        _add_chat(
            db,
            "asst-stats-c2",
            USER_A,
            {
                "models": ["asst-stats-1"],
                "answerDesk": {"assistantId": "asst-stats-1"},
                "history": {
                    "messages": {
                        "m1": {"role": "assistant", "answer_desk": {"assistant": {"id": "asst-stats-1"}}}
                    }
                },
            },
            NOW - 100,
        )
        # 3. DiscussionRoom chat referencing asst-stats-1 and asst-stats-2
        _add_chat(
            db,
            "asst-stats-c3",
            USER_A,
            {
                "models": [],
                "discussionRoom": {
                    "seats": [
                        {"assistantId": "asst-stats-1"},
                        {"model": "asst-stats-2"},
                    ]
                },
                "history": {"messages": {}},
            },
            NOW - 200,
        )
        # 4. Another user's chat must not leak into USER_A
        _add_chat(
            db,
            "asst-stats-c4",
            USER_B,
            {"models": ["asst-stats-2"], "history": {"messages": {}}},
            NOW - 50,
        )
        db.commit()

    stats_a = assistant_stats.assistant_stats(USER_A)
    assert "asst-stats-base" not in stats_a
    assert stats_a["asst-stats-1"] == {
        "chat_uses": 1,
        "answer_uses": 1,
        "discuss_uses": 1,
        "total_uses": 3,
        "last_used_at": NOW - 100,
    }
    assert stats_a["asst-stats-2"] == {
        "chat_uses": 0,
        "answer_uses": 0,
        "discuss_uses": 1,
        "total_uses": 1,
        "last_used_at": NOW - 200,
    }

    stats_b = assistant_stats.assistant_stats(USER_B)
    assert stats_b["asst-stats-2"]["chat_uses"] == 1
    assert "asst-stats-1" not in stats_b
