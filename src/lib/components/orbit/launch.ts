import type { GalleryImage } from '$lib/utils/image-studio-storage';
import { get } from 'svelte/store';
import { toast } from 'svelte-sonner';
import { backToRound, type Place } from './ui';

let busy = false;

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
		panel.$on('close', () => {
			panel.$destroy();
			busy = false;
		});
	} catch {
		busy = false;
		toast.error('打开失败，请刷新后再试');
	}
}
