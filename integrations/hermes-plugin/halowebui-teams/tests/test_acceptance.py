"""逐项验收 (acceptance.py): every requirement gets its own result with evidence, the code grades what did not
pass, a project team goes back to work on it by itself, and what stays open holds the automatic release."""

import json

import pytest

import halowebui_teams.acceptance as report
import halowebui_teams.conclusion as conclusion
import halowebui_teams.deploy as deploy
import halowebui_teams.lead as lead
import halowebui_teams.notify as notify
import halowebui_teams.projects as projects
from test_review_loop import _complete, _make, _status
from test_work_dispatch import board  # noqa: F401 — the board fixture

TEST = [{"kind": "test", "text": "pytest tests/test_x.py：12 passed"}]
PASS = {"title": "导出按钮", "result": "pass", "evidence": TEST}
FAIL = {"title": "导出成 PDF", "result": "fail", "key": True, "detail": "只有图片导出", "side": "backend"}
KEY_OPEN = {"title": "没有权限的人不能导出", "result": "unverified", "key": True, "detail": "没有测试"}
MINOR = {"title": "真机观感", "result": "unverified", "key": False, "detail": "没有真机"}
LIVE = {"title": "线上能打开导出页", "result": "unverified", "after_release": True}


def _team(tmp_path, **project):
    return {"workspace": str(tmp_path), "project": {"branch": "halo/x", **project}}


def test_the_grade_follows_from_what_the_lead_saw(tmp_path):
    items, problems = report.parse(_team(tmp_path), {"items": [PASS, FAIL, KEY_OPEN, MINOR, LIVE]})
    assert problems == [] and [i.get("grade") for i in items] == [None, "missing", "unverified", "minor", "after_release"]
    fields = report.summarize(items)
    assert fields["verdict"] == "partial" and fields["counts"] == {"pass": 1, "fail": 1, "unverified": 3}
    # what only the live system can show is no gap for the team to fill
    assert [g["title"] for g in fields["gaps"]] == ["导出成 PDF", "没有权限的人不能导出", "真机观感"]


@pytest.mark.parametrize("rows, verdict", [([PASS, MINOR, LIVE], "met"), ([PASS, KEY_OPEN], "partial"),
                                           ([KEY_OPEN], "partial"), ([FAIL], "unmet")])
def test_the_verdict_follows_from_the_grades(tmp_path, rows, verdict):
    assert report.summarize(report.parse(_team(tmp_path), {"items": rows})[0])["verdict"] == verdict


def test_without_a_release_nothing_is_left_for_after_it(tmp_path):
    items, _ = report.parse({"workspace": str(tmp_path)}, {"items": [LIVE, {**LIVE, "key": True}]})
    assert [i["grade"] for i in items] == ["minor", "unverified"]


def test_a_pass_without_evidence_is_not_one(tmp_path):
    (tmp_path / "shot.png").write_bytes(b"png")
    rows = [{"title": "a", "result": "pass", "key": True},
            {"title": "b", "result": "pass", "evidence": [{"kind": "screenshot", "text": "看过", "path": "gone.png"}]},
            {"title": "c", "result": "pass", "evidence": [{"kind": "screenshot", "path": str(tmp_path / "shot.png")}]},
            {"title": "d", "result": "pass", "evidence": [{"kind": "screenshot", "text": "x", "path": "../../etc/passwd"}]}]
    items, problems = report.parse(_team(tmp_path), {"items": rows})
    assert [i["result"] for i in items] == ["unverified", "unverified", "pass", "unverified"]
    assert items[0]["grade"] == "unverified" and items[2]["evidence"] == [{"kind": "screenshot", "path": "shot.png"}]
    assert len(problems) == 1 and "a、b、d" in problems[0]


@pytest.mark.parametrize("raw", [None, [], {}, {"items": []}, {"items": "x"}, {"items": [{"result": "pass"}, 3]}])
def test_an_answer_without_requirements_is_a_problem(tmp_path, raw):
    items, problems = report.parse(_team(tmp_path), raw)
    assert items == [] and problems


def test_a_screenshot_is_kept_where_the_release_does_not_clean(tmp_path):
    (tmp_path / "out").mkdir()
    (tmp_path / "out" / "shot.png").write_bytes(b"png")
    team = _team(tmp_path)
    items, _ = report.parse(team, {"items": [{"title": "页面", "result": "pass", "evidence": [
        {"kind": "screenshot", "text": "手机", "path": "out/shot.png"}]}]})
    report.keep_screenshots(team, items)
    assert items[0]["evidence"][0]["path"] == ".halo/evidence/out--shot.png"
    assert (tmp_path / ".halo/evidence/out--shot.png").read_bytes() == b"png"


def _hold(items=None, refills=0, **acceptance):
    entry = {"status": "ready", **acceptance}
    if items is not None:
        entry.update(report.summarize(report.parse({"project": {"branch": "b"}}, {"items": items})[0]))
    return report.release_hold({"conclusion": {"acceptance": entry}, "gap_refills": [{}] * refills})


