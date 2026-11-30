// The starcore energy rail, mounted: one node per step with its state for hooks and assistive
// tech, the hairline after a finished step lit, real counts as segments, and the one-line summary
// a narrow rail shows (which step of how many, what it is called; once through, which ones ran).
import { afterEach, describe, expect, it } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

let app: any;
let target: any;

const mount = async (props: Record<string, unknown>) => {
	const { default: RunRail } = await import('./RunRail.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new RunRail({ target, props });
};
const text = (sel: string) => (target.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();
const states = () =>
	[...target.querySelectorAll('[data-step]')].map((li: any) => `${li.getAttribute('data-step')}:${li.getAttribute('data-state')}`);

afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
});

describe('RunRail', () => {
	it('draws every state, marks the step at work, and lights the hairline after a finished one', async () => {
		await mount({
			steps: [
				{ key: 'route', label: '理解问题', state: 'done' },
				{ key: 'inspect', label: '本机取证', state: 'skipped' },
				{ key: 'talk', label: '讨论', state: 'active', note: '第 2/3 轮', meter: { done: 1, total: 3, current: 2 } },
				{ key: 'conclude', label: '写结论', state: 'pending' },
				{ key: 'picture', label: '配图', state: 'failed' },
				{ key: 'report', label: '发回对话', state: 'stopped' }
			],
			kind: 'discuss',
			label: '讨论的进度',
			hook: 'data-answer-stage',
			listAttrs: { 'data-answer-stages': true }
		});
		expect(states()).toEqual(['route:done', 'inspect:skipped', 'talk:active', 'conclude:pending', 'picture:failed', 'report:stopped']);
		expect(target.querySelector('ol').getAttribute('aria-label')).toBe('讨论的进度');
		expect(target.querySelector('[data-answer-stages]')).toBeTruthy();
		expect(target.querySelector('[data-answer-stage="talk"]').getAttribute('aria-current')).toBe('step');
		expect(target.querySelector('[data-step="route"]').getAttribute('aria-current')).toBeNull();
		// a skipped step says so; a step's note is in its tooltip on a card
		expect(target.querySelector('[data-step="inspect"]').getAttribute('title')).toContain('已跳过');
		expect(target.querySelector('[data-step="talk"]').getAttribute('title')).toBe('讨论 · 第 2/3 轮');
		expect(target.querySelector('[data-step="talk"]').getAttribute('aria-label')).toBe('讨论：进行中，1/3，第 2/3 轮');
		expect(target.querySelector('[data-step="talk"] [data-step-note]')).toBeFalsy();
		// lit after done and skipped, charging after the step at work, dark after the others
		const link = (key: string) => target.querySelector(`[data-step="${key}"] .sc-link`);
		expect(link('route').getAttribute('data-lit')).toBe('true');
		expect(link('inspect').getAttribute('data-lit')).toBe('true');
		expect(link('talk').getAttribute('data-charge')).toBe('true');
		expect(link('conclude').getAttribute('data-lit')).toBeNull();
		expect(target.querySelector('[data-step="report"] .sc-link')).toBeFalsy();
		// the count: one spoken, the second at work, one to go
		expect([...target.querySelectorAll('[data-step="talk"] [data-seg]')].map((i: any) => i.getAttribute('data-seg'))).toEqual([
			'on',
			'now',
			'off'
		]);
		expect(target.querySelector('[data-step="talk"] [data-step-meter]').getAttribute('data-step-meter')).toBe('1/3');
		// the summary of a narrow rail: which step of how many, and its name
		expect(text('[data-sc-rail-summary]')).toBe('03/06 讨论 第 2/3 轮');
		const bar = target.querySelector('[role="progressbar"]');
		expect(bar.getAttribute('aria-valuenow')).toBe('3');
		expect(bar.getAttribute('aria-valuemax')).toBe('6');
		expect(bar.getAttribute('aria-valuetext')).toBe('第 3 步，共 6 步：讨论（进行中）');
		expect(target.querySelector('.sc-rail').getAttribute('data-n')).toBe('6');
	});

	it('says where a run ended, and once through which steps it went through', async () => {
		await mount({
			steps: [
				{ key: 'route', label: '理解问题', state: 'done' },
				{ key: 'answer', label: '作答', state: 'failed', note: '429' },
				{ key: 'report', label: '发回对话', state: 'pending' }
			],
			tone: 'attention'
		});
		expect(text('[data-sc-rail-summary]')).toBe('02/03 作答 出错 429');
		app.$set({
			steps: [
				{ key: 'route', label: '理解问题', state: 'done' },
				{ key: 'research', label: '查资料', state: 'skipped' },
				{ key: 'answer', label: '作答', state: 'done' },
				{ key: 'report', label: '发回对话', state: 'done' }
			],
			tone: 'done'
		});
		await new Promise((r) => setTimeout(r, 0));
		expect(text('[data-sc-rail-summary]')).toBe('04/04 理解问题·作答·发回对话');
		expect(target.querySelectorAll('.sc-step [data-step-label]')).toHaveLength(4);
	});

	it('folds to its summary whatever the width, and shows notes under the labels on a page', async () => {
		await mount({ steps: [{ key: 'a', label: '作答', state: 'active', note: '在回答' }], dense: true, size: 'page' });
		expect(target.querySelector('.sc-rail').getAttribute('data-dense')).toBe('true');
		expect(text('[data-step="a"] [data-step-note]')).toBe('在回答');
		expect(text('[data-sc-rail-summary]')).toBe('01/01 作答 在回答');
		app.$set({ steps: [{ key: 'a', label: '作答', state: 'pending' }] });
		await new Promise((r) => setTimeout(r, 0));
		// nothing started yet: not "step 1"
		expect(text('[data-sc-rail-summary]')).toBe('00/01 作答');
	});

	it('long labels fold the rail earlier: its band counts their width, not only the steps', async () => {
		await mount({
			steps: [
				{ key: 'hand', label: '交给 officlaude', state: 'done' },
				{ key: 'make', label: 'officlaude 制作', state: 'active' },
				{ key: 'video', label: '成片入库', state: 'pending' }
			]
		});
		expect(Number(target.querySelector('.sc-rail').getAttribute('data-n'))).toBeGreaterThan(3);
	});
});
