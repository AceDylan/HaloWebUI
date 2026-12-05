// Mounts the 视频剧本流程 card in a domino DOM: it shows the server-side setting, says when Hermes'
// models and runners cannot be read, and explains what 「我来拍板」 does in the studio.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/settings/interface?tab=chat');

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false, version: 'test' }));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('$lib/apis/studio-prep', () => ({ getVideoScriptFlow: api.get, setVideoScriptFlow: api.set }));

const el = () => target as HTMLDivElement;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let target: HTMLDivElement | undefined;
let app: { $destroy: () => void } | undefined;

const mount = async () => {
	(globalThis as unknown as { localStorage: { token: string } }).localStorage = { token: 'tok' };
	const { default: Card } = await import('./VideoScriptFlowSetting.svelte');
	const el = document.createElement('div');
	document.body.appendChild(el);
	target = el;
	app = new Card({ target: el });
	for (let i = 0; i < 100 && !api.get.mock.calls.length; i++) await sleep(15);
	await sleep(30);
};

afterEach(() => {
	app?.$destroy();
	target?.remove();
	api.get.mockReset();
});

const options = [
	{ ref: 'hermes:gpt-chat', name: 'gpt-chat（Hermes 默认）', group: 'hermes', available: true },
	{ ref: 'runner:codex', name: 'Codex（Codex）', group: 'runner', available: false, reason: '额度用完' },
	{ ref: 'model:a.claude', name: 'claude · A', group: 'model', available: true }
];

describe('视频剧本流程 setting', () => {
	it('defaults to today\'s flow and reads the setting with its options', async () => {
		api.get.mockResolvedValue({ flow: { writer: '', reviewer: '', approval: 'auto' }, options, hermes_error: '' });
		await mount();
		expect(api.get).toHaveBeenCalledWith('tok');
		expect(el().textContent).toContain('视频剧本流程');
		expect(el().textContent).toContain('默认：gpt-chat（和以前一样）');
		expect(el().textContent).toContain('不复核（和以前一样）');
		expect(el().textContent).toContain('自动：写好（复核后）直接制作');
		expect(el().querySelector('[data-video-flow-approval-note]')).toBeFalsy();
		expect(el().querySelector('[data-video-flow-hermes-error]')).toBeFalsy();
	});

	it('shows a picked runner, the approval note, and when Hermes cannot be read', async () => {
		api.get.mockResolvedValue({
			flow: { writer: 'runner:officlaude', reviewer: 'model:a.claude', approval: 'user' },
			options: options.filter((o) => o.group === 'model'),
			hermes_error: '连不上 Hermes'
		});
		await mount();
		// the stored runner is not offered now: still named
		expect(el().textContent).toContain('officlaude（现在读不到）');
		expect(el().textContent).toContain('HaloWebUI 模型 · claude · A');
		expect(el().querySelector('[data-video-flow-approval-note]')).toBeTruthy();
		expect(el().querySelector('[data-video-flow-hermes-error]')?.textContent).toContain('连不上 Hermes');
	});
});
