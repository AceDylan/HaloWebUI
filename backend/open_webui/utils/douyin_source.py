"""抖音来源: works, accounts and images found inside Douyin (抖音), as research notes for 精答,
讨论台 and chat.

Douyin is searched on the host, not here: Hermes' halowebui-teams plugin (``POST
/v1/halo-teams/douyin`` → its ``douyin-research`` command) runs the official douyin-open-cli,
whose login is tied to that machine. When that login has expired the plugin sends its QR code to
the user's Telegram and this run goes on without Douyin (``status`` auth_required).

When the user asks for images (``/douyin 图 ...``, or natural wording like 「返回图片」「看图」
「发几张图」「封面」「原图」「组图」), candidate signed CDN URLs returned by ``douyin-research
--images`` are validated (HTTPS + Douyin CDN suffix allowlist + public-IP check + redirect check),
downloaded with mirror fallback, verified with Pillow (WebP transcoded to JPEG so browsers,
Telegram and QQ all render them reliably), deduped by SHA-256 and saved as ordinary HaloWebUI
files (``/api/v1/files/{id}/content``, ``process=False``, never added to the AI image studio).

``mode``: ``force`` (the user asked for it: the 抖音 chip, ``/douyin``), ``auto`` (only when the
question is about Douyin), ``off``. ``HALO_DOUYIN_SOURCE=0`` turns it off everywhere.
"""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import ipaddress
import json
import logging
import os
import re
import socket
import time
from typing import Any, Optional
import urllib.error
import urllib.request
from urllib.parse import urljoin, urlparse

from open_webui.env import SRC_LOG_LEVELS

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

ENV = "HALO_DOUYIN_SOURCE"
MODES = ("auto", "force", "off")
TIMEOUT_SECONDS = 120
MAX_KEYWORDS = 3
KEYWORD_PLAN_TIMEOUT_SECONDS = 15
SORTS = ("relevance", "likes", "newest")
DAYS = (0, 1, 7, 180)
MAX_DOCS = 16
KEYWORD_MAX_CHARS = 30
MAX_STORED_IMAGES = 6
MAX_IMAGE_CANDIDATES = 12
MAX_ITEM_REFS = 8
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_IMAGE_DIM = 8192
IMAGE_TIMEOUT_SECONDS = 6
IMAGE_BATCH_BUDGET_SECONDS = 25.0
IMAGE_DOWNLOAD_WORKERS = 3
IMAGE_HOST_SUFFIXES = (
    ".douyinpic.com",
    ".byteimg.com",
    ".ibytedtos.com",
    ".snssdk.com",
    ".zjcdn.com",
    ".pstatp.com",
)
_USER_AGENT = "Mozilla/5.0"

# a question about Douyin content: the 抖音来源 joins the web search by itself
ABOUT_DOUYIN_RE = re.compile(r"抖音|douyin|短视频|博主|达人|网红|爆款|带货|直播间|dy\s*上", re.I)
# explicit refusal of images wins in auto-detection mode
_NO_IMAGES_RE = re.compile(
    r"不要(?:返回|发|带|附)?图片?|别(?:返回|发|带|附)图片?|不用(?:返回|发|带|附)?图片?|"
    r"无需图片?|不需要图片?|不附图|不带图|纯文字|只要文字|只看文字|no\s+images?",
    re.I,
)
# user wants Douyin images (covers / image-text slides / avatars) returned
_WANT_IMAGES_RE = re.compile(
    r"图片|(?<![不要别无])(?:返回|发|带|附|给|看|来|找|搜|抓|查|导出|保存|展示|显示)"
    r"(?:我|出|一下|几张|一些|几幅|一点|点|着|上|带)?(?:相关|高清|抖音|作品|原|封面|组|配)?图|"
    r"带图|看图|发图|附图|配图|原图|组图|图集|封面图?|晒图|实拍图|效果图|对比图|穿搭图|参考图|美图|"
    r"壁纸|表情包|头像|照片|\b(?:with|return|show|fetch|send)\s+images?\b",
    re.I,
)
_ITEM_ID_PATTERNS = (
    re.compile(r"douyin\.com/(?:video|note|slides)/(\d{15,22})", re.I),
    re.compile(r"iesdouyin\.com/share/(?:video|note|slides)/(\d{15,22})", re.I),
    re.compile(r"[?&](?:modal_id|item_id)=(\d{15,22})", re.I),
)
_SHORT_URL_RE = re.compile(r"https?://v\.douyin\.com/[A-Za-z0-9_-]+/?", re.I)
_BARE_ITEM_ID_RE = re.compile(r"(?<!\d)(\d{18,20})(?!\d)")
_URL_RE = re.compile(r"https?://\S+", re.I)
_LOCAL_FILE_IMG_RE = re.compile(r"!\[[^\]]*\]\(/api/v1/files/[A-Za-z0-9-]{8,64}/content\)")

