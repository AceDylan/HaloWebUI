/**
 * An upstream (OpenAI-compatible) error in a chat reply: its message, HTTP status, family,
 * evidence (interface, host, parameter, code), likely reasons and the suggestion key. Pure
 * helpers moved verbatim out of Chat.svelte; the title and body, which go through i18n, and
 * handleOpenAIError stayed there.
 */

export const extractOpenAIErrorMessage = (innerError) => {
	if (!innerError) {
		return '';
	}

	if (typeof innerError === 'string') {
		return innerError;
	}

	if (typeof innerError === 'object') {
		if ('detail' in innerError && typeof innerError.detail === 'string') {
			return innerError.detail;
		}
		if (
			'detail' in innerError &&
			innerError.detail &&
			typeof innerError.detail === 'object' &&
			'message' in innerError.detail &&
			typeof innerError.detail.message === 'string'
		) {
			return innerError.detail.message;
		}

		if ('error' in innerError) {
			if (
				typeof innerError.error === 'object' &&
				innerError.error !== null &&
				'message' in innerError.error &&
				typeof innerError.error.message === 'string'
			) {
				return innerError.error.message;
			}

			if (typeof innerError.error === 'string') {
				return innerError.error;
			}
		}

		if ('message' in innerError && typeof innerError.message === 'string') {
			return innerError.message;
		}
	}

	try {
		return JSON.stringify(innerError);
	} catch {
		return String(innerError);
	}
};

export const REQUEST_INCOMPATIBLE_PATTERNS = [
	'unknown parameter',
	'unsupported parameter',
	'unsupported value',
	'unsupported type',
	'invalid value',
	'invalid_request_error',
	'schema',
	'not supported',
	'not support',
	'unexpected field',
	'extra fields',
	'tool_choice',
	'stream_options',
	'response_format',
	'input_image',
	'input_file',
	'messages[',
	'tools['
];

export const extractOpenAIErrorStatus = (errorMessage: string): number | null => {
	const message = `${errorMessage ?? ''}`;
	const patterns = [
		/Responses API upstream error \((\d{3})\)/i,
		/\bHTTP\s*(\d{3})\b/i,
		/\bstatus\s*[:=]\s*(\d{3})\b/i
	];

	for (const pattern of patterns) {
		const match = message.match(pattern);
		if (!match) {
			continue;
		}

		const status = Number.parseInt(match[1], 10);
		if (Number.isFinite(status) && status >= 400) {
			return status;
		}
	}

	return null;
};

export const inferOpenAIErrorFamily = (status: number | null, errorMessage: string): string => {
	const message = `${errorMessage ?? ''}`.toLowerCase();

	if (
		message.includes('server disconnected without sending a response') ||
		message.includes('remote protocol error') ||
		message.includes('connection closed before receiving response') ||
		message.includes('peer closed connection without sending complete message body')
	) {
		return 'upstream_response_lost';
	}
	if (status === 401 || status === 403) {
		return 'auth_error';
	}
	if (status === 404) {
		return 'model_not_found';
	}
	if (status === 429) {
		return 'rate_limited';
	}
	if (status === 524) {
		return 'cloudflare_timeout';
	}
	if (status === 408 || status === 504) {
		return 'timeout';
	}
	if (status === 400) {
		return 'request_incompatible';
	}
	if (status !== null && status >= 500) {
		return 'upstream_service_error';
	}
	if (REQUEST_INCOMPATIBLE_PATTERNS.some((pattern) => message.includes(pattern))) {
		return 'request_incompatible';
	}
	return 'upstream_service_error';
};

export const extractOpenAIErrorEvidence = (errorMessage: string) => {
	const message = `${errorMessage ?? ''}`;
	const lowerMessage = message.toLowerCase();

	const interfaceHint =
		lowerMessage.includes('responses api') || lowerMessage.includes('/responses')
			? 'Responses API'
			: lowerMessage.includes('chat completions') || lowerMessage.includes('/chat/completions')
				? 'Chat Completions API'
				: lowerMessage.includes('embeddings') || lowerMessage.includes('/embeddings')
					? 'Embeddings API'
					: '';

	const host = message.match(/\bfrom\s+([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?\b/i)?.[1] ?? '';
	const parameter =
		message.match(/Unknown parameter:\s*['"]([^'"]+)['"]/i)?.[1] ??
		message.match(/['"]param['"]\s*:\s*['"]([^'"]+)['"]/i)?.[1] ??
		message.match(/\bparameter\s*[:=]?\s*['"]([^'"]+)['"]/i)?.[1] ??
		'';
	const code =
		message.match(/['"]code['"]\s*:\s*['"]([^'"]+)['"]/i)?.[1] ??
		message.match(/\berror code\s*[:=]?\s*([a-z0-9_.-]+)\b/i)?.[1] ??
		'';

	return {
		...(interfaceHint ? { interface: interfaceHint } : {}),
		...(host ? { host } : {}),
		...(parameter ? { parameter } : {}),
		...(code ? { code } : {})
	};
};

export const buildOpenAIErrorReasons = (family: string, status: number | null): string[] => {
	if (family === 'request_incompatible') {
		return [
			'api_request_interface_mismatch',
			'api_request_model_mismatch',
			'api_request_feature_not_supported',
			'api_proxy_schema_mismatch'
		];
	}
	if (family === 'auth_error') {
		return ['api_auth_error'];
	}
	if (family === 'model_not_found') {
		return ['api_model_not_found'];
	}
	if (family === 'rate_limited') {
		return ['api_rate_limit', 'api_quota_exceeded'];
	}
	if (family === 'cloudflare_timeout') {
		return ['api_cloudflare_origin_timeout', 'api_request_timeout', 'proxy_error'];
	}
	if (family === 'timeout') {
		return ['api_request_timeout'];
	}
	if (family === 'upstream_response_lost') {
		return ['api_response_disconnected', 'proxy_error', 'possible_upstream_billed'];
	}
	if (status === 500) {
		return ['api_server_error', 'proxy_error'];
	}
	return ['api_upstream_error', 'proxy_error'];
};

export const buildOpenAIErrorSuggestion = (family: string, status: number | null): string => {
	if (family === 'request_incompatible') {
		return 'check_request_compatibility';
	}
	if (family === 'auth_error') {
		return 'check_api_key';
	}
	if (family === 'rate_limited' || family === 'timeout' || family === 'cloudflare_timeout') {
		return 'wait_retry';
	}
	if (family === 'upstream_response_lost') {
		return 'check_upstream_before_retry';
	}
	if (family === 'upstream_service_error' && status !== null && status >= 500) {
		return status === 500 ? 'retry_or_switch' : 'wait_retry';
	}
	return 'retry_or_switch';
};
