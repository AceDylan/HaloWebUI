// 协作台 home taking work handed over from a chat (its + menu, a reply's ⋯ menu): the goal, the
// files, the conversation written under the goal as background, linked to the chat, a way back.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/teams');

const api = vi.hoisted(() => ({
	checkRunners: vi.fn(),
	createTeam: vi.fn(),
	deleteTeam: vi.fn(),
	getTeam: vi.fn(),
	getTeamsMeta: vi.fn(),
	listTeams: vi.fn()
}));
vi.mock('$lib/apis/teams', () => api);
// GET /hermes/work-config: unreadable unless a test gives it (a non-admin, by default)
const hermes = vi.hoisted(() => ({ getHermesWorkConfig: vi.fn() }));
vi.mock('$lib/apis/hermes', () => hermes);
const upload = vi.hoisted(() => ({
	uploadFileReliably: vi.fn(),
	uploadErrorText: (e: any) => (typeof e === 'string' ? e : e?.message || '上传失败')
}));
vi.mock('$lib/utils/reliable-upload', () => upload);
const nav = vi.hoisted(() => ({ goto: vi.fn(), replaceState: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 20000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out waiting for the view');
		await sleep(25);
	}
};

let Home: any;
let app: any;

beforeAll(async () => {
	Home = (await import('./TeamsHome.svelte')).default;
}, 60000);

beforeEach(() => {
	Object.values(api).forEach((fn: any) => fn.mockReset());
	api.listTeams.mockResolvedValue({ teams: [] });
	api.getTeamsMeta.mockResolvedValue(null);
	api.createTeam.mockResolvedValue({ id: 't-new' });
	hermes.getHermesWorkConfig.mockReset();
	hermes.getHermesWorkConfig.mockRejectedValue(new Error('403'));
	localStorage.clear();
	localStorage.token = 't';
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

const mount = async () => {
	const { writable } = await import('svelte/store');
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new Home({ target, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
	return target;
};

describe('TeamsHome without Hermes', () => {
	it('says so before anything is written and keeps 提交 off', async () => {
		const { user } = await import('$lib/stores');
		user.set({ id: 'u2', role: 'user' } as Parameters<typeof user.set>[0]);
		api.getTeamsMeta.mockRejectedValue(
			Object.assign(new Error('你的账号没有可用的 Hermes 连接，不能使用协作台'), { status: 403 })
		);
		const target = await mount();
		await until(() => !!target.querySelector('[data-teams-no-hermes]'));
		expect(target.querySelector('[data-teams-no-hermes]')!.textContent).toContain('需要管理员为你开通 Hermes');
		expect(target.querySelector('[data-runner-summary]')!.textContent).toContain('未开通 Hermes');
		const goal = target.querySelector('#team-goal') as HTMLTextAreaElement;
		goal.value = '整理家里的照片';
		goal.dispatchEvent(new Event('input', { bubbles: true }));
		await sleep(20);
		expect((target.querySelector('[data-create-team]') as HTMLButtonElement).disabled).toBe(true);
		target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await sleep(20);
		expect(api.createTeam).not.toHaveBeenCalled();
		user.set(undefined);
	});
});

describe('TeamsHome handoff', () => {
	it('fills the goal, keeps the files, writes the conversation under the goal and links the chat', async () => {
		sessionStorage.setItem(
			'halo.handoff',
			JSON.stringify({
				to: 'teams',
				text: '把出游计划做成表格',
				models: [],
				files: [{ id: 'f-7', name: 'budget.xlsx', type: 'file' }],
				context: '用户：周末去杭州\n\n助手：好',
				from: { kind: 'chat', id: 'chat-3', title: '杭州周末' },
				at: Date.now()
			})
		);
		const target = await mount();
		await until(() => !!target.querySelector('[data-team-context]'));
		expect((target.querySelector('#team-goal') as any).value).toBe('把出游计划做成表格');
		expect(target.querySelector('[data-team-attachments]')!.textContent).toContain('budget.xlsx');
		expect(target.querySelector('[data-team-context]')!.textContent).toContain('带上对话「杭州周末」作背景');
		const back = target.querySelector('[data-handoff-back]') as any;
		expect(back.getAttribute('href')).toBe('/c/chat-3');

		target.querySelector('form')!.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => api.createTeam.mock.calls.length > 0);
		const [, goal, chatId, , , , files] = api.createTeam.mock.calls[0];
		expect(goal).toBe('把出游计划做成表格\n\n背景（来自对话「杭州周末」）：\n用户：周末去杭州\n\n助手：好');
		expect(chatId).toBe('chat-3');
		expect(files).toEqual(['f-7']);
	});

	it('submits a long discussion with its cited web and note rows intact, only after the user starts it', async () => {
		const { discussionTeamDraft } = await import('$lib/components/discuss/citation-handoff');
		const { handOff } = await import('$lib/utils/handoff');
		const from = { kind: 'discuss' as const, id: 'd1', title: '长标题'.repeat(100) };
		const ask = {
			question: '项目目标' + '问'.repeat(7990) + '最终约束',
			conclusion: { content: '用方案 A [3]，依据《评审》。' + '文'.repeat(16000) },
			research: { sources: [
				{ n: 3, title: '官方文档', url: 'https://example.org/doc?rev=5#a', excerpt: '' },
				{ n: 8, title: '未引用', url: 'https://other.example/', excerpt: '' }
			] },
			notes: [{ n: 1, title: '评审', path: '项目/评审.md', verificationStatus: 'draft' }]
		} as import('$lib/apis/discussions').DiscussAsk;
		const draft = discussionTeamDraft(ask, from);
		handOff(sessionStorage, { to: 'teams', ...draft, from });
		const target = await mount();
		await until(() => !!target.querySelector('[data-team-context]'));
		expect(target.querySelector('[data-handoff-back]')?.getAttribute('href')).toBe('/discuss/d1');
		expect(api.createTeam).not.toHaveBeenCalled();
		target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => api.createTeam.mock.calls.length === 1);
		const goal = api.createTeam.mock.calls[0][1];
		expect(goal.length).toBeLessThanOrEqual(4000);
		expect(goal).toContain('项目目标');
		expect(goal).toContain('原问题中段已省略');
		expect(goal).toContain('最终约束');
		expect(goal).toContain('用方案 A [3]');
		expect(goal).toContain('结论已截短');
		expect(goal).toContain('[3] 官方文档 https://example.org/doc?rev=5#a');
		expect(goal).toContain('《评审》 · 草稿 · 待核实 · 项目/评审.md');
		expect(goal).not.toContain('other.example');
		expect(goal).toContain(draft.context);
	});

	it('「重新发起」 brings the goal and the project of the team that stopped', async () => {
		api.getTeamsMeta.mockResolvedValue({ registry: { runners: [] }, projects: [{ name: 'app', path: '/root/app' }] });
		api.getTeam.mockResolvedValue({ team: { id: 't-old', goal: '给登录页加暗色模式', project: { name: 'app', path: '/root/app' } } });
		window.location.href = 'http://localhost/teams?again=t-old';
		const target = await mount();
		await until(() => (target.querySelector('textarea') as HTMLTextAreaElement)?.value === '给登录页加暗色模式');
		target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => api.createTeam.mock.calls.length === 1);
		expect(api.createTeam.mock.calls[0][1]).toBe('给登录页加暗色模式');
		expect(api.createTeam.mock.calls[0][4]).toBe('/root/app');
		window.location.href = 'http://localhost/teams';
	});

	it('leaves the background out when asked', async () => {
		sessionStorage.setItem(
			'halo.handoff',
			JSON.stringify({ to: 'teams', text: '写周报', models: [], files: [], context: '用户：上周做了 A', from: null, at: Date.now() })
		);
		const target = await mount();
		await until(() => !!target.querySelector('[data-team-context]'));
		(target.querySelector('[data-team-context-remove]') as any).click();
		await sleep(20);
		target.querySelector('form')!.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => api.createTeam.mock.calls.length > 0);
		expect(api.createTeam.mock.calls[0][1]).toBe('写周报');
		expect(api.createTeam.mock.calls[0][2]).toBeNull();
	});
});

describe('TeamsHome list', () => {
	it('reads one filter of the whole history from the server, with the counts it sends', async () => {
		const team = (id: string, status: string, phase: string | null = null) => ({
			id,
			title: `任务 ${id}`,
			goal: '目标',
			status,
			phase,
			chat_id: null,
			created_at: 1,
			updated_at: 1700000000,
			finished_at: null,
			deletable: true
		});
		api.listTeams.mockImplementation(async (_token: string, opts: any) =>
			opts?.bucket === 'done'
				? { teams: [team('d1', 'running', 'completed')], next: null, total: 1, counts: { all: 40, active: 3, review: 1, done: 30, ended: 6 } }
				: { teams: [team('a1', 'running', 'running')], next: '1700000000:a1', total: 40, counts: { all: 40, active: 3, review: 1, done: 30, ended: 6 } }
		);
		const target = await mount();
		await until(() => !!target.querySelector('[data-filter="done"]'));
		expect(api.listTeams.mock.calls[0][1]).toMatchObject({ limit: 30, bucket: null });
		expect(target.querySelector('[data-filter="done"]')!.textContent).toContain('30');
		expect(target.querySelector('[data-load-more]')).toBeTruthy();
		(target.querySelector('[data-filter="done"]') as any).click();
		await until(() => api.listTeams.mock.calls.some((call: any[]) => call[1]?.bucket === 'done'));
		await until(() => !target.querySelector('[data-load-more]'));
	});

	it('what waits for the user has its own filter, first while something waits', async () => {
		const team = (id: string, extra: Record<string, unknown>) => ({
			id, title: id, goal: '目标', status: 'running', phase: 'running', chat_id: null, created_at: 1,
			updated_at: 1700000000, finished_at: null, deletable: true, ...extra
		});
		const waits = { all: 4, active: 1, review: 3, done: 0, ended: 0 };
		api.listTeams.mockResolvedValue({
			teams: [
				team('asked', { phase: 'running', progress: { done: 1, running: 1, attention: 1, total: 3 } }),
				team('held', { phase: 'completed', progress: { done: 3, running: 0, attention: 0, total: 3, release: { state: 'held', label: '发布被扣下，等你决定' } } }),
				team('quota', { phase: 'running', progress: { done: 0, running: 0, attention: 0, total: 3, quota: { ask: 1, waiting: 0 } } }),
				team('going', { progress: { done: 0, running: 1, attention: 0, total: 3 } })
			],
			next: null, total: 4, counts: waits
		});
		const target = await mount();
		await until(() => !!target.querySelector('[data-team-row]'));
		expect([...target.querySelectorAll('[data-filter]')].map((e: Element) => e.getAttribute('data-filter'))[0]).toBe('review');
		expect(target.querySelector('[data-filter="review"]')!.textContent).toContain('等你处理');
		expect(['asked', 'held', 'quota', 'going'].map((id) => target.querySelector(`[data-team-row="${id}"]`)!.getAttribute('data-bucket')))
			.toEqual(['review', 'review', 'review', 'active']);
	});
});

describe('TeamsHome rows', () => {
	it('files the rows under 今天 / 更早, on one grid, with one line of read-outs each', async () => {
		const now = Date.now() / 1000;
		const t = (id: string, extra: Record<string, unknown> = {}) => ({
			id,
			title: `任务 ${id}`,
			goal: '目标',
			status: 'running',
			phase: 'completed',
			chat_id: 'chat-' + id,
			created_at: 1,
			updated_at: now - 60,
			approved_at: now - 3600,
			finished_at: now - 3600 + 50 * 60,
			member_count: 3,
			task_count: 4,
			deletable: true,
			workflow: 'work',
			work_preset: 'fast',
			origin: 'telegram',
			roster: [{ name: 'codex-dev', role: 'Codex 开发' }],
			executors: ['codex', 'officlaude'],
			...extra
		});
		api.listTeams.mockResolvedValue({
			teams: [
				t('a'),
				t('c', {
					phase: 'running',
					progress: { done: 1, running: 1, attention: 0, total: 4 },
					stage: { key: 'running', label: '成员执行中', now: 'codex-dev 在写后端', at: now }
				}),
				t('b', { updated_at: now - 86400 * 40, workflow: 'auto', work_preset: null, origin: null })
			],
			next: null,
			total: 3,
			counts: { all: 3, active: 1, review: 0, done: 2, ended: 0 }
		});
		const target = await mount();
		await until(() => !!target.querySelector('[data-team-row="b"]'));
		const groups = [...target.querySelectorAll('[data-team-group]')].map((g: Element) => [
			g.getAttribute('data-team-group'),
			[...g.querySelectorAll('[data-team-row]')].map((r: Element) => r.getAttribute('data-team-row'))
		]);
		expect(groups).toEqual([
			['today', ['a', 'c']],
			['earlier', ['b']]
		]);
		const row = (id: string) => target.querySelector(`[data-team-row="${id}"]`) as HTMLElement;
		// a finished row: the ring says done; no status word beside it; its read-outs in one line
		expect(row('a').querySelector('[data-status]')).toBeFalsy();
		const facts = [...row('a').querySelectorAll('[data-team-facts] > *')].map((s: Element) => (s.textContent ?? '').trim());
		expect(facts.slice(1)).toEqual(['/work 快速', '3 成员', '4 任务', '用时 50 分', 'Telegram']);
		// 自由协作 has no workflow tag
		expect(row('b').querySelector('[data-team-workflow-chip]')).toBeFalsy();
		// a team at work: its stage in words, its status chip, and its tag
		expect(row('c').querySelector('[data-team-stage="running"]')?.textContent).toContain('codex-dev 在写后端');
		expect(row('c').querySelector('[data-status]')).toBeTruthy();
		expect(row('c').querySelector('[data-team-workflow-chip]')?.textContent).toBe('/work 快速');
		// crew and engines in one cell, the actions on every row
		expect(row('a').querySelector('[data-team-roster] [data-crew-stack]')).toBeTruthy();
		expect(row('a').querySelector('[data-team-chat-link]')?.getAttribute('href')).toBe('/c/chat-a');
	});
});

describe('TeamsHome attachments', () => {
	it('shows how far a file has got, then marks it ready', async () => {
		let finish: (v: any) => void = () => {};
		upload.uploadFileReliably.mockImplementation((_t: string, _f: File, opts: any) => {
			opts.onProgress({ percent: 40 });
			return new Promise((resolve) => (finish = resolve));
		});
		const target = await mount();
		await until(() => !!target.querySelector('[data-team-file-input]'));
		const input = target.querySelector('[data-team-file-input]') as any;
		const file = { name: 'plan.pdf', size: 1000, type: 'application/pdf' };
		Object.defineProperty(input, 'files', { value: [file], configurable: true });
		input.dispatchEvent(new (window as any).Event('change'));
		await until(() => !!target.querySelector('[data-attachment-progress]'));
		expect(target.querySelector('[data-attachment-progress]')!.textContent).toBe('40%');
		expect(upload.uploadFileReliably.mock.calls[0][2].process).toBe(false);
		finish({ file: { id: 'f-1' }, reused: false });
		await until(() => !!target.querySelector('[data-attachment-state="ready"]'));
		expect(target.querySelectorAll('[data-attachment-progress]').length).toBe(0);
	});

	it('names the reason when an upload fails', async () => {
		upload.uploadFileReliably.mockRejectedValue('网络中断，上传未完成');
		const target = await mount();
		await until(() => !!target.querySelector('[data-team-file-input]'));
		const input = target.querySelector('[data-team-file-input]') as any;
		Object.defineProperty(input, 'files', {
			value: [{ name: 'a.txt', size: 10, type: 'text/plain' }],
			configurable: true
		});
		input.dispatchEvent(new (window as any).Event('change'));
		await until(() => !!target.querySelector('[data-attachment-state="failed"]'));
		expect(
			target.querySelector('[data-attachment-state="failed"] [title]')!.getAttribute('title')
		).toBe('网络中断，上传未完成');
	});
});

describe('TeamsHome: the box first', () => {
	const line = (el: Element) => el.querySelector('[data-team-settings-line]')!.textContent!.trim();

	it('the box comes before every setting; the settings are one line, opened on a tap', async () => {
		const target = await mount();
		await until(() => !!target.querySelector('[data-team-composer]'));
		const html = target.innerHTML;
		expect(html.indexOf('id="team-goal"')).toBeLessThan(html.indexOf('data-team-workflow'));
		expect(line(target)).toBe('自由协作 · 自动识别项目 · 有改动自动发布 · 计划先等我批准');
		const panel = target.querySelector('#team-settings')!;
		expect(panel.className).toContain('hidden');
		(target.querySelector('[data-team-settings-toggle]') as HTMLElement).click();
		await sleep(5);
		expect(panel.className).not.toContain('hidden');
		(target.querySelector('[data-auto-start]') as HTMLElement).click();
		await until(() => line(target).endsWith('直接开始'));
		(target.querySelector('[data-auto-start]') as HTMLElement).click();
	});

	it('the flow and the way it is delivered are there again next time', async () => {
		let target = await mount();
		(target.querySelector('[data-wf-mode="work"]') as HTMLElement).click();
		await until(() => !!target.querySelector('[data-work-preset="fast"]'));
		(target.querySelector('[data-work-preset="fast"]') as HTMLElement).click();
		const select = target.querySelector('select[aria-label="交付方式"]') as HTMLSelectElement;
		Array.from(select.options).forEach((o) => (o.selected = o.value === 'manual'));
		select.dispatchEvent(new Event('change'));
		await until(() => line(target) === '工作流 · 快速精简 · 自动识别项目 · 改完等我发布 · 直接开始');
		app.$destroy();
		document.body.innerHTML = '';

		target = await mount();
		await until(() => line(target) === '工作流 · 快速精简 · 自动识别项目 · 改完等我发布 · 直接开始');
		const box = target.querySelector('#team-goal') as HTMLTextAreaElement;
		box.value = '改首页';
		box.dispatchEvent(new Event('input'));
		await sleep(10);
		target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => api.createTeam.mock.calls.length > 0);
		const call = api.createTeam.mock.calls[0];
		expect([call[9], call[11], call[13]]).toEqual(['work', 'fast', 'manual']);
	});

	it('快速开始 offers the user\'s own work and repositories', async () => {
		const done = (id: string, goal: string, project: unknown = null) => ({ id, title: `团队 ${id}`, goal, status: 'running', phase: 'completed', updated_at: 1, project });
		api.listTeams.mockResolvedValue({ teams: [done('a', '写周报'), done('b', '改首页', { name: 'Hub', path: '/root/hub' }), done('c', '写周报')] });
		api.getTeamsMeta.mockResolvedValue({ projects: [{ name: 'Web', path: '/root/web' }, { name: 'Hub', path: '/root/hub' }] });
		const target = await mount();
		await until(() => target.querySelectorAll('[data-quick-start="mine"]').length === 2 && !!target.querySelector('[data-quick-start="project"]'));
		const tiles = Array.from(target.querySelectorAll('[data-quick-start]')) as HTMLElement[];
		expect(tiles).toHaveLength(4);
		expect(tiles[0].textContent).toContain('派过 2 次');
		expect(tiles[2].textContent).toContain('检查 Hub 最近的改动'); // the one used most, not the first listed
		tiles[2].click();
		await until(() => (target.querySelector('#team-goal') as HTMLTextAreaElement).value.startsWith('检查 Hub'));
		expect(line(target)).toContain('自由协作 · Hub');
		expect((target.querySelector('#team-goal') as HTMLTextAreaElement).value).not.toContain('项目路径');
		tiles[0].click();
		await until(() => (target.querySelector('#team-goal') as HTMLTextAreaElement).value === '写周报');
	});
});

