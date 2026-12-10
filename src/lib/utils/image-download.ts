// File names for downloaded images. Generated images live at /api/v1/files/<id>/content, so the
// last path segment ("content") is no name at all; data: URLs have none either.

const EXTENSIONS: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif',
	'image/svg+xml': 'svg',
	'image/avif': 'avif'
};

const lastSegment = (url: string): string => {
	if (!url || url.startsWith('data:') || url.startsWith('blob:')) return '';
	const path = url.split(/[?#]/)[0];
	try {
		return decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
	} catch {
		return path.slice(path.lastIndexOf('/') + 1);
	}
};

/**
 * A file name for an image download: the URL's own name when it has an extension, otherwise the
 * caption (or `fallback`) with the extension of the downloaded type.
 */
export const imageDownloadName = (
	url: string,
	caption = '',
	mimeType = '',
	fallback = 'image'
): string => {
	const own = lastSegment(url);
	if (/^[^.].*\.[a-z0-9]{2,5}$/i.test(own)) return own;
	const base =
		`${caption ?? ''}`
			.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 60)
			.trim() || fallback;
	const type = `${mimeType ?? ''}`.split(';')[0].trim().toLowerCase();
	const ext = EXTENSIONS[type] ?? (type.startsWith('image/') ? type.slice(6).split('+')[0] : 'png');
	return `${base}.${ext}`;
};

export type ImageDownloadProblem = 'auth' | 'missing' | 'format' | 'network';
export class ImageDownloadError extends Error {
	constructor(public problem: ImageDownloadProblem) { super(problem); }
}

export const imageDownloadErrorKey = (error: unknown) => {
	switch (error instanceof ImageDownloadError && error.problem) {
		case 'auth': return 'Sign in again, then retry downloading the original image.';
		case 'missing': return 'The original image is no longer available. Refresh the gallery and try again.';
		case 'format': return 'The server did not return an image. Check your sign-in and retry downloading the original.';
		default: return 'Download failed. Check your connection and retry downloading the original image.';
	}
};

// Some file stores deliver their original bytes as application/octet-stream. Recognize
// common generated formats by signature instead of guessing ".png" for arbitrary data.
const binaryImageType = async (blob: Blob): Promise<string> => {
	const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
	const tag = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
	if (bytes[0] === 0x89 && tag(1, 4) === 'PNG' && tag(4, 8) === '\r\n\x1a\n') return 'image/png';
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
	if (['GIF87a', 'GIF89a'].includes(tag(0, 6))) return 'image/gif';
	if (tag(0, 4) === 'RIFF' && tag(8, 12) === 'WEBP') return 'image/webp';
	if (tag(4, 8) === 'ftyp' && ['avif', 'avis'].includes(tag(8, 12))) return 'image/avif';
	return '';
};

export const readImageDownload = async (url: string) => {
	const response = await fetch(url);
	if (response.status === 401 || response.status === 403) throw new ImageDownloadError('auth');
	if (response.status === 404 || response.status === 410) throw new ImageDownloadError('missing');
	if (!response.ok) throw new ImageDownloadError('network');
	const blob = await response.blob();
	let type = blob.type.split(';')[0].trim().toLowerCase();
	if (!type || type === 'application/octet-stream') type = await binaryImageType(blob);
	if (!blob.size || !type.startsWith('image/')) throw new ImageDownloadError('format');
	// A login/error document can also inherit an image route's MIME header.
	const prefix = (await blob.slice(0, 256).text()).trimStart();
	if (/^<(?:!doctype\s+html|html|head|body)(?:[\s>]|$)/i.test(prefix)) throw new ImageDownloadError('format');
	return { blob, type };
};

/** Fetches the image and saves it under {@link imageDownloadName}. */
export const downloadImageFile = async (url: string, caption = '', fallback = 'image') => {
	const { blob, type } = await readImageDownload(url);
	const objectUrl = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = objectUrl;
	link.download = imageDownloadName(url, caption, type, fallback);
	document.body.appendChild(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
};
