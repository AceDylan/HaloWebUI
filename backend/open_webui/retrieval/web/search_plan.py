"""How thoroughly a question is searched, and for how long.

A chat with search on, Hermes' ``halo-search`` and HaloClaw used to search every question alike:
three keywords, five pages each, and wait for the slowest. Here the question picks a tier, the
keywords run in waves that stop once the evidence is in, and one deadline holds for the whole
search. ``SearchScope`` carries it to the search engine adapter (retrieval/web/smart_search.py)
together with who is asking, for the usage statistics.
"""

import asyncio
import re
import threading
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Iterator, Optional
from urllib.parse import urlparse


@dataclass(frozen=True)
class SearchTier:
    name: str
    queries: int  # keywords in the first wave; the others only when its evidence is weak
    pages: int  # pages to read per keyword
    enough: int  # pages in all after which slow keywords are no longer waited for
    weak: int  # fewer pages in all than this and the remaining keywords are searched too
    soft_seconds: float
    hard_seconds: float
    page_chars: int  # how much of one page the model is given


QUICK = SearchTier("quick", queries=1, pages=2, enough=2, weak=2, soft_seconds=4, hard_seconds=14, page_chars=5000)
STANDARD = SearchTier("standard", queries=2, pages=3, enough=3, weak=3, soft_seconds=7, hard_seconds=22, page_chars=4500)
DEEP = SearchTier("deep", queries=3, pages=4, enough=6, weak=4, soft_seconds=14, hard_seconds=35, page_chars=3500)

# A page with less text than this is a search snippet or an error page, not evidence.
PAGE_MIN_CHARS = 200
# Too little time for another keyword to come back with anything.
WAVE_MIN_SECONDS = 5.0

_DEEP_RE = re.compile(
    r"对比|比较|区别|差异|选型|哪个好|哪款|哪家|怎么选|如何选|优缺点|利弊|评测|测评|推荐|分析|调研|盘点|梳理|综述|趋势|方案"
    r"|攻略|深入|详细|全面|系统地"
    r"|新闻(?!发布会)|资讯|快讯|头条|热点|大事"  # a round-up needs many pages, not one good one
    r"|(?<![a-z])(?:news|headlines|vs|versus|compare[ds]?|comparison|differences?|pros and cons|trade-?offs?"
    r"|in[- ]depth|landscape|best)(?![a-z])",
    re.I,
)
_FACT_RE = re.compile(
    r"版本|哪年|哪一年|哪天|几号|几月|什么时候|何时|多大|多高|多重|多长|多少|是谁|谁是|几点|天气|汇率|股价|金价|油价|比分"
    r"|日期|生日|总部|首都|官网|上映|开售|发布时间|(?<![a-z])(?:who (?:is|was)|when (?:is|was|did|does|will)|what year"
    r"|how (?:old|tall|many|much|big)|(?:latest|current|newest) (?:\w+ )?(?:version|release)|weather|exchange rate"
    r"|stock price|release date)(?![a-z])",
    re.I,
)
_QUESTION_MARK_RE = re.compile(r"[?？]")


def pick_tier(question: str) -> SearchTier:
    """Quick for one plain fact, deep for a comparison, a choice, the news or several questions at once,
    standard for everything else."""
    text = " ".join(str(question or "").split())
    if _DEEP_RE.search(text) or len(_QUESTION_MARK_RE.findall(text)) >= 2 or len(text) > 160:
        return DEEP
    if len(text) <= 60 and _FACT_RE.search(text) and not re.search(r"[、；;]|以及|分别", text):
        return QUICK
    return STANDARD


# ---------- links in the question ----------

_LINK_RE = re.compile(
    r"https?://[^\s/?#<>\"'`，。；、！？（）【】《》「」\u3400-\u9fff]+"
    r"(?:[/?#][^\s<>\"'`，。；、！？【】《》「」]*)?", re.I
)
_LINK_PAIRS = {"(": ")", "[": "]", "{": "}", "（": "）"}


def _link_text(raw: str) -> str:
    # Stop at a surrounding Markdown/prose delimiter, keeping balanced parts of the URL.
    expected = []
    for i, char in enumerate(raw):
        if char in _LINK_PAIRS:
            expected.append(_LINK_PAIRS[char])
        elif char in _LINK_PAIRS.values():
            if not expected or expected.pop() != char:
                raw = raw[:i]
                break
    return raw.rstrip(".,;:!?*")


MAX_LINKS = 3
LINK_PAGE_CHARS = 12000  # of a linked page, for the model that answers


def is_link(text: str) -> bool:
    return bool(_LINK_RE.fullmatch(str(text or "").strip()))


