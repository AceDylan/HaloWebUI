import { describe, expect, it } from 'vitest';
import { parseRunSuggestions, pickSuggestionsText } from './run-suggestions';

// Same cases as Hermes tests/gateway/test_runner_suggestions.py: both sides read one form.
const REPORT = `看过了，有三件值得做。

建议清单：
- [x] 1. **精简通知**：手机上先看结论
- [ ] 2. 重构设置页 — 工作量大
- [x] 3. 修 http://a.b/c 的超时

RESULT: 没有改代码。
`;

describe('run suggestions', () => {
	it('reads the fixed form', () => {
		expect(parseRunSuggestions(REPORT)).toEqual([
			{ n: 1, title: '精简通知', detail: '手机上先看结论', on: true },
			{ n: 2, title: '重构设置页', detail: '工作量大', on: false },
			{ n: 3, title: '修 http://a.b/c 的超时', detail: '', on: true }
		]);
		expect(
			parseRunSuggestions(
				'## 建议清单\n\n- [ ] 1. 甲\n  接着说甲\n- [x] 2. 乙\n\n后面的话\n- [x] 3. 不算'
			).map((item) => item.title)
		).toEqual(['甲', '乙']);
	});

	it('guesses nothing from other text', () => {
		for (const text of [
			'建议：\n- [x] 1. 甲',
			'```\n建议清单：\n- [x] 1. 甲\n```',
			'建议清单：\n- [x] 1. 甲\n- [ ] 1. 乙',
			'看下面的建议清单：甲和乙',
			'',
			null
		]) {
			expect(parseRunSuggestions(text), String(text)).toEqual([]);
		}
	});

	it('says the picks in the words Hermes reads back', () => {
		expect(pickSuggestionsText([3, 1], true)).toBe(
			'做建议清单第 1、3 项，没选的先留着不做，按发布流程做'
		);
		expect(pickSuggestionsText([2])).toBe('做建议清单第 2 项，没选的先留着不做');
	});
});
