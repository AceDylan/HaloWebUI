import { describe, expect, it } from 'vitest';
import { formatError } from './format-error';

describe('formatError', () => {
	it('keeps a string as it is', () => {
		expect(formatError('Model not found')).toBe('Model not found');
		expect(formatError('  spaced  ')).toBe('  spaced  ');
	});

	it('reads Error, detail, message and nested payloads', () => {
		expect(formatError(new TypeError('Failed to fetch'))).toBe('Failed to fetch');
		expect(formatError({ detail: 'Not authenticated' })).toBe('Not authenticated');
		expect(formatError({ message: 'quota exceeded', code: 429 })).toBe('quota exceeded');
		expect(formatError({ detail: { error: { message: 'upstream said no' } } })).toBe('upstream said no');
		expect(formatError({ error: { error_description: 'bad token' } })).toBe('bad token');
	});

	it('spells out a validation error list', () => {
		expect(
			formatError({
				detail: [
					{ loc: ['body', 'name'], msg: 'field required', type: 'missing' },
					{ loc: ['body', 'url'], msg: 'invalid url', type: 'url' }
				]
			})
		).toBe('name: field required; url: invalid url');
	});

	it('never says [object Object] or undefined', () => {
		expect(formatError({ foo: 1 })).toBe('{"foo":1}');
		expect(formatError({})).toBe('出错了，请稍后再试');
		expect(formatError(undefined, '保存失败')).toBe('保存失败');
		expect(formatError(null)).toBe('出错了，请稍后再试');
		expect(formatError('')).toBe('出错了，请稍后再试');
		const cyclic: { a: { self?: unknown } } = { a: {} };
		cyclic.a.self = cyclic;
		expect(formatError(cyclic)).toBe('出错了，请稍后再试');
		expect(formatError({ detail: 'x'.repeat(1000) }).length).toBe(400);
	});
});
