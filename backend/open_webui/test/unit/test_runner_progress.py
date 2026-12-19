import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

SCRIPT = Path(
    __file__
).resolve().parents[4] / "integrations" / "hermes-runner" / "runner-progress.py"
spec = importlib.util.spec_from_file_location("runner_progress", SCRIPT)
progress = importlib.util.module_from_spec(spec)
spec.loader.exec_module(progress)


def _run_dir(tmp_path, status="running", lines=()):
    run_dir = tmp_path / "runs" / "r1"
    run_dir.mkdir(parents=True)
    (run_dir / "meta.json").write_text(
        json.dumps({"status": status, "started_at": "2026-09-26 17:43:54 +0800"})
    )
    (run_dir / "progress.log").write_text("\n".join(lines) + "\n")
    return run_dir


def test_progress_line_reads_the_step_and_the_last_activity(tmp_path):
    run_dir = _run_dir(
        tmp_path,
        lines=[
            "17:44:01 [tool#197] Read: /root/a.py",
            "17:44:05 [tool#198] Bash: curl -H 'Authorization: Bearer abcdefghijklmnop' x API_TOKEN=s3cret",
            "17:44:06 [tool-result] ok: done",
        ],
    )
    step, last = progress.read_progress(str(run_dir))
    assert step == 198
    assert last.startswith("Bash: curl")
    assert "abcdefghijklmnop" not in last and "s3cret" not in last


def test_while_claude_code_retries_the_banner_says_so(tmp_path):
    # anyclaude (anyrouter) often needs several of Claude Code's own retries; the banner shows
    # the retry while it is the newest line, and the agent's own words once it got through.
    retry = "上游请求失败（HTTP 429），Claude Code 自动重试第 3/10 次，2.1 秒后重发"
    run_dir = _run_dir(
        tmp_path,
        lines=[
            "10:00:01 [assistant] 先看一下目录结构",
            "10:00:02 [tool#1] Bash: ls",
            "10:00:03 [tool-result] ok: x",
            f"10:00:06 [api-retry] {retry}",
        ],
    )
    assert progress.read_progress(str(run_dir)) == (1, retry)
    with open(run_dir / "progress.log", "a", encoding="utf-8") as handle:
        handle.write("10:01:00 [assistant] 目录看完了\n")
    assert progress.read_progress(str(run_dir)) == (1, "目录看完了")


def _reporter(tmp_path, run_dir, events, end_at):
    """Run the reporter on a fake clock; ``events`` maps a time to progress.log lines
    written then; the run ends at ``end_at``. Returns [(time, payload)]."""
    config = tmp_path / "runner.env"
    config.write_text("HALOWEBUI_NOTIFY_URL=http://halo.test/n\nHALOWEBUI_NOTIFY_TOKEN=t\n")
    sent = []
    now = [0.0]
    pending = dict(events)

    def sleep(seconds):
        now[0] += seconds
        for at in sorted(pending):
            if at <= now[0]:
                with (run_dir / "progress.log").open("a") as handle:
                    handle.write("\n".join(pending.pop(at)) + "\n")
        if now[0] >= end_at:
            meta = json.loads((run_dir / "meta.json").read_text())
            meta["status"] = "success"
            (run_dir / "meta.json").write_text(json.dumps(meta))

    args = SimpleNamespace(
        agent="reclaude",
        runs_root=str(tmp_path / "runs"),
        run_id="r1",
        chat_id="chat-1",
        interval=180,
        config_file=[str(config)],
    )
    send = lambda u, t, p: sent.append((now[0], p))
    assert progress.run(args, sleep=sleep, clock=lambda: now[0], send=send) == 0
    return sent


def test_reporter_posts_at_start_early_on_interval_and_once_at_the_end(tmp_path):
    run_dir = _run_dir(tmp_path, lines=["17:44:01 [tool#1] Read: a"])
    sent = _reporter(tmp_path, run_dir, {}, end_at=400)
    # Started; an early update at 40 s; then nothing moves, so every 180 s; the end at once.
    assert [at for at, _ in sent] == [0, 40, 220, 400]
    statuses = [payload["status"] for _, payload in sent]
    assert statuses == ["running", "running", "running", "finished"]
    first = sent[0][1]
    assert first["chat_id"] == "chat-1" and first["mode"] == "progress"
    assert first["step"] == 1
    assert first["started_at"] == progress.parse_started_at("2026-09-26 17:43:54 +0800")
    assert sent[-1][1]["runner_status"] == "success"


