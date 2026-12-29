"""「写日志」 through the plugin: arguments, receipts and refusals of vault-archive.py journal."""

import json
import subprocess

import pytest


def _proc(code=0, out="", err=""):
    return subprocess.CompletedProcess([], code, stdout=out, stderr=err)


def test_entry_goes_to_the_journal_command_with_its_key(tmp_path):
    from halowebui_teams import journal

    seen = {}

    def runner(args, *, stdin_text=None, timeout=25):
        seen.update(args=args, text=stdin_text)
        return _proc(out=json.dumps({"ok": True, "action": "appended", "path": "日志/2026-12/2026-12-28.md",
                                     "date": "2026-12-28", "title": "-甲", "heading": "10:30 -甲", "redacted": 0}))

    out = journal.save_entry({"content": "正文", "title": "-甲\n乙", "key": "draft:1234"}, run_dir=tmp_path, runner=runner)
    assert out["action"] == "appended" and out["path"] == "日志/2026-12/2026-12-28.md"
    assert seen["text"] == "正文"
    assert seen["args"][0] == "journal" and "--title=-甲 乙" in seen["args"] and "--key=draft:1234" in seen["args"]
    assert not any(arg.startswith("--date") for arg in seen["args"])
    journal.save_entry({"content": "正文", "date": "2026-12-26"}, run_dir=tmp_path, runner=runner)
    assert "--date=2026-12-26" in seen["args"]


@pytest.mark.parametrize("code,status", [(4, 400), (3, 409), (5, 409), (1, 502), (2, 502)])
def test_a_refusal_keeps_its_reason_and_is_never_reported_saved(tmp_path, code, status):
    from halowebui_teams import journal

    with pytest.raises(journal.TeamError) as exc:
        journal.save_entry({"content": "正文"}, run_dir=tmp_path, runner=lambda *a, **k: _proc(code, err="原因"))
    assert exc.value.status == status and "原因" in str(exc.value)


@pytest.mark.parametrize("content", ["", "  \n", None, "字" * 32001])
def test_empty_or_oversized_text_never_reaches_the_helper(tmp_path, content):
    from halowebui_teams import journal

    with pytest.raises(journal.TeamError):
        journal.save_entry({"content": content}, run_dir=tmp_path, runner=lambda *a, **k: pytest.fail("called"))
