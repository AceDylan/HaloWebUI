/** 战绩: how an executor did at a kind of work, from the plugin's own boards (track_record.py). Only
 * told beside the choice; nothing is picked or ranked by it. */
import { readable, type Readable } from 'svelte/store';
import { getTeamRecords, type TeamPlan, type TeamPlanMember, type TeamRecord, type TeamRecords } from '$lib/apis/teams';

const KEEP = 5 * 60 * 1000;
let kept: { token: string; at: number; loading: Promise<TeamRecords | null> } | null = null;

/** null: a plugin from before it, or Hermes cannot be asked. The line is then not there at all. */
export function loadRecords(): Promise<TeamRecords | null> {
	const token = typeof localStorage === 'undefined' ? '' : (localStorage.token ?? '');
	if (!kept || kept.token !== token || Date.now() - kept.at > KEEP) {
		const loading = (async () => {
			try {
				const found = await getTeamRecords(token);
				return Array.isArray(found?.records) ? found : null;
			} catch {
				return null;
			}
		})();
		kept = { token, at: Date.now(), loading };
	}
	return kept.loading;
}
export const forgetRecords = () => (kept = null);

/** What the page shows, as it arrives: several lines share one request. */
export const teamRecords = (): Readable<TeamRecords | null> =>
	readable<TeamRecords | null>(null, (set) => {
		let gone = false;
		void loadRecords().then((found) => !gone && set(found));
		return () => (gone = true);
	});

/** What a member's work counts as: its first /work step, else its kind. */
export const groupOf = (member: TeamPlanMember, plan: Pick<TeamPlan, 'tasks'> | null | undefined): string => {
	const step = plan?.tasks?.find((t) => t.member === member.name && (t as { step?: string }).step) as { step?: string } | undefined;
	if (step?.step) return `step:${step.step}`;
	return member.kind && member.kind !== 'image' ? `kind:${member.kind}` : '';
};

export const recordOf = (records: TeamRecords | null, executor: string, group: string): TeamRecord | null =>
	records?.records.find((r) => r.executor === executor && r.group === group) ?? null;

export const spentText = (seconds: number): string => {
	const minutes = Math.max(1, Math.round(seconds / 60));
	return minutes < 90 ? `${minutes} 分钟` : `${(minutes / 60).toFixed(1).replace(/\.0$/, '')} 小时`;
};

/** 「最近 12 次，一次过审 9 次，通常 18 分钟」; with too few, no figures that would mislead. */
export const recordLine = (record: TeamRecord | null, min: number): string => {
	if (!record?.runs) return '这类活还没做过';
	if (record.runs < min) return `还没几场（${record.runs} 次）`;
	return [
		`最近 ${record.runs} 次`,
		record.judged >= min
			? `一次过审 ${record.first_pass} 次${record.judged < record.runs ? `（审过 ${record.judged} 次）` : ''}`
			: `一遍做完 ${record.clean} 次`,
		record.median ? `通常 ${spentText(record.median)}` : ''
	]
		.filter(Boolean)
		.join('，');
};