# The fallback when no model plans the Douyin search (see plan_keywords): words that only say "on
# Douyin", "also return images" or name a web site — noise inside Douyin's own search. Names and
# topic nouns stay whole: 我的世界 / 视频剪辑 / 内容创作 / 壁纸 / 头像 / 穿搭 / 照片 / 年轻人 / 新年.
_NOISE_RE = re.compile(
    r"site:\S+|https?://\S+|"
    r"(?:请|帮我)?(?:顺便|一起|同时|并且|并)?(?:返回|发|附带?|带上?|给我|给出|展示|显示|看看?)"
    r"(?:一下|几张|一些|几幅|点)?(?:相关|高清|原|封面|组|配)?图片?|"
    r"带图|看图|发图|附图|配图|原图|组图|图集|封面图?|图片|"
    r"抖音上?的?|douyin|短视频平台|平台上的?|新华网|人民网|央视网|百度百科|维基百科|知乎|"
    r"有哪些|是什么|怎么样|搜索一?下?|帮我|整理|分析|调研|"
    r"(?:最近一个?月|最近|近期|热门|最火|20\d\d\s*年?)的?|关于|相关的?|一下|"
    r"(?:的)?(?:视频|图文|作品|内容|主题)(?=$|\s|[，。！？、,.!?：:；;])",
    re.I,
)


def enabled() -> bool:
    return os.environ.get(ENV, "1").strip().lower() not in {"0", "false", "off", "no"}


def clean_mode(value: Any) -> str:
    if value is True:
        return "force"
    return value if value in MODES else "auto"


def wanted(mode: Any, question: str) -> bool:
    """Search Douyin for this question?"""
    mode = clean_mode(mode)
    if not enabled() or mode == "off":
        return False
    return mode == "force" or bool(ABOUT_DOUYIN_RE.search(question or ""))


def wants_images(question: str, mode: Optional[bool] = None) -> bool:
    """Whether Douyin image-text slides / covers should be fetched and stored for *question*."""
    if mode is True:
        return True
    if mode is False:
        return False
    text = str(question or "").strip()
    if not text or _NO_IMAGES_RE.search(text):
        return False
    return bool(_WANT_IMAGES_RE.search(text))


def extract_item_refs(question: str) -> list[str]:
    """Pull numeric Douyin item IDs and ``v.douyin.com`` short URLs out of *question*."""
    text = str(question or "")
    out: list[str] = []
    seen: set[str] = set()

    def add(ref: str) -> None:
        if ref and ref not in seen and len(out) < MAX_ITEM_REFS:
            seen.add(ref)
            out.append(ref)

    for pat in _ITEM_ID_PATTERNS:
        for match in pat.findall(text):
            add(match)
    for short in _SHORT_URL_RE.findall(text):
        add(short)
    stripped = _URL_RE.sub(" ", text)
    for bare in _BARE_ITEM_ID_RE.findall(stripped):
        add(bare)
    return out


def _item_id_of_url(url: str) -> str:
    text = str(url or "")
    for pat in _ITEM_ID_PATTERNS:
        m = pat.search(text)
        if m:
            return m.group(1)
    return ""


def keyword_of(text: str) -> str:
    cleaned = _BARE_ITEM_ID_RE.sub(" ", str(text or ""))
    words = _NOISE_RE.sub(" ", cleaned)
    words = re.sub(r"[，。！？、,.!?：:；;“”\"'（）()【】\[\]/\\|｜]+", " ", words)
    words = re.sub(r"(?:^|\s)的", " ", words)
    return " ".join(words.split())[:KEYWORD_MAX_CHARS].strip()


def keywords(question: str, queries: Optional[list[str]] = None) -> list[str]:
    """Short Douyin search words: the web search's queries without their "on Douyin" words, else
    the question's."""
    out: list[str] = []
    for text in [*(queries or []), question]:
        word = keyword_of(text)
        if len(word) >= 2 and word.lower() not in {w.lower() for w in out}:
            out.append(word)
        if len(out) >= MAX_KEYWORDS:
            break
    return out


