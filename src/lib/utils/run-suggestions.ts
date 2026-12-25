/**
 * The suggestion list of a runner's report, in one fixed form that every runner writes:
 *
 *     建议清单：
 *     - [x] 1. 精简完成通知：手机上先看结论
 *     - [ ] 2. 重构设置页面：工作量大，收益一般
 *
 * [x] = recommended. Same rules and same words sent as Hermes gateway/runner_suggestions.py
 * (parse, pick_text), which Telegram's buttons use and which marks the picked items as taken:
 * change both together. Nothing is guessed from other prose.
 */
export type RunSuggestion = { n: number; title: string; detail: string; on: boolean };

const MAX_ITEMS = 20;
const HEADING_RE = /^\s*(?:#{1,6}\s+)?(?:\*\*)?\s*建议清单\s*[:：]?\s*(?:\*\*)?\s*[:：]?\s*$/;
const ITEM_RE = /^\s{0,3}[-*]\s+\[([ xX])\]\s+(\d{1,2})[.、)）]\s*(\S.*?)\s*$/;
const FENCE_RE = /^\s*(?:```|~~~)/;
const MARKS_RE = /\*\*|__|`/g;
// Not the colon of a URL or a time.
const TITLE_END_RE = /\s*(?:：|:(?!\/\/|\d)|\s[—–-]{1,2}\s|——)\s*/;

/** The last list of the report; [] when it has none, or a number could mean two items. */
export const parseRunSuggestions = (text: string | null | undefined): RunSuggestion[] => {
	let found: RunSuggestion[] = [];
	let current: RunSuggestion[] | null = null;
	let fenced = false;
	for (const line of (text ?? '').split(/\r\n|\n|\r/)) {
		if (FENCE_RE.test(line)) {
			fenced = !fenced;
			current = null;
			continue;
		}
		if (fenced) continue;
		if (HEADING_RE.test(line)) {
			current = [];
			continue;
		}
		if (!current || !line.trim()) continue;
		const match = ITEM_RE.exec(line);
		if (match) {
			const words = match[3].replace(MARKS_RE, '').trim();
			const end = TITLE_END_RE.exec(words);
			const title = end ? words.slice(0, end.index) : words;
			current.push({
				n: Number(match[2]),
				title: title || words,
				detail: end && title ? words.slice(end.index + end[0].length) : '',
				on: match[1] !== ' '
			});
			found = current;
		} else if (!(current.length && /^[ \t]/.test(line))) {
			// An indented line goes on with its item; anything else ends the list.
			current = null;
		}
	}
	return new Set(found.map((item) => item.n)).size === found.length
		? found.slice(0, MAX_ITEMS)
		: [];
};

/**
 * What picking `numbers` says to the run. `note` (what the person added about them) goes on a line
 * of its own: Hermes reads the picks back from the first one.
 */
export const pickSuggestionsText = (
	numbers: readonly number[],
	release = false,
	note = ''
): string =>
	`做建议清单第 ${[...new Set(numbers)].sort((a, b) => a - b).join('、')} 项，没选的先留着不做` +
	(release ? '，按发布流程做' : '') +
	(note.trim() ? `\n补充要求：${note.trim()}` : '');

/**
 * The usage card of a report that put something new live (使用说明：), in the form every runner
 * writes. Same rules as Hermes gateway/runner_card.py (parse, links), which the phone's short
 * report and its buttons use: change both together.
 */
export type RunCardEntry = { title: string; fields: [name: string, value: string][] };
export type RunCardLink = { title: string; url: string };

const CARD_HEADING_RE = /^\s*(?:#{1,6}\s+)?(?:\*\*)?\s*使用说明\s*[:：]?\s*(?:\*\*)?\s*[:：]?\s*$/;
const CARD_ITEM_RE = /^(\s*)[-*•]\s+(\S.*?)\s*$/;
const CARD_FIELD_RE = /^(?:\*\*)?([\u4e00-\u9fff]{2,6})(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(.+)$/;
const CARD_FIELDS = ['生效', '入口', '触发', '已有内容', '结果', '打开'];
const CARD_URL_RE = /https?:\/\/[^\s<>()（）「」，。；、"'`\]]+/;
const MAX_CARD_LINKS = 3;

export const parseRunCard = (text: string | null | undefined): RunCardEntry[] => {
	let entries: RunCardEntry[] = [];
	let inside = false;
	let fenced = false;
	for (const line of (text ?? '').split(/\r\n|\n|\r/)) {
		if (FENCE_RE.test(line)) {
			fenced = !fenced;
			inside = false;
			continue;
		}
		if (fenced) continue;
		if (CARD_HEADING_RE.test(line)) {
			// The last card is the report's own; an earlier block of that name is prose.
			entries = [];
			inside = true;
			continue;
		}
		if (!inside || !line.trim()) continue;
		const item = CARD_ITEM_RE.exec(line);
		if (!item) {
			if (!/^[ \t]/.test(line)) inside = false;
			continue;
		}
		const field = CARD_FIELD_RE.exec(item[2]);
		if (field && CARD_FIELDS.includes(field[1]) && entries.length) {
			entries[entries.length - 1].fields.push([field[1], field[2].trim()]);
		} else if (!item[1]) {
			entries.push({ title: item[2].replace(MARKS_RE, '').replace(/[ ：:]+$/, ''), fields: [] });
		}
	}
	return entries.filter((entry) => entry.fields.length > 0);
};

/** A page a phone can open, with nothing secret in its address. */
const isPublicPage = (address: string): boolean => {
	let url: URL;
	try {
		url = new URL(address);
	} catch {
		return false;
	}
	const host = url.hostname;
	if (!host.includes('.') || url.username || url.password) return false;
	if (/token|key|secret|password|auth/i.test(url.search)) return false;
	if (/\.(?:local|internal|lan)$/i.test(host)) return false;
	return !/^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(
		host
	);
};

/** The 打开 pages of the card, for the buttons under the report. */
export const runCardLinks = (text: string | null | undefined): RunCardLink[] => {
	const links: RunCardLink[] = [];
	for (const { title, fields } of parseRunCard(text)) {
		for (const [name, value] of fields) {
			const url = name === '打开' ? CARD_URL_RE.exec(value)?.[0] : undefined;
			if (url && isPublicPage(url) && !links.some((link) => link.url === url))
				links.push({ title, url });
		}
	}
	return links.slice(0, MAX_CARD_LINKS);
};
