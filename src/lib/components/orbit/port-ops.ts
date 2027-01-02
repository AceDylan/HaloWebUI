/**
 * 星港 ↔ HaloWebUI 真功能双向操控辅助（纯逻辑 + 跨页 handoff 调度）：
 * - 让游戏内每个房间/伙伴/项目大楼都能操作真实 HaloWebUI 功能（绝不擅自自动发送扣费请求）
 * - 让 HaloWebUI 各个真功能页在等待或操作时一键直达最对应的星港房间
 */
import type {
	HermesErrorEntry,
	HermesGatewayPlatform,
	HermesJob,
	HermesJobExecution,
	HermesJobFields,
	HermesJobOutput,
	RunnerVoyage,
	TaskInboxItem
} from '$lib/apis/hermes';
import type { LinkDigestJob } from '$lib/apis/links';
import type { ImageDefaultModelCandidate } from '$lib/apis/image-default-model';
import type { PromptRecord } from '$lib/apis/prompts';
import type { Team, TeamPage } from '$lib/apis/teams';
import type { PcStatus } from '$lib/apis/video-studio';
import { getModelRequestId } from '$lib/utils/chat-model-request';
import { handOff, HANDOFF_PATH, takeHandoff, type HandoffTarget } from '$lib/utils/handoff';
import { buildSchedule, defaultScheduleForm, type ScheduleFrequency } from '$lib/utils/schedule-text';
import { copyToClipboard } from '$lib/utils';
import { shortOf } from './blind';
import type { Lot } from './city-data';
import { cronFailed } from './errands';
import type { LotId } from './ground';
import { heroFor, type HeroId } from './heroes';
import { pilotOf } from './pilots';
import type { Module } from './styles';
import type { Place } from './ui';
import type { Week } from './weeks';

export interface ModulePortLink {
	place: Place;
	label: string;
}

/** Map a live HaloWebUI working module (WorkScene) to its most fitting 星港 room. */
export function portPlaceForModule(module: Module): ModulePortLink {
	switch (module) {
		case 'cron':
			return { place: 'cargo', label: '星际物流 ›' };
		case 'image':
			return { place: 'alchemy', label: '灵感炼金 ›' };
		case 'team':
			return { place: 'gate', label: '星门讨伐 ›' };
		case 'files':
			return { place: 'base', label: '星港建设 ›' };
		default:
			return { place: 'port', label: '星港 ›' };
	}
}

export interface RealActionLink {
	label: string;
	href: string;
}

/** Real HaloWebUI workbench shortcut for deck buildings in 星港建设 (Base.svelte). */
const BUILDING_REAL_ACTION: Record<string, RealActionLink> = {
	dock: { label: '去新对话', href: '/' },
	cargo: { label: '定时任务页', href: '/workspace/schedules' },
	lab: { label: '生图工作台', href: '/workspace/images?tab=workbench' },
	forge: { label: '去协作台', href: '/teams' },
	yard: { label: '提示词页', href: '/workspace/prompts' },
	scope: { label: '去精答', href: '/answer' },
	arena: { label: '去讨论台', href: '/discuss' },
	diner: { label: '自动分流', href: '/auto' }
};

export const buildingRealAction = (buildingId: string): RealActionLink | null =>
	BUILDING_REAL_ACTION[buildingId] ?? null;

/** Every Digital City building links to a fitting room in 星港 (none left orphaned). */
export const LOT_PORT_PLACE: Record<LotId, { place: Place; label: string }> = {
	tower: { place: 'crew', label: '去调度塔' },
	power: { place: 'gate', label: '去星门讨伐' },
	lab: { place: 'cargo', label: '去星际物流' },
	studio: { place: 'treasure', label: '去图库寻宝' },
	library: { place: 'taste', label: '去我的眼光' },
	plaza: { place: 'mastery', label: '去舰长手册' },
	port: { place: 'voyage', label: '去星际远征' },
	radar: { place: 'tower', label: '去星际塔防' }
};

/** Prefill prompt for dispatching a task to a Digital City project (always reviewed by user before sending). */
export const lotDispatchPrompt = (lot: Pick<Lot, 'project' | 'role'>): string =>
	`/officlaude 帮我看一下「${lot.project}」（${lot.role}）：`;

/** Slash command prefix for the three background runner heroes. */
export const HERO_RUNNER_CMD: Partial<Record<HeroId, string>> = {
	claude: '/officlaude ',
	codex: '/codex ',
	agy: '/offiagy '
};

const HERO_REAL_PAGE: Partial<Record<HeroId, RealActionLink>> = {
	image: { label: '去生图工作台', href: '/workspace/images?tab=workbench' },
	index: { label: '去知识库', href: '/workspace/knowledge' },
	jev: { label: '去自动分流', href: '/auto' }
};

