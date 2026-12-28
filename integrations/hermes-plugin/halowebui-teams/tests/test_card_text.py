"""The 星核 text language (card_text) and every Telegram / QQ message that speaks it: one header, one
set of lamps, energy bars and rails; Telegram HTML that always parses; QQ text without tags."""

import pytest

from halowebui_teams import card_text, chat_progress as chat, notify, projects, remote, tg
from test_chat_progress import TEAM_ID, _snapshot, _task
from tg_html import assert_plain, assert_telegram_html, shown

STRATEGY = {"version": 2, "preset": "deep", "preset_label": "深度多模型", "command": "/work 深度",
            "review": {"text": "原作者修 · 复审 1 轮"}, "audit": {"enabled": True, "text": "交付前独立审查（Codex，最多 2 轮）"}}


# --- gauges and words -------------------------------------------------------------------------------

@pytest.mark.parametrize(("done", "total", "lit"), [
    (0, 5, 0), (1, 5, 2), (3, 5, 6), (5, 5, 10),
    (1, 4, 3), (3, 8, 4), (1, 8, 1),            # half up: 2.5 → 3, 3.75 → 4, 1.25 → 1
    (1, 30, 1), (1, 200, 1),                    # one finished task lights a cell
    (29, 30, 9), (199, 200, 9),                 # only a finished board lights them all
    (7, 5, 10), (-1, 5, 0),
])
def test_the_energy_bar_rounds_half_up_and_never_lies_at_the_ends(done, total, lit):
    cells = card_text.bar(done, total)
    assert len(cells) == 10 and cells == "▰" * lit + "▱" * (10 - lit)


def test_the_energy_line_and_the_rails():
    assert card_text.bar(0, 0) == card_text.energy(3, 0) == card_text.energy(None, None) == ""
    assert card_text.energy(3, 5) == "<code>▰▰▰▰▰▰▱▱▱▱</code> 3/5"
    assert card_text.energy(None, 4, telegram=False) == "▱▱▱▱▱▱▱▱▱▱ 0/4"
    assert card_text.rail([("计划", "done"), ("执行", "active"), ("验收", "pending"), ("发布", "failed"),
                           ("审查", "skipped"), ("别的", "什么")]) == "✓ 计划 ─ ● 执行 ─ ○ 验收 ─ ✗ 发布 ─ — 审查 ─ ○ 别的"


@pytest.mark.parametrize(("sources", "word"), [
    ([{"workflow": "work", "work_preset": "deep"}], "/work 深度"),
    ([{"workflow": "work", "strategy": {"preset": "", "command": "/work"}}], "/work 默认"),
    ([{"workflow": "work", "work_strategy": {"preset": "fast", "command": "/work 快速"}}], "/work 快速"),
    ([{"workflow": "work", "plan": {"strategy": {"preset": "deep"}}}], "/work 深度"),
    ([{"workflow": "work"}], "/work"),                         # the profile is not known: not guessed
    ([{"workflow": "auto"}], "自由协作"), ([{"workflow": "dev_pipeline"}], "多模型研发"),
    ([{}], ""), ([{"title": "x"}, None, {"workflow": "work", "work_preset": "fast"}], "/work 快速"),
])
def test_the_mode_word_comes_from_the_records_or_is_left_out(sources, word):
    assert card_text.mode_word(*sources) == word


def test_the_header_two_lines_on_both_platforms():
    assert card_text.head("1e2199ab-0000", "/work 深度", "A & <B>", "完成", lamp="🟢") == [
        "<code>TEAM #1e2199 · /work 深度</code>", "🟢 <b>A &amp; &lt;B&gt;</b> · 完成"]
    assert card_text.head("1e2199ab-0000", "", "A & <B>", "完成", telegram=False) == ["◈ TEAM #1e2199", "A & <B> · 完成"]
    assert card_text.head("", "", "x")[0] == "<code>TEAM</code>"


# --- the progress card ------------------------------------------------------------------------------

def _capsule_task():
    return _task(2, "running", title="写后端并交回执", member="codex-dev", model="gpt-6.2 (high)", started_at=700,
                 trail=[{"from": "officlaude", "to": "codex", "reason": "额度用尽"}])


