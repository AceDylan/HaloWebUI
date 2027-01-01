import { describe, expect, it } from 'vitest';
import { citedSentences, figuresIn, fixRequest, markShared, missingFigures, pickChecks, thickest } from './source-check';

const source = (n: number, excerpt = '') => ({ n, title: `网页 ${n}`, url: `https://p${n}.example/`, excerpt });

describe('抽查出处: the sentences', () => {
	it('takes cited sentences from the prose only, wherever the mark stands', () => {
		const answer = [
			'# 结论 2024 [1]',
			'去年出货量增长 **37%**[1]。价格没有公布。业内估计成本在下降。[2] 另一家也这样说[3][4]！',
			'| 型号 | 价格 |',
			'| --- | --- |',
			'| A | 99 元 [5] |',
			'- 1. 它支持 `USB-C`，充满要两小时 [2, 6]。',
			'> 引用的一句话也算在内 [7]。',
			'```',
			'const a = list[1]; // 代码里的不算。',
			'```',
			'The market reached $4.5 billion in 2023. [8] It grew fast.',
			'看 [1](https://x.example) 不是出处，太短[1]。'
		].join('\n');
		expect(citedSentences(answer).map((one) => [one.text, one.cites])).toEqual([
			['去年出货量增长 37%。', [1]],
			['业内估计成本在下降。', [2]],
			['另一家也这样说！', [3, 4]],
			['它支持 USB-C，充满要两小时。', [2, 6]],
			['引用的一句话也算在内。', [7]],
			['The market reached $4.5 billion in 2023.', [8]],
			['看 1 不是出处，太短。', [1]]
		]);
	});
	it('picks the same three every time: figures first, from different pages, in reading order', () => {
		const answer = ['这一点大家都这样认为 [1]。', '第一年卖出 120 万台 [1]。', '第二年卖出 180 万台 [1]。', '第三年回落到 90 万台 [2]。', '均价在 3,999 元上下 [3]。', '渠道也在变化之中 [4]。'].join('\n');
		const sources = [1, 2, 3, 4].map((n) => source(n));
		const first = pickChecks(answer, sources, 'run-1');
		expect(pickChecks(answer, sources, 'run-1')).toEqual(first);
		expect(first).toHaveLength(3);
		expect(new Set(first.flatMap((one) => one.cites))).toEqual(new Set([1, 2, 3]));
		expect(first.every((one) => figuresIn(one.text).length)).toBe(true);
		expect(first.map((one) => answer.indexOf(one.text.slice(0, 6)))).toEqual([...first.map((one) => answer.indexOf(one.text.slice(0, 6)))].sort((a, b) => a - b));
		// answered again: another draw
		const draws = new Set(Array.from({ length: 20 }, (_, i) => pickChecks(answer, sources, `run-${i}`).map((one) => one.text).join()));
		expect(draws.size).toBeGreaterThan(1);
		expect(pickChecks('只有一句带出处的话 [1]。再来一句也带 [2]。', sources, 'x')).toEqual([]);
		expect(pickChecks(answer, [], 'x')).toEqual([]);
	});
	it('keeps a number that no page has as a finding of its own', () => {
		const items = pickChecks('一共三句话带了出处 [1]。\n这是其中的第二句话 [9]。\n这是其中的第三句话 [1][9]。', [source(1)], 'k');
		expect(items.map((one) => [one.sources.map((s) => s.n), one.missing])).toEqual([[[1], []], [[], [9]], [[1], [9]]]);
		expect(fixRequest(items.slice(1, 2))).toBe('我抽查了你标的出处，这一句和网页对不上，请重新核对，该改的改、该删的删，并说明依据：\n1. 「这是其中的第二句话。」（出处 [9]，这个编号没有对应的网页）');
	});
});

describe('抽查出处: the figures', () => {
	const missing = (sentence: string, ...excerpts: string[]) => missingFigures(sentence, excerpts);
	it('reads the same amount however it is written', () => {
		for (const [said, page] of [
			['营收 1,234,567 元', '营收为1234567元'],
			['增长 37%', '同比增长３７％'],
			['增长 37%', '增长率为 0.37'],
			['增长 37%', 'up 37 percent'],
			['约 1.2 亿人', '共 120,000,000 人'],
			['约 1.2 亿人', '共 1.23 亿人'],
			['约 1.2 亿人', '共有 12034 万人'],
			['市值 4.5 billion', 'valued at $4.52bn'],
			['融资 300 万元', '融资三百万元'],
			['有三成即 30% 的人', '占比 30.0%'],
			['单价 1.2 亿', '（单位：亿）1.2'],
			['在 2024 年 3 月 5 日发布', 'March 5, 2024'],
			['一共 3 个原因', '原因很多'],
			['用 GPT-4 和 USB3.2 写的', '没有提到型号'],
			['版本 3.11.2 修好了', '新版修好了'],
			['涨了 2.5 个百分点', '上涨2.5%'],
			['共 15 家', '十五家公司']
		])
			expect([said, missing(said, page)]).toEqual([said, []]);
	});
	it('names what the excerpts do not have, over all the pages it cites', () => {
		expect(missing('增长 37%，达到 1.5 亿台', '增长 35%，达到 1.5 亿台')).toEqual(['37%']);
		expect(missing('增长 37%，达到 1.5 亿台', '增长 37%', '达到 1.5 亿台')).toEqual([]);
		expect(missing('约 1.2 亿人', '共 1.3 亿人')).toEqual(['1.2 亿']);
		expect(missing('发布于 2023 年，售价 3,999 元', '2024 年发布，售价 3999 元')).toEqual(['2023']);
		expect(missing('没有任何数字的一句话', '随便什么')).toEqual([]);
	});
});

describe('抽查出处: the shared words', () => {
	it('marks them, and finds where most of them are', () => {
		const excerpt = '网站导航 关于我们。这里先说别的事情，一段很长的无关介绍文字放在前面。去年全球出货量增长了 37%，主要来自 Battery 储能系统。后面又是别的。';
		const pieces = markShared(excerpt, '去年出货量增长 37%，来自储能系统 (battery)。');
		expect(pieces.map((p) => p.text).join('')).toBe(excerpt);
		const on = pieces.filter((p) => p.on).map((p) => p.text);
		expect(on).toEqual(expect.arrayContaining(['去年', '出货量增长', '37%', '来自', 'Battery', '储能系统']));
		expect(pieces[thickest(pieces)].text).toBe('去年');
		expect(markShared('无关', '别的话')).toEqual([{ text: '无关', on: false }]);
		expect(thickest(markShared('无关', '别的话'))).toBe(-1);
	});
});