export const heroRealPage = (heroId: HeroId): RealActionLink | null =>
	HERO_REAL_PAGE[heroId] ?? null;

export interface ModelCandidate {
	id: string;
	name?: string;
	info?: { meta?: { hidden?: boolean } } | null;
}

/** Find the best available HaloWebUI chat model matching a 星港 partner hero. */
export function matchHeroModel(
	heroId: HeroId,
	models: readonly ModelCandidate[],
	preferredNames: readonly string[] = []
): { id: string; name: string } | null {
	if (!models.length || heroId === 'image' || heroId === 'index' || heroId === 'jev') return null;
	const visible = models.filter((m) => m?.id && !m.info?.meta?.hidden);
	const matched = visible.filter((m) => heroFor(m.id, m.name) === heroId);
	if (!matched.length) return null;
	const norm = (s: string) => s.toLowerCase().replace(/[\s_\-·/]+/g, '');
	const prefs = preferredNames.map(norm).filter(Boolean);
	const pick =
		matched.find((m) => {
			const id = norm(m.id);
			const name = norm(m.name ?? '');
			return prefs.some((p) => id === p || name === p || id.endsWith(p));
		}) ?? matched[0];
	const reqId = getModelRequestId(pick as Parameters<typeof getModelRequestId>[0]) || pick.id;
	return { id: reqId, name: String(pick.name || pick.id) };
}

export type CargoControlState = 'failed' | 'running' | 'ready' | 'paused';

/** Which real schedule controls Cargo.svelte should expose for a live HermesJob. */
export function cargoControlState(job: HermesJob): CargoControlState {
	if (cronFailed(job)) return 'failed';
	if (job.state === 'running') return 'running';
	return job.enabled ? 'ready' : 'paused';
}

// ---- 星港真活指挥台 (PortOpsSheet) ----
export type OpsTargetId = 'chat' | 'auto' | 'answer' | 'discuss' | 'studio' | 'video' | 'teams' | 'runner';

export interface OpsTarget {
	id: OpsTargetId;
	label: string;
	hint: string;
	/** who takes the order, and what they say */
	hero: HeroId;
	line: string;
	adminOnly?: true;
}

export const OPS_TARGETS: readonly OpsTarget[] = [
	{ id: 'chat', label: '新对话', hint: '填进首页聊天框', hero: 'hermes', line: '口信给我，我替你送到聊天框。' },
	{ id: 'auto', label: '自动分流', hint: '智能判别最合适的工具', hero: 'jev', line: '该交给谁，锤子一落就定。' },
	{ id: 'answer', label: '精答', hint: '单题深度查证', hero: 'gpt', line: '一个问题，查清楚再答。' },
	{ id: 'discuss', label: '讨论台', hint: '多模型圆桌', hero: 'grok', line: '吵架这种事，叫上我就对了。' },
	{ id: 'studio', label: '生图', hint: '填进提示词框', hero: 'image', line: '想看什么画面？说得越细越好画。' },
	{ id: 'video', label: '视频', hint: '填进视频脚本/提示词', hero: 'minimax', line: '第一场第一条，讲什么故事？' },
	{ id: 'teams', label: '协作台', hint: '填进团队目标', hero: 'halo', line: '说个目标，我去把大家叫齐。' },
	{ id: 'runner', label: '后台任务', hint: '派给 Claude / Codex / AGY', hero: 'claude', line: '交给我们，做完箱子送到码头。', adminOnly: true }
];

export const RUNNER_CHOICES = [
	{ id: 'officlaude', name: 'Claude', cmd: '/officlaude ' },
	{ id: 'codex', name: 'Codex', cmd: '/codex ' },
	{ id: 'agy', name: 'AGY', cmd: '/offiagy ' }
] as const;

export type RunnerChoiceId = (typeof RUNNER_CHOICES)[number]['id'];

export interface BuiltOpsDispatch {
	to: HandoffTarget;
	href: string;
	text: string;
	models: string[];
}

/** Construct a handoff payload for PortOpsSheet (never auto-sends). */
export function buildOpsDispatch(
	target: OpsTargetId,
	rawText: string,
	opts: { runner?: RunnerChoiceId; hermesModel?: string; model?: string } = {}
): BuiltOpsDispatch {
	const clean = rawText.trim();
	if (target === 'runner') {
		const choice = RUNNER_CHOICES.find((r) => r.id === opts.runner) ?? RUNNER_CHOICES[0];
		const text = clean.startsWith('/') ? clean : `${choice.cmd}${clean}`;
		return {
			to: 'chat',
			href: HANDOFF_PATH.chat,
			text,
			models: opts.hermesModel ? [opts.hermesModel] : []
		};
	}
	const to: HandoffTarget = target;
	return {
		to,
		href: HANDOFF_PATH[to],
		text: clean,
		models: target === 'chat' && opts.model ? [opts.model] : []
	};
}

