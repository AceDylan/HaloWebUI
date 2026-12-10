import { IMAGES_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from '../response';
import { CONNECTION_LOST, RECEIPT_ABSENT, RECEIPT_UNKNOWN, receiptAbsent } from '$lib/utils/image-studio-run';

export type ImageGenerationRequest = {
	prompt: string;
	model?: string;
	model_ref?: Record<string, unknown>;
	size?: string;
	image_size?: '512' | '1K' | '2K' | '4K' | string;
	aspect_ratio?: string;
	resolution?: string;
	n?: number;
	negative_prompt?: string;
	credential_source?: 'auto' | 'personal' | 'shared';
	connection_index?: number;
	steps?: number;
	background?: string;
	quality?: 'auto' | 'low' | 'medium' | 'high' | string;
	// 'gif' asks gpt-image for an animation; absent is a still image.
	output_format?: string;
	image_route_mode?: 'auto' | 'generations' | 'chat' | 'responses' | 'edits' | string;
	// Source / reference images (file content URLs): the request becomes an edit.
	image_url?: string;
	image_urls?: string[];
	// The same id sent again joins that run on the server instead of generating twice.
	client_request_id?: string;
};

export type ImageUsageConfig = {
	enabled: boolean;
	shared_key: {
		enabled: boolean;
		available: boolean;
		providers?: Record<string, boolean>;
	};
	personal_key: {
		supported: boolean;
		providers?: string[];
	};
};

export type ImageModelCapabilityOverride = {
	supports_background?: boolean;
	supports_quality?: boolean;
	supports_batch?: boolean;
	supports_image_size?: boolean;
	supports_resolution?: boolean;
	text_output_supported?: boolean;
	size_mode?: 'exact' | 'aspect_ratio' | 'unsupported' | string;
	/** 执行期"学习式降级"写回的不支持档位标记，如 "size:4096x4096"。 */
	_learned_unsupported?: string[];
	[key: string]: unknown;
};

export type ImageGenerationConfig = {
	IMAGE_MODEL_FILTER_REGEX?: string | null;
	/** 每模型能力覆盖表：key 形如 "openai:gpt-image-3" / "gemini-3*"。 */
	IMAGES_MODEL_CAPABILITY_OVERRIDES?: Record<string, ImageModelCapabilityOverride>;
};

export type ImageGenerationModel = {
	id: string;
	name?: string;
	selection_id?: string;
	selection_key?: string;
	legacy_id?: string | null;
	legacy_ids?: string[];
	model_ref?: Record<string, unknown> | null;
	provider?: 'openai' | 'gemini' | 'grok' | string | null;
	generation_mode?: string;
	detection_method?: string;
	supports_background?: boolean;
	supports_quality?: boolean;
	supports_batch?: boolean;
	size_mode?: 'exact' | 'aspect_ratio' | 'unsupported' | string;
	supports_image_size?: boolean;
	supports_resolution?: boolean;
	supported_image_routes?: string[];
	default_image_route?: string | null;
	reference_image_default_route?: string | null;
	text_output_supported?: boolean;
	/** 后端已对该条目应用了管理员/学习覆盖（覆盖优先级高于元数据与启发式）。 */
	capability_override_applied?: boolean;
	/** 学习到的不支持档位标记，如 "size:4096x4096"，前端据此过滤档位。 */
	learned_unsupported?: string[];
	source?: 'settings' | 'personal' | 'shared' | string | null;
	connection_index?: number | null;
	connection_name?: string | null;
	connection_icon?: string | null;
};

export const getConfig = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${IMAGES_API_BASE_URL}/config`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			...(token && { authorization: `Bearer ${token}` })
		}
	})
		.then(parseJsonResponse)
		.catch((err) => {
			console.log(err);
			error = err;
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getImageUsageConfig = async (token: string = ''): Promise<ImageUsageConfig> => {
	let error = null;

	const res = await fetch(`${IMAGES_API_BASE_URL}/usage/config`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			...(token && { authorization: `Bearer ${token}` })
		}
	})
		.then(parseJsonResponse)
		.catch((err) => {
			console.log(err);
			if ('detail' in err) {
				error = err.detail;
			} else {
				error = 'Server connection failed';
			}
			return null;
		});

	if (error) {
		throw error;
	}

	return res as ImageUsageConfig;
};

export const updateConfig = async (token: string = '', config: object) => {
	let error = null;

	const res = await fetch(`${IMAGES_API_BASE_URL}/config/update`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			...(token && { authorization: `Bearer ${token}` })
		},
		body: JSON.stringify({
			...config
		})
	})
		.then(parseJsonResponse)
		.catch((err) => {
			console.log(err);
			if ('detail' in err) {
				error = err.detail;
			} else {
				error = 'Server connection failed';
			}
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const verifyConfigUrl = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${IMAGES_API_BASE_URL}/config/url/verify`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			...(token && { authorization: `Bearer ${token}` })
		}
	})
		.then(parseJsonResponse)
		.catch((err) => {
			console.log(err);
			if ('detail' in err) {
				error = err.detail;
			} else {
				error = 'Server connection failed';
			}
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getImageGenerationConfig = async (
	token: string = ''
): Promise<ImageGenerationConfig> => {
	let error = null;

	const res = await fetch(`${IMAGES_API_BASE_URL}/image/config`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			...(token && { authorization: `Bearer ${token}` })
		}
	})
		.then(parseJsonResponse)
		.catch((err) => {
			console.log(err);
			if ('detail' in err) {
				error = err.detail;
			} else {
				error = 'Server connection failed';
			}
			return null;
		});

	if (error) {
		throw error;
	}

	return res as ImageGenerationConfig;
};

