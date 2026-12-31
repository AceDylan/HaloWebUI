import type {
	OrbitFishingState,
	OrbitFleetState,
	OrbitTreasureBest,
	OrbitTreasureState,
	OrbitUserState,
	RunnerVoyage
} from '$lib/apis/hermes';

export interface CrewMember {
	name: string;
	role: string;
	station: string;
	color: string;
	accent: string;
	gear: [string, string, string];
	lines: [string, string, string];
}

export const crew: CrewMember[] = [
	{
		name: 'Claude',
		role: '大副',
		station: '指挥桥',
		color: '#f59e0b',
		accent: '#fde68a',
		gear: ['星航罗盘', '跃迁星图', '星环权杖'],
		lines: [
			'航线已经校准，沿途的星港也标好了补给点。',
			'别告诉机械师，我又给指挥桥加了一层观测窗。',
			'任务链归档完毕，下一程随时可以起飞。'
		]
	},
	{
		name: 'Codex',
		role: '机械师',
		station: '动力舱',
		color: '#818cf8',
		accent: '#c7d2fe',
		gear: ['共振扳手', '聚能焊锤', '反物质炉'],
		lines: [
			'引擎调校完毕，顺手把水族箱的恒温阀也修了。',
			'多出来的这颗钛合金螺丝，先放舰长那儿保管。',
			'反应堆输出很稳，再跑十条任务链也不发热。'
		]
	},
	{
		name: 'AGY',
		role: '探险家',
		station: '观测台',
		color: '#2dd4bf',
		accent: '#99f6e4',
		gear: ['光谱望远镜', '星尘捕网', '引力透镜'],
		lines: [
			'舰长，前方那片星云的轮廓看起来特别像一条鲸鱼。',
			'发现一颗未命名小行星，申请登记为「罐头星」。',
			'深空雷达扫到了好东西，记得去星海抛两竿。'
		]
	}
];

export function pilot(agent: string): number {
	const a = (agent || '').toLowerCase();
	return a.includes('claude') ? 0 : a.includes('codex') ? 1 : a.includes('agy') ? 2 : -1;
}

export type Logbook = Record<string, [number, number]>;

export interface FlightMeta {
	who: number;
	at: number;
	project: string;
	title: string;
	duration_s: number | null;
	tool_calls: number | null;
}

export type FlightMetaMap = Record<string, FlightMeta>;

/** The server's voyages as the log and what is told of the latest ones. */
export function readVoyages(voyages: RunnerVoyage[]): { book: Logbook; meta: FlightMetaMap } {
	const book: Logbook = {};
	const meta: FlightMetaMap = {};
	for (const v of voyages) {
		const who = pilot(v.agent);
		if (who < 0) continue;
		book[v.id] = [who, v.at];
		if (v.title || v.project || v.duration_s || v.tool_calls) {
			meta[v.id] = {
				who,
				at: v.at,
				project: v.project ?? '',
				title: v.title ?? '',
				duration_s: v.duration_s ?? null,
				tool_calls: v.tool_calls ?? null
			};
		}
	}
	return { book, meta };
}

export interface CrewProgress {
	level: number;
	curInLevel: number;
	spanInLevel: number;
	ratio: number;
	gearIndex: number;
	nextGearAt: number | null;
	medal: string;
	nextMedalName: string | null;
	nextMedalAt: number | null;
}

const CREW_MEDAL_TIERS: Array<[number, string]> = [
	[10, '远征勋章'],
	[100, '百航勋章'],
	[300, '传奇舰官'],
	[500, '星海统帅'],
	[800, '银河先驱'],
	[1200, '永恒领航']
];

