import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import sys
import time
import urllib.error

import pytest

SCRIPT = Path(
    os.environ.get(
        "HALO_RUNNER_NOTIFY_SOURCE",
        Path(__file__).resolve().parents[4]
        / "integrations/hermes-runner/reclaude-notify.py",
    )
)
spec = importlib.util.spec_from_file_location("runner_notify", SCRIPT)
notify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(notify)


@pytest.fixture(autouse=True)
def no_runner_continuation(monkeypatch):
    # Continuation belongs to the host runner, not notification tests. Never launch a
    # real coding agent, and keep these tests runnable without host-only scripts.
    monkeypatch.setattr(notify, "_continue_run", lambda run_dir: {})


@pytest.fixture
def state(tmp_path):
    path = tmp_path / "state.db"
    with sqlite3.connect(path) as db:
        db.executescript(
            """
            create table sessions (id text, source text);
            create table messages (session_id text, role text, timestamp real,
                tool_calls text, tool_call_id text, tool_name text, content text);
        """
        )
    return path


def add_launch(path, session="origin", command=None, source="api_server"):
    command = (
        command
        or "/root/.hermes/scripts/codex-run.sh run --task '你能做什么' --sandbox read-only"
    )
    call_id = f"launch-{session}"
    with sqlite3.connect(path) as db:
        db.execute("insert into sessions values (?,?)", (session, source))
        calls = [
            {
                "id": call_id,
                "function": {
                    "name": "terminal",
                    "arguments": json.dumps({"command": command}),
                },
            }
        ]
        db.execute(
            "insert into messages values (?,?,?,?,?,?,?)",
            (session, "assistant", time.time(), json.dumps(calls), None, None, ""),
        )
        db.execute(
            "insert into messages values (?,?,?,?,?,?,?)",
            (
                session,
                "tool",
                time.time(),
                None,
                call_id,
                "terminal",
                json.dumps(
                    {
                        "session_id": f"proc-{session}",
                        "output": "",
                        "notify_on_complete": False,
                    }
                ),
            ),
        )


def add_poll(path, session="origin", run_id="run-123", process_id=None):
    with sqlite3.connect(path) as db:
        db.execute(
            "insert into messages values (?,?,?,?,?,?,?)",
            (
                session,
                "tool",
                time.time(),
                None,
                "poll-call",
                "process",
                json.dumps(
                    {
                        "session_id": process_id or f"proc-{session}",
                        "output_preview": f"==== codex run {run_id} started 2026-09-10 ====\n",
                    }
                ),
            ),
        )


def origin(path, **kwargs):
    return notify.find_origin(
        "run-123", "", "", tool_marker="codex-run.sh", db_path=str(path), **kwargs
    )


def test_inline_task_follows_process_result_to_launch_call(state):
    add_launch(state)
    add_poll(state)
    assert origin(state) == ("origin", "api_server")


def test_diagnostic_prompt_quoting_run_is_not_its_origin(state):
    add_launch(
        state,
        "wrong",
        "/root/.hermes/scripts/codex-run.sh answer unrelated --task 'investigate run-123 codex-run.sh'",
    )
    assert origin(state) is None
    add_launch(state)
    add_poll(state)
    assert origin(state) == ("origin", "api_server")


def test_poll_from_another_chat_cannot_claim_the_origin(state):
    add_launch(state)
    add_launch(state, "wrong")
    add_poll(state, "wrong", process_id="proc-origin")
    assert origin(state) is None
    add_poll(state)
    assert origin(state) == ("origin", "api_server")


def test_ambiguous_origins_fail_closed(state):
    for session in ["first", "second"]:
        add_launch(state, session)
        add_poll(state, session)
    assert origin(state) is None


@pytest.mark.parametrize(
    "command,task_file,parent",
    [
        ("codex-run.sh run --run-id run-123 --task hello", "", ""),
        (
            "set +m; /root/.hermes/scripts/codex-run.sh run --task-file /tmp/task.md",
            "/tmp/task.md",
            "",
        ),
        (
            "bash /root/.hermes/scripts/codex-run.sh answer old-run --task yes",
            "",
            "old-run",
        ),
    ],
)
def test_explicit_launch_options_remain_supported(state, command, task_file, parent):
    add_launch(state, command=command)
    assert notify.find_origin(
        "run-123", task_file, parent, "codex-run.sh", str(state)
    ) == ("origin", "api_server")


