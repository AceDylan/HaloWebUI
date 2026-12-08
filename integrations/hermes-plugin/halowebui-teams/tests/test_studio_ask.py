"""studio_ask: one text answer by a runner or a Hermes model for a studio flow (video script, image prompt)."""

import os
import stat
import threading
import time

import pytest

MESSAGES = [{"role": "system", "content": "写剧本，回答一个 JSON"}, {"role": "user", "content": "一只猫的短片"}]


def _wait(job, seconds=10):
    deadline = time.time() + seconds
    while job["status"] == "running" and time.time() < deadline:
        time.sleep(0.05)
    return job


def _join_workers(seconds=10):
    """Wait for the jobs' worker threads: one still alive after the test, when its monkeypatched
    runner is undone, would start the real runner script (2026-12-05..08: 23 real codex runs)."""
    for thread in [t for t in threading.enumerate() if t.name.startswith("halo-studio-")]:
        thread.join(seconds)
        assert not thread.is_alive(), thread.name


def _fake_runner(tmp_path, monkeypatch, body):
    script = tmp_path / "fake-run.sh"
    script.write_text("#!/usr/bin/env bash\n"
                      "while [ $# -gt 0 ]; do case \"$1\" in --cwd) cwd=$2; shift 2;; --run-id) rid=$2; shift 2;;"
                      " --task-file) task=$2; shift 2;; *) shift;; esac; done\n" + body)
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("HALO_TEAMS_CODEX_RUNNER", str(script))
    return script


@pytest.fixture
def ask(tmp_path, monkeypatch):
    import halowebui_teams.studio_ask as studio_ask

    monkeypatch.setattr(studio_ask, "SCRATCH_ROOT", tmp_path / "studio")
    studio_ask.JOBS.clear()
    return studio_ask


def test_runner_answer_comes_from_answer_json_and_scratch_is_removed(ask, tmp_path, monkeypatch):
    _fake_runner(tmp_path, monkeypatch,
                 'grep -q "answer.json" "$task" && echo \'{"idea": "猫的剧本"}\' > "$cwd/answer.json"\n')
    job = ask.start("u1", {"via": "runner", "name": "codex", "messages": MESSAGES})
    done = _wait(ask.get("u1", job["id"]))
    assert done["status"] == "done", done
    assert '"猫的剧本"' in done["text"]
    assert done["used"]["runner"] == "codex"
    assert not (tmp_path / "studio" / job["id"]).exists()
    # another owner cannot read it
    assert ask.get("u2", job["id"]) is None


def test_runner_without_answer_reads_result_md_else_fails(ask, tmp_path, monkeypatch):
    runs = tmp_path / "codex-runs"
    monkeypatch.setenv("HALO_TEAMS_CODEX_RUNS_ROOT", str(runs))
    _fake_runner(tmp_path, monkeypatch, f'mkdir -p "{runs}/$rid" && echo \'答案 {{"idea": "x"}}\' > "{runs}/$rid/result.md"\n')
    job = _wait(ask.get("u1", ask.start("u1", {"via": "runner", "name": "codex", "messages": MESSAGES})["id"]))
    assert job["status"] == "done" and '{"idea": "x"}' in job["text"]

    _fake_runner(tmp_path, monkeypatch, "exit 3\n")
    job = _wait(ask.get("u1", ask.start("u1", {"via": "runner", "name": "codex", "messages": MESSAGES})["id"]))
    assert job["status"] == "error" and "没有给出结果" in job["error"]


def test_unavailable_or_unknown_runner_is_refused(ask, availability):
    availability.down["codex"] = "额度用完"
    with pytest.raises(ValueError, match="现在不可用"):
        ask.start("u1", {"via": "runner", "name": "codex", "messages": MESSAGES})
    with pytest.raises(ValueError, match="不受支持"):
        ask.start("u1", {"via": "runner", "name": "nope", "messages": MESSAGES})
    with pytest.raises(ValueError, match="via"):
        ask.start("u1", {"via": "other", "name": "codex", "messages": MESSAGES})


