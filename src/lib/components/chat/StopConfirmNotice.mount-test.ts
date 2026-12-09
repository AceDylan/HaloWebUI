import type { SvelteComponent } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/c/1');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let app: SvelteComponent | null = null;
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('StopConfirmNotice', () => {
	it('stays out of the way of a stop confirmed at once, and offers a retry when one is not', async () => {
		const { writable } = await import('svelte/store');
		const { default: Notice } = await import('./StopConfirmNotice.svelte');
		const target = document.createElement('div');
		document.body.appendChild(target);
		const onRetry = vi.fn();
		app = new Notice({
			target,
			props: { notice: null, onRetry },
			context: new Map([['i18n', writable({ t: (s: string) => s })]])
		});
		const shown = () => target.querySelector('[data-halo-stop-notice]');
		app.$set({ notice: 'sending' });
		await sleep(100);
		app.$set({ notice: null });
		await sleep(900);
		expect(shown()).toBeFalsy();

		app.$set({ notice: 'sending' });
		await sleep(50);
		app.$set({ notice: 'unconfirmed' });
		await sleep(900);
		expect(shown()?.getAttribute('data-halo-stop-notice')).toBe('unconfirmed');
		(shown()!.querySelector('button') as HTMLButtonElement).click();
		expect(onRetry).toHaveBeenCalledTimes(1);
	});
});
