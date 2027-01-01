import { existsSync } from 'node:fs';
import { get } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrbitSave, RunnerVoyage } from '$lib/apis/hermes';

vi.mock('$lib/apis/hermes', () => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(async (_: string, s: unknown) => s) }));

import { foeAt, runBlows, runView } from './battle';
import { countVoyages, dexPage, fell, SET_COINS, takeSet } from './dex';
import { haulOf, haulsWaiting, haulWaiting, hauls, takeHauls } from './haul';
import { heroDeeds, heroes, heroFor, pilotArt, portArt, underOf } from './heroes';
import { castOf, playersOf } from './mode-fight';
import { LEG_STEPS } from './orbit';
import { EMPTY_FACTS, furthest, RALLY, rallyBlows, rallyView, replyFacts, replyHits, replyTally, toolKind } from './reply-fight';
import { change, coinsOf, emptySave, num, prefer, save } from './save';
import { dexOf, dress, dressBlow, foeIn, foeKey, modules, nextStyle, styleFor, styleKey, styleOf, styles, thingIn } from './styles';
import { waitsOf } from './waits';

const picture = (name: string) => existsSync(`static/static/port/${name}.webp`);
const plain = (over: Partial<OrbitSave> = {}): OrbitSave => ({ ...emptySave(), ...over });
beforeEach(() => save.set(emptySave()));

describe('the partners', () => {
	it('each have their three poses, a smaller self for 像素街机 and a face', () => {
		const names = heroes.flatMap(({ id }) => [0, 1, 2].flatMap((pose) => [`hero-${id}-${pose}`, `px-hero-${id}-${pose}`]).concat(`hface-${id}`));
		expect(names.filter((name) => !picture(name))).toEqual([]);
		expect([0, 1, 2, 3, 15].map(portArt).filter((name) => !picture(name))).toEqual([]);
	});
	it('stand for the model that works, by what it is and not by where it comes from', () => {
		expect(
			[
				'hermes-agent', 'claude-chat', 'gpt-chat', 'deepseek-chat', 'gemini-chat', 'glm-chat', 'grok-chat', 'kimi-chat', 'mistral-chat', 'qwen3-max', 'MiniMax-M2',
				'gpt-image-2', 'gemini-3-pro-image', 'modelref::openai::personal::id:13c1::gpt-chat', 'modelref::openai::personal::id:13c1::claude-chat', 'officlaude', 'offiagy', 'codex', 'answer-1b7f', ''
			].map((id) => heroFor(id))
		).toEqual(['hermes', 'claude', 'gpt', 'deepseek', 'gemini', 'glm', 'grok', 'kimi', 'mistral', 'qwen', 'minimax', 'image', 'gemini', 'gpt', 'claude', 'claude', 'agy', 'codex', 'halo', 'halo']);
	});
	it('judge and look things up under names of their own, whatever model does it today', () => {
		expect(['auto-fast', 'gemini-decision', 'BAAI/bge-m3', 'Pro/BAAI/bge-reranker-v2-m3', 'text-embedding-3-large', 'auto-chat', 'gemini-flash', 'gpt-image-2.6-sunburst'].map((id) => heroFor(id))).toEqual(['jev', 'jev', 'index', 'index', 'index', 'halo', 'gemini', 'image']);
	});
	it('are found behind an assistant of one\'s own', () => {
		const models = [{ id: 'asst-tea', info: { base_model_id: 'asst-base' } }, { id: 'asst-base', info: { base_model_id: '13c1.gemini-chat' } }, { id: 'loop', info: { base_model_id: 'loop' } }, { id: 'gpt-chat' }];
		expect(underOf('asst-tea', models)).toBe('13c1.gemini-chat');
		expect(heroFor(underOf('asst-tea', models), '品茶师')).toBe('gemini');
		expect(['gpt-chat', 'loop', 'gone'].map((id) => underOf(id, models))).toEqual(['gpt-chat', 'loop', 'gone']);
	});
	it('come as many as four, whoever speaks among them', () => {
		const five = ['claude', 'gpt', 'gemini', 'grok', 'kimi'].map((model) => ({ model, name: model }));
		expect(playersOf(five).map((one) => one.art)).toEqual(['hero-claude', 'hero-gpt', 'hero-gemini', 'hero-grok']);
		const spoken = playersOf(five.map((one) => ({ ...one, on: one.model === 'kimi' })));
		expect(spoken.map((one) => one.state)).toEqual(['ok', 'ok', 'ok', 'on']);
		expect(spoken[3].art).toBe('hero-kimi');
		// nobody known: the mode's own people, as before
		expect(castOf('discuss', [{ key: 'a', label: 'a', state: 'active' }])[0].art).toBe('squad-8');
	});
	it('have done what the answers by model and the tasks by pilot say', () => {
		const deeds = heroDeeds({ 'claude-chat': 9, 'hermes-agent': 20, 'some-assistant': 2 }, [4, 1, 0]);
		expect(Object.fromEntries(deeds)).toEqual({ claude: 13, hermes: 20, halo: 2, codex: 1 });
	});
});

