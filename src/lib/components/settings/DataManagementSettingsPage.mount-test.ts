import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';
installDominoDom('http://localhost/settings/chats');
const api = vi.hoisted(() => ({
	importChatsBatch: vi.fn(),
	getChatList: vi.fn(),
	getChatBackup: vi.fn()
}));
const toast = vi.hoisted(() => ({
	success: vi.fn(),
	info: vi.fn(),
	warning: vi.fn(),
	error: vi.fn()
}));
const saveAs = vi.hoisted(() => vi.fn());
vi.mock('$lib/apis/chats', () => api);
vi.mock('svelte-sonner', () => ({ toast }));
vi.mock('file-saver', () => ({ default: { saveAs } }));
vi.mock('$app/stores', () => ({
	page: writable({ url: new URL('http://localhost/settings/chats'), params: {}, data: {} })
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

let app: { $destroy(): void };
const good = {
	title: 'Saved',
	history: { currentId: 'm', messages: { m: { role: 'user', content: 'hello' } } }
};
const btn = (title: string) =>
	Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
		(b) => b.textContent?.trim() === title
	);
async function upload(data: unknown) {
	const el = document.querySelector<HTMLInputElement>('input[type=file]')!;
	Object.defineProperty(el, 'files', {
		configurable: true,
		value: [{ name: 'backup.json', data: JSON.stringify(data) }]
	});
	el.dispatchEvent(new window.Event('change'));
	await tick();
	await tick();
}
beforeEach(async () => {
	vi.stubGlobal(
		'FileReader',
		class {
			onload?: (e: { target: { result: string } }) => void;
			readAsText(file: { data: string }) {
				this.onload?.({ target: { result: file.data } });
			}
		}
	);
	(await import('$lib/stores')).user.set({
		id: 'owner',
		role: 'user',
		name: 'Owner',
		email: 'owner@example.test',
		profile_image_url: ''
	});
	const Component = (await import('./DataManagementSettingsPage.svelte')).default;
	app = new Component({
		target: document.body,
		context: new Map([['i18n', writable({ t: (v: string) => v })]])
	});
	await tick();
});
afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});
it('does not offer a destructive restore for an unrelated backup', async () => {
	await upload([{ not_history: 42 }]);
	expect(btn('Start restore')).toBeUndefined();
	expect(btn('Replace current chats')).toBeUndefined();
	expect(toast.error).toHaveBeenCalled();
	expect(api.importChatsBatch).not.toHaveBeenCalled();
});
it('requires separate partial and replace consent, then submits just the valid row once', async () => {
	api.importChatsBatch.mockResolvedValue({ imported: 1, failed: 0 });
	api.getChatList.mockResolvedValue([]);
	await upload([{ chat: good }, { title: 'Other settings' }]);
	btn('Replace current chats')!.click();
	await tick();
	const go = btn('Start restore')!;
	expect(go.disabled).toBe(true);
	expect(document.body.textContent).toContain('#2 Other settings');
	const choices = Array.from(document.querySelectorAll<HTMLInputElement>('input[type=checkbox]'));
	for (const input of choices) {
		input.checked = true;
		input.dispatchEvent(new window.Event('change'));
		await tick();
	}
	expect(go.disabled).toBe(false);
	go.click();
	go.click();
	await tick();
	await tick();
	expect(api.importChatsBatch).toHaveBeenCalledTimes(1);
	expect(api.importChatsBatch.mock.calls[0].slice(2)).toEqual(['replace', 1, true, 'account']);
	expect(api.importChatsBatch.mock.calls[0][1]).toHaveLength(1);
});

it('marks a folder backup merge-only so it cannot erase unrelated chats', async () => {
	await upload({
		format: 'halowebui.chat-backup',
		version: 1,
		scope: 'folder',
		chats: [
			{
				chat: good,
				restore: {
					source_id: 'x',
					proof: 'p',
					created_at: 1,
					updated_at: 2,
					archived: false,
					bookmarks: []
				}
			}
		]
	});
	expect(btn('Replace current chats')?.disabled).toBe(true);
	expect(btn('Start import')?.disabled).toBe(false);
});
