"""A /work step's own model and effort reach the runner it starts (run and answer) — never the
runner's global default — and fall away on a fallback runner; ``on_fail: pause`` stops and asks; the
review before release runs with the reviewer and fixers the team was planned with, until it passes."""

import json
import os
import uuid

import pytest

from test_deploy import _completed, _settle, repo  # noqa: F401 — the repo fixture
from test_reclaude import FakeRunner, _kb


class EnvRunner(FakeRunner):
    def __init__(self, runners):
        super().__init__(runners)
        self.envs = []

    def __call__(self, unit, argv, env=None):
        self.envs.append(env or {})
        return super().__call__(unit, argv)


def _member(name, runner, **extra):
    return {"name": name, "role": name, "executor": runner, **extra}


PLAN = {
    "title": "按次模型",
    "workflow": "work",
    "members": [
        _member("claude-dev", "cchclaude", executor_source="user",
                runner_settings={"cchclaude": {"model": "opus", "effort": "high"}}),
        _member("codex-dev", "codex", executor_source="user",
                runner_settings={"codex": {"model": "gpt-6.2-astra", "effort": "xhigh"}}),
        _member("agy-ui", "offiagy", executor_source="user", runner_settings={"offiagy": {"model": "gemini-4-neon"}}),
        _member("plain", "agy", executor_source="user", runner_settings={"agy": {"model": "x"}}),  # agy cannot: dropped
    ],
    "tasks": [{"key": f"T{i}", "title": f"任务 {i}", "description": "做", "member": m, "depends_on": []}
              for i, m in enumerate(("claude-dev", "codex-dev", "agy-ui", "plain"), 1)],
}


@pytest.fixture
def board(pkg, monkeypatch):
    fake = EnvRunner(pkg.reclaude.RUNNERS)
    monkeypatch.setitem(pkg.reclaude._launcher, "fn", fake)
    monkeypatch.setattr(pkg.reclaude, "MAX_CONCURRENT", 9)
    monkeypatch.setattr(pkg.reclaude, "_host_cap", lambda: None)  # other tests' boards still have running tasks

    def make(plan):
        checked, errors = pkg.plan.validate_plan(json.loads(json.dumps(plan)))
        assert not errors, errors
        team_id = str(uuid.uuid4())
        created = pkg.teams.create_team(team_id, checked, owner="u1", goal="按次模型")
        slug = pkg.common.board_slug(team_id)
        monkeypatch.setattr(pkg.reclaude.capacity, "boards", lambda: [slug])

        def tick():
            pkg.reclaude.tick_board(slug, pkg.common.read_team(slug))

        def run_meta(key):
            with pkg.common.board_conn(slug) as conn:
                return pkg.reclaude._run_meta(conn, _kb().get_task(conn, created["tasks"][key]).current_run_id)

        def snap(key):
            return next(t for t in pkg.teams.snapshot(team_id, "u1")["tasks"] if t["key"] == key)

        return type("B", (), dict(team_id=team_id, slug=slug, tasks=created["tasks"], tick=staticmethod(tick),
                                  run_meta=staticmethod(run_meta), snap=staticmethod(snap), checked=checked))

    make.fake = fake
    return make


def _call(fake, script_end):
    index = next(i for i, argv in enumerate(fake.calls) if argv[0].endswith(script_end))
    return fake.calls[index], fake.envs[index]


def test_each_runner_gets_the_steps_model_and_effort_its_own_way(pkg, board, monkeypatch):
    # Exercise four fake scripts in one tick, independent of host admission.
    monkeypatch.setattr(pkg.reclaude.capacity, "sample", lambda: pkg.reclaude.capacity.Budget(4, 2, "test"))
    b = board(PLAN)
    assert b.checked["members"][3].get("runner_settings") is None  # agy has no per-run model
    b.tick()
    fake = board.fake
    claude, env = _call(fake, "cchclaude-run.sh")
    assert claude[-6:] == ["--no-vault-archive", "--", "--model", "opus", "--effort", "high"] and env == {}
    codex, env = _call(fake, "codex-run.sh")
    assert codex[codex.index("--model") + 1] == "gpt-6.2-astra"
    assert codex[codex.index("--reasoning-effort") + 1] == "xhigh" and "--" not in codex and env == {}
    offi, env = _call(fake, "offiagy-run.sh")
    assert "--model" not in offi and json.load(open(env["HALO_TEAMS_RUNNERS_FILE"])) == {"offiagy_model": "gemini-4-neon"}
    plain, env = _call(fake, "/agy-run.sh")
    assert "--model" not in plain and "--" not in plain and env == {}
    meta = b.run_meta("T1")
    assert meta["runner_args"] == {"model": "opus", "effort": "high"} and meta["runner_model"] == "opus (high)"
    assert b.run_meta("T2")["runner_model"] == "gpt-6.2-astra (xhigh)"
    snap = b.snap("T2")
    assert snap["model"] == "gpt-6.2-astra (xhigh)" and snap["settings"] == {"model": "gpt-6.2-astra", "effort": "xhigh"}
    assert snap["current_run"]["runner_args"] == {"model": "gpt-6.2-astra", "effort": "xhigh"}
    # the global defaults were not touched
    assert "offiagy_model" not in pkg.runners.overrides()


