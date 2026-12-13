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

export class LiveVoiceSession {
	private ws: WebSocket | null = null;
	private ctx: AudioContext | null = null;
	private mic: MediaStream | null = null;
	private captureNode: AudioWorkletNode | null = null;
	private sources = new Set<AudioBufferSourceNode>();
	private playAt = 0;
	private camera: MediaStream | null = null;
	private cameraTimer: ReturnType<typeof setInterval> | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private wakeLock: { release: () => Promise<void> } | null = null;
	private status: LiveStatus = 'connecting';
	private ended = false;
	private outputLevel = 0;
	muted = false;

	constructor(
		private url: string,
		private start: { token: string; chat_id: string | null; context: { role: string; content: string }[] },
		private callbacks: LiveCallbacks
	) {}

	async open(): Promise<void> {
		// 必须在点击回调里建 AudioContext，否则手机浏览器不给出声。
		this.ctx = new AudioContext();
		await this.ctx.resume();
		this.mic = await navigator.mediaDevices.getUserMedia({
			audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
		});
		const moduleUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }));
		try {
			await this.ctx.audioWorklet.addModule(moduleUrl);
		} finally {
			URL.revokeObjectURL(moduleUrl);
		}
		const source = this.ctx.createMediaStreamSource(this.mic);
		this.captureNode = new AudioWorkletNode(this.ctx, 'halo-live-capture');
		this.captureNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => this.sendAudio(event.data);
		source.connect(this.captureNode);
		void this.keepScreenOn();
		this.connect();
	}

	private connect() {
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

	private sendAudio(buffer: ArrayBuffer) {
		const input = this.muted ? 0 : level(new Int16Array(buffer));
		this.callbacks.onLevel(input, this.sources.size ? this.outputLevel : 0);
		if (this.muted || this.ws?.readyState !== WebSocket.OPEN) return;
		this.ws.send(buffer);
	}

	private play(bytes: ArrayBuffer) {
		if (!this.ctx || this.ended) return;
		const samples = int16BytesToFloat32(bytes);
		if (!samples.length) return;
		const buffer = this.ctx.createBuffer(1, samples.length, OUTPUT_RATE);
		buffer.copyToChannel(samples, 0);
		const node = this.ctx.createBufferSource();
		node.buffer = buffer;
		node.connect(this.ctx.destination);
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
		if (this.status === 'speaking') this.setStatus('listening');
	}

	setMuted(muted: boolean) {
		this.muted = muted;
		this.mic?.getAudioTracks().forEach((track) => (track.enabled = !muted));
	}

	send(payload: Record<string, unknown>) {
		if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(payload));
	}

	async startCamera(video: HTMLVideoElement, facingMode: 'user' | 'environment'): Promise<void> {
		this.stopCamera();
		this.camera = await navigator.mediaDevices.getUserMedia({
			video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } }
		});
		video.srcObject = this.camera;
		await video.play().catch(() => undefined);
		this.canvas ??= document.createElement('canvas');
		this.cameraTimer = setInterval(() => this.sendFrame(video), CAMERA_FRAME_MS);
	}

	stopCamera() {
		if (this.cameraTimer) clearInterval(this.cameraTimer);
		this.cameraTimer = null;
		this.camera?.getTracks().forEach((track) => track.stop());
		this.camera = null;
	}

	private sendFrame(video: HTMLVideoElement) {
		if (!this.canvas || !video.videoWidth || this.ws?.readyState !== WebSocket.OPEN) return;
		const scale = Math.min(1, CAMERA_MAX_EDGE / Math.max(video.videoWidth, video.videoHeight));
		this.canvas.width = Math.round(video.videoWidth * scale);
		this.canvas.height = Math.round(video.videoHeight * scale);
		this.canvas.getContext('2d')?.drawImage(video, 0, 0, this.canvas.width, this.canvas.height);
		const data = this.canvas.toDataURL('image/jpeg', 0.7).split(',')[1];
		if (data) this.send({ type: 'video', data });
	}

	private async keepScreenOn() {
		// 熄屏后手机会停掉麦克风，通话期间尽量保持亮屏。
		try {
			const nav = navigator as Navigator & {
				wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
			};
			this.wakeLock = (await nav.wakeLock?.request('screen')) ?? null;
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
		this.stopPlayback();
		this.stopCamera();
		this.captureNode?.port.close();
		this.captureNode?.disconnect();
		this.mic?.getTracks().forEach((track) => track.stop());
		void this.ctx?.close().catch(() => undefined);
		void this.wakeLock?.release().catch(() => undefined);
		if (this.ws && this.ws.readyState <= WebSocket.OPEN) this.ws.close();
		this.callbacks.onStatus('ended');
		this.callbacks.onEnded(reason);
	}
}
