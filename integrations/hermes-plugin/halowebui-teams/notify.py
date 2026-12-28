"""Telegram notices for teams: what the user should hear about without having the page open.

* plan ready / plan failed — teams started from Telegram (HaloWebUI hands the plan over through
  ``POST /v1/halo-teams/notify``), with buttons to approve or cancel; a reply re-plans with it.
* a member asks something (runner QUESTION, a Hermes member blocked for input) — a reply answers.
* a task failed or is blocked — retry button; a reply is a note for the member, then a retry.
* the team finished — with the start of the lead's conclusion (waits for it a few minutes). A team
  that ships on its own waits for its push-and-deploy run too and says both in one message.

Where: the chat a team was started from, else (``notify_web_teams``) the owner's linked private
chat. Nothing is sent while the team's page is open in front of the user (HaloWebUI polls its
events with ``visible=1`` every few seconds): the page shows it, and the notice counts as given.
What was announced is kept in the team record (``notified``), so a gateway restart neither
repeats old notices nor loses the next ones; the first look at a team only records where it
stands (no flood of old news when this starts).
"""

from __future__ import annotations

import html
import re
import threading
import time
from pathlib import Path
from typing import Any, Optional

from . import card_text, link, notice_receipts
from .common import logger, now, read_team, update_team
from .runners import with_effort

SEEN_WINDOW = 25            # seconds a visible poll of the team's page counts as "watching"
DONE_WAIT = 6 * 60          # how long the done notice waits for the conclusion
RECENT = 6 * 3600           # finished teams older than this are not looked at
NOTIFIED_KEEP = 200
# What a notice carries of a question, a failure, the lead's reply or the result: all of it (tg.asend
# sends a long notice in several messages); only beyond this is the rest left to the page.
TEXT_MAX = 30000
QUESTION_KEEP = 4000  # a member's question, kept with its message for the buttons under it
ASK_AGAIN = 2 * 3600        # a question still open this long after its notice is brought up once more
ASK_AGAIN_SEEN = 30 * 60    # ... or this long after it was only shown on the team's open page
NIGHT = (23, 8)             # the user's hours in which that waits until morning
DIAGNOSIS_WAIT = 120        # a failure notice waits this long for the lead's diagnosis
DONE_FOLD_OVER = 600        # a result longer than this (characters, as shown) folds in the done notice
ACCEPTANCE_WAIT = 180       # the done notice waits this long for the lead's acceptance check
PROGRESS_FIRST_DELAY = 20
PROGRESS_MILESTONE_GAP = 10
PROGRESS_ACTIVITY_GAP = 30
PROGRESS_EDIT_TRIES = 5     # a card whose edits keep failing is let go (a new one comes while the team works)
DEPLOY_WAIT = 45 * 60       # the done notice waits this long for an automatic push-and-deploy run
DEPLOY_NOTICE_WAIT = 4 * 60  # ... and this long after it for its hand-over (deploy_notice, after the archive)

_seen: dict[str, float] = {}
_seen_lock = threading.Lock()


def mark_seen(team_id: str) -> None:
    with _seen_lock:
        _seen[team_id] = time.time()


def watching(team_id: str) -> bool:
    with _seen_lock:
        return time.time() - _seen.get(team_id, 0) < SEEN_WINDOW


def _own_telegram_origin(origin: Any, owner: Any) -> bool:
    """A Telegram chat started by the Telegram user linked to this owner (nobody else's chat)."""
    return (isinstance(origin, dict) and origin.get("platform") == "telegram" and bool(origin.get("chat_id"))
            and bool(owner) and link.owner_for_telegram(origin.get("user_id")) == str(owner))


def _own_qq_origin(origin: Any, owner: Any) -> bool:
    """A QQ chat started by the QQ user linked to this owner (nobody else's chat)."""
    return (isinstance(origin, dict) and origin.get("platform") == "qqbot" and bool(origin.get("chat_id"))
            and bool(owner) and link.owner_for("qqbot", origin.get("user_id")) == str(owner))


def target_for(team: dict) -> Optional[dict]:
    """Where this team's notices go: {"chat_id", "thread_id"?} or None."""
    origin = team.get("origin") if isinstance(team.get("origin"), dict) else {}
    if _own_telegram_origin(origin, team.get("owner")):
        out = {"chat_id": str(origin["chat_id"])}
        if origin.get("thread_id"):
            out["thread_id"] = str(origin["thread_id"])
        return out
    if origin.get("platform") == "qqbot":
        return None  # started from QQ: QQ is told (remote.py), not Telegram as well
    if link.notify_web_teams():
        chat = link.telegram_chat_for(team.get("owner"))
        if chat:
            return {"chat_id": chat}
    return None


# --- formatting ----------------------------------------------------------------------------------

def esc(text: Any) -> str:
    return html.escape(str(text or ""), quote=False)


def clip(text: Any, limit: int) -> str:
    text = str(text or "").strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


_MD_RULES = (
    (re.compile(r"```[^\n]*\n?"), ""),
    (re.compile(r"^#{1,6}\s*", re.M), ""),
    (re.compile(r"\*\*(.+?)\*\*"), r"\1"),
    (re.compile(r"(?<!\w)[*_](\S.*?\S|\S)[*_](?!\w)"), r"\1"),
    (re.compile(r"`([^`]+)`"), r"\1"),
    (re.compile(r"!\[([^\]]*)\]\([^)]*\)"), r"[图：\1]"),
    (re.compile(r"\[([^\]]+)\]\([^)]*\)"), r"\1"),
    (re.compile(r"^\s*[-*+]\s+", re.M), "• "),
    (re.compile(r"^\s*>\s?", re.M), ""),
    (re.compile(r"^\s*\|?\s*:?-{3,}.*$", re.M), ""),
    (re.compile(r"\n{3,}"), "\n\n"),
)


def plain(markdown: str) -> str:
    """Markdown → readable plain text for a chat message (tables keep their cells)."""
    text = str(markdown or "")
    for pattern, repl in _MD_RULES:
        text = pattern.sub(repl, text)
    text = re.sub(r"^\|(.*)\|\s*$", lambda m: " · ".join(c.strip() for c in m.group(1).split("|") if c.strip()),
                  text, flags=re.M)
    return text.strip()


def duration(seconds: Any) -> str:
    try:
        seconds = max(0, int(seconds))
    except (TypeError, ValueError):
        return ""
    if seconds < 60:
        return f"{seconds} 秒"
    minutes = seconds // 60
    if minutes < 10:  # a quick answer: 1 分 55 秒, not 1 分钟
        return f"{minutes} 分 {seconds % 60} 秒" if seconds % 60 else f"{minutes} 分钟"
    if minutes < 60:
        return f"{minutes} 分钟"
    return f"{minutes // 60} 小时 {minutes % 60} 分钟" if minutes % 60 else f"{minutes // 60} 小时"


RUNNER_LABEL = {"hermes": "Hermes", "reclaude": "reclaude", "cchclaude": "cchclaude", "anyclaude": "anyclaude", "officlaude": "官方 Claude",
                "codex": "codex", "agy": "agy", "offiagy": "offiagy"}


def _open_row(team_id: str, label: str = "🌐 在网页看", suffix: str = "") -> list:
    url = link.team_url(team_id, suffix)
    return [(label, "url:" + url)] if url else []


