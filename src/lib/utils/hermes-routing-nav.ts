// Where things live on the 「Hermes 模型」 page (HermesRouting.svelte): its tabs (?tab=), and
// the tab and block an unsaved change or a lane of the route map belongs to, so the save bar's
// list and the map can jump there. Blocks carry `data-jump="<jump>"`.
import type { HermesRoutingChange, WorkPresetKey } from '$lib/apis/hermes';
import { describeChange, type AgyDraft } from './hermes-routing';

export type HermesTab = 'chat' | 'background' | 'runners' | 'work' | 'models';

export const HERMES_TABS: { id: HermesTab; label: string }[] = [
	{ id: 'chat', label: '对话路由' },
	{ id: 'background', label: '后台任务' },
	{ id: 'runners', label: 'Runner' },
	{ id: 'work', label: '/work 策略' },
	{ id: 'models', label: '模型库' }
];
export const HERMES_TAB_IDS: HermesTab[] = HERMES_TABS.map((tab) => tab.id);
export const hermesTabLabel = (id: HermesTab) =>
	HERMES_TABS.find((tab) => tab.id === id)?.label ?? id;

/** A place on the page: the tab, the block in it, and what has to open for the block to show. */
export type HermesSpot = {
	tab: HermesTab;
	jump: string;
	/** the route map's lane that draws it (that lane reads as changed) */
	lane?: string;
	/** a /work preset the editor has to switch to */
	preset?: WorkPresetKey;
	/** an auxiliary task row that has to open */
	task?: string;
};

export const routingSpot = (path: string): HermesSpot => {
	if (path === 'main') return { tab: 'chat', jump: 'main', lane: 'chat' };
	if (path === 'fallback') return { tab: 'chat', jump: 'fallback', lane: 'chat' };
	if (path === 'reasoning_effort') return { tab: 'chat', jump: 'effort', lane: 'chat' };
	if (path.startsWith('reasoning_overrides')) return { tab: 'chat', jump: 'overrides' };
	if (path.startsWith('delegation.'))
		return { tab: 'background', jump: 'delegation', lane: 'delegation' };
	if (path.startsWith('media.')) return { tab: 'background', jump: 'media', lane: 'media' };
	const aux = /^auxiliary\.([^.]+)/.exec(path);
	if (aux) return { tab: 'background', jump: `aux:${aux[1]}`, task: aux[1] };
	return { tab: 'chat', jump: 'main' };
};

export const AGY_SPOTS: Record<keyof AgyDraft, HermesSpot> = {
	card_model: { tab: 'background', jump: 'agy-card', lane: 'card' },
	ui_runner: { tab: 'background', jump: 'agy-ui', lane: 'ui' }
};

/** A runner's card on the 「Runner」 tab. */
export const runnerSpot = (name: string): HermesSpot => ({
	tab: 'runners',
	jump: `runner-${name}`,
	...(name === 'offiagy' ? { lane: 'ui' } : {})
});

const WORK_LANES: Record<WorkPresetKey, string> = {
	default: 'work',
	deep: 'work-deep',
	fast: 'work-fast'
};
/** A /work change: its preset's lane and editor (a seat is all presets': no preset, no lane).
 * The strategy editor's blocks: work-flags, work-step:<k>, work-sub:<k>, work-review,
 * work-audit, work-seats, work-seat:<id> (the old card is one block, `work`). */
export const workSpot = (preset?: WorkPresetKey, jump = 'work'): HermesSpot =>
	preset ? { tab: 'work', jump, lane: WORK_LANES[preset], preset } : { tab: 'work', jump };

/** Clicking a lane of the route map opens the block that edits it. */
export const laneSpot = (lane: string): HermesSpot => {
	if (lane === 'chat') return routingSpot('main');
	if (lane === 'delegation') return routingSpot('delegation.model');
	if (lane === 'media') return routingSpot('media.model');
	if (lane === 'card') return AGY_SPOTS.card_model;
	if (lane === 'ui') return AGY_SPOTS.ui_runner;
	if (lane === 'work-deep') return workSpot('deep');
	if (lane === 'work-fast') return workSpot('fast');
	if (lane === 'work') return workSpot('default');
	return { tab: 'chat', jump: 'main' };
};

export type HermesChangeItem = HermesSpot & { line: string };

/** Every unsaved change as one line with its place: routing, AGY, /work, then the runners. */
export const hermesChangeItems = (
	routing: HermesRoutingChange[],
	agy: { key: keyof AgyDraft; line: string }[],
	work: { preset?: WorkPresetKey; jump?: string; line: string }[],
	runners: { name: string; line: string }[] = []
): HermesChangeItem[] => [
	...routing.map((change) => ({ ...routingSpot(change.path), line: describeChange(change) })),
	...agy.map((item) => ({ ...AGY_SPOTS[item.key], line: item.line })),
	...work.map((item) => ({ ...workSpot(item.preset, item.jump), line: item.line })),
	...runners.map((item) => ({ ...runnerSpot(item.name), line: item.line }))
];

export const changeCountsByTab = (items: HermesChangeItem[]) => {
	const counts: Record<HermesTab, number> = {
		chat: 0,
		background: 0,
		runners: 0,
		work: 0,
		models: 0
	};
	for (const item of items) counts[item.tab] += 1;
	return counts;
};

/** The route map's lanes that show an unsaved change. */
export const changedLanes = (items: HermesChangeItem[]) =>
	new Set(items.map((item) => item.lane).filter((lane): lane is string => Boolean(lane)));

/** The save bar's list: the changes grouped under their tab, in the tabs' order. */
export const changesByTab = (items: HermesChangeItem[]) =>
	HERMES_TABS.map((tab) => ({ ...tab, items: items.filter((item) => item.tab === tab.id) })).filter(
		(group) => group.items.length > 0
	);

/** The gateway row keeps a few connected platforms as their own chips; past that they fold into
 * one chip (the ones with a problem always stay on their own). */
export const GATEWAY_MAX_OK_CHIPS = 3;
export const foldPlatforms = <T extends { tone: string }>(
	platforms: T[],
	max = GATEWAY_MAX_OK_CHIPS
) => {
	const ok = platforms.filter((platform) => platform.tone === 'ok');
	const problems = platforms.filter((platform) => platform.tone !== 'ok');
	return ok.length > max
		? { shown: problems, folded: ok }
		: { shown: platforms, folded: [] as T[] };
};
