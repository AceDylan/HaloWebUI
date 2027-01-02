import type { GalleryImage } from '$lib/utils/image-studio-storage';
import { toast } from 'svelte-sonner';
import type { Place } from './ui';

let busy = false;

/** Opens 星港 at one of its places. `onUse`: the image studio takes a prompt back to its workbench. */
export async function launch(
	place: Place,
	images: GalleryImage[] = [],
	onUse?: (image: GalleryImage) => void,
	seedImage: GalleryImage | null = null
) {
	if (busy) return;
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
