"""额度受限的提醒: Telegram buttons and QQ replies for the tasks (and releases) waiting for a decision.

One message per account and chat, not one per task: every task of the user's teams that stopped on the
same account is on it (``quota_holds.group_of``), one choice settles all of them, 「逐个处理」 splits it
up. A task that joins later is added to the message that is there, without another ping. The message
shows what the holds say now, so a choice made on the page, in the chat card or in the other app
changes it too — and pressing an old button only says what was already picked.

Store: ``<hermes home>/halo-teams/quota-notices.json``: a short id (it fits Telegram's 64 bytes of button
data) → the message and the holds on it. Nothing here decides or remembers a decision: that is
``quota_holds`` (the team's own record).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Optional

from . import card_text, link, quota, quota_holds, runners
from .common import board_slug, logger, now, read_team

SETTLE = 6                  # tasks of one account stop within seconds of each other: one message
KEEP_ON = 6 * 3600          # a task that joins later goes on the message that is there while it is this young
QQ_AGAIN = 10 * 60          # QQ cannot edit: a longer list is sent again at most this often
REFRESH = 10 * 60           # how often an open message's remaining time is brought up to date
STORE_DAYS = 14
BARE_NUMBER = 30 * 60       # 「1」 alone answers a QQ message only this long after it
CALLBACKS = ("qw", "qr", "qs", "qp", "qx", "qk", "qe", "qy", "qb", "qo")
LIGHTS = {"green": "🟢", "red": "🔴", "grey": "⚫", "white": "⚪"}

RETRY_SEND = 60             # a message that could not be sent is tried again after this long

_lock = threading.Lock()
_failed: dict[tuple, float] = {}
_shown: dict[str, tuple] = {}


# --- the store ---------------------------------------------------------------------------------------------

def _store_path() -> Path:
    override = os.environ.get("HALO_TEAMS_QUOTA_STORE")
    if override:
        return Path(override)
    from hermes_constants import get_hermes_home

    return Path(get_hermes_home()) / "halo-teams" / "quota-notices.json"


def _load() -> dict:
    try:
        data = json.loads(_store_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _save(data: dict) -> None:
    path = _store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    cutoff = time.time() - STORE_DAYS * 86400
    data = {k: v for k, v in data.items() if (v.get("at") or 0) >= cutoff}
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def entries() -> dict:
    with _lock:
        return _load()


def _put(gid: str, entry: Optional[dict] = None, **fields: Any) -> None:
    with _lock:
        data = _load()
        if entry is not None:
            data[gid] = entry
        elif gid in data:
            data[gid].update(fields)
        else:
            return
        _save(data)


# --- what the holds say now -----------------------------------------------------------------------------------

def _row(team: dict, hold: dict) -> dict:
    project = (team.get("project") or {}).get("name") or ""
    return {**hold, "team": team["team_id"], "team_title": team.get("title") or "协作", "project": project}


def _live(team_id: str) -> dict[str, dict]:
    """The team's holds by task key."""
    team = read_team(board_slug(team_id)) or {}
    return {h["task_id"]: _row(team, h) for h in quota_holds.public_holds(team)} if team.get("team_id") else {}


def _refs(entry: dict) -> list[dict]:
    return [r for r in entry.get("holds") or [] if isinstance(r, dict)]


def current(entry: dict) -> tuple[list[dict], list[str]]:
    """(the entry's holds that are still there, what became of the others)."""
    rows, gone, seen = [], [], {}
    for ref in _refs(entry):
        live = seen.setdefault(ref["team"], _live(ref["team"]))
        hold = live.get(ref["key"])
        if hold and hold["id"] == ref["hold"]:
            rows.append(hold)
            continue
        team = read_team(board_slug(ref["team"])) or {}
        done = quota_holds.decided(team, ref["hold"])
        what = quota_holds.ACTION_LABELS.get((done or {}).get("action"), "已经处理")
        if (done or {}).get("action") == "switch" and done.get("to"):
            what = f"换 {done['to']} 接手"
        gone.append(f"{ref.get('name') or ref['key']}：{what}")
    return rows, gone


def waiting_for_you(rows: list[dict]) -> list[dict]:
    """What a choice on the message is for: the ones not decided yet, else all of them (a change of mind)."""
    return [r for r in rows if r["state"] == quota_holds.ASK] or rows


# --- the text --------------------------------------------------------------------------------------------------

