"""Re-send a reviewed result once. Never launch the scheduler or accept arbitrary message text."""
import hashlib
import re
from datetime import datetime

from .teams import TeamError


def response_text(text: str, job: dict) -> str:
    separator = "\n**Mode:** no_agent (script)\n\n---\n\n" if job.get("no_agent") else "\n## Response\n\n"
    if text.count(separator) != 1 or f"**Job ID:** {job['id']}\n" not in text:
        raise TeamError(409, "无法分离回答与原始指令，请手动核对结果")
    answer = text.partition(separator)[2].strip()
    if not answer or answer in ("(No response generated)", "[SILENT]"):
        raise TeamError(409, "没有可补发的结果")
    return answer


def send_once(folder, job, receipt, data, send):
    if (not job or not receipt or receipt.get("status") != "completed"
            or receipt.get("delivery_outcome") != "failed" or job.get("state") == "running"
            or job.get("last_delivery_unverified") or job.get("last_delivery_queued")
            or not job.get("last_run_at") or job.get("last_run_at") != data.get("last_run_at")
            or not job.get("deliver") or job["deliver"] != data.get("deliver")
            or not re.fullmatch(r"(?:telegram|qqbot):[^,\s]+", str(job["deliver"]))):
        raise TeamError(409, "需最新一次成功执行、明确投递失败且只有一个固定 TG 或 QQ 收件地址")
    reason = str(job.get("last_delivery_error") or "").lower()
    if (re.search(r"timeout|timed out|unknown|unverified|fallback|queued|超时|未知|partial|中断", reason)
            or not re.search(r"forbidden|bad request|blocked|not found|refused|unreachable|invalid|not configured|未配置|拒绝|不可达|\b40[0134]\b", reason)):
        raise TeamError(409, "无法排除已投递，请核对收件端，未补发")
    files = sorted((p for p in folder.glob("*.md") if p.is_file() and not p.is_symlink()), reverse=True)
    if not files or files[0].name != data.get("name") or files[0].stat().st_size > 4_000_000:
        raise TeamError(409, "结果已变化或过大，请刷新后查看")
    path = files[0]
    try:
        saved = path.stat().st_mtime
        if not (datetime.fromisoformat(receipt["started_at"]).timestamp()-1 <= saved
                <= datetime.fromisoformat(receipt["finished_at"]).timestamp()+1):
            raise ValueError()
    except (TypeError, KeyError, ValueError):
        raise TeamError(409, "结果与执行时间不符，未补发")
    text = path.read_text(encoding="utf-8")
    if hashlib.sha256(text.encode()).hexdigest() != data.get("digest"):
        raise TeamError(409, "预览与结果不一致，请重新查看")
    answer = response_text(text, job)
    # Crash or timeout after claiming is deliberately not replayed.
    marker = path.with_suffix(".redelivery")
    try:
        with marker.open("x") as fp:
            fp.write("pending")
    except FileExistsError:
        if marker.read_text() == "sent":
            return {"sent": True, "existing": True}
        raise TeamError(409, "已有补发尝试，回执未确认，请检查收件端")
    try:
        if send(job, answer) or job.get("last_delivery_unverified") or job.get("last_delivery_queued"):
            raise ValueError()
    except Exception:
        raise TeamError(409, "未确认补发成功，为避免重复请到收件端核对")
    marker.write_text("sent")
    return {"sent": True}


def redeliver(data, adapters, loop):
    from cron.executions import latest_execution
    from cron.jobs import get_job, _job_output_dir
    from cron.scheduler_delivery import _deliver_result_targets, _resolve_delivery_targets

    key = str(data.get("job") or "")
    if not re.fullmatch(r"[0-9a-f]{12}", key):
        raise TeamError(400, "任务编号无效")
    job = get_job(key)
    if not job or len(_resolve_delivery_targets(job)) != 1:
        raise TeamError(409, "无法确认唯一收件地址")
    return send_once(_job_output_dir(key), job, latest_execution(key), data,
                     lambda j, text: _deliver_result_targets(j, text, adapters, loop))
