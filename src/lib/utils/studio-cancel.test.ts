import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { get } from 'svelte/store';
const api = vi.hoisted(() => ({ getStudioPrep: vi.fn(), cancelStudioPrep: vi.fn() }));
vi.mock('$lib/apis/studio-prep', () => api);
import { createStudioCancel } from './studio-cancel';

const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const saved = {id:'original', original:'my draft'};
let rows: Map<string,string>;
beforeEach(() => {
	rows = new Map();
	vi.stubGlobal('sessionStorage', {
		setItem:(k:string,v:string)=>rows.set(k,v), getItem:(k:string)=>rows.get(k) ?? null,
		removeItem:(k:string)=>rows.delete(k)
	});
	api.getStudioPrep.mockReset(); api.cancelStudioPrep.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); });
describe('studio cancel receipt',()=>{
	it('isolates account and studio, requires explicit dismissal of a missing entry, never POSTs on restore',async()=>{
		rows.set('halo.studio.cancel.v1:image:alice',JSON.stringify(saved));
		const done=vi.fn();
		for (const [kind,user] of [['video','alice'],['image','bob']] as const)
			expect(createStudioCancel(kind,()=>user,()=>'',done).restore()).toBeNull();
		expect(api.getStudioPrep).not.toHaveBeenCalled();
		api.getStudioPrep.mockRejectedValue({status:404});
		const tracker=createStudioCancel('image',()=>'alice',()=>'',done);
		expect(tracker.restore()).toEqual(saved);
		await pause(); expect(get(tracker)?.missing).toBe(true);
		expect(rows.size).toBe(1); expect(done).not.toHaveBeenCalled();
		tracker.forget(); expect(rows.size).toBe(0); expect(done).toHaveBeenCalledOnce();
		expect(api.cancelStudioPrep).not.toHaveBeenCalled();
	});
	it('rejects a terminal reply for another id, preserves draft and rechecks only its own task',async()=>{
		const tracker=createStudioCancel('video',()=>'alice',()=>'',vi.fn());
		api.cancelStudioPrep.mockResolvedValue({id:'other',kind:'video',status:'cancelled'});
		api.getStudioPrep.mockResolvedValue({id:'original',kind:'image',status:'done'});
		tracker.begin('original','my draft'); await pause();
		expect(get(tracker)?.id).toBe('original');
		expect(api.getStudioPrep.mock.calls[0][1]).toBe('original');
		api.getStudioPrep.mockResolvedValue({id:'original',kind:'video',status:'cancelled'});
		await tracker.check(); expect(get(tracker)).toBeNull();
		expect(api.cancelStudioPrep).toHaveBeenCalledOnce();
	});
	it('asks again on its own while the job winds down, then lets go instead of locking the studio',async()=>{
		vi.useFakeTimers();
		try {
			const done=vi.fn(), running={id:'original',kind:'video',status:'running'};
			api.cancelStudioPrep.mockResolvedValue(running);
			api.getStudioPrep.mockResolvedValueOnce(running).mockResolvedValueOnce({...running,status:'cancelled'});
			const tracker=createStudioCancel('video',()=>'alice',()=>'',done);
			tracker.begin('original','my draft');
			await vi.advanceTimersByTimeAsync(0); expect(get(tracker)?.stalled).toBe(false);
			await vi.advanceTimersByTimeAsync(1500); expect(get(tracker)).toBeNull(); expect(done).toHaveBeenCalledOnce();

			api.getStudioPrep.mockRejectedValue(new Error('offline'));
			tracker.begin('second','my draft');
			await vi.advanceTimersByTimeAsync(20000);
			expect(get(tracker)).toMatchObject({stalled:true,missing:false});
			tracker.forget(); expect(get(tracker)).toBeNull(); expect(rows.size).toBe(0);
			expect(api.cancelStudioPrep).toHaveBeenCalledTimes(2);
		} finally { vi.useRealTimers(); }
	});
});
