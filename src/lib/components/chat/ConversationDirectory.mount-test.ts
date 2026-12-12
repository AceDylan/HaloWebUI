import { expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import { get } from 'svelte/store';
import { tick } from 'svelte';

installDominoDom('http://localhost/c/chat');

it('searches reply text on this branch and reveals the message without including tool output', async () => {
	const Directory = (await import('./ConversationDirectory.svelte')).default;
	const { pendingMessageReveal } = await import('$lib/stores');
	const target = document.createElement('div');
	document.body.appendChild(target);
	const history = {
		currentId: 'a',
		messages: {
			q: { role: 'user', content: [{ text: '问题' }] },
			a: {
				role: 'assistant',
				parentId: 'q',
				content: '<details type="tool_calls">隐藏记录</details>' + '开头'.repeat(100) + '关键字 End'
			},
			b: { role: 'assistant', parentId: 'q', content: '关键字 其他分支' }
		}
	};
	const app = new Directory({ target, props: { history, chatId: 'chat' } });
	try {
		target.querySelector('button')!.click();
		await tick();
		expect(document.body.textContent).toContain('问题');
		expect(document.body.textContent).not.toContain('开头');
		const search = document.querySelector<HTMLInputElement>('[aria-label="搜索当前分支"]')!;
		search.value = '隐藏记录';
		search.dispatchEvent(new window.Event('input'));
		await tick();
		expect(document.body.textContent).toContain('没有匹配');
		search.value = '关键字';
		search.dispatchEvent(new window.Event('input'));
		await tick();
		expect(document.body.textContent).not.toContain('其他分支');
		expect(document.querySelector('mark')?.textContent).toBe('关键字');
		document.querySelector('mark')!.closest('button')!.click();
		expect(get(pendingMessageReveal)).toEqual({ chatId: 'chat', messageId: 'a' });
	} finally {
		pendingMessageReveal.set(null);
		app.$destroy();
		target.remove();
	}
}, 30000);

const services = vi.hoisted(() => ({
	kept: vi.fn(async () => [] as string[]),
	save: vi.fn(),
	template: vi.fn(),
	download: vi.fn()
}));
vi.mock('$app/navigation', () => ({ beforeNavigate: vi.fn() }));
vi.mock('$lib/apis/bookmarks', () => ({ getChatBookmarkIds: services.kept }));
vi.mock('$lib/apis/notes', () => ({ createNewNote: services.save }));
vi.mock('$lib/apis/personal', () => ({ saveWork: services.template }));
vi.mock('file-saver', () => ({ default: { saveAs: services.download } }));

it('selects across filters, keeps edits after failure, then saves only reviewed text and a message pointer', async () => {
	const Directory = (await import('./ConversationDirectory.svelte')).default;
	const { chatTitle, user } = await import('$lib/stores');
	user.set({ id: 'me' } as Parameters<typeof user.set>[0]);
	chatTitle.set('测试/摘录');
	services.kept.mockResolvedValueOnce(['a']);
	const target = document.createElement('div');
	document.body.appendChild(target);
	const history = {
		currentId: 'a',
		messages: {
			q: { role: 'user', content: '第一问' },
			a: { role: 'assistant', parentId: 'q', content: '回复文本\n\n    code' },
			b: { role: 'assistant', parentId: 'q', content: '别的回答' }
		}
	};
	const app = new Directory({ target, props: { history, chatId: 'chat' } });
	const click = async (text: string) => {
		const button = Array.from(document.querySelectorAll('button')).find((el) =>
			el.textContent?.includes(text)
		);
		expect(button, text).toBeTruthy();
		button!.click();
		await tick();
	};
	try {
		await click('对话目录');
		await click('已收藏');
		expect(document.body.textContent).not.toContain('第一问');
		await click('多选摘录');
		await click('回复文本');
		await click('只看提问');
		await click('全选匹配项');
		await click('预览摘录（2）');
		const field = document.querySelector<HTMLTextAreaElement>('[aria-label="摘录正文"]')!;
		expect(field.value).toBe('## 提问\n\n第一问\n\n## 回复\n\n回复文本\n\n    code');
		field.value = '整理后的正文';
		field.dispatchEvent(new window.Event('input'));
		await tick();
		await click('下载 Markdown');
		expect(services.download).toHaveBeenCalledWith(expect.anything(), '测试 摘录.md');
		services.save.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ id: 'note' });
		await click('存为工作区笔记');
		await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).toBeTruthy());
		expect(field.value).toBe('整理后的正文');
		await click('存为工作区笔记');
		await vi.waitFor(() =>
			expect(document.querySelector('a')?.getAttribute('href')).toBe('/workspace/notes?item=note')
		);
		expect(services.save.mock.calls[1][1]).toEqual({
			title: '测试/摘录',
			content: '整理后的正文',
			access_control: {},
			data: { excerpt: { chatId: 'chat', messageId: 'q' } }
		});
	} finally {
		app.$destroy();
		target.remove();
		user.set(undefined);
	}
});

it('reads bookmarks on direct entry, retries failure, and ignores a late response after leaving', async () => {
	const Directory = (await import('./ConversationDirectory.svelte')).default;
	const { chatBookmarkIds } = await import('$lib/stores');
	let resolve!: (ids: string[]) => void;
	services.kept.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(
		() =>
			new Promise<string[]>((done) => {
				resolve = done;
			})
	);
	const target = document.createElement('div');
	document.body.appendChild(target);
	const history = { currentId: 'r', messages: { r: { role: 'assistant', content: '结论' } } };
	const app = new Directory({ target, props: { history, chatId: 'first' } });
	try {
		target.querySelector('button')!.click();
		await tick();
		Array.from(document.querySelectorAll('button')).forEach((button) => {
			if (button.textContent?.trim() === '已收藏') button.click();
		});
		await vi.waitFor(() => expect(document.body.textContent).toContain('收藏读取失败'));
		expect(document.body.textContent).not.toContain('还没有收藏');
		document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
		await tick();
		expect(document.body.textContent).toContain('正在读取收藏');
	} finally {
		app.$destroy();
		target.remove();
	}
	chatBookmarkIds.set({ chatId: 'second', ids: new Set(['other']) });
	resolve(['r']);
	await tick();
	expect(get(chatBookmarkIds)).toEqual({ chatId: 'second', ids: new Set(['other']) });
});