def _parse_plan(res: Any) -> Optional[dict]:
    """``{"keywords", "sort", "days"}`` from the keyword writer's answer; None when unusable."""
    content = ""
    if isinstance(res, dict):
        choices = res.get("choices") or []
        if choices and isinstance(choices[0], dict):
            content = str((choices[0].get("message") or {}).get("content") or "")
    start, end = content.find("{"), content.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        data = json.loads(content[start : end + 1])
    except ValueError:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("keywords"), list):
        return None
    words: list[str] = []
    for raw in data["keywords"]:
        # a leading dash would reach the CLI as an option
        word = " ".join(str(raw or "").split()).lstrip("-").strip()[:KEYWORD_MAX_CHARS]
        if len(word) >= 2 and word.lower() not in {w.lower() for w in words}:
            words.append(word)
        if len(words) >= MAX_KEYWORDS:
            break
    if not words:
        return None
    try:
        days = int(data.get("days") or 0)
    except (TypeError, ValueError):
        days = 0
    sort = data.get("sort")
    return {"keywords": words, "sort": sort if sort in SORTS else "relevance", "days": days if days in DAYS else 0}


async def plan_keywords(
    request: Any, user: Any, model: Optional[str], question: str, queries: Optional[list[str]] = None
) -> dict:
    """Douyin search words for *question*, with sort and days: the task model writes them (Douyin
    matches title / hashtag words, not web queries); without a model, or when it fails, the words
    are cut out of the web queries and the question (keywords())."""
    fallback = {"keywords": keywords(question, queries), "sort": "relevance", "days": 0}
    if not model or request is None or user is None:
        return fallback
    try:
        from open_webui.routers.tasks import generate_douyin_keywords

        res = await asyncio.wait_for(
            generate_douyin_keywords(
                request, {"model": model, "question": question, "queries": list(queries or [])}, user
            ),
            KEYWORD_PLAN_TIMEOUT_SECONDS,
        )
    except Exception as exc:  # noqa: BLE001 — the fallback words still search
        log.info("douyin keyword plan failed: %s", exc)
        return fallback
    return _parse_plan(res) or fallback


def docs_of(record: dict) -> list[dict]:
    """The plugin's evidence items as web-search-shaped docs ({url, title, content})."""
    docs = []
    for item in (record or {}).get("evidence_items") or []:
        if not isinstance(item, dict) or not item.get("url"):
            continue
        title = str(item.get("title") or "").strip()
        docs.append({"url": str(item["url"]), "title": f"抖音｜{title}"[:160], "content": str(item.get("content") or "")})
        if len(docs) >= MAX_DOCS:
            break
    return docs


# --- Secure CDN image download & HaloWebUI file persistence ---------------------------------------

def _url_priority(url: str) -> int:
    path = urlparse(url).path.lower()
    if path.endswith((".jpeg", ".jpg")):
        return 0
    if path.endswith(".png"):
        return 1
    if path.endswith(".gif"):
        return 2
    if path.endswith(".webp"):
        return 3
    return 4


def _allowed_image_host(host: str) -> bool:
    h = (host or "").strip().lower().rstrip(".")
    return bool(h) and any(h.endswith(suffix) for suffix in IMAGE_HOST_SUFFIXES)


def _is_public_host(host: str) -> bool:
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError:
        return False
    if not infos:
        return False
    for _fam, _type, _proto, _canon, sockaddr in infos:
        try:
            ip = ipaddress.ip_address(sockaddr[0])
        except ValueError:
            return False
        if not ip.is_global:
            return False
    return True


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _open_checked_image_url(url: str, *, timeout: float = IMAGE_TIMEOUT_SECONDS, max_redirects: int = 2):
    opener = urllib.request.build_opener(_NoRedirect())
    current = url
    for _ in range(max_redirects + 1):
        parsed = urlparse(current)
        host = parsed.hostname or ""
        if parsed.scheme != "https" or not _allowed_image_host(host) or not _is_public_host(host):
            raise ValueError(f"blocked douyin image host: {host}")
        req = urllib.request.Request(current, headers={"User-Agent": _USER_AGENT})
        try:
            return opener.open(req, timeout=timeout)
        except urllib.error.HTTPError as exc:
            if exc.code in (301, 302, 303, 307, 308):
                loc = exc.headers.get("Location")
                exc.close()
                if not loc:
                    raise
                current = urljoin(current, loc.strip())
                continue
            raise
    raise ValueError("too many redirects")