def _head(team: dict, tail: str, lamp: str = "", *, title: Any = None, html_tail: bool = False) -> list[str]:
    """A notice's two header lines: ``TEAM #1e2199 · /work 深度`` over ``<lamp> <b>title</b> · tail``."""
    return card_text.head(team.get("team_id") or team.get("id"), card_text.mode_word(team),
                          clip(title if title is not None else team.get("title"), 60), tail, lamp=lamp,
                          html_tail=html_tail)


def plan_message(team: dict, *, started: bool = False) -> tuple[str, list]:
    """The plan card: who does what, in which order; approve / cancel. ``started``: the plan was
    approved on its own (「直接开始」) — the same card as a notice, without the buttons."""
    plan = team.get("plan") or {}
    team_id = team["id"]
    members = [m for m in plan.get("members") or [] if isinstance(m, dict)]
    tasks = [t for t in plan.get("tasks") or [] if isinstance(t, dict)]
    head = "已直接开始" if started else "计划好了"
    if plan.get("effort") == "quick":
        head += " · 快答"
    lines = _head(team, head, card_text.RUNNING if started else card_text.YOURS,
                  title=team.get("title") or plan.get("title"))
    if team.get("status") == "start_failed" and team.get("error"):
        lines.append(f"⚠️ 没能直接开始：{esc(clip(team['error'], 300))}。看过计划后可以手动批准。")
    if plan.get("summary"):
        lines.append(esc(clip(plan["summary"], 300)))
    project = plan.get("project") if isinstance(plan.get("project"), dict) else None
    if project and project.get("path"):
        lines.append("")
        ship_hint = "完成后自动合并、推送、部署并清理分支" if team.get("auto_deploy") else "合并、推送与部署由你在协作台决定"
        if team.get("delivery_policy") == "analysis" or plan.get("repo_change") is False:
            ship_hint = "只做分析，不修改仓库、不发布"
        lines.append(f"📁 在项目 <b>{esc(project.get('name'))}</b> 里做：团队开自己的分支，不碰你的工作区；"
                     f"{ship_hint}" + ("（目标里点名了它）" if project.get("auto") else ""))
    elif plan.get("fresh_from"):  # a /work goal that named no project
        lines.append("")
        lines.append("📁 没认出项目，在新目录里做（不提交、不部署）；做完自动清理临时文件，产出留着")
    lines.append("")
    lines.append(f"<b>乘组 {len(members)} 位</b>")
    crew = []
    for m in members[:12]:
        runner = m.get("runner") or m.get("executor") or "hermes"
        note = f"（{esc(clip(m.get('runner_note'), 60))}）" if m.get("runner_note") else ""
        settings = (m.get("runner_settings") or {}).get(runner) or {}
        shown = m.get("model") if runner == "hermes" else settings.get("model")
        effort = settings.get("effort") or ""
        model = f" · {esc(with_effort(shown or '', effort) or ('强度 ' + effort if effort else ''))}" if shown or effort else ""
        pause = "（不可用时暂停问你）" if m.get("on_fail") == "pause" else ""
        crew.append(f"<b>{esc(m.get('name'))}</b> · {esc(clip(m.get('role'), 24))}")
        crew.append(f"  {esc(RUNNER_LABEL.get(runner, runner))}{model}{note}{pause}")
    if len(members) > 12:
        crew.append(f"… 还有 {len(members) - 12} 位")
    if crew:
        lines.append(card_text.blockquote(crew, expandable=len(members) > card_text.EXPAND_OVER))
    strategy = plan.get("strategy") if isinstance(plan.get("strategy"), dict) else {}
    review = (strategy.get("review") or {}).get("text") if strategy else ""
    audit = strategy.get("audit") if isinstance(strategy.get("audit"), dict) else {}
    if review or audit.get("enabled"):
        lines.append("🧭 " + esc(" · ".join(x for x in (review, audit.get("text") if audit.get("enabled") else "") if x)))
    lines.append("")
    lines.append(f"<b>航线 {len(tasks)} 步</b>（最多同时 {plan.get('max_parallel') or 2} 个）")
    keys = {t.get("key"): i for i, t in enumerate(tasks, 1)}
    route = []
    for i, t in enumerate(tasks[:20], 1):
        deps = [str(keys[d]) for d in t.get("depends_on") or [] if d in keys]
        wait = f"（等 {'、'.join(deps)}）" if deps else ""
        route.append(f"{i}. {esc(clip(t.get('title'), 40))} — {esc(t.get('member'))}{wait}")
    if len(tasks) > 20:
        route.append(f"… 还有 {len(tasks) - 20} 个")
    if route:
        lines.append(card_text.blockquote(route))
    lead = (plan.get("lead_model") or {}).get("model") if isinstance(plan.get("lead_model"), dict) else ""
    if lead:
        lines.append(f"负责人模型：{esc(lead)}")
    lines.append("")
    if started:
        lines.append("<i>成员已经开始干活，完成或需要你时我会告诉你；回复完成通知可以对负责人说要改什么。</i>")
        row = _open_row(team_id, "🌐 看工作台")
        return "\n".join(lines), [row] if row else []
    lines.append("<i>回复这条消息写修改意见，负责人会按意见重新规划。</i>")
    buttons = [[("✅ 批准并开始", f"cb:ap:{team_id}"), ("✖ 取消", f"cb:cx:{team_id}")]]
    row = _open_row(team_id)
    if row:
        buttons.append(row)
    return "\n".join(lines), buttons


def plan_failed_message(team: dict) -> tuple[str, list]:
    team_id = team["id"]
    text = "\n".join([*_head(team, "负责人没做出计划", card_text.TROUBLE),
                      f"⚠️ {esc(clip(team.get('error') or '原因未知', 600))}", "",
                      "<i>回复这条消息补充要求，会按它重新规划。</i>"])
    buttons = [[("🔄 重新规划", f"cb:rp:{team_id}"), ("✖ 取消", f"cb:cx:{team_id}")]]
    row = _open_row(team_id)
    if row:
        buttons.append(row)
    return text, buttons


def _member_role(team: dict, name: str) -> str:
    for m in team.get("members") or []:
        if m.get("name") == name:
            return m.get("role") or ""
    return ""


def _task_label(task: dict) -> str:
    return esc(clip(" ".join(filter(None, (str(task.get("key") or ""), str(task.get("title") or "")))), 48))


def asked_text(task: dict) -> str:
    """What a member that waits for the user wants to know, in its own words ("" when it wrote none)."""
    return str((task.get("current_run") or {}).get("question") or task.get("block_reason") or "")


def ask_message(team: dict, task: dict, *, waited: int = 0) -> tuple[str, list]:
    """A member's question with its options as buttons; *waited*: it is brought up again after so long."""
    from . import asks

    question = asked_text(task) or "（没有写问题内容，去网页看日志）"
    asked = asks.questions(asked_text(task))
    role = _member_role(team, task.get("member"))
    who = f"{esc(task.get('member'))}{f'（{esc(role)}）' if role else ''}"
    lines = [*_head(team, f"还在等你回复（{duration(waited)}了）" if waited else "等你回复", card_text.YOURS), f"❓ {who} 在任务「{_task_label(task)}」里问你：",
             card_text.blockquote([esc(clip(plain(question), TEXT_MAX))])]  # what to answer: never folded
    lead_line, lead_buttons = _diagnosis_lines(team, task)
    how = ("点一个选项就是回答；都不合适就直接回复这条消息。" if asks.one_tap(asked) else
           "点选项勾好后按「就这样回答」；也可以直接回复这条消息。") if asked else "直接回复这条消息就是回答它。"
    text = "\n".join(line for line in lines if line) + lead_line + f"\n\n<i>{how}</i>"
    buttons = asks.rows(team["team_id"], asked) if asked else []
    if lead_buttons:
        buttons.append(lead_buttons)
    row = _open_row(team["team_id"])
    if row:
        buttons.append(row)
    return text, buttons


