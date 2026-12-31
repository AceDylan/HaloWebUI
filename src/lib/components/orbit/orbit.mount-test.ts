import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';
import { emptyOrbitState, species } from './orbit';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getRunnerVoyages: vi.fn(),
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn()
}));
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
	api.getOrbitState.mockResolvedValue(emptyOrbitState());
	api.saveOrbitState.mockImplementation(async (_token: string, patch: Record<string, unknown>) => ({
		...emptyOrbitState(),
		...patch
	}));
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

vi.mock('$lib/stores', async () => {
	const { writable } = await import('svelte/store');
	return { user: writable({ role: 'admin', id: 'owner' }), hermesBackgroundRuns: writable([]) };
});

const settled = async () => {
	await tick();
	await new Promise((r) => setTimeout(r, 15));
	await tick();
};

it('completes a star-sea catch with no active background task', async () => {
	vi.spyOn(Math, 'random').mockReturnValue(0.1);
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
	}
});

it('keeps fishing cast alive across tab switches, lights bite-dot, and ignores Space off-tab', async () => {
	vi.spyOn(Math, 'random').mockReturnValue(0.1);
	const { default: Fleet } = await import('./Fleet.svelte');
	const target = document.createElement('div');
	vi.useFakeTimers();
	const fleet = new Fleet({ target, props: { tab: '钓鱼', owner: 'owner' } });
	try {
		const tabBtn = (label: string) =>
			Array.from(target.querySelectorAll('button.orbit-tab')).find((b) =>
				b.textContent?.includes(label)
			) as HTMLButtonElement;
		const castBtn = () =>
			Array.from(target.querySelectorAll('button')).find((b) =>
				['抛竿', '收竿'].includes(b.textContent?.trim() || '')
			) as HTMLButtonElement;

		castBtn().click();
		await tick();
		// Switch to bridge while waiting for bite
		tabBtn('舰桥总览').click();
		await tick();
		vi.advanceTimersByTime(1500);
		await tick();

		// Bite dot lights up on the Fishing tab while user is viewing Bridge
		expect(target.querySelector('.bite-dot')).not.toBeNull();

		// Spacebar on Bridge must not reel in the hidden Fishing component
		window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
		await tick();
		expect(target.querySelector('.bite-dot')).not.toBeNull();

		// Return to Fishing tab and reel in successfully
		tabBtn('星际钓鱼').click();
		await tick();
		castBtn().click();
		await tick();
		expect(target.textContent).toContain('1/12');
	} finally {
		fleet.$destroy();
	}
});

it('triggers short tug minigame for legendary catches and lands with 大物擒获', async () => {
	// Target moonwhale (index 5) on abyss zone via deterministic random roll
	vi.spyOn(Math, 'random').mockReturnValue(0.68);
	const { default: Fleet } = await import('./Fleet.svelte');
	const target = document.createElement('div');
	vi.useFakeTimers();
	const fleet = new Fleet({ target, props: { tab: '钓鱼', owner: 'owner' } });
	try {
		const primaryBtn = () =>
			target.querySelector('button.orbit-btn-primary') as HTMLButtonElement;
		primaryBtn().click();
		vi.advanceTimersByTime(3200);
		await tick();
		primaryBtn().click();
		await tick();
		expect(primaryBtn().textContent).toContain('收线');
		// Tap 4 times to fill tension to 100%
		for (let i = 0; i < 4; i++) {
			primaryBtn().click();
			await tick();
		}
		expect(target.textContent).toContain('大物擒获');
		expect(target.textContent).toContain('1/12');
	} finally {
		fleet.$destroy();
	}
});

