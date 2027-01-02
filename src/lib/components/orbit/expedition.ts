/**
 * 随船探险 (Flight Expedition): lightweight two-choice space encounters unlocked along a real
 * background task's flight progress. Uses the hangar of 星际远征 (`voyage-data.ts` modules)
 * to weigh risk vs reward. Purely cosmetic / in-game — never alters AI execution, speed or quota.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { dishes, knows } from './diner-data';
import { FLIGHT_PLANETS, planetAt } from './flight-log';
import { LEG_STEPS } from './orbit';
import { mark, marked } from './perk';
import { hash, pick, seeded } from './rand';
import { add, addToday, earn, num } from './save';
import { modules, type Module } from './voyage-data';
import { syncedRows } from './synced';

export type EncounterKind = 'derelict' | 'merchant' | 'asteroid' | 'signal' | 'chef';
export type ExpeditionBranch = 'bold' | 'safe';

export interface ExpeditionChoice {
	branch: ExpeditionBranch;
	label: string;
	hint: string;
	stat?: 'shield' | 'dps' | 'dodge' | 'rating';
}

export interface ExpeditionNode {
	/** 0-based leg index */
	leg: number;
	/** unique deterministic id for per-leg deduplication */
	id: string;
	planet: string;
	planetIdx: number;
	kind: EncounterKind;
	title: string;
	icon: string;
	prompt: string;
	/** Optional badge when the encounter was shaped by the runner's live HaloWebUI activity. */
	workFlavor?: string;
	choices: [ExpeditionChoice, ExpeditionChoice];
}

export interface ExpeditionOutcome {
	nodeId: string;
	leg: number;
	branch: ExpeditionBranch;
	success: boolean;
	summary: string;
	coins: number;
	alloy: number;
	shrimp: number;
	candy: number;
	shards: number;
	heart: number;
	dishBoost: string | null;
	/** what its work had made of the stop, when it was not one of the usual */
	title?: string;
	icon?: string;
	flavor?: string;
}

const MAX_NODES = 8;
/** Minimum real steps before the first encounter opens (so even 3-5 min tasks get one). */
export const FIRST_ENCOUNTER_STEP = 5;

const ENCOUNTER_TEMPLATES: Record<
	EncounterKind,
	{
		title: string;
		icon: string;
		prompt: string;
		bold: Omit<ExpeditionChoice, 'branch'>;
		safe: Omit<ExpeditionChoice, 'branch'>;
	}
> = {
	derelict: {
		title: '废弃飞船',
		icon: 'craft-4',
		prompt: '雷达扫到一艘失联已久的旧货舰，舱门还微微闪着应急灯。',
		bold: { label: '派无人机搜舱室', hint: '看机库的火力，成则拿星牌碎片+星币', stat: 'dps' },
		safe: { label: '外围拆解换合金', hint: '稳拿合金与星币' }
	},
	merchant: {
		title: '星际商人',
		icon: 'cargo-whale',
		prompt: '路过的行商摇下舷窗，摆出了一排发光鱼饵和几叠旧星牌。',
		bold: { label: '以航程见闻换星牌', hint: '看机库总等级，有机会拿一叠碎片', stat: 'rating' },
		safe: { label: '换两包蓝虾鱼饵', hint: '稳拿蓝虾饵与星币' }
	},
	asteroid: {
		title: '陨石带',
		icon: 'icon-comet',
		prompt: '前方是一片密集的小行星碎片带，里头夹着亮闪闪的矿脉。',
		bold: { label: '撑起护盾强穿采矿', hint: '看机库的舰体，高回报矿石', stat: 'shield' },
		safe: { label: '沿外环安全绕行', hint: '零风险稳拿巡航星币' }
	},
	signal: {
		title: '神秘信号',
		icon: 'icon-orb',
		prompt: '深空频段传来一段有节奏的脉冲，像是某个遗落浮标。',
		bold: { label: '贴近破译深空信号', hint: '看机库的引擎，可能截获星糖', stat: 'dodge' },
		safe: { label: '记录坐标继续赶路', hint: '稳拿探险星币与合金' }
	},
	chef: {
		title: '流浪厨师',
		icon: 'kit-chef',
		prompt: '一艘飘着拉面香的小餐艇并排飞过，大厨热情地挥着锅铲。',
		bold: { label: '讨教一道星海秘方', hint: '提升餐厅熟练度 + 星币', stat: 'rating' },
		safe: { label: '给驾驶员捎份热夜宵', hint: '驾驶员好感 +1 与星币' }
	}
};