def _normalize_image_bytes(raw: bytes, header_ct: str = "") -> Optional[tuple[bytes, str, str]]:
    """Validate image bytes and transcode WebP / uncommon formats to JPEG for universal display."""
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        return None
    try:
        from PIL import Image

        Image.MAX_IMAGE_PIXELS = 40_000_000
        with Image.open(io.BytesIO(raw)) as img:
            w, h = img.size
            if w <= 0 or h <= 0 or w > MAX_IMAGE_DIM or h > MAX_IMAGE_DIM:
                return None
            fmt = (img.format or "").upper()
            img.load()
            if fmt == "JPEG":
                return raw, "image/jpeg", ".jpg"
            if fmt == "PNG":
                return raw, "image/png", ".png"
            if fmt == "GIF":
                return raw, "image/gif", ".gif"
            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                bg = Image.new("RGB", img.size, (255, 255, 255))
                rgba = img.convert("RGBA")
                bg.paste(rgba, mask=rgba.split()[3])
                rgb = bg
            else:
                rgb = img.convert("RGB")
            buf = io.BytesIO()
            rgb.save(buf, format="JPEG", quality=88, optimize=True)
            out = buf.getvalue()
            if len(out) > MAX_IMAGE_BYTES:
                return None
            return out, "image/jpeg", ".jpg"
    except ImportError:
        ct = (header_ct or "").split(";", 1)[0].strip().lower()
        if raw[:3] == b"\xff\xd8\xff":
            return raw, "image/jpeg", ".jpg"
        if raw[:8] == b"\x89PNG\r\n\x1a\n":
            return raw, "image/png", ".png"
        if raw[:4] == b"GIF8":
            return raw, "image/gif", ".gif"
        if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP" and ct in ("", "image/webp"):
            return raw, "image/webp", ".webp"
        return None
    except Exception:
        return None


def _download_candidate(candidate: dict, deadline: float) -> Optional[tuple[bytes, str, str]]:
    urls = [str(u).strip() for u in (candidate.get("url_list") or []) if str(u).strip().startswith("https://")]
    deduped = list(dict.fromkeys(urls))
    for url in sorted(deduped, key=_url_priority):
        remaining = deadline - time.monotonic()
        if remaining <= 0.5:
            return None
        try:
            with _open_checked_image_url(url, timeout=min(IMAGE_TIMEOUT_SECONDS, remaining)) as resp:
                if getattr(resp, "status", 200) != 200:
                    continue
                cl_raw = resp.headers.get("Content-Length")
                try:
                    if cl_raw is not None and int(cl_raw) > MAX_IMAGE_BYTES:
                        continue
                except ValueError:
                    pass
                raw = resp.read(MAX_IMAGE_BYTES + 1)
                if len(raw) > MAX_IMAGE_BYTES:
                    continue
                checked = _normalize_image_bytes(raw, resp.headers.get("Content-Type") or "")
                if checked is not None:
                    return checked
        except Exception:
            continue
    return None


def _store_image_file(request: Any, user: Any, data: bytes, content_type: str, ext: str, idx: int, meta: dict) -> Optional[dict]:
    from fastapi import UploadFile
    from open_webui.routers.files import upload_file

    upload = UploadFile(
        file=io.BytesIO(data),
        filename=f"douyin-{idx:02d}{ext}",
        headers={"content-type": content_type},
    )
    file_item = upload_file(request, upload, user, file_metadata=meta, process=False)
    file_id = str(getattr(file_item, "id", "") or "").strip()
    if not file_id:
        return None
    return {"id": file_id, "url": f"/api/v1/files/{file_id}/content", "content_type": content_type}