describe('the worlds a fight can be in', () => {
	it('have all their pictures', () => {
		const names = styles.flatMap((style) => [
			...(style.id === 'space' ? [] : [`bg-${style.id}`]),
			...dexOf(style).map((foe) => foe.art),
			...(['scout', 'forge', 'test', 'ship', 'web', 'other', 'chest', 'shield'] as const).map((kind) => thingIn(style, kind, 'icon-star'))
		]);
		expect(names.filter((name) => !picture(name))).toEqual([]);
	});
	it('are chosen for each kind of work, and go round', () => {
		expect(styleFor(plain(), 'task').id).toBe('space');
		expect(styleFor(plain({ pref: { 'st.task': 'yokai' } }), 'task').id).toBe('yokai');
		expect(styleFor(plain({ pref: { 'st.task': 'gone' } }), 'task').id).toBe('space');
		let id = styles[0].id;
		for (let i = 0; i < styles.length; i++) id = nextStyle(id);
		expect(id).toBe(styles[0].id);
		expect(new Set(modules.map((one) => styleKey(one.id))).size).toBe(modules.length);
	});
	it('tell the same fight with their own foes, words and things', () => {
		const planet = () => 1;
		const pixel = styleOf('pixel');
		const before = runView('r', LEG_STEPS - 1, planet);
		const view = dress(before, pixel);
		expect(view.key).toBe(before.key);
		expect(view.life).toEqual(before.life);
		expect(view.title).toBe(`第 1 层 · ${view.foe.name}`);
		expect(view.foe.art).toMatch(/^foe-pixel-\d$/);
		const [blow] = runBlows('r', LEG_STEPS - 1, LEG_STEPS, planet).map((one) => dressBlow(one, pixel));
		expect(blow).toMatchObject({ icon: 'it-pixel-other', fell: '第 1 层 打赢了' });
		expect(foeIn(pixel, foeAt('r', 3)).boss).toBe(true);
		expect(dress(before, styles[0]).title).toBe(before.title);
	});
});

describe('图鉴', () => {
	const voyage = (id: string, at: number, calls: number): RunnerVoyage => ({ id, agent: 'codex', at, duration_s: 60, tool_calls: calls });
	it('counts a foe beaten in a scene once, in the world it was beaten in', () => {
		change((s) => prefer(s, 'st.chat', 'toon'));
		const view = rallyView('m-once', []);
		fell(view, 'chat');
		fell(view, 'chat');
		expect(num(get(save), foeKey(styleOf('toon'), view.foe))).toBe(1);
		// a task is counted from the log
		fell(rallyView('m-task', []), 'task');
		expect(Object.keys(get(save).n)).toHaveLength(1);
	});
	it('counts the foes of finished tasks from the log, each task once', () => {
		const log = [voyage('a', 100, LEG_STEPS * 4), voyage('b', 200, LEG_STEPS - 1)];
		expect(countVoyages(log)).toBe(true);
		const sum = () => Object.entries(get(save).n).reduce((n, [key, times]) => n + (key.startsWith('foe.') ? times : 0), 0);
		expect(sum()).toBe(4);
		expect(countVoyages(log)).toBe(false);
		// one that began before the last look and ended after it
		expect(countVoyages([...log, { ...voyage('c', 90, LEG_STEPS), duration_s: 900 }])).toBe(true);
		expect(sum()).toBe(5);
	});
	it('pays a whole world once', () => {
		const style = styleOf('quest');
		const s = plain({ n: Object.fromEntries(dexOf(style).map((foe) => [foe.key, 1])) });
		expect(dexPage(s, style)).toMatchObject({ met: 8, full: true, due: true });
		takeSet(s, style);
		takeSet(s, style);
		expect(coinsOf(s)).toBe(SET_COINS);
		expect(dexPage(s, style).due).toBe(false);
	});
});

