// A Hermes cron job's recent runs (cron/executions.db) for the expanded card on 定时任务:
// what each status means in words, how long a run took, and a one-line tally.
import type { HermesJobExecution } from '$lib/apis/hermes';

export type RunTone = 'ok' | 'failed' | 'running' | 'unknown';

const STATUS: Record<string, { label: string; tone: RunTone }> = {
	completed: { label: '成功', tone: 'ok' },
	failed: { label: '失败', tone: 'failed' },
	running: { label: '运行中', tone: 'running' },
	claimed: { label: '排队中', tone: 'running' },
	unknown: { label: '结果不明', tone: 'unknown' }
};

const DELIVERY: Record<string, string> = {
	delivered: '已送达',
	suppressed: '未发送（无新内容）',
	failed: '发送失败',
	pending: '待发送',
	local: '只存本地'
};

export const runStatus = (status: string) => STATUS[status] ?? STATUS.unknown;

export const runDelivery = (delivery: string | null) =>
	delivery ? (DELIVERY[delivery] ?? delivery) : '';

const ms = (value: string | null) => {
	const t = value ? Date.parse(value) : NaN;
	return Number.isNaN(t) ? null : t;
};

/** When the run happened: its start, else when it was picked up, else the slot it was for. */
export const runTime = (run: HermesJobExecution) =>
	ms(run.started_at) ?? ms(run.claimed_at) ?? ms(run.scheduled_at);

/** "3 秒" / "2 分 5 秒" / "1 小时 4 分"; '' when not finished or unknown. */
export const runDuration = (run: HermesJobExecution) => {
	const start = ms(run.started_at) ?? ms(run.claimed_at);
	const end = ms(run.finished_at);
	if (start === null || end === null || end < start) return '';
	const s = Math.round((end - start) / 1000);
	if (s < 60) return `${s} 秒`;
	const m = Math.floor(s / 60);
	if (m < 60) return s % 60 ? `${m} 分 ${s % 60} 秒` : `${m} 分`;
	return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
};

/** "最近 20 次：成功 18 · 失败 2" */
export const runsTally = (runs: HermesJobExecution[]) => {
	const count: Record<RunTone, number> = { ok: 0, failed: 0, running: 0, unknown: 0 };
	for (const run of runs) count[runStatus(run.status).tone] += 1;
	const parts = [
		count.ok && `成功 ${count.ok}`,
		count.failed && `失败 ${count.failed}`,
		count.running && `进行中 ${count.running}`,
		count.unknown && `不明 ${count.unknown}`
	].filter(Boolean);
	return { ...count, text: `最近 ${runs.length} 次：${parts.join(' · ')}` };
};
