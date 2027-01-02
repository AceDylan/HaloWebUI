import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import type { OrbitCrew, OrbitSave } from '$lib/apis/hermes';
import type { GalleryImage } from '$lib/utils/image-studio-storage';
import {
	answerOrbitApproval,
	offerOrbitApproval,
	orbitApproval,
	orbitPanelOpen,
	releaseOrbitApproval,
	resolveOrbitApproval,
	setOrbitApprovalMinimized
} from './approval-bridge';
import { brew, cards, nearSecretOf, STARTERS } from './alchemy-data';
import { constellations, constellationSign } from './base-data';
import { extractCardsFromArtwork, galleryResonanceOf, hitsResonance } from './alchemy-gallery';
import { rosterOf } from './crew-live';
import { setOut } from './deck-engine';
import { workNightOf } from './diner-data';
import { expeditionNodesOf, nodesSeen, resolveExpeditionInSave, workEncounterOf } from './expedition';
import { speciesOf, weightOf } from './fishing-data';
import { fishingTideOf, tideRadarOf } from './fishing-tide';
import { crewLiveSummaryOf, deckLiveOf, squadLiveOf, towerLiveOf, voyageLiveOf } from './live-boosts';
import { newGame, startFight } from './squad-engine';
import { buildTakeoutOrder, packTakeoutOrder, settleTakeoutsForCrates, takeoutRevision } from './takeout-data';
import { collectWatchItems, runningCaption } from './task-watch';
import { start as startVoyage } from './voyage-engine';

const emptySave = (): OrbitSave => ({
	n: {},
	lo: {},
	own: [],
	day: {},
	pref: {},
	doc: {},
	at: 1
});

describe('approval-bridge: in-place 星港 command approval lifecycle', () => {
	beforeEach(() => {
		orbitPanelOpen.set(false);
		orbitApproval.set(null);
	});

	it('ignores approvals when 星港 is closed, claims and answers when open', () => {
		const cb = vi.fn();
		const req = { request_id: 'req-1', run_id: 'run-1', command: 'git status', choices: ['once', 'deny'] };

		expect(offerOrbitApproval('chat-1', req, cb)).toBe(false);
		expect(get(orbitApproval)).toBeNull();

		orbitPanelOpen.set(true);
		expect(offerOrbitApproval('chat-1', req, cb)).toBe(true);
		expect(get(orbitApproval)?.request.request_id).toBe('req-1');

		// Re-asking the same request refreshes callback while keeping minimized state.
		setOrbitApprovalMinimized(true);
		const cb2 = vi.fn();
		expect(offerOrbitApproval('chat-1', req, cb2)).toBe(true);
		expect(get(orbitApproval)?.minimized).toBe(true);

		// A second concurrent request is declined with null so the backend retries in 2s.
		const cbOther = vi.fn();
		expect(offerOrbitApproval('chat-2', { request_id: 'req-2', command: 'ls' }, cbOther)).toBe(true);
		expect(cbOther).toHaveBeenCalledWith(null);
		expect(get(orbitApproval)?.request.request_id).toBe('req-1');

		// Answering calls the active callback once and clears the store.
		expect(answerOrbitApproval('once')).toBe(true);
		expect(cb2).toHaveBeenCalledWith('once');
		expect(cb).not.toHaveBeenCalled();
		expect(get(orbitApproval)).toBeNull();
		expect(answerOrbitApproval('deny')).toBe(false);
	});

	it('releases unanswered approval on teardown and clears on external resolution', () => {
		orbitPanelOpen.set(true);
		const cb = vi.fn();
		offerOrbitApproval('chat-1', { request_id: 'req-a', run_id: 'run-a', command: 'pwd' }, cb);
		releaseOrbitApproval();
		expect(cb).toHaveBeenCalledWith(null);
		expect(get(orbitApproval)).toBeNull();

		const cb2 = vi.fn();
		offerOrbitApproval('chat-1', { request_id: 'req-b', run_id: 'run-b', command: 'pwd' }, cb2);
		resolveOrbitApproval('other-id', 'run-b');
		expect(get(orbitApproval)?.request.request_id).toBe('req-b');
		resolveOrbitApproval('req-b', 'run-b');
		expect(get(orbitApproval)).toBeNull();
		expect(cb2).not.toHaveBeenCalled();
	});
});

