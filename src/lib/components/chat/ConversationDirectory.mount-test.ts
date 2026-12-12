import { expect, it } from 'vitest';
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
