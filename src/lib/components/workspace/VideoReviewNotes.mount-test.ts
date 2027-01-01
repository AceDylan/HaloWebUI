import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';
import type { LibraryVideo } from '$lib/apis/video-studio';

installDominoDom('http://localhost/workspace/videos');
const action = vi.hoisted(() => ({
	goto: vi.fn(),
	copy: vi.fn(),
	success: vi.fn(),
	error: vi.fn(),
	warning: vi.fn()
}));
vi.mock('$app/navigation', () => ({ goto: action.goto }));
vi.mock('$lib/utils/clipboard', () => ({ copyToClipboard: action.copy }));
vi.mock('svelte-sonner', () => ({ toast: action }));
const studio = vi.hoisted(() => ({ replyVideoTask: vi.fn(), getVideoNotes: vi.fn(), putVideoNotes: vi.fn() }));
vi.mock('$lib/apis/video-studio', () => studio);

const base: LibraryVideo = {
	id: 'result',
	fileId: 'file-A',
	name: '样片.mp4',
	chatId: 'chat-A',
	url: '/local',
	title: '',
	size: 0,
	contentType: 'video/mp4',
	origin: 'hermes',
	createdAt: 0
};
const key = 'halo.videoStudio.notes.v1::alice::result::file-A';
const draftKey = 'chat-input-chat-A::alice';
const old = [
	{ at: 14.8, text: '最后的转场' },
	{ at: 2.3, text: '先补标题\n再居中' }
];
const player = { currentTime: 10, duration: 60, pause: vi.fn() } as unknown as HTMLVideoElement;
let app: { $destroy(): void } | undefined;
const mount = async (owner = 'alice', video: LibraryVideo = base, task: unknown = null) => {
	const Notes = (await import('./VideoReviewNotes.svelte')).default;
	app = new Notes({ target: document.body, props: { owner, video, player, task } });
	await tick();
};
const end = () => {
	app?.$destroy();
	app = undefined;
	document.body.innerHTML = '';
};
const rows = (name: string) =>
	Array.from(document.querySelectorAll<HTMLElement>(`[data-video-note-${name}]`));
const click = async (name: string, i = 0) => {
	rows(name)[i].click();
	await tick();
};
const input = async (name: string, value: string) => {
	const field = rows(name)[0] as HTMLInputElement;
	field.value = value;
	field.dispatchEvent(new Event('input'));
	await tick();
};
const select = async (index: number, value: boolean) => {
	const field = rows('select')[index] as HTMLInputElement;
	field.checked = value;
	field.dispatchEvent(new Event('change'));
	await tick();
};

beforeEach(() => {
	localStorage.clear();
	localStorage.setItem(key, JSON.stringify(old));
	action.goto.mockResolvedValue(undefined);
});
afterEach(() => {
	end();
	vi.resetAllMocks();
});

it('edits a legacy row and its time, retains other rows, confirms deletion, and reloads only this version/account', async () => {
	await mount();
	expect(rows('jump').map((b) => b.textContent)).toEqual(['0:02.3', '0:14.8']);
	await click('edit');
	await input('time', '5.9');
	await input('editor', '起始改为近景');
	await click('save');
	await click('jump');
	expect(player.currentTime).toBe(5.9);
	const saved = JSON.parse(localStorage.getItem(key)!);
	expect(saved).toMatchObject([
		{ at: 14.8, text: '最后的转场' },
		{ at: 5.9, text: '起始改为近景' }
	]);
	expect(saved[0].id).not.toBe(saved[1].id);
	await click('delete', 1);
	expect(JSON.parse(localStorage.getItem(key)!)).toHaveLength(2);
	await click('confirm-delete');
	end();
	await mount();
	expect(rows('jump').map((b) => b.textContent)).toEqual(['0:05.9']);
	expect(document.body.textContent).toContain('起始改为近景');
	end();
	await mount('bob');
	expect(rows('jump')).toHaveLength(0);
	end();
	await mount('alice', { ...base, fileId: 'file-B' });
	expect(rows('jump')).toHaveLength(0);
	expect(action.goto).not.toHaveBeenCalled();
});

it('appends only selected entries in time order to the original unsent draft; repeated and overlapping selections are idempotent', async () => {
	localStorage.setItem(key, JSON.stringify([...old, { at: 23.5, text: '不要带入' }]));
	const draft = { prompt: '原话\n\n ', files: [{ id: 'img' }], selected_tool_ids: ['existing'] };
	localStorage.setItem(draftKey, JSON.stringify(draft));
	await mount();
	await select(1, true);
	await select(0, true);
	await click('chat');
	const first = JSON.parse(localStorage.getItem(draftKey)!);
	expect(first.prompt).toBe(
		draft.prompt +
			'\n\n- [ ] 视频「样片.mp4」 · 0:02.3（文件 file-A）：先补标题\n  再居中\n- [ ] 视频「样片.mp4」 · 0:14.8（文件 file-A）：最后的转场'
	);
	expect(first).toEqual({ ...draft, prompt: first.prompt });
	expect(action.goto).toHaveBeenCalledWith('/c/chat-A');
	await click('chat');
	await select(1, false);
	await click('chat');
	expect(JSON.parse(localStorage.getItem(draftKey)!)).toEqual(first);
	expect(localStorage.getItem('chat-input-chat-A::bob')).toBeNull();
});