/**
 * Hand off real work from inside 星港 to any HaloWebUI workbench, closing/parking the port dialog
 * cleanly via `go` ($portGo). Handles same-page edge cases (already on `/` or `/workspace/images`).
 */
export async function dispatchFromPort(
	entry: {
		to: HandoffTarget;
		text?: string;
		models?: string[];
		ownerId?: string;
	},
	opts: {
		go?: ((href: string) => void) | null;
		pathname?: string;
		onCopied?: () => void;
	} = {}
): Promise<'handoff' | 'copied' | 'failed'> {
	const path = opts.pathname ?? (typeof location !== 'undefined' ? location.pathname : '');
	const text = (entry.text ?? '').trim();
	const models = (entry.models ?? []).filter(Boolean);

	// Already on Image Studio: `takeHandoff` only runs on mount, so copy + close port cleanly.
	if (entry.to === 'studio' && path.startsWith('/workspace/images')) {
		if (!text) {
			opts.go?.(HANDOFF_PATH.studio);
			return 'handoff';
		}
		const copied = await copyToClipboard(text);
		opts.go?.(HANDOFF_PATH.studio);
		if (copied) {
			opts.onCopied?.();
			return 'copied';
		}
		return 'failed';
	}

	const storage = typeof sessionStorage === 'undefined' ? null : sessionStorage;
	const ok = handOff(storage, {
		to: entry.to,
		text,
		models,
		ownerId: entry.ownerId || undefined
	});
	if (!ok) {
		if (text && (await copyToClipboard(text))) {
			opts.onCopied?.();
			return 'copied';
		}
		return 'failed';
	}

	let href = HANDOFF_PATH[entry.to];
	if (entry.to === 'chat' && models.length) {
		href = `/?models=${encodeURIComponent(models.join(','))}`;
	}
	opts.go?.(href);

	// If already on `/`, Chat.svelte is mounted so `takeHandoff` will not re-run unless URL changes;
	// fire `chat:set-input` after closing the dialog if the handoff wasn't consumed.
	if (entry.to === 'chat' && path === '/' && text && typeof window !== 'undefined') {
		setTimeout(() => {
			const pending = takeHandoff(storage, 'chat', { ownerId: entry.ownerId ?? '' });
			if (pending?.text) {
				window.dispatchEvent(
					new CustomEvent('chat:set-input', { detail: { prompt: pending.text, before: true } })
				);
			}
		}, 180);
	}
	return 'handoff';
}

export function defaultNoteTitle(kind: 'quick' | 'daylog' | 'weeklog', now = new Date()): string {
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, '0');
	const d = String(now.getDate()).padStart(2, '0');
	if (kind === 'daylog') return `${y}-${m}-${d} 今天的航线`;
	if (kind === 'weeklog') return `${y}-${m}-${d} 这周的航线`;
	return `${y}-${m}-${d} 星港随手记`;
}

// ---- Batch 2: in-game search / inbox / link digest / live probe helpers ----

const URL_RE = /https?:\/\/[^\s<>()[\]{}"'，。；！？、（）【】《》「」『』：“”‘’]+/i;
/** Detect an HTTP(S) URL pasted into the dispatch box so the user can start Link Digest in place. */
export function extractFirstUrl(text: string): string | null {
	const m = URL_RE.exec(text.trim());
	return m ? m[0].replace(/[.,;!?]+$/, '') : null;
}

export interface MemoryItemLike {
	id: string;
	content: string;
	pinned?: boolean;
	updated_at?: number;
	created_at?: number;
}

/** Filter and rank real AI memories locally: pinned first, then newest first. */
export function filterMemoryMatches<T extends MemoryItemLike>(
	list: readonly T[],
	query: string,
	limit = 8
): T[] {
	const q = query.trim().toLowerCase();
	return [...list]
		.filter((item) => item?.id && (!q || String(item.content ?? '').toLowerCase().includes(q)))
		.sort(
			(a, b) =>
				Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
				(b.updated_at ?? b.created_at ?? 0) - (a.updated_at ?? a.created_at ?? 0)
		)
		.slice(0, limit);
}

export interface KnowledgeBaseBrief {
	id: string;
	name: string;
	description: string;
	files: Array<{ id: string; name: string }>;
}

/** Normalize `/knowledge/list` or `/knowledge/` response shapes into compact briefs for in-port search. */
export function normalizeKnowledgeList(raw: unknown): KnowledgeBaseBrief[] {
	const rows = Array.isArray(raw)
		? raw
		: raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown[] }).items)
			? (raw as { items: unknown[] }).items
			: [];
	const out: KnowledgeBaseBrief[] = [];
	for (const row of rows) {
		if (!row || typeof row !== 'object') continue;
		const r = row as Record<string, unknown>;
		const id = String(r.id ?? '').trim();
		const name = String(r.name ?? '').trim();
		if (!id || !name) continue;
		const rawFiles = Array.isArray(r.files) ? r.files : [];
		const files = rawFiles
			.map((f) => {
				if (!f || typeof f !== 'object') return null;
				const fr = f as Record<string, unknown>;
				const fid = String(fr.id ?? '').trim();
				const meta = (fr.meta ?? {}) as Record<string, unknown>;
				const fname = String(meta.name ?? fr.filename ?? fr.name ?? '').trim();
				return fid ? { id: fid, name: fname || fid } : null;
			})
			.filter((x): x is { id: string; name: string } => x !== null);
		out.push({ id, name, description: String(r.description ?? '').trim(), files });
	}
	return out;
}

