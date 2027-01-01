/** 时间码批注 on every device: a video's notes are kept on this device at once, and merged with the
 * server's (backend utils/video_notes.py, the same rules): the later edit of a note wins, and a
 * deleted one stays deleted. Nothing waits for the network: offline they stay here until it is back. */
import { getVideoNotes, putVideoNotes, type LibraryVideo, type VideoNotesState } from '$lib/apis/video-studio';
import { hash } from '$lib/components/orbit/rand';
import { readReviewNotes, reviewNotesKey, type VideoReviewNote } from './video-review-notes';

export type { VideoNotesState };
type Row = VideoNotesState['rows'][number];

const ROWS_MAX = 200;
const GONE_MAX = 300;
const CHECKED_MAX = 200;
const TEXT_MAX = 1000;
export const emptyNotes = (): VideoNotesState => ({ rows: [], gone: {}, checked: {} });

const latest = <T>(rows: Record<string, T>, keep: number, at: (row: T) => number): Record<string, T> =>
	Object.fromEntries(
		Object.entries(rows)
			.sort(([a, x], [b, y]) => at(x) - at(y) || (a < b ? -1 : 1))
			.slice(-keep)
	);
const newer = (a: Row, b: Row) => a.t - b.t || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0) || a.at - b.at;

export function mergeNotes(a: VideoNotesState, b: VideoNotesState): VideoNotesState {
	const gone = { ...a.gone };
	for (const [id, at] of Object.entries(b.gone)) gone[id] = Math.max(at, gone[id] ?? 0);
	let rows: Record<string, Row> = {};
	for (const row of [...a.rows, ...b.rows]) if (!rows[row.id] || newer(row, rows[row.id]) > 0) rows[row.id] = row;
	rows = Object.fromEntries(Object.entries(rows).filter(([id, row]) => (gone[id] ?? -1) < row.t));
	const checked = { ...a.checked };
	for (const [key, row] of Object.entries(b.checked)) {
		const kept = checked[key];
		if (!kept || row.t > kept.t || (row.t === kept.t && row.ok && !kept.ok)) checked[key] = row;
	}
	return {
		rows: Object.values(latest(rows, ROWS_MAX, (row) => row.t)).sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : 1)),
		gone: latest(Object.fromEntries(Object.entries(gone).filter(([id]) => !rows[id])), GONE_MAX, (at) => at),
		checked: latest(checked, CHECKED_MAX, (row) => row.t)
	};
}

const flat = (state: VideoNotesState) => {
	const byKey = (rows: Record<string, unknown>) => Object.entries(rows).sort(([a], [b]) => (a < b ? -1 : 1));
	return JSON.stringify([
		[...state.rows].sort((a, b) => (a.id < b.id ? -1 : 1)).map((row) => [row.id, row.at, row.text, row.t]),
		byKey(state.gone),
		byKey(state.checked).map(([key, row]) => [key, (row as { ok: boolean }).ok, (row as { t: number }).t])
	]);
};
export const sameNotes = (a: VideoNotesState, b: VideoNotesState) => flat(a) === flat(b);

/** What is the same in both takes the server's time: it does not let a clock that runs ahead win. */
const settle = (mine: VideoNotesState, kept: VideoNotesState): VideoNotesState => {
	const rows = new Map(kept.rows.map((row) => [row.id, row]));
	return {
		rows: mine.rows.map((row) => {
			const other = rows.get(row.id);
			return other && other.text === row.text && other.at === row.at ? other : row;
		}),
		gone: Object.fromEntries(Object.entries(mine.gone).map(([id, at]) => [id, kept.gone[id] ?? at])),
		checked: Object.fromEntries(Object.entries(mine.checked).map(([key, row]) => [key, kept.checked[key]?.ok === row.ok ? kept.checked[key] : row]))
	};
};

// ---- one change, to be used inside `edit` ---------------------------------------------------------

export function putNote(state: VideoNotesState, note: VideoReviewNote, now = Date.now()): VideoNotesState {
	const old = state.rows.find((row) => row.id === note.id);
	const row = { id: note.id, at: note.at, text: note.text.slice(0, TEXT_MAX), t: Math.max(now, (old?.t ?? 0) + 1, (state.gone[note.id] ?? 0) + 1) };
	const gone = { ...state.gone };
	delete gone[note.id];
	return { ...state, gone, rows: old ? state.rows.map((one) => (one.id === note.id ? row : one)) : [...state.rows, row] };
}
export function dropNote(state: VideoNotesState, id: string, now = Date.now()): VideoNotesState {
	const old = state.rows.find((row) => row.id === id);
	if (!old) return state;
	return { ...state, rows: state.rows.filter((row) => row.id !== id), gone: { ...state.gone, [id]: Math.max(now, old.t) } };
}
/** Only what changed between two lists of one's own, so that what came from elsewhere meanwhile stays. */
export function putChanges(state: VideoNotesState, before: VideoReviewNote[], after: VideoReviewNote[], now = Date.now()): VideoNotesState {
	let next = state;
	for (const note of before) if (!after.some((one) => one.id === note.id)) next = dropNote(next, note.id, now);
	for (const note of after) {
		const old = before.find((one) => one.id === note.id);
		if (!old || old.at !== note.at || old.text !== note.text) next = putNote(next, note, now);
	}
	return next;
}

