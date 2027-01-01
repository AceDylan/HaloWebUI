"""Team operations on the Kanban: create a team board from an approved plan, the authoritative
snapshot, the normalized event timeline (with the task status after every event, so a replay
is a plain fold), task detail, member messages, pause / resume / stop / continue and retry."""

from __future__ import annotations

import json
import os
import re
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Optional

from . import assistants, quota_holds, runners
from .acceptance import EVIDENCE_RULE
from .common import (
    ASSIGNEE_EXECUTOR,
    EXECUTOR_ASSIGNEE,
    GOAL_MAX,
    LEAD_NAME,
    RUNNER_EXECUTORS,
    RUNNER_FAIL_PREFIXES,
    TEAM_EVENT_TASK,
    append_event,
    board_conn,
    board_slug,
    dispatch_gate,
    executor_of,
    is_runner,
    task_executor,
    kb,
    kbc,
    logger,
    member_of,
    now,
    read_log_tail,
    read_team,
    redact,
    set_board_archived,
    task_key,
    update_team,
)

WORKSPACE_ROOT = Path(os.environ.get("HALO_TEAMS_WORKSPACE_ROOT", "/root/work/agent-teams"))
NATIVE_MAX_RUNTIME = int(os.environ.get("HALO_TEAMS_NATIVE_MAX_RUNTIME", "3600") or 3600)
EVENT_LIMIT_MAX = 2000
TIMELINE_HARD_CAP = 50000
USER_AUTHOR_PREFIX = "user:"
STOP_REASON = "用户停止了协作任务"
# str.startswith takes the tuple; a task whose whole runner chain is down is failed too.
RUNNER_FAIL_PREFIX = RUNNER_FAIL_PREFIXES + ("所有执行来源都不可用", "指定的执行来源不可用")
VALID_STATUSES = {"triage", "todo", "scheduled", "ready", "running", "blocked", "review", "done", "archived"}
# Kanban event kind -> task status after it (when the payload does not say).
STATUS_BY_KIND = {
    "claimed": "running",
    "spawned": "running",
    "completed": "done",
    "gave_up": "blocked",
    "blocked": "blocked",
    "archived": "archived",
    "review_requested": "review",
    "dependency_wait": "todo",
    "descendant_invalidated": "todo",
    "scheduled": "scheduled",
    "block_loop_detected": "triage",
    "reclaimed": "ready",
    "crashed": "ready",
    "timed_out": "ready",
    "stale": "ready",
    "rate_limited": "ready",
    "spawn_failed": "ready",
    "protocol_violation": "ready",
    "reconciled": "ready",
    "unblocked": "ready",   # payload is None exactly when it went back to ready
}
ATTEMPT_END_KINDS = {"completed", "crashed", "timed_out", "stale", "reclaimed", "rate_limited",
                     "spawn_failed", "protocol_violation", "gave_up", "blocked", "review_requested"}
QUIET_KINDS = {"heartbeat", "claim_extended", "reclaim_deferred"}
# Attempts that did not hold. Not a question asked (blocked), a review, a stop, a claim taken back
# after a restart, or an account out of quota (rate_limited).
FAILED_OUTCOMES = {"crashed", "timed_out", "spawn_failed", "protocol_violation", "gave_up"}


def run_failed(outcome: Any, meta: Any) -> bool:
    """An attempt that failed at its work. A runner's own failure closes the attempt as blocked and is
    told by its phase; with a ``fail_kind`` the runner could not work at all (not there, signed out,
    no network, out of quota), which says nothing about the work."""
    meta = meta if isinstance(meta, dict) else {}
    if meta.get("fail_kind") or meta.get("session_lost"):
        return False
    return str(outcome or "") in FAILED_OUTCOMES or meta.get("runner_phase") == "failed"


_lock = threading.RLock()


class TeamError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


# --- create ------------------------------------------------------------------------------------

def default_workspace(slug: str) -> str:
    return str(WORKSPACE_ROOT / slug)


def _role_text(member: dict) -> str:
    """The member's assistant as its role: the snapshot HaloWebUI froze at approval (any library
    assistant or template, at the version it had then), else — a plan from before snapshots, or a
    member the lead added later — the 「协作」 template by id."""
    assistant = member.get("assistant") if isinstance(member.get("assistant"), dict) else None
    if "assistant_prompt" in member:
        prompt = str(member.get("assistant_prompt") or "")
        if not prompt or not assistant:
            return ""
        kind = "助手模板" if assistant.get("action") == "template" else "助手"
        version = f"，第 {assistant['version']} 版" if assistant.get("version") and assistant.get("action") != "template" else ""
        return (f"你的角色设定（来自 HaloWebUI {kind}「{assistant.get('name') or ''}」{version}，团队里你负责的部分以下面的任务为准）：\n"
                f"{prompt}\n\n")
    template = assistants.resolve(assistant.get("ref") or assistant.get("id")) if assistant else None
    if template and template.get("prompt"):
        return (f"你的角色设定（来自 HaloWebUI 助手模板「{template['name']}」，团队里你负责的部分以下面的任务为准）：\n"
                f"{template['prompt']}\n\n")
    return ""


def apply_member_assistants(members: list[dict], snapshots: Optional[dict]) -> None:
    """HaloWebUI's snapshot of each member's assistant (frozen at approval) onto the members, in
    place: ``{name: {action, ref, id, name, emoji, version, system, description} | {action:
    "generic", note}}``. The prompt is cleaned and cut like a template's; ``generic`` = no
    assistant (the one in the plan is gone), the plain role."""
    if not isinstance(snapshots, dict):
        return
    for m in members:
        snap = snapshots.get(m["name"])
        if not isinstance(snap, dict):
            continue
        if snap.get("action") == "generic" or not str(snap.get("system") or "").strip():
            m["assistant"] = None
            m["assistant_prompt"] = ""
            if snap.get("note"):
                m["assistant_note"] = redact(snap.get("note"), 200)
            continue
        version = snap.get("version") if isinstance(snap.get("version"), int) else None
        m["assistant"] = {
            "ref": str(snap.get("ref") or "")[:220], "id": str(snap.get("id") or "")[:200],
            "name": redact(snap.get("name"), 60), "emoji": redact(snap.get("emoji"), 8),
            "description": redact(snap.get("description"), 160), "action": str(snap.get("action") or "")[:20],
            **({"version": version} if version else {}),
            **({"kind": m["assistant"]["kind"]} if isinstance(m.get("assistant"), dict) and m["assistant"].get("kind") else {}),
        }
        m["assistant_prompt"] = assistants.clean_prompt(snap.get("system"))


def add_board_task(conn: Any, slug: str, team: dict, task: dict, member: dict, *, seq: int,
                   keys: dict) -> tuple[str, dict]:
    """One more task of *member* on a running team's board (a plan change the lead proposed, the next
    review round): creates the Kanban task and returns its id with its entry for the team's task map
    (the caller saves both; *keys* gets the new key)."""
    from .plan import task_model

    # (the runner the user moved this round to, when one ran out of quota)
    executor = quota_holds.swapped(team, member.get("runner") or member.get("executor") or "hermes")
    task_id = kb().create_task(
        conn, title=f"{task['key']} {task['title']}", body=_task_body(team, task, member),
        assignee=EXECUTOR_ASSIGNEE[executor], created_by=f"halowebui:{team.get('owner')}",
        workspace_kind="dir", workspace_path=team["workspace"], tenant=team["team_id"],
        parents=[keys[d] for d in task["depends_on"] if d in keys],
        idempotency_key=f"{team['team_id']}:{task['key']}",
        max_runtime_seconds=NATIVE_MAX_RUNTIME if executor == "hermes" else None, board=slug,
        **task_model(member))
    keys[task["key"]] = task_id
    entry = {"key": task["key"], "member": member["name"], "seq": seq, "executor": executor,
             "chosen": member.get("executor") or executor, "chosen_by": member.get("executor_source") or "auto",
             "trail": [], "depends_on": list(task["depends_on"])}
    if executor != (member.get("runner") or member.get("executor") or "hermes"):
        entry.update(chosen=executor, chosen_by="user")
    chain = member.get("fallback_chain")
    if chain and runners.is_auto(entry["chosen_by"]):
        entry["chain"] = list(chain)  # the member's /work chain, like the tasks it started with
    if task.get("step"):
        entry["step"] = task["step"]
    if member.get("on_fail") == "pause":
        entry["on_fail"] = "pause"
    return task_id, entry


# Teams whose release review findings a fixer is changing in the team's worktree right now
# (deploy._run_claude_fix, from its _go_on until its commit). A plan change may not reopen such a
# team meanwhile (lead.apply_change refuses before it touches anything). Guarded by _lock; process
# memory only: the fix's release thread, which commits, ends with this process.
_release_fixing: dict[str, int] = {}
RELEASE_FIXING = "发布审查的自动修复正在改这个项目，等它结束（通常几分钟）再追加"


@contextmanager
def release_fix(slug: str, check):
    """Register a release fix of *slug* for the block: *check()* (deploy._go_on) and the registration
    under _lock, so no reopen comes between them; withdrawn when the block ends, however."""
    with _lock:
        check()
        _release_fixing[slug] = _release_fixing.get(slug, 0) + 1
    try:
        yield
    finally:
        with _lock:
            left = _release_fixing.get(slug, 1) - 1
            if left > 0:
                _release_fixing[slug] = left
            else:
                _release_fixing.pop(slug, None)


def refuse_during_release_fix(slug: str) -> None:
    """Call under _lock before reopening a team for more work."""
    if _release_fixing.get(slug):
        raise TeamError(409, RELEASE_FIXING)


def reopen(rec: dict, stamp: int) -> None:
    """A completed team takes new work (a plan change, a release repair): it runs again as the next
    round and its conclusion is outdated. The caller also takes the board back (set_board_archived)."""
    rec.update({"state": "running", "completed_at": None, "round": int(rec.get("round") or 0) + 1})
    if rec.get("conclusion"):
        rec["conclusion"] = {**rec["conclusion"], "status": "outdated", "outdated_at": stamp,
                             "acceptance": None, "vault_archive": None}


def _task_body(team: dict, task: dict, member: dict) -> str:
    deps = "、".join(task["depends_on"]) or "无"
    role = _role_text(member)
    return (
        f"你是协作团队「{team['title']}」的成员 {member['name']}（{member['role']}）。"
        f"负责人是 {LEAD_NAME}，团队里还有：{'、'.join(m['name'] + '（' + m['role'] + '）' for m in team['members'] if m['name'] != member['name']) or '无'}。\n\n"
        + role
        + f"团队目标：\n{team['goal']}\n\n"
        f"你的任务 {task['key']}：{task['title']}\n{task['description']}\n\n"
        f"前置任务：{deps}（它们的完成摘要会出现在你的上下文「Parent task results」里）。\n"
        + _workspace_text(team)
        + "\n\n"
        + (_inputs_text(team))
        + (_image_text(team) if member.get("kind") == "image" else "")
        + (QUICK_TEXT if team.get("effort") == "quick" else "")
        + (EVIDENCE_RULE if team.get("project") else "")
        + "完成后调用 kanban_complete，summary 写清楚：做了什么、产出物在哪个文件、给后续成员的交接要点；"
        "result 写完整的结果（负责人会据此写最终结论；图片、截图等产出写明它在工作目录里的相对路径）。"
        "需要和别的成员沟通时用 kanban_comment 写在你的任务上。"
        "确实无法继续（缺信息、需要用户决定）时调用 kanban_block 并写明原因，不要编造结果。"
        "要用户做选择时（kind=needs_input），reason 按这个格式分行写，用户点一下就能回答：\n"
        "QUESTION:\n1. 问题？\n   - A. 选项（推荐）：选了会怎样\n   - B. 选项：选了会怎样\n"
        # A Hermes member follows SOUL.md's Obsidian rule like any session: on 2026-10-02 the
        # 戒烟 member spent its last 100 s checking the vault (and wrote nothing). The lead decides
        # once the team is done (vault_archive.py).
        + ({"reference": "本次协作只引用已附的个人笔记摘录；没有摘录就不要补找或虚构来源。"
                         "只列实际采用的来源。不要再访问笔记库，不要写回、归档或运行归档检查。",
            "off": "本次协作禁用个人笔记库：不要检索、打开、引用、写回或检查归档。"}
           .get(team.get("vault_mode"), "这是团队里的一项任务：不要写 Obsidian / 知识库笔记，也不要做归档检查——"
                "团队结论由负责人汇总，完成后由主控模型统一判断是否更新 Obsidian 知识库。"))
    )


