// Shared by the image tools and 音频剪辑. Browser only.

import { convertHeicToJpeg, isHeicFile } from '$lib/utils';

export type Picture = {
	bitmap: ImageBitmap;
	width: number;
	height: number;
	/** a small copy for the list: a browser that shows no HEIC shows this */
	thumb: string;
};

const asPicture = (bitmap: ImageBitmap): Picture => {
	const { width, height } = bitmap;
	const scale = Math.min(1, 132 / Math.min(width, height));
	const [canvas, ctx] = newCanvas(Math.min(width * scale, 400), Math.min(height * scale, 400));
	ctx.drawImage(bitmap, 0, 0, width * scale, height * scale);
	return { bitmap, width, height, thumb: canvas.toDataURL('image/png') };
};

/** Reads a picture the way it is shown (a phone photo's rotation applied). Throws words for the page. */
export const openPicture = async (file: File): Promise<Picture> => {
	try {
		const source = isHeicFile(file) ? await convertHeicToJpeg(file) : file;
		const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' });
		return asPicture(bitmap);
	} catch {
		// an SVG has no pixels of its own, and older browsers know no options
		return openByTag(file);
	}
};

const openByTag = async (file: File): Promise<Picture> => {
	const url = URL.createObjectURL(file);
	try {
		const img = new Image();
		img.src = url;
		await img.decode();
		const width = img.naturalWidth || 1024;
		const height = img.naturalHeight || 1024;
		const [canvas, ctx] = newCanvas(width, height);
		ctx.drawImage(img, 0, 0, width, height);
		return asPicture(await createImageBitmap(canvas));
	} catch {
		throw new Error('这张图打不开，可能不是图片或已损坏');
	} finally {
		URL.revokeObjectURL(url);
	}
};

/** What browsers can hold: 16384 a side, and memory on a phone. */
export const MAX_SIDE = 16384;
export const MAX_AREA = 120_000_000;
export const fitScale = (width: number, height: number) =>
	Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_AREA / (width * height)));

export const newCanvas = (width: number, height: number) => {
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(width));
	canvas.height = Math.max(1, Math.round(height));
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('图片太大，浏览器处理不了');
	ctx.imageSmoothingQuality = 'high';
	return [canvas, ctx] as const;
};

export type ImageType = 'image/jpeg' | 'image/webp' | 'image/png';
export const EXTENSION: Record<ImageType, string> = {
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/png': 'png'
};

export const canvasBlob = (canvas: HTMLCanvasElement, type: ImageType, quality = 0.9) =>
	new Promise<Blob>((resolve, reject) =>
		canvas.toBlob(
			(blob) => {
				if (!blob) reject(new Error('图片太大，浏览器处理不了'));
				// Safari writes no WebP and hands back a PNG without a word
				else if (blob.type !== type) reject(new Error('这个浏览器不能存成 WebP，请换 JPG'));
				else resolve(blob);
			},
			type,
			quality
		)
	);

export type CompressOptions = {
	type: ImageType;
	/** longest side in px; 0 keeps the size */
	maxSide: number;
	/** 0.1–1, used without `maxBytes` */
	quality: number;
	/** the file may be at most this big; 0 for no limit */
	maxBytes: number;
};

/** Draws, writes, and with a size limit lowers the quality first, the dimensions after that. */
export const compressPicture = async (picture: Picture, options: CompressOptions) => {
	const { type, maxBytes } = options;
	const longest = Math.max(picture.width, picture.height);
	let scale = Math.min(
		options.maxSide ? options.maxSide / longest : 1,
		fitScale(picture.width, picture.height)
	);
	const draw = () => {
		const [canvas, ctx] = newCanvas(picture.width * scale, picture.height * scale);
		if (type === 'image/jpeg') {
			ctx.fillStyle = '#ffffff';
			ctx.fillRect(0, 0, canvas.width, canvas.height);
		}
		ctx.drawImage(picture.bitmap, 0, 0, canvas.width, canvas.height);
		return canvas;
	};
	const result = (blob: Blob, canvas: HTMLCanvasElement) => ({
		blob,
		width: canvas.width,
		height: canvas.height
	});
	if (!maxBytes) {
		const canvas = draw();
		return result(await canvasBlob(canvas, type, options.quality), canvas);
	}
	for (let round = 0; round < 8; round++) {
		const canvas = draw();
		let best = await canvasBlob(canvas, type, 0.92);
		if (best.size <= maxBytes) return result(best, canvas);
		if (type !== 'image/png') {
			let low = 0.5;
			let high = 0.92;
			const floor = await canvasBlob(canvas, type, low);
			if (floor.size <= maxBytes) {
				best = floor;
				for (let i = 0; i < 5; i++) {
					const middle = (low + high) / 2;
					const tried = await canvasBlob(canvas, type, middle);
					if (tried.size <= maxBytes) {
						best = tried;
						low = middle;
					} else high = middle;
				}
				return result(best, canvas);
			}
			best = floor;
		}
		// bytes follow the area; a little below, so the next round fits
		scale *= Math.min(0.9, Math.sqrt(maxBytes / best.size) * 0.95);
	}
	throw new Error('压不到这么小，请把大小放宽一点');
};

export const baseName = (name: string) => name.replace(/\.[^.]+$/, '') || '图片';

/** Names for one zip: two photos called the same must not overwrite each other. */
export const uniqueNames = (names: string[]) => {
	const seen = new Set<string>();
	return names.map((name) => {
		const dot = name.lastIndexOf('.');
		const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
		let out = name;
		for (let n = 2; seen.has(out.toLowerCase()); n++) out = `${stem} (${n})${ext}`;
		seen.add(out.toLowerCase());
		return out;
	});
};

export const zipFiles = async (files: { name: string; blob: Blob }[]) => {
	const JSZip = (await import('jszip')).default;
	const zip = new JSZip();
	const names = uniqueNames(files.map((f) => f.name));
	files.forEach((file, i) => zip.file(names[i], file.blob));
	return zip.generateAsync({ type: 'blob' });
};

/** Text of a file; lyrics and subtitles from Chinese sites are often GBK. */
export const readTextFile = async (file: Blob): Promise<string> => {
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		return new TextDecoder('gb18030').decode(bytes);
	}
};
