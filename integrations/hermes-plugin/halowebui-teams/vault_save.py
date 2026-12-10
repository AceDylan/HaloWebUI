"""Manual one-click conclusion save from HaloWebUI (精答 / 讨论台 / 协作台) to Obsidian via vault-archive.py."""

from __future__ import annotations

import datetime as dt
import fcntl
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from collections import OrderedDict
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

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


def _evidence_url(raw) -> str:
    # A complete HTTP(S) URL in Markdown autolink syntax. Never shorten or repair a destination.
    if not isinstance(raw, str) or len(raw) > 2048 or re.search(r'[\s<>"`\\\x00-\x1f\x7f]', raw):
        return ""
    try:
        u = urlsplit(raw)
        return raw if u.scheme in ("http", "https") and u.hostname and u.username is None and u.password is None else ""
    except ValueError:
        return ""


def _evidence_path(value) -> bool:
    return (isinstance(value, str) and len(value) <= 1024 and value.endswith(".md")
            and not re.search(r"[\\:|`<>#^\[\]\x00-\x1f\x7f]", value)
            and not any(segment in ("", ".", "..") for segment in value.split("/")))


def _evidence_title(row) -> str:
    # Plain label, not another Markdown link or a new line of markup.
    return re.sub(r"([\\\[\]_*~`<>|])", r"\\\1", " ".join(str(row.get("title") or "").split())[:120])


