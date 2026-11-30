// Image studio: a generation the page lost track of (phone reloaded it mid-run,
// 2026-10-05) is picked up with the same request id and recorded once; a lost
// connection is asked again with that id instead of being shown as a failure.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/images');

const images = vi.hoisted(() => ({
	getImageGenerationModels: vi.fn(),
	getImageUsageConfig: vi.fn(),
	imageGenerations: vi.fn()
}));
vi.mock('$lib/apis/images', () => images);
const studio = vi.hoisted(() => ({
	clearImageStudioItems: vi.fn(),
	deleteImageStudioItem: vi.fn(),
	getImageStudioItemPage: vi.fn(),
	getImageStudioItems: vi.fn(),
	importLegacyImageStudioItems: vi.fn(),
	upsertImageStudioItems: vi.fn()
}));
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$lib/utils/reliable-upload', () => ({ uploadFileReliably: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn(), afterNavigate: vi.fn() }));
const toasts = vi.hoisted(() => ({
	success: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
	warning: vi.fn()
}));
vi.mock('svelte-sonner', () => ({ toast: toasts }));
const prepApi = vi.hoisted(() => ({ startStudioPrep: vi.fn(), getStudioPrep: vi.fn(), cancelStudioPrep: vi.fn() }));
vi.mock('$lib/apis/studio-prep', () => prepApi);

const PENDING_KEY = 'workspace:image-studio:pending-run:v1';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 30000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out waiting for the view');
		await sleep(25);
	}
};

let Images: any;
let app: any;
let stores: any;

beforeAll(async () => {
	stores = await import('$lib/stores');
	Images = (await import('./Images.svelte')).default;
}, 60000);

