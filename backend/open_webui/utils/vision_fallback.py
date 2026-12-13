"""看图兜底: a chat model that cannot read images still learns what is in them.

The app treats a model as seeing images unless its capabilities say ``vision: false``. When
such a model gets a request with images and the admin chose a 看图模型 (``VISION_FALLBACK_MODEL``,
设置 → 界面), that model describes each image once and the description replaces the image in
what the chat model reads. Without a 看图模型, or when it fails, the image is replaced by a
note saying it could not be read, so the model says so instead of guessing (and the provider
does not refuse the request for carrying an image).

A description is kept on the image file's meta (``vision_description`` with the model that
wrote it), so later turns of the chat reuse it; an inline image (a data URL) is kept in a small
in-memory cache by its hash. Only the newest few images not yet described are sent to the
看图模型 per request; older ones get a short placeholder. The history in the chat keeps the
images themselves: only the request changes.
"""

import asyncio
import hashlib
import logging
from collections import OrderedDict
from typing import Any, Awaitable, Callable, Optional

from open_webui.env import SRC_LOG_LEVELS
from open_webui.utils.chat_image_refs import extract_chat_image_file_id, is_inline_data_image_url

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MODELS"])

TASK_NAME = "vision_fallback"
MAX_NEW_DESCRIPTIONS = 4  # images described per request; the rest wait for a later turn
DESCRIBE_TIMEOUT_SECONDS = 90
MAX_DESCRIPTION_CHARS = 1500
_INLINE_CACHE_SIZE = 64
_inline_cache: "OrderedDict[str, tuple[str, str]]" = OrderedDict()

DESCRIBE_PROMPT = (
    "另一个看不到图片的 AI 助手要根据你的描述回答用户。请把这张图片描述清楚：\n"
    "- 先一句话说这是什么（照片、截图、文档、图表……）。\n"
    "- 再写看得到的要点：人物、物品、场景、颜色、数量、位置关系。\n"
    "- 图里所有能看清的文字按原文抄下来（截图、文档、表格尤其要全）。\n"
    "- 只描述看到的，不要猜测、不要回答问题、不要寒暄。\n"
    "用中文写，图中文字保持原文，不超过 600 字。"
)

NOTE_UNREADABLE = "[图片：当前模型看不了图片，也没能转成文字。不要猜图片内容，请告诉用户这一点，可以换个能看图的模型再试。]"
NOTE_OLDER = "[图片：较早发的图片，没有转成文字。]"


def model_cannot_see(model: Any) -> bool:
    """The app's rule (discussion_room.model_sees_images, MessageInput): a model reads
    images unless its capabilities say ``vision: false``."""
    if not isinstance(model, dict):
        return False
    capabilities = ((model.get("info") or {}).get("meta") or {}).get("capabilities") or {}
    return capabilities.get("vision", True) is False


def _image_url(part: Any) -> Optional[str]:
    if not isinstance(part, dict) or part.get("type") != "image_url":
        return None
    image_url = part.get("image_url")
    if isinstance(image_url, dict):
        image_url = image_url.get("url")
    return image_url.strip() if isinstance(image_url, str) and image_url.strip() else None


def has_images(messages: Any) -> bool:
    for message in messages or []:
        content = message.get("content") if isinstance(message, dict) else None
        if isinstance(content, list) and any(_image_url(part) for part in content):
            return True
    return False


def _inline_key(url: str) -> str:
    return hashlib.sha256(url.encode("utf-8", "ignore")).hexdigest()


def cached_description(url: str, model_id: str, user_id: str) -> Optional[str]:
    """The stored description of this image by ``model_id``, if any."""
    if is_inline_data_image_url(url):
        hit = _inline_cache.get(_inline_key(url))
        return hit[1] if hit and hit[0] == model_id else None
    file_id = extract_chat_image_file_id(url)
    if not file_id:
        return None
    from open_webui.models.files import Files

    file_obj = Files.get_file_by_id(file_id)
    if not file_obj or (file_obj.user_id and file_obj.user_id != user_id):
        return None
    stored = (file_obj.meta or {}).get("vision_description")
    if isinstance(stored, dict) and stored.get("model") == model_id and stored.get("text"):
        return str(stored["text"])
    return None


