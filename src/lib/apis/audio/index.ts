import { AUDIO_API_BASE_URL } from '$lib/constants';
import { ensureOkResponse, getErrorDetail, parseJsonResponse } from '../response';

export class AudioApiError extends Error {
	status?: number;
	detail: unknown;
	data?: unknown;

	constructor(message: string, opts?: { status?: number; detail?: unknown; data?: unknown }) {
		super(message);
		this.name = 'AudioApiError';
		this.status = opts?.status;
		this.detail = opts?.detail ?? message;
		this.data = opts?.data;
	}
}

const isAbortError = (err: unknown): boolean =>
	Boolean(
		err &&
			typeof err === 'object' &&
			'name' in err &&
			(err as { name?: unknown }).name === 'AbortError'
	);

const normalizeAudioError = (err: unknown, fallback: string): Error => {
	if (isAbortError(err)) {
		return err instanceof Error ? err : new DOMException('The operation was aborted.', 'AbortError');
	}
	if (err instanceof AudioApiError) {
		return err;
	}
	const status =
		err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
			? (err as { status: number }).status
			: undefined;
	const detail =
		err && typeof err === 'object' && 'detail' in err
			? (err as { detail?: unknown }).detail
			: undefined;
	const data =
		err && typeof err === 'object' && 'data' in err ? (err as { data?: unknown }).data : undefined;
	const message = getErrorDetail(err, fallback);
	return new AudioApiError(message, { status, detail: detail ?? message, data });
};

export type HermesVoiceProviderConfig = {
	kind: 'builtin' | 'command';
	available: boolean;
	unavailable_reason: string;
	editable: string[];
	model?: string;
	voice?: string;
	base_url?: string;
	api_key_configured?: boolean;
	api_key_source?: string;
	voice_options?: string[];
};

export type HermesSttConfig = {
	enabled: boolean;
	provider: string;
	fallback_providers: string[];
	language: string;
	providers: Record<string, HermesVoiceProviderConfig>;
};

export type HermesTtsConfig = {
	provider: string;
	fallback_providers: string[];
	providers: Record<string, HermesVoiceProviderConfig>;
};

export type HermesVoiceConfig = {
	revision: string;
	stt: HermesSttConfig;
	tts: HermesTtsConfig;
};

export type HermesVoiceProviderPatch = {
	model?: string;
	voice?: string;
	base_url?: string;
	api_key?: string;
};

export type HermesVoiceConfigPatch = {
	revision: string;
	stt?: {
		enabled?: boolean;
		provider?: string;
		fallback_providers?: string[];
		language?: string;
		providers?: Record<string, HermesVoiceProviderPatch>;
	};
	tts?: {
		provider?: string;
		fallback_providers?: string[];
		providers?: Record<string, HermesVoiceProviderPatch>;
	};
};

export type AudioConfigPayload = {
	use_hermes_config?: boolean;
	tts: Record<string, unknown>;
	stt: Record<string, unknown>;
};

export type TranscriptionResponse = {
	text: string;
	provider?: string;
	fallback_from?: string | null;
	no_speech?: boolean;
	filename?: string;
};

export type AudioConfigResponse = {
	use_hermes_config?: boolean;
	tts: Record<string, string>;
	stt: Record<string, string>;
};

export const getAudioConfig = async (token: string): Promise<AudioConfigResponse> => {
	try {
		const res = await fetch(`${AUDIO_API_BASE_URL}/config`, {
			method: 'GET',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${token}`
			}
		});
		return await parseJsonResponse<AudioConfigResponse>(res);
	} catch (err) {
		throw normalizeAudioError(err, '读取语音配置失败');
	}
};

export const updateAudioConfig = async (
	token: string,
	payload: AudioConfigPayload
): Promise<AudioConfigResponse> => {
	try {
		const res = await fetch(`${AUDIO_API_BASE_URL}/config/update`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${token}`
			},
			body: JSON.stringify({
				...payload
			})
		});
		return await parseJsonResponse<AudioConfigResponse>(res);
	} catch (err) {
		throw normalizeAudioError(err, '保存语音配置失败');
	}
};

export const getHermesVoiceConfig = async (
	token: string,
	signal?: AbortSignal
): Promise<HermesVoiceConfig> => {
	try {
		const res = await fetch(`${AUDIO_API_BASE_URL}/hermes-config`, {
			method: 'GET',
			signal,
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${token}`
			}
		});
		return await parseJsonResponse<HermesVoiceConfig>(res);
	} catch (err) {
		throw normalizeAudioError(err, '读取 Hermes 语音配置失败');
	}
};

export const updateHermesVoiceConfig = async (
	token: string,
	payload: HermesVoiceConfigPatch,
	signal?: AbortSignal
): Promise<HermesVoiceConfig> => {
	try {
		const res = await fetch(`${AUDIO_API_BASE_URL}/hermes-config`, {
			method: 'PUT',
			signal,
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${token}`
			},
			body: JSON.stringify(payload)
		});
		return await parseJsonResponse<HermesVoiceConfig>(res);
	} catch (err) {
		throw normalizeAudioError(err, '保存 Hermes 语音配置失败');
	}
};

export const transcribeAudio = async (
	token: string,
	file: File,
	language?: string,
	signal?: AbortSignal
): Promise<TranscriptionResponse> => {
	const data = new FormData();
	data.append('file', file);
	if (language) {
		data.append('language', language);
	}

	try {
		const res = await fetch(`${AUDIO_API_BASE_URL}/transcriptions`, {
			signal,
			method: 'POST',
			headers: {
				Accept: 'application/json',
				authorization: `Bearer ${token}`
			},
			body: data
		});
		return await parseJsonResponse<TranscriptionResponse>(res);
	} catch (err) {
		throw normalizeAudioError(err, '语音识别请求失败，请检查网络后重试');
	}
};

export const synthesizeOpenAISpeech = async (
	token: string = '',
	speaker: string = '',
	text: string = '',
	model?: string,
	signal?: AbortSignal
): Promise<Response> => {
	const body: Record<string, string> = { input: text };
	if (speaker) {
		body.voice = speaker;
	}
	if (model) {
		body.model = model;
	}

	try {
		const res = await fetch(`${AUDIO_API_BASE_URL}/speech`, {
			method: 'POST',
			signal,
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify(body)
		});
		return await ensureOkResponse(res);
	} catch (err) {
		throw normalizeAudioError(err, '语音合成请求失败，请稍后重试');
	}
};

interface AvailableModelsResponse {
	models: { name: string; id: string }[] | { id: string }[];
}

export const getModels = async (token: string = ''): Promise<AvailableModelsResponse> => {
	try {
		const res = await fetch(`${AUDIO_API_BASE_URL}/models`, {
			method: 'GET',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${token}`
			}
		});
		return await parseJsonResponse<AvailableModelsResponse>(res);
	} catch (err) {
		throw normalizeAudioError(err, '获取语音模型列表失败');
	}
};

export const getVoices = async (
	token: string = ''
): Promise<{ voices: Array<{ id: string; name: string }> }> => {
	try {
		const res = await fetch(`${AUDIO_API_BASE_URL}/voices`, {
			method: 'GET',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${token}`
			}
		});
		return await parseJsonResponse<{ voices: Array<{ id: string; name: string }> }>(res);
	} catch (err) {
		throw normalizeAudioError(err, '获取音色列表失败');
	}
};
