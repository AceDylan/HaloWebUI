import { expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
localStorage.token = 'test';
const api = vi.hoisted(() => vi.fn());
vi.mock('$lib/apis/hermes', () => ({ gatewayVersions: api }));

it('loads on demand, keeps auto read-only and requires confirmation before switching', async () => {
	const { default: Panel } = await import('./GatewayVersions.svelte');
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new Panel({ target });
	const buttons = () => Array.from(target.querySelectorAll('button'));
	const button = (label: string) => buttons().find((item) => item.textContent?.trim() === label);
	try {
		expect(api).not.toHaveBeenCalled();
		const snapshot = {
			version: 1,
			rows: [
				{ alias: 'gpt-chat', target: 'gpt-6', seen: ['gpt-6'], mismatch: false },
				{ alias: 'auto-free', target: null, seen: [], mismatch: false }
			],
			history: []
		};
		api.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({ options: [] });
		button('查看版本')!.click();
		await vi.waitFor(() => expect(button('管理')).toBeTruthy());
		expect(buttons().filter((item) => item.textContent?.trim() === '管理')).toHaveLength(1);
		button('管理')!.click();
		await vi.waitFor(() => expect(target.querySelector('input')?.disabled).toBe(false));
		const input = target.querySelector('input')!;
		input.value = 'gpt-7';
		input.dispatchEvent(new Event('input'));
		await vi.waitFor(() => expect(button('切换版本')?.disabled).toBe(false));
		button('切换版本')!.click();
		await vi.waitFor(() => expect(button('确认并复测')).toBeTruthy());
		expect(api).toHaveBeenCalledTimes(2);
		api.mockRejectedValueOnce(new Error('测试失败'));
		button('确认并复测')!.click();
		await vi.waitFor(() =>
			expect(target.querySelector('[role="alert"]')?.textContent).toContain('测试失败')
		);
		expect(api).toHaveBeenLastCalledWith(expect.anything(), 'switch', {
			alias: 'gpt-chat',
			target: 'gpt-7',
			version: 1
		});
		expect(input.value).toBe('gpt-7');
	} finally {
		app.$destroy();
		target.remove();
	}
});
