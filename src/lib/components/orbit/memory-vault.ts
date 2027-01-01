/**
 * 长对话 · 记忆舱压舱仪表与安全换舱 (MemoryVault):
 * Translates raw context usage percentage inside `ContextUsageRing.svelte` into a playful spacecraft
 * memory-cabin pressure gauge and awards a daily-capped "安全换舱" perk when the user hands off a
 * high-pressure chat cleanly into a fresh conversation before overflow.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, takePerk, VAULT_COINS } from './perk';
import { add, num } from './save';

export type VaultLevel = 'safe' | 'steady' | 'warn' | 'critical';

export interface VaultStatus {
	level: VaultLevel;
	icon: string;
	badge: string;
	title: string;
	hint: string;
	worthHandoff: boolean;
}

export function vaultStatusOf(ratio: number): VaultStatus {
	const r = Number.isFinite(ratio) ? Math.max(0, ratio) : 0;
	if (r >= 0.85) {
		return {
			level: 'critical',
			icon: 'icon-bolt',
			badge: '临界过载',
			title: '记忆舱红线警报',
			hint: '随时可能遗忘前文或报错，立刻「总结换新舱」最稳妥。',
			worthHandoff: true
		};
	}
	if (r >= 0.65) {
		return {
			level: 'warn',
			icon: 'icon-comet',
			badge: '高压预警',
			title: '记忆舱进入高压区',
			hint: '聊完这一小节就可以无损换新舱，安全换舱可领星币。',
			worthHandoff: true
		};
	}
	if (r >= 0.4) {
		return {
			level: 'steady',
			icon: 'icon-orb',
			badge: '满载深聊',
			title: '记忆舱平稳巡航',
			hint: '已经聊出不少干货，空间依然够用。',
			worthHandoff: false
		};
	}
	return {
		level: 'safe',
		icon: 'icon-battery',
		badge: '巡航轻载',
		title: '记忆舱轻装上阵',
		hint: '舱内余量充足，放心继续深聊。',
		worthHandoff: false
	};
}

export const vaultRewarded = (s: OrbitSave, key: string) => marked(s, 'vault', key);

/** Claim a safe-handoff perk when handing off a high-usage conversation (call inside `change`). */
export function claimVaultHandoffReward(s: OrbitSave, key: string, ratio: number): number {
	if (!key || ratio < 0.65) return 0;
	const fresh = !marked(s, 'vault', key);
	const paid = takePerk(s, 'vault', key, VAULT_COINS);
	if (fresh) {
		add(s, 'vault.handoffs');
	}
	return paid;
}

export function vaultStatsOf(s: OrbitSave) {
	return {
		handoffs: num(s, 'vault.handoffs') || num(s, 'perk.vault')
	};
}
