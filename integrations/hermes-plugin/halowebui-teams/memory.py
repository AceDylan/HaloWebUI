"""HaloWebUI and Hermes sharing what they know about the owner (HaloWebUI utils/hermes_memory.py).

Hermes keeps two memories of its owner that HaloWebUI cannot reach by itself:

* ``memories/USER.md`` — the standing profile (身份、做事方式、偏好), rewritten weekly by
  ``user-profile-evolve``. Hermes injects it into every session; ``profile()`` hands the same
  entries to HaloWebUI so a direct-model chat (DeepSeek, GPT, …) knows the owner as well.
  Entries starting with ``工具路由：`` are pointers to Hermes skills and mean nothing elsewhere.
* Hindsight — facts drawn from past Telegram / QQ / HaloWebUI conversations. It listens on
  localhost only; ``recall()`` answers HaloWebUI's ``search_memories`` tool through here.

The other way, ``retain_halowebui()`` keeps the owner's HaloWebUI 记忆 (the notes saved in
设置 → 记忆) in Hindsight as one document, replaced on every change, so Hermes on Telegram and
QQ recalls them too.
"""

from __future__ import annotations

import json
import os
import re
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROFILE_SEPARATOR = "\n§\n"
HERMES_ONLY_PREFIXES = ("工具路由：", "工具路由:")
RECALL_LIMIT = 10
RECALL_MAX_TOKENS = 2000
RECALL_TIMEOUT = 15
RETAIN_TIMEOUT = 30
MEMORIES_MAX_CHARS = 12000
DOCUMENT_PREFIX = "halowebui-memories:"
_USER_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")


def _hindsight() -> tuple[str, str]:
    """Hindsight's API root and bank, as the Hermes plugin reads them."""
    try:
        config = json.loads((_home() / "hindsight" / "config.json").read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 — the defaults Hermes uses
        config = {}
    url = str(config.get("api_url") or "http://localhost:8888").rstrip("/")
    bank = str(config.get("bank_id") or "hermes")
    return url, bank


def profile() -> dict:
    """The USER.md entries other models can use, and when the file last changed."""
    path = _home() / "memories" / "USER.md"
    try:
        text = path.read_text(encoding="utf-8")
        updated_at = int(path.stat().st_mtime)
    except FileNotFoundError:
        return {"entries": [], "updated_at": None}
    entries = []
    for entry in text.replace("\r\n", "\n").split(PROFILE_SEPARATOR):
        entry = entry.strip().strip("§").strip()
        if entry and not entry.startswith(HERMES_ONLY_PREFIXES):
            entries.append(entry)
    return {"entries": entries, "updated_at": updated_at}


def _post(url: str, body: dict, timeout: int) -> Any:
    request = urllib.request.Request(
        url,
        json.dumps(body, ensure_ascii=False).encode("utf-8"),
        {"content-type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read()
    return json.loads(raw or b"null")


def recall(query: str, limit: int = RECALL_LIMIT) -> dict:
    """Hindsight's consolidated memories closest to *query* (observations, like Hermes' own recall)."""
    query = str(query or "").strip()[:800]
    if not query:
        raise ValueError("query is required")
    url, bank = _hindsight()
    answer = _post(
        f"{url}/v1/default/banks/{bank}/memories/recall",
        {"query": query, "max_tokens": RECALL_MAX_TOKENS, "budget": "low", "types": ["observation"]},
        RECALL_TIMEOUT,
    )
    results = []
    for row in (answer or {}).get("results") or []:
        text = str((row or {}).get("text") or "").strip()
        if text:
            results.append({"text": text, "mentioned_at": row.get("mentioned_at")})
        if len(results) >= max(1, min(int(limit or RECALL_LIMIT), 20)):
            break
    return {"results": results}


def memories_text(memories: list) -> str:
    """The document Hindsight reads: pinned notes first, marked as standing rules."""
    lines = []
    for memory in sorted(
        (m for m in memories if isinstance(m, dict) and str(m.get("content") or "").strip()),
        key=lambda m: not m.get("pinned"),
    ):
        content = " ".join(str(memory["content"]).split())
        lines.append(f"- {'【置顶，一直遵守】' if memory.get('pinned') else ''}{content}")
    if not lines:
        return "用户目前在 HaloWebUI「记忆」里没有保存任何条目（之前保存的都已删除）。"
    head = "用户在 HaloWebUI 设置 →「记忆」里保存的条目（用户本人确认要长期记住的偏好和事实，置顶的是要一直遵守的规则）："
    return (head + "\n" + "\n".join(lines))[:MEMORIES_MAX_CHARS]


def retain_halowebui(user_id: str, memories: list) -> dict:
    """Replace the owner's HaloWebUI 记忆 document in Hindsight (async on the server)."""
    user_id = str(user_id or "").strip()
    if not _USER_ID.match(user_id):
        raise ValueError("invalid user id")
    if not isinstance(memories, list):
        raise ValueError("memories must be a list")
    url, bank = _hindsight()
    document_id = DOCUMENT_PREFIX + user_id
    _post(
        f"{url}/v1/default/banks/{bank}/memories",
        {
            "async": True,
            "items": [
                {
                    "content": memories_text(memories),
                    "context": "HaloWebUI 记忆（设置页里用户保存的条目）",
                    "document_id": document_id,
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    "tags": ["source:halowebui", "kind:memory"],
                    "metadata": {"source": "halowebui", "kind": "memory", "count": str(len(memories))},
                    "update_mode": "replace",
                }
            ],
        },
        RETAIN_TIMEOUT,
    )
    return {"document_id": document_id, "count": len(memories)}
