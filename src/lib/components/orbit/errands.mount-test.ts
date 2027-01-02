/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// 真事卡: what waits is read from where it is, settled by the same call its own page makes, and
// nothing goes out before it was shown once more.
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
	hermesJobAction: vi.fn()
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
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as any;
const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);

let app: any;
let errands: typeof import('./errands');
let saving: typeof import('./save');

async function deal(props: Record<string, unknown> = {}) {
	await saving.openSave('err-u');
	await errands.loadErrands('err-u', true, 0);
	const { default: Errand } = await import('./Errand.svelte');
	app = new Errand({ target: document.body, props });
	await sleep();
	return q('[data-halo-errand]');
}
const question = { id: 'hermes:1', bucket: 'attention', kind: 'hermes', source: 'web', title: '整理旧配置', status: 'waiting', status_label: '等你回答', run_id: 'run1', session_id: 'chat1', timestamp: now() };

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
});
afterEach(() => {
	app?.$destroy();
	app = null;
	saving.closeSave('err-u');
	document.body.innerHTML = '';
});

describe('真事卡', () => {
	it('sends an answer only after it was shown as a whole, and counts it once', async () => {
		hermes.getTaskInbox.mockResolvedValue({ attention: [question] });
		hermes.getTaskInboxAsk.mockResolvedValue({ type: 'question', run_id: 'run1', runner: 'Claude', where: 'chat', question: 'QUESTION:\n1. 旧配置怎么处理？\n   - A. 保留（推荐）：随时能退回\n   - B. 清理：省 200 MB' });
		const done = vi.fn();
		const card = await deal({ boon: '多挑一枚芯片' });
		app.$on('done', done);
		expect(card.dataset.haloErrand).toBe('ask');
		expect(card.textContent).toContain('旧配置怎么处理？');
		button('清理').click();
		await sleep();
		button('看一眼再发').click();
		await sleep();
		expect(hermes.answerTaskInboxAsk).not.toHaveBeenCalled();
		expect(q('[data-halo-errand] pre').textContent).toContain('B. 清理');
		q('[data-halo-errand-send]').click();
		await sleep();
		expect(hermes.answerTaskInboxAsk).toHaveBeenCalledWith('tok', 'hermes:1', { text: expect.stringContaining('B. 清理') });
		expect(done).toHaveBeenCalledTimes(1);
		expect(document.body.textContent).toContain('多挑一枚芯片');
		const { get } = await import('svelte/store');
		const s = get(saving.save);
		expect([s.n['perk.errand'], s.n['errand.ask'], s.n['coin.in']]).toEqual([1, 1, 30]);
		expect(get(errands.stock)).toHaveLength(0);
	});
	it('only leads to a command that waits for a yes, and never answers it', async () => {
		hermes.getTaskInbox.mockResolvedValue({ attention: [question] });
		hermes.getTaskInboxAsk.mockResolvedValue({ type: 'approval', ref: 'x', command: 'rm -rf build', cut: false, description: '', choices: [{ key: 'once', label: '批准一次' }] });
		const card = await deal();
		expect(card.textContent).not.toContain('批准一次');
		expect(document.querySelectorAll('[data-halo-errand-option]')).toHaveLength(0);
		const { portGo } = await import('./ui');
		const gone = vi.fn();
		portGo.set(gone);
		q('[data-halo-errand-open]').click();
		await sleep();
		expect(gone).toHaveBeenCalledWith('/c/chat1');
		expect(hermes.answerTaskInboxAsk).not.toHaveBeenCalled();
		portGo.set(null);
	});
	it('asks once more before a memory goes, and can put it back', async () => {
		memories.getMemories.mockResolvedValue([{ id: 'm1', content: '在学手风琴', updated_at: now() - 200 * DAY, created_at: now() - 200 * DAY }, { id: 'm2', content: '昨天才说的', updated_at: now() - DAY }]);
		const card = await deal();
		expect(card.textContent).toContain('在学手风琴');
		q('[data-halo-errand-option=old]').click();
		await sleep();
		expect(memories.deleteMemoryById).not.toHaveBeenCalled();
		q('[data-halo-errand-sure]').click();
		await sleep();
		expect(memories.deleteMemoryById).toHaveBeenCalledWith('tok', 'm1');
		q('[data-halo-errand-undo]').click();
		await sleep();
		expect(memories.addNewMemory).toHaveBeenCalledWith('tok', '在学手风琴');
	});
	it('files a chat where it seems to belong, and takes it out again', async () => {
		chats.getChatList.mockResolvedValue([{ id: 'c1', title: 'HaloWebUI 侧栏改版', folder_id: null }, { id: 'c2', title: '早安', folder_id: null }]);
		folders.getFolders.mockResolvedValue([{ id: 'f1', name: 'halowebui' }, { id: 'f2', name: '旅行' }]);
		const card = await deal();
		expect(card.textContent).toContain('像是「halowebui」里的');
		q('[data-halo-errand-option=f1]').click();
		await sleep();
		expect(chats.updateChatFolderIdById).toHaveBeenLastCalledWith('tok', 'c1', 'f1');
		q('[data-halo-errand-undo]').click();
		await sleep();
		expect(chats.updateChatFolderIdById).toHaveBeenLastCalledWith('tok', 'c1', null);
	});
	it('brings an old conversation out of the archive, and never archives one by mistake', async () => {
		chats.getArchivedChatCount.mockResolvedValue(41);
		chats.getArchivedChatList.mockResolvedValue([
			{ id: 'new1', title: '上周归档的', updated_at: now() - 7 * DAY },
			{ id: 'old1', title: '去年的架构笔记', updated_at: now() - 300 * DAY }
		]);
		chats.archiveChatById.mockResolvedValueOnce({ id: 'old1', archived: false });
		const card = await deal();
		expect(card.dataset.haloErrand).toBe('archive');
		expect(card.textContent).toContain('去年的架构笔记');
		q('[data-halo-errand-option=back]').click();
		await sleep();
		expect(chats.archiveChatById).toHaveBeenCalledTimes(1);
		// somebody put it away again meanwhile: the undo must not take it out
		chats.archiveChatById.mockResolvedValueOnce({ id: 'old1', archived: false }).mockResolvedValueOnce({ id: 'old1', archived: true });
		q('[data-halo-errand-undo]').click();
		await sleep();
		expect(chats.archiveChatById).toHaveBeenCalledTimes(3);
	});
	it('asks about a note left alone for long, and deletes it only after asking again', async () => {
		notes.getNotes.mockResolvedValue([
			{ id: 'n0', user_id: 'somebody', title: '家人的笔记', updated_at: now() - 200 * DAY },
			{ id: 'n1', user_id: 'err-u', title: '搬家清单', updated_at: now() - 90 * DAY },
			{ id: 'n2', user_id: 'err-u', title: '昨天写的', updated_at: now() - DAY }
		]);
		const card = await deal();
		expect(card.textContent).toContain('搬家清单');
		q('[data-halo-errand-option=drop]').click();
		await sleep();
		expect(notes.deleteNoteById).not.toHaveBeenCalled();
		q('[data-halo-errand-sure]').click();
		await sleep();
		expect(notes.deleteNoteById).toHaveBeenCalledWith('tok', 'n1');
	});
	it('tells 星际塔防 of failed runs until they go through, and 星海餐厅 of what nobody looked at', async () => {
		const { get } = await import('svelte/store');
		const job = { id: 'j1', name: '早报', enabled: true, state: 'scheduled', deliver: 'local', last_status: 'error', last_error: '超时' };
		hermes.getTaskInbox.mockResolvedValue({
			attention: [],
			ended: [
				{ ...question, id: 'e1', bucket: 'ended', unread: true, title: '周报写好了' },
				{ ...question, id: 'e2', bucket: 'ended', unread: false, title: '看过的' },
				{ ...question, id: 'e3', bucket: 'ended', unread: true, title: '前天的', timestamp: now() - 2 * DAY }
			]
		});
		hermes.listHermesJobs.mockResolvedValue([job]);
		await saving.openSave('err-u');
		await errands.loadErrands('err-u', true, 0);
		expect(get(errands.nests)).toEqual([{ id: 'j1', name: '早报' }]);
		expect(get(errands.unseen).map((one) => one.title)).toEqual(['周报写好了']);
		hermes.listHermesJobs.mockResolvedValue([{ ...job, last_status: 'ok', last_error: null }]);
		await errands.loadErrands('err-u', true, 0);
		expect(get(errands.nests)).toEqual([]);
	});
	it('does not show again today what was passed over, and nothing more once told to rest', async () => {
		discuss.getDiscussionLookBack.mockResolvedValue({ item: { id: 'd1', ask_id: 'a1', title: '', question: '选哪台 NAS', preview: '选了四盘位', updated_at: now() - 40 * DAY } });
		personal.saved.mockResolvedValue([{ id: 'dr1', revision: 'r', text: '写了一半的话', origin: '', at: now() - 3 * DAY }]);
		await deal();
		const closed = vi.fn();
		app.$on('close', closed);
		q('[data-halo-errand-pass]').click();
		await sleep();
		expect(closed).toHaveBeenCalledTimes(1);
		const { get } = await import('svelte/store');
		expect(errands.errandsFor(get(saving.save), get(errands.stock)).map((one) => one.kind)).toEqual(['draft']);
		errands.restErrands();
		expect(errands.errandsFor(get(saving.save), get(errands.stock))).toEqual([]);
	});
	it('picks a comparison blind: numbers only until it is picked', async () => {
		studio.getKeptCompares.mockResolvedValue({ rows: [{ row: 'row1', at: 1, prompt: '灯塔', end: null, pictures: [{ id: 'p0', url: '/a.png', size: '', label: 'GPT 画笔', model: 'gpt-image', slot: 0 }, { id: 'p1', url: '/b.png', size: '', label: '魔笔', model: 'nano', slot: 1 }] }] });
		const card = await deal();
		expect(card.textContent).not.toMatch(/GPT 画笔|魔笔/);
		q('[data-halo-errand-option="1"]').click();
		await sleep();
		expect(studio.keepComparePick).toHaveBeenCalledWith('tok', 'row1', [{ id: 'p0', model: 'gpt-image' }, { id: 'p1', model: 'nano' }], 'p1', 'won');
		expect(document.body.textContent).toContain('是 魔笔 画的');
	});
	it('leaves one alone whose call failed, and says why', async () => {
		hermes.listHermesJobs.mockResolvedValue([{ id: 'j1', name: '早报', enabled: true, state: 'scheduled', deliver: 'local', last_status: 'error', last_error: '超时', last_run_at: '2027-01-02T00:00:00Z' }]);
		hermes.hermesJobAction.mockRejectedValue(new Error('Hermes 没有回应'));
		await deal();
		q('[data-halo-errand-option=pause]').click();
		await sleep();
		expect(document.body.textContent).toContain('Hermes 没有回应');
		const { get } = await import('svelte/store');
		expect(get(saving.save).n['perk.errand']).toBeUndefined();
		expect(get(errands.stock)).toHaveLength(1);
	});
});

