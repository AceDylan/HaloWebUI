// Image studio 对比 (2026-12-17): one prompt, 2–3 models at once, side by side. Each model is its
// own run (own id, receipt, failure, retry and filing); a reload picks every receipt up without a
// new POST; the single-model flow is untouched (Images.mount-test.ts keeps its own tests).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import type * as StoresModule from '$lib/stores';

installDominoDom('http://localhost/workspace/images');

const images = vi.hoisted(() => ({
	getImageGenerationModels: vi.fn(),
	getImageUsageConfig: vi.fn(),
	joinImageGeneration: vi.fn(),
	imageGenerations: vi.fn()
}));
vi.mock('$lib/apis/images', () => images);
const studio = vi.hoisted(() => ({
	clearImageStudioItems: vi.fn(),
	deleteImageStudioItem: vi.fn(),
	fileImageGeneration: vi.fn(),
	getImageStudioItemPage: vi.fn(),
	getImageStudioItems: vi.fn(),
	importLegacyImageStudioItems: vi.fn(),
	titleImageStudioItems: vi.fn(),
	setGalleryFavorite: vi.fn(),
	upsertImageStudioItems: vi.fn()
}));
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$lib/apis/auths', () => ({ getSessionUser: vi.fn(async () => ({ id: 'u1' })) }));
vi.mock('$lib/utils/reliable-upload', () => ({ uploadFileReliably: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn(), afterNavigate: vi.fn() }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast: toasts }));
const prepApi = vi.hoisted(() => ({
	startStudioPrep: vi.fn(),
	getStudioPrep: vi.fn(),
	cancelStudioPrep: vi.fn(),
	getStudioFlow: vi.fn(),
	setStudioFlow: vi.fn()
}));
vi.mock('$lib/apis/studio-prep', () => prepApi);
vi.mock('$lib/apis/image-default-model', () => ({ getImageDefaultModelBrief: vi.fn(async () => ({ model: null })) }));
// bits-ui's Select needs pointer events the test DOM lacks: a native <select> stands in.
vi.mock('$lib/components/common/HaloSelect.svelte', async () => ({
	default: (await import('./test-stubs/SelectStub.svelte')).default
}));

