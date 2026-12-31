/** What the games of 星港 share: the crew, what real tasks bring, the day's missions. */
import type { OrbitSave, RunnerVoyage } from '$lib/apis/hermes';
import { dayKey, hash, pick, seeded, shuffle } from './rand';
import { num, today } from './save';
import type { PartId } from './ship-data';
import type { Place } from './ui';

export interface CrewMember {
	name: string;
	role: string;
	color: string;
	tint: string;
	lines: string[];
}

/** Pictures: static/port/face-<n>.webp, pilot-<n>.webp, ship-<n>.webp */
export const crew: CrewMember[] = [
	{
		name: 'Claude',
		role: '大副',
		color: '#ea6a24',
		tint: '#ffd9b8',
		lines: ['航线我都抄在书里了，随时能出发。', '先别急着开火，看清楚它们从哪边来。', '任务交了，补给箱在码头上。']
	},
	{
		name: 'Codex',
		role: '机械师',
		color: '#8b6fe0',
		tint: '#e2d9ff',
		lines: ['引擎调好了，多出来的那颗螺丝先放你那儿。', '合金够的话，机库还能再升一级。', '我不说话的时候，通常是在修东西。']
	},
	{
		name: 'AGY',
		role: '探险家',
		color: '#4f58d8',
		tint: '#c9f3fb',
		lines: ['今晚的星海里有大家伙，我闻到了！', '前面那片云长得像一条鲸鱼，去看看嘛！', '钓鱼要看天气，流星雨那天最好。']
	}
];

export function pilotOf(agent: string): number {
	const a = (agent || '').toLowerCase();
	return a.includes('claude') ? 0 : a.includes('codex') ? 1 : a.includes('agy') ? 2 : -1;
}

/** A pilot's level is work really done: 1 at none, 11 at 100 tasks, 21 at 400. */
export const pilotLevel = (tasks: number) => 1 + Math.floor(Math.sqrt(Math.max(0, tasks)));
export const nextLevelAt = (tasks: number) => pilotLevel(tasks) ** 2;

export const ranks: Array<[number, string]> = [
	[0, '星尘艇'],
	[5, '晨曦号'],
	[30, '巡星舰'],
	[200, '远航母舰'],
	[1000, '星门方舟'],
	[2500, '银河之冠']
];

export const ALLOY_PER_TASK = 3;

export interface Fleet {
	tasks: [number, number, number];
	total: number;
	/** tasks finished since midnight, by pilot */
	today: [number, number, number];
	rank: number;
	alloy: number;
}

export function fleetOf(voyages: RunnerVoyage[], now = new Date()): Fleet {
	const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000;
	const tasks: Fleet['tasks'] = [0, 0, 0];
	const today_: Fleet['today'] = [0, 0, 0];
	for (const v of voyages) {
		const who = pilotOf(v.agent);
		if (who < 0) continue;
		tasks[who]++;
		if (v.at >= midnight) today_[who]++;
	}
	const total = tasks[0] + tasks[1] + tasks[2];
	return {
		tasks,
		total,
		today: today_,
		rank: ranks.filter(([need]) => total >= need).length - 1,
		alloy: total * ALLOY_PER_TASK
	};
}

export const alloyOf = (fleet: Fleet, save: OrbitSave) => Math.max(0, fleet.alloy + num(save, 'alloy.in') - num(save, 'alloy.out'));

/** Coins of a flight: +5% for each task this pilot finished today (up to 50%), +4% a rank. */
export const flightBonus = (fleet: Fleet, who: number) => Math.min(0.5, fleet.today[who] * 0.05) + fleet.rank * 0.04;

// ---- crates: a finished task sends one ----
export interface Crate {
	id: string;
	who: number;
	at: number;
	title: string;
	size: 0 | 1 | 2;
}
export const CRATES_KEPT = 12;
export const crateNames = ['小补给箱', '补给箱', '大补给箱'];

/** Those not opened yet, oldest first; more than the pier holds are lost. */
export function cratesOf(voyages: RunnerVoyage[], openedAt: number): Crate[] {
	return voyages
		.filter((v) => v.at > openedAt + 0.01 && pilotOf(v.agent) >= 0)
		.sort((a, b) => a.at - b.at)
		.slice(-CRATES_KEPT)
		.map((v) => {
			const long = v.duration_s ?? 0;
			const work = v.tool_calls ?? 0;
			return {
				id: v.id,
				who: pilotOf(v.agent),
				at: v.at,
				title: (v.title ?? '').trim() || '一次没留下名字的航程',
				size: long >= 1500 || work >= 120 ? 2 : long >= 300 || work >= 30 ? 1 : 0
			};
		});
}