def test_an_answer_continues_with_the_same_model(pkg, board, monkeypatch):
    # room for the continuation: a claim waiting for an answer no longer holds back new board work
    monkeypatch.setattr(pkg.reclaude.capacity, "sample", lambda: pkg.reclaude.capacity.Budget(4, 2, "test"))
    b = board(PLAN)
    b.tick()
    fake = board.fake
    run_id = b.run_meta("T1")["runner_run_id"]
    root = str(pkg.reclaude.RUNNERS["cchclaude"].runs_root)
    fake.write(run_id, status="question", _root=root)
    fake.result(run_id, "QUESTION: 用哪个端口？", _root=root)
    b.tick()
    pkg.teams.post_message(b.team_id, b.tasks["T1"], "9090", author_name="Ace", owner="u1")
    b.tick()
    answer = next(argv for argv in fake.calls if argv[1] == "answer" and argv[0].endswith("cchclaude-run.sh"))
    assert answer[2] == run_id and answer[-5:] == ["--", "--model", "opus", "--effort", "high"]


def test_a_fallback_runner_runs_with_its_own_defaults(pkg, board, availability):
    plan = {"title": "兜底", "workflow": "work",
            "members": [_member("dev", "codex", executor_source="auto", fallback_chain=["codex", "officlaude"],
                                runner_settings={"codex": {"model": "gpt-6.2-astra"}})],
            "tasks": [{"key": "T1", "title": "写代码", "description": "写", "member": "dev", "depends_on": []}]}
    availability.down["codex"] = "维护中"
    b = board(plan)
    b.tick()
    b.tick()
    officlaude = [argv for argv in board.fake.calls if argv[0].endswith("officlaude-run.sh")]
    assert officlaude and "--model" not in officlaude[0] and "--" not in officlaude[0]
    trail = b.snap("T1")["trail"]
    assert trail[-1]["from"] == "codex" and trail[-1]["to"] == "officlaude" and "维护中" in trail[-1]["reason"]


def test_a_step_set_to_pause_stops_and_asks(pkg, board, availability):
    plan = {"title": "暂停", "workflow": "work",
            "members": [_member("dev", "codex", executor_source="auto", fallback_chain=["codex"], default_chain=["codex"],
                                on_fail="pause",
                                backup=["officlaude"])],
            "tasks": [{"key": "T1", "title": "写代码", "description": "写", "member": "dev", "depends_on": []}]}
    availability.down["codex"] = "维护中"
    b = board(plan)
    b.tick()
    snap = b.snap("T1")
    assert snap["status"] == "blocked" and snap["on_fail"] == "pause"
    assert snap["trail"][-1]["to"] is None
    assert "这一步设为不可用时暂停问你，备用可选 officlaude" in snap["trail"][-1]["reason"]
    assert not [argv for argv in board.fake.calls if argv[0].endswith("officlaude-run.sh")]


# --- the review before release -------------------------------------------------------------------------

def _audit_team(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch, audit):
    slug, ws = _completed(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch)
    pkg.common.update_team(slug, lambda rec: rec.update({"workflow": "work", "codex_review": True,
                                                          "strategy": {"version": 2, "audit": audit}}))
    return slug, ws


def _actor(runner, **extra):
    return {"runner": runner, "fallback": [], "model": "", "effort": "", "on_fail": "fallback", "locked": "", **extra}