def test_task_file_mention_inside_prompt_does_not_match(state):
    add_launch(state, command="codex-run.sh run --task 'inspect /tmp/task.md run-123'")
    assert (
        notify.find_origin("run-123", "/tmp/task.md", "", "codex-run.sh", str(state))
        is None
    )


def test_dry_run_has_no_network_or_run_file_writes(
    state, tmp_path, monkeypatch, capsys
):
    add_launch(state)
    add_poll(state)
    receipt = tmp_path / "notify.json"
    receipt.write_text('{"attempted":false}')
    original_db = state.read_bytes()
    monkeypatch.setattr(
        notify,
        "post_notification",
        lambda *_args, **_kwargs: pytest.fail("dry-run must not POST"),
    )
    monkeypatch.setattr(
        sys,
        "argv",
        [
            str(SCRIPT),
            "--run-id",
            "run-123",
            "--run-dir",
            str(tmp_path),
            "--status",
            "success",
            "--tool-marker",
            "codex-run.sh",
            "--state-db",
            str(state),
            "--dry-run",
        ],
    )
    assert notify.main() == 0
    # The notifier logs how it resolved the origin before printing the report.
    report = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert report["chat_id"] == "origin"
    assert report["origin_resolved_by"] == "state.db"
    assert report["attempted"] is False
    assert receipt.read_text() == '{"attempted":false}'
    assert state.read_bytes() == original_db


def test_gateway_origin_is_reported_but_not_sent_to_webui(state):
    add_launch(state, source="telegram")
    add_poll(state)
    assert origin(state) == ("origin", "telegram")


# --- the origin the runner recorded at launch --------------------------------
# Reconstructing the origin from state.db afterwards is a race: the notifier runs within
# a second of the run finishing, often before the launching turn has been persisted, so a
# run nobody polled was never delivered.  Both runners now record the launching hermes
# session in meta.json at start and hand it to the notifier, which prefers it.


def meta(tmp_path, **values):
    (tmp_path / "meta.json").write_text(json.dumps(values))
    return notify.read_meta(str(tmp_path))


def test_the_runner_recorded_origin_is_used_without_any_state_db_lookup(state, tmp_path):
    add_launch(state, "wrong-session")
    add_poll(state, "wrong-session")
    with sqlite3.connect(state) as db:
        db.execute("insert into sessions values (?,?)", ("recorded", "api_server"))
    assert notify.recorded_origin(
        meta(tmp_path, origin_session_id="recorded", origin_platform="api_server"),
        db_path=str(state),
    ) == ("recorded", "api_server")


def test_a_run_sent_from_an_imported_chats_page_reports_to_the_page(state, tmp_path):
    """The imported Telegram / QQ conversation keeps its id here: the platform recorded at
    launch, not the session's source, says where the run was sent from."""
    with sqlite3.connect(state) as db:
        db.execute("insert into sessions values (?,?)", ("tg", "telegram"))
    assert notify.recorded_origin(
        meta(tmp_path, origin_session_id="tg", origin_platform="api_server"),
        db_path=str(state),
    ) == ("tg", "api_server")


def test_the_recorded_platform_stands_in_when_the_session_row_is_gone(state, tmp_path):
    assert notify.recorded_origin(
        meta(tmp_path, origin_session_id="pruned", origin_platform="api_server"),
        db_path=str(state),
    ) == ("pruned", "api_server")


def test_nothing_recorded_falls_back_to_the_provenance_lookup(state, tmp_path):
    assert notify.recorded_origin(meta(tmp_path), db_path=str(state)) is None
    add_launch(state)
    add_poll(state)
    assert origin(state) == ("origin", "api_server")


def test_dry_run_reports_the_recorded_origin_as_coming_from_the_runner(
    state, tmp_path, monkeypatch, capsys
):
    meta(tmp_path, origin_session_id="origin", origin_platform="api_server")
    with sqlite3.connect(state) as db:
        db.execute("insert into sessions values (?,?)", ("origin", "api_server"))
    monkeypatch.setattr(
        notify,
        "find_origin",
        lambda *_a, **_k: pytest.fail("the recorded origin must win"),
    )
    monkeypatch.setattr(
        sys,
        "argv",
        [str(SCRIPT), "--run-id", "run-123", "--run-dir", str(tmp_path), "--status",
         "success", "--tool-marker", "codex-run.sh", "--state-db", str(state), "--dry-run"],
    )
    assert notify.main() == 0
    report = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert report["origin_resolved_by"] == "runner"
    assert report["chat_id"] == "origin"