def test_a_task_capsule_has_four_lines_at_most(monkeypatch):
    monkeypatch.setattr(chat, "now", lambda: 1000)
    snap = _snapshot(tasks=[_capsule_task()])
    snap["team"]["stage"]["running"] = [{"key": "T2", "text": "正在改 backend/x.py"}]
    task = chat.view_from_snapshot(snap)["tasks"][0]
    assert chat._task_lines(task, telegram=True) == [
        "🔵 <b>T2 写后端并交回执</b> · 已跑 5 分钟", "codex · gpt-6.2 (high) · codex-dev",
        "↪ officlaude → codex：额度用尽", "└ 正在改 backend/x.py"]
    assert chat._task_lines(task) == ["🔵 T2 写后端并交回执 · 已跑 5 分钟", "codex · gpt-6.2 (high) · codex-dev",
                                      "↪ officlaude → codex：额度用尽", "└ 正在改 backend/x.py"]
    done = chat.view_from_snapshot(_snapshot(tasks=[_task(1, "done", started_at=100, completed_at=230)]))["tasks"][0]
    assert chat._task_lines(done, telegram=True) == ["🟢 <b>T1 任务 1</b> · 用时 2 分 10 秒", "codex · 开发者"]


@pytest.mark.parametrize(("sub", "lamp", "word"), [
    ("review", "🔵", "审查中"), ("queued", "🟡", "排队中"), ("waiting_deps", "🟡", "待执行"), ("waiting_user", "🟣", "等你回复"),
    ("quota_wait", "🟠", "等待额度恢复"), ("quota_ask", "🟣", "额度受限，等你决定"),
    ("quota_paused", "🟠", "额度受限，保持暂停"), ("failed", "🔴", "失败"), ("blocked", "🔴", "受阻"), ("triage", "🔴", "需处理"),
    ("stopped", "⚫", "已停止"),
])
def test_one_set_of_lamps_for_every_state(sub, lamp, word):
    task = chat.view_from_snapshot(_snapshot(tasks=[{**_task(1, "blocked"), "sub_status": sub}]))["tasks"][0]
    assert chat._task_lines(task)[0] == f"{lamp} T1 任务 1 · {word}"


def _board(count, *, watch=(), long=False):
    tasks = []
    for n in range(1, count + 1):
        title = (f"第 {n} 步 " + "很长的标题" * 12) if long else f"任务 {n}"
        if n in watch:
            tasks.append(_task(n, "running", title=title, started_at=900))
        else:
            tasks.append(_task(n, "done", title=title, started_at=100, completed_at=200))
    snap = _snapshot(tasks=tasks)
    if long:
        snap["team"]["stage"]["running"] = [{"key": f"T{n}", "text": "改文件 · " + "x" * 120} for n in watch]
    return chat.view_from_snapshot(snap)


def test_a_small_board_is_one_open_quote(monkeypatch):
    monkeypatch.setattr(chat, "now", lambda: 1000)
    text, _ = chat.render_telegram(_board(6, watch=(6,)))
    assert_telegram_html(text)
    assert text.count("<blockquote>") == 1 and "expandable" not in text


def test_a_large_board_shows_what_to_look_at_and_folds_the_rest(monkeypatch):
    monkeypatch.setattr(chat, "now", lambda: 1000)
    tasks = [_task(n, "done", started_at=100, completed_at=200) for n in range(1, 5)]
    tasks += [_task(5, "running", started_at=900), {**_task(6, "blocked", block_reason="缺账号"), "sub_status": "blocked"},
              {**_task(7, "todo", parents=["t_5"]), "sub_status": "waiting_deps"},
              {**_task(8, "running"), "sub_status": "waiting_user", "block_reason": "选 A 还是 B？"}]
    text, _ = chat.render_telegram(chat.view_from_snapshot(_snapshot(tasks=tasks)))
    assert_telegram_html(text)
    first, folded = text.split("<blockquote>", 1)[1].split("</blockquote>\n<blockquote expandable>")
    folded = folded.split("</blockquote>")[0]
    # in board order within each quote
    assert [line.split(" ", 2)[1] for line in first.split("\n") if line.startswith(("🔵", "🔴", "🟣"))] == [
        "<b>T5", "<b>T6", "<b>T8"]
    assert [line.split(" ", 2)[1] for line in folded.split("\n") if line[:1] in ("🟢", "🟡")] == [
        "<b>T1", "<b>T2", "<b>T3", "<b>T4", "<b>T7"]
    # nothing to look at (all done): a single folded quote
    text, _ = chat.render_telegram(_board(8))
    assert_telegram_html(text)
    assert text.count("<blockquote") == 1 and "<blockquote expandable>🟢 <b>T1" in text


