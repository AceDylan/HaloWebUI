/** 星门讨伐协作羁绊: turns real HaloWebUI model roles and live duty status into tactical
 * 4-partner team synergies. Pure (no DOM); bonuses are tightly bounded so stage progression
 * remains balanced while giving genuine reasons to compose themed teams. */
import { elements, fighterOf, type El } from './gate-data';
import type { HeroId } from './heroes';

export type SynergyId = 'runners' | 'core' | 'roundtable' | 'studio' | 'duty' | 'focus' | 'prism';

export interface ActiveSynergy {
	id: SynergyId;
	name: string;
	icon: string;
	/** 1 = base tier, 2 = full tier */
	tier: 1 | 2;
	count: number;
	about: string;
	/** matching element for `focus` */
	el?: El;
}

export interface NearSynergy {
	id: SynergyId;
	name: string;
	need: number;
	have: number;
	hint: string;
}

export const RUNNER_IDS: readonly HeroId[] = ['claude', 'codex', 'agy'];
export const CORE_IDS: readonly HeroId[] = ['hermes', 'halo', 'jev', 'index'];
export const ROUNDTABLE_IDS: readonly HeroId[] = ['gpt', 'gemini', 'deepseek', 'qwen', 'kimi', 'glm', 'grok', 'mistral'];
export const STUDIO_IDS: readonly HeroId[] = ['image', 'minimax', 'gemini'];

/** Compute all active team synergies for a 4-partner Gate squad. */
export function synergiesOf(
	ids: readonly HeroId[],
	onDutyIds?: ReadonlySet<HeroId>
): ActiveSynergy[] {
	const unique = [...new Set(ids)];
	const out: ActiveSynergy[] = [];

	const runners = unique.filter((id) => RUNNER_IDS.includes(id)).length;
	if (runners >= 2) {
		const tier: 1 | 2 = runners >= 3 ? 2 : 1;
		out.push({
			id: 'runners',
			name: '后台三剑客',
			icon: 'icon-rocket',
			tier,
			count: runners,
			about:
				tier === 2
					? '开场 +1 战技点，全队速度 +10%，击破伤害 +18%'
					: '开场 +1 战技点，全队速度 +5%'
		});
	}

	const core = unique.filter((id) => CORE_IDS.includes(id)).length;
	if (core >= 2) {
		const tier: 1 | 2 = core >= 3 ? 2 : 1;
		out.push({
			id: 'core',
			name: '星核中枢',
			icon: 'icon-orb',
			tier,
			count: core,
			about:
				tier === 2
					? '敌人每带 1 个负面状态，全队伤害 +6%（至 +24%）；敌人入场头 2 回合防御 -10%'
					: '敌人每带 1 个负面状态，全队伤害 +4%（至 +16%）'
		});
	}

	const roundtable = unique.filter((id) => ROUNDTABLE_IDS.includes(id)).length;
	if (roundtable >= 2) {
		const tier: 1 | 2 = roundtable >= 3 ? 2 : 1;
		out.push({
			id: 'roundtable',
			name: '圆桌辩手',
			icon: 'icon-table',
			tier,
			count: roundtable,
			about:
				tier === 2
					? '全队暴击率 +12%，治疗与护盾 +16%'
					: '全队暴击率 +7%，治疗与护盾 +10%'
		});
	}

	const studio = unique.filter((id) => STUDIO_IDS.includes(id)).length;
	if (studio >= 2) {
		out.push({
			id: 'studio',
			name: '多模态片场',
			icon: 'icon-album',
			tier: studio >= 3 ? 2 : 1,
			count: studio,
			about:
				studio >= 3
					? '全队终结技伤害 +20%，释放终结技时全队回 7 能量'
					: '全队终结技伤害 +12%，释放终结技时全队回 5 能量'
		});
	}

	if (onDutyIds && unique.length >= 4 && unique.every((id) => onDutyIds.has(id))) {
		out.push({
			id: 'duty',
			name: '全员在岗',
			icon: 'icon-ticket',
			tier: 2,
			count: unique.length,
			about: '4 位均为近期真实在岗伙伴：全队攻击 +7%，开场能量 +12'
		});
	}

	const byEl = new Map<El, number>();
	for (const id of unique) {
		const el = fighterOf(id).el;
		byEl.set(el, (byEl.get(el) ?? 0) + 1);
	}
	const topEl = [...byEl.entries()].sort((a, b) => b[1] - a[1])[0];
	if (topEl && topEl[1] >= 2) {
		const tier: 1 | 2 = topEl[1] >= 3 ? 2 : 1;
		const elName = elements[topEl[0]].name;
		out.push({
			id: 'focus',
			name: `${elName}系共鸣`,
			icon: 'icon-bolt',
			tier,
			count: topEl[1],
			el: topEl[0],
			about:
				tier === 2
					? `${elName}属性伙伴削韧 +30%，${elName}伤害 +10%`
					: `${elName}属性伙伴削韧 +18%`
		});
	} else if (unique.length >= 4 && byEl.size >= 4) {
		out.push({
			id: 'prism',
			name: '四色破阵',
			icon: 'icon-star',
			tier: 2,
			count: 4,
			about: '四位属性各不相同：击破敌人弱点时，全队行动提前 10%'
		});
	}

	return out;
}

/** Surface the closest almost-active synergy (1 member away) so players discover combos naturally. */
export function nearSynergyOf(ids: readonly HeroId[]): NearSynergy | null {
	const unique = [...new Set(ids)];
	const checks: Array<{ id: SynergyId; name: string; list: readonly HeroId[]; hint: string }> = [
		{ id: 'core', name: '星核中枢', list: CORE_IDS, hint: '再配 1 位 Hermes/小环/杰夫/阿索：按负面状态叠增伤' },
		{ id: 'studio', name: '多模态片场', list: STUDIO_IDS, hint: '再配 1 位小画/小影/Gemini：终结技互相充能' },
		{ id: 'runners', name: '后台三剑客', list: RUNNER_IDS, hint: '再配 1 位 Claude/Codex/AGY：开场 +1 战技点与提速' },
		{ id: 'roundtable', name: '圆桌辩手', list: ROUNDTABLE_IDS, hint: '再配 1 位对话模型伙伴：全队暴击与治疗提升' }
	];
	for (const row of checks) {
		const have = unique.filter((id) => row.list.includes(id)).length;
		if (have === 1) return { id: row.id, name: row.name, need: 2, have, hint: row.hint };
	}
	return null;
}

export const synergyBy = (list: readonly ActiveSynergy[], id: SynergyId) => list.find((s) => s.id === id);
