// Android / desktop share sheets carry data, not an instruction to run a model.
// This route is separate from the Bookmark Hub's deliberately auto-sending /?q=.
import { v4 as uuid } from 'uuid';

export const SYSTEM_SHARE_PATH = '/auto/share';
const ref = (id: string | null) => (id && /^[0-9a-f-]{36}$/i.test(id) ? id : null);

export function sharedText(params: URLSearchParams): string | null {
	const fields = ['title', 'text', 'url'];
	if (!fields.some((k) => params.has(k))) return null;
	const [title, text, url] = fields.map((k) => params.get(k)?.trim() ?? '');
	const parts = [title, text].filter((s, i, all) => s && all.indexOf(s) === i);
	if (url && !parts.some((s) => s.split(/\s+/).includes(url))) parts.push(url);
	return parts.join('\n\n');
}

// Keep long source text out of the login return URL (regular redirects are capped at 2048).
// This short-lived envelope is same-tab only and can be claimed only with its random reference.
export function shareSignInReturn(
	location: Pick<Location, 'pathname' | 'search' | 'hash'>
): string {
	const original = location.pathname + location.search + location.hash;
	if (location.pathname !== SYSTEM_SHARE_PATH) return original;
	const text = sharedText(new URLSearchParams(location.search));
	if (text === null) return original;
	try {
		const id = uuid();
		sessionStorage.setItem('halo.share.pending', JSON.stringify({ id, text, at: Date.now() }));
		return SYSTEM_SHARE_PATH + '?incoming=' + id;
	} catch {
		return original;
	}
}

export function openShareDraft(search: string, ownerId: string, storage: Storage) {
	const params = new URLSearchParams(search);
	let text = sharedText(params);
	const incoming = ref(params.get('incoming'));
	if (text === null && incoming) {
		try {
			const pending = JSON.parse(storage.getItem('halo.share.pending') ?? 'null');
			if (
				pending?.id === incoming &&
				typeof pending.text === 'string' &&
				Date.now() - pending.at >= 0 &&
				Date.now() - pending.at < 60 * 60 * 1000
			) {
				text = pending.text;
			}
			if (pending?.id === incoming) storage.removeItem('halo.share.pending');
		} catch {
			/* the draft page stays usable without storage */
		}
	}
	const id = (text === null ? ref(params.get('draft')) : null) || uuid();
	return {
		text,
		missing: !!incoming && text === null,
		key: ownerId ? 'halo.auto.share.' + encodeURIComponent(ownerId) + '.' + id : '',
		path: SYSTEM_SHARE_PATH + '?draft=' + id
	};
}