const ENCOUNTER_ORDER: EncounterKind[] = ['derelict', 'merchant', 'asteroid', 'signal', 'chef'];

interface WorkEncounter {
	kind: EncounterKind;
	flavor: string;
	title: string;
	icon: string;
	prompt: string;
	bold: Omit<ExpeditionChoice, 'branch'>;
	safe: Omit<ExpeditionChoice, 'branch'>;
}

// whole words: 「ci」 is in 「special」, 「git」 in 「digital」 and 「read」 in 「thread」
const WORK_ENCOUNTERS: Array<{ re: RegExp; encounter: WorkEncounter }> = [
	{
		re: /\b(vitest|pytest|lint\w*|tsc|ruff|specs?|test\w*)\b|单测|测试|检查|验收/i,
		encounter: {
			kind: 'derelict',
			flavor: '测试验证中',
			title: '靶场校炮',
			icon: 'icon-bolt',
			prompt: '任务正在跑真实测试，飞船顺手借过靶场标靶校准主炮。',
			bold: { label: '满功率实弹校炮', hint: '看机库的火力，成则拿星牌碎片+星币', stat: 'dps' },
			safe: { label: '记录弹道换津贴', hint: '稳拿合金与星币' }
		}
	},
	{
		re: /\b(git|push\w*|deploy\w*|ci|build\w*|prs?)\b|上线|部署|合并|分支|提交/i,
		encounter: {
			kind: 'signal',
			flavor: '推送/部署中',
			title: '发版跃迁门',
			icon: 'icon-rocket',
			prompt: '任务正在推送或部署，前方亮起一道跃迁发版闸口。',
			bold: { label: '借跃迁尾流捞星糖', hint: '看机库的引擎，有机会截获星糖', stat: 'dodge' },
			safe: { label: '护航过门领津贴', hint: '稳拿探险星币与合金' }
		}
	},
	{
		re: /\b(fix\w*|bugs?|errors?|debug\w*)\b|修复|排查|报错|故障|日志|回滚/i,
		encounter: {
			kind: 'asteroid',
			flavor: '排障修复中',
			title: '故障抢修舱',
			icon: 'icon-shield',
			prompt: '真实排障定位到一处能量泄漏，陨石碎屑正从舱口涌出。',
			bold: { label: '撑盾硬接抢修矿脉', hint: '看机库的舰体，高回报矿石', stat: 'shield' },
			safe: { label: '隔离舱室稳妥排障', hint: '零风险稳拿巡航星币' }
		}
	},
	{
		re: /\b(search\w*|read|reads|reading|grep|inspect\w*)\b|搜索|梳理|分析|调研|文档|查阅/i,
		encounter: {
			kind: 'merchant',
			flavor: '检索调研中',
			title: '深空星图库',
			icon: 'icon-book',
			prompt: '顺着任务正在查阅的资料轨迹，扫描到一座漂浮星图库。',
			bold: { label: '破译珍稀星图残页', hint: '看机库总等级，有机会拿一叠碎片', stat: 'rating' },
			safe: { label: '拓印星标换蓝虾饵', hint: '稳拿蓝虾饵与星币' }
		}
	}
];

export function workEncounterOf(lastActivity: string): WorkEncounter | null {
	const text = String(lastActivity ?? '').trim();
	if (!text) return null;
	for (const row of WORK_ENCOUNTERS) {
		if (row.re.test(text)) return row.encounter;
	}
	return null;
}

const SESSION_KEY = 'halo.orbit.expedition.v1';

interface StoredRunOutcomes {
	outcomes: Record<string, ExpeditionOutcome>;
	updatedAt: number;
}