def test_what_holds_the_automatic_release():
    assert _hold([PASS, MINOR, LIVE]) == ""
    text = _hold([PASS, FAIL, KEY_OPEN], refills=2)
    assert "1 项要求没有做到（导出成 PDF）" in text and "1 项关键要求没有验证（没有权限的人不能导出）" in text
    assert "已补做 2 次" in text and "等你决定" in text
    assert "没做成（模型超时）" in _hold(status="failed", error="模型超时")
    assert "没有做逐项验收" in report.release_hold({"conclusion": {}})
    # judged before there were items: only 「没有达成」 holds, as it did
    assert _hold(verdict="partial") == "" and "未通过" in _hold(verdict="unmet")


def _accepting(pkg, board, tmp_path, monkeypatch, answers):
    """A project team whose last review passed; the lead's checks answer from *answers*, the last one again."""
    b = _make(pkg, board)
    for key, text in (("T1", "后端写好了"), ("T2", "结论：需要修复"), ("T3", "修好了"), ("T4", "前端修好了"),
                      ("T5", "复审完成。\n\n结论：通过")):
        _complete(b, key, text)
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / "conclusion.md").write_text("# 结果\n\n做好了", encoding="utf-8")
    pkg.common.update_team(b.slug, lambda rec: rec.update({
        "state": "completed", "completed_at": 90, "auto_deploy": True, "workspace": str(workspace),
        "conclusion": {"status": "ready", "by": "auto", "acceptance": {"status": "checking"}},
        "project": {"name": "app", "path": str(tmp_path), "branch": "halo/x", "base_branch": "main"}}))
    monkeypatch.setattr(conclusion, "conclusion_path", lambda team: workspace / "conclusion.md")
    b.prompts = []

    def call(messages, *a, **k):
        b.prompts.append(messages)
        answer = answers.pop(0) if len(answers) > 1 else answers[0]
        return (answer if isinstance(answer, str) else json.dumps({"summary": "看过了", "items": answer}, ensure_ascii=False)), "", {"model": "m"}

    monkeypatch.setattr(pkg.plan, "call_model", call)
    return b


def _read(pkg, b):
    return pkg.common.read_team(b.slug)


def _finish_again(pkg, b, keys):
    team = _read(pkg, b)
    b.tasks.update({key: team["keys"][key] for key in keys})
    for key in keys:
        _complete(b, key, "复审完成。\n\n结论：通过" if key == keys[-1] else "补好了")
    pkg.common.update_team(b.slug, lambda rec: rec.update({
        "state": "completed", "conclusion": {"status": "ready", "by": "auto", "acceptance": {"status": "checking"}}}))


def test_a_missing_requirement_goes_back_to_the_team_and_holds_after_the_last_try(pkg, board, tmp_path, monkeypatch):
    b = _accepting(pkg, board, tmp_path, monkeypatch, [[PASS, FAIL, MINOR]])
    lead.check_acceptance(b.slug)
    team = _read(pkg, b)
    assert team["state"] == "running" and team["gap_refills"][0]["titles"] == ["导出成 PDF"]
    fix, review = (next(e for e in team["tasks"].values() if e["key"] == key) for key in ("T6", "T7"))
    assert (fix["step"], fix["member"], fix["depends_on"]) == ("fix", "developer", ["T5"])
    assert (review["step"], review["member"], review["depends_on"]) == ("review", "reviewer", ["T6"])
    assert team["strategy"]["final_review"] == "T7"  # the release follows the new review
    with b.conn() as conn:
        body = pkg.common.kb().get_task(conn, team["keys"]["T6"]).body
    assert "只有图片导出" in body and "真机观感" not in body

    _finish_again(pkg, b, ["T6", "T7"])
    lead.check_acceptance(b.slug)
    assert "上一次逐项验收的结果" in b.prompts[-1][1]["content"] and "[失败] 导出成 PDF" in b.prompts[-1][1]["content"]
    assert len(_read(pkg, b)["gap_refills"]) == 2
    _finish_again(pkg, b, ["T8", "T9"])
    lead.check_acceptance(b.slug)
    team = _read(pkg, b)
    entry = team["conclusion"]["acceptance"]
    assert team["state"] == "completed" and entry["status"] == "ready" and len(entry["refills"]) == 2
    assert "已补做 2 次" in deploy.acceptance_block(b.slug, team)


def test_a_passing_review_after_a_refill_settles_nothing_of_it(pkg, board, tmp_path, monkeypatch):
    b = _accepting(pkg, board, tmp_path, monkeypatch, [[PASS, FAIL]])
    lead.check_acceptance(b.slug)
    b.tick()
    assert not _status(b, "T6")[1].startswith("无需修复") and _status(b, "T7")[0] != "done"