def _name(row: dict) -> str:
    where = row.get("project") or row.get("team_title") or ""
    task = row.get("title") or "" if row["task_id"] == quota_holds.RELEASE else " ".join(filter(None, (row.get("key"), row.get("title"))))
    prefix = "发布 · " if row["task_id"] == quota_holds.RELEASE else ""
    return " · ".join(filter(None, (_clip(where, 24), prefix + _clip(task, 50))))


def _clip(text: Any, limit: int) -> str:
    from .notify import clip

    return clip(text, limit)


def reset_line(rows: list[dict]) -> str:
    resets = [int(r["reset_at"]) for r in rows if r.get("reset_at")]
    if not resets:
        return "恢复时间未知"
    reset = max(resets)
    return f"预计恢复：北京时间 {quota.beijing(reset)}" + (f"（还有 {quota.left(reset)}）" if reset > now() else "，正在重新检查")


def message(entry: dict, rows: list[dict], *, picker: bool = False, extra: str = "") -> str:
    """The message (Telegram HTML; QQ gets it without the tags)."""
    from .notify import clip, esc

    asking = [r for r in rows if r["state"] == quota_holds.ASK]
    tail = "额度受限，等你决定" if asking else ("等额度恢复" if any(r["state"] == quota_holds.WAITING for r in rows) else "保持暂停")
    lamp = card_text.YOURS if asking else card_text.QUOTA
    first = rows[0]
    if len(rows) == 1:
        lines = card_text.head(first["team"], "", clip(first.get("team_title"), 60), tail, lamp=lamp)
        where = f"📁 {esc(first['project'])}" if first.get("project") else ""
        task = _name({**first, "project": "", "team_title": ""})
        done, left = (first.get("progress") or {}).get("done") or [], (first.get("progress") or {}).get("open") or []
        lines += [line for line in (
            where, f"🧩 {esc(task)}" + (f"（{esc(first['member'])}）" if first.get("member") else ""),
            f"⏸ {esc(first.get('runner_label') or first['runner'])}：{esc(first['window_label'])}已用完",
            f"🕒 {esc(reset_line(rows))}",
            "✓ 已完成：" + esc(clip("、".join(done), 300)) if done else "",
            "○ 未完成：" + esc(clip("、".join(left), 300)) if left else "",
            "💾 工作区和已有改动都保留着。",
            "" if first["state"] == quota_holds.ASK else f"➡️ {esc(first['status'])}",
            f"<i>{esc(first['note'])}</i>" if first.get("note") else "") if line]
    else:
        lines = card_text.head(None, "", f"{first.get('runner_label') or first['runner']} {first['window_label']}已用完",
                               f"{len(rows)} 个任务" + ("等你决定" if len(asking) == len(rows) else ""), lamp=lamp)
        lines.append(f"🕒 {esc(reset_line(rows))}")
        lines.append(card_text.blockquote(
            f"{i}. {esc(_name(r))} · {esc({quota_holds.ASK: '等你决定'}.get(r['state'], r['status']))}" for i, r in enumerate(rows, 1)))
        lines.append("💾 工作区和已有改动都保留着；没有依赖它们的任务照常进行。")
        if asking and len(asking) < len(rows):
            lines.append(f"<i>下面的选择只对还在等你决定的 {len(asking)} 个生效。</i>")
    if picker:
        lines += ["", "<b>换谁接手</b>", *(f"{LIGHTS[r['light']]} {esc(r['name'])} · {esc(clip(r['text'], 60))}" for r in _table(rows))]
    if extra:
        lines += ["", extra]
    return "\n".join(lines)


def _table(rows: list[dict]) -> list[dict]:
    """The runners to choose from: the configured backups first, the one that stopped not at all."""
    backup = [n for r in rows for n in r.get("backup") or []]
    stopped = {r["runner"] for r in rows}
    release = any(r["task_id"] == quota_holds.RELEASE for r in rows)
    table = [r for r in quota.runner_table() if r["name"] not in stopped and not (release and r["family"] == "hermes")]
    order = {n: i for i, n in enumerate(dict.fromkeys(backup))}
    light = {"green": 0, "white": 1, "red": 2, "grey": 3}
    return sorted(table, key=lambda r: (light[r["light"]], order.get(r["name"], 99)))