/** Mirrors `actOnTaskInboxItem(..., 'stop')` eligibility so the UI never offers an unsupported stop. */
export function inboxItemStoppable(
	item: Pick<TaskInboxItem, 'id' | 'bucket' | 'stop_ref'>
): boolean {
	return item.bucket === 'running' && (Boolean(item.stop_ref) || /^(runner|team|auto):/.test(item.id));
}

/** Pick the best gateway model alias to live-probe from Crew.svelte for a given partner. */
export function probeModelAliasFor(
	opts: { lastModel?: string | null; names?: readonly string[]; fallbackModelId?: string | null }
): string {
	const direct = (opts.lastModel ?? '').trim();
	if (direct) return direct;
	const first = (opts.names ?? []).find((n) => n && n.trim())?.trim();
	if (first) return first;
	return (opts.fallbackModelId ?? '').trim();
}

// ---- Batch 3: blind-taste model adoption, chat/bookmark lookup, weekly award note, feat jump ----

const normKey = (s: string) => s.toLowerCase().replace(/[\s_\-·/]+/g, '');

/** Match a `我的眼光` chat blind-test row (`of === 'd'`) to a visible HaloWebUI chat model. */
export function matchTasteChatModel(
	row: { key: string; name: string },
	models: readonly ModelCandidate[]
): { id: string; name: string } | null {
	const visible = models.filter((m) => m?.id && !m.info?.meta?.hidden);
	if (!visible.length) return null;
	const targetNorm = normKey(row.name || '');
	const pick =
		visible.find((m) => {
			const reqId = getModelRequestId(m as Parameters<typeof getModelRequestId>[0]) || m.id;
			return shortOf(m.id) === row.key || shortOf(reqId) === row.key;
		}) ??
		(targetNorm
			? visible.find((m) => normKey(m.name ?? '') === targetNorm || normKey(m.id) === targetNorm)
			: undefined);
	if (!pick) return null;
	const reqId = getModelRequestId(pick as Parameters<typeof getModelRequestId>[0]) || pick.id;
	return { id: reqId, name: String(pick.name || pick.id) };
}

/** Match a `我的眼光` image blind-test row (`of === 'i'`) to a real Image Studio default-model candidate. */
export function matchTasteImageModel(
	row: { key: string; name: string },
	candidates: readonly ImageDefaultModelCandidate[]
): ImageDefaultModelCandidate | null {
	if (!candidates.length) return null;
	const targetNorm = normKey(row.name || '');
	return (
		candidates.find((c) => shortOf(c.id) === row.key || shortOf(c.name) === row.key) ??
		(targetNorm
			? candidates.find((c) => normKey(c.name) === targetNorm || normKey(c.id) === targetNorm)
			: undefined) ??
		null
	);
}

export interface ChatBrief {
	id: string;
	title: string;
	updated_at: number;
	pinned?: boolean;
}

/** Normalize `/chats/` or `/chats/search` payloads into compact records for PortOpsSheet. */
export function normalizeChatHits(
	raw: unknown,
	pinnedIds: ReadonlySet<string> = new Set(),
	limit = 10
): ChatBrief[] {
	if (!Array.isArray(raw)) return [];
	const out: ChatBrief[] = [];
	const seen = new Set<string>();
	for (const row of raw) {
		if (!row || typeof row !== 'object') continue;
		const r = row as Record<string, unknown>;
		const id = String(r.id ?? '').trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		out.push({
			id,
			title: String(r.title ?? '').trim() || '未命名对话',
			updated_at: Number(r.updated_at ?? r.created_at ?? 0) || 0,
			pinned: Boolean(r.pinned) || pinnedIds.has(id)
		});
		if (out.length >= limit) break;
	}
	return out;
}

