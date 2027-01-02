/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// 舰桥值班: a watch is dealt, answered, put aside and paid; the real cards settle what really waits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const hermes = vi.hoisted(() => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(async (_t: string, s: unknown) => s),
	getTaskInbox: vi.fn(),
	getTaskInboxAsk: vi.fn(),
	answerTaskInboxAsk: vi.fn(),
	listHermesJobs: vi.fn(),
	hermesJobAction: vi.fn(),
	getOrbitCrew: vi.fn(),
	getOfficialQuotas: vi.fn(),
	getOrbitToday: vi.fn(),
	getRunnerVoyages: vi.fn(),
	getOrbitTotals: vi.fn(),
	getOrbitCity: vi.fn(),
	gatewayVersions: vi.fn()
}));
const discuss = vi.hoisted(() => ({ getDiscussionLookBack: vi.fn(), noteDiscussionOutcome: vi.fn() }));
const studio = vi.hoisted(() => ({ getKeptCompares: vi.fn(), keepComparePick: vi.fn() }));
const chats = vi.hoisted(() => ({ getChatList: vi.fn(), updateChatFolderIdById: vi.fn(), getArchivedChatCount: vi.fn(), getArchivedChatList: vi.fn(), archiveChatById: vi.fn() }));
const folders = vi.hoisted(() => ({ getFolders: vi.fn() }));
const memories = vi.hoisted(() => ({ getMemories: vi.fn(), deleteMemoryById: vi.fn(), addNewMemory: vi.fn(), setMemoryPinned: vi.fn() }));
const bookmarks = vi.hoisted(() => ({ getBookmarks: vi.fn(), removeBookmark: vi.fn(), addBookmark: vi.fn() }));
const notes = vi.hoisted(() => ({ getNotes: vi.fn(), deleteNoteById: vi.fn() }));
const personal = vi.hoisted(() => ({ saved: vi.fn(), removeWork: vi.fn() }));
const videos = vi.hoisted(() => ({ getVideoPage: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/apis/hermes', () => hermes);
vi.mock('$lib/apis/discussions', () => discuss);
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$lib/apis/chats', () => chats);
vi.mock('$lib/apis/folders', () => folders);
vi.mock('$lib/apis/memories', () => memories);
vi.mock('$lib/apis/bookmarks', () => bookmarks);
vi.mock('$lib/apis/notes', () => notes);
vi.mock('$lib/apis/personal', () => personal);
vi.mock('$lib/apis/video-studio', () => videos);

const sleep = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const q = (selector: string) => document.querySelector(selector) as any;

let app: any;
let errands: typeof import('./errands');
let saving: typeof import('./save');

const leaveTo = vi.fn();
const go = vi.fn();
async function enter() {
	const { default: Bridge } = await import('./Bridge.svelte');
	app = new Bridge({ target: document.body, props: { fleet: { tasks: [3, 1, 0], total: 4, today: [2, 0, 0], rank: 0, alloy: 9 }, leaveTo } });
	await sleep();
}
const press = async (side: 'left' | 'right') => {
	q(`[data-halo-bridge-answer="${side}"]`).click();
	await sleep(240);
};
const turn = () => Number(q('[data-halo-bridge-turn]')?.getAttribute('data-halo-bridge-turn'));
/** the watch as it lies on the shelf, changed by hand */
async function shelve(edit: (w: any) => void) {
	const w = saving.keptRound<any>('bridge');
	edit(w);
	app.$destroy();
	document.body.innerHTML = '';
	saving.keepRound('bridge', w);
	await enter();
	q('[data-halo-bridge-resume]').click();
	await sleep();
}

beforeEach(async () => {
	localStorage.clear();
	localStorage.token = 'tok';
	for (const mock of [hermes, discuss, studio, chats, folders, memories, bookmarks, notes, personal, videos]) for (const fn of Object.values(mock)) (fn as any).mockReset();
	hermes.getOrbitState.mockResolvedValue({ n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 });
	hermes.saveOrbitState.mockImplementation(async (_t: string, s: unknown) => s);
	hermes.getTaskInbox.mockResolvedValue({ attention: [] });
	hermes.listHermesJobs.mockResolvedValue([]);
	discuss.getDiscussionLookBack.mockResolvedValue({ item: null });
	studio.getKeptCompares.mockResolvedValue({ rows: [] });
	chats.getChatList.mockResolvedValue([]);
	folders.getFolders.mockResolvedValue([]);
	memories.getMemories.mockResolvedValue([]);
	bookmarks.getBookmarks.mockResolvedValue([]);
	notes.getNotes.mockResolvedValue([]);
	chats.getArchivedChatCount.mockResolvedValue(0);
	chats.getArchivedChatList.mockResolvedValue([]);
	personal.saved.mockResolvedValue([]);
	videos.getVideoPage.mockResolvedValue({ items: [], next: null });
	saving = await import('./save');
	errands = await import('./errands');
	errands.forgetErrands();
	for (const one of ['getOrbitCrew', 'getOrbitToday', 'getRunnerVoyages', 'getOrbitTotals'] as const) hermes[one].mockRejectedValue(new Error('away'));
	hermes.getOfficialQuotas.mockResolvedValue({ quotas: [] });
	leaveTo.mockReset();
	go.mockReset();
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'err-u', role: 'admin', name: 'u' } as any);
	(await import('./ui')).portGo.set(go);
	await saving.openSave('err-u');
});
afterEach(async () => {
	app?.$destroy();
	app = null;
	saving.closeSave('err-u');
	document.body.innerHTML = '';
});

describe('舰桥值班', () => {
	it('deals a watch, answers by button and by key, and keeps it over a break', async () => {
		await enter();
		expect(q('[data-halo-bridge-start]')).toBeTruthy();
		q('[data-halo-bridge-start]').click();
		await sleep();
		expect(turn()).toBe(0);
		await press('right');
		expect(turn()).toBe(1);
		window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowLeft' }));
		await sleep(240);
		expect(turn()).toBe(2);
		const card = q('[data-halo-bridge-card]').getAttribute('data-halo-bridge-card');
		app.$destroy();
		document.body.innerHTML = '';
		await enter();
		q('[data-halo-bridge-resume]').click();
		await sleep();
		expect(turn()).toBe(2);
		expect(q('[data-halo-bridge-card]').getAttribute('data-halo-bridge-card')).toBe(card);
	});

	it('pays a hand-over once, writes the ending down and takes the watch off the shelf', async () => {
		await enter();
		q('[data-halo-bridge-start]').click();
		await sleep();
		expect(q('[data-halo-bridge-over]')).toBeFalsy();
		await shelve((w) => {
			w.turn = 30;
			w.g = { f: 50, m: 50, h: 50, n: 70 };
		});
		q('[data-halo-bridge-over]').click();
		await sleep();
		expect(q('[data-halo-bridge-end]').getAttribute('data-halo-bridge-end')).toBe('dawn');
		const { get } = await import('svelte/store');
		const now = get(saving.save);
		expect(now.n['br.e.dawn']).toBe(1);
		expect(now.n['coin.in']).toBe(240);
		expect(saving.keptRound('bridge')).toBeNull();
		q('[data-halo-bridge-again]').click();
		await sleep();
		expect(turn()).toBe(0);
	});

	it('lays a real errand on the desk: done, it steadies all four; the call is the one its page makes', async () => {
		hermes.listHermesJobs.mockResolvedValue([{ id: 'j1', name: '书签巡检', enabled: true, state: 'scheduled', last_status: 'error', last_error: 'timeout', last_run_at: '2027-01-02T01:00:00Z', deliver: 'local' }]);
		hermes.hermesJobAction.mockResolvedValue({});
		await errands.loadErrands('err-u', true, 0);
		await enter();
		q('[data-halo-bridge-start]').click();
		await sleep();
		await shelve((w) => {
			w.turn = 2;
			w.due = [];
			w.g = { f: 30, m: 70, h: 50, n: 50 };
			w.now = { id: 'x', name: 'x', art: 'be-mail', text: 'x', left: { say: '好', by: { f: 0, m: 0, h: 0, n: 0 } }, right: { say: '好', by: { f: 0, m: 0, h: 0, n: 0 } } };
		});
		await press('left');
		expect(q('[data-halo-bridge-card="live.errand"]')).toBeTruthy();
		await press('right');
		expect(q('[data-halo-errand="cron"]')).toBeTruthy();
		const pick = (text: string) => (Array.from(document.querySelectorAll('[data-halo-errand] button')) as any[]).find((b) => b.textContent?.includes(text));
		pick('先停掉它').click();
		await sleep();
		expect(hermes.hermesJobAction).toHaveBeenCalledWith('tok', 'j1', 'pause');
		pick('接着值班').click();
		await sleep();
		const w = saving.keptRound<any>('bridge');
		expect(w.turn).toBe(4);
		expect(w.helped).toBe(1);
		expect(w.g).toEqual({ f: 42, m: 58, h: 50, n: 50 });
	});

	it('leads to a report and waits behind a button; once back, the window may be closed again', async () => {
		const { backToRound, holdClose } = await import('./ui');
		const { get } = await import('svelte/store');
		errands.unseen.set([{ id: 'r1', title: '修好泳道', href: '/c/c1' }]);
		await enter();
		q('[data-halo-bridge-start]').click();
		await sleep();
		await shelve((w) => {
			w.turn = 2;
			w.due = [];
			w.now = { id: 'x', name: 'x', art: 'be-mail', text: 'x', left: { say: '好', by: { f: 0, m: 0, h: 0, n: 0 } }, right: { say: '好', by: { f: 0, m: 0, h: 0, n: 0 } } };
		});
		await press('left');
		expect(q('[data-halo-bridge-card="live.report"]')).toBeTruthy();
		await press('right');
		expect(go).toHaveBeenCalledWith('/c/c1');
		expect(get(holdClose)).toBeTruthy();
		backToRound.set(() => undefined);
		await sleep();
		expect(get(holdClose)).toBeTruthy();
		backToRound.set(null);
		await sleep();
		expect(get(holdClose)).toBeNull();
		expect(turn()).toBe(4);
	});
});
