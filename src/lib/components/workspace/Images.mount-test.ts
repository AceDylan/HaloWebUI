// Image studio: a generation the page lost track of (phone reloaded it mid-run,
// 2026-10-05) is picked up with the same request id and recorded once; a lost
// connection is asked again with that id instead of being shown as a failure.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import { RECEIPT_ABSENT, RECEIPT_UNKNOWN } from '$lib/utils/image-studio-run';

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
	getGalleryAlbums: vi.fn(),
	sortGalleryAlbums: vi.fn(),
	setGalleryAlbum: vi.fn(),
	getImageTaste: vi.fn()
}));
vi.mock('$lib/apis/image-studio', () => ({ ...studio, ALBUM_NAMES: { pets: '萌宠', land: '风景' } }));
vi.mock('$lib/utils/reliable-upload', () => ({ uploadFileReliably: vi.fn() }));
const goto = vi.hoisted(() => vi.fn());
const fileApi = vi.hoisted(() => ({ getFileById: vi.fn() }));
vi.mock('$lib/apis/files', () => fileApi);
vi.mock('$app/navigation', () => ({ goto, replaceState: vi.fn(), afterNavigate: vi.fn() }));
const toasts = vi.hoisted(() => ({
	success: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
	warning: vi.fn()
}));
vi.mock('svelte-sonner', () => ({ toast: toasts }));
const prepApi = vi.hoisted(() => ({
	startStudioPrep: vi.fn(),
	getStudioPrep: vi.fn(),
	cancelStudioPrep: vi.fn(),
	getStudioFlow: vi.fn()
}));
vi.mock('$lib/apis/studio-prep', () => prepApi);
const defaultModelApi = vi.hoisted(() => ({ getImageDefaultModelBrief: vi.fn() }));
vi.mock('$lib/apis/image-default-model', () => defaultModelApi);

const authApi = vi.hoisted(() => ({ getSessionUser: vi.fn() }));
vi.mock('$lib/apis/auths', () => authApi);
const PENDING_KEY = 'workspace:image-studio:pending-run:v2:u1';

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
	goto.mockReset();
	fileApi.getFileById.mockReset();
	sessionStorage.clear();
	prepApi.getStudioFlow.mockResolvedValue({ flow: { writer: '', reviewer: '', approval: 'manual' } });
	defaultModelApi.getImageDefaultModelBrief.mockReset();
	defaultModelApi.getImageDefaultModelBrief.mockResolvedValue({ model: null });
	localStorage.clear();
	localStorage.token = 't';
	// Nothing left to migrate from this browser.
	localStorage.setItem(
		'workspace:image-studio:server-migration:v1',
		JSON.stringify({ userId: 'u1' })
	);
	authApi.getSessionUser.mockReset().mockResolvedValue({ id: 'u1' });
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
	studio.getGalleryAlbums.mockResolvedValue({ albums: [], unsorted: 0 });
	studio.getImageTaste.mockResolvedValue({ themes: [] });
	studio.upsertImageStudioItems.mockResolvedValue([]);
	studio.fileImageGeneration.mockImplementation(async (_token, _runId, items) => ({ created: true, items }));
	studio.titleImageStudioItems.mockResolvedValue({ title: '', ids: [] });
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
	ownerId: 'u1',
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

const filed = () => studio.fileImageGeneration.mock.calls.flatMap((call: any[]) => call[2]);

