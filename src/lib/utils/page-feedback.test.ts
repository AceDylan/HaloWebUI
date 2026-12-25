import { describe, expect, it } from 'vitest';
import { pageFeedbackHref, pageFeedbackText, readPageState } from './page-feedback';

const win = (over: Record<string, unknown> = {}) => {
	const self: Record<string, unknown> = {
		location: { pathname: '/workspace/images', search: '?q=secret', hash: '#hub_ticket=abc' },
		innerWidth: 771,
		innerHeight: 835,
		devicePixelRatio: 2.8125,
		matchMedia: () => ({ matches: true }),
		document: { documentElement: { classList: { contains: () => true } } },
		...over
	};
	self.parent ??= self;
	return self as unknown as Window;
};

describe('page feedback', () => {
	it('says how the page is shown, and nothing of its query or hash', () => {
		const page = readPageState('0.9.1', '0123456789abcdef', win());
		const text = pageFeedbackText(page);
		expect(text).toContain('- 页面：/workspace/images\n');
		expect(text).toContain('- 视口：771×835，DPR 2.81，触屏，深色');
		expect(text).toContain('- 前端版本：0.9.1（01234567）');
		expect(text).not.toMatch(/secret|abc\b/);
		expect(pageFeedbackText(readPageState('1', '', win({ parent: {} })))).toContain('嵌在 Hub 里');
	});

	it('fills a new Hermes chat', () => {
		const page = readPageState('1', 'b', win());
		const url = new URL(pageFeedbackHref(page, 'hermes-agent'), 'http://x');
		expect(url.searchParams.get('q')).toBe(pageFeedbackText(page));
		expect(url.searchParams.get('models')).toBe('hermes-agent');
	});
});
