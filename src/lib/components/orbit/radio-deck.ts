/**
 * 星际无线电对讲舱 (RadioDeck — Batch 8 / #387):
 * Turns `LiveVoice.svelte` into a spacecraft radio-band HUD during live Gemini Voice calls:
 * maps connection status & mic level into discrete 5-bar signal telemetry (zero infinite CSS
 * animations), tracks spoken turns and dispatched Hermes tasks. After a call long enough there is
 * a tape: rewound once, it says what was settled, what is to be done and what was left open.
 */
import type { CallNote, CallNotes } from '$lib/apis/call-notes';
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, RADIO_COINS, takePerk } from './perk';
import { add, num } from './save';

export type RadioStatus = 'connecting' | 'listening' | 'speaking' | 'reconnecting' | 'ended';

export interface RadioBandInfo {
	code: string;
	label: string;
	tone: 'live' | 'speak' | 'wait' | 'idle';
}

export interface RadioLogInput {
	elapsedSec: number;
	userLines: number;
	assistantLines: number;
	jobsTotal: number;
	jobsDone: number;
}

export function signalBarsOf(level: number, muted: boolean, active: boolean): number {
	if (!active || muted) return 0;
	const clamped = Math.max(0, Math.min(1, Number(level) || 0));
	if (clamped < 0.04) return 1;
	if (clamped < 0.16) return 2;
	if (clamped < 0.35) return 3;
	if (clamped < 0.6) return 4;
	return 5;
}

export function radioBandOf(status: RadioStatus, muted: boolean): RadioBandInfo {
	if (status === 'ended') return { code: 'OFF', label: '通联结束', tone: 'idle' };
	if (status === 'connecting') return { code: 'SYNC', label: '信道握手中', tone: 'wait' };
	if (status === 'reconnecting') return { code: 'RETRY', label: '重连频段中', tone: 'wait' };
	if (status === 'speaking') return { code: 'TX-88.0', label: '对方播报中', tone: 'speak' };
	if (muted) return { code: 'MUTE', label: '静默守听', tone: 'idle' };
	return { code: 'RX-72.4', label: '双工收音中', tone: 'live' };
}

export function formatRadioDuration(sec: number): string {
	const s = Math.max(0, Math.floor(Number(sec) || 0));
	const m = Math.floor(s / 60);
	const rem = s % 60;
	return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function buildRadioSummary(input: RadioLogInput): string {
	const turns = Math.max(input.userLines, input.assistantLines);
	const parts = [
		`【星际无线电通联纪要】`,
		`- 通联时长：${formatRadioDuration(input.elapsedSec)}`,
		`- 对话往来：我方 ${input.userLines} 句 · 助手 ${input.assistantLines} 句（约 ${turns} 轮）`
	];
	if (input.jobsTotal > 0) {
		parts.push(`- 同步派发 Hermes 任务：${input.jobsTotal} 件（已完成 ${input.jobsDone} 件）`);
	}
	return parts.join('\n');
}

/** What the server reads at most (utils/call_notes.py MAX_LINES): of a longer call, its end. */
export const CALL_LINES_MOST = 800;
/** Anything shorter is remembered without notes. */
export const TAPE_MIN_TURNS = 3;
export const TAPE_MIN_CHARS = 60;
export const worthTape = (lines: readonly { role: string; text: string }[]) => {
	const said = lines.filter((line) => line.role === 'user' && line.text.trim());
	return said.length >= TAPE_MIN_TURNS && lines.reduce((sum, line) => sum + line.text.trim().length, 0) >= TAPE_MIN_CHARS;
};

export const TAPE_PARTS: { key: keyof CallNotes; name: string; none: string }[] = [
	{ key: 'agreed', name: '说定了什么', none: '没有说定的事' },
	{ key: 'todo', name: '要做什么', none: '没有要做的事' },
	{ key: 'open', name: '还没说完的', none: '都说完了' }
];

/** The whole tape as Markdown, to take along. */
export const tapeText = (notes: CallNotes, head = '') =>
	[
		...(head ? [head] : []),
		...TAPE_PARTS.filter(({ key }) => notes[key].length).map(({ key, name }) =>
			[`## ${name}`, '', ...notes[key].map((one) => `- ${key === 'todo' ? '[ ] ' : ''}${one.text}`)].join('\n')
		)
	].join('\n\n');

/** What Hermes is asked when things said in a call are handed to it. */
export const callOrder = (todos: readonly CallNote[]) =>
	todos.length === 1
		? `刚才语音通话里说要做这件事，请帮我做：${todos[0].text}`
		: ['刚才语音通话里说要做这几件事，请一件件帮我做：', ...todos.map((one, i) => `${i + 1}. ${one.text}`)].join('\n');

export function claimRadioReward(
	s: OrbitSave,
	sessionKey: string,
	turnsCount: number,
	jobsCount: number
): number {
	if (!sessionKey) return 0;
	const fresh = !marked(s, 'radio', sessionKey);
	const paid = takePerk(s, 'radio', sessionKey, RADIO_COINS);
	if (fresh) {
		add(s, 'radio.turns', Math.max(1, Math.round(turnsCount || 1)));
		if (jobsCount > 0) add(s, 'radio.jobs', Math.round(jobsCount));
	}
	return paid;
}

export function radioStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.radio'),
		turns: num(s, 'radio.turns'),
		jobs: num(s, 'radio.jobs')
	};
}
