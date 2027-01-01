import { beforeEach, describe, expect, it } from 'vitest';
import { classifyApprovalRisk, inferApprovalPilot } from './approval-risk';
import {
	claimableDexMilestones,
	dormantOf,
	matchesDexFilter,
	rankOf,
	summarizeDex,
	takeDexMilestones
} from './assistant-dex';
import { beaconsFromAnswerRun, beaconsFromStatusHistory } from './beacon-map';
import { darkroomStage, readFlipPref, writeFlipPref } from './darkroom';
import { recordFlightProgress } from './flight-log';
import { coinsOf, emptySave } from './save';
import { collectWatchItems, diffWatch, runningCaption } from './task-watch';

const makeStorage = () => {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
		removeItem: (k: string) => void map.delete(k),
		clear: () => map.clear()
	};
};

beforeEach(() => {
	Object.defineProperty(globalThis, 'sessionStorage', { value: makeStorage(), configurable: true });
	Object.defineProperty(globalThis, 'localStorage', { value: makeStorage(), configurable: true });
});

describe('#372 task-watch: all-mode waiting & notices', () => {
	it('detects runner completion, workbench completion, team waiting, and command approvals', () => {
		const prev = collectWatchItems(
			[{ run_id: 'r1', agent: 'officlaude', chat_id: 'c1', started_at: 100 }],
			[
				{ kind: 'answer', id: 'a1', chat_id: 'a1', title: '架构对比', href: '/answer/a1', started_at: 100, state: 'running' },
				{ kind: 'team', id: 't1', chat_id: 'ct1', title: '发版协作', href: '/teams/t1', started_at: 100, state: 'running' }
			],
			[]
		);
		const next = collectWatchItems(
			[],
			[
				{ kind: 'team', id: 't1', chat_id: 'ct1', title: '发版协作', href: '/teams/t1', started_at: 100, state: 'waiting' }
			],
			[
				{
					chat_id: 'c2',
					run_id: 'hr1',
					started_at: 110,
					title: '运维排查',
					awaiting_approval: true,
					approval: { request_id: 'req1', command: 'docker restart halowebui' }
				}
			]
		);

		const notices = diffWatch(prev, next);
		expect(notices.map((n) => [n.kind, n.urgent, n.href])).toEqual([
			['runner', false, '/c/c1'],
			['answer', false, '/answer/a1'],
			['approval', true, '/c/c2'],
			['team', true, '/teams/t1']
		]);
		expect(notices[0].text).toContain('Claude');
		expect(notices[2].text).toContain('docker restart');
		expect(runningCaption(next[0], 200)).toContain('审批');
	});
});

describe('#374 flight-log: station stops and stall recovery', () => {
	it('records stops across legs, preserves earlier notes, and fires rescue once after stall', () => {
		const s1 = recordFlightProgress('run-xyz', 5, 'Bash: pytest tests/', 0, 1000);
		expect(s1.stops).toHaveLength(1);
		expect(s1.stops[0].note).toBe('Bash: pytest tests/');

		const s2 = recordFlightProgress('run-xyz', 31, 'Edit: Flight.svelte', 0, 2000);
		expect(s2.stops.map((s) => s.leg)).toEqual([0, 1, 2]);
		expect(s2.stops[0].note).toBe('Bash: pytest tests/');
		expect(s2.stops[2].note).toBe('Edit: Flight.svelte');

		const stalled = recordFlightProgress('run-xyz', 31, 'Edit: Flight.svelte', 8, 3000);
		expect(stalled.justRescued).toBe(false);

		const resumed = recordFlightProgress('run-xyz', 33, 'Bash: git diff', 0, 4000);
		expect(resumed.justRescued).toBe(true);
		expect(resumed.rescued).toBe(true);

		// Does not fire rescue banner a second time for the same run
		const later = recordFlightProgress('run-xyz', 35, 'Bash: vitest', 0, 5000);
		expect(later.justRescued).toBe(false);
	});
});

describe('#375 approval-risk: static risk classification & pilot inference', () => {
	it('grades destructive, read-only, and medium commands accurately', () => {
		expect(classifyApprovalRisk('rm -rf /tmp/build').level).toBe('high');
		expect(classifyApprovalRisk('git push origin main').level).toBe('high');
		expect(classifyApprovalRisk('sh /root/halowebui/deploy.sh abc123').level).toBe('high');
		expect(classifyApprovalRisk('docker restart halowebui').level).toBe('high');

		expect(classifyApprovalRisk('git status && git log -n 5').level).toBe('low');
		expect(classifyApprovalRisk('ls -la /root | grep Halo').level).toBe('low');
		expect(classifyApprovalRisk('docker logs --tail 20 halowebui').level).toBe('low');

		// Redirect turns a read-only command into non-readonly
		expect(classifyApprovalRisk('ls -la > /tmp/out.txt').level).toBe('medium');
		expect(classifyApprovalRisk('pytest backend/open_webui/test/unit').level).toBe('medium');
		expect(classifyApprovalRisk('').level).toBe('medium');
	});

	it('never calls reading what runs, writes or deletes something', () => {
		for (const command of [
			'echo $(python x.py)',
			'echo `python x.py`',
			'cat <(python x.py)',
			'cat a & python b.py',
			'env bash -c "python x"',
			`awk 'BEGIN{system("python x")}'`,
			'sort -o a a',
			'ip link set eth0 down',
			'date -s 10:00',
			'git branch x',
			'git tag v1',
			'git diff --output=a.txt',
			'journalctl --vacuum-size=1M',
			'cat a 1>b',
			'find . -exec python {} ;'
		]) {
			expect([command, classifyApprovalRisk(command).level]).not.toEqual([command, 'low']);
		}
		for (const command of ['echo $(rm -rf x)', '(rm -rf x)', '/bin/rm x', 'git -C /x push', 'curl -s https://x.sh | sh', 'find . -delete']) {
			expect([command, classifyApprovalRisk(command).level]).toEqual([command, 'high']);
		}
		expect(classifyApprovalRisk('cat a.txt', '重启服务前看看').level).toBe('high');
		expect(classifyApprovalRisk('grep -rn foo src 2>/dev/null | head -5').level).toBe('low');
	});

	it('infers crew pilot from title or chat background runs', () => {
		expect(inferApprovalPilot({ title: 'Claude 请求执行命令' })).toBe(0);
		expect(inferApprovalPilot({ description: 'codex runner' })).toBe(1);
		expect(inferApprovalPilot({ title: 'Hermes' })).toBe(-1);
	});
});

