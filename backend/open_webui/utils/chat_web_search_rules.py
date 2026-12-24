"""Web search in a chat: the rules that need no model, no request and no database (moved out
of utils/middleware.py).

- The four modes (off / Halo's own search / the provider's native search / auto) and how a
  stored value is read as one of them, and which built-in web tools each mode hides.
- 自动联网's quick decision: a message that says not to search, small talk, or an explicit
  "search for" is settled here without asking a model; the rest goes to the task model with
  ``AUTO_WEB_SEARCH_DECISION_PROMPT`` (utils/middleware._resolve_auto_web_search_decision),
  whose answer is read by the JSON helpers below.
- When a native web search or native file input failed in a way worth one more try (with
  Halo's search, with retrieval, or after clearing a stale uploaded-file id).

utils/middleware.py imports every name defined here, so existing imports from there keep
working; the parts that call a model or read a connection stay there.
"""

import json
import re
from typing import Any, Optional

from starlette.responses import Response

from open_webui.utils.chat_reasoning import strip_reasoning_details
from open_webui.utils.misc import get_last_user_message


WEB_SEARCH_MODE_OFF = "off"
WEB_SEARCH_MODE_HALO = "halo"
WEB_SEARCH_MODE_NATIVE = "native"
WEB_SEARCH_MODE_AUTO = "auto"
WEB_SEARCH_RUNTIME_MODES = {
    WEB_SEARCH_MODE_HALO,
    WEB_SEARCH_MODE_NATIVE,
    WEB_SEARCH_MODE_AUTO,
}

AUTO_WEB_SEARCH_DECISION_PROMPT = """### Task:
Decide whether the assistant should use web search before answering the latest user message.

### Rules:
- Decide from the user's actual intent, not from surface patterns. A message is not a search request just because it contains a link, a keyword, or a question mark.
- Use web search when the user asks to search, browse, open, verify, or fact-check something, or when a correct answer depends on current, recent, fast-changing, or external facts the assistant cannot reliably know on its own.
- Use web search for news, weather, prices, schedules, sports, laws, regulations, software/library versions, product availability, company/public figures, and anything explicitly described as latest/current/today/recent.
- A URL in the message does NOT by itself require web search. Only search when the user clearly wants you to retrieve, open, summarize, or verify the live content of that link. If the link is merely context, an example, part of code, or something the user is just discussing or pasting, do not search.
- Do not use web search for translation, rewriting, summarizing supplied content, coding from provided context, math, brainstorming, or general knowledge that does not depend on current facts.
- Do not use web search if the user explicitly asks not to search or not to use the internet.
- When in doubt and the answer does not actually depend on live external information, prefer NOT searching.
- When web search is needed, provide 1-3 concise search queries in the user's language.

### Output:
Return only JSON in this shape:
{
  "should_search": true,
  "queries": ["query1"],
  "reason": "short reason"
}

If web search is not needed, return:
{
  "should_search": false,
  "queries": [],
  "reason": "short reason"
}

Today's date: {{CURRENT_DATE}}

### Chat History:
<chat_history>
{{CHAT_HISTORY}}
</chat_history>
"""

_AUTO_WEB_SEARCH_NEGATIVE_RE = re.compile(
    r"不要(?:联网|搜索|查|检索)|别(?:联网|搜索|查|检索)|不用(?:联网|搜索|查|检索)|"
    r"无需(?:联网|搜索|查|检索)|不要用网|不要上网|不需要联网|"
    r"do not (?:search|browse|use (?:the )?(?:web|internet))|"
    r"don't (?:search|browse|use (?:the )?(?:web|internet))|"
    r"without (?:searching|browsing|web|internet)",
    re.IGNORECASE,
)
_AUTO_WEB_SEARCH_EXPLICIT_RE = re.compile(
    r"联网(?:搜|查|搜索)|用(?:一下)?联网|开启联网搜索|搜一下|搜索一下|查一下|查查|帮我搜|帮我查|上网查|网上查|核实一下|验证一下|"
    r"\b(?:search|browse|web search|look up|google|verify|fact[- ]check)\b",
    re.IGNORECASE,
)

# Greetings, thanks and "what can you do": nothing to look up. Each one used to cost a decision
# call to the chat's own model first (task.auto_web_search_decision.use_main_model), 143 s for
# claude-chat on "你能做什么" (2026-09-30); 20 of 26 decisions in ten days were "no search".
_AUTO_WEB_SEARCH_SMALL_TALK_RE = re.compile(
    r"^(?:(?:你好|您好|hi|hello|hey|嗨|哈喽|早上好|中午好|下午好|晚上好|谢谢你?|多谢|感谢|辛苦了|在吗|在不在|"
    r"你是谁|你叫什么(?:名字)?|你是(?:什么|哪个)模型|你(?:都)?能(?:做|干)(?:些)?什么|你(?:都)?会(?:做|干)?(?:些)?什么|"
    r"你(?:更|最)?擅长(?:做)?什么|你有(?:什么|哪些)(?:功能|能力|本事)|(?:请)?介绍(?:一下)?你?自己|自我介绍(?:一下)?)"
    r"(?:呢|吗|呀|啊|吧|哈)?[\s,，.。!！?？~～、]*)+$",
    re.IGNORECASE,
)

