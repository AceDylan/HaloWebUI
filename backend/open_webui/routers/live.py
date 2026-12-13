"""实时语音（Gemini Live）WebSocket 中转。

浏览器 ⇄ /api/v1/live/ws ⇄ Gemini Live。浏览器发 16k PCM16 二进制帧和 JSON 控制消息，
收 24k PCM16 二进制帧和 JSON 事件。Live 模型调用 ask_hermes 时由这里起 Hermes 任务
（/v1/runs，对话 ID 当会话），结果交回模型转述，同时推给浏览器写进对话。

协议（浏览器 → 服务器，JSON）：
  {"type":"start","token","chat_id","context":[{role,content}]}   第一条，必须
  {"type":"video","data":<jpeg base64>}   摄像头画面，最多 1 帧/秒
  {"type":"audio_end"}                    静音时通知服务端冲刷语音活动检测缓冲
  {"type":"chat","chat_id"}               新对话建好后补上对话 ID
  {"type":"approval","ref","choice"}      回答 Hermes 的命令审批
  {"type":"ping"}                         心跳（约 15 秒一次），服务器回 pong
  {"type":"stop"}
服务器 → 浏览器（JSON）：ready / resumed / reconnecting / transcript / interrupted /
  turn_complete / hermes / approval / approval_done / pong / end / error

浏览器那条连接断了（手机切网、信号抖动）不算挂断：通话在服务器上再等
RESUME_GRACE_SECONDS，浏览器带上 ready 里给的 resume_id 重新发 start 就接回原通话，
断开期间的文字事件补发（声音不补）。等不到才真正结束。

挂断时还没做完的 Hermes 任务不丢：服务器在后台接着等，做完把结果写回对话
（hermes_notify.show_notification_report）。挂断后没人能批准命令，等批准的命令会被拒绝。
"""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import secrets
import time
import uuid
from types import SimpleNamespace

import aiohttp
from fastapi import APIRouter, Depends, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from open_webui.env import AIOHTTP_CLIENT_SESSION_SSL, SRC_LOG_LEVELS, TITLE_GENERATION_TIMEOUT
from open_webui.models.users import Users
from open_webui.utils import gemini_live as gl
from open_webui.utils import hermes_voice
from open_webui.utils.auth import decode_token, get_verified_user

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
HEALTHY_CONNECT_SECONDS = 10.0
CLIENT_OUTPUT_MAX_CHARS = 20000
# 浏览器连接断开后，通话在服务器上等它接回来的时间。
RESUME_GRACE_SECONDS = 45
# 断开期间攒着的文字事件（转写、Hermes、审批）最多补发这么多条。
CLIENT_BACKLOG_MAX = 300
# 挂断后在后台等 Hermes 任务做完的上限，以及结果写回对话时遇到对话正忙的重试。
DETACHED_RUN_MAX_SECONDS = 3 * 3600
DETACHED_POST_ATTEMPTS = 6
DETACHED_POST_RETRY_SECONDS = 20.0
DETACHED_REPORT_NOTICE = "[实时语音挂断后，Hermes 做完了交代的任务]"
PLACEHOLDER_TITLES = {"", "New Chat", "新对话", "新聊天"}

_ACTIVE: dict[str, "LiveSession"] = {}
# 挂断后还在后台等结果的 Hermes 任务（留引用，免得被回收）。
_DETACHED: set[asyncio.Task] = set()
_TITLE_TASKS: dict[str, asyncio.Task] = {}
_TITLE_RERUN: dict[str, bool] = {}


def active_session_count() -> int:
    """当前在线的实时语音通话数（供 /health/busy 避免部署中途掐断通话）。"""
    return len(_ACTIVE)


