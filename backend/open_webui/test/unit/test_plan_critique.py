"""「挑一遍」 (utils/plan_critique.py): other models look at the plan that waits for approval."""

import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace

BACKEND_DIR = Path(__file__).resolve().parents[3]
for path in (str(BACKEND_DIR), str(Path(__file__).resolve().parent)):
    if path not in sys.path:
        sys.path.insert(0, path)

import pytest  # noqa: E402

from test_agent_teams import PLAN, _client, _ready_team, hermes  # noqa: E402,F401
from open_webui.models.agent_teams import AgentTeams  # noqa: E402
from open_webui.routers import teams as teams_router  # noqa: E402
from open_webui.utils import agent_teams as teams_utils  # noqa: E402
from open_webui.utils import critique, plan_critique  # noqa: E402

BIG = {
    **PLAN,
    "lead_model": {"model": "gpt-5.5"},
    "summary": "先查再写",
    "tasks": [
        {"key": "T1", "title": "查资料", "member": "spec-writer", "depends_on": [], "description": "查三家的价格"},
        {"key": "T2", "title": "写方案", "member": "spec-writer", "depends_on": ["T1"], "description": "写成一页"},
        {"key": "T3", "title": "再评审一次", "member": "reviewer", "depends_on": ["T2"], "description": "看看"},
    ],
}
BASES = [{"id": "m-gpt", "name": "gpt-5.5"}, {"id": "m-claude", "name": "claude-opus"}, {"id": "m-gemini", "name": "gemini-pro"}]


@pytest.fixture
def looked(monkeypatch):
    """The models' answers, and what they were asked."""
    from open_webui.utils import chat, models

    asked, answers = [], {}

    async def complete(request, payload, user):
        asked.append(payload)
        answer = answers.get(payload["model"], {"items": []})
        if isinstance(answer, Exception):
            raise answer
        return {"choices": [{"message": {"content": json.dumps(answer, ensure_ascii=False)}}]}

    async def models_for(request, user=None):
        return []

    monkeypatch.setattr(chat, "generate_chat_completion", complete)
    monkeypatch.setattr(models, "get_all_models", models_for)
    monkeypatch.setattr(critique, "usable", lambda *a: BASES)
    return SimpleNamespace(asked=asked, answers=answers)


def _team(client, hermes, plan):  # noqa: F811
    team_id = _ready_team(client, hermes)
    return AgentTeams.update(team_id, "u1", plan=plan)


def _look(team):
    request = SimpleNamespace(state=SimpleNamespace(MODELS={}, MODELS_AMBIGUOUS=set()))

    async def go():
        started = await plan_critique.start(request, SimpleNamespace(id="u1", role="admin"), team)
        await asyncio.gather(*list(plan_critique._background))
        return started

    started = asyncio.run(go())
    return started, teams_utils.public_team(AgentTeams.get(team.id, "u1"))["plan_critique"]


def test_two_other_families_look_and_the_same_remark_counts_once(hermes, looked):  # noqa: F811
    team = _team(_client("u1"), hermes, BIG)
    looked.answers["m-claude"] = {"items": [
        {"kind": "extra", "task": "T3", "problem": "只有一页，不用再评审", "fix": "去掉"},
        {"kind": "missing", "task": "", "problem": "没人算总价", "fix": "加到 T1"},
    ]}
    looked.answers["m-gemini"] = {"items": [
        {"kind": "extra", "task": "#T3", "problem": "评审是多余的", "fix": "删掉"},
        {"kind": "odd", "task": "T9", "problem": "写方案要等价格", "fix": ""},
        {"problem": ""}, "x",
    ]}
    started, look = _look(team)
    assert plan_critique.public(started.meta, BIG)["status"] == "running"
    assert [p["model"] for p in looked.asked] == ["m-claude", "m-gemini"]  # not the lead's own family
    prompt = looked.asked[0]["messages"][1]["content"]
    assert "设计一个计算器" in prompt and "[T2] 写方案" in prompt and "等 T1" in prompt and "查三家的价格" in prompt
    assert look["status"] == "done" and look["reviewers"] == ["claude-opus", "gemini-pro"]
    assert [(i["kind"], i["task"], i["by"]) for i in look["items"]] == [
        ("extra", "T3", ["claude-opus", "gemini-pro"]), ("missing", "", ["claude-opus"]), ("change", "", ["gemini-pro"])]
    assert [i["id"] for i in look["items"]] == ["1", "2", "3"]

    # who runs what may still change; another plan has had no look
    other_runner = {**BIG, "members": [{**BIG["members"][0], "executor": "codex"}, BIG["members"][1]]}
    fresh = AgentTeams.update(team.id, "u1", plan=other_runner)
    assert teams_utils.public_team(fresh)["plan_critique"]["status"] == "done"
    replanned = AgentTeams.update(team.id, "u1", plan={**BIG, "tasks": BIG["tasks"][:2] + [{"key": "T3", "title": "算总价"}]})
    assert teams_utils.public_team(replanned)["plan_critique"] is None


def test_one_model_down_still_gives_a_look_and_both_down_says_so(hermes, looked):  # noqa: F811
    team = _team(_client("u1"), hermes, BIG)
    looked.answers["m-claude"] = RuntimeError("down")
    _, look = _look(team)
    assert look["status"] == "done" and look["items"] == [] and look["reviewers"] == ["gemini-pro"]

    looked.answers["m-gemini"] = RuntimeError("down too")
    _, look = _look(AgentTeams.get(team.id, "u1"))
    assert look["status"] == "failed" and "再试一次" in look["error"]


def test_small_plans_templates_and_running_teams_are_not_looked_at(hermes, looked):  # noqa: F811
    client = _client("u1")
    small = _team(client, hermes, PLAN)
    assert client.post(f"/api/v1/teams/{small.id}/plan/critique").status_code == 400
    template = _team(client, hermes, {**BIG, "workflow": "work"})
    assert client.post(f"/api/v1/teams/{template.id}/plan/critique").status_code == 400
    AgentTeams.update(small.id, "u1", status="running", plan=BIG)
    assert client.post(f"/api/v1/teams/{small.id}/plan/critique").status_code == 409
    # somebody else's plan
    assert _client("u2").post(f"/api/v1/teams/{template.id}/plan/critique").status_code == 404
    assert looked.asked == []


def test_a_look_the_server_lost_can_be_asked_for_again(hermes, looked):  # noqa: F811
    team = _team(_client("u1"), hermes, BIG)
    lost = {"mark": plan_critique.mark(BIG), "status": "running", "started_at": 1, "reviewers": ["x"], "items": []}
    team = AgentTeams.update(team.id, "u1", meta_patch={plan_critique.META_KEY: lost})
    assert teams_utils.public_team(team)["plan_critique"]["status"] == "failed"
    _, look = _look(team)
    assert look["status"] == "done"


assert teams_router  # the routes above are its