export function crewProgress(count: number): CrewProgress {
	const safe = Math.max(0, count);
	const lv = 1 + Math.floor(Math.sqrt(safe));
	const floor = (lv - 1) * (lv - 1);
	const ceil = lv * lv;
	const spanInLevel = Math.max(1, ceil - floor);
	const curInLevel = Math.max(0, safe - floor);
	const gearIndex = safe >= 150 ? 2 : safe >= 20 ? 1 : 0;
	const nextGearAt = gearIndex === 0 ? 20 : gearIndex === 1 ? 150 : null;
	let medal = '';
	let nextMedalName: string | null = null;
	let nextMedalAt: number | null = null;
	for (const [need, name] of CREW_MEDAL_TIERS) {
		if (safe >= need) {
			medal = name;
		} else {
			nextMedalName = name;
			nextMedalAt = need;
			break;
		}
	}
	return {
		level: lv,
		curInLevel,
		spanInLevel,
		ratio: Math.min(1, curInLevel / spanInLevel),
		gearIndex,
		nextGearAt,
		medal,
		nextMedalName,
		nextMedalAt
	};
}

export function jointDays(book: Logbook): number {
	const byDay = new Map<string, Set<number>>();
	for (const [who, at] of Object.values(book)) {
		if (!Number.isFinite(at)) continue;
		const d = new Date(at * 1000);
		const key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
		let set = byDay.get(key);
		if (!set) {
			set = new Set<number>();
			byDay.set(key, set);
		}
		set.add(who);
	}
	let n = 0;
	for (const set of byDay.values()) {
		if (set.size >= 2) n++;
	}
	return n;
}

export function formatDuration(seconds: number | null | undefined): string {
	if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
	const s = Math.round(seconds);
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	const rem = s % 60;
	if (m < 60) return rem ? `${m}m ${rem}s` : `${m}m`;
	const h = Math.floor(m / 60);
	return `${h}h ${m % 60}m`;
}

export const hulls = ['星尘艇', '晨曦号', '巡星舰', '远航母舰', '星门方舟'];
export const stages = [0, 5, 30, 200, 1000];
export const PRESTIGE_STEP = 250;

