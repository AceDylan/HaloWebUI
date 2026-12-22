// 协作台 变更: a project team's branch, commits per task, files with +/−, a file's diff on demand,
// and merge / push only as the user's own clicks (and only once the team is over).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getTeamChanges: vi.fn(),
	getTeamChangeDiff: vi.fn(),
	mergeTeamChanges: vi.fn(),
	pushTeamChanges: vi.fn(),
	discardTeamChanges: vi.fn(),
	deployTeamChanges: vi.fn(),
	setTeamAutoDeploy: vi.fn(),
	rollbackTeamChanges: vi.fn()
}));
vi.mock('$lib/apis/teams', () => api);
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CHANGES = {
	project: {
		path: '/root/myapp',
		name: 'myapp',
		base_branch: 'main',
		base_sha: 'abcdef1234567890',
		branch: 'halo/halo-1234',
		pushed: null
	},
	available: true,
	commits: [
		{
			sha: 'b'.repeat(40),
			subject: '[T2 · frontend-dev] 写页面',
			author: 'Halo Team',
			at: 1790900100,
			task_key: 'T2',
			member: 'frontend-dev'
		},
		{
			sha: 'a'.repeat(40),
			subject: '[T1 · backend-dev] 写接口',
			author: 'Halo Team',
			at: 1790900000,
			task_key: 'T1',
			member: 'backend-dev'
		}
	],
	files: [
		{ path: 'app.py', added: 3, removed: 1, binary: false },
		{ path: 'api.md', added: 10, removed: 0, binary: false }
	],
	pending: [],
	added: 13,
	removed: 1,
	base_moved: 0,
	merged: false
};

let app: any;
let target: any;

const mount = async (props: Record<string, unknown>) => {
	const { writable } = await import('svelte/store');
	const { default: ChangesView } = await import('./ChangesView.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new ChangesView({
		target,
		props,
		context: new Map([['i18n', writable({ t: (s: string) => s })]])
	});
	await sleep(10);
	return app;
};

beforeEach(() => {
	(globalThis as any).localStorage.token = 'tok';
	for (const fn of Object.values(api)) fn.mockReset();
	api.getTeamChanges.mockResolvedValue(CHANGES);
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
});