export const updateImageGenerationConfig = async (
	token: string = '',
	config: ImageGenerationConfig
): Promise<ImageGenerationConfig> => {
	let error = null;

	const res = await fetch(`${IMAGES_API_BASE_URL}/image/config/update`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			...(token && { authorization: `Bearer ${token}` })
		},
		body: JSON.stringify({ ...config })
	})
		.then(parseJsonResponse)
		.catch((err) => {
			console.log(err);
			if ('detail' in err) {
				error = err.detail;
			} else {
				error = 'Server connection failed';
			}
			return null;
		});

	if (error) {
		throw error;
	}

	return res as ImageGenerationConfig;
};

export const getImageGenerationModels = async (
	token: string = '',
	params: {
		context?: 'settings' | 'runtime' | string;
		credentialSource?: 'auto' | 'personal' | 'shared' | string;
		connectionIndex?: number | null;
		search?: string;
	} = {}
): Promise<ImageGenerationModel[]> => {
	let error = null;
	const query = new URLSearchParams();

	if (params.context) {
		query.set('context', `${params.context}`);
	}
	if (params.credentialSource) {
		query.set('credential_source', `${params.credentialSource}`);
	}
	if (Number.isInteger(params.connectionIndex)) {
		query.set('connection_index', `${params.connectionIndex}`);
	}
	if (params.search?.trim()) {
		query.set('search', params.search.trim());
	}

	const suffix = query.toString() ? `?${query.toString()}` : '';

	const res = await fetch(`${IMAGES_API_BASE_URL}/models${suffix}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			...(token && { authorization: `Bearer ${token}` })
		}
	})
		.then(parseJsonResponse)
		.catch((err) => {
			console.log(err);
			if ('detail' in err) {
				error = err.detail;
			} else {
				error = 'Server connection failed';
			}
			return null;
		});

	if (error) {
		throw error;
	}

	return (res ?? []) as ImageGenerationModel[];
};

export const imageGenerations = async (
	token: string = '',
	request: string | ImageGenerationRequest
) => {
	let error = null;

	const payload =
		typeof request === 'string'
			? {
					prompt: request
				}
			: request;

	const res = await fetch(`${IMAGES_API_BASE_URL}/generations`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			...(token && { authorization: `Bearer ${token}` })
		},
		body: JSON.stringify(payload)
	})
		.then(parseJsonResponse<{ url: string; size?: string }[]>)
		.catch((err) => {
			console.log(err);
			if (typeof request === 'object' && request.client_request_id &&
				[502, 503, 504, 408].includes(err?.status)) {
				error = CONNECTION_LOST;
			} else if (err && typeof err === 'object' && 'detail' in err) {
				error = err.detail;
			} else {
				error = 'Server connection failed';
			}
			return null;
		});

	if (error) {
		throw error;
	}

	if (typeof request === 'object' && request.client_request_id && !Array.isArray(res)) throw CONNECTION_LOST;
	return res;
};

// A timeout, a different worker or a restart may lose the receipt. A lookup never submits
// the payload, even when the original generation cannot be found.
export const joinImageGeneration = async (token: string, runId: string, startedAt: number) => {
	const receipt = await fetch(`${IMAGES_API_BASE_URL}/generations/${encodeURIComponent(runId)}`, {
		cache: 'no-store',
		headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
	}).then(parseJsonResponse<{ state: string; images?: { url: string; size?: string }[]; detail?: unknown; covers_seconds?: number }>)
		.catch(() => { throw CONNECTION_LOST; });
	if (receipt?.state === 'failed') throw receipt.detail ?? 'Image generation failed';
	if (receipt?.state === 'done' && Array.isArray(receipt.images)) return receipt.images;
	throw receiptAbsent(receipt?.covers_seconds, startedAt) ? RECEIPT_ABSENT : RECEIPT_UNKNOWN;
};