def _download_and_store_sync(
    request: Any,
    user: Any,
    candidates: list[dict],
    max_stored: int,
) -> tuple[list[dict], int]:
    pool_items = [c for c in candidates if isinstance(c, dict) and c.get("url_list")][:MAX_IMAGE_CANDIDATES]
    if not pool_items:
        return [], 0
    cap = max(1, min(int(max_stored or MAX_STORED_IMAGES), MAX_IMAGE_CANDIDATES))
    deadline = time.monotonic() + IMAGE_BATCH_BUDGET_SECONDS
    results: list[Optional[tuple[bytes, str, str]]] = [None] * len(pool_items)
    with ThreadPoolExecutor(max_workers=IMAGE_DOWNLOAD_WORKERS) as pool:
        futures = [(i, pool.submit(_download_candidate, cand, deadline)) for i, cand in enumerate(pool_items)]
        for i, fut in futures:
            wait = max(0.1, deadline - time.monotonic())
            try:
                results[i] = fut.result(timeout=wait)
            except Exception:
                results[i] = None

    stored: list[dict] = []
    seen_hashes: set[str] = set()
    failed = 0
    for cand, got in zip(pool_items, results):
        if len(stored) >= cap:
            break
        if got is None:
            failed += 1
            continue
        data, content_type, ext = got
        digest = hashlib.sha256(data).hexdigest()
        if digest in seen_hashes:
            continue
        seen_hashes.add(digest)
        title = str(cand.get("title") or "").strip()[:120]
        author = str(cand.get("author") or "").strip()[:60]
        work_url = str(cand.get("work_url") or "").strip()
        item_id = str(cand.get("item_id") or _item_id_of_url(work_url)).strip()
        work_kind = str(cand.get("work_kind") or "video")
        image_kind = str(cand.get("image_kind") or "cover")
        try:
            saved = _store_image_file(
                request,
                user,
                data,
                content_type,
                ext,
                len(stored) + 1,
                {
                    "source": "douyin",
                    "item_id": item_id,
                    "work_url": work_url,
                    "title": title,
                    "author": author,
                    "work_kind": work_kind,
                    "image_kind": image_kind,
                },
            )
        except Exception as exc:  # noqa: BLE001 — one failed store never drops the search
            log.warning("douyin image store failed: %s", exc)
            failed += 1
            continue
        if not saved:
            failed += 1
            continue
        stored.append(
            {
                "id": saved["id"],
                "url": saved["url"],
                "content_type": saved["content_type"],
                "item_id": item_id,
                "title": title,
                "author": author,
                "work_url": work_url,
                "work_kind": work_kind,
                "image_kind": image_kind,
                "index": int(cand.get("index") or 1),
                "total": int(cand.get("total") or 1),
            }
        )
    return stored, failed


async def _download_and_store_images(
    request: Any,
    user: Any,
    candidates: list[dict],
    *,
    max_stored: int = MAX_STORED_IMAGES,
) -> tuple[list[dict], int]:
    if not candidates or request is None or user is None:
        return [], 0
    return await asyncio.to_thread(_download_and_store_sync, request, user, candidates, max_stored)


async def search(
    request: Any,
    user: Any,
    question: str,
    queries: Optional[list[str]] = None,
    *,
    include_images: Optional[bool] = None,
    max_images: int = MAX_STORED_IMAGES,
    model: Optional[str] = None,
) -> dict:
    """{"status", "keywords", "docs", "sort"?, "days"?, "error"?, "login"?, "images_requested"?,
    "images"?, "images_failed"?}; never raises (the web search goes on). ``model``: the chat
    model whose task model writes the Douyin search words (plan_keywords)."""
    want_images = wants_images(question, mode=include_images)
    item_refs = extract_item_refs(question)
    plan = await plan_keywords(request, user, model, question, queries)
    words = plan["keywords"]
    if not words and not item_refs:
        return {"status": "skipped", "keywords": [], "docs": []}
    from open_webui.utils.agent_teams import TeamsError, hermes_call, hermes_target

    body: dict[str, Any] = {"keywords": words, "question": str(question or "")[:500]}
    order = {key: plan[key] for key in ("sort", "days") if plan[key] not in ("relevance", 0)}
    body.update(order)
    if item_refs:
        body["item_ids"] = item_refs
    if want_images:
        body["include_images"] = True
        body["max_images"] = min(MAX_IMAGE_CANDIDATES, max(1, int(max_images or MAX_STORED_IMAGES)) + 4)

    try:
        target = await hermes_target(request, user)
        record = await hermes_call(
            target,
            "POST",
            "/douyin",
            json_body=body,
            timeout=TIMEOUT_SECONDS,
        )
    except TeamsError as exc:
        log.info("douyin source: %s", exc)
        out: dict[str, Any] = {"status": "error", "keywords": words, "docs": [], "error": str(exc.detail)[:200]}
        if want_images:
            out["images_requested"] = True
            out["images"] = []
        return out
    except Exception as exc:  # noqa: BLE001 — the run goes on without Douyin
        log.warning("douyin source failed: %s", exc)
        out = {"status": "error", "keywords": words, "docs": [], "error": type(exc).__name__}
        if want_images:
            out["images_requested"] = True
            out["images"] = []
        return out
    record = record if isinstance(record, dict) else {}
    out = {"status": str(record.get("status") or "error"), "keywords": words, "docs": docs_of(record), **order}
    if record.get("error"):
        out["error"] = str(record["error"])[:200]
    elif isinstance(record.get("errors"), list) and record["errors"]:
        out["error"] = str(record["errors"][0])[:200]
    if isinstance(record.get("login"), dict) and record["login"].get("notified"):
        out["login"] = {"where": str(record["login"].get("where") or "")}
    if want_images:
        out["images_requested"] = True
        candidates = record.get("images") if isinstance(record.get("images"), list) else []
        if out["status"] == "ok" and candidates:
            stored, failed = await _download_and_store_images(request, user, candidates, max_stored=max_images)
            out["images"] = stored
            if failed:
                out["images_failed"] = failed
        else:
            out["images"] = []
    return out


