/**
 * The frames (画幅) a picture is asked in, shared by the chat's image panel and the image studio.
 * gpt-image on the cch route draws about 1.57 MP whatever `size` says, in the shape the prompt
 * describes (routers/images.py says the frame in words), so a frame is a shape, not pixels:
 * 自动 sends nothing and the description decides; 方形 / 竖版 / 横版 send their standard size;
 * 故事版 / 宽屏 have no standard size and send only `aspect_ratio`.
 */
export type ImageFrameId = 'auto' | 'square' | 'portrait' | 'story' | 'landscape' | 'wide';

export type ImageFramePreset = {
	id: ImageFrameId;
	labelZh: string;
	labelEn: string;
	ratio: string | null;
	size: string | null;
	/** Tailwind aspect class of the chat panel's little frame drawing. */
	preview: string;
};

export const IMAGE_FRAME_PRESETS: readonly ImageFramePreset[] = [
	{ id: 'auto', labelZh: '自动', labelEn: 'Auto', ratio: null, size: null, preview: 'aspect-[4/3]' },
	{
		id: 'square',
		labelZh: '方形',
		labelEn: 'Square',
		ratio: '1:1',
		size: '1024x1024',
		preview: 'aspect-square'
	},
	{
		id: 'portrait',
		labelZh: '竖版',
		labelEn: 'Portrait',
		ratio: '2:3',
		size: '1024x1536',
		preview: 'aspect-[2/3]'
	},
	{ id: 'story', labelZh: '故事版', labelEn: 'Story', ratio: '9:16', size: null, preview: 'aspect-[9/16]' },
	{
		id: 'landscape',
		labelZh: '横版',
		labelEn: 'Landscape',
		ratio: '3:2',
		size: '1536x1024',
		preview: 'aspect-[3/2]'
	},
	{ id: 'wide', labelZh: '宽屏', labelEn: 'Wide', ratio: '16:9', size: null, preview: 'aspect-[16/9]' }
];

/** The studio's way out of the frames: an exact WxH typed in, for upstreams that draw it. */
export const IMAGE_FRAME_CUSTOM = 'custom';
export type ImageFrameChoice = ImageFrameId | typeof IMAGE_FRAME_CUSTOM;

export const getImageFramePreset = (id: unknown): ImageFramePreset | null =>
	IMAGE_FRAME_PRESETS.find((preset) => preset.id === id) ?? null;

export const isImageFrameChoice = (value: unknown): value is ImageFrameChoice =>
	value === IMAGE_FRAME_CUSTOM || Boolean(getImageFramePreset(value));

/** Whether `ratio` is one of the frames' (a chat on gpt-image takes no other). */
export const isImageFrameRatio = (ratio: unknown): boolean =>
	IMAGE_FRAME_PRESETS.some((preset) => preset.ratio !== null && preset.ratio === `${ratio ?? ''}`.trim());

/** What a frame asks the server for: its standard size, else its aspect ratio, else nothing. */
export const imageFrameRequest = (
	frame: ImageFrameChoice,
	customSize = ''
): { size?: string; aspect_ratio?: string } => {
	if (frame === IMAGE_FRAME_CUSTOM) {
		const size = `${customSize ?? ''}`.trim();
		return size ? { size } : {};
	}
	const preset = getImageFramePreset(frame);
	if (preset?.size) return { size: preset.size };
	if (preset?.ratio) return { aspect_ratio: preset.ratio };
	return {};
};

/**
 * The frame saved settings (a template's, a past run's) stand for: a standard size is its frame,
 * any other WxH a custom size; without a size, the frame with that aspect ratio. null when they
 * say nothing about the frame.
 */
export const imageFrameFromSettings = (
	size: unknown,
	aspectRatio: unknown
): { frame: ImageFrameChoice; customSize?: string } | null => {
	const parsed = parseImageSize(size);
	if (parsed) {
		const preset = IMAGE_FRAME_PRESETS.find((item) => item.size === parsed.value);
		return preset ? { frame: preset.id } : { frame: IMAGE_FRAME_CUSTOM, customSize: parsed.value };
	}
	const ratio = `${aspectRatio ?? ''}`.trim();
	const preset = ratio ? IMAGE_FRAME_PRESETS.find((item) => item.ratio === ratio) : undefined;
	return preset ? { frame: preset.id } : null;
};

