/** 暗房留底: of two pictures that look alike one is kept (and starred), the other waits in 待清 until
 * one has looked through them all and says so; the gallery has no bin to get a picture back from.
 * Nothing starred takes part, and nothing is deleted from a game. */
import { deleteImageStudioItem, getImageStudioItemPage } from '$lib/apis/image-studio';
import { partitionImageStudioItems, type GalleryImage } from '$lib/utils/image-studio-storage';
import { syncedRows } from './synced';

/** `out`: in 待清; without it, one said to keep both, so the pair is not shown again for a while */
type Row = { at: number; out?: 1 };
const { read, write } = syncedRows<Row>('play.darkroom', 'halo.orbit.darkroom.v1', 120, (row) => row.at);
const AGAIN_DAYS = 60;
const ALIKE = 0.6;
/** so many, and it is worth going through them */
export const SWEEP_AT = 10;

const put = (ids: readonly string[], row: Row) => ids.length && write({ ...read(), ...Object.fromEntries(ids.map((id) => [id, row])) });
export const putOut = (id: string, now = Date.now()) => put([id], { at: now, out: 1 });
export const keepBoth = (ids: readonly string[], now = Date.now()) => put(ids, { at: now });
export const outIds = (rows = read()) => Object.entries(rows).flatMap(([id, row]) => (row?.out ? [id] : []));
function forget(ids: readonly string[]) {
	const rows = read();
	for (const id of ids) delete rows[id];
	write(rows);
}

const words = (text = '') => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
function pairs(text: string) {
	const out = new Map<string, number>();
	for (let i = 0; i < text.length - 1; i++) out.set(text.slice(i, i + 2), (out.get(text.slice(i, i + 2)) ?? 0) + 1);
	return out;
}
/** 0…1: how much two prompts say the same. */
export function likeness(a: string, b: string): number {
	const [one, two] = [words(a), words(b)];
	if (one.length < 2 || two.length < 2) return 0;
	if (one === two) return 1;
	const left = pairs(one);
	let same = 0;
	for (const [gram, count] of pairs(two)) same += Math.min(count, left.get(gram) ?? 0);
	return (2 * same) / (one.length + two.length - 2);
}

/** Whether a picture may be asked about: not starred, not in 待清, not kept lately. */
export const mayAsk = (image: GalleryImage, rows = read(), now = Date.now()) =>
	!image.favorite && !rows[image.id]?.out && now - (rows[image.id]?.at ?? 0) > AGAIN_DAYS * 86400_000;

/** The one most like it: drawn in the same 对比, or from nearly the same words. */
export function rivalOf(image: GalleryImage, all: readonly GalleryImage[], rows = read(), now = Date.now()): GalleryImage | null {
	if (!mayAsk(image, rows, now)) return null;
	let best: GalleryImage | null = null;
	let most = ALIKE;
	for (const other of all) {
		if (other.id === image.id || !other.url || other.url === image.url || !mayAsk(other, rows, now)) continue;
		const like = image.compare && other.compare?.row === image.compare.row ? 2 : likeness(image.prompt, other.prompt);
		if (like >= most && (like > most || !best || Math.abs(other.createdAt - image.createdAt) < Math.abs(best.createdAt - image.createdAt))) {
			most = like;
			best = other;
		}
	}
	return best;
}

/** The pictures of 待清, those not at hand looked up. One that is gone, or starred since, leaves it. */
export async function outPictures(known: readonly GalleryImage[]): Promise<GalleryImage[]> {
	const wanted = new Set(outIds());
	const found = new Map(known.filter((one) => wanted.has(one.id)).map((one) => [one.id, one]));
	let before: string | null = null;
	let whole = false;
	for (let page = 0; page < 10 && found.size < wanted.size; page++) {
		const { items, next }: Awaited<ReturnType<typeof getImageStudioItemPage>> = await getImageStudioItemPage(localStorage.token, 'gallery', { limit: 200, before });
		for (const one of partitionImageStudioItems(items).gallery) if (wanted.has(one.id)) found.set(one.id, one);
		before = next;
		if (!next) {
			whole = true;
			break;
		}
	}
	const starred = [...found.values()].filter((one) => one.favorite).map((one) => one.id);
	const gone = whole ? [...wanted].filter((id) => !found.has(id)) : [];
	if (starred.length || gone.length) forget([...starred, ...gone]);
	return [...found.values()].filter((one) => !one.favorite);
}

/** Out of the gallery for good, one after another; the ids the server took. Those it did not take
 * stay in 待清. */
export async function sweep(ids: readonly string[], each: (done: number) => void = () => {}): Promise<string[]> {
	const done: string[] = [];
	for (const id of ids) {
		try {
			// false: it was not there any more, gone either way
			await deleteImageStudioItem(localStorage.token, id);
			done.push(id);
		} catch {
			// told by the count
		}
		each(done.length);
	}
	if (done.length) forget(done);
	return done;
}