# A quick answer (the lead's plan effort "quick": one simple question or fact check). The 旭旭宝宝
# 开播了吗 and 如何戒烟 members each ran 8–11 minutes of thorough research; Hermes answers such a
# question directly in about 3.
QUICK_TEXT = ("这是一个快答任务：目标只是一个简单问题或一次事实查询，用户在等答案。"
              "用最少的步骤查清：把问题原话交给 `halo-search \"<问题>\"` 搜一次（搜多深它自己定），"
              "缺的部分再单独补搜；时效性、数字、人物/作品近况这类容易查错的事实，"
              "用 `smart-search fetch \"<网址>\" --format json` 打开一两个来源核对——"
              "几分钟内交付。result 直接写答案和依据（来源链接、核查时间），不必另写文件；"
              "不要扩写成长篇指南，也不要走完整的引用整理流程。\n\n")

INPUT_MAX_BYTES = 100 * 1024 * 1024
INPUTS_MAX = 20


def inputs_dir(project: Any) -> str:
    """Where the files given with the goal go: inputs/, or .halo/inputs/ in a project's worktree
    (never committed to the team's branch)."""
    return ".halo/inputs" if project else "inputs"


def safe_input_name(name: Any) -> str:
    base = os.path.basename(str(name or "").replace("\\", "/")).strip()
    base = re.sub(r"[\x00-\x1f/]", "", base).lstrip(".").strip()
    return base[:120] or "file"


class InputsBlocked(Exception):
    def __init__(self, missing):
        self.missing = missing  # slots only; never expose host paths


def input_preflight(inputs: Any) -> list[dict]:
    if not inputs:
        return []
    if not isinstance(inputs, list) or len(inputs) > INPUTS_MAX:
        raise TeamError(400, "协作材料数量无效")
    missing = []
    for idx, row in enumerate(inputs):
        src = Path(str(row.get("path") or "")) if isinstance(row, dict) else Path()
        try:
            reason = ("missing" if not src.is_absolute() or src.is_symlink() or not src.is_file()
                      else "size" if src.stat().st_size > INPUT_MAX_BYTES else None)
        except OSError:
            reason = "copy"
        if reason:
            missing.append({"slot": idx, "reason": reason})
    return missing


def copy_inputs(workspace: str, inputs: Any, *, project: Any = None) -> list[str]:
    """All materials or no dispatch. Never modify a pre-existing workspace file."""
    rows = inputs or []
    if not rows:
        return []
    if not isinstance(rows, list) or len(rows) > INPUTS_MAX:
        raise TeamError(400, "协作材料数量无效")
    folder = Path(workspace) / inputs_dir(project)
    out, made, missing = [], [], []
    try:
        for idx, row in enumerate(rows):
            try:
                src = Path(str(row.get("path") or "")) if isinstance(row, dict) else Path()
                if not src.is_absolute() or src.is_symlink() or not src.is_file():
                    missing.append({"slot": idx, "reason": "missing"})
                    continue
                with src.open("rb") as source:
                    size = os.fstat(source.fileno()).st_size
                    if size > INPUT_MAX_BYTES:
                        missing.append({"slot": idx, "reason": "size"})
                        continue
                    folder.mkdir(parents=True, exist_ok=True)
                    name = safe_input_name(row.get("name") or src.name)
                    stem, ext = os.path.splitext(name)
                    n = 1
                    while True:  # exclusive: a same-name input or workspace file stays untouched
                        dest = folder / (name if n == 1 else f"{stem} ({n}){ext}")
                        try:
                            writer = dest.open("xb")
                            break
                        except FileExistsError:
                            n += 1
                    made.append(dest)
                    with writer:
                        written = 0
                        while chunk := source.read(1024 * 1024):
                            written += len(chunk)
                            if written > size:
                                raise OSError("input changed during transfer")
                            writer.write(chunk)
                        if written != size:
                            raise OSError("input changed during transfer")
                    out.append(dest.relative_to(Path(workspace)).as_posix())
            except OSError:
                missing.append({"slot": idx, "reason": "copy"})
        if missing:
            raise InputsBlocked(missing)
        return out
    except BaseException:
        for dest in made:  # remove only scratch copies created by this attempt
            try:
                dest.unlink(missing_ok=True)
            except OSError:
                logger.warning("halowebui-teams: an unfinished input copy could not be removed")
        raise


IMAGE_TEMPLATES_FILE = ".halo/image-templates.md"
MAX_IMAGES_PER_TASK = 6


def _image_text(team: dict) -> str:
    """How an image member works: gpt-image through image_generate; the hook saves every image."""
    text = ("生图：用 image_generate 工具（gpt-image）生成，不要用 SVG、代码画图或网上找图代替。"
            "prompt 要完整：画面内容、风格、构图、配色，图里要出现的文字逐字写出（中文要写清楚、不要错字），"
            "aspect_ratio 选 landscape（横）/ portrait（竖）/ square（方）。"
            "每生成一张，系统会自动把它存进工作目录 images/（例如 images/T3-1.png，同名 .prompt.md 记着提示词），"
            "你不用自己复制；不满意就改提示词再生成，"
            f"整个任务最多生成 {MAX_IMAGES_PER_TASK} 张。result 里逐张写：文件路径、画的是什么、用在哪里。"
            "生成成功就算交付：不必再用看图工具逐字核对；看图工具限流或出错时，绝不要因此停下来问人，"
            "在 result 里注明「未做视觉核对」直接完成。\n")
    names = team.get("image_templates") or []
    if names:
        text += (f"用户在 HaloWebUI 里存了自己的生图模板（风格提示词，全文在工作目录的 {IMAGE_TEMPLATES_FILE}）："
                 + "；".join(names[:40]) + "。合适时选一个：先读那个文件里它的全文，把模板放在 prompt 开头，"
                 "后面接上要画的内容（模板以「内容：」结尾）；没有合适的就自己写。\n")
    return text + "\n"


def _inputs_text(team: dict) -> str:
    files = team.get("inputs") or []
    if not files:
        return ""
    return ("用户随目标附带的文件（在工作目录里，按需直接读取；图片用看图工具看，PDF / 表格用合适的工具读）："
            + "、".join(files[:20]) + "\n\n")


def write_image_templates(workspace: str, templates: Any) -> list[str]:
    """The owner's HaloWebUI image templates as one Markdown file in the workspace (for image members).
    Returns the names written."""
    rows = [t for t in (templates or []) if isinstance(t, dict) and t.get("name") and t.get("prompt")][:40]
    if not rows or not workspace:
        return []
    lines = ["# 生图模板（来自 HaloWebUI，用户自己的）", "",
             "用法：选一个最合适的，把它的提示词全文放在 image_generate 的 prompt 开头，后面接要画的内容。", ""]
    names = []
    for t in rows:
        name = redact(t.get("name"), 60)
        extra = "；".join(x for x in (" / ".join(str(v) for v in (t.get("tags") or [])[:4]),
                                      str(t.get("aspect") or ""), str(t.get("size") or "")) if x)
        lines += [f"## {name}" + (f"（{extra}）" if extra else ""), "", "````", str(t.get("prompt"))[:6000].strip(), "````", ""]
        names.append(name + (f"（{t['aspect']}）" if t.get("aspect") else ""))
    path = Path(workspace) / IMAGE_TEMPLATES_FILE
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("\n".join(lines), encoding="utf-8")
    except OSError:
        logger.warning("halowebui-teams: could not write the image templates into %s", workspace, exc_info=True)
        return []
    return names


def _workspace_text(team: dict) -> str:
    project = team.get("project") or {}
    if project.get("branch"):
        return (f"工作目录：{team['workspace']}——项目 {project['name']}（{project['path']}）的一个 git worktree，"
                f"在团队分支 {project['branch']} 上（基于 {project.get('base_branch') or '当前提交'}）。全队共用这个目录；"
                "只改你的任务说明里涉及的文件，不要改别人的产出。可以 git commit（留在这个分支上），"
                "**不要 git push、不要切换分支、不要合并到主分支、不要部署，也不要自行调用外部 Codex / AGY / CCG 等审阅或协作 CLI**"
                "——多模型分工、最终 Codex 审阅与合并推送部署由协作台统一调度。"
                + ("这次目标只要分析结论：任务说明没有明确要求改文件时，不要改动仓库里的任何文件，"
                   "产出完整写进 result，确实要落文件的写到 .halo/ 下。"
                   if team.get("repo_change") is False else
                   "按任务说明里的方法验证（测试 / 检查），把验证结果写进 result。"))
    return (f"工作目录：{team['workspace']}（全队共用；只写你的任务说明里指定的文件，不要改别人的产出；"
            "不要自行调用外部 Codex / AGY / CCG 等审阅或协作 CLI）。")


def create_team(team_id: str, plan: dict, *, owner: str, chat_id: str = "", goal: str = "",
                title: str = "", origin: Optional[dict] = None, image_templates: Optional[list] = None,
                inputs: Optional[list] = None, conclusion_template: Optional[dict] = None,
                member_assistants: Optional[dict] = None, auto_deploy: Optional[bool] = None,
                vault_archive: bool = False, vault_mode: str = "legacy", strict_inputs: bool = False) -> dict:
    """Create (or return) the board for *team_id* from a validated *plan*; idempotent.
    ``image_templates``: the owner's HaloWebUI image templates, offered to image members.
    ``conclusion_template``: the one the result's picture is drawn in once it is written.
    ``member_assistants``: each member's assistant as HaloWebUI froze it at approval (see
    apply_member_assistants); the task bodies use these prompts."""
    from .illustrate import clean_template
    from .plan import validate_plan

    slug = board_slug(team_id)
    with _lock:
        existing = read_team(slug)
        if existing and existing.get("team_id") != team_id:
            raise TeamError(409, "board already belongs to another team")
        if existing and existing.get("owner") != str(owner):
            raise TeamError(404, "team not found")
        if strict_inputs and existing and not existing.get("input_delivery_v1"):
            # This board may already be working. Do not present it as a failed/no-work start,
            # invent a receipt from old paths, or have this POST dispatch its workers again.
            return {"board": slug, "created": False, "receipt_unknown": True}
        proof = {"input_delivery_v1": existing["input_delivery_v1"]} if existing and existing.get("input_delivery_v1") else {}
        if existing and existing.get("tasks"):
            return {"board": slug, "created": False, "tasks": existing.get("keys") or {}, **proof}
        if existing and existing.get("startup_plan"):
            keys = _finish_start(slug, existing, existing["startup_plan"])
            nudge_dispatch(slug)
            return {"board": slug, "created": False, "tasks": keys, **proof}
        checked, errors = validate_plan(plan)
        if checked is None:
            raise TeamError(400, "计划没有通过检查：" + "；".join(errors))
        apply_member_assistants(checked["members"], member_assistants)
        # Definitive missing/oversized files should not even leave a project branch behind.
        if problems := input_preflight(inputs):
            raise InputsBlocked(problems)
        workspace = default_workspace(slug)
        project = None
        if isinstance(checked.get("project"), dict) and checked["project"].get("path"):
            from . import projects

            try:  # the team's own branch, checked out at the workspace path
                project = projects.prepare(checked["project"]["path"], slug, workspace)
            except projects.ProjectError as exc:
                raise TeamError(exc.status, "没能在项目里建团队分支：" + exc.message) from None
        else:
            Path(workspace).mkdir(parents=True, exist_ok=True)
        template_names = (write_image_templates(workspace, image_templates)
                          if any(m.get("kind") == "image" for m in checked["members"]) else [])
        input_paths = copy_inputs(workspace, inputs, project=project)
        proof = {"input_delivery_v1": {"copied": list(range(len(input_paths))), "missing": []}} if inputs else {}
        team_title = redact(title or checked["title"], 60) or "协作任务"
        team = {
            "team_id": team_id,
            "title": team_title,
            "lead_model": checked.get("lead_model") or {},
            "goal": redact(goal, GOAL_MAX, one_line=False),
            "summary": checked.get("summary") or "",
            "owner": str(owner),
            "vault_mode": vault_mode if vault_mode in ("legacy", "reference") else "off",
            "vault_archive_allowed": vault_archive is True and vault_mode == "legacy",
            "chat_id": str(chat_id or ""),
            # Where the team was started from when not the browser (Telegram): its notices go there.
            "origin": {k: str(v)[:64] for k, v in (origin or {}).items()
                       if k in ("platform", "chat_id", "user_id", "thread_id") and v},
            "workspace": workspace,
            "project": project,
            # An analysis (repo_change False) leaves nothing to ship; everything else in a project does.
            "auto_deploy": (bool(project) and checked.get("repo_change") is not False
                            if auto_deploy is None else bool(auto_deploy)),
            **({"repo_change": checked["repo_change"]} if "repo_change" in checked else {}),
            "workflow": str(checked.get("workflow") or "auto"),
            **({"promoted_from": checked["promoted_from"]} if checked.get("promoted_from") else {}),
            # a /work goal that named no project: its temporary files go once it is done (clean_fresh_workspace)
            **({"fresh_from": checked["fresh_from"]} if checked.get("fresh_from") and project is None else {}),
            **({"work_preset": checked["work_preset"]} if checked.get("work_preset") else {}),
            **({"codex_review": checked["codex_review"]} if isinstance(checked.get("codex_review"), bool) else {}),
            # the /work strategy as planned: the release pipeline and the cards read this, never the live config
            **({"strategy": checked["strategy"]} if isinstance(checked.get("strategy"), dict) else {}),
            "runner_prefs": checked.get("runner_prefs") or {},
            "lead": checked["lead"],
            "members": checked["members"],
            "max_parallel": checked["max_parallel"],
            "effort": checked.get("effort") or "",
            "image_templates": template_names,
            "illustrate_template": clean_template(conclusion_template),
            "inputs": input_paths,
            **proof,
            "startup_plan": checked,
            "state": "running",
            "created_at": now(),
            "approved_at": now(),
            "tasks": {},
            "keys": {},
        }
        kb().create_board(slug, name=team_title, description=team["goal"][:200], default_workdir=workspace)
        update_team(slug, lambda rec: (rec.clear(), rec.update(team)))
        keys = _finish_start(slug, team, checked)
    nudge_dispatch(slug)
    try:  # a plan card in Telegram for this team is answered now, wherever it was approved
        from .tg import close_plan_cards

        close_plan_cards(team_id, "approved")
    except Exception:  # noqa: BLE001
        logger.debug("halowebui-teams: could not close the plan cards of %s", team_id, exc_info=True)
    return {"board": slug, "created": True, "tasks": keys, **proof}