class LiveTitleForm(BaseModel):
    title_auto: bool = True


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
    resume = str(start.get("resume") or "")
    if resume:
        # 断线重连：同一账号、同一通话的凭证对得上，就把这条新连接接到原来的通话上。
        if (
            previous is not None
            and not previous.closing
            and hmac.compare_digest(previous.resume_id.encode(), resume.encode())
        ):
            return await previous.attach(websocket, start)
        return await _close(websocket, 4410, "这次通话已经结束了（断线太久），可以重新开始")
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
        self.ready_at: float | None = None
        self.planned_reconnect = False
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
        # 浏览器断线重连：凭证、断开时攒的事件、接回时的通知，以及占着新连接的那个处理函数。
        self.resume_id = secrets.token_urlsafe(18)
        self.client_attached = True
        self.client_backlog: list[dict] = []
        self.reattached = asyncio.Event()
        self.holder: asyncio.Event | None = None
        self.pump_task: asyncio.Task | None = None
        # 已经在 Hermes 里开始、还没等到结果的任务：run_id → {base_url, headers, task}。
        self.open_runs: dict[str, dict] = {}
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
        if not self.client_attached:
            # 浏览器断开了：声音丢掉（接回来时已经过时），文字事件攒着等它回来补发。
            if isinstance(payload, dict) and payload.get("type") not in ("pong", "end", "error"):
                self.client_backlog.append(payload)
                del self.client_backlog[:-CLIENT_BACKLOG_MAX]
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
            if keep:
                self.backlog.append(payload)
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
        upstream = self.upstream
        if upstream is not None:
            try:
                await asyncio.wait_for(upstream.close(), timeout=3)
            except Exception:
                pass
        self._release_holder()

    def _release_holder(self) -> None:
        holder, self.holder = self.holder, None
        if holder is not None:
            holder.set()

    async def attach(self, websocket: WebSocket, start: dict) -> None:
        """把断线重连的新连接接到这通电话上，补发断开期间的文字事件，然后占着这条连接直到它被换掉或通话结束。"""
        old = self.ws
        self._release_holder()
        holder = asyncio.Event()
        self.holder = holder
        self.ws = websocket
        chat_id = str(start.get("chat_id") or "")
        if chat_id:
            self.chat_id = chat_id
        backlog, self.client_backlog = self.client_backlog, []
        self.client_attached = True
        self.last_activity = time.monotonic()
        await self.to_client({"type": "resumed" if self.ready else "reconnecting"})
        for payload in backlog:
            await self.to_client(payload)
        self.reattached.set()
        if old is not websocket:
            # 旧连接可能只是半开着（手机切网时常见）：不再读它，关掉。
            pump = self.pump_task
            if pump is not None and not pump.done():
                pump.cancel()
            try:
                await old.close()
            except Exception:
                pass
        log.info("live client reattached user=%s", self.user.id)
        await holder.wait()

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
        self.ready_at = None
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
            upstream = await self.http.ws_connect(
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
        try:
            await upstream.send_str(json.dumps(setup, ensure_ascii=False))
        except (aiohttp.ClientError, OSError, asyncio.TimeoutError):
            try:
                await asyncio.wait_for(upstream.close(), timeout=2)
            except Exception:
                pass
            raise LiveError("连不上 Gemini Live，请检查服务器网络") from None
        self.upstream = upstream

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
                await asyncio.gather(*tasks, *self.hermes_tasks.values(), return_exceptions=True)
                self._detach_open_runs()
                if not self.closing:
                    await self.end("通话已结束")
                self._release_holder()
                log.info(
                    "live session end user=%s seconds=%d reconnects=%d",
                    self.user.id, time.monotonic() - self.started, self.reconnects,
                )

    async def pump_client(self) -> None:
        while not self.closing:
            ws = self.ws
            # 每条连接单独读：接回时旧连接可能半开着、读不到断开，attach() 直接取消它的读取。
            task = asyncio.create_task(self._pump_socket(ws))
            self.pump_task = task
            try:
                await asyncio.wait({task})
            except asyncio.CancelledError:
                task.cancel()
                raise
            stopped = not task.cancelled() and task.exception() is None and task.result()
            if stopped:
                return
            if self.closing:
                return
            if self.ws is not ws:
                # 新连接已经接上（旧的是被换下来的）：接着读新的。
                continue
            if not await self._await_reattach():
                return

    async def _await_reattach(self) -> bool:
        """浏览器断开了：等它在 RESUME_GRACE_SECONDS 内带着 resume_id 回来。"""
        self.client_attached = False
        self.reattached = asyncio.Event()
        self._release_holder()
        log.info("live client dropped user=%s, waiting to resume", self.user.id)
        try:
            await asyncio.wait_for(self.reattached.wait(), RESUME_GRACE_SECONDS)
        except asyncio.TimeoutError:
            log.info("live client did not come back user=%s", self.user.id)
            return False
        return True

    async def _pump_socket(self, ws: WebSocket) -> bool:
        """读一条浏览器连接直到它断开。用户挂断（stop）返回 True，断开返回 False。"""
        while True:
            try:
                message = await ws.receive()
            except (WebSocketDisconnect, RuntimeError):
                return False
            if message.get("type") == "websocket.disconnect":
                return False
            if self.ws is not ws:
                return False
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
                return True
            if kind == "ping":
                await self.to_client({"type": "pong"})
            elif kind == "video":
                frame = event.get("data")
                if isinstance(frame, str) and 0 < len(frame) <= gl.MAX_VIDEO_FRAME_BYTES:
                    await self.to_upstream(gl.video_message(frame))
            elif kind == "audio_end":
                await self.to_upstream(gl.audio_stream_end_message())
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
            while upstream is not None:
                message = await upstream.receive()
                if message.type in (aiohttp.WSMsgType.TEXT, aiohttp.WSMsgType.BINARY):
                    raw = message.data
                    try:
                        payload = json.loads(raw if isinstance(raw, str) else raw.decode("utf-8"))
                    except (ValueError, UnicodeDecodeError):
                        continue
                    for event in gl.parse_server_message(payload):
                        await self.handle_event(event)
                    continue
                if message.type == aiohttp.WSMsgType.CLOSE:
                    close_note = _close_note(message.data, message.extra)
                elif message.type == aiohttp.WSMsgType.ERROR:
                    close_note = "网络出错"
                break
            if upstream is not None:
                try:
                    await asyncio.wait_for(upstream.close(), timeout=3)
                except Exception:
                    pass
            self.upstream = None
            if self.closing:
                return
            log.info("live upstream closed user=%s %s", self.user.id, close_note)
            planned = self.planned_reconnect
            self.planned_reconnect = False
            healthy = (
                self.ready
                and self.ready_at is not None
                and (time.monotonic() - self.ready_at) >= HEALTHY_CONNECT_SECONDS
            )
            if planned or healthy:
                failures = 0
            else:
                failures += 1
                # 未完成 setup 就断开（多半是续接句柄失效/被拒）：清掉句柄，下次用通话记录重开。
                if not self.ready:
                    self.handle = None
            self.ready = False
            self.ready_at = None
            if failures >= RECONNECT_ATTEMPTS:
                await self.end(f"Gemini Live 连不上了（{close_note or '连接被关闭'}），请稍后再试")
                return
            # 连接到时（约 10 分钟）、空闲被关或网络抖动：带着续接句柄换一条新连接。
            await self.to_client({"type": "reconnecting"})
            self.resumed_once = True
            while not self.closing:
                delay = 0.0 if planned else max(1, min(failures, 2)) * RECONNECT_DELAY_SECONDS
                planned = False
                if delay > 0:
                    await asyncio.sleep(delay)
                if self.closing:
                    return
                self.reconnects += 1
                try:
                    await self.connect_upstream()
                    break
                except LiveError as exc:
                    failures += 1
                    self.handle = None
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

    def _flush_turn(self) -> None:
        for role in ("user", "assistant"):
            text = self.turn[role].strip()
            if text:
                self.history.append({"role": role, "content": text})
        self.turn = {"user": "", "assistant": ""}

    async def handle_event(self, event: tuple) -> None:
        kind = event[0]
        if kind == "setup_complete":
            self.ready = True
            self.ready_at = time.monotonic()
            await self.to_client(
                {"type": "resumed"}
                if self.resumed_once
                else {"type": "ready", "model": gl.GEMINI_LIVE_MODEL, "resume_id": self.resume_id}
            )
            backlog, self.backlog = self.backlog, []
            for payload in backlog:
                await self.to_upstream(payload, keep=True)
        elif kind == "audio":
            await self.to_client(event[1])
        elif kind == "transcript":
            role, text = event[1], event[2]
            if role == "user" and self.turn["assistant"].strip():
                self._flush_turn()
            self.turn[role] += text
            self.last_activity = time.monotonic()
            await self.to_client({"type": "transcript", "role": role, "text": text})
        elif kind == "interrupted":
            if self.turn["assistant"].strip():
                self._flush_turn()
            await self.to_client({"type": "interrupted"})
        elif kind == "turn_complete":
            self._flush_turn()
            self.last_activity = time.monotonic()
            await self.to_client({"type": "turn_complete"})
        elif kind == "tool_call":
            call_id, name, args = event[1], event[2], event[3]
            self.last_activity = time.monotonic()
            if name != gl.ASK_HERMES:
                await self.to_upstream(
                    gl.tool_response(call_id, f"没有叫 {name} 的工具", ok=False, name=name)
                )
                return
            task = gl.hermes_task_text(args)
            if not task:
                await self.to_upstream(
                    gl.tool_response(call_id, "任务是空的，请说清楚要 Hermes 做什么", ok=False)
                )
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
                self.planned_reconnect = True
                try:
                    await asyncio.wait_for(self.upstream.close(), timeout=3)
                except Exception:
                    pass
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
        fallback_notice = gl.text_message(
            f"（系统通知，不是用户说的：Hermes 完成了之前交代的任务「{task}」，"
            f"{'结果' if ok else '失败原因'}：{spoken}。请用一两句话告诉用户。）"
        )
        if call_id in self.cancelled_calls or epoch != self.epoch or not self.ready:
            await self.to_upstream(fallback_notice, keep=True)
        else:
            sent = await self.to_upstream(gl.tool_response(call_id, spoken, ok))
            if not sent:
                await self.to_upstream(fallback_notice, keep=True)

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

        # 挂断时（这个协程被取消）还留在这里的任务交给后台接着等，结果写回对话。
        self.open_runs[run_id] = {"base_url": base_url, "headers": dict(headers), "task": task}
        try:
            outcome = await _await_run_outcome(
                base_url, headers, run_id, max_seconds=HERMES_MAX_SECONDS, on_approval=on_approval
            )
        except asyncio.CancelledError:
            raise
        except BaseException:
            self.open_runs.pop(run_id, None)
            raise
        if outcome.get("status") == "timeout" and self._follow_in_background(run_id):
            raise LiveError("Hermes 还在做，等太久了先不等；做完会把结果写进这个对话")
        self.open_runs.pop(run_id, None)
        if outcome.get("status") == "completed":
            return str(outcome.get("output") or "")
        raise LiveError(gl.run_failure_text(outcome))

    def _follow_in_background(self, run_id: str) -> bool:
        """把一个还没做完的 Hermes 任务交给后台：做完写回对话。没有保存过的对话就写不回去。"""
        info = self.open_runs.pop(run_id, None)
        chat_id = self.chat_id
        if info is None or not chat_id or chat_id == "local":
            return False
        task = asyncio.create_task(
            follow_detached_run(
                self.ws.app,
                self.user,
                chat_id,
                info["base_url"],
                info["headers"],
                run_id,
                info["task"],
            )
        )
        _DETACHED.add(task)
        task.add_done_callback(_DETACHED.discard)
        return True

    def _detach_open_runs(self) -> None:
        for run_id in list(self.open_runs):
            if not self._follow_in_background(run_id):
                log.info("live hermes run %s left in Hermes only (chat not saved)", run_id)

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


async def follow_detached_run(
    app, user, chat_id: str, base_url: str, headers: dict, run_id: str, task: str
) -> None:
    """挂断后接着等一个 Hermes 任务，做完把结果写进对话（和后台任务报告同一条路）。

    通话已经挂断，没人能在浮层里批准命令：等批准的命令直接拒绝，并在结果里说明。"""
    from open_webui.utils.hermes_agent import _await_run_outcome
    from open_webui.utils.hermes_notify import HermesNotifyError, show_notification_report

    denied: list[str] = []

    async def on_approval(event: dict) -> None:
        request_id = str(event.get("request_id") or "")
        if request_id in denied:
            return
        denied.append(request_id)
        try:
            async with aiohttp.ClientSession(trust_env=True) as http:
                async with http.post(
                    f"{base_url}/runs/{run_id}/approval",
                    json={"choice": "deny", "request_id": request_id},
                    headers=headers,
                    ssl=AIOHTTP_CLIENT_SESSION_SSL,
                    timeout=aiohttp.ClientTimeout(total=15),
                ) as resp:
                    await resp.read()
        except (aiohttp.ClientError, asyncio.TimeoutError):
            pass

    try:
        outcome = await _await_run_outcome(
            base_url, headers, run_id, max_seconds=DETACHED_RUN_MAX_SECONDS, on_approval=on_approval
        )
    except asyncio.CancelledError:
        raise
    except Exception:
        log.exception("live detached hermes run %s: waiting failed", run_id)
        return
    ok = outcome.get("status") == "completed"
    output = str(outcome.get("output") or "").strip() if ok else gl.run_failure_text(outcome)
    content = gl.detached_report(task, output, ok, denied=len(denied))
    request = SimpleNamespace(app=app, state=SimpleNamespace())
    for attempt in range(DETACHED_POST_ATTEMPTS):
        try:
            await show_notification_report(
                request,
                chat_id=chat_id,
                content=content,
                notice=DETACHED_REPORT_NOTICE,
                source="live",
                run_id=run_id,
            )
            log.info("live detached hermes run %s reported into chat %s", run_id, chat_id)
            return
        except HermesNotifyError as exc:
            if exc.status_code != 409 or attempt == DETACHED_POST_ATTEMPTS - 1:
                log.warning(
                    "live detached hermes run %s: report not saved (%s %s)",
                    run_id, exc.status_code, exc.detail,
                )
                return
        except Exception:
            log.exception("live detached hermes run %s: report failed", run_id)
            return
        await asyncio.sleep(DETACHED_POST_RETRY_SECONDS)


def _close_note(code, reason) -> str:
    """Google 的关闭码和原因（例如额度用完、密钥无效），给人看；不含密钥。"""
    reason = str(reason or "").strip()[:200]
    if code and reason:
        return f"{code}：{reason}"
    return str(code or reason or "")


# ------------------------------------------------------------ 实时语音对话标题与自动分组


def _live_title_due(chat, user_message_count: int, leaf_id: str | None) -> bool:
    """是否该为实时语音对话生成/刷新标题：与普通对话同一套节点（第 1、3、6、9… 问），不覆盖手动改名。"""
    from open_webui.models.chats import (
        can_auto_generate_chat_title,
        get_title_generation_metadata,
    )
    from open_webui.utils.folder_assignment import (
        is_folder_assignment_milestone,
        missed_folder_assignment_milestone,
    )

    if not can_auto_generate_chat_title(chat.title, chat.meta, user_message_count, leaf_id):
        return False
    title = (chat.title or "").strip()
    marker = get_title_generation_metadata(chat.meta)
    if title in PLACEHOLDER_TITLES or not marker or marker.get("last_status") != "generated":
        return True
    last = marker.get("last_user_message_count")
    if isinstance(last, bool) or not isinstance(last, int):
        return True
    return user_message_count > last and (
        is_folder_assignment_milestone(user_message_count)
        or missed_folder_assignment_milestone(last, user_message_count)
    )


async def _resolve_live_title_model(request, user, chat) -> tuple[str, bool]:
    """解析用于生成标题/分组的模型 ID 以及是否必须走外部任务模型（避免误触发 Hermes 或生图模型）。"""
    from open_webui.utils.hermes_agent import is_hermes_agent_model
    from open_webui.utils.model_identity import get_model_selection_id, resolve_model_from_lookup
    from open_webui.utils.models import get_all_models
    from open_webui.utils.task import is_dedicated_image_generation_model

    await get_all_models(request, user=user)
    lookup = getattr(request.state, "MODELS", None) or {}
    ambiguous = getattr(request.state, "MODELS_AMBIGUOUS", None) or set()

    chat_models = (chat.chat or {}).get("models") or []
    raw_model_id = str(chat_models[0] or "").strip() if chat_models else ""
    resolved = (
        resolve_model_from_lookup(lookup, ambiguous, raw_model_id) if raw_model_id else None
    )
    if resolved is not None:
        selected = get_model_selection_id(resolved) or raw_model_id
        unsafe = is_hermes_agent_model(resolved) or is_dedicated_image_generation_model(resolved)
        return selected, unsafe

    config = getattr(getattr(request, "app", None), "state", None)
    config = getattr(config, "config", None)
    configured_external = str(getattr(config, "TASK_MODEL_EXTERNAL", "") or "").strip()
    if configured_external:
        ext = resolve_model_from_lookup(lookup, ambiguous, configured_external)
        if (
            ext is not None
            and not is_hermes_agent_model(ext)
            and not is_dedicated_image_generation_model(ext)
        ):
            return get_model_selection_id(ext) or configured_external, False
    return "", True


async def _organize_live_chat(request, user, chat_id: str, *, title_auto: bool = True) -> None:
    """按全站标题规则（中文、≤10 字、1/3/6/9… 节点刷新）和自动分组整理实时语音对话。"""
    from open_webui.models.chats import Chats
    from open_webui.routers.tasks import external_task_model_problem, generate_title
    from open_webui.utils.hermes_sessions import _titles_enabled, folder_inputs
    from open_webui.utils.mode_chats import auto_folder, title_from
    from open_webui.utils.task import build_fallback_chat_title
    from open_webui.utils.team_chats import emit_chat_event

    try:
        chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
        if chat is None or chat.archived:
            return
        messages, count, leaf = folder_inputs(chat.chat)
        if not messages or count < 1:
            return
        title_due = _live_title_due(chat, count, leaf)
        config = getattr(getattr(getattr(request, "app", None), "state", None), "config", None)
        folder_enabled = bool(getattr(config, "ENABLE_FOLDER_AUTO_ASSIGNMENT", False))
        if not title_due and not folder_enabled:
            return

        model_id, require_external = await _resolve_live_title_model(request, user, chat)
        external_ok = True
        if require_external:
            if not model_id:
                external_ok = False
            else:
                problem = await external_task_model_problem(request, user, model_id)
                if problem:
                    log.info("live chat %s: no external task model (%s)", chat_id, problem)
                    external_ok = False

        current_title = chat.title
        if title_due:
            enabled = title_auto and _titles_enabled(request, user)
            generated = ""
            if enabled and model_id and external_ok:
                payload = {
                    "model": model_id,
                    "messages": [dict(m) for m in messages],
                    "chat_id": chat_id,
                }
                if require_external:
                    payload["require_external_task_model"] = True
                try:
                    generated = title_from(
                        await asyncio.wait_for(
                            generate_title(request, payload, user),
                            timeout=TITLE_GENERATION_TIMEOUT,
                        )
                    )
                except Exception as exc:
                    log.info("live chat %s: title generation failed: %s", chat_id, exc)
            status = "generated" if generated else ("fallback" if enabled else "disabled")
            is_placeholder = (chat.title or "").strip() in PLACEHOLDER_TITLES
            fallback = (
                build_fallback_chat_title(messages) if (enabled or is_placeholder) else ""
            )
            candidate = generated or (fallback if fallback not in PLACEHOLDER_TITLES else "")
            if candidate and Chats.update_chat_title_by_id(
                chat_id,
                candidate,
                auto_generated=True,
                last_user_message_count=count,
                source_message_id=leaf,
                generation_status=status,
            ):
                current_title = candidate
                await emit_chat_event(user.id, chat_id, "chat:title", candidate)

        if folder_enabled and model_id and external_ok:
            current_title = Chats.get_chat_title_by_id(chat_id) or current_title
            folder_id = await auto_folder(
                request,
                user,
                chat,
                messages=messages,
                model_id=model_id,
                message_id=leaf or "",
                user_message_count=count,
                title=current_title,
                label="live chat",
                require_external_task_model=require_external,
            )
            if folder_id != chat.folder_id:
                current_title = Chats.get_chat_title_by_id(chat_id) or current_title
                await emit_chat_event(user.id, chat_id, "chat:title", current_title)
    except Exception:
        log.exception("live chat %s: title or folder organization failed", chat_id)


def schedule_live_chat_organization(
    app, user, chat_id: str, *, title_auto: bool = True
) -> asyncio.Task | None:
    """后台异步整理实时语音对话的标题与分组；同一对话串行去重。"""
    if not chat_id or chat_id == "local":
        return None
    if chat_id in _TITLE_TASKS:
        _TITLE_RERUN[chat_id] = bool(_TITLE_RERUN.get(chat_id) or title_auto)
        return _TITLE_TASKS[chat_id]

    async def runner() -> None:
        current_auto = title_auto
        while True:
            _TITLE_RERUN.pop(chat_id, None)
            isolated = SimpleNamespace(app=app, state=SimpleNamespace())
            await _organize_live_chat(isolated, user, chat_id, title_auto=current_auto)
            if chat_id not in _TITLE_RERUN:
                return
            current_auto = _TITLE_RERUN.pop(chat_id)

    task = asyncio.create_task(runner())
    _TITLE_TASKS[chat_id] = task
    task.add_done_callback(lambda _task: _TITLE_TASKS.pop(chat_id, None))
    return task


@router.post("/chats/{chat_id}/title")
async def trigger_live_chat_title(
    chat_id: str,
    request: Request,
    form_data: LiveTitleForm | None = None,
    user=Depends(get_verified_user),
):
    """实时语音写入对话后触发按全站规则生成/刷新标题与自动分组（异步不阻塞通话）。"""
    if user.role != "admin":
        raise HTTPException(status_code=403, detail="实时语音只对管理员开放")
    if not chat_id or chat_id == "local":
        return {"scheduled": False}
    from open_webui.models.chats import Chats

    chat = Chats.get_chat_by_id_and_user_id(chat_id, user.id)
    if chat is None or chat.archived:
        return {"scheduled": False}
    title_auto = True if form_data is None else bool(form_data.title_auto)
    scheduled = schedule_live_chat_organization(
        request.app, user, chat_id, title_auto=title_auto
    )
    return {"scheduled": scheduled is not None}
