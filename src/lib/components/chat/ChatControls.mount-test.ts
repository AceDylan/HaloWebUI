// The desktop side pane: closed while it is still being rebuilt for a wider panel, it must stay
// closed. It used to widen anyway and leave an empty strip beside the chat.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SvelteComponent } from 'svelte';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
	observe() {}
	disconnect() {}
};

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('paneforge', async () => ({
	Pane: (await import('$lib/test-support/PaneStub.svelte')).default,
	PaneResizer: (await import('$lib/test-support/PassThrough.svelte')).default
}));
const stub = vi.hoisted(() => async () => ({
	default: (await import('$lib/test-support/PassThrough.svelte')).default
}));
vi.mock('./Controls/Controls.svelte', stub);
vi.mock('./MessageInput/CallOverlay.svelte', stub);
vi.mock('./Messages/CitationDetail.svelte', stub);
vi.mock('./Artifacts.svelte', stub);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ChatControls: typeof import('./ChatControls.svelte').default;
let stores: typeof import('$lib/stores');
let app: SvelteComponent & { openPane: () => Promise<void> };

beforeAll(async () => {
	stores = await import('$lib/stores');
	ChatControls = (await import('./ChatControls.svelte')).default;
}, 60000);

beforeEach(async () => {
	document.body.innerHTML = '<div id="chat-container"></div><div id="target"></div>';
	Object.defineProperty(document.getElementById('chat-container')!, 'clientWidth', { value: 1172 });
	Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
	app = new ChatControls({
		target: document.getElementById('target')!,
		props: {
			history: { currentId: null, messages: {} },
			chatId: 'chat-1',
			eventTarget: new EventTarget(),
			submitPrompt: () => {},
			stopResponse: () => {},
			showMessage: () => {},
			pane: null
		},
		context: new Map([['i18n', writable({ t: (s: string) => s })]])
	});
	await sleep(20);
});

afterEach(() => app?.$destroy());

const paneSize = () => Number(document.querySelector('[data-pane-size]')?.getAttribute('data-pane-size'));

describe('ChatControls side pane', () => {
	it('widens for the preview panel', async () => {
		stores.showArtifacts.set(true);
		stores.showControls.set(true);
		await app.openPane();
		await sleep(20);
		expect(paneSize()).toBeGreaterThan(50);
	});

	it('stays closed when it is closed before it finished opening', async () => {
		stores.showArtifacts.set(true);
		stores.showControls.set(true);
		const opening = app.openPane();
		stores.showControls.set(false);
		stores.showArtifacts.set(false);
		await opening;
		await sleep(20);
		expect(paneSize()).toBe(0);
	});
});