# --- the layered notification config -----------------------------------------
# codex-run.sh passes --config-file codex-runner.env --config-file reclaude-runner.env.
# When "the first file that exists wins", an empty or half-written codex-runner.env
# shadows the working one and every codex notification is skipped with "notify not
# configured" while reclaude keeps working.


@pytest.fixture
def configs(tmp_path):
    empty = tmp_path / "codex-runner.env"
    empty.write_text("")
    full = tmp_path / "reclaude-runner.env"
    full.write_text(
        "HALOWEBUI_NOTIFY_URL=http://127.0.0.1:3000/api/v1/hermes/notifications\n"
        "HALOWEBUI_NOTIFY_TOKEN=secret-token\n"
    )
    return empty, full


def test_an_empty_first_config_no_longer_shadows_the_working_one(configs, monkeypatch):
    monkeypatch.delenv("RECLAUDE_NOTIFY_CONFIG", raising=False)
    empty, full = configs
    config, sources = notify.load_config([str(empty), str(full)])
    assert notify.missing_config_keys(config) == []
    assert config["HALOWEBUI_NOTIFY_TOKEN"] == "secret-token"
    assert [entry["path"] for entry in sources] == [str(empty), str(full)]
    assert sources[0]["provided"] == []


def test_a_key_present_but_empty_does_not_claim_the_key(configs, tmp_path, monkeypatch):
    monkeypatch.delenv("RECLAUDE_NOTIFY_CONFIG", raising=False)
    _, full = configs
    half = tmp_path / "half.env"
    half.write_text("HALOWEBUI_NOTIFY_URL=\nHALOWEBUI_NOTIFY_TOKEN=\n")
    config, _ = notify.load_config([str(half), str(full)])
    assert notify.missing_config_keys(config) == []


def test_an_earlier_config_still_wins_for_the_keys_it_defines(configs, tmp_path, monkeypatch):
    monkeypatch.delenv("RECLAUDE_NOTIFY_CONFIG", raising=False)
    _, full = configs
    partial = tmp_path / "partial.env"
    partial.write_text("HALOWEBUI_NOTIFY_URL=http://127.0.0.1:9/hook\n")
    config, sources = notify.load_config([str(partial), str(full)])
    assert config["HALOWEBUI_NOTIFY_URL"] == "http://127.0.0.1:9/hook"
    assert config["HALOWEBUI_NOTIFY_TOKEN"] == "secret-token"
    assert sources[1]["provided"] == ["HALOWEBUI_NOTIFY_TOKEN"]


def test_no_usable_config_anywhere_names_both_missing_keys(configs, monkeypatch):
    monkeypatch.delenv("RECLAUDE_NOTIFY_CONFIG", raising=False)
    empty, _ = configs
    config, _ = notify.load_config([str(empty)])
    assert notify.missing_config_keys(config) == [
        "HALOWEBUI_NOTIFY_URL",
        "HALOWEBUI_NOTIFY_TOKEN",
    ]


def test_the_env_override_replaces_the_candidate_list(configs, monkeypatch):
    """A test config must never fall through to the production credentials."""
    empty, full = configs
    monkeypatch.setenv("RECLAUDE_NOTIFY_CONFIG", str(empty))
    assert notify.config_candidates([str(full)]) == [str(empty)]
    config, _ = notify.load_config([str(full)])
    assert notify.missing_config_keys(config) == [
        "HALOWEBUI_NOTIFY_URL",
        "HALOWEBUI_NOTIFY_TOKEN",
    ]


# --- the delivery retry budget ------------------------------------------------
# A 409 means only "that chat is mid-turn", and a turn always ends; a 5xx may be a server
# that stays broken.  The two deserve different patience, and running out of it is final:
# nothing redelivers a notice the notifier gave up on.