describe('Image studio run that outlives the page', () => {
	it('picks up the unfinished run after a reload, with the same id, and records it once', async () => {
		const startedAt = Date.now() - 50_000;
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(startedAt)));
		images.joinImageGeneration.mockResolvedValue([{ url: '/api/v1/files/new/content' }]);

		await mount();
		await until(() => filed().length > 0);

		expect(images.joinImageGeneration).toHaveBeenCalledTimes(1);
		expect(images.joinImageGeneration.mock.calls[0][1]).toEqual('run-1');
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect(toasts.info).toHaveBeenCalledWith('Picking up the image you started generating');

		const items = filed();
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

	it('independent resumptions use the same output slots and a replay shows just the surviving, starred rows', async () => {
		const pending = JSON.stringify(pendingRun(Date.now() - 1000));
		localStorage.setItem(PENDING_KEY, pending);
		images.joinImageGeneration.mockResolvedValue([{ url: '/a' }, { url: '/b' }]);
		await mount();
		await until(() => studio.titleImageStudioItems.mock.calls.length === 1);
		const original = filed();
		expect(original.map(row => row.id)).toEqual([
			'gallery_workbench_run-1_0', 'gallery_workbench_run-1_1', 'history_workbench_run-1'
		]);

		// A separate page retained the same pending run and an outdated first page.
		app.$destroy();
		document.body.innerHTML = '';
		localStorage.setItem(PENDING_KEY, pending);
		studio.getImageStudioItemPage.mockImplementation(async (_, kind) => ({
			items: original.filter(row => row.kind === kind), next: null
		}));
		studio.fileImageGeneration.mockResolvedValueOnce({ created: false, items: [
			{ ...original[0], data: { ...original[0].data, favorite: true, title: '用户改的标题' } }
		] });
		const target = await mount();
		await until(() => studio.fileImageGeneration.mock.calls.length === 2 && !localStorage.getItem(PENDING_KEY));
		expect(filed().slice(3).map(row => row.id)).toEqual(original.map(row => row.id));
		expect(studio.fileImageGeneration.mock.calls.map(call => call[1])).toEqual(['run-1', 'run-1']);
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect(studio.titleImageStudioItems).toHaveBeenCalledTimes(1);
		const open = (label: string) =>
			([...target.querySelectorAll('[role="tab"]')].find(t => t.textContent?.includes(label)) as HTMLElement).click();
		open('Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-preview]'));
		expect(target.querySelectorAll('[data-image-gallery-preview]')).toHaveLength(1);
		expect(target.querySelector('[aria-label="Favorite"]')?.getAttribute('aria-pressed')).toBe('true');
		expect(target.textContent).toContain('用户改的标题');
		open('History');
		await sleep(20);
		expect(target.querySelector('[data-image-history-reuse]')).toBeFalsy();
	});

	it('after a lost filing receipt, a reload files the original rows on its own, the button is the fallback', async () => {
		const page = await mount();
		await until(() => Boolean(page.querySelector('textarea')));
		const box = page.querySelector('textarea')!;
		box.value = 'only generate once';
		box.dispatchEvent(new Event('input'));
		await sleep(30);
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/finished/content' }]);
		studio.fileImageGeneration.mockRejectedValueOnce(new Error('503'));
		page.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => Boolean(page.querySelector('[data-image-archive-retry]')));
		const original = studio.fileImageGeneration.mock.calls[0];
		expect(localStorage.getItem(PENDING_KEY)).toBeNull();
		app.$destroy();
		document.body.innerHTML = '';
		// Still unreachable on the next visit: tried once on its own, then left to the button.
		studio.fileImageGeneration.mockRejectedValueOnce(new Error('503'));
		let reopened = await mount();
		await until(() => studio.fileImageGeneration.mock.calls.length === 2);
		await until(() => reopened.querySelector<HTMLButtonElement>('[data-image-archive-retry]')?.disabled === false);
		expect(reopened.querySelector('[data-image-archive-pending]')?.className).toContain('border-amber-500/20');
		// Server applied the first filing; the user since deleted all corresponding gallery rows.
		studio.fileImageGeneration.mockResolvedValueOnce({ created: false, items: [] });
		(reopened.querySelector('[data-image-archive-retry]') as HTMLElement).click();
		await until(() => !reopened.querySelector('[data-image-archive-retry]'));
		expect(studio.fileImageGeneration.mock.calls[2]).toEqual(original);
		expect(studio.titleImageStudioItems).not.toHaveBeenCalled();
		expect(studio.upsertImageStudioItems).not.toHaveBeenCalled();
		app.$destroy();
		document.body.innerHTML = '';
		reopened = await mount();
		await sleep(60);
		expect(reopened.querySelector('[data-image-archive-retry]')).toBeFalsy();
		expect(studio.fileImageGeneration).toHaveBeenCalledTimes(3);
		expect(images.imageGenerations).toHaveBeenCalledTimes(1);
		expect(images.joinImageGeneration).not.toHaveBeenCalled();
	});

	it('does not dispatch two prompt enhancements before the first returns a job ID', async () => {
		const page = await mount();
		await until(() => Boolean(page.querySelector('textarea')));
		const box = page.querySelector('textarea')!;
		box.value = 'enhance this';
		box.dispatchEvent(new Event('input'));
		await until(() => Boolean(page.querySelector('[data-image-studio-enhance]')));
		let finish!: (value: unknown) => void;
		prepApi.startStudioPrep.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
		const button = page.querySelector<HTMLButtonElement>('[data-image-studio-enhance]')!;
		button.click();
		button.click(); // same tick; the reactive disabled attribute has not rendered yet
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
		finish({ id: 'prep-once', status: 'done', result: { idea: 'enhanced once', notes: '', sources: [] }, steps: [] });
		await until(() => box.value === 'enhanced once');
		expect(images.imageGenerations).not.toHaveBeenCalled();
	});

	it('records the pixels the upstream really drew, not the size that was asked', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now() - 50_000)));
		images.joinImageGeneration.mockResolvedValue([
			{ url: '/api/v1/files/new/content', size: '1254x1254' }
		]);

		await mount();
		await until(() => filed().length > 0);

		const gallery = filed().find((item: any) => item.kind === 'gallery');
		expect(gallery.data).toMatchObject({ url: '/api/v1/files/new/content', size: '1254x1254' });
	});

	it('asks again when the connection is lost instead of failing', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now())));
		images.joinImageGeneration
			.mockRejectedValueOnce('Server connection failed')
			.mockResolvedValueOnce([{ url: '/api/v1/files/again/content' }]);

		await mount();
		await until(() => filed().length > 0, 10000);

		expect(images.joinImageGeneration).toHaveBeenCalledTimes(2);
		const ids = images.joinImageGeneration.mock.calls.map((call: any[]) => call[1]);
		expect(ids).toEqual(['run-1', 'run-1']);
		expect(toasts.error).not.toHaveBeenCalled();
		expect(filed().find((item: any) => item.kind === 'history').data.status).toBe('success');
	});

	it('on an exhausted disconnect leaves the receipt unresolved; checking it cannot launch a fresh render', async () => {
		const target = await mount();
		await until(() => !!target.querySelector('textarea'));
		const box = target.querySelector('textarea')!;
		box.value = '窗台上的猫';
		box.dispatchEvent(new Event('input'));
		await sleep(30);
		images.imageGenerations.mockRejectedValue('Server connection failed');
		images.joinImageGeneration.mockRejectedValue('Server connection failed');
		target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => !!target.querySelector('[data-image-check-receipt]'), 22000);
		const id = images.imageGenerations.mock.calls[0][1].client_request_id;
		expect(images.joinImageGeneration.mock.calls.map(c => c[1])).toEqual(Array(4).fill(id));
		expect(JSON.parse(localStorage.getItem(PENDING_KEY)!)).toMatchObject({ id, ownerId: 'u1', unconfirmed: true });
		expect(filed()).toHaveLength(0);
		expect(target.querySelector('[data-image-studio-retry]')).toBeFalsy();
		expect(target.querySelector('[data-halo-image-generate]')!.hasAttribute('disabled')).toBe(true);
		images.joinImageGeneration.mockResolvedValue([{ url: '/found' }]);
		(target.querySelector('[data-image-check-receipt]') as HTMLElement).click();
		await until(() => filed().length > 0);
		expect(images.joinImageGeneration).toHaveBeenLastCalledWith('t', id, expect.any(Number));
		expect(images.imageGenerations).toHaveBeenCalledTimes(1);
		expect(localStorage.getItem(PENDING_KEY)).toBeNull();
	}, 30000);

	it('a request that provably never reached the server is sent again by itself, with the same id', async () => {
		const run = pendingRun(Date.now());
		localStorage.setItem(PENDING_KEY, JSON.stringify(run));
		images.joinImageGeneration.mockRejectedValue(RECEIPT_ABSENT);
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/late/content' }]);
		const target = await mount();
		await until(() => filed().length > 0);
		expect(images.imageGenerations).toHaveBeenCalledTimes(1);
		expect(images.imageGenerations.mock.calls[0][1]).toEqual(run.payload);
		expect(target.querySelector('[data-image-unconfirmed]')).toBeFalsy();
		expect(localStorage.getItem(PENDING_KEY)).toBeNull();
	});

	it('an unconfirmed picture is only let go after a confirmation, and then drawing is possible again', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now())));
		images.joinImageGeneration.mockRejectedValue(RECEIPT_UNKNOWN);
		const target = await mount();
		await until(() => !!target.querySelector('[data-image-unconfirmed]'));
		expect(images.imageGenerations).not.toHaveBeenCalled();
		const answer = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
		vi.stubGlobal('confirm', answer);
		const forget = () => (target.querySelector('[data-image-forget-receipt]') as HTMLElement).click();
		forget();
		await sleep(20);
		expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
		forget();
		await until(() => !target.querySelector('[data-image-unconfirmed]'));
		expect(answer).toHaveBeenCalledTimes(2);
		expect(localStorage.getItem(PENDING_KEY)).toBeNull();
		vi.unstubAllGlobals();
	});

	it('opened again while this page still waits for the run: the new page shows it, nothing sent again, filed once', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now())));
		// the server answers every listener of a run from that one run, and files it once by run id
		const answers: ((value: unknown) => void)[] = [];
		images.joinImageGeneration.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
		const claimed = new Set<string>();
		studio.fileImageGeneration.mockImplementation(async (_token: string, runId: string, items: unknown[]) => {
			const created = !claimed.has(runId);
			claimed.add(runId);
			return { created, items };
		});

		await mount();
		await until(() => images.joinImageGeneration.mock.calls.length === 1);
		// Leave for a chat and come back while the image is still being made.
		app.$destroy();
		document.body.innerHTML = '';
		const target = await mount();
		await until(() => images.joinImageGeneration.mock.calls.length === 2);
		expect(target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run')).toBe('rendering');

		// the page left behind finishes first: it files the run and clears the receipt
		answers[0]([{ url: '/api/v1/files/once/content' }]);
		await until(() => studio.fileImageGeneration.mock.calls.length === 1);
		await sleep(50);
		expect(localStorage.getItem(PENDING_KEY)).toBeNull();
		// …and the page open now still shows the picture
		answers[1]([{ url: '/api/v1/files/once/content' }]);
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'done');
		await until(() => studio.fileImageGeneration.mock.calls.length === 2);
		await sleep(100);
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect(studio.fileImageGeneration.mock.calls.map((call: any[]) => call[1])).toEqual(['run-1', 'run-1']);
		expect(target.querySelector('[data-image-studio-now]')?.textContent).toContain('之前已入过图库');
		expect(localStorage.getItem(PENDING_KEY)).toBeNull();
		expect(toasts.error).not.toHaveBeenCalled();
	});

	it('a run that fails after the page was opened again is said once, by the page open now', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now())));
		const answers: ((reason: unknown) => void)[] = [];
		images.joinImageGeneration.mockImplementation(() => new Promise((_resolve, reject) => answers.push(reject)));
		await mount();
		await until(() => images.joinImageGeneration.mock.calls.length === 1);
		app.$destroy();
		document.body.innerHTML = '';
		const target = await mount();
		await until(() => images.joinImageGeneration.mock.calls.length === 2);
		answers[0]('500 upstream');
		await sleep(100);
		expect(toasts.error).not.toHaveBeenCalled();
		answers[1]('500 upstream');
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'failed');
		await sleep(50);
		expect(toasts.error).toHaveBeenCalledTimes(1);
		expect(images.imageGenerations).not.toHaveBeenCalled();
	});

	it('the render chamber: one slot per picture asked for, the real stages, then the pictures', async () => {
		const run = pendingRun(Date.now());
		localStorage.setItem(PENDING_KEY, JSON.stringify({ ...run, payload: { ...run.payload, n: 2 } }));
		let finish: (value: unknown) => void = () => {};
		images.joinImageGeneration.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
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
		images.joinImageGeneration.mockRejectedValueOnce('429 Too Many Requests');
		images.imageGenerations.mockResolvedValueOnce([{ url: '/api/v1/files/c/content' }]);
		const target = await mount();
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'failed');
		expect(target.querySelector('[data-render-slot]').getAttribute('data-state')).toBe('failed');
		expect(target.querySelector('[data-render-slot-error]').textContent).toContain('429');
		expect(target.querySelector('[data-render-slot]').textContent).toContain('请求太频繁');
		expect(target.querySelector('[data-image-studio-retry-without-references]')).toBeTruthy();
		target.querySelector('[data-image-studio-retry-without-references]').click();
		await until(() => images.imageGenerations.mock.calls.length === 1);
		const again = images.imageGenerations.mock.calls[0][1];
		expect(again.prompt).toBe('第二世界海报');
		expect(again.client_request_id).not.toBe('run-1');
		expect(again.image_url).toBeUndefined();
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'done');
	});

	it('never claims an ownerless pending request or a different account’s pending work', async () => {
		const a = pendingRun(Date.now());
		const legacy = { id: a.id, startedAt: a.startedAt, payload: a.payload, record: a.record };
		localStorage.setItem('workspace:image-studio:pending-run:v1', JSON.stringify(legacy));
		localStorage.setItem(PENDING_KEY, JSON.stringify(a));
		stores.user.set({ id:'u2', role:'admin' });
		authApi.getSessionUser.mockResolvedValue({ id:'u2' });
		await mount();
		await until(() => images.getImageGenerationModels.mock.calls.length > 0);
		await sleep(80);
		expect(images.joinImageGeneration).not.toHaveBeenCalled();
		expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
	});

	it.each([
		['a different account', {id:'u2'}],
		['an account response without an id', {}],
		['an empty session response', null]
	])('cannot replay the stored form when the bearer resolves to %s', async (_reason, account) => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now())));
		authApi.getSessionUser.mockResolvedValue(account);
		await mount();
		await until(() => authApi.getSessionUser.mock.calls.length > 0);
		await sleep(30);
		expect(images.joinImageGeneration).not.toHaveBeenCalled();
		expect(studio.fileImageGeneration).not.toHaveBeenCalled();
		expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
	});

	it('drops a late result after the account switches; the original account keeps its pending run', async () => {
		const a = pendingRun(Date.now());
		localStorage.setItem(PENDING_KEY, JSON.stringify(a));
		let finish!: (value: unknown) => void;
		images.joinImageGeneration.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
		const target = await mount();
		await until(() => images.joinImageGeneration.mock.calls.length === 1);
		stores.user.set({id:'u2', role:'admin'});
		localStorage.token = 't2';
		finish([{url:'/api/v1/files/previous-account/content'}]);
		await sleep(50);
		expect(studio.fileImageGeneration).not.toHaveBeenCalled();
		expect(target.textContent).not.toContain(a.record.prompt);
		expect(localStorage.getItem(PENDING_KEY)).toBe(JSON.stringify(a));
	});

	it('an archive already sent uses its captured credential, and no title request follows a session change', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now())));
		images.joinImageGeneration.mockResolvedValue([{ url: '/api/v1/files/own/content' }]);
		let finish!: (value: unknown) => void;
		studio.fileImageGeneration.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
		await mount();
		await until(() => studio.fileImageGeneration.mock.calls.length > 0);
		expect(studio.fileImageGeneration.mock.calls[0][0]).toBe('t');
		expect(authApi.getSessionUser).toHaveBeenCalledWith('t', 'omit');
		localStorage.token = 't2';
		stores.user.set({id:'u2', role:'admin'});
		finish([]);
		await sleep(40);
		expect(studio.titleImageStudioItems).not.toHaveBeenCalled();
	});

	it('a token switch between retries never sends the stored form under the new token', async () => {
		const a = pendingRun(Date.now());
		localStorage.setItem(PENDING_KEY, JSON.stringify(a));
		images.joinImageGeneration.mockImplementationOnce(async () => {
			localStorage.token = 'new-account-token';
			throw 'Server connection failed';
		});
		await mount();
		await until(() => images.joinImageGeneration.mock.calls.length === 1);
		await sleep(1650);
		expect(images.joinImageGeneration).toHaveBeenCalledTimes(1);
		expect(studio.fileImageGeneration).not.toHaveBeenCalled();
		expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
	});

	it('leaves an expired run alone', async () => {
		localStorage.setItem(PENDING_KEY, JSON.stringify(pendingRun(Date.now() - 31 * 60 * 1000)));
		await mount();
		await until(() => images.getImageGenerationModels.mock.calls.length > 0);
		await sleep(200);
		expect(images.joinImageGeneration).not.toHaveBeenCalled();
		expect(localStorage.getItem(PENDING_KEY)).toBeNull();
	});
});