const PREFS_KEY = 'workspace:image-studio:prefs:v1';
const SINGLE_KEY = 'workspace:image-studio:pending-run:v2:u1';
const compareKey = (id: string) => `workspace:image-studio:pending-runs:v3:u1:${id}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 30000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out waiting for the view');
		await sleep(25);
	}
};

const GPT = { id: 'gpt-image', name: 'gpt-image', selection_id: 'm-img', provider: 'openai', size_mode: 'exact', supports_background: true, supports_quality: true };
const GEMINI = {
	id: 'gemini-image',
	name: 'gemini-image',
	selection_id: 'm-gem',
	provider: 'gemini',
	generation_mode: 'gemini_generate_content_image',
	size_mode: 'aspect_ratio'
};
const OFFIAGY = { id: 'offiagy-image', name: 'offiagy', selection_id: 'offiagy-image', provider: 'offiagy', size_mode: 'exact' };

let Images: typeof import('./Images.svelte').default;
let app: InstanceType<typeof Images> | null = null;
let stores: typeof StoresModule;

beforeAll(async () => {
	stores = await import('$lib/stores');
	Images = (await import('./Images.svelte')).default;
}, 60000);

beforeEach(() => {
	Object.values(images).forEach((fn) => fn.mockReset());
	Object.values(studio).forEach((fn) => fn.mockReset());
	Object.values(toasts).forEach((fn) => fn.mockReset());
	Object.values(prepApi).forEach((fn) => fn.mockReset());
	localStorage.clear();
	localStorage.token = 't';
	localStorage.setItem('workspace:image-studio:server-migration:v1', JSON.stringify({ userId: 'u1' }));
	stores.user.set({ id: 'u1', role: 'admin', permissions: {} } as unknown as Parameters<typeof stores.user.set>[0]);
	stores.settings.set({} as unknown as Parameters<typeof stores.settings.set>[0]);
	prepApi.getStudioFlow.mockResolvedValue({ flow: { writer: '', reviewer: '', approval: 'manual' } });
	images.getImageUsageConfig.mockResolvedValue({ enabled: true });
	images.getImageGenerationModels.mockResolvedValue([GPT, GEMINI, OFFIAGY]);
	studio.getImageStudioItems.mockResolvedValue([]);
	studio.getImageStudioItemPage.mockResolvedValue({ items: [], next: null });
	studio.upsertImageStudioItems.mockResolvedValue([]);
	studio.fileImageGeneration.mockImplementation(async (_token: string, _runId: string, items: unknown[]) => ({
		created: true,
		items
	}));
	studio.titleImageStudioItems.mockResolvedValue({ title: '', ids: [] });
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

const mount = async () => {
	const { writable } = await import('svelte/store');
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new Images({ target, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
	return target;
};
const ready = async () => {
	const target = await mount();
	await until(() => !!target.querySelector('textarea') && images.getImageGenerationModels.mock.calls.length > 0);
	await until(() => !!target.querySelector('[data-image-prompt-flow]'));
	await sleep(30);
	return target;
};
const q = (target: Element, selector: string) => target.querySelector(selector) as HTMLElement;
const click = async (target: Element, selector: string) => {
	q(target, selector).click();
	await sleep(25);
};
const type = async (target: Element, text: string) => {
	const box = target.querySelector('textarea') as HTMLTextAreaElement;
	box.value = text;
	box.dispatchEvent(new Event('input'));
	await sleep(25);
};
const submit = (target: Element) => target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
const cellState = (target: Element, value: string) =>
	q(target, `[data-image-compare-cell="${value}"]`)?.getAttribute('data-state');
type Filed = { kind: string; id: string; data: Record<string, unknown> };
const filed = (): Filed[] => studio.fileImageGeneration.mock.calls.flatMap((call) => call[2] as Filed[]);
const prefs = () => JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');
const deferred = <T>() => {
	let resolve: (value: T) => void = () => {};
	let reject: (error: unknown) => void = () => {};
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
};

describe('Image studio 对比', () => {
	it('the switch shows only with two models or more', async () => {
		images.getImageGenerationModels.mockResolvedValue([GPT]);
		const target = await ready();
		expect(q(target, '[data-image-compare-toggle]')).toBeFalsy();
	});

	it('sends every model at once with its own id, one picture each, the frame as each takes it', async () => {
		const target = await ready();
		await click(target, '[data-image-compare-toggle]');
		// the current model is picked; the count and GIF are not asked
		expect(q(target, '[data-image-compare-model="m-img"]').getAttribute('aria-pressed')).toBe('true');
		expect(target.querySelector('[data-image-studio-count]')).toBeFalsy();
		expect(target.querySelector('[data-image-studio-format]')).toBeFalsy();
		await click(target, '[data-image-compare-model="m-gem"]');
		await click(target, '[data-image-compare-frame="wide"]');
		await click(target, '[data-image-studio-transparent]');
		await type(target, '雪山日出');
		const gpt = deferred<{ url: string; size?: string }[]>();
		const gem = deferred<{ url: string; size?: string }[]>();
		images.imageGenerations.mockImplementation(async (_token: string, payload: { model: string }) =>
			payload.model === 'm-img' ? gpt.promise : gem.promise
		);
		submit(target);
		await until(() => images.imageGenerations.mock.calls.length === 2);
		const [a, b] = images.imageGenerations.mock.calls.map((call) => call[1]);
		expect(a).toMatchObject({ model: 'm-img', n: 1, aspect_ratio: '16:9', background: 'transparent', prompt: '雪山日出' });
		expect(a.size).toBeUndefined();
		expect(b).toMatchObject({ model: 'm-gem', n: 1, aspect_ratio: '16:9', prompt: '雪山日出' });
		expect(b.background).toBeUndefined();
		expect(a.client_request_id).not.toBe(b.client_request_id);
		// both receipts kept, each under its own key; the single slot is untouched
		expect(localStorage.getItem(compareKey(a.client_request_id))).toBeTruthy();
		expect(localStorage.getItem(compareKey(b.client_request_id))).toBeTruthy();
		expect(localStorage.getItem(SINGLE_KEY)).toBeNull();
		expect(q(target, '[data-image-compare-cell="m-gem"] [data-image-compare-note]').textContent).toContain('不出透明底');
		expect(q(target, '[data-halo-image-generate]').hasAttribute('disabled')).toBe(true);

		// the faster one shows first, the other keeps drawing
		gem.resolve([{ url: '/api/v1/files/gem/content', size: '1344x768' }]);
		await until(() => cellState(target, 'm-gem') === 'done');
		expect(cellState(target, 'm-img')).toBe('active');
		gpt.resolve([{ url: '/api/v1/files/gpt/content', size: '1536x864' }]);
		await until(() => cellState(target, 'm-img') === 'done' && filed().length === 4);
		expect(q(target, '[data-image-compare-run]').getAttribute('data-image-compare-run')).toBe('done');
		const history = filed().filter((row) => row.kind === 'history');
		expect(history.map((row) => row.data.model).sort()).toEqual(['gemini-image', 'gpt-image']);
		expect(history.every((row) => row.data.status === 'success')).toBe(true);
		expect(localStorage.getItem(compareKey(a.client_request_id))).toBeNull();
		expect(localStorage.getItem(compareKey(b.client_request_id))).toBeNull();

		// the preview steps through the models, its name on top
		(q(target, '[data-image-compare-cell="m-img"] [data-render-slot] button') as HTMLButtonElement).click();
		await until(() => !!document.querySelector('[data-image-preview-caption]'));
		expect(document.querySelector('[data-image-preview-caption]')!.textContent!.trim()).toBe('gpt-image');
	});

	it('fewer than two models cannot draw, and the status line says why', async () => {
		const target = await ready();
		await click(target, '[data-image-compare-toggle]');
		await type(target, '雪山日出');
		expect(q(target, '[data-halo-image-generate]').hasAttribute('disabled')).toBe(true);
		expect(q(target, '[data-image-studio-status]').textContent).toContain('对比至少选 2 个模型');
		await click(target, '[data-image-compare-model="offiagy-image"]');
		expect(q(target, '[data-halo-image-generate]').hasAttribute('disabled')).toBe(false);
	});

	it('one failing leaves the other filed; 重试 sends only the failed model again', async () => {
		const target = await ready();
		await click(target, '[data-image-compare-toggle]');
		await click(target, '[data-image-compare-model="m-gem"]');
		await type(target, '雪山日出');
		images.imageGenerations.mockImplementation(async (_token: string, payload: { model: string }) => {
			if (payload.model === 'm-gem') throw '429 Too Many Requests';
			return [{ url: '/api/v1/files/gpt/content' }];
		});
		submit(target);
		await until(() => cellState(target, 'm-gem') === 'failed' && cellState(target, 'm-img') === 'done');
		await until(() => filed().filter((row) => row.kind === 'history').length === 2);
		const statuses = filed()
			.filter((row) => row.kind === 'history')
			.map((row) => `${row.data.model}:${row.data.status}`)
			.sort();
		expect(statuses).toEqual(['gemini-image:failed', 'gpt-image:success']);
		expect(q(target, '[data-image-compare-cell="m-gem"] [data-render-slot-error]').textContent).toContain('429');
		expect(q(target, '[data-image-compare-cell="m-img"] [data-image-compare-retry]')).toBeFalsy();

		const failedId = images.imageGenerations.mock.calls.find((call) => call[1].model === 'm-gem')![1].client_request_id;
		images.imageGenerations.mockImplementation(async () => [{ url: '/api/v1/files/gem/content' }]);
		await click(target, '[data-image-compare-cell="m-gem"] [data-image-compare-retry]');
		await until(() => cellState(target, 'm-gem') === 'done');
		expect(images.imageGenerations).toHaveBeenCalledTimes(3);
		const again = images.imageGenerations.mock.calls[2][1];
		expect(again).toMatchObject({ model: 'm-gem', prompt: '雪山日出', n: 1 });
		expect(again.client_request_id).not.toBe(failedId);
		expect(cellState(target, 'm-img')).toBe('done');
	});

	it('after a reload every receipt is read again, none is sent again; an old single receipt still is too', async () => {
		const now = Date.now();
		const run = (id: string, model: string, label: string, slot: number) => ({
			ownerId: 'u1',
			id,
			startedAt: now - 5000,
			unconfirmed: true,
			payload: { client_request_id: id, prompt: '雪山日出', model, n: 1 },
			record: { prompt: '雪山日出', model: label, size: '自动', parameters: { modelId: model, numberOfImages: '1' } },
			group: { id: 'g1', slot }
		});
		localStorage.setItem(compareKey('c-gpt'), JSON.stringify(run('c-gpt', 'm-img', 'gpt-image', 0)));
		localStorage.setItem(compareKey('c-gem'), JSON.stringify(run('c-gem', 'm-gem', 'gemini-image', 1)));
		// the single run's slot, as every older build wrote it
		const single = run('s-1', 'm-img', 'gpt-image', 0);
		localStorage.setItem(SINGLE_KEY, JSON.stringify({ ...single, group: undefined }));
		images.joinImageGeneration.mockImplementation(async (_token: string, id: string) => [{ url: `/api/v1/files/${id}/content` }]);
		const target = await mount();
		await until(() => filed().filter((row) => row.kind === 'history').length === 3);
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect(images.joinImageGeneration.mock.calls.map((call) => call[1]).sort()).toEqual(['c-gem', 'c-gpt', 's-1']);
		await until(() => cellState(target, 'm-img') === 'done' && cellState(target, 'm-gem') === 'done');
		expect(localStorage.getItem(compareKey('c-gpt'))).toBeNull();
		expect(localStorage.getItem(compareKey('c-gem'))).toBeNull();
		expect(localStorage.getItem(SINGLE_KEY)).toBeNull();
	});

	it('an unconfirmed model is not a failure: it is asked again, never drawn again', async () => {
		const now = Date.now();
		const id = 'c-lost';
		localStorage.setItem(
			compareKey(id),
			JSON.stringify({
				ownerId: 'u1',
				id,
				startedAt: now,
				payload: { client_request_id: id, prompt: '雪山日出', model: 'm-gem', n: 1 },
				record: { prompt: '雪山日出', model: 'gemini-image', size: '自动', parameters: { modelId: 'm-gem' } },
				group: { id: 'g1', slot: 0 }
			})
		);
		const { RECEIPT_UNKNOWN } = await import('$lib/utils/image-studio-run');
		images.joinImageGeneration.mockRejectedValueOnce(RECEIPT_UNKNOWN);
		const target = await mount();
		await until(() => cellState(target, 'm-gem') === 'unknown');
		expect(JSON.parse(localStorage.getItem(compareKey(id))!)).toMatchObject({ id, unconfirmed: true });
		expect(q(target, '[data-image-compare-cell="m-gem"] [data-image-compare-retry]')).toBeFalsy();
		expect(filed()).toHaveLength(0);
		images.joinImageGeneration.mockResolvedValueOnce([{ url: '/found' }]);
		await click(target, '[data-image-compare-check]');
		await until(() => cellState(target, 'm-gem') === 'done');
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect(localStorage.getItem(compareKey(id))).toBeNull();
	});

	it('以后用它 leaves 对比 with that model; the picks are remembered, the switch starts off', async () => {
		images.imageGenerations.mockImplementation(async (_token: string, payload: { model: string }) => [
			{ url: `/api/v1/files/${payload.model}/content` }
		]);
		let target = await ready();
		await click(target, '[data-image-compare-toggle]');
		await click(target, '[data-image-compare-model="m-gem"]');
		await click(target, '[data-image-compare-model="offiagy-image"]');
		await type(target, '雪山日出');
		submit(target);
		await until(() => ['m-img', 'm-gem', 'offiagy-image'].every((value) => cellState(target, value) === 'done'));
		// offiagy is never remembered
		expect(prefs().compareModels).toEqual(['m-img', 'm-gem']);
		await click(target, '[data-image-compare-cell="m-gem"] [data-image-compare-adopt]');
		expect(q(target, '[data-image-compare-toggle]').getAttribute('aria-pressed')).toBe('false');
		expect(prefs().selectionKey).toBe('m-gem');
		expect(target.querySelector('[data-image-native-ratio]')).toBeTruthy();
		// the results stay to look at
		expect(target.querySelectorAll('[data-image-compare-cell]')).toHaveLength(3);

		app?.$destroy();
		document.body.innerHTML = '';
		target = await ready();
		expect(q(target, '[data-image-compare-toggle]').getAttribute('aria-pressed')).toBe('false');
		await click(target, '[data-image-compare-toggle]');
		const picked = [...target.querySelectorAll('[data-image-compare-model][aria-pressed="true"]')].map((el) =>
			el.getAttribute('data-image-compare-model')
		);
		expect(picked).toEqual(['m-img', 'm-gem']);
	});

	it('我来确认: the prompt is enhanced once and the same words go to every model', async () => {
		prepApi.getStudioFlow.mockResolvedValue({ flow: { writer: '', reviewer: '', approval: 'user' } });
		prepApi.startStudioPrep.mockResolvedValue({
			id: 'job-1',
			kind: 'image',
			status: 'done',
			idea: '雪山',
			steps: [],
			run: null,
			result: { idea: '雪山日出，金色晨光，广角', notes: '', sources: [], by: 'gpt-chat' },
			error: '',
			model: 'gpt-chat',
			createdAt: 1
		});
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/x/content' }]);
		const target = await ready();
		await click(target, '[data-image-compare-toggle]');
		await click(target, '[data-image-compare-model="m-gem"]');
		await type(target, '雪山');
		expect(q(target, '[data-image-studio-status]').textContent).toContain('同时出图');
		submit(target);
		await until(() => (target.querySelector('textarea') as HTMLTextAreaElement).value.includes('金色晨光'));
		expect(images.imageGenerations).not.toHaveBeenCalled();
		await sleep(30);
		submit(target);
		await until(() => images.imageGenerations.mock.calls.length === 2);
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
		expect(images.imageGenerations.mock.calls.map((call) => call[1].prompt)).toEqual([
			'雪山日出，金色晨光，广角',
			'雪山日出，金色晨光，广角'
		]);
	});
});

describe('Image studio 增强设置弹窗', () => {
	it('opens the flow card on the workbench; a saved choice is used at once, a failed read again keeps it', async () => {
		prepApi.getStudioFlow.mockImplementation(async (_token: string, _kind: string, withOptions?: boolean) =>
			withOptions === false
				? { flow: { writer: '', reviewer: '', approval: 'manual' } }
				: { flow: { writer: '', reviewer: '', approval: 'manual' }, options: [] }
		);
		prepApi.setStudioFlow.mockResolvedValue({ flow: { writer: '', reviewer: '', approval: 'user' }, options: [] });
		const target = await ready();
		expect(q(target, '[data-image-prompt-flow]').textContent).toBe('增强：gpt-chat · 手动');
		expect(q(target, '[data-halo-image-generate]').textContent?.trim()).not.toBe('先增强');

		await click(target, '[data-image-prompt-flow]');
		await until(() => !!document.querySelector('[data-image-flow-dialog] [data-studio-flow-setting="image"]'));
		const approval = await (async () => {
			let found: HTMLSelectElement | null = null;
			await until(() => {
				found = document.querySelector<HTMLSelectElement>('[data-image-flow-dialog] select[data-select-stub="manual,user"]');
				return !!found && !found.disabled;
			});
			return found as unknown as HTMLSelectElement;
		})();
		Array.from(approval.querySelectorAll('option')).forEach((option) => (option.selected = option.value === 'user'));
		approval.dispatchEvent(new Event('change'));
		await until(() => prepApi.setStudioFlow.mock.calls.length === 1);
		expect(prepApi.setStudioFlow.mock.calls[0].slice(1)).toEqual(['image', { writer: '', reviewer: '', approval: 'user' }]);
		// used before the dialog closes
		await until(() => q(target, '[data-image-prompt-flow]').textContent === '增强：gpt-chat · 你确认');
		await type(target, '窗台上的猫');
		expect(q(target, '[data-halo-image-generate]').textContent?.trim()).toBe('先增强');

		// closing reads it again; a failed read keeps what is in effect
		prepApi.getStudioFlow.mockRejectedValue(new Error('offline'));
		(document.querySelector('[data-image-flow-close]') as HTMLElement).click();
		await until(() => !document.querySelector('[data-image-flow-dialog]'));
		await sleep(50);
		expect(q(target, '[data-image-prompt-flow]').textContent).toBe('增强：gpt-chat · 你确认');
		expect(q(target, '[data-image-reload-flow]')).toBeFalsy();
	});
});
