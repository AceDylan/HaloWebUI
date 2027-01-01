// Unit tests for 玩法融入正事第四批 (#379-#383, #385):
// 星际外卖、随船探险、任务验收宾果、图词连连看、精答情报官、交叉复核战绩.
import { beforeEach, describe, expect, it } from 'vitest';
import { emptySave } from './save';
import { modules } from './voyage-data';
import {
	buildTakeoutOrder,
	collectedSpecialties,
	getPackedTakeout,
	isTakeoutSettled,
	larderFishFor,
	packTakeoutOrder,
	pendingTakeoutCount,
	settleTakeoutInSave
} from './takeout-data';
import {
	boldChanceOf,
	expeditionNodesOf,
	isNodeResolved,
	playerShipReport,
	resolveExpeditionInSave
} from './expedition';
import {
	buildBingoCards,
	buildBingoFollowup,
	claimBingoReward,
	getPickedSuggestions,
	rememberPickedSuggestions,
	splitPromptRequirements,
	summarizeBingo
} from './bingo';
import {
	claimPromptMatchReward,
	dealMatchRound,
	extractPromptClue,
	usableMatchImages
} from './prompt-match';
import {
	analyzeAnswerCitations,
	buildIntelFollowup,
	claimIntelReward,
	evaluateIntel,
	intelProfileOf,
	MAX_INTEL_PICKS,
	toggleIntelPick
} from './intel-officer';
import {
	detectCrossReview,
	recordReviewVerdict,
	reviewRated,
	reviewStatsOf,
	totalCrossReviews
} from './review-score';
import { beaconsFromAnswerRun } from './beacon-map';
import type { GalleryImage } from '$lib/utils/image-studio-storage';

const memStorage = () => {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => {
			map.set(k, v);
		},
		removeItem: (k: string) => {
			map.delete(k);
		},
		clear: () => map.clear()
	};
};

beforeEach(() => {
	(globalThis as unknown as { localStorage: ReturnType<typeof memStorage> }).localStorage = memStorage();
	(globalThis as unknown as { sessionStorage: ReturnType<typeof memStorage> }).sessionStorage = memStorage();
});

describe('#379 takeout-data: 星际外卖订单与特产结算', () => {
	it('builds deterministic order for running pilot, packs with larder fish, settles specialty once', () => {
		const s = emptySave();
		s.n['fish.bluefin'] = 3;
		s.n['cargo.sent'] = 20;
		const order = buildTakeoutOrder(s, { runId: 'run-tk-1', agent: 'codex', day: '2027-01-01' });
		expect(order).not.toBeNull();
		expect(order!.who).toBe(1);
		expect(larderFishFor(s, order!)).toBe('bluefin');
		expect(pendingTakeoutCount(s, [{ run_id: 'run-tk-1', agent: 'codex' }])).toBe(1);

		const res = packTakeoutOrder(s, order!, 'risky', 'larder', (fn) => fn(s));
		expect(res.ok).toBe(true);
		expect(s.n['eat.bluefin']).toBe(1);
		expect(getPackedTakeout('run-tk-1')?.route).toBe('risky');
		expect(pendingTakeoutCount(s, [{ run_id: 'run-tk-1', agent: 'codex' }])).toBe(0);

		const settled = settleTakeoutInSave(s, res.packed!, { hasCargoLines: true });
		expect(settled).not.toBeNull();
		expect(settled!.coins).toBeGreaterThan(0);
		expect(settled!.newSpecialty).toBe(true);
		expect(isTakeoutSettled(s, 'run-tk-1')).toBe(true);
		expect(collectedSpecialties(s).length).toBe(1);
		expect(s.n['heart.1']).toBeGreaterThanOrEqual(1);

		// Settling again is a no-op
		expect(settleTakeoutInSave(s, res.packed!)).toBeNull();
	});
});