describe('Image studio 提示词增强', () => {
	it('does not submit while approval is loading or unavailable, and can reload without losing the draft', async () => {
		let reject!: (error: Error) => void;
		prepApi.getStudioFlow.mockReturnValueOnce(new Promise((_, r) => reject = r))
			.mockResolvedValueOnce({ flow: { approval: 'user', writer: '', reviewer: '' } });
		const target = await mount();
		await until(() => !!target.querySelector('textarea'));
		const box = target.querySelector('textarea')!;
		box.value = '猫';
		box.dispatchEvent(new Event('input'));
		const submit = () => target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await sleep(30);
		expect(target.querySelector('[data-halo-image-generate]')!.hasAttribute('disabled')).toBe(true);
		submit();
		reject(new Error('offline'));
		await until(() => !!target.querySelector('[data-image-reload-flow]'));
		submit();
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
		(target.querySelector('[data-image-reload-flow]') as HTMLElement).click();
		await until(() => !target.querySelector('[data-halo-image-generate]')!.hasAttribute('disabled'));
		expect(box.value).toBe('猫');
		prepApi.startStudioPrep.mockRejectedValueOnce({ detail: 'offline' });
		expect(target.querySelector('[data-halo-image-generate]')!.textContent).toContain('先增强');
		submit();
		await until(() => prepApi.startStudioPrep.mock.calls.length === 1);
		expect(images.imageGenerations).not.toHaveBeenCalled();
	});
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

	it('shows the 色卡 of the enhanced prompt and follows edits to it', async () => {
		prepApi.startStudioPrep.mockResolvedValue({
			id: 'job-card', kind: 'image', status: 'done', idea: '雪景 #ABCDEF', steps: [], run: null, error: '', model: 'gpt-chat', createdAt: 1,
			result: { idea: '雪后宫殿\n\n色卡\n- 初雪冷白 #E9EEF2：屋顶与地面\n- 宫墙朱红 #A33A2C：墙面', notes: '', sources: [] }
		});
		const target = await mount();
		await until(() => !!target.querySelector('textarea'));
		const box = target.querySelector('textarea')!;
		const type = async (text: string) => {
			box.value = text;
			box.dispatchEvent(new Event('input'));
			await sleep(20);
		};
		const card = () => [...target.querySelectorAll('[data-image-prompt-palette] li')].map((li) => li.textContent!.replace(/\s+/g, ' ').trim());
		await type('雪景 #ABCDEF');
		// only what the enhancement wrote is shown
		expect(card()).toEqual([]);
		target.querySelector<HTMLButtonElement>('[data-image-studio-enhance]')!.click();
		await until(() => card().length === 2);
		expect(card()).toEqual(['初雪冷白 #E9EEF2', '宫墙朱红 #A33A2C']);
		await type(box.value.replace('#A33A2C', '#B5442F'));
		expect(card()[1]).toBe('宫墙朱红 #B5442F');
		target.querySelector<HTMLButtonElement>('[data-studio-prep-undo]')!.click();
		await sleep(20);
		expect(card()).toEqual([]);
	});

	it('我来确认: 生成 first enhances with the picked writer, 按意见改 revises, 确认生成 draws', async () => {
		prepApi.getStudioFlow.mockResolvedValue({ flow: { writer: 'runner:codex', reviewer: '', approval: 'user' } });
		const job = (idea: string, by = 'codex') => ({
			id: `job-${idea.length}`,
			kind: 'image',
			status: 'done',
			idea: '窗台上的猫',
			steps: [],
			run: null,
			result: { idea, notes: '', sources: [], by },
			error: '',
			model: 'gpt-chat',
			createdAt: 1
		});
		prepApi.startStudioPrep
			.mockResolvedValueOnce(job('橘猫趴在窗台，午后侧光，浅景深'))
			.mockResolvedValueOnce(job('橘猫趴在窗台，雨夜霓虹，浅景深'));
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/cat/content' }]);
		const target = await mount();
		// one element by selector (a textarea's value, a button's click, its words)
		const $ = (selector: string) => target.querySelector(selector) as HTMLTextAreaElement;
		await until(() => !!$('textarea') && images.getImageGenerationModels.mock.calls.length > 0);
		await until(() => !!$('[data-image-prompt-flow]'));
		expect(prepApi.getStudioFlow).toHaveBeenCalledWith('t', 'image', false);
		expect($('[data-image-prompt-flow]').textContent).toBe('增强：codex · 你确认');
		const box = $('textarea');
		box.value = '窗台上的猫';
		box.dispatchEvent(new Event('input'));
		await sleep(30);
		const button = () => $('[data-halo-image-generate]').textContent.trim();
		expect(button()).toBe('先增强');

		// 生成 enhances instead of drawing
		$('form').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => box.value.includes('午后侧光'));
		expect(prepApi.startStudioPrep.mock.calls[0][1]).toMatchObject({ kind: 'image', idea: '窗台上的猫' });
		expect(images.imageGenerations).not.toHaveBeenCalled();
		await until(() => !!$('[data-image-prompt-review]'));
		expect(button()).toBe('确认生成');

		// 按意见改: the prompt in the box, what to change, the original request
		const feedback = $('[data-image-prompt-feedback]');
		feedback.value = '换成雨夜';
		feedback.dispatchEvent(new Event('input'));
		await sleep(20);
		$('[data-image-prompt-revise]').click();
		await until(() => box.value.includes('雨夜霓虹'));
		expect(prepApi.startStudioPrep.mock.calls[1][1]).toMatchObject({
			kind: 'image',
			idea: '窗台上的猫',
			draft: '橘猫趴在窗台，午后侧光，浅景深',
			feedback: '换成雨夜'
		});
		expect(images.imageGenerations).not.toHaveBeenCalled();

		// 确认生成 draws what is in the box
		$('form').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => images.imageGenerations.mock.calls.length === 1);
		expect(images.imageGenerations.mock.calls[0][1].prompt).toBe('橘猫趴在窗台，雨夜霓虹，浅景深');
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(2);
	});

	it('手动 (the default): 生成 draws the words as written', async () => {
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/cat/content' }]);
		const target = await mount();
		// one element by selector (a textarea's value, a button's click, its words)
		const $ = (selector: string) => target.querySelector(selector) as HTMLTextAreaElement;
		await until(() => !!$('textarea') && images.getImageGenerationModels.mock.calls.length > 0);
		await until(() => !!$('[data-image-prompt-flow]'));
		expect($('[data-image-prompt-flow]').textContent).toBe('增强：gpt-chat · 手动');
		const box = $('textarea');
		box.value = '窗台上的猫';
		box.dispatchEvent(new Event('input'));
		await sleep(30);
		$('form').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => images.imageGenerations.mock.calls.length === 1);
		expect(images.imageGenerations.mock.calls[0][1].prompt).toBe('窗台上的猫');
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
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
		prepApi.startStudioPrep.mockRejectedValueOnce({ detail: 'offline' });
	});
});