describe('task-watch: steps and quiet detection inside games', () => {
	it('reports completed step count (no fake percentage) and stale quiet minutes', () => {
		const nowSec = 1_800_000_000;
		const items = collectWatchItems(
			[
				{
					run_id: 'run-live',
					agent: 'officlaude',
					chat_id: 'c-1',
					started_at: nowSec - 600,
					updated_at: nowSec - 540,
					step: 24,
					last_activity: '正在跑 **单测**'
				}
			],
			[],
			[],
			nowSec
		);
		expect(items).toHaveLength(1);
		expect(items[0].step).toBe(24);
		expect(items[0].activity).toBe('正在跑 单测');
		expect(items[0].quietMinutes).toBe(9);
		const caption = runningCaption(items[0], nowSec);
		expect(caption).toContain('第 24 步');
		expect(caption).toContain('静默 9 分钟');
		expect(caption).not.toContain('%');
	});
});

describe('fishing-tide: real HaloWebUI work triggers additive fishing tides', () => {
	it('prioritizes meteor (tasks) > aurora (draw/ask/discuss) > storm (gateway) > null', () => {
		expect(fishingTideOf({})).toBeNull();
		expect(
			fishingTideOf({
				runningTasks: 1,
				today: { draw: 2 }
			})?.weather
		).toBe('meteor');
		expect(
			fishingTideOf({
				today: { draw: 1, ask: 1 }
			})?.weather
		).toBe('aurora');
		expect(
			fishingTideOf({
				crewBook: {
					calls: {
						at: 0,
						midnight: 0,
						sources: {},
						today: { 'gpt-chat': { n: 40, bad: 0, gone: 0, ms: 900, tokens: 0, cost: 0 } },
						week: {},
						month: {},
						days: [],
						hours: {},
						latest: {},
						running: [],
						feed: [],
						faults: [],
						served: []
					},
					halo: { today: {}, week: {}, month: {}, rooms: {} },
					offline: ''
				}
			})?.weather
		).toBe('storm');
	});

	it('boosts rare/tide fish weights additively without altering base clear behavior', () => {
		const compass = speciesOf('compass')!; // meteor species in zone 2
		const base = weightOf(compass, { zone: 2, hour: 'day', weather: 'clear', bait: 'worm' });
		const withMeteorTide = weightOf(compass, { zone: 2, hour: 'day', weather: 'clear', bait: 'worm', tide: 'meteor' });
		expect(withMeteorTide).toBeGreaterThan(base * 10);
	});
});

describe('takeout-data: batch crate settlement covers run and later ids without double-claiming', () => {
	beforeEach(() => {
		const store = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => store.set(k, v),
			removeItem: (k: string) => store.delete(k)
		});
	});

	it('settles packed takeout linked to crate.run once across pier and bulk claims', () => {
		const s = emptySave();
		s.n['coin.in'] = 500;
		s.n['fish.bluefin'] = 3;
		const revBefore = get(takeoutRevision);
		const order = buildTakeoutOrder(s, { runId: 'run-followup-2', agent: 'codex' })!;
		const packed = packTakeoutOrder(s, order, 'safe', 'larder', (fn) => fn(s));
		expect(packed.ok).toBe(true);
		expect(get(takeoutRevision)).toBeGreaterThan(revBefore);

		const revAfterPack = get(takeoutRevision);
		const settled = settleTakeoutsForCrates(s, [{ id: 'voyage-root-1', run: 'run-followup-2' }]);
		expect(settled).toHaveLength(1);
		expect(settled[0].coins).toBeGreaterThan(0);
		expect(get(takeoutRevision)).toBeGreaterThan(revAfterPack);

		// Settled inside an edit of the save: that very save knows it, and so does the next device.
		expect(JSON.parse(s.doc['play.takeout'].v)['run-followup-2'].settled).toBe(true);

		// Calling again on the same crate/run never double-pays.
		expect(settleTakeoutsForCrates(s, [{ id: 'voyage-root-1', run: 'run-followup-2' }])).toHaveLength(0);
	});
});