def _evidence_lines(evidence: dict) -> list[str]:
    result = []
    omitted = bool(evidence.get("omitted"))
    web = evidence.get("web") or []
    seen = set()
    for r in web:
        n, url = r.get("n"), _evidence_url(r.get("url"))
        if type(n) is not int or not 1 <= n <= 99 or not url or any(x.get("url") != url for x in web if x.get("n") == n):
            omitted = True
            continue
        if n not in seen:
            result.append(f"- [{n}] {_evidence_title(r)} <{url}>")
            seen.add(n)
    notes = evidence.get("notes") or []
    labels = {"ai_draft": "AI 整理 · 待核实", "draft": "草稿 · 待核实", "human_verified": "笔记作者标记：已人工核实"}
    for r in notes:
        path = r.get("path")
        if not _evidence_path(path) or any(x.get("path") != path for x in notes if x.get("title") == r.get("title")):
            omitted = True
            continue
        label = labels.get(r.get("verificationStatus"))
        result.append(f"- 《{_evidence_title(r)}》 · 引用时路径：`{path}`" + (f" · {label}" if label else ""))
    if result:
        result = ["", "### 结论实际引用（当次资料）", "", *result]
    if omitted:
        result.extend(["", "部分引用未能唯一对应到当次资料，未附链接或路径；请回原会话核对。"])
    candidates = []
    for r in evidence.get("background") or []:
        url = _evidence_url(r.get("url"))
        if url:
            candidates.append(f"- {_evidence_title(r)} <{url}>")
    if candidates:
        result.extend(["", "### 其他候选资料（未列为结论依据）", "", *candidates])
    return result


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
    evidence: dict | None = None,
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

    personal_export = source_kind in {"answer", "discuss"}
    lines = [
        "---",
        "kind: reference",
        "status: draft" if personal_export else "status: verified",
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
        *(["- 核实状态：AI 整理，待本人核实。"] if personal_export else []),
        f"- 来源：HaloWebUI {kind_label}一键沉淀（{now_str}）"
        + (f"，会话 `{source_id[:48]}`" if source_id else "")
        + "。",
    ])
    if evidence is not None:
        parts = source_id.split(":")
        if all(re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", p) for p in parts):
            lines.append(f"- 原会话：`/{source_kind}/{parts[0]}`" + (f" · 该轮 `{parts[1]}`" if len(parts) == 2 else ""))
        lines.extend(_evidence_lines(evidence))
    clean_sources = []
    for item in ([] if evidence is not None else (sources or []))[:MAX_SOURCES]:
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
    if source_kind == "team" and len(raw_content.strip()) > MAX_CONTENT_CHARS:
        raise TeamError(422, "未写入笔记库：协作结论超过 32,000 字符，请在结论页下载完整 Markdown")

    raw_title = str(payload.get("title") or payload.get("question") or "").strip()
    title = sanitize_title(raw_title)
    if not title:
        first_line = raw_content.strip().splitlines()[0]
        title = sanitize_title(first_line) or f"{SOURCE_LABELS[source_kind]}结论"

    question = str(payload.get("question") or "").strip()
    source_id = str(payload.get("source_id") or "").strip()
    illustration_url = str(payload.get("illustration_url") or "").strip()
    sources = payload.get("sources") if isinstance(payload.get("sources"), list) else []

    protocol = 3 if payload.get("archive_protocol") == 3 else 2
    evidence = payload.get("evidence")
    if protocol == 3:
        if (source_kind not in {"answer", "discuss"} or not re.fullmatch(r"[a-zA-Z0-9_-]+(?::[a-zA-Z0-9_-]+)?", source_id)
                or not isinstance(evidence, dict)
                or any(not isinstance(evidence.get(k), list) or len(evidence[k]) > cap
                       or any(not isinstance(row, dict) for row in evidence[k])
                       for k, cap in (("notes", 24), ("web", 32), ("background", 12)))):
            raise TeamError(400, "引用归档缺少来源或引用格式错误")
    elif evidence is not None:
        raise TeamError(400, "归档引用需要新版协议")

    raw_key = str(payload.get("idempotency_key") or "").strip()[:160]
    if not raw_key and source_id:
        digest = hashlib.sha256(raw_content.strip().encode("utf-8")).hexdigest()[:12]
        raw_key = f"{source_kind}:{source_id}:{category}:{digest}"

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
        illustration_url=illustration_url, evidence=evidence,
        today=today,
        now_str=now_str,
    )

    rdir = run_dir or default_run_dir()
    rdir.mkdir(parents=True, mode=0o700, exist_ok=True)

    # Automatic team/TG saves use a different version contract. Don't silently change it.
    if not source_id or source_kind not in {"answer", "discuss"}:
        cached = _idem_get(owner, raw_key, time.time())
        if cached:
            return {**cached, "action": "deduped"}
        result = _create(rdir, runner, md, folder, title, today, category, source_kind)
        _idem_put(owner, raw_key, result, time.time())
        return result

    source_key = _digest([owner, source_kind, source_id, category])
    # Fingerprint the exported material, not a wall clock, supplied idempotency key,
    # or a client's claim about the revision. Includes sources, title and ready image.
    stable_md = render_markdown(title=title, content=raw_content, category=category,
        source_kind=source_kind, question=question, source_id=source_id, sources=sources,
        illustration_url=illustration_url, evidence=evidence, today="", now_str="")
    revision = _digest(stable_md)
    record_dir = rdir / "manual-receipts" / source_key
    with _receipt(record_dir) as record:
        path = record_dir / "receipt.json"
        versions = record["versions"]
        def confirm(previous: str):
            token = _digest([source_key, record.get("latest"), previous, revision])
            if payload.get("confirm_revision") == token:
                return None
            if payload.get("archive_protocol") not in (2, 3):
                raise TeamError(409, f"已有旧版笔记 {previous}；请刷新前端后选择另存新版。")
            return {**_result(category, previous, "confirmation_required", protocol), "ok": False, "confirmation": token}

        def recorded(rel, rev):
            probe = runner(["show", rel, "--run-dir", str(record_dir)])
            if probe.returncode == 3:  # the host's show: path missing/moved
                return False
            if probe.returncode != 0:
                raise TeamError(502, "暂时无法核对已归档笔记，没有新建副本")
            return _has_marker(probe.stdout, rel, source_key, rev)

        explicitly_resaving = False
        recovered = None
        pending = record.get("pending")
        if pending:
            # A timeout or process death can follow a successful host write. Recover
            # only an exact owned marker; never assume an unrelated note is ours.
            if recorded(pending["path"], pending["revision"]):
                recovered = pending["revision"]
                versions[recovered] = pending["path"]
                record["latest"] = pending["revision"]
            else:
                prompt = confirm(pending["path"])
                if prompt:
                    return {**prompt, "uncertain": True}
                explicitly_resaving = True
            record.pop("pending")
            _checkpoint(path, record)
        if revision in versions:
            if recovered == revision or recorded(versions[revision], revision):
                return _result(category, versions[revision], "deduped", protocol)
            prompt = confirm(versions[revision])
            if prompt:
                return {**prompt, "uncertain": True}
            explicitly_resaving = True
        prior = versions.get(record.get("latest"))
        if prior and not explicitly_resaving:
            prompt = confirm(prior)
            if prompt:
                return prompt

        def pending_path(rel):
            if rel:
                record["pending"] = {"path": rel, "revision": revision}
            else:
                record.pop("pending", None)
            _checkpoint(path, record)

        md = md.replace("---\n", f"---\nhalo_archive_receipt: {source_key}/{revision}\n", 1)
        result = _create(record_dir, runner, md, folder, title, today, category, source_kind,
                         first_index=len(versions) + 1, before=pending_path,
                         # On first save after upgrade, don't guess whether a pre-existing
                         # same-topic file was exported or hand-written: ask before making a copy.
                         on_collision=None if prior else confirm)
        if not result["ok"]:
            return result
        versions[revision] = result["path"]
        record["latest"] = revision
        record.pop("pending", None)
        _checkpoint(path, record)
        return _result(category, result["path"], "created", protocol)


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _result(category, path, action, protocol=2):
    return {"ok": True, "archive_protocol": protocol, "path": path, "category": category,
            "label": CATEGORIES[category]["label"], "action": action}