describe('Image studio 画幅 (frame)', () => {
	const PREFS_KEY = 'workspace:image-studio:prefs:v1';
	const prefs = () => JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');
	const pressed = (target: any) =>
		[...target.querySelectorAll('[data-image-frame]')]
			.filter((el: any) => el.getAttribute('aria-checked') === 'true')
			.map((el: any) => el.getAttribute('data-image-frame'));
	const ready = async () => {
		const target: any = await mount();
		await until(() => !!target.querySelector('textarea') && images.getImageGenerationModels.mock.calls.length > 0);
		await sleep(50);
		// domino has no caret API; loading a template puts the caret at the end
		const box = target.querySelector('textarea');
		if (typeof box.setSelectionRange !== 'function') box.setSelectionRange = () => {};
		return target;
	};
	const generate = async (target: any, text = '一只橘猫') => {
		const box = target.querySelector('textarea');
		box.value = text;
		box.dispatchEvent(new Event('input'));
		await sleep(20);
		const calls = images.imageGenerations.mock.calls.length;
		target.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => images.imageGenerations.mock.calls.length === calls + 1);
		return images.imageGenerations.mock.calls[calls][1];
	};
	const pick = async (target: any, frame: string) => {
		target.querySelector(`[data-image-frame="${frame}"]`).click();
		await sleep(20);
	};

	beforeEach(() => {
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/f/content', size: '1536x1024' }]);
	});

	it('starts on 自动 and asks for neither a size nor a ratio', async () => {
		const target = await ready();
		const payload = await generate(target);
		expect(payload.size).toBeUndefined();
		expect(payload.aspect_ratio).toBeUndefined();
		expect(pressed(target)).toEqual(['auto']);
		expect(target.querySelector('[data-image-studio-frame-summary]').textContent.trim()).toBe('自动');
		expect(target.querySelector('[data-image-studio-frame-note]').textContent).toContain('画幅由模型按描述决定');
	});

	it('forgets the pixel preset an older build saved', async () => {
		localStorage.setItem(
			PREFS_KEY,
			JSON.stringify({ presetSize: '1024x1536', useCustomSize: true, customSize: '1344x768' })
		);
		const target = await ready();
		const payload = await generate(target);
		expect(payload.size).toBeUndefined();
		expect(pressed(target)).toEqual(['auto']);
		expect(target.querySelector('[data-image-studio-frame-summary]').textContent.trim()).toBe('自动');
		expect(prefs()).toMatchObject({ frame: 'auto' });
		expect(prefs().presetSize).toBeUndefined();
	});

	it('宽屏 asks for 16:9 without a size, 竖版 for 1024x1536, and the pick is remembered', async () => {
		const target = await ready();
		await pick(target, 'wide');
		expect(pressed(target)).toEqual(['wide']);
		let payload = await generate(target);
		expect(payload.size).toBeUndefined();
		expect(payload.aspect_ratio).toBe('16:9');
		expect(prefs()).toMatchObject({ frame: 'wide' });

		await pick(target, 'portrait');
		payload = await generate(target);
		expect(payload.size).toBe('1024x1536');
		expect(payload.aspect_ratio).toBeUndefined();
		expect(target.querySelector('[data-image-studio-frame-summary]').textContent.trim()).toBe('竖版 2:3');

		app.$destroy();
		document.body.innerHTML = '';
		const again = await ready();
		expect(pressed(again)).toEqual(['portrait']);
	});

	it('the chamber says the frame asked for and each picture its real pixels', async () => {
		const target = await ready();
		await generate(target);
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'done');
		expect(target.querySelector('[data-sc-eyebrow]').textContent).toContain('自动');
		expect(target.querySelector('[data-render-slot-actions] [data-meta]').textContent).toBe('1536x1024');
		const history = filed().find((item: any) => item.kind === 'history');
		expect(history.data.parameters.size).toBeUndefined();
		expect(history.data.parameters.aspectRatio).toBeUndefined();
	});

	it("a template's frame applies now, is not remembered, and gives way when the template is let go", async () => {
		studio.getImageStudioItems.mockResolvedValue([
			{
				id: 'tpl-1',
				kind: 'template',
				data: {
					id: 'tpl-1',
					name: '竖版海报',
					tags: [],
					createdAt: 1,
					updatedAt: 1,
					config: { prompt: '海报：', size: '1024x1536', aspectRatio: '2:3' }
				}
			},
			{
				id: 'tpl-2',
				kind: 'template',
				data: {
					id: 'tpl-2',
					name: '宽屏封面',
					tags: [],
					createdAt: 2,
					updatedAt: 2,
					config: { prompt: '封面：', aspectRatio: '16:9' }
				}
			}
		]);
		const target = await ready();
		await until(() => !!target.querySelector('[data-image-studio-template="tpl-1"]'));
		target.querySelector('[data-image-studio-template="tpl-1"]').click();
		await sleep(30);
		expect(pressed(target)).toEqual(['portrait']);
		expect(prefs().frame).toBe('auto');

		target.querySelector('[data-image-studio-template="tpl-2"]').click();
		await sleep(30);
		expect(pressed(target)).toEqual(['wide']);
		const payload = await generate(target, '封面：秋天的山');
		expect(payload.aspect_ratio).toBe('16:9');
		expect(payload.size).toBeUndefined();
		expect(prefs().frame).toBe('auto');

		target.querySelector('[data-image-studio-clear-prompt]').click();
		await sleep(30);
		expect(pressed(target)).toEqual(['auto']);
	});

	it('a frame picked by hand stays when the template is let go', async () => {
		studio.getImageStudioItems.mockResolvedValue([
			{
				id: 'tpl-1',
				kind: 'template',
				data: {
					id: 'tpl-1',
					name: '竖版海报',
					tags: [],
					createdAt: 1,
					updatedAt: 1,
					config: { prompt: '海报：', size: '1024x1536', aspectRatio: '2:3' }
				}
			}
		]);
		const target = await ready();
		await until(() => !!target.querySelector('[data-image-studio-template="tpl-1"]'));
		target.querySelector('[data-image-studio-template="tpl-1"]').click();
		await sleep(30);
		await pick(target, 'square');
		target.querySelector('[data-image-studio-clear-prompt]').click();
		await sleep(30);
		expect(pressed(target)).toEqual(['square']);
		expect(prefs().frame).toBe('square');
	});

	it('a template saved on 自动 carries no frame; one saved on 故事版 only its ratio', async () => {
		const target = await ready();
		const box = target.querySelector('textarea');
		box.value = '赛博城市';
		box.dispatchEvent(new Event('input'));
		await sleep(20);
		const save = async () => {
			const nameBox = () => target.querySelector('input[placeholder="Template name"]');
			if (!nameBox()) target.querySelector('[data-image-studio-save-toggle]').click();
			await sleep(20);
			const name = nameBox();
			name.value = `模板${Math.random()}`;
			name.dispatchEvent(new Event('input'));
			await sleep(20);
			const calls = studio.upsertImageStudioItems.mock.calls.length;
			target.querySelector('[data-halo-template-save-new]').click();
			await until(() => studio.upsertImageStudioItems.mock.calls.length === calls + 1);
			return studio.upsertImageStudioItems.mock.calls[calls][1][0].data.config;
		};
		let config = await save();
		expect(config.size).toBeUndefined();
		expect(config.aspectRatio).toBeUndefined();
		await pick(target, 'story');
		config = await save();
		expect(config.size).toBeUndefined();
		expect(config.aspectRatio).toBe('9:16');
	});
});

describe('Image studio asks only what the user knows', () => {
	const PREFS_KEY = 'workspace:image-studio:prefs:v1';
	const ready = async () => {
		const target = await mount();
		await until(() => !!target.querySelector('textarea') && images.getImageGenerationModels.mock.calls.length > 0);
		await sleep(50);
		// domino has no caret API; loading a template puts the caret at the end
		const box = target.querySelector('textarea') as HTMLTextAreaElement;
		if (typeof box.setSelectionRange !== 'function') box.setSelectionRange = () => {};
		return target;
	};
	const el = (target: HTMLElement, selector: string) => target.querySelector(selector) as HTMLElement;
	const generate = async (target: HTMLElement, text = '一只橘猫') => {
		const box = target.querySelector('textarea') as HTMLTextAreaElement;
		box.value = text;
		box.dispatchEvent(new Event('input'));
		await sleep(20);
		const calls = images.imageGenerations.mock.calls.length;
		el(target, 'form').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => images.imageGenerations.mock.calls.length === calls + 1);
		return images.imageGenerations.mock.calls[calls][1];
	};

	beforeEach(() => {
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/f/content', size: '1024x1024' }]);
		images.getImageGenerationModels.mockResolvedValue([
			{ id: 'gpt-image', name: 'gpt-image', selection_id: 'm-img', provider: 'openai', size_mode: 'exact', supports_quality: true }
		]);
	});

	it('shows the model, frame, count and output in one table, and forgets the hidden settings an older build kept', async () => {
		localStorage.setItem(
			PREFS_KEY,
			JSON.stringify({ quality: 'high', steps: 30, negativePrompt: 'blurry', background: 'opaque', numberOfImages: '2' })
		);
		const target = await ready();
		const labels = [...target.querySelectorAll('[data-image-studio-params] .vp-label')].map((label) => label.textContent?.trim());
		expect(labels).toEqual(['模型', '画幅', '张数', '输出']);
		expect(target.querySelector('[data-image-studio-extras]')).toBeFalsy();
		const payload = await generate(target);
		expect(payload.quality).toBeUndefined();
		expect(payload.background).toBeUndefined();
		expect(payload.steps).toBeUndefined();
		expect(payload.negative_prompt).toBeUndefined();
		expect(payload.n).toBe(2);
		const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');
		expect(saved.quality).toBeUndefined();
		expect(saved.negativePrompt).toBeUndefined();
		expect(saved.numberOfImages).toBe('2');
	});

	it('透明底 is asked for this picture and not remembered; a GIF leaves the background to the model', async () => {
		const target = await ready();
		el(target, '[data-image-studio-transparent]').click();
		await sleep(20);
		let payload = await generate(target);
		expect(payload.background).toBe('transparent');
		expect(el(target, '[data-image-studio-composer] .vs-foot').textContent).toContain('透明底');
		expect(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}').background).toBeUndefined();

		el(target, '[data-image-studio-format="gif"]').click();
		await sleep(20);
		expect(target.querySelector('[data-image-studio-transparent]')).toBeFalsy();
		payload = await generate(target);
		expect(payload.output_format).toBe('gif');

		app.$destroy();
		document.body.innerHTML = '';
		const again = await ready();
		expect(el(again, '[data-image-studio-transparent]').getAttribute('aria-pressed')).toBe('false');
		expect(el(again, '[data-image-studio-format="still"]').getAttribute('aria-checked')).toBe('true');
	});

	it("a template's quality applies, is said under 参数, and goes back to auto on request", async () => {
		studio.getImageStudioItems.mockResolvedValue([
			{
				id: 'tpl-q',
				kind: 'template',
				data: { id: 'tpl-q', name: '高清海报', tags: [], createdAt: 1, updatedAt: 1, config: { prompt: '海报：', quality: 'high' } }
			}
		]);
		const target = await ready();
		await until(() => !!target.querySelector('[data-image-studio-template="tpl-q"]'));
		el(target, '[data-image-studio-template="tpl-q"]').click();
		await sleep(30);
		expect(el(target, '[data-image-studio-extras]').textContent).toContain('质量 高');
		let payload = await generate(target, '海报：雪山');
		expect(payload.quality).toBe('high');

		el(target, '[data-image-studio-extras-reset]').click();
		await sleep(20);
		expect(target.querySelector('[data-image-studio-extras]')).toBeFalsy();
		payload = await generate(target, '海报：雪山');
		expect(payload.quality).toBeUndefined();
	});
});

