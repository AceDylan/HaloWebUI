/**
 * Strip non-spoken blocks (thinking, tool calls, typed details, comments) and prepare
 * answer markdown for TTS synthesis. Keep independent of `$lib/utils/index.ts` to avoid
 * circular imports and avoid `cleanText` (which removes hyphens in dates/model names
 * and drops markdown tables).
 */

const TOKEN_SOURCE =
	/(?<fence>^[ \t]{0,3}(?:`{3,}|~{3,})[^\n]*)|(?<ticks>`+)|(?<comment><!--)|(?<endcomment>-->)|(?<tag><\/?(?:details|thinking|think|reasoning|reason|thought|tool_calls)(?=[\s/>])(?:[^<>'"]|"[^"]*"|'[^']*')*>)|(?<marker><\|(?:begin|end)_of_(?:thought|solution)\|>)/
		.source;
const TOKEN_RE = new RegExp(TOKEN_SOURCE, 'gim');
// Halo quotes each line of reasoning. Its contents cannot open or close markup.
const DETAILS_TOKEN_RE = new RegExp(`(?<quoted_line>^[ \\t]*>[^\\n]*)|${TOKEN_SOURCE}`, 'gim');
const COMMENT_DELIMITER_RE = /<!--|-->/g;

const ATTR_RE = /([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g;

const NON_SPOKEN_TAG_NAMES = '(?:details|thinking|think|reasoning|reason|thought|tool_calls)';
const NON_SPOKEN_FULL_TAG_RE = new RegExp(
	`<\\/?(${NON_SPOKEN_TAG_NAMES}(?=[\\s/>])(?:[^<>'"]|"[^"]*"|'[^']*')*?)\\s*\\/?>`,
	'gi'
);
const NON_SPOKEN_OPEN_TAG_RE = new RegExp(`<\\/?(${NON_SPOKEN_TAG_NAMES}(?=[\\s/>]|$))`, 'gi');

const neutralizeNonSpokenMarkers = (raw: string, includeEndComment: boolean): string => {
	let out = raw;
	let prev = '';
	while (out !== prev) {
		prev = out;
		out = out.replace(/<\|([^|<>\n]+)\|>/g, '$1');
		out = out.replace(includeEndComment ? /<!--|-->/g : /<!--/g, '');
		out = out.replace(NON_SPOKEN_FULL_TAG_RE, '$1');
		out = out.replace(NON_SPOKEN_OPEN_TAG_RE, '$1');
	}
	return out;
};

const hasMatchingInlineTicks = (text: string, fromIndex: number, token: string): boolean => {
	const paragraphEnd = text.indexOf('\n\n', fromIndex);
	const slice = paragraphEnd === -1 ? text.slice(fromIndex) : text.slice(fromIndex, paragraphEnd);
	const len = token.length;
	let pos = 0;
	while (pos < slice.length) {
		const idx = slice.indexOf(token, pos);
		if (idx === -1) return false;
		const before = idx > 0 ? slice[idx - 1] : '';
		const after = idx + len < slice.length ? slice[idx + len] : '';
		if (before !== '`' && after !== '`') {
			return true;
		}
		pos = idx + 1;
	}
	return false;
};

const hasTypeAttribute = (attrsChunk: string): boolean => {
	ATTR_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = ATTR_RE.exec(attrsChunk)) !== null) {
		if (match[1].toLowerCase() === 'type' && match[0].includes('=')) {
			return true;
		}
	}
	return false;
};

/**
 * Remove private/non-spoken markup blocks outside Markdown code contexts.
 * Matches backend `open_webui/utils/speech_text.py:strip_non_spoken`.
 */
export const stripNonSpoken = (text: string): string => {
	if (!text || !text.includes('<')) {
		return text || '';
	}

	const spans: Array<[number, number]> = [];
	const details: number[] = [];
	const thoughts: Array<{ name: string; start: number; lineStart: boolean }> = [];
	let fence = '';
	let inline = '';
	let commentStart: number | null = null;

	let position = 0;
	let match: RegExpExecArray | null;
	while (position <= text.length) {
		const activeRe = details.length > 0 ? DETAILS_TOKEN_RE : TOKEN_RE;
		activeRe.lastIndex = position;
		match = activeRe.exec(text);
		if (!match) break;

		const token = match[0];
		const groups = match.groups ?? {};
		const start = match.index;
		const end = start + token.length;
		position = end;

		if (groups.quoted_line !== undefined) {
			continue;
		}

		if (commentStart !== null) {
			if (groups.endcomment !== undefined) {
				spans.push([commentStart, end]);
				commentStart = null;
			}
			continue;
		}

		if (groups.fence !== undefined) {
			const markMatch = /^\s*(`+|~+)/.exec(token);
			const mark = markMatch ? markMatch[1] : '';
			if (!fence) {
				fence = mark;
				inline = '';
			} else if (mark.startsWith(fence) && token.trim() === mark) {
				fence = '';
			}
			continue;
		}
		if (fence) {
			continue;
		}

		if (groups.ticks !== undefined) {
			if (inline === token) {
				inline = '';
			} else if (!inline && hasMatchingInlineTicks(text, end, token)) {
				inline = token;
			}
			continue;
		}
		if (inline) {
			continue;
		}

		if (groups.comment !== undefined) {
			if (details.length > 0) {
				// Skip complete comments (which can quote </details>) without
				// letting an unfinished one put the answer into comment state.
				COMMENT_DELIMITER_RE.lastIndex = end;
				const delimiter = COMMENT_DELIMITER_RE.exec(text);
				if (delimiter && delimiter[0] === '-->') {
					position = delimiter.index + delimiter[0].length;
				}
			} else {
				commentStart = start;
			}
			continue;
		}

		const prevNewline = text.lastIndexOf('\n', start - 1);
		const lineStart = text.slice(prevNewline + 1, start).trim().length === 0;

		let name = '';
		let closing = false;

		if (groups.tag !== undefined) {
			const nameMatch = /^<\/?(\w+)/.exec(token);
			name = nameMatch ? nameMatch[1].toLowerCase() : '';
			closing = token.startsWith('</');

			if (name === 'details') {
				fence = '';
				inline = '';
				if (closing && details.length > 0) {
					const openStart = details.pop()!;
					spans.push([openStart, end]);
				} else if (
					!closing &&
					(details.length > 0 || (lineStart && hasTypeAttribute(token.slice('<details'.length, -1))))
				) {
					details.push(start);
				}
				continue;
			}

			if (name === 'tool_calls') {
				if (token.endsWith('/>')) {
					spans.push([start, end]);
				}
				continue;
			}
		} else if (groups.marker !== undefined) {
			const lower = token.toLowerCase();
			if (lower.includes('solution')) {
				spans.push([start, end]);
				continue;
			}
			name = 'marker';
			closing = lower === '<|end_of_thought|>';
		} else {
			continue;
		}

		if (details.length > 0) {
			continue;
		}

		if (!closing) {
			thoughts.push({ name, start, lineStart });
		} else if (thoughts.length > 0 && thoughts[thoughts.length - 1].name === name) {
			const open = thoughts.pop()!;
			spans.push([open.start, end]);
		} else if (thoughts.length === 0) {
			spans.push([0, end]);
		}
	}

	if (commentStart !== null) {
		spans.push([commentStart, text.length]);
	}
	for (const pos of details) {
		spans.push([pos, text.length]);
	}
	for (const item of thoughts) {
		if (item.lineStart) {
			spans.push([item.start, text.length]);
		}
	}

	if (spans.length === 0) {
		return text;
	}

	spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const pieces: string[] = [];
	let cursor = 0;
	for (const [start, end] of spans) {
		if (start > cursor) {
			pieces.push(text.slice(cursor, start));
		}
		if (end > cursor) {
			cursor = end;
		}
	}
	pieces.push(text.slice(cursor));
	return pieces.join('');
};

const stripFencedCodeBlocks = (text: string): string => {
	const lines = text.split('\n');
	const kept: string[] = [];
	let activeFence = '';

	for (const line of lines) {
		const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (!activeFence) {
			if (fenceMatch) {
				activeFence = fenceMatch[1];
				continue;
			}
			kept.push(line);
		} else if (fenceMatch && fenceMatch[1].startsWith(activeFence) && fenceMatch[2].trim() === '') {
			activeFence = '';
		}
	}

	return kept.join('\n');
};

const isTableSeparatorRow = (line: string): boolean => {
	const trimmed = line.trim();
	if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
	const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
	const cells = stripped.split('|').map((cell) => cell.trim());
	return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
};

const formatMarkdownTables = (text: string): string => {
	const lines = text.split('\n');
	const out: string[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i];
		const next = i + 1 < lines.length ? lines[i + 1] : '';
		if (line.includes('|') && isTableSeparatorRow(next)) {
			// Consume header, separator, and consecutive body rows.
			const consumeRow = (rawRow: string) => {
				const stripped = rawRow.trim().replace(/^\|/, '').replace(/\|$/, '');
				const cells = stripped
					.split('|')
					.map((cell) => cell.trim())
					.filter(Boolean);
				if (cells.length > 0) {
					out.push(cells.join('，'));
				}
			};
			consumeRow(line);
			i += 2;
			while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
				if (!isTableSeparatorRow(lines[i])) {
					consumeRow(lines[i]);
				}
				i += 1;
			}
			continue;
		}
		if (isTableSeparatorRow(line)) {
			i += 1;
			continue;
		}
		out.push(line);
		i += 1;
	}

	return out.join('\n');
};

/**
 * Clean answer text for speech playback:
 * - Removes thinking/tool/typed-details blocks and fenced code blocks
 * - Keeps inline code text, link labels (drops URLs), and table cells joined by "，"
 * - Removes images, audio/video tags, MEDIA: lines, numeric citations, markdown markers, and emojis
 * - Preserves hyphens inside dates, model names, and numeric ranges (e.g. 2026-12-11, gpt-5, 3-5 天)
 */
export const prepareSpeechText = (content: string): string => {
	if (!content) return '';

	let text = stripNonSpoken(content).replace(/\r\n?/g, '\n');
	text = stripFencedCodeBlocks(text);

	// Protect inline code spans so tags/markers inside backticks stay readable and intact.
	const inlineCodeSlots: string[] = [];
	text = text.replace(/(`+)([^\n`]+?)\1/g, (_match, _ticks, inner: string) => {
		const idx = inlineCodeSlots.push(inner.trim()) - 1;
		return `\uE000${idx}\uE001`;
	});

	// Remove MEDIA: lines and markdown link reference definitions.
	text = text.replace(/^[ \t]*MEDIA:[^\n]*$/gm, '');
	text = text.replace(/^[ \t]*\[[^\]]+\]:[ \t]+\S+[^\n]*$/gm, '');

	// Remove embedded media blocks before stripping generic HTML tags.
	text = text.replace(/<(audio|video|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
	text = text.replace(/<(img|source|audio|video)\b[^>]*\/?>/gi, '');

	// Remove Markdown images, then convert Markdown links to their label text.
	text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
	text = text.replace(/!\[[^\]]*\]\[[^\]]*\]/g, '');
	text = text.replace(/\[([^\]]+)\]\((?:[^()\s]+|\([^)]*\))*(?:\s+["'][^"']*["'])?\)/g, '$1');
	text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');

	// Drop autolinks and bare URLs so TTS does not spell out addresses.
	// Restrict bare URLs to ASCII URL characters and keep trailing ASCII sentence punctuation
	// so adjacent Chinese punctuation/prose (e.g. `https://example.com/a。接下来…`) is preserved.
	text = text.replace(/<https?:\/\/[^>\s]+>/gi, '');
	text = text.replace(/https?:\/\/[A-Za-z0-9\-._~:/?#@!$&*+,;=%]+/gi, (url) => {
		const trailing = /[.,;:!?]+$/.exec(url);
		return trailing ? trailing[0] : '';
	});

	// Convert remaining block/summary HTML tags to spacing and drop inline HTML tags.
	text = text.replace(/<\/?(?:br|p|div|li|tr|h[1-6]|summary|details|section|article|blockquote)\b[^>]*\/?>/gi, '\n');
	text = text.replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*?)?\/?>/g, '');

	// Convert markdown tables to comma-separated lines.
	text = formatMarkdownTables(text);

	// Remove citation markers like [1], [1, 2], 【1】.
	text = text.replace(/\[\s*\d+(?:\s*[-,，]\s*\d+)*\s*\]/g, '');
	text = text.replace(/【\s*\d+(?:\s*[-,，]\s*\d+)*\s*】/g, '');

	// Remove markdown structure markers without touching inline hyphens.
	text = text.replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, '');
	text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
	text = text.replace(/[ \t]+#+[ \t]*$/gm, '');
	text = text.replace(/^[ \t]*>[ \t]?/gm, '');
	text = text.replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, '');
	text = text.replace(/^[ \t]*\[[ xX]\][ \t]+/gm, '');

	// Unwrap emphasis/strikethrough while keeping underscores inside identifiers.
	text = text.replace(/\*\*([^*\n]+?)\*\*/g, '$1');
	text = text.replace(/__([^_\n]+?)__/g, '$1');
	text = text.replace(/~~([^~\n]+?)~~/g, '$1');
	text = text.replace(/(^|[\s(（[【「『"'])\*([^*\n]+?)\*(?=$|[\s.,!?;:，。！？；：、)）\]】」』"'])/gm, '$1$2');
	text = text.replace(/(^|[\s(（[【「『"'])_([^_\n]+?)_(?=$|[\s.,!?;:，。！？；：、)）\]】」』"'])/gm, '$1$2');

	// Unescape markdown punctuation.
	text = text.replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, '$1');

	// Remove emojis (Extended_Pictographic avoids matching ASCII digits, #, and *).
	text = text.replace(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu, '');

	// Restore inline code content while neutralizing markup tokens so downstream
	// backend/Hermes strip_non_spoken passes never misclassify restored examples as hidden blocks.
	text = text.replace(/\uE000(\d+)\uE001/g, (_m, idx) =>
		neutralizeNonSpokenMarkers(inlineCodeSlots[Number(idx)] ?? '', true).trim()
	);
	text = neutralizeNonSpokenMarkers(text, false);

	// Normalize whitespace per line and drop empty lines.
	const cleanedLines = text
		.split('\n')
		.map((line) => line.replace(/[ \t]+/g, ' ').trim())
		.filter(Boolean);

	return cleanedLines.join('\n').trim();
};

export const hasSpokenContent = (content: string): boolean => prepareSpeechText(content).length > 0;

const hardSplitSegment = (segment: string, maxLen: number): string[] => {
	const trimmed = segment.trim();
	if (!trimmed) return [];
	if (trimmed.length <= maxLen) return [trimmed];

	// First try splitting at clause punctuation.
	const clauseParts = trimmed
		.split(/(?<=[，,、：:])/)
		.map((part) => part.trim())
		.filter(Boolean);
	if (clauseParts.length > 1) {
		const out: string[] = [];
		let buf = '';
		for (const part of clauseParts) {
			if (part.length > maxLen) {
				if (buf) {
					out.push(buf);
					buf = '';
				}
				out.push(...hardSplitByWhitespaceOrChars(part, maxLen));
				continue;
			}
			if (buf && buf.length + part.length > maxLen) {
				out.push(buf);
				buf = part;
			} else {
				buf = buf ? `${buf}${part}` : part;
			}
		}
		if (buf) out.push(buf);
		return out;
	}

	return hardSplitByWhitespaceOrChars(trimmed, maxLen);
};

const hardSplitByWhitespaceOrChars = (segment: string, maxLen: number): string[] => {
	const chars = Array.from(segment.trim());
	if (chars.length <= maxLen) return chars.length ? [chars.join('')] : [];

	const result: string[] = [];
	let start = 0;
	while (start < chars.length) {
		let end = Math.min(start + maxLen, chars.length);
		if (end < chars.length) {
			// Prefer cutting at a space within the trailing 35% of the window.
			const minSpace = start + Math.floor(maxLen * 0.65);
			let spacePos = -1;
			for (let i = end; i >= minSpace; i--) {
				if (/\s/.test(chars[i - 1])) {
					spacePos = i;
					break;
				}
			}
			if (spacePos > start) {
				end = spacePos;
			}
		}
		const piece = chars.slice(start, end).join('').trim();
		if (piece) result.push(piece);
		start = end;
		while (start < chars.length && /\s/.test(chars[start])) start += 1;
	}
	return result;
};

type SpeechSentence = {
	text: string;
	newLine: boolean;
};

const splitIntoSentences = (text: string): SpeechSentence[] => {
	const sentences: SpeechSentence[] = [];
	const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);

	for (const line of lines) {
		let start = 0;
		let lineFirst = true;
		for (let i = 0; i < line.length; i++) {
			const ch = line[i];
			const isCjkEnd = ch === '。' || ch === '！' || ch === '？' || ch === '；';
			const isAsciiEnd =
				ch === '!' ||
				ch === '?' ||
				ch === ';' ||
				(ch === '.' &&
					(i === line.length - 1 || /\s/.test(line[i + 1])) &&
					!(i > 0 && /\d/.test(line[i - 1]) && i + 1 < line.length && /\d/.test(line[i + 1])));

			if (!isCjkEnd && !isAsciiEnd) continue;

			// Attach trailing closing quotes/brackets.
			let end = i + 1;
			while (end < line.length && /[”’"')】》」』\]]/.test(line[end])) {
				end += 1;
			}
			const piece = line.slice(start, end).trim();
			if (piece) {
				sentences.push({ text: piece, newLine: lineFirst });
				lineFirst = false;
			}
			start = end;
			i = end - 1;
		}
		if (start < line.length) {
			const tail = line.slice(start).trim();
			if (tail) {
				sentences.push({ text: tail, newLine: lineFirst });
			}
		}
	}

	return sentences;
};

const targetLengthForChunk = (chunkIndex: number): number =>
	chunkIndex === 0 ? 80 : chunkIndex === 1 ? 200 : 400;

/**
 * Split cleaned speech text into progressive chunks for low time-to-first-audio:
 * - <= 120 chars: single chunk
 * - Chunk 0: ~80 chars, Chunk 1: ~200 chars, Chunk 2+: ~400 chars
 * - Splits at sentence boundaries whenever possible; falls back to clause/space/char cut
 *   for punctuation-less long text so every chunk stays comfortably under 4000 chars.
 */
export const splitSpeechChunks = (text: string): string[] => {
	const normalized = text.trim();
	if (!normalized) return [];
	if (normalized.length <= 120) return [normalized];

	const rawSentences = splitIntoSentences(normalized);
	const chunks: string[] = [];
	let current = '';

	const joinSentences = (a: string, b: string, newLine: boolean) => {
		if (!a) return b;
		if (newLine) return `${a}\n${b}`;
		const needsSpace = /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b);
		return needsSpace ? `${a} ${b}` : `${a}${b}`;
	};

	for (const sentence of rawSentences) {
		const target = targetLengthForChunk(chunks.length);
		const hardLimit = Math.min(3500, Math.round(target * 1.5));

		if (sentence.text.length > hardLimit) {
			if (current) {
				chunks.push(current);
				current = '';
			}
			const nextTarget = targetLengthForChunk(chunks.length);
			const parts = hardSplitSegment(sentence.text, nextTarget);
			for (let i = 0; i < parts.length; i++) {
				if (i === parts.length - 1) {
					current = parts[i];
				} else {
					chunks.push(parts[i]);
				}
			}
			continue;
		}

		if (!current) {
			current = sentence.text;
			continue;
		}

		const candidate = joinSentences(current, sentence.text, sentence.newLine);
		if (candidate.length <= target) {
			current = candidate;
		} else if (current.length < target * 0.45 && candidate.length <= hardLimit) {
			current = candidate;
		} else {
			chunks.push(current);
			current = sentence.text;
		}
	}

	if (current) {
		chunks.push(current);
	}

	return chunks;
};

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;

/**
 * Append a speech transcript to an existing draft:
 * - Inserts a space when the draft does not end with whitespace, except between two CJK characters.
 * - Optionally enforces `maxLength` without shrinking an already-overlong draft.
 */
export const appendTranscript = (
	existing: string,
	incoming: string,
	maxLength?: number
): { text: string; truncated: boolean } => {
	const clean = incoming.trim();
	if (!clean) {
		return { text: existing, truncated: false };
	}

	if (typeof maxLength === 'number' && existing.length >= maxLength) {
		return { text: existing, truncated: true };
	}

	let separator = '';
	if (existing.length > 0 && !/\s$/.test(existing)) {
		const lastChar = existing[existing.length - 1];
		const firstChar = clean[0];
		if (!(CJK_CHAR_RE.test(lastChar) && CJK_CHAR_RE.test(firstChar))) {
			separator = ' ';
		}
	}

	const combined = `${existing}${separator}${clean}`;
	if (typeof maxLength === 'number' && combined.length > maxLength) {
		return { text: combined.slice(0, maxLength), truncated: true };
	}

	return { text: combined, truncated: false };
};