describe('TeamsHome workflows', () => {
	it('defaults to free-form auto mode, renders 2 starcore workflow cards (dev_lite & dev_pipeline merged into /work), and sends workflow + runnerPrefs + workPreset', async () => {
		const target = await mount();
		await until(() => !!target.querySelector('[data-team-workflow]'));
		expect(target.querySelector('[data-team-workflow]')!.getAttribute('data-team-workflow')).toBe('auto');
		expect(target.querySelector('.tm-wf-grid')).toBeTruthy();
		expect(target.querySelectorAll('[data-wf-mode]').length).toBe(2);
		expect(target.querySelector('[data-wf-mode="dev_pipeline"]')).toBeFalsy();
		expect(target.querySelector('[data-wf-mode="dev_lite"]')).toBeFalsy();
		expect(target.querySelector('[data-auto-deploy]')).toBeFalsy();
		expect(target.querySelector('[data-wf-mode="auto"]')!.textContent).toContain('仍先确认计划');

		// Toggling auto-start updates the auto card hint; toggling back restores confirmation hint
		(target.querySelector('[data-auto-start]') as any).click();
		await until(() => target.querySelector('[data-wf-mode="auto"]')!.textContent!.includes('已开直接开始'));
		(target.querySelector('[data-auto-start]') as any).click();
		await until(() => target.querySelector('[data-wf-mode="auto"]')!.textContent!.includes('仍先确认计划'));

		// Free-form auto keeps auto_start=false by default (auto-promotion never skips approval)
		const box0 = target.querySelector('#team-goal') as any;
		box0.value = '修一下 HaloWebUI 按钮样式';
		box0.dispatchEvent(new (window as any).Event('input'));
		await sleep(10);
		target
			.querySelector('form')!
			.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => api.createTeam.mock.calls.length > 0);
		const autoCall = api.createTeam.mock.calls[0];
		expect(autoCall[5]).toBe(false);
		expect(autoCall[9]).toBe('auto');
		expect(autoCall[11]).toBe('');
		api.createTeam.mockClear();

		// Switch to unified /work: opens work preset bar and engine preferences
		(target.querySelector('[data-wf-mode="work"]') as HTMLElement).click();
		await until(() => !!target.querySelector('[data-work-preset="deep"]'));
		expect(target.querySelector('[data-team-workflow]')!.getAttribute('data-team-workflow')).toBe('work');

		(target.querySelector('[data-work-preset="deep"]') as any).click();
		await until(
			() =>
				target.querySelector('[data-work-preset-bar]')!.getAttribute('data-selected-work-preset') ===
				'deep'
		);
		expect(target.querySelector('[data-home-deploy-note]')!.textContent).toContain('交付前独立审查（按配置执行）');

		const claudeSel = target.querySelector('[data-pref-claude]') as any;
		claudeSel.value = 'cchclaude';
		claudeSel.dispatchEvent(new (window as any).Event('change'));

		const box = target.querySelector('#team-goal') as any;
		box.value = '开发多模型研发流水线';
		box.dispatchEvent(new (window as any).Event('input'));
		await sleep(10);

		target
			.querySelector('form')!
			.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => api.createTeam.mock.calls.length > 0);
		const call = api.createTeam.mock.calls[0];
		expect(call[1]).toBe('开发多模型研发流水线');
		expect(call[5]).toBe(true);
		expect(call[9]).toBe('work');
		expect(call[10]).toEqual({ claude: 'cchclaude' });
		expect(call[11]).toBe('deep');
	});

	it('keeps automatic start separate from a manual release',async()=>{
		const target=await mount();
		await until(()=>!!target.querySelector('[data-wf-mode="work"]'));
		(target.querySelector('[data-wf-mode="work"]') as HTMLElement).click();
		const select=target.querySelector('select[aria-label="交付方式"]') as HTMLSelectElement;
		Array.from(select.options).forEach(o=>{o.selected=o.value==='manual'});
		select.dispatchEvent(new Event('change'));
		const box=target.querySelector('#team-goal') as HTMLTextAreaElement;
		box.value='检查仓库并修复';
		box.dispatchEvent(new Event('input'));
		await until(()=>!!target.querySelector('[data-home-deploy-note]')?.textContent?.includes('手动发布'));
		target.querySelector('form')!.dispatchEvent(new Event('submit',{cancelable:true}));
		await until(()=>api.createTeam.mock.calls.length>0);
		expect(api.createTeam.mock.calls[0][5]).toBe(true);
		expect(api.createTeam.mock.calls[0][13]).toBe('manual');
	});

	it('starts the /work workflow at once with default preset', async () => {
		const target = await mount();
		await until(() => !!target.querySelector('[data-wf-mode="work"]'));
		(target.querySelector('[data-wf-mode="work"]') as HTMLElement).click();
		await until(
			() => target.querySelector('[data-team-workflow]')!.getAttribute('data-team-workflow') === 'work'
		);
		const box = target.querySelector('#team-goal') as any;
		box.value = 'HaloWebUI 加个开关';
		box.dispatchEvent(new (window as any).Event('input'));
		await sleep(10);
		target
			.querySelector('form')!
			.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => api.createTeam.mock.calls.length > 0);
		const call = api.createTeam.mock.calls[0];
		expect(call[5]).toBe(true);
		expect(call[9]).toBe('work');
		expect(call[11]).toBe('');
	});

	it('draws the /work profile the server resolved: its steps, who runs each on what, the review loop and the review before release', async () => {
		// a newer Hermes: the profile as work_strategy.preview resolves it (trimmed from a real response)
		const config = (await import('./deck/work-config.fixture.json')).default;
		hermes.getHermesWorkConfig.mockResolvedValue(config);
		const target = await mount();
		await until(() => !!target.querySelector('[data-wf-mode="work"]'));
		(target.querySelector('[data-wf-mode="work"]') as HTMLElement).click();
		await until(() => !!target.querySelector('[data-launch-pipeline] [data-pipe-node="audit"]'));
		const stops = [...target.querySelectorAll('[data-launch-pipeline] [data-pipe-node]')] as HTMLElement[];
		const label = (el: Element) => el.querySelector('.dk-stop-label span')?.textContent?.trim();
		expect(stops.map(label)).toEqual([
			'规划',
			'规划审阅',
			'后端开发',
			'前端开发',
			'审阅',
			'修复·1',
			'复审·1',
			'修复·2',
			'复审·2',
			'独立审查',
			'发布'
		]);
		expect(stops[2].textContent).toContain('gpt-6.2-astra (xhigh)');
		expect(stops[3].querySelector('[data-pipe-pause]')).toBeTruthy();
		expect(stops[9].textContent).toContain('最多 2 轮');
		expect(target.querySelector('[data-launch-strategy] [data-strategy-toggle]')!.textContent).toContain('原作者修 · 前后端分开修 · 复审 2 轮');
	});

	it('an older Hermes (no preview): the chain from the config, as before; unreadable: the profile’s description', async () => {
		const config = (await import('./deck/work-config.fixture.json')).default;
		hermes.getHermesWorkConfig.mockResolvedValue({ config: config.config, defaults: config.defaults });
		const target = await mount();
		await until(() => !!target.querySelector('[data-wf-mode="work"]'));
		(target.querySelector('[data-wf-mode="work"]') as HTMLElement).click();
		await until(() => !!target.querySelector('[data-launch-pipeline] [data-pipe-node="review"]'));
		expect(target.querySelector('[data-launch-pipeline] [data-pipe-node="codex_review"]')).toBeTruthy();
		expect(target.querySelector('[data-launch-strategy]')).toBeFalsy();
		app.$destroy();
		document.body.innerHTML = '';
		hermes.getHermesWorkConfig.mockRejectedValue(new Error('403'));
		const again = await mount();
		await until(() => !!again.querySelector('[data-wf-mode="work"]'));
		(again.querySelector('[data-wf-mode="work"]') as HTMLElement).click();
		await until(() => !!again.querySelector('[data-launch-pipeline-missing]'));
		expect(again.querySelector('[data-launch-pipeline] [data-pipe-node]')).toBeFalsy();
	});
});

it.each(['reference', 'off'])('sends the chosen personal vault mode (%s) with the new team', async (mode) => {
	const { user } = await import('$lib/stores');
	user.set({ role: 'admin' } as Parameters<typeof user.set>[0]);
	try {
		const target = await mount();
		const field = target.querySelector('#team-goal') as HTMLTextAreaElement;
		field.value = '整理灵感';
		field.dispatchEvent(new Event('input'));
		await until(() => !!target.querySelector('select[aria-label="本次协作的个人笔记库权限"]'));
		const select = target.querySelector('select[aria-label="本次协作的个人笔记库权限"]') as HTMLSelectElement;
		// Domino does not implement select.value; Svelte reads option:checked.
		Array.from(select.options).forEach((o) => { o.selected = o.value === mode; });
		select.dispatchEvent(new Event('change'));
		target.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => api.createTeam.mock.calls.length > 0);
		expect(api.createTeam.mock.calls[0][12]).toBe(mode);
		expect(api.createTeam.mock.calls[0][13]).toBe('auto');
	} finally {
		user.set(undefined);
	}
});