export interface HullProgress {
	level: number;
	name: string;
	prestigeRing: number;
	nextLabel: string;
	remaining: number;
	ratio: number;
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const romanOf = (n: number) => ROMAN[n - 1] ?? String(n);

export function hullProgress(total: number): HullProgress {
	const safe = Math.max(0, total);
	const level = Math.max(0, stages.filter((v) => safe >= v).length - 1);
	const nextHullAt = stages[level + 1] ?? null;
	if (nextHullAt !== null) {
		const span = Math.max(1, nextHullAt - stages[level]);
		return {
			level,
			name: hulls[level],
			prestigeRing: 0,
			nextLabel: `下一阶「${hulls[level + 1]}」`,
			remaining: nextHullAt - safe,
			ratio: Math.min(1, (safe - stages[level]) / span)
		};
	}
	const beyond = safe - stages[stages.length - 1];
	const ring = Math.floor(beyond / PRESTIGE_STEP) + 1;
	const inRing = beyond % PRESTIGE_STEP;
	return {
		level,
		name: `${hulls[level]} · 星环 ${romanOf(ring)}`,
		prestigeRing: ring,
		nextLabel: `荣耀阶梯 · 星环 ${romanOf(ring + 1)}`,
		remaining: PRESTIGE_STEP - inRing,
		ratio: Math.min(1, inRing / PRESTIGE_STEP)
	};
}

export const worlds = [
	'海盐',
	'琥珀',
	'薄荷',
	'流萤',
	'鲸落',
	'银杏',
	'静海',
	'浮冰',
	'绯红',
	'月桂',
	'晨雾',
	'暮砂'
];
export const sectorEvents = [
	'星港补给站 · 能源满格',
	'星际商人赠来一块暖色琥珀',
	'深空打捞到一箱稀有合金',
	'观测到迁徙中的星海鲸群'
];

export type BridgeThemeId = 'ion' | 'amber' | 'emerald' | 'aurora';

export interface BridgeTheme {
	id: BridgeThemeId;
	name: string;
	cost: number;
	primary: string;
	secondary: string;
	glow: string;
	note: string;
}

export const bridgeThemes: BridgeTheme[] = [
	{
		id: 'ion',
		name: '星蓝离子',
		cost: 0,
		primary: '#38bdf8',
		secondary: '#818cf8',
		glow: 'rgba(56, 189, 248, 0.34)',
		note: '标准深空离子光效'
	},
	{
		id: 'amber',
		name: '琥珀跃迁',
		cost: 180,
		primary: '#f59e0b',
		secondary: '#fb923c',
		glow: 'rgba(245, 158, 11, 0.34)',
		note: '跃迁引擎暖金舰桥'
	},
	{
		id: 'emerald',
		name: '翡翠星云',
		cost: 240,
		primary: '#10b981',
		secondary: '#2dd4bf',
		glow: 'rgba(45, 212, 191, 0.34)',
		note: '深海极光翡翠舰桥'
	},
	{
		id: 'aurora',
		name: '极光星环',
		cost: 360,
		primary: '#c084fc',
		secondary: '#38bdf8',
		glow: 'rgba(192, 132, 252, 0.36)',
		note: '星门跃迁紫青极光'
	}
];

export interface FleetBadge {
	id: 'voyager' | 'starseeker' | 'admiral';
	name: string;
	icon: string;
	cost: number;
	note: string;
}

export const fleetBadges: FleetBadge[] = [
	{ id: 'voyager', name: '星海拓荒者', icon: '✦', cost: 120, note: '刻录首批深空航道' },
	{ id: 'starseeker', name: '深空观测官', icon: '◈', cost: 220, note: '标记未知星云脉冲' },
	{ id: 'admiral', name: '星门总舰长', icon: '★', cost: 400, note: '统御主力远航编队' }
];

export const SONAR_PACK_SIZE = 3;
export const SONAR_UNIT_COST = 20;
export const SONAR_PACK_COST = SONAR_PACK_SIZE * SONAR_UNIT_COST;

export function spentAlloyOf(
	fleet: Pick<OrbitFleetState, 'themes' | 'badges'>,
	fishing: Pick<OrbitFishingState, 'sonarBought'>
): number {
	const themeSpent = bridgeThemes
		.filter((t) => t.cost > 0 && fleet.themes.includes(t.id))
		.reduce((sum, t) => sum + t.cost, 0);
	const badgeSpent = fleetBadges
		.filter((b) => fleet.badges.includes(b.id))
		.reduce((sum, b) => sum + b.cost, 0);
	const sonarSpent = Math.max(0, Math.floor(fishing.sonarBought || 0)) * SONAR_UNIT_COST;
	return themeSpent + badgeSpent + sonarSpent;
}

export type Rarity = 'common' | 'rare' | 'epic' | 'curio' | 'legendary';

export interface Species {
	id: string;
	name: string;
	rarity: Rarity;
	rarityLabel: string;
	color: string;
	sizeRange: [number, number];
	note: string;
}

// Keep first 8 entries aligned with legacy v1 8-slot tank indices for lossless migration.
export const species: Species[] = [
	{
		id: 'bluefin',
		name: '蓝鳍星鱼',
		rarity: 'common',
		rarityLabel: '普通',
		color: '#60a5fa',
		sizeRange: [18, 42],
		note: '总爱沿着飞船尾流结伴游弋的银蓝小鱼。'
	},
	{
		id: 'sunbream',
		name: '日光金鲷',
		rarity: 'common',
		rarityLabel: '普通',
		color: '#fbbf24',
		sizeRange: [22, 48],
		note: '鳞片能反射恒星余晖，像一枚游动的金币。'
	},
	{
		id: 'cometshrimp',
		name: '彗尾水晶虾',
		rarity: 'common',
		rarityLabel: '普通',
		color: '#fb7185',
		sizeRange: [10, 24],
		note: '摆动尾须时会拖出一道淡淡的彗星尾尘。'
	},
	{
		id: 'puffer',
		name: '星尘泡泡豚',
		rarity: 'rare',
		rarityLabel: '稀有',
		color: '#facc15',
		sizeRange: [16, 36],
		note: '受惊时会鼓成一颗发着暖光的小星球。'
	},
	{
		id: 'nebulasquid',
		name: '星云荧光鱿',
		rarity: 'rare',
		rarityLabel: '稀有',
		color: '#c084fc',
		sizeRange: [35, 78],
		note: '触须随着星云电波变换紫青双色光带。'
	},
	{
		id: 'moonwhale',
		name: '月光巨鲸',
		rarity: 'legendary',
		rarityLabel: '传说',
		color: '#93c5fd',
		sizeRange: [180, 360],
		note: '传说只在静海潮汐时浮出水面的星海旅者。'
	},
	{
		id: 'miniufo',
		name: '失踪的微型飞碟',
		rarity: 'curio',
		rarityLabel: '漂流物',
		color: '#34d399',
		sizeRange: [28, 52],
		note: '外壳完好无损，里面只留着半张手绘星图。'
	},
	{
		id: 'astrofox',
		name: '宇航狐船长',
		rarity: 'legendary',
		rarityLabel: '传说',
		color: '#fb923c',
		sizeRange: [42, 64],
		note: '穿着迷你宇航服飘过海面，胸牌写着「副舰长」。'
	},
	{
		id: 'jelly',
		name: '幽光水母',
		rarity: 'common',
		rarityLabel: '普通',
		color: '#67e8f9',
		sizeRange: [14, 34],
		note: '伞盖半透明，像一盏漂在深空水面的小灯笼。'
	},
	{
		id: 'seahorse',
		name: '翡翠海马',
		rarity: 'rare',
		rarityLabel: '稀有',
		color: '#4ade80',
		sizeRange: [12, 26],
		note: '卷着尾巴钩在光缆浮标上打盹的精致生物。'
	},
	{
		id: 'manta',
		name: '棱镜蝠鲼',
		rarity: 'epic',
		rarityLabel: '史诗',
		color: '#818cf8',
		sizeRange: [95, 175],
		note: '双翼展开像两片折光玻璃，滑翔时寂静无声。'
	},
	{
		id: 'bottle',
		name: '时空漂流瓶',
		rarity: 'curio',
		rarityLabel: '漂流物',
		color: '#fcd34d',
		sizeRange: [19, 28],
		note: '封着一张折叠纸条：「别忘了给昨天的自己点赞。」'
	}
];

export const fish = species.map((s) => s.name);

export type FishingZoneId = 'all' | 'shallow' | 'nebula' | 'abyss';

export interface FishingZone {
	id: FishingZoneId;
	name: string;
	minPorts: number;
	accent: string;
	note: string;
}

export const fishingZones: FishingZone[] = [
	{ id: 'all', name: '全星海', minPorts: 0, accent: '#38bdf8', note: '12 种星海生物均衡出没' },
	{
		id: 'shallow',
		name: '浅海星湾',
		minPorts: 3,
		accent: '#34d399',
		note: '漂流物（漂流瓶 / 飞碟）出没率 ×2.4'
	},
	{
		id: 'nebula',
		name: '星云深海',
		minPorts: 12,
		accent: '#a78bfa',
		note: '稀有与史诗（蝠鲼 / 荧光鱿 / 海马）大幅提升'
	},
	{
		id: 'abyss',
		name: '静海深渊',
		minPorts: 30,
		accent: '#fbbf24',
		note: '传说生物（月光巨鲸 / 宇航狐船长）出没率 ×2.8'
	}
];

export const PITY_GUARANTEE = 8;

export function needsTug(sp: Species): boolean {
	return sp.rarity === 'legendary' || sp.rarity === 'epic';
}

export interface CatchRecord {
	count: number;
	bestCm: number;
	firstAt: number;
}

export type AquariumMap = Record<string, CatchRecord>;

export function migrateTank(raw: unknown): AquariumMap {
	const out: AquariumMap = {};
	if (Array.isArray(raw)) {
		raw.forEach((n, idx) => {
			const sp = species[idx];
			if (sp && typeof n === 'number' && Number.isFinite(n) && n > 0) {
				const mid = Number(((sp.sizeRange[0] + sp.sizeRange[1]) / 2).toFixed(1));
				out[sp.id] = { count: Math.floor(n), bestCm: mid, firstAt: Math.floor(Date.now() / 1000) };
			}
		});
		return out;
	}
	if (raw && typeof raw === 'object') {
		for (const sp of species) {
			const row = (raw as Record<string, unknown>)[sp.id];
			if (row && typeof row === 'object') {
				const r = row as Record<string, unknown>;
				const count = Number(r.count);
				const bestCm = Number(r.bestCm);
				const firstAt = Number(r.firstAt);
				if (Number.isFinite(count) && count > 0) {
					out[sp.id] = {
						count: Math.floor(count),
						bestCm: Number.isFinite(bestCm) && bestCm > 0 ? bestCm : sp.sizeRange[0],
						firstAt: Number.isFinite(firstAt) && firstAt > 0 ? firstAt : Math.floor(Date.now() / 1000)
					};
				}
			}
		}
	}
	return out;
}

export interface RodTier {
	tier: number;
	name: string;
	windowMs: number;
	perfectMs: number;
	rareBoost: number;
	nextUnlock: number | null;
}

export function rodFor(unlockedCount: number): RodTier {
	if (unlockedCount >= 8) {
		return {
			tier: 3,
			name: '跃迁星环竿',
			windowMs: 3800,
			perfectMs: 1250,
			rareBoost: 1.55,
			nextUnlock: null
		};
	}
	if (unlockedCount >= 4) {
		return {
			tier: 2,
			name: '离子碳纤竿',
			windowMs: 3400,
			perfectMs: 1100,
			rareBoost: 1.25,
			nextUnlock: 8
		};
	}
	return {
		tier: 1,
		name: '星木手竿',
		windowMs: 3000,
		perfectMs: 950,
		rareBoost: 1,
		nextUnlock: 4
	};
}

// Cumulative weights for deterministic 12-species landing.
const BASE_WEIGHTS = [20, 17, 15, 10, 8, 3, 4, 2, 13, 5, 2, 1];

export function catchIndex(p: number): number {
	const clamped = Math.min(0.999999, Math.max(0, p));
	const sum = BASE_WEIGHTS.reduce((a, b) => a + b, 0);
	let acc = 0;
	for (let i = 0; i < BASE_WEIGHTS.length; i++) {
		acc += BASE_WEIGHTS[i] / sum;
		if (clamped < acc) return i;
	}
	return BASE_WEIGHTS.length - 1;
}

function zoneMultiplier(zone: FishingZoneId, rarity: Rarity): number {
	if (zone === 'shallow') return rarity === 'curio' ? 2.4 : rarity === 'common' ? 1.2 : 1;
	if (zone === 'nebula') return rarity === 'epic' ? 2.6 : rarity === 'rare' ? 2.0 : 1;
	if (zone === 'abyss') return rarity === 'legendary' ? 2.8 : rarity === 'epic' ? 1.5 : 1;
	return 1;
}

export interface RollCatchOptions {
	tank?: AquariumMap;
	missStreak?: number;
	zone?: FishingZoneId;
	sonar?: boolean;
}

export function rollCatch(
	rand: () => number,
	perfect: boolean,
	rodTier: number,
	opts: RollCatchOptions = {}
): { index: number; cm: number; pityTriggered: boolean; tug: boolean } {
	const rodBoost = rodTier === 3 ? 1.55 : rodTier === 2 ? 1.25 : 1;
	const boost = (perfect ? 1.45 : 1) * rodBoost;
	const zone = opts.zone ?? 'all';
	const missStreak = Math.max(0, Math.floor(opts.missStreak ?? 0));
	const missingIndices = opts.tank
		? species.map((sp, i) => ((opts.tank?.[sp.id]?.count || 0) > 0 ? -1 : i)).filter((i) => i >= 0)
		: [];
	const hardPity = missingIndices.length > 0 && missStreak >= PITY_GUARANTEE - 1;
	const softPityMult =
		missingIndices.length > 0 && missStreak >= 2 ? 1 + (missStreak - 1) * 0.55 : 1;

	const weights = species.map((sp, i) => {
		const isMissing = missingIndices.includes(i);
		if (hardPity && !isMissing) return 0;
		let w = BASE_WEIGHTS[i] * zoneMultiplier(zone, sp.rarity);
		if (sp.rarity !== 'common') w *= boost;
		if (isMissing) w *= softPityMult;
		if (opts.sonar) {
			if (missingIndices.length > 0) {
				if (isMissing) w *= 4;
			} else if (sp.rarity === 'legendary' || sp.rarity === 'epic') {
				w *= 3;
			}
		}
		return w;
	});

	const total = weights.reduce((a, b) => a + b, 0);
	let roll = rand() * total;
	let index = weights.findIndex((w) => w > 0);
	if (index < 0) index = weights.length - 1;
	for (let i = 0; i < weights.length; i++) {
		if (weights[i] <= 0) continue;
		roll -= weights[i];
		if (roll <= 0) {
			index = i;
			break;
		}
	}
	const sp = species[index];
	const [minCm, maxCm] = sp.sizeRange;
	const floor = opts.sonar ? 0.5 : perfect ? 0.35 : 0;
	const rawFactor = floor + rand() * (1 - floor);
	const cm = Number((minCm + (maxCm - minCm) * rawFactor).toFixed(1));
	return { index, cm, pityTriggered: hardPity, tug: needsTug(sp) };
}

export function localDayKey(now = new Date()): string {
	return now.toLocaleDateString('sv-SE');
}

/** Days in a row up to today: a streak whose last day is before yesterday is over. */
export function streakOn(today: string, raw: unknown): number {
	const { last, count } = (raw ?? {}) as { last?: unknown; count?: unknown };
	if (typeof last !== 'string' || typeof count !== 'number' || !(count > 0)) return 0;
	const days = (Date.parse(today) - Date.parse(last)) / 86400000;
	return days === 0 || days === 1 ? Math.floor(count) : 0;
}

export function isBetterRecord(
	next: OrbitTreasureBest,
	prev: OrbitTreasureBest | undefined
): boolean {
	if (!prev) return true;
	return next.moves < prev.moves || (next.moves === prev.moves && next.seconds < prev.seconds);
}

export function emptyOrbitState(): OrbitUserState {
	return {
		tank: {},
		fishing: {
			missStreak: 0,
			zone: 'all',
			sonarBought: 0,
			sonarUsed: 0,
			sonarOn: false
		},
		fleet: {
			theme: 'ion',
			themes: ['ion'],
			badge: '',
			badges: []
		},
		treasure: {
			days: {},
			streak: { last: '', count: 0 },
			best: {},
			clears: 0
		},
		updated_at: 0
	};
}

export function mergeOrbitState(
	baseRaw: Partial<OrbitUserState> | null | undefined,
	incRaw: Partial<OrbitUserState> | null | undefined
): OrbitUserState {
	const base = { ...emptyOrbitState(), ...baseRaw };
	const inc = { ...emptyOrbitState(), ...incRaw };

	const tank: AquariumMap = { ...migrateTank(base.tank) };
	for (const [id, row] of Object.entries(migrateTank(inc.tank))) {
		const prev = tank[id];
		if (!prev) {
			tank[id] = row;
		} else {
			const times = [prev.firstAt, row.firstAt].filter((t) => t > 0);
			tank[id] = {
				count: Math.max(prev.count, row.count),
				bestCm: Math.max(prev.bestCm, row.bestCm),
				firstAt: times.length ? Math.min(...times) : 0
			};
		}
	}

	const bf = { ...emptyOrbitState().fishing, ...base.fishing };
	const inf = { ...emptyOrbitState().fishing, ...inc.fishing };
	const sonarBought = Math.max(bf.sonarBought || 0, inf.sonarBought || 0);
	const sonarUsed = Math.min(sonarBought, Math.max(bf.sonarUsed || 0, inf.sonarUsed || 0));
	const fishing: OrbitFishingState = {
		missStreak: Math.max(0, Math.min(50, incRaw?.fishing?.missStreak ?? bf.missStreak ?? 0)),
		zone: incRaw?.fishing?.zone ?? bf.zone ?? 'all',
		sonarBought,
		sonarUsed,
		sonarOn: Boolean(incRaw?.fishing?.sonarOn ?? bf.sonarOn) && sonarBought > sonarUsed
	};

	const bfl = { ...emptyOrbitState().fleet, ...base.fleet };
	const infl = { ...emptyOrbitState().fleet, ...inc.fleet };
	const themes = Array.from(new Set(['ion', ...(bfl.themes || []), ...(infl.themes || [])])).sort();
	const badges = Array.from(new Set([...(bfl.badges || []), ...(infl.badges || [])])).sort();
	const rawTheme = incRaw?.fleet?.theme ?? bfl.theme;
	const theme = (themes.includes(rawTheme) ? rawTheme : 'ion') as BridgeThemeId;
	const rawBadge = incRaw?.fleet?.badge !== undefined ? incRaw.fleet.badge : bfl.badge;
	const badge = rawBadge && badges.includes(rawBadge) ? rawBadge : '';
	const fleet: OrbitFleetState = { theme, themes, badge, badges };

	const btr = { ...emptyOrbitState().treasure, ...base.treasure };
	const intr = { ...emptyOrbitState().treasure, ...inc.treasure };
	const days: Record<string, number[]> = {};
	for (const src of [btr.days || {}, intr.days || {}]) {
		for (const [day, list] of Object.entries(src)) {
			if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Array.isArray(list)) continue;
			const merged = Array.from(
				new Set([...(days[day] || []), ...list.filter((m) => [0, 1, 2, 3].includes(m))])
			).sort((a, b) => a - b);
			if (merged.length) days[day] = merged;
		}
	}
	const sortedDays = Object.keys(days).sort();
	if (sortedDays.length > 14) {
		for (const old of sortedDays.slice(0, sortedDays.length - 14)) delete days[old];
	}

