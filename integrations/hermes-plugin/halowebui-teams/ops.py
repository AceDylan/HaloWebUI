"""Hermes upkeep for HaloWebUI admins: the emergency stop, recent errors, cron run history.

  POST /v1/halo-teams/gateway/estop        {"engaged": bool, "reason"?: str}  like ``hermes pause|resume``
  GET  /v1/halo-teams/gateway/errors       the newest ERROR/CRITICAL entries of logs/errors.log
  GET  /v1/halo-teams/cron/{job_id}/executions   one cron job's recent runs (cron/executions.db)

The emergency stop is Hermes' own ESTOP sentinel (``agent/estop.py``): while it is there cron and
Kanban dispatch (so team tasks too) and new Telegram/QQ turns wait; work already running goes on,
and HaloWebUI's web chats (api_server runs) are not gated. ``GET /gateway`` carries its state.

Log lines and run errors pass Hermes' own redaction (forced) and are cut short: they can quote
commands, URLs and provider answers. Nothing here writes besides the sentinel.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Optional

from .teams import TeamError

REASON_MAX = 200
ERRORS_LIMIT = 20
# errors.log rotates at 2 MB; the tail holds the latest entries without reading it all.
ERRORS_TAIL_BYTES = 256 * 1024
ENTRY_MAX = 600
RUN_ERROR_MAX = 400
EXECUTIONS_LIMIT = 20
_JOB_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
# "2026-12-19 09:11:14,926 ERROR [session] logger.name: message"
_HEAD = re.compile(
    r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}),\d+ (DEBUG|INFO|WARNING|ERROR|CRITICAL) "
    r"(?:\[[^\]]*\] )?([\w.\-]+): ?(.*)$"
)
_SERIOUS = frozenset({"ERROR", "CRITICAL"})
_EXEC_STATUSES = frozenset({"claimed", "running", "completed", "failed", "unknown"})


def _redact(text: str, limit: int) -> str:
    try:
        from agent.redact import redact_sensitive_text

        text = redact_sensitive_text(text, force=True, redact_url_credentials=True)
    except Exception:  # noqa: BLE001 — never hand out an unredacted line
        return "（这条内容无法脱敏，已隐去）"
    text = text.strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


# --- emergency stop --------------------------------------------------------------------------------

def estop_state() -> dict:
    try:
        from agent.estop import get_state
    except Exception:  # noqa: BLE001 — an older Hermes without ESTOP
        return {"supported": False, "engaged": False, "reason": None, "engaged_at": None}
    state = get_state()
    if state is None:
        return {"supported": True, "engaged": False, "reason": None, "engaged_at": None}
    reason = state.get("reason")
    return {
        "supported": True,
        "engaged": True,
        "reason": str(reason)[:REASON_MAX] if reason else None,
        "engaged_at": state.get("engaged_at") or None,
    }


def set_estop(engaged: Any, reason: Any = None) -> dict:
    if not isinstance(engaged, bool):
        raise TeamError(400, "engaged 要是 true 或 false")
    try:
        from agent.estop import disengage, engage
    except Exception:  # noqa: BLE001
        raise TeamError(501, "这个 Hermes 还没有紧急停止（hermes pause），先更新 Hermes") from None
    if engaged:
        text = " ".join(str(reason or "").split())[:REASON_MAX]
        engage(reason=text or "在 HaloWebUI 暂停")
    else:
        disengage()
    return estop_state()


# --- recent errors ---------------------------------------------------------------------------------

def _errors_log() -> Path:
    from hermes_constants import get_hermes_home

    return get_hermes_home() / "logs" / "errors.log"


def _tail(path: Path, size: int) -> list[str]:
    try:
        with open(path, "rb") as fh:
            fh.seek(0, 2)
            end = fh.tell()
            fh.seek(max(0, end - size))
            data = fh.read()
    except FileNotFoundError:
        return []
    lines = data.decode("utf-8", errors="replace").splitlines()
    # The first line is cut mid-way unless the file starts there.
    return lines[1:] if end > size else lines


def parse_errors(lines: list[str], limit: int = ERRORS_LIMIT) -> list[dict]:
    """ERROR/CRITICAL entries, newest first. A traceback keeps its last line (the exception);
    the same logger + message back to back folds into one entry with a count."""
    entries: list[dict] = []
    current: Optional[dict] = None
    for line in lines:
        head = _HEAD.match(line)
        if head:
            when, level, name, message = head.groups()
            current = None
            if level in _SERIOUS:
                current = {"at": when, "level": level, "logger": name, "message": message, "detail": ""}
                entries.append(current)
        elif current is not None and line.strip():
            current["detail"] = line.strip()
    folded: list[dict] = []
    for entry in entries:
        last = folded[-1] if folded else None
        if last and last["logger"] == entry["logger"] and last["message"] == entry["message"]:
            last["count"] += 1
            last["at"] = entry["at"]
            last["detail"] = entry["detail"] or last["detail"]
            continue
        folded.append({**entry, "count": 1})
    out = []
    for entry in reversed(folded[-limit:]):
        detail = entry["detail"]
        out.append({
            "at": entry["at"],
            "level": entry["level"],
            "logger": entry["logger"][:80],
            "message": _redact(entry["message"], ENTRY_MAX),
            "detail": _redact(detail, ENTRY_MAX) if detail and detail != entry["message"] else None,
            "count": entry["count"],
        })
    return out


def recent_errors() -> dict:
    path = _errors_log()
    return {"entries": parse_errors(_tail(path, ERRORS_TAIL_BYTES)), "log": "logs/errors.log"}


# --- cron run history ------------------------------------------------------------------------------

def _clean_execution(row: dict) -> dict:
    status = str(row.get("status") or "")
    error = row.get("error")
    delivery = str(row.get("delivery_outcome") or "")
    return {
        "status": status if status in _EXEC_STATUSES else "unknown",
        "source": str(row.get("source") or "")[:24] or None,
        "claimed_at": row.get("claimed_at") or None,
        "started_at": row.get("started_at") or None,
        "finished_at": row.get("finished_at") or None,
        "scheduled_at": row.get("scheduled_instant") or None,
        "delivery": delivery[:32] or None,
        "error": _redact(str(error), RUN_ERROR_MAX) if error else None,
    }


def job_executions(job_id: str, limit: int = EXECUTIONS_LIMIT) -> dict:
    if not _JOB_ID.fullmatch(job_id or ""):
        raise TeamError(400, "invalid job id")
    try:
        from cron.executions import list_executions
    except Exception:  # noqa: BLE001
        raise TeamError(501, "这个 Hermes 还没有定时任务执行记录，先更新 Hermes") from None
    rows = list_executions(job_id=job_id, limit=max(1, min(int(limit), 50)))
    return {"executions": [_clean_execution(dict(row)) for row in rows]}
