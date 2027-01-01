import { clockLabel } from './video-brief';

export type VideoReviewNote = { id: string; at: number; text: string };

/** Legacy v1 rows have no id. Give them stable keys without writing just to open the player.
 * The next successful mutation persists the ids for all rows, including identical old notes. */
export function readReviewNotes(raw: string | null): VideoReviewNote[] {
	const rows = JSON.parse(raw ?? '[]');
	if (!Array.isArray(rows)) throw new Error('invalid notes');
	const ids = new Set<string>();
	for (const row of rows) {
		if (typeof row?.id !== 'string' || !row.id) continue;
		if (ids.has(row.id)) throw new Error('duplicate note id');
		ids.add(row.id);
	}
	return rows.map((row, index) => {
		if (!row || !Number.isFinite(row.at) || row.at < 0 || typeof row.text !== 'string')
			throw new Error('invalid note');
		if (typeof row.id === 'string' && row.id) return row;
		let id = `legacy:${index}`;
		while (ids.has(id)) id += ':';
		ids.add(id);
		return { ...row, id };
	});
}

export const reviewNotesKey = (owner: string, video: { id: string; fileId: string }) =>
	`halo.videoStudio.notes.v1::${encodeURIComponent(owner)}::${encodeURIComponent(video.id)}::${encodeURIComponent(video.fileId)}`;

/** A place marked while the video went on, and never explained. */
export const UNSAID = '这里不对，看一下前后几秒';

export const noteTime = (seconds: number) =>
	`${clockLabel(seconds)}.${Math.floor(seconds * 10) % 10}`;

type Finding = { at: number; end: number; sure: boolean; text: string; version: string };

const findingSpan = (row: Finding) =>
	row.end - row.at >= 0.1 ? `${noteTime(row.at)}–${noteTime(row.end)}` : noteTime(row.at);

/** One 自动审片 finding as a line: 「竖版 0:12.5–0:16.0 画面静止：…」. */
export const findingLine = (row: Finding) =>
	[row.version, findingSpan(row), row.text].filter(Boolean).join(' ');

/** The ticked findings as the request for the next version (技能 video-studio「自动审片」). */
export const findingsRequest = (rows: Finding[], extra = '') =>
	[
		'自动审片发现的这些地方，按下面返工，只重做相关片段和衔接处，其他不动：',
		...rows.map((row) => `- ${findingLine(row)}`),
		...(extra.trim() ? [`补充要求：${extra.trim()}`] : [])
	].join('\n');

/** Findings that are not among the notes yet, as notes (jump to the time, edit, send back). */
export const findingNotes = (
	rows: Finding[],
	notes: VideoReviewNote[],
	newId: () => string
): VideoReviewNote[] =>
	rows
		.map((row) => ({
			at: row.at,
			text: `${row.sure ? '' : '（疑似）'}${row.end - row.at >= 0.1 ? `到 ${noteTime(row.end)}，` : ''}${row.version ? `${row.version}：` : ''}${row.text}`
		}))
		.filter((row) => !notes.some((note) => note.at === row.at && note.text === row.text))
		.map((row) => ({ id: newId(), ...row }));

export function revisionLines(
	notes: VideoReviewNote[],
	video: { name: string; fileId: string }
): string[] {
	return [...notes]
		.sort((a, b) => a.at - b.at)
		.map(
			(note) =>
				`- [ ] 视频「${video.name.replace(/[\r\n]+/g, ' ')}」 · ${noteTime(note.at)}（文件 ${video.fileId}）：${(note.text.trim() ? note.text : UNSAID).replace(/\n/g, '\n  ')}`
		);
}

/** Exact line boundaries (including multiline notes). Append only missing items, without
 * trimming or reformatting the user's draft, even for partially overlapping selections. */
export function appendRevisionLines(previous: string, entries: string[]): string {
	// Count complete checklist entries, not substrings: a one-line comment can also be
	// the first line of a different, longer note at the same instant.
	const occurrences = new Map<string, number>();
	const lines = previous.split('\n');
	for (let i = 0; i < lines.length; i++) {
		if (!lines[i].startsWith('- [ ] 视频「')) continue;
		let entry = lines[i];
		while (lines[i + 1]?.startsWith('  ')) entry += '\n' + lines[++i];
		occurrences.set(entry, (occurrences.get(entry) ?? 0) + 1);
	}
	const missing = entries.filter((entry) => {
		const count = occurrences.get(entry) ?? 0;
		if (!count) return true;
		occurrences.set(entry, count - 1);
		return false;
	});
	return missing.length ? [previous, missing.join('\n')].filter(Boolean).join('\n\n') : previous;
}