def summary(found: Optional[dict]) -> Optional[dict]:
    """What a run keeps about its Douyin search (no docs: they are its sources)."""
    if not isinstance(found, dict):
        return None
    out: dict[str, Any] = {
        "status": found.get("status") or "",
        "keywords": list(found.get("keywords") or []),
        "count": len(found.get("docs") or []),
    }
    for key in ("error", "login", "fallback_web", "sort", "days"):
        if found.get(key):
            out[key] = found[key]
    if found.get("images_requested") or found.get("images"):
        imgs = [dict(i) for i in (found.get("images") or []) if isinstance(i, dict) and i.get("url")]
        out["images_requested"] = bool(found.get("images_requested") or imgs)
        out["images"] = imgs
        out["images_count"] = len(imgs)
        if found.get("images_failed"):
            out["images_failed"] = int(found["images_failed"])
    return out


def attach_images_to_sources(sources: list[dict], info: Optional[dict]) -> None:
    """Link stored Douyin images to numbered ``sources`` (by numeric item_id, else exact URL)."""
    if not isinstance(info, dict) or not info.get("images") or not sources:
        return
    by_id: dict[str, dict] = {}
    by_url: dict[str, dict] = {}
    for src in sources:
        if not isinstance(src, dict):
            continue
        url = str(src.get("url") or "").strip()
        if url:
            by_url[url] = src
            iid = _item_id_of_url(url)
            if iid:
                by_id[iid] = src
    for img in info.get("images") or []:
        if not isinstance(img, dict) or not img.get("url"):
            continue
        iid = str(img.get("item_id") or _item_id_of_url(img.get("work_url") or "")).strip()
        matched = by_id.get(iid) if iid else None
        if matched is None:
            matched = by_url.get(str(img.get("work_url") or "").strip())
        if matched is None:
            continue
        img["source_n"] = matched["n"]
        thumbs = matched.setdefault("images", [])
        if not any(t.get("url") == img["url"] for t in thumbs):
            thumbs.append(
                {
                    "id": img.get("id") or "",
                    "url": img["url"],
                    "title": img.get("title") or "",
                    "image_kind": img.get("image_kind") or "cover",
                    "index": int(img.get("index") or 1),
                    "total": int(img.get("total") or 1),
                }
            )


def _image_alt(img: dict) -> str:
    title = re.sub(r"[\[\]\r\n]+", " ", str(img.get("title") or "抖音图片")).strip()[:48] or "抖音图片"
    author = re.sub(r"[\[\]\r\n]+", " ", str(img.get("author") or "")).strip()[:24]
    slide_i = int(img.get("index") or 1)
    slide_n = int(img.get("total") or 1)
    parts = [title]
    if author:
        parts.append(author)
    alt = " · ".join(parts)
    if slide_n > 1:
        alt += f"（{slide_i}/{slide_n}）"
    return alt


