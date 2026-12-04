"""抖音调研 on the host: HaloWebUI's 抖音来源, ``/douyin`` on Telegram / QQ, and the QR login they share.

Every search runs the plugin's ``bin/douyin-research`` (one at a time, cached; it calls the
official douyin-open-cli, whose login is tied to this machine). ``POST /v1/halo-teams/douyin``
(api.py) is what HaloWebUI's 精答 / 讨论台 / 对话 call for it.

When the CLI answers ``auth_required`` the login is started here once (``douyin-research
login``) and its QR picture goes to the chat that asked — the command's chat, or the owner's
Telegram for a run started on the web page. The bridge loop then checks that login once a tick
(``tick``) until it is done or its code expired; when it is done, the ``/douyin`` commands that
were waiting for it start (``remote.start_waiting``). Nothing waits for the user to type 「已确认」:
scanning is enough.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

from .common import logger

BIN = Path(__file__).resolve().parent / "bin" / "douyin-research"
SEARCH_TIMEOUT = 240
LOGIN_FALLBACK_SECONDS = 10 * 60
KINDS = ("video", "image-text", "users")
SORTS = ("relevance", "likes", "newest")
DAYS = (0, 1, 7, 180)
_USER_QUERY_RE = re.compile(r"博主|达人|账号|创作者|网红|大v|up主|对标", re.I)
_lock = threading.Lock()


def _run(args: list[str], timeout: int) -> dict:
    try:
        done = subprocess.run(["python3", str(BIN), *args], capture_output=True, text=True, timeout=timeout,
                              stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"ok": False, "status": "error", "error": f"抖音调研超过 {timeout} 秒没有结束"}
    try:
        record = json.loads(done.stdout or "{}")
    except ValueError:
        record = None
    if not isinstance(record, dict) or "status" not in record:
        return {"ok": False, "status": "error", "error": (done.stderr or "douyin-research 没有输出").strip()[-300:]}
    return record


def status() -> dict:
    return _run(["status"], 60)


def _kinds_for(question: str) -> list[str]:
    if _USER_QUERY_RE.search(question or ""):
        return ["video", "image-text", "users"]
    return ["video", "image-text"]


def search(keywords: list[str], *, kinds: Optional[list[str]] = None, count: int = 8, pages: int = 1,
           sort: str = "relevance", days: int = 0, include_images: bool = False,
           max_images: int = 6, item_ids: Optional[list[str]] = None) -> dict:
    args = ["--kinds", ",".join(k for k in (kinds or ["video", "image-text"]) if k in KINDS) or "video",
            "--count", str(count), "--pages", str(pages), "--sort", sort, "--days", str(days)]
    if include_images:
        capped = max(1, min(int(max_images or 6), 12))
        args += ["--images", "--max-images", str(capped)]
    cleaned_ids = [str(x).strip() for x in (item_ids or []) if str(x).strip()][:8]
    if cleaned_ids:
        args += ["--item-ids", ",".join(cleaned_ids)]
    return _run([*args, *keywords[:3]], SEARCH_TIMEOUT)


# --- the QR login ---------------------------------------------------------------------------------

def _state_path() -> Path:
    override = os.environ.get("HALO_DOUYIN_LOGIN")
    if override:
        return Path(override)
    home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
    return home / "halo-teams" / "douyin-login.json"


def _load() -> dict:
    try:
        data = json.loads(_state_path().read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(data: dict) -> None:
    path = _state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    if not data:
        path.unlink(missing_ok=True)
        return
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def _expiry(value: Any) -> float:
    """The CLI's ``expires_at`` (nanosecond fractions, which fromisoformat does not take) as a timestamp."""
    try:
        return datetime.fromisoformat(re.sub(r"\.\d+", "", str(value))).timestamp()
    except ValueError:
        return time.time() + LOGIN_FALLBACK_SECONDS


def pending() -> Optional[dict]:
    with _lock:
        data = _load()
    return data if data.get("expires") and data["expires"] > time.time() else None


def default_target(owner: Any) -> Optional[dict]:
    """Where a login started by a web page run is sent: the owner's Telegram."""
    from . import link

    chat = link.telegram_chat_for(owner)
    return {"platform": "telegram", "chat_id": str(chat)} if chat else None


def _same(a: dict, b: dict) -> bool:
    return (a.get("platform"), str(a.get("chat_id")), str(a.get("thread_id") or "")) == \
        (b.get("platform"), str(b.get("chat_id")), str(b.get("thread_id") or ""))


QR_TEXT = ("🔑 抖音登录过期了，请用抖音「扫一扫」扫描这张二维码完成登录（{until} 前有效）。"
           "扫好就行，不用回复：登录成功后我会告诉你{resume}。")


