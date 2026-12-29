"""The 协作台 outside HaloWebUI: settings and the calls back into HaloWebUI.

A team started from Telegram is still a HaloWebUI team (its owner, plan and approval live in
HaloWebUI's ``agent_team`` table), so Hermes asks HaloWebUI to create, approve, cancel or re-plan
it — ``/api/v1/teams/hermes/*``, authenticated with this gateway's own API key (the key
HaloWebUI uses to call it) and the HaloWebUI user named in ``X-Halo-Owner``. Once a team runs,
everything happens on its board here and needs no call back.

Settings: ``~/.hermes/halo-teams.json`` (``HALO_TEAMS_LINK_FILE`` overrides), read again when it
changes::

    {
      "halowebui": {"url": "http://127.0.0.1:3000", "public_url": "https://host.acedylan.us:3001"},
      "telegram": {"owners": {"<telegram user id>": "<HaloWebUI user id>"},
                   "notify_web_teams": true},
      "qqbot": {"owners": {"<QQ user openid>": "<HaloWebUI user id>"}}
    }

``owners`` is who may drive teams from Telegram (and whose teams notify which chat: a private
chat's id is the user's id). ``notify_web_teams`` (default true): teams started in the browser
also tell the owner's Telegram when a member asks something, a task fails, or the team finishes —
unless the team's page is open in front of them. ``qqbot.owners``: who may use 精答 / 讨论 / 自动分流
and 协作台 from QQ private chats (see remote.py).
"""

from __future__ import annotations

import json
import os
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional

from .common import logger

_cache: dict = {"mtime": None, "data": {}}
_lock = threading.Lock()


def config_path() -> Path:
    override = os.environ.get("HALO_TEAMS_LINK_FILE")
    if override:
        return Path(override)
    from hermes_constants import get_hermes_home

    return Path(get_hermes_home()) / "halo-teams.json"


def config() -> dict:
    path = config_path()
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return {}
    with _lock:
        if _cache["mtime"] != mtime:
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                logger.warning("halowebui-teams: %s is not valid JSON; Telegram link off", path)
                data = {}
            _cache.update(mtime=mtime, data=data if isinstance(data, dict) else {})
        return _cache["data"]


def _section(name: str) -> dict:
    value = config().get(name)
    return value if isinstance(value, dict) else {}


def owners(platform: str = "telegram") -> dict[str, str]:
    raw = _section(platform).get("owners")
    return {str(k): str(v) for k, v in raw.items() if k and v} if isinstance(raw, dict) else {}


def owner_for(platform: str, user_id: Any) -> Optional[str]:
    """The HaloWebUI user a Telegram / QQ user acts as (None: not linked)."""
    return owners(platform).get(str(user_id or "")) if user_id not in (None, "") else None


def owner_for_telegram(user_id: Any) -> Optional[str]:
    """The HaloWebUI user a Telegram user drives teams as (None: not linked)."""
    return owner_for("telegram", user_id)


def telegram_chat_for(owner: Any) -> Optional[str]:
    """The private chat of the Telegram user linked to a HaloWebUI user."""
    for tg_user, halo_user in owners().items():
        if halo_user == str(owner or ""):
            return tg_user
    return None


def notify_web_teams() -> bool:
    return _section("telegram").get("notify_web_teams", True) is not False


def telegram_progress_enabled() -> bool:
    return _section("telegram").get("progress_updates", True) is not False


def qq_progress_enabled() -> bool:
    return _section("qqbot").get("progress_updates", True) is not False


def public_url(path: str = "") -> str:
    base = str(_section("halowebui").get("public_url") or "").rstrip("/")
    return base + path if base else ""


def team_url(team_id: str, suffix: str = "") -> str:
    return public_url(f"/teams/{team_id}{suffix}")


class HaloError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _api_key() -> str:
    return os.environ.get("API_SERVER_KEY", "").strip()


def configured() -> bool:
    """Calls back into HaloWebUI are possible (its URL is set and the gateway has its API key)."""
    return bool(str(_section("halowebui").get("url") or "").strip() and _api_key())


