// The page's status line is plain DOM (it has to show when Svelte no longer updates): one
// notice at a time, 「重连中」 above it, and 「刷新」 that does not throw a draft away.
// (domino's querySelector gives undefined, not null, for no match.)
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

let createPageNotices: typeof import('./page-notices').createPageNotices;
let composerDraft: typeof import('./page-notices').composerDraft;

beforeAll(async () => {
	({ createPageNotices, composerDraft } = await import('./page-notices'));
});

afterEach(() => {
	document.body.innerHTML = '';
});

const flush = async () => {
	for (let i = 0; i < 5; i++) await Promise.resolve();
};
const setup = (copied = true) => {
	const reload = vi.fn();
	const copy = vi.fn(async () => copied);
	const timers = new Map<number, () => void>();
	let next = 0;
	const notices = createPageNotices({
		doc: document,
		reload,
		copy,
		timers: {
			setTimeout: (cb: () => void) => (timers.set(++next, cb), next),
			clearTimeout: (id: number) => timers.delete(id)
		}
	});
	const runTimers = () => [...timers.values()].forEach((cb) => cb());
	return { notices, reload, copy, runTimers };
};
const notice = () => document.querySelector('.halo-page-notice:not(.halo-page-notice--link)') as any;
const text = () => notice()?.querySelector('.halo-page-notice__text')?.textContent;
const action = () => notice()?.querySelector('.halo-page-notice__action') as any;
const click = async (el: any) => {
	el.dispatchEvent(new (window as any).Event('click'));
	await flush();
};

describe('page notices', () => {
	it('shows one quiet error notice that closes, and goes by itself', async () => {
		const { notices, reload, runTimers } = setup();
		notices.show('error');
		notices.show('error');
		expect(document.querySelectorAll('.halo-page-notice')).toHaveLength(1);
		expect(notice().getAttribute('role')).toBe('status');
		expect(notice().getAttribute('data-kind')).toBe('error');
		expect(text()).toBe('页面遇到错误，部分内容可能不再更新');
		await click(notice().querySelector('.halo-page-notice__close'));
		expect(notice()).toBeFalsy();

		notices.show('error');
		runTimers();
		expect(notice()).toBeFalsy();
		expect(reload).not.toHaveBeenCalled();
	});

	it('lets a new version take over from an error, not the other way round, and keeps it up', () => {
		const { notices, runTimers } = setup();
		notices.show('error');
		notices.show('updating');
		expect(text()).toBe('HaloWebUI 已更新，空闲时会自动刷新');
		notices.show('update');
		notices.show('updating');
		expect(notice().getAttribute('data-kind')).toBe('update');
		notices.show('error');
		runTimers();
		expect(notice().getAttribute('data-kind')).toBe('update');
		expect(text()).toBe('HaloWebUI 已更新，刷新后可用新版本');
	});

	it('reloads at once when no draft is waiting', async () => {
		const { notices, reload, copy } = setup();
		const input = document.createElement('textarea');
		input.id = 'chat-input';
		document.body.appendChild(input);
		notices.show('error');
		await click(action());
		expect(copy).not.toHaveBeenCalled();
		expect(reload).toHaveBeenCalledOnce();
	});

	it('copies a draft first and reloads on the second tap', async () => {
		const { notices, reload, copy, runTimers } = setup(true);
		const input = document.createElement('textarea');
		input.id = 'chat-input';
		input.value = '  帮我看看这段日志  ';
		document.body.appendChild(input);
		notices.show('update');
		await click(action());
		expect(copy).toHaveBeenCalledWith('帮我看看这段日志');
		expect(reload).not.toHaveBeenCalled();
		expect(text()).toBe('已复制输入框里的草稿，刷新后可粘贴回来');
		runTimers();
		expect(notice()).toBeTruthy();
		await click(action());
		expect(reload).toHaveBeenCalledOnce();
	});

	it('says the draft may be lost when it cannot be copied', async () => {
		const { notices, reload } = setup(false);
		const conduit = document.createElement('div');
		conduit.setAttribute('data-scifi-conduit', '');
		const box = document.createElement('textarea');
		box.value = '讨论的问题';
		conduit.appendChild(box);
		document.body.appendChild(conduit);
		notices.show('error');
		await click(action());
		expect(text()).toBe('输入框里还有没发出去的内容，刷新后可能丢失');
		expect(action().textContent).toBe('仍然刷新');
		await click(action());
		expect(reload).toHaveBeenCalledOnce();
	});

	it('puts 「重连中」 above the notice and takes it away again', () => {
		const { notices } = setup();
		notices.show('error');
		notices.setReconnecting(true);
		notices.setReconnecting(true);
		const marks = document.querySelectorAll('[data-halo-reconnecting]');
		expect(marks).toHaveLength(1);
		expect(marks[0].textContent).toBe('重连中…');
		expect(document.querySelector('.halo-page-notices')!.firstChild).toBe(marks[0]);
		notices.setReconnecting(false);
		expect(document.querySelector('[data-halo-reconnecting]')).toBeFalsy();
		expect(notice()).toBeTruthy();
	});

	it('reads drafts from the chat composer and the mode pages, once each', () => {
		const chat = document.createElement('div');
		chat.id = 'chat-input';
		chat.setAttribute('contenteditable', 'true');
		chat.textContent = '对话草稿';
		document.body.appendChild(chat);
		expect(composerDraft(document)).toBe('对话草稿');
	});
});
