// A workbench generation that outlives a dropped connection.
//
// A phone that locks its screen or switches apps while an image is being made
// (60–150 s through cch) loses the connection. The page then showed "Server
// connection failed" although the server went on and made the image, and the
// browser sometimes re-sent the POST by itself, so one picture cost two
// upstream generations. Each run now carries an id (`client_request_id`): the
// server runs an id once and hands a repeat the same result
// (routers/images.py `_run_image_generation_once`). The workbench keeps the
// unfinished run here, asks again with the same id when the connection is
// lost, and picks the run up again if the page itself was reloaded.

// V1 did not record an owner: never read or migrate that payload into the signed-in account.
export const pendingImageRunKey = (ownerId: string) =>
	`workspace:image-studio:pending-run:v2:${encodeURIComponent(ownerId)}`;

// Keep in sync with _IMAGE_RUN_KEEP_SECONDS in backend/open_webui/routers/images.py.
export const PENDING_RUN_MAX_AGE_MS = 30 * 60 * 1000;

// What imageGenerations throws when no HTTP response arrived at all.
export const CONNECTION_LOST = 'Server connection failed';
export const RECEIPT_UNKNOWN = Symbol('image-receipt-unknown');
// The server has kept every run since before this one began and never saw it: the request was
// lost on the way, so sending it again (same id) cannot draw a second picture.
export const RECEIPT_ABSENT = Symbol('image-receipt-absent');
const ABSENT_MARGIN_MS = 5000;
export const receiptAbsent = (coversSeconds: unknown, startedAt: number, now = Date.now()) =>
	typeof coversSeconds === 'number' && now >= startedAt && coversSeconds * 1000 > now - startedAt + ABSENT_MARGIN_MS;

