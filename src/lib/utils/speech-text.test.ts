import { describe, expect, it } from 'vitest';
import {
	appendTranscript,
	hasSpokenContent,
	prepareSpeechText,
	splitSpeechChunks,
	stripNonSpoken
} from './speech-text';

describe('stripNonSpoken', () => {
	it('case 1: strips typed reasoning details block', () => {
		expect(stripNonSpoken('<details type="reasoning" done="true">想</details>\n答').trim()).toBe(
			'答'
		);
	});

	it('case 2: strips typed reasoning details with reordered single-quoted attributes', () => {
		expect(
			stripNonSpoken(`<details done='true' duration="3" type='reasoning'>想</details>\n答`).trim()
		).toBe('答');
	});

	it('case 3: pairs nested details inside reasoning block without leaking inner tail', () => {
		const input =
			'<details type="reasoning">外层思考<details><summary>子项</summary>内部细节</details>里层之后的思考</details>\n答';
		expect(stripNonSpoken(input).trim()).toBe('答');
	});

	it('case 4: strips unclosed typed reasoning details to the end', () => {
		expect(stripNonSpoken('答\n<details type="reasoning" done="false">想…').trim()).toBe('答');
	});

	it('case 5: strips tool_calls, code_interpreter, warning and error blocks', () => {
		const input = [
			'<details type="tool_calls">调用工具</details>',
			'<details type="code_interpreter">执行代码</details>',
			'<details type="warning">警告内容</details>',
			'<details type="error">错误信息</details>',
			'<tool_calls id="t1" />',
			'<!-- hidden comment -->',
			'答'
		].join('\n');
		expect(stripNonSpoken(input).trim()).toBe('答');
	});

	it('case 6: strips case-insensitive thinking tags and unclosed line-start <think>', () => {
		expect(stripNonSpoken('<THINKING>想</THINKING>答')).toBe('答');
		expect(stripNonSpoken('<think>想')).toBe('');
		expect(stripNonSpoken('<|begin_of_thought|>推演<|end_of_thought|><|begin_of_solution|>答<|end_of_solution|>')).toBe(
			'答'
		);
	});

	it('case 7: strips leading text up to orphan closing </think>', () => {
		expect(stripNonSpoken('想</think>答')).toBe('答');
	});

	it('case 8: keeps <think> mentioned inside inline code and surrounding sentences', () => {
		const input = 'DeepSeek 用 `<think>` 标签包住思考。后面还有一句。';
		expect(stripNonSpoken(input)).toBe(input);
		const prepared = prepareSpeechText(input);
		expect(prepared).toContain('DeepSeek');
		expect(prepared).toContain('标签包住思考');
		expect(prepared).toContain('后面还有一句');
	});

	it('case 9: keeps plain untyped <details> content', () => {
		const input = '<details><summary>更多</summary>内容</details>';
		expect(stripNonSpoken(input)).toBe(input);
		const prepared = prepareSpeechText(input);
		expect(prepared).toContain('更多');
		expect(prepared).toContain('内容');
	});

	it('case 10: returns empty when only thinking and tool blocks exist', () => {
		const input =
			'<details type="reasoning">先思考</details>\n<details type="tool_calls">再调用工具</details>\n<think>继续思考</think>';
		expect(stripNonSpoken(input).trim()).toBe('');
		expect(prepareSpeechText(input)).toBe('');
		expect(hasSpokenContent(input)).toBe(false);
	});
});