/** The standard sizes of the frames: what a custom size is checked and recommended against. */
export const WORKSPACE_IMAGE_SIZE_PRESETS: readonly string[] = IMAGE_FRAME_PRESETS.flatMap((preset) =>
	preset.size ? [preset.size] : []
);

const IMAGE_SIZE_RE = /^(\d+)x(\d+)$/i;

export type ParsedImageSize = {
	value: string;
	width: number;
	height: number;
	pixels: number;
	aspectRatio: string;
	aspectValue: number;
};

export type LearnedImageConstraint = {
	minPixels?: number;
	requestId?: string;
	rawMessage?: string;
	updatedAt?: number;
};

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

const getErrorText = (error: unknown): string => {
	if (typeof error === 'string') {
		return error;
	}

	if (error instanceof Error) {
		return error.message;
	}

	if (error && typeof error === 'object') {
		if ('detail' in error && typeof error.detail === 'string') {
			return error.detail;
		}

		if ('message' in error && typeof error.message === 'string') {
			return error.message;
		}
	}

	return `${error ?? ''}`;
};

export const parseImageSize = (value: unknown): ParsedImageSize | null => {
	const normalized = `${value ?? ''}`.trim().toLowerCase();
	const match = normalized.match(IMAGE_SIZE_RE);
	if (!match) {
		return null;
	}

	const width = Number(match[1]);
	const height = Number(match[2]);
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
		return null;
	}

	const divisor = gcd(width, height);
	return {
		value: `${width}x${height}`,
		width,
		height,
		pixels: width * height,
		aspectRatio: divisor > 0 ? `${width / divisor}:${height / divisor}` : `${width}:${height}`,
		aspectValue: width / height
	};
};

export const formatPixelCount = (value: number): string => {
	if (!Number.isFinite(value)) {
		return `${value ?? ''}`;
	}

	return new Intl.NumberFormat('en-US').format(value);
};

export const extractImageConstraintFromError = (
	error: unknown
): LearnedImageConstraint | null => {
	const text = getErrorText(error).replace(/\s+/g, ' ').trim();
	if (!text) {
		return null;
	}

	const requestId = text.match(/request id:\s*([a-z0-9_-]+)/i)?.[1];
	const minPixelsMatch = text.match(/image size must be at least\s+(\d+)\s+pixels/i);
	const sizeRejected = /parameter\s*[`'"]?size[`'"]?.*not valid/i.test(text);

	if (!sizeRejected && !minPixelsMatch) {
		return null;
	}

	return {
		...(minPixelsMatch ? { minPixels: Number(minPixelsMatch[1]) } : {}),
		...(requestId ? { requestId } : {}),
		rawMessage: text,
		updatedAt: Date.now()
	};
};

export const getRecommendedImageSizes = (
	currentSize: unknown,
	options: {
		minPixels?: number;
		limit?: number;
		candidates?: readonly string[];
	} = {}
): string[] => {
	const current = parseImageSize(currentSize);
	const minPixels = Number(options.minPixels ?? 0);
	const limit = Math.max(1, Number(options.limit ?? 3));
	const candidates = options.candidates ?? WORKSPACE_IMAGE_SIZE_PRESETS;

	return [...candidates]
		.map((candidate) => parseImageSize(candidate))
		.filter((candidate): candidate is ParsedImageSize => Boolean(candidate))
		.filter((candidate) => (minPixels > 0 ? candidate.pixels >= minPixels : true))
		.sort((a, b) => {
			if (current) {
				const ratioDeltaA = Math.abs(a.aspectValue - current.aspectValue);
				const ratioDeltaB = Math.abs(b.aspectValue - current.aspectValue);
				if (ratioDeltaA !== ratioDeltaB) {
					return ratioDeltaA - ratioDeltaB;
				}
			}

			if (a.pixels !== b.pixels) {
				return a.pixels - b.pixels;
			}

			return a.value.localeCompare(b.value);
		})
		.filter((candidate) => candidate.value !== current?.value)
		.slice(0, limit)
		.map((candidate) => candidate.value);
};
