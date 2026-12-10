import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/constants', () => ({ WEBUI_API_BASE_URL: '/api/v1' }));

import { fileImageGeneration, importLegacyImageStudioItems, setGalleryFavorite } from './index';

const jsonResponse = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});

describe('importLegacyImageStudioItems', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('posts the browser copy to the legacy-migration endpoint', async () => {
		const fetchMock = vi.fn(async () =>
			jsonResponse({
				accepted: true,
				uploaded: 2,
				migration: { user_id: 'u1', source: 'legacy-upload', uploaded: 2, migrated_at: 1 }
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		const items = [
			{ id: 'template_1', kind: 'template' as const, data: { id: 'template_1', name: 'A' } },
			{ id: 'gallery_1', kind: 'gallery' as const, data: { id: 'gallery_1', url: '/x' } }
		];
		const result = await importLegacyImageStudioItems('tok', items);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/v1/image-studio/legacy-migration');
		expect(init.method).toBe('POST');
		expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok');
		expect(JSON.parse(init.body as string)).toEqual({ items });
		expect(result).toEqual({
			accepted: true,
			uploaded: 2,
			migration: { user_id: 'u1', source: 'legacy-upload', uploaded: 2, migrated_at: 1 }
		});
	});

	it('reports a refused upload as not accepted with nothing uploaded', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				jsonResponse({
					accepted: false,
					uploaded: 0,
					migration: { user_id: 'u1', source: 'curated', uploaded: 0, migrated_at: 5 }
				})
			)
		);

		const result = await importLegacyImageStudioItems('tok', [
			{ id: 'template_1', kind: 'template', data: {} }
		]);
		expect(result.accepted).toBe(false);
		expect(result.uploaded).toBe(0);
		expect(result.migration?.source).toBe('curated');
	});

	it('normalizes malformed bodies and throws on HTTP errors', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonResponse({ accepted: 'yes', uploaded: '3x' }))
		);
		const result = await importLegacyImageStudioItems('tok', [
			{ id: 'template_1', kind: 'template', data: {} }
		]);
		expect(result).toEqual({ accepted: false, uploaded: 0, migration: null });

		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonResponse({ detail: 'nope' }, 500))
		);
		await expect(
			importLegacyImageStudioItems('tok', [{ id: 'template_1', kind: 'template', data: {} }])
		).rejects.toBeTruthy();
	});
});

describe('setGalleryFavorite', () => {
	afterEach(() => vi.unstubAllGlobals());
	it('sends just the chosen star; an absent entry is distinct from a failed request', async () => {
		const request = vi.fn()
			.mockResolvedValueOnce(jsonResponse(true))
			.mockResolvedValueOnce(jsonResponse(false))
			.mockResolvedValueOnce(jsonResponse({ detail: 'offline' }, 503))
			.mockResolvedValueOnce(jsonResponse(null));
		vi.stubGlobal('fetch', request);
		await expect(setGalleryFavorite('t', 'g 1', false)).resolves.toBe(true);
		expect(request.mock.calls[0]).toEqual(['/api/v1/image-studio/items/g%201/favorite', {
			method: 'PATCH', headers: expect.objectContaining({ authorization: 'Bearer t' }),
			body: JSON.stringify({ favorite: false })
		}]);
		await expect(setGalleryFavorite('t', 'g2', true)).resolves.toBe(false);
		await expect(setGalleryFavorite('t', 'g2', true)).rejects.toMatchObject({ status: 503 });
		await expect(setGalleryFavorite('t', 'g2', true)).rejects.toThrow();
	});
});

describe('fileImageGeneration', () => {
	afterEach(() => vi.unstubAllGlobals());
	it('uses the create-once route and treats an empty replay differently from an invalid receipt', async () => {
		const request = vi.fn().mockResolvedValueOnce(jsonResponse({ created: false, items: [] }))
			.mockResolvedValueOnce(jsonResponse(null));
		vi.stubGlobal('fetch', request);
		const items = [{ id: 'history_workbench_r1', kind: 'history' as const, data: { id: 'history_workbench_r1' } }];
		await expect(fileImageGeneration('t', 'r1', items)).resolves.toEqual({ created: false, items: [] });
		expect(request.mock.calls[0]).toEqual(['/api/v1/image-studio/generations/file', {
			method: 'POST', headers: expect.objectContaining({ authorization: 'Bearer t' }),
			body: JSON.stringify({ run_id: 'r1', items })
		}]);
		await expect(fileImageGeneration('t', 'r1', items)).rejects.toThrow();
	});
});