def _finish_start(slug: str, team: dict, checked: dict) -> dict:
    """Publish the task map only after the complete dependency graph commits."""
    from .fallback import paused_text, unavailable_prefix
    from .plan import task_model

    owner, workspace, team_id, team_title = (team[k] for k in ("owner", "workspace", "team_id", "title"))
    members = {m["name"]: m for m in checked["members"]}
    stamp = now()
    keys: dict[str, str] = {}
    task_map: dict[str, dict] = {}
    order = [key for layer in checked["layers"] for key in layer]
    by_key = {t["key"]: t for t in checked["tasks"]}
    with board_conn(slug) as conn, kb().write_txn(conn, allow_nested=True):
        existing = {row[0]: row[1] for row in conn.execute(
            "SELECT idempotency_key, id FROM tasks WHERE tenant = ?", (team_id,)
        )}
        if not existing:
            append_event(conn, TEAM_EVENT_TASK, "halo_team", {
                "action": "approved", "by": str(owner), "title": team_title,
                "members": [m["name"] for m in checked["members"]], "tasks": len(order),
            })
        for seq, key in enumerate(order, 1):
            task = by_key[key]
            member = members[task["member"]]
            chosen = member["executor"]
            # Where the member's chain stands now; with nothing available it stays on the chosen
            # runner and the bridge blocks it with the reasons when it would start.
            executor = member.get("runner") or chosen
            chain = member.get("fallback_chain") if runners.is_auto(member.get("executor_source")) else None
            # A native worker is claimable by Hermes as soon as the task exists.
            native_down = (checked.get("workflow") == "work" and chain and executor == "hermes"
                           and member["runner"] is None)
            prior = existing.get(f"{team_id}:{key}")
            task_id = prior or kb().create_task(
                conn,
                title=f"{key} {task['title']}",
                body=_task_body(team, task, member),
                assignee=EXECUTOR_ASSIGNEE[executor],
                created_by=f"halowebui:{owner}",
                workspace_kind="dir",
                workspace_path=workspace,
                tenant=team_id,
                parents=[keys[d] for d in task["depends_on"]],
                idempotency_key=f"{team_id}:{key}",
                max_runtime_seconds=NATIVE_MAX_RUNTIME if executor == "hermes" else None,
                board=slug,
                **({"initial_status": "blocked"} if native_down else {}),
                # the member's model, used whenever this task runs on Hermes (also after a fallback)
                **task_model(member),
            )
            keys[key] = task_id
            trail = []
            if executor != chosen:
                trail.append({"from": chosen, "to": executor, "reason": member.get("runner_note") or "", "at": stamp,
                              "phase": "plan"})
            task_map[task_id] = {"key": key, "member": member["name"], "seq": seq, "executor": executor,
                                 "chosen": chosen, "chosen_by": member.get("executor_source") or "auto",
                                 "trail": trail, "depends_on": task["depends_on"]}
            if chain:
                task_map[task_id]["chain"] = list(chain)
            if task.get("step"):
                task_map[task_id]["step"] = task["step"]
            if member.get("on_fail") == "pause":
                task_map[task_id]["on_fail"] = "pause"
            if prior:
                continue
            if trail:
                append_event(conn, task_id, "halo_runner", {
                    "phase": "fallback", "runner": chosen, "to": executor, "reason": trail[0]["reason"],
                    "text": f"{chosen} 现在不可用，改由 {executor} 执行（{trail[0]['reason'] or '原因未知'}）"})
            elif native_down:
                reason = (paused_text(chosen, member.get("backup"), member.get("runner_note") or "")
                          if member.get("on_fail") == "pause" else f"{unavailable_prefix(chosen, chain)}：{member['runner_note']}")
                trail.append({"from": chosen, "to": None, "reason": reason, "at": stamp, "phase": "plan"})
                append_event(conn, task_id, "halo_runner", {"phase": "unavailable", "runner": chosen,
                                                           "reason": reason, "text": reason})
    update_team(slug, lambda rec: (rec.pop("startup_plan", None), rec.update({"tasks": task_map, "keys": keys})))
    return keys


# --- dispatch nudge ------------------------------------------------------------------------------

_settings_cache: dict[str, Any] = {}


def _dispatch_kwargs() -> dict:
    if "kwargs" in _settings_cache:
        return _settings_cache["kwargs"]
    kwargs: dict[str, Any] = {}
    try:
        from dataclasses import asdict

        from gateway.kanban_watchers_dispatcher import _resolve_dispatcher_settings
        from hermes_cli.config import load_config

        cfg = (load_config() or {}).get("kanban") or {}
        settings = _resolve_dispatcher_settings(cfg if isinstance(cfg, dict) else {}, kb())
        kwargs = {k: v for k, v in asdict(settings).items() if k != "interval"}
    except Exception:
        logger.debug("halowebui-teams: dispatcher settings unavailable", exc_info=True)
        kwargs = {}
    _settings_cache["kwargs"] = kwargs
    return kwargs


_nudge_locks: dict[str, threading.Lock] = {}
_nudge_locks_guard = threading.Lock()


def _nudge_lock(slug: str) -> threading.Lock:
    """Per board (nudge_dispatch, pause). Taken before the host-wide admission gate and never while it
    or a board's SQLite write lock is held."""
    with _nudge_locks_guard:
        return _nudge_locks.setdefault(slug, threading.Lock())


def _dispatchable(slug: str) -> Optional[int]:
    """Before slots are reserved for Kanban's dispatch_once: the board's write lock, tried briefly
    (capacity.write_probe; dispatch_once keeps Hermes' long wait so its write-back after a start does
    not fail), and the Hermes work it could start: the rows its ready and review loops take
    (capacity.NATIVE_DISPATCH, the ones the bridge nudges for) and rows waiting for their parents.
    None: the lock is taken (or the file unreadable) — skip this round, the next one tries again."""
    from . import capacity

    statuses = (*capacity.NATIVE_DISPATCH, "todo")

    def count(conn) -> int:
        if conn is None:
            return 0
        return int(conn.execute(
            f"SELECT COUNT(*) FROM tasks WHERE status IN ({','.join('?' * len(statuses))}) AND claim_lock IS NULL "
            f"AND (assignee IS NULL OR assignee NOT IN ({','.join('?' * len(RUNNER_EXECUTORS))}))",
            (*statuses, *RUNNER_EXECUTORS)).fetchone()[0])

    return capacity.write_probe(slug, count)


def nudge_dispatch(slug: str) -> None:
    """Run one dispatcher tick for *slug* now instead of waiting for the gateway's next one
    (60 s). Same settings and the same per-board lock as the gateway's tick. Best effort;
    only in the gateway process (HERMES_HALO_TEAMS_NO_NUDGE=1 turns it off, tests use that)."""
    if os.environ.get("HERMES_HALO_TEAMS_NO_NUDGE") == "1":
        return
    team = read_team(slug)
    if not team or team.get("archived") or team.get("state") in ("stopped", "paused"):
        return
    try:
        from hermes_cli import kanban_db_dispatch as kbd
        from .fallback import hold_native_quota, reroute_native_work

        hold_native_quota(slug, team)
        reroute_native_work(slug, read_team(slug) or team)
        from . import capacity

        # One nudge of a board at a time, the next one waits holding nothing. A pause takes this lock
        # too, so none starts after it returned.
        with _nudge_lock(slug):
            # A board whose write lock is held would keep its reservation for as long as SQLite waits
            # (other projects, releases and the studio would see no room): skip it this round. A board
            # with nothing to start reserves nothing (dispatch_once still reclaims and promotes).
            startable = _dispatchable(slug)
            if startable is None:
                return
            # Kanban's cross-board count would wait on a board that cannot be read now while this one
            # holds its reservation: no nudge this round. The gateway's own dispatcher (every 60 s,
            # without this plugin) still ticks this board.
            if capacity.other_board_unreadable(slug):
                capacity._warn("nudge-unreadable", "halowebui-teams: a board cannot be read; dispatch nudges wait "
                               "for it (the gateway's own dispatcher still runs)")
                return
            _nudge_reserved(slug, startable, kbd, capacity)
    except Exception:
        logger.warning("halowebui-teams: dispatch nudge failed for %s", slug, exc_info=True)


def _nudge_reserved(slug: str, startable: int, kbd: Any, capacity: Any) -> None:
    """The host-wide gate only for the inventory: the free slots are reserved (lease files every
    admission path counts) while Kanban claims and spawns on its own outside the gate, at most
    max_spawn (= the reservation) new workers. Under this board's nudge lock."""
    with capacity.reserve(f"{slug}-{os.getpid()}-{threading.get_ident()}", startable) as free, \
            board_conn(slug) as conn:
        fresh = read_team(slug)
        if not fresh or fresh.get("archived") or fresh.get("state") in ("stopped", "paused"):
            return
        kwargs = dict(_dispatch_kwargs())
        # Kanban spends max_spawn minus this board's running count taken *after* its reclaim
        # step, which may have dropped: only max_spawn = the reservation bounds the new workers
        # by it whatever the count (fewer on a board already running some). Zero spawns none
        # and still lets Kanban reclaim claims and promote dependency-ready rows.
        kwargs["max_spawn"] = free if kwargs.get("max_spawn") is None else min(free, kwargs["max_spawn"])
        result = kbd.dispatch_once(conn, board=slug, **kwargs)
        if result.spawned:
            capacity.last_launched = slug


# --- snapshot ------------------------------------------------------------------------------------

def _json(value: Any) -> dict:
    if isinstance(value, dict):
        return value
    if isinstance(value, str) and value:
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, dict) else {}
        except ValueError:
            return {}
    return {}


def _require_team(team_id: str, owner: Optional[str]) -> tuple[str, dict]:
    slug = board_slug(team_id)
    team = read_team(slug)
    if not team or team.get("team_id") != team_id:
        raise TeamError(404, "team not found")
    if owner is not None and str(team.get("owner")) != str(owner):
        raise TeamError(404, "team not found")
    return slug, team


_hermes_efforts: dict[str, tuple[float, str]] = {}


def hermes_model(model: str, effort: str = "") -> str:
    """A Hermes worker's model with the thinking effort Hermes gives it (config.yaml: the
    per-model override, else agent.reasoning_effort), read at most once a minute per model.
    ``effort``: the task's own (a /work step's setting) wins."""
    if not model:
        return ""
    if effort:
        return runners.with_effort(model, effort)
    at, effort = _hermes_efforts.get(model, (0.0, ""))
    if time.monotonic() - at > 60:
        try:
            from hermes_constants import resolve_reasoning_config

            from .plan import _config

            reasoning = resolve_reasoning_config(_config(), model) or {}
            effort = str(reasoning.get("effort") or "") if reasoning.get("enabled", True) else "off"
        except Exception:  # noqa: BLE001 — the model alone then
            effort = ""
        _hermes_efforts[model] = (time.monotonic(), effort)
    return runners.with_effort(model, effort)


def _step_fields(team: dict, entry: dict, executor: str) -> dict:
    out: dict = {}
    step = entry.get("step")
    if step:
        from .work_strategy import ROLE_LABELS

        out.update(step=step, step_label=ROLE_LABELS.get(step, step))
    member = next((m for m in team.get("members") or [] if m.get("name") == entry.get("member")), {})
    settings = (member.get("runner_settings") or {}).get(executor) or {}
    if settings:
        out["settings"] = {k: settings[k] for k in ("model", "effort") if settings.get(k)}
    if entry.get("on_fail") == "pause":
        out["on_fail"] = "pause"
    return out


