import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteReviewedFolder, exportFolderChats, getFolderDeletePreview } from './contents';

vi.mock('$lib/constants', () => ({ WEBUI_API_BASE_URL: '/api' }));
const revision = 'd'.repeat(64);
const fetcher = vi.fn();
beforeEach(() => { vi.stubGlobal('fetch', fetcher); });
afterEach(() => { vi.unstubAllGlobals(); fetcher.mockReset(); });

describe('folder contents API', () => {
	it('rejects an incomplete preview or a success page masquerading as a backup', async () => {
		fetcher.mockResolvedValueOnce(new Response('{"revision":"bad","chats":12}'));
		await expect(getFolderDeletePreview('me', 'one')).rejects.toThrow('Invalid folder preview');
		fetcher.mockResolvedValueOnce(new Response('<html>Login</html>'));
		await expect(exportFolderChats('me', 'one', revision)).rejects.toThrow('Invalid folder backup');
		expect(fetcher.mock.calls[1][0]).toBe('/api/folders/one/export?expected_revision=' + revision);
		fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ format: 'halowebui.chat-backup', version: 1, chats: [] })));
		await expect(exportFolderChats('me', 'one')).rejects.toThrow('Invalid folder backup');
	});
	it('requires a valid server revision and only posts to the guarded endpoint; no fallback on a 404', async () => {
		await expect(deleteReviewedFolder('me', 'one', '')).rejects.toThrow();
		expect(fetcher).not.toHaveBeenCalled();
		fetcher.mockResolvedValueOnce(new Response('{"detail":"Not Found"}', { status: 404 }));
		await expect(deleteReviewedFolder('me', 'one', revision)).rejects.toMatchObject({ status: 404 });
		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(fetcher.mock.calls[0]).toEqual(['/api/folders/one/delete-reviewed', expect.objectContaining({
			method: 'POST', body: JSON.stringify({ expected_revision: revision })
		})]);
	});
});
