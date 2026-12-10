"""Files given with the goal (HaloWebUI uploads): the lead plans knowing them, the team gets them
in its workspace (inputs/, or .halo/inputs/ in a project's worktree), members are told where."""

import json
from pathlib import Path


def _kb():
    from hermes_cli import kanban_db

    return kanban_db


def test_the_lead_plans_knowing_the_files(pkg):
    messages = pkg.plan.build_messages("根据体检报告给饮食建议", "/w", inputs=["体检报告.pdf", "../../etc/x", "舌苔.png"])
    user = messages[1]["content"]
    assert "- inputs/体检报告.pdf" in user and "- inputs/舌苔.png" in user and "- inputs/x" in user
    assert "../" not in user.split("用户随目标附带了文件")[1]
    project = pkg.plan.build_messages("改代码", "/repo", project={"path": "/repo", "name": "repo"}, inputs=["spec.md"])
    assert "- .halo/inputs/spec.md" in project[1]["content"]


def test_the_team_gets_the_files_and_members_are_told(pkg, team_id, plan_dict, tmp_path):
    report = tmp_path / "f-pdf_体检报告.pdf"
    report.write_bytes(b"%PDF-1.4 x")
    photo = tmp_path / "f-img.png"
    photo.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 16)
    plan, errors = pkg.plan.validate_plan(plan_dict)
    created = pkg.teams.create_team(team_id, plan, owner="u1", goal="根据体检报告和照片给饮食建议", inputs=[
        {"name": "体检报告.pdf", "path": str(report)}, {"name": "体检报告.pdf", "path": str(report)},
        {"name": "舌苔.png", "path": str(photo)}], strict_inputs=True)
    assert created["input_delivery_v1"] == {"copied": [0, 1, 2], "missing": []}
    slug = pkg.common.board_slug(team_id)
    team = pkg.common.read_team(slug)
    assert team["inputs"] == ["inputs/体检报告.pdf", "inputs/体检报告 (2).pdf", "inputs/舌苔.png"]
    ws = Path(team["workspace"])
    assert (ws / "inputs" / "舌苔.png").read_bytes() == photo.read_bytes()
    with pkg.common.board_conn(slug) as conn:
        body = _kb().get_task(conn, created["tasks"]["T1"]).body
    assert "inputs/体检报告.pdf" in body and "inputs/舌苔.png" in body and "看图" in body
    # the files the user gave are not what the team made
    (ws / "advice.md").write_text("建议", encoding="utf-8")
    assert [f["path"] for f in pkg.conclusion.list_files(team)] == ["advice.md"]


def test_missing_material_cannot_start_even_one_member(pkg, team_id, plan_dict, tmp_path, monkeypatch):
    import pytest
    good = tmp_path / "good.txt"
    good.write_text("example")
    rows = [{"name": "same", "path": str(good)}, {"name": "same", "path": str(tmp_path / "gone")}]
    monkeypatch.setattr(pkg.teams, "read_team", lambda *_: None)
    monkeypatch.setattr(pkg.teams, "default_workspace", lambda *args: pytest.fail("must not create workspace or dispatch"))
    with pytest.raises(pkg.teams.InputsBlocked) as failed:
        pkg.teams.create_team(team_id, plan_dict, owner="u", inputs=rows, strict_inputs=True)
    assert failed.value.missing == [{"slot": 1, "reason": "missing"}]


def test_copy_race_rolls_back_only_new_files(pkg, tmp_path, monkeypatch):
    import pytest
    good = tmp_path / "only.txt"
    good.write_text("valid")
    workspace = tmp_path / "work"
    folder = workspace / "inputs"
    folder.mkdir(parents=True)
    (folder / "old").write_text("unchanged")
    large = tmp_path / "too-big"; large.write_text("123456789")
    monkeypatch.setattr(pkg.teams, "INPUT_MAX_BYTES", 5)
    rows = [{"name": "old", "path": str(good)}, {"name": "huge", "path": str(large)},
            {"name": "gone", "path": str(tmp_path / "gone")}]
    with pytest.raises(pkg.teams.InputsBlocked) as failed:
        pkg.teams.copy_inputs(str(workspace), rows)
    assert failed.value.missing == [{"slot": 1, "reason": "size"}, {"slot": 2, "reason": "missing"}]
    assert list(folder.iterdir()) == [folder / "old"]
    assert (folder / "old").read_text() == "unchanged"


def test_versioned_handler_copies_all_before_dispatch_and_replays_its_receipt(pkg, team_id, plan_dict, tmp_path, monkeypatch):
    """No installed Hermes needed: only the board store/worker delivery are substituted."""
    import asyncio
    from types import SimpleNamespace
    from halowebui_teams import api

    material = tmp_path / "secret-host-name"
    rows = [{"name": "outline.md", "path": str(material)}]
    class Request:
        headers = {"X-Halo-Owner": "owner"}
        async def json(self):
            return {"team_id": team_id, "goal": "read material", "plan": plan_dict, "inputs": rows}

    rec, events = {}, []
    monkeypatch.setattr(pkg.teams, "read_team", lambda _: rec)
    monkeypatch.setattr(pkg.teams, "default_workspace", lambda _: str(tmp_path / "board"))
    monkeypatch.setattr(pkg.teams, "kb", lambda: SimpleNamespace(create_board=lambda *a, **k: events.append("board")))
    monkeypatch.setattr(pkg.teams, "update_team", lambda slug, f: f(rec))
    def finish(*a):
        assert (tmp_path / "board/inputs/outline.md").read_text() == "sample"
        rec["tasks"] = {"T1": "task"}
        return rec["tasks"]
    monkeypatch.setattr(pkg.teams, "_finish_start", finish)
    monkeypatch.setattr(pkg.teams, "nudge_dispatch", lambda _: events.append("start"))
    first = asyncio.run(api._create_with_inputs(Request()))
    missing = json.loads(first.text)
    assert missing["blocked"] and missing["input_delivery_v1"] == {"copied": [], "missing":[{"slot":0, "reason":"missing"}]}
    assert events == [] and str(tmp_path) not in first.text and not (tmp_path / "board").exists()
    assert asyncio.run(api._create(Request())).status == 409  # old caller, no silent launch
    material.write_text("sample")
    delivered = asyncio.run(api._create_with_inputs(Request()))
    assert delivered.status == 201 and json.loads(delivered.text)["input_delivery_v1"]["copied"] == [0]
    material.unlink()  # re-reading the original receipt must not re-copy or trigger another run
    repeated = asyncio.run(api._create_with_inputs(Request()))
    assert repeated.status == 200 and json.loads(repeated.text)["input_delivery_v1"]["copied"] == [0]
    assert events == ["board", "start"]