def _runner_meta(run_meta: dict) -> dict:
    keep = ("runner", "runner_run_id", "runner_status", "runner_phase", "resume_at", "parent_runner_run_id",
            "question", "runner_model", "runner_args", "resumed_run")
    return {k: run_meta[k] for k in keep if run_meta.get(k) not in (None, "")}


def _sub_status(task: Any, team: dict, last_event: Optional[dict], run_meta: dict) -> str:
    status = task.status
    if status == "blocked":
        if task.id in (team.get("terminal_tasks") or []):
            return "waiting_user" if run_meta.get("runner_phase") == "question" else "failed"
        if team.get("state") == "stopped" or (task.last_failure_error or "") == STOP_REASON:
            return "stopped"
        if paused := quota_holds.sub_status(team, task.id):
            return paused
        entry = (team.get("tasks") or {}).get(task.id) or {}
        if entry.get("terminated"):
            return "stopped"
        if entry.get("quota_resume") or run_meta.get("runner_phase") == "quota_hold":
            return "queued" if entry.get("quota_resume") else "quota_ask"  # between the board and the record
        reason = str(((last_event or {}).get("payload") or {}).get("reason") or "")
        if run_meta.get("runner_phase") == "failed" or reason.startswith(RUNNER_FAIL_PREFIX):
            return "failed"
        if (task.block_kind or "") == "needs_input":
            return "waiting_user"
        if last_event and last_event.get("kind") == "gave_up":
            return "failed"
        return "failed" if (task.consecutive_failures or 0) else "blocked"
    if status == "running" and run_meta.get("runner_phase") in ("quota_wait", "question"):
        return {"quota_wait": "quota_wait", "question": "waiting_user"}[run_meta["runner_phase"]]
    if status == "todo":
        return "waiting_deps"
    if status == "ready":
        return "queued"
    return status


def snapshot(team_id: str, owner: Optional[str] = None) -> dict:
    slug, team = _require_team(team_id, owner)
    if not team.get("tasks"):
        with _lock:
            _, team = _require_team(team_id, owner)
            if not team.get("tasks"):
                if not team.get("startup_plan"):
                    raise TeamError(425, "看板任务尚未就绪，请重新批准以补齐任务")
                _finish_start(slug, team, team["startup_plan"])
                team = read_team(slug)
        nudge_dispatch(slug)
    task_map = team.get("tasks") or {}
    tasks_out = []
    counts: dict[str, int] = {}
    with board_conn(slug) as conn:
        latest = conn.execute("SELECT COALESCE(MAX(id), 0) FROM task_events").fetchone()[0]
        links = conn.execute("SELECT parent_id, child_id FROM task_links").fetchall()
        parents: dict[str, list] = {}
        children: dict[str, list] = {}
        for row in links:
            parents.setdefault(row[1], []).append(row[0])
            children.setdefault(row[0], []).append(row[1])
        last_events = {
            row[0]: {"kind": row[1], "payload": _json(row[2])}
            for row in conn.execute(
                "SELECT task_id, kind, payload FROM task_events WHERE id IN "
                "(SELECT MAX(id) FROM task_events WHERE kind NOT IN ('heartbeat','claim_extended','commented',"
                "'halo_tool','halo_subagent','halo_comment_delivered','halo_team') GROUP BY task_id)"
            ).fetchall()
        }
        for task in kb().list_tasks(conn, include_archived=True):
            if task.id not in task_map:
                continue
            entry = task_map[task.id]
            runs = kb().list_runs(conn, task.id)
            current = None
            run_meta: dict = {}
            if runs:
                last = runs[-1]
                run_meta = _json(last.metadata)
                current = {
                    "id": last.id,
                    "status": last.status,
                    "outcome": last.outcome,
                    "started_at": last.started_at,
                    "ended_at": last.ended_at,
                    **_runner_meta(run_meta),
                }
            sub = _sub_status(task, team, last_events.get(task.id), run_meta)
            executor = ASSIGNEE_EXECUTOR.get(task.assignee or "", "") or entry.get("executor") or "hermes"
            counts[sub] = counts.get(sub, 0) + 1
            tasks_out.append({
                "id": task.id,
                "key": entry.get("key"),
                "seq": entry.get("seq"),
                "title": re.sub(r"^\S+\s+", "", task.title, count=1) if entry.get("key") and task.title.startswith(entry["key"] + " ") else task.title,
                "member": entry.get("member"),
                "executor": executor,
                # what the task runs on: a runner's own model and effort (recorded by its run), or the
                # model a Hermes worker was pinned to at creation from the member's
                "model": (run_meta.get("runner_model") or "") if executor != "hermes"
                else hermes_model(getattr(task, "model_override", None) or "", getattr(task, "reasoning_effort", None) or ""),
                # the /work step this task is (``plan`` … ``fix_frontend``) and the model / effort it was
                # set to run with on its current executor ({} = the executor's own default)
                **_step_fields(team, entry, executor),
                "chosen": entry.get("chosen") or entry.get("executor"),
                "chosen_by": entry.get("chosen_by") or "auto",
                "trail": entry.get("trail") or [],
                "pending_fallback": (entry.get("pending_fallback") or {}).get("step"),
                # paused because an account ran out of quota: what the decision card shows
                **({"quota": quota_holds.public(team, paused)} if (paused := quota_holds.held(team, task.id)) and
                   sub in quota_holds.SUB_STATUSES else {}),
                **({"handoff": entry["handoff"]} if isinstance(entry.get("handoff"), dict) else {}),
                **({"terminated": entry["terminated"]} if sub == "stopped" and entry.get("terminated") else {}),
                "status": task.status,
                "sub_status": sub,
                "parents": parents.get(task.id, []),
                "children": children.get(task.id, []),
                "created_at": task.created_at,
                "started_at": task.started_at,
                "completed_at": task.completed_at,
                "attempts": len(runs),
                "failed_runs": sum(run_failed(r.outcome, _json(r.metadata)) for r in runs),
                "current_run": current,
                "result": redact(task.result, 1200, one_line=False) if task.result else "",
                "block_reason": _block_reason(task, last_events.get(task.id)),
                "consecutive_failures": task.consecutive_failures,
            })
            if sub in ("failed", "blocked", "waiting_user"):
                from .lead import diagnosable, public_diagnosis

                diagnosis = public_diagnosis(team, tasks_out[-1]) if diagnosable(tasks_out[-1]) else None
                if diagnosis:
                    tasks_out[-1]["diagnosis"] = diagnosis
    tasks_out.sort(key=lambda t: (t.get("seq") or 0, t["id"]))
    phase = team_phase(team, tasks_out)
    if phase == "completed" and not team.get("completed_at"):
        from .review_loop import round_due

        if round_due(slug, team):  # a review asked for fixes: its next round goes on the board first
            phase = "running"
        else:
            _mark_completed(slug, team)
    try:  # 阶段 + 现在在做什么 + 预计时间 (never breaks the snapshot)
        from . import progress

        stage_data = progress.stage(slug, team, tasks_out, phase)
    except Exception:  # noqa: BLE001
        logger.warning("halowebui-teams: stage of %s failed", slug, exc_info=True)
        stage_data = None
    members = []
    for m in team.get("members") or []:
        mine = [t for t in tasks_out if t["member"] == m["name"]]
        # the frozen prompt stays on Hermes (HaloWebUI keeps its own copy of the choice)
        members.append({**{k: v for k, v in m.items() if k != "assistant_prompt"},
                        "status": member_status(mine), "task_ids": [t["id"] for t in mine],
                        "current_task": next((t["id"] for t in mine if t["status"] == "running"), None)})
    return {
        "team": {
            "team_id": team_id,
            "board": slug,
            "title": team.get("title"),
            **({"input_delivery_v1": team["input_delivery_v1"]} if team.get("input_delivery_v1") else {}),
            "goal": team.get("goal"),
            "summary": team.get("summary"),
            "chat_id": team.get("chat_id"),
            "workspace": team.get("workspace"),
            "state": team.get("state"),
            "archived": team.get("archived"),
            "phase": phase,
            "created_at": team.get("created_at"),
            "approved_at": team.get("approved_at"),
            "completed_at": team.get("completed_at"),
            "stopped_at": team.get("stopped_at"),
            **({"stop_confirmed": team.get("stop_confirmed") is True,
                "unconfirmed_tasks": _public_pending(team)} if "stop_confirmed" in team else {}),
            "max_parallel": team.get("max_parallel"),
            "lead": {**(team.get("lead") or {"name": LEAD_NAME, "role": "负责人"}), "status": lead_status(phase)},
            "lead_model": team.get("lead_model") or {},
            "conclusion": _conclusion_brief(team),
            "round": int(team.get("round") or 0),
            "stage": stage_data,
            # a project team that changed nothing: its branch is gone, there are no changes to show
            "project_cleaned": bool((team.get("project") or {}).get("auto_cleaned")),
            # a /work goal done in a fresh directory: its temporary files were cleaned up after it finished
            "workspace_cleaned": _workspace_cleaned(team),
            "auto_deploy": bool(team.get("auto_deploy")),
            "workflow": team.get("workflow") or "auto",
            **({"promoted_from": team["promoted_from"]} if team.get("promoted_from") else {}),
            **({"fresh_from": team["fresh_from"]} if team.get("fresh_from") else {}),
            **({"work_preset": team["work_preset"]} if team.get("work_preset") else {}),
            **({"codex_review": team["codex_review"]} if isinstance(team.get("codex_review"), bool) else {}),
            **({"strategy": strategy_brief(team["strategy"])} if isinstance(team.get("strategy"), dict) else {}),
            "runner_prefs": team.get("runner_prefs") or {},
            "deploy": _deploy_brief(team),
            **_rollback_brief(team),
            # everything of this team that waits for a quota decision or for a reset
            "quota_holds": quota_holds.public_holds(team),
            **_lead_state(team),
        },
        "members": members,
        "tasks": tasks_out,
        "counts": counts,
        "latest_seq": int(latest or 0),
        "generated_at": now(),
    }


def strategy_brief(strategy: dict) -> dict:
    """The /work strategy a team was planned with, for the cards: profile, flow line, review policy,
    review before release, and who each step was set to (its executor, model, effort, seat)."""
    keep_role = ("key", "label", "runner", "fallback", "model", "effort", "on_fail", "seat", "seat_label", "source",
                 "inherits", "locked", "executor", "member", "auto")
    audit = strategy.get("audit") if isinstance(strategy.get("audit"), dict) else {}

    def role(entry: Any) -> Optional[dict]:
        return {k: entry[k] for k in keep_role if k in entry} if isinstance(entry, dict) else None

    return {
        "version": strategy.get("version"), "preset": strategy.get("preset") or "",
        "preset_label": strategy.get("preset_label") or "", "command": strategy.get("command") or "",
        "flow": strategy.get("flow") or "", "scenario": strategy.get("scenario") or {},
        "review": strategy.get("review") or {},
        "audit": {**{k: audit.get(k) for k in ("enabled", "rounds", "split", "split_effective", "text")},
                  "reviewer": role(audit.get("reviewer")), "fixer": role(audit.get("fixer")),
                  "fixer_frontend": role(audit.get("fixer_frontend"))} if audit else None,
        "roles": {k: role(v) for k, v in (strategy.get("roles") or {}).items()},
    }


def _mark_completed(slug: str, team: dict) -> None:
    with _lock:
        fresh = read_team(slug) or {}
        if fresh.get("completed_at"):
            return
        stamp = now()
        update_team(slug, lambda rec: rec.update({"completed_at": stamp, "state": "completed"}))
        # A finished board leaves the gateway's kanban loops (dispatcher, notifier: they skip archived
        # boards and every live board costs them a scan); new work reopening the team takes it back.
        set_board_archived(slug, True)
        with board_conn(slug) as conn:
            append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": "completed"})
    team["completed_at"] = stamp
    team["state"] = "completed"
    # Every finished team gets its conclusion written by the lead (in the background).
    from . import conclusion

    team["conclusion"] = conclusion.start(slug, by="auto", force=bool(fresh.get("round")))


# --- a /work goal's fresh directory, once it is done ------------------------------------------------
# What such a team leaves behind that is not a result: dependency and cache folders (at any depth), the
# runner CLIs' own state at the top, the copies of the files given with the goal (top-level inputs/;
# HaloWebUI keeps the uploads) and the image templates written for its image members. None of these is
# among the files the conclusion lists (conclusion.list_files); those stay, and so do .halo/ (the
# conclusion, receipts, archive backups) and .git/ (a repository a member started there).
CLEAN_DIRS = frozenset({"node_modules", "__pycache__", ".venv", "venv", ".cache", ".pytest_cache", ".mypy_cache",
                        ".ruff_cache", ".svelte-kit", ".npm", ".parcel-cache", ".hypothesis", ".tox", ".nox"})