def test_reporter_follows_each_step_within_seconds(tmp_path):
    run_dir = _run_dir(tmp_path, lines=["17:44:01 [tool#1] Read: a"])
    events = {at: [f"17:45:{at % 60:02d} [tool#{at}] Bash: step {at}"] for at in range(20, 300, 20)}
    sent = _reporter(tmp_path, run_dir, events, end_at=300)
    times = [at for at, _ in sent]
    # Steps move every 20 s; the chat hears of each one at once (at most every 15 s, looking
    # every 5 s: once a minute it trailed Telegram's progress message), and of the end at once.
    assert times == list(range(0, 300, 20)) + [300]
    assert sent[2][1]["step"] > sent[1][1]["step"]
    assert sent[2][1]["last_activity"].startswith("Bash: step")


def test_reporter_does_nothing_without_config(tmp_path, monkeypatch):
    monkeypatch.delenv("RECLAUDE_NOTIFY_CONFIG", raising=False)
    args = SimpleNamespace(
        agent="codex", runs_root=str(tmp_path), run_id="r1", chat_id="c",
        interval=180, config_file=[str(tmp_path / "missing.env")],
    )
    sent = []
    assert progress.run(args, sleep=lambda s: None, send=lambda *a: sent.append(a)) == 0
    assert sent == []


def test_codex_tracks_only_current_turn_even_across_partial_writes(tmp_path, monkeypatch):
    import json
    import datetime

    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    sid = "018bcfe5-6800-7000-8888-000000000111"
    day = datetime.datetime.fromtimestamp(1700000000).strftime("%Y/%m/%d")
    parent = tmp_path / "sessions" / day
    parent.mkdir(parents=True)
    log = parent / f"rollout-test-{sid}.jsonl"
    meta = {"thread_id": sid, "started_at": "2026-12-12T09:00:00+08:00"}
    reader = progress.RunModel()

    def event(timestamp, model, effort):
        return json.dumps({"type": "turn_context", "timestamp": timestamp,
                           "payload": {"model": model, "effort": effort, "instructions": "not exported"}}) + "\n"

    def report():
        return progress.build_payload("chat", "run", "codex", meta, tmp_path, model_reader=reader)

    log.write_text(event("2026-12-12T00:59:59Z", "old", "high") + '{"partial":')
    assert "model" not in report()
    with log.open("a") as stream:
        stream.write('null}\n' + event("2026-12-12T01:00:04Z", "gpt-example", "xhigh"))
    current = report()
    assert (current["model"], current["reasoning_effort"]) == ("gpt-example", "xhigh")
    assert "not exported" not in json.dumps(current)
    with log.open("a") as stream:
        stream.write(event("2026-12-12T01:02:00Z", "gpt-next", "low"))
    assert report()["model"] == "gpt-next"
    assert report()["reasoning_effort"] == "low"


def test_claude_uses_main_assistant_after_init_and_skips_sidechain(tmp_path, monkeypatch):
    import json

    monkeypatch.setenv("HOME", str(tmp_path))
    sid = "00000000-1111-2222-3333-444444444444"
    meta = {"session_id": sid, "cwd": "/repo", "started_at": "2026-12-12T01:00:00Z",
            "provider_extra_args": ["--effort=low", "--effort", "high"]}
    (tmp_path / "events.jsonl").write_text(json.dumps({"type": "system", "subtype": "init", "model": "initial"}))
    reader = progress.RunModel()
    first = reader.read("officlaude", meta, tmp_path)
    assert first["model"] == "initial" and first["reasoning_effort"] == "high"
    directory = tmp_path / ".claude-official/projects/-repo"
    directory.mkdir(parents=True)
    event = {"sessionId": sid, "timestamp": "2026-12-12T01:00:05Z", "type": "assistant",
             "effort": "max", "message": {"model": "claude-example"}}
    (directory / f"{sid}.jsonl").write_text(json.dumps(event) + "\n" +
        json.dumps({**event, "isSidechain": True, "effort": "low"}) + "\n")
    latest = reader.read("officlaude", meta, tmp_path)
    assert latest["model"] == "claude-example" and latest["reasoning_effort"] == "max"