def test_review_before_release_reviews_until_it_passes_with_the_planned_reviewer_and_fixers(pkg, team_id, plan_dict, repo,
                                                                                tmp_path, monkeypatch, availability):
    import halowebui_teams.deploy as deploy

    audit = {"enabled": True, "rounds": 3, "split_effective": "separate",
             "reviewer": _actor("officlaude", model="opus", effort="max"),
             "fixer": _actor("codex", effort="high"), "fixer_frontend": _actor("offiagy")}
    slug, ws = _audit_team(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch, audit)
    reviews, fixes = [], []

    def review(runner, workspace, base, n, total, *, goal="", previous="", settings=None, sides=False):
        reviews.append((runner, n, total, settings, sides))
        return ("FAIL", f"【后端】app.py 第 {n} 轮问题\nVERDICT: FAIL") if n < 3 else ("PASS", "VERDICT: PASS")

    def fix(runner, workspace, text, n, *, settings=None, side=""):
        fixes.append((runner, n, settings, side))
        return "修好了"

    monkeypatch.setattr(deploy, "_run_review_once", review)
    monkeypatch.setattr(deploy, "_run_claude_fix", fix)
    entry = deploy.start(slug, by="user")
    assert entry["steps"][0]["label"] == "交付前独立审查（officlaude，审到通过为止）"
    dep = _settle(pkg, slug)[1]
    assert dep["status"] == "succeeded", dep.get("error")
    cap = pkg_ws().AUDIT_MAX_ROUNDS  # the frozen rounds (3) are no setting any more
    assert reviews == [("officlaude", n, cap, {"model": "opus", "effort": "max"}, True) for n in (1, 2, 3)]
    assert fixes == [("codex", 1, {"effort": "high"}, "backend"), ("offiagy", 1, None, "frontend"),
                     ("codex", 2, {"effort": "high"}, "backend"), ("offiagy", 2, None, "frontend")]
    assert dep["audit"]["reviewer"] == "officlaude" and dep["audit"]["rounds"] == cap


def test_review_before_release_stops_only_after_its_cap(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch,
                                                        availability):
    import halowebui_teams.deploy as deploy

    audit = {"enabled": True, "rounds": 1, "split_effective": "together", "reviewer": _actor("officlaude"),
             "fixer": _actor("codex"), "fixer_frontend": None}
    slug, _ws = _audit_team(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch, audit)
    reviews, fixes = [], []
    monkeypatch.setattr(deploy, "_run_review_once",
                        lambda runner, ws, base, n, total, **k: reviews.append(n) or ("FAIL", "VERDICT: FAIL"))
    monkeypatch.setattr(deploy, "_run_claude_fix", lambda runner, ws, text, n, **k: fixes.append(n) or "ok")
    deploy.start(slug, by="user")
    dep = _settle(pkg, slug)[1]
    cap = pkg_ws().AUDIT_MAX_ROUNDS
    assert reviews == list(range(1, cap + 1)) and fixes == list(range(1, cap))
    assert dep["status"] != "succeeded" and f"第 {cap}/{cap} 轮审查未通过，已暂停自动合并" in dep["error"]


def pkg_ws():
    import halowebui_teams.work_strategy as ws

    return ws


def test_a_reviewer_that_cannot_work_hands_over_and_says_why(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch,
                                                             availability):
    import halowebui_teams.deploy as deploy

    audit = {"enabled": True, "rounds": 1, "split_effective": "together",
             "reviewer": _actor("codex", fallback=["cchclaude"], model="gpt-6.2-astra"),
             "fixer": {"auto": "claude", "locked": ""}, "fixer_frontend": None}
    slug, _ws = _audit_team(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch, audit)
    availability.down["codex"] = "额度用完"
    seen = []
    monkeypatch.setattr(deploy, "_run_review_once", lambda runner, *a, **k: seen.append((runner, k)) or ("PASS", "ok"))
    deploy.start(slug, by="user")
    dep = _settle(pkg, slug)[1]
    assert dep["status"] == "succeeded" and [r for r, _k in seen] == ["cchclaude"]
    assert "settings" not in seen[0][1]  # the backup runs with its own defaults
    assert "codex 不可用（额度用完），改由 cchclaude 审查" in dep["audit_switches"][0]["text"]


def test_a_paused_or_named_reviewer_does_not_hand_over(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch,
                                                       availability):
    import halowebui_teams.deploy as deploy

    audit = {"enabled": True, "rounds": 2, "reviewer": _actor("codex", fallback=["cchclaude"], on_fail="pause"),
             "fixer": {"auto": "claude"}, "fixer_frontend": None}
    slug, _ws = _audit_team(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch, audit)
    availability.down["codex"] = "维护中"
    deploy.start(slug, by="user")
    dep = _settle(pkg, slug)[1]
    assert dep["status"] == "failed" and "Codex 不可用（这一步设为暂停问你）：" in dep["error"] and "维护中" in dep["error"]