def _has_marker(output, path, key, rev):
    # Host show prints a heading above the note. Only frontmatter counts, not a quote in the body.
    header, _, details = output.partition("\n")
    match = re.fullmatch(r"vault-archive: path=(.+) sha256=([0-9a-f]{64}) bytes=\d+", header)
    if match is None or match[1] != path:
        raise TeamError(502, "无法识别宿主机笔记回执，没有新建副本")
    _, sep, body = details.partition(f"--- 以下为全文；update / append 时用 --expect-sha {match[2]} ---\n")
    if not sep:
        raise TeamError(502, "宿主机回执不完整，没有新建副本")
    fields = re.match(r"\A---\n(.*?)^---$", body, re.M | re.S)
    return bool(fields and f"halo_archive_receipt: {key}/{rev}" in fields[1].splitlines())


def _checkpoint(path: Path, record):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as f:
        try:
            json.dump(record, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
            os.replace(f.name, path)
        finally:
            Path(f.name).unlink(missing_ok=True)
    fd = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


@contextmanager
def _receipt(directory: Path):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / "lock").open("a") as lock:
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise TeamError(409, "这份笔记正在保存，请稍后重试") from None
        path = directory / "receipt.json"
        record = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"versions": {}}
        yield record


def _create(rdir, runner, md, folder, title, today, category, source_kind, *,
            first_index=1, before=None, on_collision=None):
    # The external helper is still the only vault writer. Never update or overwrite an old note.
    search = runner(["search", *_search_keywords(title, category), "--run-dir", str(rdir)])
    if search.returncode:
        raise TeamError(502, "归档前未能检查同主题笔记，没有写入")
    manual_note = f"用户在 HaloWebUI {SOURCE_LABELS[source_kind]}一键沉淀结论到{CATEGORIES[category]['label']}"
    distinct: list[str] = []
    last_err = ""
    for suffix_idx in range(first_index, first_index + 5):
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
        if before:
            before(rel_path)
        try:
            proc = runner(cmd, stdin_text=md)
        except TeamError as exc:
            if before and exc.status in (502, 503):  # _run_helper could not execute the script
                before(None)
            raise
        if proc.returncode == 0:
            result = {
                "ok": True,
                "path": rel_path,
                "category": category,
                "label": CATEGORIES[category]["label"],
                "action": "created",
            }
            return result
        err_text = (proc.stderr or proc.stdout or "").strip()
        last_err = err_text[:300]
        # For a definite policy veto or same-title collision there was no write.
        # Unknown helper failures keep the pending receipt for safe reconciliation.
        if before and proc.returncode in (3, 4, 5):
            before(None)
        if proc.returncode == 3:
            other = ""
            match = _SAME_TOPIC_RE.search(err_text)
            if match:
                other = match.group(1).strip().strip("`'\"「」")
                if other and other not in distinct:
                    distinct.append(other)
            if on_collision:
                prompt = on_collision(other if match and other else rel_path)
                if prompt:
                    return prompt
                on_collision = None
            continue
        if proc.returncode == 5:
            raise TeamError(409, "笔记库正在被另一项任务写入，请稍后重试")
        if proc.returncode == 4:
            raise TeamError(400, f"笔记库拒绝写入：{last_err or '内容未通过安全检查'}")
        raise TeamError(502, f"写入笔记库失败：{last_err or f'exit {proc.returncode}'}")

    raise TeamError(409, f"笔记已存在或同主题冲突：{last_err or '请换个标题再试'}")
