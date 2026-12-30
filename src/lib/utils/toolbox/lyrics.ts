// 歌词字幕: LRC / SRT / VTT into each other, with the whole time line moved.

export type Cue = { start: number; end: number | null; text: string };
export type LyricsFormat = 'lrc' | 'srt' | 'vtt' | 'txt';
export type Parsed = { format: LyricsFormat; cues: Cue[]; tags: string[] };

const LRC_TIME = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const SPAN =
	/^[ \t]*(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})[ \t]*-->[ \t]*(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/;

const fraction = (digits = '') => (digits ? Number(digits) / 10 ** digits.length : 0);
const seconds = (h = '0', m = '0', s = '0', f = '') =>
	Number(h) * 3600 + Number(m) * 60 + Number(s) + fraction(f);

const parseLrc = (text: string): Parsed => {
	const cues: Cue[] = [];
	const tags: string[] = [];
	let offset = 0;
	for (const line of text.split('\n')) {
		const tag = line.trim().match(/^\[([a-z#]+):(.*)\]$/i);
		if (tag) {
			// [offset:+500] means every line is sung 500 ms earlier
			if (tag[1].toLowerCase() === 'offset') offset = (Number(tag[2]) || 0) / 1000;
			else tags.push(line.trim());
			continue;
		}
		const times = [...line.matchAll(LRC_TIME)];
		if (!times.length) continue;
		// per-word times (<00:12.30>) belong to players that highlight words; the line keeps its own
		const words = line
			.replace(LRC_TIME, '')
			.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '')
			.trim();
		for (const [, m, s, f] of times) {
			cues.push({ start: seconds('0', m, s, f), end: null, text: words });
		}
	}
	for (const cue of cues) cue.start = Math.max(0, cue.start - offset);
	cues.sort((a, b) => a.start - b.start);
	return { format: 'lrc', cues, tags };
};

const parseSpans = (text: string, format: 'srt' | 'vtt'): Parsed => {
	const cues: Cue[] = [];
	const lines = text.split('\n');
	for (let i = 0; i < lines.length; i++) {
		const at = lines[i].match(SPAN);
		if (!at) continue;
		const words: string[] = [];
		while (i + 1 < lines.length && lines[i + 1].trim() && !SPAN.test(lines[i + 1])) {
			words.push(lines[++i].trim());
		}
		// no blank line before the next cue: its number was read as this one's last line
		if (i + 1 < lines.length && SPAN.test(lines[i + 1]) && /^\d+$/.test(words.at(-1) ?? ''))
			words.pop();
		cues.push({
			start: seconds(at[1], at[2], at[3], at[4]),
			end: seconds(at[5], at[6], at[7], at[8]),
			text: words.join('\n').replace(/<\/?[a-z][^>\n]*>|\{\\[^}\n]*\}/gi, '')
		});
	}
	return { format, cues, tags: [] };
};

export const parseLyrics = (raw: string): Parsed => {
	const text = raw.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
	if (/^WEBVTT/.test(text.trimStart())) return parseSpans(text, 'vtt');
	if (text.split('\n').some((line) => SPAN.test(line))) return parseSpans(text, 'srt');
	if (/^[ \t]*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/m.test(text)) return parseLrc(text);
	return {
		format: 'txt',
		tags: [],
		cues: text
			.split('\n')
			.filter((line) => line.trim())
			.map((line) => ({ start: 0, end: null, text: line.trim() }))
	};
};

/** Moves every line; what would start before zero starts at zero. */
export const shiftCues = (cues: Cue[], by: number): Cue[] =>
	cues.map((cue) => ({
		...cue,
		start: Math.max(0, cue.start + by),
		end: cue.end === null ? null : Math.max(0, cue.end + by)
	}));

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const clock = (at: number, mark: string) => {
	const ms = Math.round(at * 1000);
	return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${mark}${pad(ms % 1000, 3)}`;
};
export const lrcClock = (at: number) => {
	const cs = Math.round(at * 100);
	return `${pad(Math.floor(cs / 6000))}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
};

/** LRC has no end times: a line stays until the next one, at most 8 seconds (the last one, 5). */
const withEnds = (cues: Cue[]) =>
	cues.map((cue, i) => {
		if (cue.end !== null) return { ...cue, end: cue.end };
		const next = cues.slice(i + 1).find((one) => one.start > cue.start);
		return { ...cue, end: next ? Math.min(next.start, cue.start + 8) : cue.start + 5 };
	});

export const writeLyrics = (
	parsed: Pick<Parsed, 'cues' | 'tags'>,
	format: LyricsFormat
): string => {
	const { cues, tags } = parsed;
	if (format === 'txt') {
		return cues
			.map((cue) => cue.text)
			.filter(Boolean)
			.join('\n');
	}
	if (format === 'lrc') {
		return [
			...tags,
			...cues.map((cue) => `[${lrcClock(cue.start)}]${cue.text.replace(/\s*\n\s*/g, ' ')}`)
		].join('\n');
	}
	const mark = format === 'srt' ? ',' : '.';
	// an empty LRC line only ends the one before it
	const blocks = withEnds(cues)
		.filter((cue) => cue.text)
		.map(
			(cue, i) =>
				`${format === 'srt' ? `${i + 1}\n` : ''}${clock(cue.start, mark)} --> ${clock(cue.end, mark)}\n${cue.text}`
		);
	return (format === 'vtt' ? ['WEBVTT', ...blocks] : blocks).join('\n\n') + '\n';
};
