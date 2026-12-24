"""HaloWebUI's web search, for Hermes.

When Hermes (Telegram, QQ, a chat in this app) needs the web, its ``halo-search`` command asks
here instead of running a search of its own, so it looks up and reads exactly what a chat with
search on would: the same keywords (``generate_web_search_queries``, at most three), the same
engine and readers per keyword (``process_web_search``), and the same page text the chat model
gets (``get_sources_from_files``). Sources are numbered once per page, as the chat's citations are;
each carries the whole page (``content``) and the part that bears on the question (``excerpt``).
"""

import asyncio
import logging
import time

from fastapi import Request

from open_webui.haloclaw.web_search import _build_files, _extract_sources
from open_webui.retrieval.web.search_plan import (
    PAGE_MIN_CHARS,
    is_link,
    judge_results,
    missing_phrases,
    pick_tier,
    run_in_waves,
    search_scope,
    with_links,
)

log = logging.getLogger(__name__)


# Writing the keywords takes half a second; past this the question itself is searched.
KEYWORDS_SECONDS = 12
EXCERPT_CHARS = 2000
LINK_EXCERPT_CHARS = 8000  # a page the question points at


async def search_for_agent(request: Request, user, question: str) -> dict:
    from open_webui.routers.retrieval import SearchForm, process_web_search
    from open_webui.utils.middleware import generate_web_search_queries
    from open_webui.utils.mode_chats import relevant_excerpt, search_terms

    config = request.app.state.config
    if not getattr(config, "ENABLE_WEB_SEARCH", False):
        return {"ok": False, "error": "HaloWebUI 的联网搜索没有开启"}

    started = time.monotonic()
    # The task model writes the keywords, whatever model the chat is on.
    model_id = (config.TASK_MODEL_EXTERNAL or config.TASK_MODEL or "").strip()
    try:
        keywords = await asyncio.wait_for(
            generate_web_search_queries(
                request, model_id, [{"role": "user", "content": question}], user
            ),
            KEYWORDS_SECONDS,
        )
    except asyncio.TimeoutError:
        keywords = [question[:200]]
    tier = pick_tier(question)

    async def run(_number: int, query: str):
        try:
            return await process_web_search(request, SearchForm(query=query), user=user), None
        except Exception as e:
            detail = getattr(e, "detail", None)
            log.warning("Hermes web search failed (%s): %s", query, detail or e)
            return None, str(detail or e)[:300]

    with search_scope("hermes", tier=tier.name, pages=tier.pages, seconds=tier.hard_seconds):
        searched = await run_in_waves(
            with_links(question, keywords), tier, run, lambda found: judge_results(question, [results for results, _ in found if results])
        )
    queries = [query for query, _outcome, _cut in searched]
    outcomes = [outcome or (None, cut) for _query, outcome, cut in searched]
    failed = [
        {"query": query, "reason": reason}
        for query, (_results, reason) in zip(queries, outcomes)
        if reason
    ]
    files = _build_files(queries, [results for results, _reason in outcomes])
    sources = await _extract_sources(request, files, queries, user) if files else []

    items = []
    by_url = {}
    for source in sources:
        query = (source.get("source") or {}).get("name") or ""
        metadatas = source.get("metadata") or []
        for i, document in enumerate(source.get("document") or []):
            text = (document or "").strip()
            if not text:
                continue
            meta = metadatas[i] if i < len(metadatas) and isinstance(metadatas[i], dict) else {}
            url = str(meta.get("source") or meta.get("url") or "").strip()
            known = by_url.get(url) if url else None
            if known is not None:
                if len(text) > len(known["content"]):
                    known["content"] = text
                continue
            item = {
                "n": len(items) + 1,
                "title": str(meta.get("title") or "").strip(),
                "url": url,
                "query": query,
                "content": text,
                "published": str(meta.get("published") or ""),
            }
            items.append(item)
            if url:
                by_url[url] = item

    terms = search_terms(question, *queries)
    for item in items:
        item["excerpt"] = relevant_excerpt(
            item["content"], terms, LINK_EXCERPT_CHARS if is_link(item["query"]) else EXCERPT_CHARS, keep_lines=True
        )
    out = {
        "ok": bool(items),
        "tier": tier.name,
        "queries": queries,
        "engine": str(getattr(config, "WEB_SEARCH_ENGINE", "") or ""),
        "elapsed_ms": int((time.monotonic() - started) * 1000),
        "sources": items,
        "failed_queries": failed,
        # What the question names and no page mentions: worth a second, narrower search.
        "possibly_missing": missing_phrases(
            question, [item["content"] for item in items if len(item["content"]) >= PAGE_MIN_CHARS]
        ),
    }
    if not items:
        out["error"] = "没有搜到可用的网页" + (f"（{failed[0]['reason']}）" if failed else "")
    return out