it('offers manual selection on denied copy with no source chat, and only reports success after a successful retry', async () => {
	action.copy.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
	await mount('alice', { ...base, chatId: undefined });
	expect(rows('chat')).toHaveLength(0);
	await click('all');
	await click('copy');
	await vi.waitFor(() => expect(rows('manual')).toHaveLength(1));
	const list = action.copy.mock.calls[0][0];
	expect(list).toContain('0:02.3');
	expect(list).toContain('0:14.8');
	expect((rows('manual')[0] as HTMLTextAreaElement).value).toBe(list);
	expect(action.success).not.toHaveBeenCalled();
	await click('copy');
	await vi.waitFor(() => expect(action.success).toHaveBeenCalledOnce());
	expect(rows('manual')).toHaveLength(0);
	expect(action.goto).not.toHaveBeenCalled();
	expect(localStorage.getItem(draftKey)).toBeNull();
});

it('never overwrites an unscoped old draft or a malformed scoped draft, or discards a conflicting edit', async () => {
	await mount();
	localStorage.setItem('chat-input-chat-A', 'legacy draft');
	await click('all');
	await click('chat');
	expect(action.warning).toHaveBeenCalled();
	expect(localStorage.getItem(draftKey)).toBeNull();
	localStorage.setItem(draftKey, '{invalid');
	await click('chat');
	expect(action.goto).not.toHaveBeenCalled();
	expect(localStorage.getItem(draftKey)).toBe('{invalid');
	await click('edit');
	await input('editor', '我的改动');
	localStorage.setItem(key, JSON.stringify([old[0], { ...old[1], text: '另一窗口的改动' }]));
	await click('save');
	expect(localStorage.getItem(key)).toContain('另一窗口的改动');
	expect((rows('editor')[0] as HTMLTextAreaElement).value).toBe('我的改动');
});

it('sends the selected notes to a finished task as 再改一版, and only for that task', async () => {
	const done = { chatId: 'chat-A', messageId: 'round-1', state: 'done' };
	await mount('alice', base, { ...done, state: 'replied' });
	expect(rows('revise')).toHaveLength(0); // still waiting on something else: not a new version
	end();
	await mount('alice', base, { ...done, chatId: 'chat-B' });
	expect(rows('revise')).toHaveLength(0);
	end();
	studio.replyVideoTask.mockResolvedValue({ ...done, state: 'running', messageId: 'round-2' });
	await mount('alice', base, done);
	expect((rows('revise')[0] as HTMLButtonElement).disabled).toBe(true);
	await select(1, true);
	await click('revise');
	await new Promise((resolve) => setTimeout(resolve, 0));
	const [, chatId, form] = studio.replyVideoTask.mock.calls[0];
	expect([chatId, form.action, form.expectedRef]).toEqual(['chat-A', 'again', 'round-1']);
	expect(form.text).toContain('0:14.8');
	expect(form.text).toContain('最后的转场');
	expect(form.text).not.toContain('先补标题');
	expect(form.clientKey).toMatch(/^[A-Za-z0-9]+$/);
	expect(action.success).toHaveBeenCalled();
	expect(action.goto).not.toHaveBeenCalled();
});


it('adds the 自动审片 findings of this version to the notes once', async () => {
	const review = {
		checked: '',
		fileIds: ['file-A'],
		findings: [{ at: 12.5, end: 16, sure: false, text: '镜头停留过久', version: '' }]
	};
	const done = { chatId: 'chat-A', messageId: 'round-1', state: 'done', review };
	await mount('alice', base, { ...done, review: { ...review, fileIds: ['file-B'] } });
	expect(rows('import')).toHaveLength(0); // another version's findings
	end();
	await mount('alice', base, done);
	expect(rows('import')[0].textContent).toContain('1 条');
	await click('import');
	expect(rows('import')).toHaveLength(0);
	const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
	expect(saved).toHaveLength(3);
	expect(saved[2]).toMatchObject({ at: 12.5, text: '（疑似）到 0:16.0，镜头停留过久' });
});

