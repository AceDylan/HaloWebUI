import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayCalls, ModelCalls, OrbitCrew, RunnerVoyage } from '$lib/apis/hermes';

vi.mock('$lib/apis/hermes', () => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(async (_: string, s: unknown) => s), getOrbitCrew: vi.fn() }));

import { byDuty, crewOf, DUTY_MOST, dutyWaiting, lineOf, liveOf, onDuty, rosterOf, takeDuty, visitorsOf, wellOf, workersOf } from './crew-live';
import { soulsOf } from './gate-data';
import { dayKey } from './rand';
import { change, emptySave, num, save } from './save';
import { get } from 'svelte/store';

const now = new Date(2027, 0, 10, 15, 0);
const at = now.getTime() / 1000;
const cell = (n: number, over: Partial<ModelCalls> = {}): ModelCalls => ({ n, bad: 0, gone: 0, ms: 4000, tokens: n * 100, cost: 0, ...over });
const calls = (over: Partial<GatewayCalls> = {}): GatewayCalls => ({
	at, midnight: at - 15 * 3600, today: {}, week: {}, month: {}, days: [], running: [], latest: {}, hours: {}, sources: {}, feed: [], faults: [], served: [], ...over
});
const book = (over: Partial<GatewayCalls> | null, halo: Partial<OrbitCrew['halo']> = {}): OrbitCrew => ({ calls: over && calls(over), offline: over ? null : '网关没开', halo: { today: {}, week: {}, month: {}, rooms: {}, ...halo } });
const task = (agent: string, ago: number): RunnerVoyage => ({ id: `${agent}${ago}`, agent, at: at - ago, duration_s: 60, tool_calls: 3, title: 't' }) as RunnerVoyage;
beforeEach(() => save.set(emptySave()));

describe('who is on duty', () => {
	const served = ['gpt-chat', 'claude*', 'glm-chat', 'auto-fast'];
	it('goes by what was really called, and by what the gateway has a channel for', () => {
		const list = rosterOf(book({ served, week: { 'gpt-chat': cell(9) }, month: { 'gpt-chat': cell(30), 'grok-chat': cell(4) } }, { week: { 'hermes-agent': 3 }, month: { 'hermes-agent': 3 } }), [task('codex', 3600)], {}, [], now);
		const duty = Object.fromEntries(list.map((one) => [one.hero.id, one.duty]));
		expect(duty).toMatchObject({ gpt: 'duty', hermes: 'duty', codex: 'duty', claude: 'standby', grok: 'standby', glm: 'standby', jev: 'standby', mistral: 'rest', qwen: 'rest', minimax: 'rest', kimi: 'rest' });
		// connected again: awake again
		expect(crewOf('kimi', rosterOf(book({ served: [...served, 'kimi-chat'] }), [], {}, [], now)).duty).toBe('standby');
		expect(byDuty(list)[0].hero.id).not.toBe('mistral');
	});
	it('is busy while a call or a task runs', () => {
		const list = rosterOf(book({ served, running: [{ id: 'r', model: 'claude-chat', upstream: 'claude-opus-5-5', channel: 'c', at, ms: 0, source: 'halo' }] }), [], {}, [{ agent: 'offiagy' }], now);
		expect(['claude', 'agy', 'gpt'].map((id) => crewOf(id as 'gpt', list).duty)).toEqual(['busy', 'busy', 'standby']);
	});
	it('puts nobody to sleep while the gateway cannot be read', () => {
		expect(rosterOf(book(null, { week: { 'gpt-chat': 2 } }), [], {}, [], now).filter((one) => one.duty === 'rest')).toEqual([]);
		expect(rosterOf(null, [], { 'gemini-chat': 4 }, [], now).filter(onDuty).map((one) => one.hero.id)).toEqual(['gemini']);
	});
	it('tells the version behind the name, and adds up several names of one partner', () => {
		const list = rosterOf(
			book({
				week: { 'gemini-chat': cell(10, { ms: 8000 }), 'gemini-flash': cell(30, { ms: 2000, bad: 4, gone: 10 }) },
				latest: { 'gemini-chat': { upstream: 'gemini-4-hydrogen', channel: 'mao', at: 50, ms: 1 }, 'gemini-flash': { upstream: 'gemini-3.5-flash', channel: 'mao', at: 20, ms: 1 } }
			}),
			[], {}, [], now
		);
		const one = crewOf('gemini', list);
		expect(one.last?.upstream).toBe('gemini-4-hydrogen');
		expect(one.calls.week).toMatchObject({ n: 40, ms: 3500 });
		// those the client broke off are nobody's fault
		expect(wellOf(one.calls.week)).toBe(86.7);
	});
	it('tells another name of the answer beside the version sent, and leaves the work where it was', () => {
		const list = rosterOf(
			book({
				week: { 'gpt-image': cell(6), 'hy4-flash-free': cell(2) },
				latest: {
					'gpt-image': { upstream: 'gpt-image-2.6-sunburst', reported: 'gpt-image-2-codex', channel: 'magpie', at: 50, ms: 1 },
					'hy4-flash-free': { upstream: 'deepseek-v4.1-flash', reported: 'hy4-flash-free', channel: 'gugu', at: 20, ms: 1 }
				}
			}),
			[], {}, [], now
		);
		expect(lineOf(crewOf('image', list))).toBe('gpt-image-2.6-sunburst（上游自报 gpt-image-2-codex） · magpie');
		expect(['image', 'codex', 'halo', 'deepseek'].map((id) => crewOf(id as 'gpt', list).calls.week.n)).toEqual([6, 0, 2, 0]);
	});
	it('never says somebody is off the gateway who was called there this month', () => {
		const line = (id: string, list = rosterOf(book({ month: { 'claude-chat': cell(28), codex: cell(283), 'kimi-chat': cell(3) }, hours: { 'kimi-chat': Array(24).fill(1) } }, { month: { 'hermes-agent': 3 } }), [task('officlaude', 60), task('codex', 60), task('offiagy', 60)], {}, [], now)) => lineOf(crewOf(id as 'gpt', list));
		expect(['claude', 'codex', 'kimi'].map((id) => line(id))).toEqual(['claude-chat · 近一天没走网关', 'codex · 近一天没走网关', 'kimi-chat · 近一天没接成功过']);
		expect(['agy', 'hermes', 'grok'].map((id) => line(id))).toEqual(['走自己的命令行，不经过网关', '走 Hermes 自己的主模型', '最近没有调用']);
		expect(line('claude', rosterOf(book({ month: { 'claude-chat': cell(1) }, latest: { 'claude-chat': { upstream: 'claude-opus-5-5', channel: 'main', at, ms: 1 } } }), [], {}, [], now))).toBe('claude-opus-5-5 · main');
	});
	it('knows who works in which part of HaloWebUI, and who is about in the port', () => {
		const list = rosterOf(book({ week: { 'gpt-chat': cell(3), 'baai/bge-m3': cell(9) }, month: { 'baai/bge-m3': cell(9) } }, { rooms: { discuss: { 'grok-chat': 9, 'gpt-chat': 4, 'claude-chat': 2, 'glm-chat': 1 } } }), [task('officlaude', 60)], {}, [], now);
		expect(workersOf('discuss', list)).toEqual(['grok', 'gpt', 'claude']);
		expect(workersOf('files', list)).toEqual(['index']);
		expect(workersOf('image', list)).toEqual(['image']);
		expect(visitorsOf(list, '2027-01-10').sort()).toEqual([crewOf('gpt', list).who, crewOf('index', list).who].sort());
	});
});