def test_the_auto_fixer_still_respects_a_named_claude_runner(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch,
                                                             availability):
    import halowebui_teams.deploy as deploy

    audit = {"enabled": True, "rounds": 2, "reviewer": _actor("codex"), "fixer": {"auto": "claude"},
             "fixer_frontend": None}
    slug, _ws = _audit_team(pkg, team_id, plan_dict, repo, tmp_path, monkeypatch, audit)
    pkg.common.update_team(slug, lambda rec: rec.update(runner_prefs={"claude": "anyclaude"}))
    verdicts = iter([("FAIL", "VERDICT: FAIL"), ("PASS", "VERDICT: PASS")])
    monkeypatch.setattr(deploy, "_run_codex_once", lambda *a, **k: next(verdicts))
    fixes = []
    monkeypatch.setattr(deploy, "_run_claude_fix", lambda runner, ws, text, n, **k: fixes.append((runner, k)) or "ok")
    deploy.start(slug, by="user")
    assert _settle(pkg, slug)[1]["status"] == "succeeded" and fixes == [("anyclaude", {})]


def test_verdict_line_only_counts_the_last_line():
    import halowebui_teams.deploy as deploy

    assert deploy.verdict_line("一切正常\n\nVERDICT: PASS") == "PASS"
    assert deploy.verdict_line("app.py 崩溃\n**VERDICT: FAIL**\n") == "FAIL"
    assert deploy.verdict_line("VERDICT: PASS\n但还有一个问题") == "BLOCKED"
    assert deploy.verdict_line("我觉得可以 PASS") == "BLOCKED" and deploy.verdict_line("") == "BLOCKED"


@pytest.mark.parametrize("edits, verdict", [(False, "PASS"), (True, "BLOCKED")])
def test_an_instructed_review_that_changes_files_has_no_verdict(pkg, repo, tmp_path, monkeypatch, edits, verdict):
    import subprocess

    import halowebui_teams.deploy as deploy

    seen = []
    real_run = subprocess.run

    def fake_run(argv, **kwargs):
        if not str(argv[0]).endswith("-run.sh"):
            return real_run(argv, **kwargs)
        seen.append((argv, kwargs))
        run_id = argv[argv.index("--run-id") + 1]
        run_dir = pkg.runners.BY_NAME["cchclaude"].runs_root / run_id
        run_dir.mkdir(parents=True, exist_ok=True)
        (run_dir / "result.md").write_text("没有必须修的问题。\nVERDICT: PASS\n", encoding="utf-8")
        if edits:
            (repo / "app.py").write_text("print('touched')\n")
        return subprocess.CompletedProcess(argv, 0, "", "")

    monkeypatch.setattr(deploy.subprocess, "run", fake_run)
    got, text = deploy._run_review_once("cchclaude", str(repo), "main", 1, 2, settings={"model": "opus", "effort": "high"})
    assert got == verdict
    argv, kwargs = seen[0]
    cut = argv.index("--")
    assert argv[cut:] == ["--", "--model", "opus", "--effort", "high"]
    assert "--timeout" in argv[:cut] and "--max-turns" in argv[:cut]
    task = open(argv[argv.index("--task-file") + 1], encoding="utf-8").read()
    assert "只读审查" in task and "VERDICT: PASS" in task
    if edits:
        assert "结论作废" in text


