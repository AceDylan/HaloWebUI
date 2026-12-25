import { describe, expect, it } from 'vitest';
import {
	parseRunSuggestions,
	pickSuggestionsText,
	parseRunCard,
	runCardLinks
} from './run-suggestions';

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
		expect(pickSuggestionsText([2], false, ' \n')).toBe(pickSuggestionsText([2]));
		// On its own line, so the first one reads back as before.
		expect(pickSuggestionsText([2], true, ' 只改手机端\n别动接口 ')).toBe(
			'做建议清单第 2 项，没选的先留着不做，按发布流程做\n补充要求：只改手机端\n别动接口'
		);
	});
});

describe('usage card', () => {
	const CARD = [
		'做完了。',
		'',
		'**使用说明：**',
		'- **一键复核**',
		'  - 生效：手动',
		'  - 入口：报告下面的「让 Codex 复核」',
		'  - 打开：https://chat.example.com/c/1',
		'- 监控页',
		'  - 生效：自动',
		'  - 打开：http://192.168.1.5:3000/',
		'- 后台',
		'  - 打开：https://a.example.com/?token=1',
		'',
		'RESULT: 好了',
		'- 打开：https://other.example.com/'
	].join('\n');

	it('reads the fixed form up to the next paragraph', () => {
		const card = parseRunCard(CARD);
		expect(card.map((entry) => entry.title)).toEqual(['一键复核', '监控页', '后台']);
		expect(card[0].fields).toEqual([
			['生效', '手动'],
			['入口', '报告下面的「让 Codex 复核」'],
			['打开', 'https://chat.example.com/c/1']
		]);
		expect(parseRunCard('```\n' + CARD + '\n```')).toEqual([]);
		expect(parseRunCard('看下面的使用说明：很简单')).toEqual([]);
	});

	it('links only to pages a phone can open, with nothing secret in the address', () => {
		expect(runCardLinks(CARD)).toEqual([
			{ title: '一键复核', url: 'https://chat.example.com/c/1' }
		]);
	});
});
