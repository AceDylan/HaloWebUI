"""Adapter for the separately installed smart-search CLI.

It routes the way Hermes's smart-search skill does: `research` first, and when
research fetched pages, that evidence, carrying the page text so the web loader
does not download the page again. When research fetched fewer pages than asked
for, providers that return page text themselves (Exa) top it up, unless research
already asked them. How many pages, how long it may take and who is asking come
from the search scope (search_plan.py). A query that is a page's address is read, not searched. The
CLI's model-backed `search` is never run. Without evidence, research's unfetched
candidates and the direct provider commands supply URLs for the web loader to
fetch.
"""

import json
import os
import re
import subprocess
import time
from urllib.parse import parse_qsl, unquote, urlparse

import validators
from open_webui.retrieval.web.main import SearchResult, get_filtered_results
from open_webui.retrieval.web.search_plan import current_scope, is_link
from open_webui.retrieval.web.utils import validate_url

# Direct provider commands: subcommand, its count option, extra options, and the
# result field holding the page text (None: the web loader downloads the page).
_SOURCE_COMMANDS = {
    "baidu": ("baidu-search", "--count", (), None),
    "zhihu": ("zhihu-search", "--count", (), None),
    "zhipu": ("zhipu-search", "--count", (), None),
    "zhipu-mcp": ("zhipu-mcp-search", "--count", (), None),
    "exa": ("exa-search", "--num-results", ("--include-text",), "text"),
    "anysearch": ("anysearch-search", "--max-results", (), None),
    "langsearch": ("langsearch-search", "--count", (), None),
}
# The CLI lists web_search providers in declaration order, domestic indexes
# first. They answer English queries with Chinese pages (and Baidu spends a
# daily free quota), while LangSearch answers Chinese queries off-topic; so a
# query without Chinese characters tries LangSearch first, the CLI's own
# web-search routing rule. A Chinese query tries LangSearch last of all, after
# Exa too.
_DOMESTIC_WEB_PROVIDERS = ("baidu", "zhihu", "zhipu", "zhipu-mcp")
_CJK_PATTERN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
# Result listings of these engines link to sources but are not sources.
_SEARCH_RESULT_HOSTS = {
    "duckduckgo.com",
    "html.duckduckgo.com",
    "lite.duckduckgo.com",
    "bing.com",
    "cn.bing.com",
    "baidu.com",
    "sogou.com",
    "so.com",
    "search.yahoo.com",
    "yandex.com",
    "yandex.ru",
}
_SEARCH_QUERY_PARAMS = {"q", "wd", "word", "query", "p", "text"}
# Simplified/traditional conversion gateways of Chinese government sites
# (big5.xxx.gov.cn/gate/big5/<any host>/...) re-serve any other site under
# the government domain; search engines index spam through them, and the
# page itself usually answers 403.
_MIRROR_GATEWAY_PREFIXES = ("/gate/big5/", "/gate/gb/")
# Research returns pages as markdown, sometimes several hundred KB; keep the
# per-page cap web search's embedding path applies to downloaded pages.
_MAX_CONTENT_CHARS = 100_000
# A successful `research --help` probe holds this long: every keyword used to
# start a Python process just to ask whether research exists.
_RESEARCH_PROBE_TTL = 600
_research_probe_ok_at: dict[str, float] = {}
# `research --pages` exists only in the personal smart-search build; the CLI
# baked into the image or a fresh npm install rejects it (exit 2), which would
# fail every research call.
_research_pages_supported: dict[str, bool] = {}
# `--deadline` came later still. It ends the run itself: killing the CLI at a
# timeout only stops its Node wrapper, the search behind it keeps running.
_research_deadline_supported: dict[str, bool] = {}
RESEARCH_SECONDS = 45
# Starting the CLI and reading its answer, on top of the deadline it is given.
_CLI_OVERHEAD_SECONDS = 1.2
_ERROR_TYPES = {
    "config_error",
    "parameter_error",
    "network_error",
    "provider_error",
    "evidence_error",
    "runtime_error",
}


