/**
 * 定时任务 · 星际巡航仪表与故障巡检仪 (CronFleet):
 * Pure read-only status analysis over existing Hermes schedule rows on `/workspace/schedules`.
 * Computes fleet attendance score, per-route reliability medals (青铜/白银/黄金/星耀), surfaces
 * failing routes with a 1-tap diagnostic prompt for Hermes (copy or handoff — never auto-sends).
 * What is done about a failing one pays (rescue.ts, errands.ts); looking in alone does not.
 */

export interface CronJobLike {
	id: string;
	name?: string | null;
	enabled?: boolean;
	state?: string | null;
	last_status?: string | null;
	last_error?: string | null;
	repeat?: { completed?: number | null; times?: number | null } | null;
	next_run_at?: string | null;
	last_run_at?: string | null;
}

export type CronTier = 'star' | 'gold' | 'silver' | 'bronze';

export interface CronRouteBadge {
	id: string;
	name: string;
	tier: CronTier;
	tierLabel: string;
	completed: number;
	failing: boolean;
	paused: boolean;
	errorText: string;
}

export interface CronFleetSummary {
	total: number;
	active: number;
	paused: number;
	failing: number;
	healthyActive: number;
	totalRuns: number;
	healthScore: number;
	statusTone: 'good' | 'warn' | 'alert';
	statusText: string;
	alerts: CronRouteBadge[];
	topRoutes: CronRouteBadge[];
	routes: Record<string, CronRouteBadge>;
}

function tierOf(completed: number, failing: boolean): { tier: CronTier; label: string } {
	if (failing) return { tier: 'bronze', label: '待检修' };
	if (completed >= 30) return { tier: 'star', label: '星耀航线' };
	if (completed >= 10) return { tier: 'gold', label: '黄金航线' };
	if (completed >= 3) return { tier: 'silver', label: '白银航线' };
	return { tier: 'bronze', label: '新开航线' };
}

function isJobActive(job: CronJobLike): boolean {
	if (job.state === 'ended' || job.state === 'completed') return false;
	return job.enabled !== false && job.state !== 'paused';
}

function isJobFailing(job: CronJobLike): boolean {
	const s = (job.last_status || '').toLowerCase();
	return s === 'error' || s === 'failed' || Boolean(job.last_error && job.last_error.trim());
}

export function analyzeCronFleet(jobs: CronJobLike[]): CronFleetSummary {
	let active = 0;
	let paused = 0;
	let failing = 0;
	let healthyActive = 0;
	let totalRuns = 0;
	const alerts: CronRouteBadge[] = [];
	const allBadges: CronRouteBadge[] = [];
	const routes: Record<string, CronRouteBadge> = {};

	for (const job of jobs) {
		const isEnded = job.state === 'ended' || job.state === 'completed';
		const on = isJobActive(job);
		const fail = !isEnded && isJobFailing(job);
		const completed = Math.max(0, Number(job.repeat?.completed ?? 0) || 0);
		totalRuns += completed;

		if (on) active++;
		else if (!isEnded) paused++;

		if (fail) failing++;
		else if (on) healthyActive++;

		const t = tierOf(completed, fail);
		const badge: CronRouteBadge = {
			id: job.id,
			name: (job.name || job.id || '未命名定时任务').trim(),
			tier: t.tier,
			tierLabel: t.label,
			completed,
			failing: fail,
			paused: !on && !isEnded,
			errorText: (job.last_error || '').trim().slice(0, 140)
		};
		routes[job.id] = badge;
		allBadges.push(badge);
		if (fail) alerts.push(badge);
	}

	const denom = Math.max(1, active + alerts.filter((a) => a.paused).length);
	const healthScore = jobs.length === 0 ? 100 : Math.max(0, Math.min(100, Math.round(((denom - failing) / denom) * 100)));
	const statusTone: CronFleetSummary['statusTone'] =
		failing > 0 ? 'alert' : active === 0 ? 'warn' : 'good';
	const statusText =
		jobs.length === 0
			? '暂未开通定时航线'
			: failing > 0
				? `${failing} 条航线刚报错，建议先巡检`
				: active > 0
					? `${active} 条航线准点巡航中`
					: '所有航线目前处于暂停休整';

	const topRoutes = [...allBadges]
		.filter((b) => !b.failing && b.completed > 0)
		.sort((a, b) => b.completed - a.completed)
		.slice(0, 3);

	return {
		total: jobs.length,
		active,
		paused,
		failing,
		healthyActive,
		totalRuns,
		healthScore,
		statusTone,
		statusText,
		alerts,
		topRoutes,
		routes
	};
}

export function buildCronTriagePrompt(alerts: CronRouteBadge[]): string {
	if (!alerts.length) return '';
	const lines = alerts.map((a, i) => {
		const err = a.errorText ? `（上次报错：${a.errorText}）` : '（上次运行异常）';
		return `${i + 1}. 定时任务「${a.name}」(id: ${a.id})${err}`;
	});
	return `请帮我排查以下 ${alerts.length} 个最近运行出错的 Hermes 定时任务，先只读查日志定位根因并给出修复建议：\n${lines.join('\n')}`;
}

export interface NextLaunchInfo {
	id: string;
	name: string;
	atMs: number;
	inMinutes: number;
	label: string;
}

/** Find the earliest upcoming scheduled run across active jobs. */
export function nextCronLaunch(
	jobs: readonly CronJobLike[],
	nowMs = Date.now()
): NextLaunchInfo | null {
	let best: { id: string; name: string; atMs: number } | null = null;
	for (const job of jobs ?? []) {
		if (!isJobActive(job) || !job.next_run_at) continue;
		const atMs = Date.parse(job.next_run_at);
		if (!Number.isFinite(atMs) || atMs < nowMs - 60_000) continue;
		if (!best || atMs < best.atMs) {
			best = {
				id: job.id,
				name: (job.name || job.id || '未命名定时任务').trim(),
				atMs
			};
		}
	}
	if (!best) return null;
	const diffMin = Math.max(0, Math.round((best.atMs - nowMs) / 60_000));
	let label: string;
	if (diffMin < 1) {
		label = '即将起飞';
	} else if (diffMin < 60) {
		label = `${diffMin} 分钟后`;
	} else if (diffMin < 1440) {
		const h = Math.floor(diffMin / 60);
		const m = diffMin % 60;
		label = m > 0 ? `${h} 小时 ${m} 分后` : `${h} 小时后`;
	} else {
		label = `${Math.round(diffMin / 1440)} 天后`;
	}
	return { ...best, inMinutes: diffMin, label };
}

export interface CronTierCounts {
	star: number;
	gold: number;
	silver: number;
	bronze: number;
}

/** Count healthy route reliability tiers across the fleet. */
export function cronTierCounts(fleet: CronFleetSummary): CronTierCounts {
	const out: CronTierCounts = { star: 0, gold: 0, silver: 0, bronze: 0 };
	for (const route of Object.values(fleet.routes)) {
		if (route.failing) continue;
		out[route.tier] += 1;
	}
	return out;
}