def buttons(gid: str, rows: list[dict]) -> list:
    known = any(r.get("reset_at") for r in rows)
    out = []
    if any(r["state"] != quota_holds.WAITING for r in rows):
        out.append([("🕒 等额度恢复后自动继续" if known else "🕒 定期检查，恢复后继续", f"cb:qw:{gid}")])
    out.append([("▶ 立即重试", f"cb:qr:{gid}"), ("🔄 换 Runner", f"cb:qs:{gid}")])
    last = [("⏹ 终止", f"cb:qe:{gid}")]
    if any(r["state"] != quota_holds.PAUSED for r in rows):
        last.insert(0, ("⏸ 保持暂停", f"cb:qk:{gid}"))
    out.append(last)
    if len(rows) > 1:
        out.append([("🔀 逐个处理", f"cb:qo:{gid}")])
    if url := link.team_url(rows[0]["team"]):
        out.append([("🌐 打开协作台", "url:" + url)])
    return out


def _picker_buttons(gid: str, rows: list[dict]) -> list:
    names = [r for r in _table(rows) if r["light"] in ("green", "white")][:8]
    pairs = [(f"{LIGHTS[r['light']]} {r['name']}", f"cb:qp:{gid}:{r['name']}") for r in names]
    return [*(pairs[i:i + 2] for i in range(0, len(pairs), 2)), [("← 返回", f"cb:qb:{gid}")]]


