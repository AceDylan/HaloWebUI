"""Manual one-click conclusion save from HaloWebUI (精答 / 讨论台 / 协作台) to Obsidian via vault-archive.py."""

from __future__ import annotations

import datetime as dt
import hashlib
import os
import re
import subprocess
import sys
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any

from .teams import TeamError
from .vault_archive import script_path

BJT = dt.timezone(dt.timedelta(hours=8))
CATEGORIES: dict[str, dict[str, Any]] = {
    "knowledge": {"folder": "知识库", "label": "知识库", "tags": ["知识库", "halowebui"], "hub": None},
    "travel": {
        "folder": "知识库/旅行",
        "label": "旅行",
        "tags": ["旅行", "旅游攻略", "知识库"],
        "hub": "知识库/旅行/心愿单与足迹（2026-12-07）",
    },
    "video": {
        "folder": "知识库/视频选题",
        "label": "视频选题",
        "tags": ["视频选题", "video-studio", "知识库"],
        "hub": "知识库/视频选题/选题池（2026-12-07）",
    },
    "inbox": {"folder": "收件箱", "label": "收件箱", "tags": ["收件箱", "halowebui"], "hub": None},
}
SOURCE_LABELS = {"answer": "精答", "discuss": "讨论台", "chat": "对话", "team": "协作台"}
BAD_CHARS_RE = re.compile(r'[\\/:*?"<>|#^[\]\x00-\x1f\x7f]+')
DATE_SUFFIX_RE = re.compile(r"[（(]20\d\d-\d{2}-\d{2}[）)]\s*$")
MAX_TITLE_CHARS = 56
MAX_CONTENT_CHARS = 32000
MAX_QUESTION_CHARS = 800
MAX_SOURCES = 12
IDEM_MAX = 512
IDEM_TTL_S = 24 * 3600
_SAME_TOPIC_RE = re.compile(r"已有同主题笔记[：:]\s*([^\n]+?\.md)")

_idem_lock = threading.Lock()
_idem_cache: OrderedDict[tuple[str, str], tuple[float, dict[str, Any]]] = OrderedDict()


def default_run_dir() -> Path:
    return Path(
        os.environ.get("HALO_TEAMS_VAULT_SAVE_RUN_DIR")
        or "/root/.hermes/state/vault-archive/halowebui-saves"
    )


def sanitize_title(raw: str) -> str:
    text = re.sub(r"\s+", " ", (raw or "").strip())
    text = text.lstrip("#").strip()
    text = DATE_SUFFIX_RE.sub("", text).strip()
    text = BAD_CHARS_RE.sub(" ", text)
    text = re.sub(r"\s+", " ", text).strip(" ._—-")
    if len(text) > MAX_TITLE_CHARS:
        text = text[:MAX_TITLE_CHARS].rstrip(" ._—-")
    return text


def _search_keywords(title: str, category: str) -> list[str]:
    words = [w for w in re.split(r"[\s,，。；;：:、（）()\-_/+]+", title) if len(w) >= 2]
    picked = words[:3] if words else [CATEGORIES[category]["label"], "笔记"]
    return picked


def _clean_url(url: str) -> str:
    text = (url or "").strip()
    if not text or any(c in text for c in ("\n", "\r", "\t")):
        return ""
    if text.startswith("data:"):
        return ""
    # Strip userinfo credentials if any
    text = re.sub(r"^([a-zA-Z][a-zA-Z0-9+.-]*://)[^/\s@]+@", r"\1", text)
    return text[:400]


