"""换人交接: what a paused task leaves behind is saved on its branch and written down for whoever goes on."""

import json
import subprocess
from pathlib import Path

from halowebui_teams import handoff, quota_holds
from test_deploy import repo  # noqa: F401 — the fixture
from test_quota_holds import _plan, team  # noqa: F401 — the fixture


def _git(cwd, *args):
    return subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, check=True).stdout.strip()


def _project(plan, repo):  # noqa: F811
    return {**plan, "project": {"path": str(repo), "name": "myapp", "auto": True}}


def test_progress_comes_from_the_last_todo_list(tmp_path):
    (tmp_path / "events.jsonl").write_text("\n".join(json.dumps(e) for e in (
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "TodoWrite", "input": {"todos": [
            {"content": "旧的", "status": "in_progress"}]}}]}},
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "TodoWrite", "input": {"todos": [
            {"content": "建表", "status": "completed"}, {"content": "写测试", "status": "pending"}]}}]}},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "数据库改好了，接着写测试。"}]}},
    )) + "\nnot json\n")
    assert handoff.progress_of([tmp_path]) == {"done": ["建表"], "open": ["写测试"], "last": "数据库改好了，接着写测试。"}
    assert handoff.progress_of([tmp_path / "missing"]) == {"done": [], "open": [], "last": ""}


def test_the_pause_saves_uncommitted_work_on_the_team_branch(pkg, team, repo):  # noqa: F811
    t = team(_project(_plan(), repo))
    t.tick()
    ws = Path(t.read()["workspace"])
    (ws / "api.py").write_text("def api():\n    return 1\n")
    t.limit(t.run())
    t.tick()
    assert _git(ws, "status", "--porcelain", "--", "api.py") == "" and "保存进度" in _git(ws, "log", "-1", "--format=%s")
    assert t.hold()["saved"] and _git(ws, "rev-parse", "HEAD").startswith(t.hold()["saved"])
    assert _git(repo, "show", "main:app.py") == "print('v1')"  # only the team's branch


def test_the_pause_leaves_a_shared_directory_alone_while_another_member_works(pkg, team, repo):  # noqa: F811
    t = team(_project(_plan(("T1", "dev", []), ("T2", "other", [])), repo))
    t.tick()
    ws = Path(t.read()["workspace"])
    (ws / "half.py").write_text("# the other member is still writing this\n")
    codex = next(c for c in t.fake.calls if c[0].endswith("codex-run.sh"))
    t.limit(codex[codex.index("--run-id") + 1])
    t.tick()
    assert t.snap()["sub_status"] == "quota_ask" and "half.py" in _git(ws, "status", "--porcelain")


def test_the_handover_says_what_was_done_and_what_is_left(pkg, team, repo):  # noqa: F811
    t = team(_project(_plan(), repo))
    t.tick()
    run, ws = t.run(), Path(t.read()["workspace"])
    (ws / "api.py").write_text("def api():\n    return 1\n")
    (Path(t.fake.root) / run / "events.jsonl").write_text(json.dumps({"type": "item.completed", "item": {
        "type": "todo_list", "items": [{"text": "接口定义", "completed": True}, {"text": "单元测试", "completed": False}]}}) + "\n")
    t.fake.progress(run, ["12:00:01 [tool#1] Bash: npx vitest run src/api.test.ts"])
    t.limit(run)
    t.tick()
    t.decide("switch", runner="reclaude")
    entry = t.read()["tasks"][t.tasks["T1"]]["handoff"]
    text = (ws / entry["path"]).read_text()
    for part in ("## 原始需求和已批准的方案", "演练", "接口定义", "单元测试", "`api.py` +2", "npx vitest run src/api.test.ts",
                 "额度受限暂停，保存进度", "先看工作区"):
        assert part in text, part
    assert text.index("接口定义") < text.index("这个任务未完成") < text.index("单元测试")
    assert t.snap()["handoff"]["path"] == entry["path"]


def test_no_handover_when_it_is_switched_off(pkg, team, monkeypatch):
    from halowebui_teams import quota

    monkeypatch.setattr(quota, "policy", lambda: {**quota.DEFAULT_POLICY, "handoff": False})
    t = team()
    t.tick()
    t.limit(t.run())
    t.tick()
    t.decide("switch", runner="reclaude")
    assert "handoff" not in t.read()["tasks"][t.tasks["T1"]] and quota_holds.held(t.read(), t.tasks["T1"]) is None


def test_a_conversation_that_cannot_go_on_gets_the_handover_too(pkg, team):
    """「等额度恢复」 on a run whose conversation is gone: the same runner starts again, told what is done."""
    t = team()
    t.tick()
    run = t.run()
    t.limit(run, session_id="", thread_id="")
    t.tick()
    assert not t.hold()["session"]
    t.decide("retry")
    t.tick()
    argv = t.fake.calls[-1]
    assert argv[1] == "run" and t.read()["tasks"][t.tasks["T1"]]["handoff"]["path"] in Path(argv[argv.index("--task-file") + 1]).read_text()
