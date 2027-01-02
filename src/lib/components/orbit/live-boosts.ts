/** 实时在岗联动: brings live model-gateway duty & real HaloWebUI usage (crew-live.ts, totals)
 * into 小队演武, 星牌秘境, and 星际塔防 with small, strictly bounded bonuses so core game balance
 * and deterministic tests remain intact when live data is absent. Pure (no DOM). */
import type { FaultKind, ModelFault, OrbitCrew, OrbitSave } from '$lib/apis/hermes';
import { crewOf, faultNames, onDuty, type CrewNow } from './crew-live';
import { heroes, type HeroId } from './heroes';
import { today } from './save';

const didToday = (one: CrewNow | undefined) =>
	Boolean(one && (one.calls.today.n > 0 || one.said.today > 0 || one.tasks.today > 0));

// ---- 小队演武 ----
export interface SquadLive {
	/** per-pal (0=Claude, 1=Codex, 2=AGY) combat morale multiplier bonus (0 .. 0.08) */
	palBonus: [number, number, number];
	/** extra starting gold from real completed Agent Teams (0 .. 3) */
	startGold: number;
	/** extra coin settlement bonus from real completed Agent Teams (0 .. 0.10) */
	coinBonus: number;
	teamsDone: number;
	leads: Array<{ who: 0 | 1 | 2; name: string; bonusPct: number; reason: string }>;
}

export function squadLiveOf(list: readonly CrewNow[], teamsDone = 0): SquadLive {
	const palBonus: [number, number, number] = [0, 0, 0];
	const leads: SquadLive['leads'] = [];
	for (const who of [0, 1, 2] as const) {
		const id = heroes[who].id;
		const one = crewOf(id, list);
		let bonus = 0;
		let reason = '本周暂歇';
		if (one?.duty === 'busy') {
			bonus = 0.08;
			reason = '正在干活';
		} else if (one && onDuty(one) && didToday(one)) {
			bonus = 0.05;
			reason = '今日在岗';
		} else if (one && onDuty(one)) {
			bonus = 0.03;
			reason = '本周在岗';
		}
		palBonus[who] = bonus;
		leads.push({ who, name: heroes[who].name, bonusPct: Math.round(bonus * 100), reason });
	}
	const cleanTeams = Math.max(0, Math.floor(teamsDone || 0));
	return {
		palBonus,
		startGold: Math.min(3, Math.floor(cleanTeams / 15)),
		coinBonus: Math.min(0.1, Math.floor(cleanTeams / 5) * 0.01),
		teamsDone: cleanTeams,
		leads
	};
}

// ---- 星牌秘境 ----
export interface DeckLive {
	heroHp: number;
	heroReason: string;
	mateGold: number;
	mateReason: string;
}

export function deckLiveOf(list: readonly CrewNow[], heroIdx: 0 | 1 | 2, mateId: HeroId): DeckLive {
	const hero = crewOf(heroes[heroIdx].id, list);
	const mate = crewOf(mateId, list);
	let heroHp = 0;
	let heroReason = '';
	if (hero?.duty === 'busy') {
		heroHp = 8;
		heroReason = '正在干活，出发生命 +8';
	} else if (hero && onDuty(hero) && didToday(hero)) {
		heroHp = 6;
		heroReason = '今日在岗，出发生命 +6';
	} else if (hero && onDuty(hero)) {
		heroHp = 3;
		heroReason = '本周在岗，出发生命 +3';
	}

	let mateGold = 0;
	let mateReason = '';
	if (mate?.duty === 'busy') {
		mateGold = 35;
		mateReason = '正在忙，同行带 +35 金币';
	} else if (mate && onDuty(mate) && didToday(mate)) {
		mateGold = 25;
		mateReason = '今日在岗，同行带 +25 金币';
	} else if (mate && onDuty(mate)) {
		mateGold = 15;
		mateReason = '本周在岗，同行带 +15 金币';
	}

	return { heroHp, heroReason, mateGold, mateReason };
}

// ---- 星际塔防 ----
export const TOWER_ALERT_COINS = 150;
export const TOWER_ALERT_ALLOY = 4;