def _diagnosis_lines(team: dict, task: dict) -> tuple[str, list]:
    """The lead's take on a stopped task, for a notice: text and the 「按建议处理」 button."""
    diagnosis = task.get("diagnosis") or {}
    if diagnosis.get("status") != "ready":
        return "", []
    text = f"\n\n🩺 <b>负责人判断</b>：{esc(clip(diagnosis.get('cause'), 400))}"
    action = diagnosis.get("action")
    if action == "ask_user":
        return text + f"\n❓ 需要你决定：{esc(clip(diagnosis.get('note'), 600))}", []
    detail = {"retry_with_note": f"带说明重试——「{esc(clip(diagnosis.get('note'), 400))}」",
              "switch_runner": f"换成 {esc(diagnosis.get('runner'))} 重试",
              "skip": "跳过这个任务，后面的任务照常开始", "retry": "原样重试"}.get(action, "")
    return text + f"\n💡 建议：{detail}", [("✅ 按建议处理", f"cb:dx:{team['team_id']}:{task['id']}")]


def fail_message(team: dict, task: dict) -> tuple[str, list]:
    word = "受阻" if task.get("sub_status") == "blocked" else "失败"
    lines = [*_head(team, f"任务{word}", card_text.TROUBLE),
             f"⚠️ {esc(task.get('member'))} 的任务「{_task_label(task)}」{word}：",
             card_text.quote_text(esc(clip(plain(task.get('block_reason') or '原因未知'), TEXT_MAX)))]
    lead_line, first = _diagnosis_lines(team, task)
    text = "\n".join(line for line in lines if line) + lead_line + "\n\n<i>回复这条消息写补充说明，会带着说明重试。</i>"
    buttons = [[*first, ("🔁 重试", f"cb:rt:{team['team_id']}:{task['id']}")]]
    row = _open_row(team["team_id"])
    if row:
        buttons.append(row)
    return text, buttons


ACCEPTANCE_LINES = 8


def acceptance_lines(acceptance: dict) -> list[str]:
    """The acceptance in a message (HTML): how many requirements passed, then one line for each that did
    not — and, while there is room, what the others passed on."""
    from . import acceptance as report

    met = acceptance.get("verdict") == "met"
    items = acceptance.get("items")
    if not isinstance(items, list) or not items:  # judged before there were items
        if met:
            return ["🎯 负责人验收：目标已达成"]
        return [f"🎯 负责人验收：{esc(clip(acceptance.get('summary'), 200)) or '没有完全达成'}",
                *(f"  ○ {esc(clip(g.get('title'), 40))}：{esc(clip(g.get('detail'), 160))}"
                  for g in (acceptance.get("gaps") or [])[:5])]
    lines = [f"🎯 负责人验收：{'目标已达成' if met else '还有要求没达成'}（{report.headline(acceptance)}）"]
    ordered = sorted(items, key=lambda i: report.BLOCKING.index(i["grade"]) if i.get("grade") in report.BLOCKING
                     else 9 if i.get("result") == "pass" else 5)
    lines += [f"  {esc(clip(report.item_line(i), 160))}" for i in ordered[:ACCEPTANCE_LINES]]
    if len(ordered) > ACCEPTANCE_LINES:
        lines.append(f"  … 其余 {len(ordered) - ACCEPTANCE_LINES} 项见工作台")
    if refills := acceptance.get("refills"):
        lines.append(f"  🔧 已补做 {len(refills)} 次")
    return lines


def done_message(team: dict, snap: dict, markdown: str, *, separate_deploy: bool = False) -> tuple[str, list]:
    from . import progress, vault_archive

    tasks = snap.get("tasks") or []
    done = sum(1 for t in tasks if t.get("status") in ("done", "archived"))
    started = team.get("approved_at") or team.get("created_at") or 0
    # Until the answer was ready: the conclusion and its check come after the last task.
    conclusion = team.get("conclusion") or {}
    finished = max(team.get("completed_at") or 0, conclusion.get("generated_at") or 0,
                   (conclusion.get("acceptance") or {}).get("at") or 0) or now()
    took = duration(finished - started) if started else ""
    # a result whose release is held back or failed is not 「完成」: the header says what is left to decide
    held = None if separate_deploy else progress.release_open(team)
    lines = _head(team, f"做完了，{held['label']}" if held else "完成",
                  card_text.DONE if not held else card_text.TROUBLE if held["state"] == "failed" else
                  card_text.RUNNING if held["state"] == "recovering" else card_text.YOURS)
    cells = card_text.bar(done, len(tasks))
    lines.append((f"<code>{cells}</code> " if cells else "") + f"{done}/{len(tasks)} 个任务"
                 + (f" · 用时 {took}" if took else ""))
    # then, each on its own lines: the check against the goal, how it shipped (or its branch), the archive
    sections: list[str] = []
    acceptance = (team.get("conclusion") or {}).get("acceptance") or {}
    if acceptance.get("status") == "ready":
        sections += acceptance_lines(acceptance)
    project = team.get("project") or {}
    can_deploy_btn = False
    shipped = [] if separate_deploy else deploy_lines(team)
    deploy_action = _deploy_section(team)[3] if shipped else []
    if shipped:
        sections += shipped
    elif separate_deploy:
        sections.append("🚀 部署结果另行通知")
    elif project.get("branch"):
        from . import projects

        try:
            change = projects.changes(team)
        except Exception:  # noqa: BLE001 — the notice goes out without the change line
            change = {}
        dep = project.get("deploy") if isinstance(project.get("deploy"), dict) else {}
        if change.get("available"):
            has_diff = bool(change.get("commits") or change.get("pending"))
            if dep.get("status") == "running":
                tail_hint = "正在自动推送部署，完成后会通知你"
            elif dep.get("status") == "succeeded":
                tail_hint = "已完成推送部署"
            elif team.get("auto_deploy") and has_diff:
                tail_hint = "已开启自动部署，马上自动合并、推送、部署并清理分支"
            else:
                tail_hint = "还没合并——在工作台「变更」里看差异，或直接点下方「推送部署」"
                can_deploy_btn = has_diff
            sections.append(f"📁 {esc(project.get('name'))} · 分支 <code>{esc(project['branch'])}</code>："
                            f"{len(change.get('files') or [])} 个文件 +{change.get('added', 0)} −{change.get('removed', 0)}，"
                            f"{tail_hint}")
        elif dep.get("status") == "succeeded":
            sections.append(f"🚀 {esc(project.get('name'))} 已推送部署并清理分支（<code>{esc((dep.get('sha') or '')[:8])}</code>）")
    sections += (_archive_lines(team) if shipped
                 else [line for line in [vault_archive.summary_line(conclusion.get("vault_archive"), html_mode=True)] if line])
    if sections:
        lines += ["", *sections]
    body = plain(markdown) if markdown else ""
    if not body:
        body = "\n".join(f"{card_text.LAMPS.get(t.get('status'), '•')} {t.get('title')}：{plain(t.get('result') or '')[:200]}"
                         for t in tasks[:8])
    tail = "\n\n<i>回复这条消息对负责人说要追加或修改什么。</i>"
    body = clip(body, TEXT_MAX)  # the notice's main part: a short one is shown whole, a long one folds
    result = card_text.blockquote([esc(body)], expandable=len(body) > DONE_FOLD_OVER)
    text = "\n".join(lines) + (f"\n\n{result}" if result else "") + tail
    actions = [*deploy_action]
    if can_deploy_btn:
        actions.append(("🚀 推送部署", f"cb:dp:{team['team_id']}"))
    if acceptance.get("status") == "ready" and acceptance.get("gaps") and acceptance.get("verdict") != "met":
        actions.append(("🛠 让团队补上", f"cb:fx:{team['team_id']}"))
    if markdown and not vault_archive.kept(team) and not _archive_promised(team):
        actions.append(_save_button(team))
    buttons = [actions] if actions else []
    buttons.append([*_open_row(team["team_id"], "📄 阅读结论", "/conclusion"), *_open_row(team["team_id"], "🌐 工作台")])
    if shipped:
        buttons.append(_ci_button(team))
    return text, [b for b in buttons if b]