def test_a_board_over_the_budget_folds_and_stays_valid(monkeypatch):
    monkeypatch.setattr(chat, "now", lambda: 1000)
    view = _board(40, watch=(3, 39), long=True)
    view["tasks"][10]["title"] = "<b>注入</b> & <i>"
    text, _ = chat.render_telegram(view)
    assert len(text.encode("utf-16-le")) // 2 <= chat.CARD_MAX_CHARS and tg.split_html(text) == [text]
    plain = assert_telegram_html(text)
    assert "T3 第 3 步" in plain and "T39 第 39 步" in plain  # the running ones are kept
    assert plain.count("… 还有") == 1 and "个任务，完整列表见工作台" in plain
    assert text.index("T39 第 39 步") < text.index("<blockquote expandable>") < text.index("… 还有")
    qq = assert_plain(chat.render_qq(view))
    assert len(qq.encode("utf-16-le")) // 2 <= chat.CARD_MAX_CHARS
    assert "│ … 还有" in qq and "T39 第 39 步" in qq and qq.count("┌ 任务 38/40") == 1


def test_qq_progress_and_milestones_carry_no_tags(monkeypatch):
    monkeypatch.setattr(chat, "now", lambda: 1000)
    view = chat.view_from_snapshot(_snapshot(tasks=[_capsule_task(), _task(1, "done")], workflow="work",
                                             work_preset="deep", strategy=STRATEGY, deploy={
        "status": "running", "steps": [{"key": "ci", "label": "CI <构建>", "status": "running"}]}))
    qq = assert_plain(chat.render_qq(view))
    assert qq.startswith(f"◈ TEAM #{TEAM_ID[:6]} · /work 深度\n工具 < 检查 & 验证 · 成员执行中\n▰▰▰▰▰▱▱▱▱▱ 1/2\n")
    assert "🚀 发布 ● CI <构建>" in qq and "┌ 任务 1/2\n│ 🔵 T2 写后端并交回执" in qq
    before = chat.qq_milestone_state(chat.view_from_snapshot(_snapshot(tasks=[_task(1, "running")])))
    message = chat.qq_milestone_message(before, view)
    assert_plain(message)
    assert message.split("\n")[:2] == [f"◈ TEAM #{TEAM_ID[:6]} · /work 深度", "工具 < 检查 & 验证 · ▰▰▰▰▰▱▱▱▱▱ 1/2"]
    telegram, _ = chat.render_telegram(view)
    assert_telegram_html(telegram)
    assert "🚀 发布 ● CI &lt;构建&gt;" in telegram


# --- the notices ------------------------------------------------------------------------------------

BOARD = {"team_id": TEAM_ID, "title": "加 <开关> & 测试", "workflow": "work", "work_preset": "deep", "strategy": STRATEGY,
         "approved_at": 1000, "completed_at": 3460, "members": [{"name": "dev", "role": "开发 <后端>"}],
         "conclusion": {"status": "ready", "generated_at": 3500, "acceptance": {"status": "ready", "verdict": "met",
                                                                                 "at": 3520}}}
PLAN_TEAM = {"id": TEAM_ID, "title": "加 <开关>", "status": "plan_ready", "workflow": "work", "work_preset": "fast",
             "auto_deploy": True, "plan": {
                 "summary": "a & b", "project": {"name": "Halo <界面>", "path": "/x"}, "lead_model": {"model": "gpt"},
                 "members": [{"name": f"m{n}", "role": "<角色>", "executor": "codex", "on_fail": "pause",
                              "runner_settings": {"codex": {"model": "gpt-6.2", "effort": "high"}}} for n in range(8)],
                 "tasks": [{"key": f"T{n}", "title": f"任务 <{n}>", "member": "m1", "depends_on": [f"T{n - 1}"] if n else []}
                           for n in range(5)], "strategy": STRATEGY}}
