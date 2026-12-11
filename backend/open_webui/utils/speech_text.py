"""Remove private model output before sending answer text to a speech provider."""

import re


# Tokenize markup outside Markdown code. Counting elements (including untyped nested
# details) avoids resuming speech at the first closing tag inside a hidden block.
_TOKEN = re.compile(
    r"(?P<fence>^[ \t]{0,3}(?:`{3,}|~{3,})[^\n]*)|(?P<ticks>`+)"
    r"|(?P<comment><!--)|(?P<endcomment>-->)"
    r"|(?P<tag></?(?:details|thinking|think|reasoning|reason|thought|tool_calls)(?=[\s/>])"
    r"""(?:[^<>'"]|"[^"]*"|'[^']*')*>)"""
    r"|(?P<marker><\|(?:begin|end)_of_(?:thought|solution)\|>)",
    re.I | re.M,
)
# Halo quotes each line of reasoning. Its contents cannot open or close markup.
_DETAILS_TOKEN = re.compile(r"(?P<quoted_line>^[ \t]*>[^\n]*)|" + _TOKEN.pattern, _TOKEN.flags)
_COMMENT_DELIMITER = re.compile(r"<!--|-->")
_ATTR = re.compile(r"""([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?""")


def strip_non_spoken(text: str) -> str:
    if "<" not in text:
        return text
    spans = []
    details = []
    thoughts = []
    fence = inline = ""
    comment = None
    position = 0
    while match := (_DETAILS_TOKEN if details else _TOKEN).search(text, position):
        position = match.end()
        if match.lastgroup == "quoted_line":
            continue
        token = match[0]
        if comment is not None:
            if match.lastgroup == "endcomment":
                spans.append((comment, match.end()))
                comment = None
            continue
        if match.lastgroup == "fence":
            mark = re.match(r"\s*(`+|~+)", token)[1]
            if not fence:
                fence, inline = mark, ""
            elif mark.startswith(fence) and token.strip() == mark:
                fence = ""
            continue
        if fence:
            continue
        if match.lastgroup == "ticks":
            if inline == token:
                inline = ""
            elif not inline and re.search(
                r"(?<!`)" + token + r"(?!`)", text[match.end() :].split("\n\n", 1)[0]
            ):
                inline = token
            continue
        if inline:
            continue

        start, end = match.span()
        if match.lastgroup == "comment":
            if details:
                # Skip complete comments (which can quote </details>) without
                # letting an unfinished one put the answer into comment state.
                delimiter = _COMMENT_DELIMITER.search(text, end)
                if delimiter and delimiter[0] == "-->":
                    position = delimiter.end()
            else:
                comment = start
            continue
        line_start = not text[text.rfind("\n", 0, start) + 1 : start].strip()
        if match.lastgroup == "tag":
            name = re.match(r"</?(\w+)", token)[1].lower()
            closing = token.startswith("</")
            if name == "details":
                fence = inline = ""
                if closing and details:
                    spans.append((details.pop(), end))
                elif not closing and (
                    details
                    or (
                        line_start
                        and any(
                            attr[1].lower() == "type" and "=" in attr[0]
                            for attr in _ATTR.finditer(token[len("<details") : -1])
                        )
                    )
                ):
                    details.append(start)
                continue
            if name == "tool_calls":
                if token.endswith("/>"):
                    spans.append((start, end))
                continue
        elif match.lastgroup == "marker":
            if "solution" in token.lower():
                spans.append((start, end))
                continue
            name = "marker"
            closing = token.lower() == "<|end_of_thought|>"
        else:
            continue
        if details:
            continue
        if not closing:
            thoughts.append((name, start, line_start))
        elif thoughts and thoughts[-1][0] == name:
            spans.append((thoughts.pop()[1], end))
        elif not thoughts:
            spans.append((0, end))

    if comment is not None:
        spans.append((comment, len(text)))
    spans.extend((pos, len(text)) for pos in details)
    spans.extend((pos, len(text)) for _, pos, at_start in thoughts if at_start)
    pieces = []
    cursor = 0
    for start, end in sorted(spans):
        if start > cursor:
            pieces.append(text[cursor:start])
        cursor = max(cursor, end)
    pieces.append(text[cursor:])
    return "".join(pieces)