describe('今日三件事里真有的事', () => {
	it('puts what waits first, keeps it for the day, and any errand settles it', async () => {
		const { giveWaiting, mayWait, missionDone, missionsNow } = await import('./orbit');
		const { emptySave } = await import('./save');
		const { dayKey } = await import('./rand');
		const s = emptySave();
		const today = dayKey();
		expect(mayWait(s, today)).toBe(true);
		const before = missionsNow(s, today);
		giveWaiting(s, 'cron');
		const list = missionsNow(s, today);
		expect(list[0].text).toContain('定时任务');
		expect(list.slice(1)).toEqual(before.slice(1));
		expect(mayWait(s, today)).toBe(false);
		expect(missionDone(s, list[0], {})).toBe(false);
		s.day[today]['errand.done'] = 1;
		expect(missionDone(s, list[0], {})).toBe(true);
	});
	it('finds the first kind that waits, somebody waiting before anything else', async () => {
		await saving.openSave('err-u');
		memories.getMemories.mockResolvedValue([{ id: 'm1', content: '旧事', updated_at: now() - 200 * DAY }]);
		expect(await errands.firstWaiting(true)).toBe('memory');
		hermes.listHermesJobs.mockResolvedValue([{ id: 'j1', name: '早报', enabled: true, state: 'scheduled', deliver: 'local', last_status: 'error', last_error: '超时' }]);
		expect(await errands.firstWaiting(true)).toBe('cron');
		expect(await errands.firstWaiting(false)).toBe('memory');
	});
});

describe('塔防多一枚芯片', () => {
	it('offers one more without using up the next one', async () => {
		const tower = await import('./tower-engine');
		const { towers, maps } = await import('./tower-data');
		const round = tower.start({ mode: 'campaign', map: 0, seed: 3, tier: 0, arsenal: towers.map((t) => t.id), pilot: 1, pilotLevel: 1, waves: maps[0].waves, energy: 170, research: {} } as never);
		const { held, dealt } = round;
		tower.extraOffer(round);
		expect(round.offer).toHaveLength(3);
		expect([round.held, round.dealt]).toEqual([held, dealt]);
		expect(tower.choose(round, round.offer![0])).toBe(true);
		expect(round.offer).toBeNull();
	});
});