def render_markdown(
    *,
    title: str,
    content: str,
    category: str,
    source_kind: str,
    question: str = "",
    source_id: str = "",
    sources: list[dict[str, Any]] | None = None,
    illustration_url: str = "",
    today: str,
    now_str: str,
) -> str:
    meta = CATEGORIES[category]
    kind_label = SOURCE_LABELS.get(source_kind, "HaloWebUI")
    tags = list(meta["tags"])
    if kind_label not in tags:
        tags.append(kind_label)
    body = content.strip()
    if len(body) > MAX_CONTENT_CHARS:
        body = body[:MAX_CONTENT_CHARS].rstrip() + "\n\n（正文过长，已截断至 32,000 字）"

    lines = [
        "---",
        "kind: reference",
        "status: verified",
        f"created: {today}",
        f"updated: {today}",
        f"source: halowebui {source_kind}" + (f" {source_id[:32]}" if source_id else ""),
        f"tags: [{', '.join(tags)}]",
        "---",
        "",
        f"# {title}（{today}）",
        "",
    ]
    q = re.sub(r"\s+", " ", (question or "").strip())
    if q and q != title:
        if len(q) > MAX_QUESTION_CHARS:
            q = q[:MAX_QUESTION_CHARS].rstrip() + "…"
        lines.extend([f"> 原问题：{q}", ""])

    lines.extend(["## 结论", "", body, ""])

    ill = _clean_url(illustration_url)
    if ill:
        lines.extend(["## 配图", "", f"- HaloWebUI 已生成结论配图：`{ill}`", ""])

    lines.extend([
        "## 验证",
        "",
        f"- 来源：HaloWebUI {kind_label}一键沉淀（{now_str}）"
        + (f"，会话 `{source_id[:48]}`" if source_id else "")
        + "。",
    ])
    clean_sources = []
    for item in (sources or [])[:MAX_SOURCES]:
        if not isinstance(item, dict):
            continue
        stitle = re.sub(r"\s+", " ", str(item.get("title") or "").strip())[:120]
        surl = _clean_url(str(item.get("url") or ""))
        if surl and stitle:
            clean_sources.append(f"- [{stitle}]({surl})")
        elif surl:
            clean_sources.append(f"- {surl}")
    if clean_sources:
        lines.append("- 附带参考链接：")
        lines.extend(clean_sources)
    if meta.get("hub"):
        lines.extend(["", f"相关：[[{meta['hub']}]]"])
    lines.append("")
    return "\n".join(lines)


