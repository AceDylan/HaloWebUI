import { describe, expect, it } from 'vitest';
import type { Team } from '$lib/apis/teams';
import { launchSummary, readLaunch, saveLaunch, startersFrom } from './launch';

const store = () => {
	const data = new Map<string, string>();
	return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
};
const base = { workflow: 'auto', workPreset: '', deliveryPolicy: 'auto', autoStart: false, project: '' } as const;
const team = (over: Partial<Team>): Team => ({ id: 't', title: '标题', goal: '写周报', status: 'running', phase: 'completed', ...over }) as Team;

describe('launchSummary', () => {
	it('says the usual four, then only what is not usual', () => {
		expect(launchSummary({ ...base })).toEqual(['自由协作', '自动识别项目', '有改动自动发布', '计划先等我批准']);
		expect(
			launchSummary({ ...base, workflow: 'work', workPreset: 'deep', deliveryPolicy: 'manual', project: 'Hub', leadModel: 'gpt-x', vaultMode: 'off', engines: ['Codex'] })
		).toEqual(['工作流 · 深度多模型', 'Hub', '改完等我发布', '直接开始', '负责人 gpt-x', '不用笔记库', '指定 Codex']);
	});
	it('several repositories release together', () => {
		expect(launchSummary({ ...base, project: 'many', repos: 0 })).toEqual(['自由协作', '多个仓库', '验收后等我发布']);
		expect(launchSummary({ ...base, project: 'many', repos: 3, autoRelease: true })[1]).toBe('3 个仓库');
	});
});

describe('readLaunch', () => {
	it('keeps what was picked per account, and nothing that does not fit together', () => {
		const s = store();
		saveLaunch(s, { workflow: 'work', workPreset: 'fast', deliveryPolicy: 'manual', leadModel: 'gpt-x' }, 'u1');
		expect(readLaunch(s, 'u1')).toEqual({ workflow: 'work', workPreset: 'fast', deliveryPolicy: 'manual', leadModel: 'gpt-x' });
		expect(readLaunch(s, 'u2')).toEqual({ workflow: 'auto', workPreset: '', deliveryPolicy: 'auto', leadModel: '' });
		s.setItem('halo.teams.launch:u1', JSON.stringify({ workflow: 'work', workPreset: 'deep', deliveryPolicy: 'analysis' }));
		expect(readLaunch(s, 'u1')).toMatchObject({ workflow: 'auto', workPreset: '', deliveryPolicy: 'analysis' });
		s.setItem('halo.teams.launch:u1', '{broken');
		expect(readLaunch(s, 'u1').deliveryPolicy).toBe('auto');
		expect(readLaunch(null).workflow).toBe('auto');
	});
});

describe('startersFrom', () => {
	it('is general for a new account and never names a path to fill in', () => {
		const tiles = startersFrom([], []);
		expect(tiles).toHaveLength(3);
		expect(tiles.some((t) => /项目路径|\{|\}/.test(t.text))).toBe(false);
	});
	it('leaves out schedules, parts of a group, unfinished ones and long hand-overs', () => {
		const tiles = startersFrom(
			[team({ goal: '定时的', scheduled: true }), team({ goal: '一部分', group: { id: 'g', key: 'k' } }), team({ goal: '没做完', phase: 'stopped' }), team({ goal: 'x'.repeat(500) }), team({ goal: '真的' })],
			[]
		);
		expect(tiles.filter((t) => t.team).map((t) => t.team!.goal)).toEqual(['真的']);
	});
});
