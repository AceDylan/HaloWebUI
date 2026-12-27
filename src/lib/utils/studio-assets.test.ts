import { describe, expect, it } from 'vitest';
import {
	assetCardToItemForm,
	attachedCardImages,
	buildVideoAssetLines,
	collectAssetImageUrls,
	collectAssetVideoFiles,
	composeImagePromptWithAssets,
	fileIdFromUrl,
	normalizeAssetCardRows,
	type StudioAssetCard
} from './studio-assets';

const sampleCards: StudioAssetCard[] = [
	{
		id: 'asset_1',
		name: '林晚',
		category: 'character',
		images: [
			{ url: '/api/v1/files/f-hero-1/content', fileId: 'f-hero-1', name: '林晚正视图.png' },
			{ url: '/api/v1/files/f-hero-2/content', name: '林晚侧面.png' }
		],
		voiceNote: '温暖柔和女声',
		description: '青衣束发古风少女，杏眼清冷，腰佩白玉',
		createdAt: 1000,
		updatedAt: 2000
	},
	{
		id: 'asset_2',
		name: '宋画水墨',
		category: 'style',
		images: [{ url: '/api/v1/files/f-style-1/content' }],
		description: '淡彩水墨留白，宣纸肌理，冷青暖金点缀',
		createdAt: 1500,
		updatedAt: 3000
	}
];

describe('studio-assets', () => {
	it('extracts fileId from stored content URLs', () => {
		expect(fileIdFromUrl('/api/v1/files/abc-123/content')).toBe('abc-123');
		expect(fileIdFromUrl('https://halo.example.com/api/v1/files/id_9/content?t=1')).toBe('id_9');
		expect(fileIdFromUrl('https://other.example/img.png')).toBeUndefined();
	});

	it('normalizes server rows sorted by updatedAt desc and deduplicates images', () => {
		const rows = [
			assetCardToItemForm(sampleCards[0]),
			assetCardToItemForm(sampleCards[1]),
			{ id: 'bad', kind: 'asset_card', data: { name: '' } }
		];
		const list = normalizeAssetCardRows(rows, 5000);
		expect(list.map((c) => c.id)).toEqual(['asset_2', 'asset_1']);
		expect(list[1].images[1].fileId).toBe('f-hero-2');
	});

	it('composes image prompt and deduplicates reference URLs up to maxTotal', () => {
		const prompt = composeImagePromptWithAssets('站在竹林细雨中回眸', sampleCards);
		expect(prompt).toContain('站在竹林细雨中回眸');
		expect(prompt).toContain('[角色:林晚] 青衣束发古风少女');
		expect(prompt).toContain('[画风:宋画水墨] 淡彩水墨留白');

		const added = collectAssetImageUrls(sampleCards, ['/api/v1/files/f-hero-1/content'], 2);
		expect(added).toEqual(['/api/v1/files/f-hero-2/content']);
	});

	it('builds video brief lines and extracts video attachment files', () => {
		const lines = buildVideoAssetLines(sampleCards);
		const text = lines.join('\n');
		expect(text).toContain('## 复用角色与风格资产卡');
		expect(text).toContain('[角色] 林晚（参考图 2 张（已附在素材中） · 音色偏好：温暖柔和女声）');
		expect(text).toContain('[画风] 宋画水墨');

		const files = collectAssetVideoFiles(sampleCards, ['f-hero-1']);
		expect(files.map((f) => f.id)).toEqual(['f-hero-2']);
	});

	it('brings a style card as words only, unless asked for its pictures or it has no words', () => {
		const [hero, style] = sampleCards;
		const pictures = style.images.map((img) => img.url);
		const withPictures = { ...style, attachImages: true };
		expect(attachedCardImages(hero)).toBe(hero.images);
		expect(attachedCardImages(style)).toEqual([]);
		expect(attachedCardImages({ ...style, description: ' ' })).toBe(style.images);
		expect(collectAssetImageUrls([style])).toEqual([]);
		expect(collectAssetImageUrls([withPictures])).toEqual(pictures);
		expect(collectAssetVideoFiles([withPictures]).map((f) => f.id)).toEqual(['f-style-1']);

		// the choice survives the server round trip; a card saved before it stays words only
		expect(normalizeAssetCardRows([assetCardToItemForm(withPictures)])[0].attachImages).toBe(true);
		expect(normalizeAssetCardRows([assetCardToItemForm(style)])[0]).not.toHaveProperty('attachImages');
	});

	it('asks to keep a character but only the look of a style card', () => {
		const [hero, style] = sampleCards;
		const both = composeImagePromptWithAssets('雨夜', [style, hero]);
		const [, keep, look] = both.split('\n\n');
		expect(keep).toContain('严格保持一致');
		expect(keep).toContain('[角色:林晚]');
		expect(keep).not.toContain('宋画水墨');
		expect(look).toContain('不沿用参考图里的人物、场景和文字');
		expect(look).toContain('[画风:宋画水墨]');
		expect(composeImagePromptWithAssets('雨夜', [style])).not.toContain('严格保持一致');
		expect(composeImagePromptWithAssets('雨夜', [])).toBe('雨夜');

		const line = (cards: StudioAssetCard[]) => buildVideoAssetLines(cards).at(-1);
		expect(line([style])).toBe('- [画风] 宋画水墨：淡彩水墨留白，宣纸肌理，冷青暖金点缀');
		expect(line([{ ...style, attachImages: true }])).toContain('参考图 1 张（已附在素材中，只看画法）');
	});
});
