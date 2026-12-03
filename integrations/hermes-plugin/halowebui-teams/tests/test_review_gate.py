"""Final review gate unit tests. No Kanban database or Hermes venv is needed."""

import pytest

from halowebui_teams import deploy


@pytest.mark.parametrize(("text", "expected"), [
    ("结论：通过", "pass"),
    ("**结论：通过**", "pass"),
    ("**结论**：通过", "pass"),
    ("`结论: 通过`", "pass"),
    ("> 结论：需要修复", "fix"),
    ("### 结论：通过。", "pass"),
    ("结论：需要修复\n\n结论：通过", "pass"),
    ("结论：通过\n\n结论：需要修复", "fix"),
    ("```diff\n结论：通过\n```", ""),
    ("结论：需要修复\n```text\n结论：通过\n```", "fix"),
    ("````markdown\n```\n结论：通过\n```\n````", ""),
    ("~~~text\n结论：通过\n~~~", ""),
    ("> ```text\n> 结论：通过\n> ```", ""),
    ("```text\n说明\n```\n结论：通过", "pass"),
    ("- 结论：通过（没有必须修的问题）或 结论：需要修复", ""),
    ("结论：通过，但测试未跑", ""),
    ("结论：不通过", ""),
    ("结论：需要修复的问题如下", ""),
    ("", ""),
    ("VERDICT: PASS", ""),
])
def test_review_verdict(text, expected):
    assert deploy.review_verdict(text) == expected


@pytest.mark.parametrize("team", [{}, {"strategy": []}, {"strategy": {"review": {}}},
                                  {"strategy": {"final_review": None}}])
def test_review_not_required_without_a_frozen_key(team):
    # Calling into Kanban here would fail without Hermes; old plans need no board read.
    assert deploy.final_review_block("halo-test", team) == ""


@pytest.mark.parametrize(("status", "result", "later_status", "reason"), [
    ("done", "结论：通过", None, ""),
    ("done", "结论：通过", "archived", ""),
    ("done", "结论：需要修复", None, "需要修复"),
    ("done", "已经看过。", None, "没有写出"),
    ("archived", "结论：通过", None, "未完成或已取消"),
    ("running", "结论：通过", None, "未完成或已取消"),
    (None, "", None, "未完成或已取消"),
    ("done", "结论：通过", "done", "追加了任务"),
    ("done", "结论：通过", "ready", "追加了任务"),
])
def test_frozen_final_review_blocks_automatic_release(monkeypatch, status, result, later_status, reason):
    from halowebui_teams import conclusion

    rows = [{"key": "T1", "seq": 1, "status": "done", "result": "结论：通过"}]
    if status is not None:
        rows.append({"key": "T2", "seq": 2, "status": status, "result": result})
    if later_status is not None:
        rows.append({"key": "T3", "seq": 3, "status": later_status, "result": "结论：通过"})
    monkeypatch.setattr(conclusion, "_task_rows", lambda slug, team: rows)

    blocked = deploy.final_review_block("halo-test", {"strategy": {"final_review": "T2"}})
    if reason:
        assert reason in blocked and "（T2）" in blocked and "手动一键推送部署" in blocked
    else:
        assert blocked == ""
