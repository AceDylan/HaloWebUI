import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from '$lib/apis/response';

/** One thing out of a call; `line` is the place (from 1) of the line that says so, when it is known. */
export type CallNote = { text: string; line: number | null };
export type CallNotes = { agreed: CallNote[]; todo: CallNote[]; open: CallNote[] };

/** 通话录音带: one call of the background text model; nothing is kept on the server. */
export const getCallNotes = async (
	token: string,
	model: string,
	lines: readonly { role: 'user' | 'assistant'; text: string }[]
): Promise<CallNotes> =>
	parseJsonResponse<CallNotes>(
		await fetch(`${WEBUI_API_BASE_URL}/tasks/call_notes`, {
			method: 'POST',
			headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
			body: JSON.stringify({ model, lines: lines.map(({ role, text }) => ({ role, text })) })
		})
	);
