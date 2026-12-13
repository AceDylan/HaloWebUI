// Mounts the 记忆 block: pinned memories (置顶) are listed first and marked; 置顶 / 取消置顶
// call the server and move the memory; past the limit it says so without calling. The owner
// also sees the Hermes 画像 (read-only) and that the memories reach Hermes.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

type Memory = { id: string; content: string; pinned?: boolean; created_at: number };

const api = vi.hoisted(() => ({
	memories: [] as Memory[],
	profile: { entries: [] as string[], updated_at: null as number | null, available: false },
	setMemoryPinned: vi.fn()
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));

vi.mock('svelte-sonner', () => ({ toast }));
vi.mock('$lib/apis/memories', () => ({
	getMemories: vi.fn(async () => api.memories),
	addNewMemory: vi.fn(),
	deleteMemoriesByUserId: vi.fn(),
	deleteMemoryById: vi.fn(),
	setMemoryPinned: api.setMemoryPinned,
	getHermesProfile: vi.fn(async () => api.profile)
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(probe: () => T | null | undefined | false, label: string) => {
	const started = Date.now();
	for (;;) {
		const value = probe();
		if (value) return value as T;
		if (Date.now() - started > 5000) throw new Error(`timed out waiting for ${label}`);
		await sleep(10);
	}
};
const rows = () =>
	Array.from(document.body.querySelectorAll('[data-memory-list] li')) as HTMLElement[];
const rowText = (row: HTMLElement) => row.querySelector('[data-memory-content]')?.textContent?.trim();
const pinButton = (row: HTMLElement) =>
	row.querySelector('[data-memory-pin]') as HTMLButtonElement;

let MemorySettings: typeof import('./MemorySettings.svelte').default;
let app: InstanceType<typeof MemorySettings> | undefined;

beforeAll(async () => {
	MemorySettings = (await import('./MemorySettings.svelte')).default;
});

const mount = async () => {
	const { writable } = await import('svelte/store');
	const i18n = writable({ t: (key: string) => key });
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new MemorySettings({
		target,
		props: { saveSettings: vi.fn() },
		context: new Map<string, unknown>([['i18n', i18n]])
	});
	await waitFor(() => rows().length === api.memories.length && rows().length > 0, 'memory list');
};

afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
	vi.clearAllMocks();
	api.memories = [];
	api.profile = { entries: [], updated_at: null, available: false };
});

describe('MemorySettings pinning', () => {
	it('lists pinned memories first and pins another on 置顶', async () => {
		api.memories = [
			{ id: 'a', content: '住在上海', created_at: 300 },
			{ id: 'b', content: '用中文回答', pinned: true, created_at: 100 },
			{ id: 'c', content: '对花生过敏', created_at: 200 }
		];
		await mount();
		expect(rows().map(rowText)).toEqual(['用中文回答', '住在上海', '对花生过敏']);
		expect(rows()[0].textContent).toContain('已置顶');
		expect(pinButton(rows()[0]).textContent?.trim()).toBe('取消置顶');

		api.setMemoryPinned.mockImplementationOnce(async (_t: string, id: string, pinned: boolean) => ({
			...api.memories.find((m) => m.id === id),
			pinned
		}));
		pinButton(rows()[2]).click();
		await waitFor(() => rowText(rows()[2]) === '住在上海', 'pinned memory moved up');
		expect(rows().map(rowText)).toEqual(['对花生过敏', '用中文回答', '住在上海']);
		expect(api.setMemoryPinned).toHaveBeenCalledWith(undefined, 'c', true);
		expect(pinButton(rows()[0]).textContent?.trim()).toBe('取消置顶');
	});

	it('says the pins are full without asking the server', async () => {
		api.memories = Array.from({ length: 11 }, (_, n) => ({
			id: `m${n}`,
			content: `规则 ${n}`,
			pinned: n < 10,
			created_at: n
		}));
		await mount();
		const unpinned = rows().find((row) => rowText(row) === '规则 10')!;
		pinButton(unpinned).click();
		await waitFor(() => toast.error.mock.calls.length > 0, 'limit toast');
		expect(toast.error.mock.calls[0][0]).toContain('最多置顶 10 条');
		expect(api.setMemoryPinned).not.toHaveBeenCalled();
	});
});

describe('MemorySettings Hermes 画像', () => {
	it('shows the owner the profile read-only and says memories reach Hermes', async () => {
		api.memories = [{ id: 'a', content: '住在上海', created_at: 1 }];
		api.profile = { entries: ['身份：中文交流', '回答偏好：先给结论'], updated_at: 1, available: true };
		await mount();
		const block = await waitFor(
			() => document.body.querySelector('[data-hermes-profile]') as HTMLElement | null,
			'profile block'
		);
		expect(block.textContent).toContain('Hermes 画像 · 2 条');
		expect(Array.from(block.querySelectorAll('li')).map((li) => li.textContent?.trim())).toEqual([
			'身份：中文交流',
			'回答偏好：先给结论'
		]);
		expect(block.querySelector('button, input')).toBeFalsy();
		expect(document.body.querySelector('[data-memory-roles]')?.textContent).toContain('同步给 Hermes');
	});

	it('shows no profile to other accounts', async () => {
		api.memories = [{ id: 'a', content: '住在上海', created_at: 1 }];
		await mount();
		await sleep(30);
		expect(document.body.querySelector('[data-hermes-profile]')).toBeFalsy();
		const roles = document.body.querySelector('[data-memory-roles]')?.textContent ?? '';
		expect(roles).toContain('全局系统提示词');
		expect(roles).not.toContain('同步给 Hermes');
	});
});
