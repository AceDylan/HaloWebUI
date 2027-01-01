/** Darkroom developing stages and optional card-flip reveal preference for image generation slots
 * (starcore/RenderSlot.svelte + RenderBay.svelte). Reads real elapsed seconds, never invents %. */

export interface DarkroomStage {
	phase: string;
	caption: string;
	icon: string;
}

export const FLIP_PREF_KEY = 'halo.darkroom.flip.v1';

export function darkroomStage(waitedSec: number | null | undefined): DarkroomStage {
	const s = Math.max(0, Math.floor(Number(waitedSec) || 0));
	if (s < 10) {
		return { phase: '备片', caption: '暗房铺纸，正在构图…', icon: 'icon-blueprint' };
	}
	if (s < 30) {
		return { phase: '显影', caption: '显影液起效中，轮廓正在浮现…', icon: 'icon-orb' };
	}
	if (s < 60) {
		return { phase: '定影', caption: '上色定影中，画面快成形了…', icon: 'icon-star' };
	}
	return { phase: '精修', caption: '正在细雕细节，稍等片刻…', icon: 'icon-comet' };
}

export function readFlipPref(): boolean {
	try {
		return localStorage.getItem(FLIP_PREF_KEY) === '1';
	} catch {
		return false;
	}
}

export function writeFlipPref(on: boolean) {
	try {
		if (on) localStorage.setItem(FLIP_PREF_KEY, '1');
		else localStorage.removeItem(FLIP_PREF_KEY);
	} catch {
		// Private mode: falls back to current session state.
	}
}