describe('#380 expedition: 随船探险与机库联动', () => {
	it('unlocks encounters by real steps, scales bold chance with ship stats, and deduplicates rewards', () => {
		const s = emptySave();
		expect(expeditionNodesOf('run-exp-1', 2)).toEqual([]);
		const nodes = expeditionNodesOf('run-exp-1', 35);
		expect(nodes.length).toBe(3); // legs 0, 1, 2

		const report = playerShipReport(s);
		expect(report.rating).toBe(0);
		const chance = boldChanceOf(nodes[0], report);
		expect(chance).toBeGreaterThanOrEqual(0.48);
		expect(chance).toBeLessThanOrEqual(0.92);
		const strong = emptySave();
		for (const m of modules) strong.n[`mod.${m.id}`] = m.max;
		expect(boldChanceOf(nodes[0], playerShipReport(strong))).toBeCloseTo(0.92);

		const out = resolveExpeditionInSave(s, 'run-exp-1', nodes[0], 'safe', 0);
		expect(out).not.toBeNull();
		expect(out!.coins).toBeGreaterThan(0);
		expect(isNodeResolved(s, nodes[0].id)).toBe(true);
		const coinsAfterFirst = s.n['coin.in'];
		// Second resolve on same node does not double-pay
		resolveExpeditionInSave(s, 'run-exp-1', nodes[0], 'bold', 0);
		expect(s.n['coin.in']).toBe(coinsAfterFirst);
	});
});

describe('#381 bingo: 任务验收宾果拆卡、证据匹配与平等奖励', () => {
	it('prefers remembered suggestion titles and splits multi-clause prompts cleanly', () => {
		rememberPickedSuggestions('chat-1', '做建议清单第 1、2 条', ['随船探险', '图词连连看'], true);
		const draft = getPickedSuggestions('chat-1', { prompt: '/codex 做建议清单第 1、2 条' });
		// another task of the same chat does not get them
		expect(getPickedSuggestions('chat-1', { prompt: '看看日志' })).toBeNull();
		expect(getPickedSuggestions('chat-1', { startedAt: Date.now() / 1000 + 5 })?.titles).toHaveLength(2);
		expect(getPickedSuggestions('chat-1', { startedAt: Date.now() / 1000 - 3600 })).toBeNull();
		expect(draft?.titles).toEqual(['随船探险', '图词连连看']);
		expect(draft?.release).toBe(true);

		const fromSuggestions = buildBingoCards({
			runId: 'run-b1',
			pickedTitles: draft!.titles,
			release: true,
			reportText: '已完成随船探险模块，所有单测通过；尚未上线。'
		});
		expect(fromSuggestions.map((c) => c.title)).toEqual(['随船探险', '图词连连看', '按发布流程上线']);
		expect(fromSuggestions[0].autoReady).toBe(true);
		expect(fromSuggestions[0].evidence).toContain('随船探险');

		const fromPrompt = splitPromptRequirements('把页面改成动画风，适配折叠屏，加一个关闭开关，按发布流程做');
		expect(fromPrompt.length).toBeGreaterThanOrEqual(4);
		expect(fromPrompt.some((c) => c.title === '折叠屏适配')).toBe(true);
		expect(fromPrompt.some((c) => c.title === '按发布流程上线')).toBe(true);

		// only what can be ticked off: no small talk, no questions, no notices of the app
		const titles = (text: string) => splitPromptRequirements(text).map((c) => c.title);
		expect(titles('近期上线了一些模块 你看看还有哪些可以做成游戏的 梳理一下 然后可以直接做第七批 推送到开发分支即可')).toEqual(['做第七批', '推送至开发分支']);
		expect(titles('开发分支改了很多 你看看合入主干 有问题你直接修复\n按发布流程做')).toEqual(['合入主干', '有问题你直接修复', '按发布流程上线']);
		expect(titles('/offiagy 改 做的太丑了 你从审美上优化 按发布流程做')).toEqual(['你从审美上优化', '按发布流程上线']);
		for (const relay of ['/offiagy 接手 20261231-225337-98305ec8', '[后台任务完成通知] codex 运行 20261231 已结束，状态：success', '回答你的问题：\n1. 下一步怎么处理？\n   → A. 满意，按发布流程做'])
			expect(titles(relay)).toEqual([]);
	});

	it('rewards catching gaps equally and builds follow-up text without auto-sending', () => {
		const s = emptySave();
		const cards = buildBingoCards({
			runId: 'run-b2',
			pickedTitles: ['随船探险', '折叠屏适配']
		});
		cards[0].verdict = 'pass';
		cards[1].verdict = 'fail';
		const sum = summarizeBingo(cards);
		expect(sum.allChecked).toBe(true);
		expect(sum.failed).toBe(1);

		const followup = buildBingoFollowup(cards);
		expect(followup).toContain('折叠屏适配');
		expect(followup).toContain('未做到');

		const paid = claimBingoReward(s, 'run-b2', cards);
		expect(paid).toBeGreaterThan(0);
		expect(s.n['bingo.caught']).toBe(1);
		// No double claim
		expect(claimBingoReward(s, 'run-b2', cards)).toBe(0);
	});
});

