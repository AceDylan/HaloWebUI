// The hermes session list is paged by cursor: these guard the query string the
// modal sends, so a page request can never turn back into "give me the first
// fifty and hide the rest".
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/constants', () => ({ WEBUI_API_BASE_URL: '/api/v1' }));

import { actOnTaskInboxItem, getHermesSessions, getTaskInbox, searchHermesSessionPage, searchHermesSessions } from './index';

const jsonResponse = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});

const stubFetch = (body: unknown, status = 200) => {
	const fetchMock = vi.fn(async () => jsonResponse(body, status));
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
};

const urlOf = (fetchMock: ReturnType<typeof stubFetch>, call = 0) =>
	new URL((fetchMock.mock.calls[call] as unknown as [string])[0], 'http://localhost');

const session = (id: string) => ({
	id,
	source: 'telegram',
	title: id,
	preview: '',
	message_count: 3,
	started_at: 1,
	last_active: 2,
	model: 'hermes',
	imported: false
});

describe('getHermesSessions', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('asks for one page at the requested cursor and passes the token', async () => {
		const fetchMock = stubFetch({
			sessions: [session('s1')],
			offset: 40,
			next_offset: 60,
			has_more: true
		});

		const page = await getHermesSessions('tok', 'cli', { limit: 20, offset: 40 });

		const url = urlOf(fetchMock);
		expect(url.pathname).toBe('/api/v1/hermes/sessions');
		expect(url.searchParams.get('source')).toBe('cli');
		expect(url.searchParams.get('limit')).toBe('20');
		expect(url.searchParams.get('offset')).toBe('40');
		const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok');
		expect(page).toEqual({ sessions: [session('s1')], next_offset: 60, has_more: true });
	});

	it('defaults to the first page of telegram', async () => {
		const fetchMock = stubFetch({ sessions: [], next_offset: 20, has_more: false });

		await getHermesSessions('tok');

		const url = urlOf(fetchMock);
		expect(url.searchParams.get('source')).toBe('telegram');
		expect(url.searchParams.get('offset')).toBe('0');
		expect(url.searchParams.get('limit')).toBe('20');
	});

	it('treats a backend that answers {sessions} alone as a single final page', async () => {
		stubFetch({ sessions: [session('s1'), session('s2')] });

		const page = await getHermesSessions('tok', 'qqbot', { limit: 20, offset: 20 });

		expect(page.has_more).toBe(false);
		expect(page.next_offset).toBe(22); // where those rows ended, not past them
	});

	it('reads an empty page without inventing rows', async () => {
		stubFetch({ sessions: [], next_offset: 100, has_more: false });

		expect(await getHermesSessions('tok', 'cli', { offset: 80 })).toEqual({
			sessions: [],
			next_offset: 100,
			has_more: false
		});
	});

	it('throws the server detail so the modal can show why the page failed', async () => {
		stubFetch({ detail: 'hermes connection is not configured' }, 503);

		await expect(getHermesSessions('tok', 'telegram', { offset: 0 })).rejects.toBe(
			'hermes connection is not configured'
		);
	});
});

describe('getTaskInbox', () => {
	afterEach(() => { vi.unstubAllGlobals(); });

	it('preserves independent source health alongside the usual counts', async () => {
		const source_status = { telegram: 'unavailable', qqbot: 'ok', runner: 'not_applicable' };
		stubFetch({ days: 7, attention: [], running: [], ended: [], source_status });
		expect(await getTaskInbox('tok')).toMatchObject({
			source_status, counts: { attention: 0, running: 0, ended: 0 }
		});
	});

	it('still accepts a full legacy inbox but never calls a malformed HTTP 200 empty', async () => {
		stubFetch({ attention: [], running: [], ended: [] });
		expect((await getTaskInbox('tok')).source_status).toBeUndefined();
		stubFetch({});
		await expect(getTaskInbox('tok')).rejects.toThrow('数据不完整');
	});
});

describe('explicit inbox action', () => {
	afterEach(() => { vi.unstubAllGlobals(); });

	it('never calls the legacy combined stop-and-hide route when the backend lacks hide', async () => {
		const fetch = stubFetch({ detail: 'Not Found' }, 404);
		await expect(actOnTaskInboxItem('tok', 'team:t1', 'hide')).rejects.toBe('Not Found');
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(urlOf(fetch).pathname).toBe('/api/v1/hermes/inbox/action');
		expect(JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string))
			.toEqual({ id: 'team:t1', action: 'hide' });
	});
	it('never sends a chat-only stop, even to servers that ignore unknown fields', async () => {
		const fetch = stubFetch({ detail: 'Not Found' }, 404);
		await expect(actOnTaskInboxItem('tok', 'chat:c', 'stop')).rejects.toThrow('刷新');
		expect(fetch).not.toHaveBeenCalled();
		await expect(actOnTaskInboxItem('tok', 'chat:c', 'stop', 'original-task')).rejects.toBe('Not Found');
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(urlOf(fetch).pathname).toBe('/api/v1/hermes/inbox/stop-instance');
		expect(JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string))
			.toEqual({ id: 'chat:c', stop_ref: 'original-task' });
	});
});

describe('cross-channel search coverage', () => {
	afterEach(() => { vi.unstubAllGlobals(); });
	it('keeps healthy channels while reporting a missing source; older complete responses still work', async () => {
		stubFetch({ sessions: [session('one')], unavailable_sources: ['qqbot'] });
		expect(await searchHermesSessionPage('tok', 'one')).toEqual({ sessions: [session('one')], unavailable: ['qqbot'] });
		stubFetch({ sessions: [session('one')] });
		expect(await searchHermesSessionPage('tok', 'one')).toEqual({ sessions: [session('one')], unavailable: [] });
	});
	it('rejects unavailable individual sources and malformed success envelopes instead of returning empty', async () => {
		stubFetch({ sessions: [], unavailable_sources: ['qqbot'] });
		await expect(searchHermesSessions('tok', 'q', { source: 'qqbot' })).rejects.toThrow('暂不可用');
		stubFetch({});
		await expect(searchHermesSessionPage('tok', 'q')).rejects.toThrow('响应异常');
	});
});
