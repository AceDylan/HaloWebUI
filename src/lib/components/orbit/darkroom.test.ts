import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GalleryImage } from '$lib/utils/image-studio-storage';

const api = vi.hoisted(() => ({ deleteImageStudioItem: vi.fn(), getImageStudioItemPage: vi.fn() }));
vi.mock('$lib/apis/image-studio', () => api);

import { keepBoth, likeness, outIds, outPictures, putOut, rivalOf, sweep } from './darkroom';

const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
	token: 'tok',
	getItem: (key: string) => kept.get(key) ?? null,
	setItem: (key: string, value: string) => void kept.set(key, value),
	removeItem: (key: string) => void kept.delete(key)
});

const NOW = Date.now();
const image = (id: string, prompt: string, more: Partial<GalleryImage> = {}): GalleryImage => ({
	id, prompt, url: `/f/${id}`, model: 'm', size: '', createdAt: NOW, ...more
});

beforeEach(() => {
	kept.clear();
	api.deleteImageStudioItem.mockReset().mockResolvedValue(true);
	api.getImageStudioItemPage.mockReset().mockResolvedValue({ items: [], next: null });
});

describe('暗房留底', () => {
	it('pairs a picture with the one most like it, by its words or its 对比', () => {
		expect(likeness('一只橘猫，趴在窗台上', '一只橘猫趴在窗台上')).toBe(1);
		expect(likeness('一只橘猫趴在窗台上', '雪山下的湖')).toBe(0);
		const cat = image('a', '一只橘猫趴在窗台上晒太阳');
		const all = [cat, image('b', '一只橘猫趴在窗台上晒月亮'), image('c', '雪山下的湖'), image('d', '一只橘猫趴在窗台上晒太阳', { favorite: true })];
		expect(rivalOf(cat, all)?.id).toBe('b');
		expect(rivalOf(all[2], all)).toBeNull();
		// starred ones take no part
		expect(rivalOf(all[3], all)).toBeNull();
		const duel = [image('x', '甲', { compare: { row: 'r', slot: 0, model: 'm' } }), image('y', '乙', { compare: { row: 'r', slot: 1, model: 'n' } })];
		expect(rivalOf(duel[0], duel)?.id).toBe('y');
	});

	it('does not ask again about what is in 待清 or was kept with its pair', () => {
		const two = [image('a', '一只橘猫趴在窗台上'), image('b', '一只橘猫趴在窗台上')];
		keepBoth(['a', 'b']);
		expect(rivalOf(two[0], two)).toBeNull();
		kept.clear();
		putOut('b');
		expect(outIds()).toEqual(['b']);
		expect(rivalOf(two[0], two)).toBeNull();
	});

	it('looks up what is not at hand, and deletes only what the server takes', async () => {
		const known = [image('a', 'x'), image('s', 'x', { favorite: true })];
		for (const id of ['a', 's', 'gone']) putOut(id);
		expect((await outPictures(known)).map((one) => one.id)).toEqual(['a']);
		// starred since, or not in the gallery any more: out of 待清
		expect(outIds()).toEqual(['a']);
		expect(api.deleteImageStudioItem).not.toHaveBeenCalled();

		putOut('b');
		api.deleteImageStudioItem.mockImplementation(async (_t: string, id: string) => {
			if (id === 'b') throw new Error('offline');
			return true;
		});
		expect(await sweep(['a', 'b'])).toEqual(['a']);
		expect(outIds()).toEqual(['b']);
	});
});
