// Exercise the actual picker and vault API wrapper; no vault, model or network is used.
import { afterEach, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
let app: { $destroy(): void } | undefined;
afterEach(() => { app?.$destroy(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

it('lists recent ideas and searches inside the selected scope on every request', async () => {
	const calls: URL[] = [];
	vi.stubGlobal('fetch', vi.fn(async (input: string) => {
		const url = new URL(input, 'http://localhost');
		calls.push(url);
		return { ok: true, json: async () => ({enabled: true, notes: [{
			path: '知识库/视频选题/夜色.md', title: '夜色', folder: '知识库/视频选题', snippet: '', updated_at: 0
		}]}) };
	}));
	const Picker = (await import('./VideoIdeaPicker.svelte')).default;
	const { tick } = await import('svelte');
	app = new Picker({target: document.body});
	const host = document.body.querySelector('[data-video-idea-picker]')!;
	host.querySelector('button')!.click();
	await vi.waitFor(() => expect(host.querySelector('[data-video-idea-pick]')).toBeTruthy());
	const input = host.querySelector('input')!;
	input.value = '深睡';
	input.dispatchEvent(new Event('input'));
	await tick();
	const search = Array.from(host.querySelectorAll('button')).find(b => b.textContent === '搜索')!;
	search.click();
	await vi.waitFor(() => expect(calls.length).toBe(2));
	expect(calls.map(u => [u.searchParams.get('scope'), u.searchParams.get('q')])).toEqual([
		['video_ideas', ''], ['video_ideas', '深睡']
	]);
});
