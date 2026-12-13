// 实时语音的 PCM 换算：麦克风（浏览器采样率，通常 48k）→ 16k PCM16 发给 Gemini Live；
// Gemini 回来的 24k PCM16 → Float32 交给 Web Audio 播放。

export const INPUT_RATE = 16000;
export const OUTPUT_RATE = 24000;
// 100ms 一帧：延迟够低，帧数又不至于太碎。
export const FRAME_SAMPLES = INPUT_RATE / 10;

/** Float32 [-1,1] 重采样成 16 位整数：降采样用连续分数区间平均（无 44.1k 相位漂移），升采样用线性插值。 */
export function downsampleToInt16(input: Float32Array, inRate: number, outRate = INPUT_RATE): Int16Array {
	if (!input.length || inRate <= 0 || outRate <= 0) return new Int16Array(0);
	if (inRate === outRate) {
		return floatToInt16(input);
	}
	const ratio = inRate / outRate;
	if (ratio < 1) {
		const out: number[] = [];
		let prev = input[0];
		let phase = 0;
		for (let i = 0; i < input.length; i++) {
			const x = input[i];
			while (phase < 1) {
				out.push(toInt16(prev + (x - prev) * phase));
				phase += ratio;
			}
			phase -= 1;
			prev = x;
		}
		return Int16Array.from(out);
	}
	const out = new Int16Array(Math.floor(input.length / ratio));
	let idx = 0;
	let sum = 0;
	let acc = 0;
	for (let i = 0; i < input.length && idx < out.length; i++) {
		const x = input[i];
		const need = ratio - acc;
		if (need > 1 + 1e-9) {
			sum += x;
			acc += 1;
		} else {
			const take = Math.min(1, need);
			out[idx++] = toInt16((sum + x * take) / ratio);
			const rem = Math.max(0, 1 - take);
			sum = x * rem;
			acc = rem;
		}
	}
	return idx === out.length ? out : out.subarray(0, idx);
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
// 连续分数相位累加（降采样区间平均 / 8k 等低采样率线性插值），音频线程零临时数组分配。
export const CAPTURE_WORKLET = `
class HaloLiveCapture extends AudioWorkletProcessor {
	constructor() {
		super();
		this.ratio = sampleRate / ${INPUT_RATE};
		this.buffer = new Int16Array(${FRAME_SAMPLES});
		this.filled = 0;
		this.sum = 0;
		this.acc = 0;
		this.phase = 0;
		this.prev = 0;
		this.hasPrev = false;
	}
	emit(sample) {
		const v = sample < -1 ? -1 : sample > 1 ? 1 : sample;
		this.buffer[this.filled++] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
		if (this.filled === this.buffer.length) {
			this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
			this.buffer = new Int16Array(${FRAME_SAMPLES});
			this.filled = 0;
		}
	}
	process(inputs) {
		const channel = inputs[0] && inputs[0][0];
		if (!channel || !channel.length) return true;
		const ratio = this.ratio;
		if (ratio < 1) {
			for (let i = 0; i < channel.length; i++) {
				const x = channel[i];
				if (!this.hasPrev) {
					this.prev = x;
					this.hasPrev = true;
				}
				while (this.phase < 1) {
					this.emit(this.prev + (x - this.prev) * this.phase);
					this.phase += ratio;
				}
				this.phase -= 1;
				this.prev = x;
			}
			return true;
		}
		for (let i = 0; i < channel.length; i++) {
			const x = channel[i];
			const need = ratio - this.acc;
			if (need > 1 + 1e-9) {
				this.sum += x;
				this.acc += 1;
			} else {
				const take = need > 1 ? 1 : need;
				this.emit((this.sum + x * take) / ratio);
				const rem = 1 - take;
				this.sum = rem > 0 ? x * rem : 0;
				this.acc = rem > 0 ? rem : 0;
			}
		}
		return true;
	}
}
registerProcessor('halo-live-capture', HaloLiveCapture);
`;