# A provider sits out one call when its key is blank in that call's environment: the CLI reads a
# setting from the environment before its config file, an empty one included. The host's
# configuration is not touched.
_PROVIDER_KEYS = {
    "baidu": "QIANFAN_API_KEY",
    "exa": "EXA_API_KEY",
    "zhipu": "ZHIPU_API_KEY",
}
# Research refuses to start without a docs_search provider: Exa sits out only where the CLI has
# said it has another one (learned from the answers seen so far).
_other_docs_provider: dict[str, bool] = {}


def _environment(withheld: frozenset[str] = frozenset()) -> dict[str, str] | None:
    """Who is asking, for the CLI's usage ledger, and which providers it must leave alone."""
    scope = current_scope()
    if scope is None:
        return None
    return {
        **os.environ,
        "SMART_SEARCH_ORIGIN": "halowebui" if scope.origin == "chat" else scope.origin,
        "SMART_SEARCH_REQUEST": scope.request,
        "SMART_SEARCH_TIER": scope.tier,
        **{_PROVIDER_KEYS[name]: "" for name in withheld if name in _PROVIDER_KEYS},
    }


# Reading pages is limited by how many are asked for, not by the meter.
_SEARCH_CAPABILITIES = {"web_search", "docs_search", "vertical_search"}


def _search_calls(payload: dict | None) -> dict[str, int]:
    """How often one ``research`` really asked each search provider."""
    calls: dict[str, int] = {}
    for attempt in (payload or {}).get("provider_attempts") or []:
        if (
            isinstance(attempt, dict)
            and attempt.get("capability") in _SEARCH_CAPABILITIES
            and attempt.get("status") not in ("skipped", "cancelled")
        ):
            name = str(attempt.get("provider") or "")
            if name and name not in ("cache", "runtime", "soft_deadline"):
                calls[name] = calls.get(name, 0) + 1
    return calls


def _seconds(at_most: float) -> float:
    """What is left of the question's time, up to ``at_most``; past the deadline, a timeout."""
    scope = current_scope()
    left = scope.seconds_left() if scope is not None else None
    if left is None:
        return at_most
    if left <= _CLI_OVERHEAD_SECONDS:
        raise subprocess.TimeoutExpired("smart-search", 0)
    return min(at_most, left)


def _run(
    command: str, args: list[str], timeout: float, withheld: frozenset[str] = frozenset()
) -> subprocess.CompletedProcess:
    timeout = _seconds(timeout)
    try:
        return subprocess.run(
            [command, *args],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
            env=_environment(withheld),
        )
    except FileNotFoundError as exc:
        raise RuntimeError(
            "smart-search CLI is not installed in the backend environment "
            f"({command!r}); install it in the backend image or set "
            "SMART_SEARCH_CLI to an executable visible to the backend process"
        ) from exc
    except (OSError, UnicodeError) as exc:
        raise RuntimeError(f"smart-search CLI could not run {args[0]}") from exc


def _response(
    completed: subprocess.CompletedProcess, stage: str
) -> tuple[dict | None, str | None]:
    try:
        payload = json.loads(completed.stdout)
    except (ValueError, TypeError):
        payload = None
    if completed.returncode != 0:
        error_type = payload.get("error_type") if isinstance(payload, dict) else None
        detail = (
            f" ({error_type})"
            if isinstance(error_type, str) and error_type in _ERROR_TYPES
            else ""
        )
        return (
            payload if isinstance(payload, dict) else None,
            f"{stage}: exit {completed.returncode}{detail}",
        )
    if not isinstance(payload, dict):
        return None, f"{stage}: invalid JSON"
    if payload.get("ok") is not True:
        return payload, f"{stage}: unsuccessful response"
    return payload, None


def _capability_status(payload: dict | None) -> dict | None:
    """The CLI's configured-provider summary, present in research and doctor
    responses (including failed ones), so the slow doctor probe is only needed
    when research did not carry it."""
    if isinstance(payload, dict) and isinstance(payload.get("capability_status"), dict):
        return payload["capability_status"]
    return None