// 2026-12-06: the gallery and history felt slow — every tile loaded its full-size original and
// a delete waited for the server before the tile went.
describe('Image studio gallery and history tiles', () => {
	const galleryRow = (id: string, createdAt: number) => ({
		id,
		user_id: 'u1',
		kind: 'gallery',
		data: { id, url: `/api/v1/files/${id}-file/content`, prompt: `画 ${id}`, model: 'gpt-image', createdAt },
		created_at: Math.floor(createdAt / 1000),
		updated_at: Math.floor(createdAt / 1000)
	});
	const historyRow = (id: string, createdAt: number) => ({
		id,
		user_id: 'u1',
		kind: 'history',
		data: {
			id,
			prompt: `画 ${id}`,
			model: 'gpt-image',
			parameters: {},
			status: 'success',
			images: [`/api/v1/files/${id}-file/content`, 'data:image/png;base64,AAAA'],
			createdAt
		},
		created_at: Math.floor(createdAt / 1000),
		updated_at: Math.floor(createdAt / 1000)
	});
	const openTab = async (target: HTMLElement, label: string) => {
		await until(() => studio.getImageStudioItemPage.mock.calls.length >= 2);
		const tab = [...target.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.trim() === label);
		(tab as HTMLButtonElement).click();
	};
	type Row = ReturnType<typeof galleryRow> | ReturnType<typeof historyRow>;
	const withRows = (rows: Row[]) =>
		studio.getImageStudioItemPage.mockImplementation(async (_t: string, kind: string) => ({
			items: rows.filter((row) => row.kind === kind),
			next: null
		}));

	it('removing asset cards keeps manual and shared references until the last owner is gone', async () => {
		const manual = galleryRow('manual', 1000);
		withRows([manual]);
		studio.getImageStudioItems.mockImplementation(async (_token, kind) =>
			kind === 'asset_card'
				? [
						{ id: 'a', name: 'A', images: [{ url: manual.data.url }, { url: '/shared' }, { url: '/a' }] },
						{ id: 'b', name: 'B', images: [{ url: '/shared' }] }
					]
				: []
		);
		const target = await mount();
		const click = async (selector: string) => {
			await until(() => !!target.querySelector(selector), 3000);
			target.querySelector<HTMLButtonElement>(selector)!.click();
			await sleep(10);
		};
		const refs = () => Array.from(target.querySelectorAll('[data-image-studio-references] img'),
			(img) => img.getAttribute('src'));
		await openTab(target, 'Gallery');
		await click('[data-image-gallery-reference]');
		for (const id of ['a', 'b']) {
			await click('[data-image-tab-assets]');
			await click(`[data-asset-card-use="${id}"]`);
		}
		expect(refs()).toEqual([manual.data.url, '/shared', '/a']);
		await click('[aria-label="移除资产卡 A"]');
		expect(refs()).toEqual([manual.data.url, '/shared']);
		await click('[aria-label="移除资产卡 B"]');
		expect(refs()).toEqual([manual.data.url]);
	});

	it('reusing history replaces references, negative prompt and optional inputs rather than inheriting from the prior entry', async () => {
		images.getImageGenerationModels.mockResolvedValue([{id:'custom-sd', selection_id:'sd', size_mode:'exact', provider:'automatic1111'}]);
		const rich = historyRow('portrait', 1000), plain = historyRow('landscape', 2000);
		Object.assign(rich.data, { model:'custom-sd', negativePrompt:'no text', parameters: {
			modelId:'sd', references:['/api/v1/files/portrait/content'], steps:23, background:'white', numberOfImages:'2', size:'1344x768'
		}});
		Object.assign(plain.data, { model:'custom-sd', parameters:{modelId:'sd'} });
		withRows([rich, plain]);
		images.imageGenerations.mockResolvedValue([{url:'/test'}]);
		const target = await mount();
		for (const [index, id] of ['portrait','landscape','portrait'].entries()) {
			await openTab(target, 'History');
			const selector = `[data-image-history-reuse="${id}"]`;
			await until(() => !!target.querySelector(selector));
			(target.querySelector(selector) as HTMLButtonElement).click();
			await until(() => !!target.querySelector('textarea'));
			target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable:true }));
			await until(() => images.imageGenerations.mock.calls.length === index+1);
			const request = images.imageGenerations.mock.calls[index][1];
			if (id === 'portrait') expect(request).toMatchObject({negative_prompt:'no text',image_urls:['/api/v1/files/portrait/content'],steps:23,background:'white',n:2,size:'1344x768'});
			else {
				expect(request.n).toBe(1);
				for (const key of ['image_url','image_urls','negative_prompt','size','steps','background']) expect(request[key]).toBeUndefined();
			}
			await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'done');
		}
	});
	it('an unavailable past model requires a new selection rather than silently using the current model', async () => {
		const row = historyRow('gone', 1000);
		row.data.parameters = {modelId:'deleted-connection'};
		withRows([row]);
		const target = await mount();
		await openTab(target, 'History');
		await until(() => !!target.querySelector('[data-image-history-reuse]'));
		(target.querySelector('[data-image-history-reuse]') as HTMLButtonElement).click();
		await until(() => !!target.querySelector('textarea'));
		target.querySelector('form')!.dispatchEvent(new Event('submit',{cancelable:true}));
		expect(toasts.info).toHaveBeenCalled();
		expect(images.imageGenerations).not.toHaveBeenCalled();
	});
	it('shows thumbnails, opens the original, and asks for a page of 24', async () => {
		withRows([galleryRow('g1', 2000), galleryRow('g2', 1000), historyRow('h1', 3000)]);
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-preview="g1"]'));
		const tile = target.querySelector('[data-image-gallery-preview="g1"] img') as HTMLImageElement;
		expect(tile.getAttribute('src')).toBe('/api/v1/files/g1-file/thumb');
		expect(tile.getAttribute('loading')).toBe('lazy');
		const galleryCall = studio.getImageStudioItemPage.mock.calls.find((call: unknown[]) => call[1] === 'gallery');
		expect(galleryCall?.[2]).toMatchObject({ limit: 24 });
	});

	const searchGallery = (target: HTMLElement, text: string) => {
		const input = target.querySelector('input[placeholder="Search images..."]') as HTMLInputElement;
		input.value = text;
		input.dispatchEvent(new Event('input', { bubbles: true }));
	};

	// 2026-12-17: 160 of 178 pictures had no title, and some prompts were built-in instructions.
	it('captions with the title, an edit request or the chat title; the preview steps through the gallery', async () => {
		const titled = galleryRow('g1', 3000), edit = galleryRow('g2', 2000), team = galleryRow('g3', 1000);
		Object.assign(titled.data, { title: '海边小屋' });
		Object.assign(edit.data, { prompt: '这是图片编辑任务，不是从零生成。保留构图。\n\n本轮修改：天空换成晚霞' });
		Object.assign(team.data, {
			prompt: 'Create a new image from scratch.\n\n[System / Prompt]\n\nYou are an illustration assistant…\n标题：季度要点',
			chatId: 'c1',
			chatTitle: '十二月周报'
		});
		withRows([titled, edit, team]);
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-caption="g3"]'));
		const caption = (id: string) => target.querySelector(`[data-image-gallery-caption="${id}"]`)!.textContent!.trim();
		expect([caption('g1'), caption('g2'), caption('g3')]).toEqual(['海边小屋', '天空换成晚霞', '十二月周报']);
		expect(target.querySelector('[data-image-gallery-preview="g2"] img')!.getAttribute('alt')).toBe('天空换成晚霞');

		const pressKey = (key: string) => {
			// domino's window only takes its own events
			const DominoEvent = (window as unknown as { Event: typeof Event }).Event;
			window.dispatchEvent(Object.assign(new DominoEvent('keydown', { bubbles: true }), { key }));
		};
		(target.querySelector('[data-image-gallery-preview="g1"]') as HTMLButtonElement).click();
		const shown = () => document.querySelector('[data-image-preview] img') as HTMLImageElement | null;
		await until(() => !!shown());
		expect(shown()!.getAttribute('src')).toBe('/api/v1/files/g1-file/content');
		expect(shown()!.getAttribute('alt')).toBe('海边小屋');
		expect(document.querySelector('[data-image-preview-nav="prev"]')).toBeFalsy();
		(document.querySelector('[data-image-preview-nav="next"]') as HTMLButtonElement).click();
		await until(() => shown()?.getAttribute('src') === '/api/v1/files/g2-file/content');
		expect(shown()!.getAttribute('alt')).toBe('天空换成晚霞');
		pressKey('ArrowRight');
		await until(() => shown()?.getAttribute('src') === '/api/v1/files/g3-file/content');
		expect(document.querySelector('[data-image-preview-nav="next"]')).toBeFalsy();
		pressKey('ArrowLeft');
		await until(() => shown()?.getAttribute('src') === '/api/v1/files/g2-file/content');
		expect(document.querySelector('[data-image-preview-action="redraw"]')).toBeTruthy();
	});

	it('来源 is filtered by the server, stacks with the search, and a late answer cannot replace a newer pick', async () => {
		const studioPic = galleryRow('w', 3000), chatPic = galleryRow('c', 2000), hermesPic = galleryRow('h', 1000);
		Object.assign(chatPic.data, { chatId: 'chat-1' });
		Object.assign(hermesPic.data, { source: 'hermes' });
		let lateHermes!: (page: { items: Row[]; next: null }) => void;
		studio.getImageStudioItemPage.mockImplementation((_t: string, kind: string, opts: { origin?: string } = {}) => {
			if (kind !== 'gallery') return { items: [], next: null };
			if (opts.origin === 'hermes') return new Promise((resolve) => { lateHermes = resolve; });
			if (opts.origin === 'chat') return { items: [chatPic], next: null };
			return { items: [studioPic, chatPic, hermesPic], next: null };
		});
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-preview="h"]'));
		const origin = (value: string) => target.querySelector(`[data-image-gallery-origin="${value}"]`) as HTMLButtonElement;
		expect([...target.querySelectorAll('[data-image-gallery-origin]')].map((el) => el.textContent!.trim()))
			.toEqual(['全部', '工作台', '对话', 'Hermes', '协作']);

		origin('hermes').click();
		await until(() => !!lateHermes);
		origin('chat').click();
		await until(() => !target.querySelector('[data-image-gallery-preview="w"]'));
		expect(origin('chat').getAttribute('aria-checked')).toBe('true');
		lateHermes({ items: [hermesPic], next: null });
		await sleep(50);
		expect([...target.querySelectorAll('[data-image-gallery-preview]')].map((el) => el.getAttribute('data-image-gallery-preview')))
			.toEqual(['c']);

		searchGallery(target, '画');
		await until(() => studio.getImageStudioItemPage.mock.calls.some((call: unknown[]) => (call[2] as { q?: string } | undefined)?.q === '画'));
		expect(studio.getImageStudioItemPage).toHaveBeenCalledWith('t', 'gallery', expect.objectContaining({ q: '画', origin: 'chat' }));
	});

	it('画册: a theme picked over the gallery is filtered by the server, a picture can be moved, and the switch hides it all', async () => {
		const cat = galleryRow('cat', 2000), sea = galleryRow('sea', 1000);
		studio.getImageStudioItemPage.mockImplementation(async (_t: string, kind: string, opts: { album?: string } = {}) => ({
			items: kind !== 'gallery' ? [] : opts.album ? [cat] : [cat, sea],
			next: null
		}));
		const album = (id: string, name: string, row: Row) => ({ id, name, count: 1, recent: [{ id: row.id, url: (row.data as { url: string }).url }] });
		studio.getGalleryAlbums.mockResolvedValue({ albums: [album('pets', '萌宠', cat), album('land', '风景', sea)], unsorted: 0 });
		studio.setGalleryAlbum.mockResolvedValue(undefined);
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-halo-album="pets"]'));
		expect(target.querySelector('select[aria-label="换到别的画册"]')).toBeFalsy();
		(target.querySelector('[data-halo-album="pets"]') as HTMLButtonElement).click();
		await until(() => !target.querySelector('[data-image-gallery-preview="sea"]'));
		expect(studio.getImageStudioItemPage).toHaveBeenCalledWith('t', 'gallery', expect.objectContaining({ album: 'pets' }));
		const move = target.querySelector('select[aria-label="换到别的画册"]') as HTMLSelectElement;
		move.value = 'land';
		move.dispatchEvent(new Event('change', { bubbles: true }));
		await until(() => studio.setGalleryAlbum.mock.calls.length === 1);
		expect(studio.setGalleryAlbum).toHaveBeenCalledWith('t', 'cat', 'land');

		const { settings } = await import('$lib/stores');
		settings.update((s) => ({ ...s, playLayer: false }));
		await until(() => !!target.querySelector('[data-image-gallery-preview="sea"]'));
		expect(target.querySelector('[data-halo-albums]')).toBeFalsy();
		settings.update((s) => ({ ...s, playLayer: undefined }));
	});

	it('再画 puts the prompt, its model and its frame back on the workbench and draws nothing until 生成', async () => {
		const proto = Object.getPrototypeOf(document.createElement('textarea'));
		if (typeof proto.setSelectionRange !== 'function') proto.setSelectionRange = () => {};
		images.getImageGenerationModels.mockResolvedValue([
			{ id: 'gpt-image', name: 'gpt-image', selection_id: 'm-img', provider: 'openai', size_mode: 'exact' },
			{ id: 'gemini-image', name: 'gemini-image', selection_id: 'm-gem', provider: 'gemini',
				generation_mode: 'gemini_generate_content_image', size_mode: 'aspect_ratio' }
		]);
		const tall = galleryRow('tall', 2000), square = galleryRow('square', 1000);
		Object.assign(tall.data, { prompt: '雨夜的霓虹街道', model: 'gemini-image', size: '768x1365' });
		Object.assign(square.data, { prompt: '一只橘猫', model: 'gpt-image', size: '1254x1254' });
		withRows([tall, square]);
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/new/content' }]);
		const target = await mount();
		const submit = async () => {
			const calls = images.imageGenerations.mock.calls.length;
			target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
			await until(() => images.imageGenerations.mock.calls.length === calls + 1);
			return images.imageGenerations.mock.calls[calls][1];
		};

		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-redraw="tall"]'));
		(target.querySelector('[data-image-gallery-redraw="tall"]') as HTMLButtonElement).click();
		await until(() => (target.querySelector('textarea') as HTMLTextAreaElement | null)?.value === '雨夜的霓虹街道');
		await sleep(30);
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect(target.querySelector('[data-image-native-ratio="9:16"]')!.getAttribute('aria-checked')).toBe('true');
		expect(await submit()).toMatchObject({ prompt: '雨夜的霓虹街道', model: 'm-gem', aspect_ratio: '9:16' });
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'done');

		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-redraw="square"]'));
		(target.querySelector('[data-image-gallery-redraw="square"]') as HTMLButtonElement).click();
		await until(() => (target.querySelector('textarea') as HTMLTextAreaElement | null)?.value === '一只橘猫');
		await sleep(30);
		expect(await submit()).toMatchObject({ prompt: '一只橘猫', model: 'm-img', size: '1024x1024' });
	});

	it('我来确认: a prompt put back by 再画 or 复用 is drawn as it was; changed, it is enhanced first', async () => {
		const proto = Object.getPrototypeOf(document.createElement('textarea'));
		if (typeof proto.setSelectionRange !== 'function') proto.setSelectionRange = () => {};
		prepApi.getStudioFlow.mockResolvedValue({ flow: { writer: '', reviewer: '', approval: 'user' } });
		const picture = galleryRow('cat', 2000), past = historyRow('rain', 1000);
		Object.assign(picture.data, { prompt: '橘猫趴在窗台，午后侧光', size: '1024x1024' });
		Object.assign(past.data, { prompt: '雨夜的霓虹街道', parameters: { modelId: 'm-img' } });
		withRows([picture, past]);
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/new/content' }]);
		const target = await mount();
		const button = () => target.querySelector('[data-halo-image-generate]')!.textContent!.trim();
		const box = () => (target.querySelector('textarea') as HTMLTextAreaElement | null)?.value;

		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-redraw="cat"]'));
		(target.querySelector('[data-image-gallery-redraw="cat"]') as HTMLButtonElement).click();
		await until(() => box() === '橘猫趴在窗台，午后侧光');
		await sleep(30);
		expect(toasts.success).toHaveBeenCalledWith('提示词已放回工作台，点「确认生成」照原样再画；改了字会先增强。');
		expect(button()).toBe('确认生成');
		expect(target.querySelector('[data-image-studio-status]')?.textContent).toContain('不再增强');
		target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => images.imageGenerations.mock.calls.length === 1);
		expect(images.imageGenerations.mock.calls[0][1].prompt).toBe('橘猫趴在窗台，午后侧光');
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'done');

		await openTab(target, 'History');
		await until(() => !!target.querySelector('[data-image-history-reuse="rain"]'));
		(target.querySelector('[data-image-history-reuse="rain"]') as HTMLButtonElement).click();
		await until(() => box() === '雨夜的霓虹街道');
		await sleep(30);
		expect(button()).toBe('确认生成');
		// one word changed: enhanced first, as any new prompt
		const area = target.querySelector('textarea') as HTMLTextAreaElement;
		area.value = '雨夜的霓虹街道，行人';
		area.dispatchEvent(new Event('input'));
		await sleep(30);
		expect(button()).toBe('先增强');
		area.value = '雨夜的霓虹街道 ';
		area.dispatchEvent(new Event('input'));
		await sleep(30);
		expect(button()).toBe('确认生成');
	});

	it('a delayed search cannot undo a confirmed star or bring back a deleted tile', async () => {
		const a = galleryRow('a', 3000), b = galleryRow('b', 2000), c = galleryRow('c', 1000);
		let respond!: (page: { items: Row[]; next: null }) => void;
		studio.getImageStudioItemPage.mockImplementation((_token, kind, { q }) => {
			if (kind !== 'gallery') return { items: [], next: null };
			if (!q) return { items: [a, b], next: null };
			if (!respond) return new Promise((resolve) => { respond = resolve; });
			return { items: [{ ...b, data: { ...b.data, favorite: true } }, c], next: null };
		});
		studio.deleteImageStudioItem.mockResolvedValue(true);
		studio.setGalleryFavorite.mockResolvedValue(true);
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-delete="a"]'));
		searchGallery(target, '画');
		await until(() => !!respond);
		(target.querySelector('[data-image-gallery-delete="a"]') as HTMLButtonElement).click();
		await until(() => !target.querySelector('[data-image-gallery-preview="a"]'));
		(target.querySelector('[aria-label="Favorite"]') as HTMLButtonElement).click();
		await until(() => target.querySelector('[aria-label="Favorite"]')?.getAttribute('aria-pressed') === 'true');
		respond({ items: [a, b, c], next: null });
		await until(() => !!target.querySelector('[data-image-gallery-preview="c"]'));
		expect(target.querySelector('[data-image-gallery-preview="a"]')).toBeFalsy();
		expect(target.querySelector('[aria-label="Favorite"]')?.getAttribute('aria-pressed')).toBe('true');
	});

	it('a search cannot show a tile pending deletion; a failed delete still restores it', async () => {
		const a = galleryRow('a', 3000), b = galleryRow('b', 2000);
		let fail!: (error: Error) => void;
		studio.deleteImageStudioItem.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
		studio.getImageStudioItemPage.mockImplementation((_token, kind, { q }) => ({
			items: kind === 'gallery' ? (q ? [a, b] : [a]) : [], next: null
		}));
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-delete="a"]'));
		(target.querySelector('[data-image-gallery-delete="a"]') as HTMLButtonElement).click();
		await until(() => !target.querySelector('[data-image-gallery-preview="a"]'));
		searchGallery(target, '画');
		await until(() => !!target.querySelector('[data-image-gallery-preview="b"]'));
		expect(target.querySelector('[data-image-gallery-preview="a"]')).toBeFalsy();
		fail(new Error('offline'));
		await until(() => !!target.querySelector('[data-image-gallery-preview="a"]'));
		expect(target.querySelector('[data-image-gallery-preview="b"]')).toBeTruthy();
	});

	it('does not page a new search with the previous list cursor while its first page is pending', async () => {
		const a = galleryRow('a', 3000), b = galleryRow('b', 1000);
		let respond!: (page: { items: Row[]; next: string }) => void;
		studio.getImageStudioItemPage.mockImplementation((_token, kind, { q, before }) => {
			if (kind !== 'gallery') return { items: [], next: null };
			if (!q) return { items: [a], next: 'old-cursor' };
			if (before) return { items: [b], next: null };
			return new Promise((resolve) => { respond = resolve; });
		});
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-load-more-button]'));
		searchGallery(target, '画');
		await until(() => !!respond);
		(target.querySelector('[data-load-more-button]') as HTMLButtonElement | null)?.click();
		expect(studio.getImageStudioItemPage.mock.calls.some(([, , opts]) => opts.before === 'old-cursor')).toBe(false);
		respond({ items: [a], next: 'new-cursor' });
		await until(() => !!target.querySelector('[data-load-more-button]'));
		(target.querySelector('[data-load-more-button]') as HTMLButtonElement).click();
		await until(() => !!target.querySelector('[data-image-gallery-preview="b"]'));
		expect(studio.getImageStudioItemPage).toHaveBeenCalledWith('t', 'gallery', expect.objectContaining({ q: '画', before: 'new-cursor' }));
	});

	it('a stale favorite never re-uploads the picture and removes only the missing tile', async () => {
		withRows([galleryRow('g1', 2000), galleryRow('g2', 1000)]);
		studio.setGalleryFavorite.mockResolvedValue(false); // deleted on another device
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[aria-label="Favorite"]'));
		(target.querySelector('[aria-label="Favorite"]') as HTMLButtonElement).click();
		await sleep(40);
		expect(studio.upsertImageStudioItems).not.toHaveBeenCalled();
		expect(studio.setGalleryFavorite).toHaveBeenCalledWith('t', 'g1', true);
		expect(target.querySelector('[data-image-gallery-preview="g1"]')).toBeFalsy();
		expect(target.querySelector('[data-image-gallery-preview="g2"]')).toBeTruthy();
	});

	it('a star toggles only after its write succeeds, and an old login cannot change it', async () => {
		withRows([galleryRow('g1', 2000)]);
		studio.setGalleryFavorite.mockResolvedValue(true);
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[aria-label="Favorite"]'));
		const star = target.querySelector('[aria-label="Favorite"]') as HTMLButtonElement;
		star.click();
		await until(() => star.getAttribute('aria-pressed') === 'true');
		star.click();
		await until(() => star.getAttribute('aria-pressed') === 'false');
		localStorage.token = 'another-session';
		star.click();
		expect(studio.setGalleryFavorite.mock.calls).toEqual([['t', 'g1', true], ['t', 'g1', false]]);
		expect(toasts.info).toHaveBeenCalled();
	});

	it('a failed star does not restore an unrelated tile deleted while it was saving', async () => {
		withRows([galleryRow('g1', 2000), galleryRow('g2', 1000)]);
		let fail!: (reason: Error) => void;
		studio.setGalleryFavorite.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
		studio.deleteImageStudioItem.mockResolvedValue(true);
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[aria-label="Favorite"]'));
		const star = target.querySelector('[aria-label="Favorite"]') as HTMLButtonElement;
		star.click();
		star.click(); // only one outstanding write per tile
		await until(() => star.disabled);
		(target.querySelector('[data-image-gallery-delete="g2"]') as HTMLButtonElement).click();
		await until(() => !target.querySelector('[data-image-gallery-preview="g2"]'));
		fail(new Error('offline'));
		await until(() => !star.disabled);
		expect(target.querySelector('[data-image-gallery-preview="g2"]')).toBeFalsy();
		expect(star.getAttribute('aria-pressed')).toBe('false');
		expect(studio.setGalleryFavorite).toHaveBeenCalledTimes(1);
		expect(toasts.error).toHaveBeenCalled();
	});

	it('removes a gallery tile before the server answers and puts it back when the delete fails', async () => {
		withRows([galleryRow('g1', 2000), galleryRow('g2', 1000)]);
		let fail: (reason: unknown) => void = () => {};
		studio.deleteImageStudioItem.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)));
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-delete="g1"]'));
		(target.querySelector('[data-image-gallery-delete="g1"]') as HTMLButtonElement).click();
		await until(() => !target.querySelector('[data-image-gallery-delete="g1"]'));
		expect(studio.deleteImageStudioItem).toHaveBeenCalledWith('t', 'g1');
		fail(new Error('offline'));
		await until(() => !!target.querySelector('[data-image-gallery-delete="g1"]'));
		const order = [...target.querySelectorAll('[data-image-gallery-delete]')].map((el) =>
			el.getAttribute('data-image-gallery-delete')
		);
		expect(order).toEqual(['g1', 'g2']);
		expect(toasts.error).toHaveBeenCalled();
	});

	it('ignores the older history page that returns after the user clears history', async () => {
		let resolve!: (page: { items: ReturnType<typeof historyRow>[]; next: string | null }) => void;
		studio.getImageStudioItemPage.mockImplementation(async (_t,kind,opts) =>
			kind !== 'history' ? {items:[],next:null} : opts.before
				? new Promise(done => {resolve=done;}) : {items:[historyRow('newest',3)],next:'older'});
		studio.clearImageStudioItems.mockResolvedValue(true);
		const p = await mount();
		await openTab(p,'History');
		await until(() => !!p.querySelector('[data-image-history-reuse="newest"]'));
		p.querySelector<HTMLButtonElement>('[data-load-more-button]')!.click();
		await until(() => !!resolve);
		vi.stubGlobal('confirm', () => true);
		try {
			p.querySelector<HTMLButtonElement>('[data-image-history-clear]')!.click();
			await until(() => !p.querySelector('[data-image-history-reuse="newest"]'));
			resolve({items:[historyRow('ghost',2)],next:'older2'}); await sleep(20);
			expect(p.querySelector('[data-image-history-reuse="ghost"]')).toBeFalsy();
			expect(p.querySelector('[data-load-more-button]')).toBeFalsy();
		} finally { vi.unstubAllGlobals(); }
	});

	it('removes a history entry at once; its thumbnails are small too', async () => {
		withRows([historyRow('h1', 3000), historyRow('h2', 2000)]);
		studio.deleteImageStudioItem.mockResolvedValue(true);
		const target = await mount();
		await openTab(target, 'History');
		await until(() => !!target.querySelector('[data-image-history-delete="h1"]'));
		const srcs = Array.from(target.getElementsByTagName('img'), (img) => img.getAttribute('src'));
		expect(srcs).toContain('/api/v1/files/h1-file/thumb');
		expect(srcs).toContain('data:image/png;base64,AAAA');
		(target.querySelector('[data-image-history-delete="h1"]') as HTMLButtonElement).click();
		await until(() => !target.querySelector('[data-image-history-delete="h1"]'));
		expect(target.querySelector('[data-image-history-delete="h2"]')).not.toBeNull();
		await sleep(30);
		expect(toasts.error).not.toHaveBeenCalled();
	});

	it('takes just the selected gallery original (B of A/B/C) to video, without the image editor prompt or re-upload', async () => {
		withRows([galleryRow('A', 3000), galleryRow('B', 2000), galleryRow('C', 1000)]);
		fileApi.getFileById.mockResolvedValue({ id: 'B-file', user_id: 'u1', path: 'stored/B', filename: 'B.webp', meta: {content_type: 'image/webp'} });
		const target = await mount();
		await openTab(target, 'Gallery');
		await until(() => !!target.querySelector('[data-image-gallery-video="B"]'));
		(target.querySelector('[data-image-gallery-video="B"]') as HTMLButtonElement).click();
		await until(() => goto.mock.calls.length > 0);
		expect(fileApi.getFileById.mock.calls).toEqual([['t', 'B-file']]);
		expect(goto.mock.calls).toEqual([['/workspace/videos']]);
		const entry = JSON.parse(sessionStorage.getItem('halo.handoff')!);
		expect(entry).toMatchObject({ to:'video', ownerId:'u1', text:'', context:'', send:false, files:[{id:'B-file',name:'B.webp',type:'image'}] });
		expect((await import('$lib/utils/reliable-upload')).uploadFileReliably).not.toHaveBeenCalled();
		expect(images.imageGenerations).not.toHaveBeenCalled();
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
	});

	it('keeps the gallery open for an unsaved, missing or non-owned image', async () => {
		const unsaved = galleryRow('unsaved', 100);
		unsaved.data.url = 'data:image/png;base64,AA==';
		withRows([unsaved, galleryRow('missing', 200), galleryRow('shared', 300)]);
		fileApi.getFileById
			.mockRejectedValueOnce(new Error('not found'))
			.mockResolvedValueOnce({ id:'shared-file', user_id:'u2', path:'stored/X', filename:'X.webp', meta:{content_type:'image/webp'} });
		const target = await mount();
		await openTab(target, 'Gallery');
		for (const [i, id] of ['unsaved','missing','shared'].entries()) {
			const selector = `[data-image-gallery-video="${id}"]`;
			await until(() => !!target.querySelector(selector));
			(target.querySelector(selector) as HTMLButtonElement).click();
			await until(() => toasts.error.mock.calls.length === i + 1);
		}
		expect(fileApi.getFileById.mock.calls).toEqual([['t','missing-file'], ['t','shared-file']]);
		expect(goto).not.toHaveBeenCalled();
		expect(sessionStorage.getItem('halo.handoff')).toBeNull();
		expect(images.imageGenerations).not.toHaveBeenCalled();
	});

	it('does not leave an image waiting to replace a later draft after navigation fails', async () => {
		withRows([galleryRow('B', 2000)]);
		fileApi.getFileById.mockResolvedValue({id:'B-file', user_id:'u1', path:'stored/B', filename:'B.webp', meta:{content_type:'image/webp'}});
		goto.mockRejectedValueOnce(new Error('navigation unavailable'));
		const target = await mount();
		await openTab(target, 'Gallery');
		const selector = '[data-image-gallery-video="B"]';
		await until(() => !!target.querySelector(selector));
		(target.querySelector(selector) as HTMLButtonElement).click();
		await until(() => toasts.error.mock.calls.length === 1);
		expect(sessionStorage.getItem('halo.handoff')).toBeNull();
		expect(images.imageGenerations).not.toHaveBeenCalled();
	});
	it('leaves no pending handoff if the account changes while checking the selected file', async () => {
		withRows([galleryRow('B', 2000)]);
		let finish!: (file: unknown) => void;
		fileApi.getFileById.mockImplementation(() => new Promise((resolve) => {finish = resolve;}));
		const target = await mount();
		await openTab(target, 'Gallery');
		const selector = '[data-image-gallery-video="B"]';
		await until(() => !!target.querySelector(selector));
		(target.querySelector(selector) as HTMLButtonElement).click();
		await until(() => fileApi.getFileById.mock.calls.length === 1);
		stores.user.set({ id: 'u2' });
		finish({id:'B-file',user_id:'u1',path:'stored/B',filename:'B.png',meta:{content_type:'image/png'}});
		await sleep(10);
		expect(sessionStorage.getItem('halo.handoff')).toBeNull();
		expect(goto).not.toHaveBeenCalled();
	});
});