export type PendingImageRun<P, R> = {
	ownerId: string;
	id: string;
	startedAt: number;
	// An explicitly unconfirmed outcome survives the normal auto-resume window until dismissed.
	unconfirmed?: boolean;
	// The original request body, retained for a new explicit retry after a confirmed failure.
	payload: P;
	// What the gallery and history entries are written from.
	record: R;
	// One model's run of a 对比 (utils/image-compare.ts): its group, its place in the row, and
	// what the row says about how its frame was asked (Gemini without that ratio …).
	group?: { id: string; slot: number; note?: string };
};

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const newImageRunId = (): string =>
	globalThis.crypto?.randomUUID?.() ??
	`${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export const savePendingImageRun = <P, R>(storage: KeyValueStorage, run: PendingImageRun<P, R>) => {
	try {
		if (run.ownerId) storage.setItem(pendingImageRunKey(run.ownerId), JSON.stringify(run));
	} catch {
		// Full or blocked storage: the run still works, it just cannot be resumed after a reload.
	}
};

/** A stored receipt this account may still pick up: its own, well formed, not expired. */
export const isResumableImageRun = (
	run: unknown,
	ownerId: string,
	now: number = Date.now()
): run is PendingImageRun<{ client_request_id?: string }, unknown> => {
	const r = run as Partial<PendingImageRun<{ client_request_id?: string }, unknown>> | null;
	return Boolean(
		r &&
			ownerId &&
			r.ownerId === ownerId &&
			typeof r.id === 'string' &&
			r.id &&
			typeof r.startedAt === 'number' &&
			r.payload &&
			r.record &&
			r.payload.client_request_id === r.id &&
			0 <= now - r.startedAt &&
			(r.unconfirmed === true || now - r.startedAt < PENDING_RUN_MAX_AGE_MS)
	);
};

export const readPendingImageRun = <P, R>(
	storage: KeyValueStorage,
	ownerId: string,
	now: number = Date.now()
): PendingImageRun<P, R> | null => {
	try {
		if (!ownerId) return null;
		const key = pendingImageRunKey(ownerId);
		const run = JSON.parse(storage.getItem(key) || 'null');
		if (isResumableImageRun(run, ownerId, now)) return run as PendingImageRun<P, R>;
		if (run) storage.removeItem(key);
	} catch {
		// Unreadable: nothing to resume.
	}
	return null;
};

// Only the run that finished is removed: a newer one started meanwhile stays.
export const clearPendingImageRun = (storage: KeyValueStorage, ownerId: string, id: string) => {
	try {
		const key = pendingImageRunKey(ownerId);
		const raw = storage.getItem(key);
		if (raw && JSON.parse(raw)?.id === id) storage.removeItem(key);
	} catch {
		// Nothing to clear.
	}
};

// Runs this page is still waiting for, and by how many mounts. The workbench opened again mid-run
// (left for a chat and come back) joins the run the first workbench still waits for, as a second
// tab would: the server answers both from the one run (client_request_id) and files it once (by
// run id). Only that second mount speaks: the first, gone, stays quiet (isImageRunHandedOver).
const runsInFlight = new Map<string, number>();
const handedOver = new Set<string>();

const flightKey = (ownerId: string, id: string) => JSON.stringify([ownerId, id]);
export const isImageRunInFlight = (ownerId: string, id: string) => runsInFlight.has(flightKey(ownerId, id));
/** Another mount took this run up while it was in flight. */
export const isImageRunHandedOver = (ownerId: string, id: string) => handedOver.has(flightKey(ownerId, id));

export const trackImageRun = async <T>(ownerId: string, id: string, work: () => Promise<T>): Promise<T> => {
	const key = flightKey(ownerId, id);
	const waiting = runsInFlight.get(key) ?? 0;
	if (waiting) handedOver.add(key);
	runsInFlight.set(key, waiting + 1);
	try {
		return await work();
	} finally {
		const left = (runsInFlight.get(key) ?? 1) - 1;
		if (left > 0) runsInFlight.set(key, left);
		else {
			runsInFlight.delete(key);
			handedOver.delete(key);
		}
	}
};

// Resolves once the page is in the foreground again: a locked phone cannot reconnect.
const pageVisible = () =>
	new Promise<void>((resolve) => {
		if (typeof document === 'undefined' || !document.hidden) return resolve();
		const onChange = () => {
			if (document.hidden) return;
			document.removeEventListener('visibilitychange', onChange);
			resolve();
		};
		document.addEventListener('visibilitychange', onChange);
	});

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// One initial attempt and bounded reconnects; the caller uses a read-only receipt lookup
// after the first attempt. A confirmed result (including a job error) ends the loop.
export const sendSurvivingDisconnects = async <T>(
	send: (attempt: number) => Promise<T>,
	{
		attempts = 5,
		waitBeforeRetry = async (attempt: number) => {
			await pageVisible();
			await pause(1500 * attempt);
		}
	}: { attempts?: number; waitBeforeRetry?: (attempt: number) => Promise<void> } = {}
): Promise<T> => {
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await send(attempt);
		} catch (error) {
			if (error !== CONNECTION_LOST || attempt >= attempts) throw error;
			await waitBeforeRetry(attempt);
		}
	}
};

/**
 * One run's answer: a fresh run POSTs once; a resumed one (and every reconnect) reads its receipt
 * first, and POSTs again (same id) only when the server proves the request never arrived.
 * `check` throws when the page's account changed meanwhile.
 */
export const requestImageRun = <T>({
	resume,
	join,
	send,
	check,
	waitBeforeRetry
}: {
	resume: boolean;
	join: () => Promise<T>;
	send: () => Promise<T>;
	check: () => void;
	waitBeforeRetry?: (attempt: number) => Promise<void>;
}): Promise<T> =>
	sendSurvivingDisconnects(
		async (attempt) => {
			check();
			if (resume || attempt > 1) {
				try {
					return await join();
				} catch (error) {
					if (error !== RECEIPT_ABSENT) throw error;
					check();
				}
			}
			return send();
		},
		waitBeforeRetry ? { waitBeforeRetry } : {}
	);
