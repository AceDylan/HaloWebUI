import { it, expect, vi } from 'vitest';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';
installDominoDom('http://localhost/');
vi.mock('$lib/apis/hermes', () => ({ getRunnerStats: async () => ({ runs: [] }) }));
vi.mock('$lib/stores', async () => {
	const { writable } = await import('svelte/store');
	return { user: writable({ role: 'admin', id: 'owner' }), hermesBackgroundRuns: writable([]) };
});
it('allows a complete catch with no active task', async () => {
	const { default: Fleet } = await import('./Fleet.svelte');
	const target = document.createElement('div');
	vi.useFakeTimers();
	const fleet = new Fleet({ target, props: { tab: '钓鱼', owner: 'owner' } });
	try {
		const cast = () =>
			Array.from(target.querySelectorAll('button'))
				.find((b) => ['抛竿', '收竿'].includes(b.textContent?.trim() || ''))!
				.click();
		cast();
		vi.advanceTimersByTime(3650);
		await tick();
		cast();
		await tick();
		expect(target.textContent).toContain('1/8');
	} finally {
		fleet.$destroy();
		vi.useRealTimers();
	}
});
it('renders all four modes and a small gallery fallback', async () => {
	const { default: Treasure } = await import('./Treasure.svelte');
	const target = document.createElement('div');
	const game = new Treasure({ target, props: { images: [], owner: 'owner' } });
	expect(target.querySelectorAll('nav button')).toHaveLength(4);
	expect(target.textContent).toContain('载入更多');
	game.$destroy();
});