def _source_commands(
    capabilities: dict, count: int, query: str = ""
) -> list[tuple[list[str], str | None, str]]:
    commands = []
    seen = set()
    for capability in ("web_search", "docs_search", "vertical_search"):
        status = capabilities.get(capability)
        if not isinstance(status, dict) or not isinstance(
            status.get("configured"), list
        ):
            continue
        providers = status["configured"]
        if capability == "web_search" and not _CJK_PATTERN.search(query):
            providers = sorted(
                providers, key=lambda name: name in _DOMESTIC_WEB_PROVIDERS
            )
        for provider in providers:
            if not isinstance(provider, str) or provider in seen:
                continue
            spec = _SOURCE_COMMANDS.get(provider)
            if spec is None:
                continue
            seen.add(provider)
            subcommand, count_option, options, text_key = spec
            commands.append(
                (
                    [subcommand, count_option, str(min(count, 10)), *options],
                    text_key,
                    provider,
                )
            )
    if _CJK_PATTERN.search(query):
        commands.sort(key=lambda command: command[2] == "langsearch")
    return commands


def _search_results_page(parsed) -> bool:
    host = (parsed.hostname or "").lower().removeprefix("www.").removeprefix("m.")
    if host not in _SEARCH_RESULT_HOSTS and not host.startswith("google."):
        return False
    return any(
        key.lower() in _SEARCH_QUERY_PARAMS
        for key, _ in parse_qsl(parsed.query, keep_blank_values=True)
    )


def _mirror_gateway_page(parsed) -> bool:
    return (parsed.path or "").lower().startswith(_MIRROR_GATEWAY_PREFIXES)


def _url_key(url: str) -> tuple[str, str, str]:
    """Percent-encoded and plain spellings, http/https and a trailing slash or
    fragment do not make a different page."""
    parsed = urlparse(url)
    return (
        parsed.netloc.lower(),
        unquote(parsed.path).rstrip("/"),
        unquote(parsed.query),
    )


def _published(item: dict) -> str | None:
    date = str(item.get("published_date") or item.get("publishedDate") or "").strip()[:10]
    return date if re.fullmatch(r"\d{4}-\d{2}-\d{2}", date) else None


def _results_from_items(
    items: list,
    *,
    require_evidence: bool,
    text_key: str | None = None,
    provider: str | None = None,
    found_by: dict | None = None,
) -> list[dict]:
    """``provider`` names the source of every item (a direct provider
    command); otherwise each item's own ``provider`` is used, with
    ``found_by`` (URL key -> the search that found it) taking precedence, so
    research evidence reports the search that found a page rather than the
    service that fetched it."""
    results = []
    for item in items:
        if not isinstance(item, dict):
            continue
        if require_evidence and (
            item.get("verified") is not True
            or not isinstance(item.get("content"), str)
            or not item["content"].strip()
        ):
            continue
        page_text = item.get("content") if require_evidence else None
        if text_key and isinstance(item.get(text_key), str):
            page_text = item[text_key]
        page_text = page_text.strip() if isinstance(page_text, str) else ""
        url = item.get("url")
        if not isinstance(url, str):
            continue
        url = url.strip()
        try:
            parsed = urlparse(url)
        except ValueError:
            continue
        if (
            parsed.scheme not in {"http", "https"}
            or not validators.url(url)
            or parsed.username is not None
            or parsed.password is not None
            or _search_results_page(parsed)
            or _mirror_gateway_page(parsed)
        ):
            continue
        item_provider = provider or (found_by or {}).get(_url_key(url))
        if not item_provider and isinstance(item.get("provider"), str):
            item_provider = item["provider"].strip() or None
        title = item.get("title")
        description = (
            item.get("content")
            if require_evidence
            else item.get("description") or item.get("snippet") or item.get("text")
        )
        results.append(
            {
                "link": url,
                "title": title.strip()
                if isinstance(title, str) and title.strip()
                else parsed.netloc,
                "snippet": " ".join(description[:500].split())
                if isinstance(description, str)
                else "",
                "content": page_text[:_MAX_CONTENT_CHARS] or None,
                "provider": item_provider,
                "published": _published(item),
            }
        )
    return results


