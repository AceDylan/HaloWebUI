// The error page (+error.svelte): the lost halo, its status as a HUD line for the sci-fi layer
// (the stage and the line are drawn only under html.halo-scifi, scifi-instruments.css), and
// the way back on the Halo buttons; Back is left to the Hub inside its frame.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ComponentType, SvelteComponent } from 'svelte';
import type { Writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/no-such-page');

type PageState = { status: number; error: { message: string } };
const nav = vi.hoisted(() => ({ page: null as unknown as Writable<PageState>, framed: false }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	nav.page = writable({ status: 404, error: { message: 'Not Found' } });
	return { page: nav.page };
});
vi.mock('$lib/utils/hub-embed', () => ({ isFramed: () => nav.framed }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ErrorPage: ComponentType;
const apps: SvelteComponent[] = [];

beforeAll(async () => {
	ErrorPage = (await import('./+error.svelte')).default;
}, 60000);

afterEach(() => {
	apps.splice(0).forEach((app) => app.$destroy());
	document.body.innerHTML = '';
	nav.framed = false;
});

const mount = async () => {
	const target = document.createElement('div');
	document.body.appendChild(target);
	apps.push(new ErrorPage({ target }));
	await sleep(10);
	return target;
};

describe('error page', () => {
	it('puts the lost halo on the star core stage with the status as a HUD line', async () => {
		nav.page.set({ status: 404, error: { message: 'Not Found' } });
		const el = await mount();
		expect(el.querySelector('.halo-lost__mark svg.sf-stage.halo-lost__stage')).toBeTruthy();
		expect(el.querySelector('.halo-lost__hud')?.textContent).toBe('SIGNAL LOST · 404');
		expect(el.querySelector('.halo-lost__hud')?.getAttribute('aria-hidden')).toBe('true');
		expect(el.querySelector('.halo-lost__code')?.textContent).toBe('404');
		expect(el.querySelector('h1')?.textContent).toBe('Page not found');
	});

	it('names any other failure a fault and shows its message', async () => {
		nav.page.set({ status: 500, error: { message: 'Internal Error' } });
		const el = await mount();
		expect(el.querySelector('.halo-lost__hud')?.textContent).toBe('SIGNAL FAULT · 500');
		expect(el.querySelector('h1')?.textContent).toBe('Internal Error');
	});

	it('leads home on the primary Halo button and back on the secondary', async () => {
		nav.page.set({ status: 404, error: { message: 'Not Found' } });
		const el = await mount();
		const home = el.querySelector('a[href="/"]');
		expect(home?.className).toContain('halo-button--primary');
		const back = el.querySelector('button[data-halo-button="secondary"]');
		expect(back?.textContent?.trim()).toBe('Go back');
	});

	it('leaves Back to the Hub inside its frame', async () => {
		nav.framed = true;
		const el = await mount();
		expect(el.querySelector('a[href="/"]')).toBeTruthy();
		expect(el.querySelector('button[data-halo-button="secondary"]')).toBeFalsy();
	});
});
