"""Reasoning ("thinking") text in stored chat messages (moved out of utils/middleware.py).

The chat stores a model's reasoning in ``<details type="reasoning">`` blocks. Before a
conversation goes back to a model those blocks are removed (``strip_reasoning_details``), so
old thinking does not fill the context; DeepSeek's thinking mode needs the reasoning of the
turn that called tools sent back as ``reasoning_content`` (``_build_tool_call_assistant_message``).
Pure functions; utils/middleware.py imports every name defined here.
"""

import html
import re
from typing import Any, Callable


# Regex to strip <details type="reasoning"> blocks from stored message content.
# This prevents thinking/reasoning tokens from leaking into the model's context
# (KV cache protection for reasoning models).
_REASONING_DETAILS_RE = re.compile(
    r"""<details\b(?=[^>]*\btype=["']reasoning["'])[^>]*>.*?</details>""",
    re.DOTALL | re.IGNORECASE,
)
_REASONING_DETAILS_CAPTURE_RE = re.compile(
    r"""<details\b(?=[^>]*\btype=["']reasoning["'])[^>]*>(.*?)</details>""",
    re.DOTALL | re.IGNORECASE,
)
_DETAILS_SUMMARY_RE = re.compile(
    r"<summary\b[^>]*>.*?</summary>", re.DOTALL | re.IGNORECASE
)


def strip_reasoning_details(content: str) -> str:
    """Remove <details type="reasoning"> blocks from message content."""
    if not content or not isinstance(content, str):
        return content or ""
    return _REASONING_DETAILS_RE.sub("", content).strip()


def _extract_reasoning_content_from_serialized_details(content: Any) -> str:
    """Recover raw reasoning text from stored UI <details type="reasoning"> blocks."""
    if not isinstance(content, str) or not content:
        return ""

    parts: list[str] = []
    for match in _REASONING_DETAILS_CAPTURE_RE.finditer(content):
        body = _DETAILS_SUMMARY_RE.sub("", match.group(1) or "")
        lines: list[str] = []
        for line in body.splitlines():
            stripped = line.strip()
            if stripped.startswith(">"):
                stripped = stripped[1:].lstrip()
            lines.append(stripped)
        text = html.unescape("\n".join(lines).strip())
        if text:
            parts.append(text)

    return "\n".join(parts).strip()


def _collect_reasoning_content_from_blocks(content_blocks: Any) -> str:
    """Collect reasoning text that belongs to the assistant turn before tool_calls."""
    if not isinstance(content_blocks, list):
        return ""

    parts: list[str] = []
    for block in content_blocks:
        if not isinstance(block, dict):
            continue

        block_type = block.get("type")
        block_content = block.get("content")

        if block_type == "reasoning" and block_content:
            parts.append(str(block_content))
            continue

        if block_type == "text":
            text_reasoning = _extract_reasoning_content_from_serialized_details(
                block_content
            )
            if text_reasoning:
                parts.append(text_reasoning)

    return "\n".join(part for part in parts if str(part).strip()).strip()


def _build_tool_call_assistant_message(
    prefix_blocks: list[dict],
    tool_calls: Any,
    serialize_content_blocks: Callable[..., str],
) -> dict:
    """Build an OpenAI-compatible assistant tool-call message.

    DeepSeek thinking mode requires the assistant message that contains tool_calls
    to also carry the original reasoning_content in the next request.
    """
    visible_content = serialize_content_blocks(prefix_blocks, include_reasoning=False)
    reasoning_content = _collect_reasoning_content_from_blocks(prefix_blocks)

    message = {
        "role": "assistant",
        "content": visible_content if visible_content else "",
        "tool_calls": tool_calls,
    }
    if reasoning_content:
        message["reasoning_content"] = reasoning_content

    return message
