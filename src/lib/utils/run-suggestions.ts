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

/** What picking `numbers` says to the run. */
export const pickSuggestionsText = (numbers: readonly number[], release = false): string =>
	`做建议清单第 ${[...new Set(numbers)].sort((a, b) => a - b).join('、')} 项，没选的先留着不做` +
	(release ? '，按发布流程做' : '');