@pytest.fixture
def delivery(state, tmp_path, monkeypatch):
    """A configured notifier whose run belongs to a HaloWebUI chat.  Returns the sleeps."""
    meta(tmp_path, origin_session_id="origin", origin_platform="api_server")
    with sqlite3.connect(state) as db:
        db.execute("insert into sessions values (?,?)", ("origin", "api_server"))
    config = tmp_path / "notify.env"
    config.write_text(
        "HALOWEBUI_NOTIFY_URL=http://127.0.0.1:3000/api/v1/hermes/notifications\n"
        "HALOWEBUI_NOTIFY_TOKEN=secret-token\n"
    )
    monkeypatch.setenv("RECLAUDE_NOTIFY_CONFIG", str(config))
    slept = []
    monkeypatch.setattr(notify.time, "sleep", slept.append)
    monkeypatch.setattr(
        sys,
        "argv",
        [str(SCRIPT), "--run-id", "run-123", "--run-dir", str(tmp_path), "--status",
         "success", "--tool-marker", "codex-run.sh", "--state-db", str(state)],
    )
    return slept


def always(code):
    def post(*_args, **_kwargs):
        raise urllib.error.HTTPError("http://webui/hook", code, "nope", {}, None)

    return post


def receipt_of(tmp_path):
    return json.loads((tmp_path / "notify.json").read_text())


def test_a_busy_chat_is_waited_out_past_the_ordinary_budget(
    delivery, tmp_path, monkeypatch
):
    monkeypatch.setattr(notify, "post_notification", always(409))
    assert notify.main() == 0
    record = receipt_of(tmp_path)
    assert record["failed"] is True
    assert record["attempts"] == notify.BUSY_RETRY_ATTEMPTS
    assert record["busy_attempts"] == notify.BUSY_RETRY_ATTEMPTS
    # ~20 minutes of someone else's turn, and no pointless sleep after the last attempt.
    assert delivery == [notify.RETRY_INTERVAL_SECONDS] * (notify.BUSY_RETRY_ATTEMPTS - 1)


def test_a_broken_server_still_gives_up_on_the_ordinary_budget(
    delivery, tmp_path, monkeypatch
):
    monkeypatch.setattr(notify, "post_notification", always(503))
    assert notify.main() == 0
    record = receipt_of(tmp_path)
    assert record["failed"] is True
    assert record["attempts"] == notify.RETRY_ATTEMPTS
    assert record["busy_attempts"] == 0


def test_a_busy_chat_that_frees_up_late_is_still_delivered(
    delivery, tmp_path, monkeypatch
):
    """The run this fixes: ten attempts all landed mid-turn and the result was lost."""
    attempts = []

    def busy_until_the_turn_ends(*_args, **_kwargs):
        attempts.append(1)
        if len(attempts) <= notify.RETRY_ATTEMPTS + 5:
            raise urllib.error.HTTPError("http://webui/hook", 409, "busy", {}, None)
        return 200, "queued"

    monkeypatch.setattr(notify, "post_notification", busy_until_the_turn_ends)
    assert notify.main() == 0
    record = receipt_of(tmp_path)
    assert record["delivered_at"]
    assert "failed" not in record
    assert len(attempts) == notify.RETRY_ATTEMPTS + 6


def test_a_refused_notice_is_not_retried_at_all(delivery, tmp_path, monkeypatch):
    monkeypatch.setattr(notify, "post_notification", always(404))
    assert notify.main() == 0
    record = receipt_of(tmp_path)
    assert record["attempts"] == 1
    assert record["busy_attempts"] == 0
    assert delivery == []


# --- The report text (build_digest) ---------------------------------------------------


def write_run(run_dir, result_md, summary=None):
    run_dir.mkdir(parents=True, exist_ok=True)
    (run_dir / "result.md").write_text(result_md, encoding="utf-8")
    if summary is not None:
        (run_dir / "result.json").write_text(json.dumps(summary), encoding="utf-8")


RECLAUDE_RESULT = """# reclaude run r1

- status: success
- session_id: sid-1
- model: claude-opus-5-5[1m]
- turns: 7 | duration: 2m12s | cost_usd: 9.229317000000002
- tool calls: 195 (errors: 1)

---

上一批改动已经上线。

## 部署状态

- 一切正常
"""