describe('#382 prompt-match: 长模板提示词提炼与三模式组局', () => {
	const mkImg = (id: string, prompt: string, title = '', album = ''): GalleryImage =>
		({
			id,
			url: `/img/${id}.png`,
			prompt,
			title,
			album,
			model: 'gpt-image',
			size: '1024x1024',
			createdAt: 1700000000
		}) as GalleryImage;

	it('strips identical long infographic boilerplate prefixes so clues stay distinct', () => {
		const tpl =
			'请把下面的内容画成一张手绘信息图，画风和画幅都根据内容自动决定。\n\n画幅（按内容自动选择）：横版 3:2，禁止水印。\n\n内容：\n';
		const imgs = [
			mkImg('1', `${tpl}# Agent与Harness区别\nAgent负责决策，Harness负责执行`, '', 'info'),
			mkImg('2', `${tpl}# JEV适配建议\n优先用于固定候选归类和重排`, '', 'info'),
			mkImg('3', `${tpl}# 模型选型对比\n复杂编程优先Sol，批处理选Luna`, '', 'info')
		];

		const usable = usableMatchImages(imgs);
		expect(usable.length).toBe(3);
		expect(extractPromptClue(imgs[0])).toContain('Agent与Harness区别');
		expect(usable[0].clue).toContain('Agent与Harness区别');
		expect(usable[1].clue).toContain('JEV适配建议');
		expect(usable[2].clue).toContain('模型选型对比');
		expect(usable[0].clue).not.toContain('请把下面的内容画成一张');

		for (const mode of ['pair', 'cloze', 'crop'] as const) {
			const round = dealMatchRound(imgs, mode, 42);
			expect(round).not.toBeNull();
			expect(round!.cards.length).toBe(3);
			if (mode === 'cloze') {
				expect(round!.clozeOptions).toContain(round!.cards[round!.targetIdx].keyword);
			}
		}

		const s = emptySave();
		expect(claimPromptMatchReward(s, 'pm-42-pair', true)).toBeGreaterThan(0);
		expect(s.n['pmatch.wins']).toBe(1);
		expect(claimPromptMatchReward(s, 'pm-42-pair', true)).toBe(0);
	});
});

