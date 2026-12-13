// 实时语音会话：麦克风 → /api/v1/live/ws → 扬声器，外加摄像头截帧和服务器事件。
// 界面（LiveVoice.svelte）只管显示状态；这里不碰 DOM 以外的页面状态。

import { CAPTURE_WORKLET, OUTPUT_RATE, int16BytesToFloat32, level } from './pcm';

export type LiveStatus = 'connecting' | 'listening' | 'speaking' | 'reconnecting' | 'ended';

export type LiveServerEvent =
	| { type: 'ready'; model?: string; resume_id?: string }
	| { type: 'resumed' }
	| { type: 'pong' }
	| { type: 'reconnecting' }
	| { type: 'transcript'; role: 'user' | 'assistant'; text: string }
	| { type: 'interrupted' }
	| { type: 'turn_complete' }
	| { type: 'hermes'; id: string; state: 'running' | 'done' | 'failed'; task: string; output?: string }
	| {
			type: 'approval';
			ref: string;
			description: string;
			command: string;
			choices: string[];
	  }
	| { type: 'approval_done'; ref: string; choice: string; accepted: boolean }
	| { type: 'end'; reason: string }
	| { type: 'error'; message: string }
	// 本地事件（不是服务器发的）：麦克风被系统占用（busy）、断开且没能接回（lost）、恢复（ok）。
	| { type: 'mic'; state: MicState };

export type MicState = 'ok' | 'busy' | 'lost';

export type LiveCallbacks = {
	onStatus: (status: LiveStatus) => void;
	onEvent: (event: LiveServerEvent) => void;
	onLevel: (input: number, output: number) => void;
	onEnded: (reason: string) => void;
};

export function liveSocketUrl(location: { protocol: string; host: string }, base = ''): string {
	if (/^https?:\/\//.test(base)) {
		return `${base.replace(/^http/, 'ws')}/api/v1/live/ws`;
	}
	const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
	return `${scheme}//${location.host}${base}/api/v1/live/ws`;
}

const CAMERA_FRAME_MS = 1000;
const CAMERA_MAX_EDGE = 768;
// 心跳：每 15 秒发一次 ping；超过 40 秒什么都没收到，就当这条连接已经半死（手机切网时常见），换一条。
export const HEARTBEAT_MS = 15_000;
export const STALE_SOCKET_MS = 40_000;
// 断线后自动重连的间隔（毫秒），加起来约 30 秒，在服务器等待接回的 45 秒以内。
export const RECONNECT_DELAYS_MS = [500, 1000, 2000, 3000, 5000, 8000, 10000];
// 服务器说「这通电话已经没有了」（断线太久）的关闭码：不再重试。
const CALL_GONE_CODE = 4410;
// 断线期间要存着、接回后补发的消息类型。
const RESENT_ON_RESUME = new Set(['approval', 'chat']);

let primedCtx: AudioContext | null = null;
let primedTimer: ReturnType<typeof setTimeout> | null = null;

/** 在用户点击「实时语音」按钮的同步回调里提前建好并解锁 AudioContext，避免手机浏览器拦截出声。 */
export function primeLiveAudioContext(): void {
	if (typeof AudioContext === 'undefined') return;
	try {
		if (primedTimer) clearTimeout(primedTimer);
		if (primedCtx && primedCtx.state !== 'closed') {
			void primedCtx.resume().catch(() => undefined);
		} else {
			primedCtx = new AudioContext();
			void primedCtx.resume().catch(() => undefined);
		}
		primedTimer = setTimeout(() => {
			if (primedCtx && primedCtx.state !== 'closed') {
				void primedCtx.close().catch(() => undefined);
			}
			primedCtx = null;
			primedTimer = null;
		}, 3000);
	} catch {
		primedCtx = null;
	}
}

function takePrimedAudioContext(): AudioContext | null {
	if (primedTimer) {
		clearTimeout(primedTimer);
		primedTimer = null;
	}
	const ctx = primedCtx;
	primedCtx = null;
	return ctx && ctx.state !== 'closed' ? ctx : null;
}

export async function hasMultipleCameras(): Promise<boolean> {
	try {
		const devices = await navigator.mediaDevices?.enumerateDevices?.();
		if (!Array.isArray(devices)) return false;
		return devices.filter((device) => device.kind === 'videoinput').length > 1;
	} catch {
		return false;
	}
}

