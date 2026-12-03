// 星核指挥舱 parts, mounted in a DOM: the pipeline strip (流程链), the crew card (乘组卡) and the
// crew stack — what they say, and what they leave out when the data does not have it.
import { afterEach, describe, expect, it } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Mounted = {
	$destroy: () => void;
	$set: (props: Record<string, unknown>) => void;
	$on: <T>(event: string, handler: (e: CustomEvent<T>) => void) => void;
};
type Mountable = new (options: { target: HTMLElement; props: Record<string, unknown> }) => Mounted;

let app: Mounted | null = null;
let target: HTMLElement;

const PARTS: Record<string, () => Promise<{ default: unknown }>> = {
	PipelineStrip: () => import('./PipelineStrip.svelte'),
	CrewCard: () => import('./CrewCard.svelte'),
	CrewStack: () => import('./CrewStack.svelte'),
	StrategyLine: () => import('./StrategyLine.svelte')
};
const mount = async (part: string, props: Record<string, unknown>): Promise<Mounted> => {
	const Component = (await PARTS[part]()).default as Mountable;
	target = document.createElement('div');
	document.body.appendChild(target);
	const mounted = new Component({ target, props });
	app = mounted;
	await sleep(5);
	return mounted;
};
const q = (sel: string, root: ParentNode = target) => root.querySelector(sel) as HTMLElement;
const qa = (sel: string, root: ParentNode = target) => [...root.querySelectorAll(sel)] as HTMLElement[];
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
});

const NODES = [
	{ key: 'layer-0', label: '出规划', sub: 'agy-planner', engines: ['offiagy'], state: 'done' },
	{ key: 'layer-1', label: '写后端', sub: 'codex-dev', engines: ['codex'], state: 'active' },
	{ key: 'layer-2', label: '2 项并行', engines: ['offiagy', 'officlaude'], meter: { done: 0, total: 2 }, state: 'pending' },
	{ key: 'deploy', label: '发布', icon: 'ship', state: 'pending' }
];

describe('PipelineStrip', () => {
	it('draws each real step with its state, engines and who; the wire charges into the step at work', async () => {
		await mount('PipelineStrip', { nodes: NODES, label: '流程' });
		const stops = qa('[data-pipe-node]');
		expect(stops.length).toBe(4);
		expect(stops.map((s) => s.getAttribute('data-state'))).toEqual(['done', 'active', 'pending', 'pending']);
		expect(stops[1].getAttribute('aria-current')).toBe('step');
		expect(stops[1].hasAttribute('data-current')).toBe(true);
		expect(q('[data-engine="gemini"]', stops[0])).toBeTruthy();
		expect(text(stops[1])).toContain('codex-dev');
		expect(text(q('[data-pipe-meter]', stops[2]))).toBe('0/2');
		const wires = qa('.dk-wire');
		expect(wires.length).toBe(3);
		expect(wires[0].hasAttribute('data-lit')).toBe(true);
		expect(wires[0].getAttribute('data-charge')).toBe('run');
		expect(wires[1].hasAttribute('data-lit')).toBe(false);
		expect(text(q('[data-pipe-summary]'))).toContain('02/04 写后端');
		// not a filter: no buttons
		expect(q('button')).toBeFalsy();
	});

	it('as a filter: each step is a button; the picked one again clears it', async () => {
		const picks: (string | null)[] = [];
		const strip = await mount('PipelineStrip', { nodes: NODES, interactive: true, hook: 'data-filter-stage' });
		strip.$on<string | null>('pick', (e) => picks.push(e.detail));
		const step = q('[data-filter-stage="layer-1"]');
		expect(step.tagName).toBe('BUTTON');
		expect(step.getAttribute('aria-pressed')).toBe('false');
		step.click();
		strip.$set({ picked: 'layer-1' });
		await sleep(5);
		expect(q('[data-dk-pipe]').hasAttribute('data-filtering')).toBe(true);
		expect(q('[data-filter-stage="layer-1"]').getAttribute('aria-pressed')).toBe('true');
		q('[data-filter-stage="layer-1"]').click();
		expect(picks).toEqual(['layer-1', null]);
	});

	it('a step waiting for you takes the violet; nothing at all without steps', async () => {
		const strip = await mount('PipelineStrip', { nodes: [{ ...NODES[0] }, { ...NODES[1], state: 'waiting' }] });
		expect(q('[data-dk-pipe]').getAttribute('data-tone')).toBe('user');
		expect(q('.dk-wire').getAttribute('data-charge')).toBe('user');
		strip.$set({ nodes: [] });
		await sleep(5);
		expect(q('[data-dk-pipe]')).toBeFalsy();
	});
});

describe('CrewCard', () => {
	it('who it is, the engine, who runs it on what and what it does now', async () => {
		const card = await mount('CrewCard', {
			name: 'codex-dev',
			role: '后端',
			kind: 'backend',
			status: 'running',
			runner: 'codex',
			model: 'gpt-5.5',
			effort: 'xhigh',
			now: 'apply_patch · teams.py',
			clock: '5m 40s',
			interactive: true,
			inspectable: true,
			hitAttrs: { 'data-filter-member': 'codex-dev' }
		});
		const el = q('[data-crew="codex-dev"]');
		expect(el.getAttribute('data-tone')).toBe('run');
		expect(q('[data-engine="codex"]', el)).toBeTruthy();
		expect(text(q('[data-crew-run]', el))).toBe('codex · gpt-5.5 (xhigh)');
		expect(text(q('[data-crew-now]', el))).toContain('apply_patch · teams.py');
		expect(text(q('[data-crew-now]', el))).toContain('5m 40s');
		const events: string[] = [];
		card.$on<string>('select', (e) => events.push(`select:${e.detail}`));
		card.$on<string>('inspect', (e) => events.push(`inspect:${e.detail}`));
		q('[data-filter-member="codex-dev"]').click();
		q('[data-inspect-member="codex-dev"]').click();
		expect(events).toEqual(['select:codex-dev', 'inspect:codex-dev']);
	});

	it('a switched runner says so; what is not known is not shown', async () => {
		await mount('CrewCard', {
			name: 'reviewer',
			status: 'waiting_user',
			runner: 'cchclaude',
			chosen: 'officlaude',
			switchReason: '官方额度用完'
		});
		const el = q('[data-crew="reviewer"]');
		expect(el.getAttribute('data-tone')).toBe('user');
		expect(q('[data-crew-moved]', el)).toBeTruthy();
		expect(q('.dk-crew-hit', el).getAttribute('title')).toContain('官方额度用完');
		expect(q('[data-crew-now]', el)).toBeFalsy();
		expect(q('[data-inspect-member]', el)).toBeFalsy();
		expect(q('button', el)).toBeFalsy();
	});
});

