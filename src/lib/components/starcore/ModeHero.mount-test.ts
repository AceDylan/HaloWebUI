// The mode page head shared by the five workbench home pages: eyebrow, title, how the mode works,
// a band of real figures only (none when there are none), and the emblem in its own column.
import { afterEach, describe, expect, it } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

let app: any;
let target: any;
const mount = async (props: Record<string, unknown>) => {
	const { default: ModeHero } = await import('./ModeHero.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new ModeHero({ target, props });
};
const text = (sel: string) => (target.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();
afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
});

describe('ModeHero', () => {
	it('lays out the head with only the read-outs that have a value, the emblem in its own column', async () => {
		await mount({
			mode: 'answer',
			code: 'Halo Precision',
			tagline: '按问题挑助手',
			title: '每个问题，交给最合适的助手',
			steps: ['读你的助手库', '作答'],
			stats: [
				{ key: 'answers', label: '精答记录', value: '35', num: true },
				{ key: 'empty', label: '空', value: '' }
			],
			'data-studio-hero': true
		});
		expect(text('.halo-mode-eyebrow')).toBe('Halo Precision');
		expect(text('.sc-hero-tagline')).toBe('按问题挑助手');
		expect(text('h2')).toBe('每个问题，交给最合适的助手');
		expect(target.querySelectorAll('[data-halo-flow] li')).toHaveLength(2);
		expect([...target.querySelectorAll('[data-cell]')].map((c: any) => c.getAttribute('data-cell'))).toEqual(['answers']);
		expect(target.querySelector('[data-mode-hero-emblem] .halo-emblem')).toBeTruthy();
		expect(target.querySelector('[data-mode-hero="answer"]').getAttribute('data-studio-hero')).toBe('true');
	});

	it('draws no read-out band when the page has no figures (no decorative READY)', async () => {
		await mount({ mode: 'images', kind: 'image', code: 'Halo Studio', title: '把想法画出来', steps: [] });
		expect(target.querySelector('[data-mode-hero-stats]')).toBeFalsy();
		expect(target.textContent).not.toContain('READY');
	});
});
