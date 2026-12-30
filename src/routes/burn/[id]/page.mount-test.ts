// A 阅后即焚 link: loading it uses nothing up, 查看 takes the text once, and a cut link is told
// apart before anything is lost.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/burn/note-1');

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false, version: 'test' }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return {
		page: writable({ url: new URL('http://localhost/burn/note-1'), params: { id: 'note-1' } }),
		navigating: writable(null),
		updated: { subscribe: writable(false).subscribe }
	};
});
const nav = vi.hoisted(() => ({ replaceState: vi.fn() }));
vi.mock('$app/navigation', () => ({ replaceState: nav.replaceState, goto: vi.fn() }));
const api = vi.hoisted(() => ({ peekBurnNote: vi.fn(), openBurnNote: vi.fn() }));
vi.mock('$lib/apis/burn', () => api);

import { seal } from '$lib/utils/burn-crypto';
import { reloadHeld } from '$lib/utils/reload-hold';

const until = async (check: () => boolean, ms = 8000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out: ' + document.body.innerHTML.slice(0, 500));
		await new Promise((r) => setTimeout(r, 20));
	}
};
const view = () => document.querySelector('[data-burn-view]')?.getAttribute('data-burn-view');
const button = (label: string) =>
	Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;

let Page: typeof import('./+page.svelte').default;
let app: { $destroy: () => void } | undefined;
const open = (hash: string) => {
	window.location.hash = hash;
	app = new Page({ target: document.body });
};

beforeAll(async () => {
	Page = (await import('./+page.svelte')).default;
}, 60000);
beforeEach(() => {
	api.peekBurnNote.mockReset().mockResolvedValue({ available: true, expires_at: 1 });
	api.openBurnNote.mockReset();
	nav.replaceState.mockReset();
});
afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
});

describe('burn page', () => {
	it('shows the text only after 查看, then drops the key from the address', async () => {
		const { fragment, ...sealed } = await seal('DB_PASS=<b>hunter2</b>');
		api.openBurnNote.mockResolvedValue(sealed);
		open('#' + fragment);
		await until(() => view() === 'ready');
		expect(api.openBurnNote).not.toHaveBeenCalled();
		expect(reloadHeld()).toBe(false);
		button('查看').click();
		await until(() => view() === 'shown');
		expect(document.querySelector('[data-burn-text]')?.textContent).toBe('DB_PASS=<b>hunter2</b>');
		expect(api.openBurnNote).toHaveBeenCalledTimes(1);
		expect(nav.replaceState).toHaveBeenCalledWith('/burn/note-1', {});
		// it exists nowhere else now: no automatic reload
		expect(reloadHeld()).toBe(true);
	});

	it('asks for the passphrase after taking the text, and lets a wrong one be tried again', async () => {
		const { fragment, ...sealed } = await seal('secret', '口令');
		api.openBurnNote.mockResolvedValue(sealed);
		open('#' + fragment);
		await until(() => view() === 'ready');
		button('查看').click();
		await until(() => view() === 'locked');
		const type = async (value: string) => {
			const input = document.querySelector('input')!;
			input.value = value;
			input.dispatchEvent(new Event('input', { bubbles: true }));
			await until(() => !button('解密').disabled);
			document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		};
		await type('错的');
		await until(() => !!document.querySelector('[role="alert"]'));
		await type('口令');
		await until(() => view() === 'shown');
		expect(document.querySelector('[data-burn-text]')?.textContent).toBe('secret');
		expect(api.openBurnNote).toHaveBeenCalledTimes(1);
	});

	it('says a cut link is cut without touching the text', async () => {
		open('#kabc');
		await until(() => view() === 'cut');
		expect(api.peekBurnNote).not.toHaveBeenCalled();
	});

	it('says it is gone, on arrival or when someone else was faster', async () => {
		const { fragment } = await seal('x');
		api.peekBurnNote.mockResolvedValueOnce({ available: false, expires_at: null });
		open('#' + fragment);
		await until(() => view() === 'gone');
		app?.$destroy();
		document.body.innerHTML = '';
		api.openBurnNote.mockRejectedValue(Object.assign(new Error('gone'), { status: 410 }));
		open('#' + fragment);
		await until(() => view() === 'ready');
		button('查看').click();
		await until(() => view() === 'gone');
	});
});
