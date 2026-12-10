import type { HermesJob, HermesJobFields } from '$lib/apis/hermes';
import { buildSchedule, scheduleFormOf, type ScheduleForm } from '$lib/utils/schedule-text';

export const fieldNames = {
	name: '名称',
	prompt: '任务内容',
	schedule: '运行时间',
	deliver: '发送位置',
	skills: '技能',
	repeat: '次数'
};
export type Field = keyof typeof fieldNames;
const keys = (fields: Partial<HermesJobFields>) => Object.keys(fields) as Field[];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function builtSchedule(form: ScheduleForm) {
	const built = buildSchedule(form);
	return 'schedule' in built ? built.schedule.trim().replace(/\s+/g, ' ') : null;
}

function savedFields(job: HermesJob) {
	return {
		name: job.name.trim(),
		prompt: (job.prompt ?? '').trim(),
		deliver: job.deliver || 'local',
		skills: job.skills ?? [],
		repeat: job.repeat?.times ?? null,
		schedule: builtSchedule(scheduleFormOf(job.schedule))
	};
}

export function changedFields(
	original: HermesJob,
	desired: Partial<HermesJobFields>
): Partial<HermesJobFields> {
	const prior = savedFields(original);
	return Object.fromEntries(
		keys(desired)
			.filter((k) => !same(prior[k], desired[k]))
			.map((k) => [k, desired[k]])
	);
}

// Compare the actual stored time, including one-shot seconds not shown by the minute-granular
// picker. A preflight read is best-effort, not an atomic compare-and-swap on the upstream.
function storedTime(job: HermesJob) {
	const s = job.schedule;
	if (s?.kind === 'once') {
		const ms = Date.parse(s.run_at ?? '');
		return Number.isFinite(ms) ? ['once', ms] : ['once', s.run_at];
	}
	if (s?.kind === 'interval') return ['interval', s.minutes];
	if (s?.kind === 'cron') return ['cron', s.expr?.trim().replace(/\s+/g, ' ')];
	return [s?.kind, s?.display];
}

export function preflightChanges(
	original: HermesJob,
	latest: HermesJob,
	changed: Partial<HermesJobFields>
) {
	const old = savedFields(original),
		now = savedFields(latest);
	const conflicts: Field[] = [];
	const patch = Object.fromEntries(
		keys(changed)
			.filter((k) => {
				if (k === 'schedule') {
					if (!same(storedTime(original), storedTime(latest))) {
						conflicts.push(k);
						return false;
					}
				} else {
					if (same(changed[k], now[k])) return false;
					if (!same(now[k], old[k])) {
						conflicts.push(k);
						return false;
					}
					if ((k === 'skills' || k === 'prompt') && !!original.no_agent !== !!latest.no_agent) {
						conflicts.push(k);
						return false;
					}
				}
				return true;
			})
			.map((k) => [k, changed[k]])
	);
	return { patch, conflicts };
}
