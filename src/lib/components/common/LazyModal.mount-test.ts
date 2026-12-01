// A dialog that loads on first open: nothing until then, it opens once loaded, `show` binds both
// ways, events come out, and a failed load closes it again instead of a click that did nothing.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
vi.mock('svelte-sonner', () => ({ toast: { loading: vi.fn(), dismiss: vi.fn(), error: vi.fn() } }));

let LazyModal: any;
let lazy: typeof import('$lib/utils/lazy-load').lazy;
let Dialog: any;
const apps: any[] = [];

beforeAll(async () => {
	LazyModal = (await import('./LazyModal.svelte')).default;
	({ lazy } = await import('$lib/utils/lazy-load'));
	Dialog = (await import('$lib/test-support/ShowDialog.svelte')).default;
}, 60000);

afterEach(() => {
	apps.splice(0).forEach((app) => app.$destroy());
	document.body.innerHTML = '';
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const mount = (props: Record<string, unknown>) => {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new LazyModal({ target, props });
	apps.push(app);
	return { target, app };
};

describe('LazyModal', () => {
	it('loads the dialog on first open and binds show both ways', async () => {
		const importer = vi.fn(async () => ({ default: Dialog }));
		const { target, app } = mount({ modal: lazy(importer), show: false, title: '归档' });
		const changes: unknown[] = [];
		app.$on('change', (event: unknown) => changes.push(event));
		await settle();
		expect(importer).not.toHaveBeenCalled();
		expect(target.querySelector('[data-dialog]')).toBeFalsy();

		app.$set({ show: true });
		await settle();
		await settle();
		expect(importer).toHaveBeenCalledTimes(1);
		expect(target.querySelector('[data-dialog]')?.textContent).toContain('归档');

		target.querySelector('[data-close]')!.dispatchEvent(new (window as any).Event('click'));
		await settle();
		expect(target.querySelector('[data-dialog]')).toBeFalsy();
		expect(changes).toHaveLength(1);
		expect(app.$$.ctx[app.$$.props.show]).toBe(false);
	});

	it('closes again when the dialog cannot load', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { app } = mount({ modal: lazy(() => Promise.reject(new Error('offline')), { feedback: true }), show: true });
		await settle();
		await settle();
		expect(app.$$.ctx[app.$$.props.show]).toBe(false);
	});
});
