import { afterEach, expect, it, vi } from 'vitest';
import { saveOrbitState, type OrbitSave } from './index';

vi.mock('$lib/constants', () => ({ WEBUI_API_BASE_URL: '/api/v1' }));
afterEach(() => vi.unstubAllGlobals());

const save = (doc: OrbitSave['doc'] = {}): OrbitSave => ({ n: { 'coin.in': 5 }, lo: {}, own: [], day: {}, pref: {}, doc, at: 1 });

it('outlives its page only when it is small enough to be sent that way at all', async () => {
	const fetch = vi.fn(async () => Response.json({ state: save() }));
	vi.stubGlobal('fetch', fetch);
	await saveOrbitState('tok', save(), true);
	// three bytes each: under 64 KB by its letters, over it by its bytes
	const big = save(Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`play.${i}`, { v: '字'.repeat(5000), at: 1 }])));
	await saveOrbitState('tok', big, true);
	await saveOrbitState('tok', save());
	const sent = (fetch.mock.calls as unknown as [string, RequestInit][]).map(([, init]) => init);
	expect(sent.map((init) => init.keepalive)).toEqual([true, false, false]);
	expect(JSON.parse(String(sent[1].body))).toEqual(big);
});