describe('默认生图模型', () => {
	const twoModels = () =>
		images.getImageGenerationModels.mockResolvedValue([
			{ id: 'gpt-image', name: 'gpt-image', selection_id: 'm-img', provider: 'openai', size_mode: 'exact' },
			{ id: 'gemini-nano-banana-3', name: 'gemini-nano-banana-3', selection_id: 'm-gem', provider: 'gemini' }
		]);

	const drawOnce = async (target: HTMLElement) => {
		const $ = (selector: string) => target.querySelector(selector) as HTMLTextAreaElement;
		await until(() => !!$('textarea') && images.getImageGenerationModels.mock.calls.length > 0);
		await until(() => defaultModelApi.getImageDefaultModelBrief.mock.calls.length > 0);
		await sleep(30);
		const box = $('textarea');
		box.value = '窗台上的猫';
		box.dispatchEvent(new Event('input'));
		await sleep(30);
		$('form').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => images.imageGenerations.mock.calls.length === 1);
		return images.imageGenerations.mock.calls[0][1];
	};

	it('unset and nothing remembered: gpt-image, though the list starts with gemini', async () => {
		images.getImageGenerationModels.mockResolvedValue([
			{ id: 'gemini-image', name: 'gemini-image', selection_id: 'm-gem', provider: 'gemini' },
			{ id: 'gpt-image-2', name: 'gpt-image-2', selection_id: 'm-img', provider: 'openai', size_mode: 'exact' }
		]);
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/cat/content' }]);
		expect((await drawOnce(await mount())).model).toBe('m-img');
	});

	it('the studio opens with the default model, over the one this browser remembered', async () => {
		twoModels();
		localStorage.setItem(
			'workspace:image-studio:prefs:v1',
			JSON.stringify({ selectionKey: 'm-img', model: 'gpt-image' })
		);
		defaultModelApi.getImageDefaultModelBrief.mockResolvedValue({ model: 'm-gem' });
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/cat/content' }]);
		expect((await drawOnce(await mount())).model).toBe('m-gem');
	});

	it('unset or gone, the remembered model stays', async () => {
		twoModels();
		localStorage.setItem(
			'workspace:image-studio:prefs:v1',
			JSON.stringify({ selectionKey: 'm-img', model: 'gpt-image' })
		);
		defaultModelApi.getImageDefaultModelBrief.mockResolvedValue({ model: 'm-removed' });
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/cat/content' }]);
		expect((await drawOnce(await mount())).model).toBe('m-img');
	});
});

