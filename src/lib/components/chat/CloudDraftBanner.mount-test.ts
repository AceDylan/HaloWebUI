import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
vi.mock('dompurify', () => ({ default: { sanitize: (html: string) => html } }));

const { tick } = await import('svelte');
const { writable } = await import('svelte/store');
const { default: CloudDraftBanner } = await import('./CloudDraftBanner.svelte');

const makeDraft = (overrides: Record<string, unknown> = {}) => ({
	id: 'new',
	title: '草稿标题',
	revision: 'rev-1',
	text: '请帮我整理这周的工作汇报，重点列出已完成事项和风险。',
	files: ['f1'],
	attachments: [
		{
			id: 'f1',
			name: '周报.pdf',
			original: '周报.pdf',
			size: 1024,
			mime: 'application/pdf',
			favorite: false,
			generated: false,
			chat: null,
			created: 1700000000
		}
	],
	dispatch: '',
	models: [],
	origin: '',
	directory: '',
	delivery: '',
	device: '手机',
	device_id: 'dev-phone',
	auto: true,
	at: Math.floor(Date.now() / 1000) - 120,
	...overrides
});

let app: InstanceType<typeof CloudDraftBanner> | null = null;
let target: HTMLDivElement | null = null;

const mount = async (props: Record<string, unknown>) => {
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new CloudDraftBanner({
		target,
		props,
		context: new Map([['i18n', writable({ t: (s: string) => s })]])
	});
	await tick();
};

const button = (label: string) =>
	Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
	target = null;
});

describe('CloudDraftBanner', () => {
	it('shows device source, preview, attachment count and applies directly when local input is empty', async () => {
		const onApply = vi.fn();
		const onDismiss = vi.fn();
		const draft = makeDraft();

		await mount({
			draft,
			deviceId: 'dev-desktop',
			hasLocalContent: false,
			onApply,
			onDismiss
		});

		const banner = target!.querySelector('[data-cloud-draft-banner]')!;
		expect(banner).toBeTruthy();
		expect(banner.textContent).toContain('来自手机的草稿');
		expect(banner.textContent).toContain('2 分钟前');
		expect(banner.textContent).toContain('1 个附件');

		button('载入')!.click();
		await tick();
		expect(onApply).toHaveBeenCalledTimes(1);
		expect(onApply).toHaveBeenCalledWith(draft);
		expect(document.querySelector('[role="dialog"]')).toBeFalsy();
	});

	it('shows same-device label and asks for confirmation before overwriting existing local content', async () => {
		const onApply = vi.fn();
		const onDismiss = vi.fn();
		const draft = makeDraft({ device_id: 'dev-desktop', files: ['f1', 'f2'] });

		await mount({
			draft,
			deviceId: 'dev-desktop',
			hasLocalContent: true,
			onApply,
			onDismiss
		});

		expect(target!.textContent).toContain('上次没发完的草稿');
		expect(target!.textContent).toContain('1 个附件已失效');

		button('载入')!.click();
		await tick();
		expect(onApply).not.toHaveBeenCalled();
		expect(document.querySelector('[role="dialog"]')).toBeTruthy();

		button('替换并载入')!.click();
		await tick();
		await new Promise((r) => setTimeout(r, 10));
		expect(onApply).toHaveBeenCalledTimes(1);
		expect(onApply).toHaveBeenCalledWith(draft);
	});

	it('dismisses the banner and respects busy state', async () => {
		const onApply = vi.fn();
		const onDismiss = vi.fn();
		const draft = makeDraft();

		await mount({
			draft,
			deviceId: 'dev-desktop',
			hasLocalContent: false,
			busy: true,
			onApply,
			onDismiss
		});

		expect(button('载入')!.disabled).toBe(true);
		expect(button('忽略')!.disabled).toBe(true);

		app!.$set({ busy: false });
		await tick();
		button('忽略')!.click();
		expect(onDismiss).toHaveBeenCalledWith(draft);
	});
});
