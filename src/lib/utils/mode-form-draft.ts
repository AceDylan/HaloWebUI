// This is an unsent form, not a task. Keep it in this tab and account; never auto-submit it.
import type { DiscussMode, DiscussSeat } from '$lib/apis/discussions';
import type { SeatDraft } from '$lib/components/discuss/model';
import type { HandoffFile, HandoffOrigin } from './handoff';

export type ModeForm = 'answer' | 'discuss';
type DiscussionOptions = {
	mode?: DiscussMode;
	rounds?: number;
	moderator?: string;
	autoMatch?: boolean;
	blind?: boolean;
	research?: boolean;
};
type RepeatLayout = DiscussionOptions & {
	seats: Pick<DiscussSeat, 'model' | 'role' | 'duty' | 'assist' | 'assistant'>[];
};
export type FormDraft = {
	question: string;
	background: string;
	origin: HandoffOrigin | null;
	files: HandoffFile[];
	missingFiles?: string[];
	options: DiscussionOptions & {
		seats?: SeatDraft[];
		localInspect?: boolean;
		/** 精答: the draft is a subject for 深度研究 */
		deep?: boolean;
		memory?: boolean;
		smart?: boolean;
		planner?: string;
		chosen?: { ref: string; name: string } | null;
	};
};
export const draftKey = (owner: string, mode: ModeForm) =>
	'halo.unsent.v1.' + encodeURIComponent(owner) + '.' + mode;
export function readFormDraft(owner: string, mode: ModeForm): FormDraft | null {
	if (!owner) return null;
	try {
		const d = JSON.parse(sessionStorage.getItem(draftKey(owner, mode)) || 'null');
		if (
			!d ||
			typeof d.question !== 'string' ||
			typeof d.background !== 'string' ||
			!Array.isArray(d.files) ||
			!d.options ||
			typeof d.options !== 'object'
		)
			return null;
		return {
			...d,
			files: d.files
				.filter(
					(f: HandoffFile) =>
						f &&
						typeof f.id === 'string' &&
						/^[\w-]{1,128}$/.test(f.id) &&
						typeof f.name === 'string' &&
						['file', 'image'].includes(f.type)
				)
				.slice(0, 4)
		};
	} catch {
		return null;
	}
}
export function writeFormDraft(owner: string, mode: ModeForm, draft: FormDraft | null) {
	if (!owner) return;
	try {
		const key = draftKey(owner, mode);
		const json = draft ? JSON.stringify(draft) : null;
		if (sessionStorage.getItem(key) === json) return;
		if (json === null) sessionStorage.removeItem(key);
		else sessionStorage.setItem(key, json);
	} catch {
		/* private browsing/storage full: editing and submission remain available */
	}
}

/** No personal text or attachments in the URL. A one-shot layout override, separate from unsent work. */
export function storeRepeatSeats(owner: string, id: string, value: RepeatLayout): boolean {
	if (!owner || !id) return false;
	try {
		sessionStorage.setItem(
			'halo.repeat-seats.' + encodeURIComponent(owner),
			JSON.stringify({ id, value })
		);
		return true;
	} catch {
		return false;
	}
}
export function takeRepeatSeats(owner: string, id: string | null): RepeatLayout | null {
	if (!owner || !id) return null;
	try {
		const key = 'halo.repeat-seats.' + encodeURIComponent(owner);
		const data = JSON.parse(sessionStorage.getItem(key) || 'null');
		if (!data || data.id !== id || !Array.isArray(data.value?.seats)) return null;
		sessionStorage.removeItem(key);
		return data.value;
	} catch {
		return null;
	}
}