def _discovery_providers(sources) -> dict:
    """URL key -> the search provider research found the page with."""
    found_by = {}
    for source in sources if isinstance(sources, list) else []:
        if not isinstance(source, dict):
            continue
        url, provider = source.get("url"), source.get("provider")
        if isinstance(url, str) and isinstance(provider, str) and provider.strip():
            try:
                found_by.setdefault(_url_key(url.strip()), provider.strip())
            except ValueError:
                continue
    return found_by


def _research_fetch_outcomes(
    payload: dict | None,
) -> tuple[set[tuple[str, str, str]], set[str]]:
    """Return ``(failed_urls, failed_providers)`` from a ``research`` payload.

    ``failed_urls`` are candidate URLs whose fetch ran to failure (not merely
    skipped for the soft deadline). ``failed_providers`` are discovery providers
    whose attempted candidates all failed with no verified evidence and no
    skipped candidates, so bare-URL fallback moves straight to the next engine.
    """
    if not isinstance(payload, dict):
        return set(), set()
    stages = payload.get("stage_results")
    if not isinstance(stages, list):
        return set(), set()
    failed_urls: set[tuple[str, str, str]] = set()
    skipped_urls: set[tuple[str, str, str]] = set()
    succeeded_urls: set[tuple[str, str, str]] = set()
    for stage in stages:
        if not isinstance(stage, dict) or stage.get("stage") != "candidate_fetch":
            continue
        url = stage.get("url")
        if not isinstance(url, str) or not url.strip():
            continue
        try:
            key = _url_key(url.strip())
        except ValueError:
            continue
        if stage.get("ok") is True:
            succeeded_urls.add(key)
        elif stage.get("ok") is False:
            if stage.get("skipped"):
                skipped_urls.add(key)
            else:
                failed_urls.add(key)
    failed_urls -= succeeded_urls
    if not failed_urls:
        return set(), set()

    found_by = _discovery_providers(payload.get("discovery_sources"))
    if not found_by:
        return failed_urls, set()
    succeeded_providers = {found_by[key] for key in succeeded_urls if key in found_by}
    evidence = payload.get("evidence_items")
    if isinstance(evidence, list):
        for item in evidence:
            if (
                not isinstance(item, dict)
                or item.get("verified") is not True
                or not isinstance(item.get("content"), str)
                or not item["content"].strip()
            ):
                continue
            url = item.get("url")
            if isinstance(url, str) and url.strip():
                try:
                    provider = found_by.get(_url_key(url.strip()))
                except ValueError:
                    provider = None
                if provider:
                    succeeded_providers.add(provider)
    skipped_providers = {found_by[key] for key in skipped_urls if key in found_by}
    failed_providers = (
        {found_by[key] for key in failed_urls if key in found_by}
        - succeeded_providers
        - skipped_providers
    )
    return failed_urls, failed_providers


def _read_link(command: str, url: str) -> list[SearchResult]:
    """The page itself, when what is looked up is its address."""
    validate_url(url)
    try:
        completed = _run(command, ["fetch", url, "--format", "json"], RESEARCH_SECONDS)
    except subprocess.TimeoutExpired:
        raise RuntimeError("smart-search CLI could not read the page (fetch: timeout)") from None
    payload, failure = _response(completed, "fetch")
    text = str((payload or {}).get("content") or "").strip()
    if failure or not text:
        raise RuntimeError(f"smart-search CLI could not read the page ({failure or 'fetch: empty page'})")
    heading = re.search(r"^#{1,2} +(.+)$", text, re.M)
    return [
        SearchResult(
            link=url,
            title=heading.group(1).strip()[:200] if heading else url,
            snippet=text[:500],
            content=text[:_MAX_CONTENT_CHARS],
        )
    ]


def read_link(url: str) -> SearchResult:
    """One page's text, for a caller that has its address (链接要点)."""
    command = os.getenv("SMART_SEARCH_CLI", "smart-search").strip()
    if not command:
        raise RuntimeError("SMART_SEARCH_CLI must name an executable")
    return _read_link(command, url)[0]