def images_markdown(info: Optional[dict], *, existing: str = "") -> str:
    """Markdown section for stored Douyin images not already embedded in *existing*."""
    if not isinstance(info, dict):
        return ""
    imgs = [i for i in (info.get("images") or []) if isinstance(i, dict) and i.get("url")]
    missing = [i for i in imgs if str(i["url"]) not in (existing or "")]
    if not missing:
        return ""
    blocks: list[str] = []
    for img in missing:
        alt = _image_alt(img)
        work_url = str(img.get("work_url") or "").strip()
        src_n = f"[{img['source_n']}] " if img.get("source_n") else ""
        caption = f"{src_n}[{alt}]({work_url})" if work_url else f"{src_n}{alt}"
        blocks.append(f"![{alt}]({img['url']})\n*{caption}*")
    return "\n\n---\n**抖音相关图片**\n\n" + "\n\n".join(blocks)


def strip_local_file_images(text: str) -> str:
    """Remove relative ``![...](/api/v1/files/.../content)`` tags for Telegram / QQ plain delivery."""
    cleaned = _LOCAL_FILE_IMG_RE.sub("", text or "")
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def prompt_note(info: Optional[dict]) -> str:
    """Short note injected into the answering/discussion prompt about the Douyin search result."""
    if not isinstance(info, dict):
        return ""
    status = info.get("status")
    words = "、".join(info.get("keywords") or [])
    fallback = bool(info.get("fallback_web"))
    if status == "empty":
        tail_hint = "已改用下方网页搜索结果继续，回答时必须明确说明「抖音这次没返回结果」，并基于网页资料作答，切勿编造抖音作品、链接、作者或点赞数据。" if fallback else "回答时必须明确说明「抖音这次没返回结果」，切勿编造抖音作品、链接、作者或点赞数据。"
        return f"Douyin source status: empty（搜索词：{words}）。{tail_hint}"
    if status == "auth_required":
        where = {"telegram": "Telegram", "qqbot": "QQ"}.get((info.get("login") or {}).get("where") or "", "")
        sent = f"（登录二维码已发到 {where}）" if where else ""
        return f"Douyin source status: auth_required{sent}。本次未拿到抖音站内数据；切勿编造抖音作品、链接、作者或点赞数据，并如实告知用户需要重新扫码。"
    if status == "error":
        tail_hint = "已改用下方网页搜索结果继续，回答时如实说明抖音暂不可用，并基于网页资料作答，" if fallback else ""
        return f"Douyin source status: error（{info.get('error') or '未知错误'}）。本次未拿到抖音站内数据；{tail_hint}切勿编造抖音作品、链接、作者或点赞数据。"
    if status == "ok":
        note = (
            "Douyin source status: ok。标题以「抖音｜」开头的来源是抖音用户自己发的作品："
            "人物、事件、数据类说法要和网页来源核对，没有网页佐证的写成「抖音上有说法称…」，不要当成事实。"
        )
        imgs = [i for i in (info.get("images") or []) if isinstance(i, dict) and i.get("url")]
        if imgs:
            lines = [
                note,
                f"Douyin images fetched: 已为本次问题下载并附带 {len(imgs)} 张抖音真实图片（网页端已展示在画廊中，Telegram/QQ 也会原生发送图片）。"
                "切勿编造外部图片链接或视频下载直链；如需在正文中引用某张图，只能使用下方原样相对路径 `![说明](url)`："
            ]
            for idx, img in enumerate(imgs, 1):
                kind_label = {"image": "图文原图", "cover": "封面", "avatar": "头像"}.get(
                    str(img.get("image_kind") or ""), "图片"
                )
                ref = f"[{img['source_n']}] " if img.get("source_n") else ""
                lines.append(f"- 图{idx}（{kind_label}）{ref}{_image_alt(img)}：`{img['url']}`")
            return "\n".join(lines)
        if info.get("images_requested"):
            return note + "\n" + (
                "Douyin images status: unavailable。本次已查到抖音作品，但未能下载到可显示的图片；"
                "回答时如实说明图片未能拉取、请用户点原作品链接在抖音查看，切勿编造图片链接。"
            )
        return note
    return ""


