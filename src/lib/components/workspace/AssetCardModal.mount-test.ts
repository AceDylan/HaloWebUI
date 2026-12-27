// 提取画风 in the asset card editor: the words land in the card for editing, what was there can be
// brought back, and an answer that comes after the editor closed never lands in the next card.
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/images');

const api = vi.hoisted(() => ({ extractImageStyle: vi.fn(), upsertImageStudioItems: vi.fn() }));
vi.mock('$lib/apis/image-studio', () => api);
vi.mock('$lib/utils/reliable-upload', () => ({ uploadFileReliably: vi.fn() }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast: toasts }));

type Editor = { $set(props: object): void; $destroy(): void };
let Modal: new (options: { target: Element; props: object }) => Editor;
let app: Editor | null = null;
const flush = async () => {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
const click = async (selector: string) => {
	$(selector)!.click();
	await flush();
};
const text = () => $<HTMLTextAreaElement>('[data-asset-card-desc]')!.value;
const card = (over = {}) => ({
	id: 's1', name: '旧画风', category: 'style', description: '原来的设定',
	images: [{ url: '/api/v1/files/f1/content' }, { url: 'https://elsewhere.example/x.png' }],
	createdAt: 1, updatedAt: 1, ...over
});
const open = async (props: Record<string, unknown>) => {
	app = new Modal({ target: document.body, props: { show: true, ...props } });
	await flush();
};

beforeAll(async () => {
	Modal = (await import('./AssetCardModal.svelte')).default as unknown as typeof Modal;
}, 60000);
beforeEach(() => {
	[...Object.values(api), ...Object.values(toasts)].forEach((fn) => fn.mockReset());
	api.upsertImageStudioItems.mockResolvedValue([]);
	localStorage.token = 't';
});
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

it('fills a new style card, names it, and saves it as words only', async () => {
	api.extractImageStyle.mockResolvedValue({ name: '暖调水彩', description: '画风：水彩\n配色：暖黄' });
	await open({ initialImage: { url: '/api/v1/files/f1/content' } });
	expect($('[data-asset-card-extract]')).toBeFalsy(); // only for 画风
	await click('[data-asset-card-category="style"]');
	await click('[data-asset-card-extract]');
	expect(api.extractImageStyle.mock.calls[0].slice(0, 2)).toEqual(['t', ['f1']]);
	expect(text()).toBe('画风：水彩\n配色：暖黄');
	expect($<HTMLInputElement>('[data-asset-card-name]')!.value).toBe('暖调水彩');
	expect($('[data-asset-card-restore]')).toBeFalsy(); // nothing was replaced
	await click('[data-asset-card-save]');
	const saved = api.upsertImageStudioItems.mock.calls[0][1][0].data;
	expect(saved).toMatchObject({ name: '暖调水彩', category: 'style', description: '画风：水彩\n配色：暖黄' });
	expect(saved).not.toHaveProperty('attachImages');
});

it('keeps the name, can undo, and saves the choice to send the pictures', async () => {
	api.extractImageStyle.mockResolvedValue({ name: '新名', description: '画风：版画' });
	await open({ editing: card() });
	await click('[data-asset-card-extract]');
	expect($<HTMLInputElement>('[data-asset-card-name]')!.value).toBe('旧画风');
	expect(text()).toBe('画风：版画');
	await click('[data-asset-card-restore]');
	expect(text()).toBe('原来的设定');
	const attach = $<HTMLInputElement>('[data-asset-card-attach]')!;
	attach.checked = true;
	attach.dispatchEvent(new Event('change', { bubbles: true }));
	await flush();
	await click('[data-asset-card-save]');
	expect(api.upsertImageStudioItems.mock.calls[0][1][0].data.attachImages).toBe(true);
});

it('a failure says why and leaves the text alone', async () => {
	api.extractImageStyle.mockRejectedValue({ detail: '还没有选看图模型', status: 400 });
	await open({ editing: card() });
	await click('[data-asset-card-extract]');
	expect(toasts.error).toHaveBeenCalledWith('还没有选看图模型');
	expect(text()).toBe('原来的设定');
	expect($<HTMLButtonElement>('[data-asset-card-extract]')!.disabled).toBe(false);
});

it('an answer after closing never lands in the next card', async () => {
	let answer: (v: unknown) => void = () => {};
	api.extractImageStyle.mockReturnValue(new Promise((r) => (answer = r)));
	await open({ editing: card() });
	await click('[data-asset-card-extract]');
	expect($<HTMLButtonElement>('[data-asset-card-save]')!.disabled).toBe(true);
	app!.$set({ show: false });
	await flush();
	expect(api.extractImageStyle.mock.calls[0][2].aborted).toBe(true);
	app!.$set({ show: true, editing: card({ id: 's2', description: '另一张' }) });
	await flush();
	answer({ name: '迟到', description: '迟到的画风' });
	await flush();
	expect(text()).toBe('另一张');
});