TEAMS_PREFIX = "/api/v1/teams/hermes"
REMOTE_PREFIX = "/api/v1/remote"


def call(method: str, path: str, owner: str, body: Any = None, *, timeout: float = 30,
         prefix: str = TEAMS_PREFIX) -> Any:
    """One call to HaloWebUI's Hermes routes (the 协作台's by default) as *owner*."""
    raw = _request(method, prefix + path, owner, body, timeout=timeout)
    try:
        return json.loads(raw or b"{}")
    except ValueError:
        raise HaloError(502, "HaloWebUI 返回的不是 JSON") from None


def fetch(path: str, owner: str, *, timeout: float = 60, prefix: str = REMOTE_PREFIX) -> bytes:
    """The raw body of a GET (a picture)."""
    return _request("GET", prefix + path, owner, None, timeout=timeout, accept="*/*")


def _request(method: str, path: str, owner: str, body: Any, *, timeout: float, accept: str = "application/json") -> bytes:
    base = str(_section("halowebui").get("url") or "").rstrip("/")
    key = _api_key()
    if not base or not key:
        raise HaloError(503, "协作台和 Telegram 还没有接通（halo-teams.json 缺 halowebui.url 或网关没有 API_SERVER_KEY）")
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    request = urllib.request.Request(
        f"{base}{path}", data=data, method=method,
        headers={"X-Hermes-Key": key, "X-Halo-Owner": str(owner), "Content-Type": "application/json",
                 "Accept": accept},
    )
    # HaloWebUI is local: never through a proxy from the environment.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            payload = json.loads(exc.read() or b"{}")
            detail = payload.get("detail") if isinstance(payload, dict) else ""
        except (ValueError, OSError):
            pass
        if isinstance(detail, list):  # FastAPI validation errors
            detail = "；".join(str(d.get("msg") or d) for d in detail if isinstance(d, dict))[:300]
        raise HaloError(exc.code, str(detail or f"HaloWebUI 返回 {exc.code}")[:500]) from None
    except (urllib.error.URLError, OSError, TimeoutError) as exc:
        raise HaloError(502, f"连不上 HaloWebUI：{type(exc).__name__}") from None
    return raw


def create(owner: str, goal: str, origin: dict, auto_start: bool = False, workflow: str = "auto",
           runner_prefs: Optional[dict] = None, work_preset: str = "") -> dict:
    body = {"goal": goal, "origin": origin, **({"auto_start": True} if auto_start else {}),
            **({"workflow": workflow} if workflow and workflow != "auto" else {}),
            **({"runner_prefs": runner_prefs} if runner_prefs else {}),
            **({"work_preset": work_preset} if work_preset else {})}
    return call("POST", "/teams", owner, body, timeout=60)


def get(owner: str, team_id: str) -> dict:
    return call("GET", f"/teams/{team_id}", owner)


def recent(owner: str) -> list:
    body = call("GET", "/teams", owner, timeout=40)
    return body.get("teams") or [] if isinstance(body, dict) else []


def approve(owner: str, team_id: str, *, revision: str = "") -> dict:
    return call("POST", f"/teams/{team_id}/approve", owner, {"plan_revision": revision} if revision else {}, timeout=90)


def cancel(owner: str, team_id: str, *, revision: str = "") -> dict:
    return call("POST", f"/teams/{team_id}/cancel", owner, {"plan_revision": revision} if revision else {})


def replan(owner: str, team_id: str, feedback: str, *, revision: str = "") -> dict:
    return call("POST", f"/teams/{team_id}/replan", owner, {"feedback": feedback[:2000], **({"plan_revision": revision} if revision else {})})


def continue_stopped(owner: str, team_id: str) -> dict:
    """「接着做」 on a stopped team's card: HaloWebUI checks it (a part of a 跨项目协作) and asks Hermes back."""
    return call("POST", f"/teams/{team_id}/continue", owner, {}, timeout=60)


