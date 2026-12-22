import { expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
installDominoDom('http://localhost/workspace/files');

const nav = vi.hoisted(() => ({ goto: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$app/navigation', () => nav);
const pageStore = vi.hoisted(() => ({
	current: null as { set: (value: { url: URL }) => void } | null
}));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	pageStore.current = writable({ url: new URL('http://localhost/workspace/files?item=f1&q=photo') });
	return { page: pageStore.current };
});
vi.mock('$lib/apis/personal', async (read) => ({
	...(await read<typeof import('$lib/apis/personal')>()),
	saveWork: work.save,
	personal: work.patch,
	resolveLegacyTemplate: work.resolveLegacy,
	saved: async (kind: string) =>
		kind === 'chat'
			? [
					{
						id: 'draft-1',
						revision: 'r1',
						title: '周报草稿',
						text: '周报',
						files: [],
						attachments: [],
						origin: 'old-chat',
						at: 10,
						models: ['model'],
						dispatch: '',
						directory: '',
						delivery: '',
						device: '电脑'
					},
					{
						id: 'draft-home',
						revision: 'r2',
						title: '首页草稿',
						text: '首页未发完',
						files: [],
						attachments: [],
						origin: '',
						at: 11,
						models: ['model'],
						dispatch: '',
						directory: '',
						delivery: '',
						device: '电脑'
					}
				]
			: [],
	library: async (q: string) =>
		q === '合同'
			? {
					total: 1,
					bytes: 256,
					items: [
						{
							id: 'f2',
							original: '合同.pdf',
							name: '合同',
							size: 256,
							created: 2,
							mime: 'application/pdf'
						}
					]
				}
			: {
					total: 1,
					bytes: 1024,
					items: [
						{
							id: 'f1',
							original: 'photo.png',
							name: 'photo',
							size: 1024,
							created: 1,
							mime: 'image/png',
							generated: true,
							chat: 'c1'
						}
					]
				}
}));

it('opens a search hit and hands an attachment to the same account without sending', async () => {
	const { user } = await import('$lib/stores');
	const { takeHandoff } = await import('$lib/utils/handoff');
	const Files = (await import('../../../routes/(app)/workspace/files/+page.svelte')).default;
	user.set({ id: 'owner', role: 'admin' } as Parameters<typeof user.set>[0]);
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new Files({ target });
	try {
		await vi.waitFor(() => expect(target.textContent).toContain('发到对话'), { timeout: 3000 });
		expect(target.querySelector('a[href="/c/c1"]')).toBeTruthy();
		Array.from(target.querySelectorAll('button'))
			.find((b) => b.textContent?.includes('发到对话'))!
			.click();
		expect(nav.goto).toHaveBeenCalledWith('/');
		const result = takeHandoff(sessionStorage, 'chat', { ownerId: 'owner' });
		expect(result?.files).toEqual([{ id: 'f1', type: 'image', name: 'photo.png' }]);
		expect(result?.send).toBe(false);
	} finally {
		app.$destroy();
		target.remove();
	}
});

const work = vi.hoisted(() => ({
	save: vi.fn(),
	patch: vi.fn(),
	upload: vi.fn(),
	resolveLegacy: vi.fn(async () => ({ prompt_id: 'prompt-migrated' }))
}));
vi.mock('$lib/utils/reliable-upload', () => ({
	uploadFileReliably: work.upload,
	uploadErrorText: (error: Error) => error.message
}));

const button = (root: HTMLElement, label: string) =>
	Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;

it('keeps selection and preview after starring, and hands off under the owner only', async () => {
	const { user } = await import('$lib/stores');
	const { takeHandoff } = await import('$lib/utils/handoff');
	const Files = (await import('../../../routes/(app)/workspace/files/+page.svelte')).default;
	user.set({ id: 'owner', role: 'admin' } as Parameters<typeof user.set>[0]);
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new Files({ target });
	try {
		await vi.waitFor(() => expect(button(target, '全选已加载')).toBeTruthy());
		button(target, '全选已加载').click();
		await vi.waitFor(() => expect(button(target, '批量收藏')).toBeTruthy());
		button(target, '批量收藏').click();
		await vi.waitFor(() =>
			expect(target.querySelector('[aria-label="收藏 photo"]')?.getAttribute('aria-pressed')).toBe(
				'true'
			)
		);
		expect(work.patch).toHaveBeenCalledWith('files', 'PATCH', { ids: ['f1'], favorite: true });
		expect(target.textContent).toContain('已选 1');
		expect(button(target, '发到对话')).toBeTruthy();
		button(target, '带去精答').click();
		expect(nav.goto).toHaveBeenCalledWith('/answer');
		expect(takeHandoff(sessionStorage, 'answer', { ownerId: 'other' })).toBeNull();
		button(target, '带去讨论').click();
		expect(takeHandoff(sessionStorage, 'discuss', { ownerId: 'owner' })).toMatchObject({
			send: false,
			files: [{ id: 'f1' }]
		});
	} finally {
		app.$destroy();
		target.remove();
	}
});

it('retries only the failed upload and shows a link for a reused file', async () => {
	const { user } = await import('$lib/stores');
	const Upload = (await import('./FileUpload.svelte')).default;
	user.set({ id: 'owner', role: 'admin' } as Parameters<typeof user.set>[0]);
	const target = document.createElement('div');
	const finished = vi.fn();
	work.upload
		.mockResolvedValueOnce({ file: { id: 'old' }, reused: true })
		.mockRejectedValueOnce(new Error('网络中断'))
		.mockResolvedValueOnce({ file: { id: 'new' } });
	const app = new Upload({ target, props: { finished } });
	try {
		const input = target.querySelector('input')!;
		const files = [
			{ name: 'a.png', type: 'image/png', size: 1 },
			{ name: 'b.txt', type: 'text/plain', size: 42 }
		];
		Object.defineProperty(input, 'files', { value: files });
		input.dispatchEvent(new window.Event('change'));
		await vi.waitFor(() => expect(target.textContent).toContain('网络中断'));
		expect(target.querySelector('a[href="/workspace/files?item=old"]')).toBeTruthy();
		button(target, '重试未完成项').click();
		await vi.waitFor(() => expect(target.textContent).toContain('已完成 2 / 2'));
		expect(work.upload.mock.calls.map((c) => c[1].name)).toEqual(['a.png', 'b.txt', 'b.txt']);
		expect(finished).toHaveBeenCalledTimes(2);
	} finally {
		app.$destroy();
	}
});

it('retains edited text and the base revision on conflict, and can save an independent copy', async () => {
	const Shelf = (await import('./WorkShelf.svelte')).default;
	const target = document.createElement('div');
	const app = new Shelf({
		target,
		props: { standalone: true, category: 'chat', entry: 'draft-1' }
	});
	work.save
		.mockRejectedValueOnce({ status: 409, detail: '另一台设备已更改' })
		.mockResolvedValueOnce({});
	try {
		await vi.waitFor(() => expect(button(target, '编辑')).toBeTruthy());
		button(target, '编辑').click();
		await vi.waitFor(() => expect(target.querySelector('textarea')).toBeTruthy());
		const input = target.querySelector('textarea')!;
		input.value = '新版周报';
		input.dispatchEvent(new window.Event('input'));
		button(target, '保存').click();
		await vi.waitFor(() => expect(target.textContent).toContain('另一台设备已更改'));
		expect(input.value).toBe('新版周报');
		expect(work.save).toHaveBeenCalledWith(
			'chat',
			'draft-1',
			expect.objectContaining({ text: '新版周报', models: ['model'] }),
			'r1'
		);
		button(target, '另存一份').click();
		await vi.waitFor(() => expect(work.save).toHaveBeenCalledTimes(2));
		expect(work.save.mock.calls[1][1]).not.toBe('draft-1');
		expect(work.save.mock.calls[1][3]).toBeNull();
	} finally {
		app.$destroy();
	}
});

it('redirects legacy ?tab=template links to prompts for managers and back to files for members', async () => {
	const { user } = await import('$lib/stores');
	const Files = (await import('../../../routes/(app)/workspace/files/+page.svelte')).default;
	nav.goto.mockClear();
	pageStore.current.set({ url: new URL('http://localhost/workspace/files?tab=template&entry=old-1') });
	user.set({ id: 'owner', role: 'admin' } as Parameters<typeof user.set>[0]);
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new Files({ target });
	try {
		await vi.waitFor(() =>
			expect(nav.goto).toHaveBeenCalledWith('/workspace/prompts/edit?id=prompt-migrated', {
				replaceState: true
			})
		);
		nav.goto.mockClear();
		user.set({ id: 'member', role: 'user', permissions: {} } as Parameters<typeof user.set>[0]);
		await vi.waitFor(() =>
			expect(nav.goto).toHaveBeenCalledWith('/workspace/files?tab=files', { replaceState: true })
		);
	} finally {
		app.$destroy();
		target.remove();
		pageStore.current.set({ url: new URL('http://localhost/workspace/files?item=f1&q=photo') });
	}
});

it('collects files across queries, removes individual picks and clears them when the account changes', async () => {
	const { user } = await import('$lib/stores');
	const { takeHandoff } = await import('$lib/utils/handoff');
	const Files = (await import('../../../routes/(app)/workspace/files/+page.svelte')).default;
	user.set({ id: 'owner', role: 'admin' } as Parameters<typeof user.set>[0]);
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new Files({ target });
	try {
		await vi.waitFor(() => expect(button(target, '全选已加载')).toBeTruthy());
		button(target, '全选已加载').click();
		const search = target.querySelector<HTMLInputElement>('[aria-label="搜索文件"]')!;
		search.value = '合同';
		search.dispatchEvent(new window.Event('input'));
		await vi.waitFor(() => {
			expect(search.value).toBe('合同');
			expect(target.querySelector('[aria-label="选择 合同"]')).toBeTruthy();
		});
		button(target, '全选已加载').click();
		await vi.waitFor(() => expect(target.textContent).toContain('已选 2（含列表外 1 份）'));
		button(target, '带去讨论').click();
		expect(
			takeHandoff(sessionStorage, 'discuss', { ownerId: 'owner' })?.files?.map((f) => f.id)
		).toEqual(['f1', 'f2']);
		button(target, '已选 2（含列表外 1 份） · 查看').click();
		await vi.waitFor(() =>
			expect(target.querySelector('[aria-label="取消选择 photo"]')).toBeTruthy()
		);
		target.querySelector<HTMLButtonElement>('[aria-label="取消选择 photo"]')!.click();
		await vi.waitFor(() => expect(target.textContent).toContain('已选 1'));
		user.set({ id: 'other', role: 'admin' } as Parameters<typeof user.set>[0]);
		await vi.waitFor(() => expect(target.textContent).not.toContain('已选 1'));
	} finally {
		app.$destroy();
		target.remove();
	}
});

it('adds files from different searches to a chat draft, prevents duplicates and saves ids only', async () => {
	const Editor = (await import('./WorkEditor.svelte')).default;
	const target = document.createElement('div');
	const close = vi.fn();
	const app = new Editor({ target, props: { row: null, close } });
	work.save.mockClear();
	try {
		const title = target.querySelector('input')!;
		title.value = '资料包';
		title.dispatchEvent(new window.Event('input'));
		button(target, '从我的文件添加').click();
		const add = () =>
			Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes('photo'))!;
		await vi.waitFor(() => expect(add()).toBeTruthy());
		add().click();
		await vi.waitFor(() => expect(add().disabled).toBe(true));
		const search = target.querySelector<HTMLInputElement>('[aria-label="搜索我的文件"]')!;
		search.value = '合同';
		search.dispatchEvent(new window.Event('input'));
		const second = () =>
			Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes('合同'))!;
		await vi.waitFor(() => expect(second()).toBeTruthy());
		second().click();
		await vi.waitFor(() => expect(target.textContent).toContain('2 / 8 个附件'));
		button(target, '保存').click();
		await vi.waitFor(() => expect(close).toHaveBeenCalledWith(true));
		expect(work.save.mock.calls[0][0]).toBe('chat');
		expect(work.save.mock.calls[0][2].files).toEqual(['f1', 'f2']);
	} finally {
		app.$destroy();
	}
});

it('clears chatId before navigating home when resuming a draft without origin', async () => {
	const { chatId } = await import('$lib/stores');
	const { get } = await import('svelte/store');
	const Shelf = (await import('./WorkShelf.svelte')).default;
	chatId.set('A');
	nav.goto.mockClear();
	let chatIdAtGoto: string | null = null;
	nav.goto.mockImplementationOnce(async () => {
		chatIdAtGoto = get(chatId);
	});
	const target = document.createElement('div');
	const app = new Shelf({
		target,
		props: { standalone: true, category: 'chat', entry: 'draft-home' }
	});
	try {
		await vi.waitFor(() => expect(button(target, '带入')).toBeTruthy());
		button(target, '带入').click();
		await vi.waitFor(() =>
			expect(nav.goto).toHaveBeenCalledWith('/?resume=chat&entry=draft-home')
		);
		expect(chatIdAtGoto).toBe('');
		expect(get(chatId)).toBe('');
	} finally {
		app.$destroy();
	}
});
