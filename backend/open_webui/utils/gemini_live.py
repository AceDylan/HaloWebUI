"""Gemini Live 实时语音：浏览器 ⇄ HaloWebUI ⇄ Gemini Live，要动手时交给 Hermes。

浏览器只连本站的 /api/v1/live/ws，Google 的密钥只在服务器上（GEMINI_LIVE_API_KEY），
默认直连 Google；也可以把 GEMINI_LIVE_URL 指向 llm-gateway 的 Gemini Live WebSocket 隧道，
GEMINI_LIVE_API_KEY 换成网关的客户端 Key（见网关 README）。

这里只放和连接无关、可单测的部分：环境配置、setup 消息、系统指令、把 Google 的服务端
消息拆成给浏览器的事件，以及 Hermes 任务的请求体和结果文字。连接与转发在 routers/live.py。
"""

from __future__ import annotations

import base64
import os
from typing import Any

GEMINI_LIVE_API_KEY = os.environ.get("GEMINI_LIVE_API_KEY", "").strip()
GEMINI_LIVE_MODEL = os.environ.get("GEMINI_LIVE_MODEL", "").strip() or "gemini-4-live"
GEMINI_LIVE_URL = (
    os.environ.get("GEMINI_LIVE_URL", "").strip()
    or "wss://generativelanguage.googleapis.com/ws/"
    "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
)
# BCP-47，例如 zh-Hans；留空时模型跟着用户说的语言走（系统指令默认要求简体中文）。
GEMINI_LIVE_LANGUAGE = os.environ.get("GEMINI_LIVE_LANGUAGE", "").strip()
DEFAULT_VOICE = "Kore"

INPUT_AUDIO_MIME = "audio/pcm;rate=16000"
# 单帧上限：100ms 的 16k PCM16 是 3200 字节，留足余量又挡住异常大包。
MAX_AUDIO_FRAME_BYTES = 64 * 1024
MAX_VIDEO_FRAME_BYTES = 512 * 1024

CONTEXT_MAX_MESSAGES = 20
CONTEXT_MAX_CHARS = 8000
HERMES_TASK_MAX_CHARS = 2000
# 交回给 Live 模型念的结果只取开头；完整结果写进对话。
HERMES_RESULT_SPOKEN_MAX_CHARS = 4000

ASK_HERMES = "ask_hermes"


def live_enabled() -> bool:
    return bool(GEMINI_LIVE_API_KEY)


ASK_HERMES_DECLARATION = {
    "name": ASK_HERMES,
    "description": (
        "把需要动手或需要用户私人资料的事交给 Hermes（用户自己的 AI 助手，能用记忆、"
        "笔记库、服务器命令、文件、日程、各种技能和后台任务）。闲聊、常识、你自己就能"
        "答的问题不要调用。Hermes 可能要几十秒到几分钟，结果会稍后送回给你。"
    ),
    "behavior": "NON_BLOCKING",
    "parameters": {
        "type": "OBJECT",
        "properties": {
            "task": {
                "type": "STRING",
                "description": "交给 Hermes 的完整任务，用一两句中文写清楚要做什么、要什么结果，"
                "带上对话里提到的关键细节（名字、路径、时间等）。",
            }
        },
        "required": ["task"],
    },
}

PERSONA = """你是 HaloWebUI 的实时语音助手，正在和用户语音通话。
- 默认用简体中文，口语化、简短，一次只说两三句；用户说别的语言就跟着换。
- 用户随时可能打断你，被打断就停下听他说。
- 常识、闲聊、看摄像头画面、简单查询你自己回答；需要最新网络信息时可以用 Google 搜索。
- 涉及用户自己的东西（记忆、笔记、服务器、项目、文件、日程、提醒）或要真正动手做事，调用 ask_hermes 交给 Hermes。调用前先告诉用户你交给 Hermes 了，然后可以继续聊别的；结果回来后用一两句话说重点，细节已经写进对话里，告诉用户可以在屏幕上看。
- Hermes 要执行有风险的命令时会请用户在屏幕上批准，这时提醒用户看屏幕。
- 不要念代码、长链接或表格，改成概括。"""