def _sig(rows: list[dict]) -> str:
    left = {r["id"]: int(max(0, int(r.get("reset_at") or 0) - now()) // REFRESH) for r in rows}
    return hashlib.sha256(json.dumps([[r["id"], r["state"], r.get("reset_at"), r.get("next_check"), r.get("note"), left[r["id"]]]
                                      for r in rows]).encode()).hexdigest()[:16]


# --- sending --------------------------------------------------------------------------------------------------

def _target(team: dict) -> Optional[dict]:
    """Where this team's quota notices go: its own chat (Telegram, or QQ for a team started there)."""
    from . import notify, remote

    origin = team.get("origin") if isinstance(team.get("origin"), dict) else {}
    if notify._own_qq_origin(origin, team.get("owner")):
        if not remote.ready("qqbot"):
            return None
        return {"platform": "qqbot", "chat_id": str(origin["chat_id"]), "thread_id": str(origin.get("thread_id") or "")}
    from . import tg

    if not tg.ready():
        return None
    target = notify.target_for(team)
    return {"platform": "telegram", "chat_id": str(target["chat_id"]), "thread_id": str(target.get("thread_id") or "")} if target else None


def _tell_halowebui(slugs: list[str]) -> None:
    """The list and 任务中心 read a team only when someone looks: tell them when its pauses change."""
    if not link.configured():
        return
    states = {}
    for slug in slugs:
        team = read_team(slug) or {}
        if team.get("team_id") and team.get("owner"):
            states[slug] = (str(team["owner"]), team["team_id"], sorted((h["id"], h["state"]) for h in quota_holds.public_holds(team)))
    changed = [_shown.get(slug) or states[slug] for slug in {*_shown, *states} if _shown.get(slug) != states.get(slug)]
    _shown.clear()
    _shown.update(states)

    def sync() -> None:
        for owner, team_id, _holds in changed:
            try:
                link.sync(owner, team_id)
            except link.HaloError as exc:
                logger.info("halowebui-teams: HaloWebUI sync of %s: %s", team_id, exc.message)

    if changed:
        threading.Thread(target=sync, name="halo-quota-sync", daemon=True).start()


def tick(slugs: list[str]) -> None:
    """Once per bridge loop, with the boards that have holds now."""
    _tell_halowebui(slugs)
    known = entries()
    still = {gid: e for gid, e in known.items() if not e.get("closed")}
    if not slugs and not still:
        return
    for gid, entry in still.items():
        try:
            _refresh(gid, entry)
        except Exception:  # noqa: BLE001 — one message that cannot be updated does not keep the others back
            logger.warning("halowebui-teams: could not update quota notice %s", gid, exc_info=True)
    on = {ref["hold"] for e in entries().values() for ref in _refs(e)}
    fresh: dict[tuple, dict] = {}
    from . import notify

    for slug in slugs:
        team = read_team(slug) or {}
        if not team.get("team_id") or notify.watching(team["team_id"]):
            continue  # it is on the page in front of them; told here if they leave without deciding
        rows = [r for r in (_row(team, h) for h in quota_holds.public_holds(team))
                if r["state"] == quota_holds.ASK and r["id"] not in on]
        target = _target(team) if rows else None
        if target is None:
            continue
        for row in rows:
            key = (str(team.get("owner") or ""), *target.values(), row["group"])
            fresh.setdefault(key, {"target": target, "owner": str(team.get("owner") or ""), "group": row["group"], "rows": []})["rows"].append(row)
    for key, found in fresh.items():
        if time.time() - _failed.get(key, 0) < RETRY_SEND or now() - min(int(r["created_at"]) for r in found["rows"]) < SETTLE:
            continue
        _failed.pop(key, None)
        if not _tell(found):
            _failed[key] = time.time()


def _ref(row: dict) -> dict:
    return {"team": row["team"], "key": row["task_id"], "hold": row["id"], "name": _name(row)}


def _tell(found: dict) -> bool:
    target, stamp = found["target"], time.time()
    for gid, entry in entries().items():
        if (not entry.get("closed") and not entry.get("single") and entry.get("owner") == found["owner"] and entry.get("group") == found["group"]
                and all(str(entry.get(k) or "") == target[k] for k in target) and stamp - entry["at"] < KEEP_ON):
            entry = {**entry, "holds": [*_refs(entry), *(_ref(r) for r in found["rows"])]}
            if target["platform"] == "qqbot" and stamp - (entry.get("sent_at") or 0) < QQ_AGAIN:
                return True  # comes with the next one; the list on the page has it already
            _put(gid, holds=entry["holds"])
            _refresh(gid, entry, again=True)
            return True
    return _send_new(found["owner"], found["group"], target, found["rows"]) is not None


def _send_new(owner: str, group: str, target: dict, rows: list[dict], *, single: bool = False) -> Optional[str]:
    gid = secrets.token_hex(4)
    entry = {"owner": owner, "group": group, **target, "holds": [_ref(r) for r in rows], "at": time.time(), "sent_at": time.time(),
             "sig": _sig(rows), **({"single": True} if single else {})}
    if target["platform"] == "qqbot":
        entry["n"] = _next_number(target["chat_id"])
        if not _send_qq(entry, rows):
            return None
    else:
        from . import tg

        message_id = tg.send(target["chat_id"], message(entry, rows), buttons(gid, rows), thread_id=target["thread_id"] or None,
                             delivery_key=f"quota:{rows[0]['id']}:{len(rows)}")
        if message_id is None:
            return None
        entry["message_id"] = message_id
    _put(gid, entry)
    return gid


def _refresh(gid: str, entry: dict, *, again: bool = False) -> None:
    rows, gone = current(entry)
    qq = entry.get("platform") == "qqbot"
    if not rows:
        if not qq:
            _edit(entry, _closing(entry, gone), [])
        _put(gid, closed=True)
        return
    sig = _sig(rows)
    if qq:
        if again and _send_qq(entry, rows):
            _put(gid, sent_at=time.time(), sig=sig)
        return
    if sig == entry.get("sig") and not again:
        return
    how = _edit(entry, message(entry, rows), buttons(gid, rows))
    if how == "gone":
        _put(gid, closed=True)  # deleted by the user: what still waits is told anew only for new holds
    elif how != "failed":
        _put(gid, sig=sig)


def _closing(entry: dict, gone: list[str]) -> str:
    from .notify import esc

    return "\n".join([f"{card_text.DONE} <b>额度暂停已处理</b>", *(f"• {esc(line)}" for line in gone)])


def _edit(entry: dict, text: str, rows: list) -> str:
    from . import tg

    return tg.edit(entry["chat_id"], entry["message_id"], text, rows)


# --- Telegram buttons ---------------------------------------------------------------------------------------------

async def on_callback(query: Any, owner: str, parts: list[str]) -> None:
    """``ht:<action>:<notice>[:<runner>[:<t|r>]]`` (tg._handle_callback)."""
    from .teams import TeamError

    action, gid = parts[1], parts[2]
    entry = await asyncio.to_thread(lambda: entries().get(gid))
    if not entry or entry.get("owner") != owner:
        await query.answer("这条提醒已经过期，请打开协作台看最新状态", show_alert=True)
        return
    rows, gone = await asyncio.to_thread(current, entry)
    if not rows:
        await query.answer(_short("；".join(gone) or "已经处理过了"), show_alert=True)
        await asyncio.to_thread(_refresh, gid, entry)
        return
    actor = str(getattr(query.from_user, "first_name", "") or "")
    if action == "qs":
        await query.answer()
        await _show(entry, message(entry, rows, picker=True), _picker_buttons(gid, rows))
        return
    if action == "qp" and len(parts) > 3:
        await query.answer()
        ask = f"<b>改由 {_esc(parts[3])} 接手</b>，会先写好交接摘要。换哪些？"
        await _show(entry, message(entry, rows, extra=ask), [
            [("只换这次的任务", f"cb:qx:{gid}:{parts[3]}:t"), ("本轮后续也换", f"cb:qx:{gid}:{parts[3]}:r")],
            [("← 返回", f"cb:qs:{gid}")]])
        return
    if action == "qe":
        await query.answer()
        await _show(entry, message(entry, rows, extra="<b>终止后不再自动继续</b>；已有改动和提交都保留，之后还能重试。"),
                    [[("⏹ 确认终止", f"cb:qy:{gid}"), ("← 返回", f"cb:qb:{gid}")]])
        return
    if action == "qb":
        await query.answer()
        await _show(entry, message(entry, rows), buttons(gid, rows))
        return
    if action == "qo":
        await query.answer("已拆成每个任务一条")
        await asyncio.to_thread(_split, gid, entry, rows)
        return
    kwargs: dict[str, Any] = {}
    if action == "qx" and len(parts) > 4:
        kwargs = {"runner": parts[3], "scope": "round" if parts[4] == "r" else "task"}
    choice = {"qw": "wait", "qr": "retry", "qx": "switch", "qk": "keep", "qy": "terminate"}.get(action)
    if choice is None or (choice == "switch" and not kwargs):
        await query.answer("按钮已失效")
        return
    try:
        said = await asyncio.to_thread(decide, entry, rows, choice, actor=actor, via="telegram", **kwargs)
    except TeamError as exc:
        await query.answer(_short(exc.message), show_alert=True)
        return
    await query.answer(_short(said))
    await asyncio.to_thread(lambda: _refresh(gid, {**entry, "sig": ""}))


async def _show(entry: dict, text: str, rows: list) -> None:
    from . import tg

    await tg.aedit(entry["chat_id"], entry["message_id"], text, rows)


def _split(gid: str, entry: dict, rows: list[dict]) -> None:
    target = {k: str(entry.get(k) or "") for k in ("platform", "chat_id", "thread_id")}
    for row in rows:
        _send_new(entry["owner"], entry["group"], target, [row], single=True)
    _put(gid, closed=True)
    _edit(entry, f"🔀 {len(rows)} 个任务已拆开，下面逐个选。", [])


def _short(text: str) -> str:
    from .notify import clip

    return clip(text, 190)


def _esc(text: Any) -> str:
    from .notify import esc

    return esc(text)


# --- one choice for every hold on the message ------------------------------------------------------------------------

def decide(entry: dict, rows: list[dict], action: str, *, actor: str, via: str, runner: str = "", scope: str = "task") -> str:
    """Carry it out in every team on the message; what to say about it. Raises TeamError when nothing could be done."""
    from .teams import TeamError

    teams: dict[str, list[dict]] = {}
    for row in waiting_for_you(rows):
        teams.setdefault(row["team"], []).append({"task_id": row["task_id"], "hold_id": row["id"]})
    done, failed = [], []
    for team_id, holds in teams.items():
        try:
            out = quota_holds.decide(team_id, action, holds, owner=entry.get("owner"), runner=runner, scope=scope, actor=actor, via=via)
        except TeamError as exc:
            failed.append(exc.message)
            continue
        for result in out["results"]:
            (done if result["ok"] else failed).append(result["message"])
    if not done:
        raise TeamError(409, "；".join(dict.fromkeys(failed)) or "没有可处理的任务")
    said = done[0] if len(done) == 1 else f"{len(done)} 个任务：{quota_holds.ACTION_LABELS[action]}" + (f"（{runner}）" if runner else "")
    return said + (f"；{len(failed)} 个没有处理：{'；'.join(dict.fromkeys(failed))}" if failed else "")


# --- QQ -------------------------------------------------------------------------------------------------------------

_WORDS = {
    "wait": r"等待(?:额度)?(?:恢复)?|等(?:额度)?恢复|等额度|定期检查|1",
    "retry": r"(?:立即)?重试|2",
    "switch": r"(?:换人|换成|改用|换|3)[\s：:]*(?P<runner>[A-Za-z]+)?[\s，,]*(?P<round>本轮(?:后续)?|全部)?",
    "keep": r"保持(?:暂停)?|4",
    "terminate": r"终止(?:任务)?|5",
}
_NUMBER = re.compile(r"[#＃](\d{1,14})(?:-(\d{1,2}))?")


def _next_number(chat_id: str) -> int:
    from . import notice_receipts, remote

    return notice_receipts.next_number(remote._store_path(), "qqbot", chat_id,
                                       max(remote._chat_numbers("qqbot", chat_id), default=0))


def _send_qq(entry: dict, rows: list[dict]) -> bool:
    from . import remote

    full = remote.html_text(message(entry, rows))
    brow, _, rest = full.partition("\n")
    body = f"{brow}\n【#{entry['n']}】{rest}" if rest else f"【#{entry['n']}】{full}"
    names = "、".join(r["name"] for r in _table(rows) if r["light"] == "green")[:80] or "officlaude"
    n = entry["n"]
    lines = [body, "", "回复数字或文字：", "1 等待（额度恢复后自动继续）", "2 重试（用原 Runner 立即重试）", f"3 换 Runner，如「换 {names.split('、')[0]}」；可用：{names}",
             "4 保持（先停着）", "5 终止（保留已有成果）", f"同时有几条提醒时带编号，如「等待#{n}」"
             + (f"；只处理其中一个写「等待#{n}-1」" if len(rows) > 1 else "") + "；「换 officlaude 本轮」= 本轮后续也换。"]
    job = next((j for j in reversed(remote.chat_jobs("qqbot", entry["chat_id"])) if j.get("reply_to")), {})
    return remote.send({"platform": "qqbot", "chat_id": entry["chat_id"], "thread_id": entry.get("thread_id") or None,
                        "reply_to": job.get("reply_to")}, "\n".join(lines))


def parse_reply(text: str) -> Optional[dict]:
    """{action, runner, scope, n, item, bare} of a QQ message that answers a quota notice; None: not one."""
    text = (text or "").strip().rstrip("。.!！ ")
    number = _NUMBER.search(text)
    body = (text[:number.start()] + text[number.end():]).strip() if number else text
    for action, pattern in _WORDS.items():
        match = re.fullmatch(pattern, body, re.I)
        if not match:
            continue
        groups = match.groupdict()
        return {"action": action, "runner": (groups.get("runner") or "").lower(), "scope": "round" if groups.get("round") else "task",
                "n": int(number.group(1)) if number else None, "item": int(number.group(2)) if number and number.group(2) else None,
                "bare": body[:1].isdigit()}
    return None


def pick(chat_id: Any, owner: str, reply: dict, *, others: bool = False) -> tuple[str, Optional[tuple[str, dict]]]:
    """("ok", notice) | ("many", None) | ("", None: leave the message to Hermes). *others*: the chat has open
    prompts of another kind that the same word answers."""
    found = [(gid, e) for gid, e in entries().items() if not e.get("closed") and e.get("platform") == "qqbot"
             and e.get("chat_id") == str(chat_id) and e.get("owner") == owner]
    if reply["n"] is not None:
        found = [(gid, e) for gid, e in found if e.get("n") == reply["n"]]
        return ("ok", found[0]) if found else ("", None)
    if not found or others:
        return ("", None)
    if reply["bare"] and time.time() - max(e.get("sent_at") or 0 for _gid, e in found) > BARE_NUMBER:
        return ("", None)
    return ("ok", found[0]) if len(found) == 1 else ("many", None)


def answer(entry_id: str, entry: dict, reply: dict, *, actor: str) -> str:
    """Carry out a QQ reply; the text to answer with."""
    from .teams import TeamError

    rows, gone = current(entry)
    if not rows:
        _put(entry_id, closed=True)
        return "这些任务已经处理过了：\n" + "\n".join(gone)
    if reply["item"] is not None:
        if not 1 <= reply["item"] <= len(rows):
            return f"没有第 {reply['item']} 个，这条提醒里有 {len(rows)} 个任务。"
        rows = [rows[reply["item"] - 1]]
    if reply["action"] == "switch" and not reply["runner"]:
        return "换谁接手？回「换 名字」：\n" + "\n".join(f"{LIGHTS[r['light']]} {r['name']} · {r['text']}" for r in _table(rows))
    if reply["action"] == "switch" and reply["runner"] not in runners.BY_NAME:
        return f"没有叫 {reply['runner']} 的 Runner。可选：{'、'.join(r['name'] for r in _table(rows))}"
    try:
        said = decide(entry, rows, reply["action"], actor=actor, via="qq", runner=reply["runner"], scope=reply["scope"])
    except TeamError as exc:
        return f"⚠️ {exc.message}"
    rows, _gone = current(entry)
    if not rows:
        _put(entry_id, closed=True)
    return "✅ " + said
