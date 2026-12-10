import { afterEach, describe, expect, it, vi } from 'vitest';
import { openShareDraft, sharedText, shareSignInReturn } from './system-share';
import { safeRedirectPath } from './safe-redirect';

function memory() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => map.set(k, v),
		removeItem: (k: string) => map.delete(k)
	} as unknown as Storage;
}
afterEach(() => { vi.unstubAllGlobals(); });
describe('system sharing is a draft, not the Bookmarks Hub send shortcut', () => {
	it('keeps multiline text and only one copy of an already shared link', () => {
		expect(
			sharedText(
				new URLSearchParams({
					title: '页',
					text: '句子\nhttps://example.test/',
					url: 'https://example.test/'
				})
			)
		).toBe('页\n\n句子\nhttps://example.test/');
		expect(sharedText(new URLSearchParams({ url: 'https://example.test/' }))).toBe(
			'https://example.test/'
		);
		expect(sharedText(new URLSearchParams({ q: 'Hub' }))).toBeNull();
	});
	it('carries a long share across ordinary sign-in using a short reference; a different reference cannot claim it', () => {
		const storage = memory();
		vi.stubGlobal('sessionStorage', storage);
		const text = '需要补充的问题'.repeat(350);
		const url = new URL('https://halo.test/auto/share');
		url.searchParams.set('text', text);
		const path = shareSignInReturn(url);
		expect(safeRedirectPath(path)).toBe(path);
		expect(path).toMatch(/^\/auto\/share\?incoming=[a-f0-9-]{36}$/);
		expect(openShareDraft('?incoming=' + '0'.repeat(36), 'user', storage).text).toBeNull();
		const hit = openShareDraft(path.split('?')[1], 'user', storage);
		expect(hit.text).toBe(text);
		expect(openShareDraft(path.split('?')[1], 'user', storage).missing).toBe(true);
		expect(shareSignInReturn(new URL('https://halo.test/?q=ask'))).toBe('/?q=ask');
	});
	it('does not recover a different share or another person’s draft key', () => {
		const storage = memory();
		const first = openShareDraft('?text=one', 'a', storage);
		const again = new URL(first.path, 'https://halo.test').search;
		expect(openShareDraft(again, 'a', storage).key).toBe(first.key);
		expect(openShareDraft(again, 'b', storage).key).not.toBe(first.key);
		expect(openShareDraft('?text=two', 'a', storage).key).not.toBe(first.key);
	});
});