@pytest.mark.skipif(not os.path.isfile("/root/.hermes/scripts/codex-run.sh"), reason="needs the host's codex-run.sh")
def test_codex_review_passes_the_steps_model_to_the_real_runner(pkg, tmp_path, monkeypatch, real_review):
    from test_deploy import STUB_CODEX

    import halowebui_teams.runners as runners

    stub = tmp_path / "codex"
    stub.write_text(STUB_CODEX)
    stub.chmod(0o755)
    runs = tmp_path / "runs"

    class Spec:
        label, script_path, runs_root = "codex", "/root/.hermes/scripts/codex-run.sh", runs

    monkeypatch.setitem(runners.BY_NAME, "codex", Spec)
    for key, value in {"CODEX_BIN": stub, "CODEX_RUNS_ROOT": runs, "CODEX_SCOPE": "0",
                       "STUB_ARGS": tmp_path / "args.json",
                       "STUB_ANSWER": "没有问题。\n\nVERDICT: PASS\nFAILURE_CLASS: none"}.items():
        monkeypatch.setenv(key, str(value))
    monkeypatch.setattr(runners, "settings_error", lambda *_a: "")  # the stand-in Spec has no capability fields
    monkeypatch.setattr(runners, "BY_NAME", {**runners.BY_NAME, "codex": type("S", (), {
        "label": "codex", "script_path": Spec.script_path, "runs_root": runs, "native": False, "name": "codex",
        "model_via": "flag", "effort_via": "flag"})})
    got, _text = real_review(str(tmp_path), "main", 1, 2, settings={"model": "gpt-6.2-astra", "effort": "high"})
    argv = json.loads((tmp_path / "args.json").read_text())
    assert got == "PASS" and argv[argv.index("-m") + 1] == "gpt-6.2-astra"
    assert 'model_reasoning_effort="high"' in argv


def test_a_saved_strategy_reaches_the_team_its_cards_and_its_release(pkg, team_id, repo, tmp_path, monkeypatch,
                                                                    availability):
    import halowebui_teams.deploy as deploy
    import halowebui_teams.work_strategy as ws
    import halowebui_teams.workflow as workflow

    cfg = ws.external(ws.load())
    next(s for s in cfg["seats"] if s["id"] == "backend").update(model="gpt-6.2-astra", effort="xhigh")
    cfg["review"].update(fix_by="author", split="separate")
    cfg["codex_review"] = True
    cfg["audit"].update(reviewer={"runner": "cchclaude", "fallback": [], "model": "opus"})
    ws.save(cfg)
    try:
        raw = workflow.build_pipeline_plan("myapp 给设置页加一个开关", workflow="work",
                                           project={"path": str(repo), "name": "myapp", "branch": "main"})
        plan, errors = pkg.plan.validate_plan(raw)
        assert not errors
        created = pkg.teams.create_team(team_id, plan, owner="u1", goal="改 myapp")
        snap = pkg.teams.snapshot(team_id, "u1")
        team = snap["team"]
        assert team["strategy"]["review"]["text"] == "原作者修 · 前后端分开修 · 复审到通过为止"
        assert team["strategy"]["audit"]["text"] == "交付前独立审查（cchclaude·opus，审到通过为止）"
        steps = {t["key"]: t for t in snap["tasks"]}
        dev = next(t for t in steps.values() if t["step"] == "dev")
        assert dev["settings"] == {"model": "gpt-6.2-astra", "effort": "xhigh"} and dev["step_label"] == "后端 / 全栈开发"
        assert [t["step"] for t in snap["tasks"]][-4:] == ["review", "fix", "fix_frontend", "review"]
        assert next(m for m in snap["members"] if m["name"] == "developer")["runner_settings"] == {
            "codex": {"model": "gpt-6.2-astra", "effort": "xhigh"}}
        # a later save does not change this team's frozen review before release
        cfg["audit"]["reviewer"] = {"runner": "codex", "fallback": []}
        ws.save(cfg)
        slug = created["board"]
        audit = deploy.audit_config(pkg.common.read_team(slug), deploy.profile_for(str(repo)))
        assert audit["rounds"] == ws.AUDIT_MAX_ROUNDS and audit["reviewer"]["runner"] == "cchclaude" and audit["frozen"]
    finally:
        pkg.runners.OVERRIDE_FILE.unlink(missing_ok=True)
        pkg.runners.OVERRIDE_FILE.with_name(pkg.runners.OVERRIDE_FILE.stem + ".work-prev.json").unlink(missing_ok=True)
        pkg.runners._override_cache.update(mtime=None, data={})


def test_a_hand_edited_hermes_in_the_release_pipeline_falls_back_safely():
    import halowebui_teams.deploy as deploy

    team = {"strategy": {"audit": {"rounds": 2, "reviewer": _actor("hermes"), "fixer": _actor("hermes"),
                                   "fixer_frontend": None}}}
    assert deploy.audit_config(team, {"codex_review_rounds": 2})["reviewer"]["runner"] == "codex"  # the old default
    team["strategy"]["audit"]["reviewer"] = _actor("officlaude", fallback=["hermes", "codex"])
    audit = deploy.audit_config(team, {})
    assert audit["reviewer"]["fallback"] == ["codex"] and audit["fixer"] == {"auto": "claude"}