def links_in(question: str) -> list[str]:
    """The public pages a question points at. Reading them beats searching for them: a search
    may not know the page at all."""
    links: list[str] = []
    for link in _LINK_RE.findall(str(question or "")):
        link = _link_text(link)
        try:
            host = urlparse(link).hostname or ""
        except ValueError:
            continue
        if "." not in host or re.fullmatch(r"[\d.]+", host) or host.endswith((".local", ".internal", ".localhost")):
            continue
        if link not in links:
            links.append(link)
    return links[:MAX_LINKS]


def with_links(question: str, queries: list[str]) -> list[str]:
    """The keywords, after the links of the question: each link is a query of its own, answered by
    that page alone (process_web_search)."""
    links = links_in(question)
    return links + [query for query in queries if query not in links]


# ---------- how much of the paid sources one research may use ----------


class SearchMeter:
    """The calls one long research (深度研究) makes to each search provider, and how many it may
    still make to the ones that cost money past a free allowance. Shared by its searches, which run
    side by side in threads: a search holds one call of every limited provider it may ask, and
    settles for what it really called, so together they cannot overrun a limit."""

    def __init__(self, limits: Optional[dict[str, int]] = None, used: Optional[dict[str, int]] = None):
        self._lock = threading.Lock()
        self._limits = {name: max(0, int(limit)) for name, limit in (limits or {}).items()}
        self._used = {name: int(count) for name, count in (used or {}).items()}
        self._held: dict[str, int] = {}

    def limit(self, provider: str, calls: int) -> None:
        """At most ``calls`` in all for the whole research, the ones already made included."""
        with self._lock:
            self._limits[provider] = max(0, int(calls))

    def _room(self, provider: str) -> bool:
        limit = self._limits.get(provider)
        return limit is None or self._used.get(provider, 0) + self._held.get(provider, 0) < limit

    def hold(self) -> tuple[frozenset[str], frozenset[str]]:
        """``(held, withheld)``: the limited providers a search may ask now (a call of each is set
        aside until ``settle``), and the ones it may not."""
        with self._lock:
            held = frozenset(name for name in self._limits if self._room(name))
            for name in held:
                self._held[name] = self._held.get(name, 0) + 1
            return held, frozenset(self._limits) - held

    def settle(self, held: frozenset[str], calls: dict[str, int]) -> None:
        with self._lock:
            for name in held:
                self._held[name] = max(0, self._held.get(name, 0) - 1)
            for name, count in calls.items():
                if count > 0:
                    self._used[name] = self._used.get(name, 0) + int(count)

    @property
    def used(self) -> dict[str, int]:
        with self._lock:
            return dict(self._used)


# ---------- what the search engine adapter needs to know ----------


@dataclass(frozen=True)
class SearchScope:
    origin: str  # chat, hermes, answer, discuss, studio, haloclaw
    tier: str = ""
    pages: Optional[int] = None  # per keyword; None: as many as the admin set
    deadline: Optional[float] = None  # on time.monotonic()
    meter: Optional[SearchMeter] = None  # None: no limit of its own (an ordinary question)
    request: str = field(default_factory=lambda: uuid.uuid4().hex[:16])

    def seconds_left(self) -> Optional[float]:
        return None if self.deadline is None else self.deadline - time.monotonic()


_scope: ContextVar[Optional[SearchScope]] = ContextVar("web_search_scope", default=None)


def current_scope() -> Optional[SearchScope]:
    return _scope.get()


@contextmanager
def search_scope(
    origin: str,
    *,
    tier: str = "",
    pages: Optional[int] = None,
    seconds: Optional[float] = None,
    meter: Optional[SearchMeter] = None,
    request: str = "",
) -> Iterator[SearchScope]:
    """Searches started inside belong to this question. A scope inside another one keeps the outer
    question's id, so the second look of a research counts as part of it; ``request`` names the
    question outright (a research whose searches are started one by one, over several minutes)."""
    outer = _scope.get()
    ids = {"request": request} if request else {"request": outer.request} if outer is not None else {}
    scope = SearchScope(origin=origin, tier=tier, pages=pages,
                        deadline=None if seconds is None else time.monotonic() + seconds, meter=meter, **ids)
    token = _scope.set(scope)
    try:
        yield scope
    finally:
        _scope.reset(token)


# ---------- is the evidence good enough ----------

