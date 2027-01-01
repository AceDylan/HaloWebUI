"""结论配图 for the modes that write their own chats (精答, 讨论台), like a team's result picture.

When the person asks for it (「生成配图」 on a finished answer or conclusion; nothing draws one on
its own), it gets one picture: the run's model condenses
it into what fits on one picture (a title, a subtitle, 3–6 short points; when that model fails or
is too slow, the result's own text, ``digest``), then the app's own image
generation draws it in the owner's 「手绘万能图 · 自动选画风与画幅」 image template (its prompt
and canvas; its model unless the owner set a 默认生图模型; without it the default image model and a
plain hand-drawn infographic prompt).
The picture is a file of the owner's like any generated image; it goes into the image studio
gallery (linked back to the chat) and into the chat's message under the answer's title.

The run keeps where it stands as ``illustration`` ({status: generating|ready|failed, url, ...});
the caller stores it and tells the page. 「重画」 draws it anew, with what the person wants
different (``wish``); the picture there was stays as ``before`` until the new one is ready, and
comes back when that fails. While it is drawn the work shows in 运行中
(``DRAWING``).
HALO_MODES_AUTO_ILLUSTRATE=0 turns it off; so does image generation being off or not allowed for the user (then nothing is shown at all).
"""

import asyncio
import json
import logging
import os
import re
import time
from typing import Any, Awaitable, Callable, Optional

log = logging.getLogger(__name__)

AUTO_ENV = "HALO_MODES_AUTO_ILLUSTRATE"
TIMEOUT_SECONDS = 420
# A slow upstream must not cost the picture: past this the answer's own text goes on it (digest).
CONDENSE_TIMEOUT_SECONDS = 90
TEXT_MAX_CHARS = 30000
DIGEST_MAX_CHARS = 1500
WISH_MAX_CHARS = 200
CONDENSE_SYSTEM = """你要把一份结果提炼成一张图上放的内容。只输出这些内容本身，不要解释、不要代码块：
标题：不超过 16 个字
副标题：一句话（可省略）
要点：3 到 6 条，每条不超过 14 个字，可在前面加一个贴切的 emoji
用和结果相同的语言，只用结果里有的信息，数字和专有名词照抄。"""
FALLBACK_PROMPT = (
    "请把下面的内容画成一张手绘风格的信息图：一个醒目的标题，3–6 个要点配简单的图标和箭头，"
    "选择合适的不透明底色，确保文字和插图有足够对比度；中文清晰可读、不要错别字、不要拼凑的假文字。\n\n内容："
)
FALLBACK_NAME = "手绘信息图"
_THINK_RE = re.compile(r"<think>.*?</think>\s*", re.S)
_CODE_RE = re.compile(r"```.*?```", re.S)
_IMAGE_RE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_LINK_RE = re.compile(r"\[([^\]]*)\]\([^)]*\)")

OnChange = Callable[[dict], Awaitable[None]]
_background: set = set()
# chat id -> the 运行中 row of a finished answer / conclusion whose picture is being drawn
DRAWING: dict[str, dict] = {}


class IllustrateError(Exception):
    pass


def now_ms() -> int:
    return int(time.time() * 1000)


def may_illustrate(request, user, env: str = AUTO_ENV) -> bool:
    """Automatic pictures are on (*env* is not ``0``), and this user may generate images at all."""
    if os.environ.get(env, "1") == "0":
        return False
    try:
        from open_webui.routers.images import _can_use_image_generation

        enabled = getattr(request.app.state.config, "ENABLE_IMAGE_GENERATION", False)
        return bool(enabled) and _can_use_image_generation(request, user)
    except Exception:  # noqa: BLE001 — no picture rather than a failed answer
        log.warning("illustrate: could not tell whether images may be generated", exc_info=True)
        return False