def _run_helper(args: list[str], *, stdin_text: str | None = None, timeout: int = 25) -> subprocess.CompletedProcess[str]:
    helper = script_path()
    if not helper.is_file():
        raise TeamError(503, "宿主机缺少 vault-archive.py，无法写入笔记库")
    try:
        return subprocess.run(
            [sys.executable, str(helper), *args],
            input=stdin_text,
            text=True,
            capture_output=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        raise TeamError(504, "写入笔记库超时，请稍后重试") from None
    except OSError as exc:
        raise TeamError(502, f"无法调用 vault-archive.py：{type(exc).__name__}") from None


def _idem_get(owner: str, key: str, now_val: float) -> dict[str, Any] | None:
    if not key:
        return None
    with _idem_lock:
        # Prune expired entries opportunistically
        expired = [k for k, (ts, _) in _idem_cache.items() if now_val - ts > IDEM_TTL_S]
        for k in expired:
            _idem_cache.pop(k, None)
        hit = _idem_cache.get((owner, key))
        if not hit:
            return None
        _idem_cache.move_to_end((owner, key))
        return dict(hit[1])


def _idem_put(owner: str, key: str, value: dict[str, Any], now_val: float) -> None:
    if not key:
        return
    with _idem_lock:
        _idem_cache[(owner, key)] = (now_val, dict(value))
        _idem_cache.move_to_end((owner, key))
        while len(_idem_cache) > IDEM_MAX:
            _idem_cache.popitem(last=False)


def save_conclusion(
    payload: dict[str, Any],
    *,
    owner: str,
    run_dir: Path | None = None,
    runner=_run_helper,
    now_dt: dt.datetime | None = None,
) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise TeamError(400, "请求体必须是 JSON 对象")

    category = str(payload.get("category") or "knowledge").strip().lower()
    if category not in CATEGORIES:
        raise TeamError(400, f"不支持的分类：{category}")

    source_kind = str(payload.get("source_kind") or "answer").strip().lower()
    if source_kind not in SOURCE_LABELS:
        raise TeamError(400, f"不支持的来源类型：{source_kind}")

    raw_content = payload.get("content")
    if not isinstance(raw_content, str) or not raw_content.strip():
        raise TeamError(400, "结论正文不能为空")

    raw_title = str(payload.get("title") or payload.get("question") or "").strip()
    title = sanitize_title(raw_title)
    if not title:
        first_line = raw_content.strip().splitlines()[0]
        title = sanitize_title(first_line) or f"{SOURCE_LABELS[source_kind]}结论"

    question = str(payload.get("question") or "").strip()
    source_id = str(payload.get("source_id") or "").strip()
    illustration_url = str(payload.get("illustration_url") or "").strip()
    sources = payload.get("sources") if isinstance(payload.get("sources"), list) else []

    raw_key = str(payload.get("idempotency_key") or "").strip()[:160]
    if not raw_key and source_id:
        digest = hashlib.sha256(raw_content.strip().encode("utf-8")).hexdigest()[:12]
        raw_key = f"{source_kind}:{source_id}:{category}:{digest}"

    now_val = time.time()
    cached = _idem_get(owner, raw_key, now_val)
    if cached:
        return {**cached, "action": "deduped"}

    cur_dt = (now_dt or dt.datetime.now(BJT)).astimezone(BJT)
    today = cur_dt.strftime("%Y-%m-%d")
    now_str = cur_dt.strftime("%Y-%m-%d %H:%M +08")
    folder = CATEGORIES[category]["folder"]
    md = render_markdown(
        title=title,
        content=raw_content,
        category=category,
        source_kind=source_kind,
        question=question,
        source_id=source_id,
        sources=sources,
        illustration_url=illustration_url,
        today=today,
        now_str=now_str,
    )

    rdir = run_dir or default_run_dir()
    rdir.mkdir(parents=True, mode=0o700, exist_ok=True)

    # vault-archive.py requires a prior search recorded in run_dir before create
    kw = _search_keywords(title, category)
    runner(["search", *kw, "--run-dir", str(rdir)])

    manual_note = f"用户在 HaloWebUI {SOURCE_LABELS[source_kind]}一键沉淀结论到{CATEGORIES[category]['label']}"
    distinct: list[str] = []
    last_err = ""
    for suffix_idx in range(1, 6):
        suffix = "" if suffix_idx == 1 else f"-{suffix_idx}"
        rel_path = f"{folder}/{title}（{today}{suffix}）.md"
        cmd = [
            "create",
            rel_path,
            "--run-dir",
            str(rdir),
            "--manual",
            manual_note,
            "--redact",
            "--from",
            "-",
        ]
        for other in distinct:
            cmd.extend(["--distinct-from", other])
        proc = runner(cmd, stdin_text=md)
        if proc.returncode == 0:
            result = {
                "ok": True,
                "path": rel_path,
                "category": category,
                "label": CATEGORIES[category]["label"],
                "action": "created",
            }
            _idem_put(owner, raw_key, result, now_val)
            return result
        err_text = (proc.stderr or proc.stdout or "").strip()
        last_err = err_text[:300]
        if proc.returncode == 3:
            match = _SAME_TOPIC_RE.search(err_text)
            if match:
                other = match.group(1).strip().strip("`'\"「」")
                if other and other not in distinct:
                    distinct.append(other)
            continue
        if proc.returncode == 5:
            raise TeamError(409, "笔记库正在被另一项任务写入，请稍后重试")
        if proc.returncode == 4:
            raise TeamError(400, f"笔记库拒绝写入：{last_err or '内容未通过安全检查'}")
        raise TeamError(502, f"写入笔记库失败：{last_err or f'exit {proc.returncode}'}")

    raise TeamError(409, f"笔记已存在或同主题冲突：{last_err or '请换个标题再试'}")