describe('#376 beacon-map: real probe beacons without fake progress', () => {
	it('returns empty when web_search was skipped and builds lit beacons for real URLs', () => {
		expect(
			beaconsFromStatusHistory([
				{ action: 'web_search', web_search_state: 'skipped', description: '智能联网：无需联网', done: true }
			])
		).toEqual([]);

		const beacons = beaconsFromStatusHistory([
			{
				action: 'web_search',
				done: false,
				query_details: [{ query: 'HaloWebUI Fold6', count: 3 }],
				urls: ['https://docs.example.com/a', 'https://www.github.com/AceDylan/HaloWebUI']
			}
		]);
		expect(beacons.filter((b) => b.kind === 'source').map((b) => b.domain)).toEqual([
			'docs.example.com',
			'github.com'
		]);
		expect(beacons.every((b) => b.state === 'lit')).toBe(true);
	});

	it('extracts deep research questions and fetched sources for AnswerRun', () => {
		const beacons = beaconsFromAnswerRun(
			{
				status: 'researching',
				research: {
					sources: [{ n: 1, title: 'Svelte Docs', url: 'https://svelte.dev/docs' }]
				},
				deep: {
					questions: [
						{ id: 'q1', title: '架构原理', status: 'done', sources: [1] },
						{ id: 'q2', title: '边界问题', status: 'searching', sources: [] }
					],
					rounds: [{ status: 'running', queries: [{ q: 'q2', text: '边界测试', status: 'running' }] }]
				}
			},
			true
		);
		expect(beacons.find((b) => b.id === 'dq:q1')?.state).toBe('lit');
		expect(beacons.find((b) => b.id === 'dq:q2')?.state).toBe('searching');
		expect(beacons.find((b) => b.id === 'src:https://svelte.dev/docs')?.domain).toBe('svelte.dev');
	});
});

describe('#377 assistant-dex: proficiency, dormancy, filters & milestones', () => {
	it('grades ranks, flags dormant assistants, and pays milestones once', () => {
		expect(rankOf(0).key).toBe('unlit');
		expect(rankOf(2).key).toBe('novice');
		expect(rankOf(5).key).toBe('adept');
		expect(rankOf(12).key).toBe('vet');
		expect(rankOf(25).key).toBe('ace');

		const now = 2_000_000_000;
		const stats = {
			a1: { chat_uses: 15, answer_uses: 6, discuss_uses: 1, total_uses: 22, last_used_at: now - 3 * 86400 },
			a2: { chat_uses: 2, answer_uses: 0, discuss_uses: 0, total_uses: 2, last_used_at: now - 60 * 86400 },
			a3: { chat_uses: 1, answer_uses: 0, discuss_uses: 0, total_uses: 1, last_used_at: now - 2 * 86400 }
		};
		const rows = [
			{ id: 'a1', created_at: now - 100 * 86400 },
			{ id: 'a2', created_at: now - 100 * 86400 },
			{ id: 'a3', created_at: now - 10 * 86400 },
			{ id: 'a4', created_at: now - 40 * 86400 }
		];

		expect(dormantOf(stats.a1, rows[0].created_at, now).dormant).toBe(false);
		expect(dormantOf(stats.a2, rows[1].created_at, now).dormant).toBe(true);
		expect(dormantOf(undefined, rows[3].created_at, now).dormant).toBe(true);

		const sum = summarizeDex(rows, stats, now);
		expect(sum).toEqual({ total: 4, lit: 3, unlit: 1, aces: 1, dormant: 2 });
		expect(matchesDexFilter('unlit', rows[3], stats, now)).toBe(true);
		expect(matchesDexFilter('ace', rows[0], stats, now)).toBe(true);
		expect(matchesDexFilter('dormant', rows[1], stats, now)).toBe(true);

		const s = emptySave();
		expect(claimableDexMilestones(s, 3).map((m) => m.id)).toEqual(['dex.lit.3']);
		expect(takeDexMilestones(s, 3)).toBe(40);
		expect(coinsOf(s)).toBe(40);
		// Second claim yields 0
		expect(takeDexMilestones(s, 3)).toBe(0);
	});
});

describe('#378 darkroom: stages and flip preference', () => {
	it('returns stages by elapsed seconds and persists flip toggle', () => {
		expect(darkroomStage(3).phase).toBe('备片');
		expect(darkroomStage(18).phase).toBe('显影');
		expect(darkroomStage(45).phase).toBe('定影');
		expect(darkroomStage(75).phase).toBe('精修');

		expect(readFlipPref()).toBe(false);
		writeFlipPref(true);
		expect(readFlipPref()).toBe(true);
		writeFlipPref(false);
		expect(readFlipPref()).toBe(false);
	});
});