def store_description(url: str, model_id: str, user_id: str, text: str) -> None:
    if is_inline_data_image_url(url):
        key = _inline_key(url)
        _inline_cache[key] = (model_id, text)
        _inline_cache.move_to_end(key)
        while len(_inline_cache) > _INLINE_CACHE_SIZE:
            _inline_cache.popitem(last=False)
        return
    file_id = extract_chat_image_file_id(url)
    if not file_id:
        return
    from open_webui.models.files import Files

    file_obj = Files.get_file_by_id(file_id)
    if not file_obj or (file_obj.user_id and file_obj.user_id != user_id):
        return
    Files.update_file_metadata_by_id(
        file_id, {"vision_description": {"model": model_id, "text": text}}
    )


def _response_text(response: Any) -> str:
    if not isinstance(response, dict):
        return ""
    choices = response.get("choices")
    if not isinstance(choices, list) or not choices:
        return ""
    message = choices[0].get("message") if isinstance(choices[0], dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, list):
        content = "\n".join(
            str(part.get("text") or "") for part in content if isinstance(part, dict)
        )
    return str(content or "").strip()


async def describe_image(request, user, model_id: str, url: str) -> str:
    """One image described by the 看图模型; raises when there is no usable answer."""
    from open_webui.utils.chat import generate_chat_completion

    payload = {
        "model": model_id,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": DESCRIBE_PROMPT},
                    {"type": "image_url", "image_url": {"url": url}},
                ],
            }
        ],
        "stream": False,
        "metadata": {
            **(getattr(request.state, "metadata", {}) or {}),
            "task": TASK_NAME,
        },
    }
    response = await asyncio.wait_for(
        generate_chat_completion(request, form_data=payload, user=user, bypass_filter=True),
        DESCRIBE_TIMEOUT_SECONDS,
    )
    text = _response_text(response)
    if not text:
        raise ValueError("the 看图模型 answered nothing")
    if len(text) > MAX_DESCRIPTION_CHARS:
        text = text[:MAX_DESCRIPTION_CHARS].rstrip() + "…"
    return text


def _note(description: str) -> str:
    return f"[图片内容（由看图模型转述，你看到的是文字描述，不是图片本身）：\n{description}\n]"


async def replace_images_with_descriptions(
    request,
    user,
    messages: list,
    fallback_model_id: str,
    *,
    on_status: Optional[Callable[[dict], Awaitable[None]]] = None,
    describe: Optional[Callable[[str], Awaitable[str]]] = None,
) -> list:
    """``messages`` with every image part turned into a text part: its description by the
    看图模型 (cached or new), or a note when it cannot be read. A new list; the parts that are
    not images are kept as they are."""
    fallback_model_id = str(fallback_model_id or "").strip()
    user_id = getattr(user, "id", "")

    # Newest first: which images get described now and which are left for later.
    urls: list[str] = []
    for message in reversed(messages or []):
        content = message.get("content") if isinstance(message, dict) else None
        if isinstance(content, list):
            for part in reversed(content):
                url = _image_url(part)
                if url and url not in urls:
                    urls.append(url)

    descriptions: dict[str, Optional[str]] = {}
    pending: list[str] = []
    if fallback_model_id:
        for url in urls:
            hit = cached_description(url, fallback_model_id, user_id)
            if hit:
                descriptions[url] = hit
            elif len(pending) < MAX_NEW_DESCRIPTIONS:
                pending.append(url)

    if pending:
        describe = describe or (
            lambda image_url: describe_image(request, user, fallback_model_id, image_url)
        )
        if on_status:
            await on_status({"done": False, "description": f"正在用看图模型读 {len(pending)} 张图片"})

        async def one(url: str) -> tuple[str, Optional[str]]:
            try:
                text = await describe(url)
                store_description(url, fallback_model_id, user_id, text)
                return url, text
            except Exception as exc:
                log.warning("看图兜底: describing an image with %s failed: %s", fallback_model_id, exc)
                return url, None

        for url, text in await asyncio.gather(*(one(url) for url in pending)):
            descriptions[url] = text
        failed = sum(1 for url in pending if not descriptions.get(url))
        if on_status:
            await on_status(
                {
                    "done": True,
                    "description": (
                        f"有 {failed} 张图片没能读出来" if failed else "图片已由看图模型转成文字"
                    ),
                }
            )

    out = []
    for message in messages or []:
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, list) or not any(_image_url(part) for part in content):
            out.append(message)
            continue
        parts = []
        for part in content:
            url = _image_url(part)
            if not url:
                parts.append(part)
                continue
            if url in descriptions and descriptions[url]:
                text = _note(descriptions[url])
            elif fallback_model_id and url not in descriptions:
                text = NOTE_OLDER
            else:
                text = NOTE_UNREADABLE
            parts.append({"type": "text", "text": text})
        out.append({**message, "content": parts})
    return out
