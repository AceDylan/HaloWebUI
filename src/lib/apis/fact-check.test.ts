import { expect, it } from 'vitest';
import { factContext } from './fact-check';

it('takes the part of a long answer around the selected words', () => {
	expect(factContext('短回答', '短', 0, 3)).toBe('短回答');
	const text = `${'前'.repeat(5000)}珠峰高 8848.86 米，2020 年公布${'后'.repeat(5000)}`;
	const near = factContext(text, '珠峰高 8848.86 米，2020 年公布', 5000, text.length);
	expect(near).toHaveLength(4000);
	expect(near).toContain('珠峰高 8848.86 米');
	// rendered words the Markdown does not hold letter for letter: by where they were
	expect(factContext(text, '不在原文里的字', 5000, text.length)).toContain('珠峰高');
	expect(factContext(text, '不在', text.length, text.length)).toHaveLength(4000);
});
