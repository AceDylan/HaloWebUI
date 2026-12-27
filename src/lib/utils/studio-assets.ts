// Reusable character / style / scene asset cards shared across HaloWebUI's
// Image Studio and Video Studio. Cards are stored per user in
// `/api/v1/image-studio/items?kind=asset_card` and reference existing files by
// URL/fileId without duplicating media files.

import type { ImageStudioItemForm } from './image-studio-storage';

export type AssetCardCategory = 'character' | 'style' | 'scene';

export const ASSET_CARD_CATEGORIES: { key: AssetCardCategory; label: string }[] = [
	{ key: 'character', label: '角色' },
	{ key: 'style', label: '画风' },
	{ key: 'scene', label: '场景' }
];

export const ASSET_CARD_MAX_IMAGES = 4;

export type AssetCardImage = {
	url: string;
	fileId?: string;
	name?: string;
};

export type StudioAssetCard = {
	id: string;
	name: string;
	category: AssetCardCategory;
	images: AssetCardImage[];
	voiceNote?: string;
	description: string;
	/** A 画风 card travels as its words; true also sends its pictures. Other cards always do. */
	attachImages?: boolean;
	createdAt: number;
	updatedAt: number;
};

const FILE_ID_RE = /\/api\/v1\/files\/([^/?#]+)\/content(?:[?#].*)?$/;

export const fileIdFromUrl = (url: string): string | undefined => {
	const m = FILE_ID_RE.exec(String(url || '').trim());
	return m?.[1] ? decodeURIComponent(m[1]) : undefined;
};

const asText = (value: unknown): string =>
	(typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '').trim();

const asCategory = (value: unknown): AssetCardCategory => {
	if (value === 'style' || value === 'scene') return value;
	return 'character';
};

export const categoryLabel = (category: AssetCardCategory): string =>
	ASSET_CARD_CATEGORIES.find((c) => c.key === category)?.label ?? '角色';

export const normalizeAssetCard = (
	raw: unknown,
	fallbackId = '',
	now: number = Date.now()
): StudioAssetCard | null => {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const rec = raw as Record<string, unknown>;
	const id = asText(rec.id) || fallbackId;
	const name = asText(rec.name);
	if (!id || !name) return null;
	const rawImages = Array.isArray(rec.images) ? rec.images : [];
	const seen = new Set<string>();
	const images: AssetCardImage[] = [];
	for (const entry of rawImages) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
		const img = entry as Record<string, unknown>;
		const url = asText(img.url);
		if (!url || seen.has(url)) continue;
		seen.add(url);
		const fileId = asText(img.fileId) || fileIdFromUrl(url);
		const imgName = asText(img.name);
		images.push({
			url,
			...(fileId ? { fileId } : {}),
			...(imgName ? { name: imgName } : {})
		});
		if (images.length >= ASSET_CARD_MAX_IMAGES) break;
	}
	const createdAt = Number(rec.createdAt);
	const updatedAt = Number(rec.updatedAt);
	const voiceNote = asText(rec.voiceNote);
	return {
		id,
		name: name.slice(0, 80),
		category: asCategory(rec.category),
		images,
		...(voiceNote ? { voiceNote: voiceNote.slice(0, 160) } : {}),
		description: asText(rec.description).slice(0, 2000),
		...(rec.attachImages === true ? { attachImages: true } : {}),
		createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : now,
		updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : now
	};
};

/** Normalizes `/api/v1/image-studio/items?kind=asset_card` server rows. */
export const normalizeAssetCardRows = (
	rows: unknown,
	now: number = Date.now()
): StudioAssetCard[] => {
	if (!Array.isArray(rows)) return [];
	const out: StudioAssetCard[] = [];
	const seen = new Set<string>();
	for (const row of rows) {
		if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
		const rec = row as Record<string, unknown>;
		const payload =
			rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)
				? (rec.data as Record<string, unknown>)
				: rec;
		const rowId = asText(rec.id);
		const card = normalizeAssetCard(payload, rowId, now);
		if (!card || seen.has(card.id)) continue;
		seen.add(card.id);
		out.push(card);
	}
	return out.sort((a, b) => b.updatedAt - a.updatedAt);
};

