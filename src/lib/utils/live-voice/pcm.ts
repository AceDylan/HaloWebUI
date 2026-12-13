// 实时语音的 PCM 换算：麦克风（浏览器采样率，通常 48k）→ 16k PCM16 发给 Gemini Live；
// Gemini 回来的 24k PCM16 → Float32 交给 Web Audio 播放。

export const INPUT_RATE = 16000;
export const OUTPUT_RATE = 24000;
// 100ms 一帧：延迟够低，帧数又不至于太碎。
export const FRAME_SAMPLES = INPUT_RATE / 10;

/** Float32 [-1,1] 降采样成 16 位整数（区间平均，顺带滤掉高频）。 */
export function downsampleToInt16(input: Float32Array, inRate: number, outRate = INPUT_RATE): Int16Array {
	if (inRate <= outRate) {
		return floatToInt16(input);
	}
	const ratio = inRate / outRate;
	const length = Math.floor(input.length / ratio);
	const out = new Int16Array(length);
	for (let i = 0; i < length; i++) {
		const start = Math.floor(i * ratio);
		const end = Math.min(input.length, Math.floor((i + 1) * ratio));
		let sum = 0;
		for (let j = start; j < end; j++) sum += input[j];
		out[i] = toInt16(sum / Math.max(1, end - start));
	}
	return out;
}

export function floatToInt16(input: Float32Array): Int16Array {
	const out = new Int16Array(input.length);
	for (let i = 0; i < input.length; i++) out[i] = toInt16(input[i]);
	return out;
}

function toInt16(value: number): number {
	const v = Math.max(-1, Math.min(1, value));
	return v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
}

/** 小端 PCM16 字节 → Float32；奇数长度丢掉最后一个字节。 */
export function int16BytesToFloat32(bytes: ArrayBuffer): Float32Array {
	const view = new DataView(bytes);
	const count = Math.floor(bytes.byteLength / 2);
	const out = new Float32Array(count);
	for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true) / 0x8000;
	return out;
}

/** 0–1 的音量（RMS，放大后截断），只用来画界面。 */
export function level(samples: Float32Array | Int16Array): number {
	if (!samples.length) return 0;
	const scale = samples instanceof Int16Array ? 1 / 0x8000 : 1;
	let sum = 0;
	for (let i = 0; i < samples.length; i++) {
		const v = samples[i] * scale;
		sum += v * v;
	}
	return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}

// AudioWorklet 里跑的采集器：攒满 100ms 就把 16k PCM16 交回主线程（转移所有权，不复制）。
// 降采样逻辑和上面的 downsampleToInt16 一致，worklet 里不能 import，只好再写一遍。
export const CAPTURE_WORKLET = `
class HaloLiveCapture extends AudioWorkletProcessor {
	constructor() {
		super();
		this.ratio = sampleRate / ${INPUT_RATE};
		this.buffer = new Int16Array(${FRAME_SAMPLES});
		this.filled = 0;
		this.carry = [];
	}
	process(inputs) {
		const channel = inputs[0] && inputs[0][0];
		if (!channel) return true;
		const samples = this.carry.length ? Float32Array.from([...this.carry, ...channel]) : channel;
		const ratio = Math.max(1, this.ratio);
		const count = Math.floor(samples.length / ratio);
		for (let i = 0; i < count; i++) {
			const start = Math.floor(i * ratio);
			const end = Math.floor((i + 1) * ratio);
			let sum = 0;
			for (let j = start; j < end; j++) sum += samples[j];
			const v = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
			this.buffer[this.filled++] = v < 0 ? v * 0x8000 : v * 0x7fff;
			if (this.filled === this.buffer.length) {
				this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
				this.buffer = new Int16Array(${FRAME_SAMPLES});
				this.filled = 0;
			}
		}
		this.carry = Array.from(samples.subarray(Math.floor(count * ratio)));
		return true;
	}
}
registerProcessor('halo-live-capture', HaloLiveCapture);
`;
