/** 星牌秘境「今日真活祝愿」: turns today's real HaloWebUI feature usage into build-shaping
 * deckbuilder boons for climb runs (ignored in daily mode so daily seeds stay fair). Pure (no DOM). */
import type { OrbitCrew, TodayCounts } from '$lib/apis/hermes';

export type WorkBoonId = 'task' | 'draw' | 'ask' | 'discuss' | 'paper' | 'gateway';

export interface WorkBoon {
	id: WorkBoonId;
	name: string;
	icon: string;
	source: string;
	about: string;
}

export const WORK_BOONS: readonly WorkBoon[] = [
	{
		id: 'task',
		name: '航线补给',
		icon: 'icon-crate',
		source: '今日跑过后台任务',
		about: '每场首回合多抽 1 张牌，并获得 5 点格挡'
	},
	{
		id: 'draw',
		name: '灵感泼墨',
		icon: 'icon-album',
		source: '今日生图或改图',
		about: '每场战斗打出的第 1 张技能牌额外抽 1 张牌'
	},
	{
		id: 'ask',
		name: '追根究底',
		icon: 'icon-orb',
		source: '今日用过精答',
		about: '每场战斗开始时，所有敌人带 1 层「破绽」'
	},
	{
		id: 'discuss',
		name: '圆桌共振',
		icon: 'icon-table',
		source: '今日开过讨论台',
		about: '每回合打出第 4 张牌时，回复 1 点能量'
	},
	{
		id: 'paper',
		name: '资料批注',
		icon: 'icon-paper',
		source: '今日带文件或截图提问',
		about: '每场战斗开始时获得 1 点敏捷（格挡 +1）与 2 页书'
	},
	{
		id: 'gateway',
		name: '热机通道',
		icon: 'icon-bolt',
		source: '今日网关活跃调用',
		about: '每场胜利多得 8 金币，并额外回复 2 点生命'
	}
];

export const boonOf = (id: WorkBoonId | '' | undefined): WorkBoon | null =>
	WORK_BOONS.find((b) => b.id === id) ?? null;

export interface DeckBoonInput {
	today?: TodayCounts | null;
	runningTasks?: number;
	crewBook?: OrbitCrew | null;
}

/** Return all work boons unlocked by real HaloWebUI activity today. */
export function availableBoonsOf(input: DeckBoonInput): WorkBoon[] {
	const t = input.today ?? {};
	const running = Math.max(0, Math.floor(input.runningTasks ?? 0));
	const callsToday = Object.values(input.crewBook?.calls?.today ?? {}).reduce(
		(sum, cell) => sum + (cell?.n ?? 0),
		0
	);
	const unlocked = new Set<WorkBoonId>();
	if (running > 0 || (t.task ?? 0) > 0) unlocked.add('task');
	if ((t.draw ?? 0) + (t.redraw ?? 0) > 0) unlocked.add('draw');
	if ((t.ask ?? 0) > 0) unlocked.add('ask');
	if ((t.discuss ?? 0) > 0) unlocked.add('discuss');
	if ((t.paper ?? 0) > 0) unlocked.add('paper');
	if (callsToday >= 15) unlocked.add('gateway');
	return WORK_BOONS.filter((b) => unlocked.has(b.id));
}
