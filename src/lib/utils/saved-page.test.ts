import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buildSavedPage, PAGE_STATE_MESSAGE_TYPE, readPageState, savedPageHref } from './saved-page';

const HTML = '<!DOCTYPE html><html><head><title>清单</title></head><body><script>boot()</script></body></html>';

/** Runs the stand-in as the frame would, with `boot` as the page's own script. */
const run = async (state: Record<string, string>, boot: (win: Record<string, unknown>) => void) => {
	const page = buildSavedPage(HTML, state, 'light');
	const code = /<script data-halo-saved-page="true">([\s\S]*?)<\/script>/.exec(page)?.[1] ?? '';
	const posted: unknown[] = [];
	const win: Record<string, unknown> = {
		parent: { postMessage: (data: unknown) => posted.push(JSON.parse(JSON.stringify(data))) },
		document: { addEventListener() {}, querySelectorAll: () => [] },
		addEventListener() {},
		setTimeout,
		clearTimeout
	};
	win.window = win;
	vm.runInNewContext(code, win);
	boot(win);
	await new Promise((done) => setTimeout(done, 200));
	return posted;
};

describe('saved page', () => {
	it('stands in for localStorage before the page runs and reports what it keeps', async () => {
		const page = buildSavedPage(HTML, { a: '1' }, 'light');
		expect(page.indexOf('data-halo-saved-page')).toBeLessThan(page.indexOf('boot()'));
		expect(page).toContain("connect-src 'none'");
		const posted = await run({ a: '1', gone: 'x' }, (win) => {
			const store = win.localStorage as Storage & Record<string, string>;
			expect(store.getItem('a')).toBe('1');
			expect(store.getItem('none')).toBeNull();
			expect(store.length).toBe(2);
			store.setItem('b', 2 as unknown as string);
			store.c = 'three';
			store.removeItem('gone');
			expect(Object.keys(store)).toEqual(['a', 'b', 'c']);
			(win.sessionStorage as Storage).setItem('s', 'not kept');
		});
		expect(posted).toEqual([{ type: PAGE_STATE_MESSAGE_TYPE, state: { a: '1', b: '2', c: 'three' } }]);
	});

	it('cannot be broken out of by what was stored or by backticks in the page', () => {
		const page = buildSavedPage('<h1>x</h1><pre>```\n````</pre>', { k: '</script><script>evil()' }, 'light');
		expect(page).not.toContain('</script><script>evil()');
		expect(page).toContain('````</pre>');
	});

	it('reads only state messages of strings within the limit', () => {
		const type = PAGE_STATE_MESSAGE_TYPE;
		expect(readPageState({ type, state: { a: '1' } })).toEqual({ a: '1' });
		for (const bad of [null, 'x', { type: 'other', state: {} }, { type, state: [] }, { type, state: { a: 1 } },
			{ type, state: { a: '汉'.repeat(40_000) } }])
			expect(readPageState(bad)).toBeNull();
		expect(savedPageHref('a b')).toBe('/workspace/files?tab=pages&page=a%20b');
	});
});
