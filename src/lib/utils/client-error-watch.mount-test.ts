// What the error net is for: one `$:` statement that throws while Svelte 4 updates leaves the
// scheduler marked busy, and then no component on the page updates any more. Running the pending
// update once more gets every other component going again; the one that threw stays as it was.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

let Fixture: any;
let resumeSvelteUpdates: () => void;
const apps: any[] = [];

beforeAll(async () => {
	Fixture = (await import('$lib/test-support/ThrowOnUpdate.svelte')).default;
	({ resumeSvelteUpdates } = await import('./client-error-watch'));
}, 60000);

afterEach(() => {
	apps.splice(0).forEach((app) => app.$destroy());
	document.body.innerHTML = '';
});

const mount = (props: Record<string, unknown>) => {
	const target = document.createElement('div');
	document.body.appendChild(target);
	apps.push(new Fixture({ target, props }));
	return { target, app: apps.at(-1) };
};
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('client error watch', () => {
	it('gets the rest of the page updating again after a component throws in an update', async () => {
		// The failing update rejects a promise nobody holds (Svelte runs updates in a microtask);
		// in the browser that is the window's unhandledrejection, here the process's.
		const runnerListeners = process.listeners('unhandledRejection');
		process.removeAllListeners('unhandledRejection');
		const rejected: unknown[] = [];
		process.on('unhandledRejection', (reason) => rejected.push(reason));
		try {
			const broken = mount({ value: 0, failAt: 1 });
			const healthy = mount({ value: 0 });
			broken.app.$set({ value: 1 });
			await nextTask();
			await nextTask();
			expect(rejected).toHaveLength(1);
			expect(String(rejected[0])).toContain('update failed');

			// stuck: a healthy component no longer updates either
			healthy.app.$set({ value: 5 });
			await nextTask();
			expect(healthy.target.textContent).toBe('0');

			resumeSvelteUpdates();
			expect(healthy.target.textContent).toBe('5');
			healthy.app.$set({ value: 6 });
			await nextTask();
			expect(healthy.target.textContent).toBe('6');
			// the component that threw keeps what it showed
			expect(broken.target.textContent).toBe('0');
		} finally {
			process.removeAllListeners('unhandledRejection');
			runnerListeners.forEach((listener) => process.on('unhandledRejection', listener as any));
		}
	});
});
