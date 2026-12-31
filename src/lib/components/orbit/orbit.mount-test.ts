import { it, expect, vi } from 'vitest';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

vi.mock('$lib/apis/hermes', () => ({
	getRunnerStats: async () => ({
		runs: [
			{
				run_id: 'r-1',
				parent_run: '',
				agent: 'officlaude',
				status: 'success',
				started_at: 1798710000,
				project: 'HaloWebUI',
				title: '星际舰队总控台升级',
				duration_s: 95,
				tool_calls: 6
			}
		]
	})
}));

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
