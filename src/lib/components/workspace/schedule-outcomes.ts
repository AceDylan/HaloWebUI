import type { HermesJob } from '$lib/apis/hermes';
import type { Team } from '$lib/apis/teams';

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

type Outcome = 'ok' | 'failed' | 'unknown';
const executionOf = (status?: string | null): Outcome => {
	if (status === 'ok' || status === 'completed' || status === 'success') return 'ok';
	if (status === 'error' || status === 'failed') return 'failed';
	return 'unknown';
};

/** Latest execution can already be the *next* run. Do not mix its live receipt with last-run fields. */
export function scheduleOutcomes(job: HermesJob) {
	const latest = job.latest_execution;
	const latestState = executionOf(latest?.status);
	const settled = latest && (latestState !== 'unknown' || latest.finished_at) ? latest : null;
	const deliveryError = text(job.last_delivery_error);
	const receipt = text(settled?.delivery_outcome).toLowerCase();
	const executionError = text(settled?.error) || text(job.last_error);
	const prior = executionOf(job.last_status);
	const execution: Outcome = latestState !== 'unknown' ? latestState
		: executionError ? 'failed'
		// A combined error with only a delivery error is not evidence that the job itself failed.
		: prior === 'failed' && deliveryError ? 'unknown' : prior;
	const delivery = deliveryError || receipt === 'failed' || receipt === 'error' ? 'failed'
		: receipt === 'delivered' ? 'delivered'
		: (!job.deliver || job.deliver === 'local') ? 'local' : 'unknown';
	const lastAt = job.last_run_at || settled?.finished_at || null;
	const hasHistory = !!(lastAt || job.last_status || executionError || deliveryError || settled);
	return {
		lastAt, hasHistory, execution, executionError, delivery, deliveryError,
		executionLabel: { ok: '执行成功', failed: '执行失败', unknown: '执行状态未报告' }[execution],
		deliveryLabel: { failed: '投递失败', delivered: '已送达', local: '仅本地，不外发', unknown: '未收到投递回执' }[delivery]
	};
}

const TEAM_STATES: Record<string, string> = {
	planning: '规划中', plan_failed: '规划失败', plan_ready: '等你批准', starting: '启动待确认',
	start_failed: '启动失败', running: '进行中', attention: '需要处理', paused: '已暂停',
	completed: '已完成', done: '已完成', cancelled: '已取消', stopped: '已停止'
};

export function teamRunState(team: Pick<Team, 'status' | 'phase'>) {
	return (team.status === 'running' && team.phase && TEAM_STATES[team.phase]) ||
		TEAM_STATES[team.status] || '状态未确认';
}