# a /work goal that named no project, as HaloWebUI hands it over once planned and started
FRESH_TEAM = {"id": TEAM_ID, "title": "写 <周报>", "status": "running", "workflow": "auto", "fresh_from": "work",
              "plan": {"summary": "s", "fresh_from": "work", "members": [{"name": "dev", "role": "开发", "executor": "codex"}],
                       "tasks": [{"key": "T1", "title": "写", "member": "dev", "depends_on": []}]}}


def _deploy(status, **fields):
    return {**BOARD, "project": {"name": "Halo <界面>", "branch": "team-x", "deploy": {
        "status": status, "started_at": 3600, "finished_at": 3700, "sha": "abcdef1234", "base_branch": "main",
        "seconds": 100, "cleanup": True, "note": "n & m", "error": "boom <坏>",
        "steps": [{"key": "review", "label": "审查", "status": "done", "detail": "通过"},
                  {"key": "ci", "label": "CI", "status": "failed" if status == "failed" else "done"}],
        "audit_switches": [{"text": "codex → cchclaude"}], **fields}}}


def _all_telegram_messages(monkeypatch):
    monkeypatch.setattr(projects, "changes", lambda team: {"available": True, "commits": 1, "files": ["a"], "added": 3,
                                                           "removed": 1})
    ask = {"id": "t_1", "key": "T1", "title": "合成 <方案>", "member": "dev", "sub_status": "waiting_user",
           "current_run": {"question": "A & B？\n\n- 选 <甲案>\n- 选 B"},
           "diagnosis": {"status": "ready", "cause": "<因为>", "action": "retry_with_note", "note": "n & n"}}
    fail = {**ask, "sub_status": "blocked", "block_reason": "line1 <坏>\n" * 3, "current_run": {}}
    gaps = {**BOARD, "project": {"name": "Halo", "branch": "team-x"}, "conclusion": {
        **BOARD["conclusion"], "acceptance": {"status": "ready", "verdict": "partial", "summary": "<缺>",
                                              "gaps": [{"title": "<甲>", "detail": "&b"}]}}}
    snap = {"tasks": [{"title": "<题>", "status": "done", "result": "**ok** & <粗>"}, {"title": "x", "status": "failed"}]}
    change = {"id": "c1", "status": "ready", "text": "改", "proposal": {
        "reply": "好的 <回复> & 说明", "add_members": [{"name": "<名>", "role": "r", "runner": "codex"}],
        "add_tasks": [{"key": "T9", "title": "<新>", "member": "m", "depends_on": ["T1"]}],
        "edit_tasks": [{"key": "T2", "title": "<改>", "retry": True}], "cancel_tasks": [{"key": "T3", "title": "<去>"}],
        "notes": ["<注意>"]}}
    recent = [{"id": TEAM_ID, "title": "<甲> & b", "status": "running", "phase": "running", "progress": {"done": 1, "total": 2},
               "stage": {"key": "running", "now": "<现在> & 然后", "eta": 300, "at": 0}},
              {"id": "x2", "title": "y", "status": "plan_ready", "stage": {"key": "approval", "after_approval": 60}},
              {"id": "x3", "title": "z", "status": "cancelled"}]
    archive = []
    monkeypatch.setattr(notify, "_send_team_notice", lambda slug, team, key, message, **kw: archive.append(message[0]))
    notify.archive_notice("s", {**BOARD, "conclusion": {"vault_archive": {"status": "skipped", "reason": "<已有>",
                                                                            "version_key": "v1"}}})
    return {
        "plan": notify.plan_message(PLAN_TEAM)[0],
        "plan started": notify.plan_message({**PLAN_TEAM, "status": "running"}, started=True)[0],
        "plan start failed": notify.plan_message({**PLAN_TEAM, "status": "start_failed", "error": "<坏了>"})[0],
        "plan failed": notify.plan_failed_message({**PLAN_TEAM, "error": "a < b & c"})[0],
        "ask": notify.ask_message(BOARD, ask)[0], "fail": notify.fail_message(BOARD, fail)[0],
        "done shipped": notify.done_message(_deploy("succeeded"), snap, "# 结论\n\n**好** <粗>x</粗> & y")[0],
        "done failed deploy": notify.done_message(_deploy("failed"), snap, "")[0],
        "done gaps": notify.done_message(gaps, snap, "结论 " * 400)[0],
        "done free": notify.done_message({**BOARD, "workflow": "auto"}, {"tasks": []}, "")[0],
        "deploy succeeded": notify.deploy_message(_deploy("succeeded"))[0],
        "deploy failed": notify.deploy_message(_deploy("failed", step="review"))[0],
        "deploy skipped": notify.deploy_message(_deploy("skipped"))[0],
        "change": notify.change_message({**BOARD, "state": "completed"}, change)[0],
        "change reply": notify.change_message(BOARD, {**change, "status": "reply"})[0],
        "change failed": notify.change_message(BOARD, {"status": "failed", "error": "<错>"})[0],
        "list": tg.list_message(recent)[0], "list empty": tg.list_message([])[0],
        "work started": tg.work_started({"id": TEAM_ID, "title": "<改> & 测"}, {}, "deep", {"name": "Halo&UI"}),
        "work started fresh": tg.work_started({"id": TEAM_ID, "title": "<改> & 测"}, {}, "deep", None, ["A<甲>", "c&d"]),
        "plan started fresh": notify.plan_message(FRESH_TEAM, started=True)[0],
        "team receipt": "\n".join(tg.team_receipt({"id": TEAM_ID, "title": "<题>"}, "work", "deep")),
        "archive": archive[0],
    }