_PHRASE_SPLIT_RE = re.compile(
    r"[^0-9a-z\u3400-\u9fff.+#-]+"
    r"|对比|比较|区别|差异|以及|还有|分别|请问|帮我|查一下|查询|搜索|搜一下|看看|一下|告诉我|介绍|说说|总结|分析|推荐|梳理|版本|大?新闻|资讯|热点|链接|网址|网页|页面|文章|这?一?个|[这一]篇"
    r"|什么时候|什么|怎么样|怎么|如何|为什么|哪些|哪个|哪款|哪家|哪里|多少|是谁|几个|有没有|是不是|能不能|可以|需要"
    r"|最新|最近|目前|现在|今天|当前|今年|关于|情况|问题|[和与跟及或的了吗呢吧啊是有在对把给我你他她它这那]"
)
_CJK_RE = re.compile(r"[\u3400-\u9fff]")
_EN_FILLER = {
    "the", "and", "for", "with", "what", "which", "how", "why", "who", "when", "where", "does", "did", "is", "are",
    "was", "were", "of", "to", "in", "on", "vs", "or", "an", "a", "be", "it", "its", "this", "that", "do", "between",
    "compare", "latest", "current", "best", "me", "about", "can", "should", "i", "my", "from", "by", "at", "not",
}


def key_phrases(question: str) -> list[str]:
    """The things a question names, without the words that only ask."""
    phrases: list[str] = []
    for part in _PHRASE_SPLIT_RE.split(_LINK_RE.sub(" ", str(question or "")).lower()):
        for phrase in re.findall(r"[0-9a-z][0-9a-z.+#-]*|[\u3400-\u9fff]+", part or ""):
            phrase = phrase.strip(".-")
            if len(phrase) >= 2 and phrase not in _EN_FILLER and phrase not in phrases:
                phrases.append(phrase)
    return phrases


def missing_phrases(question: str, texts: list[str]) -> list[str]:
    """What the question names that no page mentions: a hint at what to look up next, not proof (a
    page may word it differently). Chinese counts as mentioned when most of its character pairs are."""
    pages = [text.lower() for text in texts if text]
    if not pages:
        return []

    def mentioned(phrase: str) -> bool:
        if not _CJK_RE.search(phrase):
            return any(phrase in page for page in pages)
        pairs = [phrase[i : i + 2] for i in range(len(phrase) - 1)]
        return any(sum(pair in page for pair in pairs) >= 0.6 * len(pairs) for page in pages)

    return [phrase for phrase in key_phrases(question) if not mentioned(phrase)][:5]


# "vivo X Fold6", "Beta", "GPT-6.2": what a question in Chinese writes in Latin letters is nearly
# always the name of a thing. Chinese words are left out: split by rule, most of those no page
# mentions are scraps ("个项目", "大新闻"), not things to look up.
_NAME_WORD_RE = re.compile(r"[0-9a-z][0-9a-z.+#-]*|\S", re.I)
NAME_MAX_WORDS = 4  # a longer run is a sentence or an error message
NAMES_QUESTION_CHARS = 300  # a longer question is mostly pasted text


def names_in(question: str) -> list[str]:
    """The products, projects and models a question written in Chinese names."""
    text = _LINK_RE.sub(" , ", str(question or ""))
    if len(text) > NAMES_QUESTION_CHARS or not _CJK_RE.search(text):
        return []
    names: list[str] = []
    run: list[str] = []
    for token in [*_NAME_WORD_RE.findall(text), ","]:
        word = token.strip(".-")
        if word and word[0].isascii() and word[0].isalnum() and word.lower() not in _EN_FILLER:
            run.append(word)
            continue
        name = " ".join(run)
        if len(run) <= NAME_MAX_WORDS and len(name) >= 2 and re.search(r"[a-z]", name, re.I) \
                and name.lower() not in map(str.lower, names):
            names.append(name)
        run = []
    return names


def absent_names(question: str, texts: list[str]) -> list[str]:
    """The names no page mentions, however the page spaces or hyphenates them."""
    def squeeze(text: str) -> str:
        return re.sub(r"[\s.\-]+", "", text.lower())

    names = names_in(question)
    pages = [squeeze(text) for text in texts if text] if names else []
    if not pages:
        return []
    return [name for name in names
            if any(len(word) >= 2 and not any(squeeze(word) in page for page in pages) for word in name.split())]


def lookup_query(question: str, absent: list[str]) -> str:
    """One keyword for the names the pages left out while covering another ("Alpha、Beta 分别支持离线模式吗"
    with pages about Alpha only: "Beta 支持离线模式"). None when nothing named was found: the
    keywords already asked for just that."""
    if not absent or len(absent) == len(names_in(question)):
        return ""
    subject = [phrase for phrase in key_phrases(question) if _CJK_RE.search(phrase)]
    return " ".join([*absent[:2], *subject[:3]])


def absent_note(absent: tuple[str, ...]) -> str:
    """What the answering model is told about the names no page mentions."""
    if not absent:
        return ""
    return (
        f"The web pages above do not mention: {', '.join(absent[:5])}. Unless a page covers it under another name, "
        "say plainly, in the user's language, that the search found nothing about it; do not carry over what the "
        "pages say about something else, and mark anything you add from memory as unverified."
    )


