import type { GalleryImage } from '$lib/utils/image-studio-storage';
import { toast } from 'svelte-sonner';
let busy = false;
export async function launch(tab: '舰队' | '钓鱼' | '寻宝', images: GalleryImage[] = []) {
	if (busy) return;
	busy = true;
	try {
		const { default: Panel } = await import('./Panel.svelte');
		const panel = new Panel({ target: document.body, props: { tab, images } });
		panel.$on('close', () => {
			panel.$destroy();
			busy = false;
		});
	} catch {
		busy = false;
		toast.error('打开失败，请刷新后再试');
	}
}
