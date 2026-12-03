/**
 * 我的协作 (the 协作台 list): the pure functions behind a row — which day group it falls in (今天 /
 * 昨天 / 本周 / 更早), when it was, and its one line of read-outs. No Svelte; unit-tested in
 * listing.test.ts.
 */
export type DayGroup = 'today' | 'yesterday' | 'week' | 'earlier';

export const DAY_GROUP_LABEL: Record<DayGroup, string> = {
	today: '今天',
	yesterday: '昨天',
	week: '本周',
	earlier: '更早'
};

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000;

/** The group a moment (epoch seconds) falls in, seen at `now`: the week starts on Monday. */
export const dayGroupOf = (ts: number, now: number): DayGroup => {
	const today = new Date(now * 1000);
	const t0 = startOfDay(today);
	if (ts >= t0) return 'today';
	const yesterday = new Date(today);
	yesterday.setDate(today.getDate() - 1);
	if (ts >= startOfDay(yesterday)) return 'yesterday';
	const monday = new Date(today);
	monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
	if (ts >= startOfDay(monday)) return 'week';
	return 'earlier';
};

/**
 * The rows in day groups, in the list's own order (newest first): only the groups that have rows,
 * always 今天 → 昨天 → 本周 → 更早. `at` picks the moment a row is filed under (the list sorts by
 * the last change).
 */
export const dayGroups = <T>(rows: T[], at: (row: T) => number, now: number): { key: DayGroup; label: string; rows: T[] }[] => {
	const by = new Map<DayGroup, T[]>();
	for (const row of rows) {
		const g = dayGroupOf(at(row), now);
		by.set(g, [...(by.get(g) ?? []), row]);
	}
	return (['today', 'yesterday', 'week', 'earlier'] as DayGroup[])
		.filter((g) => by.has(g))
		.map((g) => ({ key: g, label: DAY_GROUP_LABEL[g], rows: by.get(g) ?? [] }));
};

const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/**
 * When, as a row under its group says it (the group already says the day): 今天 「12 分钟前」 or
 * 「14:52」, 昨天 「14:52」, 本周 「周三 14:52」, 更早 「11月27日」 (another year 「2025/11/27」).
 */
export const rowWhen = (ts: number, now: number): string => {
	if (!ts) return '';
	const d = new Date(ts * 1000);
	const g = dayGroupOf(ts, now);
	const ago = Math.max(0, now - ts);
	if (g === 'today') return ago < 60 ? '刚刚' : ago < 3600 ? `${Math.floor(ago / 60)} 分钟前` : hm(d);
	if (g === 'yesterday') return hm(d);
	if (g === 'week') return `${WEEKDAY[d.getDay()]} ${hm(d)}`;
	return d.getFullYear() === new Date(now * 1000).getFullYear()
		? `${d.getMonth() + 1}月${d.getDate()}日`
		: `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
};

/** A row's workflow tag: 「/work 默认|深度|快速」 for a /work team, the pipeline's name for the
 *  older workflows, nothing for 自由协作. */
export const workflowTag = (workflow?: string | null, preset?: string | null): string => {
	if (workflow === 'work') return `/work ${preset === 'deep' ? '深度' : preset === 'fast' ? '快速' : '默认'}`;
	if (workflow === 'dev_pipeline') return '多模型研发';
	if (workflow === 'dev_lite') return '快速研发';
	return '';
};

/** 「用时 51 分」: whole minutes (or seconds under one), for a row's read-out. */
export const tookText = (seconds: number): string => {
	const s = Math.max(0, Math.round(seconds));
	if (s < 60) return `用时 ${s} 秒`;
	const m = Math.round(s / 60);
	if (m < 60) return `用时 ${m} 分`;
	const h = Math.floor(m / 60);
	return `用时 ${h} 小时${m % 60 ? ` ${m % 60} 分` : ''}`;
};

const ORIGIN: Record<string, string> = { telegram: 'Telegram', qqbot: 'QQ' };

export type RowFacts = {
	when: string;
	/** the workflow tag (its own coloured chip in the line) */
	tag: string;
	/** the rest of the line, in order: members, tasks, time taken, where it was started */
	facts: string[];
	origin: string;
};

/**
 * A finished (or ended) row's read-outs, in one line: 「昨天 14:52 · /work 快速 · 3 成员 · 3 任务 ·
 * 用时 51 分 · Telegram」 — each part only when the record has it (the time taken needs both when
 * it was approved and when it finished).
 */
export const rowFacts = (
	team: {
		updated_at: number;
		workflow?: string | null;
		work_preset?: string | null;
		member_count?: number;
		task_count?: number;
		approved_at?: number | null;
		finished_at?: number | null;
		origin?: string | null;
	},
	now: number
): RowFacts => ({
	when: rowWhen(team.updated_at, now),
	tag: workflowTag(team.workflow, team.work_preset),
	facts: [
		team.member_count ? `${team.member_count} 成员` : '',
		team.task_count ? `${team.task_count} 任务` : '',
		team.approved_at && team.finished_at && team.finished_at > team.approved_at
			? tookText(team.finished_at - team.approved_at)
			: ''
	].filter(Boolean),
	origin: ORIGIN[team.origin ?? ''] ?? ''
});
