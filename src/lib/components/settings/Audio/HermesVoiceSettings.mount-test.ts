import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/settings/audio');

const apiMock = vi.hoisted(() => ({
	getHermesVoiceConfig: vi.fn(),
	updateHermesVoiceConfig: vi.fn()
}));
const backendConfigMock = vi.hoisted(() => ({
	getAuthenticatedBackendConfig: vi.fn(async () => ({
		audio: { use_hermes_config: true, tts: { engine: 'hermes' }, stt: { engine: 'hermes' } }
	}))
}));
const toastMock = vi.hoisted(() => ({
	info: vi.fn(),
	error: vi.fn(),
	success: vi.fn(),
	warning: vi.fn()
}));
const playerMock = vi.hoisted(() => ({
	toggleSpeech: vi.fn(),
	stopSpeech: vi.fn()
}));

vi.mock('$lib/apis', () => backendConfigMock);
vi.mock('$lib/apis/audio', async (original) => ({
	...(await original<typeof import('$lib/apis/audio')>()),
	getHermesVoiceConfig: apiMock.getHermesVoiceConfig,
	updateHermesVoiceConfig: apiMock.updateHermesVoiceConfig
}));
vi.mock('svelte-sonner', () => ({ toast: toastMock }));
vi.mock('$lib/utils/speech-player', async () => {
	const { writable: makeWritable } = await import('svelte/store');
	const store = makeWritable({ id: null, status: 'idle' });
	return {
		speechState: { subscribe: store.subscribe },
		toggleSpeech: playerMock.toggleSpeech,
		stopSpeech: playerMock.stopSpeech
	};
});

const { AudioApiError } = await import('$lib/apis/audio');
const { default: HermesVoiceSettings } = await import('./HermesVoiceSettings.svelte');

const sampleConfig = (overrides: Record<string, unknown> = {}) => ({
	revision: 'rev-1',
	stt: {
		enabled: true,
		provider: 'gemini',
		fallback_providers: ['openai'],
		language: '',
		providers: {
			gemini: {
				kind: 'builtin' as const,
				available: true,
				unavailable_reason: '',
				editable: ['model', 'base_url', 'api_key'],
				model: 'gemini-3.5-transcribe',
				base_url: 'http://127.0.0.1:8317/v1beta',
				api_key_configured: true,
				api_key_source: 'env:STT_GEMINI_API_KEY'
			},
			openai: {
				kind: 'builtin' as const,
				available: true,
				unavailable_reason: '',
				editable: ['model', 'base_url', 'api_key'],
				model: 'SenseVoiceSmall',
				base_url: 'https://api.siliconflow.cn/v1',
				api_key_configured: true,
				api_key_source: 'env:VOICE_TOOLS_OPENAI_KEY'
			},
			groq: {
				kind: 'builtin' as const,
				available: false,
				unavailable_reason: '没有配置密钥',
				editable: ['model'],
				model: '',
				api_key_configured: false,
				api_key_source: 'none'
			}
		}
	},
	tts: {
		provider: 'gemini',
		fallback_providers: ['openai'],
		providers: {
			gemini: {
				kind: 'builtin' as const,
				available: true,
				unavailable_reason: '',
				editable: ['model', 'voice', 'base_url', 'api_key'],
				model: 'gemini-3.8-flash-tts',
				voice: 'Kore',
				base_url: 'http://127.0.0.1:8317/v1beta',
				api_key_configured: true,
				api_key_source: 'env:TTS_GEMINI_API_KEY',
				voice_options: ['Kore', 'Puck']
			},
			mimo: {
				kind: 'command' as const,
				available: true,
				unavailable_reason: '',
				editable: ['model', 'voice'],
				model: 'mimo-v2.5-tts',
				voice: '茉莉',
				voice_options: ['茉莉', '冰糖']
			}
		}
	},
	...overrides
});

let target: HTMLDivElement;
let app: InstanceType<typeof HermesVoiceSettings> | undefined;

const wait = async () => {
	await tick();
	await Promise.resolve();
	await Promise.resolve();
	await tick();
};

const mount = async () => {
	app = new HermesVoiceSettings({
		target,
		context: new Map([['i18n', writable({ t: (s: string) => s })]])
	});
	await wait();
};

beforeEach(() => {
	apiMock.getHermesVoiceConfig.mockReset();
	apiMock.updateHermesVoiceConfig.mockReset();
	backendConfigMock.getAuthenticatedBackendConfig.mockClear();
	toastMock.info.mockReset();
	toastMock.error.mockReset();
	playerMock.toggleSpeech.mockReset();
	playerMock.stopSpeech.mockReset();
	localStorage.token = 'admin-token';
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	app?.$destroy();
	app = undefined;
	target.remove();
});

