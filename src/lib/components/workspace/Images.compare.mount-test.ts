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
	upsertImageStudioItems: vi.fn(),
	keepComparePick: vi.fn(),
	getKeptCompares: vi.fn(),
	getImageTaste: vi.fn()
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
const standing = vi.hoisted(() => ({ getImageDefaultModelBrief: vi.fn(), setImageDefaultModel: vi.fn() }));
vi.mock('$lib/apis/image-default-model', () => standing);
const orbit = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn() }));
vi.mock('$lib/apis/hermes', async (original) => ({ ...(await original<Record<string, unknown>>()), ...orbit }));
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
	// 蒙眼选 (the names covered until one is picked) has its own tests below; everything else here is
	// 对比 as it is with 游戏点缀 off
	stores.settings.set({ playLayer: false } as unknown as Parameters<typeof stores.settings.set>[0]);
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
	studio.keepComparePick.mockResolvedValue({ kept: 2 });
	studio.getImageTaste.mockResolvedValue({ themes: [] });
	standing.getImageDefaultModelBrief.mockReset().mockResolvedValue({ model: null });
	standing.setImageDefaultModel.mockReset().mockResolvedValue({});
	orbit.getOrbitState.mockReset().mockResolvedValue({ n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 });
	orbit.saveOrbitState.mockReset().mockImplementation(async (_token: string, save: unknown) => save);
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

	it('再画 and 复用 replace the form, 对比 too, and wait while it draws; a template keeps 对比 with its frame', async () => {
		const proto = Object.getPrototypeOf(document.createElement('textarea'));
		if (typeof proto.setSelectionRange !== 'function') proto.setSelectionRange = () => {};
		const row = (kind: string, id: string, data: Record<string, unknown>) => ({
			id,
			user_id: 'u1',
			kind,
			data: { id, createdAt: 1000, ...data },
			created_at: 1,
			updated_at: 1
		});
		const rows = [
			row('gallery', 'g1', { url: '/api/v1/files/g1/content', prompt: '一只橘猫', model: 'gpt-image', size: '1254x1254' }),
			row('history', 'h1', { prompt: '雨夜', model: 'gemini-image', parameters: { modelId: 'm-gem' }, status: 'success', images: [] })
		];
		studio.getImageStudioItemPage.mockImplementation(async (_t: string, kind: string) => ({
			items: rows.filter((item) => item.kind === kind),
			next: null
		}));
		const template = (id: string, config: Record<string, unknown>) => ({
			id,
			kind: 'template',
			data: { id, name: id, tags: [], createdAt: 1, updatedAt: 1, config }
		});
		studio.getImageStudioItems.mockResolvedValue([
			template('tpl-portrait', { prompt: '海报：', size: '1024x1536' }),
			template('tpl-wide', { prompt: '封面：', aspectRatio: '16:9' }),
			template('tpl-plain', { prompt: '贴纸：' })
		]);
		const target = await ready();
		const frameOn = () => q(target, '[data-image-compare-frame][aria-checked="true"]')?.getAttribute('data-image-compare-frame');
		const compareOn = () => q(target, '[data-image-compare-toggle]').getAttribute('aria-pressed');
		const box = () => (target.querySelector('textarea') as HTMLTextAreaElement | null)?.value;
		const openTab = async (label: string) => {
			await until(() => studio.getImageStudioItemPage.mock.calls.length >= 2);
			([...target.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.trim() === label) as HTMLElement).click();
			await sleep(30);
		};
		await click(target, '[data-image-compare-toggle]');
		await click(target, '[data-image-compare-model="m-gem"]');

		// a template adds to the form: 对比 stays, its frame follows; one without a frame leaves it
		await until(() => !!target.querySelector('[data-image-studio-template="tpl-portrait"]'));
		await click(target, '[data-image-studio-template="tpl-portrait"]');
		expect(compareOn()).toBe('true');
		expect(frameOn()).toBe('portrait');
		await click(target, '[data-image-studio-template="tpl-wide"]');
		expect(frameOn()).toBe('wide');
		await click(target, '[data-image-studio-template="tpl-plain"]');
		expect(frameOn()).toBe('wide');

		// while 对比 draws, 再画 and 复用 change nothing
		const gpt = deferred<{ url: string }[]>();
		images.imageGenerations.mockImplementation(() => gpt.promise);
		submit(target);
		await until(() => images.imageGenerations.mock.calls.length === 2);
		const drawing = box();
		await openTab('Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-redraw="g1"]'));
		await click(target, '[data-image-gallery-redraw="g1"]');
		expect(toasts.info).toHaveBeenCalledWith('这张还在画，画完再试。');
		await openTab('History');
		await until(() => !!target.querySelector('[data-image-history-reuse="h1"]'));
		await click(target, '[data-image-history-reuse="h1"]');
		await openTab('Workbench');
		expect(box()).toBe(drawing);
		expect(compareOn()).toBe('true');
		gpt.resolve([{ url: '/api/v1/files/x/content' }]);
		await until(() => q(target, '[data-image-compare-run]')?.getAttribute('data-image-compare-run') === 'done');

		// 再画: one model, the picture's own, drawn alone
		await openTab('Gallery');
		await click(target, '[data-image-gallery-redraw="g1"]');
		await until(() => box() === '一只橘猫');
		expect(compareOn()).toBe('false');
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/y/content' }]);
		submit(target);
		await until(() => images.imageGenerations.mock.calls.length === 3);
		expect(images.imageGenerations.mock.calls[2][1]).toMatchObject({ prompt: '一只橘猫', model: 'm-img', size: '1024x1024' });
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'done');

		// 复用: the same
		await click(target, '[data-image-compare-toggle]');
		expect(compareOn()).toBe('true');
		await openTab('History');
		await click(target, '[data-image-history-reuse="h1"]');
		await until(() => box() === '雨夜');
		expect(compareOn()).toBe('false');
	});

	it('增强 in 对比 tells the writer every model and the 对比 frame', async () => {
		prepApi.startStudioPrep.mockResolvedValue({
			id: 'job-1',
			kind: 'image',
			status: 'done',
			idea: '雪山',
			steps: [],
			run: null,
			result: { idea: '雪山日出，金色晨光', notes: '', sources: [], by: 'gpt-chat' },
			error: '',
			model: 'gpt-chat',
			createdAt: 1
		});
		const target = await ready();
		await click(target, '[data-image-compare-toggle]');
		await click(target, '[data-image-compare-model="m-gem"]');
		await type(target, '雪山');
		await click(target, '[data-image-studio-enhance]');
		await until(() => prepApi.startStudioPrep.mock.calls.length === 1);
		expect(prepApi.startStudioPrep.mock.calls[0][1].settings).toBe('- 模型：gpt-image、gemini-image（同一提示词同时出图对比）');
		await until(() => (target.querySelector('textarea') as HTMLTextAreaElement).value.includes('金色晨光'));
		await click(target, '[data-image-compare-frame="wide"]');
		await click(target, '[data-image-studio-enhance]');
		await until(() => prepApi.startStudioPrep.mock.calls.length === 2);
		expect(prepApi.startStudioPrep.mock.calls[1][1].settings).toBe(
			'- 模型：gpt-image、gemini-image（同一提示词同时出图对比）\n- 画幅：宽屏 16:9'
		);
	});

	it('says 没画成 when every model failed, 部分没出 when some did, 没存进图库 when filing failed', async () => {
		const target = await ready();
		const status = () => q(target, '[data-image-compare-run] [data-status]')?.textContent?.trim();
		await click(target, '[data-image-compare-toggle]');
		await click(target, '[data-image-compare-model="m-gem"]');
		await type(target, '雪山日出');
		images.imageGenerations.mockRejectedValue('500 upstream');
		submit(target);
		await until(() => cellState(target, 'm-gem') === 'failed' && cellState(target, 'm-img') === 'failed');
		await until(() => status() === '没画成');

		images.imageGenerations.mockImplementation(async (_token: string, payload: { model: string }) => {
			if (payload.model === 'm-gem') throw '500 upstream';
			return [{ url: '/api/v1/files/gpt/content' }];
		});
		submit(target);
		await until(() => cellState(target, 'm-img') === 'done' && cellState(target, 'm-gem') === 'failed');
		await until(() => status() === '部分没出');

		images.imageGenerations.mockImplementation(async () => [{ url: '/api/v1/files/both/content' }]);
		studio.fileImageGeneration.mockRejectedValue(new Error('offline'));
		submit(target);
		await until(() => cellState(target, 'm-img') === 'done' && cellState(target, 'm-gem') === 'done');
		await until(() => status() === '没存进图库');
	});

	it('two groups picked up together each keep their own row places', async () => {
		const now = Date.now();
		const run = (id: string, model: string, label: string, group: string, slot: number, startedAt: number) => ({
			ownerId: 'u1',
			id,
			startedAt,
			payload: { client_request_id: id, prompt: '雪山日出', model, n: 1 },
			record: { prompt: '雪山日出', model: label, size: '自动', parameters: { modelId: model, numberOfImages: '1' } },
			group: { id: group, slot }
		});
		for (const r of [
			run('a0', 'm-img', 'gpt-image', 'ga', 0, now - 9000),
			run('a1', 'm-gem', 'gemini-image', 'ga', 1, now - 9000),
			run('b0', 'm-img', 'gpt-image', 'gb', 0, now - 4000),
			run('b1', 'm-gem', 'gemini-image', 'gb', 1, now - 4000)
		])
			localStorage.setItem(compareKey(r.id), JSON.stringify(r));
		images.joinImageGeneration.mockImplementation(async (_token: string, id: string) => [{ url: `/api/v1/files/${id}/content` }]);
		const target = await mount();
		await until(() => target.querySelectorAll('[data-image-compare-cell][data-state="done"]').length === 4);
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect([...target.querySelectorAll('[data-image-compare-cell] img')].map((img) => img.getAttribute('src'))).toEqual([
			'/api/v1/files/a0/content',
			'/api/v1/files/a1/content',
			'/api/v1/files/b0/content',
			'/api/v1/files/b1/content'
		]);
	});

	it('opened again while the previous page still waits: the new page shows the row, nothing is sent again', async () => {
		const now = Date.now();
		const run = (id: string, model: string, label: string, slot: number) => ({
			ownerId: 'u1',
			id,
			startedAt: now - 3000,
			payload: { client_request_id: id, prompt: '雪山日出', model, n: 1 },
			record: { prompt: '雪山日出', model: label, size: '自动', parameters: { modelId: model, numberOfImages: '1' } },
			group: { id: 'g1', slot }
		});
		localStorage.setItem(compareKey('c-gpt'), JSON.stringify(run('c-gpt', 'm-img', 'gpt-image', 0)));
		localStorage.setItem(compareKey('c-gem'), JSON.stringify(run('c-gem', 'm-gem', 'gemini-image', 1)));
		// the server answers every listener of a run from that one run
		const answers: Record<string, ReturnType<typeof deferred<{ url: string }[]>>> = {
			'c-gpt': deferred(),
			'c-gem': deferred()
		};
		images.joinImageGeneration.mockImplementation((_token: string, id: string) => answers[id].promise);
		const claimed = new Set<string>();
		studio.fileImageGeneration.mockImplementation(async (_token: string, runId: string, items: unknown[]) => {
			const created = !claimed.has(runId);
			claimed.add(runId);
			return { created, items };
		});
		let target = await mount();
		await until(() => images.joinImageGeneration.mock.calls.length === 2);
		app?.$destroy();
		document.body.innerHTML = '';
		target = await mount();
		await until(() => images.joinImageGeneration.mock.calls.length === 4);
		expect(cellState(target, 'm-img')).toBe('active');
		expect(cellState(target, 'm-gem')).toBe('active');
		answers['c-gpt'].resolve([{ url: '/api/v1/files/c-gpt/content' }]);
		answers['c-gem'].reject('500 upstream');
		await until(() => cellState(target, 'm-img') === 'done' && cellState(target, 'm-gem') === 'failed');
		await until(() => studio.fileImageGeneration.mock.calls.length === 4);
		await sleep(100);
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect([...claimed].sort()).toEqual(['c-gem', 'c-gpt']);
		expect(localStorage.getItem(compareKey('c-gpt'))).toBeNull();
		expect(localStorage.getItem(compareKey('c-gem'))).toBeNull();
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

describe('Image studio 蒙眼选', () => {
	type Drawn = { url: string; size?: string }[];
	const names = /gpt-image|gemini|m-img|m-gem|offiagy/;
	const results = (target: Element) => q(target, '[data-image-compare]');
	const start = async () => {
		stores.settings.set({} as unknown as Parameters<typeof stores.settings.set>[0]);
		const target = await ready();
		await click(target, '[data-image-compare-toggle]');
		await click(target, '[data-image-compare-model="m-gem"]');
		await type(target, '雪山日出');
		const gpt = deferred<Drawn>();
		const gem = deferred<Drawn>();
		images.imageGenerations.mockImplementation(async (_token: string, payload: { model: string }) =>
			payload.model === 'm-img' ? gpt.promise : gem.promise
		);
		return { target, gpt, gem };
	};
	const drawn = (name: string) => [{ url: `/api/v1/files/${name}/content`, size: '1024x1024' }];
	/** the number a model's picture stands under */
	const place = (target: Element, file: string) =>
		q(target, `img[src="/api/v1/files/${file}/content"]`).closest('[data-image-compare-cell]')!.getAttribute('data-image-compare-cell');

	it('covers every name, lights the pictures together, and says who it was once one is picked', async () => {
		const { target, gpt, gem } = await start();
		expect(q(target, '[data-image-studio-status]').textContent).toContain('到齐了一起亮出来');
		submit(target);
		await until(() => images.imageGenerations.mock.calls.length === 2);
		gem.resolve(drawn('one'));
		await until(() => q(target, '[data-image-compare-blind]').textContent!.includes('1/2'));
		// nothing says which one was first
		expect(target.querySelectorAll('[data-image-compare] img')).toHaveLength(0);
		expect([...target.querySelectorAll('[data-image-compare-cell]')].map((el) => el.getAttribute('data-state'))).toEqual(['active', 'active']);
		expect(results(target).outerHTML).not.toMatch(names);

		gpt.resolve(drawn('two'));
		await until(() => target.querySelectorAll('[data-image-compare] img').length === 2);
		expect([...target.querySelectorAll('[data-image-compare-model]')].filter((el) => el.closest('[data-image-compare]')).map((el) => el.textContent)).toEqual(['1 号', '2 号']);
		expect(results(target).outerHTML).not.toMatch(names);
		expect(results(target).textContent).not.toContain('用时');

		// large: a number too
		const at = place(target, 'two');
		(q(target, `[data-image-compare-cell="${at}"] [data-render-slot] button`) as HTMLButtonElement).click();
		await until(() => !!document.querySelector('[data-image-preview-caption]'));
		expect(document.querySelector('[data-image-preview-caption]')!.textContent!.trim()).toBe(`${at} 号`);

		await click(target, `[data-image-compare-pick="${at}"]`);
		await until(() => !!target.querySelector('[data-halo-blind-result]'));
		expect(q(target, '[data-halo-blind-result]').textContent).toContain('这张是 gpt-image 画的');
		expect(q(target, '[data-halo-blind-result]').textContent).toContain('挑中它 1 次，它一共出场 1 次');
		expect(q(target, '[data-halo-blind-result]').textContent).toContain('+30');
		expect(q(target, '[data-image-compare-cell="m-img"] .ic-cup')).toBeTruthy();
		expect(q(target, '[data-image-compare-cell="m-gem"] [data-image-compare-adopt]')).toBeTruthy();
		await until(() => studio.keepComparePick.mock.calls.length === 1);
		const [, row, shown, won, end] = studio.keepComparePick.mock.calls[0];
		expect(end).toBe('won');
		// each picture knows its row and its place in it from the moment it is filed
		const places = filed().filter((item) => item.kind === 'gallery').map((item) => item.data.compare as { row: string; slot: number; model: string });
		expect(places.sort((a, b) => a.slot - b.slot)).toEqual([{ row, slot: 0, model: 'm-img' }, { row, slot: 1, model: 'm-gem' }]);
		expect(shown.map((row: { model: string }) => row.model).sort()).toEqual(['m-gem', 'm-img']);
		const filedGpt = filed().find((row) => row.kind === 'gallery' && row.data.url === '/api/v1/files/two/content')!;
		expect(won).toBe(filedGpt.id);
	});

	it('看名字 is 对比 as it was: at once, in the order they were sent, and nothing is counted', async () => {
		const { target, gpt, gem } = await start();
		submit(target);
		await until(() => images.imageGenerations.mock.calls.length === 2);
		gem.resolve(drawn('one'));
		await until(() => q(target, '[data-image-compare-blind]').textContent!.includes('1/2'));
		await click(target, '[data-image-compare-peek]');
		expect(cellState(target, 'm-gem')).toBe('done');
		expect(cellState(target, 'm-img')).toBe('active');
		gpt.resolve(drawn('two'));
		await until(() => cellState(target, 'm-img') === 'done');
		await sleep(60);
		expect([...target.querySelectorAll('[data-image-compare-cell]')].map((el) => el.getAttribute('data-image-compare-cell'))).toEqual(['m-img', 'm-gem']);
		expect(target.querySelector('[data-halo-blind-result]')).toBeFalsy();
		// another device need not cover them again
		await until(() => studio.keepComparePick.mock.calls.length === 1);
		expect(studio.keepComparePick.mock.calls[0].slice(3)).toEqual([null, 'peek']);
	});

	describe('最近的对比', () => {
		const kept = (row: string, end: unknown) => ({
			row, at: Date.now() - 86400_000, prompt: '一只橘猫在窗台', end,
			pictures: [
				{ id: `gallery_workbench_${row}-a_0`, url: `/api/v1/files/${row}-a/content`, size: '1024x1536', label: 'gpt-image', model: 'm-img', slot: 0 },
				{ id: `gallery_workbench_${row}-b_0`, url: `/api/v1/files/${row}-b/content`, size: '1024x1024', label: 'gemini-image', model: 'm-gem', slot: 1 }
			]
		});
		const list = async (rows: unknown[]) => {
			studio.getKeptCompares.mockResolvedValue({ rows });
			const { target } = await start();
			await click(target, '[data-image-compares-open]');
			await until(() => document.querySelectorAll('[data-image-compares-row]').length === rows.length);
			return target;
		};
		const entry = (n: number) => document.querySelectorAll('[data-image-compares-row]')[n] as HTMLButtonElement;

		it('opens an earlier row side by side; one not picked yet is covered and can be picked here', async () => {
			const target = await list([kept('r2', null), kept('r1', 1)]);
			expect(entry(0).textContent).toContain('还没挑');
			expect(entry(0).textContent).not.toMatch(names);
			expect(entry(1).textContent).toContain('你挑的是 gemini-image');
			entry(0).click();
			await until(() => target.querySelectorAll('[data-image-compare] img').length === 2);
			expect(results(target).outerHTML).not.toMatch(names);
			await click(target, `[data-image-compare-pick="${place(target, 'r2-b')}"]`);
			await until(() => !!target.querySelector('[data-halo-blind-result]'));
			expect(q(target, '[data-halo-blind-result]').textContent).toContain('这张是 gemini-image 画的');
			await until(() => studio.keepComparePick.mock.calls.length === 1);
			expect(studio.keepComparePick.mock.calls[0].slice(1)).toEqual([
				'r2', [{ id: 'gallery_workbench_r2-a_0', model: 'm-img' }, { id: 'gallery_workbench_r2-b_0', model: 'm-gem' }], 'gallery_workbench_r2-b_0', 'won'
			]);
			expect(images.imageGenerations).not.toHaveBeenCalled();
		});

		it('a row settled on another device says so and counts nothing again', async () => {
			const target = await list([kept('r3', 0)]);
			entry(0).click();
			await until(() => !!target.querySelector('[data-halo-blind-result]'));
			const said = q(target, '[data-halo-blind-result]').textContent!;
			expect(said).toContain('这张是 gpt-image 画的');
			expect(said).not.toContain('+30');
			expect(q(target, '[data-image-compare-cell="m-img"] .ic-cup')).toBeTruthy();
			await sleep(60);
			expect(studio.keepComparePick).not.toHaveBeenCalled();
		});
	});

	it('one that failed keeps its reason for later; with one picture only there is nothing to pick', async () => {
		const { target, gpt, gem } = await start();
		submit(target);
		await until(() => images.imageGenerations.mock.calls.length === 2);
		gpt.resolve(drawn('two'));
		gem.reject('gemini-image: quota');
		await until(() => cellState(target, 'm-gem') === 'failed');
		expect(target.querySelector('[data-image-compare-blind]')).toBeFalsy();
		expect(results(target).textContent).toContain('gpt-image');
	});

	it('offers the favourite as the default once it is clear, and only sets it when asked', async () => {
		const { hash } = await import('$lib/components/orbit/rand');
		const key = (model: string) => `taste.i.${hash(model).toString(36)}`;
		orbit.getOrbitState.mockResolvedValue({ n: { [`${key('m-img')}.p`]: 8, [`${key('m-img')}.w`]: 6, [`${key('m-gem')}.p`]: 8, [`${key('m-gem')}.w`]: 2 }, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 });
		const { target, gpt, gem } = await start();
		submit(target);
		await until(() => images.imageGenerations.mock.calls.length === 2);
		gpt.resolve(drawn('two'));
		gem.resolve(drawn('one'));
		await until(() => target.querySelectorAll('[data-image-compare] img').length === 2);
		await click(target, `[data-image-compare-pick="${place(target, 'two')}"]`);
		await until(() => !!target.querySelector('[data-halo-blind-result] .offer button'));
		expect(q(target, '[data-halo-blind-result]').textContent).toContain('Hermes 里的配图和封面也会跟着换');
		expect(standing.setImageDefaultModel).not.toHaveBeenCalled();
		await click(target, '[data-halo-blind-result] .offer button');
		await until(() => standing.setImageDefaultModel.mock.calls.length === 1);
		expect(standing.setImageDefaultModel).toHaveBeenCalledWith('t', 'm-img');
		await until(() => !target.querySelector('[data-halo-blind-result] .offer'));
	});
});