beforeEach(() => {
	Object.values(images).forEach((fn: any) => fn.mockReset());
	Object.values(studio).forEach((fn: any) => fn.mockReset());
	Object.values(toasts).forEach((fn: any) => fn.mockReset());
	Object.values(prepApi).forEach((fn: any) => fn.mockReset());
	localStorage.clear();
	localStorage.token = 't';
	// Nothing left to migrate from this browser.
	localStorage.setItem(
		'workspace:image-studio:server-migration:v1',
		JSON.stringify({ userId: 'u1' })
	);
	stores.user.set({ id: 'u1', role: 'admin', permissions: {} } as any);
	stores.settings.set({} as any);
	images.getImageUsageConfig.mockResolvedValue({ enabled: true });
	images.getImageGenerationModels.mockResolvedValue([
		{
			id: 'gpt-image',
			name: 'gpt-image',
			selection_id: 'm-img',
			provider: 'openai',
			size_mode: 'exact'
		}
	]);
	studio.getImageStudioItems.mockResolvedValue([]);
	studio.getImageStudioItemPage.mockResolvedValue({ items: [], next: null });
	studio.upsertImageStudioItems.mockResolvedValue([]);
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

const mount = async () => {
	const { writable } = await import('svelte/store');
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new Images({ target, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
	return target;
};

const pendingRun = (startedAt: number) => ({
	id: 'run-1',
	startedAt,
	payload: {
		client_request_id: 'run-1',
		prompt: '第二世界海报',
		model: 'm-img',
		image_url: '/ref'
	},
	record: {
		prompt: '第二世界海报',
		model: 'gpt-image',
		size: '1024x1536',
		parameters: { modelId: 'm-img', size: '1024x1536', references: ['/ref'] }
	}
});

const upserted = () => studio.upsertImageStudioItems.mock.calls.flatMap((call: any[]) => call[1]);

describe('Image studio run that outlives the page', () => {
	it('picks up the unfinished run after a reload, with the same id, and records it once', async () => {
		const startedAt = Date.now() - 50_000;
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(startedAt)));
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/new/content' }]);

		await mount();
		await until(() => upserted().length > 0);

		expect(images.imageGenerations).toHaveBeenCalledTimes(1);
		expect(images.imageGenerations.mock.calls[0][1]).toEqual(pendingRun(startedAt).payload);
		expect(toasts.info).toHaveBeenCalledWith('Picking up the image you started generating');

		const items = upserted();
		const history = items.find((item: any) => item.kind === 'history');
		const gallery = items.find((item: any) => item.kind === 'gallery');
		expect(history.data).toMatchObject({
			status: 'success',
			prompt: '第二世界海报',
			images: ['/api/v1/files/new/content'],
			createdAt: startedAt,
			parameters: { references: ['/ref'] }
		});
		expect(gallery.data).toMatchObject({ url: '/api/v1/files/new/content', size: '1024x1536' });
		expect(localStorage.getItem(PENDING_KEY)).toBeNull();
	});

	it('records the pixels the upstream really drew, not the size that was asked', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now() - 50_000)));
		images.imageGenerations.mockResolvedValue([
			{ url: '/api/v1/files/new/content', size: '1254x1254' }
		]);

		await mount();
		await until(() => upserted().length > 0);

		const gallery = upserted().find((item: any) => item.kind === 'gallery');
		expect(gallery.data).toMatchObject({ url: '/api/v1/files/new/content', size: '1254x1254' });
	});

	it('asks again when the connection is lost instead of failing', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now())));
		images.imageGenerations
			.mockRejectedValueOnce('Server connection failed')
			.mockResolvedValueOnce([{ url: '/api/v1/files/again/content' }]);

		await mount();
		await until(() => upserted().length > 0, 10000);

		expect(images.imageGenerations).toHaveBeenCalledTimes(2);
		const ids = images.imageGenerations.mock.calls.map((call: any[]) => call[1].client_request_id);
		expect(ids).toEqual(['run-1', 'run-1']);
		expect(toasts.error).not.toHaveBeenCalled();
		expect(upserted().find((item: any) => item.kind === 'history').data.status).toBe('success');
	});

	it('opened again while this page still waits for the run: sent and recorded once', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now())));
		let finish: (value: unknown) => void = () => {};
		images.imageGenerations.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

		await mount();
		await until(() => images.imageGenerations.mock.calls.length === 1);
		// Leave for a chat and come back while the image is still being made.
		app.$destroy();
		document.body.innerHTML = '';
		await mount();
		await until(() => images.getImageGenerationModels.mock.calls.length === 2);
		await sleep(200);
		expect(images.imageGenerations).toHaveBeenCalledTimes(1);

		finish([{ url: '/api/v1/files/once/content' }]);
		await until(() => upserted().length > 0);
		await sleep(200);
		expect(upserted().filter((item: any) => item.kind === 'history')).toHaveLength(1);
	});

	it('the render chamber: one slot per picture asked for, the real stages, then the pictures', async () => {
		const run = pendingRun(Date.now());
		localStorage.setItem(PENDING_KEY, JSON.stringify({ ...run, payload: { ...run.payload, n: 2 } }));
		let finish: (value: unknown) => void = () => {};
		images.imageGenerations.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
		const target = await mount();
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'rendering');
		const steps = () =>
			[...target.querySelectorAll('[data-image-studio-results] [data-step]')].map(
				(li: any) => `${li.getAttribute('data-step')}:${li.getAttribute('data-state')}`
			);
		// submitted, drawing (one request returns every picture), the gallery still to come
		expect(steps()).toEqual(['submit:done', 'render:active', 'save:pending']);
		const slots = () => [...target.querySelectorAll('[data-render-slot]')].map((el: any) => el.getAttribute('data-state'));
		expect(slots()).toEqual(['rendering', 'rendering']);
		expect(target.querySelector('[data-sc-eyebrow]').textContent).toContain('gpt-image');
		expect(target.querySelector('[data-image-studio-clock]').textContent).toMatch(/已等 \d+s/);

		finish([{ url: '/api/v1/files/a/content' }, { url: '/api/v1/files/b/content' }]);
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'done');
		expect(slots()).toEqual(['ready', 'ready']);
		expect(steps()).toEqual(['submit:done', 'render:done', 'save:done']);
		// its actions sit in the slot's action bar (always shown on a touch screen)
		expect(target.querySelectorAll('[data-render-slot-actions] [data-image-result-reference]')).toHaveLength(2);
		expect(target.querySelector('[data-image-studio-clock]').textContent).toMatch(/用时 \d+s/);
	});

	it('a failed run says why in its slots and is tried again from there, also without the references', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now())));
		images.imageGenerations.mockRejectedValueOnce('429 Too Many Requests').mockResolvedValueOnce([{ url: '/api/v1/files/c/content' }]);
		const target = await mount();
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'failed');
		expect(target.querySelector('[data-render-slot]').getAttribute('data-state')).toBe('failed');
		expect(target.querySelector('[data-render-slot-error]').textContent).toContain('429');
		expect(target.querySelector('[data-render-slot]').textContent).toContain('请求太频繁');
		expect(target.querySelector('[data-image-studio-retry-without-references]')).toBeTruthy();
		target.querySelector('[data-image-studio-retry-without-references]').click();
		await until(() => images.imageGenerations.mock.calls.length === 2);
		const again = images.imageGenerations.mock.calls[1][1];
		expect(again.prompt).toBe('第二世界海报');
		expect(again.client_request_id).not.toBe('run-1');
		expect(again.image_url).toBeUndefined();
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'done');
	});

	it('leaves an expired run alone', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now() - 31 * 60 * 1000)));
		await mount();
		await until(() => images.getImageGenerationModels.mock.calls.length > 0);
		await sleep(200);
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect(localStorage.getItem(PENDING_KEY)).toBeNull();
	});
});

