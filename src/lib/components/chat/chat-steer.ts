// 补充要求 (/steer): text sent into the Hermes run that is writing the reply on screen.
// /steer may answer after navigation, a branch switch, a natural finish or a new draft. The
// receipt belongs only to this visit, reply and run.
import { HermesSteerError, type steerHermesRun } from '$lib/apis/hermes';
import { isResponseStopped } from './chat-reply-stop';

type SteeredReply = {
	role?: string;
	done?: boolean;
	stopped?: boolean;
	stoppedByUser?: boolean;
	hermesRun?: { run_id?: string | null; active?: boolean; [key: string]: unknown } | null;
};
type ActiveRun = { chat_id?: string | null; message_id?: string | null; run_id?: string | null };
type Place = {
	chat: string;
	/** The signed-in account. */
	owner: string | undefined;
	/** Changes with every opened chat, also when the same one is opened again. */
	visit: number;
	replyId: string | null | undefined;
};
/** `revision` counts edits: a new draft can have the text and files of the one that was sent. */
type Draft = { text: string; files: unknown[]; revision: number };

/** The page as /steer needs it. Everything is read when it is used, never kept. */
export type SteerPage = {
	place: () => Place;
	reply: (id: string) => SteeredReply | null | undefined;
	activeRuns: () => ActiveRun[];
	draft: () => Draft;
	/** Rich text sends a paragraph break as one line break. */
	richText: () => boolean;
	/** The guidance went out: empty the text (attachments stay, /steer takes none). */
	clearDraft: () => void;
	commit: (reply: SteeredReply) => void;
	send: (...args: Parameters<typeof steerHermesRun>) => ReturnType<typeof steerHermesRun>;
	token: () => string;
	t: (key: string, options?: Record<string, unknown>) => string;
	toast: { success: (text: string) => unknown; error: (text: string) => unknown };
};

export const createSteer =
	(page: SteerPage) =>
	async (text: string, fromQueue: boolean): Promise<void> => {
		const from = page.place();
		const { chat, replyId } = from;
		const draft = page.draft();
		const draftFiles = [...draft.files];
		const submittedDraft =
			!fromQueue &&
			(text === draft.text || (page.richText() && text === draft.text.replaceAll('\n\n', '\n')));
		const runIdFor = (message: SteeredReply | null | undefined) =>
			message?.hermesRun?.run_id ??
			page.activeRuns().find((run) => run.chat_id === chat && run.message_id === replyId)?.run_id ??
			null;
		const runId = replyId ? runIdFor(page.reply(replyId)) : null;
		if (!chat || !replyId || typeof runId !== 'string' || !runId.trim()) {
			page.toast.error(page.t('Guidance not sent: waiting for the task ID. Your text is kept.'));
			return;
		}
		const originatingReply = () => {
			const now = page.place();
			if (
				now.chat !== chat ||
				now.owner !== from.owner ||
				now.visit !== from.visit ||
				now.replyId !== replyId
			)
				return null;
			const reply = page.reply(replyId);
			if (
				reply?.role !== 'assistant' ||
				reply.done ||
				reply.hermesRun?.active === false ||
				isResponseStopped(reply)
			)
				return null;
			return runIdFor(reply) === runId ? reply : null;
		};
		const draftUntouched = () => {
			const now = page.draft();
			return (
				now.revision === draft.revision &&
				now.text === draft.text &&
				now.files.length === draftFiles.length &&
				now.files.every((file, i) => file === draftFiles[i])
			);
		};

		try {
			const receipt = await page.send(page.token(), chat, replyId, runId, text);
			if (!originatingReply()) return;
			if (receipt?.accepted !== true || receipt.run_id !== runId) {
				throw new Error('Unexpected Hermes /steer receipt');
			}
			// Text-only guidance consumes no attachments (including failed ones).
			// A queued or external send can also differ from the visible composer.
			if (submittedDraft && draftUntouched()) page.clearDraft();
			page.toast.success(page.t('Guidance sent to the running task'));
		} catch (error) {
			const reply = originatingReply();
			// Errors carry no run ID. If the observed run changed, they cannot be
			// attributed to the reply now on screen, even when its ID is unchanged.
			if (!reply) return;
			if (error instanceof HermesSteerError && error.code === 'steer_target_changed') {
				page.toast.error(
					page.t(
						'Guidance not sent: the task changed. Your text is kept. Refresh the chat before sending again.'
					)
				);
				return;
			}
			// A timeout or malformed receipt does not prove that the run ended.
			if (error instanceof HermesSteerError && error.runEnded) {
				reply.hermesRun = { ...(reply.hermesRun ?? {}), active: false, reason: 'steer_rejected' };
				page.commit(reply);
				page.toast.error(
					page.t(
						'Guidance not delivered: the task is no longer taking input. Your text is kept; send it again to queue it as a new message.'
					)
				);
			} else {
				const detail = error instanceof HermesSteerError ? error.detail : String(error);
				page.toast.error(page.t('Guidance could not be sent: {{error}}', { error: detail }));
			}
		}
	};
