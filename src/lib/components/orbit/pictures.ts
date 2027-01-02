/** The user's own pictures as game pieces. */
import { getImageStudioItemPage } from '$lib/apis/image-studio';
import { imageThumbUrl, partitionImageStudioItems, type GalleryImage } from '$lib/utils/image-studio-storage';
import { artUrl, canvasOf } from './art';
import { species } from './fishing-data';
import { shuffle } from './rand';

export interface Face {
	src: string;
	name: string;
	image: GalleryImage | null;
}

/** One of each: drawings of the same prompt look alike and make poor tiles. */
export const distinctPrompts = (images: GalleryImage[]) => [
	...new Map(images.filter((i) => i.url).map((i) => [i.prompt?.trim().slice(0, 60) || i.id, i])).values()
];

/** The last 200, so that forgotten ones turn up too; `given` is what the caller has at hand. */
export async function allPictures(given: GalleryImage[]): Promise<GalleryImage[]> {
	try {
		const { items } = await getImageStudioItemPage(localStorage.token, 'gallery', { limit: 200 });
		return [...new Map([...given, ...partitionImageStudioItems(items).gallery].map((one) => [one.id, one])).values()];
	} catch {
		return given;
	}
}

/** A picture as 3 × 3 colours, to tell look-alikes apart; null when it cannot be loaded. */
function colours(src: string): Promise<number[] | null> {
	return new Promise((resolve) => {
		const img = new Image();
		const late = setTimeout(() => resolve(null), 6000);
		img.onerror = () => {
			clearTimeout(late);
			resolve(null);
		};
		img.onload = () => {
			clearTimeout(late);
			try {
				const small = canvasOf(3, 3, (ctx) => ctx.drawImage(img, 0, 0, 3, 3));
				resolve([...(small.getContext('2d')?.getImageData(0, 0, 3, 3).data ?? [])].filter((_, i) => i % 4 !== 3));
			} catch {
				resolve([]);
			}
		};
		img.src = src;
	});
}

/** Greedy: each next one is the least like those already in. */
export function farthest<T>(all: Array<{ one: T; look: number[] }>, count: number): T[] {
	const rest = [...all];
	const out = rest.splice(0, 1);
	const gap = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + (v - (b[i] ?? 0)) ** 2, 0);
	while (out.length < count && rest.length) {
		let best = 0;
		let far = -1;
		rest.forEach((r, i) => {
			const near = Math.min(...out.map((o) => gap(o.look, r.look)));
			if (near > far) {
				far = near;
				best = i;
			}
		});
		out.push(...rest.splice(best, 1));
	}
	return out.map((o) => o.one);
}

/** `count` pictures that are easy to tell apart; fish of 星海垂钓 fill in for a small gallery. */
export async function facesFor(pool: GalleryImage[], count: number, rand: () => number): Promise<Face[]> {
	const some = shuffle(pool, rand).slice(0, count + 14);
	const looked = await Promise.all(some.map(async (one) => ({ one, look: await colours(imageThumbUrl(one.url)) })));
	const good = looked.filter((l): l is { one: GalleryImage; look: number[] } => !!l.look);
	const faces: Face[] = farthest(good, Math.min(count, good.length)).map((image) => ({
		src: imageThumbUrl(image.url),
		name: image.title?.trim() || image.prompt?.trim().slice(0, 24) || '一幅作品',
		image
	}));
	for (const s of shuffle(species, rand)) {
		if (faces.length >= count) break;
		faces.push({ src: artUrl(`fish-${s.id}`), name: s.name, image: null });
	}
	return faces;
}
