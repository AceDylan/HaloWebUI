import json
import re
import logging
import os
from urllib.parse import parse_qsl, urlparse, urlunparse

import requests
from open_webui.config import WEBUI_FAVICON_URL
from open_webui.env import SRC_LOG_LEVELS, VERSION
from open_webui.utils.telegram_markdown import Entity, render, telegram_entities
from open_webui.utils.telegram_markdown import cut as cut_entities

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["WEBHOOK"])

# Telegram rejects sendMessage bodies longer than this.
TELEGRAM_MESSAGE_MAX_CHARS = 4096
# A longer push goes out as several messages of at most this many characters (Telegram counts
# UTF-16 units; this leaves room for emoji and a link line), split at line breaks where it can.
TELEGRAM_CHUNK_CHARS = 3800
# Telegram shows a message's first 100 formats and silently drops the rest; the links it finds
# by itself count too.
TELEGRAM_CHUNK_FORMATS = 90
# Past this many messages the rest of a push is left to the page its link opens.
TELEGRAM_MAX_MESSAGES = 10
# Bot API upload limits: any file 50MB, a photo 10MB (bigger pictures go as documents).
TELEGRAM_UPLOAD_MAX_BYTES = 50 * 1024 * 1024
TELEGRAM_PHOTO_MAX_BYTES = 10 * 1024 * 1024


def _telegram_target(url: str):
    """(post_url, chat_id, thread_id) for a Telegram Bot API webhook URL.

    Configured as https://api.telegram.org/bot<token>/sendMessage?chat_id=<id>
    (optionally &message_thread_id=<topic>). The parameters move into the JSON
    body so Telegram sees them exactly once.
    """
    parsed = urlparse(url)
    if not (parsed.netloc == "api.telegram.org" and parsed.path.startswith("/bot")):
        return None
    query = dict(parse_qsl(parsed.query))
    post_url = urlunparse(parsed._replace(query="", fragment=""))
    return post_url, query.get("chat_id"), query.get("message_thread_id")


def _telegram_media_method(content_type: str, size: int) -> tuple[str, str]:
    content_type = (content_type or "").lower()
    if content_type.startswith("video/"):
        return "sendVideo", "video"
    if content_type.startswith("audio/"):
        return "sendAudio", "audio"
    if (
        content_type in ("image/png", "image/jpeg", "image/webp")
        and size <= TELEGRAM_PHOTO_MAX_BYTES
    ):
        return "sendPhoto", "photo"
    return "sendDocument", "document"


def _send_telegram_media(post_url: str, chat_id, thread_id, media: list, caption: str = "") -> None:
    """Attach files after a Telegram push (sendVideo / sendAudio / sendPhoto /
    sendDocument). A file that is gone, too big or refused is skipped; the
    message already points at the chat. *caption*: the chat's link line, so a
    reply to the file goes on in that chat too. Never logs the URL: it carries the token."""
    api_base = post_url.rsplit("/", 1)[0]
    for item in media or []:
        path = item.get("path") or ""
        try:
            size = os.path.getsize(path)
        except OSError:
            continue
        if size > TELEGRAM_UPLOAD_MAX_BYTES:
            log.info(f"post_webhook: {item.get('name')} is over Telegram's 50MB, not attached")
            continue
        method, field = _telegram_media_method(item.get("content_type", ""), size)
        data = {"chat_id": chat_id}
        if caption:
            data["caption"] = caption
        if thread_id:
            data["message_thread_id"] = thread_id
        try:
            with open(path, "rb") as handle:
                response = requests.post(
                    f"{api_base}/{method}",
                    data=data,
                    files={field: (item.get("name") or "file", handle, item.get("content_type") or None)},
                    timeout=300,
                )
            if not response.ok:
                log.warning(f"post_webhook: Telegram {method} failed with HTTP {response.status_code}")
        except Exception as e:
            log.warning(f"post_webhook: Telegram {method} failed: {type(e).__name__}")


def link_line(url: str) -> str:
    """The line that ties a Telegram message to its HaloWebUI chat: a reply to a message
    carrying it goes on in that chat (the Hermes plugin's chat_reply reads the link)."""
    return f"🌐 {url}" if url else ""


def _chunk_spans(text: str, entities: list) -> list[tuple[int, int]]:
    """Where *text* is cut into parts Telegram takes, at paragraph or line breaks where it can."""
    formats = sorted(entity.start for entity in entities)

    def limit(start: int) -> int:
        ahead = [at for at in formats if at >= start][TELEGRAM_CHUNK_FORMATS:]
        return min([start + TELEGRAM_CHUNK_CHARS, *[at for at in ahead if at > start][:1]])

    spans: list[tuple[int, int]] = []
    start = 0
    while (end := limit(start)) < len(text) and len(spans) < TELEGRAM_MAX_MESSAGES:
        half = start + (end - start) // 2
        cut = text.rfind("\n\n", start, end)
        if cut < half:
            cut = text.rfind("\n", start, end)
        if cut < half:
            cut = end
        spans.append((start, start + len(text[start:cut].rstrip())))
        start = cut + len(text[cut:]) - len(text[cut:].lstrip("\n"))
    spans.append((start, len(text)))
    return [(s, e) for s, e in spans if text[s:e].strip()] or [(0, len(text))]


