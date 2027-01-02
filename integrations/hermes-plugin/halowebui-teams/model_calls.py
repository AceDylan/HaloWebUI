"""Which models really work, read off llm-gateway's request log for HaloWebUI's 星港 (调度塔).

  GET /v1/halo-teams/model-calls?since=<the asker's midnight, Unix seconds>

Counts only: how many calls each model took today, in each of the last seven days and in the last
month, how long it took, which version and channel it reached last, what runs at this moment and
what kind of failure there was. No key, URL, client address, request or error text leaves this
module: an error is told by its kind (``kind_of``).

Names are what the clients ask for (``gpt-chat``), because that is what a feature is set to, with
two exceptions: a pool (``auto-chat``) is told by the models that answered for it, as they name
themselves, and what the real Codex clients ask for is told as ``codex``.

Behind that name stand two more: ``upstream``, the version the gateway sent the call as, and
``reported``, what the answer called itself, told only where that is another model. The gateway
writes down the sent one when an answer names none, so without ``reported`` nothing was confirmed.
"""

import re
import time
import urllib.parse
from threading import Lock

from .model_versions import _admin, _state

DAYS = 7
DAY = 86400
CACHE_SECONDS = 15
RECENT = 1000  # calls of the last 24 hours that are looked at one by one
FEED = 14
MOST_MODELS = 80
CODEX = "codex"
# The same user agent is worn by HaloWebUI for providers that want it; only the real ones ask for
# a version by its number.
_CODEX_ASKS = re.compile(r"^gpt-\d")
_POOL = re.compile(r"^auto(?!-fast)")
_NOBODY = ("auto", "ark-auto")  # a pool's own name instead of who answered
_NAME = re.compile(r"[\w.:/*-]{1,120}")
# Who asked, by the client's own word for itself.
_SOURCES = (
    (re.compile(r"halocamera", re.I), "camera"),
    (re.compile(r"codex[_-]?(?:exec|vscode|tui)", re.I), "codex"),
    (re.compile(r"claude-cli/.*\bcli\)", re.I), "claude"),
    (re.compile(r"admin-test|deploy-check|replay-test|cancel-check|selfcheck", re.I), "check"),
)
_KINDS = (
    ("limit", re.compile(r"429|rate.?limit|too many|quota|capacity|overloaded", re.I)),
    ("auth", re.compile(r"\b40[13]\b|unauthorized|forbidden|invalid.{0,12}key", re.I)),
    ("refuse", re.compile(r"safety|content.?filter|policy|unsupported|invalid.?value|\b400\b", re.I)),
    ("slow", re.compile(r"time.?out|deadline|no first|idle", re.I)),
    ("cut", re.compile(r"context canceled|stream error|reset|eof|broken pipe|refused|no such host|closed", re.I)),
)
_lock = Lock()
_kept = {}


def _int(value):
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else 0


def _name(value):
    return value if isinstance(value, str) and _NAME.fullmatch(value) else ""


def _at(text):
    """RFC 3339 with up to nine digits behind the second -> Unix seconds, 0 when it is none."""
    match = re.match(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)", text or "")
    if not match:
        return 0
    import calendar

    stamp = calendar.timegm(time.strptime(match.group(1), "%Y-%m-%dT%H:%M:%S"))
    zone = re.search(r"([+-])(\d\d):(\d\d)$", text)
    if zone:
        stamp -= (1 if zone.group(1) == "+" else -1) * (int(zone.group(2)) * 3600 + int(zone.group(3)) * 60)
    return stamp


def kind_of(status, error):
    """What sort of failure it was: limit, auth, refuse, slow, cut or down."""
    if status == 429:
        return "limit"
    if status in (401, 403):
        return "auth"
    for kind, pattern in _KINDS:
        if pattern.search(error or ""):
            return kind
    return "refuse" if status in (400, 422) else "down"


def _source(agent):
    return next((name for pattern, name in _SOURCES if pattern.search(agent or "")), "halo")