describe('real work in the games', () => {
	it('makes a partner stronger by today, quicker by its answers, surer by its failures', () => {
		const of = (c: ModelCalls, today = c) => liveOf(crewOf('gpt', rosterOf(book({ today: { 'gpt-chat': today }, week: { 'gpt-chat': c } }), [], {}, [], now)));
		const good = of(cell(80, { ms: 1500 }));
		const poor = of(cell(80, { ms: 30_000, bad: 30 }), cell(0));
		expect(good.atk).toBeGreaterThan(poor.atk);
		expect(good.spd).toBeGreaterThan(poor.spd);
		expect(good.crit).toBeGreaterThan(poor.crit);
		expect(good.atk).toBeLessThanOrEqual(18);
		expect(liveOf(undefined)).toMatchObject({ atk: 0, spd: 0, crit: 0 });
	});
	it('is paid once for each day, what came later on top, and never more than a day holds', () => {
		const today = new Date();
		const first = dutyWaiting(get(save), book({ days: [{ 'gpt-chat': 30 }, { 'gpt-chat': 5000 }] }), [], today);
		expect(first).toEqual([{ id: 'gpt', points: 30, day: dayKey() }, { id: 'gpt', points: DUTY_MOST, day: dayKey(-1) }]);
		change((s) => void takeDuty(s, first));
		expect(num(get(save), 'gt.x.gpt')).toBe((30 + DUTY_MOST) * 10);
		expect(soulsOf(get(save), 'gpt')).toBe(Math.floor((30 + DUTY_MOST) / 20));
		expect(dutyWaiting(get(save), book({ days: [{ 'gpt-chat': 30 }, { 'gpt-chat': 5000 }] }), [], today)).toEqual([]);
		expect(dutyWaiting(get(save), book({ days: [{ 'gpt-chat': 42 }] }), [], today)).toEqual([{ id: 'gpt', points: 12, day: dayKey() }]);
	});
});