CLEAN_TOP_DIRS = frozenset({"inputs", ".ccg", ".playwright-cli", ".playwright-mcp", ".tmp_pw"})
CLEAN_TOP_FILES = (IMAGE_TEMPLATES_FILE, ".claude/settings.local.json")
CLEAN_FILE_NAMES = frozenset({".DS_Store"})
CLEAN_SUFFIXES = (".pyc",)
CLEAN_KEEP_DIRS = frozenset({".git", ".halo"})
CLEAN_LISTED = 20  # paths kept in the record (the count and size cover all of them)


def fresh_cleanup_due(team: dict) -> bool:
    """A /work goal done in a fresh directory (``fresh_from``) is finished, its conclusion written (or
    given up), nothing reads or writes there any more (the lead's acceptance, the result's picture, the
    knowledge-base archive), and this completion was not cleaned up yet (new work done later is again)."""
    if not team.get("fresh_from") or team.get("project") or team.get("state") != "completed":
        return False
    completed = team.get("completed_at")
    if not completed or (team.get("workspace_cleanup") or {}).get("completed_at") == completed:
        return False
    entry = team.get("conclusion") or {}
    return (entry.get("status") in ("ready", "failed")
            and (entry.get("acceptance") or {}).get("status") != "checking"
            and (entry.get("illustration") or {}).get("status") != "generating"
            and (entry.get("vault_archive") or {}).get("status") not in ("pending", "running"))


def _workspace_cleaned(team: dict) -> bool:
    done = team.get("workspace_cleanup") or {}
    return bool(done.get("at")) and done.get("completed_at") == team.get("completed_at")


def _fresh_root(slug: str, team: dict) -> tuple[Optional[Path], str]:
    """The team's own directory right under ``WORKSPACE_ROOT``, or None and why not."""
    root = Path(default_workspace(slug))
    if str(team.get("workspace") or "") != str(root):
        return None, "工作目录不是团队自己的新目录"
    if root.is_symlink() or not root.is_dir():
        return None, "工作目录不在了"
    if os.path.dirname(os.path.realpath(root)) != os.path.realpath(WORKSPACE_ROOT):
        return None, "工作目录不在团队工作区里"
    if (root / ".git").is_file():
        return None, "工作目录是项目的 worktree"
    return root, ""


def _leftovers(root: Path) -> list[Path]:
    """What clean_fresh_workspace removes under *root* (symbolic links are never followed nor removed)."""
    found: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):  # does not follow links
        here = Path(dirpath)
        keep = []
        for name in dirnames:
            full = here / name
            if name in CLEAN_KEEP_DIRS or full.is_symlink():
                continue
            if name in CLEAN_DIRS or (here == root and name in CLEAN_TOP_DIRS):
                found.append(full)
            else:
                keep.append(name)
        dirnames[:] = keep
        found += [here / name for name in filenames
                  if (name in CLEAN_FILE_NAMES or name.endswith(CLEAN_SUFFIXES)) and not (here / name).is_symlink()]
    real_root = Path(os.path.realpath(root))
    for rel in CLEAN_TOP_FILES:
        full = root / rel
        # its folders must be real ones inside root (not links out of it)
        if full.is_file() and not full.is_symlink() and Path(os.path.realpath(full.parent)) == real_root / Path(rel).parent:
            found.append(full)
    return found


def _size_of(path: Path) -> int:
    if not path.is_dir() or path.is_symlink():
        return path.lstat().st_size
    total = 0
    for dirpath, _dirnames, filenames in os.walk(path):
        for name in filenames:
            try:
                total += (Path(dirpath) / name).lstat().st_size
            except OSError:
                pass
    return total


def clean_fresh_workspace(slug: str) -> Optional[dict]:
    """Remove a finished /work fresh directory's temporary files (see ``CLEAN_DIRS``) — once per
    completion, never what the conclusion lists, ``.halo/`` or ``.git/``. Bridge loop; never raises.
    Returns what was recorded (None when it was not due)."""
    import shutil

    from .vault_archive import workspace_lock

    try:
        with workspace_lock(slug):  # not while a receipt or an archive backup is written there
            team = read_team(slug) or {}
            if not fresh_cleanup_due(team):
                return None
            completed = team.get("completed_at")
            root, why = _fresh_root(slug, team)
            if root is None:
                record = {"completed_at": completed, "skipped": why}
                update_team(slug, lambda rec: rec.update({"workspace_cleanup": record}))
                logger.info("halowebui-teams: %s not cleaned up: %s", slug, why)
                return record
            removed, size, paths = 0, 0, []
            for path in _leftovers(root):
                try:
                    bytes_ = _size_of(path)
                    if path.is_dir() and not path.is_symlink():
                        shutil.rmtree(path)
                    else:
                        path.unlink()
                except OSError:
                    logger.warning("halowebui-teams: could not remove %s", path, exc_info=True)
                    continue
                removed, size = removed + 1, size + bytes_
                rel = path.relative_to(root).as_posix()
                if len(paths) < CLEAN_LISTED:
                    paths.append(rel)
                parent = path.parent  # folders left empty by this go too (never root, .halo or .git)
                while parent != root and parent.name not in CLEAN_KEEP_DIRS and not parent.is_symlink():
                    try:
                        parent.rmdir()
                    except OSError:
                        break
                    parent = parent.parent
            record = {"completed_at": completed, "at": now(), "removed": removed, "bytes": size, "paths": paths}
            inputs_gone = not (root / "inputs").exists()
            templates_gone = not (root / IMAGE_TEMPLATES_FILE).exists()

            def mutate(rec: dict) -> None:
                rec["workspace_cleanup"] = record
                if inputs_gone and rec.get("inputs"):  # new work for the team is not told of files that are gone
                    rec["inputs"] = [p for p in rec["inputs"] if not str(p).startswith("inputs/")]
                if templates_gone and rec.get("image_templates"):
                    rec["image_templates"] = []

            update_team(slug, mutate)
        logger.info("halowebui-teams: cleaned up %s: %d item(s), %d bytes", slug, removed, size)
        return record
    except Exception:  # noqa: BLE001 — the bridge loop goes on
        logger.warning("halowebui-teams: clean-up of %s failed", slug, exc_info=True)
        return None


def _conclusion_brief(team: dict) -> dict:
    from . import vault_archive
    from .illustrate import public

    entry = team.get("conclusion") or {}
    keep = ("status", "source", "model", "model_label", "generated_at", "started_at", "chars", "error",
            "tasks_done", "tasks_total", "acceptance", "format", "included")
    out = {k: entry[k] for k in keep if entry.get(k) not in (None, "")}
    illustration = public(entry.get("illustration"))
    if illustration:
        out["illustration"] = illustration
    archive = vault_archive.public_state(entry.get("vault_archive"))
    if archive:
        out["vault_archive"] = archive
    return out


def _deploy_brief(team: dict) -> Optional[dict]:
    from . import deploy

    return deploy.public_state(team)


def _rollback_brief(team: dict) -> dict:
    from . import release_rollback

    return {"rollback": release_rollback.public_state(team), "can_rollback": release_rollback.can(team)}


def set_auto_deploy(team_id: str, enabled: bool, *, owner: Optional[str] = None) -> dict:
    """Toggle auto_deploy on an existing team board."""
    slug, _team = _require_team(team_id, owner)
    update_team(slug, lambda rec: rec.update({"auto_deploy": bool(enabled)}))
    return {"auto_deploy": bool(enabled)}


def _lead_state(team: dict) -> dict:
    from .lead import public_state

    return public_state(team)


def _task_runner_info(team: dict, task_id: str, assignee: Optional[str]) -> dict:
    """Chosen vs actual runner of a task and why they differ (the fallback trail)."""
    entry = (team.get("tasks") or {}).get(task_id) or {}
    actual = task_executor(team, task_id, assignee)
    return {"chosen": entry.get("chosen") or actual, "chosen_by": entry.get("chosen_by") or "auto",
            "actual": actual, "trail": entry.get("trail") or []}


QUESTION_MAX = 4000  # of what a member asks: its options are at its end


def _asked(reason: Any) -> str:
    """What a member asks, whole and as written (its options are lines), without the QUESTION: mark over it."""
    return re.sub(r"^\s*QUESTION\s*[:：]\s*", "", redact(reason, QUESTION_MAX, one_line=False))


def _block_reason(task: Any, last_event: Optional[dict]) -> str:
    if task.status not in ("blocked", "triage"):
        return ""
    reason = ((last_event or {}).get("payload") or {}).get("reason") or task.last_failure_error or ""
    if (task.block_kind or "") == "needs_input":
        return _asked(reason)
    return redact(reason, 400)


def team_phase(team: dict, tasks: list[dict]) -> str:
    state = team.get("state")
    if state == "stopped":
        return "attention" if team.get("stop_confirmed") is False else "stopped"
    if tasks and all(t["status"] in ("done", "archived") for t in tasks):
        return "completed"
    if state == "paused":
        return "paused"
    if any(t["sub_status"] in ("failed", "blocked", "waiting_user", "quota_ask", "quota_paused") or t["status"] == "triage"
           for t in tasks):
        return "attention"
    if any(t["sub_status"] == "stopped" for t in tasks) and not any(
            t["sub_status"] in ("running", "queued", "review", "quota_wait", "scheduled") for t in tasks):
        return "attention"  # a task the user ended, and nothing else can go on without it
    return "running"


def lead_status(phase: str) -> str:
    return {"completed": "done", "stopped": "stopped", "paused": "paused", "attention": "waiting_user"}.get(phase, "coordinating")


MEMBER_PRIORITY = ("running", "quota_ask", "quota_paused", "quota_wait", "waiting_user", "failed", "stopped", "blocked", "queued",
                   "waiting_deps")


def member_status(tasks: list[dict]) -> str:
    if not tasks:
        return "idle"
    subs = {t["sub_status"] for t in tasks}
    for state in MEMBER_PRIORITY:
        if state in subs:
            return state
    if all(t["status"] in ("done", "archived") for t in tasks):
        return "done"
    return "idle"


# --- timeline ------------------------------------------------------------------------------------

def _status_after(kind: str, payload: dict, previous: Optional[str]) -> Optional[str]:
    candidate = payload.get("status") if isinstance(payload, dict) else None
    if kind in ("created", "promoted", "unblocked", "changes_requested", "status") and candidate in VALID_STATUSES:
        return candidate
    if kind == "promoted":
        return "ready"
    if kind == "status":
        for key in ("to", "new_status", "new"):
            if payload.get(key) in VALID_STATUSES:
                return payload[key]
        return previous
    return STATUS_BY_KIND.get(kind, previous)


def _comment_rows(conn: Any) -> dict[str, list]:
    out: dict[str, list] = {}
    for row in conn.execute("SELECT id, task_id, author, body, created_at FROM task_comments ORDER BY id"):
        out.setdefault(row[1], []).append({"id": row[0], "author": row[2], "body": row[3], "created_at": row[4]})
    return out


def _author_kind(author: str, member: str) -> tuple[str, str]:
    author = author or ""
    if author == USER_AUTHOR_PREFIX + LEAD_NAME:
        return "lead", LEAD_NAME
    if author.startswith(USER_AUTHOR_PREFIX):
        return "user", author[len(USER_AUTHOR_PREFIX):] or "用户"
    if author in ("default", *RUNNER_EXECUTORS, member) or (member and author.startswith(member)):
        return "member", member or author
    return "system", author