const { read: readSession, write: writeSession } = syncedRows<StoredRunOutcomes>('play.trips', SESSION_KEY, 12, (row) => row.updatedAt);

export function loadExpeditionOutcomes(runId: string): Record<string, ExpeditionOutcome> {
	return runId ? { ...(readSession()[runId]?.outcomes ?? {}) } : {};
}

function saveExpeditionOutcome(runId: string, outcome: ExpeditionOutcome, into: OrbitSave) {
	const map = readSession();
	const current = map[runId] ?? { outcomes: {}, updatedAt: Date.now() };
	current.outcomes[outcome.nodeId] = outcome;
	current.updatedAt = Date.now();
	map[runId] = current;
	writeSession(map, into);
}

export interface ShipReport {
	dps: number;
	shield: number;
	dodge: number;
	rating: number;
}
/** What the hangar of 星际远征 makes of the ship, each from 0 to 100. */
export function playerShipReport(save: OrbitSave): ShipReport {
	const part = (...ids: Array<Module['id']>) => {
		const list = modules.filter((m) => ids.includes(m.id));
		const have = list.reduce((sum, m) => sum + Math.min(m.max, num(save, `mod.${m.id}`)), 0);
		// what the first long stretch of the hangar gives is a full ship; the rest is for deeper skies
		return Math.min(100, Math.round((100 * have) / (list.reduce((sum, m) => sum + m.max, 0) * 0.5)));
	};
	return { dps: part('atk', 'aim'), shield: part('hull', 'core'), dodge: part('engine'), rating: part(...modules.map((m) => m.id)) };
}

/** Build all unlocked expedition nodes for a live run based on its real step count.
 * When `lastActivity` matches real HaloWebUI/dev work (tests, deploy, bugfix, research),
 * the newest unlocked station turns into a matching work-themed encounter. */
export function expeditionNodesOf(
	runId: string,
	step: number | null | undefined,
	lastActivity = ''
): ExpeditionNode[] {
	if (!runId) return [];
	const steps = Math.max(0, Math.floor(Number(step) || 0));
	if (steps < FIRST_ENCOUNTER_STEP) return [];
	const count = Math.min(MAX_NODES, 1 + Math.floor(steps / LEG_STEPS));
	const liveWork = workEncounterOf(lastActivity);
	const nodes: ExpeditionNode[] = [];
	for (let leg = 0; leg < count; leg++) {
		const rand = seeded(hash(`exp.${runId}.${leg}`));
		const baseKind = ENCOUNTER_ORDER[(hash(`${runId}:${leg}`) + leg) % ENCOUNTER_ORDER.length];
		const useWork = liveWork && leg === count - 1;
		const kind = useWork ? liveWork.kind : baseKind;
		const tpl = useWork ? liveWork : ENCOUNTER_TEMPLATES[baseKind];
		const planetIdx = planetAt(runId, leg);
		// Slight variation so two stops never feel identical.
		void rand();
		nodes.push({
			leg,
			id: `${runId}:${leg}`,
			planet: FLIGHT_PLANETS[planetIdx],
			planetIdx,
			kind,
			title: tpl.title,
			icon: tpl.icon,
			prompt: tpl.prompt,
			...(useWork ? { workFlavor: liveWork.flavor } : {}),
			choices: [
				{ branch: 'bold', ...tpl.bold },
				{ branch: 'safe', ...tpl.safe }
			]
		});
	}
	return nodes;
}

export const isNodeResolved = (save: OrbitSave, nodeId: string): boolean => marked(save, 'exp', nodeId);

/** The stops as one sees them: what was met at one that is done with stays what it was, whatever the
 * work has moved on to since. */
export function nodesSeen(
	save: OrbitSave,
	runId: string,
	step: number | null | undefined,
	lastActivity: string,
	outcomes: Record<string, ExpeditionOutcome>
): ExpeditionNode[] {
	const usual = expeditionNodesOf(runId, step);
	return expeditionNodesOf(runId, step, lastActivity).map((node, i) => {
		if (!isNodeResolved(save, node.id)) return node;
		const was = outcomes[node.id];
		return was?.title ? { ...usual[i], title: was.title, icon: was.icon ?? usual[i].icon, workFlavor: was.flavor, prompt: '' } : usual[i];
	});
}

