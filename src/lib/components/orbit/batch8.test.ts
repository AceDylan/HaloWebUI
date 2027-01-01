// Unit tests for 玩法融入正事第八批:
// prep-polish, tool-chain, archive-dig, radio-deck, pilot-license, prompt-deck, plays.
import { describe, expect, it } from 'vitest';
import type { OrbitSave } from '$lib/apis/hermes';
import {
	analyzePrepOutcome,
	analyzePrepProgress,
	claimPrepRating,
	prepRunKey,
	prepStatsOf
} from './prep-polish';
import {
	analyzeToolChain,
	buildToolRetryPrompt,
	claimToolChainReward,
	classifyToolName,
	chainStatsOf
} from './tool-chain';
import {
	analyzeArchivePage,
	archiveDigStatsOf,
	claimArchiveDigReward,
	pickRelicChat
} from './archive-dig';
import {
	buildRadioSummary,
	claimRadioReward,
	formatRadioDuration,
	radioBandOf,
	radioStatsOf,
	signalBarsOf
} from './radio-deck';
import {
	buildLicenseCardCopy,
	claimLicenseReward,
	evaluatePilotLicense,
	licenseRewarded,
	licenseStatsOf,
	monthKeyOf
} from './pilot-license';
import {
	analyzePromptDeck,
	claimDeckReward,
	deckStatsOf,
	drawPromptCard,
	extractPromptVars
} from './prompt-deck';
import {
	CHAIN_COINS,
	DECK_COINS,
	DIGCHAT_COINS,
	LICENSE_COINS,
	PREP_COINS,
	RADIO_COINS
} from './perk';
import { plays } from './plays';

const freshSave = (): OrbitSave => ({ n: {}, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 });

describe('batch 8: prep-polish (剧本与配方打磨台)', () => {
	it('tracks running progress, summarizes review outcome, and calculates acceptance rate', () => {
		const prog = analyzePrepProgress([
			{ key: 'a', label: '分析需求', status: 'done' },
			{ key: 'b', label: '联网查证', status: 'running' },
			{ key: 'c', label: '生成配方', status: 'pending' }
		]);
		expect(prog).toEqual({ done: 1, total: 3, pct: 33, activeLabel: '联网查证' });

		const out = analyzePrepOutcome({
			sources: [{ url: 'https://example.com' }, { url: 'https://svelte.dev' }],
			review: { by: 'Claude', verdict: 'fix', applied: true, issues: ['构图太挤', '光线冲突'] }
		});
		expect(out.badge).toBe('已修 2 处');
		expect(out.summary).toContain('联网查证 2 条资料');
		expect(out.summary).toContain('Claude揪出并修正 2 处');

		const s = freshSave();
		const k1 = prepRunKey({ prompt: 'a' }, 'm1');
		const k2 = prepRunKey({ prompt: 'b' }, 'm1');
		expect(claimPrepRating(s, k1, 'accept')).toBe(PREP_COINS);
		expect(claimPrepRating(s, k1, 'accept')).toBe(0);
		expect(claimPrepRating(s, k2, 'tweak')).toBe(PREP_COINS);
		expect(prepStatsOf(s)).toEqual({
			runs: 2,
			accepted: 1,
			tweaked: 1,
			undone: 0,
			acceptRate: 50
		});
	});
});

describe('batch 8: tool-chain (机舱工具连招仪)', () => {
	it('classifies tool names, builds troubleshooting prompt for failed/interrupted calls, and caps rewards', () => {
		expect(classifyToolName('terminal')).toBe('terminal');
		expect(classifyToolName('read_file')).toBe('file');
		expect(classifyToolName('search_web')).toBe('search');
		expect(classifyToolName('generate_image')).toBe('image');
		expect(classifyToolName('custom_helper')).toBe('other');

		const sum = analyzeToolChain([
			{ name: 'terminal', state: 'done', preview: 'git status' },
			{ name: 'terminal', state: 'error', preview: 'npm test' },
			{ name: 'read_file', state: 'interrupted', preview: 'app.ts' }
		]);
		expect(sum.topKind).toBe('terminal');
		expect(sum.failed).toBe(1);
		expect(sum.interrupted).toBe(1);
		expect(sum.issues).toHaveLength(2);

		const prompt = buildToolRetryPrompt(sum.issues);
		expect(prompt).toContain('[报错] terminal（npm test）');
		expect(prompt).toContain('[中断] read_file（app.ts）');
		expect(buildToolRetryPrompt([])).toBe('');

		const s = freshSave();
		expect(claimToolChainReward(s, 'grp-1', 3, 2)).toBe(CHAIN_COINS);
		expect(claimToolChainReward(s, 'grp-1', 3, 2)).toBe(0);
		expect(chainStatsOf(s)).toEqual({ runs: 1, steps: 3, issues: 2 });
	});
});

describe('batch 8: archive-dig (尘封星库考古台)', () => {
	it('analyzes archive scale/year span, picks distinct relic chat, and records recalls', () => {
		const chats = [
			{ id: 'c1', title: '2026 部署复盘', created_at: Date.UTC(2026, 4, 1) / 1000 },
			{ id: 'c2', title: '2027 星港设计', created_at: Date.UTC(2027, 0, 1) / 1000 }
		];
		const sum = analyzeArchivePage(chats, 1195);
		expect(sum.rankLabel).toBe('传奇深空星库');
		expect(sum.spanLabel).toBe('2026–2027 年归档');

		const first = pickRelicChat(chats, '', 0);
		expect(first?.id).toBe('c1');
		const second = pickRelicChat(chats, 'c1', 0);
		expect(second?.id).toBe('c2');
		expect(pickRelicChat([], '', 0.5)).toBeNull();

		const s = freshSave();
		expect(claimArchiveDigReward(s, 'c1', true)).toBe(DIGCHAT_COINS);
		expect(claimArchiveDigReward(s, 'c1', true)).toBe(0);
		expect(archiveDigStatsOf(s)).toEqual({ runs: 1, recalled: 1 });
	});
});

