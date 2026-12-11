import { goto } from '$app/navigation';

/**
 * Drops `?item=` once the linked item has been opened. A real navigation, not a shallow
 * replaceState: that one leaves `$page.url` behind, and picking the same item again from the
 * command palette would then change nothing and open nothing.
 */
export function consumeWorkspaceItem(id: string) {
	const url = new URL(window.location.href);
	if (url.searchParams.get('item') !== id) return;
	url.searchParams.delete('item');
	void goto(`${url.pathname}${url.search}${url.hash}`, {
		replaceState: true,
		keepFocus: true,
		noScroll: true
	});
}
