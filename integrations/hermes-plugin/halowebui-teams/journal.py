"""「写日志」: one entry into the user's daily log (日志/ in the Obsidian vault), via vault-archive.py journal."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .teams import TeamError
from .vault_save import _run_helper, default_run_dir

MAX_CHARS = 32000


def save_entry(payload: dict[str, Any], *, run_dir: Path | None = None, runner=_run_helper) -> dict[str, Any]:
    content = payload.get("content")
    if not isinstance(content, str) or not content.strip():
        raise TeamError(400, "日志正文不能为空")
    if len(content) > MAX_CHARS:
        raise TeamError(422, "日志正文超过 32,000 字，没有写入")
    title = re.sub(r"\s+", " ", str(payload.get("title") or "")).strip()[:200]
    key = str(payload.get("key") or "").strip()
    date = str(payload.get("date") or "").strip()
    rdir = run_dir or default_run_dir()
    rdir.mkdir(parents=True, mode=0o700, exist_ok=True)
    # "--opt=value": a title may start with a dash
    args = ["journal", "--from", "-", "--json", "--redact", "--run-dir", str(rdir), "--agent", "halowebui"]
    if title:
        args.append(f"--title={title}")
    if key:
        args.append(f"--key={key}")
    if date:  # 补记: an earlier day; the helper refuses a malformed or later one
        args.append(f"--date={date}")
    proc = runner(args, stdin_text=content)
    if proc.returncode == 0:
        try:
            result = json.loads(proc.stdout)
        except ValueError:
            raise TeamError(502, "日志可能已写入，但没有收到回执；再点一次不会重复写入") from None
        return {k: result.get(k) for k in ("ok", "action", "path", "date", "title", "heading", "redacted")}
    detail = (proc.stderr or proc.stdout or "").strip()[:300]
    status = {3: 409, 4: 400, 5: 409}.get(proc.returncode, 502)
    raise TeamError(status, f"日志没有写入：{detail or f'exit {proc.returncode}'}")
