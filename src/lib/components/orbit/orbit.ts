/** What the games of 星港 share: the crew, what real tasks bring, the day's missions. */
import type { OrbitSave, RealCount, RunnerVoyage, TodayCounts } from '$lib/apis/hermes';
import { CRATES_FROM, pilotOf } from './pilots';
import { dayKey, hash, pick, seeded, shuffle } from './rand';
import { add, addToday, earn, num, today } from './save';
import type { GamePlace } from './ui';

export interface CrewMember {
	name: string;
	role: string;
	color: string;
	tint: string;
	lines: string[];
}

export { pilotOf };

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
	/** latest run id of the same voyage when resumed after retries/follow-ups */
	run?: string;
	later?: string[];
	who: number;
	at: number;
	title: string;
	size: 0 | 1 | 2;
	/** planets passed on the way, as the strip of the running task counts them */
	planets: number;
	/** a further round of a task that has brought its crate: only a small one */
	parcel?: true;
}
export const CRATES_KEPT = 12;
export const crateNames = ['小补给箱', '补给箱', '大补给箱'];
export const nameOfCrate = (crate: Crate) => (crate.parcel ? '续航包裹' : crateNames[crate.size]);

/** Steps from one planet to the next: a flight has no known end, so nothing says how much is left. */
export const LEG_STEPS = 15;

/** Opened crates are marked one by one in the day's counters, which the save keeps for 14 days;
 * no crate older than this is handed out. Before, everything up to one moment counted as opened. */
const CRATE_DAYS = 13;
const markOf = (id: string) => `c.${hash(id).toString(36)}`;
export const crateOpened = (save: OrbitSave, id: string) => Object.values(save.day).some((row) => row[markOf(id)]);

const crateOf = (v: RunnerVoyage): Crate => {
	const long = v.duration_s ?? 0;
	const work = v.tool_calls ?? 0;
	return {
		id: v.id,
		run: v.run,
		later: v.later,
		who: pilotOf(v.agent),
		at: v.at,
		title: (v.title ?? '').trim() || '一次没留下名字的航程',
		size: long >= 1500 || work >= 120 ? 2 : long >= 300 || work >= 30 ? 1 : 0,
		planets: Math.floor(work / LEG_STEPS)
	};
};

/** Those not opened yet, oldest first; more than the pier holds are lost. */
export function cratesOf(voyages: RunnerVoyage[], save: OrbitSave, now = Date.now() / 1000): Crate[] {
	const before = Math.min(num(save, 'crate.at'), CRATES_FROM);
	return voyages
		.filter((v) => v.at > before + 0.01 && v.at > now - CRATE_DAYS * 86400 && pilotOf(v.agent) >= 0 && !crateOpened(save, v.id))
		.sort((a, b) => a.at - b.at)
		.slice(-CRATES_KEPT)
		.map(crateOf);
}

/** A report's own crate: the voyage that ended with this run, or else a small parcel. */
export function crateOfRun(voyages: RunnerVoyage[], run: { id: string; agent: string; at: number }): Crate {
	const voyage = voyages.find((v) => (v.run ?? v.id) === run.id);
	if (voyage) return crateOf(voyage);
	return { id: run.id, who: pilotOf(run.agent), at: run.at, title: '', size: 0, planets: 0, parcel: true };
}

export interface Loot {
	coins: number;
	shrimp: number;
	candy: number;
	/** for 星牌秘境 */
	shards: number;
}
const PLANET_COINS = 5;
const PLANET_COINS_MOST = 60;
export const planetCoins = (crate: Crate) => Math.min(PLANET_COINS_MOST, crate.planets * PLANET_COINS);

/** What is inside is settled by the task's id: closing the lid and looking again changes nothing. */
export function lootOf(crate: Crate): Loot {
	const rand = seeded(hash(crate.id));
	if (crate.parcel) return { coins: 20 + Math.floor(rand() * 21), shrimp: rand() < 0.15 ? 1 : 0, candy: 0, shards: 0 };
	return {
		coins: Math.round([45, 90, 170][crate.size] * (0.8 + rand() * 0.5)) + planetCoins(crate),
		shrimp: rand() < 0.3 + crate.size * 0.25 ? 1 + crate.size : 0,
		candy: rand() < 0.08 + crate.size * 0.12 ? 1 : 0,
		shards: rand() < [0.2, 0.6, 1][crate.size] ? 3 + crate.size * 2 + Math.floor(rand() * 3) : 0
	};
}

/** To be used inside `change`: what is in them goes to the stores, each crate once. */
export function takeCrates(s: OrbitSave, list: Crate[]): Loot {
	const sum: Loot = { coins: 0, shrimp: 0, candy: 0, shards: 0 };
	for (const crate of list) {
		if (crateOpened(s, crate.id)) continue;
		const loot = lootOf(crate);
		sum.coins += loot.coins;
		sum.shrimp += loot.shrimp;
		sum.candy += loot.candy;
		sum.shards += loot.shards;
		addToday(s, markOf(crate.id));
		add(s, 'crate.n');
		addToday(s, 'crate');
	}
	earn(s, sum.coins);
	add(s, 'shrimp.in', sum.shrimp);
	add(s, 'candy.in', sum.candy);
	add(s, 'shard.in', sum.shards);
	return sum;
}

