import type { VideoTask } from '$lib/apis/video-studio';

type Page = { items: VideoTask[]; next: string | null };

/** Discover older work once in bounded keyset pages, not by fetching the entire archive on every
 * 3-second tick. A newer page overlapping the previous complete snapshot is a safe join point. */
export async function loadVideoTaskSnapshot(
	previous: VideoTask[], anchor: string | null, focus: string,
	page: (cursor: string | null) => Promise<Page>,
	one: (id: string) => Promise<VideoTask>,
	current: () => boolean
): Promise<{ tasks: VideoTask[]; anchor: string | null; focusMissing: boolean; partial: boolean } | null> {
	let nextAnchor: string | null = null, partial = false;
	const fresh = new Map<string, VideoTask>();
	const cursors = new Set<string>();
	let cursor: string | null = null, joined = false;
	do {
		let part: Page;
		try { part = await page(cursor); }
		catch (error) {
			if (!cursor) throw error;
			partial = joined = true; nextAnchor = null;
			break; // keep already discovered tasks; retry traversal, not just the head
		}
		if (!cursor) nextAnchor = part.items[0]?.chatId ?? null;
		if (!current()) return null;
		for (const task of part.items) fresh.set(task.chatId, task);
		if (!part.next) break; // we reached the end; absent rows really are absent
		if (anchor && part.items.some(t => t.chatId === anchor)) { joined = true; break; }
		if (cursors.has(part.next)) throw new Error('任务列表分页异常');
		cursors.add(part.next);
		cursor = part.next;
	} while (current());
	if (!current()) return null;

	let focusMissing = false;
	const missingLive: string[] = [];
	if (joined) for (const old of previous) {
		if (fresh.has(old.chatId)) continue;
		fresh.set(old.chatId, old);
		if (old.state === 'running' || old.state === 'background' || old.videos?.some(v => v.coverStatus === 'generating'))
			missingLive.push(old.chatId);
	}
	// A deep link also gets an explicit not-found vs unavailable result.
	if (focus && !fresh.has(focus)) missingLive.push(focus);
	for (let i = 0; i < missingLive.length; i += 4) {
		if (!current()) return null;
		await Promise.all(missingLive.slice(i, i + 4).map(async id => {
			try {
				const row = await one(id);
				if (!row?.chatId) throw new Error('无效的制作任务');
				fresh.set(row.chatId, row);
			} catch (error) {
				if ((error as {status?: number})?.status === 404) {
					fresh.delete(id);
					if (id === focus) focusMissing = true;
				} else {
					partial = true;
					const cached = previous.find(task => task.chatId === id);
					if (cached) fresh.set(id, cached);
				}
			}
		}));
	}
	return current() ? { tasks: [...fresh.values()], anchor: nextAnchor, focusMissing, partial } : null;
}
