/** What was really done today (or this week), as the start of a 日志 entry: background tasks with how
 * long they took, and the 精答 / 讨论 / 协作 / 视频 that ended. The journal page and 星港 both read it. */
import { getRunnerVoyages, getTaskInbox, type TaskInboxItem } from '$lib/apis/hermes';
import { pilotOf } from '$lib/components/orbit/pilots';

export type DoneThing = {
	id: string;
	title: string;
	/** s */
	at: number;
	minutes: number;
	/** who or what did it */
	by: string;
	href: string;
};
const KINDS: Record<TaskInboxItem['kind'], string> = {
	hermes: 'Hermes',
	runner: '后台任务',
	team: '协作',
	answer: '精答',
	discuss: '讨论',
	video: '视频',
	auto: '自动',
	chat: '对话',
	image: '生图',
	session: 'Hermes'
};
const PILOTS = ['Claude', 'Codex', 'AGY'];
const MOST = 40;

export const startOfDay = (back = 0, now = new Date()) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime() / 1000;
/** From Monday on: on a Monday that is today alone. */
export const startOfWeek = (now = new Date()) => startOfDay((now.getDay() + 6) % 7, now);

/** Since then, the oldest first. Throws only when neither source could be read. */
export async function doneThings(token: string, since: number): Promise<DoneThing[]> {
	const [fleet, inbox] = await Promise.allSettled([getRunnerVoyages(token), getTaskInbox(token, 7)]);
	if (fleet.status === 'rejected' && inbox.status === 'rejected') throw inbox.reason;
	const out = new Map<string, DoneThing>();
	if (inbox.status === 'fulfilled')
		for (const item of inbox.value.ended) {
			if (item.status !== 'done' || item.timestamp < since || !item.title.trim()) continue;
			out.set(item.run_id || item.id, {
				id: item.run_id || item.id,
				title: item.title.trim(),
				at: item.timestamp,
				minutes: Math.round((item.duration_s ?? 0) / 60),
				by: item.kind === 'runner' && item.agent ? (PILOTS[pilotOf(item.agent)] ?? KINDS.runner) : KINDS[item.kind],
				href: item.href || (item.session_id ? `/c/${encodeURIComponent(item.session_id)}` : '')
			});
		}
	if (fleet.status === 'fulfilled')
		for (const one of fleet.value.voyages) {
			if (one.at < since || !one.title?.trim()) continue;
			const known = out.get(one.run ?? one.id) ?? out.get(one.id);
			if (known) {
				known.minutes ||= Math.round((one.duration_s ?? 0) / 60);
				continue;
			}
			out.set(one.id, { id: one.id, title: one.title.trim(), at: one.at, minutes: Math.round((one.duration_s ?? 0) / 60), by: PILOTS[pilotOf(one.agent)] ?? KINDS.runner, href: '' });
		}
	return [...out.values()].sort((a, b) => a.at - b.at).slice(-MOST);
}

const line = (one: DoneThing, note = '') => `- ${one.title.replace(/\s+/g, ' ')}（${[one.by, one.minutes ? `${one.minutes} 分钟` : ''].filter(Boolean).join('，')}）${note.trim() ? `：${note.trim()}` : ''}`;
const dayName = (at: number) => {
	const d = new Date(at * 1000);
	return `${d.getMonth() + 1}月${d.getDate()}日 周${'日一二三四五六'[d.getDay()]}`;
};

/** The chosen ones as the text of an entry; by days when it is a week's. */
export function doneText(things: readonly DoneThing[], notes: Record<string, string> = {}, week = false): string {
	if (!things.length) return '';
	if (!week) return ['## 今天做过的事', '', ...things.map((one) => line(one, notes[one.id]))].join('\n');
	const days = new Map<string, string[]>();
	for (const one of things) {
		const day = dayName(one.at);
		days.set(day, [...(days.get(day) ?? []), line(one, notes[one.id])]);
	}
	return ['## 这周做过的事', ...[...days].flatMap(([day, lines]) => ['', `### ${day}`, '', ...lines])].join('\n');
}

// ---- from 星港 to the journal page ----
const KEY = 'halo.journal.add';
const TTL = 10 * 60_000;
/** Left for the journal page, which puts it behind what is already in the draft. */
export function leaveForJournal(owner: string, text: string): boolean {
	try {
		sessionStorage.setItem(KEY, JSON.stringify({ owner, text, at: Date.now() }));
		return true;
	} catch {
		return false;
	}
}
export function takeForJournal(owner: string): string {
	try {
		const kept = JSON.parse(sessionStorage.getItem(KEY) || 'null');
		sessionStorage.removeItem(KEY);
		return kept?.owner === owner && typeof kept.text === 'string' && Date.now() - kept.at < TTL ? kept.text : '';
	} catch {
		return '';
	}
}
