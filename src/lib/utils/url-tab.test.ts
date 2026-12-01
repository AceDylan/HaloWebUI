import { describe, expect, it } from 'vitest';
import { tabFromUrl, urlForTab } from './url-tab';

const ids = ['webSearch', 'loader'];
const at = (path: string) => new URL(`https://halo.example.com${path}`);

describe('url tab', () => {
	it('reads the tab from ?tab=, falling back to the first for a missing or unknown one', () => {
		expect(tabFromUrl(at('/admin/settings/web?tab=loader'), ids)).toBe('loader');
		expect(tabFromUrl(at('/admin/settings/web'), ids)).toBe('webSearch');
		expect(tabFromUrl(at('/admin/settings/web?tab=nope'), ids)).toBe('webSearch');
		expect(tabFromUrl(at('/x?view=loader'), ids, 'view')).toBe('loader');
	});

	it('writes the tab, keeps other parameters and drops it for the default tab', () => {
		expect(urlForTab(at('/a?q=1'), 'loader', ids)).toBe('/a?q=1&tab=loader');
		expect(urlForTab(at('/a?q=1&tab=loader'), 'webSearch', ids)).toBe('/a?q=1');
		expect(urlForTab(at('/a?tab=loader#top'), 'webSearch', ids)).toBe('/a#top');
	});
});