def test_every_telegram_message_parses_and_wears_the_eyebrow(monkeypatch):
    messages = _all_telegram_messages(monkeypatch)
    for name, text in messages.items():
        assert_telegram_html(text)
        if name != "list empty":
            assert text.startswith("<code>TEAM"), name
        for chunk in tg.split_html(text, 400):  # each part of a long one parses on its own
            assert_telegram_html(chunk)
    assert messages["plan"].startswith(f"<code>TEAM #{TEAM_ID[:6]} · /work 快速</code>\n🟣 <b>加 &lt;开关&gt;</b> · 计划好了")
    assert messages["plan started"].split("\n")[1].startswith("🔵 ") and "⚠️ 没能直接开始" in messages["plan start failed"]
    assert "<blockquote expandable><b>m0</b>" in messages["plan"]  # more than six crew members fold
    assert messages["done shipped"].split("\n")[:3] == [
        f"<code>TEAM #{TEAM_ID[:6]} · /work 深度</code>", "🟢 <b>加 &lt;开关&gt; &amp; 测试</b> · 完成",
        "<code>▰▰▰▰▰▱▱▱▱▱</code> 1/2 个任务 · 用时 42 分钟"]
    assert messages["deploy failed"].split("\n")[1:4] == [
        "🔴 <b>加 &lt;开关&gt; &amp; 测试</b> · 推送部署失败", "📁 Halo &lt;界面&gt; (abcdef12) · 用时 1 分 40 秒", "✓ 审查 ─ ✗ CI"]
    assert messages["deploy skipped"].split("\n")[1].startswith("🟣 ") and "└ boom &lt;坏&gt;" in messages["deploy skipped"]
    assert "± T2 &lt;改&gt;：改写说明并重试" in messages["change"] and "✗ 取消 T3" in messages["change"]
    assert messages["archive"].split("\n")[1] == "📚 <b>加 &lt;开关&gt; &amp; 测试</b> · Obsidian：未写入知识库（&lt;已有&gt;）"
    assert messages["team receipt"].startswith(f"<code>TEAM #{TEAM_ID[:6]} · /work 深度</code>\n🔵 <b>&lt;题&gt;</b>")
    assert "📁 项目 <b>Halo&amp;UI</b>\n<b>共 " in messages["work started"]
    fresh = messages["work started fresh"]
    assert fresh.startswith(f"<code>TEAM #{TEAM_ID[:6]} · 自由协作</code>\n🔵 <b>&lt;改&gt; &amp; 测</b> · 已交给负责人做计划")
    assert "能认出的有：A&lt;甲&gt;、c&amp;d。" in fresh and "共 " not in fresh
    started = messages["plan started fresh"]
    assert started.startswith(f"<code>TEAM #{TEAM_ID[:6]} · 自由协作</code>")
    assert "📁 没认出项目，在新目录里做（不提交、不部署）；做完自动清理临时文件，产出留着" in started
    assert "📁 没认出项目" not in messages["plan"] and "📁 在项目" in messages["plan"]  # a project team's line stays
    assert "新目录" not in notify.plan_message({**FRESH_TEAM, "plan": {**FRESH_TEAM["plan"], "fresh_from": None}})[0]


