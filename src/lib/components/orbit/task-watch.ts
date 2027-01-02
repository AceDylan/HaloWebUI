/** Watching every live job across HaloWebUI (background runners, 精答, 讨论, 生图, 视频, 协作,
 * 普通对话, and pending command approvals) while the user is in 星港, so any completion or waiting
 * prompt pauses a timed game and offers a one-tap jump back. */
import { quietMinutes } from '$lib/utils/run-activity';
import { crew, pilotOf } from './orbit';

export type WatchKind =
	| 'runner'
	| 'chat'
	| 'image'
	| 'video'
	| 'answer'
	| 'discuss'
	| 'team'
	| 'auto'
	| 'approval';

export interface WatchItem {
	key: string;
	kind: WatchKind;
	label: string;
	title: string;
	href: string;
	icon: string;
	startedAt: number | null;
	state: 'running' | 'waiting';
	/** Completed steps reported by a background runner (never a fake percentage). */
	step?: number | null;
	/** Most recent reported activity text, cleaned for single-line display. */
	activity?: string;
	/** Minutes without progress once past the 7-minute stale threshold; 0 otherwise. */
	quietMinutes?: number;
	runId?: string;
	agent?: string;
	chatId?: string;
	requestId?: string;
}

export interface WatchNotice {
	key: string;
	kind: WatchKind;
	urgent: boolean;
	text: string;
	action: string;
	href: string;
	icon: string;
	requestId?: string;
}

export interface BackgroundRunLike {
	run_id: string;
	agent: string;
	chat_id: string;
	started_at?: number | null;
	updated_at?: number | null;
	step?: number | null;
	last_activity?: string | null;
	model?: string | null;
}

export interface WorkActivityLike {
	kind: 'chat' | 'image' | 'video' | 'answer' | 'discuss' | 'team' | 'auto';
	id: string;
	chat_id: string | null;
	title: string | null;
	href: string;
	started_at: number;
	state: 'running' | 'waiting';
	note?: string | null;
}

export interface ActiveHermesRunLike {
	chat_id: string;
	message_id?: string;
	run_id: string;
	started_at: number;
	steers?: number;
	title: string | null;
	awaiting_approval?: boolean;
	approval?: {
		request_id?: string;
		command?: string;
		description?: string;
		since?: number;
	} | null;
}

export interface SteerableRunBrief {
	chat_id: string;
	message_id: string;
	run_id: string;
	title: string;
	steers: number;
}

/** Active Hermes replies that can receive an in-place steer message from inside 星港. */
export function steerableRunsOf(
	activeRuns: readonly ActiveHermesRunLike[] | null | undefined
): SteerableRunBrief[] {
	const out: SteerableRunBrief[] = [];
	const seen = new Set<string>();
	for (const run of activeRuns ?? []) {
		if (!run?.chat_id || !run?.message_id || !run?.run_id || run.awaiting_approval) continue;
		if (seen.has(run.run_id)) continue;
		seen.add(run.run_id);
		out.push({
			chat_id: run.chat_id,
			message_id: run.message_id,
			run_id: run.run_id,
			title: (run.title || '进行中的对话').trim().slice(0, 28),
			steers: Number(run.steers ?? 0) || 0
		});
	}
	return out;
}

const WORK_META: Record<
	WorkActivityLike['kind'],
	{ label: string; icon: string; doneText: string; waitText: string; action: string }
> = {
	chat: { label: '对话', icon: 'feat-chat', doneText: '回复写完了', waitText: '对话等你处理', action: '去看回复' },
	image: { label: '生图', icon: 'feat-paint', doneText: '图片画好了', waitText: '生图等你确认', action: '去看图' },
	video: { label: '视频', icon: 'feat-film', doneText: '视频做好了', waitText: '视频等你处理', action: '去看视频' },
	answer: { label: '精答', icon: 'feat-ask', doneText: '精答写完了', waitText: '精答等你确认', action: '去看精答' },
	discuss: { label: '讨论', icon: 'feat-debate', doneText: '讨论结束了', waitText: '讨论等你处理', action: '去看结论' },
	team: { label: '协作', icon: 'feat-team', doneText: '协作做完了', waitText: '协作等你批准', action: '去协作台' },
	auto: { label: '分流', icon: 'feat-auto', doneText: '已分流好去处', waitText: '分流等你确认', action: '去看看' }
};

