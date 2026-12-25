import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/videos');
const trim = vi.hoisted(() => vi.fn());
vi.mock('$lib/apis/video-studio', () => ({ trimLibraryVideo: trim, videoPoster: () => '' }));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

let Modal: typeof import('./VideoTrimModal.svelte').default;
let app: { $destroy(): void } | undefined;
beforeAll(async () => {
	Modal = (await import('./VideoTrimModal.svelte')).default;
}, 60000);
afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
	trim.mockClear();
});

it.each([
	{ button: 0, start: 6, end: 10, head: '00:06.0', tail: '00:10.0' },
	{ button: 1, start: 0, end: 3, head: '00:00.0', tail: '00:03.0' }
])('shows the submitted bounds when button $button hits a deleted gap', async ({
	button, start, end, head, tail
}) => {
	const { tick } = await import('svelte');
	app = new Modal({
		target: document.body,
		props: {
			show: true,
			video: {
				id: 'demo', fileId: 'source', name: 'demo.mp4', url: '/sample', title: 'demo',
				size: 1000, contentType: 'video/mp4', origin: 'hermes', createdAt: 1
			}
		}
	});
	await tick();
	const player = document.querySelector('video')!;
	Object.defineProperties(player, { duration: { value: 10 }, currentTime: { value: 4 } });
	player.dispatchEvent(new Event('loadedmetadata'));
	player.dispatchEvent(new Event('timeupdate'));
	await tick();
	document.querySelector<HTMLButtonElement>('[data-trim-punch-cut]')!.click();
	await tick();
	Array.from(document.querySelectorAll('button'))
		.filter((b) => b.textContent?.trim() === '取当前时刻')[button].click();
	await tick();
	expect(document.querySelector<HTMLInputElement>('[data-trim-head-input]')!.value).toBe(head);
	expect(document.querySelector<HTMLInputElement>('[data-trim-tail-input]')!.value).toBe(tail);
	document.querySelector<HTMLButtonElement>('[data-trim-submit]')!.click();
	expect(trim.mock.calls[0][2].segments).toEqual([{ start, end, mute: false }]);
});
