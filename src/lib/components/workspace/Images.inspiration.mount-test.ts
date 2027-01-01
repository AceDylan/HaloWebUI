// Image studio 灵感库: pictures with their prompts beside 提示词管理. A tap puts the prompt and the
// frame on the workbench, ready to draw as it is; nothing is asked of the server before the tab is
// opened, and a server without the pictures says so.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import type * as StoresModule from '$lib/stores';
import type { InspirationItem } from '$lib/utils/image-inspiration';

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
	getImageTaste: vi.fn(async () => ({ themes: [] }))
}));
vi.mock('$lib/apis/image-studio', () => studio);
const library = vi.hoisted(() => ({
	getInspirationSummary: vi.fn(),
	getInspirationItems: vi.fn(),
	setInspirationHidden: vi.fn(),
	inspirationThumbUrl: (item: { id: string; thumb: string }) => `/thumb/${item.id}?v=${item.thumb}`
}));
vi.mock('$lib/apis/image-inspiration', () => library);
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
vi.mock('$lib/components/common/HaloSelect.svelte', async () => ({
	default: (await import('./test-stubs/SelectStub.svelte')).default
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 20000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out waiting for the view');
		await sleep(15);
	}
};

const GPT = { id: 'gpt-image', name: 'gpt-image', selection_id: 'm-img', provider: 'openai', size_mode: 'exact' };
const GEMINI = {
	id: 'gemini-image',
	name: 'gemini-image',
	selection_id: 'm-gem',
	provider: 'gemini',
	generation_mode: 'gemini_generate_content_image',
	size_mode: 'aspect_ratio'
};
const item = (id: string, changes: Partial<InspirationItem> = {}): InspirationItem => ({
	id,
	title: `标题 ${id}`,
	category: '海报设计',
	subcategory: '城市海报',
	width: 941,
	height: 1672,
	prompt: `灵感 ${id}：雨夜霓虹`,
	negative: '',
	needs_reference: false,
	has_blanks: false,
	thumb: 'v1',
	...changes
});
const SUMMARY = {
	ready: true,
	total: 60,
	categories: [
		{ name: '海报设计', count: 50, subcategories: [{ name: '城市海报', count: 30 }, { name: '体育海报', count: 20 }] },
		{ name: '车辆机械', count: 10, subcategories: [{ name: '车', count: 10 }] }
	]
};

let Images: typeof import('./Images.svelte').default;
let app: InstanceType<typeof Images> | null = null;
let stores: typeof StoresModule;
const signIn = (role: string) =>
	stores.user.set({ id: 'u1', role, permissions: { features: { image_generation: true } } } as unknown as Parameters<
		typeof stores.user.set
	>[0]);

beforeAll(async () => {
	stores = await import('$lib/stores');
	Images = (await import('./Images.svelte')).default;
}, 60000);

beforeEach(() => {
	for (const api of [images, studio, toasts, prepApi]) Object.values(api).forEach((fn) => fn.mockReset());
	studio.getImageTaste.mockResolvedValue({ themes: [] });
	library.getInspirationSummary.mockReset().mockResolvedValue(SUMMARY);
	library.getInspirationItems.mockReset().mockImplementation(async (_token: string, opts: { offset?: number }) => ({
		items: Array.from({ length: opts.offset ? 20 : 40 }, (_, i) => item(`${(opts.offset ?? 0) + i}`)),
		total: 60
	}));
	library.setInspirationHidden.mockReset().mockResolvedValue(true);
	localStorage.clear();
	sessionStorage.clear();
	localStorage.token = 't';
	localStorage.setItem('workspace:image-studio:server-migration:v1', JSON.stringify({ userId: 'u1' }));
	signIn('admin');
	stores.settings.set({} as unknown as Parameters<typeof stores.settings.set>[0]);
	prepApi.getStudioFlow.mockResolvedValue({ flow: { writer: '', reviewer: '', approval: 'manual' } });
	images.getImageUsageConfig.mockResolvedValue({ enabled: true });
	images.getImageGenerationModels.mockResolvedValue([GPT]);
	images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/x/content', size: '941x1672' }]);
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
});

const find = (selector: string) => document.querySelector(selector) as HTMLElement;
const click = async (selector: string) => {
	find(selector).click();
	await sleep(20);
};
const box = () => find('#image-studio-prompt') as HTMLTextAreaElement;
const type = async (selector: string, text: string) => {
	const field = find(selector) as HTMLInputElement;
	field.value = text;
	field.dispatchEvent(new Event('input'));
	await sleep(20);
};
const mount = async () => {
	const { writable } = await import('svelte/store');
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new Images({ target, context: new Map([['i18n', writable({ t: (s: string) => s, language: 'zh-CN' })]]) });
	await until(() => !!find('[data-image-prompt-flow]'));
	await sleep(30);
};
const openTab = async () => {
	await click('[data-image-tab-inspiration]');
	await until(() => !!find('[data-inspiration-use]') || !!find('[data-inspiration-empty]'));
};
const lastAsk = () => library.getInspirationItems.mock.lastCall?.[1];

describe('Image studio 灵感库', () => {
	it('sits beside 提示词管理 and asks nothing before it is opened', async () => {
		await mount();
		const tabs = [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim());
		expect(tabs.indexOf('灵感库')).toBe(tabs.indexOf('Prompt Management') + 1);
		expect(library.getInspirationSummary).not.toHaveBeenCalled();
		await openTab();
		expect(library.getInspirationSummary).toHaveBeenCalledTimes(1);
		expect(document.querySelectorAll('[data-inspiration-use]').length).toBe(40);
		expect(find('[data-inspiration-use="0"] img').getAttribute('src')).toBe('/thumb/0?v=v1');
	});

	it('a tap fills the prompt and the frame, and 生成 sends them', async () => {
		await mount();
		await openTab();
		await click('[data-inspiration-use="3"]');
		expect(find('[data-image-tab-inspiration]').getAttribute('aria-selected')).toBe('false');
		expect(box().value).toBe('灵感 3：雨夜霓虹');
		// not one of the user's templates
		expect(find('[data-halo-loaded-template]')).toBeFalsy();
		find('form[data-image-studio-workbench]').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => images.imageGenerations.mock.calls.length === 1);
		expect(images.imageGenerations.mock.calls[0][1]).toMatchObject({
			prompt: '灵感 3：雨夜霓虹',
			model: 'm-img',
			aspect_ratio: '9:16'
		});
	});

	it('is sent as it is even when prompts are confirmed first; changed words are enhanced again', async () => {
		prepApi.getStudioFlow.mockResolvedValue({ flow: { writer: 'gpt-chat', reviewer: '', approval: 'user' } });
		await mount();
		await openTab();
		await click('[data-inspiration-use="3"]');
		expect(document.body.textContent).toContain('按灵感库的提示词直接出图');
		find('form[data-image-studio-workbench]').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => images.imageGenerations.mock.calls.length === 1);
		expect(prepApi.startStudioPrep).not.toHaveBeenCalled();
		await type('#image-studio-prompt', '改过的字');
		expect(document.body.textContent).not.toContain('按灵感库的提示词直接出图');
	});

	it('a model with its own ratios takes the nearest of them', async () => {
		images.getImageGenerationModels.mockResolvedValue([GEMINI]);
		library.getInspirationItems.mockResolvedValue({ items: [item('a', { width: 1728, height: 2304 })], total: 1 });
		await mount();
		await openTab();
		await click('[data-inspiration-use="a"]');
		find('form[data-image-studio-workbench]').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => images.imageGenerations.mock.calls.length === 1);
		expect(images.imageGenerations.mock.calls[0][1]).toMatchObject({ aspect_ratio: '3:4' });
	});

	it('brings back what was in the box with 撤回', async () => {
		await mount();
		await type('#image-studio-prompt', '我自己写了一半的');
		await openTab();
		await click('[data-inspiration-use="3"]');
		expect(box().value).toBe('灵感 3：雨夜霓虹');
		const options = toasts.success.mock.lastCall?.[1];
		expect(options.action.label).toBe('撤回');
		options.action.onClick();
		await sleep(20);
		expect(box().value).toBe('我自己写了一半的');
		// an empty box has nothing to bring back
		await type('#image-studio-prompt', '');
		await openTab();
		await click('[data-inspiration-use="4"]');
		expect(toasts.success.mock.lastCall?.[1]?.action).toBeUndefined();
	});

	it('says when a prompt needs a picture of the user’s own', async () => {
		library.getInspirationItems.mockResolvedValue({ items: [item('r', { needs_reference: true })], total: 1 });
		await mount();
		await openTab();
		expect(find('[data-inspiration-use="r"]').textContent).toContain('要参考图');
		await click('[data-inspiration-open="r"]');
		expect(find('[data-inspiration-notes]').textContent).toContain('参考图');
		await click('[data-inspiration-detail-use]');
		expect(box().value).toBe('灵感 r：雨夜霓虹');
		expect(toasts.info.mock.lastCall?.[0]).toContain('参考图');
	});

	it('filters by category, searches, and shows another batch', async () => {
		await mount();
		await openTab();
		const first = lastAsk().start;
		await click('[data-inspiration-category="海报设计"]');
		expect(lastAsk()).toMatchObject({ category: '海报设计', subcategory: '', offset: 0, start: first });
		await click('[data-inspiration-subcategory="体育海报"]');
		expect(lastAsk()).toMatchObject({ category: '海报设计', subcategory: '体育海报' });
		// a category with a single kind shows no second row
		await click('[data-inspiration-category="车辆机械"]');
		expect(lastAsk()).toMatchObject({ category: '车辆机械', subcategory: '' });
		expect(find('[data-inspiration-subcategories]')).toBeFalsy();

		const before = library.getInspirationItems.mock.calls.length;
		await type('[data-inspiration-search]', '雨');
		await type('[data-inspiration-search]', '雨夜');
		await until(() => library.getInspirationItems.mock.calls.length > before);
		expect(library.getInspirationItems.mock.calls.length).toBe(before + 1);
		expect(lastAsk()).toMatchObject({ q: '雨夜', category: '车辆机械' });

		await click('[data-inspiration-another]');
		expect(lastAsk().start).not.toBe(first);
	});

	it('reads on from where the list ends, and keeps it while the workbench is open', async () => {
		await mount();
		await openTab();
		await click('[data-load-more-button]');
		await until(() => document.querySelectorAll('[data-inspiration-use]').length === 60);
		expect(lastAsk()).toMatchObject({ offset: 40 });
		expect(find('[data-load-more-button]')).toBeFalsy();
		await click('[data-inspiration-use="59"]');
		const asked = library.getInspirationItems.mock.calls.length;
		await openTab();
		expect(document.querySelectorAll('[data-inspiration-use]').length).toBe(60);
		expect(library.getInspirationItems.mock.calls.length).toBe(asked);
	});

	it('an answer that comes late does not replace a newer one', async () => {
		await mount();
		await openTab();
		let answerSlow: (page: unknown) => void = () => {};
		library.getInspirationItems
			.mockImplementationOnce(() => new Promise((resolve) => (answerSlow = resolve)))
			.mockResolvedValueOnce({ items: [item('car')], total: 1 });
		await click('[data-inspiration-category="海报设计"]');
		await click('[data-inspiration-category="车辆机械"]');
		answerSlow({ items: [item('poster')], total: 1 });
		await sleep(20);
		expect(find('[data-inspiration-use="car"]')).toBeTruthy();
		expect(find('[data-inspiration-use="poster"]')).toBeFalsy();
	});

	it('saves one as the user’s own template, once', async () => {
		await mount();
		await openTab();
		await click('[data-inspiration-open="3"]');
		expect(find('[data-inspiration-prompt]').textContent).toBe('灵感 3：雨夜霓虹');
		await click('[data-inspiration-save]');
		expect(studio.upsertImageStudioItems).toHaveBeenCalledTimes(1);
		const [form] = studio.upsertImageStudioItems.mock.calls[0][1];
		expect(form).toMatchObject({
			kind: 'template',
			data: { name: '标题 3', tags: ['海报设计', '城市海报'], config: { prompt: '灵感 3：雨夜霓虹', aspectRatio: '9:16' } }
		});
		expect(find('[data-inspiration-save]').hasAttribute('disabled')).toBe(true);
		await click('[data-image-tab-inspiration]');
		expect(document.body.textContent).toContain('已存为模板');
	});

	it('shows a title or prompt with markup as plain text', async () => {
		const nasty = '<img src=x onerror=alert(1)>';
		library.getInspirationItems.mockResolvedValue({ items: [item('x', { title: nasty, prompt: nasty })], total: 1 });
		await mount();
		await openTab();
		await click('[data-inspiration-open="x"]');
		expect(find('[data-inspiration-prompt]').textContent).toBe(nasty);
		expect(find('[onerror]')).toBeFalsy();
	});

	it('lets only an administrator take a picture off, and put it back', async () => {
		signIn('user');
		await mount();
		await openTab();
		await click('[data-inspiration-open="3"]');
		expect(find('[data-inspiration-hide]')).toBeFalsy();
		app?.$destroy();
		document.body.innerHTML = '';

		signIn('admin');
		await mount();
		await openTab();
		await click('[data-inspiration-open="3"]');
		await click('[data-inspiration-hide]');
		expect(library.setInspirationHidden).toHaveBeenLastCalledWith('t', '3', true);
		expect(find('[data-inspiration-use="3"]')).toBeFalsy();
		toasts.success.mock.lastCall?.[1].action.onClick();
		await sleep(20);
		expect(library.setInspirationHidden).toHaveBeenLastCalledWith('t', '3', false);
		expect(find('[data-inspiration-use="3"]')).toBeTruthy();
	});

	it('before the pictures are on the server it says so, and looks again on the next visit', async () => {
		library.getInspirationSummary.mockResolvedValue({ ready: false, total: 0, categories: [] });
		await mount();
		await openTab();
		expect(find('[data-inspiration-empty]').textContent).toContain('image_inspiration_import');
		expect(library.getInspirationItems).not.toHaveBeenCalled();
		// the rest of the studio is as it was
		await click('[role="tab"]');
		expect(box()).toBeTruthy();
		library.getInspirationSummary.mockResolvedValue(SUMMARY);
		await click('[data-image-tab-inspiration]');
		await until(() => !!find('[data-inspiration-use]'));
	});

	it('tells a member to wait for the administrator instead of a command', async () => {
		signIn('user');
		library.getInspirationSummary.mockResolvedValue({ ready: false, total: 0, categories: [] });
		await mount();
		await openTab();
		expect(find('[data-inspiration-empty]').textContent).toContain('管理员');
		expect(find('[data-inspiration-empty] code')).toBeFalsy();
	});

	it('offers another try when it does not load', async () => {
		library.getInspirationSummary.mockRejectedValueOnce(new Error('offline'));
		await mount();
		await click('[data-image-tab-inspiration]');
		await until(() => !!find('[data-image-inspiration] [role="alert"]'));
		await click('[data-image-inspiration] [role="alert"] button');
		await until(() => !!find('[data-inspiration-use]'));
	});
});
