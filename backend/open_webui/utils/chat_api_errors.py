"""Turning a provider's error into the card a chat shows (moved out of utils/middleware.py).

``_build_api_error_payload`` reads an upstream error (an SSE error event, an exception text,
a JSON body) and returns the structured payload the chat renders: a family
(request_incompatible, auth_error, rate_limited, timeout, upstream_response_lost, ...), the
HTTP status, a title and body, reasons, a suggestion and the evidence it found (interface,
host, parameter, code). Everything here is pure: no I/O, no app state.

``_truncate_text`` and ``_safe_json_loads`` are small helpers the rest of the chat pipeline
uses too; utils/middleware.py imports every name defined here, so existing imports from
there keep working.
"""

import json
import re
from typing import Any


def _truncate_text(value: Any, max_chars: int) -> str:
    try:
        text = (
            value if isinstance(value, str) else ("" if value is None else str(value))
        )
    except Exception:
        text = ""
    if max_chars > 0 and len(text) > max_chars:
        return text[:max_chars]
    return text


def _safe_json_loads(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except Exception:
        return value


# ── API error payload builder ────────────────────────────────────────
_REQUEST_INCOMPATIBLE_PATTERNS = (
    "unknown parameter",
    "unsupported parameter",
    "unsupported value",
    "unsupported type",
    "invalid value",
    "invalid_request_error",
    "schema",
    "not supported",
    "not support",
    "unexpected field",
    "extra fields",
    "tool_choice",
    "stream_options",
    "response_format",
    "input_image",
    "input_file",
    "messages[",
    "tools[",
)

_API_ERROR_FAMILY_CONFIG: dict[str, dict[str, Any]] = {
    "request_incompatible": {
        "reasons": [
            "api_request_interface_mismatch",
            "api_request_model_mismatch",
            "api_request_feature_not_supported",
            "api_proxy_schema_mismatch",
        ],
        "suggestion": "check_request_compatibility",
    },
    "auth_error": {
        "reasons": ["api_auth_error"],
        "suggestion": "check_api_key",
    },
    "model_not_found": {
        "reasons": ["api_model_not_found"],
        "suggestion": "retry_or_switch",
    },
    "rate_limited": {
        "reasons": ["api_rate_limit", "api_quota_exceeded"],
        "suggestion": "wait_retry",
    },
    "timeout": {
        "reasons": ["api_request_timeout"],
        "suggestion": "wait_retry",
    },
    "upstream_response_lost": {
        "reasons": [
            "api_response_disconnected",
            "proxy_error",
            "possible_upstream_billed",
        ],
        "suggestion": "check_upstream_before_retry",
    },
    "upstream_service_error": {
        "reasons": ["api_upstream_error", "proxy_error"],
        "suggestion": "wait_retry",
    },
}

_API_ERROR_STATUS_RE = (
    re.compile(r"Responses API upstream error \((\d{3})\)", re.IGNORECASE),
    re.compile(r"\bHTTP\s*(\d{3})\b", re.IGNORECASE),
    re.compile(r"\bstatus\s*[:=]\s*(\d{3})\b", re.IGNORECASE),
)

_API_ERROR_HOST_RE = re.compile(
    r"\bfrom\s+([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?\b", re.IGNORECASE
)

_API_ERROR_PARAM_RES = (
    re.compile(r"Unknown parameter:\s*['\"]([^'\"]+)['\"]", re.IGNORECASE),
    re.compile(r"['\"]param['\"]\s*:\s*['\"]([^'\"]+)['\"]", re.IGNORECASE),
    re.compile(r"\bparameter\s*[:=]?\s*['\"]([^'\"]+)['\"]", re.IGNORECASE),
)

_API_ERROR_CODE_RES = (
    re.compile(r"['\"]code['\"]\s*:\s*['\"]([^'\"]+)['\"]", re.IGNORECASE),
    re.compile(r"\berror code\s*[:=]?\s*([a-z0-9_.-]+)\b", re.IGNORECASE),
)


def _parse_error_message(raw: str) -> str:
    """Extract a human-readable message from a raw error string.

    Upstream errors are often JSON like:
      '{"error":{"type":"...","message":"the real message"},"type":"error"}'
    This helper extracts the inner message field when possible.
    """
    if not raw:
        return ""
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            err = parsed.get("error")
            if isinstance(err, dict):
                return err.get("message") or err.get("msg") or raw
            return parsed.get("message") or parsed.get("msg") or raw
    except (json.JSONDecodeError, TypeError):
        pass
    return raw


def _extract_api_error_status_from_code(code: Any) -> int | None:
    if not isinstance(code, str):
        return None
    if not code.startswith("http_"):
        return None
    try:
        status = int(code[5:])
    except ValueError:
        return None
    return status if status >= 400 else None


def _extract_api_error_status_from_text(raw: str) -> int | None:
    if not raw:
        return None

    for pattern in _API_ERROR_STATUS_RE:
        match = pattern.search(raw)
        if not match:
            continue
        try:
            status = int(match.group(1))
        except (TypeError, ValueError):
            continue
        if status >= 400:
            return status
    return None


def _resolve_api_error_status(
    error_payload: dict,
    *,
    raw_message: str,
    status_override: int | None = None,
) -> int | None:
    raw_status = error_payload.get("status")
    if isinstance(raw_status, int) and raw_status >= 400:
        return raw_status

    code_status = _extract_api_error_status_from_code(error_payload.get("code"))
    if code_status is not None:
        return code_status

    text_status = _extract_api_error_status_from_text(raw_message)
    if text_status is not None:
        return text_status

    if isinstance(status_override, int) and status_override >= 400:
        return status_override

    return None


def _is_api_response_disconnected_error(raw_message: str) -> bool:
    text = (raw_message or "").lower()
    return any(
        marker in text
        for marker in (
            "server disconnected without sending a response",
            "remote protocol error",
            "connection closed before receiving response",
            "peer closed connection without sending complete message body",
        )
    )


def _classify_api_error_family(*, status: int | None, raw_message: str) -> str:
    text = (raw_message or "").lower()

    if _is_api_response_disconnected_error(raw_message):
        return "upstream_response_lost"
    if status in {401, 403}:
        return "auth_error"
    if status == 404:
        return "model_not_found"
    if status == 429:
        return "rate_limited"
    if status in {408, 504}:
        return "timeout"
    if status == 400:
        return "request_incompatible"
    if status is not None and 500 <= status <= 599:
        return "upstream_service_error"
    if any(pattern in text for pattern in _REQUEST_INCOMPATIBLE_PATTERNS):
        return "request_incompatible"
    return "upstream_service_error"


def _extract_api_error_interface_hint(raw_message: str) -> str | None:
    text = (raw_message or "").lower()
    if "responses api" in text or "/responses" in text:
        return "Responses API"
    if "chat completions" in text or "/chat/completions" in text:
        return "Chat Completions API"
    if "embeddings" in text or "/embeddings" in text:
        return "Embeddings API"
    return None


def _extract_api_error_host_hint(raw_message: str) -> str | None:
    if not raw_message:
        return None
    match = _API_ERROR_HOST_RE.search(raw_message)
    return match.group(1) if match else None


def _extract_api_error_param_hint(raw_message: str) -> str | None:
    if not raw_message:
        return None
    for pattern in _API_ERROR_PARAM_RES:
        match = pattern.search(raw_message)
        if match:
            return match.group(1)
    return None


def _extract_api_error_code_hint(raw_message: str) -> str | None:
    if not raw_message:
        return None
    for pattern in _API_ERROR_CODE_RES:
        match = pattern.search(raw_message)
        if match:
            return match.group(1)
    return None


def _build_api_error_title(*, family: str, status: int | None) -> str:
    if family == "request_incompatible":
        return (
            f"携带参数与当前接口不兼容，请求被拒绝（HTTP {status}）"
            if status
            else "携带参数与当前接口不兼容，请求被拒绝"
        )
    if family == "auth_error":
        return (
            f"上游服务鉴权失败，请求被拒绝（HTTP {status}）"
            if status
            else "上游服务鉴权失败，请求被拒绝"
        )
    if family == "model_not_found":
        return (
            f"上游模型或接口不存在，请求失败（HTTP {status}）"
            if status
            else "上游模型或接口不存在，请求失败"
        )
    if family == "rate_limited":
        return (
            f"请求过于频繁，已被上游限流（HTTP {status}）"
            if status
            else "请求过于频繁，已被上游限流"
        )
    if family == "timeout":
        return (
            f"上游服务响应超时，请求失败（HTTP {status}）"
            if status
            else "上游服务响应超时，请求失败"
        )
    if family == "upstream_response_lost":
        return (
            f"上游结果没有完整返回，请求失败（HTTP {status}）"
            if status
            else "上游结果没有完整返回，请求失败"
        )
    return (
        f"上游服务返回错误，请求失败（HTTP {status}）"
        if status
        else "上游服务返回错误，请求失败"
    )


def _build_api_error_body(*, family: str, evidence: dict[str, str]) -> str:
    summaries = {
        "request_incompatible": "上游接口已拒绝这次请求。检测到这更像是请求字段、参数或调用方式与当前接口不兼容。",
        "auth_error": "请求已发送到上游，但鉴权未通过。请检查 API Key、权限或连接配置。",
        "model_not_found": "上游没有找到当前模型或目标接口。请检查模型名、连接配置，或确认该模型在上游可用。",
        "rate_limited": "上游在短时间内拒绝了更多请求。通常与速率限制、额度或并发控制有关。",
        "timeout": "请求已发出，但上游在限定时间内没有完成响应。",
        "upstream_response_lost": "请求已经发到模型服务，可能已经在上游完成或产生计费，但中转站/反代在把结果返回 HaloWebUI 前断开了。先查上游日志或计费记录，再决定是否重试，避免重复扣费。",
        "upstream_service_error": "上游服务返回了异常响应。问题可能来自上游服务本身、代理转发，或当前请求与上游能力不完全匹配。",
    }

    detail_lines: list[str] = []
    interface_hint = evidence.get("interface")
    parameter_hint = evidence.get("parameter")
    host_hint = evidence.get("host")
    code_hint = evidence.get("code")

    if interface_hint:
        detail_lines.append(f"接口线索：{interface_hint}")
    if parameter_hint:
        detail_lines.append(f"参数线索：{parameter_hint}")
    elif code_hint:
        detail_lines.append(f"错误代码：{code_hint}")
    if host_hint and len(detail_lines) < 2:
        detail_lines.append(f"上游服务：{host_hint}")

    summary = summaries.get(family, summaries["upstream_service_error"])
    return "\n".join([summary, *detail_lines]) if detail_lines else summary


def _build_api_error_reasons_and_suggestion(
    *, family: str, status: int | None
) -> tuple[list[str], str]:
    config = _API_ERROR_FAMILY_CONFIG.get(
        family, _API_ERROR_FAMILY_CONFIG["upstream_service_error"]
    )
    reasons = list(config.get("reasons", []))
    suggestion = str(config.get("suggestion", "retry_or_switch"))

    if family == "upstream_service_error":
        if status == 500:
            reasons = ["api_server_error", "proxy_error"]
            suggestion = "retry_or_switch"
        elif status in {502, 503, 504}:
            reasons = ["api_upstream_error", "proxy_error"]
            suggestion = "wait_retry"

    return reasons, suggestion


def _normalize_api_error(error: Any, status_override: int | None = None) -> dict:
    candidate = error
    if isinstance(candidate, str):
        candidate = _safe_json_loads(candidate)

    if isinstance(candidate, dict):
        nested = candidate.get("error")
        normalized = dict(nested) if isinstance(nested, dict) else dict(candidate)
    else:
        normalized = {}

    if not normalized:
        message = _truncate_text(error, 4000).strip()
        normalized = {"message": message} if message else {}

    if not normalized.get("message"):
        for key in ("detail", "msg", "error_description"):
            value = normalized.get(key)
            if isinstance(value, str) and value.strip():
                normalized["message"] = value.strip()
                break

    if status_override is not None:
        if status_override >= 400:
            normalized.setdefault("status", status_override)
            code_str = str(normalized.get("code", "") or "")
            if not code_str.startswith("http_"):
                if code_str:
                    normalized.setdefault("upstream_code", code_str)
                normalized["code"] = f"http_{status_override}"
        else:
            normalized.setdefault("transport_status", status_override)

    return normalized


def _build_api_error_payload(
    error: dict | str,
    model_id: str,
    *,
    status_override: int | None = None,
) -> dict:
    """Build a structured error payload from a stream API error chunk.

    *error* is the dict captured from the SSE error event, e.g.:
      {"message": "...", "type": "api_error", "code": "http_500"}
    """
    error_payload = _normalize_api_error(error, status_override=status_override)

    raw_message = str(error_payload.get("message", ""))
    raw_message = _truncate_text(raw_message, 4000).strip()
    parsed_message = _parse_error_message(raw_message)
    status = _resolve_api_error_status(
        error_payload, raw_message=raw_message, status_override=status_override
    )
    family = _classify_api_error_family(status=status, raw_message=raw_message)
    evidence = {
        key: value
        for key, value in {
            "interface": _extract_api_error_interface_hint(raw_message),
            "host": _extract_api_error_host_hint(raw_message),
            "parameter": _extract_api_error_param_hint(raw_message),
            "code": _extract_api_error_code_hint(raw_message),
        }.items()
        if value
    }
    title = _build_api_error_title(family=family, status=status)
    body = _build_api_error_body(family=family, evidence=evidence)
    reasons, suggestion = _build_api_error_reasons_and_suggestion(
        family=family, status=status
    )

    return {
        "type": "api_error",
        "model_id": model_id,
        "family": family,
        "status": status,
        "title": title,
        "body": body,
        "content": title,
        "reasons": list(reasons),
        "suggestion": suggestion,
        "raw_message": raw_message or parsed_message,
        "evidence": evidence,
    }