/** Calculate bold success probability (0.55..0.92) driven by the hangar. */
export function boldChanceOf(node: ExpeditionNode, report: ShipReport): number {
	return 0.55 + 0.37 * (report[node.choices[0].stat ?? 'rating'] / 100);
}

/**
 * Resolve one expedition encounter inside `change((s) => ...)`.
 * Safe against double claims via `marked(s, 'exp', node.id)`.
 */
export function resolveExpeditionInSave(
	s: OrbitSave,
	runId: string,
	node: ExpeditionNode,
	branch: ExpeditionBranch,
	pilotWho: number
): ExpeditionOutcome | null {
	if (marked(s, 'exp', node.id)) return loadExpeditionOutcomes(runId)[node.id] ?? null;
	const report = playerShipReport(s);
	const rand = seeded(hash(`exp.res.${node.id}.${branch}`));
	const chance = branch === 'bold' ? boldChanceOf(node, report) : 1;
	const success = branch === 'safe' || rand() < chance;

	let coins = 0;
	let alloy = 0;
	let shrimp = 0;
	let candy = 0;
	let shards = 0;
	let heart = 0;
	let dishBoost: string | null = null;
	let summary = '';

	if (node.kind === 'derelict') {
		if (branch === 'bold' && success) {
			coins = 48 + Math.floor(rand() * 25);
			shards = 4 + Math.floor(rand() * 4);
			summary = `无人机钻进舱室，摸出 ${shards} 块星牌碎片和 ${coins} 星币！`;
		} else if (branch === 'bold') {
			coins = 22;
			alloy = 2;
			summary = '旧舱门卡住了，改拆外板带回 2 块合金和 22 星币。';
		} else {
			coins = 28;
			alloy = 3;
			summary = '稳妥拆下外壳，带回 3 块合金与 28 星币。';
		}
	} else if (node.kind === 'merchant') {
		if (branch === 'bold' && success) {
			coins = 55;
			shards = 5 + Math.floor(rand() * 4);
			summary = `商人很赏识你的航线情报，赠了 ${shards} 块星牌碎片和 55 星币！`;
		} else if (branch === 'bold') {
			coins = 30;
			shrimp = 1;
			summary = '星牌太贵没谈拢，商人塞给你 1 份蓝虾饵和 30 星币。';
		} else {
			coins = 24;
			shrimp = 2;
			summary = '换到 2 份蓝虾鱼饵，顺手赚了 24 星币差价。';
		}
	} else if (node.kind === 'asteroid') {
		if (branch === 'bold' && success) {
			coins = 65 + Math.round(report.shield * 0.3);
			alloy = 4;
			summary = `护盾稳稳扛住碎石，采满高纯矿脉：+${coins} 星币、+${alloy} 合金！`;
		} else if (branch === 'bold') {
			coins = 26;
			alloy = 1;
			summary = '护盾稍微擦花了漆，紧急拉升撤出，仍捡到 1 块合金和 26 星币。';
		} else {
			coins = 34;
			summary = '顺着安全航道绕过陨石带，稳收 34 星币巡航津贴。';
		}
	} else if (node.kind === 'signal') {
		if (branch === 'bold' && success) {
			coins = 52;
			candy = 1;
			summary = '灵巧躲开干扰波，从漂流信标里解码出 1 颗星糖和 52 星币！';
		} else if (branch === 'bold') {
			coins = 28;
			alloy = 2;
			summary = '信号源提前休眠，回收浮标外壳换到 2 块合金与 28 星币。';
		} else {
			coins = 32;
			alloy = 2;
			summary = '记下星图坐标上传星港，获得 32 星币和 2 块合金。';
		}
	} else {
		// chef
		if (branch === 'bold') {
			coins = success ? 46 : 30;
			const known = dishes.filter((d) => knows(s, d));
			const chosen = pick(known.length ? known : dishes.slice(0, 3), rand);
			dishBoost = chosen.name;
			add(s, `cook.${chosen.id}`, success ? 4 : 2);
			summary = `跟着流浪大厨学了一手，「${chosen.name}」熟练度大涨，还赚了 ${coins} 星币！`;
		} else {
			coins = 28;
			heart = 1;
			summary = `热腾腾的夜宵送到驾驶舱，驾驶员好感 +1，附带 ${coins} 星币。`;
		}
	}

	mark(s, 'exp', node.id);
	earn(s, coins);
	add(s, 'exp.n');
	addToday(s, 'exp');
	if (alloy) add(s, 'alloy.in', alloy);
	if (shrimp) add(s, 'shrimp.in', shrimp);
	if (candy) add(s, 'candy.in', candy);
	if (shards) add(s, 'shard.in', shards);
	if (heart && pilotWho >= 0) add(s, `heart.${pilotWho}`, heart);

	// what its work made of this stop tells its own story, with the same things in it
	if (node.workFlavor)
		summary = `${node.choices[branch === 'bold' ? 0 : 1].label}，${success ? '成了' : '差一点'}：带回 ${[
			`${coins} 星币`,
			alloy && `${alloy} 合金`,
			shards && `${shards} 块星牌碎片`,
			shrimp && `${shrimp} 份蓝虾饵`,
			candy && `${candy} 颗星糖`
		]
			.filter(Boolean)
			.join('、')}。`;

	const outcome: ExpeditionOutcome = {
		nodeId: node.id,
		...(node.workFlavor ? { title: node.title, icon: node.icon, flavor: node.workFlavor } : {}),
		leg: node.leg,
		branch,
		success,
		summary,
		coins,
		alloy,
		shrimp,
		candy,
		shards,
		heart,
		dishBoost
	};
	saveExpeditionOutcome(runId, outcome, s);
	return outcome;
}

