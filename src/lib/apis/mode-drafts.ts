import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from './response';
import type { FormDraft, ModeForm } from '$lib/utils/mode-form-draft';

export type SavedDraft = { revision: string; draft: FormDraft; missing_files: string[] };
const path = (mode: ModeForm) => WEBUI_API_BASE_URL + '/mode-drafts/' + mode;
const headers = (token: string) => ({ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' });

export const getDraft = async (token: string, mode: ModeForm) =>
	parseJsonResponse<SavedDraft | null>(await fetch(path(mode), { headers: headers(token), cache: 'no-store' }));

export const saveDraft = async (token: string, mode: ModeForm, draft: FormDraft, revision: string | null) =>
	parseJsonResponse<SavedDraft>(await fetch(path(mode), {
		method: 'PUT', headers: headers(token), body: JSON.stringify({ draft, expected_revision: revision })
	}));

export const forgetDraft = async (token: string, mode: ModeForm, revision: string) =>
	parseJsonResponse<boolean>(await fetch(path(mode) + '?revision=' + encodeURIComponent(revision), {
		method: 'DELETE', headers: headers(token)
	}));
