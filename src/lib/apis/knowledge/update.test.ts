import { afterEach, expect, it, vi } from 'vitest';
import { updateKnowledgeById } from './index';

vi.mock('$lib/constants', () => ({ WEBUI_API_BASE_URL: '/api/v1' }));
afterEach(() => vi.unstubAllGlobals());

it('never sends server-owned membership or generation from an old knowledge object', async () => {
	const fetchMock = vi.fn<[string, RequestInit], Promise<Response>>(async () => Response.json({}));
	vi.stubGlobal('fetch', fetchMock);
	const oldPage = { name: 'renamed', data: { file_ids: ['old'] }, meta: { active_index: 'old' } };
	await updateKnowledgeById('token', 'folder', oldPage);
	const [url, init] = fetchMock.mock.calls[0];
	expect(url).toBe('/api/v1/knowledge/folder/update');
	expect(JSON.parse(String(init.body))).toEqual({ name: 'renamed' });

	await updateKnowledgeById('token', 'folder', { access_control: null });
	expect(JSON.parse(String(fetchMock.mock.calls[1][1].body))).toEqual({ access_control: null });
});