describe('alchemy-gallery: artwork extraction and gallery resonance', () => {
	const owned = cards.filter((c) => STARTERS.includes(c.id) || ['who-0', 'place-0', 'style-0', 'light-0', 'color-3'].includes(c.id));

	it('extracts a brewable recipe matching real artwork cues and album tags', () => {
		const img: GalleryImage = {
			id: 'img-1',
			url: '/img/1.png',
			prompt: '白狐少女站在雨夜霓虹街，水墨画风，霓虹灯光',
			model: 'gpt-image',
			size: '1024x1024',
			createdAt: Date.now(),
			album: 'sword'
		};
		const res = extractCardsFromArtwork(img, owned);
		expect(res.ids.length).toBeGreaterThanOrEqual(3);
		expect(res.pot.who).toBe('who-0');
		expect(res.pot.place).toBe('place-0');
		expect(res.albumName).toBe('仙侠剑客');
	});

	it('derives daily gallery resonance and checks brewed recipe match', () => {
		const images: GalleryImage[] = [
			{ id: '1', url: '/1', prompt: 'a', model: 'm', size: '', createdAt: 100, album: 'sword' },
			{ id: '2', url: '/2', prompt: 'b', model: 'm', size: '', createdAt: 200, album: 'sword' },
			{ id: '3', url: '/3', prompt: 'c', model: 'm', size: '', createdAt: 300, album: 'pets' }
		];
		const resDefault = galleryResonanceOf(images, { draw: 0 });
		expect(resDefault?.albumId).toBe('sword');
		// When the user drew today, resonance follows the newest drawing's album.
		const resToday = galleryResonanceOf(images, { draw: 1 });
		expect(resToday?.albumId).toBe('pets');

		const swordBrew = brew(['who-0', 'place-4', 'style-0']);
		expect(hitsResonance(swordBrew, resDefault)).toBe(true);
	});
});