describe('补给', () => {
	const done = { models: { 'hermes-agent': 300, 'gpt-chat': 20 }, asks: 3, films: 2 };
	it('brings a taste of what was done before, then a piece for each thing done since', () => {
		const s = plain();
		const chat = haulOf('chat')!;
		expect(haulWaiting(s, done, chat)).toBe(5);
		expect(haulsWaiting(s, done)).toBe(5 + 3 + 2);
		takeHauls(s, done);
		expect(haulsWaiting(s, done)).toBe(0);
		expect(coinsOf(s)).toBe(10);
		expect(num(s, 'shrimp.in')).toBe(3);
		expect(num(s, 'shard.in')).toBe(12);
		expect(haulWaiting(s, { ...done, models: { 'hermes-agent': 302, 'gpt-chat': 20 } }, chat)).toBe(2);
		// chats deleted since: nothing, and nothing negative
		expect(haulWaiting(s, { ...done, models: {} }, chat)).toBe(0);
	});
	it('lies with everything else that waits', () => {
		const s = plain();
		const list = waitsOf({ save: s, voyages: [], missions: [], counts: {} as never, rows: [], book: new Map(), weeks: [], albums: [], totals: done, income: 0, now: Date.now() });
		const mine = list.find((one) => one.id === 'hauls');
		expect(mine).toMatchObject({ count: 10, place: 'dex' });
		mine?.take(s);
		expect(haulsWaiting(s, done)).toBe(0);
		expect(hauls.every((kind) => picture(kind.icon) && modules.some((one) => one.id === kind.module))).toBe(true);
	});
});

describe('an answer being written as a fight', () => {
	const call = (name: string, args: string, more = 'done="true"') => `<details type="tool_calls" ${more} id="1" name="${name}" arguments="${args}">\n<summary>x</summary>\n</details>\n`;
	it('reads what it did and what it is at off the message', () => {
		const facts = replyFacts(`<details type="reasoning" done="true" duration="3">\n<summary>想</summary>\n${'想'.repeat(210)}\n</details>\n${call('web_search', '{&quot;query&quot;:&quot;天气&quot;}')}${'写'.repeat(130)}`, [{ action: 'web_search', done: true }]);
		expect(facts).toMatchObject({ thought: 210, body: 130, searches: 1, doing: '在写，已经写了 130 字' });
		expect(facts.tools).toHaveLength(1);
		expect(facts.tools[0]).toMatchObject({ kind: 'web', failed: false });
		expect(replyTally(facts)).toBe('1 个工具 · 想 210 字 · 写 130 字');
		expect(replyFacts('').doing).toBe('在读你的问题');
		// statuses pile up: what was thought over before stays undone behind the answer to it
		const web = (...states: Array<[string, boolean]>) => states.map(([web_search_state, done]) => ({ action: 'web_search', web_search_state, done }));
		const skipped = replyFacts('写'.repeat(20), web(['deciding', false], ['skipped', true]));
		expect([skipped.doing, skipped.searches]).toEqual(['在写，已经写了 20 字', 0]);
		expect(replyFacts('', web(['deciding', false])).doing).toBe('在读你的问题');
		expect(replyFacts('', web(['deciding', false], ['', false])).doing).toBe('在网上找资料');
		const found = replyFacts('写'.repeat(20), web(['deciding', false], ['', false], ['', true]));
		expect([found.doing, found.searches]).toEqual(['在写，已经写了 20 字', 1]);
		expect(replyFacts('', web(['native_pending', true], ['searched', true])).searches).toBe(1);
		expect(replyFacts(`<details type="reasoning" done="false">\n${'想'.repeat(30)}`).doing).toBe('在想，已经想了 30 字');
		expect(replyFacts(call('terminal', '{&quot;command&quot;:&quot;ls&quot;}', 'done="false"')).doing).toBe('在用终端「ls」');
		expect(['read_file', 'patch', 'terminal', 'browser_click', 'image_generate', 'clarify'].map(toolKind)).toEqual(['scout', 'forge', 'test', 'web', 'ship', 'other']);
	});
	it('strikes once for each piece of it and never for the same twice', () => {
		const one = replyFacts('写'.repeat(250));
		expect(replyHits(EMPTY_FACTS, one)).toHaveLength(2);
		expect(replyHits(one, one)).toEqual([]);
		// rewritten shorter: no news, and no news again when it grows back
		const less = furthest(one, replyFacts('写'.repeat(100)));
		expect(replyHits(one, less)).toEqual([]);
		expect(replyHits(less, furthest(less, replyFacts('写'.repeat(250))))).toEqual([]);
	});
	it('fells a foe with the eighth', () => {
		const blows = rallyBlows('m', Array(RALLY - 1).fill('#fff'), [{ tag: '', kind: 'forge' }, { tag: '', kind: 'web' }]);
		expect(blows.map((blow) => blow.fell)).toEqual(['第 1 关 打赢了', undefined]);
		expect(blows[0].before.key).toBe('m:0');
		expect(blows[0].view.key).toBe('m:1');
		expect(blows[1].view.life.filter(Boolean)).toHaveLength(1);
		expect(pilotArt(-1)).toBe('hero-claude');
	});
});
