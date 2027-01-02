import type { GalleryImage } from '$lib/utils/image-studio-storage';
import { get } from 'svelte/store';
import { toast } from 'svelte-sonner';
import { backToRound, holdClose, hubWindow, type Place, placeNames, type YardCorner, yardCorner, yardLot } from './ui';

let busy = false;
let moveTo: ((place: Place) => void) | null = null;
let leave: (() => void) | null = null;

/** Opens 星港 at one of its places. `onUse`: the image studio takes a prompt back to its workbench. */
export async function launch(
	place: Place,
	images: GalleryImage[] = [],
	onUse?: (image: GalleryImage) => void,
	seedImage: GalleryImage | null = null
) {
	// a round was put aside: it comes back first, wherever one wanted to go
	if (busy) return get(backToRound)?.();
	busy = true;
	try {
		const { default: Panel } = await import('./Panel.svelte');
		const panel = new Panel({ target: document.body, props: { place, images, onUse, seedImage } });
		moveTo = (to) => panel.$set({ place: to });
		leave = () => panel.leave();
		panel.$on('close', () => {
			panel.$destroy();
			busy = false;
			moveTo = leave = null;
		});
	} catch {
		busy = false;
		toast.error('打开失败，请刷新后再试');
	}
}

const CORNERS: readonly string[] = ['city', 'reclaim', 'collect'] satisfies YardCorner[];
/** The address of the port, and of each place in it: /port, /port/fishing, /port/city… The Hub leads here
 * with it, to one house with /port/city?lot=tower. Lies over the page that is open; a port that is open already goes there. null: another page. */
export function portPathOf(path: string): { place: Place; corner: YardCorner; lot?: string } | null {
	const found = /^\/port(?:\/([a-z]*))?\/?(?:[?#].*)?$/.exec(path);
	if (!found) return null;
	const name = found[1] ?? '';
	const lot = name === 'city' ? /[?&]lot=([a-z]+)/.exec(path)?.[1] : undefined;
	if (CORNERS.includes(name)) return { place: 'base', corner: name as YardCorner, ...(lot ? { lot } : {}) };
	return { place: name in placeNames ? (name as Place) : 'port', corner: '' };
}
export function launchPath(path: string, inHubWindow = false): boolean {
	const to = portPathOf(path);
	if (!to) return false;
	hubWindow.update((n) => (inHubWindow ? n + 1 : 0));
	yardLot.set(to.lot ?? '');
	yardCorner.set(to.corner);
	// a round under way is not left for it
	if (!moveTo || get(backToRound)) void launch(to.place);
	else if (!get(holdClose)) moveTo(to.place);
	return true;
}
/** The Hub's window is to close (a click beside it): as × does, so a round under way asks first. */
export const leavePort = () => leave?.();
