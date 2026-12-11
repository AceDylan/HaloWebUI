/**
 * How a picture is made smaller before it is uploaded and sent to a model.
 *
 * Phone photos are 4–12 MB straight from the camera. Sent whole they are slow on mobile data,
 * cost more tokens and can exceed a provider's per-image limit, so by default (the person never
 * touched the 图片压缩 switch, or chose 自动) a picture heavier than DEFAULT_PHOTO_MIN_BYTES is
 * redrawn as a JPEG, at most DEFAULT_PHOTO_MAX_EDGE on its long edge.
 * Redrawing on a canvas also drops the photo's EXIF data, location included.
 *
 * Light pictures (screenshots, stickers) and very long ones (scrolling screenshots) are left exactly
 * as they are, so a transparent PNG keeps its transparency and small text stays readable. Someone who picked a size (标准 / 中等 / 小图 / 自定义) keeps the
 * old behaviour: every picture is redrawn at most that size. Switching 图片压缩 off sends
 * originals.
 */
import { compressImage } from '$lib/utils';

export const DEFAULT_PHOTO_MAX_EDGE = 2048;
export const DEFAULT_PHOTO_MIN_BYTES = 1.5 * 1024 * 1024;
// A scrolling screenshot (1080×12000) brought down to 2048 on its long edge would be 184 px wide and
// unreadable. Phone screens and camera photos stay under this ratio; anything longer goes as it is.
export const LONG_PICTURE_RATIO = 2.5;
const SHRINK_JPEG_QUALITY = 0.85;

type SizeValue = string | number | null | undefined;

export type ImageCompressionSettings = {
	imageCompression?: boolean;
	imageCompressionSize?: { width?: SizeValue; height?: SizeValue } | null;
	imageCompressionInChannels?: boolean;
};

export type ImageCompressionPlan =
	| { kind: 'off' }
	| { kind: 'resize'; width: SizeValue; height: SizeValue }
	| { kind: 'shrink'; maxEdge: number; minBytes: number };

const hasSize = (value: SizeValue) =>
	value !== null && value !== undefined && String(value).trim() !== '' && Number(value) > 0;

/** What to do with a picture, from the person's settings. */
export const imageCompressionPlan = (
	settings: ImageCompressionSettings | null | undefined,
	{ channel = false }: { channel?: boolean } = {}
): ImageCompressionPlan => {
	if (settings?.imageCompression === false) return { kind: 'off' };
	if (channel && settings?.imageCompressionInChannels === false) return { kind: 'off' };

	const width = settings?.imageCompressionSize?.width;
	const height = settings?.imageCompressionSize?.height;
	if (settings?.imageCompression === true && (hasSize(width) || hasSize(height))) {
		return {
			kind: 'resize',
			width: hasSize(width) ? width : null,
			height: hasSize(height) ? height : null
		};
	}

	return { kind: 'shrink', maxEdge: DEFAULT_PHOTO_MAX_EDGE, minBytes: DEFAULT_PHOTO_MIN_BYTES };
};

/** The size a picture is redrawn at, or null when it stays as it is. */
export const shrinkTarget = (
	width: number,
	height: number,
	bytes: number,
	maxEdge: number,
	minBytes: number
): { width: number; height: number } | null => {
	if (!(width > 0) || !(height > 0)) return null;
	// Light pictures stay as they are, however large: a tall phone screenshot keeps its text sharp.
	if (bytes <= minBytes) return null;
	const longEdge = Math.max(width, height);
	if (longEdge / Math.min(width, height) > LONG_PICTURE_RATIO) return null;
	const scale = Math.min(1, maxEdge / longEdge);
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale))
	};
};

const baseName = (file: File, fallback: string) =>
	(file.name || '').replace(/\.[^.]+$/, '') || fallback;

const namedFile = (blob: Blob, name: string, extension?: string) => {
	const mimeType = blob.type || 'image/png';
	const ext = extension || mimeType.split('/').at(1)?.split('+').at(0) || 'png';
	return new File([blob], `${name}.${ext}`, { type: mimeType });
};

const loadImage = (url: string) =>
	new Promise<HTMLImageElement>((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = (event) => reject(event);
		img.src = url;
	});

const canvasToBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
	new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

const shrinkPhoto = async (file: File, maxEdge: number, minBytes: number): Promise<Blob | null> => {
	const url = URL.createObjectURL(file);
	try {
		const img = await loadImage(url);
		const target = shrinkTarget(img.naturalWidth, img.naturalHeight, file.size, maxEdge, minBytes);
		if (!target) return null;

		const canvas = document.createElement('canvas');
		canvas.width = target.width;
		canvas.height = target.height;
		const context = canvas.getContext('2d');
		if (!context) return null;
		// JPEG has no transparency: a transparent area becomes white, not black.
		context.fillStyle = '#ffffff';
		context.fillRect(0, 0, target.width, target.height);
		context.drawImage(img, 0, 0, target.width, target.height);

		const blob = await canvasToBlob(canvas, 'image/jpeg', SHRINK_JPEG_QUALITY);
		if (!blob) return null;
		const resized = target.width !== img.naturalWidth || target.height !== img.naturalHeight;
		// Only re-encoded, not resized, and no smaller: the original is the better file.
		if (!resized && blob.size >= file.size) return null;
		return blob;
	} finally {
		URL.revokeObjectURL(url);
	}
};

/**
 * The picture to upload. Never throws: if the picture cannot be redrawn (an unusual format,
 * a browser without canvas) the original goes, as it did before compression existed.
 */
export const compressImageForUpload = async (
	file: File,
	plan: ImageCompressionPlan,
	fallbackName = 'Image'
): Promise<File> => {
	try {
		if (plan.kind === 'off') return file;

		if (plan.kind === 'resize') {
			const tempUrl = URL.createObjectURL(file);
			try {
				const dataUrl = await compressImage(tempUrl, plan.width, plan.height);
				const blob = await (await fetch(dataUrl as string)).blob();
				return namedFile(blob, `${baseName(file, fallbackName)}_${Date.now()}`);
			} finally {
				URL.revokeObjectURL(tempUrl);
			}
		}

		const blob = await shrinkPhoto(file, plan.maxEdge, plan.minBytes);
		if (!blob) return file;
		return namedFile(blob, baseName(file, fallbackName), 'jpg');
	} catch (error) {
		console.warn('Image compression skipped:', error);
		return file;
	}
};
