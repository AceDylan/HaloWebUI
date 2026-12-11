// Mounts the personal audio form and saves it with every choice on "Default". The patch
// must carry '' / {} explicitly: the server deep-merges user settings, so a key left out
// (undefined) keeps the old value — "Default" never replaced a stored Kokoro engine. The
// speech-to-text keys are no longer on this form and must be left out, so they stay as stored.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/settings/audio');

vi.mock('$app/environment', () => ({
	browser: true,
	dev: false,
	building: false,
	version: 'test'
}));
vi.mock('dompurify', () => ({ default: { sanitize: (html: unknown) => String(html ?? '') } }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));
const getVoicesMock = vi.hoisted(() => vi.fn(async () => ({ voices: [] })));
vi.mock('$lib/apis/audio', async (importOriginal) => ({
	...(await importOriginal<any>()),
	getVoices: getVoicesMock
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let target: any;
let app: any;
let saveSettings: ReturnType<typeof vi.fn>;

describe('personal audio settings: "Default" is saved, not dropped', () => {
	beforeAll(async () => {
		const { writable } = await import('svelte/store');
		const stores = await import('$lib/stores');
		stores.user.set({ id: 'u-test', role: 'admin', permissions: {} });
		stores.config.set({
			audio: { stt: { engine: 'openai' }, tts: { engine: 'openai', voice: 'alloy' } }
		} as any);
		stores.settings.set({
			audio: {
				stt: { engine: '', language: '' },
				tts: { engine: '', voice: '', defaultVoice: 'alloy' }
			}
		} as any);
		const i18n = writable({
			language: 'en-US',
			t: (key: string, opts?: Record<string, any>) =>
				typeof opts?.defaultValue === 'string' ? opts.defaultValue : key,
			exists: () => false,
			on: () => {},
			off: () => {}
		});
		saveSettings = vi.fn(async () => {});
		const { default: Form } = await import('./PersonalAudioSettingsForm.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new Form({
			target,
			props: { saveSettings },
			context: new Map<string, any>([['i18n', i18n]])
		});
		await sleep(300);
	});
	afterAll(() => {
		app?.$destroy();
		target?.remove();
	});

	it('sends an empty engine and voice and an empty per-model voice map, and no STT keys', async () => {
		await app.save();
		expect(saveSettings).toHaveBeenCalledTimes(1);
		const patch = saveSettings.mock.calls[0][0];
		expect(patch.audio.tts.engine).toBe('');
		expect(patch.audio.tts.voice).toBe('');
		expect(patch.audio.tts.modelVoices).toEqual({});
		expect(patch.audio).not.toHaveProperty('stt');
		expect(patch).not.toHaveProperty('speechAutoSend');
		// The same object survives the JSON round trip to the server.
		const wire = JSON.parse(JSON.stringify(patch));
		expect(wire.audio.tts).toHaveProperty('engine', '');
	});

	it('shows no speech-to-text or Kokoro.js choices', () => {
		const text = target.textContent;
		for (const label of [
			'STT Settings',
			'Speech-to-Text Engine',
			'STT Language',
			'Instant Auto-Send After Voice Transcription',
			'Kokoro.js (Browser)'
		]) {
			expect(text).not.toContain(label);
		}
		expect(text).toContain('Speech Playback Speed');
	});
});

describe('personal audio settings in Hermes voice mode', () => {
	it('hides voice input, skips getVoices, and preserves stored voice/defaultVoice/modelVoices on save', async () => {
		getVoicesMock.mockClear();
		const { writable } = await import('svelte/store');
		const stores = await import('$lib/stores');
		stores.user.set({ id: 'u-hermes', role: 'admin', permissions: {} } as never);
		stores.config.set({
			audio: {
				use_hermes_config: true,
				stt: { engine: 'hermes' },
				tts: { engine: 'hermes', voice: '' }
			}
		} as never);
		stores.settings.set({
			audio: {
				tts: {
					engine: '',
					playbackRate: 1.25,
					voice: 'Google 普通话（中国大陆）',
					defaultVoice: 'alloy',
					modelVoices: { 'gpt-5': 'nova' }
				}
			},
			responseAutoPlayback: false
		} as never);
		const i18n = writable({
			language: 'zh-CN',
			t: (key: string, opts?: Record<string, unknown>) =>
				typeof opts?.defaultValue === 'string' ? opts.defaultValue : key,
			exists: () => false,
			on: () => {},
			off: () => {}
		});
		const saveHermes = vi.fn(async () => {});
		const { default: Form } = await import('./PersonalAudioSettingsForm.svelte');
		const hermesTarget = document.createElement('div');
		document.body.appendChild(hermesTarget);
		const hermesApp = new Form({
			target: hermesTarget,
			props: { saveSettings: saveHermes },
			context: new Map<string, unknown>([['i18n', i18n]])
		});
		try {
			await sleep(200);
			expect(getVoicesMock).not.toHaveBeenCalled();
			expect(hermesTarget.querySelector('input[list="voice-list"]')).toBeFalsy();
			expect(hermesTarget.textContent).toContain('音色跟随 Hermes 配置');

			await hermesApp.save();
			expect(saveHermes).toHaveBeenCalledTimes(1);
			const patch = saveHermes.mock.calls[0][0];
			expect(patch.audio.tts.voice).toBe('Google 普通话（中国大陆）');
			expect(patch.audio.tts.defaultVoice).toBe('alloy');
			expect(patch.audio.tts.modelVoices).toEqual({ 'gpt-5': 'nova' });
			expect(patch.audio.tts.playbackRate).toBe(1.25);
		} finally {
			hermesApp.$destroy();
			hermesTarget.remove();
		}
	});
});