def tail(info: Optional[dict]) -> str:
    """A line under the answer when the Douyin search (or its requested images) did not help."""
    if not isinstance(info, dict):
        return ""
    status = info.get("status")
    if status == "auth_required":
        where = {"telegram": "Telegram", "qqbot": "QQ"}.get((info.get("login") or {}).get("where") or "", "")
        sent = f"登录二维码已发到 {where}，" if where else ""
        return f"\n\n> 抖音来源：抖音登录过期，{sent}扫码后再问一次即可用上抖音数据；这次没有用到。"
    if status == "empty":
        suffix = "，已改用联网搜索继续。" if info.get("fallback_web") else "，可以稍后再试。"
        return "\n\n> 抖音来源：抖音这次没返回结果（" + "、".join(info.get("keywords") or []) + "）" + suffix
    if status == "error":
        suffix = "，已改用联网搜索继续。" if info.get("fallback_web") else "。"
        return f"\n\n> 抖音来源：没查成（{info.get('error') or '未知错误'}）{suffix}"
    if status == "ok" and info.get("images_requested") and not (info.get("images") or []):
        return "\n\n> 抖音图片：本次未能拉取到可显示的图片，请点击来源链接在抖音查看。"
    return ""


def _status(description: str, *, done: bool, urls: Optional[list[str]] = None) -> dict:
    return {"type": "status", "data": {"action": "douyin_search", "description": description, "done": done,
                                       **({"urls": urls, "count": len(urls)} if urls is not None else {})}}


async def add_to_chat(
    request: Any,
    user: Any,
    form_data: dict,
    question: str,
    event_emitter: Any = None,
    *,
    queries: Optional[list[str]] = None,
    include_images: Optional[bool] = None,
    model: Optional[str] = None,
) -> dict:
    """A chat turn with the 抖音 switch on (or a web-searched question about Douyin): the works found
    join the request as web-search files, so the reply cites them like the pages it searched. When
    the user asks for images, verified copies are stored as user files, referenced in the citations
    and emitted via ``{"type": "files"}`` so the reply shows them reliably in chat history too."""
    want_images = wants_images(question, mode=include_images)
    if event_emitter:
        await event_emitter(_status("正在搜索抖音并获取图片…" if want_images else "正在搜索抖音…", done=False))
    found = await search(request, user, question, queries, include_images=include_images, model=model)
    stored_images = [i for i in (found.get("images") or []) if isinstance(i, dict) and i.get("url")]

    imgs_by_id: dict[str, list[dict]] = {}
    imgs_by_url: dict[str, list[dict]] = {}
    for img in stored_images:
        iid = str(img.get("item_id") or _item_id_of_url(img.get("work_url") or "")).strip()
        if iid:
            imgs_by_id.setdefault(iid, []).append(img)
        wurl = str(img.get("work_url") or "").strip()
        if wurl:
            imgs_by_url.setdefault(wurl, []).append(img)

    files = form_data.get("files") or []
    name = "抖音：" + ("、".join(found["keywords"]) if found["keywords"] else "指定作品")
    for doc in found["docs"]:
        doc_content = doc["content"]
        doc_url = str(doc.get("url") or "").strip()
        doc_iid = _item_id_of_url(doc_url)
        matched = (imgs_by_id.get(doc_iid) if doc_iid else None) or imgs_by_url.get(doc_url) or []
        if matched:
            md_imgs = "\n".join(f"![{_image_alt(img)}]({img['url']})" for img in matched)
            doc_content = f"{doc_content}\n\n{md_imgs}"
        files.append({
            "docs": [{"content": doc_content, "metadata": {"source": doc["url"], "title": doc["title"]}}],
            "name": name,
            "type": "web_search",
            "urls": [doc["url"]],
        })
    form_data["files"] = files

    if event_emitter and stored_images:
        chat_files = [
            {
                "id": img["id"],
                "type": "image",
                "url": img["url"],
                "name": _image_alt(img),
                "source": "douyin",
                "content_type": img.get("content_type") or "image/jpeg",
                "work_url": img.get("work_url") or "",
                "author": img.get("author") or "",
            }
            for img in stored_images
        ]
        await event_emitter({"type": "files", "data": {"files": chat_files}})

    if event_emitter:
        urls = [doc["url"] for doc in found["docs"]]
        if urls:
            if stored_images:
                text = f"抖音找到 {len(urls)} 条相关作品/博主，已获取 {len(stored_images)} 张图片"
            elif found.get("images_requested"):
                text = f"抖音找到 {len(urls)} 条相关作品/博主（图片未能拉取，可点原链接查看）"
            else:
                text = f"抖音找到 {len(urls)} 条相关作品/博主"
        else:
            text = (tail(summary(found)).strip().lstrip(">").strip()
                    or "抖音这次没有找到相关内容")
        await event_emitter(_status(text, done=True, urls=urls))
    return form_data
