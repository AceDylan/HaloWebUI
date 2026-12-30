// 置顶小窗 inside the Bookmark Hub: the button has the Hub open it, follows the Hub's word on it, and
// says what to do when the Hub is silent or the browser refused.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const HUB = 'https://hub.example';
const post = vi.fn();
const hub = { postMessage: post };
let app: { $destroy: () => void };
let button: HTMLButtonElement;
const opened = vi.fn();
const say = async (more: Record<string, unknown>) => {
	const { followHubTaskWindow } = await import('$lib/utils/task-window');
	const data = { source: 'hub', type: 'task-window', ...more };
	return followHubTaskWindow({ source: hub, origin: HUB, data } as unknown as MessageEvent);
};
const label = () => button.textContent?.trim();
const click = () => button.dispatchEvent(new window.Event('click'));

beforeEach(async () => {
	vi.clearAllMocks();
	for (const [name, value] of Object.entries({ documentPictureInPicture: {}, top: hub, parent: hub }))
		Object.defineProperty(window, name, { value, configurable: true });
	(await import('$lib/stores')).config.set({ hub_origin: HUB } as never);
	const { default: Button } = await import('./TaskWindowButton.svelte');
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new Button({ target, props: { onOpened: opened } });
	button = target.querySelector('button')!;
});
afterEach(() => {
	vi.useRealTimers();
	app.$destroy();
});

it('has the Hub open the window and close it again', async () => {
	click();
	expect(post).toHaveBeenCalledWith({ source: 'halowebui', type: 'task-window' }, HUB);
	expect(await say({ open: true })).toBe(true);
	await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
	expect(label()).toBe('关闭小窗');
	click();
	await say({ open: false });
	await vi.waitFor(() => expect(label()).toBe('置顶小窗'));
	expect(opened).toHaveBeenCalledTimes(1);
	expect(toast.error).not.toHaveBeenCalled();
});

it('says why it did not open: what the Hub said, or that it said nothing', async () => {
	click();
	await say({ open: false, error: '请再点一次' });
	await vi.waitFor(() => expect(toast.error.mock.calls[0]?.[1].description).toBe('请再点一次'));
	vi.useFakeTimers();
	click();
	await vi.advanceTimersByTimeAsync(3100);
	expect(toast.error.mock.calls[1][1].description).toContain('刷新 Hub');
	expect(get((await import('$lib/utils/task-window')).taskWindowOpen)).toBe(false);
});