def picture_template(user_id: str) -> Optional[dict]:
    """The owner's 「手绘万能图」 image template (by id, else by name) as drawing needs it, the same
    one a team's result is drawn in; None when there is none."""
    from open_webui.models.image_studio import ImageStudioItems
    from open_webui.utils.agent_teams import CONCLUSION_TEMPLATE_ID, CONCLUSION_TEMPLATE_NAME

    try:
        items = ImageStudioItems.get_items_by_user_id(user_id, kind="template", limit=200)
    except Exception:  # noqa: BLE001
        log.warning("illustrate: could not read the image templates of %s", user_id, exc_info=True)
        return None
    found = None
    for item in items:
        data = item.data if isinstance(item.data, dict) else {}
        if item.id == CONCLUSION_TEMPLATE_ID:
            found = data
            break
        if found is None and CONCLUSION_TEMPLATE_NAME in str(data.get("name") or ""):
            found = data
    config = (found or {}).get("config") if isinstance((found or {}).get("config"), dict) else {}
    prompt = str(config.get("prompt") or "").strip()
    if not prompt:
        return None
    from open_webui.utils import image_default_model

    return {
        "name": str(found.get("name") or "模板")[:60],
        "prompt": prompt[:6000],
        # 默认生图模型 when the owner set one: the template gives the style, not the model
        "model": image_default_model.for_user_id(user_id) or str(config.get("model") or "").strip() or None,
        "size": str(config.get("size") or "").strip() or None,
        "aspect": str(config.get("aspectRatio") or "").strip() or None,
    }


def _content_of(res: Any) -> str:
    if hasattr(res, "body") and not isinstance(res, dict):
        try:
            res = json.loads(res.body)
        except Exception:  # noqa: BLE001
            return ""
    if not isinstance(res, dict):
        return ""
    choices = res.get("choices") or []
    if not choices or not isinstance(choices[0], dict):
        return ""
    text = str((choices[0].get("message") or {}).get("content") or "")
    return _THINK_RE.sub("", text).strip()


async def condense(request, user, model_id: str, text: str, metadata: dict) -> str:
    """What goes on the picture, written by the run's own model."""
    from open_webui.utils.chat import generate_chat_completion

    payload = {
        "model": model_id,
        "messages": [{"role": "system", "content": CONDENSE_SYSTEM}, {"role": "user", "content": text[:TEXT_MAX_CHARS]}],
        "stream": False,
        "temperature": 0.2,
        "max_tokens": 800,
        "metadata": metadata,
    }
    res = await asyncio.wait_for(generate_chat_completion(request, payload, user), CONDENSE_TIMEOUT_SECONDS)
    content = _content_of(res)
    if not content:
        raise IllustrateError("没能提炼出图上的内容")
    return content


def digest(text: str) -> str:
    """What goes on the picture when the model could not condense it: the result itself, without
    thinking, code, images and link targets, cut short."""
    plain = _LINK_RE.sub(r"\1", _IMAGE_RE.sub("", _CODE_RE.sub("", _THINK_RE.sub("", text or ""))))
    lines = [line.strip() for line in plain.splitlines() if line.strip()]
    return ("\n".join(lines) or (text or "").strip())[:DIGEST_MAX_CHARS]


async def draw(request, user, template: Optional[dict], content: str) -> dict:
    """One picture through the app's image generation; ``{"url", "model", "template", "prompt"}``."""
    from open_webui.routers.images import GenerateImageForm, image_generations

    template = template or {}
    prompt = (str(template.get("prompt") or FALLBACK_PROMPT).rstrip() + "\n" + content.strip()).strip()
    form = GenerateImageForm(
        prompt=prompt,
        model=template.get("model"),
        size=template.get("size"),
        aspect_ratio=template.get("aspect"),
        n=1,
    )
    images = await image_generations(request, form, user=user)
    url = next(
        (str(i.get("url") or "") for i in images or [] if isinstance(i, dict) and str(i.get("url") or "").strip()),
        "",
    )
    if not url:
        raise IllustrateError("生图没有返回图片")
    model = str(template.get("model") or "")
    return {
        "url": url,
        "model": model.rsplit("::", 1)[-1] if model else "",
        "template": template.get("name") or FALLBACK_NAME,
        "prompt": prompt,
        "size": template.get("size") or "auto",
    }


