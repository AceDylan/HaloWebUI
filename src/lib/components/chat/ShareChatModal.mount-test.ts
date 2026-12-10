import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
const api = vi.hoisted(() => ({ getChatById: vi.fn(), shareChatById: vi.fn(), deleteSharedChatById: vi.fn() }));
const copy = vi.hoisted(() => vi.fn());
const success = vi.hoisted(() => vi.fn());
vi.mock('$lib/apis/chats', () => api);
vi.mock('$lib/utils', () => ({ copyToClipboard: copy }));
vi.mock('svelte-sonner', () => ({ toast: { success } }));

let app: { $destroy: () => void; $set: (props: { chatId?: string; show?: boolean }) => void };
const flush = () => new Promise<void>(r => setTimeout(r, 6));
const id = 'chat1';
const record = (id: string, share_id: string | null = null) => ({ id, share_id, chat: { models: [] } });
const btn = (selector: string) => document.body.querySelector<HTMLButtonElement>(selector)!;
const main = () => btn('#copy-and-share-chat-button');
const url = () => document.body.querySelector<HTMLInputElement>('[data-share-url]')?.value;
const notice = () => document.body.querySelector('[data-share-notice]')?.textContent;
const mount = async () => {
	const Modal = (await import('./ShareChatModal.svelte')).default;
	app = new Modal({
		target: document.body, props: { chatId: id, show: true },
		context: new Map([['i18n', writable({ t: (s: string) => s })]])
	});
	await flush();
};
beforeEach(() => {
	api.getChatById.mockResolvedValue(record(id));
	api.shareChatById.mockResolvedValue({ id: 'snap1' });
	api.deleteSharedChatById.mockResolvedValue(true);
	copy.mockResolvedValue(true);
});
afterEach(() => { app?.$destroy(); document.body.innerHTML = ''; vi.resetAllMocks(); });

it('keeps the active URL selectable after denied copy; retry does not publish again and revoke clears it', async () => {
	copy.mockResolvedValueOnce(false);
	await mount();
	main().click(); main().click(); await flush();
	expect(api.shareChatById).toHaveBeenCalledTimes(1);
	expect(url()).toBe('http://localhost/s/snap1');
	expect(document.body.querySelector('[data-share-url]')?.hasAttribute('readonly')).toBe(true);
	expect(notice()).toContain('copying failed');
	expect(success).not.toHaveBeenCalled();
	main().click(); await flush();
	expect(api.shareChatById).toHaveBeenCalledTimes(1);
	expect(copy).toHaveBeenLastCalledWith(url());
	expect(success).toHaveBeenCalledOnce();
	btn('[data-share-revoke]').click(); await flush();
	expect(api.deleteSharedChatById).toHaveBeenCalledTimes(1);
	expect(url()).toBeUndefined();
	expect(notice()).toContain('revoked');
});
it('copies an existing snapshot without updating it; only the explicit update publishes changes', async () => {
	api.getChatById.mockResolvedValue(record(id, 'existing'));
	await mount();
	main().click(); await flush();
	expect(copy).toHaveBeenCalledWith('http://localhost/s/existing');
	expect(api.shareChatById).not.toHaveBeenCalled();
	btn('[data-share-update]').click(); await flush();
	expect(api.shareChatById).toHaveBeenCalledOnce();
});
it('reconciles an uncertain create before offering another write', async () => {
	api.shareChatById.mockRejectedValueOnce(new Error('lost response'));
	await mount(); main().click(); await flush();
	expect(notice()).toContain('Check its status');
	expect(main()).toBeFalsy();
	api.getChatById.mockResolvedValueOnce(record(id, 'created-before-disconnect'));
	const retry = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === 'Retry')!;
	retry.click(); await flush();
	expect(url()).toContain('created-before-disconnect');
	main().click(); await flush();
	expect(api.shareChatById).toHaveBeenCalledTimes(1);
});
it('ignores a previous chat’s late write when switching chats', async () => {
	let release!: (result: { id: string }) => void;
	api.shareChatById.mockImplementationOnce(() => new Promise(r => { release = r; }));
	await mount(); main().click();
	api.getChatById.mockResolvedValueOnce(record('next', 'next-link'));
	app.$set({ chatId: 'next' }); await tick(); await flush();
	release({ id: 'previous-link' }); await flush();
	expect(url()).toBe('http://localhost/s/next-link');
	expect(copy).not.toHaveBeenCalled();
});
it('never reports a rejected revoke as success; a status refresh re-enables revoke for the same URL', async () => {
	api.getChatById.mockResolvedValue(record(id, 'active'));
	api.deleteSharedChatById.mockResolvedValueOnce(false);
	await mount(); btn('[data-share-revoke]').click(); await flush();
	expect(notice()).toContain('Check its status');
	expect(notice()).not.toContain('revoked');
	const retry = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === 'Retry')!;
	retry.click(); await flush();
	expect(url()).toBe('http://localhost/s/active');
	btn('[data-share-revoke]').click(); await flush();
	expect(url()).toBeUndefined();
	expect(api.shareChatById).not.toHaveBeenCalled();
});


it('does not offer publication or report a usable link on malformed read and create receipts', async () => {
	api.getChatById.mockResolvedValueOnce({ id, chat: { models: [] }, share_id: { invalid: true } });
	await mount();
	expect(main()).toBeFalsy();
	expect(notice()).toContain('Check its status');
	const retry = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === 'Retry')!;
	retry.click(); await flush();
	api.shareChatById.mockResolvedValueOnce({ id: 123 });
	main().click(); await flush();
	expect(main()).toBeFalsy();
	expect(url()).toBeUndefined();
	expect(copy).not.toHaveBeenCalled();
	expect(notice()).toContain('Check its status');
});
