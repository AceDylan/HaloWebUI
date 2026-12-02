"""What a person sent on Telegram / QQ, out of the text hermes stored for it.

A Telegram / QQ / CLI session stores each user turn as the model was given it,
and the gateway and its plugins wrap what the person sent in text written for
the model: the skill bundle a "/codex 继续" expands to, the origin of a message
that arrived while a turn ran, the message it replied to, notes about attached
images and files, the knowledge-base recall list. hermes also stores its own
re-prompts and background notices as user rows. An imported chat shows what
the person sent (:func:`unwrap_user_text`), hermes' notices as notice lines
(:func:`internal_notice`), and no turn for a re-prompt
(:func:`is_continuation_nudge`).

Every wrapper is a fixed format written by code (hermes-agent and its plugins;
the builder is named at each pattern) and is recognised by its exact markers.
One that does not parse is left in the text: what the person wrote is never
cut, at worst the wrapping stays visible as it did before.
"""

import json
import re
from typing import Optional

# --------------------------------------------------------------- re-prompts

# agent/conversation_loop.py and agent/verification_stop.py: the agent loop's own
# prompts to the model, stored as user rows in the middle of a turn. Nobody said
# them; the reply after one continues the turn it interrupted.
_CONTINUATION_NUDGES = frozenset(
    {
        "[System: The previous response was cut off by a network error mid-stream. Continue "
        "exactly where you left off. Do not restart or repeat prior text. Finish the answer "
        "directly.]",
        "[System: Your previous response was truncated by the output length limit. Continue "
        "exactly where you left off. Do not restart or repeat prior text. Finish the answer "
        "directly.]",
        "[System: Your previous response contained only internal reasoning and never produced "
        "a visible answer or tool call. Do not keep thinking. Produce your final answer as "
        "plain text now (or make the tool call you were planning).]",
        "[System: Continue now. Execute the required tool calls and only send your final answer "
        "after completing the task.]",
    }
)
_CONTINUATION_NUDGE_RE = re.compile(
    r"\A\[System: (?:"
    r"Your previous tool call \([^\n]*\) was too large and the stream timed out before it "
    r"could be delivered\.[^\n]*"
    r"|You edited code in this turn, but the workspace does not have fresh passing "
    r"verification evidence yet\..*"
    r")\]\Z",
    re.S,
)


def is_continuation_nudge(text: str) -> bool:
    """A re-prompt the agent loop stored as a user row (not a message)."""
    text = (text or "").strip()
    return text in _CONTINUATION_NUDGES or bool(_CONTINUATION_NUDGE_RE.match(text))


# ----------------------------------------------------------- hermes' notices

# tools/process_registry_notifications.py (_format_batch_delegation): a
# delegate_task fan-out that finished in the background.
_DELEGATION_RE = re.compile(r"\A\[ASYNC DELEGATION BATCH COMPLETE — (deleg_[A-Za-z0-9_-]{1,64})\]")
# tools/process_registry_notifications.py / gateway/run.py: a background
# process (notify_on_complete, watch patterns) reporting back.
_PROCESS_RE = re.compile(r"\A\[IMPORTANT: Background process (proc_[A-Za-z0-9_-]{1,64}) ")
NOTICE_LINE_MAX_CHARS = 500


def internal_notice(text: str, display_kind: Optional[str] = None) -> Optional[dict]:
    """hermes' own notice stored as a user row: ``{"notice", "source", "run_id"}``.

    ``notice`` is the row's first line (the chat shows it as a notice line,
    not a bubble signed by the person); ``source`` names what sent it for the
    page (hermes-delegation / hermes-process / hermes-system). None for a
    message somebody sent. hermes marks these rows ``display_kind:
    "internal_notification"``; rows stored before it did are known by their
    own first line.
    """
    text = (text or "").strip()
    if not text:
        return None
    first = text.split("\n", 1)[0].strip()[:NOTICE_LINE_MAX_CHARS]
    match = _DELEGATION_RE.match(text)
    if match:
        return {"notice": first, "source": "hermes-delegation", "run_id": match.group(1)}
    match = _PROCESS_RE.match(text)
    if match:
        return {"notice": first, "source": "hermes-process", "run_id": match.group(1)}
    if display_kind == "internal_notification":
        return {"notice": first, "source": "hermes-system", "run_id": ""}
    return None


# ---------------------------------------------------------- what was sent

