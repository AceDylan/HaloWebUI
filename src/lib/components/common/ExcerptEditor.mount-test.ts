import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/c/c1');

const promptsApi = vi.hoisted(() => ({
	createNewPrompt: vi.fn(),
	getPromptByCommand: vi.fn(),
	getPrompts: vi.fn(async () => []),
	updatePromptById: vi.fn()
}));
vi.mock('$lib/apis/prompts', () => promptsApi);
vi.mock('$lib/apis/notes', () => ({ createNewNote: vi.fn() }));
vi.mock('$app/navigation', () => ({ beforeNavigate: vi.fn() }));

const button = (root: HTMLElement, label: string) =>
	Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;

describe('ExcerptEditor prompt retry behavior', () => {
	beforeEach(() => {
		promptsApi.createNewPrompt.mockReset();
		promptsApi.getPromptByCommand.mockReset();
		promptsApi.getPrompts.mockReset();
		promptsApi.getPrompts.mockResolvedValue([]);
		promptsApi.updatePromptById.mockReset();
		(globalThis as unknown as { localStorage: { token: string } }).localStorage.token = 'tok';
	});

	it('treats failed update on retry as an error, keeping edited content instead of marking saved', async () => {
		const { user } = await import('$lib/stores');
		const ExcerptEditor = (await import('./ExcerptEditor.svelte')).default;
		user.set({ id: 'u1', role: 'user', permissions: {} } as Parameters<typeof user.set>[0]);

		const target = document.createElement('div');
		document.body.appendChild(target);
		const app = new ExcerptEditor({
			target,
			props: {
				excerpt: { title: '摘录标题', content: '原始摘录正文', chatId: 'c1', messageId: 'm1' },
				close: vi.fn()
			}
		});

		try {
			// Modal portals its content into document.body on mount.
			await vi.waitFor(() => expect(button(document.body, '存为提示词')).toBeTruthy());

			// First attempt: creation succeeded remotely but response was lost, and lookup failed too.
			promptsApi.createNewPrompt.mockRejectedValueOnce(new Error('network lost'));
			promptsApi.getPromptByCommand.mockRejectedValueOnce(new Error('lookup failed'));

			button(document.body, '存为提示词').click();
			await vi.waitFor(() =>
				expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
					'未确认保存成功'
				)
			);
			const cmd = promptsApi.createNewPrompt.mock.calls[0][1].command;
			expect(cmd).toMatch(/^tpl-[0-9a-f]{8}$/);

			// User edits content and retries: lookup finds old server record, but update returns no id / fails.
			const textarea = document.body.querySelector<HTMLTextAreaElement>('textarea')!;
			textarea.value = '修改后的最新摘录正文';
			textarea.dispatchEvent(new window.Event('input'));

			promptsApi.createNewPrompt.mockRejectedValueOnce(new Error('duplicate command'));
			promptsApi.getPromptByCommand.mockResolvedValueOnce({
				id: 'p-existing',
				user_id: 'u1',
				name: '摘录标题',
				command: cmd,
				content: '原始摘录正文'
			});
			promptsApi.updatePromptById.mockRejectedValueOnce(new Error('update failed'));

			button(document.body, '存为提示词').click();
			await vi.waitFor(() => expect(promptsApi.updatePromptById).toHaveBeenCalledTimes(1));
			await vi.waitFor(() =>
				expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
					'未确认保存成功'
				)
			);
			// Must NOT claim saved, and edited text must remain editable.
			expect(document.body.textContent).not.toContain('已保存');
			expect(textarea.value).toBe('修改后的最新摘录正文');
			expect(textarea.readOnly).toBe(false);

			// Next retry succeeds when update returns the updated prompt id.
			promptsApi.createNewPrompt.mockRejectedValueOnce(new Error('duplicate command'));
			promptsApi.getPromptByCommand.mockResolvedValueOnce({
				id: 'p-existing',
				user_id: 'u1',
				name: '摘录标题',
				command: cmd,
				content: '原始摘录正文'
			});
			promptsApi.updatePromptById.mockResolvedValueOnce({
				id: 'p-existing',
				user_id: 'u1',
				name: '摘录标题',
				command: cmd,
				content: '修改后的最新摘录正文'
			});

			button(document.body, '存为提示词').click();
			await vi.waitFor(() => expect(document.body.textContent).toContain('已保存'));
		} finally {
			app.$destroy();
			target.remove();
		}
	});
});

describe('记到日志', () => {
	it('sends the edited reply with its chat, once under one key, and offers only the log', async () => {
		const { user } = await import('$lib/stores');
		const ExcerptEditor = (await import('./ExcerptEditor.svelte')).default;
		user.set({ id: 'u1', role: 'admin' } as Parameters<typeof user.set>[0]);
		const sent: Record<string, string>[] = [];
		vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
			expect(url).toContain('/vault/journal');
			sent.push(JSON.parse(String(init?.body)));
			return sent.length === 1
				? new Response('{"detail":"Hermes 没有回应"}', { status: 502 })
				: new Response('{"ok":true,"action":"appended","path":"日志/2026-12/2026-12-28.md"}');
		}));
		const app = new ExcerptEditor({
			target: document.body,
			props: {
				excerpt: { title: '取景框', content: '改成稳态构图线', chatId: 'c1', messageId: 'm1' },
				journal: true,
				close: vi.fn()
			}
		});
		try {
			await vi.waitFor(() => expect(button(document.body, '存入今天的日志')).toBeTruthy());
			expect(button(document.body, '存为工作区笔记')).toBeFalsy();
			button(document.body, '存入今天的日志').click();
			await vi.waitFor(() =>
				expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Hermes 没有回应')
			);
			button(document.body, '存入今天的日志').click();
			await vi.waitFor(() => expect(document.body.textContent).toContain('查看日志'));
			expect(sent[1]).toEqual(sent[0]);
			expect(sent[0]).toMatchObject({
				title: '取景框',
				content: '改成稳态构图线\n\n来自对话：[取景框](http://localhost/c/c1)'
			});
			expect(sent[0].key).toMatch(/^c1:m1:[0-9a-f]{24}$/);
		} finally {
			app.$destroy();
			vi.unstubAllGlobals();
		}
	});
});