def test_what_nobody_could_verify_is_tried_once_then_the_users_call(pkg, board, tmp_path, monkeypatch):
    b = _accepting(pkg, board, tmp_path, monkeypatch, [[PASS, KEY_OPEN]])
    lead.check_acceptance(b.slug)
    assert _read(pkg, b)["state"] == "running"
    _finish_again(pkg, b, ["T6", "T7"])
    lead.check_acceptance(b.slug)
    team = _read(pkg, b)
    assert team["state"] == "completed" and len(team["gap_refills"]) == 1
    assert "1 项关键要求没有验证" in deploy.acceptance_block(b.slug, team)


def test_small_things_and_live_checks_ship(pkg, board, tmp_path, monkeypatch):
    b = _accepting(pkg, board, tmp_path, monkeypatch, [[PASS, MINOR, LIVE]])
    lead.check_acceptance(b.slug)
    team = _read(pkg, b)
    assert team["state"] == "completed" and not team.get("gap_refills")
    assert team["conclusion"]["acceptance"]["verdict"] == "met" and deploy.acceptance_block(b.slug, team) == ""


@pytest.mark.parametrize("change", [
    lambda rec: rec["project"].update(branch=None),
    lambda rec: rec.update(repo_change=False),
    lambda rec: rec["conclusion"].update(by="user"),
    lambda rec: rec["project"].update(deploy={"status": "succeeded", "round": rec.get("round") or 0}),
])
def test_who_does_not_go_back_to_work_by_itself(pkg, board, tmp_path, monkeypatch, change):
    b = _accepting(pkg, board, tmp_path, monkeypatch, [[PASS, FAIL]])
    pkg.common.update_team(b.slug, change)
    lead.check_acceptance(b.slug)
    team = _read(pkg, b)
    assert team["state"] == "completed" and not team.get("gap_refills")
    assert team["conclusion"]["acceptance"]["gaps"][0]["title"] == "导出成 PDF"


def test_the_small_gaps_are_filled_when_nothing_else_is_open():
    gaps = [{"title": "a", "grade": "missing"}, {"title": "b", "grade": "minor"}]
    assert report.to_fill({"gaps": gaps}) == gaps[:1] and report.to_fill({"gaps": gaps[1:]}) == gaps[1:]


def test_the_user_has_the_gaps_filled_with_one_press(pkg, board, tmp_path, monkeypatch):
    """「让团队补上」 after the last automatic try: the listed gaps become tasks at once, without the lead."""
    b = _accepting(pkg, board, tmp_path, monkeypatch, [[PASS, FAIL, MINOR, LIVE]])
    pkg.common.update_team(b.slug, lambda rec: rec.update(gap_refills=[{"at": 1}, {"at": 2}]))
    lead.check_acceptance(b.slug)
    team_id = _read(pkg, b)["team_id"]
    asked = len(b.prompts)
    monkeypatch.setattr(projects, "prepare_followup_locked", lambda slug, team: None)
    out = lead.fill_gaps(team_id, actor="Ace")
    assert out["reopened"] is True and out["added"] == ["T6", "T7"] and len(b.prompts) == asked
    assert out["titles"] == ["导出成 PDF"]
    team = _read(pkg, b)
    assert team["state"] == "running" and team["round"] == 1 and team["strategy"]["final_review"] == "T7"
    assert team["gap_refills"][-1]["by"] == "user"
    with b.conn() as conn:
        body = pkg.common.kb().get_task(conn, team["keys"]["T6"]).body
    assert "用户看过后要求补上" in body and "只有图片导出" in body and "真机观感" not in body and "线上能打开" not in body
    with pytest.raises(pkg.teams.TeamError):  # a second press finds nothing to do
        lead.fill_gaps(team_id, actor="Ace")


def test_evidence_is_asked_for_once(pkg, board, tmp_path, monkeypatch):
    bare = {"title": "导出按钮", "result": "pass", "key": True}
    b = _accepting(pkg, board, tmp_path, monkeypatch, [[bare], [PASS]])
    lead.check_acceptance(b.slug)
    assert len(b.prompts) == 2 and "却没有可用的证据" in b.prompts[1][-1]["content"]
    assert _read(pkg, b)["conclusion"]["acceptance"]["counts"]["pass"] == 1


def test_a_check_that_never_answers_is_said_and_holds(pkg, board, tmp_path, monkeypatch):
    b = _accepting(pkg, board, tmp_path, monkeypatch, ["不是 JSON"])
    conclusion._check_and_archive(b.slug)
    team = _read(pkg, b)
    assert team["conclusion"]["acceptance"]["status"] == "failed"
    assert "没做成" in deploy.acceptance_block(b.slug, team)


def test_the_message_names_what_is_open_first():
    items, _ = report.parse({"project": {"branch": "b"}}, {"items": [PASS, MINOR, LIVE, FAIL]})
    lines = notify.acceptance_lines({"status": "ready", **report.summarize(items), "refills": [{"at": 1}]})
    text = "\n".join(lines)
    assert "4 项要求：1 通过 · 1 失败 · 2 未验证" in text and "已补做 1 次" in text
    assert text.index("导出成 PDF") < text.index("导出按钮") and "上线后自动核验" in text