// ---- on this device -------------------------------------------------------------------------------

const sideKey = (owner: string, video: { id: string; fileId: string }) => reviewNotesKey(owner, video).replace('.notes.v1::', '.notes-side.v1::');
const stamps = (raw: unknown) =>
	Object.fromEntries(Object.entries(raw && typeof raw === 'object' ? raw : {}).filter(([, at]) => Number.isFinite(at))) as Record<string, number>;

/** Throws when what is kept cannot be read: it is then left as it is. */
export function readNotes(owner: string, video: { id: string; fileId: string }): VideoNotesState {
	const used = new Map<string, number>();
	const rows = readReviewNotes(localStorage.getItem(reviewNotesKey(owner, video))).map((note) => {
		const t = Number((note as Partial<Row>).t) || 0;
		if (!note.id.startsWith('legacy:')) return { id: note.id, at: note.at, text: note.text, t };
		// written before notes had ids: the same one on every device that holds a copy of it
		const own = `old-${hash(`${note.at}|${note.text}`).toString(36)}`;
		const again = used.get(own) ?? 0;
		used.set(own, again + 1);
		return { id: again ? `${own}-${again}` : own, at: note.at, text: note.text, t };
	});
	let side: { gone?: unknown; checked?: unknown } = {};
	try {
		side = JSON.parse(localStorage.getItem(sideKey(owner, video)) ?? '{}') ?? {};
	} catch {
		// only what was deleted or checked; the notes themselves are above
	}
	const checked = Object.entries((side.checked ?? {}) as VideoNotesState['checked']).filter(([, row]) => typeof row?.ok === 'boolean');
	return { rows, gone: stamps(side.gone), checked: Object.fromEntries(checked) };
}
function writeNotes(owner: string, video: { id: string; fileId: string }, state: VideoNotesState) {
	localStorage.setItem(reviewNotesKey(owner, video), JSON.stringify(state.rows));
	const { gone, checked } = state;
	if (Object.keys(gone).length + Object.keys(checked).length) localStorage.setItem(sideKey(owner, video), JSON.stringify({ gone, checked }));
}

/** `saving`: not known to be on the server yet · `saved` · `offline`: it could not be reached, tried
 * again when the network or the page comes back · `here`: the server does not know this video. */
export type NotesWhere = 'saving' | 'saved' | 'offline' | 'here';
const SEND_AFTER_MS = 500;

/** The notes of one video while it is open. `show` is called with every change, one's own included. */
export function shareNotes(owner: string, video: Pick<LibraryVideo, 'id' | 'fileId'>, show: (state: VideoNotesState, where: NotesWhere) => void) {
	let where: NotesWhere = 'saving';
	let timer: ReturnType<typeof setTimeout> | undefined;
	let busy = false;
	let again = false;
	let closed = false;
	const read = () => readNotes(owner, video);
	const tell = (state: VideoNotesState) => {
		if (!closed) show(state, where);
	};

	async function sync(first = false) {
		clearTimeout(timer);
		timer = undefined;
		if (where === 'here' || !owner) return;
		if (busy) {
			again = true;
			return;
		}
		busy = true;
		try {
			do {
				again = false;
				let kept = first ? await getVideoNotes(localStorage.token, video.id) : await putVideoNotes(localStorage.token, video.id, read());
				first = false;
				const whole = () => mergeNotes(settle(read(), kept), kept);
				let all = whole();
				if (!sameNotes(all, kept)) {
					kept = await putVideoNotes(localStorage.token, video.id, all);
					all = whole();
				}
				if (!sameNotes(all, read())) writeNotes(owner, video, all);
				where = again || !sameNotes(all, kept) ? 'saving' : 'saved';
				tell(all);
			} while (again);
		} catch (error) {
			where = (error as { status?: number } | null)?.status === 404 ? 'here' : 'offline';
			try {
				tell(read());
			} catch {
				// unreadable on this device: left alone
			}
		} finally {
			busy = false;
		}
	}
	const back = () => {
		if (!document.hidden) void sync(true);
	};
	window.addEventListener('online', back);
	document.addEventListener('visibilitychange', back);

	return {
		read,
		/** Reads, changes and writes in one go; throws when this device cannot keep it. */
		edit(change: (state: VideoNotesState) => VideoNotesState) {
			const next = change(read());
			writeNotes(owner, video, next);
			if (where === 'saved') where = 'saving';
			tell(next);
			clearTimeout(timer);
			timer = setTimeout(() => void sync(), SEND_AFTER_MS);
			return next;
		},
		sync,
		close() {
			window.removeEventListener('online', back);
			document.removeEventListener('visibilitychange', back);
			if (timer) void sync();
			closed = true;
		}
	};
}
