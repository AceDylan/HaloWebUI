import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/notes');

const api = vi.hoisted(() => ({
	getNotes: vi.fn(),
	getNoteById: vi.fn(),
	createNewNote: vi.fn(),
	updateNoteById: vi.fn(),
	deleteNoteById: vi.fn(),
	searchNotes: vi.fn()
}));
const vault = vi.hoisted(() => ({ getJournal: vi.fn(), addJournalEntry: vi.fn(), getVaultNote: vi.fn() }));
const llm = vi.hoisted(() => ({ chatCompletion: vi.fn(), title: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('$app/navigation', () => ({ beforeNavigate: vi.fn(), goto: vi.fn(), afterNavigate: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));
vi.mock('$lib/apis/notes', () => api);
vi.mock('$lib/apis/vault', async (original) => ({ ...(await original<object>()), ...vault }));
vi.mock('$lib/apis/openai', async (original) => ({
	...(await original<object>()),
	chatCompletion: llm.chatCompletion
}));
vi.mock('$lib/apis', async (original) => ({ ...(await original<object>()), generateTitle: llm.title }));
// bits-ui's select and the markdown renderer are not what this page adds
vi.mock('$lib/components/common/ModelSelect.svelte', async () => ({
	default: (await import('$lib/components/common/Spinner.svelte')).default
}));
vi.mock('$lib/components/chat/Messages/Markdown.svelte', async () => ({
	default: (await import('$lib/components/common/Spinner.svelte')).default
}));

const today = { date: '2026-12-28', path: '日志/2026-12/2026-12-28.md', content: '' };
const LOCAL = 'haloJournalDraft:me';
let destroy = () => {};

const open = async (props = {}) => {
	const { user, models } = await import('$lib/stores');
	user.set({ id: 'me', role: 'admin' } as Parameters<typeof user.set>[0]);
	models.set([{ id: 'a.gpt-chat', name: 'gpt-chat' }] as unknown as Parameters<typeof models.set>[0]);
	const { default: Journal } = await import('./Journal.svelte');
	const app = new Journal({
		target: document.body,
		props,
		context: new Map([['i18n', writable({ t: (key: string) => key })]])
	});
	destroy = () => app.$destroy();
	if (!('drafts' in props)) await vi.waitFor(() => expect(text().readOnly).toBe(false));
};
const text = () => document.querySelector('textarea[aria-label="正文"]') as HTMLTextAreaElement;
const subject = () => document.querySelector('input[aria-label="主题"]') as HTMLInputElement;
const state = () => document.querySelector('[data-journal-draft-state]')!.textContent;
const button = (label: string) =>
	Array.from(document.querySelectorAll('button')).find(
		(el) => el.textContent?.trim() === label
	) as HTMLButtonElement;
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
	el.value = value;
	el.dispatchEvent(new Event('input'));
};
const mirror = () => JSON.parse(localStorage.getItem(LOCAL) ?? 'null');

beforeEach(() => {
	localStorage.clear();
	for (const mock of [...Object.values(api), ...Object.values(vault), ...Object.values(llm), ...Object.values(toast)])
		mock.mockReset();
	api.getNotes.mockResolvedValue([]);
	api.createNewNote.mockImplementation(async (_: string, note: object) => ({ id: 'n1', ...note }));
	api.updateNoteById.mockImplementation(async (_: string, id: string, note: { meta?: object; expected_version: number }) => ({
		id,
		...note,
		meta: { ...note.meta, version: note.expected_version + 1 }
	}));
	api.deleteNoteById.mockResolvedValue(true);
	vault.getJournal.mockResolvedValue({ enabled: true, today, days: [] });
	vault.addJournalEntry.mockResolvedValue({ ok: true, action: 'created', path: today.path });
});
afterEach(() => {
	destroy();
	document.body.innerHTML = '';
});

it('keeps every key in the browser, then a private draft on the server', async () => {
	await open();
	type(text(), '今天修好了取景框');
	expect(mirror()).toMatchObject({ content: '今天修好了取景框', dirty: true, noteId: null });
	await vi.waitFor(() => expect(state()).toContain('草稿已保存'), { timeout: 4000 });
	expect(api.createNewNote.mock.calls[0][1]).toMatchObject({
		content: '今天修好了取景框',
		access_control: {},
		meta: { journal: true, journal_key: mirror().key }
	});
	expect(mirror()).toMatchObject({ noteId: 'n1', dirty: false });
	expect(vault.addJournalEntry).not.toHaveBeenCalled();
});

it('gives an offline draft back after a reload', async () => {
	api.createNewNote.mockRejectedValue(new TypeError('offline'));
	await open();
	type(text(), '断网时写的');
	await vi.waitFor(() => expect(state()).toContain('先存在这台设备'), { timeout: 4000 });
	destroy();
	document.body.innerHTML = '';
	await open();
	expect(text().value).toBe('断网时写的');
});

it('puts what was lit in 星港 behind what is already written', async () => {
	const { leaveForJournal } = await import('$lib/utils/day-done');
	localStorage.setItem(LOCAL, JSON.stringify({ noteId: null, version: 0, key: 'k', title: '', content: '早上写的', day: '', dirty: true }));
	expect(leaveForJournal('me', '## 今天做过的事\n\n- 修好登录（Codex，15 分钟）')).toBe(true);
	await open();
	await vi.waitFor(() => expect(text().value).toBe('早上写的\n\n## 今天做过的事\n\n- 修好登录（Codex，15 分钟）'));
	expect(vault.addJournalEntry).not.toHaveBeenCalled();
	// taken once: a reload does not add it again
	destroy();
	document.body.innerHTML = '';
	// what the first page still saves on its way out
	await new Promise((resolve) => setTimeout(resolve, 20));
	localStorage.setItem(LOCAL, JSON.stringify({ noteId: null, version: 0, key: 'k', title: '', content: '早上写的', day: '', dirty: true }));
	await open();
	await vi.waitFor(() => expect(text().value).toBe('早上写的'));
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(text().value).toBe('早上写的');
});

it('asks which one to keep when another device changed the draft', async () => {
	localStorage.setItem(LOCAL, JSON.stringify({ noteId: 'n1', version: 1, key: 'k', title: '', content: '这边', dirty: true }));
	api.getNoteById.mockResolvedValue({ id: 'n1', user_id: 'me', title: '', content: '那边', meta: { version: 2 } });
	await open();
	await vi.waitFor(() => expect(button('用这边的')).toBeTruthy());
	expect(text().value).toBe('这边');
	expect(button('存入日志').disabled).toBe(true);
	expect(api.updateNoteById).not.toHaveBeenCalled();
	button('用这边的').click();
	await vi.waitFor(() => expect(api.updateNoteById).toHaveBeenCalled());
	expect(api.updateNoteById.mock.calls[0][2]).toMatchObject({ content: '这边', expected_version: 2 });
});

it('saves once under one key: a lost answer keeps the text, the retry sends the same', async () => {
	await open();
	llm.title.mockResolvedValue('相机取景框');
	type(text(), '修好了');
	vault.addJournalEntry.mockRejectedValueOnce(new Error('没有收到写入回执'));
	await vi.waitFor(() => expect(button('存入日志').disabled).toBe(false));
	button('存入日志').click();
	await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
	expect(text().value).toBe('修好了');
	expect(subject().value).toBe('相机取景框');
	await vi.waitFor(() => expect(button('存入日志').disabled).toBe(false));
	button('存入日志').click();
	await vi.waitFor(() => expect(text().value).toBe(''));
	const [first, second] = vault.addJournalEntry.mock.calls.map((call) => call[1]);
	expect(second).toEqual(first);
	expect(first).toMatchObject({ title: '相机取景框', content: '修好了' });
	expect(llm.title).toHaveBeenCalledTimes(1);
	await vi.waitFor(() => expect(vault.getJournal).toHaveBeenCalledTimes(2));
	expect(mirror()).toBeNull();
	if (api.createNewNote.mock.calls.length) expect(api.deleteNoteById).toHaveBeenCalledWith(undefined, 'n1');
});

it('previews the model’s text; the original changes only on 替换原文 and comes back', async () => {
	await open();
	type(text(), '取景框 修好 了');
	const sse = ['主题：相机取景框\n\n', '取景框修好了。']
		.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
		.join('');
	llm.chatCompletion.mockResolvedValue([new Response(sse + 'data: [DONE]\n\n'), new AbortController()]);
	await vi.waitFor(() => expect(button('润色').disabled).toBe(false));
	button('润色').click();
	await vi.waitFor(() => expect(button('替换原文')).toBeTruthy());
	expect(llm.chatCompletion.mock.calls[0][1]).toMatchObject({ model: 'a.gpt-chat', stream: true });
	expect(text().value).toBe('取景框 修好 了');
	button('替换原文').click();
	await vi.waitFor(() => expect(text().value).toBe('取景框修好了。'));
	expect(subject().value).toBe('相机取景框');
	button('换回原文').click();
	await vi.waitFor(() => expect(text().value).toBe('取景框 修好 了'));
	expect(subject().value).toBe('');
});

it('puts a draft aside, and takes one from 草稿 to go on with', async () => {
	await open();
	type(text(), '以后再说的想法');
	await vi.waitFor(() => expect(button('先放着').disabled).toBe(false));
	button('先放着').click();
	await vi.waitFor(() => expect(text().value).toBe(''));
	expect(api.updateNoteById.mock.calls.at(-1)![2]).toMatchObject({
		title: '以后再说的想法',
		meta: { journal: false }
	});
	const note = { id: 'n7', user_id: 'me', title: '旧想法', content: '全文', meta: { version: 4 }, updated_at: 1 };
	api.getNotes.mockResolvedValue([note]);
	api.getNoteById.mockResolvedValue(note);
	button('草稿').click();
	await vi.waitFor(() => expect(button('写进日志')).toBeTruthy());
	button('写进日志').click();
	await vi.waitFor(() => expect(text()?.value).toBe('全文'));
	await vi.waitFor(() =>
		expect(api.updateNoteById.mock.calls.at(-1)).toMatchObject([undefined, 'n7', { expected_version: 4, meta: { journal: true } }])
	);
});

const DAY = (date: string, ...entries: string[]) => ({ date, path: `日志/${date.slice(0, 7)}/${date}.md`, entries });

it('shows the day entry by entry, and goes further back a page at a time', async () => {
	vault.getJournal.mockImplementation(async (_: string, before = '') =>
		before
			? { enabled: true, today, days: [DAY('2026-11-30', '08:00 入口收敛')], more: false }
			: {
					enabled: true,
					today: { ...today, content: '# 2026-12-28 日志\n\n## 10:30 相机\n\n修好了\n\n## 14:00 出门\n\n买菜\n' },
					days: [DAY('2026-12-26', '补记 晚饭', '21:00 散步')],
					more: true
				}
	);
	await open();
	await vi.waitFor(() => expect(document.querySelectorAll('[data-journal-today] li').length).toBe(2));
	expect(document.querySelector('[data-journal-today]')!.textContent).toContain('2 条');
	const rows = () => Array.from(document.querySelectorAll('[data-journal-days] [aria-expanded]')).map((row) => row.textContent);
	expect(rows()).toHaveLength(1);
	expect(rows()[0]).toContain('晚饭 · 散步');
	button('更早的').click();
	await vi.waitFor(() => expect(rows()).toHaveLength(2));
	expect(vault.getJournal.mock.calls.at(-1)![1]).toBe('2026-12-26');
	expect(button('更早的')).toBeUndefined();
	// back on the page: the first page is read again, the older one stays
	document.dispatchEvent(new Event('visibilitychange'));
	await vi.waitFor(() => expect(vault.getJournal).toHaveBeenCalledTimes(3));
	expect(rows()).toHaveLength(2);
});

it('writes 补记 into the chosen day, and today again without a date', async () => {
	const earlier = DAY('2026-12-26', '21:00 散步');
	vault.getJournal.mockResolvedValue({ enabled: true, today, days: [earlier] });
	vault.getVaultNote.mockResolvedValue({ content: '## 补记 晚饭\n\n火锅\n' });
	vault.addJournalEntry.mockResolvedValue({ ok: true, action: 'appended', path: earlier.path });
	await open();
	const date = document.querySelector('input[aria-label="记到哪一天"]') as HTMLInputElement;
	const pick = (value: string) => {
		date.value = value;
		date.dispatchEvent(new Event('change'));
	};
	await vi.waitFor(() => expect(date.disabled).toBe(false));
	pick('2026-12-26');
	type(subject(), '晚饭');
	type(text(), '火锅');
	expect(mirror()).toMatchObject({ day: '2026-12-26' });
	await vi.waitFor(() => expect(button('存入日志').disabled).toBe(false));
	button('存入日志').click();
	await vi.waitFor(() => expect(vault.addJournalEntry).toHaveBeenCalled());
	expect(vault.addJournalEntry.mock.calls[0][1]).toMatchObject({ title: '晚饭', date: '2026-12-26' });
	// it opens where it went; the next entry is today's again
	await vi.waitFor(() => expect(document.querySelectorAll('[data-journal-days] li').length).toBe(1));
	expect(document.querySelector('.jn-day')!.textContent).toContain('今天');
	pick(today.date);
	type(subject(), '今天的');
	type(text(), '正文');
	await vi.waitFor(() => expect(button('存入日志').disabled).toBe(false));
	button('存入日志').click();
	await vi.waitFor(() => expect(vault.addJournalEntry).toHaveBeenCalledTimes(2));
	expect(vault.addJournalEntry.mock.calls[1][1]).not.toHaveProperty('date');
});

it('opens on 草稿 when the address says so', async () => {
	await open({ drafts: true });
	expect(button('草稿').getAttribute('aria-pressed')).toBe('true');
	expect(text()).toBeFalsy();
});
