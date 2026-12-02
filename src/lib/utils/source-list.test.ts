import { marked } from 'marked';
import { describe, expect, it } from 'vitest';

import { renderResponseHtmlFormat } from './response-html-format';
import { isLinkOnlyText, isSourceListText, isSourceListToken } from './source-list';

const listToken = (markdown: string) =>
	marked.lexer(markdown).find((token) => token.type === 'list') as never;

describe('source lists', () => {
	it('knows an item that is one link and nothing else', () => {
		expect(isLinkOnlyText('[Claude 用量限制总表 | Blog](https://example.com/a?b=1)')).toBe(true);
		expect(isLinkOnlyText('  [a](<https://example.com/with space>)  ')).toBe(true);
		expect(isLinkOnlyText('[a](https://example.com "title")')).toBe(true);
		expect(isLinkOnlyText('[a](https://example.com) 讲了什么')).toBe(false);
		expect(isLinkOnlyText('见 [a](https://example.com)')).toBe(false);
		expect(isLinkOnlyText('![img](/api/v1/files/x/content)')).toBe(false);
		expect(isLinkOnlyText('https://example.com')).toBe(false);
		expect(isLinkOnlyText(undefined)).toBe(false);
	});

	it('needs every item to be a link', () => {
		expect(isSourceListText(['[a](https://a.example)', '[b](https://b.example)'])).toBe(true);
		expect(isSourceListText(['[a](https://a.example)', 'plain words'])).toBe(false);
		expect(isSourceListText([])).toBe(false);
	});

	it('reads marked list tokens the same way', () => {
		expect(
			isSourceListToken(listToken('1. [a](https://a.example)\n2. [b](https://b.example)\n'))
		).toBe(true);
		expect(
			isSourceListToken(listToken('1. [a](https://a.example)\n\n2. [b](https://b.example)\n'))
		).toBe(true);
		expect(
			isSourceListToken(listToken('1. [a](https://a.example) 简介\n2. [b](https://b.example)\n'))
		).toBe(false);
		expect(
			isSourceListToken(listToken('- [a](https://a.example)\n- [b](https://b.example)\n'))
		).toBe(false);
		expect(isSourceListToken(listToken('1. **[a](https://a.example)**\n'))).toBe(false);
		expect(isSourceListToken(listToken('1. [ ] [a](https://a.example)\n'))).toBe(false);
		expect(isSourceListToken(null)).toBe(false);
	});

	it('marks the formatted card list, and only that one', () => {
		const html = renderResponseHtmlFormat(
			'**资料来源**\n\n1. [a](https://a.example)\n2. [b](https://b.example)\n\n要点：\n\n1. 第一\n2. 第二\n'
		);
		expect(html.match(/<ol data-halo-sources="" /g)).toHaveLength(1);
		expect(html).toContain('<ol style=');
	});
});