describe('CrewStack', () => {
	it('the lead first, then the members, the rest as +N', async () => {
		await mount('CrewStack', {
			lead: { status: 'running' },
			members: ['a', 'b', 'c', 'd'].map((name) => ({ name, role: name, status: 'done' })),
			max: 3
		});
		expect(target.querySelectorAll('.dk-face').length).toBe(4);
		expect(text(q('.dk-stack-more'))).toBe('+1');
	});
});

describe('the /work fields on the deck parts', () => {
	it('a crew card: what the step is set to (quieter until it runs), the pause mark, a switch to nowhere needs you', async () => {
		const card = await mount('CrewCard', {
			name: 'frontend-dev',
			role: '前端开发',
			status: 'failed',
			runner: 'cchclaude',
			chosen: 'cchclaude',
			model: 'opus',
			effort: 'high',
			planned: true,
			pause: true,
			needsRunner: true,
			switchReason: '指定的执行来源不可用（cchclaude；这一步设为不可用时暂停问你）',
			now: '#T4 等你换执行来源'
		});
		expect(q('[data-crew]').getAttribute('data-tone')).toBe('user');
		expect(q('[data-crew-run]').hasAttribute('data-planned')).toBe(true);
		expect(text(q('[data-crew-run]'))).toContain('opus (high)');
		expect(q('[data-crew-pause]')).toBeTruthy();
		expect(text(q('[data-crew-needs-runner]'))).toBe('等你换');
		expect(q('[data-crew-moved]')).toBeFalsy();
		expect(q('.dk-crew-hit').getAttribute('title')).toContain('停下等你换执行来源');
		// it ran, on a backup: 改派, the actual line, no marks it does not have
		card.$set({ status: 'running', runner: 'anyclaude', model: 'opus (high)', effort: '', planned: false, pause: false, needsRunner: false });
		await sleep(5);
		expect(q('[data-crew]').getAttribute('data-tone')).toBe('run');
		expect(q('[data-crew-moved]')).toBeTruthy();
		expect(q('[data-crew-run]').hasAttribute('data-planned')).toBe(false);
		expect(q('[data-crew-pause]')).toBeFalsy();
	});

	it('a pipeline stop set to pause carries a small mark', async () => {
		await mount('PipelineStrip', { nodes: [{ key: 'layer-0', label: '前端开发', state: 'pending', pause: true }, NODES[3]] });
		expect(q('[data-pipe-node="layer-0"] [data-pipe-pause]')).toBeTruthy();
		expect(q('[data-pipe-node="deploy"] [data-pipe-pause]')).toBeFalsy();
	});

	it('the strategy line: one line, the details a tap away; an older brief shows only what it has', async () => {
		const strategy = {
			presetLabel: '深度多模型',
			command: '/work 深度',
			flow: 'a → b',
			review: { text: '原作者修 · 前后端分开修 · 复审 2 轮', fixBy: 'author', separate: true, rounds: 2 },
			audit: { text: '交付前独立审查（Codex，最多 2 轮）', rounds: 2, runner: 'codex', model: '', effort: '' },
			roles: [
				{ key: 'dev', label: '后端 / 全栈开发', runner: 'codex', model: 'gpt-6.2-astra', effort: 'xhigh', fallback: ['officlaude'], pause: false, seat: '后端席' },
				{ key: 'frontend', label: '前端开发', runner: 'cchclaude', model: 'opus', effort: 'high', fallback: [], pause: true, seat: '' }
			]
		};
		const line = await mount('StrategyLine', { strategy });
		expect(text(q('[data-strategy-toggle]'))).toContain('深度多模型');
		expect(text(q('[data-strategy-toggle]'))).toContain('原作者修 · 前后端分开修 · 复审 2 轮 · 独立审查 最多 2 轮');
		expect(q('[data-strategy-detail]')).toBeFalsy();
		q('[data-strategy-toggle]').click();
		await sleep(5);
		expect(q('[data-strategy-toggle]').getAttribute('aria-expanded')).toBe('true');
		expect(text(q('[data-strategy-role="dev"]'))).toContain('codex · gpt-6.2-astra (xhigh)');
		expect(text(q('[data-strategy-role="dev"]'))).toContain('不行换');
		expect(q('[data-strategy-role="frontend"] [data-strategy-pause]')).toBeTruthy();
		expect(text(q('[data-strategy-audit]'))).toContain('交付前独立审查（Codex，最多 2 轮）');
		line.$set({ strategy: { ...strategy, review: null, audit: null, roles: [] }, open: false });
		await sleep(5);
		expect(q('[data-strategy-toggle]').hasAttribute('disabled')).toBe(true);
		expect(text(q('[data-strategy-toggle]'))).toBe('策略 深度多模型');
	});
});
