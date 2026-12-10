"""Tests for halowebui-teams manual vault_save module."""

from __future__ import annotations

import datetime as dt
import subprocess

import pytest


@pytest.fixture
def vs():
    import halowebui_teams.vault_save as vault_save

    vault_save._idem_cache.clear()
    return vault_save


def test_oversized_team_note_is_not_written_or_reported_saved(vs, tmp_path):
    with pytest.raises(vs.TeamError, match="完整 Markdown"):
        vs.save_conclusion({"source_kind": "team", "content": "甲" * 32001}, owner="owner", run_dir=tmp_path,
                           runner=lambda *_a, **_kw: pytest.fail("must not invoke helper"))
    assert not list(tmp_path.iterdir())


def test_save_creates_note_with_search_first_and_dedupes(vs, tmp_path):
    calls: list[tuple[list[str], str | None]] = []

    helper = _fake_vault()

    def fake_runner(args, *, stdin_text=None, timeout=25):
        calls.append((list(args), stdin_text))
        return helper(args, stdin_text=stdin_text)

    fixed_dt = dt.datetime(2026, 12, 7, 20, 30, tzinfo=vs.BJT)
    payload = {
        "title": "川西秋季自驾 / 路线:对比?",
        "content": "结论：10 月中下旬走小环线最稳。",
        "category": "travel",
        "question": "川西秋天怎么玩",
        "source_kind": "answer",
        "source_id": "chat-1",
        "sources": [{"title": "路况", "url": "https://user:pass@example.com/road"}],
        "illustration_url": "/api/v1/files/img1/content",
        "idempotency_key": "answer:chat-1:travel",
    }
    res = vs.save_conclusion(payload, owner="u1", run_dir=tmp_path, runner=fake_runner, now_dt=fixed_dt)
    assert res["ok"] is True
    assert res["action"] == "created"
    assert res["path"] == "知识库/旅行/川西秋季自驾 路线 对比（2026-12-07）.md"
    assert calls[0][0][0] == "search"
    assert calls[1][0][0] == "create"
    assert "--manual" in calls[1][0]
    assert "--redact" in calls[1][0]
    md = calls[1][1] or ""
    assert "kind: reference" in md
    assert "## 结论" in md
    assert "## 验证" in md
    assert "[[知识库/旅行/心愿单与足迹（2026-12-07）]]" in md
    assert "https://example.com/road" in md
    assert "user:pass@" not in md
    assert "/api/v1/files/img1/content" in md

    # Second call with same idempotency_key dedupes without a second create; verify that the saved path still belongs to it
    res2 = vs.save_conclusion(payload, owner="u1", run_dir=tmp_path, runner=fake_runner, now_dt=fixed_dt)
    assert res2["action"] == "deduped"
    assert res2["path"] == res["path"]
    assert [c[0][0] for c in calls] == ["search", "create", "show"]


def test_save_retries_on_conflict_with_suffix_and_distinct_from(vs, tmp_path):
    create_cmds: list[list[str]] = []

    def fake_runner(args, *, stdin_text=None, timeout=25):
        if args[0] == "search":
            return subprocess.CompletedProcess(args, 0, stdout="", stderr="")
        create_cmds.append(list(args))
        if len(create_cmds) == 1:
            return subprocess.CompletedProcess(
                args, 3, stdout="", stderr="refused: 已有同主题笔记：知识库/老笔记（2026-12-01）.md"
            )
        return subprocess.CompletedProcess(args, 0, stdout="ok", stderr="")

    fixed_dt = dt.datetime(2026, 12, 7, 20, 30, tzinfo=vs.BJT)
    res = vs.save_conclusion(
        {"title": "老笔记", "content": "补充视角", "category": "knowledge", "source_kind": "discuss"},
        owner="u1",
        run_dir=tmp_path,
        runner=fake_runner,
        now_dt=fixed_dt,
    )
    assert res["path"] == "知识库/老笔记（2026-12-07-2）.md"
    assert "--distinct-from" in create_cmds[1]
    assert "知识库/老笔记（2026-12-01）.md" in create_cmds[1]


