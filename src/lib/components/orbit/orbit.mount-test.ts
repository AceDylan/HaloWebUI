import { beforeEach, it, expect, vi } from 'vitest';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({ getRunnerVoyages: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
const voyage = {
	id: 'r-1',
	agent: 'officlaude',
	at: 1798710000,
	project: 'HaloWebUI',
	title: '星际舰队总控台升级',
	duration_s: 95,
	tool_calls: 6
};
beforeEach(() => {
	localStorage.clear();
	api.getRunnerVoyages.mockResolvedValue({ voyages: [voyage], running: [], live: true });
});

vi.mock('$lib/stores', async () => {
	const { writable } = await import('svelte/store');
	return { user: writable({ role: 'admin', id: 'owner' }), hermesBackgroundRuns: writable([]) };
});

it('completes a star-sea catch with no active background task', async () => {
	const { default: Fleet } = await import('./Fleet.svelte');
	const target = document.createElement('div');
	vi.useFakeTimers();
	const fleet = new Fleet({ target, props: { tab: '钓鱼', owner: 'owner' } });
	try {
		const actionBtn = () =>
			Array.from(target.querySelectorAll('button')).find((b) =>
				['抛竿', '收竿'].includes(b.textContent?.trim() || '')
			)!;
		actionBtn().click();
		vi.advanceTimersByTime(3600);
		await tick();
		actionBtn().click();
		await tick();
		expect(target.textContent).toContain('1/12');
		expect(target.textContent).toContain('图鉴解锁');
	} finally {
		fleet.$destroy();
		vi.useRealTimers();
	}
});

it('renders fleet overview and real project entries in the voyage logbook', async () => {
	const { default: Fleet } = await import('./Fleet.svelte');
	const target = document.createElement('div');
	const fleet = new Fleet({ target, props: { tab: '舰队', owner: 'owner' } });
	try {
		await tick();
		await new Promise((r) => setTimeout(r, 15));
		await tick();
		expect(target.textContent).toContain('1 次');
		const logTab = Array.from(target.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === '航海日志'
		)!;
		logTab.click();
		await tick();
		expect(target.textContent).toContain('HaloWebUI');
		expect(target.textContent).toContain('星际舰队总控台升级');
	} finally {
		fleet.$destroy();
	}
});

const settled = async () => {
	await tick();
	await new Promise((r) => setTimeout(r, 15));
	await tick();
};

it('takes the voyages of the server over the ones of this browser, and keeps those while it is away', async () => {
	const { default: Fleet } = await import('./Fleet.svelte');
	localStorage.setItem('orbit.v1.owner.log', JSON.stringify({ a: [0, 1], b: [1, 2], c: [2, 3] }));
	const open = async () => {
		const target = document.createElement('div');
		const fleet = new Fleet({ target, props: { tab: '舰队', owner: 'owner' } });
		await settled();
		const text = target.textContent ?? '';
		fleet.$destroy();
		return text;
	};
	api.getRunnerVoyages.mockResolvedValueOnce({ voyages: [], running: [], live: false });
	expect(await open()).toContain('累计远航 3 次');
	api.getRunnerVoyages.mockRejectedValueOnce(new Error('offline'));
	expect(await open()).toContain('先显示这台设备上次看到的航程');
	expect(await open()).toContain('累计远航 1 次');
	expect(Object.keys(JSON.parse(localStorage.getItem('orbit.v1.owner.log')!))).toEqual(['r-1']);
});

const pictures = (n: number) =>
	Array.from({ length: n }, (_, i) => ({
		id: `${i}`,
		url: `/api/v1/files/f${i}/content`,
		prompt: `提示词 ${i}`,
		model: 'm',
		size: '',
		createdAt: 0
	}));

const openTreasure = async (n: number) => {
	const { default: Treasure } = await import('./Treasure.svelte');
	const target = document.createElement('div');
	const game = new Treasure({ target, props: { images: pictures(n), owner: 'owner' } });
	const button = (label: string) =>
		Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
	const answer = () => target.querySelector('.crop-frame img')!.getAttribute('src')!;
	const options = () =>
		Array.from(target.querySelectorAll('.choice-btn img')).map((i) => i.getAttribute('src')!);
	const solve = async () => {
		const thumb = answer().replace('/content', '/thumb');
		(target.querySelectorAll('.choice-btn')[options().indexOf(thumb)] as HTMLElement).click();
		await tick();
	};
	return { target, game, button, answer, options, solve };
};

it('keeps the question of the day when the gallery loads more, and shows options as thumbnails', async () => {
	const one = await openTreasure(6);
	const [answer, options] = [one.answer(), one.options()];
	expect(answer).toMatch(/\/content$/);
	expect(options).toHaveLength(4);
	expect(options.every((src) => src.endsWith('/thumb'))).toBe(true);
	one.game.$destroy();

	const more = await openTreasure(30);
	expect([more.answer(), more.options()]).toEqual([answer, options]);
	more.button('换一局').click();
	await tick();
	more.button('回到今日题').click();
	await tick();
	expect([more.answer(), more.options()]).toEqual([answer, options]);
	more.game.$destroy();
});

it('gives the seal and the streak for the question of the day only, and ends a broken streak', async () => {
	localStorage.setItem('treasure.streak.owner', JSON.stringify({ last: '2026-01-01', count: 5 }));
	const { target, game, button, solve } = await openTreasure(8);
	try {
		expect(target.textContent).not.toContain('连胜');
		button('换一局').click();
		await tick();
		await solve();
		expect(target.textContent).toContain('加赛通关');
		expect(target.textContent).toContain('今日印章 0/4');
		expect(target.textContent).not.toContain('连胜');
		button('回到今日题').click();
		await tick();
		await solve();
		expect(target.textContent).toContain('寻宝成功');
		expect(target.textContent).toContain('今日印章 1/4');
		expect(target.textContent).toContain('连胜 1 天');
	} finally {
		game.$destroy();
	}
});

it('renders all four treasure modes and a small gallery fallback', async () => {
	const { default: Treasure } = await import('./Treasure.svelte');
	const target = document.createElement('div');
	const game = new Treasure({ target, props: { images: [], owner: 'owner' } });
	try {
		expect(target.querySelectorAll('nav button')).toHaveLength(4);
		expect(target.textContent).toContain('载入更多');
	} finally {
		game.$destroy();
	}
});