def test_the_report_leaves_out_the_result_header_it_already_says(tmp_path):
    write_run(
        tmp_path,
        RECLAUDE_RESULT,
        {"model": "claude-opus-5-5[1m]", "num_turns": 7, "duration_human": "2m12s",
         "total_cost_usd": 9.229317000000002},
    )
    digest = notify.build_digest("r1", "success", str(tmp_path), "sid-1")
    lines = digest.splitlines()
    assert lines[0] == "✅ reclaude 运行 r1 · 已完成"
    # Who answered and what it took, on the line the web UI reads the duration from.
    assert lines[1] == "claude-opus-5-5 · Claude 会话 sid-1 · $9.23 · 7 轮 · 2m12s"
    assert lines[3] == "上一批改动已经上线。"
    assert "# reclaude run" not in digest
    assert "cost_usd" not in digest
    assert "## 部署状态" in digest
    # A real session UUID is shortened on that line; the notice keeps it whole.
    long_id = notify.build_digest("r1", "success", str(tmp_path), "8533575c-1d1a-43ea-be77-6b32dd576d15")
    assert long_id.splitlines()[1] == "claude-opus-5-5 · Claude 会话 8533575c · $9.23 · 7 轮 · 2m12s"


def test_a_codex_result_loses_its_header_too(tmp_path):
    write_run(
        tmp_path,
        "# codex run c1\n\n- status: success\n- thread_id: t\n"
        "- tokens: input=1 cached=0 output=2 reasoning=0\n\n---\n\n答案\n",
        {"model": "", "num_turns": 1, "duration_human": "0m43s", "total_cost_usd": None},
    )
    digest = notify.build_digest("c1", "success", str(tmp_path), "t", agent="codex")
    assert digest.splitlines()[1] == "codex thread t · 1 轮 · 0m43s"
    assert digest.endswith("答案")
    assert "tokens:" not in digest


def test_a_result_without_the_header_is_kept_whole(tmp_path):
    # agy writes no header, and its "---" is part of the answer.
    body = "我是 Antigravity。\n\n---\n\n### 1. 代码开发"
    write_run(tmp_path, body)
    digest = notify.build_digest("a1", "success", str(tmp_path), "conv", agent="agy")
    assert digest.endswith(body)
    # Another run's header is not this run's header.
    write_run(tmp_path, "# reclaude run other\n\n- status: success\n\n---\n\nx")
    assert "# reclaude run other" in notify.build_digest("r1", "success", str(tmp_path), "s")


def test_the_quota_footer_still_ends_the_report(tmp_path):
    footer = "**reclaude 额度**：剩余 $29.29 / $80.00"
    write_run(tmp_path, RECLAUDE_RESULT + "\n---\n\n" + footer + "\n")
    digest = notify.build_digest("r1", "success", str(tmp_path), "sid-1")
    assert digest.splitlines()[-1] == footer
    assert "# reclaude run" not in digest


def _video_run(tmp_path, report, made_video=True):
    run_dir = tmp_path / "20261015-224655-9fe3765e"
    run_dir.mkdir()
    (run_dir / "task.md").write_text("/codex 生成一段视频，讲述长征\n\nHermes 附加上下文\n", encoding="utf-8")
    video = tmp_path / "长征.mp4"
    if made_video:
        video.write_bytes(b"v")
    old = tmp_path / "旧片.mp4"
    old.write_bytes(b"o")
    os.utime(old, (time.time() - 86400, time.time() - 86400))
    os.utime(run_dir / "task.md", (time.time() - 60, time.time() - 60))
    (run_dir / "result.md").write_text(report.format(video=video, old=old), encoding="utf-8")
    return run_dir, str(video)


@pytest.mark.parametrize("agent", ["agy", "codex", "reclaude", "cchclaude", "anyclaude", "officlaude"])
@pytest.mark.parametrize("max_chars", [80, notify.HALOWEBUI_DIGEST_MAX_CHARS])
def test_explicit_delivery_excludes_render_intermediates_for_every_runner(tmp_path, agent, max_chars):
    run_dir, video = _video_run(tmp_path, "")
    silent = tmp_path / "silent.mp4"
    preview = tmp_path / "preview.png"
    silent.write_bytes(b"silent")
    preview.write_bytes(b"preview")
    body = (
        f"Render output: {silent}\nPreview: {preview}\n"
        + "Rendering frames...\n" * 20
        + f"\n成片：\nMEDIA:{video}\n"
    )
    (run_dir / "result.md").write_text(body, encoding="utf-8")

    digest = notify.build_digest("r1", "success", str(run_dir), "session", agent=agent,
                                 max_chars=max_chars)
    # Both a full web report and a truncated Telegram report hand over only the final.
    assert notify.MEDIA_TAG_RE.findall(digest) == [video]
    # Telegram's separate library filing follows the same explicit delivery list.
    assert notify.run_videos(str(run_dir)) == [video]