def _deployment(team: dict) -> dict:
    dep = (team.get("project") or {}).get("deploy")
    return dep if isinstance(dep, dict) else {}


def _round_deployment(team: dict) -> dict:
    """The push-and-deploy run of this round: one started after the team last finished (a
    later round's done notice does not carry the last round's deployment)."""
    dep = _deployment(team)
    return dep if int(dep.get("started_at") or 0) >= int(team.get("completed_at") or 0) else {}


def _deploy_section(team: dict) -> tuple[str, str, list[str], list]:
    """(lamp, headline, lines, action) of the team's finished push-and-deploy run (HTML), for its own
    notice and for the done notice that carries it."""
    project = team.get("project") or {}
    dep = _deployment(team)
    status = dep.get("status") or ""
    proj = esc(project.get("name") or "项目")
    sha = esc((dep.get("sha") or "")[:8])
    took = duration(dep.get("seconds")) if dep.get("seconds") else ""
    if status == "succeeded":
        lines = [f"📁 {proj} · <code>{esc(dep.get('base_branch') or 'main')}</code>"
                 + (f" ({sha})" if sha else "") + (f" · 用时 {took}" if took else "")]
        if dep.get("profile_label"):
            lines.append(f"流程：{esc(dep['profile_label'])}")
        review = next((step for step in dep.get("steps") or [] if step.get("key") == "review"), None)
        if review and review.get("status") == "done" and review.get("detail"):
            lines.append(f"🔍 交付前独立审查：{esc(review['detail'])}")
        lines += _switch_lines(dep)
        if dep.get("cleanup"):
            lines.append("🧹 已清理团队分支与 worktree")
        if dep.get("note"):
            lines.append(f"💡 {esc(dep['note'])}")
        return card_text.DONE, "推送部署完成", lines, []
    if status == "skipped":
        # what did not pass stays unsolved when it ships anyway: asked once more (tg.py 「da」)
        return (card_text.YOURS, "发布被扣下，等你决定" if dep.get("hold") else "没有自动发布，等你决定",
                [f"📁 {proj}", "└ " + esc(clip(dep.get("error") or "未满足自动部署条件", 500))],
                [("🚀 仍然发布", f"cb:da:{team['team_id']}")])
    if dep.get("ended_by_user"):
        return (card_text.STOPPED, "你终止了推送部署",
                [f"📁 {proj}", "💡 " + esc(clip(dep.get("note") or "团队分支和已有提交都保留", 300))],
                [("🚀 重新推送部署", f"cb:dp:{team['team_id']}")])
    steps = card_text.rail((esc(clip(step.get("label") or step.get("key"), 34)), step.get("status"))
                           for step in (dep.get("steps") or [])[:8] if isinstance(step, dict))
    lines = [f"📁 {proj}" + (f" ({sha})" if sha else "") + (f" · 用时 {took}" if took else ""),
             *([steps] if steps else []),
             "⚠️ " + esc(clip(dep.get("error") or "原因未知，请到协作台「变更」查看日志", 800)), *_switch_lines(dep)]
    if (dep.get("auto_recover") or {}).get("status") in ("pending", "started"):
        # release_repair.py retries or repairs it on its own: nothing for the user to press
        return card_text.RUNNING, "推送部署失败，正在自动处理", [*lines, "🔧 " + esc(clip(dep.get("note"), 300))], []
    if dep.get("note"):
        lines.append("💡 " + esc(clip(dep["note"], 300)))
    if dep.get("step") == "review":
        lines.append("审查意见在协作台「变更」的部署日志里；处理好后点「重试推送部署」。")
    return card_text.TROUBLE, "推送部署失败", lines, [("🔁 重试推送部署", f"cb:dp:{team['team_id']}")]


def _switch_lines(dep: dict) -> list[str]:
    """Reviewers / fixers of the review before release that took over, and why."""
    return [f"↪ {esc(clip((s or {}).get('text'), 200))}" for s in (dep.get("audit_switches") or [])[-3:]]


def deploy_lines(team: dict) -> list[str]:
    """This round's finished push-and-deploy run as lines of the done notice (HTML); [] when none."""
    if _round_deployment(team).get("status") not in ("succeeded", "failed", "skipped"):
        return []
    _lamp, headline, lines, _action = _deploy_section(team)
    return [f"🚀 {headline}", *lines]


def _save_button(team: dict) -> tuple[str, str]:
    return "📚 存入知识库", f"cb:kb:{team['team_id']}"


def _archive_promised(team: dict) -> bool:
    """The archive runs once the gateway is back; archive_notice then says how it went."""
    archive = (team.get("conclusion") or {}).get("vault_archive") or {}
    return archive.get("status") == "pending" and bool(archive.get("after_reload"))


def _archive_lines(team: dict) -> list[str]:
    from . import vault_archive

    archive = (team.get("conclusion") or {}).get("vault_archive") or {}
    summary = vault_archive.summary_line(archive, html_mode=True)
    if summary:
        return [summary]
    if _archive_promised(team):
        return ["📚 Obsidian：网关重启加载新插件后自动归档，结果另行通知"]
    return []


def _ci_button(team: dict) -> list:
    url = _deployment(team).get("ci_url")
    return [("🔗 查看 CI", "url:" + str(url))] if url else []


def deploy_message(team: dict) -> tuple[str, list]:
    """Telegram notice for a finished / failed / skipped push-and-deploy run."""
    lamp, headline, lines, action = _deploy_section(team)
    lines = [*_head(team, headline, lamp), *lines, *_archive_lines(team)]
    if _deployment(team).get("hold") and ((team.get("conclusion") or {}).get("acceptance") or {}).get("gaps"):
        action = [("🛠 让团队补上", f"cb:fx:{team['team_id']}"), *action]
    buttons = [action] if action else []
    row = [*_ci_button(team), *_open_row(team["team_id"], "🌐 打开协作台")]
    if row:
        buttons.append(row)
    return "\n".join(lines), buttons


def done_key(team: dict) -> str:
    rounds = int(team.get("round") or 0)
    return "done" if not rounds else f"done:{rounds}"


def _deploy_key(dep: dict) -> str:
    return f"deploy:{dep.get('status')}:{dep.get('finished_at') or dep.get('started_at') or 0}"


