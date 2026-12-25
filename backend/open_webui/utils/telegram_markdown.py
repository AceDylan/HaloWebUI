"""Markdown as Telegram shows it: plain text plus message entities (bold, code, links, quotes).

Entities rather than ``parse_mode``: the text needs no escaping, so nothing in it can make Telegram
refuse the message, a long push can be cut anywhere, and a reply quotes the same words (the Hermes
plugin's chat_reply finds the chat by the link in them).

Telegram has no headings, lists or tables: a heading becomes bold, a list item gets a bullet (☑ / ☐
for a task), and a table row becomes its first cell in bold with a line per other column, as Hermes
writes tables there.
"""

from __future__ import annotations

import re
from functools import lru_cache
from typing import NamedTuple, Optional

# comes with typer (open_webui/__init__.py) through rich
from markdown_it import MarkdownIt
from markdown_it.rules_inline.state_inline import Delimiter

_BULLETS = ("• ", "◦ ", "▪ ")
_RULE = "—————"
_TASK_RE = re.compile(r"^\[([ xX])\]\s+")
_BR_RE = re.compile(r"<br\s*/?>", re.I)
_LINK_RE = re.compile(r"^(?:https?://|tg://|mailto:)", re.I)
# CJK letters, kana, hangul, and the punctuation written with them
_CJK_RE = re.compile("[\u2014\u2018-\u201d\u2026\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]")
_SPANS = {"strong": "bold", "em": "italic", "s": "strikethrough"}


class Entity(NamedTuple):
    """A format over ``text[start:end]`` (Python characters; see :func:`telegram_entities`)."""

    type: str
    start: int
    end: int
    extra: Optional[dict] = None


def _emphasis(state, silent: bool) -> bool:
    """markdown-it's own ``emphasis`` rule, except next to CJK text: CommonMark wants a space or
    punctuation after ``**验证：**`` for it to close, and Chinese is written without one."""
    marker = state.src[state.pos]
    if silent or marker not in "_*":
        return False
    scanned = state.scanDelims(state.pos, marker == "*")
    can_open, can_close = scanned.can_open, scanned.can_close
    end = state.pos + scanned.length
    before = state.src[state.pos - 1] if state.pos > 0 else " "
    after = state.src[end] if end < state.posMax else " "
    if marker == "*" and (_CJK_RE.match(before) or _CJK_RE.match(after)):
        can_open, can_close = not after.isspace(), not before.isspace()
    for _ in range(scanned.length):
        token = state.push("text", "", 0)
        token.content = marker
        state.delimiters.append(Delimiter(
            marker=ord(marker), length=scanned.length, token=len(state.tokens) - 1, end=-1,
            open=can_open, close=can_close))
    state.pos = end
    return True


@lru_cache(maxsize=1)
def _parser() -> MarkdownIt:
    md = MarkdownIt("commonmark", {"html": False}).enable(["table", "strikethrough"])
    md.inline.ruler.at("emphasis", _emphasis)
    return md


