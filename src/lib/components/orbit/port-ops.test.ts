import { describe, expect, it, vi } from 'vitest';
import type { HermesJob } from '$lib/apis/hermes';
import { HANDOFF_KEY, takeHandoff } from '$lib/utils/handoff';
import { lots } from './city-data';
import {
	buildingRealAction,
	buildOpsDispatch,
	cargoControlState,
	defaultNoteTitle,
	dispatchFromPort,
	HERO_RUNNER_CMD,
	heroRealPage,
	LOT_PORT_PLACE,
	lotDispatchPrompt,
	matchHeroModel,
	OPS_TARGETS,
	portPlaceForModule
} from './port-ops';

function makeStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
		removeItem: (k: string) => void map.delete(k)
	};
}

describe('port-ops pure helpers', () => {
	it('maps HaloWebUI live working modules to the most fitting 星港 room', () => {
		expect(portPlaceForModule('cron')).toEqual({ place: 'cargo', label: '星际物流 ›' });
		expect(portPlaceForModule('image')).toEqual({ place: 'alchemy', label: '灵感炼金 ›' });
		expect(portPlaceForModule('team')).toEqual({ place: 'gate', label: '星门讨伐 ›' });
		expect(portPlaceForModule('files')).toEqual({ place: 'base', label: '星港建设 ›' });
		expect(portPlaceForModule('answer')).toEqual({ place: 'port', label: '星港 ›' });
		expect(portPlaceForModule('discuss')).toEqual({ place: 'port', label: '星港 ›' });
	});

	it('covers every Digital City lot with a port room link and project dispatch prompt', () => {
		for (const lot of lots) {
			expect(LOT_PORT_PLACE[lot.id]).toBeTruthy();
			const text = lotDispatchPrompt(lot);
			expect(text).toContain('/officlaude ');
			expect(text).toContain(lot.project);
		}
		expect(buildingRealAction('cargo')?.href).toBe('/workspace/schedules');
		expect(buildingRealAction('lab')?.href).toBe('/workspace/images?tab=workbench');
		expect(buildingRealAction('forge')?.href).toBe('/teams');
		expect(buildingRealAction('unknown')).toBeNull();
	});

	it('matches hero partners to visible HaloWebUI chat models while preferring active gateway aliases', () => {
		const models = [
			{ id: 'hidden-gpt', name: 'Hidden GPT', info: { meta: { hidden: true } } },
			{ id: 'gpt-4o', name: 'GPT-4o' },
			{ id: 'gpt-5', name: 'GPT-5' },
			{ id: 'deepseek-chat', name: 'DeepSeek' },
			{ id: 'claude-sonnet', name: 'Claude Sonnet' }
		];
		expect(matchHeroModel('gpt', models, ['gpt-5'])).toEqual({ id: 'gpt-5', name: 'GPT-5' });
		expect(matchHeroModel('gpt', models)).toEqual({ id: 'gpt-4o', name: 'GPT-4o' });
		expect(matchHeroModel('deepseek', models)).toEqual({ id: 'deepseek-chat', name: 'DeepSeek' });
		expect(matchHeroModel('image', models)).toBeNull();
		expect(heroRealPage('image')?.href).toBe('/workspace/images?tab=workbench');
		expect(heroRealPage('index')?.href).toBe('/workspace/knowledge');
		expect(heroRealPage('jev')?.href).toBe('/auto');
		expect(HERO_RUNNER_CMD.claude).toBe('/officlaude ');
		expect(HERO_RUNNER_CMD.codex).toBe('/codex ');
		expect(HERO_RUNNER_CMD.agy).toBe('/agy ');
	});

	it('classifies real scheduled jobs into failed / running / ready / paused cleanly', () => {
		const base = {
			id: 'j1',
			name: '晨报',
			prompt: 'hi',
			schedule_display: '0 8 * * *',
			repeat: {},
			deliver: 'origin',
			enabled: true,
			state: 'scheduled',
			last_status: 'ok'
		} as unknown as HermesJob;
		expect(cargoControlState(base)).toBe('ready');
		expect(cargoControlState({ ...base, enabled: false })).toBe('paused');
		expect(cargoControlState({ ...base, state: 'running' })).toBe('running');
		expect(cargoControlState({ ...base, last_status: 'error' })).toBe('failed');
	});

	it('builds safe prefill-only dispatch payloads for every target including runner commands', () => {
		expect(OPS_TARGETS.map((t) => t.id)).toEqual(['chat', 'answer', 'discuss', 'studio', 'teams', 'runner']);

		const runner = buildOpsDispatch('runner', '检查首页样式', { runner: 'codex', hermesModel: 'hermes-agent' });
		expect(runner).toEqual({
			to: 'chat',
			href: '/',
			text: '/codex 检查首页样式',
			models: ['hermes-agent']
		});

		const alreadySlash = buildOpsDispatch('runner', '/agy 跑一遍单测', { runner: 'officlaude' });
		expect(alreadySlash.text).toBe('/agy 跑一遍单测');

		const studio = buildOpsDispatch('studio', '  星际港口的清晨  ');
		expect(studio).toEqual({
			to: 'studio',
			href: '/workspace/images?tab=workbench',
			text: '星际港口的清晨',
			models: []
		});
	});

	it('writes handoff and invokes portGo when dispatching from 星港', async () => {
		const storage = makeStorage();
		const prevSession = (globalThis as { sessionStorage?: unknown }).sessionStorage;
		(globalThis as { sessionStorage?: unknown }).sessionStorage = storage;
		try {
			const go = vi.fn();
			const state = await dispatchFromPort(
				{ to: 'studio', text: '赛璐璐星空列车', ownerId: 'u1' },
				{ go, pathname: '/teams' }
			);
			expect(state).toBe('handoff');
			expect(go).toHaveBeenCalledWith('/workspace/images?tab=workbench');
			const taken = takeHandoff(storage, 'studio', { ownerId: 'u1' });
			expect(taken?.text).toBe('赛璐璐星空列车');
			expect(storage.getItem(HANDOFF_KEY)).toBeNull();
		} finally {
			(globalThis as { sessionStorage?: unknown }).sessionStorage = prevSession;
		}
	});

	it('formats deterministic default note titles for quick notes and day/week logs', () => {
		const d = new Date(2027, 0, 2, 20, 30, 0);
		expect(defaultNoteTitle('quick', d)).toBe('2027-01-02 星港随手记');
		expect(defaultNoteTitle('daylog', d)).toBe('2027-01-02 今天的航线');
		expect(defaultNoteTitle('weeklog', d)).toBe('2027-01-02 这周的航线');
	});
});