def stop(owner: str, team_id: str) -> dict:
    """Stop a team at work: {"state", "stop_confirmed", "unconfirmed_tasks", …}."""
    return call("POST", f"/teams/{team_id}/stop", owner, {}, timeout=60)


def sync(owner: str, team_id: str) -> dict:
    """A change applied here reopened a finished team: HaloWebUI reads its live state again."""
    return call("POST", f"/teams/{team_id}/sync", owner, {}, timeout=30)


def concluded(owner: str, team_id: str, *, telegram: bool) -> dict:
    """The lead has written the team's conclusion: HaloWebUI puts it in the chat the team was
    started from, if any (``telegram``: the finish is told there too, so no second push)."""
    return call("POST", f"/teams/{team_id}/concluded", owner, {"telegram": bool(telegram)}, timeout=60)


def illustrated(owner: str, team_id: str) -> dict:
    """The result's picture is drawn: HaloWebUI adds it to the owner's image studio gallery."""
    return call("POST", f"/teams/{team_id}/illustrated", owner, {}, timeout=60)


def vault_archived(owner: str, team_id: str) -> dict:
    return call("POST", f"/teams/{team_id}/vault-archived", owner, {}, timeout=8)


def save_knowledge(owner: str, team_id: str) -> dict:
    """「存入知识库」: an admin's conclusion into Obsidian (``vault_path``), anyone else's into 「协作结论」."""
    return call("POST", f"/teams/{team_id}/knowledge", owner, {}, timeout=180)


# --- 精答 / 讨论 / 自动分流 (remote.py) -------------------------------------------------------------

def remote_start(owner: str, kind: str, question: str, key: str, origin: Optional[dict] = None) -> dict:
    """Start a 精答 / discussion / 自动分流 for *owner*; {"kind", "id"}. ``origin``: the Telegram / QQ
    chat it came from — a team 自动分流 starts sends its plan there to approve."""
    body = {"question": question[:8000], "key": key[:512], **({"origin": origin} if origin else {})}
    return call("POST", f"/{kind}", owner, body, timeout=90, prefix=REMOTE_PREFIX)


def remote_state(owner: str, kind: str, run_id: str) -> dict:
    return call("GET", f"/{kind}/{run_id}", owner, prefix=REMOTE_PREFIX)


def clarify(owner: str, chat_id: str, ask_id: str, execution_id: str, picks: dict, text: str) -> Optional[dict]:
    """The answer to a discussion's 「开聊前先问一句」; its questions as they are now (None: past answering)."""
    return call("POST", f"/discuss/{chat_id}/clarify", owner, {"ask_id": ask_id, "execution_id": execution_id,
                                                               "picks": picks, "text": text}, prefix=REMOTE_PREFIX).get("clarify")


def remote_picture(owner: str, kind: str, run_id: str) -> bytes:
    return fetch(f"/{kind}/{run_id}/picture", owner)


# --- a reply to a HaloWebUI push (chat_reply.py) ---------------------------------------------------

def chat_reply(owner: str, chat_id: str, text: str, key: str, *, approval: bool = False, approval_ref: str = "") -> dict:
    """Hand a Telegram reply over to the chat it answers: {"kind": "approval" | "steer" | "chat", ...}
    (``message_id`` of the answer to read back for "chat"). ``approval``: the message replied to is
    an approval's push."""
    body = {"text": text[:8000], "key": key[:512], "platform": "telegram",
            **({"approval": True, "approval_ref": approval_ref} if approval else {})}
    return call("POST", f"/chat/{chat_id}/reply", owner, body, timeout=60, prefix=REMOTE_PREFIX)


def chat_reply_state(owner: str, chat_id: str, message_id: str) -> dict:
    return call("GET", f"/chat/{chat_id}/reply/{message_id}", owner, prefix=REMOTE_PREFIX)


def chat_file(owner: str, chat_id: str, file_id: str) -> bytes:
    return fetch(f"/chat/{chat_id}/file/{file_id}", owner, timeout=300)
