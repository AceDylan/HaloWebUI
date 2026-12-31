/** Pictures of static/port, loaded once, with the few made-on-the-spot variants a canvas needs. */
export const INK = '#2a1440';
export const artUrl = (name: string) => `/static/port/${name}.webp`;

const loaded = new Map<string, Promise<HTMLImageElement | null>>();

/** null when it cannot be had: a game goes on without that picture. */
export function loadArt(name: string): Promise<HTMLImageElement | null> {
	let one = loaded.get(name);
	if (!one) {
		one = new Promise((resolve) => {
			const img = new Image();
			img.decoding = 'async';
			img.onload = () => resolve(img);
			img.onerror = () => {
				loaded.delete(name);
				resolve(null);
			};
			img.src = artUrl(name);
		});
		loaded.set(name, one);
	}
	return one;
}

export async function loadAll<K extends string>(names: readonly K[]): Promise<Record<K, HTMLImageElement | null>> {
	const images = await Promise.all(names.map(loadArt));
	return Object.fromEntries(names.map((name, i) => [name, images[i]])) as Record<K, HTMLImageElement | null>;
}

export function canvasOf(w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(w));
	canvas.height = Math.max(1, Math.round(h));
	const ctx = canvas.getContext('2d');
	if (ctx) paint(ctx);
	return canvas;
}

/** The picture as one flat colour: the flash of a hit, the shadow of a fish. */
export const silhouette = (img: HTMLImageElement, color: string, size = 128) => {
	const k = size / Math.max(img.width, img.height);
	return canvasOf(img.width * k, img.height * k, (ctx) => {
		ctx.drawImage(img, 0, 0, img.width * k, img.height * k);
		ctx.globalCompositeOperation = 'source-in';
		ctx.fillStyle = color;
		ctx.fillRect(0, 0, img.width * k, img.height * k);
	});
};

/** Four mirrored copies: a square painting that repeats without a seam. */
export const seamless = (img: HTMLImageElement, size: number) =>
	canvasOf(size * 2, size * 2, (ctx) => {
		for (const [x, y] of [
			[0, 0],
			[1, 0],
			[0, 1],
			[1, 1]
		]) {
			ctx.save();
			ctx.translate(x ? size * 2 : 0, y ? size * 2 : 0);
			ctx.scale(x ? -1 : 1, y ? -1 : 1);
			ctx.drawImage(img, 0, 0, size, size);
			ctx.restore();
		}
	});

/** Sizes a canvas to its box, sharp but never more than twice the CSS pixels. */
export function fitCanvas(canvas: HTMLCanvasElement, limit = 2): { w: number; h: number; dpr: number } {
	const box = canvas.getBoundingClientRect();
	const dpr = Math.min(limit, window.devicePixelRatio || 1);
	const w = Math.max(1, box.width);
	const h = Math.max(1, box.height);
	if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
		canvas.width = Math.round(w * dpr);
		canvas.height = Math.round(h * dpr);
	}
	return { w, h, dpr };
}