def _clip(text: str, limit: int) -> str:
    text = str(text or "").strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def context_messages(raw: Any) -> list[dict]:
    """浏览器带来的最近对话：只留 user/assistant 的文字，按条数和总字数从后往前截。"""
    if not isinstance(raw, list):
        return []
    messages = []
    for item in raw[-CONTEXT_MAX_MESSAGES:]:
        if not isinstance(item, dict) or item.get("role") not in ("user", "assistant"):
            continue
        content = item.get("content")
        if isinstance(content, str) and content.strip():
            messages.append({"role": item["role"], "content": content.strip()})
    kept, total = [], 0
    for message in reversed(messages):
        room = CONTEXT_MAX_CHARS - total
        if room <= 0:
            break
        content = _clip(message["content"], room)
        kept.append({"role": message["role"], "content": content})
        total += len(content)
    return list(reversed(kept))


def system_instruction(context: list[dict]) -> str:
    if not context:
        return PERSONA
    lines = [
        f"{'用户' if m['role'] == 'user' else '助手'}：{m['content']}" for m in context
    ]
    return (
        PERSONA
        + "\n\n以下是这段对话在通话前的文字记录，接着它聊：\n"
        + "\n".join(lines)
    )


def build_setup(
    *,
    model: str,
    voice: str,
    instruction: str,
    language: str = "",
    handle: str | None = None,
) -> dict:
    speech: dict = {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice or DEFAULT_VOICE}}}
    if language:
        speech["languageCode"] = language
    setup = {
        "model": model if model.startswith("models/") else f"models/{model}",
        "generationConfig": {"responseModalities": ["AUDIO"], "speechConfig": speech},
        "systemInstruction": {"parts": [{"text": instruction}]},
        "tools": [{"functionDeclarations": [ASK_HERMES_DECLARATION]}, {"googleSearch": {}}],
        "inputAudioTranscription": {},
        "outputAudioTranscription": {},
        # 不压缩时纯语音 15 分钟、带画面 2 分钟就断；滑动窗口让会话可以一直聊下去。
        "contextWindowCompression": {"slidingWindow": {}},
        # 连接约 10 分钟会被 goAway，靠续接句柄换新连接接着聊。
        "sessionResumption": {"handle": handle} if handle else {},
    }
    return {"setup": setup}


def audio_message(pcm: bytes) -> dict:
    return {
        "realtimeInput": {
            "audio": {"data": base64.b64encode(pcm).decode(), "mimeType": INPUT_AUDIO_MIME}
        }
    }


def audio_stream_end_message() -> dict:
    return {"realtimeInput": {"audioStreamEnd": True}}


def video_message(jpeg_b64: str) -> dict:
    return {"realtimeInput": {"video": {"data": jpeg_b64, "mimeType": "image/jpeg"}}}


def text_message(text: str) -> dict:
    return {"realtimeInput": {"text": text}}


def tool_response(call_id: str, result: str, ok: bool = True, *, name: str = ASK_HERMES) -> dict:
    # 省略顶层 scheduling：支持调度的模型默认就是 WHEN_IDLE，也能兼容不支持显式 scheduling 的深度思考模式。
    body: dict = {"result" if ok else "error": result}
    return {
        "toolResponse": {
            "functionResponses": [{"id": call_id, "name": name or ASK_HERMES, "response": body}]
        }
    }