/** Build a clean Markdown weekly summary note from `Awards.svelte` week stats. */
export function buildWeeklyAwardNote(
	week: Pick<Week, 'key' | 'dates' | 'total' | 'by' | 'hours' | 'order' | 'awards' | 'records' | 'change'>,
	crewNames: readonly string[]
): { title: string; content: string } {
	const title = `${week.key} 每周航线战报（${week.dates}）`;
	const delta =
		week.change === null
			? ''
			: week.change > 0
				? `（较前一周 +${week.change} 件）`
				: week.change < 0
					? `（较前一周 ${week.change} 件）`
					: '（与前一周持平）';
	const lines = [
		`# ${week.dates} 每周航线战报`,
		'',
		`- 总完成任务：**${week.total} 件**${delta}`,
		`- 累计飞行时长：**${week.hours} 小时**`,
		''
	];
	if (week.records.length) {
		lines.push('## 本周破纪录', ...week.records.map((r) => `- ${r}`), '');
	}
	lines.push('## 伙伴颁奖榜');
	for (const who of week.order) {
		const name = crewNames[who] || `伙伴 ${who + 1}`;
		const award = week.awards[who];
		const count = week.by[who] ?? 0;
		lines.push(
			`- **${name}**（${count} 件）：${award ? `${award.name} — ${award.text}` : '出勤记录'}`
		);
	}
	return { title, content: lines.join('\n') };
}

export interface FeatAction {
	label: string;
	href?: string;
	place?: Place;
}

const FEAT_ACTIONS: Record<string, FeatAction> = {
	chat: { label: '去新对话 ›', href: '/' },
	days: { label: '去对话页 ›', href: '/' },
	paint: { label: '去生图工作台 ›', href: '/workspace/images?tab=workbench' },
	album: { label: '去图库集画册 ›', href: '/workspace/images?tab=gallery' },
	ask: { label: '去精答提问 ›', href: '/answer' },
	debate: { label: '去讨论台 ›', href: '/discuss' },
	team: { label: '去协作台 ›', href: '/teams' },
	file: { label: '去知识库传资料 ›', href: '/workspace/knowledge' },
	film: { label: '去视频工作台 ›', href: '/workspace/videos' },
	auto: { label: '去自动分流 ›', href: '/auto' },
	blind: { label: '去我的眼光 ›', place: 'taste' },
	hunt: { label: '去视频工作台 ›', href: '/workspace/videos' },
	check: { label: '去精答 ›', href: '/answer' },
	card: { label: '去讨论台 ›', href: '/discuss' },
	bet: { label: '去协作台 ›', href: '/teams' },
	errand: { label: '去星港大厅 ›', place: 'port' },
	stamps: { label: '去集邮册 ›', place: 'stamps' },
	podium: { label: '去每周颁奖 ›', place: 'awards' },
	port: { label: '去星港建设 ›', place: 'base' },
	angler: { label: '去星海垂钓 ›', place: 'fishing' },
	captain: { label: '去舰长手册 ›', place: 'mastery' },
	claude: { label: '去调度塔 ›', place: 'crew' },
	codex: { label: '去调度塔 ›', place: 'crew' },
	agy: { label: '去调度塔 ›', place: 'crew' }
};

/** Resolve a real HaloWebUI route or 星港 room that advances a given 成就墙 medal. */
export const featActionFor = (featId: string): FeatAction | null => FEAT_ACTIONS[featId] ?? null;

// ---- Batch 4: pilot runner commands, recent voyages, prompt saving/filtering, active teams ----

/** Runner slash command indexed by the 3 星港 crew pilots (`0=Claude`, `1=Codex`, `2=AGY`). */
export const PILOT_RUNNER_CMD: readonly [string, string, string] = [
	'/officlaude ',
	'/codex ',
	'/offiagy '
];

/** Latest real runner voyages for one crew pilot that have a human-readable title or project. */
export function pilotRecentVoyages(
	list: readonly RunnerVoyage[],
	pilotIdx: number,
	limit = 2
): RunnerVoyage[] {
	return [...list]
		.filter(
			(v) =>
				pilotOf(v.agent) === pilotIdx &&
				Boolean((v.title ?? '').trim() || (v.project ?? '').trim())
		)
		.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
		.slice(0, limit);
}

/** Build a safe name + unique command slug when saving dispatch text as a real Workspace Prompt. */
export function promptSaveSpec(
	rawText: string,
	customName = '',
	now = Date.now()
): { name: string; command: string; content: string } | null {
	const content = rawText.trim();
	if (!content) return null;
	const firstLine = content
		.split(/\r?\n/)[0]
		.replace(/^\/[a-z0-9_-]+\s+/i, '')
		.trim();
	const name = (customName.trim() || firstLine || '星港指令').slice(0, 32);
	const command = `port-${(now % 1_000_000).toString(36)}`;
	return { name, command, content };
}