it('renders fleet overview, unlocks alloy cosmetics/sonar, and links explored ports to fishing', async () => {
	// 120 voyages -> 360 alloy, 11 explored ports -> shallow(3) unlocked, nebula(12) locked
	const many = Array.from({ length: 120 }, (_, i) => ({
		id: `v-${i}`,
		agent: i % 3 === 0 ? 'officlaude' : i % 3 === 1 ? 'codex' : 'offiagy',
		at: 1798710000 - i * 100,
		project: 'HaloWebUI',
		title: `航程 ${i}`
	}));
	api.getRunnerVoyages.mockResolvedValue({ voyages: many, running: [], live: true });
	localStorage.token = 'tok';

	const { default: Fleet } = await import('./Fleet.svelte');
	const target = document.createElement('div');
	const fleet = new Fleet({ target, props: { tab: '舰队', owner: 'owner' } });
	try {
		await settled();
		expect(target.textContent).toContain('120 次');
		expect(target.textContent).toContain('360');

		// Open armory, unlock amber theme (180) and buy sonar pack (60) -> 120 alloy left
		const armoryBtn = Array.from(target.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('舰桥整备')
		) as HTMLButtonElement;
		armoryBtn.click();
		await tick();

		const amberBtn = Array.from(target.querySelectorAll('button.armory-item')).find((b) =>
			b.textContent?.includes('琥珀跃迁')
		) as HTMLButtonElement;
		amberBtn.click();
		await tick();

		const sonarBtn = target.querySelector('button.armory-sonar-btn') as HTMLButtonElement;
		sonarBtn.click();
		await tick();

		expect(api.saveOrbitState).toHaveBeenCalled();
		expect(target.textContent).toContain('可用 120 合金');

		// Switch to Fishing: shallow zone unlocked, sonar shows 3 left
		const fishTab = Array.from(target.querySelectorAll('button.orbit-tab')).find((b) =>
			b.textContent?.includes('星际钓鱼')
		) as HTMLButtonElement;
		fishTab.click();
		await tick();

		const shallowBtn = Array.from(target.querySelectorAll('button.zone-chip')).find((b) =>
			b.textContent?.includes('浅海星湾')
		) as HTMLButtonElement;
		expect(shallowBtn.disabled).toBe(false);
		expect(target.textContent).toContain('余 3 次');

		// Switch to logbook
		const logTab = Array.from(target.querySelectorAll('button.orbit-tab')).find((b) =>
			b.textContent?.includes('航海日志')
		) as HTMLButtonElement;
		logTab.click();
		await tick();
		expect(target.textContent).toContain('HaloWebUI');
	} finally {
		fleet.$destroy();
	}
});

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

it('gives the seal and the streak for the question of the day only, records best, and ends a broken streak', async () => {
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
		expect(target.textContent).toContain('最佳 1 步');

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

it('records midnight-crossing treasure wins under the new day and shows 4/4 full-clear summary', async () => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-12-31T23:59:30'));
	const beforeMidnight = await openTreasure(8);
	// Cross midnight into 2027-01-01 before completing mode 0
	vi.setSystemTime(new Date('2027-01-01T00:01:00'));
	await beforeMidnight.solve();
	expect(beforeMidnight.target.textContent).toContain('今日印章 1/4');
	beforeMidnight.game.$destroy();

	// Reopen on 2027-01-01: seal must persist as 1/4, not reset to 0/4
	vi.setSystemTime(new Date('2027-01-01T00:02:00'));
	const afterMidnight = await openTreasure(8);
	expect(afterMidnight.target.textContent).toContain('今日印章 1/4');
	afterMidnight.game.$destroy();

	// Prefill 3 modes on 2027-01-01 and complete mode 0 -> shows 4/4 full-clear card
	localStorage.clear();
	localStorage.setItem('treasure.owner.2027-01-01', JSON.stringify([1, 2, 3]));
	const fourth = await openTreasure(8);
	await fourth.solve();
	expect(fourth.target.textContent).toContain('今日印章 4/4');
	expect(fourth.target.textContent).toContain('今日寻宝全通');
	fourth.game.$destroy();
});

it('renders all four treasure modes and a small gallery fallback', async () => {
	const { default: Treasure } = await import('./Treasure.svelte');
	const target = document.createElement('div');
	const game = new Treasure({ target, props: { images: [], owner: 'owner' } });
	try {
		expect(target.querySelectorAll('nav button')).toHaveLength(4);
		expect(target.textContent).toContain('载入更多');
		expect(species).toHaveLength(12);
	} finally {
		game.$destroy();
	}
});
