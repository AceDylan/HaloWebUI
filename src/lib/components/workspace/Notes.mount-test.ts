import { tick } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/notes');

const nav = vi.hoisted(() => ({ goto: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$app/navigation', () => nav);

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
});

it.each([
	() => Promise.reject(new TypeError('offline')),
	() => Promise.resolve(new Response('{"detail":"session expired"}', { status: 401 })),
	() => Promise.resolve(new Response('{"detail":"server error"}', { status: 500 }))
])('shows an error and retries before presenting an empty library', async (fail) => {
	const { default: Notes } = await import('./Notes.svelte');
	const fetch = vi.fn().mockImplementationOnce(fail).mockResolvedValueOnce(new Response('[]'));
	vi.stubGlobal('fetch', fetch);
	const app = new Notes({
		target: document.body,
		context: new Map([['i18n', writable({ t: (key: string) => key })]])
	});
	try {
		await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).toBeTruthy());
		expect(document.body.textContent).not.toContain('No notes yet');
		(document.querySelector('[role="alert"] button') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(document.body.textContent).toContain('No notes yet'));
		expect(document.querySelector('[role="alert"]')).toBeFalsy();
	} finally {
		app.$destroy();
	}
});

const button = (label: string) => Array.from(document.querySelectorAll('button'))
	.find((el) => el.textContent?.trim() === label) as HTMLButtonElement;
const editor = () => document.querySelector('#note-content-textarea') as HTMLTextAreaElement;
const type = (el: HTMLTextAreaElement, text: string) => {
	el.value = text;
	el.dispatchEvent(new Event('input'));
};

async function openTestEditor() {
	const { default: Notes } = await import('./Notes.svelte');
	const { socket, user } = await import('$lib/stores');
	let remote = { id: 'n', user_id: 'me', access_control: null,
		data: { excerpt: { chatId: 'chat', messageId: 'm' } }, title: 'Example', content: 'original', meta: { version: 1 } };
	const saved: Record<string, unknown>[] = [];
	const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
	const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
		if (url.endsWith('/notes/')) return json([remote]);
		if (url.endsWith('/notes/n/update')) {
			const patch = JSON.parse(String(init?.body));
			saved.push(patch);
			if (patch.expected_version !== remote.meta.version) return json({ detail: 'note_version_conflict' }, 409);
			remote = { ...remote, ...patch, meta: { version: remote.meta.version + 1 } };
			return json(remote);
		}
		if (url.endsWith('/notes/n')) return json(remote);
		throw new Error('unexpected request: ' + url);
	});
	vi.stubGlobal('fetch', fakeFetch);
	let receive: ((event: unknown) => Promise<void>) | undefined;
	const fakeSocket = { emit: vi.fn(), on: (_: string, cb: typeof receive) => { receive = cb; }, off: vi.fn() };
	socket.set(fakeSocket as unknown as Parameters<typeof socket.set>[0]);
	user.set({ id: 'me' } as unknown as Parameters<typeof user.set>[0]);
	const app = new Notes({ target: document.body, context: new Map([['i18n', writable({ t: (key: string) => key })]]) });
	await vi.waitFor(() => expect(document.querySelector('[draggable="true"]')).toBeTruthy());
	(document.querySelector('[draggable="true"]') as HTMLElement).click();
	await vi.waitFor(() => expect(editor()?.value).toBe('original'));
	return {
		saved, server: () => remote, fakeFetch,
		changeRemote(content: string) {
			remote = { ...remote, content, meta: { version: remote.meta.version + 1 } };
		},
		receive: (id: string) => receive!({ note_id: 'n', user: { id }, data: { type: 'content:update', version: remote.meta.version } }),
		destroy() { app.$destroy(); socket.set(null); user.set(undefined); }
	};
}

it('keeps a stale draft on 409; reviewing the server copy re-enables a guarded manual merge', async () => {
	const state = await openTestEditor();
	try {
		type(editor(), 'laptop draft');
		state.changeRemote('saved from phone');
		button('Save').click();
		await vi.waitFor(() => expect(document.querySelector('details')?.textContent).toContain('saved from phone'));
		expect(editor().value).toBe('laptop draft');
		expect(button('Save').disabled).toBe(true);
		expect(state.saved).toEqual([{ title: 'Example', content: 'laptop draft', expected_version: 1 }]);
		button('保留草稿，以此版本继续合并').click();
		await vi.waitFor(() => expect(button('Save').disabled).toBe(false));
		expect(editor().value).toBe('laptop draft');
		type(editor(), 'merged both drafts');
		button('Save').click();
		await vi.waitFor(() => expect(editor()).toBeFalsy());
		expect(state.server().content).toBe('merged both drafts');
		expect(state.saved[1].expected_version).toBe(2);
	} finally {
		state.destroy();
	}
});

