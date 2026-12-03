"""What Telegram, QQ and the notices say about a /work team: each step's executor · model (effort),
who took over from whom and why, the review policy and the review before release."""

from halowebui_teams import chat_progress as chat, notify, progress
from test_chat_progress import _snapshot, _task
from test_tg import linked  # noqa: F401 — the linked fixture
from tg_html import assert_plain, assert_telegram_html

STRATEGY = {"preset_label": "深度多模型", "review": {"text": "原作者修 · 前后端分开修 · 复审 1 轮"},
            "audit": {"enabled": True, "text": "交付前独立审查（Codex，最多 2 轮）"}}


def test_the_card_shows_models_switch_reasons_and_the_strategy(linked, monkeypatch):  # noqa: F811
    monkeypatch.setattr(chat, "now", lambda: 1000)
    tasks = [
        _task(1, "running", started_at=900, model="gpt-6.2-astra (xhigh)",
              trail=[{"from": "officlaude", "to": "codex", "reason": "官方 Claude 额度用完", "phase": "launch"}]),
        {**_task(2, "todo", settings={"model": "opus", "effort": "high"}), "sub_status": "waiting_deps"},
        {**_task(3, "blocked", trail=[{"from": "codex", "to": None, "reason": "指定的执行来源不可用（codex；这一步设为不可用时暂停问你）"}],
                 block_reason="指定的执行来源不可用（codex；这一步设为不可用时暂停问你，请选择执行来源后重试）"),
         "sub_status": "blocked"},
    ]
    deploy = {"status": "running", "step": "review",
              "steps": [{"key": "review", "label": "交付前独立审查（Codex，最多 2 轮）", "status": "running"}],
              "audit_switches": [{"text": "codex 不可用（额度用完），改由 cchclaude 审查"}]}
    view = chat.view_from_snapshot(_snapshot(tasks=tasks, strategy=STRATEGY, deploy=deploy))
    text = assert_plain(chat.render_qq(view))
    assert "│ codex · gpt-6.2-astra (xhigh) · 开发者\n│ ↪ officlaude → codex：官方 Claude 额度用完" in text
    assert "已兜底切换" not in text
    assert "│ 🟡 T2 任务 2 · 待执行\n│ codex · opus (high) · 开发者" in text  # not started yet: what it is set to run with
    assert "暂停问你，请选择执行来源后重试" in text and "↪ codex → 等你换" not in text
    assert "🧭 深度多模型 · 原作者修 · 前后端分开修 · 复审 1 轮 · 交付前独立审查（Codex，最多 2 轮）" in text
    assert "🚀 发布 ● 交付前独立审查（Codex，最多 2 轮）" in text and "↪ codex 不可用（额度用完），改由 cchclaude 审查" in text
    telegram, _ = chat.render_telegram(view)
    assert_telegram_html(telegram)
    assert "↪ officlaude → codex：官方 Claude 额度用完" in telegram


def test_a_qq_milestone_says_why_a_task_switched():
    before = chat.view_from_snapshot(_snapshot(tasks=[_task(1, "running")]))
    after = chat.view_from_snapshot(_snapshot(tasks=[_task(1, "running", executor="officlaude",
                                                           trail=[{"from": "codex", "to": "officlaude",
                                                                   "reason": "维护中"}])]))
    message = chat.qq_milestone_message(chat.qq_milestone_state(before), after)
    assert "↪ T1 任务 1 · 已切换到 officlaude（codex 维护中）" in assert_plain(message)


def test_the_plan_card_lists_each_members_model_and_the_strategy():
    team = {"id": "t-1", "title": "加开关", "plan": {
        "members": [
            {"name": "codex-dev", "role": "Codex 后端开发", "executor": "codex",
             "runner_settings": {"codex": {"model": "gpt-6.2-astra", "effort": "xhigh"}}},
            {"name": "alt-planner", "role": "Codex 第二方案", "executor": "codex", "on_fail": "pause",
             "runner_settings": {"codex": {"effort": "high"}}},
            {"name": "plan", "role": "Hermes 规划", "executor": "hermes", "model": "gpt-chat",
             "runner_settings": {"hermes": {"model": "gpt-chat", "effort": "high"}}},
        ],
        "tasks": [{"key": "T1", "title": "写后端", "member": "codex-dev", "depends_on": []}],
        "strategy": STRATEGY}}
    text, _ = notify.plan_message(team, started=True)
    assert_telegram_html(text)
    assert "<b>codex-dev</b> · Codex 后端开发\n  codex · gpt-6.2-astra (xhigh)\n" in text
    assert "<b>alt-planner</b> · Codex 第二方案\n  codex · 强度 high（不可用时暂停问你）\n" in text
    assert "<b>plan</b> · Hermes 规划\n  Hermes · gpt-chat (high)</blockquote>" in text
    assert "🧭 原作者修 · 前后端分开修 · 复审 1 轮 · 交付前独立审查（Codex，最多 2 轮）" in text


def test_the_deploy_notice_reports_the_review_and_switches():
    done = {"team_id": "t-1", "title": "加开关", "project": {"name": "HaloWebUI", "deploy": {
        "status": "succeeded", "sha": "abcdef1234", "base_branch": "main",
        "steps": [{"key": "review", "status": "done", "detail": "第 1 轮审查通过（cchclaude）"}],
        "audit_switches": [{"text": "codex 不可用（额度用完），改由 cchclaude 审查"}]}}}
    text, _ = notify.deploy_message(done)
    assert_telegram_html(text)
    assert text.split("\n")[1] == "🟢 <b>加开关</b> · 推送部署完成"
    assert "🔍 交付前独立审查：第 1 轮审查通过（cchclaude）" in text and "↪ codex 不可用（额度用完），改由 cchclaude 审查" in text
    failed = {**done, "project": {"name": "HaloWebUI", "deploy": {
        "status": "failed", "step": "review", "error": "Codex 第 2/2 轮审查未通过，已暂停自动合并；请查看部署日志后处理"}}}
    text, buttons = notify.deploy_message(failed)
    assert_telegram_html(text)
    assert text.split("\n")[1] == "🔴 <b>加开关</b> · 推送部署失败"
    assert "审查意见在协作台「变更」的部署日志里" in text and buttons[0] == [("🔁 重试推送部署", "cb:dp:t-1")]
    assert "\n\n" not in text.split("推送部署失败", 1)[1]


def test_progress_says_who_took_over_and_why():
    assert progress._event_text("halo_runner", {"phase": "fallback", "runner": "codex", "to": "officlaude",
                                                "reason": "维护中"}) == "codex → officlaude：维护中"
    assert progress._event_text("halo_runner", {"phase": "unavailable", "runner": "codex"}) == "codex 不可用，等你换执行来源"