const until = async (check: () => boolean) => {
	for (let i = 0; i < 200 && !check(); i++) await new Promise((done) => setTimeout(done, 10));
	expect(check()).toBe(true);
};
/** The server of utils/video_notes.py, as far as one device can tell. */
const server = async (rows: { id: string; at: number; text: string; t: number }[] = []) => {
	const { emptyNotes, mergeNotes } = await import('$lib/utils/video-notes-sync');
	const kept = { now: { ...emptyNotes(), rows } };
	const copy = () => JSON.parse(JSON.stringify(kept.now));
	studio.getVideoNotes.mockImplementation(async () => copy());
	studio.putVideoNotes.mockImplementation(async (_token: string, _id: string, mine: typeof kept.now) => {
		kept.now = mergeNotes(kept.now, mine);
		return copy();
	});
	return kept;
};
const where = () => document.querySelector('[data-video-notes]')?.getAttribute('data-video-notes');

it('brings the notes of this device to the account and those of the others here', async () => {
	const kept = await server([{ id: 'phone', at: 30, text: '手机上标的', t: 5 }]);
	await mount();
	await until(() => where() === 'saved');
	expect(rows('jump').map((button) => button.textContent)).toEqual(['0:02.3', '0:14.8', '0:30.0']);
	expect(kept.now.rows.map((row) => row.text).sort()).toEqual(['先补标题\n再居中', '手机上标的', '最后的转场'].sort());
	expect(document.body.textContent).toContain('批注跟着账号走');
	// one deleted here is gone there too, and does not come back from an old copy
	await click('delete', 2);
	await click('confirm-delete');
	await until(() => kept.now.rows.length === 2);
	expect(Object.keys(kept.now.gone)).toEqual(['phone']);
	// the same old notes on a second device are the same notes
	end();
	localStorage.clear();
	localStorage.setItem(key, JSON.stringify(old));
	await mount();
	await until(() => where() === 'saved');
	expect(rows('jump')).toHaveLength(2);
});

it('keeps writing here while the server cannot be reached, and sends it once it can', async () => {
	studio.getVideoNotes.mockRejectedValue(new TypeError('offline'));
	studio.putVideoNotes.mockRejectedValue(new TypeError('offline'));
	await mount();
	await until(() => where() === 'offline');
	await click('capture');
	expect(rows('jump')).toHaveLength(3);
	expect(document.body.textContent).toContain('批注先留在这台设备');
	expect(JSON.parse(localStorage.getItem(key)!)).toHaveLength(3);
	const kept = await server();
	window.dispatchEvent(new Event('online'));
	await until(() => where() === 'saved');
	expect(kept.now.rows).toHaveLength(3);
});

it('a change just before it closes still goes out', async () => {
	const kept = await server();
	await mount();
	await until(() => where() === 'saved');
	await click('capture');
	end();
	await until(() => kept.now.rows.length === 3);
});

it('lists what the last request asked for over the new version, and turns what is still wrong into a note', async () => {
	const kept = await server();
	localStorage.clear();
	const task = {
		chatId: 'chat-A', messageId: 'm2', state: 'done', review: null,
		asked: { text: '- [ ] 视频「样片.mp4」 · 0:12.5（文件 file-0）：字幕错\n补充要求：整体快一点', at: 1, fileIds: ['file-A'] }
	};
	await mount('alice', base, task);
	const list = () => document.querySelector('[data-video-asked]') as HTMLElement;
	const say = async (row: number, word: string) => {
		const buttons = Array.from(list().querySelectorAll('[data-video-asked-row]')[row].querySelectorAll('button')) as HTMLElement[];
		buttons.find((button) => button.textContent === word)!.click();
		await tick();
	};
	expect(list().textContent).toContain('上次让它改的 2 处');
	expect(list().textContent).toContain('还有 2 处没看');
	(list().querySelector('li button') as HTMLElement).click();
	expect(player.currentTime).toBe(11.5);
	await say(0, '还没好');
	expect(list().getAttribute('data-video-asked')).toBe('open');
	expect(rows('jump').map((button) => button.textContent)).toEqual(['0:12.5']);
	expect(document.body.textContent).toContain('上次没改好：字幕错');
	expect((rows('select')[0] as HTMLInputElement).checked).toBe(true);
	await say(1, '改好了');
	expect(list().getAttribute('data-video-asked')).toBe('done');
	expect(list().textContent).toContain('改好了 1 处，1 处已记进批注');
	await until(() => Object.keys(kept.now.checked).length === 2);
	// looked at again: it was fixed after all, and its note goes
	(list().querySelector('[data-video-asked-head]') as HTMLElement).click();
	await tick();
	await say(0, '改好了');
	expect(rows('jump')).toHaveLength(0);
	// of another version's request nothing is listed
	end();
	await mount('alice', { ...base, fileId: 'file-Z' }, task);
	expect(list()).toBeFalsy();
});
