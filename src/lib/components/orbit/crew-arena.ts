/**
 * 调度塔：基于真实网关与 HaloWebUI 记录的本周模型 MVP 荣誉榜（含每日颁花加星门经验）与双人对比卡。
 * 纯函数模块（无 DOM）。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { liveOf, wellOf, type CrewNow } from './crew-live';
import type { HeroId } from './heroes';
import { add, addToday, earn, today } from './save';

export type CrewMvpKind = 'workhorse' | 'speedster' | 'ironwall' | 'versatile';

export interface CrewMvp {
	kind: CrewMvpKind;
	title: string;
	heroId: HeroId;
	name: string;
	stat: string;
	color: string;
}

const weekWorkOf = (c: CrewNow) => c.calls.week.n + c.tasks.week + (c.calls.week.n ? 0 : c.said.week);

export function crewMvpsOf(roster: readonly CrewNow[]): CrewMvp[] {
	const out: CrewMvp[] = [];

	const topWork = [...roster]
		.filter((c) => weekWorkOf(c) > 0)
		.sort((a, b) => weekWorkOf(b) - weekWorkOf(a))[0];
	if (topWork) {
		out.push({
			kind: 'workhorse',
			title: '主力劳模',
			heroId: topWork.hero.id,
			name: topWork.hero.name,
			stat: `7 天 ${weekWorkOf(topWork).toLocaleString('en-US')} 次`,
			color: '#ffc83d'
		});
	}

	// 阿索 only looks things up (embeddings): half a second of that is no measure for one who answers
	const answering = roster.filter((c) => c.hero.id !== 'index');
	const fastest = [...answering]
		.filter((c) => c.calls.week.n >= 3 && c.calls.week.ms > 0)
		.sort((a, b) => a.calls.week.ms - b.calls.week.ms)[0];
	if (fastest) {
		const sec = fastest.calls.week.ms < 10_000 ? (fastest.calls.week.ms / 1000).toFixed(1) : String(Math.round(fastest.calls.week.ms / 1000));
		out.push({
			kind: 'speedster',
			title: '闪电快枪',
			heroId: fastest.hero.id,
			name: fastest.hero.name,
			stat: `均响 ${sec} 秒`,
			color: '#55bdff'
		});
	}

	const steadier = [...answering]
		.filter((c) => c.calls.week.n >= 5 && wellOf(c.calls.week) !== null)
		.sort((a, b) => (wellOf(b.calls.week) ?? 0) - (wellOf(a.calls.week) ?? 0) || b.calls.week.n - a.calls.week.n)[0];
	if (steadier) {
		out.push({
			kind: 'ironwall',
			title: wellOf(steadier.calls.week) === 100 ? '零错铁壁' : '最稳铁壁',
			heroId: steadier.hero.id,
			name: steadier.hero.name,
			stat: `成功率 ${wellOf(steadier.calls.week)}%`,
			color: '#46d39a'
		});
	}

	const versatile = [...roster]
		.filter((c) => c.rooms.length >= 2)
		.sort((a, b) => b.rooms.length - a.rooms.length || weekWorkOf(b) - weekWorkOf(a))[0];
	if (versatile) {
		out.push({
			kind: 'versatile',
			title: '全能跨界',
			heroId: versatile.hero.id,
			name: versatile.hero.name,
			stat: `覆盖 ${versatile.rooms.length} 个功能`,
			color: '#c79bff'
		});
	}

	return out;
}

export const CREW_CHEER_KEY = 'crew.cheer';
export const CREW_CHEER_COINS = 30;
export const CREW_CHEER_XP = 150;

export const crewCheeredToday = (s: OrbitSave): boolean => today(s, CREW_CHEER_KEY) > 0;

/** To be called inside `change`. Gives the cheered hero +150 Gate XP and +30 coins once per day. */
export function cheerCrewMvp(s: OrbitSave, heroId: HeroId): boolean {
	if (today(s, CREW_CHEER_KEY) > 0) return false;
	addToday(s, CREW_CHEER_KEY);
	add(s, `gt.x.${heroId}`, CREW_CHEER_XP);
	earn(s, CREW_CHEER_COINS);
	return true;
}

export interface CrewCompareRow {
	label: string;
	aText: string;
	bText: string;
	winner: 'a' | 'b' | 'tie';
}

export function compareCrewPair(a: CrewNow, b: CrewNow): CrewCompareRow[] {
	const wA = weekWorkOf(a);
	const wB = weekWorkOf(b);
	const msA = a.calls.week.ms;
	const msB = b.calls.week.ms;
	const okA = wellOf(a.calls.week);
	const okB = wellOf(b.calls.week);
	const liveA = liveOf(a);
	const liveB = liveOf(b);
	const fmtMs = (ms: number) => (!ms ? '—' : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} 秒`);

	return [
		{
			label: '7 天干活',
			aText: `${wA.toLocaleString('en-US')} 次`,
			bText: `${wB.toLocaleString('en-US')} 次`,
			winner: wA > wB ? 'a' : wB > wA ? 'b' : 'tie'
		},
		{
			label: '平均回话',
			aText: fmtMs(msA),
			bText: fmtMs(msB),
			winner: msA && msB ? (msA < msB ? 'a' : msB < msA ? 'b' : 'tie') : 'tie'
		},
		{
			label: '7 天成功率',
			aText: okA === null ? '—' : `${okA}%`,
			bText: okB === null ? '—' : `${okB}%`,
			winner: okA !== null && okB !== null ? (okA > okB ? 'a' : okB > okA ? 'b' : 'tie') : 'tie'
		},
		{
			label: '30 天覆盖功能',
			aText: `${a.rooms.length} 处`,
			bText: `${b.rooms.length} 处`,
			winner: a.rooms.length > b.rooms.length ? 'a' : b.rooms.length > a.rooms.length ? 'b' : 'tie'
		},
		{
			label: '星门攻击加成',
			aText: `+${liveA.atk}%`,
			bText: `+${liveB.atk}%`,
			winner: liveA.atk > liveB.atk ? 'a' : liveB.atk > liveA.atk ? 'b' : 'tie'
		}
	];
}
