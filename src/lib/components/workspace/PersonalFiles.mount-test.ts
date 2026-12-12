import { expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
installDominoDom('http://localhost/workspace/files');

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return { page: writable({ url: new URL('http://localhost/workspace/files?item=f1&q=photo') }) };
});
vi.mock('$lib/apis/personal', async (read) => ({
	...(await read<typeof import('$lib/apis/personal')>()),
	library: async () => ({
		total: 1,
		bytes: 1024,
		items: [
			{
				id: 'f1',
				original: 'photo.png',
				name: 'photo',
				size: 1024,
				created: 1,
				mime: 'image/png',
				generated: true,
				chat: 'c1'
			}
		]
	})
}));

it('opens a search hit and hands an attachment to the same account without sending', async () => {
	const { user } = await import('$lib/stores');
	const { takeHandoff } = await import('$lib/utils/handoff');
	const Files = (await import('../../../routes/(app)/workspace/files/+page.svelte')).default;
	user.set({ id: 'owner', role: 'admin' } as Parameters<typeof user.set>[0]);
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new Files({ target });
	try {
		await vi.waitFor(() => expect(target.textContent).toContain('发到对话'), { timeout: 3000 });
		expect(target.querySelector('a[href="/c/c1"]')).toBeTruthy();
		Array.from(target.querySelectorAll('button'))
			.find((b) => b.textContent?.includes('发到对话'))!
			.click();
		expect(nav.goto).toHaveBeenCalledWith('/');
		const result = takeHandoff(sessionStorage, 'chat', { ownerId: 'owner' });
		expect(result?.files).toEqual([{ id: 'f1', type: 'image', name: 'photo.png' }]);
		expect(result?.send).toBe(false);
	} finally {
		app.$destroy();
		target.remove();
	}
});
