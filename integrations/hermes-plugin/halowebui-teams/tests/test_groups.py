"""跨项目协作: one plan over several repositories (groups.py), checked before anyone sees it, and the plan of the
joint acceptance that reads all their branches."""

import json

import pytest
from test_deploy import _make_repo


@pytest.fixture
def repos(tmp_path):
    (tmp_path / "other").mkdir()
    return [_make_repo(tmp_path, "hub"), _make_repo(tmp_path, "web"), _make_repo(tmp_path / "other", "hub")]


def _raw(**over):
    return {"title": "登录改造", "summary": "先接口后页面", "contract": "POST /login 返回 {token}",
            "projects": [{"name": "hub", "goal": "加登录接口", "depends_on": []},
                         {"name": "web", "goal": "登录页接新接口", "depends_on": ["hub"], "reason": "要对着接口接"}],
            "acceptance": ["页面用的字段和接口一致"], **over}


def test_the_lead_divides_the_goal_and_a_bad_answer_is_sent_back_once(pkg, repos, monkeypatch):
    from halowebui_teams import groups, plan

    answers = [json.dumps(_raw(projects=[{"name": "hub", "goal": "加登录接口", "depends_on": ["web"]},
                                         {"name": "web", "goal": "登录页", "depends_on": ["hub"]}])), json.dumps(_raw())]
    seen = []

    def call(messages, **kw):
        seen.append(messages)
        return answers.pop(0), "", {"model": "m"}

    monkeypatch.setattr(plan, "call_model", call)
    out = groups.propose("做登录", [str(repos[0]), str(repos[1])], feedback="先做接口", previous={"projects": [{"key": "hub", "goal": "旧"}]})
    assert out["ok"], out
    made = out["plan"]
    assert [(p["key"], p["depends_on"], p["path"]) for p in made["projects"]] == [("hub", [], str(repos[0])), ("web", ["hub"], str(repos[1]))]
    assert made["contract"].startswith("POST /login") and made["lead_model"] == {"model": "m"}
    assert "依赖成环" in seen[1][-1]["content"]
    first = seen[0][1]["content"]
    assert "### hub" in first and "app.py" in first and "先做接口" in first and "旧" in first


@pytest.mark.parametrize("change, why", [
    ({"projects": [{"name": "hub", "goal": "x"}]}, "缺少 web"),
    ({"projects": [{"name": "hub", "goal": "x"}, {"name": "web", "goal": ""}]}, "web 没写要做什么"),
    ({"projects": [{"name": "hub", "goal": "x", "depends_on": ["db"]}, {"name": "web", "goal": "y"}]}, "依赖了不存在的仓库"),
    ({"projects": [{"name": "hub", "skip": True}, {"name": "web", "skip": True}]}, "所有仓库都跳过了"),
    ({"projects": [{"name": "hub", "goal": "x"}, {"name": "web", "goal": "y"}, {"name": "api", "goal": "z"}]}, "没有这个仓库：api"),
])
def test_what_does_not_add_up_is_said(pkg, repos, change, why):
    from halowebui_teams import groups

    found, _errors = groups.described([str(repos[0]), str(repos[1])])
    plan, errors = groups.validate(_raw(**change), found)
    assert plan is None and why in "；".join(errors)


def test_two_repositories_of_one_name_and_an_edited_plan(pkg, repos, tmp_path):
    from halowebui_teams import groups

    found, errors = groups.described([str(repos[0]), str(repos[2]), str(repos[0])])
    assert not errors and [r["key"] for r in found] == ["hub", "hub-2"]
    assert groups.described([str(tmp_path)])[1]
    edited = {"title": "t", "projects": [{"key": "hub", "path": str(repos[0]), "goal": "a", "depends_on": []},
                                         {"key": "web", "path": str(repos[1]), "goal": "b", "depends_on": ["hub"]}]}
    assert groups.check(edited)["ok"]
    edited["projects"][0]["depends_on"] = ["web"]
    assert "依赖成环" in groups.check(edited)["error"]
    assert not groups.propose("x", [str(repos[0])])["ok"]


def test_the_joint_acceptance_reads_every_branch_and_changes_nothing(pkg, repos):
    from halowebui_teams import groups

    out = groups.acceptance_plan({"title": "登录改造", "goal": "做登录", "contract": "POST /login", "acceptance": ["字段一致"], "projects": [
        {"key": "hub", "workspace": "/w/hub", "branch": "halo/a", "base_sha": "a" * 40, "summary": "加了接口"},
        {"key": "web", "workspace": "/w/web", "branch": "halo/b"}]})
    assert out["ok"], out
    (task,), (member,) = out["plan"]["tasks"], out["plan"]["members"]
    text = task["description"]
    assert "git -C /w/hub diff " + "a" * 40 in text and "/w/web" in text and "字段一致" in text
    assert "联合验收：不通过" in text and "不要改任何文件" in text and member["kind"] == "codex"
    assert not out["plan"].get("project")
    assert not groups.acceptance_plan({"projects": []})["ok"]
