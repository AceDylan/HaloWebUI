import type { RunnerRun } from '$lib/apis/hermes';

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

type Flight = Pick<RunnerRun, 'run_id' | 'agent' | 'status' | 'parent_run' | 'started_at'> &
	Partial<Pick<RunnerRun, 'project' | 'title' | 'duration_s' | 'tool_calls'>>;

function rootRunId(runId: string, links: Map<string, string>): string {
	let id = runId;
	const seen = new Set<string>();
	while (links.get(id) && !seen.has(id)) {
		seen.add(id);
		id = links.get(id)!;
	}
	return id;
}

export function settle(old: Logbook, runs: Flight[]): Logbook {
	const book: Logbook = { ...old };
	const links = new Map(runs.map((r) => [r.run_id, r.parent_run]));
	for (const r of runs.slice().sort((a, b) => a.started_at - b.started_at)) {
		const who = pilot(r.agent);
		if (who < 0 || r.status !== 'success') continue;
		const id = rootRunId(r.run_id, links);
		if (!Object.prototype.hasOwnProperty.call(book, id)) {
			book[id] = [who, r.started_at];
		}
	}
	return book;
}

export function collectMeta(oldMeta: FlightMetaMap, runs: Flight[]): FlightMetaMap {
	const next: FlightMetaMap = { ...oldMeta };
	const links = new Map(runs.map((r) => [r.run_id, r.parent_run]));
	const titlesByRoot = new Map<string, string>();
	const projectsByRoot = new Map<string, string>();

	for (const r of runs.slice().sort((a, b) => a.started_at - b.started_at)) {
		const root = rootRunId(r.run_id, links);
		if (r.title?.trim() && !titlesByRoot.has(root)) {
			titlesByRoot.set(root, r.title.trim().slice(0, 72));
		}
		if (r.project?.trim() && !projectsByRoot.has(root)) {
			projectsByRoot.set(root, r.project.trim().slice(0, 32));
		}
	}

	for (const r of runs.slice().sort((a, b) => a.started_at - b.started_at)) {
		const who = pilot(r.agent);
		if (who < 0 || r.status !== 'success') continue;
		const id = rootRunId(r.run_id, links);
		const prev = next[id];
		if (!prev) {
			next[id] = {
				who,
				at: r.started_at,
				project: projectsByRoot.get(id) || r.project?.trim().slice(0, 32) || '',
				title: titlesByRoot.get(id) || r.title?.trim().slice(0, 72) || '',
				duration_s: typeof r.duration_s === 'number' && Number.isFinite(r.duration_s) ? r.duration_s : null,
				tool_calls: typeof r.tool_calls === 'number' && Number.isFinite(r.tool_calls) ? r.tool_calls : null
			};
		} else if (!prev.title && (titlesByRoot.get(id) || r.title)) {
			next[id] = {
				...prev,
				project: prev.project || projectsByRoot.get(id) || r.project?.trim().slice(0, 32) || '',
				title: titlesByRoot.get(id) || r.title?.trim().slice(0, 72) || ''
			};
		}
	}

	// Keep most recent 120 metadata rows so localStorage stays compact.
	const entries = Object.entries(next).sort((a, b) => b[1].at - a[1].at);
	return Object.fromEntries(entries.slice(0, 120));
}

export interface CrewProgress {
	level: number;
	curInLevel: number;
	spanInLevel: number;
	ratio: number;
	gearIndex: number;
	nextGearAt: number | null;
	medal: string;
}

export function crewProgress(count: number): CrewProgress {
	const lv = 1 + Math.floor(Math.sqrt(Math.max(0, count)));
	const floor = (lv - 1) * (lv - 1);
	const ceil = lv * lv;
	const spanInLevel = Math.max(1, ceil - floor);
	const curInLevel = Math.max(0, count - floor);
	const gearIndex = count >= 150 ? 2 : count >= 20 ? 1 : 0;
	const nextGearAt = gearIndex === 0 ? 20 : gearIndex === 1 ? 150 : null;
	const medal = count >= 300 ? '传奇舰官' : count >= 100 ? '百航勋章' : count >= 10 ? '远征勋章' : '';
	return {
		level: lv,
		curInLevel,
		spanInLevel,
		ratio: Math.min(1, curInLevel / spanInLevel),
		gearIndex,
		nextGearAt,
		medal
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

export function rollCatch(
	rand: () => number,
	perfect: boolean,
	rodTier: number
): { index: number; cm: number } {
	const boost = (perfect ? 1.45 : 1) * (rodTier === 3 ? 1.45 : rodTier === 2 ? 1.2 : 1);
	const weights = species.map((sp, i) => {
		const w = BASE_WEIGHTS[i];
		return sp.rarity === 'common' ? w : w * boost;
	});
	const total = weights.reduce((a, b) => a + b, 0);
	let roll = rand() * total;
	let index = weights.length - 1;
	for (let i = 0; i < weights.length; i++) {
		roll -= weights[i];
		if (roll <= 0) {
			index = i;
			break;
		}
	}
	const [minCm, maxCm] = species[index].sizeRange;
	const rawFactor = perfect ? 0.35 + rand() * 0.65 : rand();
	const cm = Number((minCm + (maxCm - minCm) * rawFactor).toFixed(1));
	return { index, cm };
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