describe('Image studio 提示词增强', () => {
	it('「增强」 rewrites the prompt with gpt-chat (no 精答 / 讨论 for one picture), with a way back', async () => {
		prepApi.startStudioPrep.mockResolvedValue({
			id: 'job1',
			kind: 'image',
			status: 'done',
			idea: '故宫雪景',
			steps: [],
			run: null,
			result: {
				idea: '冬日清晨的故宫太和殿广场，大雪初霁，红墙金瓦覆着薄雪，低角度广角构图，柔和晨光',
				notes: '- 太和殿为重檐庑殿顶',
				sources: [{ n: 1, title: '太和殿', url: 'https://example.com/taihe' }]
			},
			error: '',
			model: 'gpt-chat',
			createdAt: 1
		});
		const target: any = await mount();
		await until(() => !!target.querySelector('textarea'));
		const box = target.querySelector('textarea');
		box.value = '故宫雪景';
		box.dispatchEvent(new Event('input'));
		await sleep(20);
		target.querySelector('[data-image-studio-enhance]').click();
		await until(() => box.value.includes('太和殿广场'));
		const form = prepApi.startStudioPrep.mock.calls[0][1];
		expect(form).toMatchObject({ kind: 'image', idea: '故宫雪景', research: true, deeper: false });
		expect(target.querySelector('[data-studio-prep="done"]').textContent).toContain('1 个网上来源');
		expect(images.imageGenerations).not.toHaveBeenCalled();
		target.querySelector('[data-studio-prep-undo]').click();
		await sleep(20);
		expect(box.value).toBe('故宫雪景');
	});

	it('says why the enhancement could not start', async () => {
		prepApi.startStudioPrep.mockRejectedValue({ detail: '已有 2 个增强在进行，等它们完成再试' });
		const target: any = await mount();
		await until(() => !!target.querySelector('textarea'));
		const box = target.querySelector('textarea');
		box.value = '猫';
		box.dispatchEvent(new Event('input'));
		await sleep(20);
		target.querySelector('[data-image-studio-enhance]').click();
		await sleep(30);
		expect(toasts.error).toHaveBeenCalledWith('已有 2 个增强在进行，等它们完成再试');
		expect(box.value).toBe('猫');
	});
});
