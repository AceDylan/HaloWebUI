import { describe, expect, it } from 'vitest';

import {
	appendReferenceFilesToRequestHistory,
	buildModelImageRequestUrl,
	extractOpenWebUIFileIdFromUrl,
	getImageGenerationReferenceKey,
	getLatestImageGenerationReferenceFiles,
	getMessageImageReferences,
	historyHasInlineDataImages,
	mergeMessageFiles,
	sanitizeImageFileRef
} from './chat-message-files';

// The message-file helpers that used to live inside Chat.svelte, called directly.

describe('message files', () => {
	it('reads the file id out of an API file URL', () => {
		expect(extractOpenWebUIFileIdFromUrl('/api/v1/files/abc/content')).toBe('abc');
		expect(extractOpenWebUIFileIdFromUrl('https://x.test/files/abc?x=1')).toBe('abc');
		expect(extractOpenWebUIFileIdFromUrl('https://x.test/image.png')).toBe(null);
	});

	it('merges the same file met by id, URL or image slot, keeping the fields it had', () => {
		const merged = mergeMessageFiles(
			[{ type: 'image', id: 'f1', url: '/api/v1/files/f1/content', status: 'success' }],
			[
				{ type: 'image', url: '/api/v1/files/f1/content', name: 'a.png', status: '' },
				{ type: 'image', source: 'image_generation', slot_index: 0, url: 'data:image/png;base64,AA' },
				{ type: 'image', source: 'image_generation', slot_index: 0, id: 'f2' }
			]
		);
		expect(merged).toHaveLength(2);
		expect(merged[0]).toMatchObject({ id: 'f1', name: 'a.png', status: 'success' });
		expect(merged[1]).toMatchObject({ id: 'f2', slot_index: 0, url: 'data:image/png;base64,AA' });
	});

	it('stores an image as a file ref and sends a model the file scheme', () => {
		const ref = sanitizeImageFileRef({ type: 'image', url: '/api/v1/files/f1/content', size: 3 });
		expect(ref).toMatchObject({ type: 'image', id: 'f1', size: 3 });
		expect(String(ref?.url)).toMatch(/\/files\/f1\/content$/);
		expect(buildModelImageRequestUrl({ id: 'f1' })).toBe('openwebui-file://f1');
		expect(buildModelImageRequestUrl({ url: 'https://x.test/a.png' })).toBe('https://x.test/a.png');
		expect(sanitizeImageFileRef({ type: 'image' })).toBe(null);
	});

	it('finds the latest generated images to edit, in slot order', () => {
		const history = {
			currentId: 'a2',
			messages: {
				u1: { id: 'u1', role: 'user', parentId: null, childrenIds: ['a2'] },
				a2: {
					id: 'a2',
					role: 'assistant',
					parentId: 'u1',
					childrenIds: [],
					files: [
						{ type: 'image', source: 'image_generation', slot_index: 1, id: 'g2' },
						{ type: 'image', source: 'image_generation', slot_index: 0, id: 'g1' },
						{ type: 'file', id: 'doc' }
					]
				}
			}
		};
		const refs = getLatestImageGenerationReferenceFiles(history);
		expect(refs.map((file) => file.id)).toEqual(['g1', 'g2']);
		expect(getImageGenerationReferenceKey(refs)).toBe('file:g1|file:g2');

		const request = appendReferenceFilesToRequestHistory(history, 'u1', refs);
		expect(request).not.toBe(history);
		expect(request.messages.u1.files.map((file: { id: string }) => file.id)).toEqual(['g1', 'g2']);
		expect(appendReferenceFilesToRequestHistory(history, 'u1', [])).toBe(history);
	});

	it('knows a user message’s recorded image references and inline images in a history', () => {
		expect(getMessageImageReferences({ role: 'user', imageReferences: [] })).toEqual([]);
		expect(getMessageImageReferences({ role: 'user' })).toBe(null);
		expect(
			historyHasInlineDataImages({
				messages: { m: { files: [{ type: 'image', url: 'data:image/png;base64,AA' }] } }
			})
		).toBe(true);
		expect(historyHasInlineDataImages({ messages: { m: { files: [{ type: 'image', url: '/x' }] } } })).toBe(
			false
		);
	});
});