def test_agy_labels_configuration_until_live_model_and_drops_invalid_fields(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    directory = tmp_path / ".gemini/antigravity-cli"
    directory.mkdir(parents=True)
    (directory / "settings.json").write_text('{"model":"Gemini Example (XHigh)"}')
    reader = progress.RunModel()
    first = reader.read("offiagy", {}, tmp_path)
    assert first["model_source"] == "config" and first["reasoning_effort"] == "xhigh"
    assert reader.read("offiagy", {"model": "gemini-example-low"}, tmp_path) == {
        "model": "gemini-example-low", "reasoning_effort": "low", "model_source": "runtime"}
    assert not reader.read("offiagy", {"model": "https://bad.example/key", "effort": "unknown"}, tmp_path)
    assert not reader.read("offiagy", {"phase": "waiting_quota"}, tmp_path)
    assert not reader.read("offiagy", {"status": "quota_blocked"}, tmp_path)
    assert not progress.read_run_model("offiagy", {}, tmp_path, allow_config=False)


def test_codex_config_fallback_ended_at_bound_and_format_label(tmp_path, monkeypatch):
    import datetime

    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    (tmp_path / "config.toml").write_text(
        'model = "gpt-cfg"\n'
        'model_reasoning_effort = "high"\n'
        '[profiles.other]\n'
        'model = "gpt-wrong"\n'
        'model_reasoning_effort = "low"\n',
        encoding="utf-8",
    )
    sid = "018bcfe5-6800-7000-8888-000000000222"
    day = datetime.datetime.fromtimestamp(1700000000).strftime("%Y/%m/%d")
    parent = tmp_path / "sessions" / day
    parent.mkdir(parents=True)
    log = parent / f"rollout-test-{sid}.jsonl"
    meta = {
        "thread_id": sid,
        "started_at": "2026-12-12T09:00:00+08:00",
        "ended_at": "2026-12-12T09:10:00+08:00",
    }
    cfg = progress.read_run_model("codex", meta, tmp_path, allow_config=True)
    assert cfg == {"model": "gpt-cfg", "reasoning_effort": "high", "model_source": "config"}
    assert progress.format_model_label(cfg) == "gpt-cfg · 思考强度 高（配置）"
    assert progress.read_run_model("codex", meta, tmp_path, allow_config=False) == {}

    def event(timestamp, model, effort):
        return json.dumps({
            "type": "turn_context",
            "timestamp": timestamp,
            "payload": {"model": model, "effort": effort},
        }) + "\n"

    log.write_text(
        event("2026-12-12T01:02:00Z", "gpt-this-run", "high")
        + event("2026-12-12T01:20:00Z", "gpt-later-resume", "low"),
        encoding="utf-8",
    )
    live = progress.read_run_model("codex", meta, tmp_path, allow_config=False)
    assert live == {"model": "gpt-this-run", "reasoning_effort": "high", "model_source": "runtime"}
    assert progress.format_model_label(live) == "gpt-this-run · 思考强度 高"


def test_claude_config_fallback_and_extra_model_arg(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    official = tmp_path / ".claude-official"
    official.mkdir(parents=True)
    (official / "settings.json").write_text(
        json.dumps({
            "model": "opus",
            "effortLevel": "medium",
            "modelSettings": {"claude-opus-5-5": {"effortLevel": "high"}},
        }),
        encoding="utf-8",
    )
    assert progress.read_run_model("officlaude", {}, tmp_path, allow_config=True) == {
        "model": "opus", "reasoning_effort": "medium", "model_source": "config"
    }
    assert progress.read_run_model("officlaude", {}, tmp_path, allow_config=False) == {}
    (tmp_path / "events.jsonl").write_text(
        json.dumps({"type": "system", "subtype": "init", "model": "claude-opus-5-5"}),
        encoding="utf-8",
    )
    assert progress.read_run_model("officlaude", {}, tmp_path, allow_config=True) == {
        "model": "claude-opus-5-5", "reasoning_effort": "high", "model_source": "config"
    }
    assert progress.read_run_model(
        "reclaude",
        {"provider_extra_args": ["--model", "claude-opus-5-5", "--effort", "xhigh"]},
        tmp_path / "no-events",
        allow_config=True,
    ) == {"model": "claude-opus-5-5", "reasoning_effort": "xhigh", "model_source": "runtime"}