def search_smart_search(
    query: str, count: int, filter_list: list[str] | None = None
) -> list[SearchResult]:
    command = os.getenv("SMART_SEARCH_CLI", "smart-search").strip()
    if not command:
        raise RuntimeError("SMART_SEARCH_CLI must name an executable")
    if count <= 0:
        return []
    if is_link(query):
        return _read_link(command, query.strip())
    scope = current_scope()
    if scope is not None and scope.pages:
        count = min(count, scope.pages)

    failures = []
    unavailable = []
    had_valid_response = False
    capability_status = None
    results = []
    seen = set()
    failed_research_urls: set[tuple[str, str, str]] = set()
    failed_research_providers: set[str] = set()
    # With research evidence in hand, only providers that return the page text
    # top it up (about a second, nothing left to download); pages that would
    # still have to be downloaded are not worth the wait then.
    topping_up = False

    def add_items(
        items: list,
        *,
        require_evidence: bool = False,
        text_key: str | None = None,
        require_text: bool = False,
        skip_unfetched_urls: set[tuple[str, str, str]] | None = None,
        provider: str | None = None,
        found_by: dict | None = None,
    ) -> None:
        for item in get_filtered_results(
            _results_from_items(
                items,
                require_evidence=require_evidence,
                text_key=text_key,
                provider=provider,
                found_by=found_by,
            ),
            filter_list,
        ):
            if require_text and not item["content"]:
                continue
            key = _url_key(item["link"])
            if skip_unfetched_urls and not item["content"] and key in skip_unfetched_urls:
                continue
            if key not in seen:
                seen.add(key)
                results.append(SearchResult(**item))

    research_available = (
        time.monotonic() - _research_probe_ok_at.get(command, -_RESEARCH_PROBE_TTL)
        < _RESEARCH_PROBE_TTL
    )
    if not research_available:
        try:
            research_help = _run(command, ["research", "--help"], 5)
        except subprocess.TimeoutExpired:
            failures.append("research help: timeout")
            research_help = None
        if research_help is not None and research_help.returncode not in (0, 2):
            failures.append(f"research help: exit {research_help.returncode}")
        if research_help is not None and research_help.returncode == 2:
            unavailable.append("research: unavailable in installed CLI")
        research_available = research_help is not None and research_help.returncode == 0
        if research_available:
            _research_probe_ok_at[command] = time.monotonic()
            _research_pages_supported[command] = "--pages" in (research_help.stdout or "")
            _research_deadline_supported[command] = "--deadline" in (research_help.stdout or "")

    # Only a long research counts its calls and limits the paid providers (search_plan.SearchMeter).
    meter = scope.meter if scope is not None else None
    asked_exa = False
    if research_available:
        held, withheld = meter.hold() if meter is not None else (frozenset(), frozenset())
        if "exa" in withheld and not _other_docs_provider.get(command):
            withheld -= {"exa"}
        calls: dict[str, int] = {}
        try:
            limit = _seconds(RESEARCH_SECONDS)
            # Unless its answer says otherwise, a call that is cut off counts as having asked them all.
            calls = dict.fromkeys(held, 1)
            completed = _run(
                command,
                [
                    "research",
                    query,
                    "--budget",
                    "quick",
                    # read as many pages as were asked for, from the free
                    # readers first, before topping up with a paid search
                    *(
                        ["--pages", str(min(count, 10))]
                        if _research_pages_supported.get(command)
                        else []
                    ),
                    *(
                        ["--deadline", f"{limit - _CLI_OVERHEAD_SECONDS:.1f}"]
                        if _research_deadline_supported.get(command)
                        else []
                    ),
                    "--fallback",
                    "auto",
                    "--format",
                    "json",
                ],
                RESEARCH_SECONDS if _research_deadline_supported.get(command) else 90,
                withheld,
            )
        except subprocess.TimeoutExpired:
            failures.append("research: timeout")
        else:
            payload, failure = _response(completed, "research")
            if payload is not None:
                calls = _search_calls(payload)
            capability_status = _capability_status(payload)
            docs_providers = ((capability_status or {}).get("docs_search") or {}).get("configured")
            if isinstance(docs_providers, list) and "exa" not in withheld:
                _other_docs_provider[command] = any(name != "exa" for name in docs_providers)
            asked_exa = any(
                isinstance(attempt, dict) and attempt.get("provider") == "exa"
                for attempt in (payload or {}).get("provider_attempts") or []
            )
            failed_research_urls, failed_research_providers = _research_fetch_outcomes(
                payload
            )
            if failure:
                failures.append(failure)
            elif not isinstance(payload.get("evidence_items"), list):
                failures.append("research: unsuccessful response")
            else:
                had_valid_response = True
                add_items(
                    payload["evidence_items"],
                    require_evidence=True,
                    found_by=_discovery_providers(payload.get("discovery_sources")),
                )
                topping_up = bool(results)
                # Unfetched candidates only stand in for missing evidence; skip
                # pages research already fetched and exhausted.
                if not topping_up and isinstance(
                    payload.get("discovery_sources"), list
                ):
                    add_items(
                        payload["discovery_sources"],
                        skip_unfetched_urls=failed_research_urls,
                    )
                if len(results) >= count:
                    return results[:count]
        finally:
            if meter is not None:
                meter.settle(held, calls)

    # Direct provider commands recover from a failed or evidence-less research.
    # The provider list normally comes from the research response itself;
    # doctor is a slow probe (it tests every upstream connection), so it only
    # runs when research did not report the configured capabilities.
    if capability_status is None and not topping_up:
        try:
            completed = _run(command, ["doctor", "--format", "json"], 30)
        except subprocess.TimeoutExpired:
            failures.append("doctor: timeout")
        else:
            payload, failure = _response(completed, "doctor")
            if failure:
                failures.append(failure)
            capability_status = _capability_status(payload)
            if capability_status is None and not failure:
                failures.append("doctor: missing capability status")

    for options, text_key, provider in _source_commands(
        capability_status or {}, count, query
    ):
        if topping_up and (text_key is None or asked_exa):
            continue
        if text_key is None and provider in failed_research_providers:
            continue
        subcommand = options[0]
        if meter is not None:
            # The CLI's own daily stop for Baidu does not cover its direct command.
            held, withheld = meter.hold()
            if provider in withheld:
                meter.settle(held, {})
                continue
            meter.settle(held, {provider: 1})
        try:
            completed = _run(
                command,
                [subcommand, query, *options[1:], "--format", "json"],
                20 if topping_up else 35,
            )
        except subprocess.TimeoutExpired:
            failures.append(f"{subcommand}: timeout")
            continue
        source_payload, failure = _response(completed, subcommand)
        if failure:
            failures.append(failure)
            continue
        if not isinstance(source_payload.get("results"), list):
            failures.append(f"{subcommand}: unsuccessful response")
            continue
        had_valid_response = True
        add_items(
            source_payload["results"],
            text_key=text_key,
            require_text=topping_up,
            skip_unfetched_urls=failed_research_urls,
            provider=provider,
        )
        if len(results) >= count:
            return results[:count]

    if results:
        return results[:count]
    if had_valid_response and not failures:
        return []
    raise RuntimeError(
        f"smart-search CLI search failed ({'; '.join([*unavailable, *failures])})"
    )


def smart_search_usage(live: bool = False) -> dict:
    """The CLI's usage ledger (``smart-search usage``): calls per provider today and
    this month, free allowances, providers parked after a quota error; with
    ``live``, Tavily's and Firecrawl's own remaining credits too."""
    command = os.getenv("SMART_SEARCH_CLI", "smart-search").strip()
    if not command:
        raise RuntimeError("SMART_SEARCH_CLI must name an executable")
    args = ["usage", "--format", "json", *(["--live"] if live else [])]
    try:
        completed = _run(command, args, 40 if live else 15)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("smart-search usage: timeout") from exc
    payload, failure = _response(completed, "usage")
    if failure:
        raise RuntimeError(f"smart-search {failure}")
    return payload