/** Filter real Workspace Prompts locally for `PortOpsSheet` lookup. */
export function filterPromptMatches<T extends PromptRecord>(
	list: readonly T[],
	query: string,
	limit = 10
): T[] {
	const q = query.trim().toLowerCase();
	return list
		.filter((p) => {
			if (!p || !(p.content ?? '').trim()) return false;
			if (!q) return true;
			const hay = `${p.name ?? ''} ${p.title ?? ''} ${p.command ?? ''} ${p.content ?? ''}`.toLowerCase();
			return hay.includes(q);
		})
		.slice(0, limit);
}

export interface ActiveTeamBrief {
	id: string;
	title: string;
	project: string;
	status: Team['status'];
	statusLabel: string;
	taskCount: number;
	doneCount: number;
	approvable: boolean;
	cancellable: boolean;
}

const TEAM_STATUS_LABEL: Record<string, string> = {
	plan_ready: '待你批准方案',
	planning: '规划中',
	starting: '启动中',
	running: '协作执行中'
};

/** Extract actionable current Teams for in-port inbox approval/cancellation (plan_ready first). */
export function normalizeActiveTeams(
	page: Pick<TeamPage, 'teams'> | null | undefined,
	limit = 5
): ActiveTeamBrief[] {
	const rows = Array.isArray(page?.teams) ? page.teams : [];
	return rows
		.filter((t) => t?.id && ['plan_ready', 'planning', 'starting', 'running'].includes(t.status))
		.sort((a, b) => {
			const pa = a.status === 'plan_ready' ? 0 : 1;
			const pb = b.status === 'plan_ready' ? 0 : 1;
			return pa - pb || (b.updated_at ?? 0) - (a.updated_at ?? 0);
		})
		.slice(0, limit)
		.map((t) => ({
			id: t.id,
			title: (t.title || t.goal || '未命名协作').trim().slice(0, 60),
			project: (t.plan?.project?.name ?? '').trim(),
			status: t.status,
			statusLabel: TEAM_STATUS_LABEL[t.status] ?? t.status,
			taskCount: Number(t.task_count ?? t.plan?.tasks?.length ?? 0),
			doneCount: Number(t.progress?.done ?? 0),
			approvable: t.status === 'plan_ready',
			cancellable: ['plan_ready', 'planning', 'starting', 'running'].includes(t.status)
		}));
}

export interface TeamPlanBrief {
	id: string;
	summary: string;
	tasks: Array<{ title: string; who: string }>;
	more: number;
}
/** What one approves: what will be done, and by whom. */
export function teamPlanBrief(team: Pick<Team, 'id' | 'plan'>, most = 8): TeamPlanBrief {
	const all = team.plan?.tasks ?? [];
	if (!all.length) throw new Error('这份方案里还没有任务');
	const members = new Map((team.plan?.members ?? []).map((m) => [m.name, m]));
	return {
		id: team.id,
		summary: (team.plan?.summary ?? '').trim(),
		tasks: all.slice(0, most).map((t) => ({
			title: t.title,
			who: [t.member, members.get(t.member)?.executor].filter(Boolean).join(' · ')
		})),
		more: Math.max(0, all.length - most)
	};
}

/** The inbox as one list: nothing twice, and no team that already stands in the queue above it. */
export function inboxRows(
	page: { attention?: TaskInboxItem[]; running?: TaskInboxItem[]; ended?: TaskInboxItem[] },
	teams: readonly Pick<ActiveTeamBrief, 'id'>[],
	ended = 10
): TaskInboxItem[] {
	const seen = new Set(teams.map((t) => `team:${t.id}`));
	return [...(page.attention ?? []), ...(page.running ?? []), ...(page.ended ?? []).slice(0, ended)].filter(
		(item) => !seen.has(item.id) && !!seen.add(item.id)
	);
}

// ---- Batch 5: Arena blind-duel real asset exports (note & chat continuation) ----

export interface ArenaBoutLike {
	question: string;
	sides: Array<{ model: string; label: string; text: string }>;
}

/** Build a clean Markdown workspace note from a judged Arena blind duel. */
export function buildArenaNote(
	bout: ArenaBoutLike,
	judged: number | 'tie',
	now = new Date()
): { title: string; content: string } {
	const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
	const shortQ = bout.question.trim().replace(/\s+/g, ' ').slice(0, 28) || '盲战问答';
	if (judged === 'tie' || !bout.sides[judged]) {
		const [a, b] = bout.sides;
		return {
			title: `${d} 擂台平局：${shortQ}`,
			content: [
				`# ${bout.question.trim()}`,
				'',
				`> 来自星港「真题擂台」盲战对比（平局）`,
				'',
				`## ${a?.label ?? '模型甲'}`,
				'',
				a?.text ?? '',
				'',
				`## ${b?.label ?? '模型乙'}`,
				'',
				b?.text ?? ''
			].join('\n')
		};
	}
	const winner = bout.sides[judged];
	const other = bout.sides[1 - judged];
	return {
		title: `${d} ${winner.label}：${shortQ}`,
		content: [
			`# ${bout.question.trim()}`,
			'',
			`> 来自星港「真题擂台」盲战优选 · 胜出模型：**${winner.label}**${other ? `（对手：${other.label}）` : ''}`,
			'',
			winner.text
		].join('\n')
	};
}