describe('ChangesView', () => {
	it('shows the branch, commits per task and files, and opens a diff on click', async () => {
		api.getTeamChangeDiff.mockResolvedValue({
			path: 'app.py',
			diff: "@@ -1 +1 @@\n-print('v1')\n+print('v2')"
		});
		await mount({ teamId: 'team-1', phase: 'completed' });
		expect(api.getTeamChanges).toHaveBeenCalledWith('tok', 'team-1');
		expect(target.textContent).toContain('halo/halo-1234');
		expect(target.querySelector('[data-changes-stats]').textContent).toContain('+13');
		const commits = Array.from(target.querySelectorAll('[data-changes-commits] li')) as any[];
		expect(commits.map((li) => li.textContent.replace(/\s+/g, ' ').trim().slice(0, 9))).toEqual([
			'T2 写页面 fr',
			'T1 写接口 ba'
		]);
		target.querySelector('[data-changes-file="app.py"]').click();
		await sleep(10);
		expect(api.getTeamChangeDiff).toHaveBeenCalledWith('tok', 'team-1', 'app.py');
		const lines = Array.from(target.querySelectorAll('[data-changes-diff] div')) as any[];
		expect(lines.map((d) => d.textContent)).toEqual([
			'@@ -1 +1 @@',
			"-print('v1')",
			"+print('v2')"
		]);
		expect(lines[2].className).toContain('emerald');
	});

	it('the refresh button rereads expanded files even when numstat stays the same', async () => {
		api.getTeamChangeDiff.mockResolvedValueOnce({ diff: '+first' }).mockResolvedValue({ diff: '+second' });
		await mount({ teamId: 'team-1', phase: 'completed' });
		target.querySelector('[data-changes-file="app.py"]').click();
		await sleep(0);
		target.querySelector('[data-changes-refresh]').click();
		await sleep(0);
		expect(target.querySelector('[data-changes-diff]').textContent).toBe('+second');
		expect(api.getTeamChangeDiff.mock.calls).toEqual([
			['tok', 'team-1', 'app.py'],
			['tok', 'team-1', 'app.py']
		]);
	});

	it('stages a fresh diff while reading and stops polling in a hidden tab', async () => {
		api.getTeamChangeDiff.mockResolvedValue({ diff: '+old' });
		await mount({ teamId: 'team-1', phase: 'completed' });
		target.querySelector('[data-changes-file="app.py"]').click();
		await sleep(0);
		const visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
		const setVisible = (state: 'visible' | 'hidden') => {
			Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
			document.dispatchEvent(new (window as any).Event('visibilitychange'));
		};
		vi.useFakeTimers();
		try {
			app.$set({ phase: 'running' });
			await vi.advanceTimersByTimeAsync(0);
			api.getTeamChangeDiff.mockResolvedValue({ diff: '+new' });
			await vi.advanceTimersByTimeAsync(20000);
			expect(target.querySelector('[data-changes-diff]').textContent).toBe('+old');
			target.querySelector('[data-changes-new-diff]').click();
			await vi.advanceTimersByTimeAsync(0);
			expect(target.querySelector('[data-changes-diff]').textContent).toBe('+new');
			setVisible('hidden');
			const count = api.getTeamChanges.mock.calls.length;
			await vi.advanceTimersByTimeAsync(60000);
			expect(api.getTeamChanges).toHaveBeenCalledTimes(count);
			setVisible('visible');
			await vi.advanceTimersByTimeAsync(0);
			expect(api.getTeamChanges).toHaveBeenCalledTimes(count + 1);
			expect(api.getTeamChangeDiff.mock.calls.every((args) => args[2] === 'app.py')).toBe(true);
		} finally {
			app.$destroy();
			app = null;
			if (visibility) Object.defineProperty(document, 'visibilityState', visibility);
			else Reflect.deleteProperty(document, 'visibilityState');
			vi.useRealTimers();
		}
	});

	it('a late diff cannot reopen a collapsed row or overwrite the next team', async () => {
		let finish!: (value: { diff: string }) => void;
		api.getTeamChangeDiff.mockImplementation(() => new Promise((r) => { finish = r; }));
		await mount({ teamId: 'old', phase: 'completed' });
		const select = () => target.querySelector('[data-changes-file="app.py"]').click();
		select();
		select();
		finish({ diff: '+collapsed' });
		await sleep(0);
		expect(target.querySelector('[data-changes-diff]')).toBeFalsy();
		select();
		const finishOld = finish;
		app.$set({ teamId: 'next' });
		await sleep(0);
		select();
		finish({ diff: '+current' });
		finishOld({ diff: '+obsolete' });
		await sleep(0);
		expect(target.querySelector('[data-changes-diff]').textContent).toBe('+current');
	});

	it('keeps the last readable patch and labels it when refreshing the file fails', async () => {
		api.getTeamChangeDiff.mockResolvedValueOnce({ diff: '+last good' }).mockRejectedValueOnce(new Error('offline'));
		await mount({ teamId: 'team-1', phase: 'completed' });
		target.querySelector('[data-changes-file="app.py"]').click();
		await sleep(0);
		target.querySelector('[data-changes-refresh]').click();
		await sleep(0);
		expect(target.querySelector('[data-changes-diff]').textContent).toBe('+last good');
		expect(target.textContent).toContain('差异刷新失败：offline');
	});

	it('offers merge / push only once the team is over, and merges only after confirming', async () => {
		await mount({ teamId: 'team-1', phase: 'running' });
		expect(target.querySelector('[data-changes-merge]')).toBeFalsy();
		expect(target.textContent).toContain('成员还在干活');
		app.$set({ phase: 'completed' });
		await sleep(10);
		const merge = target.querySelector('[data-changes-merge]');
		expect(merge.textContent).toContain('合并到 main');
		merge.click();
		await sleep(5);
		expect(api.mergeTeamChanges).not.toHaveBeenCalled(); // a confirmation first
		api.mergeTeamChanges.mockResolvedValue({
			merged: true,
			how: 'fast-forward',
			sha: 'c',
			base_branch: 'main'
		});
		api.getTeamChanges.mockResolvedValue({ ...CHANGES, merged: true });
		const confirm = Array.from(document.querySelectorAll('button')).find(
			(b: any) => b.textContent.trim() === '合并'
		) as any;
		confirm.click();
		await sleep(20);
		expect(api.mergeTeamChanges).toHaveBeenCalledWith('tok', 'team-1');
		expect(target.querySelector('[data-changes-merged]')).toBeTruthy();
		expect(target.querySelector('[data-changes-push-base]').textContent).toContain('推送 main');
		expect(api.pushTeamChanges).not.toHaveBeenCalled();
	});

	it('explains a branch that was cleaned up because the team changed nothing', async () => {
		api.getTeamChanges.mockResolvedValue({
			project: { ...CHANGES.project, discarded_at: 1790900500, auto_cleaned: true },
			available: false,
			commits: [],
			files: [],
			pending: [],
			merged: false
		});
		await mount({ teamId: 'team-3', phase: 'completed' });
		expect(target.querySelector('[data-changes-discarded]').textContent).toContain(
			'没有改动，分支已自动清理'
		);
		expect(target.textContent).toContain('重新开一个分支');
		expect(target.querySelector('[data-changes-merge]')).toBeFalsy();
		expect(target.querySelector('[data-changes-discard]')).toBeFalsy();
	});

	it('takes a release back out after confirming, follows the steps, and lets a cut-off one go on', async () => {
		const shipped = {
			...CHANGES,
			available: false,
			project: { ...CHANGES.project, merged_at: 1, shipped_cleaned: true, discarded_at: 1 },
			deploy: { status: 'succeeded', sha: 'c'.repeat(40), finished_at: 1 },
			deploy_profile: { configured: true, label: '', has_ci: true, has_command: true, cleanup: true },
			can_rollback: true
		};
		api.getTeamChanges.mockResolvedValue(shipped);
		api.rollbackTeamChanges.mockResolvedValue({ rollback: { status: 'running' } });
		await mount({ teamId: 'team-1', phase: 'completed' });
		const start = () => target.querySelector('[data-changes-rollback-start]');
		expect(start().textContent).toBe('回滚这次发布');
		start().click();
		await sleep(20);
		expect(api.rollbackTeamChanges).not.toHaveBeenCalled();
		api.getTeamChanges.mockResolvedValue({
			...shipped,
			can_rollback: false,
			rollback: {
				status: 'running',
				steps: [
					{ key: 'revert', label: '撤回改动', status: 'done' },
					{ key: 'ci', label: '等待 CI', status: 'running' }
				]
			}
		});
		const confirm = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '开始回滚') as HTMLButtonElement;
		confirm.click();
		await sleep(30);
		expect(api.rollbackTeamChanges).toHaveBeenCalledWith('tok', 'team-1');
		expect(target.querySelector('[data-changes-rollback]').dataset.changesRollback).toBe('running');
		expect(target.textContent).toContain('正在回滚');
		expect(start()).toBeFalsy();
		app.$destroy();

		api.getTeamChanges.mockResolvedValue({ ...shipped, rollback: { status: 'failed', error: 'CI 没通过', sha: 'd'.repeat(40) } });
		await mount({ teamId: 'team-1', phase: 'completed' });
		expect(target.querySelector('[data-rollback-error]').textContent.trim()).toBe('CI 没通过');
		expect(start().textContent).toBe('继续回滚');
	});

	it('says so when the team did not work on a project', async () => {
		api.getTeamChanges.mockResolvedValue({ project: null });
		await mount({ teamId: 'team-2', phase: 'completed' });
		expect(target.textContent).toContain('不是在项目里做的');
	});

	it('says an analysis team does not deploy itself', async () => {
		api.getTeamChanges.mockResolvedValue({
			...CHANGES,
			auto_deploy: false,
			deploy_profile: {
				configured: false,
				label: '合并、推送并清理',
				has_ci: false,
				has_command: false,
				cleanup: true
			}
		});
		await mount({ teamId: 'team-1', phase: 'completed' });
		expect(target.querySelector('[data-changes-auto-deploy-badge]').textContent).toContain(
			'不自动部署'
		);
	});

	it('offers recovery with the saved log even after the worktree was cleaned', async () => {
		api.getTeamChanges.mockResolvedValue({
			...CHANGES,
			available: false,
			commits: [],
			pending: [],
			deploy: { status: 'interrupted', log: 'saved output' }
		});
		await mount({ teamId: 'team-1', phase: 'completed' });
		expect(target.querySelector('[data-deploy-status="interrupted"]').textContent).toContain(
			'已中断'
		);
		const resume = target.querySelector('[data-changes-deploy]');
		expect(resume.textContent).toContain('恢复发布');
		resume.click();
		await sleep(10);
		expect(api.deployTeamChanges).toHaveBeenCalled();
	});

	it('disables one-click deploy and says why when the deploy entry point is missing', async () => {
		api.getTeamChanges.mockResolvedValue({
			...CHANGES,
			auto_deploy: true,
			deploy_profile: {
				configured: true,
				label: 'HaloWebUI（GitHub CI 构建镜像 → 拉取部署）',
				has_ci: true,
				has_command: true,
				cleanup: true,
				blocked: '部署入口 /root/halowebui/deploy.sh 不存在，已停止推送部署（不会只合并推送）'
			}
		});
		await mount({ teamId: 'team-1', phase: 'completed' });
		const button = target.querySelector('[data-changes-deploy]') as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		expect(target.querySelector('[data-changes-deploy-blocked]').textContent).toContain(
			'/root/halowebui/deploy.sh 不存在'
		);
		button.click();
		await sleep(10);
		expect(api.deployTeamChanges).not.toHaveBeenCalled();
	});

	it('triggers one-click deploy after confirm, shows progress steps, CI link and auto-deploy note', async () => {
		api.getTeamChanges.mockResolvedValue({
			...CHANGES,
			auto_deploy: true,
			deploy_profile: {
				configured: true,
				label: 'HaloWebUI（GitHub CI 构建镜像 → 拉取部署）',
				has_ci: true,
				has_command: true,
				cleanup: true
			}
		});
		await mount({ teamId: 'team-1', phase: 'completed' });
		expect(target.querySelector('[data-changes-deploy-panel]').textContent).toContain('HaloWebUI');

		// Auto-deploy is always on for repo changes: quiet badge instead of toggle button
		expect(target.querySelector('[data-changes-auto-deploy]')).toBeFalsy();
		expect(target.querySelector('[data-changes-auto-deploy-badge]').textContent).toContain(
			'完成后自动审查并部署'
		);

		// One-click deploy confirms first
		target.querySelector('[data-changes-deploy]').click();
		await sleep(10);
		expect(api.deployTeamChanges).not.toHaveBeenCalled();
		// a team planned before strategies: Codex reviews before release
		expect(document.body.textContent).toContain(
			'将按顺序执行：交付前独立审查（Codex，最多 2 轮，不通过自动派 Claude 修） → 合并'
		);

		api.deployTeamChanges.mockResolvedValue({ deploy: { status: 'running' } });
		api.getTeamChanges.mockResolvedValue({
			...CHANGES,
			available: false,
			project: { ...CHANGES.project, discarded_at: 1790900600, shipped_cleaned: true },
			deploy_profile: {
				configured: true,
				label: 'HaloWebUI（GitHub CI 构建镜像 → 拉取部署）',
				has_ci: true,
				has_command: true,
				cleanup: true
			},
			deploy: {
				status: 'succeeded',
				sha: 'c'.repeat(40),
				ci_url: 'https://github.com/AceDylan/HaloWebUI/actions/runs/123',
				log: 'health=healthy\nversion ok',
				steps: [
					{ key: 'merge', label: '合并到主分支', status: 'done', detail: 'fast-forward' },
					{ key: 'push', label: '推送 origin', status: 'done' }
				]
			}
		});
		const confirm = Array.from(document.querySelectorAll('button')).find(
			(b: any) => b.textContent.trim() === '开始推送部署'
		) as any;
		confirm.click();
		await sleep(20);
		expect(api.deployTeamChanges).toHaveBeenCalledWith('tok', 'team-1', true, undefined);
		expect(target.querySelector('[data-deploy-status="succeeded"]')).toBeTruthy();
		expect(target.querySelector('[data-changes-ci-link]').getAttribute('href')).toContain(
			'/runs/123'
		);
		expect(target.querySelector('[data-changes-discarded]').textContent).toContain(
			'已发布并清理分支'
		);
		target.querySelector('[data-deploy-log-toggle]').click();
		await sleep(5);
		expect(target.querySelector('[data-changes-deploy-log]').textContent).toContain(
			'health=healthy'
		);
	});

	it('respects codex_review=false from deploy_profile on retry and only sends override when toggled', async () => {
		api.getTeamChanges.mockResolvedValue({
			...CHANGES,
			auto_deploy: true,
			deploy_profile: {
				configured: true,
				label: 'HaloWebUI（GitHub CI 构建镜像 → 拉取部署）',
				has_ci: true,
				has_command: true,
				cleanup: true,
				codex_review: false
			},
			deploy: { status: 'failed', error: 'pull timeout', steps: [] }
		});
		api.deployTeamChanges.mockResolvedValue({ deploy: { status: 'running' } });
		await mount({ teamId: 'team-fast', phase: 'completed' });

		expect(target.querySelector('[data-changes-auto-deploy-badge]').textContent).toContain(
			'完成后自动发布部署'
		);
		expect(target.querySelector('[data-changes-deploy-panel]').textContent).not.toContain(
			'独立审查'
		);

		// Open confirm dialog: checkbox starts unchecked; confirming without toggling sends undefined
		target.querySelector('[data-changes-deploy]').click();
		await sleep(10);
		const checkbox = document.querySelector('[data-deploy-review-checkbox]') as HTMLInputElement;
		expect(checkbox.checked).toBe(false);
		const confirm = Array.from(document.querySelectorAll('button')).find(
			(b: any) => b.textContent.trim() === '开始推送部署'
		) as any;
		confirm.click();
		await sleep(20);
		expect(api.deployTeamChanges).toHaveBeenLastCalledWith('tok', 'team-fast', true, undefined);

		// Open again and explicitly toggle review on: sends true override
		target.querySelector('[data-changes-deploy]').click();
		await sleep(10);
		const checkbox2 = document.querySelector('[data-deploy-review-checkbox]') as HTMLInputElement;
		checkbox2.checked = true;
		checkbox2.dispatchEvent(new (window as any).Event('change', { bubbles: true }));
		await sleep(5);
		const confirm2 = Array.from(document.querySelectorAll('button')).find(
			(b: any) => b.textContent.trim() === '开始推送部署'
		) as HTMLButtonElement;
		confirm2.click();
		await sleep(20);
		expect(api.deployTeamChanges).toHaveBeenLastCalledWith('tok', 'team-fast', true, true);
	});

	// the review before release, as the plugin's deploy recorded it (codex out of quota → cchclaude reviews;
	// round 1 fails and officlaude fixes; round 2 passes) — deploy.public_state captured mid-run and at the end
	const FIXING = {
		status: 'running',
		steps: [
			{
				key: 'review',
				label: '交付前独立审查（Codex，最多 2 轮）',
				status: 'running',
				at: 1796260632,
				detail: '第 1 轮发现问题，正由 officlaude 修复'
			},
			{ key: 'merge', label: '合并到主分支', status: 'pending' },
			{ key: 'push', label: '推送 origin', status: 'pending' },
			{ key: 'cleanup', label: '清理分支', status: 'pending' }
		],
		audit: { reviewer: 'cchclaude', label: 'cchclaude', rounds: 2, split: 'together' },
		audit_switches: [
			{ what: '审查者', text: 'codex 不可用（额度用完），改由 cchclaude 审查', at: 1796260632 }
		]
	};
	const PASSED = {
		status: 'succeeded',
		steps: [
			{
				key: 'review',
				label: '交付前独立审查（Codex，最多 2 轮）',
				status: 'done',
				at: 1796260632,
				detail: '第 2 轮审查通过（cchclaude）'
			},
			{
				key: 'merge',
				label: '合并到主分支',
				status: 'done',
				at: 1796260632,
				detail: 'fast-forward · a5dd34e2'
			},
			{ key: 'push', label: '推送 origin', status: 'done', at: 1796260632, detail: '已推送 main' },
			{
				key: 'cleanup',
				label: '清理分支',
				status: 'done',
				at: 1796260632,
				detail: '已清理工作区与分支'
			}
		],
		audit: { reviewer: 'cchclaude', label: 'cchclaude', rounds: 2, split: 'together' },
		audit_switches: [
			{ what: '审查者', text: 'codex 不可用（额度用完），改由 cchclaude 审查', at: 1796260632 }
		]
	};

	it('the deploy dialog names the strategy’s reviewer before release, and its rounds', async () => {
		api.getTeamChanges.mockResolvedValue({
			...CHANGES,
			deploy_profile: { configured: true, label: 'HaloWebUI', has_ci: true, cleanup: true, codex_review: true }
		});
		await mount({
			teamId: 'team-1',
			phase: 'completed',
			strategy: {
				presetLabel: '深度多模型',
				command: '/work 深度',
				flow: '',
				review: null,
				audit: { text: '交付前独立审查（官方 Claude，最多 3 轮）', rounds: 3, runner: 'officlaude', model: 'opus', effort: 'high' },
				roles: []
			}
		});
		target.querySelector('[data-changes-deploy]').click();
		await sleep(10);
		const dialog = document.body.textContent ?? '';
		expect(dialog).toContain('将按顺序执行：交付前独立审查（官方 Claude · opus (high)，最多 3 轮） → 合并');
		expect(dialog).toContain('合并前先做交付前独立审查（官方 Claude · opus (high)，最多 3 轮）');
		expect(dialog).not.toContain('Codex 审查');
	});

	it('the review before release: who took over and why, the round it is at, who fixes', async () => {
		api.getTeamChanges.mockResolvedValue({
			...CHANGES,
			merged: false,
			deploy: FIXING,
			deploy_profile: { codex_review: true, cleanup: true }
		});
		await mount({ teamId: 'team-1', phase: 'completed' });
		const node = target.querySelector('[data-deploy-steps] [data-pipe-node="review"]');
		expect(node.getAttribute('data-state')).toBe('active');
		expect(node.textContent).toContain('独立审查');
		expect(node.textContent).toContain('第 1 轮 · officlaude 修复中');
		const rounds = target.querySelector('[data-audit-rounds]');
		expect(rounds.querySelector('[data-audit-reviewer]').getAttribute('data-audit-reviewer')).toBe(
			'cchclaude'
		);
		expect(rounds.querySelector('[data-audit-round="1"]').getAttribute('data-state')).toBe('fix');
		expect(rounds.querySelector('[data-audit-round="2"]').getAttribute('data-state')).toBe('wait');
		expect(rounds.querySelector('[data-audit-switch]').textContent).toContain(
			'codex 不可用（额度用完），改由 cchclaude 审查'
		);
	});

	it('a review that passed on round 2: round 1 was fixed, round 2 passed', async () => {
		api.getTeamChanges.mockResolvedValue({
			...CHANGES,
			merged: true,
			deploy: PASSED,
			deploy_profile: { codex_review: true, cleanup: true }
		});
		await mount({ teamId: 'team-1', phase: 'completed' });
		const rounds = target.querySelector('[data-audit-rounds]');
		expect(
			[...rounds.querySelectorAll('[data-audit-round]')].map((r: Element) =>
				r.getAttribute('data-state')
			)
		).toEqual(['fixed', 'pass']);
		expect(target.querySelector('[data-pipe-node="review"]').textContent).toContain('第 2 轮通过');
	});
});