export interface Loot {
	coins: number;
	shrimp: number;
	candy: number;
	/** for the shipyard */
	parts: PartId[];
}
const SPARES: PartId[] = ['engine', 'core', 'cell', 'laser', 'missile', 'shield', 'drone', 'plate', 'wing', 'gatling', 'repair'];

/** What is inside is settled by the task's id: closing the lid and looking again changes nothing. */
export function lootOf(crate: Crate): Loot {
	const rand = seeded(hash(crate.id));
	return {
		coins: Math.round([45, 90, 170][crate.size] * (0.8 + rand() * 0.5)),
		shrimp: rand() < 0.3 + crate.size * 0.25 ? 1 + crate.size : 0,
		candy: rand() < 0.08 + crate.size * 0.12 ? 1 : 0,
		parts: rand() < [0.12, 0.4, 1][crate.size] ? [pick(SPARES, rand)] : []
	};
}

// ---- the day's missions: three games of the port, another three each day ----
export interface Mission {
	game: Exclude<Place, 'port'>;
	/** which of the day's counters it reads */
	key: string;
	need: number;
	text: string;
}

const missionPool: Record<Mission['game'], Mission[]> = {
	voyage: [
		{ game: 'voyage', key: 'run', need: 1, text: '飞完一次远征' },
		{ game: 'voyage', key: 'kill', need: 800, text: '击落 800 只' },
		{ game: 'voyage', key: 'boss', need: 1, text: '打赢一个首领' },
		{ game: 'voyage', key: 'daily', need: 1, text: '挑战一次每日异变' }
	],
	fishing: [
		{ game: 'fishing', key: 'fish', need: 6, text: '钓上 6 条' },
		{ game: 'fishing', key: 'rare', need: 2, text: '钓上 2 条稀有以上' },
		{ game: 'fishing', key: 'gold', need: 2, text: '钓上 2 条金星品质' },
		{ game: 'fishing', key: 'order', need: 1, text: '交一张委托' }
	],
	treasure: [
		{ game: 'treasure', key: 'stack', need: 1, text: '叠叠寻宝过 1 关' },
		{ game: 'treasure', key: 'match', need: 30, text: '凑齐 30 组图块' },
		{ game: 'treasure', key: 'jigsaw', need: 1, text: '拼好一幅图' }
	],
	base: [
		{ game: 'base', key: 'base', need: 2, text: '收两次港口的星币' },
		{ game: 'base', key: 'build', need: 1, text: '建造或升级一次' }
	],
	tower: [
		{ game: 'tower', key: 'defend', need: 1, text: '守一局塔防' },
		{ game: 'tower', key: 'waves', need: 12, text: '挡住 12 波虫群' }
	],
	diner: [
		{ game: 'diner', key: 'shift', need: 1, text: '开一晚餐厅' },
		{ game: 'diner', key: 'serve', need: 20, text: '招待 20 位客人' }
	],
	shipyard: [{ game: 'shipyard', key: 'duel', need: 2, text: '用自己的船打两场' }],
	squad: [
		{ game: 'squad', key: 'bout', need: 5, text: '小队演武打 5 轮' },
		{ game: 'squad', key: 'boutwin', need: 4, text: '小队演武赢 4 轮' }
	],
	alchemy: [
		{ game: 'alchemy', key: 'alchemy', need: 3, text: '炼 3 张灵感配方' },
		{ game: 'alchemy', key: 'theme', need: 1, text: '交一次炼金主题' }
	],
	cargo: [
		{ game: 'cargo', key: 'cargo', need: 8, text: '收 8 船货' },
		{ game: 'cargo', key: 'pipe', need: 1, text: '接通一次航线' }
	]
};

export const MISSION_COINS = 120;
export const MISSION_ALL_COINS = 260;

export function missionsOf(day: string): Mission[] {
	const rand = seeded(hash(`mission.${day}`));
	return shuffle(Object.keys(missionPool) as Array<Mission['game']>, rand)
		.slice(0, 3)
		.map((game) => pick(missionPool[game], rand));
}

export const missionDone = (save: OrbitSave, m: Mission) => today(save, m.key) >= m.need;

/** Days in a row, up to today, with all three missions rewarded (as far as the save remembers). */
export function missionStreak(save: OrbitSave, now = new Date()): number {
	const full = (offset: number) => (save.day[dayKey(offset, now)]?.['mission.all'] ?? 0) > 0;
	const start = full(0) ? 0 : 1;
	let n = 0;
	while (n < 14 && full(-(start + n))) n++;
	return n;
}
