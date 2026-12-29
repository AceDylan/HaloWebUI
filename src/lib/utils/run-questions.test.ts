import { describe, expect, it } from 'vitest';
import { answerQuestionsText, parseMemberQuestions, parseRunQuestions, recommendedPicks } from './run-questions';

// The same cases as Hermes tests/gateway/test_runner_questions.py: change both together.
const STANDARD = `改好了一半，有两件事要你定。

QUESTION:
1. 旧配置怎么处理？
   - A. 保留（推荐）：随时能退回
   - B. 清理：省 200 MB，不能恢复
2. 应用到哪些项目？（可多选）
   - A. Hub（推荐）
   - B. **HaloWebUI**（推荐）：要等 CI
   - C. 网关

RESULT:
- 改动：无
`;

const shape = (text: string) =>
	parseRunQuestions(text).map((item) => [
		item.n,
		item.multi,
		item.options.map((choice) => [choice.key, choice.title, choice.on])
	]);

describe('run questions', () => {
	it('reads the form runners are told to write', () => {
		expect(shape(STANDARD)).toEqual([
			[
				1,
				false,
				[
					['A', '保留', true],
					['B', '清理', false]
				]
			],
			[
				2,
				true,
				[
					['A', 'Hub', true],
					['B', 'HaloWebUI', true],
					['C', '网关', false]
				]
			]
		]);
		const questions = parseRunQuestions(STANDARD);
		expect(questions.map((item) => item.text)).toEqual(['旧配置怎么处理？', '应用到哪些项目？']);
		expect(questions[0].options[1].detail).toBe('省 200 MB，不能恢复');
		expect(recommendedPicks(questions)).toEqual([[0], [0, 1]]);
	});

	it.each([
		// Letters without a numbered question, marked like the reports of November and December.
		[
			'QUESTION: 密钥怎么给？\n- **A（推荐）：** 你自己填进 `.env`，然后回我「密钥已配」。我来重建。\n- **B：** 直接发给我。\n\n---\n额度',
			[
				['A', '你自己填进 .env，然后回我「密钥已配」', true],
				['B', '直接发给我', false]
			]
		],
		// Numbered rules, a paragraph, then the choices: the rules are part of the question.
		[
			'QUESTION: 要不要自动换渠道？规则是：\n1. 全空才换。\n2. 拒绝回答不换。\n\n代价是多等一次。\n\n- **A**：照做（推荐）\n- **B**：保持现在这样',
			[
				['A', '照做', true],
				['B', '保持现在这样', false]
			]
		],
		[
			'QUESTION: 桌面控制怎么做？\n1. **升级系统**。之后写脚本。\n2. **先不做**（我推荐这个）。',
			[
				['1', '升级系统', false],
				['2', '先不做', true]
			]
		],
		['QUESTION: 小样可以吗？回「继续」就批量制作；要改的话直接写改哪里。', [['', '继续', true]]]
	])('reads older reports when the choices are plain: %s', (text, options) => {
		expect(shape(text)).toEqual([[1, false, options]]);
	});

	it('leaves anything else to typing', () => {
		for (const text of [
			null,
			'没有问题要问。\n\nRESULT:\n- 改动：无',
			'QUESTION: 请把页面上显示的授权码发给我。',
			'QUESTION: 请在后台完成以下操作：\n1. 打开密钥页\n2. 复制密钥',
			'QUESTION:\n1. 这 411M 要删吗？\n2. 那 2 个文件要提交吗？',
			'```\nQUESTION:\n1. 旧配置？\n   - A. 保留\n   - B. 清理\n```',
			'QUESTION:\n1. 旧配置？\n   - A. 保留\n   - A. 清理'
		]) {
			expect(parseRunQuestions(text), String(text)).toEqual([]);
		}
	});

	it('says what was chosen', () => {
		const questions = parseRunQuestions(STANDARD);
		expect(answerQuestionsText(questions, [[0], [0, 1]])).toBe(
			'回答你的问题：\n1. 旧配置怎么处理？\n   → A. 保留：随时能退回\n' +
				'2. 应用到哪些项目？\n   → A. Hub；B. HaloWebUI：要等 CI'
		);
		expect(
			answerQuestionsText(questions, [[], [2]], {
				own: ['先挪到备份目录', ''],
				note: '别动网关',
				release: true
			})
		).toBe(
			'回答你的问题：\n1. 旧配置怎么处理？\n   → 先挪到备份目录\n2. 应用到哪些项目？\n   → C. 网关\n' +
				'补充要求：别动网关\n按发布流程做。'
		);
		// A reply the report spelled out goes back word for word, the release words once.
		const reply = parseRunQuestions('QUESTION: 要现在发布吗？\n- 回「按发布流程做」：我就上线。');
		expect(answerQuestionsText(reply, [[0]], { release: true })).toBe('按发布流程做');
	});
});

it.each(['暂不推荐', '暂时不推荐', '不太推荐', '目前不推荐', '并非推荐', '不推荐', '未推荐', '推荐度低'])(
	'never preselects a choice marked %s',
	(mark) => {
		const questions = parseRunQuestions(
			`QUESTION:\n1. 怎么处理？\n- A. 清理（${mark}）\n- B（${mark}）. 重建\n- C. 保留（推荐）`
		);
		expect(recommendedPicks(questions)).toEqual([[2]]);
		expect(questions[0].options[0].title).toContain(mark);
	}
);

describe('parseMemberQuestions', () => {
	it('reads options with or without the QUESTION head, and leaves the rest to typing', () => {
		const asked = '旧接口要不要留？\n- A. 留（推荐）\n- B. 不留';
		expect(parseMemberQuestions(asked)).toEqual(parseMemberQuestions(`QUESTION:\n${asked}`));
		expect(parseMemberQuestions(asked)[0].options.map((o) => [o.title, o.on])).toEqual([['留', true], ['不留', false]]);
		expect(parseMemberQuestions('需要一个登录账号')).toEqual([]);
		expect(parseMemberQuestions(null)).toEqual([]);
	});

	// The same cases as the plugin's tests/test_asks.py: change both together.
	it.each([
		'你想写哪个季节？A. 春天 B. 夏天 C. 冬天（推荐）。等待用户明确选择后再写四句短诗。',
		'你想写哪个季节？A. 春天；B. 夏天；C. 冬天（推荐）。收到明确选择后再写。',
		'QUESTION: 你想写哪个季节？A. 春天；B. 夏天；C. 冬天（推荐）',
		'你想写哪个季节？\nA、春天，B、夏天，C、冬天（推荐）'
	])('reads options written in one line: %s', (asked) => {
		const [question, ...rest] = parseMemberQuestions(asked);
		expect(rest).toEqual([]);
		expect(question.text).toBe('你想写哪个季节？');
		expect(question.options.map((o) => [o.key, o.title, o.on])).toEqual([
			['A', '春天', false],
			['B', '夏天', false],
			['C', '冬天', true]
		]);
	});

	it.each([
		'方案 A. 已经试过，不行',
		'要用 B. 还是 C. 方案？',
		'A. 春天 B. 夏天',
		'1. 季节？A. 春 B. 夏 2. 体裁？A. 诗 B. 词',
		`选哪个？A. ${'很长'.repeat(30)} B. 短`
	])('leaves other words with letters to typing: %s', (asked) => {
		expect(parseMemberQuestions(asked)).toEqual([]);
	});
});