def _rows(by, since, **more):
    query = urllib.parse.urlencode({"by": by, "since": since, **more})
    return _admin("GET", "usage/summary?" + query).get("rows") or []


def _cell(row):
    requests = _int(row.get("requests"))
    gone = _int(row.get("canceled"))
    return {
        "n": requests,
        "bad": max(0, _int(row.get("failed")) - gone),
        "gone": gone,
        "ms": _int(row.get("avg_ms")),
        "tokens": _int(row.get("input_tokens")) + _int(row.get("output_tokens")),
        "cost": round(float(row.get("cost") or 0), 4),
    }


def _share(cell, part, whole):
    k = part / whole if whole else 0
    return {**cell, **{key: round(cell[key] * k) for key in ("n", "bad", "gone", "tokens")}, "cost": round(cell["cost"] * k, 4)}


def _plus(a, b):
    if not a:
        return b
    n = a["n"] + b["n"]
    return {
        **{key: a[key] + b[key] for key in ("n", "bad", "gone", "tokens")},
        "ms": round((a["ms"] * a["n"] + b["ms"] * b["n"]) / n) if n else 0,
        "cost": round(a["cost"] + b["cost"], 4),
    }


def _window(since):
    """{model: cell} of everything since then."""
    out = {}

    def put(name, cell):
        if cell["n"] > 0:
            out[name] = _plus(out.get(name), cell)

    codex = {r["group"]: _cell(r) for r in _rows("requested_model", since, client="codex") if _CODEX_ASKS.match(r.get("group") or "")}
    for row in _rows("requested_model", since):
        name = _name(row.get("group"))
        if not name:
            continue
        cell = _cell(row)
        if name in codex:
            theirs = codex[name]
            put(CODEX, theirs)
            cell = {**cell, "n": cell["n"] - theirs["n"], "bad": max(0, cell["bad"] - theirs["bad"]),
                    "gone": max(0, cell["gone"] - theirs["gone"]), "tokens": max(0, cell["tokens"] - theirs["tokens"]),
                    "cost": round(max(0, cell["cost"] - theirs["cost"]), 4)}
        if _POOL.match(name):
            found = [(_name(r.get("group")), _int(r.get("requests")), _int(r.get("failed"))) for r in _rows("model", since, model=name)]
            # model= also finds what was asked for by another name and led into this pool (auto-fast was, for
            # two days, and failed 230 times): then only the answers tell who works here
            strangers = sum(n for _, n, _ in found) > cell["n"]
            found = [one for one in found if one[0] and not one[0].startswith(_NOBODY)]
            answered = [(who, n - bad) for who, n, bad in found if n > bad]
            reached = answered if strangers and answered else [(who, n) for who, n, _ in found]
            whole = sum(n for _, n in reached)
            for who, n in reached:
                put(who, _share(cell, n, whole))
            if whole:
                continue
        put(name, cell)
    return dict(sorted(out.items(), key=lambda kv: -kv[1]["n"])[:MOST_MODELS])


def _iso(stamp):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(stamp))


def _told_as(record):
    asked = _name(record.get("requested_model"))
    if record.get("client") == "codex" and _CODEX_ASKS.match(asked):
        return CODEX
    # the same name and the same left out as in _window, or a call would be counted under one and shown under another
    answered = _name(record.get("final_model")) or _name(record.get("upstream_model"))
    return answered if _POOL.match(asked) and answered and not answered.startswith(_NOBODY) else asked


def _reported(record):
    """What the answer called itself, if that is another model than was sent: "z-ai/glm-5" is glm-5."""
    sent, said = _name(record.get("upstream_model")), _name(record.get("final_model"))
    bare = lambda name: name.split("/")[-1].lower()  # noqa: E731
    return said if sent and said and record.get("outcome") != "running" and bare(sent) != bare(said) else ""


