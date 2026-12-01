import { describe, expect, it } from 'vitest';

import {
	buildOpenAIErrorReasons,
	buildOpenAIErrorSuggestion,
	extractOpenAIErrorEvidence,
	extractOpenAIErrorMessage,
	extractOpenAIErrorStatus,
	inferOpenAIErrorFamily
} from './chat-openai-errors';

// The upstream error classification that used to live inside Chat.svelte, called directly.

describe('OpenAI error classification', () => {
	it('takes the message out of the shapes an error arrives in', () => {
		expect(extractOpenAIErrorMessage(null)).toBe('');
		expect(extractOpenAIErrorMessage('plain')).toBe('plain');
		expect(extractOpenAIErrorMessage({ detail: 'from detail' })).toBe('from detail');
		expect(extractOpenAIErrorMessage({ detail: { message: 'nested' } })).toBe('nested');
		expect(extractOpenAIErrorMessage({ error: { message: 'openai' } })).toBe('openai');
		expect(extractOpenAIErrorMessage({ error: 'flat' })).toBe('flat');
		expect(extractOpenAIErrorMessage({ message: 'msg' })).toBe('msg');
		expect(extractOpenAIErrorMessage({ other: 1 })).toBe('{"other":1}');
	});

	it('reads the HTTP status from the message', () => {
		expect(extractOpenAIErrorStatus('Responses API upstream error (429): slow down')).toBe(429);
		expect(extractOpenAIErrorStatus('HTTP 502 from proxy')).toBe(502);
		expect(extractOpenAIErrorStatus('status: 401')).toBe(401);
		expect(extractOpenAIErrorStatus('HTTP 200 but empty')).toBe(null);
		expect(extractOpenAIErrorStatus('no status here')).toBe(null);
	});

	it('sorts errors into families', () => {
		expect(inferOpenAIErrorFamily(null, 'Server disconnected without sending a response')).toBe(
			'upstream_response_lost'
		);
		expect(inferOpenAIErrorFamily(403, '')).toBe('auth_error');
		expect(inferOpenAIErrorFamily(404, '')).toBe('model_not_found');
		expect(inferOpenAIErrorFamily(429, '')).toBe('rate_limited');
		expect(inferOpenAIErrorFamily(524, '')).toBe('cloudflare_timeout');
		expect(inferOpenAIErrorFamily(504, '')).toBe('timeout');
		expect(inferOpenAIErrorFamily(400, '')).toBe('request_incompatible');
		expect(inferOpenAIErrorFamily(503, '')).toBe('upstream_service_error');
		expect(inferOpenAIErrorFamily(null, "Unknown parameter: 'stream_options'")).toBe(
			'request_incompatible'
		);
		expect(inferOpenAIErrorFamily(null, 'something odd')).toBe('upstream_service_error');
	});

	it('collects the evidence a message names', () => {
		expect(
			extractOpenAIErrorEvidence(
				"Responses API upstream error (400) from api.example.com: Unknown parameter: 'reasoning'"
			)
		).toEqual({ interface: 'Responses API', host: 'api.example.com', parameter: 'reasoning' });
		expect(extractOpenAIErrorEvidence('"code": "insufficient_quota"')).toEqual({
			code: 'insufficient_quota'
		});
		expect(extractOpenAIErrorEvidence('nothing')).toEqual({});
	});

	it('names reasons and a suggestion per family', () => {
		expect(buildOpenAIErrorReasons('rate_limited', 429)).toEqual([
			'api_rate_limit',
			'api_quota_exceeded'
		]);
		expect(buildOpenAIErrorReasons('upstream_service_error', 500)).toEqual([
			'api_server_error',
			'proxy_error'
		]);
		expect(buildOpenAIErrorReasons('upstream_service_error', 502)).toEqual([
			'api_upstream_error',
			'proxy_error'
		]);
		expect(buildOpenAIErrorSuggestion('auth_error', 401)).toBe('check_api_key');
		expect(buildOpenAIErrorSuggestion('upstream_service_error', 500)).toBe('retry_or_switch');
		expect(buildOpenAIErrorSuggestion('upstream_service_error', 503)).toBe('wait_retry');
		expect(buildOpenAIErrorSuggestion('upstream_response_lost', null)).toBe(
			'check_upstream_before_retry'
		);
	});
});
