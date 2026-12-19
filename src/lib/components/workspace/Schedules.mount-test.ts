// 定时任务 page against a fake hermes: jobs listed with their time in words and their state,
// 立即运行 / 暂停 call hermes, a new job is made from the picker, a script job keeps its prompt.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/workspace/schedules');

const api = vi.hoisted(() => ({
	listHermesJobs: vi.fn(),
	getHermesSkills: vi.fn(),
	createHermesJob: vi.fn(),
	updateHermesJob: vi.fn(),
	deleteHermesJob: vi.fn(),
	hermesJobAction: vi.fn(),
	getHermesJobOutputs: vi.fn(),
	getHermesJobExecutions: vi.fn(),
	getHermesGateway: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => api);
const teams = vi.hoisted(() => ({
	listTeamSchedules: vi.fn(), repeatTeam: vi.fn(), setTeamScheduleEnabled: vi.fn(), deleteTeamSchedule: vi.fn()
}));
vi.mock('$lib/apis/teams', () => teams);
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
// bits-ui's Select needs pointer events the test DOM lacks: a native <select> stands in.
vi.mock('$lib/components/common/HaloSelect.svelte', async () => ({
	default: (await import('./test-stubs/SelectStub.svelte')).default
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 15000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out; text: ${document.body.textContent?.slice(0, 300)}`);
		await sleep(20);
	}
};

const base = {
	prompt: '',
	script: null,
	no_agent: false,
	skills: [],
	schedule_display: null,
	repeat: { times: null, completed: 3 },
	enabled: true,
	state: 'scheduled',
	paused_reason: null,
	created_at: null,
	last_status: 'ok',
	last_error: null,
	last_delivery_error: null,
	failure_streak: 0,
	latest_execution: null
};
const JOBS = [
	{
		...base,
		id: 'c5a0e24a8ec9',
		name: '每周更新 CLI',
		script: 'weekly-cli-updates.sh',
		no_agent: true,
		schedule: { kind: 'cron', expr: '0 7 * * 1', display: '0 7 * * 1' },
		next_run_at: '2099-10-12T07:00:00+08:00',
		last_run_at: '2026-10-05T07:01:18+08:00',
		deliver: 'telegram:5231'
	},
	{
		...base,
		id: 'aaaaaaaaaaaa',
		name: '早报',
		prompt: '汇总新闻',
		schedule: { kind: 'interval', minutes: 120 },
		enabled: false,
		state: 'paused',
		next_run_at: null,
		last_run_at: null,
		last_status: null,
		deliver: 'local'
	},
	{
		...base,
		id: 'bbbbbbbbbbbb',
		name: '一次性提醒',
		prompt: '提醒我',
		schedule: { kind: 'once', run_at: '2026-10-07T04:45:00+08:00' },
		state: 'completed',
		enabled: false,
		next_run_at: null,
		last_run_at: '2026-10-07T04:45:10+08:00',
		deliver: 'telegram:5231'
	}
];

let Page: any;
let app: any;
let target: any;

beforeAll(async () => {
	Page = (await import('./Schedules.svelte')).default;
}, 120_000);

beforeEach(async () => {
	// the Hermes jobs are the admin's; a member's view is tested on its own below
	(await import('$lib/stores')).user.set({ id: 'admin1', role: 'admin' } as never);
	Object.values(api).forEach((fn: any) => fn.mockReset());
	toast.success.mockReset();
	toast.error.mockReset();
	api.getHermesSkills.mockResolvedValue([{ name: 'notes', category: 'office', description: '' }]);
	api.listHermesJobs.mockResolvedValue(JOBS.map((job) => ({ ...job })));
	api.getHermesJobExecutions.mockResolvedValue([]);
	api.getHermesGateway.mockResolvedValue({ gateway: { state: 'running', active: 0 }, platforms: [], estop: null });
	(globalThis as any).localStorage.token = 'tok';
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
});

const mount = async () => {
	const { writable } = await import('svelte/store');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Page({ target, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
	await until(() => target.querySelectorAll('[data-schedule-job]').length > 0);
};
const card = (id: string) => target.querySelector(`[data-schedule-job="${id}"]`) as any;
const setValue = (el: any, value: string) => {
	el.value = value;
	el.dispatchEvent(new (window as any).Event('input'));
	el.dispatchEvent(new (window as any).Event('change'));
};

describe('Schedules', () => {
	it('lists running jobs with their time in words, ended ones folded away', async () => {
		await mount();
		// The next run leads the page; the paused job is not counted as in progress.
		expect(target.querySelector('[data-schedule-next-up]').textContent).toContain('每周更新 CLI');
		expect(target.querySelector('[data-schedule-countdown]').textContent).toMatch(/\d+天/);
		expect(card('c5a0e24a8ec9').querySelector('.sch-dial-main').textContent).toBe('07:00');
		expect(card('aaaaaaaaaaaa').querySelector('.sch-dial-main').textContent).toBe('2');
		expect(target.querySelectorAll('[data-schedule-job]').length).toBe(2);
		expect(card('c5a0e24a8ec9').textContent).toContain('每周一 07:00');
		expect(card('c5a0e24a8ec9').textContent).toContain('weekly-cli-updates.sh');
		expect(card('c5a0e24a8ec9').textContent).toContain('发到 Telegram');
		expect(card('c5a0e24a8ec9').getAttribute('data-schedule-state')).toBe('scheduled');
		expect(card('aaaaaaaaaaaa').getAttribute('data-schedule-state')).toBe('paused');
		expect(card('aaaaaaaaaaaa').textContent).toContain('每 2 小时');
		expect(card('aaaaaaaaaaaa').querySelector('[data-schedule-toggle]').textContent.trim()).toBe('恢复');
		(target.querySelector('[data-schedule-show-ended]') as any).click();
		await sleep(10);
		expect(card('bbbbbbbbbbbb').textContent).toContain('已结束');
		expect(card('bbbbbbbbbbbb').querySelectorAll('[data-schedule-run]').length).toBe(0);
	});

	it('runs a job now and resumes a paused one', async () => {
		api.hermesJobAction.mockResolvedValue(JOBS[0]);
		await mount();
		card('c5a0e24a8ec9').querySelector('[data-schedule-run]').click();
		await until(() => api.hermesJobAction.mock.calls.length === 1);
		expect(api.hermesJobAction).toHaveBeenCalledWith('tok', 'c5a0e24a8ec9', 'run');
		card('aaaaaaaaaaaa').querySelector('[data-schedule-toggle]').click();
		await until(() => api.hermesJobAction.mock.calls.length === 2);
		expect(api.hermesJobAction.mock.calls[1]).toEqual(['tok', 'aaaaaaaaaaaa', 'resume']);
		await until(() => toast.success.mock.calls.length === 2);
		expect(toast.success.mock.calls[0][0]).toContain('已开始运行');
	});

	it('creates a job from the picker, delivered where the others go when that is one place', async () => {
		api.createHermesJob.mockResolvedValue(JOBS[1]);
		await mount();
		(target.querySelector('[data-schedule-new]') as any).click();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		setValue(target.querySelector('[data-schedule-name]'), '  工作日早报 ');
		setValue(target.querySelector('[data-schedule-prompt]'), '汇总 AI 新闻');
		target.querySelector('[data-schedule-frequency] [data-value="weekdays"]').click();
		await sleep(10);
		setValue(target.querySelector('[data-schedule-time]'), '08:30');
		await sleep(10);
		expect(target.querySelector('[data-schedule-preview]').textContent).toContain('工作日 08:30');
		(target.querySelector('[data-schedule-form]') as any).dispatchEvent(
			new (window as any).Event('submit', { cancelable: true })
		);
		await until(() => api.createHermesJob.mock.calls.length === 1);
		expect(api.createHermesJob.mock.calls[0][1]).toEqual({
			name: '工作日早报',
			schedule: '30 8 * * 1-5',
			deliver: 'telegram:5231',
			prompt: '汇总 AI 新闻'
		});
		await until(() => !target.querySelector('[data-schedule-form]'));
	});

	it('edits a script job without sending a prompt', async () => {
		api.updateHermesJob.mockResolvedValue(JOBS[0]);
		await mount();
		card('c5a0e24a8ec9').querySelector('[data-schedule-edit]').click();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		expect(target.querySelectorAll('[data-schedule-prompt]').length).toBe(0);
		const picked = target.querySelector('[data-schedule-frequency] [aria-pressed="true"]');
		expect(picked.textContent.trim()).toBe('每周');
		expect(target.querySelector('[data-schedule-weekday] [aria-pressed="true"]').textContent.trim()).toBe('一');
		setValue(target.querySelector('[data-schedule-time]'), '06:00');
		await sleep(10);
		(target.querySelector('[data-schedule-form]') as any).dispatchEvent(
			new (window as any).Event('submit', { cancelable: true })
		);
		await until(() => api.updateHermesJob.mock.calls.length === 1);
		expect(api.updateHermesJob.mock.calls[0].slice(1)).toEqual([
			'c5a0e24a8ec9',
			{ schedule: '0 6 * * 1' }
		]);
	});

	it('distinguishes saved chats and topics and sends only the exact explicitly selected endpoint', async () => {
		const routes = ['telegram:31234567890', 'telegram:-41234567890:45', 'telegram:-51234567890:45',
			'telegram:-41234567890:46', 'qqbot:group:masked123456', 'qqbot:c2c:masked123456', 'origin'];
		api.listHermesJobs.mockResolvedValue(routes.map((deliver, n) => ({ ...JOBS[0], id: 'a' + n, deliver })));
		await mount();
		target.querySelector('[data-schedule-new]').click();
		await until(() => !!target.querySelector('[data-schedule-deliver] select'));
		const selector = target.querySelector('[data-schedule-deliver] select');
		const options = Array.from<HTMLOptionElement>(selector.querySelectorAll('option'));
		const texts = options.map((o) => o.textContent);
		expect(texts[0]).toContain('只保存在 Hermes');
		expect(texts.join(' ')).toMatch(/群组\/频道.*话题/);
		expect(texts.join(' ')).toContain('QQ · 私聊');
		expect(texts.join(' ')).toContain('QQ · 群组');
		expect(new Set(texts).size).toBe(texts.length);
		expect(options.map(o => o.value)).not.toContain('origin');
		expect(texts.join(' ')).not.toContain('41234567890');
		for (const option of options) option.selected = option.value === routes[2];
		selector.dispatchEvent(new Event('change'));
		setValue(target.querySelector('[data-schedule-name]'), '我的备忘');
		setValue(target.querySelector('[data-schedule-prompt]'), '准备周报');
		target.querySelector('[data-schedule-form]').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => api.createHermesJob.mock.calls.length === 1);
		expect(api.createHermesJob.mock.calls[0][1].deliver).toBe(routes[2]);
	});
	it('renaming an old draft never writes changed delivery, content or time, and retains an existing origin', async () => {
		const original = { ...JOBS[1], deliver: 'origin' };
		api.listHermesJobs.mockResolvedValueOnce([original]).mockResolvedValue([{
			...original, deliver: 'local', prompt: '手机端的新内容', schedule: { kind: 'interval', minutes: 30 }
		}]);
		await mount();
		card(original.id).querySelector('[data-schedule-edit]').click();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		expect(target.querySelector('[data-schedule-deliver] option[value="origin"]')).toBeTruthy();
		setValue(target.querySelector('[data-schedule-name]'), '  新名称 ');
		target.querySelector('[data-schedule-form]').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => api.updateHermesJob.mock.calls.length === 1);
		expect(api.updateHermesJob).toHaveBeenCalledWith('tok', original.id, { name: '新名称' });
	});
	it('keeps the draft on a same-field conflict and only discards it after explicit reload', async () => {
		const original = JOBS[1];
		api.listHermesJobs.mockResolvedValueOnce([original]).mockResolvedValue([{ ...original, name: '手机端的新名称' }]);
		await mount();
		card(original.id).querySelector('[data-schedule-edit]').click();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		setValue(target.querySelector('[data-schedule-name]'), '电脑上的草稿');
		target.querySelector('[data-schedule-form]').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => !!target.querySelector('[data-schedule-edit-conflict]'));
		expect(target.querySelector('[data-schedule-edit-conflict]').textContent).toContain('「名称」');
		expect(target.querySelector('[data-schedule-name]').value).toBe('电脑上的草稿');
		expect(api.updateHermesJob).not.toHaveBeenCalled();
		target.querySelector('[data-schedule-edit-conflict] button').click();
		await until(() => target.querySelector('[data-schedule-name]').value === '手机端的新名称');
	});
	it('leaves the draft untouched on a failed preflight rather than posting blind', async () => {
		api.listHermesJobs.mockResolvedValueOnce([JOBS[1]]).mockRejectedValueOnce('网关暂不可用');
		await mount();
		card(JOBS[1].id).querySelector('[data-schedule-edit]').click();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		setValue(target.querySelector('[data-schedule-name]'), '草稿');
		target.querySelector('[data-schedule-form]').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => toast.error.mock.calls.length > 0);
		expect(api.updateHermesJob).not.toHaveBeenCalled();
		expect(target.querySelector('[data-schedule-name]').value).toBe('草稿');
	});

	it('never imports A’s conflict or destinations into B even if the storage event has not fired', async () => {
		const a = { ...JOBS[1], name: 'A 的提醒', deliver: 'telegram:12345678' };
		const b = { ...JOBS[1], name: 'B 的提醒', deliver: 'qqbot:group:b2222' }; // same upstream job ID
		api.listHermesJobs.mockResolvedValueOnce([a]).mockImplementation(async (token) => token === 'tok'
			? [{ ...a, name: 'A 的其他设备修改' }] : [b]);
		await mount();
		card(a.id).querySelector('[data-schedule-edit]').click();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		setValue(target.querySelector('[data-schedule-name]'), 'A 的草稿');
		target.querySelector('[data-schedule-form]').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => !!target.querySelector('[data-schedule-edit-conflict]'));
		const staleReload = target.querySelector('[data-schedule-edit-conflict] button');
		localStorage.token = 'b';
		staleReload.click();
		await until(() => card(b.id)?.textContent.includes(b.name));
		expect(target.querySelector('[data-schedule-form]')).toBeFalsy();
		target.querySelector('[data-schedule-new]').click();
		await until(() => !!target.querySelector('[data-schedule-deliver] select'));
		const values = Array.from<HTMLOptionElement>(target.querySelectorAll('[data-schedule-deliver] option')).map(o => o.value);
		expect(values).toEqual(['local', b.deliver]);
		expect(target.textContent).not.toContain(a.name);
		expect(api.updateHermesJob).not.toHaveBeenCalled();
	});

	it('late save from A cannot close the new draft or announce A’s results in B', async () => {
		const a = { ...JOBS[1], name: 'A 的列表' }, b = { ...JOBS[1], name: 'B 的列表' };
		let finish!: () => void;
		api.listHermesJobs.mockImplementation(async (token) => token === 'tok' ? [a] : [b]);
		api.updateHermesJob.mockImplementation(() => new Promise<void>((resolve) => finish = resolve));
		await mount();
		card(a.id).querySelector('[data-schedule-edit]').click();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		setValue(target.querySelector('[data-schedule-name]'), 'A 已提交的更改');
		target.querySelector('[data-schedule-form]').dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => !!finish);
		localStorage.token = 'b';
		window.dispatchEvent(new Event('storage'));
		await until(() => card(b.id)?.textContent.includes(b.name));
		card(b.id).querySelector('[data-schedule-edit]').click();
		await until(() => !!target.querySelector('[data-schedule-name]'));
		setValue(target.querySelector('[data-schedule-name]'), 'B 正在写的草稿');
		finish(); await sleep(15);
		expect(target.querySelector('[data-schedule-name]').value).toBe('B 正在写的草稿');
		expect(toast.success).not.toHaveBeenCalled();
		expect(api.updateHermesJob.mock.calls[0].slice(0, 2)).toEqual(['tok', a.id]);
	});

	it('late list response from A never replaces B’s job cards after focus returns', async () => {
		let release!: (v: unknown) => void;
		const a = { ...JOBS[1], name: '旧返回 A' }, b = { ...JOBS[1], name: '当前 B' };
		api.listHermesJobs.mockImplementation(async (token) => token === 'tok'
			? await new Promise((r) => { release = r; }) : [b]);
		const mounting = mount();
		await until(() => !!release);
		localStorage.token = 'b';
		window.dispatchEvent(new Event('focus'));
		await mounting;
		expect(card(b.id).textContent).toContain(b.name);
		release([a]); await sleep(15);
		expect(card(b.id).textContent).toContain(b.name);
		expect(target.textContent).not.toContain(a.name);
	});

	it('does not reserialize an expired one-shot when renaming or issue an empty PATCH', async () => {
		const original = { ...JOBS[2], state: 'paused', enabled: false };
		api.listHermesJobs.mockResolvedValue([original]);
		await mount();
		const edit = () => card(original.id).querySelector('[data-schedule-edit]').click();
		const submit = () => target.querySelector('[data-schedule-form]').dispatchEvent(new Event('submit', { cancelable: true }));
		edit();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		submit();
		await until(() => !target.querySelector('[data-schedule-form]'));
		expect(api.updateHermesJob).not.toHaveBeenCalled();
		edit();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		setValue(target.querySelector('[data-schedule-name]'), '已过期的备忘');
		submit();
		await until(() => api.updateHermesJob.mock.calls.length === 1);
		expect(api.updateHermesJob.mock.calls[0][2]).toEqual({ name: '已过期的备忘' });
	});

	it('says why the list could not be read', async () => {
		api.listHermesJobs.mockRejectedValue('这个 Hermes 还不支持这项操作');
		const { writable } = await import('svelte/store');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new Page({ target, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
		await until(() => !!target.querySelector('[data-schedule-error]'));
		expect(target.querySelector('[data-schedule-error]').textContent).toContain('还不支持');
	});
});

describe('Hermes skills, limits and outputs', () => {
	const submit = () => target.querySelector('[data-schedule-form]').dispatchEvent(
		new Event('submit', { cancelable: true })
	);
	const chips = () =>
		Array.from<HTMLElement>(target.querySelectorAll('[data-schedule-skill]')).map((chip) =>
			chip.getAttribute('data-schedule-skill')
		);
	const pick = (select: HTMLSelectElement, value: string) => {
		for (const option of Array.from(select.querySelectorAll('option'))) option.selected = option.value === value;
		select.dispatchEvent(new Event('change'));
	};
	it('creates with skills and repeat, including manual entry when discovery is unavailable', async () => {
		api.getHermesSkills.mockRejectedValue('旧版网关');
		await mount();
		expect(api.getHermesSkills).not.toHaveBeenCalled();
		target.querySelector('[data-schedule-new]').click();
		await until(() => !!target.querySelector('[aria-label="手动输入技能"]'));
		setValue(target.querySelector('[data-schedule-name]'), '早报');
		setValue(target.querySelector('[data-schedule-prompt]'), '汇总');
		// 添加 turns typed names into chips; what is still typed at save time goes too
		setValue(target.querySelector('[aria-label="手动输入技能"]'), 'notes， ops,notes');
		target.querySelector('.sch-skill-add').click();
		await until(() => chips().length === 2);
		expect(target.querySelector('[aria-label="手动输入技能"]').value).toBe('');
		setValue(target.querySelector('[aria-label="手动输入技能"]'), 'daily');
		setValue(target.querySelector('[data-schedule-repeat]'), '5');
		submit();
		await until(() => api.createHermesJob.mock.calls.length === 1);
		expect(api.createHermesJob.mock.calls[0][1]).toMatchObject({
			skills: ['notes', 'ops', 'daily'],
			repeat: 5
		});
	});
	it('preserves unlisted skills, adds installed ones and clears the previous limit', async () => {
		const job = { ...JOBS[1], model: 'example-model', skills: ['old', 'a', 'b', 'c', 'd'], failure_streak: 3,
			last_status: 'error', last_run_at: '2026-10-05T07:01:18+08:00', repeat: { times: 6, completed: 2 } };
		api.listHermesJobs.mockResolvedValue([job]);
		await mount();
		const row = card(job.id);
		for (const field of ['example-model', 'old', '+1', '连续失败 3 次', '已运行 2 / 6 次'])
			expect(row.textContent).toContain(field);
		// the skills and the model read as the card's own tags, not ad-hoc boxes
		expect(row.querySelectorAll('[data-schedule-skill-tags] .sch-tag').length).toBe(5);
		expect(row.querySelector('[data-schedule-quota] .sch-quota span').getAttribute('style')).toContain('33.3');
		row.querySelector('[data-schedule-edit]').click();
		await until(() => !!target.querySelector('[data-schedule-skills] option[value="notes"]'));
		expect(chips()).toEqual(['old', 'a', 'b', 'c', 'd']);
		expect(target.querySelector('[data-schedule-repeat]').value).toBe('6');
		pick(target.querySelector('[data-schedule-skills] select'), 'notes');
		await until(() => chips().includes('notes'));
		// the picker rests on its placeholder again, the picked skill cannot be picked twice
		expect(target.querySelector('[data-schedule-skills] option[value="notes"]').disabled).toBe(true);
		target.querySelector('[aria-label="移除技能 a"]').click();
		setValue(target.querySelector('[data-schedule-repeat]'), '');
		submit();
		await until(() => api.updateHermesJob.mock.calls.length === 1);
		expect(api.updateHermesJob.mock.calls[0][2]).toMatchObject({ skills: ['old', 'b', 'c', 'd', 'notes'], repeat: null });
	});
	it('a one-shot turned repeating clears its limit (none) instead of showing 1', async () => {
		const once = { ...JOBS[1], id: 'cccccccccccc', name: '提醒', state: 'scheduled', enabled: true,
			schedule: { kind: 'once', run_at: '2099-10-07T04:45:00+08:00' }, next_run_at: '2099-10-07T04:45:00+08:00',
			repeat: { times: 1, completed: 0 } };
		api.listHermesJobs.mockResolvedValue([once]);
		api.updateHermesJob.mockResolvedValue(once);
		await mount();
		card(once.id).querySelector('[data-schedule-edit]').click();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		const repeat = () => target.querySelector('[data-schedule-repeat]');
		expect(repeat().disabled).toBe(true);
		expect(repeat().value).toBe('');
		expect(repeat().getAttribute('placeholder')).toBe('只运行一次');
		target.querySelector('[data-schedule-frequency] [data-value="daily"]').click();
		await until(() => !!target.querySelector('[data-schedule-repeat-note]'));
		expect(repeat().disabled).toBe(false);
		expect(repeat().getAttribute('placeholder')).toBe('不限');
		expect(target.querySelector('[data-schedule-repeat-note]').textContent).toContain('不限');
		submit();
		await until(() => api.updateHermesJob.mock.calls.length === 1);
		// explicit: no limit, as the empty field says (hermes would otherwise keep or derive one)
		expect(api.updateHermesJob.mock.calls[0][2]).toMatchObject({ repeat: null });
		expect(api.updateHermesJob.mock.calls[0][2].schedule).toMatch(/^\d+ \d+ \* \* \*$/);
	});
	it('a new one-shot sends no limit of its own', async () => {
		api.createHermesJob.mockResolvedValue(JOBS[1]);
		await mount();
		target.querySelector('[data-schedule-new]').click();
		await until(() => !!target.querySelector('[data-schedule-form]'));
		setValue(target.querySelector('[data-schedule-repeat]'), '4');
		target.querySelector('[data-schedule-frequency] [data-value="once"]').click();
		await until(() => target.querySelector('[data-schedule-repeat]').disabled);
		expect(target.querySelector('[data-schedule-repeat-note]')).toBeFalsy();
		setValue(target.querySelector('[data-schedule-name]'), '提醒');
		setValue(target.querySelector('[data-schedule-prompt]'), '喝水');
		setValue(target.querySelector('[data-schedule-at]'), '2099-01-01T08:00');
		await sleep(10);
		submit();
		await until(() => api.createHermesJob.mock.calls.length === 1);
		expect(api.createHermesJob.mock.calls[0][1]).not.toHaveProperty('repeat');
	});
	it.each([true, false])('invalidates run outputs when the panel is open=%s', async (keepOpen) => {
		const output = (name: string) => [{ name, content: name, truncated: false, size: 4 }];
		api.getHermesJobOutputs.mockResolvedValueOnce(output('first')).mockResolvedValueOnce(output('second'))
			.mockResolvedValueOnce(output('third'));
		await mount();
		const row = card(JOBS[0].id);
		const toggle = row.querySelector('[data-schedule-outputs]');
		toggle.click();
		await until(() => row.textContent.includes('first'));
		if (!keepOpen) toggle.click();
		row.querySelector('[data-schedule-run]').click();
		await until(() => toast.success.mock.calls.length === 1);
		if (!keepOpen) {
			expect(api.getHermesJobOutputs).toHaveBeenCalledTimes(1);
			toggle.click();
		}
		await until(() => row.textContent.includes('second'));
		row.querySelector('[data-schedule-outputs-refresh]').click();
		await until(() => row.textContent.includes('third'));
		expect(api.getHermesJobOutputs).toHaveBeenCalledTimes(3);
	});
});

it('「接着聊」 opens a new Hermes chat with the output quoted in the message box, not sent', async () => {
	const { models, config } = await import('$lib/stores');
	const { takeHandoff } = await import('$lib/utils/handoff');
	config.set({ hermes_agent_model_ids: ['hermes-agent'] } as never);
	models.set([{ id: 'gpt-chat', name: 'gpt-chat' }, { id: 'hermes-agent', name: 'Hermes' }] as never);
	api.getHermesJobOutputs.mockResolvedValue([
		{ name: '2026-12-01_08-00-00.md', content: '# 周报\n- 发布了 3 个版本', truncated: false, size: 30 }
	]);
	await mount();
	const row = card(JOBS[0].id);
	row.querySelector('[data-schedule-outputs]').click();
	await until(() => Boolean(row.querySelector('[data-schedule-output-chat]')));
	row.querySelector('[data-schedule-output-chat]').click();
	await until(() => nav.goto.mock.calls.length === 1);
	expect(nav.goto).toHaveBeenCalledWith('/');
	const entry = takeHandoff(sessionStorage, 'chat')!;
	expect(entry.text).toBe(
		'关于定时任务「每周更新 CLI」（12 月 1 日 08:00）的这份产出：\n\n> # 周报\n> - 发布了 3 个版本'
	);
	expect(entry.models).toEqual(['hermes-agent']);
	expect(entry.send).toBe(false);
	models.set([]);
	config.set(undefined as never);
});

it('keeps the refreshed output when a pre-run request finishes later', async () => {
	let release!: (output: unknown[]) => void;
	api.getHermesJobOutputs.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }))
		.mockResolvedValueOnce([{ name: 'new result', content: '', truncated: false, size: 0 }]);
	await mount();
	const row = card(JOBS[0].id);
	row.querySelector('[data-schedule-outputs]').click();
	await until(() => api.getHermesJobOutputs.mock.calls.length === 1);
	row.querySelector('[data-schedule-run]').click();
	await until(() => row.textContent.includes('new result'));
	release([]);
	await sleep(10);
	expect(row.textContent).toContain('new result');
});


describe('schedule receipts', () => {
	it('opens saved output after delivery failure without running the job or redelivering anything', async () => {
		api.listHermesJobs.mockResolvedValue([{ ...JOBS[0], last_delivery_error: '收件端不可用' }]);
		api.getHermesJobOutputs.mockResolvedValue([{ name: '最近产出.md', content: '一小段文字', size: 9999, truncated: true }]);
		await mount();
		const row = card(JOBS[0].id);
		expect(row.querySelector('[data-schedule-execution]').textContent).toContain('执行成功');
		expect(row.querySelector('[data-schedule-delivery]').textContent).toContain('投递失败');
		expect(row.textContent).toContain('收件端不可用');
		expect(target.querySelector('.sch-stats').textContent).toMatch(/执行失败\s*0\s*投递失败\s*1/);
		expect(row.querySelector('[data-schedule-run]').textContent.trim()).toBe('重新执行');
		const outputs = row.querySelector('[data-schedule-outputs]');
		expect(outputs.textContent.trim()).toBe('查看已保存结果');
		outputs.click();
		await until(() => row.textContent.includes('一小段文字'));
		expect(row.textContent).toContain('截断预览 · 非全文');
		expect(api.getHermesJobOutputs).toHaveBeenCalledWith('tok', JOBS[0].id, 3);
		expect(api.hermesJobAction).not.toHaveBeenCalled();
	});

	it('does not treat a timestamp, a destination or the next running job as proof of success', async () => {
		api.listHermesJobs.mockResolvedValue([{ ...JOBS[0], last_status: null, latest_execution: {
			status: 'running', started_at: '2099-10-12T07:00:00+08:00', delivery_outcome: 'delivered'
		} }]);
		await mount();
		const row = card(JOBS[0].id);
		expect(row.querySelector('[data-schedule-execution]').textContent).toContain('执行状态未报告');
		expect(row.querySelector('[data-schedule-delivery]').textContent).toContain('未收到投递回执');
	});

	it.each([
		['plan_ready', '等你批准'], ['start_failed', '启动失败'], ['running', '进行中']
	])('links the actual new manual team when the API returns %s', async (status, label) => {
		const { config } = await import('$lib/stores');
		config.set({ features: { enable_agent_teams: true } } as never);
		teams.repeatTeam.mockReset().mockResolvedValue({ id: 'manual-instance', status, phase: null });
		teams.listTeamSchedules.mockResolvedValue({ schedules: [{
			team_id: 'template', enabled: true, label: '每天 08:00', last_run_at: 1730111111,
			team: { id: 'template', title: '早报', goal: '做份早报' },
			last_team: { id: 'previous-auto-instance', status: 'running', phase: 'completed' }
		}] });
		try {
			await mount();
			const row = target.querySelector('[data-team-schedule="template"]');
			row.querySelector('[data-team-schedule-run]').click();
			await until(() => !!row.querySelector('[data-team-manual-receipt] a'));
			const receipt = row.querySelector('[data-team-manual-receipt]');
			expect(receipt.textContent).toContain(label);
			expect(receipt.querySelector('a').getAttribute('href')).toBe('/teams/manual-instance');
			expect(row.querySelector('a[href="/teams/previous-auto-instance"]')).toBeTruthy();
			expect(teams.repeatTeam).toHaveBeenCalledWith('tok', 'template', true, expect.stringMatching(/^[\da-f-]{36}$/i));
			const confirmedKey = teams.repeatTeam.mock.calls[0][3];
			expect(toast.success).not.toHaveBeenCalled();
			if (status === 'start_failed') expect(toast.error).toHaveBeenCalledWith('本次协作：启动失败');
			// A second click that never created a team has no fresh ID; don't display the prior manual link.
			teams.repeatTeam.mockRejectedValueOnce(new Error('没有创建'));
			row.querySelector('[data-team-schedule-run]').click();
			await until(() => toast.error.mock.calls.some(([msg]) => msg === '没有创建'));
			expect(row.querySelector('[data-team-manual-receipt] a')).toBeFalsy();
			const pendingKey = teams.repeatTeam.mock.calls[1][3];
			expect(pendingKey).not.toBe(confirmedKey);
			row.querySelector('[data-team-schedule-run]').click();
			await until(() => !!row.querySelector('[data-team-manual-receipt] a'));
			expect(teams.repeatTeam.mock.calls[2][3]).toBe(pendingKey);
		} finally { config.set(undefined as never); }
	});
});

it('shows automatic receipts separately, retries only a failed team source, and never reruns a job', async () => {
	const { config } = await import('$lib/stores');
	config.set({ features: { enable_agent_teams: true } } as never);
	teams.listTeamSchedules.mockReset().mockRejectedValueOnce(new Error('协作来源超时')).mockResolvedValue({
		schedules: [{
			team_id: 'source', enabled: true, label: '每天 08:00', team: { id: 'source', title: '早报' },
			last_team: { id: 'old', status: 'running' }, last_run_at: 100,
			occurrences: [
				{ due_at: 300, outcome: 'unknown', detail: null, team_id: null },
				{ due_at: 200, outcome: 'skipped', detail: '上一次还没结束', team_id: null },
				{ due_at: 100, outcome: 'started', detail: null, team_id: 'real-run' }
			]
		}]
	});
	teams.repeatTeam.mockClear();
	try {
		await mount();
		await until(() => !!target.querySelector('[data-team-source-error]'));
		expect(card(JOBS[0].id)).toBeTruthy();
		target.querySelector('[data-team-source-error] button').click();
		await until(() => !!target.querySelector('[data-team-schedule-history]'));
		const history = target.querySelector('[data-team-schedule-history]');
		expect(history.textContent).toContain('待核实');
		expect(history.textContent).toContain('已跳过');
		expect(history.textContent).toContain('已启动');
		expect(history.querySelectorAll('a')).toHaveLength(1);
		expect(history.querySelector('a').getAttribute('href')).toBe('/teams/real-run');
		expect(target.querySelector('a[href="/teams/old"]')).toBeFalsy();
		expect(target.querySelector('[data-team-source-error]')).toBeFalsy();
		expect(api.listHermesJobs).toHaveBeenCalledTimes(1);
		expect(teams.repeatTeam).not.toHaveBeenCalled();
	} finally { config.set(undefined as never); }
});

it('a family member sees only their own 协作定时: no Hermes jobs are read and nothing to create', async () => {
	const { user, config } = await import('$lib/stores');
	user.set({ id: 'u1', role: 'user' } as never);
	config.set({ features: { enable_agent_teams: true } } as never);
	teams.listTeamSchedules.mockReset().mockResolvedValue({ schedules: [] });
	try {
		const { writable } = await import('svelte/store');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new Page({ target, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
		await until(() => !!target.querySelector('[data-team-schedules-hint]'));
		expect(api.listHermesJobs).not.toHaveBeenCalled();
		expect(target.querySelector('[data-schedule-job]')).toBeFalsy();
		expect(document.querySelector('[data-schedule-new]')).toBeFalsy();
		expect(document.body.textContent).toContain('你还没有定时任务');
	} finally {
		config.set(undefined as never);
		user.set({ id: 'admin1', role: 'admin' } as never);
	}
});

it('says when Hermes is paused: scheduled runs wait', async () => {
	api.getHermesGateway.mockResolvedValue({
		gateway: { state: 'running', active: 0 },
		platforms: [],
		estop: { engaged: true, reason: '维护', engaged_at: null }
	});
	await mount();
	await until(() => Boolean(document.querySelector('[data-schedule-estop]')));
	const banner = document.querySelector('[data-schedule-estop]')!;
	expect(banner.textContent).toContain('已暂停新任务 · 维护');
	expect(banner.textContent).toContain('恢复后错过的场次合并补跑一次');
	expect(banner.querySelector('a')?.getAttribute('href')).toBe('/settings/haloclaw');
});

it('shows no pause notice while Hermes runs normally', async () => {
	await mount();
	await until(() => api.getHermesGateway.mock.calls.length > 0);
	expect(document.querySelector('[data-schedule-estop]')).toBeFalsy();
});

it('lists the recent runs under the outputs, opened when one failed', async () => {
	api.getHermesJobOutputs.mockResolvedValue([]);
	api.getHermesJobExecutions.mockResolvedValue([
		{
			status: 'failed', source: 'builtin', claimed_at: '2026-12-19T05:00:37+08:00',
			started_at: '2026-12-19T05:00:38+08:00', finished_at: '2026-12-19T05:00:40+08:00',
			scheduled_at: null, delivery: 'delivered', error: 'Script exited with code 1'
		},
		{
			status: 'completed', source: 'direct', claimed_at: '2026-12-18T05:00:00+08:00',
			started_at: '2026-12-18T05:00:00+08:00', finished_at: '2026-12-18T05:02:05+08:00',
			scheduled_at: null, delivery: 'suppressed', error: null
		}
	]);
	await mount();
	const row = card(JOBS[0].id);
	row.querySelector('[data-schedule-outputs]').click();
	await until(() => Boolean(row.querySelector('[data-schedule-runs-list]')));
	expect(api.getHermesJobExecutions).toHaveBeenCalledWith('tok', JOBS[0].id);
	const runs = row.querySelector('[data-schedule-runs]');
	expect(runs.hasAttribute('open')).toBe(true);
	expect(runs.querySelector('[data-schedule-runs-tally]').textContent).toContain('最近 2 次：成功 1 · 失败 1');
	expect(runs.textContent).toContain('Script exited with code 1');
	expect(runs.textContent).toContain('2 分 5 秒');
	expect(runs.textContent).toContain('手动运行');
	expect(runs.textContent).toContain('未发送（无新内容）');
});