def telegram_chunks(message: str, entities: list | None = None) -> list[tuple[str, list]]:
    """*message* in parts Telegram takes, each with the formats (telegram_markdown.Entity) over it."""
    text, entities = message or "", entities or []
    spans = _chunk_spans(text, entities)
    more = len(spans) > TELEGRAM_MAX_MESSAGES
    parts = []
    for index, (start, end) in enumerate(spans[:TELEGRAM_MAX_MESSAGES]):
        tail = ""
        if more and index == TELEGRAM_MAX_MESSAGES - 1:
            tail = "\n…（后面的在网页看）"
            end = min(end, start + TELEGRAM_CHUNK_CHARS - 20)
        parts.append((text[start:end] + tail, cut_entities(entities, start, end)))
    return parts


def _telegram_text(message: str, event_data: dict | None) -> tuple[str, list]:
    """*message* as Telegram shows it, with its formats. Only the event's own text under a heading
    (``标题 - <link>``, a blank line, a reply or a report) is Markdown; a push that is all one
    text, like a command approval, stays as written: the ``*`` and ``_`` of a command are its own."""
    body = str((event_data or {}).get("message") or "")
    title = str((event_data or {}).get("title") or "")
    if not body or not message.endswith(f"\n\n{body}"):
        return message, []
    head = message[: -len(body)]
    try:
        text, entities = render(body)
    except Exception as e:
        log.warning(f"post_webhook: Markdown not rendered, sent as written: {type(e).__name__}")
        return message, []
    entities = [e._replace(start=e.start + len(head), end=e.end + len(head)) for e in entities]
    if title.strip() and head.startswith(title):
        entities.insert(0, Entity("bold", 0, len(title.rstrip())))
    return head + text, entities


def _post_telegram(url: str, payload: dict, text: str, entities: list, link: str = ""):
    """One message, with *link* on a last line of its own. Formats Telegram will not take are
    dropped rather than the message."""
    payload = {**payload, "text": f"{text}\n\n{link}" if link else text}
    formats = telegram_entities(text, entities)
    response = requests.post(
        url, json={**payload, "entities": formats} if formats else payload, timeout=(10, 30)
    )
    if formats and response.status_code == 400:
        log.warning("post_webhook: Telegram refused the formatted text, sending it plain")
        response = requests.post(url, json=payload, timeout=(10, 30))
    response.raise_for_status()
    return response


_BOT_TOKEN_RE = re.compile(r"/bot[^/\s]+")


def _redact_bot_token(text: str) -> str:
    """``https://api.telegram.org/bot<token>/sendMessage`` → ``…/bot***/sendMessage`` for logs."""
    return _BOT_TOKEN_RE.sub("/bot***", text or "")


def post_webhook(
    name: str, url: str, message: str, event_data: dict, media: list | None = None
) -> bool:
    """*media* (``{"path", "name", "content_type"}``, Telegram only): files sent after
    the message, e.g. the video a Hermes run made."""
    try:
        log.debug(f"post_webhook: {_redact_bot_token(url)}, {message}, {event_data}")
        payload = {}
        telegram = _telegram_target(url)

        # Telegram Bot API (sendMessage)
        if telegram is not None:
            url, chat_id, thread_id = telegram
            if not chat_id:
                log.error("post_webhook: Telegram webhook URL needs ?chat_id=<id>")
                return False
            link = link_line(str((event_data or {}).get("url") or ""))
            payload = {"chat_id": chat_id, "disable_web_page_preview": True}
            if thread_id:
                payload["message_thread_id"] = thread_id
            # a long push goes out as several messages, in order
            for index, (text, entities) in enumerate(telegram_chunks(*_telegram_text(message, event_data))):
                # only the first part has the heading with the chat's link
                _post_telegram(url, payload, text, entities, link if index else "")
            if media:
                _send_telegram_media(url, chat_id, thread_id, media, link)
            return True
        # Slack and Google Chat Webhooks
        if "https://hooks.slack.com" in url or "https://chat.googleapis.com" in url:
            payload["text"] = message
        # Discord Webhooks
        elif "https://discord.com/api/webhooks" in url:
            payload["content"] = (
                message
                if len(message) < 2000
                else f"{message[: 2000 - 20]}... (truncated)"
            )
        # Microsoft Teams Webhooks
        elif "webhook.office.com" in url:
            action = event_data.get("action", "undefined")
            raw_user = event_data.get("user")
            if isinstance(raw_user, str):
                user_dict = json.loads(raw_user)
            elif isinstance(raw_user, dict):
                user_dict = raw_user
            else:
                user_dict = {}
            facts = [
                {"name": name, "value": value}
                for name, value in user_dict.items()
            ]
            payload = {
                "@type": "MessageCard",
                "@context": "http://schema.org/extensions",
                "themeColor": "0076D7",
                "summary": message,
                "sections": [
                    {
                        "activityTitle": message,
                        "activitySubtitle": f"{name} ({VERSION}) - {action}",
                        "activityImage": WEBUI_FAVICON_URL,
                        "facts": facts,
                        "markdown": True,
                    }
                ],
            }
        # Default Payload
        else:
            payload = {**event_data}

        log.debug(f"payload: {payload}")
        r = requests.post(url, json=payload, timeout=(10, 30))
        r.raise_for_status()
        log.debug(f"r.text: {r.text}")
        return True
    except Exception as e:
        # requests puts the URL (a Telegram bot token in its path) into HTTP errors
        log.error(f"post_webhook failed: {type(e).__name__}: {_redact_bot_token(str(e))}")
        return False
