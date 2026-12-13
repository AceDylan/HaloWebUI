"""实时语音（Gemini Live）WebSocket 中转。

浏览器 ⇄ /api/v1/live/ws ⇄ Gemini Live。浏览器发 16k PCM16 二进制帧和 JSON 控制消息，
收 24k PCM16 二进制帧和 JSON 事件。Live 模型调用 ask_hermes 时由这里起 Hermes 任务
（/v1/runs，对话 ID 当会话），结果交回模型转述，同时推给浏览器写进对话。

协议（浏览器 → 服务器，JSON）：
  {"type":"start","token","chat_id","context":[{role,content}]}   第一条，必须
  {"type":"video","data":<jpeg base64>}   摄像头画面，最多 1 帧/秒
  {"type":"chat","chat_id"}               新对话建好后补上对话 ID
  {"type":"approval","ref","choice"}      回答 Hermes 的命令审批
  {"type":"stop"}
服务器 → 浏览器（JSON）：ready / resumed / reconnecting / transcript / interrupted /
  turn_complete / hermes / approval / approval_done / end / error
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from types import SimpleNamespace

import aiohttp
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from open_webui.env import AIOHTTP_CLIENT_SESSION_SSL, SRC_LOG_LEVELS
from open_webui.models.users import Users
from open_webui.utils import gemini_live as gl
from open_webui.utils import hermes_voice
from open_webui.utils.auth import decode_token

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("MAIN", logging.INFO))

router = APIRouter()

START_TIMEOUT_SECONDS = 10
IDLE_HANGUP_SECONDS = 600
MAX_SESSION_SECONDS = 3600
HERMES_MAX_SECONDS = 900
APPROVAL_WAIT_SECONDS = 300
RECONNECT_ATTEMPTS = 3
RECONNECT_DELAY_SECONDS = 1.0
CLIENT_OUTPUT_MAX_CHARS = 20000

_ACTIVE: dict[str, "LiveSession"] = {}


class LiveError(Exception):
    pass


def _user_from_token(token: str):
    if not token or token.startswith("sk-"):
        return None
    data = decode_token(token)
    if not data or "id" not in data:
        return None
    return Users.get_user_by_id(data["id"])


async def _close(websocket: WebSocket, code: int, message: str) -> None:
    try:
        await websocket.send_json({"type": "error", "message": message})
        await websocket.close(code=code)
    except Exception:
        pass


@router.websocket("/ws")
async def live_ws(websocket: WebSocket):
    await websocket.accept()
    try:
        start = await asyncio.wait_for(websocket.receive_json(), START_TIMEOUT_SECONDS)
    except Exception:
        return await _close(websocket, 4000, "连接没有正确开始，请重试")
    if not isinstance(start, dict) or start.get("type") != "start":
        return await _close(websocket, 4000, "连接没有正确开始，请重试")
    token = str(start.get("token") or "") or websocket.cookies.get("token", "")
    user = await asyncio.to_thread(_user_from_token, token)
    if user is None:
        return await _close(websocket, 4001, "登录已失效，请刷新页面后重试")
    if user.role != "admin":
        return await _close(websocket, 4003, "实时语音只对管理员开放")
    if not gl.live_enabled():
        return await _close(websocket, 4004, "服务器还没有配置 Gemini Live 密钥")

    previous = _ACTIVE.get(user.id)
    if previous is not None:
        await previous.end("你在另一个页面开始了新的实时语音，这里已挂断")
    session = LiveSession(websocket, user, start)
    _ACTIVE[user.id] = session
    try:
        await session.run()
    finally:
        if _ACTIVE.get(user.id) is session:
            _ACTIVE.pop(user.id, None)


class LiveSession:
    def __init__(self, websocket: WebSocket, user, start: dict):
        self.ws = websocket
        self.user = user
        self.chat_id = str(start.get("chat_id") or "") or None
        # 通话前的文字 + 通话里每一轮的转写和 Hermes 结果：给 Live 的系统指令和 Hermes 的上下文。
        self.history: list[dict] = gl.context_messages(start.get("context"))
        self.turn = {"user": "", "assistant": ""}
        self.request = SimpleNamespace(app=websocket.app, state=SimpleNamespace())
        self.http: aiohttp.ClientSession | None = None
        self.upstream: aiohttp.ClientWebSocketResponse | None = None
        self.ready = False
        self.resumed_once = False
        self.handle: str | None = None
        self.voice = gl.DEFAULT_VOICE
        self.started = time.monotonic()
        self.last_activity = self.started
        self.hermes_tasks: dict[str, asyncio.Task] = {}
        self.cancelled_calls: set[str] = set()
        self.approvals: dict[str, asyncio.Future] = {}
        self.client_lock = asyncio.Lock()
        self.upstream_lock = asyncio.Lock()
        self.closing = False
        self.reconnects = 0
        # 每换一次上游连接加一；旧连接上的工具调用 ID 不再可靠，结果改用文字告诉模型。
        self.epoch = 0
        # 重连期间要发给模型的文字/工具结果，连上后补发（音频不排队，过时了没意义）。
        self.backlog: list[dict] = []

    # ------------------------------------------------------------ plumbing

    async def to_client(self, payload) -> None:
        if self.closing and not (isinstance(payload, dict) and payload.get("type") in ("end", "error")):
            return
        try:
            async with self.client_lock:
                if isinstance(payload, bytes):
                    await self.ws.send_bytes(payload)
                else:
                    await self.ws.send_json(payload)
        except Exception:
            pass

    async def to_upstream(self, payload: dict, *, keep: bool = False) -> bool:
        upstream = self.upstream
        if upstream is None or upstream.closed or not self.ready:
            if keep:
                self.backlog.append(payload)
            return False
        try:
            async with self.upstream_lock:
                await upstream.send_str(json.dumps(payload, ensure_ascii=False))
            return True
        except Exception:
            return False

    async def end(self, reason: str) -> None:
        if self.closing:
            return
        await self.to_client({"type": "end", "reason": reason})
        self.closing = True
        try:
            await self.ws.close()
        except Exception:
            pass
        if self.upstream is not None:
            await self.upstream.close()

    async def _resolve_voice(self) -> str:
        try:
            view = await asyncio.wait_for(
                hermes_voice.get_config(self.request, self.user), 5
            )
            voice = view["tts"]["providers"]["gemini"].get("voice")
            return str(voice or "") or gl.DEFAULT_VOICE
        except Exception:
            return gl.DEFAULT_VOICE

    async def connect_upstream(self) -> None:
        """连上 Google 并发 setup；有续接句柄就接着上一段会话，没有就把通话记录带进系统指令。"""
        self.ready = False
        self.epoch += 1
        setup = gl.build_setup(
            model=gl.GEMINI_LIVE_MODEL,
            voice=self.voice,
            # 续接时 Google 自己恢复上下文；拿不到句柄时靠这份记录接着聊。
            instruction=gl.system_instruction(gl.context_messages(self.history)),
            language=gl.GEMINI_LIVE_LANGUAGE,
            handle=self.handle,
        )
        try:
            self.upstream = await self.http.ws_connect(
                gl.GEMINI_LIVE_URL,
                headers={"x-goog-api-key": gl.GEMINI_LIVE_API_KEY},
                heartbeat=30,
                max_msg_size=16 * 1024 * 1024,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
            )
        except aiohttp.WSServerHandshakeError as exc:
            raise LiveError(f"连不上 Gemini Live（HTTP {exc.status}）") from None
        except (aiohttp.ClientError, OSError, asyncio.TimeoutError):
            raise LiveError("连不上 Gemini Live，请检查服务器网络") from None
        await self.upstream.send_str(json.dumps(setup, ensure_ascii=False))

    # ------------------------------------------------------------ main loop

    async def run(self) -> None:
        timeout = aiohttp.ClientTimeout(total=None, connect=15)
        async with aiohttp.ClientSession(timeout=timeout, trust_env=True) as http:
            self.http = http
            self.voice = await self._resolve_voice()
            try:
                await self.connect_upstream()
            except LiveError as exc:
                return await _close(self.ws, 4502, str(exc))
            log.info("live session start user=%s model=%s", self.user.id, gl.GEMINI_LIVE_MODEL)
            tasks = {
                asyncio.create_task(self.pump_client()),
                asyncio.create_task(self.pump_upstream()),
                asyncio.create_task(self.watchdog()),
            }
            try:
                done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    if not task.cancelled() and task.exception() is not None:
                        log.warning("live session task failed: %r", task.exception())
            finally:
                for task in tasks:
                    task.cancel()
                # 只停这边的等待；已经开始的 Hermes 任务在 Hermes 里继续跑完。
                for task in self.hermes_tasks.values():
                    task.cancel()
                for future in self.approvals.values():
                    future.cancel()
                if not self.closing:
                    await self.end("通话已结束")
                log.info(
                    "live session end user=%s seconds=%d reconnects=%d",
                    self.user.id, time.monotonic() - self.started, self.reconnects,
                )

    async def pump_client(self) -> None:
        while True:
            try:
                message = await self.ws.receive()
            except (WebSocketDisconnect, RuntimeError):
                return
            if message.get("type") == "websocket.disconnect":
                return
            data = message.get("bytes")
            if data is not None:
                if 0 < len(data) <= gl.MAX_AUDIO_FRAME_BYTES:
                    await self.to_upstream(gl.audio_message(data))
                continue
            try:
                event = json.loads(message.get("text") or "")
            except ValueError:
                continue
            if not isinstance(event, dict):
                continue
            kind = event.get("type")
            if kind == "stop":
                return
            if kind == "video":
                frame = event.get("data")
                if isinstance(frame, str) and 0 < len(frame) <= gl.MAX_VIDEO_FRAME_BYTES:
                    await self.to_upstream(gl.video_message(frame))
            elif kind == "chat":
                chat_id = str(event.get("chat_id") or "")
                if chat_id:
                    self.chat_id = chat_id
            elif kind == "approval":
                future = self.approvals.get(str(event.get("ref") or ""))
                if future is not None and not future.done():
                    future.set_result(str(event.get("choice") or "deny"))

    async def pump_upstream(self) -> None:
        failures = 0
        while not self.closing:
            upstream = self.upstream
            close_note = ""
            while True:
                message = await upstream.receive()
                if message.type in (aiohttp.WSMsgType.TEXT, aiohttp.WSMsgType.BINARY):
                    raw = message.data
                    try:
                        payload = json.loads(raw if isinstance(raw, str) else raw.decode("utf-8"))
                    except (ValueError, UnicodeDecodeError):
                        continue
                    for event in gl.parse_server_message(payload):
                        if event[0] == "setup_complete":
                            failures = 0
                        await self.handle_event(event)
                    continue
                if message.type == aiohttp.WSMsgType.CLOSE:
                    close_note = _close_note(message.data, message.extra)
                elif message.type == aiohttp.WSMsgType.ERROR:
                    close_note = "网络出错"
                break
            await upstream.close()
            if self.closing:
                return
            log.info("live upstream closed user=%s %s", self.user.id, close_note)
            if not self.ready:
                failures += 1
            if failures >= RECONNECT_ATTEMPTS:
                await self.end(f"Gemini Live 连不上了（{close_note or '连接被关闭'}），请稍后再试")
                return
            # 连接到时（约 10 分钟）、空闲被关或网络抖动：带着续接句柄换一条新连接。
            await self.to_client({"type": "reconnecting"})
            self.reconnects += 1
            self.resumed_once = True
            await asyncio.sleep(min(failures, 2) * RECONNECT_DELAY_SECONDS)
            try:
                await self.connect_upstream()
            except LiveError as exc:
                failures += 1
                if failures >= RECONNECT_ATTEMPTS:
                    await self.end(str(exc))
                    return

    async def watchdog(self) -> None:
        while True:
            await asyncio.sleep(15)
            now = time.monotonic()
            if now - self.started > MAX_SESSION_SECONDS:
                return await self.end("通话已满 60 分钟，自动挂断；需要可以再开一次")
            busy = any(not t.done() for t in self.hermes_tasks.values()) or self.approvals
            if not busy and now - self.last_activity > IDLE_HANGUP_SECONDS:
                return await self.end("10 分钟没有人说话，已自动挂断")

    # ------------------------------------------------------------ events

    async def handle_event(self, event: tuple) -> None:
        kind = event[0]
        if kind == "setup_complete":
            self.ready = True
            await self.to_client(
                {"type": "resumed"} if self.resumed_once else {"type": "ready", "model": gl.GEMINI_LIVE_MODEL}
            )
            backlog, self.backlog = self.backlog, []
            for payload in backlog:
                await self.to_upstream(payload, keep=True)
        elif kind == "audio":
            await self.to_client(event[1])
        elif kind == "transcript":
            role, text = event[1], event[2]
            self.turn[role] += text
            self.last_activity = time.monotonic()
            await self.to_client({"type": "transcript", "role": role, "text": text})
        elif kind == "interrupted":
            await self.to_client({"type": "interrupted"})
        elif kind == "turn_complete":
            for role in ("user", "assistant"):
                text = self.turn[role].strip()
                if text:
                    self.history.append({"role": role, "content": text})
            self.turn = {"user": "", "assistant": ""}
            await self.to_client({"type": "turn_complete"})
        elif kind == "tool_call":
            call_id, name, args = event[1], event[2], event[3]
            if name != gl.ASK_HERMES:
                await self.to_upstream(gl.tool_response(call_id, f"没有叫 {name} 的工具", ok=False))
                return
            task = gl.hermes_task_text(args)
            if not task:
                await self.to_upstream(gl.tool_response(call_id, "任务是空的，请说清楚要 Hermes 做什么", ok=False))
                return
            if call_id not in self.hermes_tasks:
                self.hermes_tasks[call_id] = asyncio.create_task(
                    self.hermes_call(call_id, task, self.epoch)
                )
        elif kind == "tool_cancel":
            # 被打断时模型会撤回调用，但 Hermes 可能已经在干活：不停它，结果回来后改用文字告诉模型。
            self.cancelled_calls.update(event[1])
        elif kind == "go_away":
            # 收到预告后主动换连接，免得正说着话被掐断后才重连。
            if self.handle and self.upstream is not None:
                await self.upstream.close()
        elif kind == "handle":
            self.handle = event[1]

    # ------------------------------------------------------------ Hermes

    async def hermes_call(self, call_id: str, task: str, epoch: int) -> None:
        await self.to_client({"type": "hermes", "id": call_id, "state": "running", "task": task})
        ok = True
        try:
            output = await self.run_hermes(task)
        except LiveError as exc:
            ok, output = False, str(exc)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("live hermes task failed")
            ok, output = False, "Hermes 任务出错了"
        self.last_activity = time.monotonic()
        await self.to_client(
            {
                "type": "hermes",
                "id": call_id,
                "state": "done" if ok else "failed",
                "task": task,
                "output": output[:CLIENT_OUTPUT_MAX_CHARS],
            }
        )
        spoken = gl.spoken_result(output)
        self.history.append({"role": "assistant", "content": f"[Hermes 结果] {task}\n{spoken}"})
        if call_id in self.cancelled_calls or epoch != self.epoch or not self.ready:
            await self.to_upstream(
                gl.text_message(
                    f"（系统通知，不是用户说的：Hermes 完成了之前交代的任务「{task}」，"
                    f"{'结果' if ok else '失败原因'}：{spoken}。请用一两句话告诉用户。）"
                ),
                keep=True,
            )
        else:
            await self.to_upstream(gl.tool_response(call_id, spoken, ok))

    async def run_hermes(self, task: str) -> str:
        from open_webui.utils.hermes_agent import (
            _await_run_outcome,
            _describe_start_failure,
            _model_upstream_id,
        )
        from open_webui.utils.hermes_sessions import (
            HermesSessionsError,
            _connection,
            resolve_hermes_model,
        )

        try:
            model = await resolve_hermes_model(self.request, self.user)
            root, headers = _connection(self.request, self.user, model)
        except HermesSessionsError:
            raise LiveError("没有可用的 Hermes 连接") from None
        base_url = f"{root}/v1"
        payload = gl.hermes_run_payload(
            task,
            _model_upstream_id(model) or str(model.get("id") or ""),
            gl.context_messages(self.history),
            self.chat_id,
        )
        start_headers = {**headers, "Idempotency-Key": f"live-{uuid.uuid4().hex}"}
        try:
            async with self.http.post(
                f"{base_url}/runs",
                json=payload,
                headers=start_headers,
                ssl=AIOHTTP_CLIENT_SESSION_SSL,
                timeout=aiohttp.ClientTimeout(total=60),
            ) as resp:
                if resp.status >= 400:
                    raise LiveError(_describe_start_failure(resp.status, await resp.text()))
                run_id = (await resp.json()).get("run_id")
        except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
            raise LiveError("连不上 Hermes，请稍后再试") from None
        if not run_id:
            raise LiveError("Hermes 没有返回任务 ID，任务可能没有启动")
        asked: set[str] = set()

        async def on_approval(event: dict) -> None:
            request_id = str(event.get("request_id") or "")
            if request_id in asked:
                return
            asked.add(request_id)
            await self.approve(base_url, headers, run_id, event)

        outcome = await _await_run_outcome(
            base_url, headers, run_id, max_seconds=HERMES_MAX_SECONDS, on_approval=on_approval
        )
        if outcome.get("status") == "completed":
            return str(outcome.get("output") or "")
        raise LiveError(gl.run_failure_text(outcome))

    async def approve(self, base_url: str, headers: dict, run_id: str, event: dict) -> None:
        from open_webui.utils.hermes_agent import (
            _approval_choices,
            _approval_description_zh,
            _approval_ref,
            _normalize_approval_choice,
        )

        choices = _approval_choices(event)
        ref = _approval_ref(run_id, event)
        future = asyncio.get_running_loop().create_future()
        self.approvals[ref] = future
        await self.to_client(
            {
                "type": "approval",
                "ref": ref,
                "description": _approval_description_zh(str(event.get("description") or "")),
                "command": str(event.get("command") or ""),
                "choices": choices,
            }
        )
        await self.to_upstream(
            gl.text_message("（系统通知，不是用户说的：Hermes 要执行一条命令，需要用户在屏幕上批准，请提醒用户。）"),
            keep=True,
        )
        choice = None
        try:
            choice = _normalize_approval_choice(
                await asyncio.wait_for(future, APPROVAL_WAIT_SECONDS), choices
            )
        except asyncio.TimeoutError:
            pass
        finally:
            self.approvals.pop(ref, None)
        accepted = False
        if choice is not None:
            try:
                async with self.http.post(
                    f"{base_url}/runs/{run_id}/approval",
                    json={"choice": choice, "request_id": str(event.get("request_id") or "")},
                    headers=headers,
                    ssl=AIOHTTP_CLIENT_SESSION_SSL,
                    timeout=aiohttp.ClientTimeout(total=15),
                ) as resp:
                    accepted = resp.status in (200, 204)
            except (aiohttp.ClientError, asyncio.TimeoutError):
                pass
        await self.to_client(
            {"type": "approval_done", "ref": ref, "choice": choice or "timeout", "accepted": accepted}
        )


def _close_note(code, reason) -> str:
    """Google 的关闭码和原因（例如额度用完、密钥无效），给人看；不含密钥。"""
    reason = str(reason or "").strip()[:200]
    if code and reason:
        return f"{code}：{reason}"
    return str(code or reason or "")