def test_save_rejects_bad_category_and_empty_content_and_gate_refusal(vs, tmp_path):
    from halowebui_teams.teams import TeamError

    with pytest.raises(TeamError) as exc:
        vs.save_conclusion({"title": "a", "content": "x", "category": "secret"}, owner="u1", run_dir=tmp_path)
    assert exc.value.status == 400

    with pytest.raises(TeamError) as exc2:
        vs.save_conclusion({"title": "a", "content": "   ", "category": "knowledge"}, owner="u1", run_dir=tmp_path)
    assert exc2.value.status == 400

    def refuse(args, *, stdin_text=None, timeout=25):
        rc = 0 if args[0] == "search" else 4
        return subprocess.CompletedProcess(args, rc, stdout="", stderr="疑似凭据")

    with pytest.raises(TeamError) as exc3:
        vs.save_conclusion({"title": "t", "content": "body", "category": "inbox"}, owner="u1", run_dir=tmp_path, runner=refuse)
    assert exc3.value.status == 400
    assert "疑似凭据" in exc3.value.message


def test_illustration_needs_explicit_version_and_preserves_hand_edits(vs, tmp_path):
    helper = _fake_vault()
    save = lambda payload: vs.save_conclusion(payload, owner="me", run_dir=tmp_path, runner=helper)
    orig = dict(source_kind="answer", source_id="chat", category="travel", title="旅途",
                content="原稿", archive_protocol=2, idempotency_key="same")
    first = save(orig)
    helper.files[first["path"]] += "\n手工附注"
    illustrated = {**orig, "illustration_url": "/api/v1/files/img/content"}
    changed = save(illustrated)
    assert not changed["ok"] and changed["action"] == "confirmation_required"
    assert changed["path"] == first["path"] and len(helper.files) == 1
    # The user's prior confirmation no longer applies to a revised body.
    stale = save({**illustrated, "content": "修订", "confirm_revision": changed["confirmation"]})
    assert stale["action"] == "confirmation_required" and stale["confirmation"] != changed["confirmation"]
    second = save({**illustrated, "confirm_revision": changed["confirmation"]})
    assert second["ok"] and second["path"] != first["path"]
    assert "手工附注" in helper.files[first["path"]] and "img/content" not in helper.files[first["path"]]
    assert "img/content" in helper.files[second["path"]]
    assert "status: draft" in helper.files[second["path"]] and "待本人核实" in helper.files[second["path"]]
    vs._idem_cache.clear()  # No process memory to lean on.
    assert save(illustrated)["path"] == second["path"] and save(orig)["path"] == first["path"]
    assert len(helper.files) == 2
    assert all("原稿" not in f.read_text() for f in tmp_path.rglob("receipt.json"))


def _fake_vault():
    files = {}
    def runner(args, *, stdin_text=None):
        cmd, path = args[:2]
        rc, output = 0, ""
        if cmd == "create":
            if path in files:
                rc, output = 3, f"已有同主题笔记：{path}"
            else:
                files[path] = stdin_text
        elif cmd == "show":
            if path not in files:
                rc = 3
            else:
                sha = "a" * 64
                output = (f"vault-archive: path={path} sha256={sha} bytes=123\n"
                          f"--- 以下为全文；update / append 时用 --expect-sha {sha} ---\n" + files[path])
        return subprocess.CompletedProcess(args, rc, stdout=output, stderr="")
    runner.files = files
    return runner


def test_timeout_after_host_write_reconciles_receipt_without_copy(vs, tmp_path):
    from halowebui_teams.teams import TeamError
    helper = _fake_vault()
    def interrupted(args, **kw):
        res = helper(args, **kw)
        if args[0] == "create":
            raise TeamError(504, "写入笔记库超时")
        return res
    payload = {"title": "行程", "content": "x", "source_id": "s", "archive_protocol": 2}
    with pytest.raises(TeamError):
        vs.save_conclusion(payload, owner="me", run_dir=tmp_path, runner=interrupted)
    retry = vs.save_conclusion(payload, owner="me", run_dir=tmp_path, runner=helper)
    assert retry["action"] == "deduped" and list(helper.files) == [retry["path"]]