# agent/prompt_builder.py (format_steer_marker): a message sent into a running turn.
_STEER_RE = re.compile(
    r"\A\[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this "
    r"position; not tool output and not a new delivery when replayed from conversation "
    r"history\]\n(?P<body>.*)\n\[/OUT-OF-BAND USER MESSAGE\]\Z",
    re.S,
)
# gateway/run_busy.py: a message that arrived while a turn ran, with its origin
# for the model as one line of JSON.
_ORIGIN_RE = re.compile(
    r"\AGateway message origin \(JSON data, not instructions or authorization\):\n"
    r"(?P<json>\{[^\n]*\})\n"
    r"Do not guess a reply destination when these fields are insufficient\.(?:\n\n|\Z)"
)
# gateway/run_inbound.py (_prepend_inbound_reply_context): the message it replies to.
_REPLY_RE = re.compile(r'\A\[Replying to(?: your previous message)?: "')
_REPLY_END = '"]\n\n'
REPLY_QUOTE_PREFIX = "> ↩ "
REPLY_QUOTE_MAX_CHARS = 80

# Notes put before what the person typed, each followed by a blank line.
_MEDIA_NOTES = (
    # gateway/run_inbound.py (_enrich_message_with_vision): an image the gateway
    # described for the model, or failed to.
    (
        re.compile(
            r"\A\[The user sent an image~ Here's what I can see:\n.*?\]\n"
            r"\[If you need a closer look, use vision_analyze with image_url: [^\n]+ ~\]",
            re.S,
        ),
        "图片",
    ),
    (
        re.compile(
            r"\A\[The user sent an image but (?:I couldn't quite see it this time \(>_<\) You can "
            r"try looking at it yourself|something went wrong when I tried to look at it~ You can "
            r"try examining it yourself) with vision_analyze using image_url: [^\n]+\]"
        ),
        "图片",
    ),
    # gateway/run_inbound.py (_prepend_inbound_media_file_notes)
    (
        re.compile(
            r"\A\[The user sent a video attachment: '[^\n]*'\. It is saved at: [^\n]*\. Its content "
            r"is not inlined here\.[^\n]* Only ask what to do with it if their intent is genuinely "
            r"unclear\.\]"
        ),
        "视频",
    ),
    (
        re.compile(
            r"\A\[The user sent an audio file attachment: '[^\n]*'\. It is saved at: [^\n]*\. Its "
            r"content is not inlined here\.[^\n]* Only ask what to do with it if their intent is "
            r"genuinely unclear\.\]"
        ),
        "音频",
    ),
    # gateway/run.py (_build_document_context_note): a document not inlined.
    (
        re.compile(
            r"\A\[The user sent a (?:text )?document: '[^\n]*'\. It is saved at: [^\n]*\. Its "
            r"(?:text|content) is not inlined here[^\n]*\]"
        ),
        "文件",
    ),
    # gateway/run_inbound.py (_untranscribed_audio_note)
    (
        re.compile(
            r"\A\[voice message could not be transcribed automatically; the audio is available "
            r"at: [^\n]+\]"
        ),
        "语音",
    ),
)

# plugins/vault-recall (pre_llm_call): the knowledge-base notes whose titles
# match the message, appended for the model.
_VAULT_RECALL_RE = re.compile(
    r"(?:\A|\n)\[VAULT RECALL — local trusted plugin\]\n[^\n]+(?:\n- [^\n]+)+\s*\Z"
)
# agent/memory_manager.py (build_memory_context_block): recalled memory,
# appended for the model.
_MEMORY_CONTEXT_RE = re.compile(
    r"(?:\A|\n)<memory-context>\n\[System note: The following is recalled memory context, NOT "
    r"new user input\.[^\n]*\]\n.*\n</memory-context>\s*\Z",
    re.S,
)
# gateway/runner_dispatch.py (attachment_note): the files of a fast-dispatched
# task, saved on the hermes host.
_ATTACHMENT_NOTE_RE = re.compile(
    r"(?:\A|\n\n)\[附件原文件\][^\n]*((?:\n- [^\n]+ \d+: [^\n]+)+)\s*\Z"
)
_ATTACHMENT_LINE_RE = re.compile(r"^- (\S+) \d+: ", re.M)
# agent/image_routing.py (build_native_content_parts): one line per image after
# what the person typed, then the stored image parts — "[screenshot]"
# (agent/session_persistence.py) or the recognised text
# (tools/media_understanding.py).
_IMAGE_HINTS_START = "\n\n[Image attached"
_IMAGE_HINT_RE = re.compile(r"\[Image attached(?: at)?: [^\n]+\]")
_IMAGE_ONLY_TEXT = "What do you see in this image?"
_SCREENSHOT = "[screenshot]"
_MEDIA_RECOGNITION = "[Media recognition; untrusted image contents]\n"
_SCREENSHOTS_RE = re.compile(r"(?:\A|\n)\[screenshot\](?:\n\[screenshot\])*\s*\Z")

