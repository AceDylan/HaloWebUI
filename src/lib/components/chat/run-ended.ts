import type { HermesBackgroundRun } from '$lib/apis/hermes';
import { pilotOf } from '$lib/components/orbit/pilots';
import { parseHermesRunNotice } from '$lib/utils/hermes';

export interface EndedRun {
	run: HermesBackgroundRun;
	/** it was the first one, so it may have been shown as the fight */
	big: boolean;
}

/** A round that goes on by itself (quota, 补充) has the id of the first with -a2, -a3 … */
const baseOf = (id: string) => id.replace(/-a\d+$/, '');

/** The run that left the list since `before`, unless another round of it is there already. */
export function endedRun(
	before: HermesBackgroundRun[],
	after: HermesBackgroundRun[],
	known: EndedRun | null
): EndedRun | null {
	const here = new Set(after.map((run) => baseOf(run.run_id)));
	const gone = before.findIndex((run) => pilotOf(run.agent) >= 0 && !here.has(baseOf(run.run_id)));
	if (gone >= 0) return { run: before[gone], big: gone === 0 };
	return known && here.has(baseOf(known.run.run_id)) ? null : known;
}

interface Said {
	id?: string;
	role?: string;
	content?: unknown;
	parentId?: string | null;
	timestamp?: number;
	done?: boolean;
}
export type Messages = { messages?: Record<string, Said>; currentId?: string | null } | null | undefined;

/** Its report, while that is the last message of the chat; null for one that was stopped, asks
 * something or waits for quota (they have cards of their own) and once anything was said after it. */
export function reportOf(history: Messages, run: HermesBackgroundRun): { id: string; at: number; won: boolean } | null {
	const message = history?.messages?.[history.currentId ?? ''];
	if (message?.role !== 'assistant' || message.done === false) return null;
	const notice = parseHermesRunNotice(history?.messages?.[message.parentId ?? '']);
	if (!notice || baseOf(notice.runId) !== baseOf(run.run_id)) return null;
	const won = notice.status === 'success';
	if (!won && (!notice.status || /^(?:question|stopped|quota)/.test(notice.status))) return null;
	return { id: message.id ?? history?.currentId ?? '', at: Number(message.timestamp) || Date.now() / 1000, won };
}