def test_legacy_same_name_is_not_assumed_owned(vs, tmp_path):
    from halowebui_teams.teams import TeamError
    helper = _fake_vault()
    dt1 = dt.datetime(2026, 12, 7, tzinfo=vs.BJT)
    save = lambda p: vs.save_conclusion(p, owner="me", run_dir=tmp_path, runner=helper, now_dt=dt1)
    path = "知识库/标题（2026-12-07）.md"
    helper.files[path] = "已有的手写正文"
    p = {"title": "标题", "content": "新写的", "source_kind": "discuss", "source_id": "c:1"}
    with pytest.raises(TeamError, match="刷新前端"):
        save(p)
    check = save({**p, "archive_protocol": 2})
    assert check["action"] == "confirmation_required" and list(helper.files) == [path]
    done = save({**p, "archive_protocol": 2, "confirm_revision": check["confirmation"]})
    assert done["path"] != path and helper.files[path] == "已有的手写正文"


def test_deleted_or_moved_export_needs_confirmation_before_recreating(vs, tmp_path):
    helper = _fake_vault()
    payload = {"title": "行程", "content": "x", "source_id": "s", "archive_protocol": 2}
    save = lambda p: vs.save_conclusion(p, owner="u", run_dir=tmp_path, runner=helper)
    first = save(payload)
    helper.files["手工移动.md"] = helper.files.pop(first["path"])
    result = save(payload)
    assert result["uncertain"] and result["action"] == "confirmation_required"
    assert list(helper.files) == ["手工移动.md"]
    copy = save({**payload, "confirm_revision": result["confirmation"]})
    assert copy["action"] == "created" and "手工移动.md" in helper.files
    assert save(payload)["path"] == copy["path"]


def test_citation_protocol_persists_exact_sources_and_requires_confirmation_for_citation_only_revisions(vs, tmp_path):
    helper = _fake_vault()
    def save(**payload):
        return vs.save_conclusion(payload, owner="u", run_dir=tmp_path, runner=helper)

    ev = dict(web=[dict(n=3, title="证据", url="https://example.org/q?x=1#r")],
              notes=[dict(title="选型", path="知识库/选型.md", verificationStatus="ai_draft")],
              background=[dict(title="其他", url="https://other.example")], omitted=True)
    p = dict(archive_protocol=3, source_kind="discuss", source_id="chat:round", title="评估",
             content="结论 [3] 和《选型》。", question="问" * 8000, evidence=ev)
    original = save(**p)
    first = original["path"]
    md = helper.files[first]
    assert original["archive_protocol"] == 3 and original["action"] == "created"
    assert "问" * 800 + "…" in md and "问" * 801 not in md
    assert "原会话：`/discuss/chat` · 该轮 `round`" in md
    assert "[3] 证据 <https://example.org/q?x=1#r>" in md and "`知识库/选型.md` · AI 整理 · 待核实" in md
    assert "其他候选资料（未列为结论依据）" in md and "部分引用未能唯一对应" in md
    assert "status: draft" in md and "status: verified" not in md
    assert save(**p)["action"] == "deduped"
    other = {**p, "evidence": {**ev, "notes": [{"title": "选型", "path": "项目/选型.md", "verificationStatus": "human_verified"}]}}
    confirm = save(**other)
    assert confirm["archive_protocol"] == 3 and confirm["action"] == "confirmation_required" and len(helper.files) == 1
    new = save(**other, confirm_revision=confirm["confirmation"])
    assert new["path"] != first and helper.files[first] == md
    assert "笔记作者标记：已人工核实" in helper.files[new["path"]] and "status: draft" in helper.files[new["path"]]


def test_evidence_renderer_never_guesses_or_shortens_a_destination(vs):
    md = "\n".join(vs._evidence_lines({
        "web": [{"n": 1, "url": "https://a.example"}, {"n": 1, "url": "https://b.example"},
                {"n": 3, "url": "https://u:p@example.org/a"}],
        "notes": [{"title": "选型", "path": "../外部.md"}],
        "background": [{"url": "https://example.org/ok", "title": "[链接](no)"}]}))
    assert "部分引用未能唯一对应" in md and "其他候选资料" in md
    assert not any(x in md for x in ["a.example", "b.example", "u:p", "外部.md", "[链接](no)"])