export const assetCardToItemForm = (card: StudioAssetCard): ImageStudioItemForm => ({
	id: card.id,
	kind: 'asset_card',
	data: {
		id: card.id,
		name: card.name,
		category: card.category,
		images: card.images,
		...(card.voiceNote ? { voiceNote: card.voiceNote } : {}),
		description: card.description,
		...(card.attachImages ? { attachImages: true } : {}),
		createdAt: card.createdAt,
		updatedAt: card.updatedAt
	}
});

/**
 * The pictures a card brings along. A 画风 card is meant for other subjects, so it brings only its
 * words unless asked to (its pictures would drag their people and scene into the new one); with no
 * words yet, the pictures are all it has.
 */
export const attachedCardImages = (
	card: Pick<StudioAssetCard, 'category' | 'images' | 'description' | 'attachImages'>
): AssetCardImage[] =>
	card.category !== 'style' || card.attachImages || !card.description.trim() ? card.images : [];

/** Merges selected asset card descriptions with the user's image prompt without mutating input. */
export const composeImagePromptWithAssets = (
	basePrompt: string,
	cards: StudioAssetCard[]
): string => {
	const anchors = (list: StudioAssetCard[]) =>
		list
			.map((card) =>
				`- [${categoryLabel(card.category)}:${card.name}] ${card.description.trim()}`.trimEnd()
			)
			.join('\n');
	const kept = cards.filter((card) => card.category !== 'style');
	const styles = cards.filter((card) => card.category === 'style');
	return [
		basePrompt.trim(),
		kept.length ? `复用设定（请严格保持一致）：\n${anchors(kept)}` : '',
		styles.length
			? `画风（只沿用画法，不沿用参考图里的人物、场景和文字）：\n${anchors(styles)}`
			: ''
	]
		.filter(Boolean)
		.join('\n\n');
};

/** Collects unique reference image URLs from selected asset cards. */
export const collectAssetImageUrls = (
	cards: StudioAssetCard[],
	existingUrls: string[] = [],
	maxTotal = 4
): string[] => {
	const seen = new Set(existingUrls.filter(Boolean));
	const added: string[] = [];
	for (const card of cards) {
		for (const img of attachedCardImages(card)) {
			if (!img.url || seen.has(img.url)) continue;
			if (seen.size >= maxTotal) return added;
			seen.add(img.url);
			added.push(img.url);
		}
	}
	return added;
};

/** Extracts stored HaloWebUI files from asset cards for Video Studio task submission. */
export const collectAssetVideoFiles = (
	cards: StudioAssetCard[],
	existingIds: Iterable<string> = []
): { id: string; name: string; type: string }[] => {
	const seen = new Set(existingIds);
	const files: { id: string; name: string; type: string }[] = [];
	for (const card of cards) {
		attachedCardImages(card).forEach((img, idx) => {
			const id = img.fileId || fileIdFromUrl(img.url);
			if (!id || seen.has(id)) return;
			seen.add(id);
			const ext = img.name && /\.[a-z0-9]+$/i.test(img.name) ? '' : '.png';
			files.push({
				id,
				name: img.name || `${card.name}-${idx + 1}${ext}`,
				type: 'image/png'
			});
		});
	}
	return files;
};

/** Formats selected asset cards into structured instructions for Video Studio's brief. */
export const buildVideoAssetLines = (cards: StudioAssetCard[]): string[] => {
	if (!cards.length) return [];
	const lines = [
		'',
		'## 复用角色与风格资产卡（角色、场景与音色严格保持一致；画风卡是用户指定的画风，只沿用画法，不沿用参考图里的人物、场景和文字）'
	];
	for (const card of cards) {
		const meta: string[] = [];
		const pictures = attachedCardImages(card).length;
		if (pictures)
			meta.push(`参考图 ${pictures} 张（已附在素材中${card.category === 'style' ? '，只看画法' : ''}）`);
		if (card.voiceNote) meta.push(`音色偏好：${card.voiceNote}`);
		const suffix = meta.length ? `（${meta.join(' · ')}）` : '';
		const desc = card.description.trim() ? `：${card.description.trim()}` : '';
		lines.push(`- [${categoryLabel(card.category)}] ${card.name}${suffix}${desc}`);
	}
	return lines;
};
