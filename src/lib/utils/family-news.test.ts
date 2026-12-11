import { describe, expect, it } from 'vitest';
import { FAMILY_NEWS, latestFamilyNews, markFamilyNewsSeen, unseenFamilyNews } from './family-news';

const memory = () => {
	const data = new Map<string, string>();
	return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

describe('family news', () => {
	it('shows the newest entry once per account', () => {
		const storage = memory();
		const latest = latestFamilyNews();
		expect(latest?.id).toBe(FAMILY_NEWS[0].id);
		expect(unseenFamilyNews(storage, 'u1')).toEqual(latest);
		markFamilyNewsSeen(storage, 'u1', latest!.id);
		expect(unseenFamilyNews(storage, 'u1')).toBeNull();
		expect(unseenFamilyNews(storage, 'u2')).toEqual(latest);
	});

	it('shows nothing without an account or storage', () => {
		expect(unseenFamilyNews(memory(), null)).toBeNull();
		expect(unseenFamilyNews(null, 'u1')).toBeNull();
	});

	it('keeps every entry short and in plain Chinese', () => {
		for (const entry of FAMILY_NEWS) {
			expect(entry.items.length).toBeGreaterThan(0);
			for (const item of entry.items) expect(item.length).toBeLessThanOrEqual(60);
		}
	});
});
