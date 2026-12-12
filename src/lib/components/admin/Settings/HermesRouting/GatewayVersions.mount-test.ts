import { expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
localStorage.token = 'test';
const api = vi.hoisted(() => vi.fn());
vi.mock('$lib/apis/hermes', () => ({ gatewayVersions: api }));

it('loads on demand, keeps auto out of group edits and requires confirmation before switching', async () => {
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
		await vi.waitFor(() => expect(button('分组默认')).toBeTruthy());
		expect(buttons().filter((item) => item.textContent?.trim() === '分组默认')).toHaveLength(1);
		button('分组默认')!.click();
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

it('edits only the selected provider and restores its inheritance without touching the default', async () => {
	api.mockReset();
	const { default: Panel } = await import('./GatewayVersions.svelte');
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new Panel({ target });
	const button = (name: string) =>
		Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === name);
	const first = {
		route: 'primary',
		provider: 'Primary',
		target: 'gpt-6',
		override: null,
		endpoint: 'Responses',
		version: 2
	};
	const backup = { ...first, provider: 'Backup', route: 'secondary', version: 8 };
	try {
		api
			.mockResolvedValueOnce({
				version: 5,
				rows: [{ alias: 'gpt-chat', target: 'gpt-6', seen: [] }],
				history: []
			})
			.mockResolvedValueOnce({ routes: [first, backup] });
		button('查看版本')!.click();
		await vi.waitFor(() => expect(button('按密钥管理')).toBeTruthy());
		button('按密钥管理')!.click();
		await vi.waitFor(() => expect(target.querySelectorAll('.supplier')).toHaveLength(2));
		(target.querySelectorAll('.supplier')[1] as HTMLButtonElement).click();
		await vi.waitFor(() => expect(target.querySelector('input')).toBeTruthy());
		const input = target.querySelector('input')!;
		input.value = 'gpt-6-astra';
		input.dispatchEvent(new Event('input'));
		await vi.waitFor(() => expect(button('单独指定型号')?.disabled).toBe(false));
		button('单独指定型号')!.click();
		await vi.waitFor(() => expect(button('确认并复测')).toBeTruthy());
		expect(api).toHaveBeenCalledTimes(2);
		api.mockResolvedValueOnce({
			...backup,
			target: 'gpt-6-astra',
			override: 'gpt-6-astra',
			version: 9
		});
		button('确认并复测')!.click();
		await vi.waitFor(() => expect(button('恢复跟随分组')).toBeTruthy());
		expect(api).toHaveBeenLastCalledWith('test', 'route_switch', {
			alias: 'gpt-chat',
			version: 5,
			route: 'secondary',
			route_version: 8,
			target: 'gpt-6-astra'
		});
		expect(target.querySelectorAll('.supplier')[0].textContent).not.toContain('astra');
		button('恢复跟随分组')!.click();
		await vi.waitFor(() => expect(button('确认并复测')).toBeTruthy());
		api.mockResolvedValueOnce({ ...backup, version: 10 });
		button('确认并复测')!.click();
		await vi.waitFor(() => expect(input.value).toBe('gpt-6'));
		expect(api).toHaveBeenLastCalledWith('test', 'route_inherit', {
			alias: 'gpt-chat',
			version: 5,
			route: 'secondary',
			route_version: 9,
			target: 'gpt-6'
		});
	} finally {
		app.$destroy();
		target.remove();
	}
});

it('keeps independent mappings for two keys belonging to the same provider', async () => {
	api.mockReset();
	const { default: Panel } = await import('./GatewayVersions.svelte');
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new Panel({ target });
	try {
		api.mockResolvedValueOnce({
			version: 6,
			key_only: true,
			rows: [
				{
					alias: 'gpt-chat',
					target: null,
					seen: [],
					providers: [
						{ name: 'AnyRouter', key_name: '主线路', key_ref: 'first', target: 'gpt-6.2-sol' },
						{ name: 'AnyRouter', key_name: '备线路', key_ref: 'second', target: 'gpt-6-astra' }
					]
				},
				{
					alias: 'gemini-image',
					image: true,
					target: null,
					seen: [],
					providers: [{ name: 'Google', target: 'gemini-nano-banana-3' }]
				}
			],
			history: []
		});
		target.querySelector('button')!.click();
		await vi.waitFor(() => expect(target.querySelectorAll('.mapping')).toHaveLength(3));
		expect(target.textContent).toContain('gpt-6-astra');
		expect(target.textContent).toContain('gemini-nano-banana-3');
		expect(target.textContent).toContain('主线路');
		expect(target.textContent).toContain('备线路');
		expect(target.textContent).not.toContain('分组默认');
		expect(target.textContent).not.toContain('auto-free');
		expect(target.querySelectorAll('.route-select')).toHaveLength(1);
		const provider = {
			route: 'provider-1',
			provider: 'AnyRouter',
			key_name: '备线路',
			key_ref: 'second',
			endpoint: 'Responses',
			target: 'gpt-6-astra',
			override: 'gpt-6-astra',
			version: 1
		};
		const button = (name: string) =>
			Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === name);
		api.mockResolvedValueOnce({ routes: [provider] });
		button('按密钥管理')!.click();
		await vi.waitFor(() => expect(target.querySelector('.supplier')).toBeTruthy());
		(target.querySelector('.supplier') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(target.querySelector('input')).toBeTruthy());
		const input = target.querySelector('input')!;
		input.value = 'gpt-7-sol';
		input.dispatchEvent(new Event('input'));
		await vi.waitFor(() => expect(button('单独指定型号')?.disabled).toBe(false));
		button('单独指定型号')!.click();
		await vi.waitFor(() => expect(button('确认并复测')).toBeTruthy());
		api.mockResolvedValueOnce({
			...provider,
			version: 2,
			target: 'gpt-7-sol',
			override: 'gpt-7-sol'
		});
		button('确认并复测')!.click();
		await vi.waitFor(() =>
			expect(target.querySelector('.cards')!.textContent).toContain('gpt-7-sol')
		);
		expect(target.querySelector('.cards')!.textContent).toContain('gpt-6.2-sol');
		expect(target.textContent).not.toContain('恢复跟随分组');
	} finally {
		app.$destroy();
		target.remove();
	}
});
