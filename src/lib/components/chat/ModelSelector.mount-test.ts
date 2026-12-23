import type { SvelteComponent } from 'svelte';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return {
		page: writable({ url: new URL('http://localhost/') }),
		navigating: writable(null),
		updated: { subscribe: writable(false).subscribe }
	};
});

vi.mock('bits-ui', async () => {
	const { default: PassThrough } = await import('$lib/test-support/PassThrough.svelte');
	const group = {
		Root: PassThrough,
		Trigger: PassThrough,
		Content: PassThrough,
		Item: PassThrough,
		Separator: PassThrough,
		Sub: PassThrough,
		SubTrigger: PassThrough,
		SubContent: PassThrough,
		CheckboxItem: PassThrough,
		Value: PassThrough,
		Input: PassThrough,
		PrevButton: PassThrough,
		NextButton: PassThrough,
		Page: PassThrough,
		Overlay: PassThrough,
		Portal: PassThrough,
		Title: PassThrough,
		Description: PassThrough,
		Close: PassThrough,
		Thumb: PassThrough
	};
	return {
		Dialog: group,
		DropdownMenu: group,
		Select: group,
		Switch: group,
		Popover: group,
		Pagination: group
	};
});

vi.mock('lucide-svelte', async () => {
	const { default: PassThrough } = await import('$lib/test-support/PassThrough.svelte');
	return {
		ArrowRight: PassThrough,
		Check: PassThrough,
		GripVertical: PassThrough,
		ListOrdered: PassThrough,
		Pin: PassThrough,
		RotateCcw: PassThrough,
		Share2: PassThrough,
		SlidersHorizontal: PassThrough,
		Star: PassThrough
	};
});

vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

vi.mock('sortablejs', () => ({
	default: { create: vi.fn(() => ({ destroy: vi.fn() })) }
}));

vi.mock('$lib/apis/ollama', () => ({
	deleteModel: vi.fn(async () => {}),
	getOllamaVersion: vi.fn(async () => null),
	pullModel: vi.fn(async () => [null, null])
}));

vi.mock('$lib/services/models', () => ({
	MODELS_ERROR_TOAST_ID: 'models-error',
	describeModelsError: (err: unknown) => String(err),
	ensureModels: vi.fn(async () => []),
	refreshModels: vi.fn(async () => [])
}));

const sleep = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

type ComponentCtor = new (opts: {
	target: Element;
	props?: Record<string, unknown>;
	context?: Map<string, unknown>;
}) => SvelteComponent;

let stores: typeof import('$lib/stores');
let ModelSelector: ComponentCtor;
let app: SvelteComponent | null = null;
let target: HTMLElement | null = null;

beforeAll(async () => {
	stores = await import('$lib/stores');
	ModelSelector = (await import('./ModelSelector.svelte')).default as unknown as ComponentCtor;
}, 120_000);

beforeEach(() => {
	localStorage.clear();
	stores.mobile.set(false);
	stores.settings.set({} as never);
	stores.user.set({
		id: 'u1',
		name: 'Admin',
		role: 'admin',
		permissions: { chat: { multiple_models: true } }
	} as never);
	stores.config.set({ features: {} } as never);
	stores.modelsStatus.set('ready');
	stores.modelsError.set(null);
	stores.models.set([
		{ id: 'model-a', name: 'Model Alpha', owned_by: 'openai', info: { meta: {} } },
		{ id: 'model-b', name: 'Model Beta', owned_by: 'openai', info: { meta: {} } },
		{ id: 'model-c', name: 'Model Gamma', owned_by: 'openai', info: { meta: {} } }
	] as never);
});

afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
	target = null;
	document.body.innerHTML = '';
});

const mountSelector = async (props: Record<string, unknown> = {}) => {
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new ModelSelector({
		target,
		props: {
			selectedModels: ['model-a'],
			...props
		},
		context: new Map([['i18n', writable({ t: (s: string) => s, language: 'zh-CN' })]])
	});
	await sleep(30);
	return target;
};