class _Writer:
    def __init__(self, source: str):
        self.lines = source.split("\n")
        self.text = ""
        self.entities: list[Entity] = []

    def mark(self, kind: str, start: int, extra: Optional[dict] = None) -> None:
        """Format what was written since *start*, without the blanks around it."""
        chunk = self.text[start:]
        end = start + len(chunk.rstrip())
        start += len(chunk) - len(chunk.lstrip())
        if end > start:
            self.entities.append(Entity(kind, start, end, extra))

    # --- inline ---------------------------------------------------------------------------------

    def inline(self, tokens, indent: str = "", *, bold: bool = False) -> None:
        """*bold*: the caller marks the whole of it bold, so no bold inside."""
        opened: list[tuple[int, str]] = []
        for token in tokens or []:
            if token.type == "text":
                self.text += _BR_RE.sub("\n" + indent, token.content)
            elif token.type in ("softbreak", "hardbreak"):
                self.text += "\n" + indent
            elif token.type == "code_inline":
                start = len(self.text)
                self.text += token.content
                self.mark("code", start)
            elif token.type == "image":
                self._link(len(self.text), str(token.attrGet("src") or ""), label=token.content or "图片")
            elif token.type == "link_open":
                opened.append((len(self.text), str(token.attrGet("href") or "")))
            elif token.type == "link_close":
                self._link(*opened.pop())
            elif token.nesting == 1:
                opened.append((len(self.text), ""))
            elif token.nesting == -1:
                start, _ = opened.pop()
                kind = _SPANS.get(token.tag)
                if kind and not (bold and kind == "bold"):
                    self.mark(kind, start)
            else:
                self.text += token.content

    def _link(self, start: int, href: str, label: str = "") -> None:
        self.text += label
        # an address only the page can open (/api/v1/files/…) stays as its label
        if _LINK_RE.match(href) and self.text[start:] != href:
            self.mark("text_link", start, {"url": href})

    # --- blocks ---------------------------------------------------------------------------------

    def _gap(self, token) -> str:
        """Between two blocks: a blank line where the source has one."""
        line = token.map[0] if token.map else 0
        blank = line > 0 and not self.lines[line - 1].strip(" \t>")
        return "\n\n" if blank else "\n"

    def blocks(self, tokens, indent: str = "", depth: int = 0, quoted: bool = False) -> None:
        """*tokens*: whole sibling blocks. The first goes on the current line."""
        i, first = 0, True
        while i < len(tokens):
            token = tokens[i]
            end = _closing(tokens, i)
            inner = tokens[i + 1:end]
            if not first:
                self.text += self._gap(token)
            if not first and token.type not in ("bullet_list_open", "ordered_list_open"):
                self.text += indent
            start = len(self.text)
            if token.type == "heading_open":
                self.inline(inner[0].children, indent, bold=True)
                self.mark("bold", start)
            elif token.type == "paragraph_open":
                self.inline(inner[0].children, indent)
            elif token.type in ("fence", "code_block"):
                self.text += token.content.rstrip("\n")
                language = (token.info or "").strip().split(" ")[0]
                self.mark("pre", start, {"language": language} if language else None)
            elif token.type == "hr":
                self.text += _RULE
            elif token.type == "blockquote_open":
                self.blocks(inner, indent, depth, True)
                if not quoted:  # Telegram has no quote inside a quote
                    self.mark("blockquote", start)
            elif token.type in ("bullet_list_open", "ordered_list_open"):
                self._list(token, inner, indent, depth, quoted)
            elif token.type == "table_open":
                self._table(inner, indent)
            i, first = end + 1, False

    def _list(self, token, items, indent: str, depth: int, quoted: bool) -> None:
        number = int(token.attrGet("start") or 1) if token.type == "ordered_list_open" else None
        i, first = 0, True
        while i < len(items):
            end = _closing(items, i)
            inner = items[i + 1:end]
            if not first:
                self.text += self._gap(items[i])
            marker = _BULLETS[min(depth, len(_BULLETS) - 1)]
            if number is not None:
                marker, number = f"{number}. ", number + 1
            elif task := _task(inner):
                marker = task
            self.text += indent + marker
            self.blocks(inner, indent + "    ", depth + 1, quoted)
            i, first = end + 1, False

    def _table(self, tokens, indent: str) -> None:
        rows: list[list] = []
        for token in tokens:
            if token.type == "tr_open":
                rows.append([])
            elif token.type == "inline":
                rows[-1].append(token)
        header, body = rows[0], rows[1:]
        for index, row in enumerate(body or [header]):
            if index:
                self.text += ("\n\n" if len(header) > 1 else "\n") + indent
            # the row's name: its first cell that says something
            name = next((cell for cell in row if cell.content.strip()), None)
            if name is None:
                continue
            start = len(self.text)
            self.inline(name.children, indent, bold=True)
            self.mark("bold", start)
            for title, cell in zip(header, row):
                if cell is name or not cell.content.strip():
                    continue
                self.text += f"\n{indent}• "
                if title.content.strip():
                    self.inline(title.children, indent)
                    self.text += "："
                self.inline(cell.children, indent + "    ")


def _closing(tokens, start: int) -> int:
    """The index of the token that closes the block opened at *start*."""
    depth = 0
    for i in range(start, len(tokens)):
        depth += tokens[i].nesting
        if depth == 0:
            return i
    return len(tokens) - 1


def _task(item) -> str:
    """☑ / ☐ for a ``[x]`` / ``[ ]`` item, whose box is taken out of its text."""
    children = item[1].children if len(item) > 1 and item[0].type == "paragraph_open" else None
    match = _TASK_RE.match(children[0].content) if children and children[0].type == "text" else None
    if not match:
        return ""
    children[0].content = children[0].content[match.end():]
    return "☐ " if match.group(1) == " " else "☑ "


def render(markdown: str) -> tuple[str, list[Entity]]:
    """*markdown* as the text Telegram shows and the formats over it."""
    source = str(markdown or "").replace("\r\n", "\n").replace("\r", "\n")
    writer = _Writer(source)
    writer.blocks(_parser().parse(source))
    return writer.text, writer.entities


def cut(entities: list[Entity], start: int, end: int) -> list[Entity]:
    """The formats over ``text[start:end]``, counted from *start*."""
    return [
        entity._replace(start=max(entity.start, start) - start, end=min(entity.end, end) - start)
        for entity in entities
        if entity.start < end and entity.end > start
    ]


def telegram_entities(text: str, entities: list[Entity]) -> list[dict]:
    """*entities* over *text* as the Bot API takes them: offsets in UTF-16 units."""
    units = [0]
    for char in text:
        units.append(units[-1] + (2 if ord(char) > 0xFFFF else 1))
    return [
        {"type": e.type, "offset": units[e.start], "length": units[e.end] - units[e.start], **(e.extra or {})}
        for e in sorted(entities, key=lambda e: (e.start, -e.end))
    ]