_NATIVE_WEB_SEARCH_RETRY_PATTERNS = (
    "responses api",
    "/responses",
    "responses_api_error",
    "web_search",
    "web search",
    "browser_search",
    "google search",
    "googlesearch",
    "tools[",
    "tool type",
    "tool_choice",
    "unsupported",
    "not support",
    "unknown parameter",
    "invalid value",
    "schema",
)

_NATIVE_FILE_INPUT_RETRY_PATTERNS = (
    "native file inputs request failed",
    "native file inputs",
    "input_file",
    "file_id",
    "files api",
    "responses api",
    "/responses",
    "invalid file",
    "unsupported file",
    "unsupported document",
    "file upload",
    "purpose",
    "user_data",
)
_NATIVE_FILE_INPUT_STALE_FILE_ID_PATTERNS = (
    "file not found",
    "file_not_found",
    "invalid file_id",
    "invalid_file_id",
    "invalid file id",
    "invalid_file",
    "no such file",
    "could not find file",
    "file id does not exist",
    "file_id does not exist",
    "unknown file",
)

_ANTHROPIC_NATIVE_DOCUMENT_MIME_TYPES = {
    "application/pdf",
    "text/plain",
}
_ANTHROPIC_NATIVE_IMAGE_MIME_TYPES = {
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/webp",
}


def _get_builtin_web_tools_to_suppress(effective_mode: Any) -> set[str]:
    mode = _normalize_web_search_mode(effective_mode, WEB_SEARCH_MODE_OFF)

    if mode == WEB_SEARCH_MODE_HALO:
        return {"search_web"}

    if mode == WEB_SEARCH_MODE_NATIVE:
        return {"search_web", "fetch_url", "fetch_url_rendered"}

    return set()


def _parse_generation_response_payload(response: Any) -> Optional[dict]:
    if isinstance(response, dict):
        return response

    if isinstance(response, Response):
        body = getattr(response, "body", None)
        if body is None:
            return None

        if isinstance(body, memoryview):
            body = body.tobytes()

        if isinstance(body, bytes):
            raw = body.decode("utf-8", errors="replace")
        else:
            raw = str(body)

        if not raw:
            return None

        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else None
        except Exception:
            return {"detail": raw}

    return None


def _get_generation_response_error(payload: Optional[dict]) -> Optional[str]:
    if not isinstance(payload, dict):
        return None

    detail = payload.get("detail")
    if isinstance(detail, str) and detail.strip():
        return detail.strip()

    error = payload.get("error")
    if isinstance(error, dict):
        message = error.get("message") or error.get("detail")
        if isinstance(message, str) and message.strip():
            return message.strip()

    return None


def _get_generation_response_content(response: Any) -> Optional[str]:
    payload = _parse_generation_response_payload(response)
    if not isinstance(payload, dict):
        return None

    choices = payload.get("choices")
    if (
        isinstance(choices, list)
        and choices
        and isinstance(choices[0], dict)
        and isinstance(choices[0].get("message"), dict)
    ):
        content = choices[0]["message"].get("content")
        return content if isinstance(content, str) else None

    error_detail = _get_generation_response_error(payload)
    if error_detail:
        raise ValueError(error_detail)

    return None


def _stringify_message_content_for_auto_web_search(content: Any) -> str:
    if isinstance(content, str):
        return strip_reasoning_details(content)

    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
                continue
            if not isinstance(item, dict):
                continue
            if isinstance(item.get("text"), str):
                parts.append(item["text"])
            elif isinstance(item.get("content"), str):
                parts.append(item["content"])
        return strip_reasoning_details("\n".join(parts))

    return ""


def _build_auto_web_search_chat_history(messages: list[dict]) -> str:
    lines = []
    for message in messages[-6:]:
        if not isinstance(message, dict):
            continue
        role = str(message.get("role") or "unknown").upper()
        content = _stringify_message_content_for_auto_web_search(
            message.get("content")
        ).strip()
        if not content:
            continue
        lines.append(f'{role}: """{content[:2000]}"""')
    return "\n".join(lines).strip()


