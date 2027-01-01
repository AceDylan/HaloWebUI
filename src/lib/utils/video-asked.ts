/** 上次让它改的: the message that asked for another version, back into the single places it named, so
 * that each can be held against the new one. */
import type { VideoAsked } from '$lib/apis/video-studio';
import { hash } from '$lib/components/orbit/rand';
import { noteTime, UNSAID } from './video-review-notes';

/** `at`: null when it was said without a time. */
export type AskedItem = { key: string; at: number | null; text: string };

const ITEMS_MAX = 40;
const CLOCK = String.raw`(\d{1,3}):([0-5]\d(?:\.\d)?)`;
/** One's own note: 「- [ ] 视频「片名」 · 0:12.5（文件 id）：字幕错」 */
const NOTE = new RegExp(String.raw`^- \[ \] 视频「.*?」 · ${CLOCK}（文件 [^）]*）：(.*)$`);
/** 自动审片's: 「- 竖版 0:12.5–0:16.0 画面静止：…」 */
const FOUND = new RegExp(String.raw`^- (.*?)${CLOCK}(?:–${CLOCK})? (.*)$`);
const LEAD = /^(?:自动审片发现的这些地方|我自己看出来的，也一起改)/;
const seconds = (minutes: string, rest: string) => Number(minutes) * 60 + Number(rest);

export function askedItems(asked: VideoAsked | null | undefined): AskedItem[] {
	const out: Omit<AskedItem, 'key'>[] = [];
	// a note may run over several lines: the rest are set in by two spaces
	let open: Omit<AskedItem, 'key'> | null = null;
	for (const raw of (asked?.text ?? '').split(/\r?\n/)) {
		if (open && raw.startsWith('  ')) {
			open.text += `\n${raw.slice(2)}`;
			continue;
		}
		open = null;
		const line = raw.trim();
		if (!line || LEAD.test(line)) continue;
		const note = NOTE.exec(line);
		const found = note ? null : FOUND.exec(line);
		if (note) out.push((open = { at: seconds(note[1], note[2]), text: note[3] }));
		else if (found) out.push((open = { at: seconds(found[2], found[3]), text: `${found[1].trim() ? `${found[1].trim()}：` : ''}${found[6]}` }));
		else out.push({ at: null, text: line.replace(/^补充要求：/, '').replace(/^(?:[-*]|\d+[.、)])\s*/, '') });
	}
	const seen = new Map<string, number>();
	return out.slice(0, ITEMS_MAX).map((item) => {
		const own = `${hash(`${item.at ?? ''}|${item.text}`).toString(36)}`;
		const again = seen.get(own) ?? 0;
		seen.set(own, again + 1);
		return { ...item, key: again ? `${own}-${again}` : own };
	});
}

/** What a place that is still wrong becomes: a note one can send back. */
export const stillWrong = (item: AskedItem) => `上次没改好：${item.text === UNSAID ? '还是不对' : item.text}`.slice(0, 1000);
export const askedTime = (item: AskedItem) => (item.at === null ? '' : noteTime(item.at));
