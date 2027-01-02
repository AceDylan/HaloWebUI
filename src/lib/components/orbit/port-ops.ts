/**
 * 星港 ↔ HaloWebUI 真功能双向操控辅助（纯逻辑 + 跨页 handoff 调度）：
 * - 让游戏内每个房间/伙伴/项目大楼都能操作真实 HaloWebUI 功能（绝不擅自自动发送扣费请求）
 * - 让 HaloWebUI 各个真功能页在等待或操作时一键直达最对应的星港房间
 */
import type { HermesJob } from '$lib/apis/hermes';
import { getModelRequestId } from '$lib/utils/chat-model-request';
import { handOff, HANDOFF_PATH, takeHandoff, type HandoffTarget } from '$lib/utils/handoff';
import { copyToClipboard } from '$lib/utils';
import type { Lot } from './city-data';
import { cronFailed } from './errands';
import type { LotId } from './ground';
import { heroFor, type HeroId } from './heroes';
import type { Module } from './styles';
import type { Place } from './ui';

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
	agy: '/agy '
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
export type OpsTargetId = 'chat' | 'answer' | 'discuss' | 'studio' | 'teams' | 'runner';

export interface OpsTarget {
	id: OpsTargetId;
	label: string;
	hint: string;
	adminOnly?: true;
}

export const OPS_TARGETS: readonly OpsTarget[] = [
	{ id: 'chat', label: '新对话', hint: '填进首页聊天框' },
	{ id: 'answer', label: '精答', hint: '单题深度查证' },
	{ id: 'discuss', label: '讨论台', hint: '多模型圆桌' },
	{ id: 'studio', label: '生图工作台', hint: '填进提示词框' },
	{ id: 'teams', label: '协作台', hint: '填进团队目标' },
	{ id: 'runner', label: '后台任务', hint: '派给 Claude / Codex / AGY', adminOnly: true }
];

export const RUNNER_CHOICES = [
	{ id: 'officlaude', name: 'Claude', cmd: '/officlaude ' },
	{ id: 'codex', name: 'Codex', cmd: '/codex ' },
	{ id: 'agy', name: 'AGY', cmd: '/agy ' }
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
