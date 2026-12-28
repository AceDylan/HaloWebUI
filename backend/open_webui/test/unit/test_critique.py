"""挑毛病 (utils/critique.py): who looks at an answer, and what they are told."""

import pathlib
import sys

_BACKEND_DIR = pathlib.Path(__file__).resolve().parents[3]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from open_webui.utils import critique  # noqa: E402
from open_webui.utils import discussion_room as room  # noqa: E402


def _base(name, family=""):
    return {"id": f"id-{name}", "name": name, "profile": {"family": family} if family else {}}


def test_reviewers_are_other_families_than_the_one_that_wrote_it():
    bases = [_base("gpt-5"), _base("gpt-5-mini"), _base("claude-opus"), _base("claude-haiku"), _base("gemini-pro")]
    assert [b["name"] for b in critique.reviewers(bases, written_by="gpt-5")] == ["claude-opus", "gemini-pro"]
    assert [b["name"] for b in critique.reviewers(bases, written_by="claude-opus")] == ["gpt-5", "gemini-pro"]
    # nobody known wrote it: still two different families, in the user's order
    assert [b["name"] for b in critique.reviewers(bases)] == ["gpt-5", "claude-opus"]


def test_reviewers_fall_back_when_there_are_not_enough_families():
    two = [_base("gpt-5"), _base("gpt-5-mini")]
    assert [b["name"] for b in critique.reviewers(two, written_by="gpt-5", writer_id="id-gpt-5")] == ["gpt-5", "gpt-5-mini"]
    one_other = [_base("gpt-5"), _base("claude-opus"), _base("claude-haiku")]
    # the other family's second model before the one that wrote it
    assert [b["name"] for b in critique.reviewers(one_other, written_by="gpt-5")] == ["claude-opus", "gpt-5"]


def test_target_is_what_the_user_reads():
    content = (
        '<details type="reasoning" done="true"><summary>想</summary>\n> 秘密推理\n</details>\n'
        "用 Postgres。\n\n<details><summary>备选</summary>SQLite 也行</details>\n\n````html\n<div>卡片</div>\n````\n"
    )
    text = critique.plain_target("说明" * 60 + content)
    assert "秘密推理" not in text and "<div>" not in text
    assert "用 Postgres。" in text and "SQLite 也行" in text
    assert critique.plain_target(None) == ""


def _ask():
    return {
        "question": "该用哪个数据库？",
        "lang": "zh",
        "mode": room.CRITIQUE,
        "critique": {"text": "用 SQLite，它支持多写。", "model": "gpt-5", "messageId": "r1"},
        "seats": [{"id": "s1", "name": "claude", "label": "claude"}],
        "turns": [{"seat": "s1", "round": 1, "status": "done", "content": "1. 「支持多写」是错的"}],
    }


def test_reviewers_only_look_for_what_changes_the_result():
    ask = _ask()
    setup = {"mode": "compare", "seats": ask["seats"]}
    messages = room.build_turn_messages(ask=ask, seat=ask["seats"][0], setup=setup, round_index=1, history=[])
    system, user = messages[0]["content"], messages[1]["content"]
    assert "Do not write your own version" in system and "wording, style" in system
    assert "没有发现会影响结果的问题" in system  # 「没有问题」 is an answer
    assert "用 SQLite，它支持多写。" in user and "该用哪个数据库？" in user


def test_the_moderator_merges_under_three_fixed_headings():
    ask = _ask()
    system, user = (m["content"] for m in room.build_conclusion_messages(ask=ask, setup={"mode": "compare", "seats": ask["seats"]}, history=[]))
    assert [h for h in ("## 哪里错了", "## 漏了什么", "## 可以不管") if h in system] == ["## 哪里错了", "## 漏了什么", "## 可以不管"]
    assert "「支持多写」是错的" in user and "用 SQLite，它支持多写。" in user


def test_it_is_not_one_of_the_formats_offered():
    assert room.CRITIQUE not in room.MODES and room.CRITIQUE not in room.PLAN_MODE_GUIDE
    assert room.mode_spec(room.CRITIQUE)["label"] == "挑毛病" and room.mode_spec("nope") is room.MODES["roundtable"]
