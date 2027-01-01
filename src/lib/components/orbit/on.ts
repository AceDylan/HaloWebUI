/** The game layer over HaloWebUI's own pages (the ship of a running task, the crate under a report,
 * 今日三件事, 画册, the raid of a team): one switch, 设置 → 界面 → 游戏点缀. 星港 itself is not part of it. */
import { derived } from 'svelte/store';
import { settings } from '$lib/stores';

/** What app.html and the notification sound read before the settings arrive: '0' is off. */
export const PLAY_KEY = 'halo.play.on';

export const playOn = derived(settings, ($settings) => $settings?.playLayer ?? true);

export function rememberPlay(on: boolean) {
	try {
		if (on) localStorage.removeItem(PLAY_KEY);
		else localStorage.setItem(PLAY_KEY, '0');
	} catch {
		// Private mode: the next start just shows the default.
	}
}
