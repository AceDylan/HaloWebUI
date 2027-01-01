"""What an attempt says about the work: which ones count as failed (闯关的「回血」)."""
import pytest


@pytest.mark.parametrize("outcome,meta,failed", [
    ("completed", {}, False),
    (None, {"runner_phase": "running"}, False),
    ("crashed", {}, True),
    ("timed_out", None, True),
    ("gave_up", {}, True),
    ("blocked", {}, False),  # a question to the user
    ("blocked", {"runner_phase": "question"}, False),
    ("review_requested", {}, False),
    ("rate_limited", {}, False),
    ("reclaimed", {"runner_phase": "stopped"}, False),
    ("blocked", {"runner_phase": "quota_hold", "fail_kind": "quota"}, False),
    ("blocked", {"runner_phase": "failed"}, True),  # codex / claude ended with an error of the task
    ("blocked", {"runner_phase": "failed", "fail_kind": "quota"}, False),
    ("blocked", {"runner_phase": "failed", "fail_kind": "auth"}, False),
    ("crashed", {"fail_kind": "missing"}, False),
    ("blocked", {"runner_phase": "failed", "session_lost": True}, False),
])
def test_which_attempts_failed_at_their_work(pkg, outcome, meta, failed):
    assert pkg.teams.run_failed(outcome, meta) is failed
