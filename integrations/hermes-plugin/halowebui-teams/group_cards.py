"""跨项目协作 decided in Telegram: the buttons on the message that says a group waits for its owner
(notify.group_message), and what a press or a written reply does.

HaloWebUI carries every step out with its own checks (``POST /team-groups/hermes/<group>/decide``); this
only says which message was answered. The message remembers which plan or which acceptance it was about,
so an old one never decides a newer round.
"""

from __future__ import annotations

import asyncio
from typing import Any, Optional

from . import link
from .common import logger
from .notify import clip, esc

PREFIX = "/api/v1/team-groups/hermes"
# button → (what HaloWebUI is asked, what the message says afterwards)
ACTIONS = {
    "gy": ("approve", "✅ 已批准，各仓库按顺序开工"),
    "gx": ("cancel", "✖ 已取消"),
    "gr": ("replan", "🔄 负责人在重新做计划，好了发到这里"),
    "gd": ("release", "🚀 已开始按依赖顺序发布，发布完或停住了会告诉你"),
    "gw": ("rework", "🔁 已把验收发现的问题交回对应的仓库，改完重新验收"),
    "ga": ("again", "🔎 重新验收中"),
    "go": ("override", "☑️ 已当作验收通过"),
    "gt": ("retry_release", "🚀 已重试，从没发布的仓库接着发"),
    "gf": ("finish", "☑️ 到此为止：发布过的保留，其余不发了"),
}
SURE = {"gd": "没达成的要求不会因为发布而解决", "go": "验收说的问题还在", "gf": "没发布的仓库会停在自己的分支上"}
CALLBACKS = (*ACTIONS, "gq", "gn")  # gq: ask once more · gn: back to the choices


def entry_of(owner: str, group: dict) -> dict:
    """What the message is about, kept beside it."""
    check = group.get("acceptance") if isinstance(group.get("acceptance"), dict) else {}
    return {"kind": "group", "owner": owner, "group": str(group.get("id") or ""), "status": str(group.get("status") or ""),
            "revision": group.get("revision"), "attempt": check.get("attempt"), "issues": bool(check.get("issues")),
            "held": bool(check.get("held") or check.get("overridden"))}


def buttons(entry: dict) -> list:
    """The choices of the group as it was told, rows of (label, spec)."""
    def one(label: str, action: str, sure: bool = False) -> tuple[str, str]:
        return label, f"cb:gq:{entry['group']}:{action}" if sure else f"cb:{action}:{entry['group']}"

    status = entry.get("status")
    if status == "plan_ready":
        return [[one("✅ 批准并开始", "gy"), one("✖ 取消", "gx")]]
    if status == "plan_failed":
        return [[one("🔄 重新做计划", "gr"), one("✖ 取消", "gx")]]
    if status == "accepted":
        return [[one("🚀 按顺序发布", "gd", sure=bool(entry.get("held")))]]
    if status == "rejected":
        return [*([[one("🔁 交回去返工", "gw")]] if entry.get("issues") else []),
                [one("🔎 重新验收", "ga"), one("☑️ 当作通过", "go", sure=True)]]
    if status == "release_failed":
        return [[one("🚀 重试发布", "gt"), one("☑️ 到此为止", "gf", sure=True)]]
    return []


def decide(owner: str, entry: dict, action: str, feedback: str = "") -> dict:
    """Carried out by HaloWebUI; the group as it is then."""
    body = {"action": action, **({"feedback": feedback[:2000]} if feedback else {}),
            **{k: entry[k] for k in ("revision", "attempt") if isinstance(entry.get(k), int)}}
    try:
        return link.call("POST", f"/{entry['group']}/decide", owner, body, timeout=90, prefix=PREFIX)
    except link.HaloError as exc:
        if exc.status in (404, 405) and "跨项目" not in exc.message:  # a HaloWebUI from before this route
            raise link.HaloError(exc.status, "网页还是旧版本，不能在这里处理：请打开页面决定") from None
        raise


async def _edit(query: Any, text: Optional[str], rows: list) -> None:
    from . import tg

    try:
        if text is None:
            await query.edit_message_reply_markup(reply_markup=tg.markup(rows))
        else:
            await query.edit_message_text(text=text, parse_mode="HTML", reply_markup=tg.markup(rows), disable_web_page_preview=True)
    except Exception as exc:  # noqa: BLE001 — an old or unchanged message: the answer is enough
        logger.debug("halowebui-teams: could not edit the group's Telegram message: %s", exc)


async def on_callback(query: Any, owner: str, parts: list[str]) -> None:
    """``ht:<action>:<group>[:<action to confirm>]`` (tg._handle_callback)."""
    from . import tg

    action, message = parts[1], query.message
    entry = tg.lookup(message.chat_id, message.message_id) if message is not None else None
    if not entry or entry.get("kind") != "group" or entry.get("owner") != owner or entry.get("group") != parts[2]:
        await query.answer("这条消息已经过期，请打开页面看最新的", show_alert=True)
        return
    if entry.get("acted"):
        await query.answer("这条已经处理过了")
        return
    links = [row for row in tg._rows(message) if all(spec.startswith("url:") for _label, spec in row)]
    if action == "gq":
        wanted = parts[3] if len(parts) > 3 else ""
        if wanted not in SURE:
            await query.answer("按钮已失效")
            return
        await query.answer(f"{SURE[wanted]}。确定吗？")
        await _edit(query, None, [[("✅ 确定", f"cb:{wanted}:{entry['group']}"), ("← 返回", f"cb:gn:{entry['group']}")], *links])
        return
    if action == "gn":
        await query.answer()
        await _edit(query, None, [*buttons(entry), *links])
        return
    asked, said = ACTIONS[action]
    try:
        group = await asyncio.to_thread(decide, owner, entry, asked)
    except link.HaloError as exc:
        await query.answer(clip(exc.message, 190), show_alert=True)
        return
    await query.answer(clip(said, 190))
    # 当作通过 leaves it waiting for the release: the same message goes on with that
    after = entry_of(owner, group) if isinstance(group, dict) and group.get("status") == "accepted" else None
    waits = after is not None and not ((group.get("settings") or {}).get("auto_release"))
    if waits:
        tg.remember_message(message.chat_id, message.message_id, after)
    else:
        tg.mark_acted(message.chat_id, message.message_id, asked)
    await _edit(query, (message.text_html or "") + f"\n\n<b>{esc(said)}</b>", [*(buttons(after) if waits else []), *links])


async def on_reply(source: Any, owner: str, entry: dict, message_id: str, text: str, event: Any) -> None:
    """A written reply to the plan's message is what to change; elsewhere the page has the place for it."""
    from . import tg

    if entry.get("owner") != owner or entry.get("acted") or entry.get("status") not in ("plan_ready", "plan_failed"):
        await tg._say(source, "这条消息只能用按钮处理。想写返工意见，请打开页面，在对应的仓库里写。", None, event)
        return
    try:
        await asyncio.to_thread(decide, owner, entry, "replan", text)
    except link.HaloError as exc:
        await tg._say(source, f"⚠️ {esc(exc.message)}", None, event)
        return
    tg.mark_acted(source.chat_id, message_id, "replan")
    await tg._say(source, "🔄 已把你的意见交给负责人，新计划好了发到这里。", None, event)
