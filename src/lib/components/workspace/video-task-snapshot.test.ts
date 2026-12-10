import { expect, it, vi } from 'vitest';
import type { VideoTask } from '$lib/apis/video-studio';
import { loadVideoTaskSnapshot } from './video-task-snapshot';
const task = (chatId: string, state: VideoTask['state'] = 'done') => ({chatId, state, videos: []} as unknown as VideoTask);

it('refreshes the head and older live cards, but does not rescan finished pages every polling tick', async () => {
	const cached = [task('head'), task('old-done'), task('old-live','running'), task('old-failed','failed')];
	const page = vi.fn(async () => ({items:[task('new'),task('head')], next:'next'}));
	const one = vi.fn(async id => task(id, 'done'));
	const result = await loadVideoTaskSnapshot(cached,'head','',page,one,()=>true);
	expect(page).toHaveBeenCalledTimes(1);
	expect(one.mock.calls).toEqual([['old-live']]);
	expect(result?.tasks.map(t=>[t.chatId,t.state])).toContainEqual(['old-live','done']);
	expect(result?.tasks.map(t=>t.chatId)).toContain('old-failed');
	expect(result?.anchor).toBe('new');
});
it('does not report a complete scan or lose the first page if an older page cannot be read', async () => {
	const get = vi.fn().mockResolvedValueOnce({items:[task('new')],next:'older'}).mockRejectedValue(new Error('network'));
	const result = await loadVideoTaskSnapshot([task('known','failed')],null,'',get,vi.fn(),()=>true);
	expect(result).toMatchObject({anchor:null,partial:true});
	expect(result?.tasks.map(t=>t.chatId)).toEqual(['new','known']);
});
it('never swaps in the response to an obsolete read', async () => {
	let active = true;
	const get = async () => {active=false; return {items:[task('old')],next:null};};
	expect(await loadVideoTaskSnapshot([],null,'',get,vi.fn(),()=>active)).toBeNull();
});