export const EXP_FULL_CLEAR_COINS = 40;
export const EXP_FULL_CLEAR_SHARDS = 2;

export interface ExpeditionRunSummary {
	resolved: number;
	total: number;
	coins: number;
	shards: number;
	alloy: number;
	candy: number;
	allDone: boolean;
}

/** Summarise total loot collected across a single background flight's expedition stops. */
export function expeditionRunSummaryOf(
	nodes: readonly ExpeditionNode[],
	outcomes: Readonly<Record<string, ExpeditionOutcome>>
): ExpeditionRunSummary {
	let resolved = 0;
	let coins = 0;
	let shards = 0;
	let alloy = 0;
	let candy = 0;
	for (const node of nodes) {
		const out = outcomes[node.id];
		if (!out) continue;
		resolved++;
		coins += out.coins || 0;
		shards += out.shards || 0;
		alloy += out.alloy || 0;
		candy += out.candy || 0;
	}
	return {
		resolved,
		total: nodes.length,
		coins,
		shards,
		alloy,
		candy,
		allDone: nodes.length >= 2 && resolved === nodes.length
	};
}

export const expeditionFullCleared = (s: OrbitSave, runId: string): boolean =>
	!!runId && marked(s, 'expall', runId);

/**
 * To be called inside `change`. Pays a one-time full-route survey bonus (+40 coins, +2 shards)
 * once all stops (>= 2) of a flight have been resolved.
 */
export function claimExpeditionFullClear(s: OrbitSave, runId: string, nodeCount: number): boolean {
	if (!runId || nodeCount < 2 || marked(s, 'expall', runId)) return false;
	mark(s, 'expall', runId);
	earn(s, EXP_FULL_CLEAR_COINS);
	add(s, 'shard.in', EXP_FULL_CLEAR_SHARDS);
	return true;
}

/** To be called inside `change`. Resolves all remaining unresolved stops via the safe branch at once. */
export function sweepSafeExpedition(
	s: OrbitSave,
	runId: string,
	unresolvedNodes: readonly ExpeditionNode[],
	pilotWho: number
): ExpeditionOutcome[] {
	const results: ExpeditionOutcome[] = [];
	for (const node of unresolvedNodes) {
		const out = resolveExpeditionInSave(s, runId, node, 'safe', pilotWho);
		if (out) results.push(out);
	}
	return results;
}