def waits_for_deploy(team: dict) -> bool:
    """Whether the done notice of a team that ships on its own still waits for its deployment, so
    that the result and how it shipped go out as one message (bounded: a run that hangs, or a
    hand-over that never comes, lets the done notice go on its own)."""
    from . import chat_progress

    dep = _round_deployment(team)
    status = dep.get("status")
    if status == "running":
        return now() - int(dep.get("started_at") or now()) < DEPLOY_WAIT
    if status in chat_progress.DEPLOY_TERMINAL:
        key = _deploy_key(dep)
        return (key != team.get("tg_deploy_ready") and key not in (team.get("notified") or [])
                and now() - int(dep.get("finished_at") or now()) < DEPLOY_NOTICE_WAIT)
    project = team.get("project") or {}
    if not (team.get("auto_deploy") and project.get("branch") and not project.get("discarded_at")):
        return False  # (a goal judged unmet still waits: its skipped deployment is said with it)
    conclusion = team.get("conclusion") or {}
    settled = max(int(team.get("completed_at") or 0), int(conclusion.get("generated_at") or 0),
                  int((conclusion.get("acceptance") or {}).get("at") or 0))
    return bool(settled) and now() - settled < chat_progress.AUTO_DEPLOY_GRACE  # yet to start (never: no diff)


def _qq_done_notice_to_come(team: dict) -> bool:
    """QQ's job still expects to send the combined completion."""
    if done_key(team) in (team.get("notified") or []) or watching(team["team_id"]):
        return False
    origin = team.get("origin") if isinstance(team.get("origin"), dict) else {}
    if _own_qq_origin(origin, team.get("owner")):
        from . import remote

        job = remote.jobs().get(f"team:{team['team_id']}") or {}
        return bool(job) and not job.get("done_sent")
    return False


def _tg_delivery(team: dict, target: dict, key: str) -> str:
    return notice_receipts.delivery_key(team.get("owner"), team["team_id"], target["chat_id"],
                                        target.get("thread_id"), key)


def _standalone_deploy(team: dict, target: dict, key: str) -> bool:
    """Only this exact result can ride with a not-yet-attempted completion of the same round."""
    from . import tg as telegram

    if team.get("state") != "completed" or not _round_deployment(team):
        return True
    done = done_key(team)
    # A visible page or an already-acknowledged completion will not send a new combined card.
    # Pin a standalone route in that case; a concurrent tick must not include it as well.
    separate = (done in (team.get("notified") or []) or watching(team["team_id"])
                or now() - int(team.get("completed_at") or 0) > RECENT)
    state, included = telegram.completion_deployment(_tg_delivery(team, target, done), pin=separate)
    return state != "new" and included != key


def deploy_notice(slug: str, team: dict) -> Optional[int]:
    """Send a Telegram (or QQ, when started from QQ) notice once the deploy pipeline reaches a
    terminal state — unless the team's done notice is still to go: that one says it."""
    dep = _deployment(team)
    if dep.get("status") not in ("succeeded", "failed", "skipped"):
        return None
    key = _deploy_key(dep)
    if key in (team.get("notified") or []):
        return None
    target = target_for(team)
    if target is not None:
        # Handoff readiness is not a delivery receipt. The tick can retry an explicit
        # rejection after this one-shot callback returns (or acknowledge a combined notice).
        if team.get("tg_deploy_ready") != key:
            update_team(slug, lambda rec: rec.update(tg_deploy_ready=key))
        if not _standalone_deploy(team, target, key):
            return None
    elif team.get("state") == "completed" and _qq_done_notice_to_come(team):
        _remember(slug, [key])  # QQ retains its own job-based handoff
        return None
    return _send_team_notice(slug, team, key, deploy_message(team), ci_url=dep.get("ci_url"))


def _tick_deploy_handoff(slug: str, team: dict, target: dict) -> None:
    """Retry independently of completion, even if the archive callback was interrupted."""
    from . import tg as telegram

    dep = _deployment(team)
    if dep.get("status") not in ("succeeded", "failed", "skipped"):
        return
    key = _deploy_key(dep)
    if key in (team.get("notified") or []):
        return
    if key != team.get("tg_deploy_ready"):
        # Give the archive callback a chance first. No backfill of historical releases:
        # only recover the follow-up of a completion already attempted on this route.
        age = now() - int(dep.get("finished_at") or now())
        if not DEPLOY_NOTICE_WAIT <= age < RECENT:
            return
        state, included = telegram.completion_deployment(_tg_delivery(team, target, done_key(team)))
        if state != "pinned" or included == key:
            return
    if _standalone_deploy(team, target, key):
        _send_team_notice(slug, team, key, deploy_message(team), ci_url=dep.get("ci_url"))


def online_notice(slug: str, team: dict) -> Optional[int]:
    """What the look at the live service found wrong, or that it could not be done (online_check.py)."""
    from . import acceptance as report

    acceptance = (team.get("conclusion") or {}).get("acceptance") or {}
    online = acceptance.get("online") or {}
    if online.get("status") not in ("done", "failed"):
        return None
    open_items = [i for i in acceptance.get("items") or []
                  if i.get("result") != "pass" and (i.get("online") or i.get("grade") == "after_release")]
    failed = bool(online.get("failed"))
    headline = "上线后核验发现问题" if failed else "上线后有要求没能核验"
    lines = [*_head(team, headline, card_text.TROUBLE if failed else card_text.YOURS)]
    if online.get("status") == "failed":
        lines.append(f"⚠️ 核验没做成：{esc(clip(online.get('error'), 200)) or '原因未知'}")
    lines += [esc(clip(f"{report.RESULT_MARK[i['result']]} {i['title']}" + (f"：{i['detail']}" if i.get("detail") else ""), 260))
              for i in open_items[:ACCEPTANCE_LINES]]
    buttons = [row for row in ([("🛠 让团队补上", f"cb:fx:{team['team_id']}")] if failed else [],
                               _open_row(team["team_id"], "🌐 打开协作台")) if row]
    return _send_team_notice(slug, team, f"online:{online.get('at')}", ("\n".join(lines), buttons))


def archive_notice(slug: str, team: dict) -> Optional[int]:
    from . import vault_archive

    entry = (team.get("conclusion") or {}).get("vault_archive") or {}
    summary = vault_archive.summary_line(entry, html_mode=True)
    version = entry.get("version_key")
    if not summary or not version:
        return None
    text = "\n".join(_head(team, summary.removeprefix("📚 "), "📚", html_tail=True))
    buttons = [] if vault_archive.kept(team) else [[_save_button(team)]]  # not written: still the user's call
    return _send_team_notice(slug, team, f"archive:{version}", (text, buttons))