def test_every_message_qq_derives_from_telegram_is_plain(monkeypatch):
    for name, text in _all_telegram_messages(monkeypatch).items():
        qq = assert_plain(remote.html_text(text))
        assert notify.plain(qq).split("\n")[0] == qq.split("\n")[0], name  # QQ's own plain() keeps the eyebrow
        if name != "list empty":
            assert qq.startswith(card_text.QQ_MARK + " TEAM"), name


def test_qq_keeps_the_eyebrow_mark_and_the_quote_edge():
    text = ("<code>TEAM #abc · 自由协作</code>\n<b>标题</b>\n<blockquote>a &amp; b\n\nc</blockquote>\n"
            "<code>TEAMwork</code>\n回复这条消息就行")
    assert remote.html_text(text) == "◈ TEAM #abc · 自由协作\n标题\n│ a & b\n│\n│ c\nTEAMwork"


def test_a_short_result_is_shown_whole_and_a_long_one_folds():
    short = notify.done_message(BOARD, {"tasks": []}, "字" * notify.DONE_FOLD_OVER)[0]
    assert "<blockquote>字" in short and "expandable" not in short
    long = notify.done_message(BOARD, {"tasks": []}, "字" * (notify.DONE_FOLD_OVER + 1))[0]
    assert "<blockquote expandable>字" in long
    tasks_only = notify.done_message(BOARD, {"tasks": [{"title": "查天气", "status": "done", "result": "晴"}]}, "")[0]
    assert "<blockquote>🟢 查天气：晴</blockquote>" in tasks_only


def test_a_question_is_never_folded():
    task = {"id": "t_1", "title": "q", "member": "dev", "current_run": {"question": "问题\n" * 200}}
    text = notify.ask_message(BOARD, task)[0]
    assert_telegram_html(text)
    assert "<blockquote>问题" in text and "expandable" not in text


# --- long notices in parts ---------------------------------------------------------------------------

def test_split_html_closes_and_reopens_what_a_cut_leaves_open():
    body = "\n".join(f"第 {i} 段 " + "字" * 120 + " &amp; <b>粗</b>" for i in range(60))
    text = f"<code>TEAM #x</code>\n<b>标题</b>\n<blockquote expandable>{body}</blockquote>\n<i>尾巴</i>"
    parts = tg.split_html(text, 1000)
    assert len(parts) > 5 and all(len(part) <= 1000 for part in parts)
    for part in parts:
        assert_telegram_html(part)
    assert parts[1].startswith("<blockquote expandable>第") and parts[0].endswith("</blockquote>")
    assert "\n".join(shown(part) for part in parts) == shown(text)  # nothing lost, nothing added
    # a quoted line longer than a part: cut between characters, still valid on both sides
    one = "<blockquote><b>" + "长" * 2500 + "</b></blockquote>"
    cut = tg.split_html(one, 1000)
    assert len(cut) == 3 and all(len(p) <= 1000 for p in cut)
    for part in cut:
        assert assert_telegram_html(part).strip()
    assert "".join(shown(p) for p in cut) == "长" * 2500
    assert cut[1].startswith("<blockquote><b>长") and cut[1].endswith("长</b></blockquote>")
    assert tg.split_html("") == [""] and tg.split_html("<b></b>") == [""]