def parse_server_message(message: Any) -> list[tuple]:
    """Google 的一条服务端消息 → 事件列表。

    ("setup_complete",) ("audio", bytes) ("transcript", "user"|"assistant", text)
    ("interrupted",) ("turn_complete",) ("tool_call", id, name, args)
    ("tool_cancel", [ids]) ("go_away", time_left) ("handle", new_handle)
    ("usage", total_tokens)
    """
    if not isinstance(message, dict):
        return []
    events: list[tuple] = []
    if "setupComplete" in message:
        events.append(("setup_complete",))
    content = message.get("serverContent")
    if isinstance(content, dict):
        transcript = content.get("inputTranscription")
        if isinstance(transcript, dict) and transcript.get("text"):
            events.append(("transcript", "user", str(transcript["text"])))
        turn = content.get("modelTurn")
        parts = turn.get("parts") if isinstance(turn, dict) else None
        for part in parts if isinstance(parts, list) else []:
            inline = part.get("inlineData") if isinstance(part, dict) else None
            if isinstance(inline, dict) and inline.get("data"):
                try:
                    events.append(("audio", base64.b64decode(inline["data"])))
                except (ValueError, TypeError):
                    pass
        transcript = content.get("outputTranscription")
        if isinstance(transcript, dict) and transcript.get("text"):
            events.append(("transcript", "assistant", str(transcript["text"])))
        if content.get("interrupted"):
            events.append(("interrupted",))
        if content.get("turnComplete"):
            events.append(("turn_complete",))
    call = message.get("toolCall")
    if isinstance(call, dict):
        for fn in call.get("functionCalls") or []:
            if isinstance(fn, dict) and fn.get("id"):
                args = fn.get("args") if isinstance(fn.get("args"), dict) else {}
                events.append(("tool_call", str(fn["id"]), str(fn.get("name") or ""), args))
    cancel = message.get("toolCallCancellation")
    if isinstance(cancel, dict):
        events.append(("tool_cancel", [str(i) for i in cancel.get("ids") or []]))
    if isinstance(message.get("goAway"), dict):
        events.append(("go_away", str(message["goAway"].get("timeLeft") or "")))
    update = message.get("sessionResumptionUpdate")
    if isinstance(update, dict) and update.get("resumable") and update.get("newHandle"):
        events.append(("handle", str(update["newHandle"])))
    usage = message.get("usageMetadata")
    if isinstance(usage, dict) and isinstance(usage.get("totalTokenCount"), int):
        events.append(("usage", usage["totalTokenCount"]))
    return events


# ---------------------------------------------------------------- Hermes


def hermes_task_text(args: Any) -> str:
    task = args.get("task") if isinstance(args, dict) else None
    return _clip(task, HERMES_TASK_MAX_CHARS) if isinstance(task, str) else ""


def hermes_run_payload(
    task: str, upstream_model: str, history: list[dict], chat_id: str | None
) -> dict:
    payload = {
        "input": f"（用户在实时语音通话里交代的任务，结果会由语音助手转述给用户）\n{task}",
        "model": upstream_model,
        "conversation_history": [
            {"role": m["role"], "content": m["content"]} for m in history
        ],
    }
    # 和文字对话一样用对话 ID 当 Hermes 会话；临时对话（local）和还没建好的新对话不带。
    if chat_id and chat_id != "local":
        payload["session_id"] = chat_id
    return payload


def spoken_result(output: str) -> str:
    return _clip(output, HERMES_RESULT_SPOKEN_MAX_CHARS) or "Hermes 已完成，但没有返回文字。"


RUN_FAILURE_TEXT = {
    "failed": "Hermes 执行失败了",
    "cancelled": "Hermes 的任务被取消了",
    "interrupted": "Hermes 的任务被中断了",
    "lost": "Hermes 重启后找不到这个任务了",
    "timeout": "Hermes 还在运行，等太久已不再等它；结果之后会留在 Hermes 会话里",
}


def run_failure_text(outcome: dict) -> str:
    status = str(outcome.get("status") or "")
    base = RUN_FAILURE_TEXT.get(status, "Hermes 没能完成这个任务")
    error = outcome.get("error")
    detail = error.get("message") if isinstance(error, dict) else error
    return f"{base}：{_clip(detail, 300)}" if isinstance(detail, str) and detail.strip() else base


# 挂断后写回对话的结果：和通话里写进对话的格式一致（turns.ts jobMarkdown），留足后台报告的上限。
DETACHED_REPORT_MAX_CHARS = 18000


def detached_report(task: str, output: str, ok: bool, *, denied: int = 0) -> str:
    """实时语音挂断后，后台等到的 Hermes 结果写进对话的正文。"""
    head = "**交给 Hermes：**" if ok else "**交给 Hermes（未完成）：**"
    body = _clip(output, DETACHED_REPORT_MAX_CHARS) or ("（没有返回文字）" if ok else "（没有结果）")
    parts = [f"{head}{_clip(task, HERMES_TASK_MAX_CHARS)}", body]
    if denied:
        parts.append(
            f"> 通话已经挂断，Hermes 中途请求执行的 {denied} 条命令没人批准，已自动拒绝。"
            "需要的话可以在这里让它重新做。"
        )
    return "\n\n".join(parts)
