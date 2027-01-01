/** The sounds of 星港, made on the spot: no files, quiet, and off with one switch. */
type Voice = { wave: OscillatorType; from: number; to: number; time: number; gain: number; noise?: number; steps?: number[]; /** slides through these instead of jumping */ bend?: number[] };

const voices: Record<string, Voice> = {
	tap: { wave: 'triangle', from: 620, to: 780, time: 0.06, gain: 0.16 },
	no: { wave: 'square', from: 200, to: 130, time: 0.14, gain: 0.08 },
	hit: { wave: 'square', from: 320, to: 170, time: 0.045, gain: 0.035 },
	kill: { wave: 'triangle', from: 520, to: 140, time: 0.09, gain: 0.07 },
	boom: { wave: 'sawtooth', from: 150, to: 40, time: 0.32, gain: 0.1, noise: 0.22 },
	zap: { wave: 'sawtooth', from: 1500, to: 240, time: 0.13, gain: 0.05, noise: 0.05 },
	shoot: { wave: 'triangle', from: 880, to: 520, time: 0.05, gain: 0.03 },
	gem: { wave: 'sine', from: 980, to: 1320, time: 0.06, gain: 0.05 },
	coin: { wave: 'square', from: 990, to: 1480, time: 0.1, gain: 0.05 },
	level: { wave: 'triangle', from: 523, to: 0, time: 0.34, gain: 0.14, steps: [523, 659, 784, 1047] },
	chest: { wave: 'triangle', from: 392, to: 0, time: 0.5, gain: 0.15, steps: [392, 523, 659, 784, 1047, 1319] },
	hurt: { wave: 'sawtooth', from: 240, to: 80, time: 0.2, gain: 0.13, noise: 0.08 },
	boss: { wave: 'sawtooth', from: 90, to: 60, time: 0.8, gain: 0.16, steps: [98, 92, 98, 73] },
	ult: { wave: 'triangle', from: 330, to: 0, time: 0.4, gain: 0.16, steps: [330, 494, 659, 988], noise: 0.1 },
	win: { wave: 'triangle', from: 523, to: 0, time: 0.9, gain: 0.17, steps: [523, 659, 784, 1047, 784, 1047, 1319] },
	lose: { wave: 'triangle', from: 392, to: 0, time: 0.7, gain: 0.14, steps: [392, 349, 311, 262] },
	cast: { wave: 'sine', from: 260, to: 720, time: 0.26, gain: 0.08, noise: 0.05 },
	splash: { wave: 'sine', from: 420, to: 120, time: 0.24, gain: 0.08, noise: 0.16 },
	nibble: { wave: 'sine', from: 540, to: 430, time: 0.08, gain: 0.12 },
	bite: { wave: 'square', from: 880, to: 0, time: 0.2, gain: 0.11, steps: [880, 1175] },
	reel: { wave: 'square', from: 190, to: 210, time: 0.02, gain: 0.03 },
	match: { wave: 'triangle', from: 659, to: 0, time: 0.24, gain: 0.13, steps: [659, 880, 1175] },
	snap: { wave: 'triangle', from: 440, to: 880, time: 0.09, gain: 0.15 },
	// sounds for a finished task (wear.ts)
	drop: { wave: 'sine', from: 0, to: 0, time: 0.34, gain: 0.3, bend: [420, 1250, 980, 1500] },
	bell: { wave: 'sine', from: 1568, to: 0, time: 1.3, gain: 0.2, steps: [1568, 2093, 1760, 2637, 2093] },
	box: { wave: 'triangle', from: 784, to: 0, time: 1.5, gain: 0.2, steps: [784, 1047, 1319, 1175, 1047, 1319, 1568, 1568] },
	meow: { wave: 'sawtooth', from: 0, to: 0, time: 0.52, gain: 0.1, bend: [430, 760, 820, 640, 380] }
};

export type SoundName = keyof typeof voices;

/** how close together the same sound may come */
const GAP_MS = 45;
const last: Record<string, number> = {};
let ctx: AudioContext | null = null;
let muted = false;
let hiss: AudioBuffer | null = null;

export const setMuted = (value: boolean) => (muted = value);

/** `always`: not a game's sound, so the switch of the games does not hold it back. */
export function play(name: string, pitch = 1, always = false) {
	const voice = voices[name];
	if ((muted && !always) || !voice || typeof AudioContext === 'undefined') return;
	const now = Date.now();
	if (now - (last[name] ?? 0) < GAP_MS) return;
	last[name] = now;
	try {
		ctx ??= new AudioContext();
		if (ctx.state === 'suspended') void ctx.resume();
		const t = ctx.currentTime;
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.type = voice.wave;
		if (voice.steps) {
			voice.steps.forEach((f, i) => osc.frequency.setValueAtTime(f * pitch, t + (i / voice.steps!.length) * voice.time));
		} else if (voice.bend) {
			osc.frequency.setValueAtTime(voice.bend[0] * pitch, t);
			voice.bend.slice(1).forEach((f, i) => osc.frequency.linearRampToValueAtTime(f * pitch, t + ((i + 1) / (voice.bend!.length - 1)) * voice.time));
		} else {
			osc.frequency.setValueAtTime(voice.from * pitch, t);
			osc.frequency.exponentialRampToValueAtTime(Math.max(20, voice.to * pitch), t + voice.time);
		}
		gain.gain.setValueAtTime(voice.gain, t);
		gain.gain.exponentialRampToValueAtTime(0.0008, t + voice.time + 0.08);
		osc.connect(gain).connect(ctx.destination);
		osc.start(t);
		osc.stop(t + voice.time + 0.1);
		if (voice.noise) {
			if (!hiss) {
				hiss = ctx.createBuffer(1, ctx.sampleRate * 0.4, ctx.sampleRate);
				const data = hiss.getChannelData(0);
				for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
			}
			const src = ctx.createBufferSource();
			const cut = ctx.createBiquadFilter();
			const vol = ctx.createGain();
			src.buffer = hiss;
			cut.type = 'lowpass';
			cut.frequency.value = 1400;
			vol.gain.setValueAtTime(voice.noise, t);
			vol.gain.exponentialRampToValueAtTime(0.0008, t + voice.time + 0.05);
			src.connect(cut).connect(vol).connect(ctx.destination);
			src.start(t);
			src.stop(t + voice.time + 0.1);
		}
	} catch {
		// No sound card, or the browser wants a tap first.
	}
}

/** A short buzz on a phone. */
export function buzz(ms: number | number[]) {
	if (muted) return;
	try {
		navigator.vibrate?.(ms);
	} catch {
		// Not on this device.
	}
}

export function closeSound() {
	void ctx?.close().catch(() => {});
	ctx = null;
	hiss = null;
}
