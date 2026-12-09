import type { VideoStartForm } from '$lib/apis/video-studio';
import sha256 from 'js-sha256';

/** One unresolved launch per signed-in account in this tab. Only the approved POST body
 * is retained, never a token, File, blob URL, upstream response, or another draft's text. */
export type VideoSubmission = {
	v: 1;
	phase: 'prep' | 'submit';
	form: VideoStartForm;
	draftHash: string;
};
export const submissionKey = (owner: string) => 'halo.videoStudio.submission.v1::' + owner;
export const draftHash = (draft: string | null) => draft ? sha256(draft) : '';
export const readSubmission = (owner: string): VideoSubmission | null => {
	const raw = sessionStorage.getItem(submissionKey(owner));
	if (!raw) return null;
	const entry = JSON.parse(raw);
	const f = entry?.form;
	if (entry.v !== 1 || !['prep', 'submit'].includes(entry.phase) ||
		typeof f?.client_key !== 'string' || !/^[\w-]{1,64}$/.test(f.client_key) ||
		typeof f?.brief !== 'string' || !f.brief || typeof f.idea !== 'string' ||
		typeof f.maker !== 'string' || (f.idea_note != null && typeof f.idea_note !== 'string') ||
		!Array.isArray(f.files) || !f.files.every((a: { id?: unknown; name?: unknown; type?: unknown } | null) => typeof a?.id === 'string' &&
			typeof a?.name === 'string' && typeof a?.type === 'string') || typeof entry.draftHash !== 'string') {
		throw new Error('无效的本地提交记录');
	}
	return entry;
};

/** Only promote/remove the exact phase we created. A late response from an old page
 * must not modify a submission made after an explicit "another version". */
export const replaceSubmission = (owner: string, old: VideoSubmission | null, next: VideoSubmission | null) => {
	const current = readSubmission(owner);
	if (current?.form.client_key !== old?.form.client_key || current?.phase !== old?.phase) return false;
	if (next) sessionStorage.setItem(submissionKey(owner), JSON.stringify(next));
	else sessionStorage.removeItem(submissionKey(owner));
	return true;
};