@dataclass(frozen=True)
class Evidence:
    pages: int
    missing: tuple[str, ...] = ()
    named: int = 0
    absent: tuple[str, ...] = ()  # names (names_in) no page mentions
    lookup: str = ""  # the keyword that looks them up, when it is worth one

    def is_weak(self, tier: SearchTier) -> bool:
        return self.pages < tier.weak or (self.named >= 2 and len(self.missing) * 2 > self.named)


def judge_results(question: str, results: list[Optional[dict]]) -> Evidence:
    """The evidence in process_web_search results: distinct pages with real text, and what the
    question names that none of them mentions."""
    texts: dict[str, str] = {}
    indexed = set()
    for result in results:
        result = result or {}
        for doc in result.get("docs") or []:
            text = str(doc.get("content") or "")
            if len(text) >= PAGE_MIN_CHARS:
                texts.setdefault(str((doc.get("metadata") or {}).get("source") or len(texts)), text)
        if result.get("collection_names"):
            # The page text went into the vector store; only its address is known here.
            indexed.update(result.get("filenames") or [])
    if indexed:
        return Evidence(pages=len(indexed | set(texts)))
    pages = list(texts.values())
    absent = absent_names(question, pages)
    return Evidence(len(texts), tuple(missing_phrases(question, pages)), len(key_phrases(question)),
                    tuple(absent), lookup_query(question, absent))


# ---------- running the keywords ----------

CUT_ENOUGH = "其他关键词已找到足够资料，不再等待"
CUT_TIMEOUT = "等待超时，已用查到的资料"


async def run_in_waves(
    queries: list[str],
    tier: SearchTier,
    run_one: Callable[[int, str], Awaitable[Any]],
    judge: Callable[[list[Any]], Evidence],
) -> list[tuple[str, Any, str]]:
    """``run_one(number, query)`` for the tier's keywords (and any link), together; the remaining ones only when
    ``judge`` finds their evidence weak (it is given finished outcomes only), and last one keyword for
    a name the pages leave out (``Evidence.lookup``). Returns ``(query, outcome, cut)`` for every keyword that
    was started: ``cut`` says why a slow one was left behind (its outcome is None).

    A keyword left behind is not awaited: its search sits in a thread that cannot be interrupted,
    and ends by itself at the scope's deadline."""
    def found(outcomes: list) -> Evidence:
        return judge([outcome for outcome in outcomes if outcome is not None])

    started = time.monotonic()
    done: list[tuple[str, Any, str]] = []
    first = sum(map(is_link, queries)) + max(1, tier.queries)
    for step in ("first", "rest", "lookup"):
        wave = queries[:first] if step == "first" else queries[first:]
        if step != "first":
            if not done or tier.hard_seconds - (time.monotonic() - started) < WAVE_MIN_SECONDS:
                break
            evidence = found([o for _, o, _ in done])
            if step == "rest" and not evidence.is_weak(tier):
                continue
            if step == "lookup":
                asked = {query.lower() for query, _, _ in done}
                wave = [evidence.lookup] if evidence.lookup and evidence.lookup.lower() not in asked else []
        if not wave:
            continue
        offset = len(done)
        tasks = [asyncio.ensure_future(run_one(offset + i, query)) for i, query in enumerate(wave, start=1)]
        try:
            cut = await _wait_for_enough(tasks, tier, started, [o for _, o, _ in done], found)
        except asyncio.CancelledError:
            for task in tasks:
                task.cancel()
            raise
        for query, task in zip(wave, tasks):
            if task.done():
                done.append((query, task.result(), ""))
            else:
                task.add_done_callback(lambda t: t.cancelled() or t.exception())
                task.cancel()
                done.append((query, None, cut))
    return done


async def _wait_for_enough(tasks, tier: SearchTier, started: float, earlier: list, judge) -> str:
    """Until every task is done, or the slow ones are not worth it; says which."""
    # Each wave gets its own soft wait: the second one starts because the first found too little.
    soft_seconds = time.monotonic() - started + tier.soft_seconds
    while True:
        running = [task for task in tasks if not task.done()]
        if not running:
            return ""
        elapsed = time.monotonic() - started
        if elapsed >= tier.hard_seconds:
            return CUT_TIMEOUT
        if elapsed >= soft_seconds:
            outcomes = [*earlier, *(task.result() for task in tasks if task.done())]
            evidence = judge(outcomes)
            # Pages about Alpha only are not enough while a keyword that may cover Beta still runs.
            if evidence.pages >= tier.enough and not evidence.lookup:
                return CUT_ENOUGH
        limit = min(soft_seconds, tier.hard_seconds) if elapsed < soft_seconds else tier.hard_seconds
        await asyncio.wait(running, timeout=max(0.05, limit - elapsed), return_when=asyncio.FIRST_COMPLETED)