describe('image enhancement cancellation', () => {
	it('keeps a lost cancellation through a reload; lookup resolves without starting a second job or image', async () => {
		(await import('$lib/utils/studio-cancel')).cancelRechecks.times = 0; // its own checks: studio-cancel.test.ts
		const job = { id:'img-ack',kind:'image',status:'running',idea:'长草稿',steps:[],run:null,result:null,model:'',error:'',createdAt:1 };
		prepApi.startStudioPrep.mockResolvedValue(job);
		prepApi.cancelStudioPrep.mockRejectedValue(new Error('offline'));
		prepApi.getStudioPrep.mockRejectedValue(new Error('offline'));
		let page = await mount();
		await until(()=>!!page.querySelector('textarea'));
		const box=page.querySelector('textarea')!; box.value='长草稿'; box.dispatchEvent(new Event('input')); await sleep(15);
		page.querySelector<HTMLButtonElement>('[data-image-studio-enhance]')!.click();
		await until(()=>!!page.querySelector('[data-studio-prep-cancel]'));
		page.querySelector<HTMLButtonElement>('[data-studio-prep-cancel]')!.click();
		await until(()=>page.querySelector('[data-studio-cancel-pending]')?.textContent?.includes('暂时读不到') ?? false);
		app.$destroy(); document.body.innerHTML='';
		page=await mount();
		await until(()=>!!page.querySelector('[data-studio-cancel-read]'));
		expect(page.querySelector('textarea')!.value).toBe('长草稿');
		expect(page.querySelector<HTMLButtonElement>('[data-image-studio-enhance]')!.disabled).toBe(true);
		prepApi.getStudioPrep.mockResolvedValue({...job,status:'done', result:{idea:'迟到的增强稿'}});
		page.querySelector<HTMLButtonElement>('[data-studio-cancel-read]')!.click();
		await until(()=>!page.querySelector('[data-studio-cancel-pending]'));
		expect(page.querySelector('textarea')!.value).toBe('长草稿');
		expect(prepApi.startStudioPrep).toHaveBeenCalledTimes(1);
		expect(prepApi.cancelStudioPrep).toHaveBeenCalledTimes(1);
		expect(images.imageGenerations).not.toHaveBeenCalled();
	});
});