def _error_text(exc: BaseException) -> str:
    if isinstance(exc, asyncio.TimeoutError):
        return "配图超时"
    detail = getattr(exc, "detail", None) or str(exc) or type(exc).__name__
    return str(detail)[:300]


async def illustrate(
    request,
    user,
    *,
    chat_id: str,
    message_id: str,
    text: str,
    model_id: str,
    task: str,
    on_change: OnChange,
    still_current: Optional[Callable[[], bool]] = None,
    held: Optional[dict] = None,
    again: Optional[dict] = None,
) -> Optional[dict]:
    """Draw the picture for a finished answer / conclusion. ``on_change`` gets the illustration
    entry as it moves (generating, then ready or failed). ``held``: the work's 运行中 row from
    ``hold``, let go once the picture is there (or none is drawn). ``again``: what ``redraw`` made
    of the picture there was. Never raises; None when no picture is drawn for this user at all."""
    try:
        if not text.strip() or not may_illustrate(request, user) or (still_current and not still_current()):
            return None
        return await _illustrate(request, user, chat_id, message_id, text, model_id, task, on_change, still_current, again)
    finally:
        release(chat_id, held)


def hold(request, user, chat_id: str, activity: dict) -> Optional[dict]:
    """Keep a just-finished answer / conclusion in 运行中 ({kind, title, started_at}) until its
    picture is drawn: from the moment its text is done, so it does not drop out while it is named.
    None when no picture will be drawn. Hand the row to ``illustrate`` (or ``release`` it)."""
    if not may_illustrate(request, user):
        return None
    row = {**activity, "user_id": user.id}
    DRAWING[chat_id] = row
    return row


def release(chat_id: str, row: Optional[dict]) -> None:
    if row is not None and DRAWING.get(chat_id) is row:
        DRAWING.pop(chat_id, None)


def redraw(illustration: Optional[dict], wish: Optional[str] = None) -> dict:
    """What a new drawing keeps of the picture there is: itself as ``before`` (shown meanwhile, and
    again when the new one fails), and what is wanted different this time."""
    entry = illustration if isinstance(illustration, dict) else {}
    ready = entry if entry.get("status") == "ready" and entry.get("url") else entry.get("before")
    kept = {key: ready[key] for key in ("url", "template", "model", "endedAt", "seconds") if ready.get(key)} if isinstance(ready, dict) else None
    words = " ".join(str(wish or "").split())[:WISH_MAX_CHARS]
    return {**({"before": kept} if kept else {}), **({"wish": words} if words else {})}


def shown_url(illustration: Optional[dict]) -> str:
    """The picture to show: the finished one, or the one before while a new one is drawn."""
    entry = illustration if isinstance(illustration, dict) else {}
    if entry.get("status") == "ready":
        return str(entry.get("url") or "")
    return str((entry.get("before") or {}).get("url") or "")