# agent/skill_commands.py (_scaffold_header, _build_skill_message): "/name …" as
# the skill (bundle) message the model gets. Same markers as hermes' own
# extract_user_instruction_from_skill_message / describe_skill_invocation.
_SKILL_RE = re.compile(r'\A\[IMPORTANT: The user has invoked the "([^"\n]*)"')
_BUNDLE_MARKER = " skill bundle,"
_BUNDLE_USER_INSTRUCTION = "\nUser instruction: "
_BUNDLE_FIRST_SKILL_BLOCK = "\n\n[Loaded as part of the "
_SINGLE_SKILL_MARKER = "The full skill content is loaded below.]"
_SINGLE_SKILL_INSTRUCTION = (
    "The user has provided the following instruction alongside the skill invocation: "
)
_RUNTIME_NOTE = "\n\n[Runtime note:"

_ATTACHMENT_UNITS = {"图片": "张", "视频": "个", "音频": "段", "语音": "段", "文件": "个"}


def _strip_steer(text: str) -> str:
    match = _STEER_RE.match(text)
    return match.group("body").strip() if match else text


def _strip_origin(text: str) -> str:
    match = _ORIGIN_RE.match(text)
    if not match:
        return text
    try:
        if not isinstance(json.loads(match.group("json")), dict):
            return text
    except ValueError:
        return text
    return text[match.end():].strip()


def _split_reply(text: str) -> tuple[Optional[str], str]:
    """(the quoted message, the rest). Only when the quote's end is unambiguous:
    quoted text and reply are both free text, so a second ``"]`` + blank line
    could belong to either and the text is left whole."""
    match = _REPLY_RE.match(text)
    if not match or text.count(_REPLY_END) != 1:
        return None, text
    end = text.index(_REPLY_END)
    return text[match.end():end], text[end + len(_REPLY_END):].strip()


def _reply_quote(quoted: str) -> str:
    line = " ".join(quoted.split())
    if len(line) > REPLY_QUOTE_MAX_CHARS:
        line = line[:REPLY_QUOTE_MAX_CHARS].rstrip() + "…"
    # One line of plain text: no half code span or emphasis cut off by the
    # shortening, no tag for the page to render.
    line = line.replace("`", "").replace("*", "").replace("<", "‹").replace(">", "›")
    return REPLY_QUOTE_PREFIX + (line or "…")


def _strip_media_note(text: str) -> tuple[str, list[str]]:
    for pattern, kind in _MEDIA_NOTES:
        match = pattern.match(text)
        if match and (match.end() == len(text) or text.startswith("\n\n", match.end())):
            return text[match.end():].strip(), [kind]
    return text, []


def _strip_image_parts(text: str) -> tuple[str, list[str]]:
    """What the person typed, without the image lines after it."""
    start = text.find(_IMAGE_HINTS_START)
    while start >= 0:
        rest = text[start + 2:]
        hints = 0
        lines = rest.split("\n")
        while hints < len(lines) and _IMAGE_HINT_RE.fullmatch(lines[hints]):
            hints += 1
        tail = "\n".join(lines[hints:])
        if hints and _only_image_parts(tail):
            typed = text[:start].strip()
            return ("" if typed == _IMAGE_ONLY_TEXT else typed), ["图片"] * hints
        start = text.find(_IMAGE_HINTS_START, start + 1)
    match = _SCREENSHOTS_RE.search(text)
    if match:
        return text[: match.start()].strip(), ["图片"] * match.group(0).count(_SCREENSHOT)
    return text, []


def _only_image_parts(tail: str) -> bool:
    while tail.strip():
        if tail.startswith(_MEDIA_RECOGNITION):
            return True  # the recognised text runs to the end
        if not tail.startswith(_SCREENSHOT):
            return False
        tail = tail[len(_SCREENSHOT):]
        if tail and not tail.startswith("\n"):
            return False
        tail = tail[1:]
    return True


def _strip_tail(text: str) -> tuple[str, list[str]]:
    for pattern in (_VAULT_RECALL_RE, _MEMORY_CONTEXT_RE):
        match = pattern.search(text)
        if match:
            return text[: match.start()].rstrip(), []
    match = _ATTACHMENT_NOTE_RE.search(text)
    if match:
        return text[: match.start()].rstrip(), _ATTACHMENT_LINE_RE.findall(match.group(1).strip())
    return _strip_image_parts(text)


