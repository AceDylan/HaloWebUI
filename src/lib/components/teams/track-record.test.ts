import { describe, expect, it } from 'vitest';
import type { TeamPlanMember, TeamRecord } from '$lib/apis/teams';
import { groupOf, recordLine, spentText } from './track-record';

const record = (over: Partial<TeamRecord>): TeamRecord => ({
	executor: 'codex', group: 'step:dev', label: '后端开发', runs: 12, judged: 12, first_pass: 9, clean: 11, median: 1080, items: [], ...over
});

describe('战绩', () => {
	it('gives no figures before there are enough', () => {
		expect(recordLine(null, 8)).toBe('这类活还没做过');
		expect(recordLine(record({ runs: 7 }), 8)).toBe('还没几场（7 次）');
		expect(recordLine(record({}), 8)).toBe('最近 12 次，一次过审 9 次，通常 18 分钟');
	});
	it('says first passes only of enough judged ones, else how many were done in one go', () => {
		expect(recordLine(record({ judged: 9, first_pass: 7 }), 8)).toContain('一次过审 7 次（审过 9 次）');
		expect(recordLine(record({ judged: 3, first_pass: 3 }), 8)).toBe('最近 12 次，一遍做完 11 次，通常 18 分钟');
		expect(recordLine(record({ median: null }), 8)).toBe('最近 12 次，一次过审 9 次');
		expect([spentText(20), spentText(5400), spentText(7200)]).toEqual(['1 分钟', '1.5 小时', '2 小时']);
	});
	it('counts a member by its first /work step, else by its kind', () => {
		const member = { name: 'dev', kind: 'code' } as TeamPlanMember;
		const task = { key: 'T1', title: '', description: '', member: 'dev', depends_on: [] };
		expect(groupOf(member, { tasks: [{ ...task, step: 'dev' } as never, { ...task, step: 'fix' } as never] })).toBe('step:dev');
		expect(groupOf(member, { tasks: [task] })).toBe('kind:code');
		expect(groupOf({ ...member, kind: 'image' } as unknown as TeamPlanMember, { tasks: [task] })).toBe('');
	});
});