def ask_login(target: Optional[dict], *, waiting: Optional[dict] = None, force: bool = False,
              only_if_pending: bool = False, reason: str = "") -> dict:
    """Make sure a QR login is under way and its picture reached ``target``; queue ``waiting`` (a
    /douyin command) to start when it is done. When ``only_if_pending`` is True, attach to an
    active QR flow if one exists and otherwise return ``{"status": "none"}`` without issuing a new
    code. {"status": "pending"|"success"|"error"|"none", ...}."""
    from . import remote

    where = f"{target.get('platform')}:{target.get('chat_id')}" if isinstance(target, dict) else "none"
    with _lock:
        data = _load()
        has_active = bool(data.get("expires") and data["expires"] > time.time())
        if not has_active and only_if_pending:
            return {"status": "none"}
        if not has_active or force:
            logger.info("halowebui-teams: starting douyin QR login (reason=%s force=%s target=%s)",
                        reason or "unspecified", force, where)
            started = _run(["login"], 150)
            if started.get("status") == "success":
                _save({})
                logger.info("halowebui-teams: douyin login reused existing session (reason=%s)", reason or "unspecified")
                return {"status": "success"}
            if started.get("status") != "pending" or not started.get("qr_image_path"):
                err = started.get("error") or "没能发起抖音登录"
                logger.warning("halowebui-teams: douyin login failed (reason=%s error=%s)",
                               reason or "unspecified", str(err)[:160])
                return {"status": "error", "error": err}
            retry_after = int(started.get("retry_after_seconds") or 0)
            data = {"qr": started["qr_image_path"], "expires": _expiry(started.get("expires_at")),
                    "next_check": time.time() + max(0, retry_after) if retry_after > 0 else 0,
                    "targets": [], "waiting": data.get("waiting") or []}
        if waiting:
            data.setdefault("waiting", []).append(waiting)
        fresh = bool(target) and not any(_same(target, t) for t in data.get("targets") or [])
        if fresh:
            data.setdefault("targets", []).append(target)
        _save(data)
    notified = bool(target) and not fresh
    if fresh:
        until = time.strftime("%H:%M", time.localtime(data["expires"]))
        resume = "，并接着做刚才的抖音调研" if waiting else ""
        remote.send(target, QR_TEXT.format(until=until, resume=resume))
        sent_pic = remote.send_picture(target, Path(data["qr"]), "抖音登录二维码")
        notified = bool(sent_pic)
        if not sent_pic:
            remote.send(target, f"⚠️ 二维码图片没发出去，请稍后重试「/douyin 登录」（本机路径：{data['qr']}）。")
    return {"status": "pending", "expires": data["expires"], "notified": notified, "sent": fresh}


_ticking = threading.Lock()


def tick_soon() -> None:
    """From the bridge loop: check a pending login in a thread of its own (the CLI can take a while
    when a search holds its lock), one check at a time."""
    if _state_path().exists() and not _ticking.locked():
        threading.Thread(target=tick, name="halo-douyin-login", daemon=True).start()


def tick() -> None:
    """Check a pending login once; on success start what waited for it."""
    from . import remote

    if not _ticking.acquire(blocking=False):
        return
    try:
        _check(remote)
    finally:
        _ticking.release()


def _check(remote: Any) -> None:
    with _lock:
        data = _load()
    if not data:
        return
    if data.get("expires", 0) <= time.time():
        for target in data.get("targets") or []:
            remote.send(target, "⌛ 抖音登录二维码过期了，没有登录成功。发「/douyin 登录」重新获取。")
        with _lock:
            _save({})
        return
    if (data.get("next_check") or 0) > time.time():
        return
    checked = _run(["login", "--complete"], 120)
    if checked.get("status") != "success":
        retry_after = int(checked.get("retry_after_seconds") or 0)
        if retry_after > 0:
            with _lock:
                cur = _load()
                if cur and cur.get("qr") == data.get("qr"):
                    cur["next_check"] = time.time() + retry_after
                    _save(cur)
        return
    with _lock:
        _save({})
    for target in data.get("targets") or []:
        remote.send(target, "✅ 抖音已重新登录。")
    for job in data.get("waiting") or []:
        try:
            remote.start_waiting(job)
        except Exception:  # noqa: BLE001
            logger.warning("halowebui-teams: a /douyin waiting for the login did not start", exc_info=True)


# --- HaloWebUI's 抖音来源 ---------------------------------------------------------------------------

def research(keywords: list[str], *, owner: str, question: str = "",
             include_images: bool = False, max_images: int = 6,
             item_ids: Optional[list[str]] = None, sort: str = "relevance", days: int = 0) -> dict:
    """``POST /v1/halo-teams/douyin``: the search (``sort`` relevance / likes / newest, ``days``
    0 / 1 / 7 / 180 — anything else means the default); on auth_required the login is asked for
    (its QR goes to the owner's Telegram)."""
    record = search(
        keywords,
        kinds=_kinds_for(question),
        sort=sort if sort in SORTS else "relevance",
        days=days if days in DAYS else 0,
        include_images=bool(include_images),
        max_images=max_images,
        item_ids=item_ids,
    )
    if record.get("status") == "auth_required":
        logger.info("halowebui-teams: douyin search returned auth_required (code=%s error=%s)",
                    record.get("code") or "", str(record.get("error") or "")[:160])
        target = default_target(owner)
        login = ask_login(target, reason=f"search:{record.get('code') or 'auth_required'}")
        sent = login.get("status") == "pending" and bool(target and login.get("notified"))
        record["login"] = {"status": login.get("status"), "notified": sent,
                           "where": ((target or {}).get("platform") or "") if sent else ""}
    elif record.get("status") == "error":
        logger.info("halowebui-teams: douyin search error (code=%s error=%s)",
                    record.get("code") or "", str(record.get("error") or "")[:160])
    record.pop("full_json", None)  # a host path, of no use to HaloWebUI
    return record