def _send_team_notice(slug: str, team: dict, key: str, message: tuple[str, list], *,
                      ci_url: str | None = None) -> Optional[int]:
    from . import tg as telegram

    if key in ((read_team(slug) or team).get("notified") or []):
        return None
    text, buttons = message
    origin = team.get("origin") if isinstance(team.get("origin"), dict) else {}
    if _own_qq_origin(origin, team.get("owner")):
        from . import remote

        if not remote.ready("qqbot"):
            return None
        lines = [remote.html_text(text)]
        if ci_url:
            lines.append(f"🔗 CI：{ci_url}")
        url = link.team_url(team["team_id"])
        if url:
            lines.append(f"🌐 协作台：{url}")
        job = {"platform": "qqbot", "chat_id": str(origin["chat_id"]),
               **({"thread_id": str(origin["thread_id"])} if origin.get("thread_id") else {})}
        active = remote.jobs().get(f"team:{team['team_id']}") or {}
        if all(active.get(field) == job.get(field) for field in ("platform", "chat_id", "thread_id")) \
                and active.get("owner") == team.get("owner"):
            job["reply_to"] = active.get("reply_to")
        if remote.send(job, "\n".join(lines)):
            _remember(slug, [key])
            return 1
        return None
    if not telegram.ready():
        return None
    target = target_for(team)
    if target is None:
        return None
    kwargs = {"delivery_key": _tg_delivery(team, target, key)} if key.startswith("deploy:") else {}
    message_id = telegram.send(target["chat_id"], text, buttons, thread_id=target.get("thread_id"), **kwargs)
    if message_id is not None:
        _remember(slug, [key])
    return message_id


def change_message(team: dict, entry: dict) -> tuple[str, list]:
    """The lead's answer to something said from Telegram: its reply and, when there is one, the
    plan change to apply or discard."""
    team_id = team["team_id"]
    if entry.get("status") == "failed":
        lines = [*_head(team, "负责人没能给出调整", card_text.TROUBLE), f"⚠️ {esc(clip(entry.get('error'), 600))}", "",
                 "<i>回复这条消息再说一次。</i>"]
        return "\n".join(lines), [r for r in [_open_row(team_id)] if r]
    proposal = entry.get("proposal") or {}
    ready = entry.get("status") == "ready"
    lines = _head(team, "负责人回复", card_text.YOURS if ready else card_text.DONE)
    if reply := card_text.quote_text(esc(clip(proposal.get("reply"), TEXT_MAX))):
        lines.append(reply)
    if ready:
        changes = []
        for m in proposal.get("add_members") or []:
            runner = m.get("runner") or m.get("executor") or "hermes"
            changes.append(f"＋ 成员 {esc(m.get('name'))} · {esc(clip(m.get('role'), 24))} · {esc(RUNNER_LABEL.get(runner, runner))}")
        for t in proposal.get("add_tasks") or []:
            wait = f"（等 {'、'.join(t.get('depends_on') or [])}）" if t.get("depends_on") else ""
            changes.append(f"＋ {esc(t.get('key'))} {esc(clip(t.get('title'), 40))} — {esc(t.get('member'))}{esc(wait)}")
        for t in proposal.get("edit_tasks") or []:
            changes.append(f"± {esc(t.get('key'))} {esc(clip(t.get('title'), 40))}：改写说明{'并重试' if t.get('retry') else ''}")
        for t in proposal.get("cancel_tasks") or []:
            changes.append(f"✗ 取消 {esc(t.get('key'))} {esc(clip(t.get('title'), 40))}")
        lines += ["", "<b>计划变更</b>（应用后才生效）", *filter(None, [card_text.blockquote(changes)])]
        for note in proposal.get("notes") or []:
            lines.append(f"<i>注意：{esc(clip(note, 200))}</i>")
        if team.get("state") == "completed":
            lines.append("<i>团队已经做完：应用后重新开工，做完会重写结论。</i>")
        lines += ["", "<i>回复这条消息可以让负责人再改。</i>"]
        buttons = [[("✅ 应用变更", f"cb:ca:{team_id}:{entry['id']}"), ("✖ 放弃", f"cb:cd:{team_id}:{entry['id']}")]]
    else:
        lines += ["", "<i>不需要改计划。回复这条消息可以接着说。</i>"]
        buttons = []
    row = _open_row(team_id)
    if row:
        buttons.append(row)
    return "\n".join(lines), buttons


def change_notice(team: dict, entry: dict, target: dict) -> Optional[int]:
    from . import tg as telegram

    if not telegram.ready():
        return None
    text, buttons = change_message(team, entry)
    message_id = telegram.send(target["chat_id"], text, buttons, thread_id=target.get("thread_id"))
    if message_id is not None:
        telegram.remember_message(target["chat_id"], message_id, {
            "team": team["team_id"], "kind": "change", "change": entry.get("id"), "owner": team.get("owner"),
            "text": clip(entry.get("text"), 600)})
    return message_id


# --- what is new ---------------------------------------------------------------------------------

def pending(team: dict, snap: dict) -> list[tuple[str, str, Optional[dict]]]:
    """Every notice this team's state calls for now: (key, kind, task). Keys are stable, so a notice
    goes out once per attempt (a retried task that asks again is a new notice)."""
    out = []
    for task in snap.get("tasks") or []:
        sub = task.get("sub_status")
        attempt = task.get("attempts") or 0
        if sub not in ("waiting_user", "failed", "blocked"):
            continue
        # Held back while the lead is still working out what went wrong (a bounded wait).
        diagnosis = ((team.get("diagnoses") or {}).get(task["id"])) or {}
        thinking = (diagnosis.get("status") == "thinking" and int(diagnosis.get("attempt") or -1) == attempt
                    and now() - int(diagnosis.get("started_at") or 0) < DIAGNOSIS_WAIT)
        if thinking:
            continue
        if sub == "waiting_user":
            out.append((f"ask:{task['id']}:{attempt}", "ask", task))
        else:
            out.append((f"fail:{task['id']}:{attempt}", "fail", task))
    if (snap.get("team") or {}).get("phase") == "completed":
        from . import illustrate, vault_archive

        entry = team.get("conclusion") or {}
        waited = now() - int(team.get("completed_at") or now())
        checking = ((entry.get("acceptance") or {}).get("status") == "checking"
                    and now() - int((entry.get("acceptance") or {}).get("started_at") or 0) < ACCEPTANCE_WAIT)
        # a picture being drawn (on request, or HALO_TEAMS_AUTO_ILLUSTRATE=1) goes out with the notice (bounded by illustrate.WAIT)
        ready = (entry.get("status") in ("ready", "failed") and not checking and not illustrate.drawing(entry)
                 and not vault_archive.is_active(entry.get("vault_archive"))) or waited >= DONE_WAIT
        if ready and not waits_for_deploy(team):
            out.append((done_key(team), "done", None))
    return out


def _conclusion_markdown(team: dict) -> str:
    """The result's text for the done notice (its picture goes as a picture of its own)."""
    from . import conclusion, illustrate

    if (team.get("conclusion") or {}).get("status") != "ready":
        return ""
    path = conclusion.conclusion_path(team)
    try:
        text = path.read_text(encoding="utf-8", errors="replace") if path is not None and path.exists() else ""
    except OSError:
        return ""
    return illustrate.strip(text) if picture_of(team) else text


def picture_of(team: dict) -> Optional[Path]:
    """The result's drawn picture in the team's workspace, if there is one."""
    entry = (team.get("conclusion") or {}).get("illustration") or {}
    workspace = team.get("workspace") or ""
    if entry.get("status") != "ready" or not entry.get("path") or not workspace:
        return None
    root = Path(workspace).resolve()
    path = (root / entry["path"]).resolve()
    return path if path.is_relative_to(root) and path.is_file() else None


def _remember(slug: str, keys: list[str]) -> None:
    def apply(rec: dict) -> None:
        known = [k for k in rec.get("notified") or [] if k not in keys]
        rec["notified"] = (known + keys)[-NOTIFIED_KEEP:]

    update_team(slug, apply)