/** Build a prefill-only chat continuation prompt carrying the winning Arena answer forward. */
export function buildArenaContinuePrompt(
	bout: ArenaBoutLike,
	winnerIdx: number
): string {
	const winner = bout.sides[winnerIdx];
	if (!winner) return bout.question.trim();
	const excerpt = winner.text.trim().slice(0, 600);
	return [
		`延续刚才的问题继续深聊：`,
		`原问题：${bout.question.trim()}`,
		`你刚才给出的要点：${excerpt}${winner.text.trim().length > 600 ? '…' : ''}`,
		'',
		'我想接着追问：'
	].join('\n');
}

// ---- Batch 6: Cargo execution timeline, output archiving & resend check ----

export interface CargoExecutionBrief {
	status: 'ok' | 'failed' | 'running' | 'other';
	label: string;
	sourceLabel: string;
	atMs: number;
	error: string;
}

/** Whether a scheduled job output can be resent to an external delivery target (Telegram / QQ / etc.). */
export function canResendJobOutput(
	job: Pick<HermesJob, 'deliver'> | null | undefined,
	output: Pick<HermesJobOutput, 'name'> | null | undefined
): boolean {
	if (!job || !output?.name) return false;
	const deliver = String(job.deliver ?? '').trim().toLowerCase();
	return Boolean(deliver && deliver !== 'local' && deliver !== 'none');
}

/** Normalize Hermes cron execution history into compact rows for Cargo.svelte. */
export function normalizeJobExecutions(
	rows: readonly HermesJobExecution[] | null | undefined,
	limit = 4
): CargoExecutionBrief[] {
	if (!Array.isArray(rows)) return [];
	return rows.slice(0, limit).map((row) => {
		const rawStatus = String(row.status ?? '').toLowerCase();
		const status: CargoExecutionBrief['status'] =
			rawStatus === 'completed' || rawStatus === 'ok'
				? 'ok'
				: rawStatus === 'failed' || rawStatus === 'error'
					? 'failed'
					: rawStatus === 'running' || rawStatus === 'claimed'
						? 'running'
						: 'other';
		const label =
			status === 'ok' ? '成功' : status === 'failed' ? '失败' : status === 'running' ? '运行中' : row.status || '未知';
		const rawSource = String(row.source ?? '').toLowerCase();
		const sourceLabel = rawSource === 'direct' ? '手动' : rawSource === 'builtin' ? '定时' : '';
		const stamp = row.finished_at || row.started_at || row.claimed_at || row.scheduled_at || '';
		const parsed = stamp ? Date.parse(stamp) : 0;
		return {
			status,
			label,
			sourceLabel,
			atMs: Number.isFinite(parsed) ? parsed : 0,
			error: String(row.error ?? '').trim().slice(0, 80)
		};
	});
}

/** Build a clean Markdown workspace note from a scheduled job's latest output. */
export function buildJobOutputNote(
	job: Pick<HermesJob, 'name' | 'schedule_display'>,
	content: string,
	now = new Date()
): { title: string; content: string } {
	const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
	const name = (job.name || '定时任务').trim().slice(0, 32);
	return {
		title: `${d} 定时产出：${name}`,
		content: [
			`# ${job.name || '定时任务产出'}`,
			'',
			`> 来自星际物流归档${job.schedule_display ? ` · 计划 \`${job.schedule_display}\`` : ''}`,
			'',
			content.trim()
		].join('\n')
	};
}

// ---- Batch 7: in-game quick creation of real Hermes scheduled jobs (Cargo.svelte) ----

export interface QuickCargoJobInput {
	name: string;
	prompt: string;
	frequency: Extract<ScheduleFrequency, 'daily' | 'weekdays' | 'every'>;
	time?: string;
	every?: number;
	unit?: 'm' | 'h';
	deliver?: string;
}

/** Validate and build a real HermesJobFields payload from Cargo's quick-create route form. */
export function buildQuickCargoJob(
	input: QuickCargoJobInput
): { fields: HermesJobFields } | { error: string } {
	const name = input.name.trim().slice(0, 60);
	if (!name) return { error: '先给这条新航线起个名字' };
	const prompt = input.prompt.trim().slice(0, 4000);
	if (!prompt) return { error: '写一句定时要执行的内容' };
	const built = buildSchedule({
		...defaultScheduleForm(),
		frequency: input.frequency,
		time: input.time ?? '09:00',
		every: input.every ?? 2,
		unit: input.unit ?? 'h'
	});
	if ('error' in built) return { error: built.error };
	return {
		fields: {
			name,
			schedule: built.schedule,
			prompt,
			deliver: (input.deliver ?? 'local').trim() || 'local'
		}
	};
}

// ---- Batch 8: Link Digest note export & Hermes gateway/error summaries ----

/** Build a clean Markdown workspace note from a completed Link Digest job. */
export function buildDigestNote(
	job: Pick<LinkDigestJob, 'title' | 'url' | 'source' | 'author' | 'text'>,
	now = new Date()
): { title: string; content: string } {
	const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
	const heading = (job.title || job.url || '链接要点').trim().slice(0, 40);
	const meta = [job.source, job.author, job.url].filter(Boolean).join(' · ');
	return {
		title: `${d} 链接要点：${heading}`,
		content: [`# ${job.title || '链接要点'}`, '', meta ? `> ${meta}` : '', '', (job.text || '').trim()]
			.filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
			.join('\n')
	};
}

