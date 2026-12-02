// The empty state of the workspace lists: the line always; under the sci-fi layer the star
// core and the page's own create action (both hidden without it by the component's styles).
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ComponentType, SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/prompts');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let StarcoreEmpty: ComponentType;
const apps: SvelteComponent[] = [];

beforeAll(async () => {
	StarcoreEmpty = (await import('./StarcoreEmpty.svelte')).default;
}, 60000);

afterEach(() => {
	apps.splice(0).forEach((app) => app.$destroy());
	document.body.innerHTML = '';
});

const mount = async (props: Record<string, unknown>) => {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new StarcoreEmpty({ target, props });
	apps.push(app);
	await sleep(5);
	return { el: target, app };
};

describe('star-core empty state', () => {
	it('keeps the plain empty state and adds the star core emblem', async () => {
		const { el } = await mount({ message: 'No prompts yet.' });
		const box = el.querySelector('[data-halo-empty]');
		expect(box?.className).toContain('workspace-empty-state');
		expect(box?.querySelector('svg.sf-empty__emblem')?.getAttribute('aria-hidden')).toBe('true');
		expect(box?.querySelector('p')?.textContent).toBe('No prompts yet.');
		expect(box?.querySelector('.sf-empty__action')).toBeFalsy();
	});

	it("leads to the page's create link", async () => {
		const { el } = await mount({
			message: 'No prompts yet.',
			showAction: true,
			href: '/workspace/prompts/create'
		});
		const link = el.querySelector('.sf-empty__action a');
		expect(link?.getAttribute('href')).toBe('/workspace/prompts/create');
		expect(link?.className).toContain('halo-button--primary');
		expect(link?.textContent?.trim()).toBe('Create');
	});

	it("or calls the page's create handler", async () => {
		const { el, app } = await mount({
			message: 'No notes yet.',
			showAction: true,
			actionLabel: 'New note'
		});
		const created = vi.fn();
		app.$on('action', created);
		const button = el.querySelector('.sf-empty__action button') as HTMLButtonElement;
		expect(button?.getAttribute('data-halo-button')).toBe('primary');
		expect(button?.textContent?.trim()).toBe('New note');
		button.click();
		expect(created).toHaveBeenCalledTimes(1);
	});

	it('offers no create action for a search with no results', async () => {
		const { el } = await mount({
			message: 'No prompts found matching your search',
			showAction: false,
			href: '/workspace/prompts/create'
		});
		expect(el.querySelector('.sf-empty__action')).toBeFalsy();
		expect(el.querySelector('a, button')).toBeFalsy();
	});

	it('shows a heading over the line when given one', async () => {
		const { el } = await mount({ title: 'No installed skill packages', message: 'Install one.' });
		const box = el.querySelector('[data-halo-empty]')!;
		expect(box.querySelector('.font-medium')?.textContent).toBe('No installed skill packages');
		expect(box.querySelector('.mt-1')?.textContent).toBe('Install one.');
	});
});