describe('ModelSelector current model distinction and error boundary', () => {
	it('marks only the active model with aria-current="true" and 当前 badge, independent of keyboard arrow highlight, and updates on selection', async () => {
		const root = await mountSelector({ selectedModels: ['model-a'] });

		const getItems = () =>
			Array.from(root.querySelectorAll('button[aria-label="model-item"]')) as HTMLButtonElement[];

		expect(getItems()).toHaveLength(3);

		// Initially model-a is current
		const currentItems = () =>
			getItems().filter((el) => el.getAttribute('aria-current') === 'true');
		expect(currentItems().map((el) => el.getAttribute('data-value'))).toEqual(['model-a']);
		expect(currentItems()[0].querySelector('[data-halo-current-model-badge]')?.textContent?.trim()).toBe('当前');

		// Other items must not carry aria-current or the 当前 badge
		const nonCurrent = getItems().filter((el) => el.getAttribute('data-value') !== 'model-a');
		for (const el of nonCurrent) {
			expect(el.getAttribute('aria-current')).toBeFalsy();
			expect(el.querySelector('[data-halo-current-model-badge]')).toBeFalsy();
		}

		// Move keyboard highlight via ArrowDown on search input -> highlight moves, aria-current stays on model-a
		const searchInput = root.querySelector('#model-search-input') as HTMLInputElement;
		expect(searchInput).toBeTruthy();
		const down = Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), {
			code: 'ArrowDown'
		});
		searchInput.dispatchEvent(down);
		await sleep(20);

		const highlighted = getItems().filter((el) => el.getAttribute('data-arrow-selected') === 'true');
		expect(highlighted.map((el) => el.getAttribute('data-value'))).toEqual(['model-b']);
		expect(currentItems().map((el) => el.getAttribute('data-value'))).toEqual(['model-a']);
		expect(highlighted[0].getAttribute('aria-current')).toBeFalsy();
		expect(highlighted[0].querySelector('[data-halo-current-model-badge]')).toBeFalsy();

		// Clicking model-c updates the active selection and moves aria-current + 当前 badge
		const modelC = getItems().find((el) => el.getAttribute('data-value') === 'model-c')!;
		modelC.click();
		await sleep(25);

		expect(currentItems().map((el) => el.getAttribute('data-value'))).toEqual(['model-c']);
		expect(currentItems()[0].querySelector('[data-halo-current-model-badge]')?.textContent?.trim()).toBe('当前');
		const modelA = getItems().find((el) => el.getAttribute('data-value') === 'model-a')!;
		expect(modelA.getAttribute('aria-current')).toBeFalsy();
		expect(modelA.querySelector('[data-halo-current-model-badge]')).toBeFalsy();
	});

	it('gives every row the same action columns, so a model without an edit link or a tick box keeps the icons aligned', async () => {
		stores.settings.set({ pinnedModels: ['model-a'], models: ['model-a'] } as never);
		stores.models.set([
			{ id: 'model-a', name: 'Model Alpha', owned_by: 'openai', info: { meta: {} } },
			// no info: no edit link (auto-chat)
			{ id: 'auto-chat', name: 'auto-chat', owned_by: 'openai' },
			// image model: cannot join a discussion, no tick box
			{ id: 'gpt-image-2', name: 'gpt-image-2', owned_by: 'openai', info: { meta: {} } }
		] as never);

		const root = await mountSelector();
		const rows = Array.from(root.querySelectorAll('[data-halo-model-actions]')) as HTMLElement[];
		expect(rows).toHaveLength(3);
		// edit, default, pin, tick
		expect(rows.map((row) => row.children.length)).toEqual([4, 4, 4]);
		expect(rows.map((row) => Boolean(row.querySelector('a')))).toEqual([true, false, true]);
		expect(rows.map((row) => Boolean(row.querySelector('[data-halo-model-pick]')))).toEqual([
			true,
			true,
			false
		]);
	});

	it('displays error message and reason cleanly when models fail to load and list is empty', async () => {
		stores.models.set([]);
		stores.modelsStatus.set('error');
		stores.modelsError.set('上游连接超时');

		const root = await mountSelector({ selectedModels: [''] });
		const alert = root.querySelector('[role="alert"]') as HTMLElement;
		expect(alert).toBeTruthy();
		expect(alert.textContent).toContain('Failed to load models');
		expect(alert.textContent).toContain('上游连接超时');
	});
});