// ---- the day's missions: two things done in HaloWebUI and one game, others each day ----
export interface Mission {
	/** which of the day's counters it reads */
	key: string;
	need: number;
	text: string;
	icon: string;
	/** a game: the place, and the counter is the save's */
	game?: GamePlace;
	/** a real thing: the counter is what the server finds done today; where to do it, and how */
	real?: RealCount;
	href?: string;
	/** something that really waits for one today: done on a 真事卡 in the hall */
	errand?: true;
	/** put into the chat's input on arrival */
	input?: string;
	how?: string;
}
type GameMission = Mission & { game: NonNullable<Mission['game']> };
type Plain = Omit<GameMission, 'icon'>;

/** What counts is what the features themselves keep: backend/open_webui/utils/orbit_today.py. */
const realPool: Mission[] = [
	{ key: 'redraw', real: 'redraw', need: 1, icon: 'icon-redraw', text: '把一张旧图改一版', how: '图库里点开一张，选「以此图改一版」', href: '/workspace/images?tab=gallery' },
	{ key: 'draw', real: 'draw', need: 1, icon: 'icon-album', text: '画一张新图', how: '生图工作台或对话里画的都算', href: '/workspace/images' },
	{ key: 'ask', real: 'ask', need: 1, icon: 'icon-trophy', text: '用精答问一个问题', how: '它会挑最合适的助手来答', href: '/answer' },
	{ key: 'discuss', real: 'discuss', need: 1, icon: 'icon-table', text: '让讨论台聊一个话题', how: '几个模型各说各的，再给结论', href: '/discuss' },
	{ key: 'task', real: 'task', need: 1, icon: 'icon-crate', text: '派一件后台任务并做完', how: '「去做」会填好 /officlaude，写上要做的事发出去；做完的报告下面有补给箱', href: '/', input: '/officlaude ' },
	{ key: 'paper', real: 'paper', need: 1, icon: 'icon-paper', text: '拿一份文件或截图提问', how: '拖进输入框，或点左边的 +', href: '/' },
	{ key: 'voice', real: 'voice', need: 1, icon: 'icon-mic', text: '和 AI 用嘴聊两句', how: '输入框右边的实时语音', href: '/' },
	// these two are kept by the save, as the plays they are (perk.ts)
	{ key: 'check-n', need: 1, icon: 'icon-book', text: '抽查一份精答', how: '联网查过资料的，答案下面有「抽查出处」', href: '/answer' },
	{ key: 'blind-n', need: 1, icon: 'icon-mirror', text: '蒙着名字挑一次', how: '讨论选「各自回答」，打开「蒙眼挑」；生图的「对比」也算', href: '/discuss' },
	{ key: 'old', real: 'old', need: 1, icon: 'bld-scope-0', text: '接着聊一场一周前的对话', how: '在左边历史里翻一场，接着问一句', href: '/' }
];

const gamePool: Record<Plain['game'], Plain[]> = {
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
	deck: [
		{ game: 'deck', key: 'climb', need: 1, text: '爬一趟星牌秘境' },
		{ game: 'deck', key: 'floors', need: 12, text: '在秘境里走 12 层' },
		{ game: 'deck', key: 'deckboss', need: 1, text: '打倒一个秘境首领' }
	],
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
	],
	bridge: [
		{ game: 'bridge', key: 'watch', need: 1, text: '上舰桥值一班' },
		{ game: 'bridge', key: 'deskcard', need: 40, text: '值班答 40 张牌' }
	],
	gate: [
		{ game: 'gate', key: 'gate', need: 3, text: '星门讨伐打赢 3 场' },
		{ game: 'gate', key: 'gatefault', need: 1, text: '讨伐一只故障首领' }
	]
};

export const MISSION_COINS = 120;
export const MISSION_ALL_COINS = 260;

const gameIcons: Record<Plain['game'], string> = {
	voyage: 'ship-0',
	fishing: 'fish-bluefin',
	treasure: 'icon-chest',
	base: 'icon-hammer',
	tower: 'tower-cannon',
	diner: 'kit-chef',
	deck: 'cardroom',
	squad: 'squad-1',
	alchemy: 'icon-cauldron',
	cargo: 'cargo-freighter',
	bridge: 'bend-cat',
	gate: 'gear-3'
};

/** `tasks`: whether this account has background tasks at all. */
export function missionsOf(day: string, tasks = true): Mission[] {
	const rand = seeded(hash(`mission.${day}`));
	const game = pick(pick(Object.values(gamePool), rand), rand);
	return [...shuffle(realPool.filter((m) => tasks || m.real !== 'task'), rand).slice(0, 2), { ...game, icon: gameIcons[game.game] }];
}

