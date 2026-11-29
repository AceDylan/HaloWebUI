import { afterEach, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/notes');

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
});

it.each([
	() => Promise.reject(new TypeError('offline')),
	() => Promise.resolve(new Response('{"detail":"session expired"}', { status: 401 })),
	() => Promise.resolve(new Response('{"detail":"server error"}', { status: 500 }))
])('shows an error and retries before presenting an empty library', async (fail) => {
	const { default: Notes } = await import('./Notes.svelte');
	const fetch = vi.fn().mockImplementationOnce(fail).mockResolvedValueOnce(new Response('[]'));
	vi.stubGlobal('fetch', fetch);
	const app = new Notes({
		target: document.body,
		context: new Map([['i18n', writable({ t: (key: string) => key })]])
	});
	try {
		await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).toBeTruthy());
		expect(document.body.textContent).not.toContain('No notes yet');
		(document.querySelector('[role="alert"] button') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(document.body.textContent).toContain('No notes yet'));
		expect(document.querySelector('[role="alert"]')).toBeFalsy();
	} finally {
		app.$destroy();
	}
});
