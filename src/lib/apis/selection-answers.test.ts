import { afterEach, expect, it, vi } from 'vitest';
import { factContext, followSelectionAnswer, startSelectionAnswer } from './selection-answers';

const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const part = (state: string, from: number, text: string, seen: number) =>
	reply({ state, from, text, seen, error: '', model: 'gpt-chat', usage: null });
afterEach(() => {
	vi.unstubAllGlobals();
});

it('reads on from where it was when the connection drops', async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(part('streaming', 0, '一二', 2))
		.mockRejectedValueOnce(new TypeError('Failed to fetch'))
		.mockResolvedValueOnce(reply({ detail: 'Bad Gateway' }, 502))
		.mockResolvedValueOnce(part('done', 2, '三😀', 4));
	vi.stubGlobal('fetch', fetch);
	const seen: string[] = [];
	const done = await followSelectionAnswer('t', 'a1', (c) => seen.push(c), new AbortController().signal, 1);
	expect(done).toMatchObject({ state: 'done', content: '一二三😀' });
	expect(seen).toEqual(['一二']);
	expect(fetch.mock.calls.map(([url]) => String(url).split('?')[1])).toEqual([
		'seen=0',
		'seen=2',
		'seen=2',
		'seen=2'
	]);
});

it('stops when the server no longer has it, or when told to', async () => {
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply({ detail: '没有' }, 404)));
	expect(await followSelectionAnswer('t', 'a1', () => {}, new AbortController().signal, 1)).toBeNull();
	const stop = new AbortController();
	vi.stubGlobal('fetch', vi.fn(async () => (stop.abort(), Promise.reject(new TypeError('x')))));
	expect(await followSelectionAnswer('t', 'a1', () => {}, stop.signal, 1)).toBeNull();
});

it('starts again after a network failure, not after a refusal', async () => {
	const body = { id: 'a1', chat_id: 'c', thread: {} };
	const fetch = vi.fn().mockRejectedValueOnce(new TypeError('x')).mockResolvedValue(part('streaming', 0, '', 0));
	vi.stubGlobal('fetch', fetch);
	expect((await startSelectionAnswer('t', body, [1])).state).toBe('streaming');
	expect(fetch).toHaveBeenCalledTimes(2);
	const refused = vi.fn().mockResolvedValue(reply({ detail: '上一条还在核实' }, 429));
	vi.stubGlobal('fetch', refused);
	await expect(startSelectionAnswer('t', body, [1])).rejects.toMatchObject({ detail: '上一条还在核实' });
	expect(refused).toHaveBeenCalledTimes(1);
});

it('takes the part of a long answer around the selected words', () => {
	expect(factContext('短回答', '短', 0, 3)).toBe('短回答');
	const text = `${'前'.repeat(5000)}珠峰高 8848.86 米，2020 年公布${'后'.repeat(5000)}`;
	const near = factContext(text, '珠峰高 8848.86 米，2020 年公布', 5000, text.length);
	expect(near).toHaveLength(4000);
	expect(near).toContain('珠峰高 8848.86 米');
	// rendered words the Markdown does not hold letter for letter: by where they were
	expect(factContext(text, '不在原文里的字', 5000, text.length)).toContain('珠峰高');
	expect(factContext(text, '不在', text.length, text.length)).toHaveLength(4000);
});