/** 审一部视频: on some days it takes the place of one of the two, once there is a finished video nobody
 * has watched. Which days is settled by the day; that it did is kept with the day's counters, so that
 * the three stay the same on every device and after it was watched. */
const VIDEO_MISSION: Mission = {
	key: 'vid',
	need: 1,
	icon: 'feat-film',
	text: '审一部做好的视频',
	how: '从视频库打开一部，从头看完，哪里不对就按一下',
	href: '/workspace/videos?tab=library'
};
const VIDEO_DAY = 'mission.vid';
/** The place it would take; null on the days it is not asked for (as often as any other of the pool). */
export const videoSlot = (day: string): number | null => {
	const roll = Math.floor(seeded(hash(`video.${day}`))() * (realPool.length + 1));
	return roll < 2 ? roll : null;
};
export const takesVideo = (s: OrbitSave, day: string) => (s.day[day]?.[VIDEO_DAY] ?? 0) > 0;
/** To be used inside `change`. */
export const giveVideoDay = (s: OrbitSave) => {
	if (!today(s, VIDEO_DAY)) addToday(s, VIDEO_DAY);
};
/** What really waits goes first, when something does: any one thing settled today counts for it. Which
 * kind it speaks of is kept with the day's counters, like the day of a video: it stays for that day. */
export const WAITING_TEXT = {
	ask: { icon: 'icon-ticket', text: '回一句：有任务在等你说话', how: '大厅里的「真事卡」会把问题递过来，点几下就发回去' },
	cron: { icon: 'cargo-freighter', text: '看看没跑成的定时任务', how: '再跑一次、先停掉，或者派人去查' },
	outcome: { icon: 'icon-orb', text: '补一句：之前讨论定的事后来怎么样', how: '点一下就记好，以后讨论会拿它当参考' },
	compare: { icon: 'icon-mirror', text: '把上次没挑完的对比挑了', how: '名字先遮着，挑你最想留的那张' },
	memory: { icon: 'icon-chest', text: '看一条它记了很久的事还对不对', how: '还对就留着，过时了就删掉' }
} as const;
export type WaitingKind = keyof typeof WAITING_TEXT;
const WAITING_DAY = 'mission.w.';
const waitingKinds = Object.keys(WAITING_TEXT) as WaitingKind[];
export const waitingToday = (s: OrbitSave, day: string) => waitingKinds.find((kind) => (s.day[day]?.[WAITING_DAY + kind] ?? 0) > 0) ?? null;
/** Not where a video has already taken the first place today. */
export const mayWait = (s: OrbitSave, day: string) => !waitingToday(s, day) && !(takesVideo(s, day) && videoSlot(day) === 0) && !(s.day[day]?.[missionMark(0)] ?? 0);
/** To be used inside `change`. */
export const giveWaiting = (s: OrbitSave, kind: WaitingKind) => addToday(s, WAITING_DAY + kind);

/** The day's three as they stand in this save. */
export function missionsNow(s: OrbitSave, day: string, tasks = true): Mission[] {
	const list = missionsOf(day, tasks);
	const slot = takesVideo(s, day) ? videoSlot(day) : null;
	if (slot !== null) list[slot] = VIDEO_MISSION;
	const waiting = waitingToday(s, day);
	if (waiting && slot !== 0) list[0] = { key: 'errand.done', need: 1, errand: true, ...WAITING_TEXT[waiting] };
	return list;
}

export const missionFar = (save: OrbitSave, m: Mission, counts: TodayCounts) => (m.real ? (counts[m.real] ?? 0) : today(save, m.key));
export const missionDone = (save: OrbitSave, m: Mission, counts: TodayCounts) => missionFar(save, m, counts) >= m.need;

/** What marks one of the day's three as rewarded (`mission.<i>` marked those of before they asked for real things). */
export const missionMark = (i: number) => `real.${i}`;

/** To be used inside `change`: the reward of one of the day's three, once; true when it was the last. */
export function takeMission(s: OrbitSave, i: number): boolean {
	if (today(s, missionMark(i))) return false;
	addToday(s, missionMark(i));
	earn(s, MISSION_COINS);
	if ([0, 1, 2].some((j) => !today(s, missionMark(j))) || today(s, 'mission.all')) return false;
	addToday(s, 'mission.all');
	add(s, 'mission.days');
	earn(s, MISSION_ALL_COINS);
	add(s, 'candy.in');
	return true;
}

/** Days in a row, up to today, with all three missions rewarded (as far as the save remembers). */
export function missionStreak(save: OrbitSave, now = new Date()): number {
	const full = (offset: number) => (save.day[dayKey(offset, now)]?.['mission.all'] ?? 0) > 0;
	const start = full(0) ? 0 : 1;
	let n = 0;
	while (n < 14 && full(-(start + n))) n++;
	return n;
}
