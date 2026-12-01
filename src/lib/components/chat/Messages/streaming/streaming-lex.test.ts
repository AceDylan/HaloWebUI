import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStreamingLexer } from './streaming-lex';

let parsed: string[];
let shown: string[];
const lexer = () =>
	createStreamingLexer({
		lex: (value: string) => {
			parsed.push(value);
			return `tokens(${value})`;
		},
		onTokens: (tokens) => shown.push(tokens)
	});

beforeEach(() => {
	vi.useFakeTimers();
	parsed = [];
	shown = [];
});
afterEach(() => vi.useRealTimers());

describe('streaming lexer', () => {
	it('parses the first token at once, then at most every 50 ms, always the latest text', () => {
		const l = lexer();
		l.push('a', true);
		expect(parsed).toEqual(['a']);
		for (const text of ['ab', 'abc', 'abcd']) {
			vi.advanceTimersByTime(10);
			l.push(text, true);
		}
		expect(parsed).toEqual(['a']);
		vi.advanceTimersByTime(20);
		expect(parsed).toEqual(['a', 'abcd']);
		expect(shown.at(-1)).toBe('tokens(abcd)');
	});

	it('parses at once when the stream ends, with the final text', () => {
		const l = lexer();
		l.push('a', true);
		vi.advanceTimersByTime(5);
		l.push('ab', true);
		l.settle();
		expect(parsed).toEqual(['a', 'ab']);
		l.push('ab — done', false);
		expect(parsed).toEqual(['a', 'ab', 'ab — done']);
		vi.advanceTimersByTime(100);
		expect(parsed).toHaveLength(3);
	});

	it('does not throttle a text that is not streaming', () => {
		const l = lexer();
		l.push('one', false);
		l.push('two', false);
		expect(parsed).toEqual(['one', 'two']);
	});

	it('drops what is waiting when destroyed', () => {
		const l = lexer();
		l.push('a', true);
		l.push('ab', true);
		l.destroy();
		vi.advanceTimersByTime(100);
		expect(parsed).toEqual(['a']);
	});
});
