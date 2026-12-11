import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const player = vi.hoisted(() => ({
	toggleSpeech: vi.fn(),
	stopSpeech: vi.fn()
}));

const stateStore = vi.hoisted(() => ({
	current: null as ReturnType<typeof writable<{ id: string | null; status: 'idle' | 'loading' | 'playing' }>> | null
}));

vi.mock('$lib/utils/speech-player', async () => {
	const { writable: makeWritable } = await import('svelte/store');
	const store = makeWritable<{ id: string | null; status: 'idle' | 'loading' | 'playing' }>({
		id: null,
		status: 'idle'
	});
	stateStore.current = store;
	return {
		speechState: { subscribe: store.subscribe },
		toggleSpeech: player.toggleSpeech,
		stopSpeech: player.stopSpeech
	};
});

const { default: SpeakButton } = await import('./SpeakButton.svelte');

let target: HTMLDivElement;
let app: InstanceType<typeof SpeakButton> | undefined;

beforeEach(() => {
	player.toggleSpeech.mockReset();
	player.stopSpeech.mockReset();
	stateStore.current?.set({ id: null, status: 'idle' });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	app?.$destroy();
	app = undefined;
	target.remove();
});

describe('SpeakButton', () => {
	it('renders a root <button> with three-state aria-label and triggers playback via id click()', async () => {
		app = new SpeakButton({
			target,
			props: {
				id: 'speak-button-m1',
				speechId: 'm1',
				content: '测试回答正文',
				model: 'hermes-agent'
			}
		});
		await tick();

		expect(target.firstElementChild?.tagName).toBe('BUTTON');
		const btn = document.getElementById('speak-button-m1') as HTMLButtonElement;
		expect(btn).toBeTruthy();
		expect(btn.getAttribute('aria-label')).toBe('朗读');
		expect(btn.getAttribute('data-speech-state')).toBe('idle');

		// Programmatic click (as used by Chat.svelte auto-playback) starts speech.
		btn.click();
		expect(player.toggleSpeech).toHaveBeenCalledWith(
			expect.objectContaining({
				id: 'm1',
				content: '测试回答正文',
				model: 'hermes-agent'
			})
		);

		// Loading state -> aria-label offers cancel.
		stateStore.current!.set({ id: 'm1', status: 'loading' });
		await tick();
		expect(btn.getAttribute('data-speech-state')).toBe('loading');
		expect(btn.getAttribute('aria-label')).toBe('取消合成');
		expect(btn.textContent).toContain('合成中');

		// Playing state -> aria-label offers stop.
		stateStore.current!.set({ id: 'm1', status: 'playing' });
		await tick();
		expect(btn.getAttribute('data-speech-state')).toBe('playing');
		expect(btn.getAttribute('aria-label')).toBe('停止朗读');
		expect(btn.textContent).toContain('停止');

		// Active state for another message leaves this button idle.
		stateStore.current!.set({ id: 'm2', status: 'playing' });
		await tick();
		expect(btn.getAttribute('data-speech-state')).toBe('idle');
		expect(btn.getAttribute('aria-label')).toBe('朗读');
	});

	it('stops its own speechId on destroy', async () => {
		app = new SpeakButton({
			target,
			props: {
				speechId: 'm-destroy',
				content: '将被卸载的消息',
				iconOnly: true
			}
		});
		await tick();
		expect(target.firstElementChild?.textContent?.trim()).toBe('');

		app.$destroy();
		app = undefined;
		expect(player.stopSpeech).toHaveBeenCalledWith('m-destroy');
	});
});
