"""What a member asks, as options to tap (asks.py). The same cases as src/lib/utils/run-questions.test.ts."""

import pytest

from halowebui_teams import asks, teams


@pytest.mark.parametrize("asked", [
    "你想写哪个季节？A. 春天 B. 夏天 C. 冬天（推荐）。等待用户明确选择后再写四句短诗。",
    "你想写哪个季节？A. 春天；B. 夏天；C. 冬天（推荐）。收到明确选择后再写。",
    "QUESTION: 你想写哪个季节？A. 春天；B. 夏天；C. 冬天（推荐）",
    "你想写哪个季节？\nA、春天，B、夏天，C、冬天（推荐）",
    "QUESTION:\n1. 你想写哪个季节？\n   - A. 春天\n   - B. 夏天\n   - C. 冬天（推荐）",
])
def test_options_can_be_tapped(asked):
    [question] = asks.questions(asked)
    assert question["text"] == "你想写哪个季节？"
    assert [(o["key"], o["title"], o["on"]) for o in question["options"]] == [
        ("A", "春天", False), ("B", "夏天", False), ("C", "冬天", True)]


@pytest.mark.parametrize("asked", [
    "方案 A. 已经试过，不行",
    "要用 B. 还是 C. 方案？",
    "A. 春天 B. 夏天",
    "1. 季节？A. 春 B. 夏 2. 体裁？A. 诗 B. 词",
    "选哪个？A. " + "很长" * 30 + " B. 短",
])
def test_other_words_with_letters_are_typed(asked):
    assert asks.questions(asked) == []


def test_a_question_keeps_its_lines_and_other_reasons_stay_short():
    said = "1. 哪个？\n   - A. 甲\n   - B. 乙\n" + "说明" * 200
    asked = f"QUESTION:\n{said}"
    assert teams._kind_text("blocked", {"kind": "needs_input", "reason": asked}, 1) == said
    assert "\n" not in teams._kind_text("blocked", {"kind": "capability", "reason": asked}, 1)

    class Task:
        status, last_failure_error = "blocked", None
        block_kind = "needs_input"

    assert teams._block_reason(Task, {"payload": {"reason": asked}}) == said
    Task.block_kind = "capability"
    assert "\n" not in teams._block_reason(Task, {"payload": {"reason": asked}})
