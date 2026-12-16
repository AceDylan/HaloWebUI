"""One text answer for HaloWebUI's studio flows — the video script (写剧本 / 复核) and the image
prompt (生图提示词增强), see HaloWebUI's backend/open_webui/utils/studio_prep.py: a model Hermes has
configured, or a runner, answers a conversation. HaloWebUI starts it and polls — a runner run takes
minutes.

  via "hermes"  ``plan.call_model`` with that model first (Hermes' default chain after it when it
                fails; the answer says which model wrote it)
  via "runner"  the runner's script in the foreground, in a scratch directory of its own: no notice,
                no vault archive, no automatic continuation, bounded by its own ``--timeout``. The
                task asks for the answer in ``answer.json`` there; without it, the run's result.md.

Jobs live in memory for an hour; a gateway restart loses them (HaloWebUI then goes on without).
Cancelling a runner job stops the run's whole process group.
"""

from __future__ import annotations

import os
import shutil
import signal
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional

from .common import logger, redact

SCRATCH_ROOT = Path(os.environ.get("HALO_TEAMS_STUDIO_DIR", "/root/.hermes/halo-teams/studio"))
ANSWER_FILE = "answer.json"
VIAS = ("hermes", "runner")
MESSAGES_MAX_CHARS = 40000
TEXT_MAX_CHARS = 30000
TIMEOUT_DEFAULT = {"hermes": 240, "runner": 20 * 60}
TIMEOUT_MAX = {"hermes": 600, "runner": 40 * 60}
RUNNER_MAX_TURNS = 40
# what the runner is told it is doing, per studio (``studio`` in the request; video when absent)
STUDIO_INTROS = {
    "video": ("这是 HaloWebUI 视频工作台的剧本流程里的一步：只读写文字，不制作视频、不改任何项目、不调用其他代理。\n"
              "需要时可以读 Hermes 技能 /root/.hermes/skills/creative/video-studio/SKILL.md 了解制作能力。"),
    "image": "这是 HaloWebUI 生图工作台的提示词增强：只读写文字，不生成图片、不改任何项目、不调用其他代理。",
}
MAX_RUNNING_PER_OWNER = 2
# HaloWebUI gives a runner job timeout + 180 s from the submission, queueing included (studio_prep /
# video_script_flow): queue at most 120 s so the run keeps its whole timeout with 60 s to spare.
QUEUE_WAIT_SECONDS = 120
JOB_TTL_SECONDS = 3600

JOBS: dict[str, dict] = {}
_procs: dict[str, subprocess.Popen] = {}
_lock = threading.Lock()


def _sweep(now: Optional[float] = None) -> None:
    now = now or time.time()
    with _lock:
        for job_id, job in list(JOBS.items()):
            if job["status"] != "running" and now - (job.get("ended") or job["created"]) > JOB_TTL_SECONDS:
                JOBS.pop(job_id, None)


def public(job: dict) -> dict:
    return {k: job.get(k) for k in ("id", "status", "via", "name", "text", "error", "used", "created", "ended")}


def task_text(messages: list[dict], studio: str = "video") -> str:
    """The conversation as one runner task: the instructions, the request, where the answer goes."""
    parts = []
    for message in messages:
        role = message.get("role")
        head = "## 要求" if role == "system" else "## 输入"
        parts.append(f"{head}\n{str(message.get('content') or '').strip()}")
    return (
        STUDIO_INTROS.get(studio, STUDIO_INTROS["video"]) + "\n\n"
        + "\n\n".join(parts)
        + f"\n\n## 交付\n把最终答案（只有要求里的那个 JSON 对象）写进当前目录的 `{ANSWER_FILE}`，"
        "再在回答里原样给出；不要写别的文件。"
    )


def _messages(raw: Any) -> list[dict]:
    if not isinstance(raw, list) or not raw:
        raise ValueError("messages is required")
    out = [{"role": "system" if m.get("role") == "system" else "user", "content": str(m.get("content") or "")}
           for m in raw if isinstance(m, dict)]
    if not out or sum(len(m["content"]) for m in out) > MESSAGES_MAX_CHARS:
        raise ValueError(f"messages 为空或超过 {MESSAGES_MAX_CHARS} 字")
    return out


def start(owner: str, data: dict) -> dict:
    """Validate and start one job: ``{via, name, messages, timeout?, studio?}``. ValueError when refused."""
    from . import plan as plan_mod
    from . import runners

    via = str(data.get("via") or "")
    name = str(data.get("name") or "").strip()[:80]
    if via not in VIAS:
        raise ValueError("via 只能是 hermes 或 runner")
    messages = _messages(data.get("messages"))
    studio = data.get("studio") if data.get("studio") in STUDIO_INTROS else "video"
    try:
        timeout = int(data.get("timeout") or TIMEOUT_DEFAULT[via])
    except (TypeError, ValueError):
        timeout = TIMEOUT_DEFAULT[via]
    timeout = max(30, min(timeout, TIMEOUT_MAX[via]))
    if via == "runner":
        spec = runners.BY_NAME.get(name)
        if spec is None or spec.native:
            raise ValueError(f"runner「{name}」不受支持")
        picked = runners.select(name, auto=False)
        if not picked["executor"]:
            raise ValueError(f"{spec.label} 现在不可用：{runners.fallback_reason(picked) or '检查没通过'}")
    elif name and name not in [m["model"] for m in plan_mod.configured_models()]:
        raise ValueError(f"Hermes 没有配置模型「{name}」")
    _sweep()
    with _lock:
        if sum(1 for j in JOBS.values() if j["owner"] == owner and j["status"] == "running") >= MAX_RUNNING_PER_OWNER:
            raise ValueError(f"已有 {MAX_RUNNING_PER_OWNER} 个剧本 / 提示词步骤在进行，等它们完成再试")
        job = {"id": uuid.uuid4().hex, "owner": owner, "via": via, "name": name, "studio": studio, "status": "running",
               "text": "", "error": "", "used": None, "created": time.time(), "ended": None}
        JOBS[job["id"]] = job
    worker = _run_runner if via == "runner" else _run_hermes
    threading.Thread(target=_guarded, args=(worker, job, messages, timeout), daemon=True,
                     name=f"halo-studio-{job['id'][:8]}").start()
    return public(job)


