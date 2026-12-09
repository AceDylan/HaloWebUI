// A stop is scoped to the replies on screen when pressed. Context reads on a
// reopened chat provide task IDs but no task→reply mapping; don't guess one.
export type StopNotice = 'sending' | 'unconfirmed' | null;
export function createChatStop(io: {
	scope: () => string;
	activeReplies: () => string[];
	isFinished: (id: string) => boolean;
	activeTasks: () => string[];
	cancel: (id: string) => Promise<unknown>;
	acknowledge: (messageId: string, stillCurrent: () => boolean) => Promise<void>;
	forgetTask: (id: string) => void;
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
		if (!finished) io.refresh();
		return finished;
	}
	function register(message: string, task: string) {
		align();
		if (io.isFinished(message)) return;
		messageByTask.set(task, message);
		// Stop pressed before the completion POST returned its task ID.
		if (replies.has(message)) void send(task).catch(() => io.refresh());
	}
	return { stop, register, reconcile };
}