def _line(record, now):
    current = record.get("current") or {}
    at = _at(record.get("time"))
    return {
        "id": str(record.get("id") or "")[:40],
        "model": _told_as(record),
        "upstream": _name(record.get("upstream_model") or current.get("upstream_model")),
        "reported": _reported(record),
        "channel": str(record.get("channel") or current.get("channel") or "")[:60],
        "at": at,
        "ms": _int(record.get("duration_ms")) or max(0, int((now - at) * 1000)),
        "source": _source(record.get("user_agent")),
    }


def _faults(now):
    """Failures of the last seven days, one row a model and kind. What the client broke off itself is none."""
    found = {}
    for outcome in ("failed", "interrupted"):
        query = urllib.parse.urlencode({"limit": 300, "since": "168h", "outcome": outcome, "running": 0})
        for record in _admin("GET", "usage?" + query).get("records") or []:
            error = str(record.get("error") or "")
            if "context canceled" in error or _source(record.get("user_agent")) == "check":
                continue
            model, kind = _told_as(record), kind_of(record.get("status"), error)
            if not model:
                continue
            row = found.setdefault((model, kind), {"model": model, "kind": kind, "n": 0, "at": 0, "status": 0, "channel": ""})
            row["n"] += 1
            at = _at(record.get("time"))
            if at >= row["at"]:
                row.update(at=at, status=_int(record.get("status")), channel=str(record.get("channel") or "")[:60])
    return sorted(found.values(), key=lambda r: (-r["n"], -r["at"]))[:12]


def _served(state):
    """Names and patterns the gateway has a working channel for: whoever fits none cannot be called."""
    out = set()
    for channel in state.get("channels") or []:
        if channel.get("disabled"):
            continue
        for name in [*(channel.get("models") or []), *(channel.get("model_map") or {})]:
            if _name(name):
                out.add(name.lower())
    return sorted(out)[:400]


def read(since):
    """*since*: the midnight of whoever asks; anything older than a day and a bit is taken as now."""
    now = time.time()
    midnight = int(since) if now - 26 * 3600 < since <= now else int(now - DAY)
    with _lock:
        kept = _kept.get(midnight)
        if kept and now - kept[0] < CACHE_SECONDS:
            return kept[1]
    # Each window reaches from one midnight until now; one less the next younger is that day alone.
    reach = [_window(_iso(midnight - DAY * back)) for back in range(DAYS)]
    days = [{name: cell["n"] for name, cell in reach[0].items()}]
    for older, younger in zip(reach[1:], reach):
        days.append({name: cell["n"] - younger.get(name, {"n": 0})["n"] for name, cell in older.items()
                     if cell["n"] > younger.get(name, {"n": 0})["n"]})
    records = _admin("GET", f"usage?limit={RECENT}&since=24h").get("records") or []
    running, latest, hours, sources, feed = [], {}, {}, {}, []
    for record in records:
        line = _line(record, now)
        name = line["model"]
        if not name:
            continue
        if record.get("outcome") == "running":
            running.append(line)
            continue
        ok = record.get("outcome") == "succeeded"
        if len(feed) < FEED:
            feed.append({**line, "ok": ok, "gone": record.get("outcome") == "canceled"})
        if ok and name not in latest:
            latest[name] = {key: line[key] for key in ("upstream", "reported", "channel", "at", "ms")}
        hours.setdefault(name, [0] * 24)[max(0, min(23, 23 - int((now - line["at"]) // 3600)))] += 1
        sources[line["source"]] = sources.get(line["source"], 0) + 1
    found = {
        "at": int(now),
        "midnight": midnight,
        "today": reach[0],
        "week": reach[-1],
        "month": _window("720h"),
        "days": days,
        "running": running[:40],
        "latest": latest,
        "hours": hours,
        "sources": sources,
        "feed": feed,
        "faults": _faults(now),
        "served": _served(_state()),
    }
    with _lock:
        _kept.clear()
        _kept[midnight] = (now, found)
    return found
