// The lead's acceptance, one row per requirement: its result, the evidence behind it, what follows.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import type { Acceptance } from '$lib/apis/teams';

installDominoDom('http://localhost/');
vi.mock('$lib/apis/teams', () => ({
	teamFileUrl: (id: string, path: string) => `/api/v1/teams/${id}/files/${path}`
}));

let app: { $destroy: () => void } | null = null;
let target: HTMLElement;

const mount = async (acceptance: Acceptance) => {
	const { default: Report } = await import('./AcceptanceReport.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Report({ target, props: { teamId: 't1', acceptance } });
};
const text = (selector: string) =>
	(target.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();

afterEach(() => {
	app?.$destroy();
	target?.remove();
});

describe('AcceptanceReport', () => {
	it('shows every requirement with its result and evidence', async () => {
		await mount({
			status: 'ready',
			verdict: 'partial',
			summary: '差一项',
			items: [
				{
					title: '导出按钮',
					result: 'pass',
					evidence: [
						{ kind: 'test', text: 'vitest：12 passed', path: 'src/export.test.ts' },
						{ kind: 'screenshot', text: '手机', path: '.halo/evidence/phone.png' }
					]
				},
				{ title: '导出成 PDF', result: 'fail', grade: 'missing', detail: '只有图片导出' },
				{ title: '线上能打开', result: 'unverified', grade: 'after_release' }
			],
			refills: [{ at: 1, titles: ['导出成 PDF'] }]
		});
		expect(target.querySelectorAll('[data-result]').length).toBe(3);
		expect(text('[data-result="pass"]')).toContain('vitest：12 passed');
		expect(text('[data-result="pass"] code')).toBe('src/export.test.ts');
		expect(target.querySelector('[data-evidence-image]')?.getAttribute('href')).toBe(
			'/api/v1/teams/t1/files/.halo/evidence/phone.png'
		);
		expect(text('[data-result="fail"]')).toContain('失败 没做到 只有图片导出');
		expect(text('[data-result="unverified"]')).toContain('未验证 上线后自动核验');
		expect(text('[data-acceptance-refills]')).toContain('已补做 1 次：导出成 PDF');
		// what is still open goes into the lead's box, without what is checked later by itself
		expect(text('[data-acceptance-open]')).toContain('还有 1 项没过');
		(target.querySelector('[data-acceptance-open]') as HTMLElement).dispatchEvent(new Event('click'));
		const { leadNote, takeNote } = await import('$lib/utils/prefill');
		expect(takeNote(leadNote, 'another')).toBe('');
		expect(takeNote(leadNote, 't1')).toBe('请接着补齐验收里还没过的几项：\n1. 导出成 PDF');
	});

	it.each([
		[{ status: 'running' as const }, '正在线上核验'],
		[{ status: 'failed' as const, error: '额度受限' }, '没做成：额度受限'],
		[{ status: 'done' as const, failed: 1, open: 0 }, '1 项失败'],
		[{ status: 'done' as const, failed: 0, open: 0 }, '都通过']
	])('says how the look at the live service went', async (online, words) => {
		await mount({ status: 'ready', verdict: 'met', items: [{ title: 'a', result: 'pass' }], online });
		expect(text('[data-acceptance-online]')).toContain(words);
	});
});