export interface TowerAlert {
	kind: FaultKind;
	bossName: string;
	model: string;
	count: number;
	claimed: boolean;
}

export interface TowerLive {
	energyBonus: number;
	pilotReason: string;
	alert: TowerAlert | null;
}

export function towerLiveOf(
	list: readonly CrewNow[],
	book: OrbitCrew | null,
	save: OrbitSave,
	pilotIdx: number,
	/** put right in 星门讨伐 meanwhile (gate-repair.ts) */
	mended: (fault: ModelFault) => boolean = () => false
): TowerLive {
	const id = heroes[Math.min(2, Math.max(0, pilotIdx))]?.id ?? 'claude';
	const one = crewOf(id, list);
	let energyBonus = 0;
	let pilotReason = '';
	if (one?.duty === 'busy') {
		energyBonus = 25;
		pilotReason = '正在干活，开局能量 +25';
	} else if (one && onDuty(one) && didToday(one)) {
		energyBonus = 20;
		pilotReason = '今日在岗，开局能量 +20';
	} else if (one && onDuty(one)) {
		energyBonus = 10;
		pilotReason = '本周在岗，开局能量 +10';
	}

	const faults = (book?.calls?.faults ?? []).filter((fault) => !mended(fault));
	const top = faults.length ? [...faults].sort((a, b) => b.at - a.at)[0] : null;
	const alert: TowerAlert | null = top
		? {
				kind: top.kind,
				bossName: faultNames[top.kind].name,
				model: top.model,
				count: top.n,
				claimed: today(save, 'td.alert') > 0
			}
		: null;

	return { energyBonus, pilotReason, alert };
}

// ---- 星际远征 ----
export interface VoyageLive {
	/** bounded fire-rate bonus (0 .. 0.08), ignored in daily mode */
	rateBonus: number;
	/** bounded starting max-HP bonus (0 .. 15), ignored in daily mode */
	hpBonus: number;
	reason: string;
}

export function voyageLiveOf(list: readonly CrewNow[], pilotIdx: number): VoyageLive {
	const id = heroes[Math.min(2, Math.max(0, pilotIdx))]?.id ?? 'claude';
	const one = crewOf(id, list);
	if (one?.duty === 'busy') {
		return { rateBonus: 0.08, hpBonus: 15, reason: '正在干活，射速 +8%、生命 +15' };
	}
	if (one && onDuty(one) && didToday(one)) {
		return { rateBonus: 0.05, hpBonus: 10, reason: '今日在岗，射速 +5%、生命 +10' };
	}
	if (one && onDuty(one)) {
		return { rateBonus: 0.03, hpBonus: 5, reason: '本周在岗，射速 +3%、生命 +5' };
	}
	return { rateBonus: 0, hpBonus: 0, reason: '' };
}

/** Human-readable summary of all live non-Gate bonuses a crew member currently grants across 星港. */
export function crewLiveSummaryOf(list: readonly CrewNow[], heroId: HeroId): string {
	const one = crewOf(heroId, list);
	if (!one || !onDuty(one)) return '';
	const parts: string[] = [];
	const idx = heroes.findIndex((h) => h.id === heroId);
	if (idx === 0 || idx === 1 || idx === 2) {
		const vg = voyageLiveOf(list, idx);
		const sq = squadLiveOf(list, 0);
		const dk = deckLiveOf(list, idx, heroId);
		const energy = one.duty === 'busy' ? 25 : didToday(one) ? 20 : 10;
		if (vg.rateBonus > 0) parts.push(`远征射速 +${Math.round(vg.rateBonus * 100)}% / 生命 +${vg.hpBonus}`);
		if (sq.palBonus[idx] > 0) parts.push(`小队演武 +${Math.round(sq.palBonus[idx] * 100)}%`);
		if (dk.heroHp > 0) parts.push(`星牌生命 +${dk.heroHp}`);
		if (energy > 0) parts.push(`塔防初始能量 +${energy}`);
	} else {
		const dk = deckLiveOf(list, 0, heroId);
		if (dk.mateGold > 0) parts.push(`星牌同行带 +${dk.mateGold} 金币`);
	}
	return parts.join('；');
}
