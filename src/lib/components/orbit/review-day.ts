/** 审一部视频, one of 今日三件事 on some days: a finished video watched in the player. */
import { get } from 'svelte/store';
import { getVideoPage } from '$lib/apis/video-studio';
import { giveVideoDay, giveWaiting, mayWait, missionDone, missionMark, missionsNow, takesVideo, videoSlot, waitingToday } from './orbit';
import { mark, marked } from './perk';
import { dayKey } from './rand';
import { addToday, change, closeSave, openSave, save, today } from './save';
import { todayCounts } from './today';

const DAYS = 7;
const LOOK = 12;

/** Watched to the end, or through 找茬: each video once. */
export async function noteReviewed(owner: string, fileId: string) {
	await openSave(owner);
	try {
		if (marked(get(save), 'seen', fileId)) return;
		change((s) => {
			mark(s, 'seen', fileId);
			addToday(s, 'vid');
		});
	} finally {
		closeSave(owner);
	}
}

/** A video of the last days nobody has watched yet; false as well when it cannot be told. */
async function unseenVideo(): Promise<boolean> {
	try {
		const { items } = await getVideoPage(localStorage.token, { limit: LOOK });
		const since = Date.now() / 1000 - DAYS * 86400;
		return items.some((video) => (video.createdAt > 1e11 ? video.createdAt / 1000 : video.createdAt) >= since && !marked(get(save), 'seen', video.fileId));
	} catch {
		return false;
	}
}

let askedAt = 0;
const AGAIN = 10 * 60_000;
/** Puts what really waits today into the first of the three. Asked for lightly, one source after the
 * other, and no more once it is settled for the day. */
export async function offerWaiting(tasks: boolean) {
	const day = dayKey();
	const settled = () => !mayWait(get(save), day) || missionDone(get(save), missionsNow(get(save), day, tasks)[0], get(todayCounts));
	if (settled() || Date.now() - askedAt < AGAIN) return;
	askedAt = Date.now();
	const { firstWaiting } = await import('./errands');
	const kind = await firstWaiting(tasks);
	if (!kind || settled() || dayKey() !== day) return;
	change((s) => giveWaiting(s, kind));
}

/** On a day for it, 审一部视频 takes its place when a video waits and the other thing is not done yet. */
export async function offerVideoDay(tasks: boolean) {
	const day = dayKey();
	const slot = videoSlot(day);
	const settled = () => {
		const now = get(save);
		if (slot === null || takesVideo(now, day) || today(now, missionMark(slot)) || (slot === 0 && waitingToday(now, day))) return true;
		return missionDone(now, missionsNow(now, day, tasks)[slot], get(todayCounts));
	};
	if (settled() || !(await unseenVideo()) || settled() || dayKey() !== day) return;
	change(giveVideoDay);
}
