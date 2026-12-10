import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAuthenticatedBackendConfig } from './index';

vi.mock('$lib/constants', () => ({ WEBUI_API_BASE_URL: '/api/v1', WEBUI_BASE_URL: '' }));
vi.mock('$lib/utils', () => ({ convertOpenApiToToolPayload: vi.fn() }));
const request = vi.fn();
let token: string | null;
const full = {
	status: true,
	default_prompt_suggestions: [],
	features: { enable_agent_teams: true }
};
beforeEach(() => {
	token = 'active-session';
	request.mockReset();
	vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'token' ? token : null) });
	vi.stubGlobal('fetch', request);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('signed-in settings refresh', () => {
	it('keeps capabilities when the browser cannot send a cookie', async () => {
		request.mockImplementation(async (_url, options) =>
			Response.json(
				options.headers.authorization === 'Bearer active-session'
					? full
					: { status: true, features: {} }
			)
		);
		await expect(getAuthenticatedBackendConfig()).resolves.toEqual(full);
	});
	it('does not replace capabilities with a public response, even on HTTP 200', async () => {
		request.mockResolvedValue(Response.json({ status: true, features: {} }));
		await expect(getAuthenticatedBackendConfig()).rejects.toThrow();
	});
	it('propagates HTTP failures instead of falling back to a public request', async () => {
		request.mockResolvedValue(new Response('', { status: 401 }));
		await expect(getAuthenticatedBackendConfig()).rejects.toMatchObject({ status: 401 });
		expect(request).toHaveBeenCalledTimes(1);
	});
	it('does not use the previous account’s late response', async () => {
		request.mockImplementation(async () => {
			token = 'other-session';
			return Response.json(full);
		});
		await expect(getAuthenticatedBackendConfig()).rejects.toThrow();
	});
	it('does not send an anonymous refresh when the local session went away', async () => {
		token = null;
		await expect(getAuthenticatedBackendConfig()).rejects.toThrow();
		expect(request).not.toHaveBeenCalled();
	});
});