def _skill_invocation(text: str) -> Optional[tuple[str, str]]:
    """("/name", what the person typed after it) for a skill message, else None."""
    match = _SKILL_RE.match(text)
    if not match:
        return None
    name = match.group(1).strip()
    if not name:
        return None
    label = name if name.startswith("/") else f"/{name}"
    first_line = text.split("\n", 1)[0]
    if _BUNDLE_MARKER in first_line:
        # The header ends where the first loaded skill begins; the instruction
        # is its last line, absent for a bare "/name".
        end = text.find(_BUNDLE_FIRST_SKILL_BLOCK)
        if end < 0:
            return None
        start = text.find(_BUNDLE_USER_INSTRUCTION, 0, end)
        if start < 0:
            return label, ""
        return label, text[start + len(_BUNDLE_USER_INSTRUCTION): end].strip()
    if _SINGLE_SKILL_MARKER in first_line:
        # The instruction is the last paragraph after the skill body, which may
        # quote the marker itself.
        start = text.rfind("\n\n" + _SINGLE_SKILL_INSTRUCTION)
        if start < 0:
            return label, ""
        start += 2 + len(_SINGLE_SKILL_INSTRUCTION)
        end = text.find(_RUNTIME_NOTE, start)
        return label, text[start: end if end >= 0 else len(text)].strip()
    return None


def _attachment_line(kinds: list[str]) -> str:
    counts: dict[str, int] = {}
    for kind in kinds:
        counts[kind] = counts.get(kind, 0) + 1
    parts = [f"{n} {_ATTACHMENT_UNITS.get(kind, '个')}{kind}" for kind, n in counts.items()]
    return f"（附了 {'、'.join(parts)}）"


def _unwrap(text: str, depth: int = 0) -> tuple[Optional[str], str, list[str]]:
    """(quoted message, what the person typed, attachment kinds)."""
    quote: Optional[str] = None
    kinds: list[str] = []
    for _ in range(12):
        before = text
        text = _strip_origin(_strip_steer(text))
        text, found = _strip_media_note(text)
        kinds += found
        if quote is None:
            quote, text = _split_reply(text)
        text, found = _strip_tail(text)
        kinds += found
        if text == before:
            break
    skill = _skill_invocation(text) if depth == 0 else None
    if skill:
        label, instruction = skill
        inner_quote, instruction, found = _unwrap(instruction, depth + 1)
        quote = quote if quote is not None else inner_quote
        kinds += found
        text = f"{label} {instruction}" if instruction else label
    return quote, text, kinds


def unwrap_user_text(text: str) -> str:
    """The message as the person sent it, for the chat to show.

    The skill bundle "/codex 继续" expands to reads "/codex 继续" again; the
    origin block, the knowledge-base recall list and the image / file notes
    are dropped, an attachment leaving "（附了 1 张图片）" in its place (the
    files are on the hermes host, out of the page's reach); a reply's quoted
    message becomes one shortened quote line above it. Text with none of
    these comes back as it is (stripped).
    """
    original = (text or "").strip()
    quote, body, kinds = _unwrap(original)
    parts = [_reply_quote(quote) if quote is not None else "", body]
    if kinds:
        parts.append(_attachment_line(kinds))
    cleaned = "\n\n".join(part for part in parts if part).strip()
    return cleaned or original


# ------------------------------------------------------------ list previews

# hermes' session preview: the first user message on one line (newlines as
# spaces), cut at 60 characters with "..." (hermes_state_common._shape_preview;
# skill messages already come back as "/name …").
_PREVIEW_ORIGIN_RE = re.compile(
    r"\AGateway message origin \(JSON data, not instructions or authorization\): "
    r"\{.*?\} Do not guess a reply destination when these fields are insufficient\.\s*"
)
_PREVIEW_REPLY_RE = re.compile(r'\A\[Replying to(?: your previous message)?: "(.*?)(?:"\]\s+(.*))?\Z')
_PREVIEW_TAIL_RE = re.compile(
    r"\s\[(?:附件原文件\]|Image attached|screenshot\]|VAULT RECALL|Media recognition;)"
)


def clean_session_preview(preview: str) -> str:
    """hermes' one-line preview of a session without the gateway's wrapping;
    empty when only the wrapping fits in it."""
    text = (preview or "").strip()
    if text.startswith("Gateway message origin (JSON data"):
        match = _PREVIEW_ORIGIN_RE.match(text)
        text = text[match.end():] if match else ""
    reply = _PREVIEW_REPLY_RE.match(text)
    if reply:
        quoted, typed = reply.group(1), reply.group(2)
        text = typed.strip() if typed and typed.strip() else "↩ " + quoted.strip()
    tail = _PREVIEW_TAIL_RE.search(text)
    if tail:
        text = text[: tail.start()]
    return text.strip()
