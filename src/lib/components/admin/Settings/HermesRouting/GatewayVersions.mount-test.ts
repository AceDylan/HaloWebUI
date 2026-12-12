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
						{
							name: 'AnyRouter',
							key_name: '备线路',
							key_ref: 'second',
							source: 'gpt*',
							target: 'gpt-6-astra'
						}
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
		expect(target.querySelectorAll('.route-select')).toHaveLength(2);
		const provider = {
			route: 'provider-1',
			source: 'gpt*',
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
		expect(target.textContent).toContain('保存会改变所有匹配该前缀的请求');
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

it('displays tied weights, confirms the shared key change and reorders both chat and image', async () => {
	api.mockReset();
	const { default: Panel } = await import('./GatewayVersions.svelte');
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new Panel({ target });
	const button = (label: string) =>
		Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
	try {
		const entries = [
			{ name: 'Primary', key_ref: 'one', key_name: '文本', priority: 0, weight: 100 },
			{ name: 'Backup', key_ref: 'two', key_name: '共享', priority: 4, weight: 60 },
			{ name: 'Other', key_ref: 'three', key_name: '备用', priority: 4, weight: 40 }
		];
		const rows = ['gpt-chat', 'gpt-image'].map((alias, index) => ({
			alias,
			image: !!index,
			target: null,
			seen: [],
			providers: entries.map((item) => ({ ...item, target: index ? 'gpt-image-2' : 'gpt-6' }))
		}));
		const routes = rows[1].providers.map((item) => ({
			...item,
			provider: item.name,
			endpoint: '图片生成',
			route: 'route-' + item.key_ref,
			override: item.target,
			version: 3,
			manual: true,
			shared: ['gpt-chat']
		}));
		api
			.mockResolvedValueOnce({ version: 2, strategy: 'manual', key_only: true, rows, history: [] })
			.mockResolvedValueOnce({ routes });
		button('查看版本')!.click();
		await vi.waitFor(() => expect(target.textContent).toContain('同级 · 权重 60'));
		expect(target.querySelectorAll('.mapping')[0].textContent).toContain('优先级 0');
		(target.querySelectorAll('.route-select')[1] as HTMLButtonElement).click();
		await vi.waitFor(() => expect(target.querySelectorAll('.supplier')).toHaveLength(3));
		(target.querySelectorAll('.supplier')[1] as HTMLButtonElement).click();
		await vi.waitFor(() => expect(button('设为首选')).toBeTruthy());
		expect(target.querySelector('.priority-editor')?.textContent).toContain('gpt-chat');
		expect(button('校验目录')).toBeTruthy();
		button('设为首选')!.click();
		await vi.waitFor(() => expect(button('保存优先级')?.disabled).toBe(false));
		button('保存优先级')!.click();
		await vi.waitFor(() => expect(button('确认调整优先级')).toBeTruthy());
		expect(api).toHaveBeenCalledTimes(2);
		api.mockResolvedValueOnce({ key_ref: 'two', priority: -1 });
		button('确认调整优先级')!.click();
		await vi.waitFor(() =>
			expect(target.querySelector('.mapping')?.textContent).toContain('优先级 -1')
		);
		expect(api).toHaveBeenLastCalledWith('test', 'route_priority', {
			alias: 'gpt-image',
			version: 2,
			route: 'route-two',
			route_version: 3,
			priority: -1,
			expected_priority: 4
		});
		for (const card of Array.from(target.querySelectorAll('.route'))) {
			expect(card.querySelector('.mapping')?.textContent).toContain('Backup');
		}
	} finally {
		app.$destroy();
		target.remove();
	}
});