def timeline(team_id: str, owner: Optional[str] = None, after: int = 0, limit: int = 500) -> dict:
    """Normalized events with ``seq > after`` (oldest first) plus the fold state they imply.

    Every event carries the task's status after it (``status``/``sub_status``) when the event
    changes it, so a client reconstructs any point in time by applying events in order. The
    fold always starts from the first event so incremental pages agree with a full read.
    When the fold of the full history disagrees with the live task rows (history pruned, an
    event kind this version does not know), a ``reconciled`` notice says so explicitly."""
    slug, team = _require_team(team_id, owner)
    limit = max(1, min(int(limit or 500), EVENT_LIMIT_MAX))
    task_map = team.get("tasks") or {}
    with board_conn(slug) as conn:
        rows = conn.execute(
            "SELECT id, task_id, run_id, kind, payload, created_at FROM task_events ORDER BY id LIMIT ?",
            (TIMELINE_HARD_CAP,),
        ).fetchall()
        total = conn.execute("SELECT COUNT(*) FROM task_events").fetchone()[0]
        comments = _comment_rows(conn)
        live = {row[0]: row[1] for row in conn.execute("SELECT id, status FROM tasks")}
        block_kinds = {row[0]: row[1] for row in conn.execute("SELECT id, block_kind FROM tasks")}
        children = {}
        for row in conn.execute("SELECT parent_id, child_id FROM task_links"):
            children.setdefault(row[0], []).append(row[1])
    status: dict[str, str] = {}
    sub: dict[str, str] = {}
    comment_cursor: dict[str, int] = {}
    delivered: dict[int, dict] = {}
    attempts: dict[str, int] = {}
    events: list[dict] = []
    pending_user_comments: dict[str, list] = {}
    for seq, task_id, run_id, kind, payload_raw, created_at in rows:
        payload = _json(payload_raw)
        member = member_of(team, task_id)
        key = task_key(team, task_id)
        base = {"seq": seq, "ts": created_at, "task_id": task_id if task_id != TEAM_EVENT_TASK else None,
                "key": key or None, "member": member or None, "kind": kind, "run_id": run_id}
        if task_id != TEAM_EVENT_TASK and task_id not in task_map:
            continue
        if kind in QUIET_KINDS:
            continue
        ev: Optional[dict] = None
        if kind == "commented":
            index = comment_cursor.get(task_id, 0)
            comment_cursor[task_id] = index + 1
            rows_for_task = comments.get(task_id) or []
            row = rows_for_task[index] if index < len(rows_for_task) else None
            if row is None:
                ev = {**base, "type": "message", "who": "system", "author": payload.get("author"),
                      "text": "（这条评论的内容已不在记录里）", "data": {"missing": True}}
            else:
                who, author = _author_kind(row["author"], member)
                ev = {**base, "type": "message", "who": who, "author": author,
                      "text": redact(row["body"], 2000, one_line=False), "data": {"comment_id": row["id"]}}
                if who in ("user", "lead"):
                    pending_user_comments.setdefault(task_id, []).append(ev)
        elif kind == "halo_comment_delivered":
            ids = [int(i) for i in payload.get("comment_ids") or [] if str(i).isdigit()]
            for cid in ids:
                delivered.setdefault(cid, {"seq": seq, "via": payload.get("via") or "steer"})
            ev = {**base, "type": "delivery", "text": _delivery_text(payload.get("via")),
                  "data": {"comment_ids": ids, "via": payload.get("via")}}
            pending_user_comments[task_id] = [c for c in pending_user_comments.get(task_id, [])
                                              if c["data"].get("comment_id") not in ids]
        elif kind == "halo_tool":
            ev = {**base, "type": "tool", "text": redact(payload.get("preview"), 300),
                  "data": {"name": payload.get("name"), "ok": payload.get("ok"), "ms": payload.get("ms"),
                           "subagent": payload.get("subagent"), "truncated": payload.get("truncated")}}
        elif kind == "halo_subagent":
            ev = {**base, "type": "subagent", "text": redact(payload.get("goal") or payload.get("summary"), 400),
                  "data": {k: payload.get(k) for k in ("phase", "id", "session", "role", "status", "tools", "ms")}}
        elif kind == "halo_runner":
            phase = payload.get("phase")
            # a question whole: its options are at its end
            ev = {**base, "type": "runner",
                  "text": redact(payload.get("text"), QUESTION_MAX if payload.get("phase") == "question" else 600, one_line=False),
                  "data": {k: payload.get(k) for k in ("phase", "runner", "runner_run_id", "resume_at", "status", "to",
                                                       "reason", "fail_kind", "hold", "decision", "by", "via")}}
            if phase in ("quota_hold", "quota_decided"):
                state = {"ask": "quota_ask", "waiting": "quota_wait", "paused": "quota_paused"}.get(str(payload.get("status")),
                                                                                                    str(payload.get("status") or ""))
                if state in quota_holds.SUB_STATUSES or state == "stopped":
                    sub[task_id] = state
                    ev["status"] = status.get(task_id)
                    ev["sub_status"] = state
            elif phase in ("quota_wait", "question"):
                sub[task_id] = "quota_wait" if phase == "quota_wait" else "waiting_user"
                ev["status"] = status.get(task_id)
                ev["sub_status"] = sub[task_id]
            elif phase == "unavailable" and status.get(task_id) == "blocked":
                sub[task_id] = "failed"
                ev["status"] = "blocked"
                ev["sub_status"] = "failed"
            elif phase in ("continued", "answered", "launched"):
                if status.get(task_id) == "running":
                    sub[task_id] = "running"
                    ev["status"] = "running"
                    ev["sub_status"] = "running"
        elif kind == "halo_team":
            ev = {**base, "type": "team", "text": _team_text(payload), "data": payload}
        elif kind == "halo_task_stopped":
            sub[task_id] = "stopped"
            ev = {**base, "type": "status", "text": "已停止", "status": status.get(task_id, "blocked"),
                  "sub_status": "stopped", "data": {}}
        else:
            before = status.get(task_id)
            after_status = _status_after(kind, payload, before)
            if after_status is not None:
                status[task_id] = after_status
                sub[task_id] = _fold_sub(kind, after_status, payload)
            if kind in ("claimed",):
                attempts[task_id] = attempts.get(task_id, 0) + 1
                # Comments written before this attempt reached its context.
                for c in pending_user_comments.pop(task_id, []):
                    delivered.setdefault(c["data"]["comment_id"], {"seq": seq, "via": "attempt_context"})
            text = _kind_text(kind, payload, attempts.get(task_id, 0))
            etype = "attempt" if kind in ("claimed", "spawned") or (kind in ATTEMPT_END_KINDS and run_id) else "status"
            ev = {**base, "type": etype, "text": text, "status": status.get(task_id), "sub_status": sub.get(task_id),
                  "data": _public_payload(kind, payload)}
            if kind == "completed":
                summary = payload.get("summary") or payload.get("result")
                if summary:
                    events.append(ev)
                    ev = {**base, "id": f"{seq}:handoff", "type": "handoff", "text": redact(summary, 1500, one_line=False),
                          "status": status.get(task_id), "sub_status": sub.get(task_id),
                          "data": {"to": [{"task_id": c, "key": task_key(team, c), "member": member_of(team, c)}
                                          for c in children.get(task_id, [])]}}
            if kind in ("completed", "archived"):
                for c in pending_user_comments.pop(task_id, []):
                    c["data"]["undelivered"] = True
        if ev is not None:
            events.append(ev)
    for ev in events:
        ev.setdefault("id", str(ev["seq"]))
    # Delivery state of every user message (and when it changed, for replays).
    for ev in events:
        if ev["type"] == "message" and ev.get("who") in ("user", "lead"):
            cid = ev["data"].get("comment_id")
            info = delivered.get(cid)
            if info:
                ev["data"]["delivered_seq"] = info["seq"]
                ev["data"]["delivered_via"] = info["via"]
            else:
                ev["data"]["delivery"] = "undelivered" if ev["data"].get("undelivered") else "queued"
    mismatches = []
    for task_id in task_map:
        if task_id in live and status.get(task_id) not in (None, live[task_id]):
            mismatches.append({"task_id": task_id, "key": task_key(team, task_id), "history": status.get(task_id),
                               "live": live[task_id]})
        elif task_id in live and status.get(task_id) is None:
            mismatches.append({"task_id": task_id, "key": task_key(team, task_id), "history": None, "live": live[task_id]})
    latest = rows[-1][0] if rows else 0
    page = [ev for ev in events if ev["seq"] > after]
    has_more = len(page) > limit
    page = page[:limit]
    next_cursor = page[-1]["seq"] if has_more and page else max(after, latest)
    return {
        "events": page,
        "next_after": next_cursor,
        "has_more": has_more,
        "latest_seq": latest,
        "total_raw_events": total,
        "truncated": total > TIMELINE_HARD_CAP,
        "reconcile": mismatches,
        "block_kinds": {k: v for k, v in block_kinds.items() if v},
    }


def _fold_sub(kind: str, status: str, payload: dict) -> str:
    if status == "blocked":
        if kind == "gave_up":
            return "failed"
        if payload.get("kind") == "needs_input":
            return "waiting_user"
        if payload.get("reason") == STOP_REASON:
            return "stopped"
        if str(payload.get("reason") or "").startswith(quota_holds.BLOCK_PREFIX):
            return "quota_ask"
        if str(payload.get("reason") or "").startswith(RUNNER_FAIL_PREFIX):
            return "failed"
        return "blocked"
    return {"todo": "waiting_deps", "ready": "queued"}.get(status, status)


def _public_payload(kind: str, payload: dict) -> dict:
    keep = ("reason", "kind", "status", "assignee", "error", "outcome", "exit_code", "pid", "source_status",
            "recurrences", "limit", "failures", "attempts")
    out = {}
    for k in keep:
        if k in payload and payload[k] not in (None, ""):
            v = payload[k]
            out[k] = redact(v, 300) if isinstance(v, str) else v
    return out


KIND_TEXT = {
    "created": "任务已创建",
    "linked": "建立依赖",
    "promoted": "前置任务都已完成，可以开始",
    "claimed": "开始第 {n} 次执行",
    "spawned": "成员进程已启动",
    "completed": "完成",
    "blocked": "受阻",
    "unblocked": "解除阻塞，重新排队",
    "gave_up": "连续失败，已停止自动重试",
    "crashed": "执行进程意外退出",
    "timed_out": "执行超时",
    "stale": "长时间没有心跳，已收回",
    "reclaimed": "执行被收回",
    "rate_limited": "模型限流，稍后重试",
    "spawn_failed": "成员进程启动失败",
    "protocol_violation": "成员退出时没有报告完成",
    "dependency_wait": "等待前置任务",
    "archived": "已从计划中移除",
    "review_requested": "提交评审",
    "changes_requested": "评审要求修改",
    "claim_rejected": "前置任务未完成，不能开始",
    "respawn_guarded": "暂缓重启",
    "block_loop_detected": "反复受阻，需要人工处理",
    "edited": "更新了结果",
    "assigned": "重新分配",
}


def _kind_text(kind: str, payload: dict, attempt: int) -> str:
    if kind == "assigned" and payload.get("assignee"):
        return f"改由 {ASSIGNEE_EXECUTOR.get(payload['assignee'], payload['assignee'])} 执行"
    text = KIND_TEXT.get(kind, kind)
    if "{n}" in text:
        text = text.format(n=max(attempt, 1))
    reason = payload.get("reason") or payload.get("error")
    if kind in ("blocked", "gave_up", "crashed", "timed_out", "spawn_failed", "claim_rejected") and reason:
        if kind == "blocked" and payload.get("kind") == "needs_input":
            return _asked(reason)
        text += "：" + redact(reason, 200)
    return text


def _delivery_text(via: Optional[str]) -> str:
    return {
        "steer": "补充说明已送达运行中的成员（当前工具批次结束后读到）",
        "attempt_context": "补充说明已随新的执行尝试送达",
        "runner_answer": "补充说明已通过续跑送达",
        "runner_task": "补充说明已写入 runner 的任务说明",
        "task_read": "成员读取任务时看到了补充说明",
    }.get(via or "", "补充说明已送达")