it.each(['me', 'another editor'])('handles %s invalidation without overwriting dirty input', async (id) => {
	const state = await openTestEditor();
	try {
		state.changeRemote('other device clean update');
		await state.receive(id);
		await vi.waitFor(() => expect(editor().value).toBe('other device clean update'));
		type(editor(), 'still typing');
		state.changeRemote('conflicting edit');
		await state.receive(id);
		await vi.waitFor(() => expect(button('Save').disabled).toBe(true));
		expect(editor().value).toBe('still typing');
		expect(document.querySelector('details')?.textContent).toContain('conflicting edit');
		expect(state.saved).toEqual([]);
	} finally {
		state.destroy();
	}
});

it('finds a match outside the preview and appends the next server-filtered page', async () => {
	const { default: Notes } = await import('./Notes.svelte');
	const record = (id: string) => ({ id, title: 'Hit ' + id, content: 'x'.repeat(200), meta: {} });
	vi.stubGlobal('fetch', vi.fn(async (url: string) => {
		if (url.endsWith('/notes/')) return new Response('[]');
		const request = new URL(url, 'http://localhost');
		expect(request.searchParams.get('q')).toBe('needle');
		const first = request.searchParams.get('offset') === '0';
		return new Response(JSON.stringify({ items: [record(first ? 'A' : 'B')], has_more: first }));
	}));
	const app = new Notes({ target: document.body, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
	try {
		await vi.waitFor(() => expect(document.querySelector('input[placeholder="Search Notes"]')).toBeTruthy());
		const input = document.querySelector('input[placeholder="Search Notes"]') as HTMLInputElement;
		input.value = 'needle';
		input.dispatchEvent(new Event('input'));
		await vi.waitFor(() => expect(document.body.textContent).toContain('Hit A'));
		button('显示更多匹配').click();
		await vi.waitFor(() => expect(document.body.textContent).toContain('Hit B'));
		expect(document.body.textContent).toContain('Hit A');
		expect(button('显示更多匹配')).toBeUndefined();
	} finally { app.$destroy(); }
});


it('opens a linked note by id without requiring it in the current list', async () => {
	const { default: Notes } = await import('./Notes.svelte');
	vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(
		url.endsWith('/notes/older') ? { id: 'older', title: 'older', content: 'full note' } : []
	))));
	const app = new Notes({ target: document.body, props: { linkedItem: 'older' },
		context: new Map([['i18n', writable({ t: (key: string) => key })]]) });
	try {
		await vi.waitFor(() => expect(editor()?.value).toBe('full note'));
	} finally { app.$destroy(); }
});

it('narrows sharing explicitly without saving draft text, and protects the draft on navigation', async () => {
	const state = await openTestEditor();
	const original = window.confirm;
	const confirm = vi.fn(() => true);
	window.confirm = confirm;
	try {
		type(editor(), 'my unsaved edits');
		button('设为私有').click();
		await vi.waitFor(() => expect(document.body.textContent).toContain('仅作者和管理员可见'));
		expect(state.saved).toEqual([{ expected_version: 1, access_control: {} }]);
		expect(editor().value).toBe('my unsaved edits');
		expect(state.server().content).toBe('original');
		const cancel = vi.fn();
		nav.beforeNavigate.mock.calls.at(-1)![0]({ type: 'leave', cancel });
		expect(cancel).toHaveBeenCalledOnce();
		confirm.mockReturnValue(false);
		button('回到原消息').click();
		expect(nav.goto).not.toHaveBeenCalledWith('/c/chat');
		expect(editor().value).toBe('my unsaved edits');
		confirm.mockReturnValue(true);
		button('回到原消息').click();
		expect(nav.goto).toHaveBeenCalledWith('/c/chat');
	} finally {
		window.confirm = original;
		state.destroy();
	}
});

it('sends an explicit personal scope on create and lets the user undo a first edit immediately', async () => {
	const { default: Notes } = await import('./Notes.svelte');
	const writes: unknown[] = [];
	vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
		if (url.endsWith('/notes/')) return new Response('[]');
		if (url.endsWith('/notes/create')) {
			writes.push(JSON.parse(String(init?.body)));
			return new Response('{"id":"new"}');
		}
		throw new Error('unexpected request');
	}));
	const app = new Notes({ target: document.body, context: new Map([['i18n', writable({ t: (key: string) => key })]]) });
	try {
		await vi.waitFor(() => expect(button('Create')).toBeTruthy());
		button('Create').click();
		await vi.waitFor(() => expect(editor()).toBeTruthy());
		const title = document.querySelector<HTMLInputElement>('input[placeholder="Note title..."]')!;
		title.value = '新笔记';
		title.dispatchEvent(new Event('input'));
		type(editor(), 'temporary');
		await tick();
		const press = (key: string) => {
			const event = new window.Event('keydown', { cancelable: true });
			Object.assign(event, { key, ctrlKey: true });
			editor().dispatchEvent(event);
		};
		press('z');
		await vi.waitFor(() => expect(editor().value).toBe(''));
		type(editor(), 'ready');
		press('s');
		await vi.waitFor(() => expect(editor()).toBeFalsy());
		expect(writes).toEqual([{ title: '新笔记', content: 'ready', access_control: {} }]);
	} finally {
		app.$destroy();
	}
});