export interface GatewayPlatformBrief {
	id: string;
	label: string;
	connected: boolean;
	enabled: boolean;
	switchable: boolean;
	stateLabel: string;
	error: string;
}

/** Normalize Hermes gateway platforms for Crew.svelte's gateway control room. */
export function normalizeGatewayPlatforms(
	rows: readonly HermesGatewayPlatform[] | null | undefined
): GatewayPlatformBrief[] {
	if (!Array.isArray(rows)) return [];
	return rows.map((p) => {
		const connected = p.state === 'connected';
		const stateLabel =
			p.state === 'connected'
				? '在线'
				: p.state === 'disconnected'
					? p.enabled
						? '断开'
						: '已关闭'
					: p.state === 'error' || p.state === 'failed'
						? '异常'
						: p.enabled
							? String(p.state || '未知')
							: '已关闭';
		return {
			id: p.id,
			label: (p.label || p.id).trim(),
			connected,
			enabled: Boolean(p.enabled),
			switchable: Boolean(p.switchable),
			stateLabel,
			error: String(p.error ?? '').trim()
		};
	});
}

/** Pick the newest compact redacted Hermes error entries for quick in-port triage. */
export function normalizeHermesErrors(
	rows: readonly HermesErrorEntry[] | null | undefined,
	limit = 5
): Array<{ at: string; logger: string; message: string; count: number }> {
	if (!Array.isArray(rows)) return [];
	return rows.slice(0, limit).map((e) => ({
		at: String(e.at ?? '').trim(),
		logger: String(e.logger ?? '').trim() || 'hermes',
		message: String(e.message || e.detail || '未知报错').trim().slice(0, 140),
		count: Math.max(1, Number(e.count ?? 1) || 1)
	}));
}

// ---- Batch 9: Home PC status brief & Obsidian journal entry builder ----

export interface PcStatusBrief {
	state: string;
	online: boolean;
	label: string;
	hint: string;
}

/** Format HaloWebUI home PC status for Crew's infrastructure control room. */
export function pcStatusBrief(status: PcStatus | null | undefined): PcStatusBrief {
	const state = String(status?.state ?? 'unknown');
	switch (state) {
		case 'ready':
			return { state, online: true, label: '在线就绪', hint: '可分流生视频与重任务' };
		case 'off':
			return { state, online: false, label: '离线 / 休眠', hint: '当前无法分流到家里电脑' };
		case 'on-no-ssh':
			return { state, online: false, label: '开机未通 SSH', hint: '主机在线但 SSH 隧道未就绪' };
		case 'on-untrusted':
			return { state, online: false, label: '主机指纹未信任', hint: '需在服务器核对 SSH 指纹' };
		case 'on-wsl-hung':
			return { state, online: false, label: 'WSL 响应超时', hint: '家里电脑 WSL 卡住了，需重启' };
		default:
			return { state: 'unknown', online: false, label: '状态未知', hint: '稍后点刷新重新探测' };
	}
}

/** Build a deterministic, idempotent Obsidian journal entry payload from DayLog selections. */
export function buildDayLogVaultEntry(
	title: string,
	content: string,
	dayTag: string,
	ids: readonly string[]
): { title: string; content: string; key: string } | null {
	const cleanContent = content.trim();
	if (!cleanContent) return null;
	const cleanTitle = title.trim().slice(0, 80) || '星港航线记录';
	const sig = [...ids]
		.map((s) => s.trim())
		.filter(Boolean)
		.sort()
		.join(',')
		.slice(0, 64);
	return {
		title: cleanTitle,
		content: cleanContent,
		key: `orbit-daylog:${dayTag}:${sig || 'manual'}`
	};
}