def _extract_json_object_from_text(text: str) -> dict:
    if not isinstance(text, str) or not text.strip():
        return {}

    start = text.find("{")
    end = text.rfind("}") + 1
    if start < 0 or end <= start:
        return {}

    try:
        parsed = json.loads(text[start:end])
    except Exception:
        return {}

    return parsed if isinstance(parsed, dict) else {}


def _normalize_auto_web_search_queries(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []

    queries = []
    seen = set()
    for item in value:
        query = str(item or "").strip()
        if not query:
            continue
        key = query.lower()
        if key in seen:
            continue
        seen.add(key)
        queries.append(query[:300])
        if len(queries) >= 3:
            break
    return queries


def _quick_auto_web_search_decision(messages: list[dict]) -> Optional[dict]:
    user_message = get_last_user_message(messages)
    if not isinstance(user_message, str) or not user_message.strip():
        return {
            "should_search": False,
            "queries": [],
            "reason": "empty_user_message",
            "source": "heuristic",
        }

    text = user_message.strip()
    if _AUTO_WEB_SEARCH_NEGATIVE_RE.search(text):
        return {
            "should_search": False,
            "queries": [],
            "reason": "user_disabled_web_search",
            "source": "heuristic",
        }

    if _AUTO_WEB_SEARCH_EXPLICIT_RE.search(text):
        return {
            "should_search": True,
            "queries": [],  # the task model writes the keywords
            "reason": "user_requested_current_or_external_info",
            "source": "heuristic",
        }

    if len(text) <= 40 and _AUTO_WEB_SEARCH_SMALL_TALK_RE.match(text):
        return {
            "should_search": False,
            "queries": [],
            "reason": "small_talk",
            "source": "heuristic",
        }

    return None


def _describe_auto_web_search_skip(reason: Any) -> str:
    """智能联网判断「无需联网」时给用户的可读提示。

    让用户清楚看到：这次确实没有联网，以及大致原因，避免「以为联网了其实没联网」。
    """
    suffix_map = {
        "user_disabled_web_search": "（你在消息中要求不要联网）",
        "search_query_generation_disabled": "（搜索词生成功能已关闭）",
        "decision_failed": "（联网判断出错，已保守跳过）",
        "empty_user_message": "",
        "small_talk": "（寒暄或问我能做什么，不用查）",
    }
    suffix = suffix_map.get(str(reason or ""), "")
    return f"智能联网：本次判断无需联网，已直接用模型已有知识回答。{suffix}".strip()


def _native_web_search_provider_label(provider: Any) -> str:
    normalized = str(provider or "").strip().lower()
    if normalized == "openai":
        return "OpenAI"
    if normalized in {"gemini", "google"}:
        return "Gemini"
    if normalized == "anthropic":
        return "Claude"
    if normalized:
        return str(provider)
    return "模型"


def _normalize_web_search_mode(value: Any, fallback: str = WEB_SEARCH_MODE_OFF) -> str:
    if value is True or value == "always":
        return WEB_SEARCH_MODE_HALO

    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {
            WEB_SEARCH_MODE_OFF,
            WEB_SEARCH_MODE_HALO,
            WEB_SEARCH_MODE_NATIVE,
            WEB_SEARCH_MODE_AUTO,
        }:
            return normalized

    return fallback


def should_retry_native_web_search_with_halo(metadata: dict, error: Any) -> bool:
    if not isinstance(metadata, dict):
        return False
    if not metadata.get("allow_native_web_search_halo_fallback"):
        return False

    text = str(error or "").strip().lower()
    if not text:
        return False

    return any(pattern in text for pattern in _NATIVE_WEB_SEARCH_RETRY_PATTERNS)


def should_retry_native_file_inputs_with_rag(metadata: dict, error: Any) -> bool:
    if not isinstance(metadata, dict):
        return False
    if metadata.get("disable_native_file_inputs"):
        return False
    if not metadata.get("native_file_input_file_ids"):
        return False

    text = str(error or "").strip().lower()
    if not text:
        return False

    return any(pattern in text for pattern in _NATIVE_FILE_INPUT_RETRY_PATTERNS)


def should_retry_native_file_inputs_after_cache_clear(
    metadata: dict, error: Any
) -> bool:
    if not isinstance(metadata, dict):
        return False
    if metadata.get("disable_native_file_inputs"):
        return False
    if metadata.get("native_file_input_cache_retried"):
        return False
    if not metadata.get("native_file_input_file_ids"):
        return False
    if not metadata.get("native_file_input_connection_cache_key"):
        return False

    text = str(error or "").strip().lower()
    if not text:
        return False

    if "input_file" not in text and "file_id" not in text and "file id" not in text:
        return False

    return any(pattern in text for pattern in _NATIVE_FILE_INPUT_STALE_FILE_ID_PATTERNS)
