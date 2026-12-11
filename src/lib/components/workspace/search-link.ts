import { replaceState } from '$app/navigation';

export function consumeWorkspaceItem(id: string) {
	const url = new URL(window.location.href);
	if (url.searchParams.get('item') !== id) return;
	url.searchParams.delete('item');
	replaceState(url, {});
}