def anchor_tg_progress(slug: str, chat_id: Any, thread_id: Any, message_id: Optional[int],
                       milestone_sig: str, full_sig: str, *, finalized: bool = False,
                       expected: Optional[dict] = None, failures: int = 0) -> None:
    """Persist the live card; an in-flight automatic edit must not replace a newer manual card."""
    def apply(rec: dict) -> None:
        if expected is not None and (rec.get("tg_progress") or {}) != expected:
            return
        rec["tg_progress"] = {"chat_id": str(chat_id), "thread_id": str(thread_id) if thread_id else None,
                              "message_id": message_id, "milestone_sig": milestone_sig, "full_sig": full_sig,
                              "last_edit_at": now(), "finalized": finalized,
                              **({"failures": failures} if failures else {})}

    update_team(slug, apply)


def _tick_progress(slug: str, team: dict, snap: dict, target: dict) -> None:
    from . import chat_progress, tg as telegram

    if not link.telegram_progress_enabled() or watching(team["team_id"]):
        return
    view = chat_progress.view_from_snapshot(snap, team)
    stage = view["stage_key"]
    milestone, full = chat_progress.fingerprints(view)
    pg = team.get("tg_progress") or {}
    chat_id, thread_id = target["chat_id"], target.get("thread_id")
    message_id = pg.get("message_id") if (pg.get("chat_id"), pg.get("thread_id")) == (chat_id, thread_id) else None
    round_no = int(team.get("round") or 0)
    done_key = f"done:{round_no}" if round_no else "done"
    deployment_finished = (view["deploy"] or {}).get("status") in chat_progress.DEPLOY_TERMINAL
    finalized = stage == "stopped" or (stage == "done" and not chat_progress.is_active(view)
                                       and (done_key in (team.get("notified") or []) or deployment_finished))
    if message_id is not None:
        if stage == "done" and not chat_progress.is_active(view) and not finalized:
            return
        if finalized and pg.get("finalized") and milestone == pg.get("milestone_sig"):
            return
        gap = now() - (pg.get("last_edit_at") or 0)
        if pg.get("failures") and gap < PROGRESS_MILESTONE_GAP:
            return  # the last edit failed: retry at the milestone pace, not on every bridge tick
        milestone_changed = milestone != pg.get("milestone_sig") and gap >= PROGRESS_MILESTONE_GAP
        activity_changed = full != pg.get("full_sig") and gap >= PROGRESS_ACTIVITY_GAP
        if not (finalized or milestone_changed or activity_changed):
            return
        text, buttons = chat_progress.render_telegram(view, finalized=finalized)
        result = telegram.edit(chat_id, message_id, text, buttons)
        if result == "failed":  # keep the old signatures so the change is retried; give up after a few tries
            failures = int(pg.get("failures") or 0) + 1
            give_up = failures >= PROGRESS_EDIT_TRIES
            anchor_tg_progress(slug, chat_id, thread_id, None if give_up else message_id,
                               pg.get("milestone_sig") or "", pg.get("full_sig") or "",
                               finalized=finalized if give_up else bool(pg.get("finalized")),
                               failures=0 if give_up else failures, expected=pg)
            return
        anchor_tg_progress(slug, chat_id, thread_id, None if result == "gone" else message_id,
                           milestone, full, finalized=finalized, expected=pg)
        return

    started = view["started_at"]
    if stage not in chat_progress.LIVE_MOVING_STAGES or not (
        (started and now() - started >= PROGRESS_FIRST_DELAY) or view["done"] or stage in chat_progress.POST_RUN_STAGES
    ):
        return
    text, buttons = chat_progress.render_telegram(view)
    message_id = telegram.send(chat_id, text, buttons, thread_id=thread_id, silent=True)
    if message_id is not None:
        anchor_tg_progress(slug, chat_id, thread_id, message_id, milestone, full, expected=pg)
        telegram.remember_message(chat_id, message_id, {"team": team["team_id"], "kind": "progress",
                                                       "owner": team.get("owner")})


def _night() -> bool:
    """Whether it is night where the user is (Hermes' own clock; 北京时间 without one)."""
    try:
        from hermes_time import now as clock

        hour = clock().hour
    except Exception:  # noqa: BLE001 — outside Hermes
        from datetime import datetime

        from .quota import BEIJING

        hour = datetime.now(BEIJING).hour
    start, end = NIGHT
    return hour >= start or hour < end


def _open_asks(slug: str, team: dict, asks: list[str], known: set, seen: bool) -> dict:
    """{key: {"at", "seen"?}} of the questions that wait: since when, and whether the notice was left
    out because the user had the team's page open. Kept in the record; answered ones drop out."""
    before = team.get("open_asks") or {}
    waits = {key: before.get(key) or {"at": now(), **({"seen": True} if seen and key not in known else {})} for key in asks}
    if waits != before:
        update_team(slug, lambda rec: rec.update(open_asks=waits))
    return waits


def tick_board(slug: str, team: dict) -> None:
    """One look at one team board (from the bridge loop in the gateway)."""
    from . import tg as telegram

    if not telegram.ready():
        return
    state = team.get("state")
    if state not in ("running", "paused", "completed", "stopped"):
        return
    pg = team.get("tg_progress") or {}
    deploy = (team.get("project") or {}).get("deploy") or {}
    if state == "stopped" and (not pg.get("message_id") or pg.get("finalized")):
        return
    target = target_for(team)
    if target is None:
        return
    if state == "completed" and now() - int(team.get("completed_at") or 0) > RECENT and not (
        deploy.get("status") == "running" or (pg.get("message_id") and not pg.get("finalized"))
    ):
        if now() - int(deploy.get("finished_at") or 0) < RECENT:
            _tick_deploy_handoff(slug, team, target)
        return
    from .teams import snapshot

    snap = snapshot(team["team_id"])
    team = read_team(slug) or team  # the snapshot may just have marked it completed
    found = pending(team, snap) if state != "stopped" else []
    dep = _round_deployment(team)
    bundled = _deploy_key(dep) if dep.get("status") in ("succeeded", "failed", "skipped") else None
    if "notified" not in team:
        _remember(slug, [key for key, _kind, _task in found])
        return
    known = set(team.get("notified") or [])
    new = [(key, kind, task) for key, kind, task in found if key not in known]
    _tick_deploy_handoff(slug, team, target)
    seen = watching(team["team_id"])
    waits = _open_asks(slug, team, [key for key, kind, _task in found if kind == "ask"], known, seen)
    if seen:
        if new:
            _remember(slug, [key for key, _kind, _task in new])
        return
    if not _night():  # a question nobody answered, once more and only once
        for key, kind, task in found:
            wait = waits.get(key) or {}
            if (key in known and f"{key}:again" not in known
                    and now() - int(wait.get("at") or now()) >= (ASK_AGAIN_SEEN if wait.get("seen") else ASK_AGAIN)):
                new.append((f"{key}:again", kind, task))
    sent = []
    for key, kind, task in new:
        delivery = _tg_delivery(team, target, key)
        included = None
        if kind == "ask":
            asked = waits.get(key.removesuffix(":again")) or {}
            text, buttons = ask_message(team, task, waited=now() - int(asked["at"]) if key.endswith(":again") else 0)
        elif kind == "fail":
            text, buttons = fail_message(team, task)
        else:
            _, included = telegram.completion_deployment(delivery, pin=True, include=bundled)
            kwargs = {"separate_deploy": True} if bundled and bundled != included else {}
            text, buttons = done_message(team, snap, _conclusion_markdown(team), **kwargs)
        message_id = telegram.send(target["chat_id"], text, buttons, thread_id=target.get("thread_id"),
                                   delivery_key=delivery)
        if message_id is None:
            if telegram.receipt_unconfirmed(delivery):
                # A timeout is neither delivery nor rejection: not marked as notified, and no
                # reason to hold back this chat's other events. The receipt decides on a resend.
                continue
            logger.warning("halowebui-teams: Telegram notice %s for %s not sent; will retry", key, slug)
            break
        from .teams import notice_ref

        telegram.remember_message(target["chat_id"], message_id, {
            **({"expected": notice_ref(task, kind)} if task is not None else {}),
            **({"question": asked_text(task)[:QUESTION_KEEP]} if kind == "ask" else {}),
            "team": team["team_id"], "kind": kind, "task": (task or {}).get("id"), "owner": team.get("owner"),
            "member": (task or {}).get("member")})
        sent.append(key)
        if included and included == bundled:
            sent.append(included)
        picture = picture_of(team) if kind == "done" else None
        if picture is not None:  # under the notice it belongs to; best effort
            telegram.send_photo(target["chat_id"], picture, f"🖼 结果配图 · {esc(clip(team.get('title'), 60))}",
                                thread_id=target.get("thread_id"), reply_to=message_id)
    if sent:
        _remember(slug, sent)
    _tick_progress(slug, read_team(slug) or team, snap, target)


