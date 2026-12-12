import { expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
installDominoDom('http://localhost/workspace/files');

const nav = vi.hoisted(() => ({ goto: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return { page: writable({ url: new URL('http://localhost/workspace/files?item=f1&q=photo') }) };
});
vi.mock('$lib/apis/personal', async (read) => ({
	...(await read<typeof import('$lib/apis/personal')>()),
	saveWork: work.save,
	personal: work.patch,
	saved: async (kind: string) =>
		kind === 'template'
			? [
					{
						id: 'tpl',
						revision: 'r1',
						title: '模板',
						text: '周报',
						files: [],
						attachments: [],
						origin: 'old-chat',
						at: 10,
						models: ['model']
					}
				]
			: [],
	library: async () => ({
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
	})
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
	upload: vi.fn()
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
		props: { standalone: true, category: 'template', entry: 'tpl' }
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
			'template',
			'tpl',
			expect.objectContaining({ text: '新版周报', models: ['model'] }),
			'r1'
		);
		button(target, '另存一份').click();
		await vi.waitFor(() => expect(work.save).toHaveBeenCalledTimes(2));
		expect(work.save.mock.calls[1][1]).not.toBe('tpl');
		expect(work.save.mock.calls[1][3]).toBeNull();
	} finally {
		app.$destroy();
	}
});

it('uses a template in the current conversation without navigating or sending', async () => {
	const Shelf = (await import('./WorkShelf.svelte')).default;
	const target = document.createElement('div');
	const restore = vi.fn();
	nav.goto.mockClear();
	const app = new Shelf({ target, props: { origin: 'other-chat', restore } });
	try {
		button(target, '草稿与模板').click();
		await vi.waitFor(() => expect(button(target, '使用模板')?.disabled).toBe(false));
		button(target, '使用模板').click();
		await vi.waitFor(() => expect(button(target, '带入')).toBeTruthy());
		button(target, '带入').click();
		expect(restore).toHaveBeenCalledWith(expect.objectContaining({ id: 'tpl' }));
		expect(nav.goto).not.toHaveBeenCalled();
	} finally {
		app.$destroy();
	}
});