def _team_text(payload: dict) -> str:
    action = payload.get("action")
    return {
        "approved": "计划已批准，团队开始工作",
        "paused": "已暂停派发新任务（正在执行的成员继续）",
        "resumed": "已恢复派发",
        "dispatch_stopped": "已停止派发，正在确认各成员状态",
        "stopped": "已停止整个协作任务",
        "continued": _continued_text(payload),
        "completed": "所有任务已完成，负责人开始写结论",
        "concluded": "负责人写好了结论" if payload.get("source") != "assembled" else "结论已按任务记录整理（负责人模型没有回答）",
        "retry": "用户要求重试失败的任务",
        "change_requested": (f"{payload['by']} 对负责人说：" if payload.get("by") else "你对负责人说：") + str(payload.get("text") or "")
                            if payload.get("source") != "acceptance" else "让团队补上验收发现的缺口",
        "change_proposed": f"负责人提出计划变更（{payload.get('summary') or '见提案'}），等你确认",
        "change_answered": f"负责人回答：{payload.get('reply') or ''}",
        "change_failed": f"负责人没能给出变更：{payload.get('error') or ''}",
        "change_applied": _applied_text(payload),
        "change_discarded": "放弃了负责人的变更提案",
        "task_cancelled": "已从计划中取消",
        "review_passed_skip": f"{payload.get('review') or '审阅'} 已通过，这一步没有启动执行器，自动跳过",
        "review_side_skip": f"{payload.get('review') or '审阅'} 的必修问题里没有这一侧的，这一步没有启动执行器，自动跳过",
        "review_round_added": f"{payload.get('review') or '审阅'} 结论为需要修复，自动加第 {payload.get('round') or ''} 轮修复与复审"
                              f"（{'、'.join(payload.get('added') or [])}），直到审阅通过",
        "parallel_started": f"{payload.get('first') or ''} 和 {payload.get('side') or ''} 同时进行（各用一个工作区），"
                            f"都完成后由 {payload.get('merge') or ''} 合并",
        "parallel_declined": "前后端先后进行，没有并行" + (f"：{payload['reason']}" if payload.get("reason") else ""),
        "parallel_merged": f"{payload.get('side') or ''} 的独立工作区已自动合并（{payload.get('files') or 0} 个文件），没有冲突",
        "parallel_conflict": f"自动合并有冲突，交给 {payload.get('merge') or ''} 处理"
                             + (f"：{'、'.join(payload['conflicts'])}" if payload.get("conflicts") else ""),
        "parallel_left": f"{payload.get('side') or ''} 在分支 {payload.get('branch') or ''} 上的改动还没合进团队分支，需要处理",
        "task_edited": "负责人改写了任务说明",
        "diagnosed": f"负责人诊断：{payload.get('cause') or ''}（建议{_suggestion_label(payload.get('suggestion'))}）",
        "diagnosis_applied": f"按负责人的建议处理：{_suggestion_label(payload.get('suggestion'))}",
        "accepted": _accepted_text(payload),
        "gap_refill": f"验收发现还差：{'、'.join(payload.get('titles') or [])}，"
                      + (f"按你的要求补做（{'、'.join(payload.get('added') or [])}）" if payload.get("by") == "user" else
                         f"自动交回团队补做（{'、'.join(payload.get('added') or [])}，"
                         f"第 {payload.get('attempt') or 1}/{payload.get('max') or 2} 次）") + "，做完重新验收",
        "online_checked": "上线后核验：" + ("都通过" if not payload.get("failed") and not payload.get("open")
                                       else f"{payload.get('failed') or 0} 项失败，{payload.get('open') or 0} 项没能核验"),
        "deploy_started": f"开始{'自动' if payload.get('by') == 'auto' else ''}推送并部署"
                          + (f"（{payload.get('profile')}）" if payload.get("profile") else ""),
        "deploy_succeeded": f"推送与部署完成（{payload.get('sha') or '已发布'}）"
                            + ("，已清理团队分支" if payload.get("cleanup") else ""),
        "deploy_failed": f"推送/部署失败（{payload.get('step') or 'deploy'}）：{payload.get('error') or '见变更页日志'}",
        "release_quota_hold": str(payload.get("text") or "发布因额度受限暂停，等你决定"),
        "release_quota_decided": str(payload.get("text") or "已处理发布的额度暂停"),
        "deploy_resumed": "从停下的地方继续推送部署",
        "rollback_started": "开始回滚这次发布：在主分支上撤回这个团队的改动，再重新部署",
        "rollback_succeeded": f"已回滚并重新部署（{payload.get('sha') or ''}）",
        "rollback_failed": f"回滚没有完成：{payload.get('error') or '见变更页'}",
        "deploy_auto_retry": f"发布失败（{payload.get('step') or 'deploy'}）与代码无关，自动重试推送部署",
        "deploy_auto_repair": f"发布失败（{payload.get('step') or 'deploy'}），自动加修复任务 {payload.get('task') or ''}"
                              f"（{payload.get('member') or ''}，第 {payload.get('attempt') or 1}/{payload.get('max') or 3} 次），"
                              "修好后自动重新推送部署",
        "vault_archived": f"已归档到 Obsidian：{payload.get('path') or ''}",
        "vault_archive_skipped": f"未写入 Obsidian：{payload.get('reason') or ''}",
        "vault_archive_failed": f"Obsidian 自动归档失败：{payload.get('error') or ''}",
    }.get(action, str(action or "团队事件"))


def _continued_text(payload: dict) -> str:
    keys = payload["tasks"] if isinstance(payload.get("tasks"), list) else []
    return "接着做：" + (f"{'、'.join(keys)} 从停下的地方继续，" if keys else "") + "做完的保留"


def _accepted_text(payload: dict) -> str:
    n = payload.get("counts") if isinstance(payload.get("counts"), dict) else None
    told = f"（{n.get('pass') or 0} 通过 / {n.get('fail') or 0} 失败 / {n.get('unverified') or 0} 未验证）" if n else ""
    if payload.get("verdict") == "met":
        return "负责人验收：目标已达成" + told
    return "负责人逐项验收：还有要求没达成" + told if n else f"负责人验收：发现 {payload.get('gaps') or 0} 处缺口"


def _suggestion_label(action: Any) -> str:
    from .lead import ACTION_LABEL

    return ACTION_LABEL.get(str(action or ""), str(action or ""))


def _applied_text(payload: dict) -> str:
    parts = []
    if payload.get("members"):
        parts.append("加入成员 " + "、".join(payload["members"]))
    if payload.get("added"):
        parts.append("新任务 " + "、".join(payload["added"]))
    if payload.get("edited"):
        parts.append("改写 " + "、".join(payload["edited"]))
    if payload.get("cancelled"):
        parts.append("取消 " + "、".join(payload["cancelled"]))
    text = "计划变更已应用：" + ("；".join(parts) or "无改动")
    return text + ("。团队重新开工，完成后重写结论" if payload.get("reopened") else "")


# --- task detail -----------------------------------------------------------------------------

def task_detail(team_id: str, task_id: str, owner: Optional[str] = None, *, log: bool = False) -> dict:
    slug, team = _require_team(team_id, owner)
    if task_id not in (team.get("tasks") or {}):
        raise TeamError(404, "task not found")
    with board_conn(slug) as conn:
        task = kb().get_task(conn, task_id)
        if task is None:
            raise TeamError(404, "task not found")
        runs = kb().list_runs(conn, task_id)
        comments = kb().list_comments(conn, task_id)
    member = member_of(team, task_id)
    attempts = []
    for index, run in enumerate(runs, 1):
        meta = _json(run.metadata)
        attempts.append({
            "n": index,
            "id": run.id,
            "status": run.status,
            "outcome": run.outcome,
            "started_at": run.started_at,
            "ended_at": run.ended_at,
            "summary": redact(run.summary, 1500, one_line=False) if run.summary else "",
            "error": redact(run.error, 500) if run.error else "",
            **_runner_meta(meta),
        })
    out = {
        "task_id": task_id,
        "key": task_key(team, task_id),
        "member": member,
        "executor": task_executor(team, task_id, task.assignee),
        "title": task.title,
        "body": redact(task.body, 6000, one_line=False),
        "status": task.status,
        "result": redact(task.result, 20000, one_line=False) if task.result else "",
        "runner": _task_runner_info(team, task_id, task.assignee),
        "attempts": attempts,
        "comments": [
            {"id": c.id, "who": _author_kind(c.author, member)[0], "author": _author_kind(c.author, member)[1],
             "text": redact(c.body, 2000, one_line=False), "created_at": c.created_at}
            for c in comments
        ],
    }
    if log:
        out["log"] = worker_log(slug, team, task_id, runs, task.assignee)
    return out


def worker_log(slug: str, team: dict, task_id: str, runs: list, assignee: Optional[str] = None) -> dict:
    """Tail of the member's log, redacted and capped: the Kanban worker log for Hermes members,
    the runner's progress.log for runner members (reclaude, codex, ...)."""
    executor = task_executor(team, task_id, assignee)
    run_meta = _json(runs[-1].metadata) if runs else {}
    if run_meta.get("runner") in RUNNER_EXECUTORS:
        executor = run_meta["runner"]  # the log of the attempt shown, even if the task moved on since
    if is_runner(executor):
        from .reclaude import RUNNERS

        run_id = run_meta.get("runner_run_id")
        if not run_id or not re.match(r"^[0-9A-Za-z-]{8,80}$", str(run_id)):
            return {"text": "", "source": executor, "note": f"还没有 {executor} 运行记录"}
        path = RUNNERS[executor].runs_root / str(run_id) / "progress.log"
        try:
            data, truncated = read_log_tail(path, 16000)
        except OSError:
            return {"text": "", "source": executor, "note": f"读不到 {executor} 进度日志"}
        return {"text": redact(data, 16000, one_line=False), "source": f"{executor} {run_id}", "truncated": truncated}
    try:
        text = kb().read_worker_log(task_id, tail_bytes=16000, board=slug) or ""
    except TypeError:
        text = kb().read_worker_log(task_id, tail_bytes=16000) or ""
    except Exception:
        text = ""
    return {"text": redact(text, 16000, one_line=False), "source": "kanban worker log", "truncated": len(text) >= 15000}


# --- messages / control / retry ---------------------------------------------------------------

def notice_ref(task: dict, kind: str) -> dict:
    return {"task": task["id"], "attempt": task.get("attempts") or 0, "kind": kind,
            "run_id": (task.get("current_run") or {}).get("id")}


def check_notice(conn, task, team: dict, expected: dict) -> None:
    """Check the waiting row immediately before a bot reply mutates it (no snapshot/dispatch)."""
    runs = kb().list_runs(conn, task.id)
    last = runs[-1] if runs else None
    actual = _sub_status(task, team, None, _json(last.metadata) if last else {})
    allowed = {"ask": {"waiting_user"}, "fail": {"blocked", "failed", "triage"}, "quota": set(quota_holds.SUB_STATUSES)}
    if (not isinstance(expected, dict) or expected.get("task") != task.id
            or type(expected.get("attempt")) is not int or expected["attempt"] != len(runs)
            or expected.get("run_id") != (last.id if last else None)
            or actual not in allowed.get(expected.get("kind"), set())
            or team.get("state") in ("stopped", "completed")):
        raise TeamError(409, "这张卡片已过期，未改动任务。请查看当前问题。")


def post_message(team_id: str, task_id: str, body: str, *, author_name: str, owner: Optional[str] = None,
                 expected: Optional[dict] = None) -> dict:
    slug, _ = _require_team(team_id, owner)
    with dispatch_gate(slug):
        return _post_message(team_id, task_id, body, author_name=author_name, owner=owner, expected=expected)


def _post_message(team_id, task_id, body, *, author_name, owner, expected):
    slug, team = _require_team(team_id, owner)
    if task_id not in (team.get("tasks") or {}):
        raise TeamError(404, "task not found")
    text = (body or "").strip()
    if not text:
        raise TeamError(400, "说明不能为空")
    if len(text) > 4000:
        raise TeamError(400, "说明最多 4000 字")
    if team.get("state") == "stopped":
        raise TeamError(409, "协作任务已停止，不能再发送说明")
    with board_conn(slug) as conn:
        task = kb().get_task(conn, task_id)
        if task is None:
            raise TeamError(404, "task not found")
        if expected is not None:
            check_notice(conn, task, team, expected)
        if task.status in ("done", "archived"):
            raise TeamError(409, "这个任务已经结束，说明不会再被读到")
        author = USER_AUTHOR_PREFIX + (redact(author_name, 40) or "用户")
        comment_id = kb().add_comment(conn, task_id, author, text)
    executor = task_executor(team, task_id, task.assignee)
    if task.status == "blocked" and (task.block_kind or "") == "needs_input":
        # The member stopped to ask: the answer resumes it (a new attempt reads the note).
        try:
            retry(team_id, task_id, owner=owner, actor=author_name, expected=expected)
            return {"comment_id": comment_id, "delivery": "queued", "resumed": True,
                    "expect": "成员停下来在等你：已带着你的回答重新开始，新的执行会读到它"}
        except TeamError as exc:
            logger.info("halowebui-teams: resume after the answer to %s: %s", task_id, exc.message)
    if task.status == "running":
        expect = (f"{executor} 不能在运行中接收消息：会在它这一轮结束后续跑同一会话时送达" if is_runner(executor)
                  else "成员正在执行：会在它当前这批工具调用结束后读到（约 6 秒检查一次）")
    else:
        expect = "这个任务还没开始执行：会随它下一次开始执行时一起送达"
    return {"comment_id": comment_id, "delivery": "queued", "expect": expect}


def control(team_id: str, action: str, *, owner: Optional[str] = None, actor: str = "") -> dict:
    slug, team = _require_team(team_id, owner)
    with dispatch_gate(slug):
        return _control(slug, read_team(slug) or team, action, actor)