describe('Gemini in the image studio', () => {
	const PREFS_KEY = 'workspace:image-studio:prefs:v1';
	const gemini = {
		id: 'gemini-image',
		name: 'gemini-image',
		selection_id: 'm-gem',
		provider: 'gemini',
		generation_mode: 'gemini_generate_content_image',
		size_mode: 'aspect_ratio',
		supports_batch: false
	};
	const ready = async (prefs: Record<string, unknown>) => {
		images.getImageGenerationModels.mockResolvedValue([gemini]);
		localStorage.setItem(PREFS_KEY, JSON.stringify({ selectionKey: 'm-gem', model: 'gemini-image', ...prefs }));
		const target = await mount();
		await until(() => !!target.querySelector('[data-image-native-ratio]'));
		await sleep(30);
		return target;
	};
	const draw = async (target: HTMLElement) => {
		const box = target.querySelector('textarea') as HTMLTextAreaElement;
		box.value = '雪山日出';
		box.dispatchEvent(new Event('input'));
		await sleep(20);
		target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => images.imageGenerations.mock.calls.length === 1);
		return images.imageGenerations.mock.calls[0][1];
	};
	const ratios = (target: HTMLElement) =>
		[...target.querySelectorAll('[data-image-native-ratio]')].map((el) => el.getAttribute('data-image-native-ratio'));
	const on = (target: HTMLElement) =>
		ratios(target).filter(
			(value) => target.querySelector(`[data-image-native-ratio="${value}"]`)?.getAttribute('aria-checked') === 'true'
		);

	it('offers only the ratios Gemini draws, 自动 first; a remembered one it lacks goes back to 自动', async () => {
		images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/a/content' }]);
		const target = await ready({ aspect_ratio: '2:1' });
		expect(ratios(target)).toEqual(['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']);
		expect(on(target)).toEqual(['auto']);
		expect(target.querySelector('[data-image-native-ratio="9:16"]')?.textContent).toContain('故事版');
		expect(target.querySelector('[data-image-studio-frame-summary]')?.textContent?.trim()).toBe('自动');
		expect((await draw(target)).aspect_ratio).toBe('auto');
	});

	it('a picked ratio is sent; 3 pictures are asked for, and 2 drawn are shown with a word about the third', async () => {
		images.imageGenerations.mockResolvedValue([
			{ url: '/api/v1/files/a/content' },
			{ url: '/api/v1/files/b/content' }
		]);
		const target = await ready({ numberOfImages: '3' });
		(target.querySelector('[data-image-native-ratio="9:16"]') as HTMLButtonElement).click();
		await sleep(20);
		const payload = await draw(target);
		expect(payload).toMatchObject({ model: 'm-gem', aspect_ratio: '9:16', n: 3 });
		await until(() => target.querySelector('[data-image-studio-run]')?.getAttribute('data-image-studio-run') === 'done');
		expect(toasts.warning).toHaveBeenCalledWith('画好 2 张，另外 1 张没画成。');
	});
});