export function collectWatchItems(
	runners: readonly BackgroundRunLike[],
	work: readonly WorkActivityLike[],
	activeRuns: readonly ActiveHermesRunLike[],
	nowSec = Date.now() / 1000
): WatchItem[] {
	const out: WatchItem[] = [];
	const seen = new Set<string>();

	for (const run of activeRuns ?? []) {
		if (!run?.awaiting_approval) continue;
		const key = `appr:${run.approval?.request_id || run.run_id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({
			key,
			kind: 'approval',
			label: '命令审批',
			title: (run.approval?.command || run.approval?.description || run.title || '').trim(),
			href: run.chat_id ? `/c/${run.chat_id}` : '',
			icon: 'icon-shield',
			startedAt: run.approval?.since ?? run.started_at ?? null,
			state: 'waiting',
			chatId: run.chat_id,
			runId: run.run_id,
			requestId: run.approval?.request_id || undefined
		});
	}

	for (const run of runners ?? []) {
		if (!run?.run_id) continue;
		const key = `run:${run.run_id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const who = pilotOf(run.agent);
		const stepNum = Number(run.step);
		const step = Number.isFinite(stepNum) && stepNum > 0 ? Math.floor(stepNum) : null;
		const activity = String(run.last_activity ?? '')
			.replace(/[`*]{1,3}/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		const quiet = run.updated_at ? quietMinutes({ updated_at: run.updated_at }, nowSec) : 0;
		out.push({
			key,
			kind: 'runner',
			label: crew[who]?.name ?? run.agent,
			title: '',
			href: run.chat_id ? `/c/${run.chat_id}` : '',
			icon: `face-${Math.max(0, who)}`,
			startedAt: run.started_at ?? null,
			state: 'running',
			step,
			activity,
			quietMinutes: quiet,
			runId: run.run_id,
			agent: run.agent,
			chatId: run.chat_id
		});
	}

	for (const row of work ?? []) {
		if (!row?.id || !WORK_META[row.kind]) continue;
		const key = `work:${row.kind}:${row.id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const meta = WORK_META[row.kind];
		const href = row.href || (row.chat_id ? `/c/${row.chat_id}` : '');
		out.push({
			key,
			kind: row.kind,
			label: meta.label,
			title: (row.title || row.note || '').trim(),
			href,
			icon: meta.icon,
			startedAt: Number.isFinite(row.started_at) ? row.started_at : null,
			state: row.state === 'waiting' ? 'waiting' : 'running',
			activity: (row.note || '').trim(),
			chatId: row.chat_id ?? undefined
		});
	}

	return out;
}

const shortTitle = (title: string, max = 18) => {
	const clean = title.replace(/\s+/g, ' ').trim();
	return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};

/** Compare the previous and current live lists to emit completion / waiting / approval notices. */
export function diffWatch(prev: readonly WatchItem[], next: readonly WatchItem[]): WatchNotice[] {
	const notices: WatchNotice[] = [];
	const nextByKey = new Map(next.map((item) => [item.key, item]));
	const prevByKey = new Map(prev.map((item) => [item.key, item]));

	// 1. Running jobs that disappeared have finished.
	for (const old of prev) {
		if (old.state !== 'running') continue;
		if (nextByKey.has(old.key)) continue;
		if (old.kind === 'runner') {
			notices.push({
				key: `done:${old.key}`,
				kind: 'runner',
				urgent: false,
				text: `${old.label} 的任务结束了`,
				action: '去看报告',
				href: old.href,
				icon: old.icon
			});
		} else if (old.kind !== 'approval') {
			const meta = WORK_META[old.kind];
			const name = shortTitle(old.title);
			notices.push({
				key: `done:${old.key}`,
				kind: old.kind,
				urgent: false,
				text: name ? `${meta.label}「${name}」完成了` : meta.doneText,
				action: meta.action,
				href: old.href,
				icon: old.icon
			});
		}
	}

	// 2. Newly pending approvals or jobs that moved into waiting need attention right away.
	for (const item of next) {
		if (item.state !== 'waiting') continue;
		const old = prevByKey.get(item.key);
		if (old && old.state === 'waiting') continue;
		if (item.kind === 'approval') {
			const cmd = shortTitle(item.title, 26);
			notices.push({
				key: `wait:${item.key}`,
				kind: 'approval',
				urgent: true,
				text: cmd ? `命令等你审批：${cmd}` : '有一条命令等你审批',
				action: '去审批',
				href: item.href,
				icon: item.icon,
				requestId: item.requestId
			});
		} else if (item.kind !== 'runner') {
			const meta = WORK_META[item.kind];
			const name = shortTitle(item.title);
			notices.push({
				key: `wait:${item.key}`,
				kind: item.kind,
				urgent: true,
				text: name ? `${meta.label}「${name}」等你处理` : meta.waitText,
				action: meta.action,
				href: item.href,
				icon: item.icon
			});
		}
	}

	return notices;
}

export function runningCaption(item: WatchItem, nowSec: number): string {
	const mins = item.startedAt ? Math.max(0, Math.round((nowSec - item.startedAt) / 60)) : 0;
	if (item.kind === 'approval') return '有一条命令等你审批';
	if (item.kind === 'runner') {
		const parts = [`${item.label} 正在干活`];
		if (item.step) parts.push(`第 ${item.step} 步`);
		if (item.quietMinutes) parts.push(`静默 ${item.quietMinutes} 分钟`);
		else if (mins) parts.push(`${mins} 分钟`);
		return parts.join(' · ');
	}
	const meta = WORK_META[item.kind];
	if (item.state === 'waiting') {
		return item.title ? `${meta.label}等你处理 · ${shortTitle(item.title, 12)}` : meta.waitText;
	}
	return `${meta.label}进行中${mins ? ` · ${mins} 分钟` : ''}`;
}
