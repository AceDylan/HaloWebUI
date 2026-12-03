"""Checks for the text of Telegram (HTML parse mode) and QQ (plain text) messages, for any test."""

import html
import re

# what Telegram's HTML parse mode accepts (https://core.telegram.org/bots/api#html-style)
ALLOWED = {"b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "code", "pre", "a", "blockquote",
           "tg-spoiler", "span", "tg-emoji"}
_TAG = re.compile(r"<(/?)([A-Za-z][\w-]*)(\s[^<>]*)?>")
_ENTITY = re.compile(r"&(?:lt|gt|amp|quot|#\d+|#x[0-9a-fA-F]+);")
_ANY_TAG = re.compile(r"</?[A-Za-z][\w-]*(?:\s[^<>]*)?/?>")


def assert_telegram_html(text: str) -> str:
    """*text* parses as Telegram HTML: known tags only, every tag closed in order, no quote inside a
    quote, no raw ``<`` or ``&`` in the text. Returns the text as shown (tags out, entities back)."""
    stack: list[str] = []
    i = 0
    while i < len(text):
        char = text[i]
        if char == "<":
            match = _TAG.match(text, i)
            assert match, f"a raw '<' at {i}: {text[max(0, i - 30):i + 30]!r}"
            closing, name = match.group(1), match.group(2).lower()
            assert name in ALLOWED, f"<{name}> is not Telegram HTML"
            if closing:
                assert stack and stack[-1] == name, f"</{name}> closes {stack[-1:] or 'nothing'} at {i}"
                stack.pop()
            else:
                assert not (name == "blockquote" and "blockquote" in stack), "a quote inside a quote"
                stack.append(name)
            i = match.end()
        elif char == "&":
            match = _ENTITY.match(text, i)
            assert match, f"a raw '&' at {i}: {text[max(0, i - 30):i + 30]!r}"
            i = match.end()
        else:
            i += 1
    assert not stack, f"left open: {stack}"
    return shown(text)


def shown(text: str) -> str:
    return html.unescape(_ANY_TAG.sub("", text))


def assert_plain(text: str) -> str:
    """*text* (QQ) carries no HTML tag and no Markdown bold."""
    assert not _ANY_TAG.search(text), f"a tag in plain text: {_ANY_TAG.search(text).group(0)!r}"
    assert "**" not in text
    return text
