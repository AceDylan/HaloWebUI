// 实时语音会话：麦克风 → /api/v1/live/ws → 扬声器，外加摄像头截帧和服务器事件。
// 界面（LiveVoice.svelte）只管显示状态；这里不碰 DOM 以外的页面状态。

import { CAPTURE_WORKLET, OUTPUT_RATE, int16BytesToFloat32, level } from './pcm';

export type LiveStatus = 'connecting' | 'listening' | 'speaking' | 'reconnecting' | 'ended';

export type LiveServerEvent =
	| { type: 'ready'; model?: string }
	| { type: 'resumed' }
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
	| { type: 'error'; message: string };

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
		const moduleUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }));
		try {
			await ctx.audioWorklet.addModule(moduleUrl);
		} finally {
			URL.revokeObjectURL(moduleUrl);
		}
		if (this.ended) return;
		const source = ctx.createMediaStreamSource(mic);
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
		void this.keepScreenOn();
		this.connect();
	}

	private watchVisibility() {
		if (typeof document === 'undefined' || this.onVisibilityChange) return;
		this.onVisibilityChange = () => {
			if (this.ended || document.visibilityState !== 'visible') return;
			if (this.ctx?.state === 'suspended') {
				void this.ctx.resume().catch(() => undefined);
			}
			void this.keepScreenOn();
		};
		document.addEventListener('visibilitychange', this.onVisibilityChange);
	}

	private connect() {
		if (this.ended) return;
		const ws = new WebSocket(this.url);
		ws.binaryType = 'arraybuffer';
		this.ws = ws;
		ws.onopen = () => ws.send(JSON.stringify({ type: 'start', ...this.start }));
		ws.onmessage = (event) => {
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
		ws.onclose = () => this.finish('连接已断开');
		ws.onerror = () => this.finish('连不上实时语音服务，请检查网络后重试');
	}

	private handle(event: LiveServerEvent) {
		switch (event.type) {
			case 'ready':
			case 'resumed':
				this.setStatus(this.sources.size ? 'speaking' : 'listening');
				break;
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
		if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(payload));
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
		if (this.onVisibilityChange && typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', this.onVisibilityChange);
			this.onVisibilityChange = null;
		}
		this.stopPlayback();
		this.stopCamera();
		this.captureNode?.port.close();
		this.captureNode?.disconnect();
		this.outputAnalyser?.disconnect();
		this.outputAnalyser = null;
		this.outputMeterBuf = null;
		this.mic?.getTracks().forEach((track) => track.stop());
		void this.ctx?.close().catch(() => undefined);
		const lock = this.wakeLock;
		this.wakeLock = null;
		void lock?.release().catch(() => undefined);
		if (this.ws && this.ws.readyState <= WebSocket.OPEN) this.ws.close();
		this.callbacks.onStatus('ended');
		this.callbacks.onEnded(reason);
	}
}