async def _illustrate(
    request, user, chat_id, message_id, text, model_id, task, on_change, still_current=None, again=None
) -> Optional[dict]:
    template = picture_template(user.id)
    started = now_ms()
    again = again or {}
    wish = again.get("wish") or ""
    entry: dict = {
        "status": "generating", "startedAt": started, "template": (template or {}).get("name") or FALLBACK_NAME, **again}

    async def change(fields: dict) -> None:
        entry.update(fields)
        try:
            await on_change(dict(entry))
        except Exception:  # noqa: BLE001
            log.warning("illustrate: could not record the picture of %s", chat_id, exc_info=True)

    await change({"step": "condense"})

    async def run() -> Optional[dict]:
        try:
            source = f"{text[:TEXT_MAX_CHARS - 400]}\n\n【重画时的要求，和内容有关的照它取舍】{wish}" if wish else text
            content = await condense(request, user, model_id, source, {"chat_id": chat_id, "message_id": message_id, "task": task})
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 — still draw it, from the text itself
            log.warning("illustrate: %s condense for %s failed (%r); drawing from the text", task, chat_id, exc)
            content = digest(text)
        if wish:
            content = f"{content}\n\n这次的要求（不要写进图里，照它来画）：{wish}"
        await change({"step": "draw"})
        if still_current and not still_current():
            return None
        return await draw(request, user, template, content)

    try:
        picture = await asyncio.wait_for(run(), TIMEOUT_SECONDS)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        log.warning("illustrate: %s picture for %s failed: %r", task, chat_id, exc)
        before = entry.pop("before", None)
        if before:  # the picture there was stays, with why the new one is not there
            await change({**before, "status": "ready", "step": "", "error": _error_text(exc)})
        else:
            await change({"status": "failed", "error": _error_text(exc), "step": "", "endedAt": now_ms()})
        return dict(entry)

    if picture is None or (still_current and not still_current()):
        return None  # a newer conclusion/request won while drawing; do not file the stale image

    from open_webui.utils.image_studio_record import record_chat_images_in_studio

    ended = now_ms()
    record_chat_images_in_studio(
        user.id,
        chat_id=chat_id,
        message_id=message_id,
        prompt=picture["prompt"],
        options={"model": picture["model"], "size": picture["size"]},
        images=[{"url": picture["url"]}],
        completed_at_ms=ended,
    )
    entry.pop("before", None)
    await change(
        {
            "status": "ready",
            "url": picture["url"],
            "model": picture["model"],
            "template": picture["template"],
            "step": "",
            "error": "",
            "endedAt": ended,
            "seconds": round((ended - started) / 1000, 1),
        }
    )
    return dict(entry)


def later(job: Awaitable[Any]) -> None:
    """Run *job* on its own, outside the run's task (a chat task of that id would read as a reply
    still being written, and its stop button would cancel the picture)."""

    async def guarded() -> None:
        try:
            await job
        except Exception:  # noqa: BLE001
            log.exception("illustrate: background job failed")

    task = asyncio.create_task(guarded())
    _background.add(task)
    task.add_done_callback(_background.discard)


async def settle() -> None:
    """Wait for the background jobs started so far (tests)."""
    while _background:
        await asyncio.gather(*list(_background), return_exceptions=True)


def picture_summary(illustration: Optional[dict]) -> Optional[dict]:
    """What a list row keeps of the picture: whether it is still being drawn (结论配图中)."""
    if not isinstance(illustration, dict) or not illustration.get("status"):
        return None
    return {"status": illustration["status"], "startedAt": illustration.get("startedAt")}


def with_picture(markdown: str, illustration: Optional[dict], title: str = "配图") -> str:
    """*markdown* with its ready picture under its leading ``# title`` (on top when it has none),
    the way the chat view and a report back show it."""
    url = shown_url(illustration)
    markdown = markdown or ""
    if not url or not markdown.strip():
        return markdown
    alt = re.sub(r"[\[\]\n]", " ", title or "配图").strip()[:40] or "配图"
    block = f"![{alt}]({url})"
    lines = markdown.split("\n")
    first = next((i for i, line in enumerate(lines) if line.strip()), 0)
    if lines[first].startswith("# "):
        head, tail = lines[: first + 1], lines[first + 1 :]
        while tail and not tail[0].strip():
            tail = tail[1:]
        return "\n".join(head + ["", block, ""] + tail)
    return f"{block}\n\n{markdown.lstrip()}"


def busy(illustration: Optional[dict]) -> bool:
    """Whether this picture is being drawn right now (one lost to a restart is not)."""
    entry = illustration if isinstance(illustration, dict) else {}
    started = int(entry.get("startedAt") or 0)
    return entry.get("status") == "generating" and now_ms() - started < (TIMEOUT_SECONDS + 60) * 1000
