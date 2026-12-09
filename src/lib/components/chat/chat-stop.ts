// A stop is scoped to the replies on screen when pressed. Context reads on a
// reopened chat provide task IDs but no task→reply mapping; don't guess one.
export type StopNotice = 'sending' | 'unconfirmed' | null;
const SETTLE_AFTER_MS = 3000;
export function createChatStop(io: {
	scope: () => string;
	activeReplies: () => string[];
	isFinished: (id: string) => boolean;
	activeTasks: () => string[];
	cancel: (id: string) => Promise<unknown>;
	acknowledge: (messageId: string, stillCurrent: () => boolean) => Promise<void>;
	forgetTask: (id: string) => void;
	/** A reply of this page whose request has not come back with its task yet. */
	submitting: () => boolean;
	refresh: () => void;
	notice: (value: StopNotice) => void;
}) {
	let scope = '';
	let replies = new Set<string>();
	const messageByTask = new Map<string, string>();
	const unconfirmed = new Set<string>();
	const confirmed = new Set<string>();
	const busy = new Map<string, Promise<void>>();
	let batch = 0;
	let active = false;
	let pressedAt = 0;

	function align() {
		if (scope === io.scope()) return;
		scope = io.scope();
		batch++;
		active = false;
		replies.clear();
		messageByTask.clear();
		unconfirmed.clear();
		confirmed.clear();
		busy.clear();
		io.notice(null);
	}
	function reconcile() {
		align();
		for (const [id, message] of messageByTask) {
			if (io.isFinished(message)) {
				messageByTask.delete(id);
				unconfirmed.delete(id);
				io.forgetTask(id);
			}
		}
		if (!active) return;
		// Only a terminal message or a mapped, positive cancellation receipt
		// closes a reply. A missing ID in an active-task snapshot isn't proof.
		if (replies.size ? [...replies].every(io.isFinished) : !unconfirmed.size && !busy.size) {
			active = false;
			replies.clear();
			unconfirmed.clear();
			confirmed.clear();
			batch++;
			io.notice(null);
		} else {
			io.notice(busy.size ? 'sending' : 'unconfirmed');
		}
	}
	function send(id: string) {
		if (busy.has(id)) return busy.get(id)!;
		const epoch = batch;
		const current = () => epoch === batch && scope === io.scope();
		if (confirmed.has(id)) {
			// A context refresh may have reported the task first; now the POST has
			// also told us which reply the already-positive receipt belongs to.
			const message = messageByTask.get(id);
			return message && replies.has(message) && !io.isFinished(message)
				? io.acknowledge(message, current).finally(() => {
						if (current()) reconcile();
					})
				: Promise.resolve();
		}
		unconfirmed.add(id);
		const work: Promise<void> = Promise.resolve().then(async () => {
			try {
				if (!current()) return;
				const result = await io.cancel(id);
				if (!current() || (result as { status?: unknown } | null)?.status !== true) return;
				unconfirmed.delete(id);
				confirmed.add(id);
				io.forgetTask(id);
				const message = messageByTask.get(id);
				if (message && replies.has(message) && !io.isFinished(message)) {
					await io.acknowledge(message, current);
				}
			} catch {
				// Keep the ID after a failure or lost receipt for an explicit retry.
			} finally {
				if (busy.get(id) === work) busy.delete(id);
				if (current()) {
					reconcile();
					io.refresh();
				}
			}
		});
		busy.set(id, work);
		io.notice('sending');
		return work;
	}
	async function stop(): Promise<boolean> {
		align();
		const startScope = scope;
		const ids = io.activeReplies();
		if (!active) {
			if (!ids.length && !io.activeTasks().length) return true;
			active = true;
			pressedAt = Date.now();
			replies = new Set(ids);
		}
		const targets = new Set([
			...unconfirmed,
			...io.activeTasks(),
			...[...messageByTask].filter(([, message]) => replies.has(message)).map(([id]) => id)
		]);
		await Promise.all(
			[...targets]
				.filter((id) => !messageByTask.has(id) || replies.has(messageByTask.get(id)!))
				.map(send)
		);
		if (io.scope() !== startScope) return false;
		reconcile();
		const finished = !active;
		if (!finished) {
			io.refresh();
			const epoch = batch;
			setTimeout(() => {
				if (active && epoch === batch) io.refresh();
			}, SETTLE_AFTER_MS + 200);
		}
		return finished;
	}
	// The chat was just read from the server, which lists every task still generating for it.
	// None left, and no request of ours on its way to one: nothing is running, so the replies
	// nobody else will close (a stopped picture, a request that was lost) are closed here
	// instead of saying "may still be running" until the page is reloaded.
	async function settle(serverTasks: string[]) {
		reconcile();
		if (!active || serverTasks.length || busy.size || io.submitting()) return;
		// Another device may have sent the reply a moment ago and its task not be listed yet.
		if (!confirmed.size && Date.now() - pressedAt < SETTLE_AFTER_MS) return;
		const epoch = batch;
		const current = () => epoch === batch && scope === io.scope();
		for (const id of [...replies]) {
			if (current() && !io.isFinished(id)) await io.acknowledge(id, current);
		}
		if (!current()) return;
		unconfirmed.clear();
		reconcile();
	}
	function register(message: string, task: string) {
		align();
		if (io.isFinished(message)) return;
		messageByTask.set(task, message);
		// Stop pressed before the completion POST returned its task ID.
		if (replies.has(message)) void send(task).catch(() => io.refresh());
	}
	return { stop, register, reconcile, settle };
}
