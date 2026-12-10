// 协作台定时 in words: when the next (or last) run is, read in the browser's time.

import { v4 as uuid } from 'uuid';

/** Keep only an opaque operation ID (no account token/content). Team IDs are owner-scoped on the server.
 * Keep the claim across a reload/ambiguous response. Clear it only once its result is usable.
 * If tab storage is unavailable, never launch a run we could not safely identify after a retry. */
export function manualRepeatIntent(teamId: string, autoStart: boolean) {
	const slot = `halo.teams.repeat.v1:${teamId}:${autoStart ? 'start' : 'review'}`;
	try {
		const stored = sessionStorage.getItem(slot);
		const key = stored && /^[a-zA-Z0-9_-]{8,64}$/.test(stored) ? stored : uuid();
		if (key !== stored) sessionStorage.setItem(slot, key);
		return { key, received: () => {
			try { if (sessionStorage.getItem(slot) === key) sessionStorage.removeItem(slot); } catch { /* safe to recover */ }
		} };
	} catch {
		throw new Error('浏览器无法保存本次操作标识，未新建协作。请允许当前标签页存储后再试。');
	}
}

const pad = (n: number) => String(n).padStart(2, '0');
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** "10 月 12 日 周一 09:00" for a time in seconds. */
export const scheduleWhen = (seconds: number | null | undefined): string => {
	if (!seconds) return '';
	const d = new Date(seconds * 1000);
	return `${d.getMonth() + 1} 月 ${d.getDate()} 日 周${WEEKDAYS[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