def get(owner: str, job_id: str) -> Optional[dict]:
    job = JOBS.get(job_id)
    return job if job and job["owner"] == owner else None


def cancel(job: dict) -> None:
    # under _lock, like the runner's launch: a job cancelled before its runner started never
    # starts it, one cancelled after has its process here to stop
    with _lock:
        if job["status"] != "running":
            return
        job["status"] = "cancelled"
        proc = _procs.get(job["id"])
    if proc is not None and proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except OSError:
            pass


def _guarded(worker, job: dict, messages: list[dict], timeout: int) -> None:
    try:
        text, used = worker(job, messages, timeout)
        if job["status"] == "running":
            job.update(status="done", text=text[:TEXT_MAX_CHARS], used=used)
    except Exception as exc:  # noqa: BLE001 — the job says why
        if job["status"] == "running":
            job.update(status="error", error=redact(exc, 300))
        logger.info("halowebui-teams: studio ask %s (%s %s) failed: %s", job["id"], job["via"], job["name"], type(exc).__name__)
    finally:
        job["ended"] = time.time()
        _procs.pop(job["id"], None)


def _run_hermes(job: dict, messages: list[dict], timeout: int) -> tuple[str, dict]:
    from . import plan as plan_mod

    text, reason, used = plan_mod.call_model(messages, timeout=timeout, max_tokens=8000, temperature=0.5,
                                             preferred=job["name"] or None)
    if not text:
        raise RuntimeError(reason or "Hermes 模型没有回答")
    return text, {"via": "hermes", "model": used.get("model") or job["name"],
                  "fallback_from": used.get("fallback_from") or []}


def _run_runner(job: dict, messages: list[dict], timeout: int) -> tuple[str, dict]:
    from . import reclaude, runners

    spec = runners.BY_NAME[job["name"]]
    scratch = SCRATCH_ROOT / job["id"]
    scratch.mkdir(parents=True, exist_ok=True)
    try:
        task_file = scratch / "task.md"
        task_file.write_text(task_text(messages, job.get("studio") or "video"), encoding="utf-8")
        run_id = reclaude.new_run_id()
        argv = [spec.script_path, "run", "--cwd", str(scratch), "--task-file", str(task_file), "--run-id", run_id,
                *(["--max-turns", str(RUNNER_MAX_TURNS)] if spec.max_turns else []),
                "--timeout", str(timeout), "--no-vault-archive"]
        env = {**os.environ, "RUNNER_SUPPRESS_NOTIFY": "1", "RECLAUDE_AUTO_CONTINUE": "0"}
        from . import capacity, projects

        # A heavy runner like any other: it queues for a host slot (ahead of new board work, like a
        # release) and holds it while it runs; cancel() while queued leaves the queue.
        try:
            with capacity.release_slot(job["name"], run_id, wait=QUEUE_WAIT_SECONDS, timeout_note="全机重任务已满，暂时没排上",
                                       cancelled=lambda: job["status"] != "running"):
                with _lock:  # see cancel(): cancelled before this point, no runner is started
                    if job["status"] != "running":
                        return "", {}
                    proc = subprocess.Popen(argv, cwd=str(scratch), env=env, stdin=subprocess.DEVNULL,
                                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
                    _procs[job["id"]] = proc
                try:
                    proc.wait(timeout=timeout + 120)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGTERM)
                    raise RuntimeError(f"{spec.label} 超过 {timeout // 60} 分钟没写完") from None
        except capacity.Cancelled:
            return "", {}
        except projects.ProjectError as exc:  # queued past the wait limit: the host stayed full
            raise RuntimeError(f"{spec.label} 没能开始：{exc.message}") from None
        if job["status"] != "running":
            return "", {}
        answer = scratch / ANSWER_FILE
        text = answer.read_text(encoding="utf-8") if answer.is_file() else ""
        if not text.strip():
            try:
                text = (spec.runs_root / run_id / "result.md").read_text(encoding="utf-8")
            except OSError:
                text = ""
        if not text.strip() or proc.returncode not in (0, None) and "{" not in text:
            failure = runners.run_failure_text(spec, spec.runs_root / run_id) if (spec.runs_root / run_id).exists() else ""
            raise RuntimeError(f"{spec.label} 没有给出结果：{runners.failure_line(failure) or f'退出码 {proc.returncode}'}")
        return text, {"via": "runner", "runner": spec.name, "label": spec.label, "run_id": run_id}
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
