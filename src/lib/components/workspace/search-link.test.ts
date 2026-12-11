import { afterEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);

import { consumeWorkspaceItem } from './search-link';

afterEach(() => {
	nav.goto.mockReset();
	vi.unstubAllGlobals();
});

const at = (href: string) => vi.stubGlobal('window', { location: { href } });

describe('consumeWorkspaceItem', () => {
	it('drops the item with a navigation, so $page.url follows and it can be picked again', () => {
		at('http://localhost/workspace/videos?tab=library&item=v1');
		consumeWorkspaceItem('v1');
		expect(nav.goto).toHaveBeenCalledWith(
			'/workspace/videos?tab=library',
			expect.objectContaining({ replaceState: true, keepFocus: true, noScroll: true })
		);
	});

	it('leaves the address alone once it points at something else', () => {
		at('http://localhost/workspace/videos?tab=library&item=v2');
		consumeWorkspaceItem('v1');
		at('http://localhost/c/chat');
		consumeWorkspaceItem('v1');
		expect(nav.goto).not.toHaveBeenCalled();
	});
});
