// Image studio: offiagy (Google account sign-in) is the second model next to gpt-image.
// Picked by hand for this visit only — the remembered model stays gpt-image — and it sends
// only what the offiagy route takes (prompt, frame, references), no negative prompt or background.
import type { SvelteComponent } from 'svelte';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import type * as StoresModule from '$lib/stores';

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
	titleImageStudioItems: vi.fn(async () => ({ ids: [], title: '' })),
	upsertImageStudioItems: vi.fn(),
	getImageTaste: vi.fn(async () => ({ themes: [] }))
}));
vi.mock('$lib/apis/image-studio', () => studio);
// Every run first checks whose token it is sent with.
vi.mock('$lib/apis/auths', () => ({ getSessionUser: vi.fn(async () => ({ id: 'u1' })) }));
vi.mock('$lib/utils/reliable-upload', () => ({ uploadFileReliably: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn(), afterNavigate: vi.fn() }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));
vi.mock('$lib/apis/studio-prep', () => ({
	startStudioPrep: vi.fn(),
	getStudioPrep: vi.fn(),
	cancelStudioPrep: vi.fn(),
	getStudioFlow: vi.fn(async () => ({ flow: { writer: '', reviewer: '', approval: 'manual' } }))
}));
// bits-ui's Select needs pointer events the test DOM lacks: a native <select> stands in.
vi.mock('$lib/components/common/HaloSelect.svelte', async () => ({
	default: (await import('./test-stubs/SelectStub.svelte')).default
}));

const PREFS_KEY = 'workspace:image-studio:prefs:v1';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 30000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out waiting for the view');
		await sleep(25);
	}
};

let Images: typeof SvelteComponent;
let app: SvelteComponent | null = null;
let stores: typeof StoresModule;

beforeAll(async () => {
	stores = await import('$lib/stores');
	Images = (await import('./Images.svelte')).default;
}, 60000);

beforeEach(() => {
	Object.values(images).forEach((fn) => fn.mockReset());
	Object.values(studio).forEach((fn) => fn.mockReset());
	studio.getImageTaste.mockResolvedValue({ themes: [] });
	localStorage.clear();
	localStorage.token = 't';
	localStorage.setItem('workspace:image-studio:server-migration:v1', JSON.stringify({ userId: 'u1' }));
	stores.user.set({ id: 'u1', role: 'admin', permissions: {} } as unknown as StoresModule.SessionUser);
	stores.settings.set({} as unknown as StoresModule.Settings);
	images.getImageUsageConfig.mockResolvedValue({ enabled: true });
	images.getImageGenerationModels.mockResolvedValue([
		{ id: 'gpt-image', name: 'gpt-image', selection_id: 'm-img', provider: 'openai', size_mode: 'exact' },
		{
			id: 'offiagy-image',
			name: 'offiagy（Gemini 图片）',
			selection_id: 'offiagy-image',
			provider: 'offiagy',
			generation_mode: 'offiagy',
			size_mode: 'exact',
			supports_batch: false,
			supports_quality: false
		}
	]);
	images.imageGenerations.mockResolvedValue([{ url: '/api/v1/files/f/content', size: '1376x768' }]);
	studio.getImageStudioItems.mockResolvedValue([]);
	studio.getImageStudioItemPage.mockResolvedValue({ items: [], next: null });
	studio.upsertImageStudioItems.mockResolvedValue([]);
	studio.titleImageStudioItems.mockResolvedValue({ ids: [], title: '' });
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

const ready = async (): Promise<HTMLDivElement> => {
	const { writable } = await import('svelte/store');
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new Images({ target, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
	await until(() => !!target.querySelector('textarea') && !!modelSelect(target));
	await sleep(50);
	return target;
};
const modelSelect = (target: Element): HTMLSelectElement | undefined =>
	([...target.querySelectorAll('select[data-select-stub]')] as HTMLSelectElement[]).find((el) =>
		`${el.getAttribute('data-select-stub')}`.split(',').includes('offiagy-image')
	);
const pickModel = async (target: Element, value: string) => {
	const select = modelSelect(target)!;
	for (const option of Array.from(select.querySelectorAll('option')))
		option.selected = option.value === value;
	select.dispatchEvent(new Event('change'));
	await sleep(30);
};
const generate = async (target: Element, text = '一只橘猫') => {
	const box = target.querySelector('textarea')!;
	box.value = text;
	box.dispatchEvent(new Event('input'));
	await sleep(20);
	const calls = images.imageGenerations.mock.calls.length;
	target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
	await until(() => images.imageGenerations.mock.calls.length === calls + 1);
	return images.imageGenerations.mock.calls[calls][1];
};
const prefs = () => JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');

describe('Image studio offiagy model', () => {
	it('lists offiagy after gpt-image, which stays the default', async () => {
		const target = await ready();
		expect(modelSelect(target)?.getAttribute('data-select-stub')).toBe('m-img,offiagy-image');
		const payload = await generate(target);
		expect(payload.model).toBe('m-img');
		expect(target.querySelector('[data-image-studio-offiagy-note]')).toBeFalsy();
	});

	it('picked by hand: sends only what offiagy takes, says what it is, and is not remembered', async () => {
		const target = await ready();
		await pickModel(target, 'offiagy-image');
		expect(target.querySelector('[data-image-studio-offiagy-note]')?.textContent).toContain('下次打开仍默认 gpt-image');
		(target.querySelector('[data-image-frame="wide"]') as HTMLElement | null)?.click();
		await sleep(20);
		const payload = await generate(target);
		expect(payload.model).toBe('offiagy-image');
		expect(payload.aspect_ratio).toBe('16:9');
		expect(payload.negative_prompt).toBeUndefined();
		expect(payload.background).toBeUndefined();
		expect(payload.output_format).toBeUndefined();
		await sleep(50);
		expect(prefs().selectionKey).toBe('m-img');

		app?.$destroy();
		document.body.innerHTML = '';
		const again = await ready();
		const next = await generate(again);
		expect(next.model).toBe('m-img');
	});

	it('on failure: keeps the prompt, never auto-switches, and offers retry with gpt-image', async () => {
		images.imageGenerations
			.mockRejectedValueOnce(new Error('offiagy 的 Gemini 额度已用完'))
			.mockResolvedValueOnce([{ url: '/api/v1/files/f2/content', size: '1024x1024' }]);
		const target = await ready();
		await pickModel(target, 'offiagy-image');
		const first = await generate(target, '夕阳下的纸船');
		expect(first.model).toBe('offiagy-image');
		await until(() => !!target.querySelector('[data-image-studio-retry-fallback]'));
		expect(images.imageGenerations).toHaveBeenCalledTimes(1);
		expect(target.querySelector('textarea')?.value).toBe('夕阳下的纸船');
		const btn = target.querySelector('[data-image-studio-retry-fallback]') as HTMLButtonElement | null;
		expect(btn?.textContent).toContain('改用 gpt-image 重试');
		btn?.click();
		await until(() => images.imageGenerations.mock.calls.length === 2);
		const second = images.imageGenerations.mock.calls[1][1];
		expect(second.model).toBe('m-img');
		expect(second.prompt).toBe('夕阳下的纸船');
		expect(second.client_request_id).not.toBe(first.client_request_id);
	});
});