describe('batch 8: radio-deck (星际无线电对讲舱)', () => {
	it('maps discrete signal bars, radio bands, summary copy, and daily rewards', () => {
		expect(signalBarsOf(0.5, true, true)).toBe(0);
		expect(signalBarsOf(0.5, false, false)).toBe(0);
		expect(signalBarsOf(0.02, false, true)).toBe(1);
		expect(signalBarsOf(0.75, false, true)).toBe(5);

		expect(radioBandOf('listening', false).code).toBe('RX-72.4');
		expect(radioBandOf('listening', true).code).toBe('MUTE');
		expect(radioBandOf('speaking', false).code).toBe('TX-88.0');
		expect(radioBandOf('ended', false).code).toBe('OFF');

		expect(formatRadioDuration(125)).toBe('02:05');
		const copy = buildRadioSummary({
			elapsedSec: 95,
			userLines: 3,
			assistantLines: 3,
			jobsTotal: 2,
			jobsDone: 1
		});
		expect(copy).toContain('01:35');
		expect(copy).toContain('同步派发 Hermes 任务：2 件（已完成 1 件）');

		const s = freshSave();
		expect(claimRadioReward(s, 'sess-1', 3, 2)).toBe(RADIO_COINS);
		expect(claimRadioReward(s, 'sess-1', 3, 2)).toBe(0);
		expect(radioStatsOf(s)).toEqual({ runs: 1, turns: 3, jobs: 2 });
	});
});

describe('batch 8: pilot-license (星舰驾驶执照月报)', () => {
	it('grades 30-day usage into rank levels and enforces strictly once-per-month payout', () => {
		const ev = evaluatePilotLicense({
			messageCount: 250,
			totalTokens: 2_500_000,
			models: [
				{ model: 'm-a', message_count: 180, total_tokens: 2_000_000 },
				{ model: 'm-b', message_count: 70, total_tokens: 500_000 }
			],
			resolveName: (id) => (id === 'm-a' ? 'Hermes Agent' : 'GPT')
		});
		expect(ev.level).toBe(3);
		expect(ev.rankTitle).toBe('深空机长');
		expect(ev.flagshipName).toBe('Hermes Agent');
		expect(ev.flagshipPct).toBe(72);
		expect(ev.lightYears).toBe('25.0');

		const mk = monthKeyOf(new Date(2027, 0, 1));
		expect(mk).toBe('2027-01');
		const card = buildLicenseCardCopy(ev, mk, 250, 2_500_000);
		expect(card).toContain('Lv.3 深空机长');
		expect(card).toContain('2.5M tokens');

		const s = freshSave();
		expect(licenseRewarded(s, mk)).toBe(false);
		expect(claimLicenseReward(s, mk, 3)).toBe(LICENSE_COINS);
		expect(licenseRewarded(s, mk)).toBe(true);
		// Even if day window expires later, own keeps `lic.2027-01` so same month never double-pays
		s.day = {};
		expect(claimLicenseReward(s, mk, 3)).toBe(0);
		expect(licenseStatsOf(s)).toEqual({ months: 1, maxLevel: 3 });
	});
});

describe('batch 8: prompt-deck (指令卡组工坊) & plays registry', () => {
	it('extracts variables, audits deck, draws user or starter cards, and rewards draws', () => {
		expect(extractPromptVars('把 {{主题}} 和 {{主题 | 默认}} 整理给 {{对象}}')).toEqual([
			'主题',
			'对象'
		]);

		const emptyAudit = analyzePromptDeck([]);
		expect(emptyAudit.rankLabel).toBe('空卡槽待装填');
		const starter = drawPromptCard([], '', 0);
		expect(starter.isStarter).toBe(true);

		const prompts = [
			{ id: 'p1', name: '周报提炼', command: '/weekly', content: '整理 {{项目}} 周报', is_active: true, data: { dispatch: 'answer' } },
			{ id: 'p2', name: '翻译校对', command: '/tr', content: '直译并润色', is_active: true }
		];
		const audit = analyzePromptDeck(prompts);
		expect(audit.withVarsCount).toBe(1);
		expect(audit.withDispatchCount).toBe(1);

		const drawn = drawPromptCard(prompts, 'p1', 0);
		expect(drawn.id).toBe('p2');
		expect(drawn.isStarter).toBe(false);

		const s = freshSave();
		expect(claimDeckReward(s, 'p2-2027-01-01')).toBe(DECK_COINS);
		expect(claimDeckReward(s, 'p2-2027-01-01')).toBe(0);
		expect(deckStatsOf(s)).toEqual({ runs: 1, draws: 1 });
	});

	it('registers all 6 batch 8 plays with unique ids', () => {
		const ids = plays.map((p) => p.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const id of [
			'prep-polish',
			'tool-chain',
			'archive-dig',
			'radio-deck',
			'pilot-license',
			'prompt-deck'
		]) {
			expect(ids).toContain(id);
		}
	});
});
