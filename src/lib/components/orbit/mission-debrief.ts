/**
 * 远征结案授勋台 (MissionDebrief — Batch 7):
 * Evaluates a completed Agent Team delivery (`ConclusionPage.svelte`) into a transparent
 * S/A/B/C mission grade with fact-backed achievement badges, lets the user pick a session MVP
 * and copy a next-round follow-up checklist for any unmet items, and awards a one-time debrief perk.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { DEBRIEF_COINS, marked, takePerk } from './perk';
import { add, num } from './save';

export type DebriefGrade = 'S' | 'A' | 'B' | 'C';

export interface DebriefAcceptanceItemLike {
	text?: string | null;
	requirement?: string | null;
	result?: string | null;
	grade?: string | null;
}

export interface DebriefInput {
	teamId: string;
	title?: string;
	phase?: string;
	done: number;
	total: number;
	tookSec?: number | null;
	acceptanceVerdict?: string | null;
	acceptanceItems?: readonly DebriefAcceptanceItemLike[];
	deployStatus?: string | null;
	runners?: readonly string[];
	crewNames?: readonly string[];
}

export interface DebriefBadge {
	key: string;
	label: string;
}

export interface DebriefEvaluation {
	ready: boolean;
	grade: DebriefGrade;
	headline: string;
	completionPct: number;
	badges: DebriefBadge[];
	followups: string[];
	mvpCandidates: string[];
}

export function evaluateMissionDebrief(input: DebriefInput): DebriefEvaluation {
	const total = Math.max(0, Math.round(input.total || 0));
	const done = Math.max(0, Math.min(total || Math.max(0, Math.round(input.done || 0)), Math.round(input.done || 0)));
	const completionPct = total > 0 ? Math.round((done / total) * 100) : input.phase === 'completed' ? 100 : 0;
	const ready =
		input.phase === 'completed' ||
		input.phase === 'stopped' ||
		(total > 0 && done >= total);

	const verdict = (input.acceptanceVerdict || '').toLowerCase();
	const deploy = (input.deployStatus || '').toLowerCase();
	const allDone = total > 0 && done === total;

	let grade: DebriefGrade = 'C';
	if (input.phase === 'completed' && allDone && verdict === 'met' && deploy !== 'failed') {
		grade = 'S';
	} else if (
		(verdict === 'met' || (allDone && !verdict)) &&
		deploy !== 'failed'
	) {
		grade = 'A';
	} else if (completionPct >= 50 && verdict !== 'unmet') {
		grade = 'B';
	} else {
		grade = 'C';
	}

	const badges: DebriefBadge[] = [];
	if (verdict === 'met') badges.push({ key: 'met', label: '验收全达标' });
	if (deploy === 'succeeded') badges.push({ key: 'deployed', label: '已自动上线' });
	if (allDone && badges.length < 3) badges.push({ key: 'clear', label: '全员通关' });
	const uniqueRunners = [...new Set((input.runners ?? []).filter(Boolean))];
	if (uniqueRunners.length >= 2 && badges.length < 3) {
		badges.push({ key: 'multi', label: '多引擎协同' });
	}
	if (
		input.phase === 'completed' &&
		typeof input.tookSec === 'number' &&
		input.tookSec > 0 &&
		input.tookSec <= 600 &&
		badges.length < 3
	) {
		badges.push({ key: 'fast', label: '极速交付' });
	}

	const followups: string[] = [];
	for (const item of input.acceptanceItems ?? []) {
		if (item?.result === 'pass') continue;
		const text = (item?.text || item?.requirement || '').trim();
		if (text) followups.push(text);
	}

	const mvpCandidates = [
		...new Set([...(input.crewNames ?? []), ...uniqueRunners].map((s) => String(s || '').trim()).filter(Boolean))
	].slice(0, 6);

	const headline = !ready
		? '远征仍在进行中，结案后可签收授勋'
		: grade === 'S'
			? '完美结案 · 全项达标交付'
			: grade === 'A'
				? verdict === 'met'
					? '稳健交付 · 验收达标'
					: '任务都做完了 · 没有逐项验收'
				: grade === 'B'
					? '阶段交付 · 仍有可补强项'
					: '需要复盘 · 建议梳理未达标项再出发';

	return {
		ready,
		grade,
		headline,
		completionPct,
		badges,
		followups,
		mvpCandidates
	};
}

export function buildDebriefFollowup(title: string, followups: readonly string[]): string {
	const items = (followups ?? []).map((x) => x.trim()).filter(Boolean);
	if (!items.length) return '';
	const head = title ? `基于「${title}」的结案验收，请接着补齐以下未达标项：` : '基于本次协作结案验收，请接着补齐以下未达标项：';
	return [head, ...items.map((item, idx) => `${idx + 1}. ${item}`)].join('\n');
}

export const debriefRewarded = (s: OrbitSave, teamId: string) => marked(s, 'debrief', teamId);

export function claimDebriefReward(
	s: OrbitSave,
	teamId: string,
	grade: DebriefGrade,
	mvpName = ''
): number {
	if (!teamId) return 0;
	const fresh = !marked(s, 'debrief', teamId);
	const paid = takePerk(s, 'debrief', teamId, DEBRIEF_COINS);
	if (fresh) {
		if (grade === 'S') add(s, 'debrief.s', 1);
		else if (grade === 'A') add(s, 'debrief.a', 1);
		if (mvpName.trim()) add(s, 'debrief.mvp', 1);
	}
	return paid;
}

export function debriefStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.debrief'),
		sCount: num(s, 'debrief.s'),
		aCount: num(s, 'debrief.a'),
		mvpPicks: num(s, 'debrief.mvp')
	};
}