export class LiveVoiceSession {
	private ws: WebSocket | null = null;
	private ctx: AudioContext | null = null;
	private mic: MediaStream | null = null;
	private captureNode: AudioWorkletNode | null = null;
	private outputAnalyser: AnalyserNode | null = null;
	private outputMeterBuf: Float32Array | null = null;
	private sources = new Set<AudioBufferSourceNode>();
	private playAt = 0;
	private camera: MediaStream | null = null;
	private cameraTimer: ReturnType<typeof setInterval> | null = null;
	private cameraRequestId = 0;
	private canvas: HTMLCanvasElement | null = null;
	private wakeLock: { release: () => Promise<void> } | null = null;
	private onVisibilityChange: (() => void) | null = null;
	private status: LiveStatus = 'connecting';
	private ended = false;
	private outputLevel = 0;
	private resumeId = '';
	private reconnectAttempt = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	private lastMessageAt = 0;
	private micSource: MediaStreamAudioSourceNode | null = null;
	private micState: MicState = 'ok';
	private onOnline: (() => void) | null = null;
	private openTimer: ReturnType<typeof setTimeout> | null = null;
	private pending: Record<string, unknown>[] = [];
	muted = false;

	constructor(
		private url: string,
		private start: { token: string; chat_id: string | null; context: { role: string; content: string }[] },
		private callbacks: LiveCallbacks
	) {}

	private canStreamMedia(): boolean {
		return (
			!this.ended &&
			(this.status === 'listening' || this.status === 'speaking') &&
			this.ws?.readyState === WebSocket.OPEN
		);
	}