def test_multiple_explicit_deliverables_are_preserved_including_missing_files(tmp_path):
    run_dir, video = _video_run(tmp_path, "")
    second = tmp_path / "second.mp4"
    second.write_bytes(b"second")
    missing = tmp_path / "missing.mp4"
    body = f"MEDIA:{video}\nMEDIA:{second}\nMEDIA:{missing}\nMEDIA:{video}"
    (run_dir / "result.md").write_text(body, encoding="utf-8")
    assert notify.media_lines(body, f"MEDIA:{video}", str(run_dir)) == [
        f"MEDIA:{second}", f"MEDIA:{missing}"
    ]
    assert notify.run_videos(str(run_dir)) == [video, str(second)]


def test_explicit_nonvideo_delivery_does_not_file_mentioned_video(tmp_path):
    run_dir, video = _video_run(tmp_path, "中间文件：{video}\nMEDIA:/output/report.pdf")
    assert notify.run_videos(str(run_dir)) == []


def test_fenced_example_is_not_an_explicit_delivery_or_a_fallback_file(tmp_path):
    run_dir, video = _video_run(tmp_path, "")
    example = tmp_path / "example.mp4"
    example.write_bytes(b"example")
    body = f"```text\nMEDIA:{example}\n```\n视频保存在 `{video}`"
    (run_dir / "result.md").write_text(body, encoding="utf-8")
    assert notify.media_lines(body, body, str(run_dir)) == [f"MEDIA:{video}"]
    assert notify.run_videos(str(run_dir)) == [video]


def test_a_telegram_run_files_its_videos_in_the_video_library(tmp_path, monkeypatch):
    # The 长征 run (2026-10-15) named its video bare and reported only to Telegram: the
    # library never got it. Videos it made go to HaloWebUI after the report; an older video
    # the report merely mentions does not.
    run_dir, video = _video_run(tmp_path, "做好了：`{video}`\n参考了以前的 {old}\n")
    config = tmp_path / "notify.env"
    config.write_text("HALOWEBUI_NOTIFY_URL=http://127.0.0.1:3000/api/v1/hermes/notifications\n"
                      "HALOWEBUI_NOTIFY_TOKEN=t0k\n", encoding="utf-8")
    posted = []
    monkeypatch.setattr(notify, "post_notification",
                        lambda url, token, payload, user_agent="", timeout=None:
                        posted.append((url, token, payload, timeout)) or (200, '{"stored": 1}'))
    args = type("A", (), {"run_dir": str(run_dir), "run_id": "20261015-224655-9fe3765e", "agent": "codex",
                          "runner_name": "codex-runner", "config_file": [str(config)]})()
    record, saved = {}, []
    notify.file_run_videos(args, record, lambda: saved.append(dict(record)), "telegram")
    stat = Path(video).stat()
    revision = f"{stat.st_dev}:{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}:{stat.st_ctime_ns}"
    assert posted == [("http://127.0.0.1:3000/api/v1/video-studio/runner-videos", "t0k",
                       {"run_id": "20261015-224655-9fe3765e", "runner": "codex", "platform": "telegram",
                        "title": "生成一段视频，讲述长征", "paths": [video], "versions": {video: revision}},
                       notify.VIDEO_FILING_TIMEOUT_SECONDS)]
    assert record["videos"]["http_status"] == 200 and saved


def test_video_filing_never_costs_the_report(tmp_path, monkeypatch):
    run_dir, video = _video_run(tmp_path, "MEDIA:{video}\n")
    config = tmp_path / "notify.env"
    config.write_text("HALOWEBUI_NOTIFY_URL=http://h:3000/api/v1/hermes/notifications\nHALOWEBUI_NOTIFY_TOKEN=t\n",
                      encoding="utf-8")

    def gone(*a, **k):
        raise urllib.error.HTTPError("u", 404, "Not Found", {}, None)

    monkeypatch.setattr(notify, "post_notification", gone)
    args = type("A", (), {"run_dir": str(run_dir), "run_id": "r1", "agent": "codex",
                          "runner_name": "codex-runner", "config_file": [str(config)]})()
    record = {}
    notify.file_run_videos(args, record, lambda: None, "telegram")  # an older HaloWebUI: no raise
    assert record["videos"] == {"http_status": 404}
    # no video made: nothing posted, nothing recorded
    other = tmp_path / "other"
    other.mkdir()
    empty_dir, _ = _video_run(other, "没有视频", made_video=False)
    args.run_dir = str(empty_dir)
    record = {}
    notify.file_run_videos(args, record, lambda: None, "telegram")
    assert "videos" not in record