describe('HermesVoiceSettings', () => {
	it('never displays secret keys, shows unavailable reason, and submits only changed fields', async () => {
		apiMock.getHermesVoiceConfig.mockResolvedValueOnce(sampleConfig());
		const updated = sampleConfig({ revision: 'rev-2' });
		updated.tts.providers.gemini.voice = 'Puck';
		apiMock.updateHermesVoiceConfig.mockResolvedValueOnce(updated);

		await mount();

		// API key inputs start empty and never expose secrets.
		const keyInputs = Array.from(target.querySelectorAll('input.password')) as HTMLInputElement[];
		expect(keyInputs.length).toBeGreaterThan(0);
		for (const input of keyInputs) {
			expect(input.value).toBe('');
		}
		expect(target.textContent).toContain('已配置（env:STT_GEMINI_API_KEY）');
		expect(target.textContent).toContain('没有配置密钥');

		// Unavailable provider option is disabled.
		const groqOpt = target.querySelector('#hermes-stt-provider option[value="groq"]') as HTMLOptionElement;
		expect(groqOpt?.disabled).toBe(true);

		// Edit only TTS gemini voice -> preview button is disabled until saved, and PUT sends minimal diff.
		const voiceInput = target.querySelector('#hermes-tts-gemini-voice') as HTMLInputElement;
		voiceInput.value = 'Puck';
		voiceInput.dispatchEvent(new Event('input', { bubbles: true }));
		await tick();

		const previewBtn = target.querySelector('[data-hermes-voice-preview]') as HTMLButtonElement;
		expect(previewBtn.disabled).toBe(true);

		await app!.save();
		expect(apiMock.updateHermesVoiceConfig).toHaveBeenCalledOnce();
		expect(apiMock.updateHermesVoiceConfig).toHaveBeenCalledWith('admin-token', {
			revision: 'rev-1',
			tts: {
				providers: {
					gemini: { voice: 'Puck' }
				}
			}
		});
		expect(backendConfigMock.getAuthenticatedBackendConfig).toHaveBeenCalledOnce();
		await tick();
		expect(previewBtn.disabled).toBe(false);
	});

	it('preserves user edits across 409 conflict refresh and saves with the new revision', async () => {
		const updatedServer = sampleConfig({ revision: 'rev-2' });
		updatedServer.tts.providers.gemini.voice = 'Puck';
		const savedResult = sampleConfig({ revision: 'rev-3' });
		savedResult.stt.language = 'zh';
		savedResult.tts.providers.gemini.voice = 'Puck';

		apiMock.getHermesVoiceConfig
			.mockResolvedValueOnce(sampleConfig())
			.mockResolvedValueOnce(updatedServer);
		apiMock.updateHermesVoiceConfig
			.mockRejectedValueOnce(new AudioApiError('Hermes 的语音配置或上传状态已改变', { status: 409 }))
			.mockResolvedValueOnce(savedResult);

		await mount();

		const langInput = target.querySelector('#hermes-stt-language') as HTMLInputElement;
		langInput.value = 'zh';
		langInput.dispatchEvent(new Event('input', { bubbles: true }));
		const sttKeyInput = target.querySelector(
			'[data-hermes-stt-provider="gemini"] input.password'
		) as HTMLInputElement;
		sttKeyInput.value = 'sk-fresh-stt-key';
		sttKeyInput.dispatchEvent(new Event('input', { bubbles: true }));
		await tick();

		await expect(app!.save()).rejects.toThrow('已为你保留输入');
		await tick();

		expect(target.querySelector('[data-hermes-voice-conflict]')).toBeTruthy();
		expect(langInput.value).toBe('zh');
		expect(sttKeyInput.value).toBe('sk-fresh-stt-key');

		const refreshBtn = target.querySelector('[data-hermes-voice-refresh]') as HTMLButtonElement;
		refreshBtn.click();
		await wait();

		expect(target.querySelector('[data-hermes-voice-conflict]')).toBeFalsy();
		expect((target.querySelector('#hermes-stt-language') as HTMLInputElement).value).toBe('zh');
		expect(
			(target.querySelector('[data-hermes-stt-provider="gemini"] input.password') as HTMLInputElement)
				.value
		).toBe('sk-fresh-stt-key');
		expect((target.querySelector('#hermes-tts-gemini-voice') as HTMLInputElement).value).toBe(
			'Puck'
		);

		await app!.save();
		expect(apiMock.updateHermesVoiceConfig).toHaveBeenCalledTimes(2);
		expect(apiMock.updateHermesVoiceConfig).toHaveBeenLastCalledWith('admin-token', {
			revision: 'rev-2',
			stt: {
				language: 'zh',
				providers: {
					gemini: {
						api_key: 'sk-fresh-stt-key'
					}
				}
			}
		});
	});

	it('shows error details and allows retry when initial load fails', async () => {
		apiMock.getHermesVoiceConfig
			.mockRejectedValueOnce(new AudioApiError('Hermes 网关还没有加载语音接口，请重载 Hermes 网关', { status: 501 }))
			.mockResolvedValueOnce(sampleConfig());

		await mount();

		expect(target.querySelector('[data-hermes-voice-error]')?.textContent).toContain(
			'请重载 Hermes 网关'
		);
		const retryBtn = target.querySelector('[data-hermes-voice-retry]') as HTMLButtonElement;
		retryBtn.click();
		await wait();

		expect(apiMock.getHermesVoiceConfig).toHaveBeenCalledTimes(2);
		expect(target.querySelector('[data-hermes-voice-settings]')).toBeTruthy();
	});
});
