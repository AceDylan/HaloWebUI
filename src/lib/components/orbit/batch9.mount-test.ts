/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// Mount tests for 玩法办真事: MemorySort, KnowledgeDrill, Reveal, KeepOneSweep and Arena.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const hermes = vi.hoisted(() => ({
	getOrbitState: vi.fn(async () => ({ n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 })),
	saveOrbitState: vi.fn(async (_t: string, s: unknown) => s)
}));
const memories = vi.hoisted(() => ({ deleteMemoryById: vi.fn(), setMemoryPinned: vi.fn(), updateMemoryById: vi.fn() }));
const retrieval = vi.hoisted(() => ({ queryCollection: vi.fn() }));
const studio = vi.hoisted(() => ({ setGalleryFavorite: vi.fn(), deleteImageStudioItem: vi.fn(), getImageStudioItemPage: vi.fn() }));
const llm = vi.hoisted(() => ({ generateOpenAIChatCompletion: vi.fn() }));
const past = vi.hoisted(() => ({ getAsked: vi.fn(), getSaid: vi.fn(), markPromptUsed: vi.fn() }));
const patch = vi.hoisted(() => ({ saveUserSettingsPatch: vi.fn() }));
vi.mock('$lib/apis/openai', async (original) => ({ ...((await original()) as object), ...llm }));
vi.mock('$lib/apis/prompts/use', () => past);
vi.mock('$lib/utils/user-settings', async (original) => ({ ...((await original()) as object), ...patch }));
vi.mock('$lib/apis/hermes', () => hermes);
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$lib/apis/memories', () => memories);
vi.mock('$lib/apis/retrieval', () => retrieval);
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const sleep = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const q = (selector: string) => document.querySelector(selector) as any;
const button = (text: string, within: ParentNode = document) => Array.from(within.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as any;
const type = (el: any, value: string) => {
	el.value = value;
	el.dispatchEvent(new Event('input'));
};
const DAY = 86400;
const now = Math.floor(Date.now() / 1000);

let app: any;
const counts = async () => {
	const { get } = await import('svelte/store');
	return get((await import('./save')).save).n;
};

beforeEach(() => {
	localStorage.clear();
	localStorage.token = 'tok';
	for (const mock of [...Object.values(memories), ...Object.values(retrieval), ...Object.values(studio), ...Object.values(llm), ...Object.values(past), ...Object.values(patch)]) mock.mockReset();
});
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('记忆盘点', () => {
	const old = (id: string, content: string, days: number, more = {}) => ({ id, content, updated_at: now - days * DAY, created_at: now - days * DAY, ...more });
	it('deals the five longest untouched, and does nothing before the hand was confirmed', async () => {
		const { default: MemorySort } = await import('./MemorySort.svelte');
		const list = [old('a', '在学手风琴', 300), old('b', '住在老城区', 280), old('c', '喜欢短回答', 260), old('d', '养了一只猫', 240), old('e', '周五不开会', 220), old('f', '爱喝茶', 200), old('g', '刚说的', 1), old('p', '用中文回答', 400, { pinned: true })];
		const onChanged = vi.fn();
		app = new MemorySort({ target: document.body, props: { owner: 'm9', memories: list, onChanged } });
		await sleep();
		q('[data-halo-ms-deal]').click();
		await sleep();
		const cards = Array.from(document.querySelectorAll('.ms-card')) as any[];
		expect(cards.map((card) => card.querySelector('.ms-words').textContent)).toEqual(['在学手风琴', '住在老城区', '喜欢短回答', '养了一只猫', '周五不开会']);
		button('过时了', cards[0]).click();
		button('还对', cards[1]).click();
		button('很重要', cards[2]).click();
		button('改几个字', cards[3]).click();
		await sleep();
		type(q('.ms-card textarea'), '养了两只猫');
		button('改好了', cards[3]).click();
		await sleep();
		q('[data-halo-ms-confirm]').click();
		await sleep();
		expect(memories.deleteMemoryById).not.toHaveBeenCalled();
		expect(document.body.textContent).toContain('要删的 1 条删了就找不回来：「在学手风琴」');
		q('[data-halo-ms-confirm]').click();
		await sleep();
		expect(memories.deleteMemoryById.mock.calls).toEqual([['tok', 'a']]);
		expect(memories.setMemoryPinned.mock.calls).toEqual([['tok', 'c', true]]);
		expect(memories.updateMemoryById.mock.calls).toEqual([['tok', 'd', '养了两只猫']]);
		expect(onChanged).toHaveBeenCalledTimes(1);
		const n = await counts();
		expect([n['mem.kept'], n['mem.old'], n['coin.in']]).toEqual([3, 1, 40]);
		const { agedMemories } = await import('./memory-sort');
		expect(agedMemories(list).map((one) => one.id)).toEqual(['a', 'e', 'f']);
	});
	it('keeps in the hand what could not be done', async () => {
		const { default: MemorySort } = await import('./MemorySort.svelte');
		memories.deleteMemoryById.mockRejectedValue('offline');
		app = new MemorySort({ target: document.body, props: { owner: 'm9b', memories: [old('a', '旧地址', 300)] } });
		await sleep();
		q('[data-halo-ms-deal]').click();
		await sleep();
		button('过时了').click();
		await sleep();
		q('[data-halo-ms-confirm]').click();
		await sleep();
		q('[data-halo-ms-confirm]').click();
		await sleep();
		expect(document.body.textContent).toContain('1 条没办成');
		expect(document.querySelectorAll('.ms-card')).toHaveLength(1);
		expect((await counts())['coin.in']).toBeUndefined();
	});
});

describe('知识库探矿', () => {
	const files = [{ id: 'file-1', name: '保修条款.pdf' }, { id: 'file-2', name: '年会照片.zip' }];
	const mount = async (game = true) => {
		const { default: KnowledgeDrill } = await import('./KnowledgeDrill.svelte');
		app = new KnowledgeDrill({ target: document.body, props: { owner: 'k9', base: 'kb1', files, game } });
		await sleep();
		q('[data-halo-drill-open]').click();
		await sleep();
	};
	const ask = async (text: string) => {
		type(q('input'), text);
		await sleep();
		q('form').dispatchEvent(new Event('submit'));
		await sleep();
	};
	it('shows what it found and where, and keeps which file answered', async () => {
		retrieval.queryCollection.mockResolvedValue({ documents: [['换屏带发票', '年会安排']], metadatas: [[{ file_id: 'file-1' }, { file_id: 'file-2' }]] });
		await mount();
		await ask('换屏要带什么');
		expect(retrieval.queryCollection).toHaveBeenCalledWith('tok', ['kb1'], '换屏要带什么', 5);
		const veins = Array.from(document.querySelectorAll('.kd-vein')) as any[];
		expect(veins[0].textContent).toContain('保修条款.pdf');
		button('挖到了', veins[0]).click();
		button('挖偏了', veins[1]).click();
		await sleep();
		q('[data-halo-drill-keep]').click();
		await sleep();
		expect(document.body.textContent).toContain('1 份文件答得上');
		const { mineMap } = await import('./knowledge-drill');
		expect(mineMap('kb1', files)).toEqual({ asked: 1, hits: { 'file-1': 1, 'file-2': 0 }, empty: [] });
		expect(mineMap('kb2', files).asked).toBe(0);
	});
	it('lists what nothing answers, in plain words when the games are off', async () => {
		retrieval.queryCollection.mockResolvedValue({ documents: [['不相干的一段']], metadatas: [[{ file_id: 'file-2' }]] });
		await mount(false);
		expect(document.body.textContent).toContain('试问一下');
		await ask('能不能寄锂电池');
		q('[data-halo-drill-none]').click();
		await sleep();
		expect(document.body.textContent).toContain('还缺的资料');
		expect(document.body.textContent).toContain('能不能寄锂电池');
		expect(document.body.textContent).not.toMatch(/星币|空矿|矿图/);
	});
});

describe('暗房留底', () => {
	const picture = (id: string) => ({ id, url: `/f/${id}`, prompt: '一只橘猫趴在窗台上', model: 'm', size: '', createdAt: 1 });
	it('stars the one that is kept, and deletes the other only from 待清 and only when told twice', async () => {
		const { default: Reveal } = await import('./Reveal.svelte');
		const { default: KeepOneSweep } = await import('./KeepOneSweep.svelte');
		const { outIds, putOut } = await import('./keep-one');
		app = new Reveal({ target: document.body, props: { image: picture('a'), rival: picture('b'), title: '第 3 关通过', won: null, canReturn: false, use: vi.fn(), next: '', onNext: vi.fn(), onClose: vi.fn() } });
		await sleep();
		studio.setGalleryFavorite.mockRejectedValueOnce(new Error('offline'));
		const two = () => Array.from(document.querySelectorAll('[data-halo-reveal-two] button')) as any[];
		two()[1].click();
		await sleep();
		expect(outIds()).toEqual([]);
		studio.setGalleryFavorite.mockResolvedValue(true);
		two()[1].click();
		await sleep();
		expect(studio.setGalleryFavorite).toHaveBeenLastCalledWith('tok', 'b', true);
		expect(outIds()).toEqual(['a']);
		expect(q('[data-halo-reveal-two]')).toBeFalsy();
		expect(document.body.textContent).toContain('已收藏');
		expect(studio.deleteImageStudioItem).not.toHaveBeenCalled();
		app.$destroy();
		document.body.innerHTML = '';

		putOut('c');
		studio.deleteImageStudioItem.mockResolvedValue(true);
		app = new KeepOneSweep({ target: document.body, props: { known: [picture('a'), picture('c')] } });
		const gone = vi.fn();
		app.$on('gone', (e: CustomEvent) => gone(e.detail));
		await sleep();
		expect(document.querySelectorAll('.grid button')).toHaveLength(2);
		(document.querySelectorAll('.grid button')[1] as any).click();
		await sleep();
		const left = outIds().filter((id: string) => !q(`.grid button.is-back img[src*="/f/${id}"]`));
		expect(left).toHaveLength(1);
		q('[data-halo-darkroom-clear]').click();
		await sleep();
		expect(studio.deleteImageStudioItem).not.toHaveBeenCalled();
		q('[data-halo-darkroom-clear]').click();
		await sleep();
		expect(studio.deleteImageStudioItem.mock.calls).toEqual([['tok', left[0]]]);
		expect(gone).toHaveBeenCalledWith(left);
		expect(outIds()).toEqual([]);
	});
});

describe('真题擂台', () => {
	it('asks two models only when told to, covers their names until one is picked, and can make it the default', async () => {
		const stores = await import('$lib/stores');
		const { closeSave, emptySave, openSave } = await import('./save');
		const { countPick, shortOf } = await import('./blind');
		const { default: Arena } = await import('./Arena.svelte');
		stores.user.set({ id: 'm9', role: 'user', name: 'T' } as any);
		stores.config.set({ features: {} } as any);
		stores.settings.set({ models: ['m-one'] } as any);
		stores.models.set([{ id: 'm-one', name: '老伙计' }, { id: 'm-two', name: '新来的' }] as any);
		// three of four such questions went to the other one already
		const s = emptySave();
		for (let i = 0; i < 3; i++) countPick(s, 'q.ask', ['m-one', 'm-two'], 'm-two');
		s.n['quiz.ask'] = 3;
		s.doc['taste.names'] = { v: JSON.stringify({ [shortOf('m-one')]: '老伙计', [shortOf('m-two')]: '新来的' }), at: 1 };
		hermes.getOrbitState.mockResolvedValue(s as any);
		await openSave('m9');
		past.getAsked.mockResolvedValue([{ text: '冬至为什么要吃饺子', at: now - DAY }]);
		llm.generateOpenAIChatCompletion.mockImplementation(async (_t: string, body: any) => ({ choices: [{ message: { content: `${body.model} 的说法` } }] }));
		app = new Arena({ target: document.body, props: {} });
		await sleep();
		expect(q('[data-halo-arena-question]').textContent).toContain('冬至为什么要吃饺子');
		expect(llm.generateOpenAIChatCompletion).not.toHaveBeenCalled();
		q('[data-halo-arena-fight]').click();
		await sleep();
		expect(llm.generateOpenAIChatCompletion.mock.calls.map(([, body]: any[]) => [body.model, body.stream, body.messages[0].content])).toEqual([['m-one', false, '冬至为什么要吃饺子'], ['m-two', false, '冬至为什么要吃饺子']]);
		expect(q('[data-halo-arena]').textContent).not.toContain('新来的');
		// left halfway, it is still there
		app.$destroy();
		document.body.innerHTML = '';
		app = new Arena({ target: document.body, props: {} });
		await sleep();
		expect(llm.generateOpenAIChatCompletion).toHaveBeenCalledTimes(2);
		const side = [0, 1].find((i) => q(`[data-halo-arena-side="${i}"]`).textContent.includes('m-two'));
		q(`[data-halo-arena-side="${side}"]`).closest('section').querySelector('button').click();
		await sleep();
		expect(q('[data-halo-chat-blind-result]').textContent).toContain('你挑的是 新来的 写的');
		expect(q('[data-halo-arena-verdict]').textContent).toContain('问事情的题，你多半挑 新来的');
		patch.saveUserSettingsPatch.mockResolvedValue({});
		button('设成默认').click();
		await sleep();
		expect(patch.saveUserSettingsPatch).toHaveBeenCalledWith('tok', { models: ['m-two'] });
		expect((await counts())['perk.quiz']).toBe(1);
		closeSave('m9');
	});
});
