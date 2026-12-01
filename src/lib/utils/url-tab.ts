/**
 * A page's tab kept in the address (`?tab=<id>`), so a reload, Back or reopening the page lands
 * on the same tab (HaloSegTabs). The first tab is the default and leaves the address clean.
 */
export const tabFromUrl = (url: URL, ids: readonly string[], param = 'tab'): string => {
	const wanted = url.searchParams.get(param);
	return wanted && ids.includes(wanted) ? wanted : (ids[0] ?? '');
};

/** The address for `id` (the default tab drops the parameter); other parameters stay. */
export const urlForTab = (url: URL, id: string, ids: readonly string[], param = 'tab'): string => {
	const next = new URL(url.href);
	if (!id || id === ids[0]) next.searchParams.delete(param);
	else next.searchParams.set(param, id);
	return `${next.pathname}${next.search}${next.hash}`;
};
