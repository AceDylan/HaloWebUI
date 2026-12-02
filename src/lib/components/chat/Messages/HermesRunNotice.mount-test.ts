// A runner's completion notice renders as a system line, not a bubble signed "你".
import { afterEach, describe, expect, it } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

let app: any;
let target: any;

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
});

describe('HermesRunNotice', () => {
	it.each([
		['reclaude', 'reclaude'],
		['officlaude', '官方 Claude']
	])('shows %s status and duration, with the ids behind 详情', async (agent, label) => {
		const { default: HermesRunNotice } = await import('./HermesRunNotice.svelte');
		const { parseHermesRunNotice } = await import('$lib/utils/hermes');
		const content = `[后台任务完成通知] ${agent} 运行 20260926-1 已结束，状态：success，Claude 会话：f111-2222。`;
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new HermesRunNotice({
			target,
			props: {
				notice: parseHermesRunNotice({ role: 'user', content }),
				content,
				report: `✅ ${label} 运行 20260926-1 · 已完成\nClaude 会话 f111-2222 · 12 轮 · 1m55s\n\n正文`
			}
		});
		const button: any = target.querySelector('[data-halo-hermes-run-notice] button');
		expect(button.textContent).toContain(`✅ ${label} 已完成 · 1 分 55 秒`);
		expect(target.textContent).not.toContain('f111-2222');
		button.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		const details: any = target.querySelector('[data-halo-hermes-run-notice-details]');
		expect(details.textContent).toContain('20260926-1');
		expect(details.textContent).toContain('Claude 会话');
		expect(details.textContent).toContain('f111-2222');
		// The report's own figures line moves here: the page hides the runner's header.
		expect(details.querySelector('[data-halo-hermes-run-notice-figures]')?.textContent).toContain(
			'12 轮 · 用时 1 分 55 秒'
		);
	});

	it("shows Hermes' own notice from an imported session with its line behind 详情", async () => {
		const { default: HermesRunNotice } = await import('./HermesRunNotice.svelte');
		const { parseHermesRunNotice } = await import('$lib/utils/hermes');
		const content = '[ASYNC DELEGATION BATCH COMPLETE — deleg_d2df0e09]';
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new HermesRunNotice({
			target,
			props: {
				notice: parseHermesRunNotice({
					role: 'user',
					content,
					hermes_notice: { source: 'hermes-delegation', run_id: 'deleg_d2df0e09' }
				}),
				content,
				// Hermes' answer under it: no runner headline, no duration to read from it
				report: '审查结论\nClaude 会话 x · 12 轮 · 1m55s\n\n正文'
			}
		});
		const button = target.querySelector(
			'[data-halo-hermes-run-notice] button'
		) as HTMLButtonElement;
		expect(button.textContent).toContain('🧩 后台委派已完成');
		expect(button.textContent).not.toContain('1 分 55 秒');
		expect(button.getAttribute('title')).toContain('Hermes 自己的通知');
		button.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(target.querySelector('[data-halo-hermes-internal-notice]')?.textContent).toBe(content);
		expect(target.textContent).not.toContain('运行编号');
	});
});
