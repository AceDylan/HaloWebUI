// 音频剪辑: cut, fade, level, and write MP3 or WAV.

export type CutOptions = {
	start: number;
	end: number;
	fadeIn: number;
	fadeOut: number;
	/** bring the loudest point to -1 dB */
	normalize: boolean;
};

/** Peaks for the waveform, 0–1, `count` of them. */
export const peaks = (channel: Float32Array, count: number): number[] => {
	const size = channel.length / count;
	// a few hundred samples of each stretch show its shape
	const step = Math.max(1, Math.floor(size / 400));
	return Array.from({ length: count }, (_, i) => {
		let top = 0;
		const to = Math.min(channel.length, Math.floor((i + 1) * size));
		for (let k = Math.floor(i * size); k < to; k += step) top = Math.max(top, Math.abs(channel[k]));
		return Math.min(1, top);
	});
};

export const cutChannels = (
	channels: Float32Array[],
	rate: number,
	options: CutOptions
): Float32Array[] => {
	const from = Math.max(0, Math.round(options.start * rate));
	const to = Math.min(channels[0].length, Math.round(options.end * rate));
	const out = channels.map((channel) => channel.slice(from, to));
	const length = out[0].length;
	let gain = 1;
	if (options.normalize) {
		let top = 0;
		for (const channel of out) for (const v of channel) top = Math.max(top, Math.abs(v));
		if (top > 0.0001) gain = 10 ** (-1 / 20) / top;
	}
	const fadeIn = Math.min(length, Math.round(options.fadeIn * rate));
	const fadeOut = Math.min(length, Math.round(options.fadeOut * rate));
	for (const channel of out) {
		for (let i = 0; i < length; i++) {
			let g = gain;
			if (i < fadeIn) g *= i / fadeIn;
			if (length - 1 - i < fadeOut) g *= (length - 1 - i) / fadeOut;
			channel[i] *= g;
		}
	}
	return out;
};

const toInt16 = (channel: Float32Array) => {
	const out = new Int16Array(channel.length);
	for (let i = 0; i < channel.length; i++) {
		const v = Math.max(-1, Math.min(1, channel[i]));
		out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
	}
	return out;
};

export const writeWav = (channels: Float32Array[], rate: number): Blob => {
	const data = channels.map(toInt16);
	const frames = data[0].length;
	const block = data.length * 2;
	const buffer = new ArrayBuffer(44 + frames * block);
	const view = new DataView(buffer);
	const word = (at: number, text: string) =>
		[...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
	word(0, 'RIFF');
	view.setUint32(4, 36 + frames * block, true);
	word(8, 'WAVEfmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, data.length, true);
	view.setUint32(24, rate, true);
	view.setUint32(28, rate * block, true);
	view.setUint16(32, block, true);
	view.setUint16(34, 16, true);
	word(36, 'data');
	view.setUint32(40, frames * block, true);
	for (let i = 0, at = 44; i < frames; i++) {
		for (const channel of data) {
			view.setInt16(at, channel[i], true);
			at += 2;
		}
	}
	return new Blob([buffer], { type: 'audio/wav' });
};

/** 192 kbps. Gives the page a turn every so often; `stopped` ends it early (null). */
export const writeMp3 = async (
	channels: Float32Array[],
	rate: number,
	onProgress: (part: number) => void = () => {},
	stopped: () => boolean = () => false
): Promise<Blob | null> => {
	const { Mp3Encoder } = await import('@breezystack/lamejs');
	const data = channels.slice(0, 2).map(toInt16);
	const encoder = new Mp3Encoder(data.length, rate, 192);
	const frame = 1152;
	const parts: Uint8Array[] = [];
	let turn = performance.now();
	for (let at = 0; at < data[0].length; at += frame) {
		const [left, right] = data.map((channel) => channel.subarray(at, at + frame));
		const chunk = right ? encoder.encodeBuffer(left, right) : encoder.encodeBuffer(left);
		if (chunk.length) parts.push(new Uint8Array(chunk));
		if (performance.now() - turn > 40) {
			onProgress(at / data[0].length);
			await new Promise((resolve) => setTimeout(resolve));
			if (stopped()) return null;
			turn = performance.now();
		}
	}
	parts.push(new Uint8Array(encoder.flush()));
	return new Blob(parts as BlobPart[], { type: 'audio/mpeg' });
};

/** "1:23.4" */
export const timeText = (at: number) => {
	const tenths = Math.round(at * 10);
	return `${Math.floor(tenths / 600)}:${String(Math.floor((tenths % 600) / 10)).padStart(2, '0')}.${tenths % 10}`;
};
/** "1:23.4", "83.4" or "1:02:03" → seconds; null when it is none of them. */
export const parseTime = (text: string): number | null => {
	const parts = text.trim().replace(/：/g, ':').split(':');
	if (
		parts.length > 3 ||
		!parts.every((p, i) => (i === parts.length - 1 ? /^\d+(\.\d*)?$/ : /^\d+$/).test(p))
	) {
		return null;
	}
	return parts.reduce((all, part) => all * 60 + Number(part), 0);
};