describe('live-boosts: real crew-live duty flows into Squad, Deck, and Tower with strict caps', () => {
	const makeBook = (): OrbitCrew => ({
		calls: {
			at: 0,
			midnight: 0,
			sources: {},
			today: { 'gpt-chat': { n: 20, bad: 0, gone: 0, ms: 1200, tokens: 0, cost: 0 } },
			week: { 'gpt-chat': { n: 100, bad: 1, gone: 0, ms: 1200, tokens: 0, cost: 0 } },
			month: { 'gpt-chat': { n: 300, bad: 2, gone: 0, ms: 1200, tokens: 0, cost: 0 } },
			days: [],
			hours: {},
			latest: {},
			running: [],
			feed: [],
			faults: [{ kind: 'limit', model: 'gpt-chat', channel: 'ch1', n: 3, status: 429, at: Math.floor(Date.now() / 1000) - 60 }],
			served: ['gpt-chat']
		},
		halo: { today: {}, week: {}, month: {}, rooms: {} },
		offline: ''
	});

	it('computes bounded Squad, Deck, and Tower live boosts and respects daily-mode fairness', () => {
		const now = new Date();
		const book = makeBook();
		const log = [{ id: 'v1', agent: 'officlaude', at: Math.floor(now.getTime() / 1000) - 120 }];
		const list = rosterOf(book, log, {}, [{ agent: 'codex' }], now);

		const sq = squadLiveOf(list, 49);
		expect(sq.palBonus[0]).toBe(0.05); // Claude worked today
		expect(sq.palBonus[1]).toBe(0.08); // Codex busy right now
		expect(sq.startGold).toBe(3); // capped at 3
		expect(sq.coinBonus).toBeCloseTo(0.09, 5);
		expect(newGame(1, 1, sq.startGold).gold).toBe(8);
		const fight = startFight([{ id: 1, who: 0, star: 1, x: 0, y: 0 }], [], 1, [], {}, sq.palBonus);
		const baseFight = startFight([{ id: 1, who: 0, star: 1, x: 0, y: 0 }], [], 1);
		expect(fight.all[0].max).toBeGreaterThan(baseFight.all[0].max);

		const dk = deckLiveOf(list, 0, 'gpt');
		expect(dk.heroHp).toBe(6);
		expect(dk.mateGold).toBe(25);
		const s = emptySave();
		const climb = setOut(s, { hero: 0, mate: 'halo', heat: 0, mode: 'climb', day: '2027-01-02', seed: 1, liveHp: dk.heroHp, liveGold: dk.mateGold });
		const climbPlain = setOut(s, { hero: 0, mate: 'halo', heat: 0, mode: 'climb', day: '2027-01-02', seed: 1 });
		expect(climb.max - climbPlain.max).toBe(6);
		expect(climb.gold - climbPlain.gold).toBe(25);
		// Daily climb ignores live boosts for fair leaderboards.
		const dailyBoosted = setOut(s, { hero: 0, mate: 'halo', heat: 0, mode: 'daily', day: '2027-01-02', seed: 1, liveHp: 6, liveGold: 25 });
		const dailyPlain = setOut(s, { hero: 0, mate: 'halo', heat: 0, mode: 'daily', day: '2027-01-02', seed: 1 });
		expect(dailyBoosted.max).toBe(dailyPlain.max);
		expect(dailyBoosted.gold).toBe(dailyPlain.gold);

		const tw = towerLiveOf(list, book, s, 1);
		expect(tw.energyBonus).toBe(25); // Codex busy
		expect(tw.alert?.kind).toBe('limit');
		expect(tw.alert?.claimed).toBe(false);
		// a line that was put right is no alert any more
		expect(towerLiveOf(list, book, s, 1, () => true).alert).toBeNull();

		const vg = voyageLiveOf(list, 1);
		expect(vg.rateBonus).toBe(0.08);
		expect(vg.hpBonus).toBe(15);
		const baseSetup = {
			mode: 'chapter' as const,
			chapter: 0,
			seed: 42,
			pilot: 1,
			pilotLevel: 3,
			modules: {},
			training: {},
			arsenal: ['bolt' as const],
			mutators: []
		};
		const plainRun = startVoyage(baseSetup);
		const liveRun = startVoyage({ ...baseSetup, liveRate: vg.rateBonus, liveHp: vg.hpBonus });
		expect(liveRun.maxHp - plainRun.maxHp).toBe(15);
		expect(liveRun.stats.fireRate).toBeCloseTo(1.08, 5);
		// Daily voyage ignores live boosts for fair leaderboards.
		const dailyVoyageLive = startVoyage({ ...baseSetup, mode: 'daily', liveRate: 0.08, liveHp: 15 });
		const dailyVoyagePlain = startVoyage({ ...baseSetup, mode: 'daily' });
		expect(dailyVoyageLive.maxHp).toBe(dailyVoyagePlain.maxHp);
		expect(dailyVoyageLive.stats.fireRate).toBe(dailyVoyagePlain.stats.fireRate);

		expect(crewLiveSummaryOf(list, 'codex')).toContain('远征射速 +8%');
		expect(crewLiveSummaryOf(list, 'codex')).toContain('塔防初始能量 +25');
		expect(crewLiveSummaryOf(list, 'gpt')).toContain('星牌同行带 +25 金币');
	});
});

