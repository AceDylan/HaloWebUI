/** In-place command approval bridge while 星港 (<dialog class="port">) is open.
 *
 * A <dialog> opened with showModal() sits in the browser Top Layer above every z-index, so
 * Chat.svelte's HermesApprovalDialog (mounted on document.body) would be completely hidden behind
 * 星港. Claiming the socket callback here lets the user inspect and answer the approval right
 * inside 星港 without closing an in-progress game, reusing the exact existing socket protocol and
 * backend authorization without adding any new endpoint.
 */
import { get, writable } from 'svelte/store';
import type { HermesApprovalRequest } from '$lib/utils/hermes';

export interface PendingOrbitApproval {
	chatId: string;
	request: HermesApprovalRequest;
	cb: (choice: string | null) => void;
	/** true when the user temporarily minimized the sheet to check the game screen */
	minimized: boolean;
}

/** Whether Panel.svelte (<dialog class="port">) is currently mounted and open. */
export const orbitPanelOpen = writable<boolean>(false);

/** Live command approval currently held inside 星港. */
export const orbitApproval = writable<PendingOrbitApproval | null>(null);

/**
 * Offer a `hermes:approval` socket callback to 星港.
 * Returns true if 星港 claimed it (whether showing it now or declining a second concurrent request
 * so the backend retries in 2s); returns false when 星港 is closed so the normal chat flow runs.
 */
export function offerOrbitApproval(
	chatId: string,
	request: HermesApprovalRequest | null | undefined,
	cb: (choice: string | null) => void
): boolean {
	if (!get(orbitPanelOpen)) return false;
	const requestId = String(request?.request_id ?? '').trim();
	if (!requestId || !request) return false;

	const current = get(orbitApproval);
	if (current && current.request.request_id !== requestId) {
		// Another approval is already on screen: politely decline this one so the backend retries in 2s
		// once the user finishes the first one.
		try {
			cb(null);
		} catch {
			// Ignore disconnected callback errors.
		}
		return true;
	}

	// Same request re-asked by the backend: refresh the callback and payload, keep minimized state.
	orbitApproval.set({
		chatId: String(chatId || request.chat_id || ''),
		request,
		cb,
		minimized: current?.request.request_id === requestId ? current.minimized : false
	});
	return true;
}

/** Clear the held approval when answered elsewhere or timed out on the server. */
export function resolveOrbitApproval(requestId?: string | null, runId?: string | null): void {
	const current = get(orbitApproval);
	if (!current) return;
	if (requestId && current.request.request_id !== requestId) return;
	if (runId && current.request.run_id && current.request.run_id !== runId) return;
	orbitApproval.set(null);
}

/** Submit the user's explicit choice (once / session / always / deny) back over the socket callback. */
export function answerOrbitApproval(choice: string): boolean {
	const current = get(orbitApproval);
	if (!current) return false;
	orbitApproval.set(null);
	try {
		current.cb(choice);
	} catch {
		return false;
	}
	return true;
}

/** Release the held approval unanswered (e.g. closing 星港 or jumping to the chat) so the backend
 * re-asks in 2 seconds on the chat page instead of holding until timeout. */
export function releaseOrbitApproval(): void {
	const current = get(orbitApproval);
	if (!current) return;
	orbitApproval.set(null);
	try {
		current.cb(null);
	} catch {
		// Ignore callback failures on teardown.
	}
}

export function setOrbitApprovalMinimized(minimized: boolean): void {
	orbitApproval.update((cur) => (cur ? { ...cur, minimized } : null));
}