	const sOld = btr.streak || { last: '', count: 0 };
	const sNew = intr.streak || { last: '', count: 0 };
	let streak = sOld;
	if (sNew.last > sOld.last) {
		streak = sNew;
	} else if (sNew.last === sOld.last && sNew.last) {
		streak = { last: sNew.last, count: Math.max(sOld.count || 0, sNew.count || 0) };
	}

	const best: Record<string, OrbitTreasureBest> = { ...(btr.best || {}) };
	for (const [mode, rec] of Object.entries(intr.best || {})) {
		if (!rec || !(rec.moves > 0)) continue;
		if (isBetterRecord(rec, best[mode])) best[mode] = { moves: rec.moves, seconds: rec.seconds };
	}
	const fullDays = Object.values(days).filter((list) => list.length >= 4).length;
	const treasure: OrbitTreasureState = {
		days,
		streak,
		best,
		clears: Math.max(btr.clears || 0, intr.clears || 0, fullDays)
	};

	return {
		tank,
		fishing,
		fleet,
		treasure,
		updated_at: Math.max(base.updated_at || 0, inc.updated_at || 0)
	};
}

export function shuffle<T>(source: T[], rand = Math.random): T[] {
	const a = source.slice();
	for (let i = a.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[a[i], a[j]] = [a[j], a[i]];
	}
	return a;
}

export function cropFocus(seed: number): { x: number; y: number } {
	// Keep focal point in [28%, 72%] so crops always show meaningful detail.
	const a = Math.abs(Math.sin(seed * 12.9898) * 43758.5453) % 1;
	const b = Math.abs(Math.sin(seed * 78.233 + 1.7) * 24634.6345) % 1;
	return {
		x: Math.round(28 + a * 44),
		y: Math.round(28 + b * 44)
	};
}