def test_cancel_stops_the_runner_process_group(ask, tmp_path, monkeypatch):
    marker = tmp_path / "late"
    _fake_runner(tmp_path, monkeypatch, f'sleep 30; touch "{marker}"\n')
    job = ask.start("u1", {"via": "runner", "name": "codex", "messages": MESSAGES})
    live = ask.get("u1", job["id"])
    deadline = time.time() + 5
    while job["id"] not in ask._procs and time.time() < deadline:
        time.sleep(0.05)
    ask.cancel(live)
    deadline = time.time() + 5
    while live.get("ended") is None and time.time() < deadline:
        time.sleep(0.05)
    assert live["status"] == "cancelled" and live["ended"] is not None
    assert not marker.exists()


def test_hermes_model_uses_call_model_with_preferred(ask, monkeypatch):
    import halowebui_teams.plan as plan

    seen = {}
    monkeypatch.setattr(plan, "configured_models", lambda cfg=None: [{"model": "gpt-chat", "default": True, "provider": "x"}])

    def fake_call(messages, timeout=150, **kw):
        seen.update(kw, messages=messages)
        return '{"idea": "ok"}', "", {"model": "gpt-chat", "fallback_from": []}

    monkeypatch.setattr(plan, "call_model", fake_call)
    job = _wait(ask.get("u1", ask.start("u1", {"via": "hermes", "name": "gpt-chat", "messages": MESSAGES})["id"]))
    assert job["status"] == "done" and job["used"]["model"] == "gpt-chat"
    assert seen["preferred"] == "gpt-chat"
    with pytest.raises(ValueError, match="没有配置模型"):
        ask.start("u1", {"via": "hermes", "name": "nope", "messages": MESSAGES})


def test_running_jobs_per_owner_are_capped(ask, tmp_path, monkeypatch):
    _fake_runner(tmp_path, monkeypatch, "sleep 5\n")
    jobs = [ask.start("u1", {"via": "runner", "name": "codex", "messages": MESSAGES}) for _ in range(ask.MAX_RUNNING_PER_OWNER)]
    with pytest.raises(ValueError, match="在进行"):
        ask.start("u1", {"via": "runner", "name": "codex", "messages": MESSAGES})
    for job in jobs:
        ask.cancel(ask.get("u1", job["id"]))
    _join_workers()


def test_a_job_cancelled_before_its_runner_starts_never_starts_it(ask, tmp_path, monkeypatch):
    from halowebui_teams import reclaude

    marker = tmp_path / "started"
    _fake_runner(tmp_path, monkeypatch, f'touch "{marker}"\n')
    gate, reached = threading.Event(), threading.Event()
    real_new_run_id = reclaude.new_run_id

    def held_new_run_id():  # the worker stops here, just before it would launch the runner
        reached.set()
        gate.wait(10)
        return real_new_run_id()

    monkeypatch.setattr(reclaude, "new_run_id", held_new_run_id)
    job = ask.get("u1", ask.start("u1", {"via": "runner", "name": "codex", "messages": MESSAGES})["id"])
    assert reached.wait(10)
    ask.cancel(job)
    gate.set()
    _join_workers()
    assert job["status"] == "cancelled" and not marker.exists()


def test_the_runner_is_told_which_studio_it_writes_for(ask, tmp_path, monkeypatch):
    # the fake runner answers only to the image studio's task (this job's own answer is checked:
    # a job left running by an earlier test may still start this script)
    _fake_runner(tmp_path, monkeypatch, 'grep -q "生图工作台" "$task" && echo \'{"idea": "图"}\' > "$cwd/answer.json"\n')
    job = _wait(ask.get("u1", ask.start("u1", {"via": "runner", "name": "codex", "messages": MESSAGES,
                                                "studio": "image"})["id"]))
    assert job["status"] == "done" and '"图"' in job["text"], job
    assert "视频工作台" in ask.task_text(MESSAGES) and "视频工作台" in ask.task_text(MESSAGES, "other")
    assert "生图工作台" in ask.task_text(MESSAGES, "image")