def plan_notice(owner: str, event: str, team: dict, origin: dict) -> dict:
    """HaloWebUI's hand-over of a plan for a team started from Telegram (POST /notify)."""
    from . import tg as telegram

    if not _own_telegram_origin(origin, owner):
        return {"sent": False, "reason": "not a Telegram team of this owner"}
    if not telegram.ready():
        return {"sent": False, "reason": "Telegram is not connected"}
    if not isinstance(team, dict) or not team.get("id"):
        return {"sent": False, "reason": "no team"}
    if event in ("plan_ready", "start_failed"):
        text, buttons = plan_message(team)
        kind = "plan"
    elif event == "running":  # 「直接开始」: approved on its own
        text, buttons = plan_message(team, started=True)
        kind = "started"
    elif event == "plan_failed":
        text, buttons = plan_failed_message(team)
        kind = "plan_failed"
    else:
        return {"sent": False, "reason": f"unknown event {event}"}
    chat = str(origin["chat_id"])
    revision = team.get("plan_revision")
    kwargs = {}
    if revision and event == "plan_ready":
        live = link.get(owner, team["id"])
        if live.get("status") != "plan_ready" or live.get("plan_revision") != revision:
            return {"sent": False, "reason": "superseded plan"}
        kwargs["delivery_key"] = notice_receipts.delivery_key(owner, team["id"], chat, origin.get("thread_id"),
                                                             "plan:" + revision)
    message_id = telegram.send(chat, text, buttons, thread_id=origin.get("thread_id"), **kwargs)
    if message_id is None:
        return {"sent": False, "reason": "send failed"}
    telegram.remember_message(chat, message_id, {"team": team["id"], "kind": kind, "owner": owner,
                                                 "plan_revision": revision})
    return {"sent": True, "message_id": message_id, "revision": revision}


GROUP_NEWS = {  # status: (lamp, what the title says, what to do about it)
    "plan_ready": (card_text.YOURS, "计划好了", "批准后才开始。要改就直接回复这条消息；完整的分工和约定在页面上。"),
    "plan_failed": (card_text.TROUBLE, "计划没做出来", ""),
    "accepted": (card_text.YOURS, "联合验收通过，等你发布", "还没有发布任何仓库。"),
    "rejected": (card_text.YOURS, "联合验收没通过，等你决定", "还没有发布任何仓库：可以交回去返工、重新验收，或者看过后当作通过。"),
    "release_failed": (card_text.TROUBLE, "发布停住了，等你决定", "后面的仓库还没发布；已发布的可以保留，也可以回滚。"),
    "done": (card_text.DONE, "全部完成", ""),
}


def group_message(group: dict) -> Optional[tuple[str, list]]:
    """A 跨项目协作 that waits for the user, or is done, without its buttons' owner (``group_notice`` adds the
    choices, group_cards.py). None: nothing to tell."""
    news = GROUP_NEWS.get(str(group.get("status") or ""))
    if news is None:
        return None
    lamp, tail, hint = news
    lines = card_text.head(group["id"], "跨项目协作", clip(group.get("title"), 60), tail, lamp=lamp)
    if group.get("status") == "plan_failed" and group.get("error"):
        lines.append(esc(clip(group["error"], 300)))
    parts = [p for p in group.get("projects") or [] if isinstance(p, dict) and p.get("state") != "skipped"]
    issues = (group.get("acceptance") or {}).get("issues") if group.get("status") == "rejected" else None
    issues = issues if isinstance(issues, dict) else {}
    left_out = {p.get("key") for p in group.get("projects") or [] if isinstance(p, dict) and p.get("state") == "skipped"}
    rows = []
    for part in parts[:8]:
        waits = [str(d) for d in part.get("depends_on") or [] if d not in left_out]
        does = clip(" ".join(str(part.get("goal") or "").split()), 90)
        note = {"plan_ready": (f"等 {'、'.join(waits)}" if waits else "先做") + (f"：{does}" if does else ""), "rejected": clip(issues.get(part.get("key")), 160),
                "release_failed": {"released": "已发布", "release_failed": "没成功"}.get(part.get("state"), "还没发布")
                }.get(group["status"]) or ""
        rows.append(f"<b>{esc(clip(part.get('name'), 40))}</b>" + (f" · {esc(note)}" if note else ""))
    if rows and group.get("status") != "plan_failed":
        lines += ["", "<blockquote>" + "\n".join(rows) + "</blockquote>"]
    held = (group.get("acceptance") or {}).get("held") if group.get("status") == "accepted" else None
    if isinstance(held, list) and held:
        lines.append(f"⚠️ 自动发布已暂停：{esc(clip('、'.join(str(h) for h in held), 120))} 自己的逐项验收还有要求没达成。")
    if hint:
        lines.append(hint)
    url = link.public_url(f"/teams/group/{group['id']}")
    return "\n".join(lines), [[("🌐 打开看看", "url:" + url)]] if url else []


def group_notice(owner: str, group: dict) -> dict:
    """HaloWebUI says a 跨项目协作 waits for its owner: told in the owner's private Telegram chat, like
    the teams started on the web (its repositories' own quota pauses are told by quota_notice)."""
    from . import tg as telegram

    chat = link.telegram_chat_for(owner) if link.notify_web_teams() else None
    if not chat:
        return {"sent": False, "reason": "no Telegram chat to tell"}
    if not telegram.ready():
        return {"sent": False, "reason": "Telegram is not connected"}
    message = group_message(group) if group.get("id") else None
    if message is None:
        return {"sent": False, "reason": "nothing to tell"}
    from . import group_cards

    entry = group_cards.entry_of(owner, group)
    choices = group_cards.buttons(entry)
    message_id = telegram.send(chat, message[0], [*choices, *message[1]])
    if message_id is not None and choices:
        telegram.remember_message(chat, message_id, entry)
    return {"sent": True, "message_id": message_id} if message_id is not None else {"sent": False, "reason": "send failed"}