describe('#383 intel-officer: 精答情报官标记、引用揭晓、候选信标与档案', () => {
	it('caps picks at 3, evaluates citations & multi-source corroboration, builds followup & profile', () => {
		let picks = toggleIntelPick([], { url: 'https://docs.a.dev', title: '官方文档' }, 'official');
		picks = toggleIntelPick(picks, { url: 'https://blog.b.dev', title: '深度评测' }, 'focus');
		picks = toggleIntelPick(picks, { url: 'https://rumor.c.dev', title: '论坛传闻' }, 'suspect');
		// 4th distinct URL is ignored when already at 3
		const capped = toggleIntelPick(picks, { url: 'https://extra.d.dev', title: '第四条' }, 'focus');
		expect(capped.length).toBe(MAX_INTEL_PICKS);

		const answer = '官方版本已发布 [1][2]。但是某些社区传闻存在争议 [3]。代码块里 `[99]` 不算引用。';
		const cit = analyzeAnswerCitations(answer);
		expect(cit.counts.get(1)).toBe(1);
		expect(cit.counts.get(99)).toBeUndefined();
		expect(cit.multiSourceClaims).toBe(1);

		const evalRes = evaluateIntel(
			picks,
			[
				{ n: 1, url: 'https://docs.a.dev', title: '官方文档' },
				{ n: 2, url: 'https://other.dev', title: '另一来源' },
				{ n: 3, url: 'https://rumor.c.dev', title: '论坛传闻' },
				{ n: 4, url: 'https://blog.b.dev', title: '深度评测' }
			],
			answer
		);
		expect(evalRes.citedPickCount).toBe(2);
		expect(evalRes.missedImportant.map((m) => m.url)).toEqual(['https://blog.b.dev']);
		expect(evalRes.suspectPicks.length).toBe(1);

		const followup = buildIntelFollowup(evalRes);
		expect(followup).toContain('论坛传闻');
		expect(followup).toContain('深度评测');

		const s = emptySave();
		expect(claimIntelReward(s, 'ans:r1', evalRes)).toBeGreaterThan(0);
		expect(claimIntelReward(s, 'ans:r1', evalRes)).toBe(0);
		const profile = intelProfileOf(s);
		expect(profile.runs).toBe(1);
		expect(profile.picks).toBe(3);
		expect(profile.hits).toBe(2);
		expect(profile.hitRate).toBe(67);
	});

	it('lights up live search candidates in BeaconRadar before final research sources arrive', () => {
		const nodes = beaconsFromAnswerRun(
			{
				status: 'researching',
				research: {
					status: 'running',
					queries: ['Svelte 5'],
					sources: [],
					candidates: [{ url: 'https://svelte.dev/docs', title: 'Svelte Docs', snippet: 'Runes guide' }]
				}
			},
			true
		);
		expect(nodes.some((n) => n.kind === 'source' && n.url === 'https://svelte.dev/docs' && n.state === 'lit')).toBe(
			true
		);
	});
});

describe('#385 review-score: 交叉复核船员挑刺战绩', () => {
	it('detects cross-review reports, records one-tap ratings once, and summarizes leaderboard', () => {
		const info = detectCrossReview({
			reviewerAgent: 'offiagy',
			reportText: '**原方案共 5 项**：🟢 值得直接做 0 项 · 🟡 建议调整 3 项',
			promptText: '复核 codex 运行 20270101-154010-4289e96f 的报告'
		});
		expect(info).toEqual({ reviewerWho: 2, authorWho: 1 });

		// Normal non-review report returns null
		expect(
			detectCrossReview({
				reviewerAgent: 'officlaude',
				reportText: 'RESULT:\n完成了页面优化',
				promptText: '把首页字体调大一点'
			})
		).toBeNull();

		const s = emptySave();
		const paid = recordReviewVerdict(s, 'run-xrev-1', info!, 'hit');
		expect(paid).toBeGreaterThan(0);
		expect(reviewRated(s, 'run-xrev-1')).toBe(true);
		expect(recordReviewVerdict(s, 'run-xrev-1', info!, 'nit')).toBe(0);

		const board = reviewStatsOf(s);
		expect(totalCrossReviews(s)).toBe(1);
		expect(board.find((r) => r.who === 2)?.hit).toBe(1);
		expect(board.find((r) => r.who === 1)?.caughtOnMe).toBe(1);
	});
});