def test_implicit_video_deliveries_beyond_six_are_filed_in_api_sized_batches(tmp_path, monkeypatch):
    run_dir, _ = _video_run(tmp_path, "")
    paths = []
    for index in range(14):
        path = tmp_path / f"clip-{index}.mp4"
        path.write_bytes(b"v")
        paths.append(str(path))
    body = "\n".join(f"文件 `{p}`" for p in paths)
    (run_dir / "result.md").write_text(body, encoding="utf-8")
    assert len(notify.media_lines(body, "", str(run_dir))) == 6  # unchanged chat digest
    assert notify.run_videos(str(run_dir)) == paths
    monkeypatch.setattr(notify, "load_config", lambda _: ({"HALOWEBUI_VIDEO_URL":"https://example.invalid",
                                                            "HALOWEBUI_NOTIFY_TOKEN":"mock"}, []))
    posted = []
    def post(url, token, payload, **_):
        posted.append(payload["paths"])
        return 200, json.dumps({"stored": payload["paths"], "failed": [], "skipped": []})
    monkeypatch.setattr(notify, "post_notification", post)
    args = type("Args", (), {"run_dir": str(run_dir), "run_id":"r", "agent":"codex",
                              "runner_name":"codex", "config_file": []})()
    record = {}
    notify.file_run_videos(args, record, lambda: None, "telegram")
    assert posted == [paths[:12], paths[12:]]
    assert record["videos"]["batches"][1]["result"]["stored"] == paths[12:]


def test_build_digest_includes_codex_and_offiagy_model_and_thinking_effort(tmp_path, monkeypatch):
    import datetime

    codex_home = tmp_path / "codex-home"
    sid = "018bcfe5-6800-7000-8888-000000000333"
    day = datetime.datetime.fromtimestamp(1700000000).strftime("%Y/%m/%d")
    rollout_dir = codex_home / "sessions" / day
    rollout_dir.mkdir(parents=True)
    (codex_home / "config.toml").write_text('model = "gpt-cfg"\nmodel_reasoning_effort = "low"\n', encoding="utf-8")
    (rollout_dir / f"rollout-test-{sid}.jsonl").write_text(
        json.dumps({
            "type": "turn_context",
            "timestamp": "2026-12-19T07:35:00Z",
            "payload": {"model": "gpt-6.3-astra", "effort": "high"},
        }) + "\n",
        encoding="utf-8",
    )
    codex_dir = tmp_path / "codex-run"
    codex_dir.mkdir()
    (codex_dir / "result.md").write_text("修好了。\n", encoding="utf-8")
    (codex_dir / "result.json").write_text(json.dumps({"model": "", "num_turns": 1, "duration_ms": 949000}), encoding="utf-8")
    (codex_dir / "meta.json").write_text(json.dumps({
        "thread_id": sid, "started_at": "2026-12-19 15:34:00 +0800",
        "ended_at": "2026-12-19 15:49:49 +0800", "status": "success",
    }), encoding="utf-8")
    monkeypatch.setenv("CODEX_HOME", str(codex_home))
    digest = notify.build_digest("c1", "success", str(codex_dir), sid, agent="codex", chat=True)
    assert digest.splitlines()[1] == "gpt-6.3-astra · 思考强度 高 · 1 轮 · 15 分 49 秒"

    agy_dir = tmp_path / "agy-run"
    agy_dir.mkdir()
    (agy_dir / "result.md").write_text("完成。\n", encoding="utf-8")
    (agy_dir / "result.json").write_text(json.dumps({"model": "gemini-4-neon", "num_turns": 8}), encoding="utf-8")
    (agy_dir / "meta.json").write_text(json.dumps({"model": "gemini-4-neon", "reasoning_effort": "xhigh", "status": "success"}), encoding="utf-8")
    agy_digest = notify.build_digest("a1", "success", str(agy_dir), "s", agent="offiagy", chat=True)
    assert agy_digest.splitlines()[1] == "gemini-4-neon · 思考强度 超高 · 8 轮"
