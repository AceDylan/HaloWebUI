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

export const noteTime = (seconds: number) =>
	`${clockLabel(seconds)}.${Math.floor(seconds * 10) % 10}`;

export function revisionLines(
	notes: VideoReviewNote[],
	video: { name: string; fileId: string }
): string[] {
	return [...notes]
		.sort((a, b) => a.at - b.at)
		.map(
			(note) =>
				`- [ ] 视频「${video.name.replace(/[\r\n]+/g, ' ')}」 · ${noteTime(note.at)}（文件 ${video.fileId}）：${note.text.replace(/\n/g, '\n  ')}`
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