describe('Wave 5 gameplay upgrades: work encounters, themed diner nights, near-secret clues, and tide fish radar', () => {
	it('shapes the newest expedition station from real runner activity while preserving base fallback', () => {
		expect(workEncounterOf('正在跑 vitest 单测')?.title).toBe('靶场校炮');
		expect(workEncounterOf('git push origin feat/x')?.title).toBe('发版跃迁门');
		expect(workEncounterOf('排查报错日志')?.title).toBe('故障抢修舱');
		expect(workEncounterOf('梳理代码架构')?.title).toBe('深空星图库');
		expect(workEncounterOf('用 git 提交')?.title).toBe('发版跃迁门');
		expect(workEncounterOf('Reading src/lib/index.ts')?.title).toBe('深空星图库');
		// a word is not in the middle of another one
		expect(workEncounterOf('a special digital thread')).toBeNull();

		const nodes = expeditionNodesOf('run-w5', 30, '正在跑 vitest 单测');
		expect(nodes.length).toBeGreaterThanOrEqual(2);
		expect(nodes.at(-1)?.title).toBe('靶场校炮');
		expect(nodes.at(-1)?.workFlavor).toBe('测试验证中');
		expect(nodes[0].workFlavor).toBeUndefined();
	});

	it('leaves a stop that is done with as it was met, whatever the work does next', () => {
		const s = emptySave();
		const last = expeditionNodesOf('run-seen', 30, '正在跑 vitest 单测').at(-1)!;
		const out = resolveExpeditionInSave(s, 'run-seen', last, 'safe', 0)!;
		expect(out.title).toBe('靶场校炮');
		expect(out.summary).toContain('记录弹道换津贴');
		const later = nodesSeen(s, 'run-seen', 30, 'git push origin feat/x', { [last.id]: out });
		expect(later.at(-1)?.title).toBe('靶场校炮');
		// one of the usual stops stays usual, too
		const t = emptySave();
		const plain = expeditionNodesOf('run-seen', 30).at(-1)!;
		const met = resolveExpeditionInSave(t, 'run-seen', plain, 'safe', 0)!;
		expect(nodesSeen(t, 'run-seen', 30, 'git push origin feat/x', { [plain.id]: met }).at(-1)?.title).toBe(plain.title);
	});

	it('unlocks themed Diner work nights, detects near Alchemy secrets, and builds Fishing tide radar', () => {
		expect(workNightOf({})).toBeNull();
		expect(workNightOf({ tasksToday: 1 })?.id).toBe('work-ship');
		expect(workNightOf({ drawsToday: 2 })?.id).toBe('work-art');
		expect(workNightOf({ talksToday: 1 })?.id).toBe('work-talk');

		const ownedSet = new Set([...STARTERS, 'place-7']);
		const near = nearSecretOf(['who-2'], ownedSet, []);
		expect(near?.secret.id).toBe('cosmos');
		expect(near?.missingKind).toBe('place');
		expect(near?.missingOwned).toBe(true);
		expect(nearSecretOf(['who-2'], ownedSet, ['secret.cosmos'])).toBeNull();

		const tide = fishingTideOf({ runningTasks: 1 });
		const s = emptySave();
		const openZones = [true, true, true, false, false, false, false, false];
		const radar0 = tideRadarOf(tide, 0, s, openZones);
		expect(radar0.hasExclusiveHere).toBe(false);
		expect(radar0.moveTo?.species.id).toBe('compass');
		expect(radar0.moveTo?.species.zone).toBe(2);

		const radar2 = tideRadarOf(tide, 2, s, openZones);
		expect(radar2.hasExclusiveHere).toBe(true);
		expect(radar2.here[0].species.id).toBe('compass');
		expect(radar2.moveTo).toBeNull();
	});
});

describe('Wave 6: observatory constellation signs cover all constellations', () => {
	it('provides distinct, non-empty signs for every constellation and a safe fallback', () => {
		const seen = new Set<string>();
		for (const c of constellations) {
			const sign = constellationSign(c.id);
			expect(sign.length).toBeGreaterThan(6);
			seen.add(sign);
		}
		expect(seen.size).toBe(constellations.length);
		expect(constellationSign('unknown-id')).toContain('星港');
	});
});