describe('prepareSpeechText', () => {
	it('case 11: preserves table cells, link labels and dates/hyphens while dropping code blocks, URLs, images, MEDIA lines and citations', () => {
		const input = [
			'## 报告 2026-12-11 🚀',
			'',
			'使用 `gpt-5` 耗时约 3-5 天，详情见 [官方文档](https://example.com/docs/guide) [1][2, 3]。',
			'',
			'![示意图](https://example.com/chart.png)',
			'MEDIA:/tmp/output.mp3',
			'',
			'| 方案 | 耗时 |',
			'| --- | :---: |',
			'| 方案 A | 3-5 天 |',
			'| 方案 B | 1-2 周 |',
			'',
			'```python',
			'print("never read this code")',
			'```',
			'',
			'补充说明：https://example.com/raw-link'
		].join('\n');

		const out = prepareSpeechText(input);
		expect(out).toContain('2026-12-11');
		expect(out).toContain('gpt-5');
		expect(out).toContain('3-5 天');
		expect(out).toContain('官方文档');
		expect(out).toContain('方案，耗时');
		expect(out).toContain('方案 A，3-5 天');
		expect(out).toContain('方案 B，1-2 周');
		expect(out).not.toContain('https://example.com');
		expect(out).not.toContain('never read this code');
		expect(out).not.toContain('MEDIA:');
		expect(out).not.toContain('示意图');
		expect(out).not.toContain('[1]');
		expect(out).not.toContain('[2, 3]');
		expect(out).not.toContain('---');
		expect(out).not.toContain('🚀');
	});
});

describe('splitSpeechChunks', () => {
	it('keeps text <= 120 chars in a single chunk', () => {
		const shortText = '这是一段不超过一百二十字的测试文本。第二句话也放在一起。';
		expect(shortText.length).toBeLessThanOrEqual(120);
		expect(splitSpeechChunks(shortText)).toEqual([shortText]);
	});

	it('uses progressive chunk sizes (~80, ~200, ~400) without splitting mid-sentence', () => {
		const sentence = '这是一句刚好二十五个汉字长度的完整测试句子用于分段。';
		const full = Array.from({ length: 30 }, () => sentence).join('');
		const chunks = splitSpeechChunks(full);

		expect(chunks.length).toBeGreaterThanOrEqual(3);
		// Every chunk ends cleanly at sentence punctuation.
		for (const chunk of chunks) {
			expect(chunk.endsWith('。')).toBe(true);
		}
		expect(chunks[0].length).toBeLessThanOrEqual(100);
		expect(chunks[0].length).toBeGreaterThanOrEqual(50);
		expect(chunks[1].length).toBeGreaterThan(chunks[0].length);
		expect(chunks[1].length).toBeLessThanOrEqual(225);
		expect(chunks[2].length).toBeGreaterThan(chunks[1].length);
		expect(chunks[2].length).toBeLessThanOrEqual(425);
		expect(chunks.join('')).toBe(full);
	});

	it('splits very long punctuation-less text safely into bounded chunks', () => {
		const wall = '语音测试'.repeat(260); // 1040 chars, zero punctuation
		const chunks = splitSpeechChunks(wall);
		expect(chunks.length).toBeGreaterThanOrEqual(3);
		for (const chunk of chunks) {
			expect(chunk.length).toBeGreaterThan(0);
			expect(chunk.length).toBeLessThanOrEqual(400);
		}
		expect(chunks.join('')).toBe(wall);
	});
});

describe('appendTranscript', () => {
	it('joins CJK without extra space and adds space between non-CJK tokens', () => {
		expect(appendTranscript('', '你好').text).toBe('你好');
		expect(appendTranscript('今天天气', '不错').text).toBe('今天天气不错');
		expect(appendTranscript('hello', 'world').text).toBe('hello world');
		expect(appendTranscript('hello ', 'world').text).toBe('hello world');
		expect(appendTranscript('测试', 'API').text).toBe('测试 API');
		expect(appendTranscript('API', '测试').text).toBe('API 测试');
	});

	it('respects maxLength and reports truncation without shrinking overlong drafts', () => {
		expect(appendTranscript('abc', 'defgh', 6)).toEqual({ text: 'abc de', truncated: true });
		expect(appendTranscript('a'.repeat(10), 'more', 8)).toEqual({
			text: 'a'.repeat(10),
			truncated: true
		});
	});
});
