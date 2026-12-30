// 灵感库 (the image studio's tab of pictures with the prompts that made them): what an item is and
// how it becomes a frame on the workbench or a template of the user's own.
import type { ImageTemplate } from './image-templates';
import { IMAGE_TEMPLATE_NAME_MAX_CHARS } from './image-templates';
import { closestRatio } from './image-gallery';
import { IMAGE_FRAME_PRESETS, type ImageFramePreset } from './workspace-image-generation';

export type InspirationItem = {
	id: string;
	title: string;
	category: string;
	subcategory: string;
	width: number;
	height: number;
	prompt: string;
	negative: string;
	/** The prompt speaks of a picture the person has to add (参考图). */
	needs_reference: boolean;
	/** The prompt has places to fill in, like [BRAND NAME]. */
	has_blanks: boolean;
	thumb: string;
};

export type InspirationSummary = {
	ready: boolean;
	total: number;
	categories: {
		name: string;
		count: number;
		subcategories: { name: string; count: number }[];
	}[];
};

/** The places of the mixed order (backend utils/image_inspiration.py SHUFFLE_RANGE). */
export const INSPIRATION_SHUFFLE_RANGE = 1_000_003;

// How far a picture's shape may be from a frame and still take it: 3:4 and 4:5 become 竖版 2:3;
// a long strip or a panorama is nobody's frame and stays on 自动.
export const INSPIRATION_RATIO_TOLERANCE = 0.2;

export const inspirationSize = (item: Pick<InspirationItem, 'width' | 'height'>): string =>
	`${item.width}x${item.height}`;

/** The named frame nearest to a picture's shape; null when none is near (自动). */
export const inspirationFrame = (
	item: Pick<InspirationItem, 'width' | 'height'>
): ImageFramePreset | null => {
	const ratio = closestRatio(
		inspirationSize(item),
		IMAGE_FRAME_PRESETS.map((preset) => preset.ratio ?? ''),
		INSPIRATION_RATIO_TOLERANCE
	);
	return IMAGE_FRAME_PRESETS.find((preset) => preset.ratio === ratio && ratio !== null) ?? null;
};

/** A template of the user's own from an item: its words and frame, nothing about where it came from. */
export const inspirationTemplate = (item: InspirationItem, now = Date.now()): ImageTemplate => {
	const frame = inspirationFrame(item);
	return {
		id: `template_${now}_${Math.random().toString(36).slice(2, 11)}`,
		name: item.title.slice(0, IMAGE_TEMPLATE_NAME_MAX_CHARS) || item.prompt.slice(0, 40),
		tags: inspirationTags(item),
		createdAt: now,
		updatedAt: now,
		config: {
			prompt: item.prompt,
			...(item.negative ? { negativePrompt: item.negative } : {}),
			...(frame?.size ? { size: frame.size } : {}),
			...(frame?.ratio ? { aspectRatio: frame.ratio } : {})
		}
	};
};

export const inspirationTags = (item: Pick<InspirationItem, 'category' | 'subcategory'>): string[] =>
	[...new Set([item.category, item.subcategory])].filter(Boolean);
