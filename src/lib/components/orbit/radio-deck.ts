/**
 * 星际无线电对讲舱 (RadioDeck — Batch 8 / #387):
 * Turns `LiveVoice.svelte` into a spacecraft radio-band HUD during live Gemini Voice calls:
 * maps connection status & mic level into discrete 5-bar signal telemetry (zero infinite CSS
 * animations), tracks spoken turns and dispatched Hermes tasks, and creates a copyable call
 * logbook card with daily-capped coins upon wrap-up.
 */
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

export const radioRewarded = (s: OrbitSave, sessionKey: string) => marked(s, 'radio', sessionKey);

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