	async open(): Promise<void> {
		if (this.ended) return;
		// 优先复用点击按钮时同步解锁好的 AudioContext，否则现建（如点「重新连接」）。
		const ctx = takePrimedAudioContext() ?? new AudioContext();
		this.ctx = ctx;
		await Promise.race([
			ctx.resume().catch(() => undefined),
			new Promise<void>((resolve) => setTimeout(resolve, 300))
		]);
		if (this.ended) {
			void ctx.close().catch(() => undefined);
			return;
		}
		const mic = await navigator.mediaDevices.getUserMedia({
			audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
		});
		if (this.ended) {
			mic.getTracks().forEach((track) => track.stop());
			return;
		}
		this.mic = mic;
		this.watchMic(mic);
		const moduleUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }));
		try {
			await ctx.audioWorklet.addModule(moduleUrl);
		} finally {
			URL.revokeObjectURL(moduleUrl);
		}
		if (this.ended) return;
		const source = ctx.createMediaStreamSource(mic);
		this.micSource = source;
		this.captureNode = new AudioWorkletNode(ctx, 'halo-live-capture');
		this.captureNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => this.sendAudio(event.data);
		source.connect(this.captureNode);
		if (typeof ctx.createAnalyser === 'function') {
			const analyser = ctx.createAnalyser();
			analyser.fftSize = 256;
			analyser.connect(ctx.destination);
			this.outputAnalyser = analyser;
			this.outputMeterBuf = new Float32Array(analyser.fftSize);
		}
		this.watchVisibility();
		this.watchNetwork();
		void this.keepScreenOn();
		this.connect();
	}

	// ------------------------------------------------------------ 麦克风

	private watchMic(mic: MediaStream) {
		const track = mic.getAudioTracks()[0];
		if (!track) return;
		// 来电、别的应用占用麦克风、蓝牙耳机切换：轨道会被系统静音（mute）或者直接结束（ended）。
		track.onmute = () => {
			if (this.mic === mic && !this.ended) this.setMicState('busy');
		};
		track.onunmute = () => {
			if (this.mic === mic && !this.ended) this.setMicState('ok');
		};
		track.onended = () => {
			if (this.mic === mic && !this.ended) void this.retryMic();
		};
	}

	private setMicState(state: MicState) {
		if (this.micState === state) return;
		this.micState = state;
		this.callbacks.onEvent({ type: 'mic', state });
	}

	get micLost(): boolean {
		return this.micState === 'lost';
	}

	/** 麦克风断了：重新要一次（不弹权限框的话很快），接回采集；要不到就标成 lost，等用户点麦克风再试。 */
	async retryMic(): Promise<boolean> {
		if (this.ended || !this.ctx || !this.captureNode) return false;
		let mic: MediaStream;
		try {
			mic = await navigator.mediaDevices.getUserMedia({
				audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
			});
		} catch {
			if (!this.ended) this.setMicState('lost');
			return false;
		}
		if (this.ended || !this.ctx || !this.captureNode) {
			mic.getTracks().forEach((track) => track.stop());
			return false;
		}
		this.micSource?.disconnect();
		this.mic?.getTracks().forEach((track) => track.stop());
		this.mic = mic;
		mic.getAudioTracks().forEach((track) => (track.enabled = !this.muted));
		this.micSource = this.ctx.createMediaStreamSource(mic);
		this.micSource.connect(this.captureNode);
		this.watchMic(mic);
		this.setMicState('ok');
		return true;
	}

	// ------------------------------------------------------------ 连接、心跳、断线重连

	private watchNetwork() {
		if (typeof window === 'undefined' || this.onOnline) return;
		// 网络回来了就别等退避计时，马上接。
		this.onOnline = () => {
			if (this.ended || !this.reconnectTimer) return;
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
			this.connect();
		};
		window.addEventListener('online', this.onOnline);
	}

	private startHeartbeat() {
		this.stopHeartbeat();
		this.lastMessageAt = Date.now();
		this.heartbeatTimer = setInterval(() => {
			const ws = this.ws;
			if (this.ended || !ws || ws.readyState !== WebSocket.OPEN) return;
			if (Date.now() - this.lastMessageAt > STALE_SOCKET_MS) {
				this.dropSocket();
				return;
			}
			ws.send(JSON.stringify({ type: 'ping' }));
		}, HEARTBEAT_MS);
	}

	private clearOpenTimer() {
		if (this.openTimer) clearTimeout(this.openTimer);
		this.openTimer = null;
	}

	private stopHeartbeat() {
		if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
		this.heartbeatTimer = null;
	}

	/** 当前连接坏了：丢掉它（不等关闭握手，半开的连接可能很久才报关闭），能续接就续接。 */
	private dropSocket(code?: number, fallbackReason = '连接已断开') {
		const ws = this.ws;
		if (ws) {
			ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
			try {
				ws.close();
			} catch {
				// 已经关了
			}
		}
		this.ws = null;
		this.stopHeartbeat();
		this.clearOpenTimer();
		if (this.ended) return;
		if (!this.resumeId || code === CALL_GONE_CODE) {
			this.finish(fallbackReason);
			return;
		}
		if (this.reconnectAttempt >= RECONNECT_DELAYS_MS.length) {
			this.finish('网络断开太久，通话已结束；可以点「重新连接」再开一次');
			return;
		}
		this.stopPlayback();
		this.setStatus('reconnecting');
		const delay = RECONNECT_DELAYS_MS[this.reconnectAttempt++];
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.connect();
		}, delay);
	}

	/** 新对话建好后补上对话 ID：现在告诉服务器，断线重连时也带上。 */
	setChatId(chatId: string) {
		if (!chatId || this.start.chat_id === chatId) return;
		this.start = { ...this.start, chat_id: chatId };
		this.send({ type: 'chat', chat_id: chatId });
	}

	private watchVisibility() {
		if (typeof document === 'undefined' || this.onVisibilityChange) return;
		this.onVisibilityChange = () => {
			if (this.ended || document.visibilityState !== 'visible') return;
			if (this.ctx?.state === 'suspended') {
				void this.ctx.resume().catch(() => undefined);
			}
			void this.keepScreenOn();
			// 切回前台：麦克风在后台被系统收走了就接回来；连接在后台断了就立刻重连。
			if (this.mic?.getAudioTracks().every((track) => track.readyState === 'ended')) {
				void this.retryMic();
			}
			if (this.reconnectTimer) {
				clearTimeout(this.reconnectTimer);
				this.reconnectTimer = null;
				this.connect();
			} else if (
				this.ws?.readyState === WebSocket.OPEN &&
				Date.now() - this.lastMessageAt > STALE_SOCKET_MS
			) {
				this.dropSocket();
			}
		};
		document.addEventListener('visibilitychange', this.onVisibilityChange);
	}

	private connect() {
		if (this.ended) return;
		const ws = new WebSocket(this.url);
		ws.binaryType = 'arraybuffer';
		this.ws = ws;
		this.clearOpenTimer();
		if (this.resumeId) {
			// 重连时连接可能一直卡在「正在连」（手机切网），10 秒没连上就换下一次。
			this.openTimer = setTimeout(() => {
				this.openTimer = null;
				if (this.ws === ws && ws.readyState !== WebSocket.OPEN) this.dropSocket();
			}, 10_000);
		}
		ws.onopen = () => {
			this.clearOpenTimer();
			ws.send(
				JSON.stringify({
					type: 'start',
					...this.start,
					...(this.resumeId ? { resume: this.resumeId } : {})
				})
			);
			this.startHeartbeat();
		};
		ws.onmessage = (event) => {
			this.lastMessageAt = Date.now();
			if (event.data instanceof ArrayBuffer) {
				this.play(event.data);
				return;
			}
			let data: LiveServerEvent;
			try {
				data = JSON.parse(event.data);
			} catch {
				return;
			}
			this.handle(data);
		};
		// 已经通上话（拿到了 resume_id）之后断开：自动重连回原来的通话；还没通上就直接报错。
		ws.onclose = (event) => {
			if (this.ws === ws) this.dropSocket(event.code, '连接已断开');
		};
		ws.onerror = () => {
			if (this.ws === ws && !this.resumeId) this.dropSocket(undefined, '连不上实时语音服务，请检查网络后重试');
		};
	}

	private handle(event: LiveServerEvent) {
		switch (event.type) {
			case 'pong':
				return;
			case 'ready':
				if (event.resume_id) this.resumeId = event.resume_id;
				this.reconnectAttempt = 0;
				this.setStatus(this.sources.size ? 'speaking' : 'listening');
				break;
			case 'resumed': {
				this.reconnectAttempt = 0;
				this.setStatus(this.sources.size ? 'speaking' : 'listening');
				const queued = this.pending;
				this.pending = [];
				queued.forEach((payload) => this.send(payload));
				break;
			}
			case 'reconnecting':
				this.setStatus('reconnecting');
				break;
			case 'interrupted':
				this.stopPlayback();
				break;
			case 'end':
				this.callbacks.onEvent(event);
				this.finish(event.reason);
				return;
			case 'error':
				this.callbacks.onEvent(event);
				this.finish(event.message);
				return;
		}
		this.callbacks.onEvent(event);
	}

	private setStatus(status: LiveStatus) {
		if (this.ended || this.status === status) return;
		this.status = status;
		this.callbacks.onStatus(status);
	}

	private readOutputLevel(): number {
		if (!this.sources.size) return 0;
		if (this.outputAnalyser && this.outputMeterBuf) {
			this.outputAnalyser.getFloatTimeDomainData(this.outputMeterBuf);
			return level(this.outputMeterBuf);
		}
		return this.outputLevel;
	}

	private sendAudio(buffer: ArrayBuffer) {
		if (this.ended) return;
		const input = this.muted ? 0 : level(new Int16Array(buffer));
		this.callbacks.onLevel(input, this.readOutputLevel());
		if (this.muted || !this.canStreamMedia()) return;
		this.ws!.send(buffer);
	}

	private play(bytes: ArrayBuffer) {
		if (!this.ctx || this.ended) return;
		if (this.ctx.state === 'suspended') {
			void this.ctx.resume().catch(() => undefined);
		}
		const samples = int16BytesToFloat32(bytes);
		if (!samples.length) return;
		const buffer = this.ctx.createBuffer(1, samples.length, OUTPUT_RATE);
		buffer.copyToChannel(samples, 0);
		const node = this.ctx.createBufferSource();
		node.buffer = buffer;
		node.connect(this.outputAnalyser ?? this.ctx.destination);
		const now = this.ctx.currentTime;
		this.playAt = Math.max(this.playAt, now + 0.04);
		node.start(this.playAt);
		this.playAt += buffer.duration;
		this.outputLevel = level(samples);
		this.sources.add(node);
		node.onended = () => {
			this.sources.delete(node);
			if (!this.sources.size && this.status === 'speaking') this.setStatus('listening');
		};
		if (this.status === 'listening') this.setStatus('speaking');
	}

	private stopPlayback() {
		for (const node of this.sources) {
			try {
				node.stop();
			} catch {
				// 已经播完
			}
		}
		this.sources.clear();
		this.playAt = 0;
		this.outputLevel = 0;
		if (this.status === 'speaking') this.setStatus('listening');
	}

	setMuted(muted: boolean) {
		const wasMuted = this.muted;
		this.muted = muted;
		this.mic?.getAudioTracks().forEach((track) => (track.enabled = !muted));
		if (!wasMuted && muted && this.canStreamMedia()) {
			this.send({ type: 'audio_end' });
		}
	}

	send(payload: Record<string, unknown>) {
		if (this.ws?.readyState === WebSocket.OPEN) {
			this.ws.send(JSON.stringify(payload));
		} else if (!this.ended && this.resumeId && RESENT_ON_RESUME.has(String(payload.type))) {
			// 断线续接中：批准、对话 ID 这类控制消息先存着，接回后补发，免得批准按了却没送到。
			// 画面帧、静音通知过时了就没用，不补。
			this.pending = [...this.pending.slice(-19), payload];
		}
	}

	async startCamera(video: HTMLVideoElement, facingMode: 'user' | 'environment'): Promise<void> {
		if (this.ended) return;
		const requestId = ++this.cameraRequestId;
		this.stopCameraStream();
		const stream = await navigator.mediaDevices.getUserMedia({
			video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } }
		});
		if (this.ended || requestId !== this.cameraRequestId) {
			stream.getTracks().forEach((track) => track.stop());
			return;
		}
		this.camera = stream;
		video.srcObject = stream;
		await video.play().catch(() => undefined);
		if (this.ended || requestId !== this.cameraRequestId) {
			this.stopCameraStream();
			video.srcObject = null;
			return;
		}
		this.canvas ??= document.createElement('canvas');
		this.cameraTimer = setInterval(() => this.sendFrame(video), CAMERA_FRAME_MS);
	}

	private stopCameraStream() {
		if (this.cameraTimer) clearInterval(this.cameraTimer);
		this.cameraTimer = null;
		this.camera?.getTracks().forEach((track) => track.stop());
		this.camera = null;
	}

	stopCamera(video?: HTMLVideoElement | null) {
		this.cameraRequestId++;
		this.stopCameraStream();
		if (video) video.srcObject = null;
	}

	private sendFrame(video: HTMLVideoElement) {
		if (!this.canvas || !video.videoWidth || !this.canStreamMedia()) return;
		const scale = Math.min(1, CAMERA_MAX_EDGE / Math.max(video.videoWidth, video.videoHeight));
		this.canvas.width = Math.round(video.videoWidth * scale);
		this.canvas.height = Math.round(video.videoHeight * scale);
		this.canvas.getContext('2d')?.drawImage(video, 0, 0, this.canvas.width, this.canvas.height);
		const data = this.canvas.toDataURL('image/jpeg', 0.7).split(',')[1];
		if (data) this.send({ type: 'video', data });
	}

	private async keepScreenOn() {
		if (this.ended || this.wakeLock) return;
		// 熄屏后手机会停掉麦克风，通话期间尽量保持亮屏。
		try {
			const nav = navigator as Navigator & {
				wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
			};
			const lock = (await nav.wakeLock?.request('screen')) ?? null;
			if (!lock) return;
			if (this.ended || this.wakeLock) {
				void lock.release().catch(() => undefined);
				return;
			}
			this.wakeLock = lock;
			(lock as { addEventListener?: (type: string, cb: () => void) => void }).addEventListener?.(
				'release',
				() => {
					if (this.wakeLock === lock) this.wakeLock = null;
				}
			);
		} catch {
			this.wakeLock = null;
		}
	}

	/** 挂断：先告诉服务器，再收拾本地资源。reason 为空表示用户自己挂的。 */
	hangUp(reason = '') {
		this.send({ type: 'stop' });
		this.finish(reason);
	}

	private finish(reason: string) {
		if (this.ended) return;
		this.ended = true;
		this.status = 'ended';
		this.stopHeartbeat();
		this.clearOpenTimer();
		this.pending = [];
		if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
		this.reconnectTimer = null;
		if (this.onOnline && typeof window !== 'undefined') {
			window.removeEventListener('online', this.onOnline);
			this.onOnline = null;
		}
		if (this.onVisibilityChange && typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', this.onVisibilityChange);
			this.onVisibilityChange = null;
		}
		this.stopPlayback();
		this.stopCamera();
		this.captureNode?.port.close();
		this.captureNode?.disconnect();
		this.micSource?.disconnect();
		this.micSource = null;
		this.outputAnalyser?.disconnect();
		this.outputAnalyser = null;
		this.outputMeterBuf = null;
		this.mic?.getTracks().forEach((track) => track.stop());
		void this.ctx?.close().catch(() => undefined);
		const lock = this.wakeLock;
		this.wakeLock = null;
		void lock?.release().catch(() => undefined);
		const ws = this.ws;
		this.ws = null;
		if (ws) {
			ws.onclose = ws.onerror = ws.onmessage = null;
			if (ws.readyState <= WebSocket.OPEN) ws.close();
		}
		this.callbacks.onStatus('ended');
		this.callbacks.onEnded(reason);
	}
}