def _control(slug: str, team: dict, action: str, actor: str) -> dict:
    state = team.get("state")
    if action == "continue":
        return _continue_stopped(slug, actor)
    if action not in ("pause", "resume", "stop"):
        raise TeamError(400, "unknown action")
    if state == "stopped" and (action != "stop" or "stop_confirmed" not in team):
        raise TeamError(409, "派发已停止；没有可核对的停止回执" if action == "stop" else "协作任务已停止")
    if state == "completed":
        raise TeamError(409, "协作任务已完成")
    if action == "pause":
        if state == "paused":
            return {"state": "paused", "changed": False}
        with _nudge_lock(slug):  # an in-flight nudge finishes first; none starts after this
            set_board_archived(slug, True)
            update_team(slug, lambda rec: rec.update({"state": "paused", "paused_at": now()}))
        with board_conn(slug) as conn:
            append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": "paused", "by": actor})
        return {"state": "paused", "changed": True}
    if action == "resume":
        if state != "paused":
            return {"state": state, "changed": False}
        update_team(slug, lambda rec: rec.update({"state": "running", "paused_at": None}))
        set_board_archived(slug, False)
        with board_conn(slug) as conn:
            append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": "resumed", "by": actor})
        nudge_dispatch(slug)
        return {"state": "running", "changed": True}
    # The dispatch barrier is permanent, even when a worker does not acknowledge the stop.
    first = state != "stopped"
    if first:
        # A stale stop must not turn a naturally completed board into a stopped one.
        with board_conn(slug) as conn:
            members = [kb().get_task(conn, tid) for tid in team.get("tasks") or {}]
        if members and all(member and member.status in ("done", "archived") for member in members):
            raise TeamError(409, "协作任务已完成")
        team = update_team(slug, lambda rec: rec.update(state="stopped", stopped_at=now(),
                           stop_confirmed=False, stop_pending=None, stopped_tasks=[], terminal_tasks=[]))
    if team.get("stop_confirmed") is True:
        return _stop_result(team, changed=False)
    set_board_archived(slug, True)
    # An already-running native dispatch tick may still be attaching its worker.
    # Never claim success against an in-flight spawn: leave a durable, retryable receipt.
    with kbc()._dispatch_tick_lock(kb().kanban_db_path(board=slug)) as held:
        if not held:
            return _stop_result(team, changed=first)
        return _settle_stopped_board(slug, team, actor, first=first)


def _settle_stopped_board(slug: str, team: dict, actor: str, *, first: bool) -> dict:
    with board_conn(slug) as conn:
        if team.get("stop_pending") is None:
            pending = []
            for tid in team.get("tasks") or {}:
                task = kb().get_task(conn, tid)
                if task is None or task.status not in ("ready", "running", "review"):
                    continue
                from .reclaude import _run_meta
                runner = task_executor(team, tid, task.assignee)
                pending.append({"task_id": tid, "runner": runner, "attempt_id": task.current_run_id,
                                "runner_run_id": str(_run_meta(conn, task.current_run_id).get("runner_run_id") or "")
                                if is_runner(runner) else "",
                                "native_pid": getattr(task, "worker_pid", None) if runner == "hermes" else None})
            team = update_team(slug, lambda rec: rec.update(stop_pending=pending))
            append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": "dispatch_stopped", "by": actor})
        pending = list(team.get("stop_pending") or [])
        stopped = list(team.get("stopped_tasks") or [])
        terminal = list(team.get("terminal_tasks") or [])
        for entry in list(pending):
            tid = entry["task_id"]
            try:
                outcome = _settle_member_stop(slug, conn, entry, actor)
            except Exception:
                outcome = "unconfirmed"
                logger.warning("halowebui-teams: stop not confirmed for %s", tid, exc_info=True)
            if outcome in ("stopped", "terminal"):
                (terminal if outcome == "terminal" else stopped).append(tid)
                pending.remove(entry)
            # Persist per member. Retrying never re-stops a sibling with a receipt.
            team = update_team(slug, lambda rec: rec.update(stop_pending=pending, stopped_tasks=stopped,
                                                            terminal_tasks=terminal))
        if not pending:
            team = update_team(slug, lambda rec: rec.update(stop_confirmed=True))
            append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": "stopped", "by": actor})
    return _stop_result(team, changed=first)


def _check_continue(team: dict) -> None:
    """Why a stopped team cannot go on (nothing is touched before this passes)."""
    if team.get("stop_confirmed") is not True:
        raise TeamError(409, "还没确认所有成员都停下，先点「重试停止」" if "stop_confirmed" in team
                        else "这个协作是旧版停下的，没有停止回执，不能接着做；可以重新发起")
    if (team.get("conclusion") or {}).get("status") == "generating":
        raise TeamError(409, "负责人正在写结论，写完再接着做")
    project = team.get("project") or {}
    if project.get("discarded_at") and not project.get("auto_cleaned"):  # an empty, cleaned-up one comes back
        raise TeamError(409, "团队分支已经发布清理或放弃，接不上了；可以重新发起")
    for key, name in (("deploy", "发布"), ("rollback", "回滚")):
        if (project.get(key) or {}).get("status") == "running":
            raise TeamError(409, f"正在{name}，等它结束再接着做")
    if not project and not os.path.isdir(str(team.get("workspace") or "")):
        raise TeamError(409, "工作目录不在了，做到一半的文件找不回来；可以重新发起")


def _continue_stopped(slug: str, actor: str) -> dict:
    """「接着做」: a stopped team goes on. What is done stays done; what the stop interrupted starts again
    where it was — in the same conversation when its runner has one, else as a new attempt that is told to
    look at what is there first; what had already failed or waited for the user comes back as it was.
    Under the board's dispatch_gate, like the stop."""
    from . import projects
    from .vault_archive import workspace_lock

    with _lock:
        team = read_team(slug) or {}
        if team.get("state") != "stopped":
            return {"state": team.get("state"), "changed": False}
        _check_continue(team)
        refuse_during_release_fix(slug)
        with workspace_lock(slug):
            team = read_team(slug) or team  # the bridge may have removed an empty worktree meanwhile
            _check_continue(team)
            try:
                projects.prepare_followup_locked(slug, team)
            except projects.ProjectError as exc:
                raise TeamError(exc.status, "没能接上团队的工作区：" + exc.message) from None
            stamp, tasks = now(), team.get("tasks") or {}
            interrupted = {*(team.get("stopped_tasks") or []), *(team.get("terminal_tasks") or [])}
            goes_on: dict[str, dict] = {}
            with board_conn(slug) as conn:
                for tid in sorted(interrupted, key=lambda t: (tasks.get(t) or {}).get("seq") or 0):
                    task = kb().get_task(conn, tid)
                    if task is not None and tid in tasks and task.status == "blocked":
                        goes_on[tid] = quota_holds.after_stop(conn, team, tid, task_executor(team, tid, task.assignee), stamp)

            def mutate(rec: dict) -> None:
                reopen(rec, stamp)
                rec.pop("gap_refills", None)
                for name in ("stopped_at", "stop_confirmed", "stop_pending", "stopped_tasks", "terminal_tasks"):
                    rec.pop(name, None)
                for tid, mark in goes_on.items():  # (a crash before the unblock below: quota_holds._reconcile)
                    rec["tasks"][tid]["quota_resume"] = mark

            team = update_team(slug, mutate)
        set_board_archived(slug, False)
        with board_conn(slug) as conn:
            for tid, mark in goes_on.items():
                quota_holds.go_on(slug, conn, team, tid, mark)
            waiting = [tasks[t]["key"] for t in tasks if t not in goes_on
                       and getattr(kb().get_task(conn, t), "status", "") in ("blocked", "triage")]
            keys = [tasks[t].get("key") or t for t in goes_on]
            append_event(conn, TEAM_EVENT_TASK, "halo_team", {"action": "continued", "by": actor, "tasks": keys, "waiting": waiting})
    nudge_dispatch(slug)
    return {"state": "running", "changed": True, "continued": keys, "waiting": waiting}


def _public_pending(team: dict) -> list[dict]:
    return [{k: entry.get(k) or "" for k in ("task_id", "runner", "runner_run_id")}
            for entry in team.get("stop_pending") or []]


def _stop_result(team: dict, *, changed: bool) -> dict:
    return {"state": "stopped", "changed": changed, "dispatch_stopped": True,
            "stop_confirmed": team.get("stop_confirmed") is True,
            "unconfirmed_tasks": _public_pending(team), "stopped_tasks": team.get("stopped_tasks") or [],
            "terminal_tasks": team.get("terminal_tasks") or []}


def _settle_member_stop(slug: str, conn: Any, entry: dict, actor: str) -> str:
    from . import reclaude
    task_id, executor = entry["task_id"], entry["runner"]
    task = kb().get_task(conn, task_id)
    if not task:
        return "unconfirmed"
    if task.status in ("done", "archived"):
        return "terminal"
    if task.current_run_id and task.current_run_id != entry.get("attempt_id"):
        return "unconfirmed"  # a different attempt is not a receipt for this one
    outcome = "stopped"
    if is_runner(executor) and (task.status in ("running", "review") or entry.get("runner_run_id")):
        receipt = reclaude.stop_task(slug, conn, task_id, expected_run=entry.get("runner_run_id") or "")
        entry["runner_run_id"] = receipt["runner_run_id"]
        outcome = receipt["outcome"]
        if outcome == "unconfirmed":
            return outcome
    elif executor == "hermes" and (task.status == "running" or (task.status == "review" and task.claim_lock)):
        if kb().reclaim_task(conn, task_id, reason=STOP_REASON) is False:
            return "unconfirmed"
    if executor == "hermes" and entry.get("native_pid"):
        # Reclaim can release a remote or unsignalable worker's lease. A local PID probe alone
        # is not evidence about that worker: require Kanban's matching termination report too.
        report = reclaude._run_meta(conn, entry.get("attempt_id"))
        if report.get("termination_attempted") is not True or reclaude._pid_alive(entry["native_pid"]):
            return "unconfirmed"
    current = kb().get_task(conn, task_id)
    if current is None:
        return "unconfirmed"
    if current.status in ("done", "archived"):
        return "terminal"
    # Native reclaim must have released the worker claim before blocking the board item.
    if executor == "hermes" and current.status == "running":
        return "unconfirmed"
    if current.status != "blocked":
        reclaude.close_preserving(conn, current.current_run_id, lambda: kb().block_task(conn, task_id))
    current = kb().get_task(conn, task_id)
    if not current or current.status != "blocked":
        return "unconfirmed"
    if outcome == "stopped":
        append_event(conn, task_id, "halo_task_stopped", {"by": actor, "reason": STOP_REASON})
    return outcome


def retry(team_id: str, task_id: str, *, owner: Optional[str] = None, actor: str = "",
          executor: Optional[str] = None, expected: Optional[dict] = None) -> dict:
    slug, _ = _require_team(team_id, owner)
    with dispatch_gate(slug):
        return _retry(team_id, task_id, owner=owner, actor=actor, executor=executor, expected=expected)


def _retry(team_id, task_id, *, owner, actor, executor, expected):
    slug, team = _require_team(team_id, owner)
    if task_id not in (team.get("tasks") or {}):
        raise TeamError(404, "task not found")
    if team.get("state") == "stopped":
        raise TeamError(409, "协作任务已停止，不能重试")
    picked_exec = str(executor or "").strip().lower() or None
    if picked_exec is not None and picked_exec not in EXECUTOR_ASSIGNEE:
        raise TeamError(400, f"不支持的执行来源：{picked_exec}")
    if paused := quota_holds.held(team, task_id):
        # A task paused for quota: the same as the card's 「立即重试」 / 「换 Runner」 (never another runner by itself).
        moves = picked_exec is not None and picked_exec != paused["runner"]
        done = quota_holds.decide(team_id, "switch" if moves else "retry", [{"task_id": task_id, "hold_id": paused["id"]}],
                                  owner=owner, runner=picked_exec if moves else "", actor=actor)
        return {"retried": True, "message": done["results"][0]["message"], **({"executor": picked_exec} if picked_exec else {})}
    with board_conn(slug) as conn:
        task = kb().get_task(conn, task_id)
        if task is None:
            raise TeamError(404, "task not found")
        if expected is not None:
            check_notice(conn, task, team, expected)
        if task.status not in ("blocked", "triage"):
            raise TeamError(409, "只有失败或受阻的任务可以重试")
        if task.status == "triage":
            conn.execute("UPDATE tasks SET status = 'blocked' WHERE id = ? AND status = 'triage'", (task_id,))
            conn.commit()
        from .fallback import reselect_for_retry

        if ((team.get("tasks") or {}).get(task_id) or {}).get("terminated"):
            update_team(slug, lambda rec: rec["tasks"][task_id].pop("terminated", None))
        try:
            reselect_for_retry(slug, conn, task_id, executor=picked_exec)
        except Exception as exc:
            logger.warning("halowebui-teams: runner reselect on retry failed for %s", task_id, exc_info=True)
            raise TeamError(409, "未确认切换到所选执行来源，已保留任务；请刷新后重试") from exc
        if not kb().unblock_task(conn, task_id):
            fresh = kb().get_task(conn, task_id)  # finishing an interrupted switch may have freed it already
            if fresh is None or fresh.status not in ("todo", "ready", "running"):
                raise TeamError(409, "任务状态已变化，请刷新后再试")
        append_event(conn, TEAM_EVENT_TASK, "halo_team",
                     {"action": "retry", "task_id": task_id, "by": actor,
                      **({"executor": picked_exec} if picked_exec else {})})
    nudge_dispatch(slug)
    return {"retried": True, **({"executor": picked_exec} if picked_exec else {})}
